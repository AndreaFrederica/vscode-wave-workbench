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
import { isMissingKdbDeclaration, mapPrefix } from "./kdb";
import {
  boundHierarchyMappings,
  resolveBoundSource,
} from "./rtl-project-binding";
import {
  declarationColumns,
  declaredSignalName,
  queryTrace,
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

export type ProjectTrace = {
  trace: VideTrace;
  instance: string;
  signal: Signal;
  undumped?: true;
  design: AnalysisView["kdb"];
  interfaceRange: [number, number] | undefined;
  packedRoot?: { name: string; declaration: string; dimensions: [number, number][]; width: number };
  aggregateRoot?: PackedTraceBinding & { declaration: string };
  analysisProject: VideTraceProject | undefined;
};

export function traceDesignScope(host: TraceHost, viewer: AnalysisView, dump: string) {
  const cfg = host.workspace.getConfiguration("waveWorkbench", viewer.uri);
  const mapped = mapPrefix(dump, boundHierarchyMappings(viewer.document?.rtlBinding, cfg.get("hierarchyMappings")));
  return viewer.kdb?.kind === "kdb" ? kdbGenerateScope(mapped) : mapped;
}

export function createStaticAnalysis<V extends AnalysisView>(host: TraceHost) {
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
    const params = {
      textDocument: { uri: uri.toString() },
      position: { line: position.line, character: position.character },
      options,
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
    const design = viewer.kdb;
    if (!design) throw Error("Attach a design database to the waveform first.");
    const cfg = host.workspace.getConfiguration("waveWorkbench", viewer.uri);
    const binding = viewer.document?.rtlBinding;
    const sourcePath = (file: string) =>
      resolveBoundSource(
        file,
        path.dirname(design.path),
        binding,
        cfg.get("sourcePathMappings"),
      );
    const requested = comparisonSelection(fullname);
    const packedEndpoint = requested.coordinates;
    const split = requested.name.lastIndexOf(".");
    if (packedEndpoint && (split < 1 || packedEndpoint.points.length !== 1))
      throw Error("Specify a single packed coordinate on a full signal path.");
    let signal = packedEndpoint ? undefined : await findSignal(viewer.backend, fullname, ".").catch(error => {
      if (fullname !== requested.name || split < 1 || !String(error).includes("Dumped signal not found:")) throw error;
      return undefined;
    });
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
    const designScope = (dump: string) => traceDesignScope(host, viewer, dump);
    const scope = designScope(signal?.scope ?? requested.name.slice(0, split));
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
      (record.kind === "npiReg" || record.kind === "npiNet");
    if (!signal && !allowUndumped && !packedEndpoint && (!record?.packedDimensions || record.packedDimensions.length < 2))
      throw Error("Dumped signal not found: " + fullname);
    if (!record && resolveFailure) throw resolveFailure;
    let declarationName = packedRoot ? name : signal?.name ?? name;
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
    const designMatches = !verilatorArtifactMismatches(
      buildManifest?.verilatorArtifacts,
      design.verilatorArtifacts,
    ).length;
    const sourceUri = (file: string) => host.file(sourcePath(file)).toString();
    function checkTraceSession() {
      if (project?.closed) throw Error("The RTL trace project was closed.");
      if (
        token?.isCancellationRequested ||
        viewer.disposed ||
        design !== viewer.kdb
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
      if (
        !location?.file ||
        location.line < 1 ||
        (!("interfacePath" in location) && location.instance !== port.instance)
      )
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
        if (
          result.signals.find(({ id }) => id === result.root)?.name ===
            port.signal &&
          (site ||
            columns.length === 1 ||
            matchesTraceDeclaration(result, doc.uri, line, column))
        )
          return result;
      }
    };
    const instance = compound ? scope : record.instance;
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
    const parameterized = trace.signals.filter(signal => signal.packedDimensionCount !== undefined);
    const dimensions = new Map(trace.signals.flatMap(({ id, packedDimensions }) =>
      packedDimensions ? [[id, packedDimensions] as const] : []));
    if (parameterized.length && designMatches && !unverifiedVcsParameterPaths && !document.isDirty) {
      for (const signal of parameterized) {
        checkTraceSession();
        const owner = traceSignalScope(signal, instance);
        const object = await design.resolve(owner + "." + signal.name).catch(() => undefined);
        const declaration = signal.declaration;
        if (declaration && object?.file && object.instance === owner &&
            object.packedDimensions?.length === signal.packedDimensionCount &&
            object.line === declaration.range.start.line + 1 &&
            sourceUri(object.file) === declaration.uri) {
          const source = await host.workspace.openTextDocument(host.file(sourcePath(object.file)));
          if (!source.isDirty) dimensions.set(signal.id, object.packedDimensions);
        }
      }
      checkTraceSession();
    }
    if (parameterized.length || dimensions.size) trace = specializePackedCoordinates(trace, dimensions);
    if (packedEndpoint) {
      const root = trace.signals.find(({ id }) => id === trace.root);
      const sourceDimensions = root?.packedDimensions;
      const layoutDimensions = record.packedDimensions ?? (
        designMatches && !unverifiedVcsParameterPaths && !document.isDirty &&
        matchesTraceDeclaration(local, document.uri, line, character)
          ? sourceDimensions : undefined
      );
      if (!layoutDimensions || (packedEndpoint.dimensions &&
          JSON.stringify(packedEndpoint.dimensions) !== JSON.stringify(layoutDimensions)))
        throw Error("Packed coordinate dimensions do not match the elaborated declaration: " + fullname);
      const layout = packedCoordinateLayouts(layoutDimensions, packedEndpoint.points[0])?.at(-1);
      if (!layout)
        throw Error("Invalid packed trace coordinate: " + fullname);
      const selected = await findComparisonSignal(
        viewer.backend,
        coordinateEndpoint(requested.name, layoutDimensions, packedEndpoint.points),
      );
      if (selected.bitOffset === undefined || selected.sourceWidth === undefined)
        throw Error("Packed trace coordinate is unavailable: " + fullname);
      const first = layout.offset - selected.bitOffset;
      signal = { ...selected, packedRange: [first + selected.sourceWidth - 1, first] };
      packedRoot = {
        name: requested.name, declaration: name, dimensions: layoutDimensions, width: layout.width,
      };
    } else if (!signal && !allowUndumped && record.packedDimensions) {
      const dimensions = record.packedDimensions;
      const width = packedCoordinateSelectionWidth(dimensions, 0);
      if (!Number.isSafeInteger(width) || width < 2 || width > 4096)
        throw Error("The elaborated packed width is unavailable or exceeds the trace limit.");
      const root = trace.signals.find(({ id }) => id === trace.root);
      if (root?.packedDimensions && JSON.stringify(root.packedDimensions) !== JSON.stringify(dimensions))
        throw Error("Packed coordinate dimensions do not match the RTL declaration: " + fullname);
      const pieces = await findPackedFragments(viewer.backend, fullname, dimensions);
      if (!pieces.length)
        throw Error("No compatible waveform fragments for packed declaration: " + fullname);
      signal = pieces[0].signal;
      aggregateRoot = { name: fullname, declaration: name, width, dimensions, pieces };
      if (root) root.packedRange = [width - 1, 0];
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
      const range = root?.packedRange ?? record.packedRange;
      if (!root || !range || record.packedDimensions && record.packedDimensions.length > 1)
        throw Error("Could not resolve the RTL state signal width.");
      root.packedRange = range;
      return { trace, instance, design, interfaceRange: alias, analysisProject: project, undumped: true,
        signal: { id: fullname, name, scope, width: Math.abs(range[0] - range[1]) + 1, supported: false, packedRange: range } };
    }
    if (!signal) throw Error("Dumped signal not found: " + fullname);
    return {
      trace,
      instance,
      signal,
      design,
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
    const declaration = trace.signals.find(
      ({ id }) => id === trace.root,
    )?.declaration;
    return (
      declaration?.uri === uri.toString() &&
      declaration.range.start.line === line &&
      declaration.range.start.character === character
    );
  }

  return {
    traceRtlPosition,
    traceWithProject,
    clearPortTraceCache: (project: VideTraceProject) =>
      portTraceCache.delete(project),
  };
}
