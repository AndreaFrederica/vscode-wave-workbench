// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Location, Signal } from "./shared/protocol";
import type * as vscode from "vscode";
import * as path from "node:path";
import * as fs from "node:fs";
import { codeOnly } from "./rtl-selection";
import { findSignal, kdbGenerateScope } from "./signal-lookup";
import { isMissingKdbDeclaration, mapPrefix, type DesignSession } from "./kdb";
import {
  boundHierarchyMappings,
  resolveBoundSource,
} from "./rtl-project-binding";
import {
  declarationColumns,
  declaredSignalName,
  queryTrace,
  isTraceBlockLocal,
  matchesSignalDeclaration,
  traceSignalScope,
  UnresolvedTraceSignal,
  type TraceDirection,
  type TraceOptions,
  type VideTrace,
  type VideTraceProject,
} from "./rtl-trace";
import { tracePackedSelection, type PackedTraceBinding } from "./rtl-trace-observations";
import {
  comparisonSelection, coordinateEndpoint, packedCoordinateLayouts, packedCoordinatesAtOffset,
  packedCoordinateSelectionWidth,
} from "./wave-compare-project";
import { findComparisonSignal, findPackedFragments } from "./wave-compare";
import {
  expandInstanceTrace,
  seedModportAlias,
  specializePackedCoordinates,
  type TraceModuleQuery,
  type TracePortQuery,
} from "./rtl-trace-instances";
import {
  verilatorArtifactMismatches,
  type TraceBuildManifest,
} from "./rtl-build-verification";

import type { AnalysisView, TraceHost } from "./wave-analysis-types";
import { bindStructPieces, hasFsdbMembers, staticDeclarationKind } from "./wave-analysis-bindings";
import { bindVcsParameters, vcsParameterIndex } from "./vcs-parameter-bindings";

export type ProjectTrace = {
  trace: VideTrace;
  instance: string;
  signal: Signal;
  undumped?: true;
  design: AnalysisView["kdb"];
  instanceDesign?: DesignSession;
  interfaceRange: [number, number] | undefined;
  packedRoot?: {
    name: string;
    declaration: string;
    dimensions: [number, number][];
    width: number;
    member?: { offset: number; range: readonly [number, number] };
  };
  aggregateRoot?: PackedTraceBinding & { declaration: string };
  analysisProject: VideTraceProject | undefined;
};

export function traceDesignScope(host: TraceHost, viewer: AnalysisView, dump: string) {
  const cfg = host.workspace.getConfiguration("waveWorkbench", viewer.uri);
  const mapped = mapPrefix(dump, boundHierarchyMappings(viewer.document?.rtlBinding, cfg.get("hierarchyMappings")));
  return viewer.kdb?.kind === "kdb" ? kdbGenerateScope(mapped) : mapped;
}

function structLayout(leaves: readonly [string, number][], member: string) {
  const index = leaves.findIndex(([path]) => path === member);
  if (index < 0) return;
  const width = leaves.reduce((sum, [, bits]) => sum + bits, 0);
  const offset = leaves.slice(index + 1).reduce((sum, [, bits]) => sum + bits, 0);
  return { width, offset, size: leaves[index][1] };
}

// FSDB can split a packed declaration into fields while VCD stores the
// entire bus. Both projections keep the containing HDL declaration as root.
async function resolveStructMember(
  viewer: AnalysisView,
  design: NonNullable<AnalysisView["kdb"]>,
  record: Location,
  signal: Signal | undefined,
  requested: ReturnType<typeof comparisonSelection>,
) {
  if (!design.packedStruct) return;
  const relative = record.fullname.slice(record.instance.length + 1);
  const declaration = relative.split(".", 1)[0].replace(/(?:\[-?\d+\])+$/, "");
  const base = record.instance + "." + declaration;
  const suffix = relative.slice(declaration.length);
  const dump = signal ? signal.scope + "." + declaredSignalName(signal.name) : requested.name;
  if (!suffix || !dump.endsWith(suffix)) return;
  const parent = await design.resolve(base).catch(() => undefined);
  if (parent?.fullname !== base || parent.instance !== record.instance ||
      parent.file !== record.file || parent.line !== record.line) return;
  const leaves = await design.packedStruct(base);
  if (!leaves) return;
  const member = structLayout(leaves, suffix.replace(/^\./, ""));
  if (!member) return;
  const { size, width, offset } = member;
  const name = dump.slice(0, -suffix.length);
  const dimensions = parent.packedDimensions ?? [[width - 1, 0] as [number, number]];
  if (signal) {
    if (size !== (signal.sourceWidth ?? signal.width))
      throw Error("Packed member width differs between the FSDB and KDB: " + record.fullname);
    const range = tracePackedSelection(signal).range ?? [size - 1, 0] as const;
    const packedRoot = { name, declaration, dimensions, width, member: { offset, range } };
    const projected: Signal = { ...signal, packedRange: [offset + size - 1, offset],
      ...(size === 1 && { bitOffset: 0, sourceWidth: 1 }) };
    return { parent, projected, packedRoot };
  }
  const flat = await findSignal(viewer.backend, name, ".").catch(() => undefined);
  if (!flat?.supported || flat.real || flat.text || flat.width !== width || flat.bitOffset !== undefined) return;
  const range = record.packedRange ?? (size === 1 ? [0, 0] as const : undefined);
  if (!range || Math.abs(range[0] - range[1]) + 1 !== size) return;
  const packedRoot = { name, declaration, dimensions, width, member: { offset: 0, range } };
  const point = requested.range && requested.range[0] === requested.range[1] ? requested.range[0] : undefined;
  if (point !== undefined && (point < Math.min(...range) || point > Math.max(...range)))
    throw Error("Packed member selection is outside the HDL range: " + record.fullname);
  const projected: Signal = size === 1 || point !== undefined
    ? { ...flat, width: 1, sourceWidth: width, bitOffset: offset + Math.abs((point ?? range[1]) - range[1]),
        packedRange: [width - 1, 0] }
    : { ...flat, width: size, sourceWidth: width, traceSliceOffset: offset,
        packedRange: [offset + size - 1, offset] };
  return { parent, projected, packedRoot };
}

export function createStaticAnalysis<V extends AnalysisView>(host: TraceHost) {
  const compilations = new WeakMap<VideTraceProject, {
    key: string;
    revision: string;
    inputs: VideTrace["compilation"];
  }>();
  const portTraceCache = new WeakMap<
    VideTraceProject,
    { revision: string; traces: Map<string, VideTrace> }
  >();

  async function traceRtlPosition(
    direction: TraceDirection,
    uri: vscode.Uri,
    position: vscode.Position,
    options?: TraceOptions,
    token?: vscode.CancellationToken,
    project?: VideTraceProject,
  ) {
    const known = project && options?.includeCompilation ? compilations.get(project) : undefined;
    const params = {
      textDocument: { uri: uri.toString() },
      position: { line: position.line, character: position.character },
      options: known ? { ...options, knownCompilation: known.key } : options,
    };
    if (project) {
      if (project.closed) throw Error("The RTL trace project was closed.");
      const trace = await queryTrace(
        { version: 1, capabilities: { staticTraceVersion: 1 }, ...project },
        direction,
        params,
        token,
      );
      if (project.closed) throw Error("The RTL trace project was closed.");
      // Only the server that issued the key can confirm a hit. Older servers
      // keep sending complete inventories and use the existing comparison.
      if (trace.compilationKey) {
        if (trace.compilation) {
          compilations.set(project, { key: trace.compilationKey, revision: trace.revision, inputs: trace.compilation });
        } else if (known?.key === trace.compilationKey && known.revision === trace.revision) {
          trace.compilation = known.inputs;
        } else throw Error("VIDE returned an unknown compilation snapshot.");
        delete trace.compilationKey;
      }
      return trace;
    }
    return queryTrace(await host.getVide(), direction, params, token);
  }

  async function traceWithProject(
    viewer: V,
    direction: TraceDirection,
    fullname: string,
    options: TraceOptions,
    token?: vscode.CancellationToken,
    project?: VideTraceProject,
    buildManifest?: TraceBuildManifest,
    unverifiedVcsParameterPaths = false,
  ): Promise<ProjectTrace> {
    if (token?.isCancellationRequested)
      throw Error("The RTL trace was cancelled.");
    await viewer.ready;
    const attached = viewer.kdb;
    if (!attached) throw Error("Attach a design database to the waveform first.");
    const cfg = host.workspace.getConfiguration("waveWorkbench", viewer.uri);
    const binding = viewer.document?.rtlBinding;
    const sourcePath = (file: string) =>
      resolveBoundSource(
        file,
        path.dirname(attached.path),
        binding,
        cfg.get("sourcePathMappings"),
      );
    const recordedDesign = buildManifest?.runtime?.vcsParameters && attached.kind === "kdb"
      ? await bindVcsParameters(
          attached, buildManifest, viewer.uri.fsPath, sourcePath,
          new Set(host.workspace.textDocuments.filter(doc => doc.isDirty).map(doc => doc.uri.fsPath)),
        )
      : attached;
    const design = recordedDesign ?? attached;
    // Keep the viewer identity for cancellation and lifetime checks.
    const session = { design: attached, ...(design !== attached && { instanceDesign: design }) };
    const designScope = (dump: string) => traceDesignScope(host, viewer, dump);
    let requested = comparisonSelection(fullname);
    let packedSliceWidth: number | undefined;
    const split = requested.name.lastIndexOf(".");
    if (requested.coordinates && (split < 1 || requested.coordinates.points.length !== 1))
      throw Error("Specify a single packed coordinate on a full signal path.");
    let signal = requested.coordinates ? undefined : await findSignal(viewer.backend, fullname, ".").catch(async error => {
      if (split < 1 || !String(error).includes("Dumped signal not found:")) throw error;
      // A flat VCD record can represent the same packed array that FSDB
      // records by row. Only reinterpret a missing HDL path if the attached
      // design confirms all dimensions, leaving unpacked words unambiguous.
      const suffix = /(?:\[\s*-?\d+\s*\]){2,8}$/.exec(fullname);
      if (suffix) {
        const base = fullname.slice(0, suffix.index);
        const point = Array.from(suffix[0].matchAll(/-?\d+/g), match => Number(match[0]));
        const object = await design.resolve(designScope(base.slice(0, split)) + base.slice(split))
          .catch(() => undefined);
        const dimensions = object?.packedDimensions;
        if (dimensions && dimensions.length === point.length) {
          requested = { name: base, coordinates: { dimensions, points: [point] } };
          return undefined;
        }
        if (viewer.meta?.backend === "rust-vcd" && dimensions && point.length < dimensions.length) {
          // A row of a flat dump starts at the rightmost HDL coordinate
          // of every omitted dimension, including ascending declarations.
          packedSliceWidth = packedCoordinateSelectionWidth(dimensions, point.length);
          const first = [...point, ...dimensions.slice(point.length).map(([, right]) => right)];
          requested = { name: base, coordinates: { dimensions, points: [first] } };
          return undefined;
        }
      }
      const structSelection = requested.range && design.packedStruct &&
        (viewer.meta?.backend === "rust-vcd" ||
          hasFsdbMembers(viewer) && requested.range[0] === requested.range[1]);
      if (fullname !== requested.name && !(options.allowUndumped && requested.range) && !structSelection)
        throw error;
      return undefined;
    });
    const packedEndpoint = requested.coordinates;
    const singleton = !packedEndpoint && /\[\s*(-?\d+)\s*:\s*\1\s*\]$/.exec(fullname);
    if (singleton && signal && signal.width > 1 && !signal.real && !signal.text) {
      // A one-bit part selection names the parent record, even if the
      // waveform also contains an independent scalar with the same bit name.
      const [left, right] = tracePackedSelection(signal).range ?? [signal.width - 1, 0];
      const offset = (Number(singleton[1]) - right) * (left >= right ? 1 : -1);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= signal.width)
        throw Error("Packed selection does not match the dumped range for " + fullname);
      signal = { ...signal, sourceWidth: signal.width, width: 1, bitOffset: offset };
    }
    let scope = designScope(signal?.scope ?? requested.name.slice(0, split));
    const physicalName = signal ? declaredSignalName(signal.name) : "";
    let name = signal ? physicalName : requested.name.slice(split + 1);
    let resolveFailure: unknown;
    const resolve = (name: string) => design.resolve(scope + "." + name).catch((error) => {
      resolveFailure = error;
      return undefined;
    });
    let record = await resolve(name);
    let packedRoot: ProjectTrace["packedRoot"];
    let aggregateRoot: ProjectTrace["aggregateRoot"];
    if (signal && !signal.real && signal.supported) {
      const trailing = /(?:\[\s*-?\d+\s*\])+$/.exec(physicalName);
      const indices = Array.from(trailing?.[0].matchAll(/\[\s*(-?\d+)\s*\]/g) ?? []);
      const bases = [name, ...indices.map(index =>
        physicalName.slice(0, trailing!.index + index.index)).reverse()];
      const bitOffset = signal.bitOffset ?? 0;
      const fragmentWidth = signal.sourceWidth ?? signal.width;
      for (const [prefix, base] of bases.entries()) {
        if (signal.bitOffset === undefined && prefix === 0) continue;
        const declaration = prefix === 0 ? record : await resolve(base);
        const dimensions = declaration?.packedDimensions;
        if (!dimensions || dimensions.length < 2 || prefix > dimensions.length ||
            (prefix === dimensions.length && fragmentWidth !== 1) ||
            (signal.bitOffset === undefined && prefix < dimensions.length - 1)) continue;
        const point = [
          ...indices.slice(indices.length - prefix).map(([, value]) => Number(value)),
          ...packedCoordinatesAtOffset(dimensions.slice(prefix), bitOffset),
        ];
        const layouts = packedCoordinateLayouts(dimensions, point);
        const layout = layouts?.at(-1);
        const fragment = layouts?.find(candidate => candidate.prefix === prefix);
        if (!layout || (fragment ? fragment.width !== fragmentWidth || fragment.offset !== bitOffset
          : prefix !== dimensions.length || fragmentWidth !== 1 || bitOffset !== 0)) continue;
        const inner = prefix === dimensions.length - 1 ? dimensions[prefix] : undefined;
        const physicalRange = tracePackedSelection(signal).range;
        if (inner && physicalRange && (physicalRange[0] !== inner[0] || physicalRange[1] !== inner[1])) continue;
        const dumpName = signal.scope + "." + base;
        const first = layout.offset - bitOffset;
        signal = { ...signal, packedRange: [first + fragmentWidth - 1, first],
          ...(prefix === dimensions.length && { bitOffset: 0, sourceWidth: 1 }) };
        packedRoot = { name: dumpName, declaration: base, dimensions, width: layout.width };
        record = declaration;
        name = base;
        break;
      }
    }
    if (design.packedStruct && !packedRoot) {
      const namedMember = hasFsdbMembers(viewer) && signal?.supported && !signal.real ||
        viewer.meta.backend === "rust-vcd" && !signal && !packedEndpoint;
      if (namedMember && record?.instance && scope.startsWith(record.instance + ".") &&
          record.fullname === scope + "." + name) {
        const resolved = await resolveStructMember(viewer, design, record, signal, requested);
        if (resolved) {
          packedRoot = resolved.packedRoot;
          signal = resolved.projected;
          name = packedRoot.declaration;
          record = resolved.parent;
          scope = record.instance;
        }
      } else if (!signal && hasFsdbMembers(viewer) && record && ["npiStructVar", "npiStructNet",
        "npiPackedArrayVar", "npiPackedArrayNet"].includes(record.kind)) {
        const leaves = await design.packedStruct(record.fullname);
        const packed = leaves?.length && await bindStructPieces(
          viewer, requested.name, leaves, undefined, record.packedDimensions,
        );
        if (packed) {
          // A split FSDB has no physical record for status[2]. Map the
          // verified packed struct bit to its leaf, retaining the RTL root.
          const range = requested.range;
          const point = packedEndpoint?.points[0] ?? (range && range[0] === range[1] ? [range[0]] : undefined);
          if (point) {
            const layout = packedCoordinateLayouts(packed.dimensions, point)?.at(-1);
            const piece = layout && packed.pieces.find(({ offset, signal }) =>
              layout.offset >= offset && layout.offset < offset + signal.width);
            if (!layout || !piece) throw Error("Packed trace coordinate is unavailable: " + fullname);
            const { offset, signal: fragment } = piece;
            const range = tracePackedSelection(fragment).range ?? [fragment.width - 1, 0] as const;
            signal = { ...fragment, width: 1, sourceWidth: fragment.width, bitOffset: layout.offset - offset,
              packedRange: [offset + fragment.width - 1, offset] };
            packedRoot = { name: requested.name, declaration: name, dimensions: packed.dimensions,
              width: packed.width, member: { offset, range } };
          } else {
            aggregateRoot = { ...packed, declaration: name };
            signal = packed.pieces[0].signal;
          }
        }
      }
    }
    let compound: Location[] | undefined;
    if (signal && (!record || record.kind === "npiMpPort" || record.kind === "npiRefObj")) {
      if (design.interfaceMembers) {
        const members = await design
          .interfaceMembers(scope, name)
          .catch((error) => {
            resolveFailure ??= error;
            return [];
          });
        if (members.length > 1) compound = members;
        record = members[0] ?? record;
      } else if (design.interfaceMember) {
        const member = await design
          .interfaceMember(scope, name)
          .catch((error) => {
            resolveFailure ??= error;
            return undefined;
          });
        if (member) record = member;
      }
    }
    const allowUndumped = options.allowUndumped && !packedEndpoint && record &&
      staticDeclarationKind(record.kind);
    if (!signal && !allowUndumped && !packedEndpoint &&
        record?.kind !== "npiPackedArrayVar" && record?.kind !== "npiPackedArrayNet" &&
        (!record?.packedDimensions || record.packedDimensions.length < 2))
      throw Error("Dumped signal not found: " + fullname);
    if (!record && resolveFailure) throw resolveFailure;
    let declarationName = packedRoot || aggregateRoot ? name : signal?.name ?? name;
    if (
      record?.instance &&
      record.fullname.startsWith(record.instance + ".") &&
      (record.fullname !== scope + "." + name ||
        (design.kind === "kdb" &&
          viewer.meta?.backend === "rust-vcd" &&
          record.instance.startsWith(scope + ".")))
    )
      declarationName = record.fullname.slice(record.instance.length + 1);
    if (!record?.file || !Number.isInteger(record.line) || record.line < 1) {
      throw Error("No RTL declaration location for " + fullname);
    }
    let aliasDeclaration:
      | VideTrace["assignments"][number]["location"]
      | undefined;
    let alias = record.interfaceRange;
    if (compound && signal) {
      const width = signal.sourceWidth ?? signal.width;
      const source = record.interfaceDeclaration;
      const partsWidth = compound.reduce(
        (sum, member) => sum + (member.interfaceWidth ?? 0),
        0,
      );
      if (
        !source ||
        width !== partsWidth ||
        compound.some(
          (member) =>
            member.instance !== record.instance ||
            !member.fullname.startsWith(member.instance + ".") ||
            !member.interfaceWidth ||
            member.interfaceDeclaration?.file !== source.file ||
            member.interfaceDeclaration.line !== source.line,
        )
      )
        throw Error(
          "The dumped modport alias does not match its elaborated members: " +
            fullname,
        );
      const document = await host.workspace.openTextDocument(
        host.file(sourcePath(source.file)),
      );
      const line = source.line - 1;
      if (document.isDirty || line < 0 || line >= document.lineCount)
        throw Error("Could not verify the RTL declaration for " + fullname);
      const code = codeOnly(document.lineAt(line).text);
      const columns = declarationColumns(code, name).filter(
        (column) =>
          code.slice(0, column).trimEnd().endsWith(".") &&
          code
            .slice(column + name.length)
            .trimStart()
            .startsWith("("),
      );
      if (columns.length !== 1)
        throw Error(
          "Could not locate the RTL modport declaration for " + fullname,
        );
      aliasDeclaration = {
        uri: document.uri.toString(),
        range: { start: { line, character: columns[0] } },
      };
      alias = [width - 1, 0];
      const packed = tracePackedSelection(signal).range;
      if (packed && (packed[0] !== alias[0] || packed[1] !== alias[1]))
        throw Error(
          "The dumped range does not match the modport alias: " + fullname,
        );
      signal = { ...signal, packedRange: alias };
    } else if (
      alias && signal &&
      alias[0] === alias[1] &&
      signal.width === 1 &&
      signal.bitOffset === undefined &&
      !tracePackedSelection(signal).range
    ) {
      signal = { ...signal, packedRange: alias };
    }
    const genericTypes = new Map<
      string,
      Promise<TraceOptions["genericInterfaces"]>
    >();
    function genericInterfaces(instance: string) {
      let pending = genericTypes.get(instance);
      if (!pending) {
        pending = readGenericInterfaces(instance);
        genericTypes.set(instance, pending);
      }
      return pending;
    }
    async function readGenericInterfaces(instance: string) {
      const types = await design
        .genericInterfaceTypes?.(instance)
        .catch(() => undefined);
      if (!types?.length) return;
      async function position(file: string, oneBased: number, name: string) {
        const uri = host.file(sourcePath(file));
        const document = await host.workspace.openTextDocument(uri).then(
          (document) => document,
          () => undefined,
        );
        const line = oneBased - 1;
        if (
          !document ||
          document.isDirty ||
          line < 0 ||
          line >= document.lineCount
        )
          return;
        const text = document.lineAt(line).text;
        const columns = declarationColumns(text, name);
        if (columns.length === 1)
          return {
            textDocument: { uri: uri.toString() },
            position: {
              line,
              character: declarationQueryColumn(text, columns[0]),
            },
          };
      }
      const bindings: NonNullable<TraceOptions["genericInterfaces"]> = [];
      for (const type of types) {
        const [formal, actual] = await Promise.all([
          position(type.formalFile, type.formalLine, type.formal),
          position(type.interfaceFile, type.interfaceLine, type.interface),
        ]);
        if (formal && actual)
          bindings.push({ formal, interface: actual, modport: type.modport });
      }
      return bindings.length ? bindings : undefined;
    }
    const file = sourcePath(record.file);
    const document = await host.workspace.openTextDocument(host.file(file));
    if (project && document.isDirty)
      throw Error(
        "Save the RTL declaration before tracing it against a simulation build.",
      );
    const line = record.line - 1;
    if (line >= document.lineCount)
      throw Error("RTL declaration is outside " + file);
    const text = document.lineAt(line).text;
    const columns = declarationColumns(text, declarationName);
    let character: number | undefined;
    let local: VideTrace | undefined;
    for (const column of columns) {
      const candidate = await traceRtlPosition(
        direction,
        document.uri,
        host.position(line, declarationQueryColumn(text, column)),
        {
          ...options,
          maxDepth: compound ? 0 : options.maxDepth,
          includeHierarchicalModules: design.kind === "kdb",
          genericInterfaces: await genericInterfaces(record.instance),
        },
        token,
        project,
      ).catch((error) => {
        if (columns.length > 1 && error instanceof UnresolvedTraceSignal)
          return;
        throw error;
      });
      if (
        candidate &&
        (columns.length === 1 ||
          matchesTraceDeclaration(candidate, document.uri, line, column))
      ) {
        local = candidate;
        character = column;
        break;
      }
    }
    if (!local || character === undefined)
      throw Error("Could not locate the RTL declaration for " + fullname);
    let cache = project && portTraceCache.get(project);
    if (project && cache?.revision !== local.revision) {
      cache = { revision: local.revision, traces: new Map() };
      portTraceCache.set(project, cache);
    }
    let reusedPortTrace = false;
    const sourceUri = (file: string) => host.file(sourcePath(file)).toString();
    function checkTraceSession() {
      if (project?.closed) throw Error("The RTL trace project was closed.");
      if (
        token?.isCancellationRequested ||
        viewer.disposed ||
        attached !== viewer.kdb
      ) {
        throw Error("The waveform trace was cancelled or the design changed.");
      }
    }
    async function traceDocument(file: string) {
      const uri = host.file(sourcePath(file));
      const document = await host.workspace.openTextDocument(uri).then(
        (document) => document,
        async (error: unknown) => {
          try {
            await fs.promises.stat(uri.fsPath);
          } catch (failure) {
            if ((failure as NodeJS.ErrnoException).code === "ENOENT")
              return undefined;
            throw error;
          }
          throw error;
        },
      );
      if (project && document?.isDirty)
        throw Error(
          "Save the connected RTL declaration before tracing it against a simulation build.",
        );
      return document;
    }
    const queryModule: TraceModuleQuery = async (file, line, module) => {
      checkTraceSession();
      const document = await traceDocument(file);
      if (!document || line > document.lineCount) return;
      try {
        return await traceRtlPosition(
          direction,
          document.uri,
          host.position(line - 1, 0),
          {
            module,
            hierarchicalOnly: true,
            includeCompilation: options.includeCompilation,
            maxSignals: 4096,
            maxAssignments: 4096,
          },
          token,
          project,
        );
      } catch (error) {
        if (!(error instanceof UnresolvedTraceSignal)) throw error;
      }
    };
    const query: TracePortQuery = async (
      port,
      depth,
      queryDirection = direction,
      site,
    ) => {
      checkTraceSession();
      const location =
        site ??
        (await design
          .resolve(port.instance + "." + port.signal)
          .catch((error) => {
            if (!isMissingKdbDeclaration(error)) throw error;
            return undefined;
          }));
      if (!location?.file || location.line < 1) return;
      const nested = !("interfacePath" in location) && location.instance !== port.instance;
      if (nested && (!("fullname" in location) || location.fullname !== port.instance + "." + port.signal))
        return;
      const doc = await traceDocument(location.file);
      if (!doc) return;
      const line = location.line - 1;
      if (line >= doc.lineCount) return;
      const text = doc.lineAt(line).text;
      const interfacePath =
        site && "interfacePath" in site ? site.interfacePath : undefined;
      const [formalElement, member] = interfacePath?.split(".") ?? [];
      const element = formalElement?.match(/\[-?\d+\]$/)?.[0];
      const formal = element
        ? formalElement.slice(0, -element.length)
        : formalElement;
      const interfaceMember = element ? element + "." + member : member;
      const columns =
        site && "column" in site
          ? [
              Buffer.from(text)
                .subarray(0, site.column - 1)
                .toString("utf8").length,
            ]
          : declarationColumns(text, formal ?? port.signal);
      const portOptions = {
        ...options,
        maxDepth: depth,
        includeHierarchicalModules: design.kind === "kdb",
        interfaceMember,
        interfaceBacking: interfaceMember ? port.signal : undefined,
        genericInterfaces: await genericInterfaces(location.instance),
      };
      for (const column of columns) {
        const position = host.position(
          line,
          site && "column" in site
            ? column
            : declarationQueryColumn(text, column),
        );
        const key = JSON.stringify([
          queryDirection,
          doc.uri.toString(),
          doc.version,
          line,
          column,
          portOptions,
        ]);
        let result = cache?.traces.get(key);
        if (result) {
          reusedPortTrace = true;
        } else {
          try {
            result = await traceRtlPosition(
              queryDirection,
              doc.uri,
              position,
              portOptions,
              token,
              project,
            );
          } catch (error) {
            if (
              (interfaceMember || columns.length > 1) &&
              error instanceof UnresolvedTraceSignal
            )
              continue;
            throw error;
          }
          if (cache && result.revision === cache.revision) {
            if (cache.traces.size >= 128) {
              const oldest = cache.traces.keys().next();
              if (!oldest.done) cache.traces.delete(oldest.value);
            }
            cache.traces.set(key, result);
          }
        }
        const root = result.signals.find(({ id }) => id === result.root);
        if (
          root?.name === port.signal &&
          (!nested || ("fullname" in location && isTraceBlockLocal(root, port.instance, location) &&
            matchesSignalDeclaration(root, doc.uri.toString(), line))) &&
          (site ||
            columns.length === 1 ||
            matchesTraceDeclaration(result, doc.uri, line, column))
        )
          return result;
      }
    };
    const localRoot = local.signals.find(({ id }) => id === local.root);
    const namedBlock = localRoot && isTraceBlockLocal(localRoot, scope, record) &&
      matchesSignalDeclaration(localRoot, document.uri.toString(), line);
    const instance = compound || namedBlock ? scope : record.instance;
    const initial =
      compound && aliasDeclaration
        ? await seedModportAlias(
            local,
            { instance, signal: name },
            aliasDeclaration,
            compound,
            direction,
            options,
            sourceUri,
            query,
          )
        : local;
    const element = /^(.*)\[\s*(-?\d+)\s*\]$/.exec(name);
    const rootName = initial.signals.find(
      ({ id }) => id === initial.root,
    )?.name;
    const elementIndex =
      element?.[1] === rootName && element ? Number(element[2]) : undefined;
    const designMatches = !!recordedDesign && !verilatorArtifactMismatches(
      buildManifest?.verilatorArtifacts,
      design.verilatorArtifacts,
    ).length;
    let trace = await expandInstanceTrace(
      initial,
      instance,
      design,
      direction,
      options,
      sourceUri,
      query,
      design.kind === "kdb" && unverifiedVcsParameterPaths
        ? "unverifiedVcsParameterPath"
        : designMatches,
      elementIndex !== undefined && Number.isSafeInteger(elementIndex)
        ? elementIndex
        : undefined,
      queryModule,
    );
    const snapshot = buildManifest?.runtime?.vcsParameters;
    const measured = session.instanceDesign && snapshot && vcsParameterIndex(snapshot).variables;
    const fieldTargets = new Set(trace.assignments.flatMap(({ targetRange, targetField }) =>
      design.packedStruct && !targetRange && targetField ? [targetField.signal] : []));
    const fieldLayouts = new Map<number, [string, number][]>();
    const parameterized = trace.signals.filter(signal => !signal.proceduralLoopVariable &&
      (fieldTargets.has(signal.id) || signal.namedPackedArray || signal.packedDimensionCount !== undefined ||
       (design.kind === "kdb" && !signal.packedRange && signal.declaration && !signal.declarationOnly) ||
       measured?.has(traceSignalScope(signal, instance) + "." + signal.name)));
    const dimensions = new Map(trace.signals.flatMap(({ id, packedDimensions }) =>
      packedDimensions ? [[id, packedDimensions] as const] : []));
    if (parameterized.length && designMatches && !unverifiedVcsParameterPaths && !document.isDirty) {
      for (const signal of parameterized) {
        checkTraceSession();
        const owner = traceSignalScope(signal, instance);
        const object = await design.resolve(owner + "." + signal.name).catch(() => undefined);
        if (!object?.file || (object.instance !== owner && !isTraceBlockLocal(signal, owner, object)) ||
            !matchesSignalDeclaration(signal, sourceUri(object.file), object.line - 1)) continue;
        const variable = object.vcsVariable;
        if (variable) signal.vcsVariable = variable;
        // A named procedural block can have a parameterized local omitted from
        // the VPI module inventory. KDB still knows the elaborated bit range.
        const localVector = (object.kind === "npiReg" || object.kind === "npiNet") &&
          isTraceBlockLocal(signal, owner, object);
        if ((variable || localVector) && !signal.packedRange && !object.interfaceRange && object.packedRange)
          signal.packedRange = object.packedRange;
        const struct = (object.kind === "npiStructVar" || object.kind === "npiStructNet") &&
          (fieldTargets.has(signal.id) || !signal.packedRange);
        if (!struct && !signal.namedPackedArray && signal.packedDimensionCount === undefined) continue;
        const source = await host.workspace.openTextDocument(host.file(sourcePath(object.file)));
        if (source.isDirty) continue;
        // The generic module may leave a packed member width dependent on
        // instance constants. Use only the matched elaborated declaration.
        if (struct && design.packedStruct) {
          const leaves = await design.packedStruct(object.fullname);
          const width = leaves?.reduce((total, [, size]) => total + size, 0);
          if (leaves && width && (!variable || width === variable.width) &&
              (!signal.packedRange || (signal.packedRange[0] === width - 1 && signal.packedRange[1] === 0))) {
            signal.packedRange = [width - 1, 0];
            fieldLayouts.set(signal.id, leaves);
          }
        }
        if (signal.namedPackedArray) {
          // A type parameter can be a scalar in one instance and a vector in
          // another. Only the matched declaration supplies the element shape.
          const layout = object.packedDimensions ?? (object.packedRange && [object.packedRange]);
          if (layout?.length && layout.length <= 8 && !object.interfaceRange &&
              object.kind !== "npiArrayVar" && (!variable || packedCoordinateSelectionWidth(layout, 0) === variable.width))
            dimensions.set(signal.id, layout);
        } else if (signal.packedElementRange && variable?.kind === "enum" && variable.outerRange) {
          const layout = [variable.outerRange, signal.packedElementRange];
          if (packedCoordinateSelectionWidth(layout, 0) === variable.width &&
              (!object.packedDimensions || JSON.stringify(object.packedDimensions) === JSON.stringify(layout)))
            dimensions.set(signal.id, layout);
        } else if (object.packedDimensions?.length === signal.packedDimensionCount) {
          dimensions.set(signal.id, object.packedDimensions);
        }
      }
      checkTraceSession();
    }
    if (fieldLayouts.size) {
      trace.assignments = trace.assignments.map(assignment => {
        const { targetField, targetRange, targets } = assignment;
        if (!targetField || targetRange || targets.length !== 1 || targets[0] !== targetField.signal) return assignment;
        const leaves = fieldLayouts.get(targetField.signal);
        const field = leaves && structLayout(leaves, targetField.field);
        if (!field) return assignment;
        return {
          ...assignment,
          targetRange: [field.offset + field.size - 1, field.offset],
          value: assignment.fieldValue,
        };
      });
    }
    if (dimensions.size || trace.signals.some(signal => signal.namedPackedArray || signal.packedDimensionCount !== undefined))
      trace = specializePackedCoordinates(trace, dimensions);
    const rootDimensions = trace.signals.find(({ id }) => id === trace.root)?.packedDimensions;
    const layoutDimensions = record.packedDimensions ?? (
      designMatches && !unverifiedVcsParameterPaths && !document.isDirty &&
      matchesTraceDeclaration(local, document.uri, line, character)
        ? rootDimensions : undefined
    );
    if (packedEndpoint) {
      if (!layoutDimensions || (packedEndpoint.dimensions &&
          JSON.stringify(packedEndpoint.dimensions) !== JSON.stringify(layoutDimensions)))
        throw Error("Packed coordinate dimensions do not match the elaborated declaration: " + fullname);
      const layout = packedCoordinateLayouts(layoutDimensions, packedEndpoint.points[0])?.at(-1);
      if (!layout)
        throw Error("Invalid packed trace coordinate: " + fullname);
      if (!packedRoot) {
        const selected = await findComparisonSignal(
          viewer.backend,
          coordinateEndpoint(requested.name, layoutDimensions, packedEndpoint.points),
        );
        if (selected.bitOffset === undefined || selected.sourceWidth === undefined)
          throw Error("Packed trace coordinate is unavailable: " + fullname);
        const first = layout.offset - selected.bitOffset;
        if (packedSliceWidth !== undefined) {
          if (!Number.isSafeInteger(packedSliceWidth) || packedSliceWidth > 4096 ||
              selected.bitOffset + packedSliceWidth > selected.sourceWidth)
            throw Error("Packed row is unavailable: " + fullname);
          signal = { ...selected, width: packedSliceWidth, traceSliceOffset: selected.bitOffset,
            bitOffset: undefined, packedRange: [layout.offset + packedSliceWidth - 1, layout.offset] };
        } else {
          signal = { ...selected, packedRange: [first + selected.sourceWidth - 1, first] };
        }
        packedRoot = {
          name: requested.name, declaration: name, dimensions: layoutDimensions, width: layout.width,
        };
      }
    } else if (!signal && layoutDimensions) {
      if (requested.range)
        throw Error("Specify a packed coordinate for the multidimensional declaration " + requested.name);
      const dimensions = layoutDimensions;
      const width = packedCoordinateSelectionWidth(dimensions, 0);
      if (!Number.isSafeInteger(width) || width < 2 || width > 4096)
        throw Error("The elaborated packed width is unavailable or exceeds the trace limit.");
      const root = trace.signals.find(({ id }) => id === trace.root);
      if (root?.packedDimensions && JSON.stringify(root.packedDimensions) !== JSON.stringify(dimensions))
        throw Error("Packed coordinate dimensions do not match the RTL declaration: " + fullname);
      const pieces = await findPackedFragments(viewer.backend, fullname, dimensions);
      if (pieces.length) {
        signal = pieces[0].signal;
        aggregateRoot = { name: fullname, declaration: name, width, dimensions, pieces };
        if (root) root.packedRange = [width - 1, 0];
      } else if (!allowUndumped) {
        throw Error("No compatible waveform fragments for packed declaration: " + fullname);
      }
    }
    if (packedRoot) {
      const root = trace.signals.find(({ id }) => id === trace.root);
      if (root?.packedDimensions &&
          JSON.stringify(root.packedDimensions) !== JSON.stringify(packedRoot.dimensions))
        throw Error("Packed coordinate dimensions do not match the RTL declaration: " + fullname);
      if (root) root.packedRange = [packedRoot.width - 1, 0];
    } else if (
      record.packedRange &&
      !alias &&
      designMatches &&
      !unverifiedVcsParameterPaths &&
      !document.isDirty &&
      matchesTraceDeclaration(local, document.uri, line, character)
    ) {
      const root = trace.signals.find(({ id }) => id === trace.root);
      if (root && !root.packedRange) root.packedRange = record.packedRange;
    }
    if (reusedPortTrace) {
      const current = await traceRtlPosition(
        direction,
        document.uri,
        host.position(line, declarationQueryColumn(text, character)),
        { maxDepth: 0 },
        token,
        project,
      );
      if (current.revision !== local.revision)
        throw Error("RTL changed during the instance trace.");
    }
    checkTraceSession();
    if (!signal && allowUndumped) {
      const root = trace.signals.find(({ id }) => id === trace.root);
      if (!root || !matchesTraceDeclaration(local, document.uri, line, character))
        throw Error("Could not verify the undumped RTL declaration for " + fullname);
      const range = root.packedRange ?? record.packedRange;
      // A declaration can describe a whole memory or an unpacked object.
      // It has no waveform ID or sampleable width in this recording.
      const width = range ? Math.abs(range[0] - range[1]) + 1 : 0;
      const row: Signal = { id: fullname, name, scope, width, supported: false, packedRange: range };
      if (requested.range) {
        const [left, right] = requested.range;
        if (!range || layoutDimensions || record.kind === "npiArrayVar" ||
            requested.range.some(bit => !Number.isSafeInteger(bit) ||
              bit < Math.min(...range) || bit > Math.max(...range)) ||
            (left - right) * (range[0] - range[1]) < 0)
          throw Error("Packed selection does not match the RTL declaration for " + fullname);
        if (left === right) {
          row.bitOffset = Math.abs(right - range[1]);
          row.sourceWidth = width;
          row.width = 1;
        }
      }
      const signals = trace.signals.map(item => item === root
        ? { ...root, packedRange: range, declarationOnly: true as const }
        : item);
      return { trace: { ...trace, signals }, instance, ...session, interfaceRange: alias, analysisProject: project, undumped: true,
        signal: row };
    }
    if (!signal) throw Error("Dumped signal not found: " + fullname);
    return {
      trace,
      instance,
      signal,
      ...session,
      interfaceRange: alias,
      packedRoot,
      aggregateRoot,
      analysisProject: project,
    };
  }

  function declarationQueryColumn(text: string, column: number) {
    // A macro's source map can leave an offset at the edge of two tokens.
    // Query inside an identifier when possible and keep its start for validation.
    return /^[A-Za-z_$][\w$]|^\\\S/.test(text.slice(column))
      ? column + 1
      : column;
  }

  function matchesTraceDeclaration(
    trace: VideTrace,
    uri: vscode.Uri,
    line: number,
    character: number,
  ) {
    const root = trace.signals.find(({ id }) => id === trace.root);
    return !!root && matchesSignalDeclaration(root, uri.toString(), line, character);
  }

  return {
    traceRtlPosition,
    traceWithProject,
    clearPortTraceCache: (project: VideTraceProject) =>
      portTraceCache.delete(project),
  };
}
