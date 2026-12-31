// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { BackendProtocol, Signal } from "./shared/protocol";
import * as path from "node:path";
import { type TraceProjectSelection } from "./project";
import { findExactSignal, findRtlSignals, fsdbGenerateScope } from "./signal-lookup";
import { packedCoordinateLayouts, packedCoordinateSelectionWidth } from "./wave-compare-project";
import { findPackedFragments } from "./wave-compare";
import { isMissingKdbDeclaration } from "./kdb";
import { resolveBoundSource } from "./rtl-project-binding";
import {
  declaredSignalName,
  matchesSignalDeclaration,
  TraceContextChanged,
  traceUriKey,
  selectionText,
  isStaticBudgetStop,
  traceSignalScope,
  packedStructPorts,
  isDirectTracePort,
  type TraceDirection,
  type TraceOptions,
  type VideTrace,
} from "./rtl-trace";
import {
  followStaticFrontier,
  type StaticWalk,
} from "./rtl-static-continuations";
import {
  packedBitBinding,
  readTraceObservations,
  tracePackedSelection,
  tracePartSelection,
  type PackedTraceBinding,
} from "./rtl-trace-observations";
import { focusPackedTrace, hasPackedSelection } from "./rtl-trace-bits";
import {
  buildTemporalTrace,
  type ObservedTraceWord,
  type RecordedTraceField,
  type TraceBindingIssue,
} from "./rtl-trace-candidates";
import { readExecutionEvidenceBatch } from "./rtl-execution";

import type { AnalysisView, TraceHost } from "./wave-analysis-types";
import type {
  AnalysisProjects,
  TraceRequestProject,
  WaveTraceResult,
} from "./wave-analysis-projects";

type Matches = BackendProtocol["matchNames"]["result"];
const staticDeclarations = new Set([
  "npiReg", "npiNet", "npiEnumVar", "npiEnumNet", "npiParameter", "npiPackedArrayParameter", "npiArrayVar",
  "npiPackedArrayVar", "npiPackedArrayNet", "npiStructVar", "npiStructNet", "npiStringVar",
]);

export function staticDeclarationKind(kind: string) {
  return staticDeclarations.has(kind);
}

const traceNames = new WeakMap<
  NonNullable<AnalysisView["meta"]>,
  Map<string, Promise<Matches>>
>();

function matchTraceNames(viewer: AnalysisView, query: string, names: string[]) {
  const meta = viewer.meta;
  if (!meta) return viewer.backend.request("matchNames", { query, names });
  let cache = traceNames.get(meta);
  if (!cache) traceNames.set(meta, (cache = new Map()));
  const key = JSON.stringify([query, [...names].sort()]);
  const existing = cache.get(key);
  if (existing) {
    cache.delete(key);
    cache.set(key, existing);
    return existing;
  }
  const matches = viewer.backend.request("matchNames", { query, names });
  cache.set(key, matches);
  if (cache.size > 256) cache.delete(cache.keys().next().value!);
  const discard = () => {
    if (cache.get(key) === matches) cache.delete(key);
  };
  void matches.then((result) => {
    if (result.truncated) discard();
  }, discard);
  return matches;
}

async function findStructMember(viewer: AnalysisView, full: string, width: number) {
  const boundary = full.lastIndexOf(".");
  const scope = full.slice(0, boundary);
  const name = full.slice(boundary + 1);
  const alias = fsdbGenerateScope(scope);
  let matches = (await matchTraceNames(viewer, scope, [name])).matches[name]
    ?.filter(signal => signal.scope === scope);
  if (!matches?.length && alias !== scope)
    matches = (await matchTraceNames(viewer, alias, [name])).matches[name]
      ?.filter(signal => signal.scope === alias);
  matches = matches?.filter(signal => signal.supported && !signal.real && signal.width === width);
  return matches?.length === 1 ? matches[0] : undefined;
}

export function hasFsdbMembers(viewer: AnalysisView) {
  return viewer.meta?.backend === "native-fsdb" || viewer.meta?.backend === "rust-independent-fsdb";
}

export async function bindStructPieces(
  viewer: AnalysisView,
  name: string,
  leaves: NonNullable<BackendProtocol["kdbPackedStruct"]["result"]>,
  operation?: AbortSignal,
  dimensions?: [number, number][],
): Promise<PackedTraceBinding | undefined> {
  const pieces: PackedTraceBinding["pieces"] = [];
  let width = 0;
  // The last declared field contains the least significant bits. Retain
  // the offset even when the simulator omitted a member from the dump.
  for (const [member, size] of [...leaves].reverse()) {
    operation?.throwIfAborted();
    const path = member.startsWith("[") ? name + member : name + "." + member;
    const signal = await findStructMember(viewer, path, size);
    if (signal) pieces.push({ offset: width, signal });
    width += size;
  }
  if (dimensions && packedCoordinateSelectionWidth(dimensions, 0) !== width) return;
  if (pieces.length)
    return { name, width, dimensions: dimensions ?? [[width - 1, 0]], pieces, struct: true };
}

// A selected row is the cursor target. Feedback can read a different row
// or field, so retain the declaration's verified physical records too.
export async function bindPackedFeedback(
  viewer: AnalysisView,
  result: WaveTraceResult,
  operation?: AbortSignal,
): Promise<PackedTraceBinding | undefined> {
  const { packedRoot: packed, trace, design } = result;
  if (!packed || packed.width > 4096 ||
      !trace.assignments.some(site => site.inputs.some(input => input.signal === trace.root))) return;
  const { name, dimensions, width } = packed;
  let binding: PackedTraceBinding | undefined;
  if (packed.member && hasFsdbMembers(viewer)) {
    const leaves = await design?.packedStruct?.(result.instance + "." + packed.declaration);
    if (leaves?.length) binding = await bindStructPieces(viewer, name, leaves, operation, dimensions);
  } else {
    const pieces = await findPackedFragments(viewer.backend, name, dimensions, operation);
    binding = { name, dimensions, width, pieces };
  }
  if (binding?.pieces.some(piece => piece.signal.id === result.signal.id)) return binding;
}

export function createAnalysisBindings<V extends AnalysisView>(
  host: TraceHost,
  projects: Pick<
    AnalysisProjects<V>,
    "dumpScope" | "traceWaveSignal" | "createContinuationGuard"
  >,
) {
  const { dumpScope, traceWaveSignal, createContinuationGuard } = projects;
  async function verifiedDeclaration(
    viewer: V,
    design: WaveTraceResult["design"],
    candidate: VideTrace["signals"][number],
    scope: string,
    sourceMappings?: Record<string, string>,
  ) {
    if (!candidate.declaration) return;
    const name = scope + "." + candidate.name;
    const object = await design.resolve(name).catch((error) => {
      if (!isMissingKdbDeclaration(error)) throw error;
      return undefined;
    });
    if (object?.fullname !== name || !object.file) return;
    const source = resolveBoundSource(object.file, path.dirname(design.path),
      viewer.document?.rtlBinding, sourceMappings);
    if (matchesSignalDeclaration(candidate, host.file(source).toString(), object.line - 1)) return object;
  }

  async function resolvePackedStruct(
    viewer: V,
    design: WaveTraceResult["design"],
    candidate: VideTrace["signals"][number],
    scope: string,
    sourceMappings?: Record<string, string>,
  ) {
    if (!hasFsdbMembers(viewer) || !design.packedStruct) return null;
    const record = await verifiedDeclaration(viewer, design, candidate, scope, sourceMappings);
    return record ? design.packedStruct(record.fullname) : null;
  }

  async function bindTraceObservations(
    viewer: V,
    result: Pick<WaveTraceResult, "instance" | "design" | "instanceDesign" | "signal" | "aggregateRoot"> & {
      trace: Pick<VideTrace, "root" | "signals">;
    },
    selected?: ReadonlySet<number>,
    operation?: AbortSignal,
  ) {
    const { trace, instance, signal, aggregateRoot } = result;
    const design = result.instanceDesign ?? result.design;
    const bindings = new Map(aggregateRoot ? [] : [[trace.root, signal]]);
    const packedRanges = new Map<number, [number, number]>();
    const packedBindings = new Map<number, PackedTraceBinding>();
    if (aggregateRoot) {
      packedBindings.set(trace.root, aggregateRoot);
      packedRanges.set(trace.root, [aggregateRoot.width - 1, 0]);
    }
    const dirtyUris = new Set(
      host.workspace.textDocuments
        .filter((document) => document.isDirty)
        .map((document) => traceUriKey(document.uri.toString())),
    );
    const issues = new Map<number, TraceBindingIssue>();
    const byInstance = new Map<string, VideTrace["signals"]>();
    for (const candidate of trace.signals) {
      if (
        candidate.id === trace.root ||
        candidate.enumValue ||
        candidate.enumValueUnavailable ||
        candidate.packageParameterValue ||
        candidate.packageParameterValueUnavailable ||
        candidate.instanceParameter ||
        candidate.proceduralLoopVariable ||
        candidate.parameterValue ||
        (selected && !selected.has(candidate.id))
      )
        continue;
      if (!candidate.declaration) {
        issues.set(candidate.id, "missingDeclaration");
        continue;
      }
      const scope = traceSignalScope(candidate, instance);
      const group = byInstance.get(scope) ?? [];
      group.push(candidate);
      byInstance.set(scope, group);
    }
    const config = host.workspace.getConfiguration("waveWorkbench", viewer.uri);
    const sourceMappings =
      config.get<Record<string, string>>("sourcePathMappings");
    // VCS can encode a generate scope as a prefix of the VCD variable name.
    const matchVcdPaths =
      design.kind === "kdb" && viewer.meta?.backend === "rust-vcd";
    for (const [instance, candidates] of byInstance) {
      const dump = dumpScope(viewer, instance);
      const alias = design.kind === "kdb" ? fsdbGenerateScope(dump) : dump;
      for (let offset = 0; offset < candidates.length; offset += 64) {
        const batch = candidates.slice(offset, offset + 64);
        const names = [...new Set(batch.map(({ name }) => name))];
        const { matches } = await matchTraceNames(
          viewer,
          matchVcdPaths ? "" : dump,
          matchVcdPaths ? names.map((name) => dump + "." + name) : names,
        );
        const aliasNames =
          matchVcdPaths || alias === dump
            ? []
            : names.filter((name) => !Object.hasOwn(matches, name));
        const aliases = aliasNames.length
          ? (await matchTraceNames(viewer, alias, aliasNames)).matches
          : undefined;
        for (const candidate of batch) {
          operation?.throwIfAborted();
          const full = dump + "." + candidate.name;
          const lookup = matchVcdPaths ? full : candidate.name;
          const dumped = Object.hasOwn(matches, lookup)
            ? matches[lookup]
            : aliases && Object.hasOwn(aliases, candidate.name)
              ? aliases[candidate.name]
              : undefined;
          const scoped = dumped?.filter((entry) =>
            matchVcdPaths
              ? entry.scope +
                  "." +
                  declaredSignalName(entry.name).replace(/^\\/, "") ===
                full
              : entry.scope === dump || entry.scope === alias,
          );
          const exact = scoped?.filter((entry) => entry.supported);
          const dimensions = candidate.packedDimensions;
          if (!scoped?.length) {
            const leaves = await resolvePackedStruct(viewer, design, candidate, instance, sourceMappings);
            if (leaves?.length) {
              const packed = await bindStructPieces(viewer, full, leaves, operation, dimensions);
              if (packed) {
                packedBindings.set(candidate.id, packed);
                packedRanges.set(candidate.id, [packed.width - 1, 0]);
                continue;
              }
            }
          }
          if (exact?.length !== 1 && (!dimensions || scoped?.length)) {
            issues.set(
              candidate.id,
              !scoped?.length
                ? "waveformMissing"
                : exact?.length
                  ? "waveformAmbiguous"
                  : "waveformUnsupported",
            );
            continue;
          }
          const designPath =
            instance +
            "." +
            (matchVcdPaths || exact?.length !== 1
              ? candidate.name
              : declaredSignalName(exact[0].name));
          const object = await design.resolve(designPath).catch((error) => {
            if (!isMissingKdbDeclaration(error)) throw error;
            return undefined;
          });
          if (!object) {
            issues.set(candidate.id, "designObjectMissing");
            continue;
          }
          if (!object.file || object.line < 1) {
            issues.set(candidate.id, "designLocationMissing");
            continue;
          }
          if (
            object.instance !== instance &&
            !(
              candidate.lexicalScope?.length &&
              object.fullname === designPath &&
              instance.startsWith(object.instance + ".")
            )
          ) {
            issues.set(candidate.id, "declarationMismatch");
            continue;
          }
          const mapped = resolveBoundSource(
            object.file,
            path.dirname(design.path),
            viewer.document?.rtlBinding,
            sourceMappings,
          );
          if (matchesSignalDeclaration(candidate, host.file(mapped).toString(), object.line - 1)) {
            if (dimensions && viewer.meta) {
              const layout = packedCoordinateLayouts(dimensions, dimensions.map(([, right]) => right))?.at(-1);
              if (!layout || layout.width > 4096 ||
                  (object.packedDimensions && JSON.stringify(object.packedDimensions) !== JSON.stringify(dimensions))) {
                issues.set(candidate.id, "declarationMismatch");
                continue;
              }
              let pieces: PackedTraceBinding["pieces"];
              if (exact?.length === 1 && !exact[0].real && exact[0].width === layout.width) {
                pieces = [{ offset: 0, signal: exact[0] }];
                bindings.set(candidate.id, exact[0]);
              } else {
                pieces = await findPackedFragments(viewer.backend, full, dimensions, operation);
              }
              packedBindings.set(candidate.id, { name: full, width: layout.width, dimensions, pieces });
              packedRanges.set(candidate.id, [layout.width - 1, 0]);
              if (!pieces.length) issues.set(candidate.id, "waveformMissing");
              continue;
            }
            if (exact?.length !== 1) continue;
            bindings.set(candidate.id, exact[0]);
            if (
              object.packedRange &&
              !candidate.packedRange &&
              !object.interfaceRange &&
              !dirtyUris.has(traceUriKey(candidate.declaration!.uri))
            )
              packedRanges.set(candidate.id, object.packedRange);
          } else issues.set(candidate.id, "declarationMismatch");
        }
      }
    }
    return { bindings, issues, packedRanges, packedBindings };
  }

  function withElaboratedPackedRanges(
    trace: VideTrace,
    ranges: ReadonlyMap<number, [number, number]>,
  ): VideTrace {
    if (
      !ranges.size ||
      trace.frontier.some(
        ({ reason }) =>
          reason === "mismatchedDesign" ||
          reason === "unverifiedVcsParameterPath",
      )
    )
      return trace;
    return {
      ...trace,
      signals: trace.signals.map((signal) => {
        const packedRange = ranges.get(signal.id);
        return packedRange ? { ...signal, packedRange } : signal;
      }),
    };
  }

  async function bindStaticFrontier(
    viewer: V,
    result: WaveTraceResult,
    existingBindings?: Pick<TraceBindings, "bindings" | "packedBindings">,
  ) {
    const { trace, design } = result;
    const selected = new Set(
      trace.frontier
        .filter(({ reason }) => isStaticBudgetStop(reason))
        .map(({ signal }) => signal),
    );
    if (!selected.size) return trace;
    const backend = viewer.backend;
    const { bindings, packedBindings } =
      existingBindings ?? await bindTraceObservations(viewer, result, selected);
    // A depth limit can land on an elaborated parameter or an unpacked
    // declaration. Verify the instance, source and line before using it for
    // another static query. Never add a declaration to the sample bindings.
    const declarations = new Map<number, { signal: string; range?: [number, number] }>();
    const objects = result.instanceDesign ?? design;
    const mappings = host.workspace.getConfiguration("waveWorkbench", viewer.uri)
      .get<Record<string, string>>("sourcePathMappings");
    const dirty = new Set(host.workspace.textDocuments
      .filter(document => document.isDirty).map(document => traceUriKey(document.uri.toString())));
    const mismatched = trace.frontier.some(({ reason }) =>
      reason === "mismatchedDesign" || reason === "unverifiedVcsParameterPath");
    if (!mismatched) {
      for (const candidate of trace.signals) {
        const { id, declaration } = candidate;
        if (!selected.has(id) || !declaration || candidate.proceduralLoopVariable || bindings.get(id)?.supported ||
            packedBindings.get(id)?.pieces.length || dirty.has(traceUriKey(declaration.uri)) ||
            candidate.selectedElement !== undefined) continue;
        const scope = traceSignalScope(candidate, result.instance);
        const object = await verifiedDeclaration(viewer, objects, candidate, scope, mappings);
        if (object && staticDeclarationKind(object.kind)) {
          const range = !candidate.packedDimensions && !object.packedDimensions &&
            object.kind !== "npiArrayVar" ? candidate.packedRange ?? object.packedRange : undefined;
          declarations.set(id, { signal: dumpScope(viewer, scope) + "." + candidate.name, range });
        }
      }
    }
    if (viewer.disposed || viewer.backend !== backend || viewer.kdb !== design)
      throw Error("The waveform design changed during the trace query.");
    const frontier = trace.frontier.flatMap<VideTrace["frontier"][number]>(
      (item) => {
        if (!isStaticBudgetStop(item.reason)) return [item];
        const packed = packedBindings.get(item.signal);
        if (packed?.pieces.length) {
          if (!item.bits?.length)
            return [{ ...item, continuation: { signal: packed.name } }];
          const paths: Record<number, string> = {};
          const missing: number[] = [];
          for (const bit of item.bits) {
            const path = packedBitBinding(packed, bit);
            if (path) paths[bit] = path.coordinate ?? path.waveform;
            else missing.push(bit);
          }
          const bits = item.bits.filter(bit => paths[bit] !== undefined);
          return [
            ...(bits.length
              ? [{ ...item, bits, continuation: { signal: packed.name, bits, paths } }]
              : []),
            ...(missing.length ? [{ ...item, bits: missing, continuation: null }] : []),
          ];
        }
        const binding = bindings.get(item.signal);
        if (!binding?.supported) {
          const declaration = declarations.get(item.signal);
          const range = declaration?.range;
          const canSelect = !item.bits?.length || (range && item.bits.every(bit =>
            bit >= Math.min(...range) && bit <= Math.max(...range)));
          return [{ ...item, continuation: declaration && canSelect
            ? { signal: declaration.signal, bits: item.bits, declarationOnly: true } : null }];
        }
        const { bit, projected, range } = tracePackedSelection(binding);
        const base = binding.scope + "." + declaredSignalName(binding.name);
        const projectedBit = projected ? (bit ?? binding.bitOffset) : undefined;
        if (!item.bits?.length) {
          const signal =
            projectedBit === undefined
              ? base
              : base + selectionText(undefined, projectedBit);
          return [{ ...item, continuation: { signal } }];
        }
        const [first, last] = range ?? [binding.width - 1, 0];
        const available = (index: number) =>
          projectedBit === undefined
            ? index >= Math.min(first, last) && index <= Math.max(first, last)
            : index === projectedBit;
        const bits = item.bits.filter(available);
        const missing = item.bits.filter((index) => !available(index));
        return [
          ...(bits.length
            ? [{ ...item, bits, continuation: { signal: base, bits } }]
            : []),
          ...(missing.length
            ? [{ ...item, bits: missing, continuation: null }]
            : []),
        ];
      },
    );
    return { ...trace, frontier };
  }

  async function focusWaveTrace(
    viewer: V,
    result: WaveTraceResult,
    fullname: string,
    direction: TraceDirection,
    mode: "static" | "temporal" | "sampled" = "static",
  ) {
    if (result.aggregateRoot) return result;
    // A VPI watch samples the declaration as a whole. Keep its change
    // ordinals intact unless the query selects a part or a primitive.
    if (mode === "sampled" && !/\[\s*-?\d+\s*:\s*-?\d+\s*\]$/.test(fullname) &&
        !result.trace.assignments.some(site => site.primitive))
      return result;
    const { bit, range, projected } = tracePackedSelection(result.signal);
    const member = result.packedRoot?.member;
    const fragment = result.packedRoot && result.signal.width < result.packedRoot.width;
    const displayed = member?.range ?? result.packedRoot?.dimensions.at(-1) ?? range;
    const part = tracePartSelection(fullname, result.signal, displayed);
    const alias = result.interfaceRange;
    const matchesAlias =
      range &&
      alias &&
      range[0] === alias[0] &&
      range[1] === alias[1] &&
      Math.abs(alias[0] - alias[1]) + 1 === result.signal.width;
    let selection: number | [number, number] | undefined =
      bit ?? ((member || fragment) && range ? [range[0], range[1]] : matchesAlias ? alias : undefined);
    if (part && range && displayed) {
      const map = (index: number) => range[1] + Math.abs(index - displayed[1]) *
        (range[0] >= range[1] ? 1 : -1);
      selection = [map(part[0]), map(part[1])];
    }
    if (
      selection === undefined &&
      (projected || result.signal.width !== 1 ||
        !result.trace.assignments.some(({ value, primitive, inputs, targetRange }) =>
          direction === "drivers" && hasPackedSelection(value) ||
          primitive && (targetRange || inputs.some(input => input.readBits?.length)),
        ))
    )
      return result;
    const { bindings, packedRanges } = await bindTraceObservations(
      viewer,
      result,
    );
    if (viewer.disposed || viewer.kdb !== result.design)
      throw Error("The waveform design changed during the trace query.");
    return {
      ...result,
      trace: focusPackedTrace(
        withElaboratedPackedRanges(result.trace, packedRanges),
        selection,
        direction,
        bindings,
        mode === "sampled" ? "temporal" : mode,
      ),
    };
  }

  function traceSignedness(trace: VideTrace) {
    const signedness = new Map<number, boolean>();
    for (const { id, signed } of trace.signals)
      if (signed !== undefined) signedness.set(id, signed);
    return signedness;
  }

  async function bindObservedTraceWords(
    viewer: V,
    result: WaveTraceResult,
    reads: NonNullable<ReturnType<typeof buildTemporalTrace>["wordReads"]>,
    operation?: AbortSignal,
  ) {
    const { trace, design, instance } = result;
    const signals = new Map(trace.signals.map((signal) => [signal.id, signal]));
    const mappings = host.workspace
      .getConfiguration("waveWorkbench", viewer.uri)
      .get<Record<string, string>>("sourcePathMappings");
    let id = trace.signals.reduce(
      (max, signal) => Math.max(max, signal.id + 1),
      0,
    );
    const bindings = new Map<number, Signal>();
    const words: ObservedTraceWord[] = [];
    const visited = new Set<string>();
    for (const { signal, index } of reads) {
      operation?.throwIfAborted();
      const key = signal + ":" + index;
      if (visited.has(key)) continue;
      if (visited.size >= 64) break;
      visited.add(key);
      const candidate = signals.get(signal);
      if (!candidate?.declaration || !Number.isSafeInteger(Number(index)))
        continue;
      const scope = candidate.instance ?? instance;
      const name = candidate.name + "[" + index + "]";
      const dump = dumpScope(viewer, scope);
      const found = await findRtlSignals(viewer.backend, dump, name);
      const binding = found.signals.find(
        (entry) =>
          entry.bitOffset === undefined &&
          declaredSignalName(entry.name) === name &&
          (entry.scope === dump ||
            entry.scope === dump + "." + candidate.name ||
            (design.kind === "kdb" && entry.scope === fsdbGenerateScope(dump))),
      );
      if (!binding) continue;
      const location = await design
        .resolve(scope + "." + name)
        .catch((error) => {
          if (!isMissingKdbDeclaration(error)) throw error;
          return undefined;
        });
      if (
        !location?.file ||
        location.instance !== scope
      )
        continue;
      const source = resolveBoundSource(
        location.file,
        path.dirname(design.path),
        viewer.document?.rtlBinding,
        mappings,
      );
      if (!matchesSignalDeclaration(candidate, host.file(source).toString(), location.line - 1)) continue;
      words.push({ id, array: signal, index, name, instance: scope });
      bindings.set(id++, binding);
    }
    return { words, bindings };
  }

  async function readTraceFields(
    viewer: V,
    trace: VideTrace,
    { instance, design }: Pick<WaveTraceResult, "instance" | "design">,
    graph: ReturnType<typeof buildTemporalTrace>,
    evidence: Awaited<ReturnType<typeof readTraceObservations>>,
    filename: string | undefined,
    operation?: AbortSignal,
  ) {
    const dumped = hasFsdbMembers(viewer) && design.packedStruct;
    const bindings = new Map<number, Signal>();
    const fields: RecordedTraceField[] = [];
    const observations: typeof evidence.observations = [];
    if (!dumped && !filename) return { fields, observations, bindings };
    const reached = new Set(graph.nodes.map(({ signal }) => signal));
    const signals = new Map(trace.signals.map((signal) => [signal.id, signal]));
    // Waveform words and execution log fields use separate ranges of IDs.
    let id =
      trace.signals.reduce((max, signal) => Math.max(max, signal.id + 1), 0) +
      64;
    const requested = new Map<string, RecordedTraceField>();
    function request(signalId: number, field: string) {
      const signal = signals.get(signalId);
      if (!signal?.declaration) return;
      const scope = signal.instance ?? instance;
      const key = signalId + ":" + field;
      if (!requested.has(key) && requested.size < 64)
        requested.set(key, {
          signal: signalId,
          field,
          id: id++,
          instance: scope,
          name: signal.name + "." + field,
        });
      return requested.get(key);
    }
    for (const { kind, targets, fieldRead, value } of trace.assignments) {
      if (kind !== "continuous" || !fieldRead || !targets.some((target) => reached.has(target))) continue;
      // A resolved selection already addresses the physical fragment.
      // A second, synthetic operand would lose its bit and upstream writers.
      const select = value?.op === "cast" ? value.args[3] : value;
      if (select?.op === "select" && select.args[0] === fieldRead.signal &&
          evidence.packedFragments?.get(fieldRead.signal)?.some(({ range }) =>
            range && range[0] === select.args[1] && range[1] === select.args[2])) continue;
      request(fieldRead.signal, fieldRead.field);
    }
    const ports = new Map<number, number[]>();
    for (const { target, source } of packedStructPorts(trace)) {
      const incoming = ports.get(target) ?? [];
      incoming.push(source);
      ports.set(target, incoming);
    }
    for (const { signal, field } of requested.values())
      for (const source of ports.get(signal) ?? []) request(source, field);
    if (dumped) {
      const layouts = new Map<number, Promise<BackendProtocol["kdbPackedStruct"]["result"]>>();
      const sourceMappings = host.workspace.getConfiguration("waveWorkbench", viewer.uri)
        .get<Record<string, string>>("sourcePathMappings");
      const layout = (id: number) => {
        let pending = layouts.get(id);
        if (!pending) {
          const signal = signals.get(id);
          pending = signal
            ? resolvePackedStruct(viewer, design, signal, traceSignalScope(signal, instance), sourceMappings)
            : Promise.resolve(null);
          layouts.set(id, pending);
        }
        return pending;
      };
      const directPorts = new Map<number, { id: number; source: number }[]>();
      for (const [id, assignment] of trace.assignments.entries()) {
        if (!isDirectTracePort(assignment)) continue;
        const target = assignment.targets[0];
        const linked = directPorts.get(target) ?? [];
        linked.push({ id, source: assignment.inputs[0].signal });
        directPorts.set(target, linked);
      }
      for (const field of requested.values()) {
        operation?.throwIfAborted();
        const leaves = await layout(field.signal);
        const member = leaves?.find(([name]) => name === field.field);
        if (!member) continue;
        const scopePath = traceSignalScope(signals.get(field.signal)!, instance);
        const full = dumpScope(viewer, scopePath) + "." + field.name;
        const binding = await findStructMember(viewer, full, member[1]);
        if (!binding) continue;
        bindings.set(field.id, binding);
        fields.push(field);
        for (const { id, source } of directPorts.get(field.signal) ?? []) {
          const upstream = await layout(source);
          // A packed assignment copies by position. Verify the member layout
          // before following the source under the same field name.
          if (!upstream || JSON.stringify(upstream) !== JSON.stringify(leaves)) continue;
          if (request(source, field.field)) (field.portAssignments ??= []).push(id);
        }
      }
      if (bindings.size) {
        const sampled = await readTraceObservations(viewer.backend, viewer.meta, bindings,
          evidence.historyEnd, evidence.historyStart, undefined, undefined, operation);
        observations.push(...sampled.observations);
      }
    }
    for (const { inputs, port } of trace.assignments)
      if (port?.fromField && inputs.length === 1)
        request(inputs[0].signal, port.fromField);
    for (const { signal, field } of requested.values())
      for (const source of ports.get(signal) ?? []) request(source, field);
    const selected = [...requested.values()].filter(({ id }) => !bindings.has(id));
    if (!filename || !selected.length) return { fields, observations, bindings };
    const recordings = await readExecutionEvidenceBatch(
      filename,
      viewer.uri.fsPath,
      evidence.scale,
      selected.map(({ instance: scope, name, field }) => ({
        instance: scope + "." + name.slice(0, -(field.length + 1)),
        signal: field,
      })),
      viewer.meta.start,
      evidence.tick,
      256,
      operation,
    );
    const start = BigInt(evidence.historyStart);
    const end = BigInt(evidence.historyEnd);
    for (const [index, recording] of recordings.entries()) {
      if (
        recording.observationCoverage?.status !== "complete" ||
        recording.waveformMatch !== "verified"
      )
        continue;
      const values = recording.events.flatMap(({ kind, tick, value }) =>
        kind === "signal-value-changed" && value !== undefined
          ? [{ tick, value }]
          : [],
      );
      const first = values[0];
      const latest = values.at(-1);
      if (
        !first ||
        !latest ||
        values.some(({ value }) => value.length !== first.value.length)
      )
        continue;
      const field = selected[index];
      const initial = values.findLast(({ tick }) => BigInt(tick) < start);
      const history = values.filter(
        ({ tick }) => BigInt(tick) >= start && BigInt(tick) <= end,
      );
      fields.push(field);
      observations.push({
        signal: field.id,
        waveformSignal: field.instance + "." + field.name,
        recordedSignal: undefined,
        value: latest.value,
        width: first.value.length,
        real: undefined,
        signed: undefined,
        projected: false,
        bit: undefined,
        range: undefined,
        status: "observed",
        initial,
        history,
        historyTruncated: false,
        historyLimitedToTransition: undefined,
        cursorSamples: undefined,
      });
    }
    return { fields, observations, bindings };
  }

  async function createStaticWalk(
    viewer: V,
    root: string,
    result: WaveTraceResult,
    direction: TraceDirection,
    options: TraceOptions,
    override?: TraceProjectSelection,
    assertActive?: () => void,
    retainCheckpoint = false,
  ) {
    const guard = await createContinuationGuard(
      viewer,
      result,
      undefined,
      undefined,
      retainCheckpoint,
    );
    const assertCurrent = async () => {
      assertActive?.();
      await guard.assertCurrent();
    };
    const compilationIdentity = (trace: VideTrace) =>
      trace.compilation &&
      JSON.stringify({
        ...trace.compilation,
        files: [...trace.compilation.files].sort(),
      });
    const compilation = compilationIdentity(result.trace);
    const run = (
      limit: number,
      operation: AbortSignal,
      deadline: AbortSignal,
      previous?: StaticWalk["segments"],
      requestProject?: TraceRequestProject,
      selected?: readonly string[],
    ) =>
      followStaticFrontier(
        root,
        result.trace,
        limit,
        operation,
        deadline,
        async (signal, abort) => {
          const cancellation = host.cancellation();
          const cancel = () => cancellation.cancel();
          abort.throwIfAborted();
          abort.addEventListener("abort", cancel, { once: true });
          try {
            const next = await focusWaveTrace(
              viewer,
              await traceWaveSignal(
                viewer,
                direction,
                signal,
                { ...options, allowUndumped: true },
                cancellation.token,
                override,
                result.buildManifest,
                requestProject,
              ),
              signal,
              direction,
            );
            // VIDE revisions are scoped to a language server process.
            const sameContext =
              next.analysisProject === result.analysisProject
                ? next.trace.revision === result.trace.revision
                : compilation !== undefined &&
                  compilationIdentity(next.trace) === compilation;
            if (!sameContext)
              throw new TraceContextChanged(
                "The RTL analysis context changed during continuation.",
              );
            return await bindStaticFrontier(viewer, next);
          } finally {
            abort.removeEventListener("abort", cancel);
            cancellation.dispose();
          }
        },
        assertCurrent,
        previous,
        selected,
        requestProject?.signalWalk,
      );
    return { run, assertCurrent, checkpoint: guard.checkpoint };
  }

  return {
    bindTraceObservations,
    bindStaticFrontier,
    focusWaveTrace,
    withElaboratedPackedRanges,
    traceSignedness,
    bindObservedTraceWords,
    readTraceFields,
    createStaticWalk,
  };
}

export type AnalysisBindings<V extends AnalysisView> = ReturnType<
  typeof createAnalysisBindings<V>
>;

export type TraceBindings = Awaited<
  ReturnType<AnalysisBindings<AnalysisView>["bindTraceObservations"]>
>;
