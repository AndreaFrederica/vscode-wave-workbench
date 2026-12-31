// SPDX-License-Identifier: MPL-2.0

import type { Backend } from "./backend";
import { findExactSignal, findSignal, normalName } from "./signal-lookup";
import type { Metadata, QueryResult, Signal } from "./shared/protocol";
import { unavailableTextSample } from "./shared/live-wave";
import { label, project } from "./shared/signals";
import {
  comparisonSelection, declaredNCompareClockGate, ncompareDefaultMaxErrorsPerSignal, packedCoordinateLayouts, packedCoordinateSelectionWidth,
  parseNCompareTimeRanges, zeroPeriodCondition,
  type AlignmentSide, type ComparisonGroup, type ComparisonOptions, type ComparisonTrigger, type NCompareRuleCheck,
} from "./wave-compare-project";
import { resolveComparisonPairs } from "./wave-compare-mapping";
import { findComparisonArray, findVhdlComparisonAggregate, vhdlAggregateShape, vhdlAggregateValue, type ComparisonArray } from "./wave-compare-array";
import { compileComparisonCondition, type ComparisonCondition } from "./wave-compare-condition";
import { evaluateTraceValue } from "./rtl-trace-values";
import { femtosecondsPerTick } from "./wave-time";

export { femtosecondsPerTick } from "./wave-time";

export type CompareSource = {
  backend: Backend;
  meta: Metadata;
  includeInitial?: boolean;
  firstPage?: { start: bigint; end: bigint; blocks: QueryResult; ordered?: boolean };
};
type CompareSignal = Signal & {
  slice?: { offset: number; width: number } | { offsets: number[]; width: number };
  members?: ComparisonArray["members"];
  declaration?: string;
  vhdlAggregate?: true;
};

async function findPackedRecord(backend: Backend, name: string, width: number,
  range?: readonly [number, number], noCase = false) {
  const signal = await findExactSignal(backend, name, noCase);
  if (!signal?.supported || signal.width !== width || signal.real || signal.text) return;
  const declared = signal.packedRange ??
    (/\[\s*-?\d+\s*:\s*-?\d+\s*\]$/.test(signal.name) ? comparisonSelection(signal.name).range : undefined);
  if (range && declared && (declared[0] !== range[0] || declared[1] !== range[1])) return;
  return signal;
}

export type PackedWaveFragment = { signal: Signal; offset: number };

export async function findPackedFragments(backend: Backend, name: string, dimensions: [number, number][],
  operation?: AbortSignal) {
  const pieces: PackedWaveFragment[] = [];
  await visit(name, 0, 0, packedCoordinateSelectionWidth(dimensions, 0));
  return pieces;

  async function visit(path: string, depth: number, offset: number, width: number) {
    operation?.throwIfAborted();
    const range = depth === dimensions.length - 1 ? dimensions[depth] : undefined;
    const signal = await findPackedRecord(backend, path, width, range);
    if (signal) {
      pieces.push({ offset, signal });
      return;
    }
    const bounds = dimensions[depth];
    if (!bounds) return;
    const [left, right] = bounds;
    const count = Math.abs(right - left) + 1;
    const stride = width / count;
    const step = left >= right ? 1 : -1;
    for (let index = 0; index < count; index++) {
      await visit(path + "[" + (right + index * step) + "]", depth + 1, offset + index * stride, stride);
    }
  }
}

export async function findComparisonSignal(backend: Backend, name: string, noCase = false): Promise<CompareSignal> {
  const { name: base, range, bits, coordinates } = comparisonSelection(name);
  if (coordinates) {
    const { dimensions, points } = coordinates;
    if (!dimensions) throw Error("Packed comparison dimensions are unavailable: " + name);
    const point = points[0];
    const layouts = points.length === 1 && packedCoordinateLayouts(dimensions, point);
    if (!layouts)
      throw Error("Invalid packed comparison coordinate: " + name);
    for (const { prefix, width, offset } of layouts.reverse()) {
      const indices = point.slice(0, prefix).map(value => "[" + value + "]").join("");
      const inner = prefix === point.length - 1 ? dimensions.at(-1) : undefined;
      const signal = await findPackedRecord(backend, base + indices, width, inner, noCase);
      if (signal) return { ...signal, width: 1, sourceWidth: signal.width, bitOffset: offset };
    }
    const scalar = await findPackedRecord(backend, base + point.map(value => "[" + value + "]").join(""),
      1, undefined, noCase);
    if (scalar) return { ...scalar, sourceWidth: 1, bitOffset: 0 };
    throw Error("Packed comparison coordinate is unavailable: " + name);
  }
  const isRange = /\[\s*-?\d+\s*:\s*-?\d+\s*\]$/.test(name);
  const lookup = bits || isRange ? base : name;
  let signal: Signal;
  try {
    signal = await findSignal(backend, lookup, ".", noCase);
  } catch (error) {
    if (bits || comparisonSignalIssue(error as Error) !== "missingSignal") throw error;
    const array = await findVhdlComparisonAggregate(backend, name, noCase) ??
      await findComparisonArray(backend, lookup, noCase);
    if (!array || isRange && (noCase ? array.declaration.toLowerCase() !== name.toLowerCase() :
      array.declaration !== name)) throw error;
    return array;
  }
  if (!bits && !isRange) return signal;
  const declared = signal.packedRange ??
    comparisonSelection(signal.name).range ?? [signal.width - 1, 0];
  const direction = declared[0] >= declared[1] ? 1 : -1;
  if (bits) {
    const offsets = bits.map(index => (index - declared[1]) * direction);
    if (signal.real || signal.text || new Set(bits).size !== bits.length ||
        offsets.some(offset => !Number.isSafeInteger(offset) || offset < 0 || offset >= signal.width))
      throw Error("Invalid packed comparison slice: " + name);
    return { ...signal, width: bits.length, slice: { offsets, width: signal.width } };
  }
  const [left, right] = range!;
  const start = (right - declared[1]) * direction;
  const end = (left - declared[1]) * direction;
  if (signal.real || signal.text || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
    start < 0 || end < start || end >= signal.width)
    throw Error("Invalid packed comparison slice: " + name);
  return {
    ...signal, width: end - start + 1,
    slice: { offset: start, width: signal.width },
  };
}

export async function comparisonWaveSignal(backend: Backend, endpoint: string) {
  if (!comparisonSelection(endpoint).coordinates) return endpoint;
  const signal = await findComparisonSignal(backend, endpoint);
  return [signal.scope, label(signal)].filter(Boolean).join(".");
}

export async function comparisonWaveSignals(backend: Backend, endpoint: string) {
  const selection = comparisonSelection(endpoint);
  if (!selection.coordinates && !selection.bits && !await findExactSignal(backend, endpoint)) {
    const array = await findVhdlComparisonAggregate(backend, endpoint) ??
      await findComparisonArray(backend, selection.range ? selection.name : endpoint);
    if (array && (!selection.range || array.declaration === endpoint))
      return array.members.map(member => normalName(member.scope + "." + member.name, "."));
  }
  const name = await comparisonWaveSignal(backend, endpoint);
  return selection.bits?.map(bit => selection.name + "[" + bit + "]") ?? [name];
}

export function comparisonSignalIssue(error: Error) {
  if (error.message.startsWith("Dumped signal not found:")) return "missingSignal";
  if (error.message.startsWith("Ambiguous dumped signal:")) return "ambiguousSignal";
  if (error.message.startsWith("Invalid packed comparison slice:")) return "invalidSlice";
  if (error.message.startsWith("Invalid packed comparison coordinate:")) return "invalidCoordinate";
  if (error.message.startsWith("Packed comparison coordinate is unavailable:")) return "unavailableCoordinate";
  if (error.message.startsWith("Packed comparison dimensions are unavailable:")) return "coordinateDimensionsUnavailable";
  if (error.message.startsWith("Comparison array exceeds the element limit:")) return "arrayElementLimit";
  if (error.message.startsWith("Comparison array declaration is ambiguous:")) return "ambiguousArrayDeclaration";
  return undefined;
}

function canonicalEndpoint(endpoint: string, signal: CompareSignal) {
  const name = normalName(signal.scope + "." + signal.name, ".");
  if (endpoint.toLowerCase().startsWith(name.toLowerCase()))
    return name + endpoint.slice(name.length);
  return endpoint;
}

async function findCandidate(backend: Backend, pair: ComparisonOptions["pairs"][number]) {
  for (const alternative of pair.candidateAlternatives ?? []) {
    try {
      const signal = await findComparisonSignal(backend, alternative.name, alternative.noCase);
      return { name: canonicalEndpoint(alternative.name, signal), signal };
    } catch (error) {
      if (comparisonSignalIssue(error as Error) !== "missingSignal") throw error;
    }
  }
  const signal = await findComparisonSignal(backend, pair.candidate, pair.noCase);
  return { name: pair.noCase ? canonicalEndpoint(pair.candidate, signal) : pair.candidate, signal };
}
export interface ComparisonDifference {
  pair: number;
  startFs: string;
  endFsExclusive: string;
  referenceTick: string;
  candidateTick: string;
  referenceSampleFs?: string;
  candidateSampleFs?: string;
  candidateStartFs?: string;
  candidateEndFsExclusive?: string;
  referenceValue: string;
  candidateValue: string;
  cycle?: number;
  window?: number;
  orderedChanges?: { reference: string[]; candidate: string[] };
  /** Zero denotes the value entering that side's reported tick. */
  changeOrders?: Partial<Record<"reference" | "candidate", number>>;
  nativeChangeEvidence?: Record<"reference" | "candidate", NativeChangeEvidence>;
  nativeOutOfWindowValues?: NativeOutOfWindowValue[];
  nativeCode?: 510 | 511 | 512 | 513;
}

export interface NativeOutOfWindowValue {
  side: "reference" | "candidate";
  anchorFs: string;
  anchorValue: string;
  reportedValue: string;
  windowEndFs: string;
  recordedFs: string;
}

export type NativeChangeEvidence =
  | { status: "matched"; order: number }
  | { status: "ambiguous"; orders: number[] }
  | { status: "valueNotRecorded" }
  | { status: "unavailable"; reason: string };

export interface StabilityViolation {
  pair: number;
  side: "reference" | "candidate";
  kind: "setup" | "hold" | "cycle";
  window?: number;
  sampleFs?: string;
  startFs: string;
  endFs: string;
  changeFs?: string;
  changeTick?: string;
  startTick?: string;
}

export interface ConditionExhaustion {
  pair: number;
  side: "reference" | "candidate";
  window?: number;
  startFs: string;
  endFs: string;
  startTick: string;
}

type TimedValue = { time: bigint; value: string | undefined };
type ClockSetupReplay = {
  hold: bigint;
  secondarySetup: bigint;
  initialWindowEmpty: boolean;
  readFirstOpening?: boolean;
  readLaterOpenings?: boolean;
  coarseCandidateRecovery?: boolean;
};
type ClockReplayWindow = TimeWindow & { sample: bigint; cycle?: number };

export function digitalValue(raw: string | undefined, descriptor: CompareSignal) {
  if (descriptor.slice) {
    if (!raw || !/^[01xzuwlh-]+$/i.test(raw) || raw.length > descriptor.slice.width)
      return undefined;
    const bits = raw.toLowerCase().padStart(descriptor.slice.width, /^[xz]/i.test(raw) ? raw[0].toLowerCase() : "0");
    if ("offsets" in descriptor.slice)
      return descriptor.slice.offsets.map(offset => bits[bits.length - 1 - offset]).join("");
    const end = bits.length - descriptor.slice.offset;
    return bits.slice(end - descriptor.width, end);
  }
  const value = project(raw, descriptor)?.toLowerCase();
  if (!value || !/^[01xzuwlh-]+$/.test(value) || value.length > descriptor.width)
    return undefined;
  return value.padStart(descriptor.width, /^[xz]/.test(value) ? value[0] : "0");
}

function comparisonValue(raw: string | undefined, descriptor: CompareSignal) {
  if (descriptor.text) return raw === unavailableTextSample ? undefined : raw;
  return digitalValue(raw, descriptor);
}

export async function* readSignalEvents(
  source: CompareSource,
  descriptor: CompareSignal,
  start: bigint,
  end: bigint,
  operation: AbortSignal,
  ordered = false,
  limit = 4096,
): AsyncGenerator<[bigint, string]> {
  ordered &&= source.meta?.supportsOrderedHistory !== false;
  if (descriptor.members) {
    const members = descriptor.members;
    const events = members.map(signal => readSignalEvents(source, signal, start, end, operation, ordered, limit));
    const values: (string | undefined)[] = members.map(() => undefined);
    try {
      const next = await Promise.all(events.map(iterator => iterator.next()));
      for (;;) {
        operation.throwIfAborted();
        let tick: bigint | undefined;
        for (const head of next)
          if (!head.done && (tick === undefined || head.value[0] < tick)) tick = head.value[0];
        if (tick === undefined) return;
        do {
          await Promise.all(next.map(async (head, index) => {
            while (!head.done && head.value[0] === tick) {
              const value = digitalValue(head.value[1], members[index]);
              const changed = values[index] !== value;
              values[index] = value;
              head = await events[index].next();
              // nCompare assembles array values by each member's change ordinal
              // within the tick, holding a member once it has no more changes.
              if (ordered && changed) break;
            }
            next[index] = head;
          }));
          if (values.every(value => value !== undefined)) {
            const value = values.join("");
            // Verdi compares aggregate members using the low two bits of each IEEE 1164 code.
            yield [tick, descriptor.vhdlAggregate ? vhdlAggregateValue(value) : value];
          }
        } while (ordered && next.some(head => !head.done && head.value[0] === tick));
      }
    } finally {
      await Promise.all(events.map(iterator => iterator.return(undefined)));
    }
  }
  for await (const [tick, value] of readSignalEventRecords(source, descriptor, start, end, operation, ordered, limit))
    yield [tick, value];
}

export async function* readSignalEventRecords(
  source: CompareSource, descriptor: Signal, start: bigint, end: bigint, operation: AbortSignal,
  ordered: boolean, limit = 4096, includeSequence = false,
): AsyncGenerator<[bigint, string, number | null | undefined]> {
  let firstPage = true;
  const page = source.firstPage;
  let prefetched = !includeSequence && page?.start === start && page.end === end &&
      (page.ordered ?? false) === ordered
    ? page.blocks[descriptor.id] : undefined;
  while (start <= end) {
    operation.throwIfAborted();
    const block = prefetched ?? (await source.backend.request("query", {
      signals: [descriptor.id],
      start: String(start),
      end: String(end),
      limit,
      preserveSameTick: ordered,
      rawLogic: true,
      ...(includeSequence && { includeEventSequence: true }),
    }))[descriptor.id];
    prefetched = undefined;
    operation.throwIfAborted();
    if (!block) throw Error("Missing signal query result.");
    const last = block.events.at(-1);
    const boundary = block.truncated && last ? BigInt(last[0]) : undefined;
    // Read the tail tick again to avoid dropping part of a same-tick sequence.
    if (block.truncated && (boundary === undefined || boundary <= start)) {
      if (limit < 100000) {
        limit = Math.min(100000, limit * 4);
        continue;
      }
      throw Error("Signal history could not advance past tick " + start + ".");
    }
    if (firstPage && source.includeInitial && block.initial !== undefined)
      yield [BigInt(source.meta.start), block.initial, undefined];
    for (const [index, [key, value]] of block.events.entries()) {
      if (!ordered && block.events[index + 1]?.[0] === key) continue;
      const tick = BigInt(key);
      if (
        (tick >= start || firstPage) &&
        (boundary === undefined || tick < boundary)
      )
        yield [tick, value, block.eventSequence?.[index]];
    }
    if (boundary === undefined) return;
    firstPage = false;
    start = boundary;
  }
}

async function* physicalEvents(
  source: CompareSource,
  descriptor: Signal,
  start: bigint,
  end: bigint,
  tickFs: bigint,
  offset: bigint,
  operation: AbortSignal,
  ordered: boolean,
): AsyncGenerator<TimedValue> {
  for await (const [tick, raw] of readSignalEvents(
    source,
    descriptor,
    (start - offset) / tickFs,
    (end - offset) / tickFs,
    operation,
    ordered,
  ))
    yield {
      time: tick * tickFs + offset,
      value: comparisonValue(raw, descriptor),
    };
}

export async function nativeOutOfWindowValue(source: CompareSource, endpoint: string, anchor: bigint,
  windowEnd: bigint, reported: string, operation: AbortSignal) {
  const scale = femtosecondsPerTick(source.meta.scale);
  const start = BigInt(source.meta.start) * scale;
  const end = BigInt(source.meta.end) * scale;
  if (min(anchor, windowEnd) < start || anchor > end || windowEnd >= end || anchor % scale)
    return;
  const descriptor = await findComparisonSignal(source.backend, endpoint);
  if (anchor > windowEnd) {
    // A reopened gate can move the report anchor beyond the selected range.
    // Read the actual anchor value and the first change after the selection.
    const anchorValue = await heldValue(valueChanges(
      physicalEvents(source, descriptor, anchor, anchor, scale, 0n, operation, false)));
    if (anchorValue === undefined) return;
    for await (const { time, value } of valueChanges(
      physicalEvents(source, descriptor, windowEnd, end, scale, 0n, operation, false))) {
      if (time <= windowEnd) continue;
      if (value === reported)
        return { anchorFs: String(anchor), anchorValue, reportedValue: reported,
          windowEndFs: String(windowEnd), recordedFs: String(time) };
      return;
    }
    return;
  }
  let anchorValue: string | undefined;
  for await (const { time, value } of physicalEvents(source, descriptor, anchor, end, scale, 0n, operation, false)) {
    if (value === undefined) return;
    if (time <= anchor) {
      anchorValue = value;
      continue;
    }
    if (anchorValue === undefined || anchorValue === reported) return;
    if (value === anchorValue) continue;
    if (time > windowEnd && value === reported)
      return { anchorFs: String(anchor), anchorValue, reportedValue: reported,
        windowEndFs: String(windowEnd), recordedFs: String(time) };
    return;
  }
}

async function* compareToleranceEdges(
  reference: AsyncGenerator<TimedValue>,
  candidate: AsyncGenerator<TimedValue>,
  bounds: { start: bigint; end: bigint },
  scales: { reference: bigint; candidate: bigint; offset: bigint },
  options: ComparisonOptions & DigitalMatchOptions,
  ordered: boolean,
  operation: AbortSignal,
  condition?: ConditionChange[],
  earlierOpeningSides?: ReadonlyMap<bigint, 0 | 1>,
  retainAcrossConditions = false,
  clockSetup?: ClockSetupReplay,
  readOpeningPredecessor = false,
) {
  const early = BigInt(options.edgeTolerance?.earlyFs ?? "0");
  const late = BigInt(options.edgeTolerance?.lateFs ?? "0");
  const { start, end } = bounds;
  let left: string | undefined;
  let right: string | undefined;
  let leftTime = start;
  let rightTime = start;
  let leftOrder = 0;
  let rightOrder = 0;
  let active: {
    leftTime: bigint;
    rightTime: bigint;
    left: string;
    right: string;
    changeOrders?: ComparisonDifference["changeOrders"];
  } | undefined;
  const row = (state: NonNullable<typeof active>, finish: bigint) => ({
    startFs: String(state.leftTime),
    endFsExclusive: String(max(state.leftTime, finish)),
    candidateStartFs: String(state.rightTime - scales.offset),
    candidateEndFsExclusive: String(max(state.rightTime, finish) - scales.offset),
    referenceTick: String(state.leftTime / scales.reference),
    candidateTick: String((state.rightTime - scales.offset) / scales.candidate),
    referenceValue: state.left,
    candidateValue: state.right,
    ...(state.changeOrders && { changeOrders: state.changeOrders }),
  });
  const deferred: ReturnType<typeof row>[] = [];
  let firstWindowMismatch: { left: string; right: string } | undefined;
  let comparedMismatch = false;
  let recoveredMismatch = false;
  try {
    let [a, b] = await Promise.all([reference.next(), candidate.next()]);
    // Keep the first in-window transition when a predecessor supplies the initial value.
    while (!a.done && (a.value.time < start || a.value.time === start && (!ordered || left === undefined))) {
      left = a.value.value;
      a = await reference.next();
    }
    while (!b.done && (b.value.time < start || b.value.time === start && (!ordered || right === undefined))) {
      right = b.value.value;
      b = await candidate.next();
    }
    let time = start;
    let missing = false;
    let atWindowEntry = true;
    let gateIndex = 0;
    let gateActive = false;
    let gateOpening = start;
    let gateCount = Number(clockSetup?.initialWindowEmpty ?? false);
    let suspendedAt: bigint | undefined;
    let advanceEarlierSide: 0 | 1 | undefined;
    for (;;) {
      operation.throwIfAborted();
      while (!a.done && a.value.value === left) a = await reference.next();
      while (!b.done && b.value.value === right) b = await candidate.next();
      const referenceEdge = a.done ? undefined : a.value;
      const candidateEdge = b.done ? undefined : b.value;
      const aTime: bigint = referenceEdge?.time ?? end + 1n;
      const bTime: bigint = candidateEdge?.time ?? end + 1n;
      const wasEnabled = gateActive;
      const previousOpening = gateOpening;
      const previousGateCount = gateCount;
      let gateClosed = false;
      while (condition && gateIndex < condition.length && condition[gateIndex].time <= time) {
        const gate = condition[gateIndex++];
        gateActive = gate.active;
        if (gateActive) {
          gateOpening = gate.time;
          gateCount++;
        } else gateClosed = true;
      }
      const gateTime = condition?.[gateIndex]?.time ?? end + 1n;
      const enabled = !condition || gateActive;
      if (clockSetup && comparedMismatch && !recoveredMismatch && left !== undefined && right !== undefined &&
          sameValue(left, right, options)) recoveredMismatch = true;
      if (firstWindowMismatch && (firstWindowMismatch.left !== left || firstWindowMismatch.right !== right))
        firstWindowMismatch = undefined;
      if (deferred.length) {
        const first = deferred[0];
        if (first.referenceValue !== left || first.candidateValue !== right) {
          yield* deferred;
          deferred.length = 0;
        }
      }
      if (active && clockSetup && wasEnabled && gateClosed) {
        // Keep the original spans until recovery or the final close. A run
        // that is still mismatched at the final close can use one report row.
        const terminal = !enabled && gateTime > end;
        const unchanged = active.left === left && active.right === right;
        const anchored = active.leftTime === previousOpening && active.rightTime === previousOpening;
        const carry = unchanged && (clockSetup.hold > 0n || ordered && anchored);
        const firstWindow = previousGateCount === 1;
        const changedInFirstWindow = firstWindow && max(leftTime, rightTime) >= previousOpening;
        if (!ordered && firstWindow && unchanged && max(leftTime, rightTime) > start)
          firstWindowMismatch = { left: active.left, right: active.right };
        if (terminal && unchanged && deferred.length) {
          yield { ...deferred[0], endFsExclusive: String(time), candidateEndFsExclusive: String(time - scales.offset) };
          deferred.length = 0;
          active = undefined;
        } else {
          const canCarry = carry && !recoveredMismatch && !terminal && (!enabled || ordered) &&
            !firstWindowMismatch && !changedInFirstWindow;
          const difference = row(active, time);
          if (canCarry) deferred.push(difference);
          else {
            yield* deferred;
            deferred.length = 0;
            yield difference;
          }
          active = undefined;
        }
      }
      if (active && suspendedAt !== undefined && (enabled || time !== suspendedAt &&
          (active.left !== left || active.right !== right))) {
        if (active.left !== left || active.right !== right) {
          yield row(active, suspendedAt);
          active = undefined;
        }
        suspendedAt = undefined;
      }
      // At the window boundary, compare the state after the first recorded transition.
      if (!ordered || !atWindowEntry || min(aTime, bTime) > start || readOpeningPredecessor) {
        if (enabled && (left === undefined || right === undefined)) missing = true;
        if (enabled && left !== undefined && right !== undefined && !sameValue(left, right, options)) {
          // With no hold, the first seek and the next zero-setup secondary
          // clock can report changes within the setup interval. Later windows
          // compare the values held at the projected opening.
          if (!active && (!clockSetup || clockSetup.hold > 0n || time === gateOpening ||
              gateCount === 1 || gateCount === 2 && clockSetup.secondarySetup === 0n)) {
            comparedMismatch = true;
            const changeOrders = {
              reference: leftTime >= time ? leftOrder : 0,
              candidate: rightTime >= time ? rightOrder : 0,
            };
            active = {
              left, right, leftTime: max(time, leftTime), rightTime: max(time, rightTime),
              ...(ordered && (changeOrders.reference || changeOrders.candidate) && { changeOrders }),
            };
          }
        } else if (active && !enabled && retainAcrossConditions && gateTime <= end) {
          suspendedAt ??= time;
        } else if (active && suspendedAt === undefined) {
          yield row(active, enabled ? max(leftTime, rightTime) : time);
          active = undefined;
        }
      }
      atWindowEntry = false;
      time = min(min(aTime, bTime), gateTime);
      if (time > end) break;
      const advanceOnly = advanceEarlierSide !== undefined && earlierOpeningSides?.has(time) &&
        (advanceEarlierSide === 0 ? aTime : bTime) === time ? advanceEarlierSide : undefined;
      // Compare the first changes together, then advance the side whose
      // condition was already open by one change before resuming normal pairing.
      advanceEarlierSide = gateTime === time && aTime === time && bTime === time
        ? earlierOpeningSides?.get(time) : undefined;
      const delta = bTime - aTime;
      // Both sides establish their starting value at the window boundary.
      const canShift = time < gateTime && (!ordered || time > start || delta === 0n);
      const paired = referenceEdge?.value !== undefined && candidateEdge?.value !== undefined &&
        aTime <= end && bTime <= end && canShift && delta >= -early && delta <= late &&
        sameValue(referenceEdge.value, candidateEdge.value, options);
      if (advanceOnly !== 1 && referenceEdge && (paired || aTime === time)) {
        leftOrder = leftTime === aTime ? leftOrder + 1 : 1;
        left = referenceEdge.value;
        leftTime = aTime;
        a = await reference.next();
      }
      if (advanceOnly !== 0 && candidateEdge && (paired || bTime === time)) {
        rightOrder = rightTime === bTime ? rightOrder + 1 : 1;
        right = candidateEdge.value;
        rightTime = bTime;
        b = await candidate.next();
      }
    }
    yield* deferred;
    if (active) yield row(active, suspendedAt ?? end);
    return missing;
  } finally {
    await Promise.all([reference.return(undefined), candidate.return(undefined)]);
  }
}

async function* replayClockWindows(
  reference: AsyncGenerator<TimedValue>,
  candidate: AsyncGenerator<TimedValue>,
  windows: ClockReplayWindow[],
  selectionStart: bigint,
  scales: { reference: bigint; candidate: bigint; offset: bigint },
  options: ComparisonOptions & DigitalMatchOptions,
  ordered: boolean,
  operation: AbortSignal,
  clockSetup: ClockSetupReplay,
  readsPackedRecord: boolean,
) {
  const sources = [reference, candidate];
  const buffers: TimedValue[][] = [[], []];
  const reportScale = max(scales.reference, scales.candidate);
  const orderedPackedSetupOnly = ordered && readsPackedRecord && clockSetup.hold === 0n;
  type EdgeDifference = Omit<ComparisonDifference, "pair">;
  let preceding: { rows: EdgeDifference[]; recovered: EdgeDifference[]; unreadChanges: boolean } | undefined;
  let missing = false;
  try {
    const next = await Promise.all(sources.map(source => source.next()));
    for (const [index, bounds] of windows.entries()) {
      operation.throwIfAborted();
      // Retain one predecessor and the events still visible to the next
      // aperture. A change in the overlap is compared in both clock windows.
      const previousBounds = windows[index - 1];
      const preserveGap = ordered && readsPackedRecord && clockSetup.hold > 0n &&
        previousBounds && previousBounds.end < bounds.start;
      const keepFrom = min(preserveGap ? previousBounds.end : bounds.start, windows[index + 1]?.start ?? bounds.start);
      const cycle = (bounds.cycle ?? index) + Number(clockSetup.initialWindowEmpty);
      const heldOnly = (cycle === 0 ? clockSetup.readFirstOpening : clockSetup.readLaterOpenings) ||
        clockSetup.hold === 0n && (cycle > 1 || cycle === 1 && clockSetup.secondarySetup > 0n);
      const through = heldOnly ? bounds.start : bounds.end;
      const checkOpeningPulse = heldOnly && orderedPackedSetupOnly;
      const readThrough = checkOpeningPulse || clockSetup.coarseCandidateRecovery ? bounds.end : through;
      await Promise.all(sources.map(async (source, side) => {
        const buffer = buffers[side];
        let first = 0;
        while (buffer[first + 1]?.time < keepFrom) first++;
        buffer.splice(0, first);
        while (!next[side].done && next[side].value.time <= readThrough) {
          const event = next[side].value;
          if (event.time < keepFrom) buffer[0] = event;
          else buffer.push(event);
          next[side] = await source.next();
        }
      }));
      const openingGolden = clockSetup.coarseCandidateRecovery
        ? buffers[0].findLast(event => event.time <= bounds.start)?.value : undefined;
      const recovery = openingGolden === undefined ? undefined :
        buffers[1].find(event => event.time > bounds.start && event.time < bounds.end &&
          (event.time - scales.offset) % scales.reference === 0n && event.value !== undefined &&
          sameValue(openingGolden, event.value, options));
      const events = buffers.map((buffer, side) => (async function* () {
        for (const event of buffer) {
          if (heldOnly && side === 1 && event === recovery) {
            // The coarse golden cursor reads this recovery at its next tick.
            const time = min(bounds.end, -floorToTick(-event.time, scales.reference));
            yield { ...event, time };
            break;
          } else if (event.time <= through) yield event;
        }
      })());
      const opensAfterUnreadPulse = preserveGap && buffers.some(buffer => {
        const opening = buffer.findLast(event => event.time < bounds.start);
        return opening && buffer.some(event => event.time === previousBounds.end && event.value === opening.value) &&
          buffer.some(event => event.time === bounds.start && event.value !== opening.value);
      });
      const readOpeningPredecessor = readsPackedRecord && !heldOnly && previousBounds && bounds.start > selectionStart &&
        (previousBounds.end > bounds.start || opensAfterUnreadPulse);
      const condition = [{ time: bounds.start, active: true }, { time: bounds.end, active: false }];
      const rows = compareToleranceEdges(events[0], events[1], bounds, scales, options, ordered, operation,
        condition, undefined, false, undefined, readOpeningPredecessor);
      try {
        const nextReportTick = floorToTick(bounds.start, reportScale) + reportScale;
        const advancesInOpeningTick = () => buffers.some(buffer =>
          buffer.some(event => bounds.start < event.time && event.time < nextReportTick));
        const current = {
          rows: [] as EdgeDifference[],
          recovered: [] as EdgeDifference[],
          unreadChanges: next.some(event => !event.done) || buffers.some(buffer => buffer.at(-1)?.time === bounds.end),
        };
        let row = await rows.next();
        if (row.done !== true && row.value.startFs === String(bounds.start) && row.value.endFsExclusive === row.value.startFs &&
            row.value.candidateEndFsExclusive === row.value.candidateStartFs) {
          const opening = row.value;
          row = await rows.next();
          // Keep the opening record when the following mismatch recovers in
          // the window or the packed cursor advances again inside this tick.
          if (opensAfterUnreadPulse || row.done !== true &&
              (advancesInOpeningTick() || BigInt(row.value.endFsExclusive) < bounds.end))
            current.rows.push(opening);
        }
        const lastWindow = index === windows.length - 1;
        let openingPulse: EdgeDifference | undefined;
        while (row.done !== true) {
          const difference = row.value;
          if (!heldOnly && recovery && BigInt(difference.candidateEndFsExclusive) + scales.offset === recovery.time) {
            const close = min(bounds.end, -floorToTick(-recovery.time, scales.reference));
            difference.endFsExclusive = String(close);
            difference.candidateEndFsExclusive = String(close - scales.offset);
          }
          const closingOpeningPulse = checkOpeningPulse && difference.changeOrders &&
            buffers.some((buffer, side) => {
              const previous = buffer.findLast(event => event.time < bounds.start);
              if (previous?.value === undefined) return false;
              const otherValue = side === 0 ? difference.candidateValue : difference.referenceValue;
              if (buffers[1 - side].some(event =>
                event.time > bounds.start && event.time <= bounds.end && event.value !== otherValue)) return false;
              return sameValue(previous.value, otherValue, options) && buffer.some(event =>
                event.value !== undefined && event.time > bounds.start && event.time <= bounds.end &&
                sameValue(event.value, otherValue, options));
            });
          if (closingOpeningPulse) openingPulse = difference;
          else current.rows.push(difference);
          row = await rows.next();
        }
        missing ||= row.value;
        if (preceding) {
          const precedingBounds = windows[index - 1];
          const held = preceding.rows.at(-1);
          const followsOverlappingSetup = checkOpeningPulse && index > 1 &&
            windows[index - 2].end > precedingBounds.start && precedingBounds.end < bounds.start;
          if (held && followsOverlappingSetup && held.endFsExclusive === String(precedingBounds.end)) {
            const values = [held.referenceValue, held.candidateValue];
            if (openingPulse?.referenceValue === values[0] && openingPulse.candidateValue === values[1]) {
              preceding.rows.pop();
            } else if (current.rows.length === 0 && buffers.some((buffer, side) => {
              const before = buffer.findLast(event => event.time < bounds.start);
              const at = buffer.findLast(event => event.time === bounds.start);
              const peer = buffers[1 - side];
              const resumes = buffer.findIndex(event => event.time > bounds.start &&
                event.time <= bounds.end && event.value === values[side]);
              return before?.value === values[side] && at?.value !== undefined &&
                sameValue(at.value, values[1 - side], options) &&
                peer.findLast(event => event.time <= bounds.start)?.value === values[1 - side] &&
                !peer.some(event => event.time > bounds.start && event.time <= bounds.end &&
                  event.value !== values[1 - side]) && resumes >= 0 &&
                (advancesInOpeningTick() || buffer.some((event, at) => at > resumes && event.time <= bounds.end &&
                  event.value !== undefined && sameValue(event.value, values[1 - side], options)));
            })) {
              // The held difference belongs to the next clock when that
              // opening samples the recovery immediately before a new pulse.
              preceding.rows.pop();
              current.rows.push({ ...held, startFs: String(bounds.start), endFsExclusive: String(bounds.end),
                candidateStartFs: String(bounds.start - scales.offset), candidateEndFsExclusive: String(bounds.end - scales.offset),
                referenceTick: String(bounds.start / scales.reference), candidateTick: String((bounds.start - scales.offset) / scales.candidate),
                changeOrders: undefined });
            }
          }
          // An aperture can reread several already completed transitions.
          // Discard only the prefix that the preceding read resolved.
          const orderedPackedRecovery = ordered && readsPackedRecord && clockSetup.hold > 0n &&
            current.rows.length > 0 && BigInt(current.rows.at(-1)!.candidateEndFsExclusive) < precedingBounds.end;
          const canReuseRecovery = lastWindow || index > 1 && (!readsPackedRecord && !preceding.unreadChanges ||
            ordered && readsPackedRecord && current.rows.length === 1) || orderedPackedRecovery;
          let recoveredPrefix = 0;
          let previousRow = 0;
          if (canReuseRecovery) {
            const resolved = preceding.recovered.concat(preceding.rows);
            for (const opening of current.rows) {
              const startsAtOpening = opening.startFs === String(bounds.start) &&
                opening.candidateStartFs === String(bounds.start);
              const match = resolved.findIndex((previous, at) =>
                at >= previousRow &&
                previous.referenceValue === opening.referenceValue && previous.candidateValue === opening.candidateValue &&
                previous.endFsExclusive === opening.endFsExclusive &&
                previous.candidateEndFsExclusive === opening.candidateEndFsExclusive &&
                BigInt(previous.candidateEndFsExclusive) < precedingBounds.end &&
                (startsAtOpening && BigInt(previous.startFs) < bounds.start ||
                  !lastWindow && previous.startFs === opening.startFs && previous.candidateStartFs === opening.candidateStartFs));
              if (match < 0) break;
              recoveredPrefix++;
              previousRow = match + 1;
            }
          }
          current.recovered = current.rows.splice(0, recoveredPrefix);
          const previous = preceding.rows.at(-1);
          const opening = current.rows[0];
          if (previous && opening && previous.referenceValue === opening.referenceValue &&
              previous.candidateValue === opening.candidateValue) {
            const sameStart = previous.startFs === opening.startFs &&
              previous.candidateStartFs === opening.candidateStartFs;
            const startsAtOpening = opening.startFs === String(bounds.start) &&
              opening.candidateStartFs === String(bounds.start);
            const reachesPreviousClose = previous.endFsExclusive === String(precedingBounds.end);
            const reachesCurrentClose = opening.endFsExclusive === String(bounds.end);
            if (!preceding.unreadChanges && reachesPreviousClose && reachesCurrentClose) {
              if (startsAtOpening && (lastWindow || index > 1)) {
                // No recording event distinguishes the terminal spans.
                // A single recovery of an opening held value can retain
                // that opening as the anchor of a continuing packed report.
                const earlier = preceding.rows[0];
                const sameValues = (row: EdgeDifference) => row.referenceValue === previous.referenceValue &&
                  row.candidateValue === previous.candidateValue;
                const heldOpening = preceding.rows.length === 2 &&
                  !earlier.changeOrders && earlier.startFs === String(precedingBounds.start) &&
                  earlier.candidateStartFs === String(precedingBounds.start) && sameValues(earlier);
                const usesEarlierAnchor = ordered && readsPackedRecord &&
                  (heldOpening || precedingBounds.end >= bounds.sample && preceding.rows.every(sameValues));
                const anchor = usesEarlierAnchor ? earlier : previous;
                current.rows[0] = { ...anchor, endFsExclusive: opening.endFsExclusive,
                  candidateEndFsExclusive: opening.candidateEndFsExclusive };
                if (usesEarlierAnchor) preceding.rows.length = 0;
                else preceding.rows.pop();
              } else if (sameStart && BigInt(previous.startFs) > precedingBounds.start &&
                  precedingBounds.end < bounds.end) {
                // Both windows saw the same final transition. Keep the
                // longer report before checking the next aperture.
                preceding.rows.pop();
              }
            }
          }
          yield* preceding.rows;
        }
        if ((clockSetup.hold > 0n || orderedPackedSetupOnly) && !lastWindow) preceding = current;
        else yield* current.rows;
      } finally {
        await rows.return(false);
      }
    }
    return missing;
  } finally {
    await Promise.all(sources.map(source => source.return(undefined)));
  }
}

async function conditionOpeningValue(events: AsyncGenerator<TimedValue>, time: bigint) {
  let value: string | undefined;
  for await (const event of events) {
    value = event.value;
    if (event.time === time) break;
  }
  return value;
}

async function* conditionEvents(
  rule: ComparisonCondition,
  source: CompareSource,
  scale: bigint,
  compiled: NonNullable<ReturnType<typeof compileComparisonCondition>>,
  delays: bigint[],
  first: bigint,
  last: bigint,
  operation: AbortSignal,
  ordered = false,
): AsyncGenerator<ConditionChange, undefined> {
  if (first > last) return;
  const descriptors = await Promise.all(compiled.operands.map(({ name, path }) =>
    findComparisonSignal(source.backend, Object.hasOwn(rule.signals ?? {}, name)
      ? rule.signals![name] : path, rule.noCase)));
  if (descriptors.some(signal => !signal.supported || signal.real || signal.text))
    throw Error("Comparison conditions require dumped digital signals.");
  const values: (string | undefined)[] = descriptors.map(() => undefined);
  const streams = descriptors.map((signal, index) =>
    physicalEvents(source, signal, first, last, scale, delays[index], operation, ordered));
  const evaluate = () => {
    const bits = evaluateTraceValue(compiled.value, undefined, index => {
      const signal = descriptors[index];
      if (!signal) return;
      return { bits: values[index], width: signal.width, signed: false, range: signal.packedRange };
    })?.bits;
    return bits !== undefined && /1/.test(bits);
  };
  try {
    const pending = await Promise.all(streams.map(stream => stream.next()));
    let time = first;
    let active: boolean | undefined;
    while (time <= last) {
      operation.throwIfAborted();
      let next = last + 1n;
      const changes = ordered && streams.length > 1 ? new Map<number, {
        previous: string | undefined;
        values: (string | undefined)[];
      }>() : undefined;
      for (const [index, stream] of streams.entries()) {
        let event = pending[index];
        while (!event.done && event.value.time <= time) {
          if (changes && event.value.time === time && event.value.value !== values[index]) {
            const change = changes.get(index) ?? { previous: values[index], values: [] };
            change.values.push(event.value.value);
            changes.set(index, change);
          }
          values[index] = event.value.value;
          if (ordered && streams.length === 1 && event.value.time === time) {
            const enabled = evaluate();
            if (enabled !== active) yield { time, active: enabled };
            active = enabled;
          }
          event = await stream.next();
        }
        pending[index] = event;
        if (!event.done) next = min(next, event.value.time);
      }
      if (changes?.size === 1) {
        // Every other operand is held while these transitions are replayed.
        const [index, change] = changes.entries().next().value!;
        for (const value of change.values) {
          values[index] = value;
          const enabled = evaluate();
          if (enabled !== active) yield { time, active: enabled };
          active = enabled;
        }
      }
      const enabled = evaluate();
      if (changes && changes.size > 1 && active && enabled) {
        // When another operand sustains the condition, nCompare starts the
        // setup window at the handoff and still samples the clock at this tick.
        let handoff = false;
        for (const [index, change] of changes) {
          const final = values[index];
          values[index] = change.previous;
          handoff ||= !evaluate();
          values[index] = final;
        }
        if (handoff) {
          yield { time, active: false };
          yield { time, active: true, handoff: true };
        }
      }
      if (enabled !== active) {
        yield { time, active: enabled };
        active = enabled;
      }
      time = next;
    }
  } finally {
    await Promise.all(streams.map(stream => stream.return(undefined)));
  }
  return undefined;
}

function min(a: bigint, b: bigint) {
  return a < b ? a : b;
}
function max(a: bigint, b: bigint) {
  return a > b ? a : b;
}

function floorToTick(time: bigint, scale: bigint) {
  const remainder = time % scale;
  return time - (remainder < 0n ? remainder + scale : remainder);
}

type DigitalMatchOptions = Pick<
  ComparisonOptions,
  "ignoreX" | "ignoreZ" | "stateMap"
> & { matchTextValues?: (reference: string, candidate: string) => boolean };

export function sameValue(a: string, b: string, options: DigitalMatchOptions) {
  if (options.matchTextValues) return options.matchTextValues(a, b);
  if (!options.ignoreX && !options.ignoreZ && !options.stateMap && !a.includes("-") && !b.includes("-")) return a === b;
  const wildcard = (bit: string) =>
    bit === "-" || (options.ignoreX && bit === "x") || (options.ignoreZ && bit === "z");
  for (let index = 0; index < a.length; index++) {
    const rule = options.stateMap?.[a[index] + b[index]];
    if (rule === "different") return false;
    if (rule) continue;
    if (a[index] !== b[index] && !wildcard(a[index]) && !wildcard(b[index]))
      return false;
  }
  return true;
}

function textValueMatcher(pairs: NonNullable<ComparisonOptions["pairs"][number]["textValuePairs"]>,
  onUnmapped?: (side: "reference" | "candidate") => void) {
  const values = new Map(pairs.map(({ reference, candidate }) => [reference, candidate]));
  const candidates = new Set(values.values());
  const unquote = (value: string): string => {
    if (!value.startsWith('"')) return value;
    try {
      const decoded = JSON.parse(value);
      return typeof decoded === "string" ? decoded : value;
    } catch {
      return value;
    }
  };
  return (reference: string, candidate: string) => {
    const left = unquote(reference);
    const right = unquote(candidate);
    const expected = values.get(left);
    if (onUnmapped) {
      const leftKnown = left === "null" || expected !== undefined;
      const rightKnown = right === "null" || candidates.has(right);
      if (!leftKnown) onUnmapped("reference");
      if (!rightKnown) onUnmapped("candidate");
      if (!leftKnown || !rightKnown) return false;
    }
    return expected === undefined ? !candidates.has(right) && reference === candidate : expected === right;
  };
}

async function resolveObjectReferenceAnchors(
  reference: CompareSource,
  candidate: CompareSource,
  pair: ComparisonOptions["pairs"][number],
  compared: readonly [Signal, Signal],
  operation: AbortSignal,
) {
  const anchorValue = async (source: CompareSource, name: string, comparedId: string) => {
    operation.throwIfAborted();
    const signal = await findSignal(source.backend, name, ".");
    if (!signal.supported || !signal.objectReference)
      throw Error("Expected a recorded object reference at " + name + ".");
    if (signal.id === comparedId)
      throw Error("Choose identity evidence outside the compared reference waveform at " + name + ".");
    const result = await source.backend.request("query", {
      signals: [signal.id], start: source.meta.start, end: source.meta.end,
      limit: 4096, preserveSameTick: source.meta.supportsOrderedHistory === true,
    });
    operation.throwIfAborted();
    const block = result[signal.id];
    if (!block || block.truncated || block.events.some(([, value]) => value === unavailableTextSample))
      throw Error("Incomplete object reference history at " + name + ".");
    const values = new Set(block.events.map(([, value]) => value).filter(value => value !== "null"));
    if (values.size !== 1)
      throw Error("Expected one object identity throughout the recording at " + name + ".");
    return values.values().next().value!;
  };
  const direct = new Map<string, string>();
  const reverse = new Map<string, string>();
  const register = (left: string, right: string) => {
    if (left === "null" || right === "null" ||
        direct.has(left) && direct.get(left) !== right || reverse.has(right) && reverse.get(right) !== left)
      throw Error("Object reference anchors must produce a one-to-one mapping of non-null objects.");
    direct.set(left, right);
    reverse.set(right, left);
  };
  for (const row of pair.textValuePairs ?? []) register(row.reference, row.candidate);
  for (const anchor of pair.objectReferenceAnchors ?? []) {
    const [left, right] = await Promise.all([
      anchorValue(reference, anchor.reference, compared[0].id),
      anchorValue(candidate, anchor.candidate, compared[1].id),
    ]);
    register(left, right);
  }
  return Array.from(direct, ([reference, candidate]) => ({ reference, candidate }));
}

export function firstDifferentIntermediate(
  reference: string[],
  candidate: string[],
  referenceValue: string,
  candidateValue: string,
  options: DigitalMatchOptions,
) {
  const count = Math.max(reference.length, candidate.length) - 1;
  for (let index = 0; index < count; index++)
    if (
      !sameValue(
        reference[index] ?? referenceValue,
        candidate[index] ?? candidateValue,
        options,
      )
    )
      return index;
  return undefined;
}

export function matchesDigitalPattern(
  value: string | undefined,
  pattern: string,
) {
  return (
    value?.length === pattern.length &&
    [...pattern].every((bit, index) => bit === "?" || bit === value[index])
  );
}

async function alignmentSignal(source: CompareSource, name: string, noCase?: boolean) {
  const descriptor = await findSignal(source.backend, name, ".", noCase);
  if (!descriptor.supported || descriptor.real || descriptor.text)
    throw Error("Alignment requires a digital signal: " + name);
  return descriptor;
}

async function gateTick(
  source: CompareSource,
  gate: NonNullable<AlignmentSide["gate"]>,
  operation: AbortSignal,
) {
  const descriptor = await alignmentSignal(source, gate.signal);
  if (descriptor.width !== gate.value.length)
    throw Error("Alignment condition width differs from " + gate.signal + ".");
  for await (const [tick, raw] of readSignalEvents(
    source,
    descriptor,
    BigInt(source.meta.start),
    BigInt(source.meta.end),
    operation,
  )) {
    if (matchesDigitalPattern(digitalValue(raw, descriptor), gate.value))
      return tick;
  }
  throw Error("Alignment condition was never observed: " + gate.signal);
}

type ClockSamples = {
  ticks: bigint[];
  sampleTimes?: bigint[];
  edgeTimes?: bigint[];
  truncated: boolean;
  filteredCycles?: { allClockTimes: bigint[]; periodSamples: ClockSamples; widths: bigint[] };
};

type ClockHistory = "stable" | "ordered" | "native-last" | "native-ordered";

async function clockTicks(
  source: CompareSource,
  rule: { clock: string; edge?: "rising" | "falling" | "both"; noCase?: boolean },
  first: bigint,
  operation: AbortSignal,
  history: ClockHistory = "stable",
): Promise<ClockSamples> {
  const descriptor = await alignmentSignal(source, rule.clock, rule.noCase);
  if (descriptor.width !== 1)
    throw Error("Alignment clock must be one bit: " + rule.clock);
  const initial = rule.edge === "falling" ? "1" : "0";
  const final = rule.edge === "falling" ? "0" : "1";
  const ticks: bigint[] = [];
  const start = first > BigInt(source.meta.start) ? first - 1n : first;
  const native = history === "native-last" || history === "native-ordered";
  let previous: string | undefined;
  let lastTick: bigint | undefined;
  let lastEdge = false;
  for await (const [tick, raw] of readSignalEvents(
    source,
    descriptor,
    start,
    BigInt(source.meta.end),
    operation,
    history !== "stable" && source.meta.supportsOrderedHistory === true,
  )) {
    const value = digitalValue(raw, descriptor);
    const binary = value === "0" || value === "1";
    const edge = rule.edge === "both" ? (previous === "0" && value === "1") ||
      (previous === "1" && value === "0") : previous === initial && value === final;
    if (history === "native-last") {
      // nCompare suppresses earlier changes at the same tick after detecting edges.
      if (lastTick !== undefined && lastTick !== tick && lastTick >= first && lastEdge) {
        if (ticks.length === 100000) return { ticks, truncated: true };
        ticks.push(lastTick);
      }
      lastTick = tick;
      lastEdge = edge;
    } else if (tick >= first && edge) {
      if (ticks.length === 100000) return { ticks, truncated: true };
      ticks.push(tick);
    }
    if (!native || binary) previous = value;
  }
  if (lastTick !== undefined && lastTick >= first && lastEdge) {
    if (ticks.length === 100000) return { ticks, truncated: true };
    ticks.push(lastTick);
  }
  return { ticks, truncated: false };
}

function periodicSampleTimes(
  period: bigint,
  origin: bigint,
  begin: bigint,
  end: bigint,
  operation: AbortSignal,
): { times: bigint[]; truncated: boolean } {
  if (period <= 0n) throw Error("Comparison trigger period must be positive.");
  const first = origin < begin ? origin + ((begin - origin + period - 1n) / period) * period : origin;
  const times: bigint[] = [];
  for (let time = first; time <= end; time += period) {
    operation.throwIfAborted();
    if (times.length === 100000) return { times, truncated: true };
    times.push(time);
  }
  return { times, truncated: false };
}

function zeroPeriod(rule: ComparisonTrigger | undefined) {
  return rule !== undefined && "periodFs" in rule && rule.periodFs === "0";
}

function pairsSeparateGateAndCycle(options: ComparisonGroup, condition = zeroPeriodCondition(options)) {
  if (!condition || condition.bothZero || condition.independent ||
      condition.conditionSide !== condition.zeroSide || options.condition?.declaredOn === undefined) return false;
  const periodic = condition.zeroSide === 0 ? options.trigger?.candidate : options.trigger?.reference;
  return periodic !== undefined && (options.condition?.conditionOnly === true ||
    "periodFs" in periodic && BigInt(periodic.widthFs ?? "0") > 0n);
}

function reverseMixedZeroClockTies(options: ComparisonGroup, windowCount: number) {
  if (!options.trigger || options.condition || options.nativeMaxErrorsPerSignal === undefined || windowCount !== 1)
    return false;
  const { reference, candidate } = options.trigger;
  return "periodFs" in reference && "periodFs" in candidate &&
    (zeroPeriod(reference) && !!reference.clockFilter && !candidate.clockFilter ||
      zeroPeriod(candidate) && !!candidate.clockFilter && !reference.clockFilter);
}

function filterClockSamples(
  allClockTimes: bigint[],
  periodTimes: bigint[],
  width: bigint,
  scale: bigint,
  truncated: boolean,
  operation: AbortSignal,
): ClockSamples {
  const sampleTimes: bigint[] = [];
  const periods: bigint[] = [];
  const widths: bigint[] = [];
  let periodIndex = 0;
  for (const edge of allClockTimes) {
    operation.throwIfAborted();
    while (periodIndex < periodTimes.length && periodTimes[periodIndex] + width < edge) periodIndex++;
    const start = periodTimes[periodIndex];
    if (start === undefined || start > edge) continue;
    sampleTimes.push(edge);
    periods.push(start);
    widths.push(start + width - edge);
  }
  return {
    ticks: sampleTimes.map(time => time / scale), sampleTimes, truncated,
    filteredCycles: {
      allClockTimes,
      periodSamples: { ticks: periods.map(time => time / scale), sampleTimes: periods, truncated: false },
      widths,
    },
  };
}

async function triggerSamples(
  rule: ComparisonTrigger,
  side: 0 | 1,
  sources: readonly [CompareSource, CompareSource],
  scales: readonly [bigint, bigint],
  offset: bigint,
  operation: AbortSignal,
  history: ClockHistory = "stable",
  nativeWindow?: TimeWindow,
): Promise<ClockSamples> {
  const scale = scales[side];
  const begin = BigInt(sources[side].meta.start) * scale;
  const end = BigInt(sources[side].meta.end) * scale;
  if ("clock" in rule) {
    const sampleTimes: bigint[] = [];
    const owner = rule.source === "reference" ? 0 : rule.source === "candidate" ? 1 : side;
    const source = sources[owner];
    const { ticks, truncated } = await clockTicks(source, rule, BigInt(source.meta.start), operation, history);
    const sourceOffset = BigInt(owner - side) * offset;
    // Candidate shifts have to fit both its tick and the consuming waveform's tick.
    const shiftScale = max(scale, scales[1]);
    const projected = nativeWindow ? sourceOffset / shiftScale * shiftScale : sourceOffset;
    const shift = BigInt(rule.sampleFs ?? "0");
    const ownerOffset = owner === 1 ? offset : 0n;
    // A cross-recording cursor on the coarser clock uses the sample offset's
    // tick count in its own units when checking the source selection.
    const sourceWindow = nativeWindow && scales[owner] > scale ? {
      start: nativeWindow.start - ownerOffset,
      end: nativeWindow.end - ownerOffset - shift / scale * scales[owner],
    } : undefined;
    const edgeTimes = history === "native-last" || history === "native-ordered" ? [] as bigint[] : undefined;
    for (const tick of ticks) {
      const recorded = tick * scales[owner];
      if (sourceWindow && (recorded <= sourceWindow.start || recorded > sourceWindow.end)) continue;
      const edge = (nativeWindow ? floorToTick(recorded, scale) : recorded) + projected;
      const time = edge + shift;
      edgeTimes?.push(edge);
      if (time >= begin && time <= end) sampleTimes.push(time);
    }
    return { ticks: sampleTimes.map(time => time / scale), sampleTimes, edgeTimes, truncated };
  }
  const shift = max(0n, side === 0 ? offset : -offset);
  if (zeroPeriod(rule)) {
    const time = max(begin, shift);
    const sampleTimes = time <= end ? [time] : [];
    return { ticks: sampleTimes.map(time => time / scale), sampleTimes, truncated: false };
  }
  const { times, truncated } = periodicSampleTimes(
    BigInt(rule.periodFs), BigInt(rule.delayFs ?? "0") + shift, begin, end, operation,
  );
  if (!rule.clockFilter)
    return { ticks: times.map(time => time / scale), sampleTimes: times, truncated };
  const existing = await triggerSamples(rule.clockFilter, side, sources, scales, offset, operation, history);
  return filterClockSamples(existing.sampleTimes ?? [], times, BigInt(rule.widthFs ?? "0"), scale,
    truncated || existing.truncated, operation);
}

function clockSampleTime(clock: ClockSamples, cycle: number, scale: bigint) {
  return clock.sampleTimes?.[cycle] ?? clock.ticks[cycle] * scale;
}

type TimeWindow = { start: bigint; end: bigint };
export type ComparisonMeasurements = {
  candidateCutoffFs?: bigint;
  referenceStartFs?: bigint;
  pairedCycleStarts?: Map<number, number>;
  conditionWindows?: TimeWindow[];
  conditionHistoryGap?: boolean;
  strobeWindows?: TimeWindow[];
  strobeDurations?: Map<number, { compared: bigint; mismatched: bigint; candidateWindows?: TimeWindow[] }>;
  completeStrobeDurations?: Set<number>;
  samples: Map<number, {
    measure: "analogSamples" | "pairedSamples";
    compared: number;
    mismatched: number;
    missing: number;
    unstable: number;
  }>;
};
type ConditionSample = TimeWindow & { consumesNext?: boolean };
type ConditionChange = { time: bigint; active: boolean; handoff?: boolean };

function conditionWindows(changes: ConditionChange[], end: bigint): TimeWindow[] {
  return changes.flatMap(({ time, active }, index) => {
    const stop = changes[index + 1]?.time ?? end;
    return active && time < stop ? [{ start: time, end: stop }] : [];
  });
}

function intersectWindows(left: TimeWindow[], right: TimeWindow[]) {
  const overlap: TimeWindow[] = [];
  let first = 0;
  let second = 0;
  while (first < left.length && second < right.length) {
    const a = left[first];
    const b = right[second];
    const start = max(a.start, b.start);
    const end = min(a.end, b.end);
    if (start < end) overlap.push({ start, end });
    if (a.end <= b.end) first++;
    if (b.end <= a.end) second++;
  }
  return overlap;
}

function pairPeriodicWindows(
  reference: bigint[], candidate: bigint[], referenceWidth: bigint, candidateWidth: bigint, end: bigint,
) {
  const windows: TimeWindow[] = [];
  let cursor = 0;
  for (const start of reference) {
    // Each golden aperture consumes the next secondary aperture. A secondary
    // aperture that already closed is skipped before attempting the pair.
    while (cursor < candidate.length && candidate[cursor] + candidateWidth <= start) cursor++;
    if (cursor === candidate.length || start >= end) break;
    const close = min(end, min(start + referenceWidth, candidate[cursor++] + candidateWidth));
    windows.push({ start, end: close });
  }
  return windows;
}

function unequalPeriodicSettings(options: ComparisonGroup) {
  const { condition, digitalSampling, nativeMaxErrorsPerSignal, trigger } = options;
  if (!condition || digitalSampling === "ordered" || nativeMaxErrorsPerSignal === undefined || !trigger) return;
  const { reference, candidate } = trigger;
  if (!("periodFs" in reference) || !("periodFs" in candidate) || reference.periodFs === candidate.periodFs ||
      [reference, candidate].some(rule => rule.clockFilter || BigInt(rule.delayFs ?? "0") !== 0n ||
        BigInt(rule.widthFs ?? "0") <= 0n || BigInt(rule.widthFs!) >= BigInt(rule.periodFs))) return;
  return { condition, reference, candidate };
}

type ReopenedConditionCursor = {
  side: 0 | 1;
  atReopen?: boolean;
  emitWithoutExhaustion?: boolean;
  sample?: bigint;
};

type PeriodicConditionCursor = Map<string, {
  offset: bigint;
  side: ConditionExhaustion["side"];
  group: number;
  tail: "none" | "pending" | "closed" | "unresolved" | "opening";
  selectionConsumed?: boolean;
  reopened?: ReopenedConditionCursor;
}>;

type PeriodicExhaustionOrder = WeakMap<ConditionExhaustion, {
  offset: bigint;
  retained: boolean;
  openingAfterRecordingStart: boolean;
  openingOrder?: number;
}>;

type InitialPeriodicCursor = Map<string, {
  pairs: number;
  firstOffset: bigint;
  firstMismatch: boolean;
  advancedPending: boolean;
}>;

function sortPeriodicExhaustions(rows: ConditionExhaustion[], order: PeriodicExhaustionOrder) {
  rows.sort((a, b) => {
    const first = order.get(a);
    const second = order.get(b);
    if (a.window === b.window && a.startFs === b.startFs &&
        first?.openingOrder !== undefined && second?.openingOrder !== undefined)
      return first.openingOrder - second.openingOrder;
    if (a.startFs !== b.startFs || !first || !second) return compareDifferences(a, b);
    if (first.retained !== second.retained) return first.retained ? 1 : -1;
    if (first.retained)
      return first.offset === second.offset ? b.pair - a.pair : first.offset < second.offset ? -1 : 1;
    if (first.openingAfterRecordingStart !== second.openingAfterRecordingStart)
      return first.openingAfterRecordingStart ? 1 : -1;
    if (first.openingAfterRecordingStart && first.offset !== second.offset)
      return first.offset < second.offset ? -1 : 1;
    return first.offset === second.offset ? a.pair - b.pair : first.offset > second.offset ? -1 : 1;
  });
}

function strobeWindows(
  trigger: ComparisonTrigger,
  samples: ClockSamples | undefined,
  scale: bigint,
  window: TimeWindow,
  operation: AbortSignal,
  condition: TimeWindow[],
  interruptedSamples?: ReadonlySet<bigint>,
) {
  const intervals: TimeWindow[] = [];
  const points: bigint[] = [];
  const enabled: bigint[] = [];
  const clockIntervals = new Map<bigint, TimeWindow>();
  let leadingBoundary: { point: bigint; time: bigint } | undefined;
  let trailingBoundary: bigint | undefined;
  const append = (start: bigint, end: bigint) => {
    start = max(start, window.start);
    end = min(end, window.end);
    if (end <= start) return false;
    const previous = intervals.at(-1);
    if (previous && previous.end >= start) previous.end = max(previous.end, end);
    else intervals.push({ start, end });
    return true;
  };
  let gateIndex = 0;
  if ("clock" in trigger) {
    if (!samples) throw Error("Missing strobe clock history.");
    const setup = BigInt(trigger.setupFs ?? "0");
    const hold = BigInt(trigger.holdFs ?? "0");
    for (const [index] of samples.ticks.entries()) {
      const sample = clockSampleTime(samples, index, scale);
      if (sample > window.end) break;
      if (sample >= window.start) {
        points.push(sample);
        while (condition[gateIndex] && condition[gateIndex].end <= sample) gateIndex++;
        const gate = condition[gateIndex];
        if (gate && gate.start <= sample && !interruptedSamples?.has(sample)) {
          enabled.push(sample);
          const from = max(window.start, max(sample - setup, gate.start));
          const to = min(window.end, min(sample + hold, gate.end));
          if (append(from, to)) clockIntervals.set(sample, { start: from, end: to });
        }
      }
    }
  } else {
    const width = BigInt(trigger.widthFs ?? "0");
    const period = BigInt(trigger.periodFs);
    if (period <= 0n) throw Error("Comparison trigger period must be positive.");
    for (let start = window.start + BigInt(trigger.delayFs ?? "0"), count = 0;
         start <= window.end; start += period) {
      operation.throwIfAborted();
      if (++count > 100000) throw Error("Combined trigger window exceeds 100000 strobes.");
      points.push(start);
      const stop = start + width;
      if (width > 0n && width < period && stop < window.end && condition[0]?.start === stop)
        leadingBoundary = { point: start, time: stop };
      if (width > 0n && width < period && start < window.end && condition[0]?.end === start)
        trailingBoundary = start;
      while (condition[gateIndex] && condition[gateIndex].end <= start) gateIndex++;
      let active = width === 0n && condition[gateIndex]?.start <= start;
      for (let part = gateIndex; condition[part] && condition[part].start < stop; part++) {
        const gate = condition[part];
        if (append(max(start, gate.start), min(stop, gate.end))) active = true;
      }
      if (active) enabled.push(start);
    }
  }
  return { intervals, points, enabled, leadingBoundary, trailingBoundary, clockIntervals };
}

function laggingEnabledClockPlan(
  golden: ReturnType<typeof strobeWindows>,
  secondary: ReturnType<typeof strobeWindows>,
  gates: TimeWindow[],
  setup: bigint,
  hold: bigint,
  end: bigint,
  secondaryActiveAtEnd: boolean,
) {
  const lag = secondary.points[0] - golden.points[0];
  if (lag <= 0n || lag > setup + hold || golden.points.length > secondary.points.length + 1 ||
      !secondary.points.every((point, index) => golden.points[index] !== undefined &&
        point - golden.points[index] === lag)) return undefined;

  const finalGate = gates.at(-1);
  const endsOnActiveEdge = secondaryActiveAtEnd && secondary.points.at(-1) === end && setup > 0n &&
    finalGate !== undefined && finalGate.start < end && finalGate.end === end;
  const secondaryWindows = endsOnActiveEdge ? new Map(secondary.clockIntervals).set(end, {
    start: max(finalGate.start, end - setup), end,
  }) : secondary.clockIntervals;
  const startsEnabled = secondaryWindows.has(secondary.points[0]);
  const firstIndex = startsEnabled ? 0 : 1;
  if (!secondary.points.every((point, index) =>
      secondaryWindows.has(point) === (index % 2 === firstIndex))) return undefined;
  const allGoldenEnabled = golden.enabled.length === golden.points.length;
  if (!allGoldenEnabled && (!startsEnabled || !golden.points.every((point, index) =>
      golden.clockIntervals.has(point) === (index % 2 === 0)))) return undefined;

  const firstSecondary = secondaryWindows.get(secondary.points[firstIndex]);
  const firstGolden = golden.clockIntervals.get(golden.points[firstIndex]);
  const first = firstSecondary && firstGolden && firstSecondary.start >= firstGolden.start &&
    (firstSecondary.start < firstGolden.end || !startsEnabled && firstSecondary.start === firstGolden.end)
    ? { start: firstSecondary.start, end: min(firstGolden.end, firstSecondary.end) } : undefined;
  const windows: TimeWindow[] = [];
  const queued: TimeWindow[] = [];
  let gateIndex = 0;
  for (const [index, point] of [...secondaryWindows.keys()].entries()) {
    while (gateIndex + 1 < gates.length && gates[gateIndex].end <= point) gateIndex++;
    const gate = gates[gateIndex];
    const goldenIndex = startsEnabled ? index * 2 : firstIndex + index;
    const window = golden.clockIntervals.get(golden.points[goldenIndex])!;
    if (index === 0) {
      if (!first && firstSecondary && firstGolden && firstSecondary.start > firstGolden.end) return undefined;
    } else if (startsEnabled) {
      const from = max(window.start, gate.start);
      const to = min(window.end, gate.end);
      if (from < to) windows.push({ start: from, end: to });
    } else {
      // After exhaustion the secondary can advance to a later enable
      // while the golden closing iterator is still on an earlier strobe.
      if (gate.start <= window.end) return undefined;
      queued.push({ start: gate.start, end: window.end });
    }
  }
  return { first, windows, queued, holdGolden: allGoldenEnabled,
    exhausted: golden.enabled.length > secondaryWindows.size };
}

function retainedAlternatingClockPlan(
  filtered: ReturnType<typeof strobeWindows>, peer: ReturnType<typeof strobeWindows>,
  side: 0 | 1, gates: TimeWindow[], accepted: ReadonlySet<bigint>, period: bigint,
) {
  const points = filtered.points.length >= peer.points.length ? filtered.points : peer.points;
  if (points.length < 2) return;
  const spacing = points[1] - points[0];
  // An odd number of clock cycles advances the periodic filter to the other
  // enable phase. Use the raw clock cadence even if one recording ends early.
  if (spacing <= 0n || period <= spacing || period % spacing !== 0n || period / spacing % 2n === 0n ||
      !points.every((point, index) => index === 0 || point - points[index - 1] === spacing)) return;
  const firstPhase = Number(!filtered.clockIntervals.has(filtered.points[0]));
  const followsPhase = (clock: typeof filtered, phase: number) => clock.points.every((point, index) =>
    clock.clockIntervals.has(point) === (index % 2 === phase));
  if (!followsPhase(filtered, firstPhase) || !followsPhase(peer, 1 - firstPhase)) return;
  const retained = filtered.enabled.filter(point => accepted.has(point));
  if (!retained.length) return;
  const peerEdges = [...peer.clockIntervals.keys()];
  const peerWindows = [...peer.clockIntervals.values()];
  const peerSide: 0 | 1 = side === 0 ? 1 : 0;
  const peerTail = peer.points.at(-1);
  if (!peerWindows.length) {
    if (peerTail === undefined) return;
    return { side: peerSide, windows: [], skipFollowingWindow: false,
      exhaustion: { first: peerTail, following: peerTail } };
  }
  if (retained.length > 1) {
    // The first pair opens when both enable iterators have opened once.
    // The peer advances once per retained clock and holds its final close.
    const count = Math.min(retained.length, peerWindows.length);
    let gateIndex = 0;
    const windows = retained.slice(0, count).map((point, index) => {
      const aperture = filtered.clockIntervals.get(point)!;
      while (gates[gateIndex].end <= point) gateIndex++;
      const opening = side === 0 ? aperture.start : gates[gateIndex].start;
      return {
        start: index === 0 ? max(aperture.start, peerWindows[0].start) : opening,
        end: peerWindows[Math.min(index + 1, peerWindows.length - 1)].end,
        firstEnd: undefined,
      };
    });
    const peerEndsFirst = peerWindows.length < retained.length;
    return { side: peerEndsFirst ? peerSide : side, windows, skipFollowingWindow: true,
      exhaustion: peerEndsFirst ? { first: peerTail!, following: peerEdges.at(-1)! } :
        peerWindows.length === retained.length ? undefined : { first: filtered.points.at(-1)!, following: retained.at(-1)! } };
  }
  const edge = retained[0];
  const own = filtered.clockIntervals.get(edge);
  if (!own) return;
  const other = peerWindows.findLast(window => window.end <= own.start) ?? peerWindows[0];
  const index = filtered.points.indexOf(edge);
  const exhausted = peerWindows.length > 1;
  const close = index === 1 ? own.end : min(own.end, other.end);
  const window = {
    start: max(own.start, other.start), end: close, edge,
    firstEnd: exhausted && index < 2 ? gates.find(gate => gate.start <= edge && edge < gate.end)?.end ?? close : close,
  };
  return { side, windows: [window], skipFollowingWindow: false,
    exhaustion: exhausted ? { first: filtered.points.at(-1)!, following: edge } : undefined };
}

function leadingEnabledClockPlan(
  golden: ReturnType<typeof strobeWindows>,
  secondary: ReturnType<typeof strobeWindows>,
  gates: TimeWindow[],
  setup: bigint,
  hold: bigint,
  end: bigint,
  secondaryActiveAtEnd: boolean,
) {
  const lead = golden.points[0] - secondary.points[0];
  if (lead <= 0n || lead > setup + hold || secondary.points.length > golden.points.length + 1 ||
      !golden.points.every((point, index) => secondary.points[index] !== undefined &&
        point - secondary.points[index] === lead)) return undefined;

  const finalGate = gates.at(-1);
  const endsOnActiveEdge = secondaryActiveAtEnd && secondary.points.at(-1) === end && setup > 0n &&
    finalGate !== undefined && finalGate.start < end && finalGate.end === end;
  const active = secondary.points.map(point => secondary.clockIntervals.get(point) ??
    (endsOnActiveEdge && point === end ? { start: max(finalGate.start, end - setup), end } : undefined));
  if (!active.every((window, index) => (window !== undefined) === (index % 2 === 0))) return undefined;

  const closingTime = (index: number) => min(end, golden.points[index] + hold);
  const firstStart = golden.clockIntervals.get(golden.points[0])?.start ?? golden.points[0] - setup;
  const firstEnd = min(active[0]!.end, closingTime(0));
  const first = firstStart < firstEnd ? { start: firstStart, end: firstEnd } : undefined;
  let second: (TimeWindow & { holdEnd: bigint; nextOpening?: bigint }) | undefined;
  let third: TimeWindow | undefined;
  const queued: TimeWindow[] = [];
  let gateIndex = 0;
  for (let index = 2; index < active.length; index += 2) {
    const point = secondary.points[index];
    while (gateIndex + 1 < gates.length && gates[gateIndex].end <= point) gateIndex++;
    const from = gates[gateIndex].start;
    const goldenIndex = index <= 4 ? index - 1 : index / 2 + 1;
    if (golden.points[goldenIndex] === undefined) continue;
    const to = closingTime(goldenIndex);
    if (index === 2 && from < to) {
      const next = golden.points[2];
      // The next golden strobe can hold the reopened difference across
      // the gap. Its closing cursor depends on how far the secondary advanced.
      const holdEnd = first && next !== undefined
        ? active[4] ? closingTime(2) : min(end, active[2]!.end + (secondary.points[3] === undefined ? 0n : hold))
        : to;
      second = { start: from, end: to, holdEnd: max(to, holdEnd),
        nextOpening: next === undefined ? undefined : next - setup };
    } else if (index === 4 && from <= to) {
      third = { start: from, end: to };
    } else if (index > 4 && from > to) {
      queued.push({ start: from, end: to });
    }
  }
  const exhausted = golden.points.length >= 2 &&
    !(secondary.points.length === 3 && golden.points.length === 2);
  return { first, second, third, queued, exhausted };
}

function heldCycleBoundarySpan(
  left: ReturnType<typeof strobeWindows>,
  right: ReturnType<typeof strobeWindows>,
  conditions: TimeWindow[][],
): HeldStrobeSpan | undefined {
  const samples = [left, right].map(({ enabled, intervals, leadingBoundary, trailingBoundary }) => {
    if (enabled.length !== intervals.length) return undefined;
    const points = [...enabled];
    const windows = [...intervals];
    if (leadingBoundary) {
      points.unshift(leadingBoundary.point);
      windows.unshift({ start: leadingBoundary.time, end: leadingBoundary.time });
    }
    if (trailingBoundary !== undefined) {
      points.push(trailingBoundary);
      windows.push({ start: trailingBoundary, end: trailingBoundary });
    }
    return { points, windows };
  });
  const [reference, candidate] = samples;
  if (!reference?.points.length || !candidate?.points.length) return undefined;
  const exhaustedSide = reference.points.length === candidate.points.length ? undefined :
    reference.points.length < candidate.points.length ? 0 : 1;
  const laterSide = reference.points[0] > candidate.points[0] ? 0 : 1;
  const earlier = samples[1 - laterSide]!;
  const later = samples[laterSide]!;
  const leading = left.leadingBoundary || right.leadingBoundary;
  const overlap = earlier.points.indexOf(later.points[0]);
  const offset = left.points.indexOf(later.points[0]) - left.points.indexOf(earlier.points[0]);
  if (offset > 3 || (overlap >= 0 && earlier.points.slice(overlap, overlap + later.points.length)
    .some((point, at) => point !== later.points[at]))) return undefined;
  if (offset === 0) {
    const first = leading ? 1 : 0;
    const last = Math.min(reference.points.length, candidate.points.length) - 1;
    if (last < first) return undefined;
    const start = max(reference.windows[first].start, candidate.windows[first].start);
    const end = min(reference.windows[last].end, candidate.windows[last].end);
    return { spans: !leading && start === end ? [] : [{ start, end }], exhaustedSide };
  }
  const firstSpan = {
    start: later.windows[0].start,
    end: min(later.windows[0].end, (earlier.windows[1] ?? earlier.windows[0]).end),
  };
  if (laterSide === 0) {
    // The later reference advances by two entries after reporting a difference.
    const spans = later.windows.slice(0, earlier.windows.length).flatMap((window, at) =>
      at % 2 ? [] : [{ start: window.start,
        end: min(window.end, earlier.windows[Math.min(at + 1, earlier.windows.length - 1)].end) }]);
    return { spans, exhaustedSide };
  }
  const first = later.windows[0];
  const boundary = first.start === first.end;
  const positiveStart = boundary ? 1 : 0;
  const skipTail = boundary && offset === 2 && exhaustedSide === 1 ? 1 : 0;
  const last = Math.min(earlier.windows.length - offset - skipTail, later.windows.length) - 1;
  const spans: TimeWindow[] = [];
  if (!leading && offset === 3 && exhaustedSide === undefined && earlier.windows.length >= 3 &&
      earlier.windows.length === offset) {
    spans.push({ start: conditions[1][0].start, end: earlier.windows.at(-1)!.end });
  } else if (last >= positiveStart && (!boundary || later.windows.length > 2)) {
    const start = !leading && offset === 3 && exhaustedSide === undefined ? conditions[1][0].start :
      max(later.windows[positiveStart].start, earlier.windows[offset + positiveStart].start);
    const end = min(later.windows[last].end, earlier.windows[offset + last].end);
    if (start < end || !boundary && (leading || offset === 1)) spans.push({ start, end });
  } else if (offset === 3 && Math.min(earlier.windows.length, later.windows.length) >= 3) {
    spans.push({ start: first.start, end: earlier.windows.at(-1)!.end });
  }
  if (boundary || offset > 1 || !spans.length) spans.push(firstSpan);
  return { spans, exhaustedSide };
}

type HeldStrobeSpan = {
  spans: TimeWindow[];
  exhaustedSide: 0 | 1 | undefined;
  exhaustedStart?: bigint;
  cycle?: { samples: TimeWindow[]; conditions: TimeWindow[][]; leadingBoundary: boolean; heldOnly?: boolean };
};

function heldCycleWithSkippedEnable(
  conditions: TimeWindow[][],
  groups: Map<bigint, TimeWindow>[][],
): HeldStrobeSpan | undefined {
  const side: 0 | 1 = conditions[0].length < conditions[1].length ? 0 : 1;
  const [shorter, longer] = [conditions[side], conditions[1 - side]];
  if (shorter.length + 1 !== longer.length || shorter.length > 2) return undefined;
  const sameGate = (a: TimeWindow, b: TimeWindow) => a.start === b.start && a.end === b.end;
  const skipped = shorter.findIndex((gate, index) => !sameGate(gate, longer[index]));
  if (skipped < 0 || !shorter.every((gate, index) => sameGate(gate, longer[index + Number(index >= skipped)])))
    return undefined;
  const samples = groups[side].map(windows => [...windows.values()]);
  const missing = [...groups[1 - side][skipped].values()];
  if (!missing.length || samples.some(group => !group.length)) return undefined;
  const spans: TimeWindow[] = [];
  if (skipped === 0) {
    const remaining = samples.flat();
    if (side === 0) {
      for (let index = 0; index < remaining.length; index += 2)
        spans.push({ start: remaining[index].start, end: (index ? remaining[index - 1] : missing.at(-1)!).end });
    } else {
      const [first, later] = samples;
      if (later && first.length > 1) spans.push({ start: first[0].start, end: first[1].end });
      spans.push({ start: first[0].start, end: missing.at(-1)!.end });
      if (later?.length > 1) spans.push({ start: shorter[1].start, end: later.at(-2)!.end });
    }
  } else {
    spans.push({ start: samples[0][0].start,
      end: samples[1] ? missing[0].end : samples[0].at(-1)!.end });
    if (samples[1]?.length > 1) spans.push({
      start: side === 0 ? samples[1][1].start : shorter[1].start,
      end: missing.at(-1)!.end,
    });
  }
  return { spans, exhaustedSide: side, exhaustedStart: shorter.at(-1)!.start,
    cycle: { samples: samples.flat(), conditions, leadingBoundary: false, heldOnly: true } };
}

type CycleSampleLoss = { side: 0 | 1; gate: number; before: TimeWindow[]; after: TimeWindow[] };
type CycleSelectionEnd = { time: bigint; strobe: boolean; sharedOpening: boolean };

function heldCycleWithRepeatedLoss(
  conditions: TimeWindow[][],
  groups: Map<bigint, TimeWindow>[][],
  paired: TimeWindow[][],
  losses: CycleSampleLoss[],
  selectionEnd: CycleSelectionEnd,
  width: bigint,
): HeldStrobeSpan | undefined {
  const side = losses[0].side;
  // The opening at the selection end can contribute a report in the next enable.
  const enableCount = paired.length + Number(selectionEnd.sharedOpening);
  if (losses.some(loss => loss.side !== side) || losses[0].gate !== 0 || losses[1].gate !== 1 ||
      !paired[0].length || enableCount > 8) return undefined;
  const [first, middle, third, fourth, fifth, sixth] = paired;
  const [firstLoss, middleLoss] = losses;
  const thirdLoss = losses.find(loss => loss.gate === 2);
  const [, middleGate, thirdGate, fourthGate, fifthGate, sixthGate] = conditions[side];
  const firstEnd = firstLoss.after[0]?.end ?? first.at(-1)!.end;
  const spans = [{ start: first[0].start, end: firstEnd }];
  const middleReported = middle.length > 1 && (!middleLoss.before.length || !middleLoss.after.length);
  if (middleReported) {
    if (middleLoss.before.length) {
      spans.push({ start: side === 0 ? middle[1].start : middleGate.start, end: middle[0].end });
    } else {
      const wider = [...groups[1 - side][1].values()];
      const end = third ? wider[1]?.end ?? middle[1].end : middle[1].end;
      spans.push({ start: side === 0 ? middle[1].start : middle[0].start, end });
    }
  }
  if (third?.length && middle.length) {
    if (!middleReported) {
      const [previous] = middle;
      if (side === 0) {
        for (let index = 0; index < third.length; index += 2)
          spans.push({ start: third[index].start, end: index ? third[index - 2].end : previous.end });
      } else {
        if (third.length > 2) spans.push({ start: thirdGate.start, end: third.at(-3)!.end });
        spans.push({ start: thirdGate.start, end: previous.end });
      }
    } else if (third.length > 1) {
      const end = thirdLoss?.before[0]?.end ?? (side === 0 ? third[0].end : third.at(-2)!.end);
      spans.push({ start: side === 0 ? third[1].start : thirdGate.start, end });
    }
  }
  const other = groups[1 - side];
  const fourthLoss = losses.find(loss => loss.gate === 3);
  const fifthLoss = losses.find(loss => loss.gate === 4);
  const thirdWider = other[2] ? [...other[2].values()] : [];
  const fourthWider = other[3] ? [...other[3].values()] : [];
  const fifthWider = other[4] ? [...other[4].values()] : [];
  const steadyTail = middleReported && !thirdLoss && !fourthLoss;
  const clippedThird = third?.length === 1 && thirdLoss?.before.length && thirdLoss.after.length;
  const clippedFourth = fourth?.length === 1 && fourthLoss?.before.length;
  if (fourth?.length) {
    let current = fourth[1];
    let previous = thirdWider.at(-1);
    if (!middle.length) {
      current = fourthLoss?.before.length ? fourth[0] : fourth[1];
      previous = [...other[1].values()][1];
    } else if (!third?.length && fourthLoss?.before.length) {
      current = fourth[0];
      previous = thirdWider[0];
    } else if (clippedThird && !fourthLoss) {
      current = fourth[0];
      previous = thirdWider[0];
    } else if (side === 0 && steadyTail) {
      current = fourth[third!.length % 2 === 0 ? 1 : 0];
    } else if (side === 0 && middleReported && !thirdLoss && fourthLoss?.before.length) {
      current = fourth[0];
    } else if (side === 1 && steadyTail && (fifthGate || fourth.length > 1)) {
      current = fourth[0];
      previous = fourth[0];
    }
    if (current && previous)
      spans.push({ start: side === 0 ? current.start : fourthGate.start, end: previous.end });
  }
  if (fifth?.length) {
    const thirdEnd = thirdWider.at(-1);
    const fourthEnd = fourthWider.at(-1);
    let previous = fourthLoss?.before.length ? thirdEnd : fourthEnd;
    let current = fifth[fifthLoss?.before.length ? 0 : 1];
    if (clippedThird && !fourthLoss) {
      current = fifth[0];
      previous = thirdEnd;
    } else if (side === 0 && steadyTail) {
      current = fifth[0];
      previous = fourthEnd;
    } else if (side === 1 && steadyTail && fifth.length > 1) {
      previous = fifth[0];
    } else if (clippedFourth && !fifthLoss) {
      if (middleReported) {
        previous = !third?.length ? thirdEnd : side === 0 ? fourthEnd : fourthWider[0];
        if (side === 1 && third?.length) current = fifth[0];
      } else if (thirdEnd && side === 0) {
        for (let index = 0; index < fifth.length; index += 2)
          spans.push({ start: fifth[index].start, end: (index ? fourthEnd ?? thirdEnd : thirdEnd).end });
        current = undefined;
      } else {
        if (fifth.length > 2 && fourthEnd) spans.push({ start: fifthGate.start, end: fourthEnd.end });
        previous = thirdEnd;
        current = fifth[0];
      }
    }
    if (current && previous)
      spans.push({ start: side === 0 ? current.start : fifthGate.start, end: previous.end });
  }
  if (sixth?.length) {
    const sixthLoss = losses.find(loss => loss.gate === 5);
    let current = sixth[1];
    let previous = fifthWider.at(-2);
    if (!current && selectionEnd.strobe && sixthGate.end === selectionEnd.time &&
        conditions[1 - side][5].end === selectionEnd.time) {
      current = { start: selectionEnd.time, end: selectionEnd.time };
    }
    if (sixthLoss?.before.length) {
      current = fifthLoss?.before.length && fifth.length < 2 ? undefined : sixth[0];
      previous = fourthWider.at(-1);
    } else if (fifthLoss?.before.length) {
      previous = fourthWider.at(-1);
    } else if (side === 0 && steadyTail) {
      current = sixth[0];
      previous = fifthWider.at(-1);
    } else if (side === 1 && steadyTail && current) {
      previous = sixth[0];
    } else if (clippedFourth && middleReported) {
      if (side === 1) {
        current = sixth[0];
        previous = fifth[0];
      } else previous = fifthWider.at(-1);
    } else if (fifthLoss?.after.length && fifth?.length === 1) {
      current = sixth[0];
      previous = fourthWider.at(-1);
    } else if (side === 0 && !middleReported && !losses.some(loss => loss.gate > 1)) {
      const beforeSixth = third.length + fourth.length + fifth.length;
      current = sixth[beforeSixth % 2];
    }
    if (current && previous)
      spans.push({ start: side === 0 ? current.start : sixthGate.start, end: previous.end });
  }
  const exactTail = losses.length === 2;
  const lossesByGate = new Map(losses.map(loss => [loss.gate, loss]));
  const widerSamples = other.flatMap(samples => [...samples.values()]);
  const lastEnd = spans.at(-1)!.end;
  let endpoint = widerSamples.findIndex(sample => sample.end >= lastEnd);
  // After recovery, the retained endpoint advances every other strobe on the wider side.
  let priorSamples = paired.slice(2, 6).reduce((count, samples) => count + samples.length, 0);
  for (let gate = 6; gate < paired.length; gate++) {
    const current = paired[gate];
    const currentGate = conditions[side][gate];
    const openingLoss = lossesByGate.get(gate)?.before.length;
    const closingLoss = lossesByGate.get(gate - 1)?.after.length;
    const skippedPrevious = closingLoss && paired[gate - 1].length === 1;
    const opensOnSample = current[0]?.start === currentGate.start && currentGate.start > conditions[1 - side][gate].start;
    const fullFirstSample = current[0] && current[0].end - current[0].start === width;
    const resumesOnFirst = opensOnSample || openingLoss && current.length === 1 ||
      side === 0 && steadyTail || side === 1 && clippedFourth && middleReported;
    if (current.length >= 2 || fullFirstSample && resumesOnFirst) {
      if (side === 0) {
        const firstSample = resumesOnFirst || skippedPrevious ? 0 : exactTail ? priorSamples % 2 : 1;
        const lastSample = exactTail && !steadyTail ? current.length : firstSample + 1;
        for (let index = firstSample; index < Math.min(lastSample, current.length); index += 2) {
          const retained = widerSamples[endpoint + 2];
          if (!retained) return undefined;
          spans.push({ start: current[index].start, end: retained.end });
          endpoint += 2;
        }
      } else {
        const retained = widerSamples[endpoint + 2];
        if (!retained) return undefined;
        if (exactTail && !steadyTail && current.length > 2) {
          const following = widerSamples[endpoint + 4];
          if (!following) return undefined;
          spans.push({ start: currentGate.start, end: following.end });
          endpoint += 2;
        }
        spans.push({ start: currentGate.start, end: steadyTail ? current[0].end : retained.end });
        endpoint += 2;
      }
    }
    priorSamples += current.length;
  }
  return { spans, exhaustedSide: side, exhaustedStart: conditions[side].at(-1)!.start,
    cycle: { samples: paired.flat(), conditions, leadingBoundary: false, heldOnly: true } };
}

function heldCycleWithMissingSamples(
  conditions: TimeWindow[][],
  groups: Map<bigint, TimeWindow>[][],
  selectionEnd: CycleSelectionEnd,
  width: bigint,
): HeldStrobeSpan | undefined {
  const size = Math.min(conditions[0].length, conditions[1].length);
  if (size === 0 || conditions[0].some((gate, index) => index < size &&
      max(gate.start, conditions[1][index].start) >= min(gate.end, conditions[1][index].end))) return undefined;

  const paired: TimeWindow[][] = [];
  const losses: CycleSampleLoss[] = [];
  for (let gate = 0; gate < size; gate++) {
    const [reference, candidate] = groups.map(windows => windows[gate]);
    const missingReference = [...candidate].filter(([point]) => !reference.has(point));
    const missingCandidate = [...reference].filter(([point]) => !candidate.has(point));
    const samples = [...reference].flatMap(([point, window]) => {
      const other = candidate.get(point);
      if (!other) return [];
      return [{ start: max(window.start, other.start), end: min(window.end, other.end) }];
    });
    if (samples.some(sample => sample.end <= sample.start) || missingReference.length && missingCandidate.length)
      return undefined;
    paired.push(samples);
    if (!missingReference.length && !missingCandidate.length) continue;
    const side: 0 | 1 = missingReference.length ? 0 : 1;
    const points = (side === 0 ? missingReference : missingCandidate).map(([, window]) => window);
    const smaller = conditions[side][gate];
    const before = points.filter(point => point.end <= smaller.start);
    const after = points.filter(point => point.start >= smaller.end);
    if (before.length + after.length !== points.length) return undefined;
    losses.push({ side, gate, before, after });
  }
  if (!losses.length) return undefined;
  if (losses.length > 1) return heldCycleWithRepeatedLoss(conditions, groups, paired, losses, selectionEnd, width);
  const loss = losses[0];
  if (loss.before.length && loss.after.length) return undefined;
  const { side, gate } = loss;
  const before = loss.before.length > 0;
  const points = before ? loss.before : loss.after;
  const boundary = before ? conditions[side][gate].start : conditions[side][gate].end;
  if (points.some(point => (before ? point.end : point.start) === boundary)) return undefined;
  if (size === 1 && before && conditions[side].length === size && conditions[1 - side].length > size) {
    const samples = paired[0];
    return { spans: samples.slice(0, 1), exhaustedSide: side, exhaustedStart: conditions[side][0].start,
      cycle: { samples, conditions, leadingBoundary: false, heldOnly: true } };
  }
  if (conditions[side].length !== size || conditions[1 - side].length !== size) return undefined;
  const spans: TimeWindow[] = [];
  const earlier = paired.slice(0, before ? gate : gate + 1).flat();
  if (earlier.length) {
    // The mismatch can reach the first skipped strobe before the iterator exhausts a side.
    const stop = !before && gate === size - 1 ? earlier.at(-1)!.end : points[0].end;
    spans.push({ start: earlier[0].start, end: stop });
  }
  if (side === 0) {
    const remaining = paired.slice(before ? gate : gate + 1).flat();
    if (!before && gate > 0 && points.length > 1 && remaining.length > 1)
      spans.push({ start: remaining[1].start, end: remaining[0].end });
    else for (let index = Number(earlier.length > 0); index < remaining.length; index += 2)
      spans.push(remaining[index]);
  } else {
    for (let index = before ? gate : gate + 1; index < size; index++) {
      const samples = paired[index];
      if (!samples.length) continue;
      const last = index === size - 1;
      if (last && samples.length < 2 && (index > 1 || index === gate && earlier.length)) continue;
      if (!before && gate > 0 && points.length > 1 && index === gate + 1) {
        if (samples.length > 1) spans.push({ start: conditions[side][index].start, end: samples.at(-2)!.end });
      } else spans.push({ start: samples[0].start, end: samples.at(-1)!.end });
    }
  }
  const lastGate = conditions[side].at(-1)!;
  return { spans, exhaustedSide: side, exhaustedStart: lastGate.start,
    cycle: { samples: paired.flat(), conditions, leadingBoundary: false, heldOnly: true } };
}

function heldMultiEnableCycleSpan(
  rules: readonly [ComparisonTrigger, ComparisonTrigger],
  left: ReturnType<typeof strobeWindows>,
  right: ReturnType<typeof strobeWindows>,
  conditions: TimeWindow[][],
  selectionEnd: CycleSelectionEnd,
): HeldStrobeSpan | undefined {
  const [reference, candidate] = rules;
  if (!("periodFs" in reference) || !("periodFs" in candidate)) return undefined;
  const width = BigInt(reference.widthFs ?? "0");
  if (width <= 0n || width >= BigInt(reference.periodFs) || width !== BigInt(candidate.widthFs ?? "0") ||
      BigInt(reference.periodFs) !== BigInt(candidate.periodFs) ||
      left.enabled.length !== left.intervals.length || right.enabled.length !== right.intervals.length)
    return undefined;

  const byGate = [left, right].map(({ enabled, intervals }, side) => {
    const groups = conditions[side].map(() => new Map<bigint, TimeWindow>());
    let gate = 0;
    for (const [index, window] of intervals.entries()) {
      while (conditions[side][gate] && conditions[side][gate].end <= window.start) gate++;
      if (!groups[gate] || conditions[side][gate].start > window.start || conditions[side][gate].end < window.end)
        return undefined;
      groups[gate].set(enabled[index], window);
    }
    return groups;
  });
  if (byGate.some(groups => !groups)) return undefined;

  const count = Math.min(conditions[0].length, conditions[1].length);
  if (count === 0) return undefined;
  const spans: TimeWindow[] = [];
  const samples: TimeWindow[] = [];
  let active: TimeWindow | undefined;
  for (let index = 0; index < count; index++) {
    const [leftGate, rightGate] = conditions.map(gates => gates[index]);
    if (max(leftGate.start, rightGate.start) >= min(leftGate.end, rightGate.end))
      return heldCycleWithSkippedEnable(conditions, byGate as Map<bigint, TimeWindow>[][]);
    const [referenceSamples, candidateSamples] = byGate.map(groups => groups![index]);
    const points = [...new Set([...referenceSamples.keys(), ...candidateSamples.keys()])]
      .sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    for (const point of points) {
      const a = referenceSamples.get(point);
      const b = candidateSamples.get(point);
      if (a && b) {
        const start = max(a.start, b.start);
        const end = min(a.end, b.end);
        if (start >= end) return undefined;
        samples.push({ start, end });
        if (active) active.end = end;
        else active = { start, end };
        continue;
      }
      const gate = a ? rightGate : leftGate;
      const sample = (a ?? b)!;
      const boundary = gate.start === point + width ? gate.start : gate.end === point ? gate.end : undefined;
      if (boundary === undefined || boundary < sample.start || boundary > sample.end) {
        const interrupted = heldCycleWithMissingSamples(conditions, byGate as Map<bigint, TimeWindow>[][], selectionEnd, width);
        if (interrupted) return interrupted;
        const side: 0 | 1 = a ? 1 : 0;
        // An opening on the end of a strobe followed by an early closing
        // leaves the last complete window available before the next enable.
        if (index !== 1 || !active || spans.at(-1)?.end !== gate.start || gate.end >= point) return undefined;
        const next = conditions[side][index + 1];
        if (!next && conditions[side].length < conditions[1 - side].length) {
          spans.push(active);
        } else {
          const wider = byGate[1 - side]![index + 1];
          const nextSamples = wider && [...wider.values()];
          if (!next || !nextSamples || byGate[side]![index + 1].size ||
              !nextSamples.some(window => window.end === next.start) || nextSamples.at(-1)?.start !== next.end)
            return undefined;
          spans.push({ start: active.start, end: sample.end },
            { start: side === 0 ? nextSamples.at(-1)!.start : next.start, end: next.start });
        }
        return { spans, exhaustedSide: side, exhaustedStart: (next ?? gate).start,
          cycle: { samples, conditions, leadingBoundary: false, heldOnly: true } };
      }
      if (active) {
        // A zero-width comparison ends the current mismatch at the enable edge.
        active.end = boundary;
        spans.push(active);
        active = undefined;
      }
    }
  }
  if (active) spans.push(active);
  const exhaustedSide = conditions[0].length === conditions[1].length ? undefined :
    conditions[0].length < conditions[1].length ? 0 : 1;
  return { spans, exhaustedSide,
    exhaustedStart: exhaustedSide === undefined ? undefined : conditions[exhaustedSide].at(-1)!.start,
    cycle: { samples, conditions, leadingBoundary: !!(left.leadingBoundary || right.leadingBoundary) } };
}

function heldStrobeSpan(
  rules: readonly [ComparisonTrigger, ComparisonTrigger],
  left: ReturnType<typeof strobeWindows>,
  right: ReturnType<typeof strobeWindows>,
  conditions: TimeWindow[][],
  selectionEnd: CycleSelectionEnd,
): HeldStrobeSpan | undefined {
  if (conditions.some(windows => windows.length !== 1))
    return heldMultiEnableCycleSpan(rules, left, right, conditions, selectionEnd);
  const [referenceRule, candidateRule] = rules;
  const clock = "clock" in referenceRule;
  if ("clock" in referenceRule && "clock" in candidateRule) {
    if (BigInt(referenceRule.setupFs ?? "0") !== BigInt(candidateRule.setupFs ?? "0") ||
        BigInt(referenceRule.holdFs ?? "0") !== BigInt(candidateRule.holdFs ?? "0")) return undefined;
  } else if ("periodFs" in referenceRule && "periodFs" in candidateRule) {
    const width = BigInt(referenceRule.widthFs ?? "0");
    if (width !== BigInt(candidateRule.widthFs ?? "0")) return undefined;
    if (left.leadingBoundary || right.leadingBoundary ||
        left.trailingBoundary !== undefined || right.trailingBoundary !== undefined)
      return heldCycleBoundarySpan(left, right, conditions);
    if (width > 0n && conditions.some(([gate]) => left.points.some(point => point + width === gate.start)))
      return undefined;
  } else return undefined;
  const spans = [left, right].map(({ intervals, enabled }) =>
    intervals.length === 0 ? enabled.map(time => ({ start: time, end: time })) :
      intervals.length === enabled.length ? intervals : []);
  if (spans.some(windows => !windows.length)) return undefined;
  const [reference, candidate] = spans;
  const start = max(reference[0].start, candidate[0].start);
  const exhaustedSide = left.enabled.length === right.enabled.length ? undefined :
    left.enabled.length < right.enabled.length ? 0 : 1;
  if (left.enabled[0] === right.enabled[0]) {
    if (exhaustedSide === undefined) return undefined;
    const shorter = exhaustedSide === 0 ? left : right;
    const longer = exhaustedSide === 0 ? right : left;
    if (shorter.enabled.some((point, at) => point !== longer.enabled[at])) return undefined;
    const last = spans[exhaustedSide].at(-1)!;
    if (last.start === last.end) return { spans: [], exhaustedSide };
    const gateEnd = min(conditions[0][0].end, conditions[1][0].end);
    const stop = clock || gateEnd === longer.enabled[shorter.enabled.length]
      ? gateEnd : min(reference.at(-1)!.end, candidate.at(-1)!.end);
    return { spans: stop === start ? [] : [{ start, end: stop }], exhaustedSide };
  }
  const first = left.enabled[0] < right.enabled[0] ? 0 : 1;
  const early = spans[first];
  const later = spans[1 - first];
  const earlyStrobes = first === 0 ? left : right;
  const earlyPoints = earlyStrobes.enabled;
  const laterPoints = (first === 0 ? right : left).enabled;
  const disjoint = earlyPoints.at(-1)! < laterPoints[0];
  const nextEarly = early[1] ?? early[0];
  const firstSpan = { start, end: min(nextEarly.end, later[0].end) };
  const nominalOffset = earlyStrobes.points.indexOf(laterPoints[0]) -
    earlyStrobes.points.indexOf(earlyPoints[0]);
  const shifted = earlyPoints.slice(nominalOffset);
  const singleSequence = shifted.every((point, at) => point === laterPoints[at]);
  if (exhaustedSide === undefined && singleSequence && nominalOffset > 0 && nominalOffset <= 3) {
    if (first === 1) {
      // A later reference advances by two enabled strobes per report row.
      // The earlier candidate provides the endpoint, even when it precedes the start.
      const spans = later.flatMap((window, at) => at % 2 ? [] : [{
        start: window.start, end: min(window.end, early[Math.min(at + 1, early.length - 1)].end),
      }]);
      return { spans, exhaustedSide };
    }
    if (nominalOffset > 1 && nominalOffset <= early.length) {
      const zeroWidth = later[0].start === later[0].end;
      if (nominalOffset === 2 && (zeroWidth || disjoint)) return { spans: [firstSpan], exhaustedSide };
      const overlaps = shifted.map((_, at) => ({
        start: max(early[nominalOffset + at].start, later[at].start),
        end: min(early[nominalOffset + at].end, later[at].end),
      }));
      if (nominalOffset === 3) {
        // This iterator entry begins at the later enable before reaching its first strobe.
        const begin = conditions[1][0].start;
        if (overlaps.length) overlaps[0].start = begin;
        else overlaps.push({ start: begin, end: early.at(-1)!.end });
      }
      if (zeroWidth) return { spans: [overlaps[0], firstSpan], exhaustedSide };
      const spans = clock ? overlaps
        : [{ start: overlaps[0].start, end: overlaps.at(-1)!.end }];
      return { spans: [spans[0], firstSpan, ...spans.slice(1)], exhaustedSide };
    }
  }
  if (disjoint) {
    if (clock && exhaustedSide === first && earlyPoints.length === 1)
      firstSpan.end = min(conditions[first][0].end, later[0].end);
    if (!clock && exhaustedSide === first && conditions[first][0].end === start)
      firstSpan.end = start;
    return { spans: [firstSpan], exhaustedSide };
  }
  if (exhaustedSide !== undefined) {
    // The cycle iterator can carry the first mismatch through the later
    // candidate's enabled strobes when its first point pairs to the next
    // reference point.
    if (!clock && first === 0 && laterPoints[0] === earlyPoints[1] &&
        later[0].start < later[0].end && later[0].start < nextEarly.end)
      firstSpan.end = min(early.at(-1)!.end, later.at(-1)!.end);
    const uninterrupted = earlyPoints.length === earlyStrobes.points.length;
    if (uninterrupted) {
      if (laterPoints.some((point, at) => point !== earlyPoints[at + 1])) return undefined;
      if (first === 1) return { spans: later.filter((_, at) => at % 2 === 0), exhaustedSide };
      if (clock && later[0].start < later[0].end && later.length > 1)
        return { spans: later.slice(0, -1), exhaustedSide };
    }
    return { spans: [firstSpan], exhaustedSide };
  }
  const paired = earlyPoints.slice(1);
  if (paired.some((point, at) => point !== laterPoints[at])) return undefined;
  if (!clock && first === 0) {
    if (later[0].start < later[0].end)
      firstSpan.end = min(early.at(-1)!.end, later.at(-1)!.end);
    return { spans: [firstSpan], exhaustedSide };
  }
  if (first === 0) {
    if (later[0].start === later[0].end) return { spans: [firstSpan], exhaustedSide };
    return { spans: paired.map((_, at) => ({
      start: max(early[at + 1].start, later[at].start),
      end: min(early[at + 1].end, later[at].end),
    })), exhaustedSide };
  }
  const trailing = { start: later.at(-1)!.start, end: early.at(-1)!.end };
  return { spans: [firstSpan, trailing], exhaustedSide };
}

async function* valueChanges(events: AsyncGenerator<TimedValue>) {
  let previous: TimedValue | undefined;
  for await (const event of events) {
    if (previous && previous.value === event.value) continue;
    previous = event;
    yield event;
  }
}

async function heldValue(events: AsyncGenerator<TimedValue>) {
  try {
    const sample = await events.next();
    return !sample.done && (await events.next()).done ? sample.value.value : undefined;
  } finally {
    await events.return(undefined);
  }
}

async function* strobeOpeningValues(events: AsyncGenerator<TimedValue>, windows: TimeWindow[],
  changesAtOpening?: Map<bigint, string[]>) {
  try {
    let next = await events.next();
    let value: string | undefined;
    for (const { start } of windows) {
      let opening: TimedValue | undefined;
      while (!next.done && next.value.time <= start) {
        if (next.value.time === start) {
          opening ??= next.value;
          if (changesAtOpening && value !== undefined && next.value.value !== undefined && next.value.value !== value) {
            const changes = changesAtOpening.get(start);
            if (changes) changes.push(next.value.value);
            else changesAtOpening.set(start, [next.value.value]);
          }
        }
        value = next.value.value;
        next = await events.next();
      }
      // The lagging side holds the value from the opening event for this
      // strobe. The remaining changes are visible at the next opening.
      yield { time: start, value: opening ? opening.value : value };
    }
  } finally {
    await events.return(undefined);
  }
}

async function* holdUntilStrobeOpens(events: AsyncGenerator<TimedValue>, start: bigint, opening: bigint) {
  let pending: TimedValue | undefined;
  for await (const event of events) {
    if (event.time > start && event.time < opening) {
      pending = event;
      continue;
    }
    if (pending) {
      if (event.time > opening) yield { time: opening, value: pending.value };
      pending = undefined;
    }
    yield event;
  }
  if (pending) yield { time: opening, value: pending.value };
}

async function nextRecordedChange(
  source: CompareSource, signal: CompareSignal, after: bigint, scale: bigint, operation: AbortSignal,
  endTick = BigInt(source.meta.end),
  ordered = false,
) {
  let previous: string | undefined;
  const queryStart = max(BigInt(source.meta.start), after / scale);
  if (queryStart > endTick) return undefined;
  for await (const [tick, value] of readSignalEvents(source, signal, queryStart, endTick, operation, ordered)) {
    if (previous !== undefined && value !== previous && tick * scale > after) return tick * scale;
    previous = value;
  }
  return undefined;
}

async function firstEnableTail(events: AsyncGenerator<TimedValue>, gateEnd: bigint, after?: bigint) {
  try {
    const first = await events.next();
    if (first.done || first.value.value === undefined) return undefined;
    const initial = first.value.value;
    let value = initial;
    let changes = 0;
    let changeTime: bigint | undefined;
    let atEnd: TimedValue | undefined;
    let withinFirstEnable = true;
    for (let next = await events.next(); !next.done; next = await events.next()) {
      if (next.value.value === undefined) return undefined;
      if (next.value.time === after) {
        atEnd = next.value;
        break;
      }
      changes++;
      changeTime = next.value.time;
      withinFirstEnable &&= changeTime < gateEnd;
      if (changes > 1 && !withinFirstEnable) return undefined;
      value = next.value.value;
    }
    return { initial, value, changes, changeTime, withinFirstEnable, atEnd };
  } finally {
    await events.return(undefined);
  }
}

type CycleComparisonSpan = TimeWindow & { values?: readonly [string, string] };

function comparePairedCycleTransitions(
  left: NonNullable<Awaited<ReturnType<typeof firstEnableTail>>>,
  right: NonNullable<Awaited<ReturnType<typeof firstEnableTail>>>,
  windows: TimeWindow[],
  gates: TimeWindow[],
  trigger: Extract<ComparisonTrigger, { periodFs: string }>,
  comparison: TimeWindow,
  options: DigitalMatchOptions,
) {
  const leftChange = left.changeTime!;
  const rightChange = right.changeTime!;
  const first = min(leftChange, rightChange);
  const last = max(leftChange, rightChange);
  const side: 0 | 1 = leftChange <= rightChange ? 0 : 1;
  const laterSide: 0 | 1 = side === 0 ? 1 : 0;
  const origin = comparison.start + BigInt(trigger.delayFs ?? "0");
  const initial = [left.initial, right.initial] as const;
  const final = [left.value, right.value] as const;
  const beganDifferent = !sameValue(...initial, options);
  const endsDifferent = !sameValue(...final, options);
  if (beganDifferent !== endsDifferent) return undefined;
  const spans: CycleComparisonSpan[] = [];
  const result = { spans, side, change: first, beganDifferent, exhaustedAt: undefined as bigint | undefined,
    reference: left.initial, candidate: right.initial };
  if (!beganDifferent && first === last) return result;

  const firstGate = gates.findIndex(gate => first < gate.end);
  const atSelectionEnd = last === comparison.end && gates.at(-1)!.end === last;
  const lastGate = atSelectionEnd ? gates.length - 1 : gates.findIndex(gate => last < gate.end);
  if (firstGate !== lastGate) {
    const previous = gates[firstGate];
    if (!previous || first < previous.start) return undefined;
    if (firstGate === gates.length - 1 && lastGate === -1 && first >= gates[firstGate].start) {
      if (beganDifferent) spans.push(windows[0]);
      return { ...result, side: laterSide, exhaustedAt: gates[0].start };
    }
    if (lastGate !== firstGate + 1 || firstGate > 1) return undefined;
    const next = gates[lastGate];
    const earlier = windows.filter(window => window.start >= previous.start && window.start < previous.end);
    const active = windows.filter(window => window.start >= next.start);
    if (!earlier.length || !active.length || atSelectionEnd) return undefined;
    if (last === previous.end) {
      if (first < earlier.at(-1)!.start || firstGate !== 0) return undefined;
      if (beganDifferent) {
        spans.push(windows[0]);
        if (side === 1) {
          for (let index = 0; index < active.length; index += 2)
            spans.push({ ...active[index], values: final });
        } else {
          const current = active.filter(window => window.start < next.end);
          const later = active.slice(current.length);
          if (current.length) spans.push({ start: next.start, end: current.at(-1)!.end, values: final });
          if (later.length > 1) spans.push({ start: later[0].start, end: later.at(-1)!.end, values: final });
        }
      }
      return { ...result, side: laterSide, exhaustedAt: gates.at(-1)!.start };
    }
    if (last < next.start || first < earlier.at(-1)!.start) return undefined;
    if (beganDifferent) {
      spans.push(windows[0]);
      const sample = active.find(window => window.end > last);
      if (sample) spans.push({ start: last === next.start ? last : max(last, sample.start),
        end: active.at(-1)!.end, values: final });
      if (last === next.start && firstGate > 0)
        spans.push({ start: last, end: earlier.at(-1)!.end, values: final });
    } else if (last > next.start && firstGate > 0) {
      const values = side === 0 ? [left.value, right.initial] as const : [left.initial, right.value] as const;
      spans.push({ start: next.start, end: earlier.at(-1)!.end, values });
      if (earlier.length > 1) spans.push({ start: next.start, end: earlier[0].end, values });
    }
    return result;
  }
  const gate = gates[firstGate];
  const inGap = !gate || last < gate.start;
  if (!inGap && first < gate.start) {
    if (firstGate < 1 || firstGate > 2) return undefined;
    const period = BigInt(trigger.periodFs);
    const width = BigInt(trigger.widthFs ?? "0");
    if (width <= 0n || width >= period) return undefined;
    const active = windows.filter(window => window.start >= gate.start && window.start < gate.end);
    if (!active.length) return undefined;
    const firstSample = active[0];
    const previous = gates[firstGate - 1];
    const earlier = windows.filter(window => window.start >= previous.start && window.start < previous.end);
    if (!earlier.length) return undefined;
    const mismatch = side === 0 ? [left.value, right.initial] as const : [left.initial, right.value] as const;
    result.exhaustedAt = gates.at(-1)!.start;
    if (beganDifferent) spans.push(windows[0]);
    if (firstGate === 1) {
      if (side === 0) {
        const samples = beganDifferent
          ? windows.filter(window => window.start >= last)
          : active.filter(window => window.start < last);
        for (let index = 0; index < samples.length; index += 2)
          spans.push({ ...samples[index], values: beganDifferent ? final : mismatch });
      } else if (beganDifferent) {
        const remaining = active.filter(window => window.end > last);
        const sample = remaining[0];
        const retainsCurrent = sample && (remaining.length > 1 || last < firstSample.end);
        if (retainsCurrent) spans.push({ start: last === gate.start ? last : max(last, sample.start),
          end: active.at(-1)!.end, values: final });
        const nextGate = gates[firstGate + 1];
        const nextSamples = nextGate ? windows.filter(window => window.start >= nextGate.start) : [];
        if (nextSamples.length > Number(!!retainsCurrent)) spans.push({
          start: last === active.at(-1)!.start ? nextGate.start : nextSamples[0].start,
          end: windows.at(-1)!.end, values: final });
      } else if (last > gate.start) {
        const end = min(max(last, firstSample.start), firstSample.end);
        spans.push({ start: gate.start, end, values: mismatch });
        for (const sample of active.slice(1)) {
          if (sample.start >= last) break;
          spans.push({ start: sample.start, end: min(last, sample.end), values: mismatch });
        }
      }
      return result;
    }

    const previousEnd = earlier[0].end;
    if (side === 0) {
      if (beganDifferent && !atSelectionEnd) {
        const samples = active.filter(sample => sample.start !== gate.start && sample.end > last);
        for (let index = 0; index < samples.length; index += 2) {
          const start = samples[index].start;
          const previousSample = earlier[active.indexOf(samples[index])] ?? earlier.at(-1)!;
          const end = previousSample.start - (previousSample.start - origin) % period + width;
          spans.push({ start, end, values: final });
        }
      } else if (!beganDifferent && last > firstSample.start) {
        spans.push({ start: firstSample.start, end: previousEnd, values: mismatch });
      }
    } else if (beganDifferent ? last === gate.start : last > gate.start) {
      const values = beganDifferent ? final : mismatch;
      const lastEarlier = earlier.at(-1)!;
      if (active.length > 1 && lastEarlier !== earlier[0]) {
        const end = lastEarlier.start - (lastEarlier.start - origin) % period + width;
        spans.push({ start: gate.start, end, values });
      }
      spans.push({ start: gate.start, end: previousEnd, values });
    }
    return result;
  }

  if (!beganDifferent) {
    if (inGap) return result;
    const values = side === 0 ? [left.value, right.initial] as const : [left.initial, right.value] as const;
    if (!sameValue(...values, options)) {
      const sample = windows.find(window => window.start >= gate.start);
      if (firstGate > 0 && first === gate.start && sample && last < sample.start) {
        spans.push({ start: first, end: sample.start, values });
        return result;
      }
      for (const window of windows) {
        const start = max(first, window.start);
        const end = min(last, window.end);
        if (start < end) spans.push({ start, end, values });
      }
    }
    return result;
  }

  if (inGap || first === last && first === gate.start) {
    if (windows[0].start < first) spans.push(windows[0]);
    const next = gate && windows.find(window => window.start >= gate.start);
    if (next) spans.push({ start: inGap ? next.start : gate.start, end: windows.at(-1)!.end, values: final });
    return result;
  }

  if (firstGate > 0) {
    const samples = windows.filter(window => window.start >= gate.start && window.start < gate.end);
    if (!samples.length || firstGate > 2) return undefined;
    spans.push(windows[0]);
    const period = BigInt(trigger.periodFs);
    const width = BigInt(trigger.widthFs ?? "0");
    if (width <= 0n || width >= period) return undefined;
    const lastSample = windows.at(-1)!;
    const firstSample = samples[0];
    const retainAtFirstSample = firstGate === 1 && first < firstSample.end;
    const coversTransition = samples.find(sample => sample.start < first && first < sample.end);
    const held = first === last && (retainAtFirstSample || coversTransition);
    for (const [index, sample] of samples.entries()) {
      const start = index === 0 && firstGate === 1 ? gate.start : sample.start;
      if (held && (retainAtFirstSample || sample === coversTransition)) {
        spans.push({ start, end: lastSample.end });
        break;
      }
      if (sample.start >= first && !(index === 0 && retainAtFirstSample && first > gate.start)) break;
      const end = min(max(first, sample.start), sample.end);
      if (start < end) spans.push({ start, end });
    }
    if (firstGate === 2) {
      const previous = gates[firstGate - 1];
      const earlier = windows.filter(window => window.start >= previous.start && window.start < previous.end);
      const lastEarlier = earlier.at(-1);
      if (lastEarlier && lastEarlier !== earlier[0]) {
        const end = lastEarlier.start - (lastEarlier.start - origin) % period + width;
        spans.push({ start: gate.start, end });
      }
      if (earlier.length) spans.push({ start: gate.start, end: earlier[0].end });
    }
    const next = !held && windows.find(window => window.end > last);
    if (next) spans.push({ start: max(last, next.start), end: lastSample.end, values: final });
    return result;
  }

  for (const window of windows) {
    if (window.start >= first) break;
    spans.push({ start: window.start, end: min(first, window.end) });
  }
  const next = windows.find(window => window.end > last);
  if (next) spans.push({ start: max(last, next.start), end: windows.at(-1)!.end, values: final });
  return result;
}

function compareCycleGapConvergence(
  reference: Awaited<ReturnType<typeof firstEnableTail>>,
  candidate: Awaited<ReturnType<typeof firstEnableTail>>,
  windows: TimeWindow[],
  gates: TimeWindow[],
  trigger: Extract<ComparisonTrigger, { periodFs: string }>,
  comparison: TimeWindow,
  options: DigitalMatchOptions,
) {
  if (!reference || !candidate || windows.length < 3 || gates.length < 2 ||
      !sameValue(reference.initial, candidate.initial, options)) return undefined;
  const histories = [reference, candidate];
  if (histories.some(side => side.changes !== 1 && (side.changes !== 0 || !side.atEnd))) return undefined;
  const times = histories.map(side => side.changeTime ?? side.atEnd!.time);
  const values = histories.map(side => side.changeTime !== undefined ? side.value : side.atEnd!.value!);
  if (!sameValue(values[0], values[1], options)) return undefined;

  const side = times[0] <= times[1] ? 0 : 1;
  const [first, last] = [times[side], times[1 - side]];
  const gate = gates.at(-1)!;
  const precedingGate = gates.at(-2)!;
  const sampled = windows.at(-1)!;
  if (first < precedingGate.end || first >= gate.start || last >= gate.end && last !== comparison.end ||
      sampled.start < gate.start || windows.at(-2)!.start >= gate.start ||
      histories[1 - side].changes > 0 && histories[1 - side].atEnd ||
      histories[side].atEnd && !sameValue(histories[side].initial, histories[side].atEnd!.value!, options))
    return undefined;

  const spans: TimeWindow[] = [];
  const width = BigInt(trigger.widthFs ?? "0");
  const period = BigInt(trigger.periodFs);
  const origin = comparison.start + BigInt(trigger.delayFs ?? "0");
  const boundary = gate.start >= origin + width && (gate.start - origin - width) % period === 0n;
  const reportStart = side === 0 && !boundary ? sampled.start : gate.start;
  if (last > reportStart && (!histories[side].atEnd || last > sampled.end))
    spans.push({ start: reportStart, end: origin + 2n * period + width });
  return { side, spans, change: first, beganDifferent: false,
    exhaustedAt: last >= gate.start ? gate.start : undefined,
    reference: side === 0 ? values[0] : reference.initial,
    candidate: side === 1 ? values[1] : candidate.initial };
}

function compareCycleEnableGap(
  reference: Awaited<ReturnType<typeof firstEnableTail>>,
  candidate: Awaited<ReturnType<typeof firstEnableTail>>,
  windows: TimeWindow[],
  gates: TimeWindow[],
  trigger: Extract<ComparisonTrigger, { periodFs: string }>,
  comparisonStart: bigint,
  options: DigitalMatchOptions,
) {
  if (!reference || !candidate) return undefined;
  const side = reference.changes === 1 && !candidate.changes ? 0 :
    candidate.changes === 1 && !reference.changes ? 1 : undefined;
  if (side === undefined) return undefined;
  const change = (side === 0 ? reference : candidate).changeTime!;
  const nextGate = gates.findIndex((gate, index) => index > 0 && change < gate.start && change >= gates[index - 1].end);
  if (nextGate < 0) return undefined;
  const beganDifferent = !sameValue(reference.initial, candidate.initial, options);
  const endsDifferent = !sameValue(reference.value, candidate.value, options);
  if (beganDifferent === endsDifferent) return undefined;
  const exhaustedAt = windows.length >= 2 && windows[1].end <= change ? gates.at(-1)!.start : undefined;
  if (beganDifferent) {
    const spans = windows[0].end <= change ? [windows[0]] : [];
    return { side, change, beganDifferent, exhaustedAt, spans, reference: reference.initial, candidate: candidate.initial };
  }
  const after = windows.filter(span => span.start > change);
  const spans: TimeWindow[] = [];
  if (after.length) {
    const first = after[0];
    const tail = after.at(-1)!;
    if (exhaustedAt === undefined) spans.push({ start: first.start, end: tail.end });
    else {
      const activeGate = gates.find(gate => gate.start <= first.start && first.start < gate.end)!;
      const precedingCount = windows.length - after.length;
      const previous = windows[precedingCount - 1];
      const delayedPastGap = activeGate.start === exhaustedAt && precedingCount > 2;
      const period = BigInt(trigger.periodFs);
      const width = BigInt(trigger.widthFs ?? "0");
      const origin = comparisonStart + BigInt(trigger.delayFs ?? "0");
      const atWindowEnd = width > 0n && activeGate.start >= origin + width &&
        (activeGate.start - origin - width) % period === 0n;
      if (side === 0) {
        // The changing reference visits every other strobe after a gap.
        const usePreviousEndpoints = delayedPastGap;
        if (atWindowEnd) spans.push({ start: activeGate.start, end: usePreviousEndpoints ? previous.end : activeGate.start });
        for (const [index, window] of after.entries()) {
          if (index % 2 !== Number(atWindowEnd)) continue;
          const prior = index === 0 ? previous : after[index - 1];
          spans.push({ start: window.start, end: usePreviousEndpoints ? prior.end : window.end });
        }
      } else if (delayedPastGap) {
        spans.push({ start: activeGate.start, end: previous.end });
        if (after.length > 2) spans.push({ start: first.start, end: after.at(-2)!.end });
      } else {
        const lastInGate = after.findLastIndex(window => window.start < activeGate.end);
        if (atWindowEnd) spans.push({ start: activeGate.start, end: activeGate.start });
        spans.push({ start: atWindowEnd ? first.start : activeGate.start, end: after[lastInGate].end });
        if (lastInGate + 2 < after.length)
          spans.push({ start: after[lastInGate + 1].start, end: tail.end });
      }
    }
  }
  return { side, change, beganDifferent, exhaustedAt, spans, reference: reference.value, candidate: candidate.value };
}

async function readCycleChanges(events: AsyncGenerator<TimedValue>, end: bigint, maxTransitions = 100000) {
  try {
    const initial = await events.next();
    if (initial.done || initial.value.value === undefined) return undefined;
    const transitions: { time: bigint; value: string }[] = [];
    for await (const event of events) {
      if (event.value === undefined || transitions.length === maxTransitions) return undefined;
      transitions.push({ time: event.time, value: event.value });
      // Keep the first pending change and distinguish a pulse from a longer
      // history. Once the iterator advances past the selection it can stop.
      if (transitions.length >= 3 && event.time > end) break;
    }
    return { initial: initial.value.value, transitions };
  } finally {
    await events.return(undefined);
  }
}

type CycleHistory = NonNullable<Awaited<ReturnType<typeof readCycleChanges>>>;

type FutureCondition = { closes?: bigint; opens?: bigint };

function cycleValueAt(history: CycleHistory, time: bigint) {
  return history.transitions.findLast(record => record.time <= time)?.value ?? history.initial;
}

function compareInitialPeriodicChanges(
  histories: readonly [CycleHistory, CycleHistory],
  { origin, end, start, golden, secondary, width, offset, firstOffset, first, delayed }: {
    origin: bigint; end: bigint; start: bigint; golden: bigint; secondary: bigint; width: bigint;
    offset: bigint; firstOffset: bigint; first: boolean; delayed: boolean;
  },
  options: DigitalMatchOptions,
) {
  const cycles = (end - origin) / golden;
  const fast = min(golden, secondary);
  const slow = max(golden, secondary);
  if (cycles < 2n || cycles > 3n || fast * 6n !== slow * 5n || width * 2n !== fast ||
      !sameValue(histories[0].initial, histories[1].initial, options)) return;
  const inRange = histories.map(history => history.transitions.filter(change => change.time <= end));
  if (inRange.some((changes, side) => changes.length > 2 || changes.length === 2 &&
      !sameValue(changes[1].value, histories[side].initial, options))) return;

  const closes = (cycle: bigint) => min(end, origin + cycle * fast + width);
  const opens = (cycle: bigint) => origin + cycle * golden;
  const valuesAt = (time: bigint): [string, string] =>
    [cycleValueAt(histories[0], time), cycleValueAt(histories[1], time)];
  const changeTimes = histories.flatMap(history => history.transitions.map(change => change.time));
  type Pending = { side: 0 | 1; change: CycleHistory["transitions"][number] };
  const spans: (TimeWindow & { values: [string, string]; pending?: Pending })[] = [];
  const append = (start: bigint, end: bigint, values: [string, string], pending?: Pending) => {
    if (!sameValue(values[0], values[1], options)) spans.push({ start, end, values, pending });
  };
  const pendingChange = (side: 0 | 1) => {
    const change = histories[side].transitions.find(change => change.time > end);
    return change ? { side, change } : undefined;
  };
  const compare = (opening: bigint, close: bigint, retain = false, pending?: Pending) => {
    opening = max(start, opening);
    if (opening >= close) return;
    const times = [opening, ...new Set(changeTimes.filter(time => opening < time && time < close))]
      .sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
    let mismatch: { time: bigint; values: [string, string] } | undefined;
    for (const time of times) {
      const values = valuesAt(time);
      if (pending) values[pending.side] = pending.change.value;
      if (!sameValue(values[0], values[1], options)) mismatch ??= { time, values };
      else if (mismatch) {
        if (retain) break;
        append(mismatch.time, time, mismatch.values, pending);
        mismatch = undefined;
      }
    }
    if (mismatch) append(mismatch.time, close, mismatch.values, pending);
  };
  const comparePendingOpening = (side: 0 | 1, opening: bigint, close: bigint) => {
    const pending = pendingChange(side);
    if (!pending) return;
    const values = valuesAt(opening);
    values[side] = pending.change.value;
    append(opening, close, values, pending);
  };

  const fasterReference = golden < secondary;
  if (offset < 0n && (firstOffset === 0n || delayed)) {
    // A later pair can retain the first mismatch through the candidate
    // aperture and resume at the third reference opening.
    const firstClose = min(end, origin + secondary + width);
    if (fasterReference) append(opens(1n), firstClose, valuesAt(opens(1n)));
    else compare(opens(1n), firstClose, true);
    if (!fasterReference && !spans.length) compare(opens(2n), closes(2n));
    if (cycles === 3n && spans.length && spans[0].start < opens(2n))
      append(opens(3n), closes(3n), valuesAt(opens(3n)));
    return spans;
  }

  const delayedPrimary = delayed && first && offset > 0n;
  const unshiftedPeer = delayed && !first && offset === 0n && firstOffset > 0n;
  const peerClip = unshiftedPeer ? firstOffset : 0n;
  compare(origin, closes(0n) - peerClip);
  compare(opens(1n) + (fasterReference ? peerClip : 0n), closes(1n) - (fasterReference ? 0n : peerClip));
  if (unshiftedPeer && !fasterReference) {
    if (cycles === 3n && spans.length) append(opens(3n), closes(3n) - peerClip, valuesAt(opens(3n)));
    return spans;
  }

  const persistent = inRange.map(changes => changes.length === 1);
  const firstMismatch = spans.at(-1);
  const bothPersistent = persistent.every(Boolean);
  const candidateChangesInAperture = inRange[1].some(change => opens(1n) < change.time && change.time < closes(1n));
  const holdsAcrossApertures = delayedPrimary && (bothPersistent || fasterReference && !persistent[0] && persistent[1]) ||
    fasterReference && !unshiftedPeer && offset === 0n && bothPersistent && candidateChangesInAperture;
  if (firstMismatch && holdsAcrossApertures) {
    firstMismatch.end = closes(cycles);
    return spans;
  }
  if (firstMismatch && bothPersistent && offset < 0n) return spans;

  const extendSecond = firstMismatch && persistent.some(Boolean) && inRange.every(changes => changes.length <= 1);
  if (extendSecond) {
    const pending = bothPersistent || unshiftedPeer ? undefined : pendingChange(persistent[0] ? 0 : 1);
    const close = unshiftedPeer && cycles === 2n ? min(closes(cycles), end - peerClip) : closes(cycles);
    compare(opens(2n), close, false, pending);
    return spans;
  }
  compare(opens(2n), min(closes(2n), end - peerClip));
  if (cycles < 3n) return spans;

  // The last reference opening may reuse a pending change. A previously
  // reported mismatch at the second opening has already used that value.
  if (fasterReference && offset >= 0n) compare(opens(3n), closes(3n));
  const last = spans.at(-1);
  if (last && last.start >= opens(2n)) return spans;
  if (delayedPrimary) comparePendingOpening(1, opens(3n), closes(3n));
  else if (offset < 0n && (!last || last.end === closes(1n) &&
      (fasterReference ? last.start > opens(1n) : last.start === opens(1n))))
    comparePendingOpening(0, opens(3n), closes(3n));
  return spans;
}

function reopenedCycleLimits(start: bigint, end: bigint, fast: bigint, slow: bigint, width: bigint) {
  const firstFast = start + 3n * fast;
  const firstSlow = start + 3n * slow;
  if (end < firstSlow) return;
  const limits = [min(end, end < firstFast + fast ? firstFast + width :
    end < firstSlow + slow ? firstSlow + width : firstFast + fast + width)];
  let opening = firstFast + fast;
  let fastOpening = firstFast + 3n * fast;
  let slowOpening = firstSlow + 2n * slow;
  while (max(fastOpening, slowOpening) <= end) {
    opening = max(fastOpening, slowOpening);
    limits.push(min(end, min(fastOpening, slowOpening) + width));
    fastOpening += 2n * fast;
    slowOpening += 2n * slow;
  }
  return { limits: limits.reverse(), opening };
}

function reopenedUnequalCycle(
  histories: readonly (CycleHistory | undefined)[], tails: FutureCondition[], { start, end }: TimeWindow,
  periods: readonly [bigint, bigint], widths: readonly [bigint, bigint], offset: bigint,
) {
  const [left, right] = tails;
  if (left.closes === undefined || right.closes === undefined || left.opens === undefined || right.opens === undefined) return;
  const next = histories.map(history => history?.transitions.find(change => change.time > end));
  const phases = next.map((change, side) => !change ? "empty" :
    change.time < tails[side].closes! ? "before" : change.time < tails[side].opens! ? "gap" : "after");
  const faster = min(...periods);
  const slower = max(...periods);
  const side: 0 | 1 = periods[0] > periods[1] ? 0 : 1;
  // The restart iterator is verified for schedules with overlapping first
  // apertures and staggered third openings.
  if (slower * 5n !== faster * 6n || widths.some(width => 2n * width !== faster)) return;
  if (phases.every(phase => phase === "before" || phase === "empty"))
    return { mode: "original" as const };
  if (phases.every(phase => phase === "gap"))
    return offset < 0n ? { mode: "original" as const, side: 0 as const, suppressLookahead: true } :
      { mode: "closed" as const };
  if (phases.some(phase => phase === "gap" || phase === "before")) return;
  const anchor = offset < 0n ? left.opens : max(left.opens, right.opens);
  const staticPair = histories.every(history => history?.transitions.every(change => change.time > end));
  const shiftedSide = offset < 0n ? 0 : 1;
  const restart = offset && phases[shiftedSide] === "after" && !staticPair
    ? reopenedCycleLimits(start, end, faster, slower, widths[0]) : undefined;
  const record = phases[side] === "after" && (offset >= 0n || side === 0 || staticPair);
  const firstReopenedLimit = start + 4n * faster;
  let peer: ReopenedConditionCursor = { side };
  if (record) {
    if (staticPair || offset === 0n || offset > 0n &&
        (phases.every(phase => phase === "after") && end >= firstReopenedLimit ||
          phases[0] === "after" && phases[1] === "empty" && side === 0)) {
      peer = { side, atReopen: true };
    } else if (offset > 0n && phases[0] === "empty" && side === 1) {
      peer = { side: 0 };
    } else if (offset < 0n && restart) {
      peer = end < restart.opening + faster ? { side: 1 } : { side, atReopen: true };
    }
  }
  if (offset < 0n && restart && peer.side === 1) peer.emitWithoutExhaustion = true;
  if (staticPair) peer.sample = max(left.opens, right.opens);
  return { mode: "reopen" as const, side, time: record ? tails[side].opens : undefined, peer,
    limits: restart?.limits ?? [], anchor, next, shiftedSide };
}

function fasterSecondaryPendingWindows(
  origin: bigint, anchor: bigint, end: bigint,
  goldenPeriod: bigint, secondaryPeriod: bigint, goldenWidth: bigint, secondaryWidth: bigint,
) {
  const secondaryAtOrBefore = (time: bigint) => origin + (time - origin) / secondaryPeriod * secondaryPeriod;
  const closeAt = (time: bigint) => {
    const preceding = secondaryAtOrBefore(time);
    const following = preceding + secondaryPeriod;
    return min(end, min(time + goldenWidth, (following <= end ? following : preceding) + secondaryWidth));
  };
  let close = closeAt(anchor);
  for (let golden = anchor + goldenPeriod; golden <= end; golden += goldenPeriod) {
    const secondary = secondaryAtOrBefore(golden - 1n);
    if (secondary + secondaryWidth <= golden) {
      const windows = [{ start: anchor, end: secondary + secondaryWidth }];
      const resumed = golden + goldenPeriod;
      if (resumed <= end) {
        windows.push({ start: resumed, end: min(end, secondaryAtOrBefore(resumed) + secondaryWidth) });
        return { windows, complete: end <= resumed + goldenPeriod, pending: true };
      }
      // The secondary aperture closed before the next golden opening.
      // Later signal pairs can report exhaustion at the retained opening.
      return { windows, complete: true, pending: false };
    }
    close = closeAt(golden);
  }
  return { windows: [{ start: anchor, end: close }], complete: true, pending: true };
}

function fasterSecondaryPairedWindows(
  golden: bigint, secondary: bigint, end: bigint,
  goldenPeriod: bigint, secondaryPeriod: bigint, goldenWidth: bigint, secondaryWidth: bigint,
) {
  const windows: TimeWindow[] = [];
  const extendsFirst = golden < secondary && golden + goldenPeriod <= end;
  const firstClose = extendsFirst ? secondary + secondaryWidth : min(golden + goldenWidth, secondary + secondaryWidth);
  windows.push({ start: golden, end: min(end, firstClose) });
  golden += 2n * goldenPeriod;
  secondary += 2n * secondaryPeriod;
  for (; golden <= end; golden += 2n * goldenPeriod, secondary += 2n * secondaryPeriod)
    windows.push({ start: golden, end: min(end, min(golden + goldenWidth, secondary + secondaryWidth)) });
  return { windows, complete: true, pending: end < secondary - secondaryPeriod };
}

function fasterSecondaryHeldWindows(
  origin: bigint, anchor: bigint, end: bigint,
  goldenPeriod: bigint, secondaryPeriod: bigint, goldenWidth: bigint, secondaryWidth: bigint,
  retainPairedOpenings = false,
) {
  const secondaryAtOrBefore = (time: bigint) => origin + (time - origin) / secondaryPeriod * secondaryPeriod;
  const windows: TimeWindow[] = [];
  let opening = anchor;
  let close = anchor;
  for (let golden = anchor; golden <= end; golden += goldenPeriod) {
    const secondary = secondaryAtOrBefore(golden - 1n);
    if (golden !== opening && secondary + secondaryWidth <= golden) {
      windows.push({ start: opening, end: secondary + secondaryWidth });
      golden += goldenPeriod;
      opening = golden;
      if (opening > end) return { windows, complete: true, pending: false };
      const paired = secondaryAtOrBefore(opening);
      if (retainPairedOpenings && paired + secondaryWidth > opening) {
        // After resuming inside a secondary aperture, the held values use
        // every other opening on each schedule until the selection ends.
        const resumed = fasterSecondaryPairedWindows(opening, paired, end,
          goldenPeriod, secondaryPeriod, goldenWidth, secondaryWidth);
        return { ...resumed, windows: windows.concat(resumed.windows) };
      }
    }
    const active = secondaryAtOrBefore(golden);
    const next = active + secondaryPeriod;
    close = min(end, min(golden + goldenWidth, (next <= end ? next : active) + secondaryWidth));
  }
  windows.push({ start: opening, end: close });
  return { windows, complete: true, pending: true };
}

function retainedUnequalCycleData(
  histories: readonly (CycleHistory | undefined)[], { start, end }: TimeWindow,
  periods: readonly [bigint, bigint], widths: readonly [bigint, bigint], offset: bigint,
  options: DigitalMatchOptions,
) {
  const [goldenPeriod, secondaryPeriod] = periods;
  if (max(...periods) - min(...periods) >= min(...widths)) return;
  const slot = min(...periods);
  const [left, right] = histories;
  if (!left || !right || !sameValue(left.initial, right.initial, options)) return;
  const transitions = histories.map(history => history!.transitions.filter(change => change.time <= end));
  const pulseSide = transitions[0].length === 2 && transitions[1].length === 1 ? 0 :
    transitions[1].length === 2 && transitions[0].length === 1 ? 1 : undefined;
  if (pulseSide === undefined) return;
  const peer = 1 - pulseSide;
  const [pulse, returns] = transitions[pulseSide];
  const [held] = transitions[peer];
  const localTime = (side: number, time: bigint) => time - (side === 1 ? offset : 0n);
  const width = min(...widths);
  const pulseTime = localTime(pulseSide, pulse.time);
  const turns = [localTime(pulseSide, returns.time), localTime(peer, held.time)] as const;
  const secondGolden = start + 2n * goldenPeriod;
  const secondSecondaryClose = start + 2n * secondaryPeriod + widths[1];
  const afterSecondaryClose = goldenPeriod > secondaryPeriod && secondSecondaryClose <= secondGolden &&
    start + goldenPeriod < start + secondaryPeriod + widths[1] &&
    max(...turns) <= secondGolden && min(...turns) >= secondGolden - width - (goldenPeriod - secondaryPeriod);
  const phaseOnGolden = goldenPeriod > secondaryPeriod && max(...turns) === secondGolden &&
    secondGolden < secondSecondaryClose;
  const firstSlot = start + (phaseOnGolden || afterSecondaryClose ? goldenPeriod : slot);
  const secondSlot = 2n * firstSlot - start;
  if (pulseTime > firstSlot || (afterSecondaryClose ? pulseTime < firstSlot - width : pulseTime <= firstSlot - width) ||
      !afterSecondaryClose && (max(...turns) !== secondSlot || min(...turns) <= secondSlot - width) ||
      !sameValue(pulse.value, held.value, options) || !sameValue(returns.value, histories[pulseSide]!.initial, options)) return;
  const pending = histories.map(history => history!.transitions.find(change => change.time > end));
  if (pending[pulseSide] && !sameValue(pending[pulseSide]!.value, held.value, options) ||
      pending[peer] && !sameValue(pending[peer]!.value, returns.value, options)) return;
  const bothPending = pending.every(change => change !== undefined);
  if (!bothPending && (pending[peer] || !afterSecondaryClose &&
      (min(...turns) !== secondSlot || pulseTime !== firstSlot))) return;
  const lastGolden = start + (end - start) / goldenPeriod * goldenPeriod;
  const lastSecondary = start + (end - start) / secondaryPeriod * secondaryPeriod;
  // The shifted side must reach the second opening to extend an already
  // reported duration when the other side has the longer cycle.
  const shiftedSide = offset < 0n ? 0 : 1;
  const shiftedTurn = shiftedSide === pulseSide ? turns[0] : turns[1];
  const closing = goldenPeriod < secondaryPeriod && (offset === 0n || shiftedTurn === secondSlot)
    ? min(end, min(lastGolden + widths[0], lastSecondary + widths[1])) : undefined;
  const stableTail = afterSecondaryClose || (phaseOnGolden ? offset === 0n || shiftedTurn === secondSlot :
    goldenPeriod > secondaryPeriod && !bothPending &&
      (!pending[pulseSide] || (pulseSide === 0 ? offset >= 0n : offset <= 0n)));
  const settledAt = max(returns.time, held.time);
  const secondApertureMissed = afterSecondaryClose ? settledAt > secondGolden :
    phaseOnGolden && settledAt >= secondSecondaryClose;
  const anchor = start + (stableTail && !secondApertureMissed ? 2n : 3n) * goldenPeriod;
  const windows = !phaseOnGolden && goldenPeriod > secondaryPeriod && offset === 0n && anchor <= end
    ? fasterSecondaryPendingWindows(start, anchor, end, ...periods, ...widths) : undefined;
  const secondary = start + (anchor - start) / secondaryPeriod * secondaryPeriod;
  const paired = secondary + widths[1] <= anchor && secondary + secondaryPeriod <= end
    ? secondary + secondaryPeriod : secondary;
  return { comparisonStop: afterSecondaryClose ? secondGolden : anchor, closing, windows: stableTail && anchor <= end
    ? afterSecondaryClose ? fasterSecondaryPairedWindows(anchor, paired, end, ...periods, ...widths)
      : fasterSecondaryHeldWindows(start, anchor, end, ...periods, ...widths, phaseOnGolden) : windows,
    settledAt: phaseOnGolden || afterSecondaryClose ? settledAt : undefined,
    retainsOriginalOpening: afterSecondaryClose && end < secondGolden,
    pendingTimes: pending.map(change => change?.time) };
}

function shiftedCycleLookahead(
  histories: readonly (CycleHistory | undefined)[],
  { start, end }: TimeWindow,
  period: bigint,
  delay: bigint,
  width: bigint,
  offsets: readonly [bigint, bigint],
  options: DigitalMatchOptions,
  aperture?: TimeWindow,
) {
  if (histories.some(history => !history)) return;
  const shift = offsets[1] < 0n ? -offsets[1] : offsets[1];
  const pulses = histories.map(history => history!.transitions.filter(change => change.time <= end));
  if (pulses.some((pulse, side) => pulse.length !== 0 &&
      (pulse.length !== 2 || pulse[0].time < start - shift || pulse[1].value !== histories[side]!.initial))) return;
  const [referenceReturn, candidateReturn] = pulses.map(pulse => pulse[1]?.time);
  if (referenceReturn === candidateReturn) return;
  const side = candidateReturn === undefined || referenceReturn !== undefined && referenceReturn > candidateReturn ? 0 : 1;
  const pulse = pulses[side];
  const history = histories[side]!;
  const pending = history.transitions.find(change => change.time > end);
  if (!pending) return;
  const origin = start + delay;
  const opening = aperture?.start ?? origin + (max(origin, pulse[0].time) - origin) / period * period;
  const anchor = opening + 2n * period;
  const close = aperture?.end ?? opening + width;
  if (pulse[1].time < close || pulse[1].time >= opening + period || anchor > end ||
      pulses.some(rows => rows.length &&
        (rows[0].time < (aperture ? opening - period : opening - delay - shift) || rows[1].time >= opening + period))) return;
  const values = histories.map(row => row!.initial) as [string, string];
  const anchorValue = values[side];
  values[side] = pending.value;
  if (sameValue(...values, options)) return;
  const finalAperture = origin + (end - origin) / period * period;
  return {
    start: anchor,
    end: min(end, finalAperture + width),
    values,
    evidence: { side: side === 0 ? "reference" as const : "candidate" as const,
      anchorFs: String(anchor - offsets[side]), anchorValue, reportedValue: pending.value,
      windowEndFs: String(end - offsets[side]), recordedFs: String(pending.time - offsets[side]) },
  };
}

type ClockPulseWindow = TimeWindow & { mode: "aligned" | "goldenWindow" | "opening"; heldEnd?: bigint };

function reopenedClockPulsePlan(reference: ReturnType<typeof strobeWindows>, candidate: ReturnType<typeof strobeWindows>,
                                conditions: TimeWindow[][], start: bigint, end: bigint,
                                retainedCandidate?: ReadonlySet<bigint>) {
  const clocks = [reference, candidate] as const;
  const continuous = conditions.map(gates => gates.length === 1 && gates[0].start === start && gates[0].end === end);
  if (continuous[0] === continuous[1]) return;
  const side: 0 | 1 = continuous[0] ? 1 : 0;
  const gates = conditions[side];
  const active = [...clocks[side].clockIntervals.entries()];
  const peer = clocks[1 - side];
  const raw = [...peer.clockIntervals.values()];
  if (retainedCandidate && side === 0 && gates.length === 2 && raw.length === 5 &&
      raw.length === peer.points.length &&
      peer.points.every((point, index) => retainedCandidate.has(point) === (index % 2 === 0))) {
    const [,, firstPeer, , lastPeer] = peer.points;
    const firstOpening = reference.clockIntervals.get(peer.points[1]);
    const nextOpening = reference.clockIntervals.get(peer.points[3]);
    const firstOverlap = reference.clockIntervals.get(firstPeer);
    const lastOverlap = reference.clockIntervals.get(lastPeer);
    if (firstOpening?.end === raw[1].end && nextOpening?.end === raw[3].end && !reference.clockIntervals.has(peer.points[0]) &&
        (firstOverlap || lastOverlap)) {
      // Once the gate includes a retained edge, compare changes through that
      // aperture. A second overlap leaves the last opening held instead.
      const openings = new Map([
        [firstOpening.start, firstOverlap ? firstOverlap.start : raw[2].end],
        [nextOpening.start, firstOverlap ? nextOpening.end : lastOverlap!.start],
      ]);
      return {
        first: firstOverlap ?? lastOverlap, openings, side: 1 as const, lastEdge: lastPeer,
        peerHasTail: !!firstOverlap && !!lastOverlap, usePlannedExhaustion: true,
      };
    }
  }
  if (active.length < 2 || active.length !== gates.length || raw.length !== peer.points.length) return;
  const firstIndex = peer.points.indexOf(active[0][0]);
  // The gated side keeps one out of each two strobes, with each gate closing
  // after the hold interval. The peer advances one strobe per paired opening.
  if (firstIndex !== 1 - side || !active.every(([point, span], index) => {
    const aperture = raw[firstIndex + index * 2];
    return aperture && point === peer.points[firstIndex + index * 2] && span.end === aperture.end;
  })) return;
  const first = side === 1 && active[0][1].start === start ? active[0][1] : undefined;
  if (side === 1 && !first) return;
  if (retainedCandidate) {
    if (side !== 0 || active.length !== 2 || raw.length < 4 || raw.length > 5 ||
        !peer.points.every((point, index) => retainedCandidate.has(point) === (index % 2 === 0))) return;
    // When the peer retains the alternating strobes, it can advance to
    // the third raw aperture before the reference opens for the second time.
    const peerHasTail = raw.length > 4;
    const openings = new Map([[active[0][1].start, raw[2].end],
      [active[1][1].start, peerHasTail ? active[1][1].end : raw[2].end]]);
    const trailingClose = peerHasTail ? { at: active[1][1].start, end: gates[1].end } : undefined;
    return { first, openings, side, lastEdge: active[1][0], trailingClose, peerHasTail };
  }
  const openings = new Map(active.slice(first ? 1 : 0).map(([, span], index) => {
    const gateIndex = index + (first ? 1 : 0);
    const closingIndex = first ? firstIndex + 2 + index : firstIndex + index;
    return [side === 1 ? gates[gateIndex].start : span.start, raw[closingIndex].end] as const;
  }));
  return { first, openings, side, lastEdge: active.at(-1)![0] };
}

function sameTickPulses(history: CycleHistory) {
  const pulses = new Map<bigint, string[]>();
  for (const { time, value } of history.transitions) {
    const pulse = pulses.get(time);
    if (pulse) pulse.push(value);
    else pulses.set(time, [value]);
  }
  return [...pulses.values()].every(values => values.at(-1) === history.initial) ? pulses : undefined;
}

function lateEnabledClockPlan(
  clocks: ReturnType<typeof strobeWindows>[], conditions: TimeWindow[][],
  filteredSide: number, accepted: ReadonlySet<bigint>, start: bigint, end: bigint,
) {
  const continuous = (gates: TimeWindow[]) => gates.length === 1 && gates[0].start === start && gates[0].end === end;
  if (continuous(conditions[0]) === continuous(conditions[1])) return;
  const side: 0 | 1 = continuous(conditions[0]) ? 1 : 0;
  const [gated, peer] = [clocks[side], clocks[1 - side]];
  const gates = conditions[side];
  const active = [...gated.clockIntervals.entries()];
  const [first, second] = active;
  const gateTail = gated.points.at(-1);
  const raw = [...peer.clockIntervals.values()];
  if (!first || gateTail === undefined || !raw[2] || raw.length !== peer.points.length ||
      active.length > 2 || gates[0].start === start || !gated.points.every((point, index) =>
        gated.clockIntervals.has(point) === (index % 2 === 1)) ||
      active.some(([point, span], index) => {
        const peerWindow = peer.clockIntervals.get(point);
        return !gates[index] || span.end >= gates[index].end ||
          peerWindow && (span.start !== peerWindow.start || span.end !== peerWindow.end);
      })) return;
  const windows: (TimeWindow & { firstEnd?: bigint })[] = [];
  let exhaustion: { first: bigint; following: bigint } | undefined;
  if (filteredSide === side && active.every(([point]) => !accepted.has(point))) {
    exhaustion = { first: gateTail, following: gateTail };
  } else if (clocks[filteredSide].points.every(point => accepted.has(point))) {
    windows.push(first[1]);
    if (second) windows.push({ start: side === 0 ? second[1].start : gates[1].start, end: raw[2].end });
    exhaustion = { first: gateTail, following: active.at(-1)![0] };
  } else if (filteredSide !== side && peer.points.every((point, index) => accepted.has(point) === (index % 2 === 0))) {
    const hasNextPeer = raw.length > 4;
    windows.push({ ...first[1], end: second ? raw[2].end : first[1].end,
      firstEnd: second ? raw[2].end : gates[0].end });
    if (second) windows.push({ start: side === 0 ? second[1].start : gates[1].start,
      end: hasNextPeer ? second[1].end : raw[2].end, firstEnd: hasNextPeer ? gates[1].end : undefined });
    if (!second || hasNextPeer) exhaustion = { first: gateTail, following: active.at(-1)![0] };
  } else return;
  return { side, windows, exhaustion };
}

function earlyEnabledClockPlan(
  clocks: ReturnType<typeof strobeWindows>[], conditions: TimeWindow[][],
  filteredSide: number, accepted: ReadonlySet<bigint>, start: bigint, end: bigint,
) {
  const continuous = (gates: TimeWindow[]) => gates.length === 1 && gates[0].start === start && gates[0].end === end;
  if (continuous(conditions[0]) === continuous(conditions[1])) return;
  const side: 0 | 1 = continuous(conditions[0]) ? 1 : 0;
  const [gated, peer] = [clocks[side], clocks[1 - side]];
  const gates = conditions[side];
  const active = [...gated.clockIntervals.entries()];
  const first = active[0]?.[1];
  const raw = [...peer.clockIntervals.values()];
  const retained = filteredSide === side ? gated.enabled : peer.points;
  if (!first || first.start !== start || !raw[2] || raw.length !== peer.points.length || active.length > 3 ||
      !gated.points.every((point, index) => gated.clockIntervals.has(point) === (index % 2 === 0)) ||
      active.some(([point, span], index) => {
        const peerWindow = peer.clockIntervals.get(point);
        return !gates[index] || span.end >= gates[index].end ||
          peerWindow && (span.start !== peerWindow.start || span.end !== peerWindow.end);
      })) return;
  if (!retained.every(point => accepted.has(point))) {
    // Both sides retain the same initial apertures. The periodically filtered
    // sequence then runs out of clock edges while the other side has a later one.
    if (filteredSide === side || gated.points.length === peer.points.length ||
        active.filter(([point]) => peer.clockIntervals.has(point)).length !== 2 ||
        !peer.points.every((point, index) => accepted.has(point) === (index % 2 === 0))) return;
    const last = raw[2];
    const shorter: 0 | 1 = gated.points.length < peer.points.length ? side : side === 0 ? 1 : 0;
    return { side: shorter, windows: [], first, heldThrough: first.end,
      synchronized: { last, edge: peer.points[2] }, exhaustion: undefined };
  }
  // The initial strobes overlap. After the initial aperture, each gate
  // reopening samples once against the next unfiltered closing cursor.
  const windows = active.slice(1).map(([, span], index) => ({
    start: side === 0 ? span.start : gates[index + 1].start,
    end: raw[Math.min(index + 2, raw.length - 1)].end,
    firstEnd: undefined,
  }));
  const lastEdge = gated.points.length <= peer.points.length ? gated.points.at(-1) : undefined;
  return { side, windows, first, heldThrough: raw[1].end, synchronized: undefined,
    exhaustion: lastEdge === undefined ? undefined : { first: lastEdge, following: lastEdge } };
}

type CycleChange = { initial: string; first: CycleHistory["transitions"][number]; last?: bigint };
type CycleRestart = { time: bigint; handoff: boolean };
type ReopenedCyclePlan = {
  windows: TimeWindow[];
  exhaustedSide?: 0 | 1;
  exhaustedAt?: bigint;
  glitchBefore?: bigint;
  retainedEnd?: { start: bigint; end: bigint };
  repeatedRow?: { start: bigint; count: number; truncated?: boolean };
};

function staggeredCycleWindows(
  histories: readonly [CycleHistory, CycleHistory],
  windows: TimeWindow[],
  restarts: readonly [CycleRestart, CycleRestart],
  options: DigitalMatchOptions,
): ReopenedCyclePlan | undefined {
  const [reference, candidate] = histories;
  if (!sameValue(reference.initial, candidate.initial, options) ||
      reference.transitions.length && candidate.transitions.length) return;
  const first = windows[0];
  const earlier = min(restarts[0].time, restarts[1].time);
  const later = max(restarts[0].time, restarts[1].time);
  if (windows.length < 2 || first.start >= earlier || later >= first.end) return;
  const side = reference.transitions.length ? 0 : 1;
  const peer = side === 0 ? 1 : 0;
  const { initial, transitions } = histories[side];
  const own = restarts[side];
  if (own.handoff) {
    if (transitions.length && !transitions.some(event => event.time >= own.time)) return;
    return { windows, exhaustedSide: transitions.length ? side : undefined };
  }

  const before = { start: first.start, end: earlier };
  const after = { start: later, end: first.end };
  const paired = [before, after, ...windows.slice(1)];
  if (!transitions.length) return { windows: paired };
  const change = transitions[0].time;
  if (transitions.some(event => event.time !== change)) return;
  const pulse = sameValue(transitions.at(-1)!.value, initial, options);
  if (change < own.time) return { windows: paired };
  if (change < later) {
    if (side === 1 && !pulse) return;
    return { windows: paired, exhaustedSide: peer };
  }
  if (change === own.time) return { windows: paired };
  if (side === 0) return { windows: [before, ...windows.slice(1)] };
  if (pulse || change >= first.end)
    return { windows: [before, after], exhaustedSide: side };
  return { windows: paired, exhaustedSide: peer };
}

function repeatedCycleWindows(
  histories: readonly [CycleHistory, CycleHistory],
  windows: TimeWindow[],
  restarts: readonly CycleRestart[],
  options: DigitalMatchOptions,
  reportLimit: number,
): ReopenedCyclePlan | undefined {
  const [reference, candidate] = histories;
  if (!sameValue(reference.initial, candidate.initial, options) ||
      reference.transitions.length && candidate.transitions.length) return;
  const side = reference.transitions.length ? 0 : 1;
  const { initial, transitions } = histories[side];
  if (!transitions.length) return { windows };
  const last = transitions.at(-1)!;
  if (!restarts[0].handoff) {
    const [first, second] = restarts;
    if (restarts.length !== 2) return;
    const firstSample = windows.findIndex(window => window.start < first.time && first.time < window.end);
    const secondSample = windows.findIndex(window => window.start < second.time && second.time < window.end);
    if (firstSample < 0 || secondSample !== firstSample + 1 || last.time <= first.time) return;
    const retainedEnd = windows[firstSample].end;
    const selected = windows.slice(0, firstSample + 1);
    const exhausted = { exhaustedSide: side as 0 | 1, exhaustedAt: second.time };
    const atSecond = transitions.some(event => event.time === second.time);
    if (atSecond || side === 1 && last.time < second.time && !sameValue(last.value, initial, options)) {
      if (transitions.some(event => event.time > second.time && event.time < windows[secondSample].end)) return;
      selected.push({ start: second.time, end: windows[secondSample].end });
      return { ...exhausted, windows: selected, retainedEnd: { start: second.time, end: retainedEnd } };
    }
    if (side === 1) return { ...exhausted, windows: selected };
    if (last.time < second.time) {
      const sample = windows[secondSample];
      if (last.time > sample.start || sameValue(last.value, initial, options) ||
          !transitions.every(event => event.time === last.time)) return;
      // The reference remains at this sample until nCompare reaches the
      // per-signal reporting limit.
      return {
        windows: [sample],
        retainedEnd: { start: sample.start, end: retainedEnd },
        repeatedRow: { start: sample.start, count: reportLimit, truncated: true },
      };
    }
    const later = windows[secondSample + 1];
    if (later && (last.time === later.start || last.time < later.start && !sameValue(last.value, initial, options))) {
      return {
        ...exhausted,
        windows: [...selected, later],
        retainedEnd: { start: later.start, end: retainedEnd },
      };
    }
    return { ...exhausted, windows: selected };
  }
  const next = restarts.findIndex(edge => edge.time > last.time);
  const restart = restarts[next === -1 ? restarts.length - 1 : next - 1];
  if (!restart) return;
  const sample = windows.findIndex(window => window.start < restart.time && restart.time < window.end);
  if (sample < 0) return;
  const nextRestart = next < 0 ? undefined : restarts[next];
  const nextSample = nextRestart
    ? windows.findIndex(window => window.start < nextRestart.time && nextRestart.time < window.end) : -1;
  const finalSample = nextSample >= 0 ? nextSample : last.time < windows[sample].end ? sample : -1;
  // When a sole candidate change is past the final resumed sample, the
  // iterator reports exhaustion without consuming the later data change.
  if (finalSample < 0 && side === 1 && transitions.every(event => event.time === last.time))
    return { windows: windows.slice(0, sample + 1), exhaustedSide: side, exhaustedAt: restart.time };
  if (finalSample < 0 && side === 1) {
    const start = transitions[0].time;
    const returned = transitions.filter((event, index) => transitions[index + 1]?.time !== event.time);
    if (start >= restart.time && start < windows[sample].end && returned.length === 2 &&
        returned.every(event => sameValue(event.value, initial, options))) {
      // The candidate's second pulse is beyond the resumed sample. The
      // report repeats the still-pending first pulse at its original tick.
      return {
        windows: windows.slice(0, sample + 1),
        exhaustedSide: side,
        exhaustedAt: restart.time,
        repeatedRow: { start, count: 2 },
      };
    }
  }
  if (finalSample < 0 && side === 0) {
    const later = windows.findIndex(window => window.start === last.time);
    if (later > sample && transitions.every(event => event.time < windows[sample].end || event.time === last.time)) {
      // The native reference iterator can start at the next sample and keep
      // the earlier endpoint. Preserve the resulting signed interval.
      return {
        windows: windows.slice(0, later + 1),
        exhaustedSide: side,
        exhaustedAt: restart.time,
        retainedEnd: { start: last.time, end: windows[sample].end },
      };
    }
  }
  if (finalSample < 0) return;
  return { windows: windows.slice(0, finalSample + 1), exhaustedSide: side, exhaustedAt: restart.time };
}

function reopenedCycleWindows(
  histories: readonly [CycleHistory, CycleHistory],
  windows: TimeWindow[],
  restart: bigint,
  handoff: boolean,
  options: DigitalMatchOptions,
): ReopenedCyclePlan | undefined {
  const [reference, candidate] = histories;
  if (!sameValue(reference.initial, candidate.initial, options)) return;
  const first = windows[0];
  const straddles = first.start < restart && restart < first.end;
  if (reference.transitions.length && candidate.transitions.length) {
    const pulsesOnly = histories.every(({ initial, transitions }) =>
      transitions.every((event, index) => transitions[index + 1]?.time === event.time || event.value === initial));
    if (!straddles || windows.length < 2) return;
    if (!pulsesOnly) {
      const [left, right] = histories.map(({ initial, transitions }) => {
        const time = transitions[0].time;
        const value = transitions.at(-1)!.value;
        if (transitions.some(event => event.time !== time)) return;
        return { time, value, pulse: value === initial, first: transitions[0].value };
      });
      if (!left || !right) return;
      const mixed = left.pulse || right.pulse;
      const pulse = left.pulse ? left : right;
      const held = left.pulse ? right : left;
      if (mixed ? !sameValue(pulse.first, held.value, options) : !sameValue(left.value, right.value, options))
        return;

      let sampledWindows = windows;
      let exhaustedSide: 0 | 1 | undefined;
      const splitTimes: bigint[] = [];
      if (handoff) {
        const leftResumes = left.time >= restart;
        const rightResumes = right.time >= restart;
        if (!leftResumes && !rightResumes) return;
        if (leftResumes !== rightResumes) exhaustedSide = leftResumes ? 0 : 1;
      } else if (left.time > restart) {
        // Advancing the reference skips the resumed portion of its first sample.
        return { windows: [{ start: first.start, end: restart }, ...windows.slice(1)] };
      } else if (right.time > restart) {
        const carriesMismatch = mixed && right.time < first.end;
        if (!carriesMismatch) sampledWindows = [first];
        exhaustedSide = carriesMismatch ? 0 : 1;
        splitTimes.push(restart);
      }
      // A pulse briefly matches the held level and starts a new mismatch
      // within the same sampling window.
      if (mixed && held.time < pulse.time) splitTimes.push(pulse.time);
      for (const time of splitTimes) {
        sampledWindows = sampledWindows.flatMap(window => window.start < time && time < window.end
          ? [{ start: window.start, end: time }, { start: time, end: window.end }]
          : [window]);
      }
      return { windows: sampledWindows, exhaustedSide };
    }
    if (handoff) {
      const [leftResumes, rightResumes] = histories.map(history =>
        history.transitions.some(event => event.time >= restart));
      if (!leftResumes && !rightResumes) return;
      return { windows, exhaustedSide: leftResumes === rightResumes ? undefined : leftResumes ? 0 : 1 };
    }
    if (reference.transitions.some(event => event.time > restart))
      return { windows: [{ start: first.start, end: restart }, ...windows.slice(1)] };
    if (candidate.transitions.some(event => event.time > restart))
      return { windows: [first], exhaustedSide: 1 };
    return { windows };
  }
  const movingSide = reference.transitions.length ? 0 : 1;
  const { initial, transitions } = histories[movingSide];
  const atRestart = transitions.some(event => event.time === restart);
  const resumed = transitions.find(event => event.time > restart || handoff && event.time === restart);
  const beginsAtRestart = first.start === restart;
  const peer = movingSide === 0 ? 1 : 0;
  if (beginsAtRestart) {
    if (!handoff && resumed && resumed.time < first.end && !atRestart)
      return { windows, exhaustedSide: peer };
    return { windows, glitchBefore: !handoff && !atRestart ? first.end : undefined };
  }
  if (straddles && windows.length === 1) {
    if (handoff || !resumed) return { windows };
    return { windows: [{ start: first.start, end: restart }], exhaustedSide: movingSide };
  }
  if (!straddles) {
    if (!handoff || !transitions.length) return { windows };
    if (first.end === restart && !resumed) return;
    if (first.end <= restart) return { windows, exhaustedSide: movingSide };
    return;
  }
  if (!resumed) {
    if (handoff && transitions.length) return;
    return { windows };
  }
  if (handoff) return { windows, exhaustedSide: movingSide };

  if (atRestart) return { windows, exhaustedSide: peer };
  if (movingSide === 0) {
    return { windows: [{ start: first.start, end: restart }, ...windows.slice(1)] };
  }
  if (resumed.time >= first.end) return { windows: [first], exhaustedSide: 1 };
  const last = transitions.at(-1)!;
  if (sameValue(last.value, initial, options))
    return { windows: [first], exhaustedSide: 1 };
  return { windows, exhaustedSide: peer };
}

function multiEnableCycleDifferences(
  cycle: NonNullable<HeldStrobeSpan["cycle"]>,
  span: HeldStrobeSpan,
  reference: CycleHistory,
  candidate: CycleHistory,
  end: bigint,
  options: DigitalMatchOptions,
): CycleComparisonSpan[] | undefined {
  if ([reference, candidate].some(history => history.transitions.some(change => change.time > end))) return undefined;
  const initial = [reference.initial, candidate.initial] as const;
  if (!reference.transitions.length && !candidate.transitions.length)
    return sameValue(...initial, options) ? [] : span.spans.map(window => ({ ...window, values: initial }));
  if (cycle.heldOnly) return undefined;
  if (reference.transitions.length === candidate.transitions.length && sameValue(...initial, options) &&
      reference.transitions.every(({ time, value }, index) => time === candidate.transitions[index].time &&
        sameValue(value, candidate.transitions[index].value, options))) return [];

  const [referenceGates, candidateGates] = cycle.conditions;
  if (cycle.leadingBoundary && span.exhaustedSide === undefined &&
      referenceGates.length === candidateGates.length && referenceGates[0].end === candidateGates[0].end &&
      referenceGates.slice(1).every((gate, index) => {
        const other = candidateGates[index + 1];
        return gate.start === other.start && gate.end === other.end;
      }) && sameValue(...initial, options) && reference.transitions.length === 1 && candidate.transitions.length === 1) {
    const [left] = reference.transitions;
    const [right] = candidate.transitions;
    // A leading boundary can remove a strobe before the first common data transition.
    const gates = intersectWindows(referenceGates, candidateGates);
    const firstChange = min(left.time, right.time);
    const lastChange = max(left.time, right.time);
    if (sameValue(left.value, right.value, options)) {
      const [firstGate, secondGate] = gates;
      const crossesFirstGap = secondGate && firstGate.end <= firstChange &&
        firstChange < secondGate.start && lastChange < secondGate.end;
      const sharesLaterGate = gates.slice(1).some(gate => gate.start <= firstChange && lastChange < gate.end);
      if (crossesFirstGap || sharesLaterGate) {
        const mismatch: readonly [string, string] = left.time < right.time
          ? [left.value, initial[1]] : [initial[0], right.value];
        if (sameValue(...mismatch, options)) return [];
        // The next common strobe resumes comparison after the leading strobe is lost.
        return intersectWindows(cycle.samples, [{ start: firstChange, end: lastChange }])
          .map(window => ({ ...window, values: mismatch }));
      }
    }
  }

  const side = reference.transitions.length === 1 && !candidate.transitions.length ? 0 :
    candidate.transitions.length === 1 && !reference.transitions.length ? 1 : undefined;
  if (side === undefined || span.exhaustedSide !== undefined) return undefined;
  const change = (side === 0 ? reference : candidate).transitions[0];
  const [owner, other] = [cycle.conditions[side], cycle.conditions[1 - side]];
  const gate = owner[1];
  if (!gate || change.time < gate.start || change.time >= gate.end ||
      change.time >= other[1].end || gate.end !== other[1].end) return undefined;
  const sample = cycle.samples.find(window => window.start >= max(gate.start, other[1].start));
  if (!sample || change.time >= sample.end) return undefined;
  const final: readonly [string, string] = side === 0 ? [change.value, initial[1]] : [initial[0], change.value];
  if (sameValue(...initial, options)) {
    if (sameValue(...final, options)) return [];
    const start = max(change.time, sample.start);
    return span.spans.filter(window => window.end > start)
      .map(window => ({ start: max(start, window.start), end: window.end, values: final }));
  }
  if (!sameValue(...final, options)) return undefined;
  const first = cycle.samples[0];
  const start = cycle.leadingBoundary ? sample.start : gate.start;
  const stop = other[1].start > change.time ? min(other[1].start,
    span.spans.find(window => window.end >= change.time)?.end ?? change.time) : change.time;
  return [{ ...first, values: initial }, ...(start < stop ? [{ start, end: stop, values: initial }] : [])];
}

function compareCycleChangesAfterSelection(
  values: readonly [string, string],
  changes: readonly [bigint, bigint],
  openings: readonly [bigint | false, bigint | false],
  windows: TimeWindow[],
  gates: TimeWindow[],
  comparison: TimeWindow,
  trigger: Extract<ComparisonTrigger, { periodFs: string }>,
  options: DigitalMatchOptions,
) {
  const period = BigInt(trigger.periodFs);
  const width = BigInt(trigger.widthFs ?? "0");
  if (width <= 0n || width >= period) return undefined;
  const [reference, candidate] = values;
  const beganDifferent = !sameValue(reference, candidate, options);
  const [leftOpening, rightOpening] = openings;
  const exhaustedSide: 0 | 1 | undefined = leftOpening === false && rightOpening !== false ? 0 :
    rightOpening === false && leftOpening !== false ? 1 : undefined;
  const side: 0 | 1 = exhaustedSide ?? 0;
  const spans = beganDifferent ? [windows[0]] : [];
  const result = { side, spans, change: min(...changes), beganDifferent, reference, candidate,
    exhaustedAt: exhaustedSide === undefined ? undefined : gates[0].start };
  if (!beganDifferent || leftOpening === false || rightOpening === false) return result;

  const finalGate = gates.at(-1)!;
  const opening = max(leftOpening, rightOpening);
  const resumesInSelection = opening === comparison.end && finalGate.end === comparison.end;
  const start = resumesInSelection ? finalGate.start : opening;
  const active = resumesInSelection ? windows.filter(window => window.start >= start) : [];
  const previous = resumesInSelection ? gates.at(-2)! : finalGate;
  const earlierSamples = windows.filter(window => window.start >= previous.start && window.start < previous.end);
  const origin = comparison.start + BigInt(trigger.delayFs ?? "0");
  const strobeEnd = (sample: TimeWindow) => sample.start - (sample.start - origin) % period + width;
  if (previous === gates[0]) {
    if (active.length > 2 && result.change === comparison.end) {
      spans.push({ start, end: active[0].end }, ...active.slice(1));
    } else {
      const last = windows.at(-1)!;
      spans.push({ start, end: active.at(-1)?.end ?? (previous.end < comparison.end ? strobeEnd(last) : last.end) });
    }
    return result;
  }

  // nCompare can retain endpoints from the preceding enable after resuming.
  // The last strobe there closes on the cycle grid even if the gate closed early.
  if (active.length) spans.push({ start: active[0].start, end: active.at(-1)!.end });
  const first = earlierSamples[0];
  const last = earlierSamples.at(-1);
  if (last && last !== first) {
    spans.push({ start, end: previous.end < comparison.end ? strobeEnd(last) : last.end });
  }
  if (first) spans.push({ start, end: first.end });
  return result;
}

function compareCycleChangeAfterSelection(
  value: string,
  steady: string,
  side: 0 | 1,
  change: bigint,
  nextEnable: bigint | false,
  windows: TimeWindow[],
  gates: TimeWindow[],
  comparison: TimeWindow,
  trigger: Extract<ComparisonTrigger, { periodFs: string }>,
  options: DigitalMatchOptions,
) {
  if (gates.length !== 2 || windows.length < 2 ||
      nextEnable !== false && nextEnable < comparison.end) return undefined;
  const [firstGate, lastGate] = gates;
  const samples = windows.filter(window => window.start >= lastGate.start);
  if (windows[0].start >= firstGate.end || !samples.length) return undefined;
  const period = BigInt(trigger.periodFs);
  const width = BigInt(trigger.widthFs ?? "0");
  if (width <= 0n || width >= period) return undefined;
  const { end } = comparison;
  const origin = comparison.start + BigInt(trigger.delayFs ?? "0");
  const startsStrobe = (time: bigint) => time >= origin && (time - origin) % period === 0n;
  if (startsStrobe(end) && lastGate.end === end && samples.at(-1)!.end < end)
    samples.push({ start: end, end });

  const beganDifferent = !sameValue(value, steady, options);
  const spans: TimeWindow[] = [];
  let exhaustedAt: bigint | undefined;
  let exhaustedSide = side;
  if (nextEnable === false) {
    if (!beganDifferent) exhaustedAt = firstGate.start;
    else {
      exhaustedAt = lastGate.start;
      exhaustedSide = side === 0 ? 1 : 0;
      spans.push(windows[0]);
      if (side === 0) spans.push({ start: lastGate.start, end: samples.at(-1)!.end });
      else for (let index = 0; index < samples.length; index += 2) spans.push(samples[index]);
    }
  } else if (beganDifferent) {
    const firstEnd = startsStrobe(firstGate.end) ? firstGate.end :
      windows.findLast(window => window.start < lastGate.start)!.end;
    spans.push({ start: firstGate.start, end: firstEnd });
    if (nextEnable === end) {
      // The change follows the selection inside the current enable.
      // Keep the two blocks of sampled data on either side of the gap.
      spans.push({ start: samples[0].start, end: samples.at(-1)!.end });
      return { side, change, beganDifferent, spans, exhaustedAt, exhaustedSide,
        reference: side === 0 ? value : steady, candidate: side === 1 ? value : steady };
    }
    // The later enable can be paired with earlier samples even after the
    // selected range ends. Retain the original endpoints and report order.
    const count = samples.length > 2 ? 2 : 1;
    for (let index = 0; index < count; index++)
      spans.push({ start: nextEnable, end: samples[samples.length - index - 1].end });
  }
  return { side, change, beganDifferent, spans, exhaustedAt, exhaustedSide,
    reference: side === 0 ? value : steady, candidate: side === 1 ? value : steady };
}

function compareCycleChangeInEnable(
  change: CycleChange,
  steady: string,
  side: 0 | 1,
  windows: TimeWindow[],
  gates: TimeWindow[],
  comparisonEnd: bigint,
  returnsDuringEnable: boolean,
  options: DigitalMatchOptions,
  endSample?: { enabled: boolean; strobe: boolean },
) {
  const [earlier, gate] = gates;
  const { first, last } = change;
  const changesAtSelectionEnd = first.time === gate.end && gate.end === comparisonEnd && endSample;
  if (gates.length !== 2 || first.time < gate.start ||
      first.time >= gate.end && !changesAtSelectionEnd ||
      windows[0].start >= earlier.end ||
      sameValue(steady, change.initial, options) === sameValue(steady, first.value, options))
    return undefined;
  const active = windows.filter(window => window.start >= gate.start);
  if (!active.length) return undefined;

  const beginsDifferent = !sameValue(steady, change.initial, options);
  const mismatch = beginsDifferent ? change.initial : first.value;
  const resumed = active.findIndex(window => window.end > first.time);
  const matchedStrobe = resumed >= 0 && (active[resumed].start < first.time ||
    resumed > 0 && active[resumed].start === first.time);
  const returnedAfterSelection = last !== undefined && last > comparisonEnd;
  const atTrailingStrobe = endSample?.strobe && endSample.enabled && active.at(-1)!.end < comparisonEnd;
  const heldThroughSelection = returnedAfterSelection && matchedStrobe;
  const reachedLastStrobe = last !== undefined && last >= comparisonEnd &&
    (resumed > 0 && resumed === active.length - 1 && !atTrailingStrobe ||
      resumed < 0 && gate.end === comparisonEnd);
  const spans: TimeWindow[] = [];
  const result = { spans, side, change: first.time, beganDifferent: beginsDifferent,
    exhaustedAt: last !== undefined && !returnsDuringEnable && !heldThroughSelection && !reachedLastStrobe
      ? gate.start : undefined,
    reference: side === 0 ? mismatch : steady, candidate: side === 1 ? mismatch : steady };
  if (changesAtSelectionEnd && !endSample.enabled) {
    if (beginsDifferent) spans.push(windows[0]);
    result.exhaustedAt = earlier.start;
    return result;
  }
  const head = { ...active[0], start: gate.start };
  if (beginsDifferent) {
    spans.push(windows[0]);
    for (const window of [head, ...active.slice(1)]) {
      if (window.start >= first.time) break;
      const end = min(window.end, window === head ? max(first.time, active[0].start) : first.time);
      spans.push({ start: window.start, end });
    }
    if (last !== undefined && returnsDuringEnable) {
      // A pending return beyond the selected range leaves the strobes after
      // the first post-transition sample on the native iterator.
      const tail = last > comparisonEnd
        ? resumed < 0 || matchedStrobe ? [] : active.slice(resumed + 1)
        : active.filter(window => window.end > last);
      if (tail.length)
        spans.push({ start: last > comparisonEnd ? tail[0].start : max(last, tail[0].start), end: tail.at(-1)!.end });
    }
  } else if (resumed >= 0) {
    const from = first.time === gate.start ? head : { ...active[resumed], start: max(first.time, active[resumed].start) };
    if (last === undefined || heldThroughSelection)
      spans.push({
        start: from.start,
        end: heldThroughSelection && atTrailingStrobe ? comparisonEnd : active.at(-1)!.end,
      });
    else if (!returnsDuringEnable || last > comparisonEnd) spans.push(from);
    else {
      for (const window of [from, ...active.slice(resumed + 1)]) {
        if (window.start >= last) break;
        spans.push({ start: window.start, end: min(window.end, last) });
      }
    }
  }
  return result;
}

function compareCycleChangesInEnable(
  history: CycleHistory,
  steady: string,
  side: 0 | 1,
  windows: TimeWindow[],
  gates: TimeWindow[],
  comparisonEnd: bigint,
  pendingEnabled: boolean,
  options: DigitalMatchOptions,
) {
  const [earlier, gate] = gates;
  const { initial, transitions } = history;
  const first = transitions[0];
  if (gates.length !== 2 || first.time < gate.start || first.time >= gate.end ||
      windows[0].start >= earlier.end ||
      sameValue(steady, initial, options) === sameValue(steady, first.value, options) ||
      transitions.some((event, index) => event.value !== (index % 2 === 0 ? first.value : initial)))
    return undefined;
  const active = windows.filter(window => window.start >= gate.start);
  if (!active.length) return undefined;

  const beginsDifferent = !sameValue(steady, initial, options);
  const mismatch = beginsDifferent ? initial : first.value;
  const initialDifferences = beginsDifferent
    ? compareCycleChangeInEnable({ initial, first }, steady, side, windows, gates,
      comparisonEnd, true, options)?.spans
    : undefined;
  const spans = initialDifferences ?? [];
  let exhaustedAt: bigint | undefined;
  let windowIndex = 0;
  let unsampledPulse = false;
  for (let index = Number(beginsDifferent); index < transitions.length; index += 2) {
    const start = transitions[index].time;
    let stop = transitions[index + 1]?.time;
    if (start > comparisonEnd) {
      // An earlier pulse ending before the next strobe advances the native
      // iterator. A later pending change can still reach the following strobe.
      const retained = unsampledPulse ? active[windowIndex + 1] : undefined;
      if (retained) {
        if (pendingEnabled) spans.push({ start: retained.start, end: active.at(-1)!.end });
        else exhaustedAt = gate.start;
      }
      break;
    }
    if (start >= gate.end) {
      if (gate.end < comparisonEnd || !pendingEnabled) exhaustedAt = gate.start;
      break;
    }
    while (active[windowIndex] && active[windowIndex].end <= start) windowIndex++;
    const window = active[windowIndex];
    if (!window) {
      if (gate.end < comparisonEnd && stop !== undefined && stop >= gate.end &&
          (stop <= comparisonEnd || !pendingEnabled)) exhaustedAt = gate.start;
      break;
    }
    const openedAtGate = start === gate.start;
    while (openedAtGate && stop !== undefined && stop < window.start &&
        transitions[index + 2]?.time <= window.start) {
      // A value returning before the first sample retains the gate opening.
      index += 2;
      stop = transitions[index + 1]?.time;
    }
    const from = openedAtGate ? start : max(start, window.start);
    const matched = window.start < start || windowIndex > 0 && window.start === start;
    if (stop === undefined || stop > comparisonEnd && matched) {
      spans.push({ start: from, end: active.at(-1)!.end });
      break;
    }
    const closedBeforeReturn = stop >= gate.end &&
      (gate.end < comparisonEnd || !pendingEnabled);
    if (closedBeforeReturn || stop > comparisonEnd) {
      spans.push({ start: from, end: window.end });
      if (closedBeforeReturn && (stop <= comparisonEnd ||
          gate.end < comparisonEnd && windowIndex < active.length - 1))
        exhaustedAt = gate.start;
      break;
    }
    unsampledPulse = window.start >= stop;
    for (let at = windowIndex; active[at]?.start < stop; at++) {
      const sample = active[at];
      spans.push({ start: at === windowIndex ? from : sample.start, end: min(stop, sample.end) });
    }
  }
  return { spans, side, change: first.time, beganDifferent: beginsDifferent, exhaustedAt,
    reference: side === 0 ? mismatch : steady, candidate: side === 1 ? mismatch : steady };
}

function compareCycleChangesInLastEnable(
  history: CycleHistory,
  steady: string,
  side: 0 | 1,
  windows: TimeWindow[],
  gates: TimeWindow[],
  comparison: TimeWindow,
  trigger: Extract<ComparisonTrigger, { periodFs: string }>,
  pendingEnabled: boolean,
  options: DigitalMatchOptions,
) {
  const gate = gates.at(-1)!;
  const { initial, transitions } = history;
  const first = transitions[0];
  const comparisonEnd = comparison.end;
  const beginsDifferent = !sameValue(steady, initial, options);
  const firstAfterEnable = first.time > gate.end ||
    first.time === gate.end && (gate.end !== comparisonEnd || !pendingEnabled);
  if (gates.length < 3 || first.time < gate.start || firstAfterEnable ||
      beginsDifferent === !sameValue(steady, first.value, options) ||
      transitions.some((event, index) => event.value !== (index % 2 === 0 ? first.value : initial)))
    return undefined;
  const firstSample = windows.findIndex(window => window.start >= gate.start);
  if (firstSample <= 0 || windows[0].start >= gates[0].end) return undefined;
  const origin = comparison.start + BigInt(trigger.delayFs ?? "0");
  const width = BigInt(trigger.widthFs ?? "0");
  const period = BigInt(trigger.periodFs);
  const opensAtStrobeEnd = width > 0n && width < period &&
    gate.start >= origin + width && (gate.start - origin - width) % period === 0n;
  // An enable at the trailing strobe boundary consumes a position. The
  // native iterator runs out one interval early, even with unchanged data.
  const finalWindows = windows.slice(firstSample);
  const active = opensAtStrobeEnd && side === 1 ? finalWindows.slice(0, -1) : finalWindows;
  const previous = windows.slice(0, firstSample).filter(window => window.start >= gates[1].start);
  if (!previous.length) return undefined;
  const spans: TimeWindow[] = [];
  const carriesIntoEnable = beginsDifferent ? first.time !== gate.start : first.time === gate.start;
  if (beginsDifferent) {
    spans.push(windows[0]);
    for (const [index, sample] of active.entries()) {
      if (sample.start >= first.time) break;
      if (!opensAtStrobeEnd || side === 1)
        spans.push({ start: sample.start, end: min(sample.end, first.time) });
      else if (index % 2 === 0) spans.push(sample);
    }
  }

  let exhaustedAt = opensAtStrobeEnd ? gate.start : undefined;
  let cursor = 0;
  for (let index = Number(beginsDifferent); index < transitions.length; index += 2) {
    const start = transitions[index].time;
    if (start >= gate.end) {
      const priorChange = transitions[index - 1]?.time;
      if (start <= comparisonEnd && (start > gate.end || gate.end < comparisonEnd || !pendingEnabled) &&
          priorChange !== undefined && active.length > 1 && active.at(-2)!.end > priorChange)
        exhaustedAt = gate.start;
      break;
    }
    const stop = transitions[index + 1]?.time;
    if (opensAtStrobeEnd && side === 0) {
      while (active[cursor] && active[cursor].start < start) cursor++;
      for (let at = cursor; active[at] && (stop === undefined || active[at].start < stop); at += 2)
        spans.push(active[at]);
      continue;
    }
    while (active[cursor] && active[cursor].end <= start) cursor++;
    const sample = active[cursor];
    if (!sample) break;
    const beginsAt = max(start, sample.start);
    if (stop === undefined) {
      spans.push({ start: beginsAt, end: finalWindows.at(-1)!.end });
      break;
    }
    if (stop >= gate.end && (stop <= comparisonEnd || !pendingEnabled && gate.end < comparisonEnd)) {
      spans.push({ start: beginsAt, end: sample.end });
      if (cursor + 1 < active.length) exhaustedAt = gate.start;
      break;
    }
    for (let at = cursor; active[at]?.start < stop; at++) {
      const interval = active[at];
      spans.push({ start: max(start, interval.start), end: min(stop, interval.end) });
    }
  }
  if (carriesIntoEnable) {
    for (let index = previous.length - 1; index >= 0; index -= 2)
      spans.push({ start: gate.start, end: previous[index].end });
  }
  const mismatch = beginsDifferent ? initial : first.value;
  return { spans, side, change: first.time, beganDifferent: beginsDifferent, exhaustedAt,
    reference: side === 0 ? mismatch : steady, candidate: side === 1 ? mismatch : steady };
}

function compareCycleFinalGap(
  transitions: CycleHistory["transitions"],
  gapIndex: number,
  beganDifferent: boolean,
  side: 0 | 1,
  windows: TimeWindow[],
  gate: TimeWindow,
  comparisonEnd: bigint,
  previous: TimeWindow,
  delayed: boolean,
) {
  const samples = windows.filter(sample => sample.start >= gate.start);
  const spans: TimeWindow[] = [];
  if (!samples.length) return spans;
  const first = samples[0];
  const last = samples.at(-1)!;
  const gapOpensMismatch = gapIndex % 2 === Number(beganDifferent);
  for (let index = gapIndex + Number(!gapOpensMismatch); index < transitions.length; index += 2) {
    const opensInGap = index === gapIndex;
    const start = opensInGap ? gate.start : transitions[index].time;
    if (start >= gate.end) break;
    const stop = transitions[index + 1]?.time;
    const beforeNextChange = stop === undefined || stop > comparisonEnd;
    if (side === 0) {
      if (!opensInGap && start >= gate.start && stop !== undefined && stop > comparisonEnd) break;
      const from = samples.findIndex(sample => sample.start >= start);
      for (let at = from; at >= 0 && at < samples.length; at += 2) {
        const sample = samples[at];
        if (!beforeNextChange && sample.start >= stop!) break;
        spans.push(delayed && gapIndex === 1
          ? { start: sample.start, end: (samples[at - 1] ?? previous).end }
          : sample);
      }
    } else if (opensInGap) {
      if (delayed && gapIndex === 1) {
        if (samples.length > 2 && beforeNextChange)
          spans.push({ start: first.start, end: samples.at(-2)!.end });
        spans.push({ start, end: previous.end });
      } else if (stop === undefined || samples.length === 1 && stop > start) {
        spans.push({ start, end: last.end });
      } else if (stop! > start) {
        spans.push({ start, end: min(first.end, max(stop!, first.start)) });
        for (let at = 1; at < samples.length - 1 && samples[at].start < stop!; at++)
          spans.push({ start: samples[at].start, end: min(stop!, samples[at].end) });
      }
    } else {
      const from = samples.findIndex(sample => sample.end > start);
      if (from < 0 || from === samples.length - 1 && start !== gate.start) continue;
      const beginsAt = start === gate.start ? start : max(start, samples[from].start);
      if (beforeNextChange) spans.push({ start: beginsAt, end: last.end });
      else for (let at = from; at < samples.length - 1 && samples[at].start < stop!; at++)
        spans.push({ start: at === from ? beginsAt : samples[at].start, end: min(stop!, samples[at].end) });
    }
  }
  return spans;
}

function compareCycleChangesAcrossEnables(
  history: CycleHistory,
  steady: string,
  side: 0 | 1,
  windows: TimeWindow[],
  gates: TimeWindow[],
  comparisonEnd: bigint,
  pendingEnabled: boolean,
  options: DigitalMatchOptions,
) {
  if (gates.length < 3) return undefined;
  const { initial, transitions } = history;
  const first = transitions[0];
  const originIndex = gates.findIndex(gate => first.time >= gate.start && first.time < gate.end);
  if (originIndex < 1 || originIndex === gates.length - 1 || windows[0].start >= gates[0].end ||
      sameValue(steady, initial, options) === sameValue(steady, first.value, options) ||
      transitions.some((event, index) => event.value !== (index % 2 === 0 ? first.value : initial)))
    return undefined;
  const firstEnable = gates[originIndex];
  const lastGate = gates.at(-1)!;
  // Transitions in a closed interval advance the two nCompare streams
  // differently. A transition after the final gate can end the comparison.
  const transitionGates: (TimeWindow | undefined)[] = [];
  let finalGap = -1;
  let gateIndex = originIndex;
  for (const event of transitions) {
    while (gates[gateIndex] && gates[gateIndex].end <= event.time) gateIndex++;
    const gate = gates[gateIndex];
    const enabled = gate && gate.start <= event.time ? gate : undefined;
    if (!enabled && event.time < lastGate.start) {
      if (gate !== lastGate || finalGap !== -1) return undefined;
      finalGap = transitionGates.length;
    }
    transitionGates.push(enabled);
  }
  const earlierSamples = windows.filter(sample => sample.start >= firstEnable.start && sample.start < firstEnable.end);
  const active = windows.filter(sample => sample.start >= firstEnable.start);
  if (!earlierSamples.length) return undefined;
  const spans: TimeWindow[] = [];
  const beganDifferent = !sameValue(steady, initial, options);
  if (beganDifferent) {
    spans.push(windows[0]);
    for (const [index, sample] of earlierSamples.entries()) {
      const start = index === 0 ? firstEnable.start : sample.start;
      if (start >= first.time) break;
      const end = index === 0 ? max(first.time, sample.start) : first.time;
      spans.push({ start, end: min(end, sample.end) });
    }
    if (originIndex > 1 && first.time > firstEnable.start) {
      const previous = windows.filter(sample => sample.start >= gates[1].start && sample.start < firstEnable.start);
      // The next enabled strobe already occupies the current position.
      // Retain the previous endpoints from every other preceding position.
      for (let index = previous.length - 2; index >= 0; index -= 2)
        spans.push({ start: firstEnable.start, end: previous[index].end });
    }
  }

  const hasLaterOriginSample = earlierSamples.find(sample => sample.end > first.time) !== earlierSamples.at(-1);
  const skipsFinalGap = finalGap === 1 && !hasLaterOriginSample;
  let exhaustedAt = finalGap >= 0 && !skipsFinalGap ? lastGate.start : undefined;
  let unsampledPulse: number | undefined;
  let firstSample = 0;
  const lastSample = active.at(-1)!;
  const lastOriginSample = earlierSamples.find(sample => sample.end > first.time) === earlierSamples.at(-1);
  const startsLaterStrobe = earlierSamples.some((sample, index) =>
    sample.start < first.time && first.time < sample.end || index > 0 && sample.start === first.time);
  for (let index = Number(beganDifferent); index < (finalGap < 0 ? transitions.length : finalGap); index += 2) {
    const start = transitions[index].time;
    const stop = transitions[index + 1]?.time;
    if (start > comparisonEnd) {
      if (beganDifferent && index === 1 && !startsLaterStrobe) {
        const samples = active.filter(sample => sample.start >= lastGate.start);
        if (!pendingEnabled) exhaustedAt = firstEnable.start;
        else if (samples.length) {
          const firstStrobe = originIndex === 1 && first.time === earlierSamples[0].start;
          const start = originIndex > 1 || firstStrobe || first.time > earlierSamples[0].end
            ? samples[0].start : lastGate.start;
          spans.push({ start, end: samples.at(-1)!.end });
          const previous = active.findLast(sample => sample.start < lastGate.start);
          if (firstStrobe && previous) spans.push({ start: lastGate.start, end: previous.end });
        }
      } else if (unsampledPulse !== undefined && active[unsampledPulse + 1]) {
        if (pendingEnabled) spans.push({ start: active[unsampledPulse + 1].start, end: active.at(-1)!.end });
        else exhaustedAt = firstEnable.start;
      }
      break;
    }
    const gate = transitionGates[index];
    if (!gate) {
      if (start >= lastGate.end && lastGate.end < comparisonEnd)
        exhaustedAt = transitionGates[index - 1]?.start ?? lastGate.start;
      break;
    }
    while (active[firstSample] && active[firstSample].end <= start) firstSample++;
    const sample = active[firstSample];
    if (!sample) continue;
    const startInGate = sample.start < gate.end;
    const beginsAt = max(start, sample.start);
    const previous = active[firstSample - 1];
    if (stop === undefined) {
      const pairedOpening = originIndex === 1 && start === gate.start && gate !== firstEnable && index === 1 &&
        first.time < earlierSamples[0].end && previous;
      const head = start === gate.start && startInGate && !pairedOpening &&
        !(gate !== firstEnable && index === 1 && lastOriginSample &&
          previous === earlierSamples.at(-1)) ? start : beginsAt;
      spans.push({ start: head, end: lastSample.end });
      if (pairedOpening) spans.push({ start, end: pairedOpening.end });
      break;
    }
    if (stop > comparisonEnd) {
      const matched = sample.start < start || firstSample > 0 && sample.start === start;
      if (startInGate && gate === firstEnable && index === 0 && matched)
        spans.push({ start: beginsAt, end: lastSample.end });
      else if (startInGate) spans.push({ start: beginsAt, end: sample.end });
      if (!pendingEnabled && index === 0 && !matched) exhaustedAt = gate.start;
      break;
    }
    if (stop >= gate.end && gate.end < comparisonEnd) {
      if (startInGate) spans.push({ start: beginsAt, end: sample.end });
      const nextGate = transitionGates[index + 1];
      if (!nextGate) {
        if (index + 1 !== finalGap) exhaustedAt = gate.start;
        break;
      }
      if (nextGate.start === stop) continue;
      let nextSample = firstSample;
      while (active[nextSample] && active[nextSample].start < nextGate.start) nextSample++;
      const earlierEnd = active[nextSample - 1]?.end;
      const startsAtOpening = firstSample > 0 && (sample.end < gate.end || nextSample - 1 > firstSample);
      for (let at = nextSample; active[at] && active[at].start < stop; at++) {
        const window = active[at];
        const from = at === nextSample && startsAtOpening ? nextGate.start : window.start;
        spans.push({ start: from, end: min(stop, window.end) });
      }
      if ((!active[nextSample] || active[nextSample].start >= stop) && startsAtOpening)
        spans.push({ start: nextGate.start, end: stop });
      if (originIndex === 1 && index === 0 && firstSample === 0 && earlierEnd !== undefined)
        spans.push({ start: nextGate.start, end: earlierEnd });
      continue;
    }
    unsampledPulse = sample.start >= stop ? firstSample : undefined;
    for (let at = firstSample; active[at]; at++) {
      const window = active[at];
      if (window.start >= stop || window.start >= gate.end) break;
      spans.push({ start: window === sample && start === gate.start ? start : max(start, window.start),
        end: min(stop, window.end) });
    }
  }
  if (finalGap >= 0) {
    const previous = active.findLast(sample => sample.start < lastGate.start);
    if (previous) {
      if (skipsFinalGap && beganDifferent && finalGap + 1 === transitions.length) {
        const later = active.filter(sample => sample.start >= lastGate.start);
        if (later.length) spans.push({ start: later[0].start, end: later.at(-1)!.end });
      } else spans.push(...compareCycleFinalGap(transitions, finalGap, beganDifferent, side,
        active, lastGate, comparisonEnd, previous, first.time < earlierSamples[0].end));
    }
  }
  const mismatch = beganDifferent ? initial : first.value;
  return { spans, side, change: first.time, beganDifferent, exhaustedAt,
    reference: side === 0 ? mismatch : steady, candidate: side === 1 ? mismatch : steady };
}

function compareCycleChangesStartingInFirstGap(
  history: CycleHistory,
  steady: string,
  side: 0 | 1,
  windows: TimeWindow[],
  gates: TimeWindow[],
  comparison: TimeWindow,
  trigger: Extract<ComparisonTrigger, { periodFs: string }>,
  pendingEnabled: boolean,
  options: DigitalMatchOptions,
) {
  if (gates.length < 2 || gates.length > 3) return undefined;
  const { initial, transitions } = history;
  const [first, second] = transitions;
  const [earlier, gate] = gates;
  const comparisonEnd = comparison.end;
  const finalGate = gates.at(-1)!;
  if (transitions.length < 3 || first.time < earlier.end || first.time >= gate.start ||
      windows[0].start >= earlier.end ||
      second.time >= finalGate.end && finalGate.end !== comparisonEnd ||
      sameValue(steady, initial, options) === sameValue(steady, first.value, options) ||
      transitions.some((event, index) => event.value !== (index % 2 === 0 ? first.value : initial)))
    return undefined;
  const active = windows.filter(window => window.start >= gate.start);
  const preceding = windows.length - active.length;
  if (preceding !== 2) return undefined;
  const beganDifferent = !sameValue(steady, initial, options);
  const spans = beganDifferent ? [windows[0]] : [];
  const mismatch = beganDifferent ? initial : first.value;
  const origin = comparison.start + BigInt(trigger.delayFs ?? "0");
  const width = BigInt(trigger.widthFs ?? "0");
  const period = BigInt(trigger.periodFs);
  const opensAtStrobeEnd = width > 0n && width < period &&
    gate.start >= origin + width && (gate.start - origin - width) % period === 0n;
  let exhaustedAt = finalGate.start;
  if (side === 0) {
    // A reference mismatch consumes the next strobe even across a disabled interval.
    const samples = opensAtStrobeEnd ? [{ start: gate.start, end: gate.start }, ...active] : active;
    let next = 0;
    let value = initial;
    for (let index = 0; index < samples.length;) {
      const sample = samples[index];
      while (transitions[next] && transitions[next].time <= sample.start)
        value = transitions[next++].value;
      if (sameValue(value, steady, options)) index++;
      else {
        spans.push(sample);
        index += 2;
      }
    }
  } else if (gates.length > 2) {
    // The candidate retains the enable boundary, and can close at a strobe from the preceding enable.
    for (let index = Number(beganDifferent); index < transitions.length; index += 2) {
      const rawStart = transitions[index].time;
      const stop = transitions[index + 1]?.time;
      const opensInGap = !gates.some(window => window.start <= rawStart && rawStart < window.end);
      const startGate = gates.find(window => window.end > rawStart && window.start >= gate.start);
      if (!startGate) {
        if (finalGate.end < comparisonEnd && rawStart >= finalGate.end && rawStart <= comparisonEnd)
          exhaustedAt = gate.start;
        continue;
      }
      if (stop !== undefined && stop <= startGate.start) continue;
      const start = max(startGate.start, rawStart);
      const samples = active.filter(sample => sample.end > start && sample.start < startGate.end);
      const laterSamples = active.filter(window => window.start >= startGate.end);
      if (!samples.length) {
        if (stop === undefined && laterSamples.length)
          spans.push({ start: gates[gates.indexOf(startGate) + 1].start, end: laterSamples.at(-1)!.end });
        continue;
      }
      const [sample] = samples;
      const endGate = stop === undefined ? undefined : gates.find(window => window.start <= stop &&
        (stop < window.end || stop === window.end && stop === comparisonEnd && pendingEnabled));
      if (startGate !== gate && opensInGap) {
        const previous = active.findLast(window => window.start < startGate.start);
        if (previous && index === 1) {
          if ((samples.length > 2 || samples.length > 1 && (stop === undefined || stop < sample.end)) &&
              (stop === undefined || sample.start < stop)) spans.push(sample);
          spans.push({ start, end: previous.end });
          continue;
        }
      }
      let sampledStart = start === startGate.start ? start : max(start, sample.start);
      if (stop === undefined) {
        const hasLaterSample = samples.length > 1;
        const latchedAtFirstGate = index === 2 && second.time >= gate.end && second.time < startGate.start;
        if (latchedAtFirstGate) {
          if (rawStart <= sample.start && samples.length >= 3)
            spans.push({ start: sampledStart, end: samples.at(-2)!.end });
          continue;
        }
        if (startGate === finalGate && index === 2 && start === startGate.start) {
          const previous = active.findLast(window => window.start < start);
          sampledStart = sample.start;
          if (opensInGap) {
            if (samples.length > 2) spans.push({ start: sampledStart, end: samples.at(-2)!.end });
            if (previous) spans.push({ start, end: previous.end });
            continue;
          }
          if (hasLaterSample) spans.push({ start: sampledStart, end: samples.at(-1)!.end });
          if (previous) spans.push({ start, end: previous.end });
          continue;
        }
        if (hasLaterSample || startGate === finalGate && beganDifferent && index > 1 && start === startGate.start)
          spans.push({ start: sampledStart, end: samples.at(-1)!.end });
        if (laterSamples.length > Number(hasLaterSample)) {
          const nextGate = gates[gates.indexOf(startGate) + 1];
          spans.push({ start: hasLaterSample ? laterSamples[0].start : nextGate.start, end: laterSamples.at(-1)!.end });
        }
        continue;
      }
      if (stop >= startGate.end) {
        const retained = stop > comparisonEnd && startGate !== finalGate && index > 0;
        spans.push({ start: sampledStart, end: retained ? samples.at(-1)!.end : sample.end });
        if (!endGate && stop <= comparisonEnd && stop >= finalGate.end)
          exhaustedAt = startGate.start;
        if (retained && laterSamples.length > 1)
          spans.push({ start: laterSamples[0].start, end: laterSamples.at(-1)!.end });
        if (endGate && endGate !== startGate && index > 0 && stop > endGate.start) {
          const endingSamples = active.filter(window => window.start >= endGate.start && window.start < endGate.end);
          if (endingSamples.length) {
            const [firstEnding] = endingSamples;
            if (beganDifferent && index === 1 && sample === active[0]) {
              if (endingSamples.length > 1 && firstEnding.start < stop)
                spans.push({ start: firstEnding.start, end: min(stop, firstEnding.end) });
              spans.push({ start: endGate.start, end: active.findLast(window => window.start < endGate.start)!.end });
              for (let at = 1; at < endingSamples.length - 1 && endingSamples[at].start < stop; at++)
                spans.push({ start: endingSamples[at].start, end: min(stop, endingSamples[at].end) });
            } else if (endingSamples.length === 1 || beganDifferent) {
              spans.push({ start: endGate.start,
                end: endingSamples.length === 1 ? firstEnding.end : max(stop, firstEnding.start) });
            } else {
              spans.push({ start: endGate.start, end: min(max(stop, firstEnding.start), firstEnding.end) });
              for (let at = 1; at < endingSamples.length - 1 && endingSamples[at].start < stop; at++)
                spans.push({ start: endingSamples[at].start, end: min(stop, endingSamples[at].end) });
            }
          }
        }
        continue;
      }
      if (startGate === finalGate && opensInGap && samples.length === 1) {
        spans.push({ start, end: sample.end });
        continue;
      }
      if (startGate === finalGate && index === 1) {
        const end = samples.length === 1 ? sample.end : max(stop, sample.start);
        if (stop > startGate.start) spans.push({ start: startGate.start, end });
        continue;
      }
      const inRange = startGate === finalGate ? samples : samples.slice(0, -1);
      for (const [at, window] of inRange.entries()) {
        const from = at === 0 ? sampledStart : window.start;
        if (from >= stop) break;
        const to = at === 0 && start === startGate.start ? max(stop, window.start) : stop;
        spans.push({ start: from, end: min(to, window.end) });
      }
    }
  } else {
    let firstSample = 0;
    for (let index = Number(beganDifferent); index < transitions.length; index += 2) {
      const start = max(gate.start, transitions[index].time);
      const stop = transitions[index + 1]?.time;
      if (start >= gate.end) break;
      while (active[firstSample] && active[firstSample].end <= start) firstSample++;
      const sample = active[firstSample];
      if (!sample) break;
      if (opensAtStrobeEnd && start === gate.start && (stop === undefined || stop > start))
        spans.push({ start, end: start });
      const beginsAt = start === gate.start && !opensAtStrobeEnd ? start : max(start, sample.start);
      if (stop === undefined) {
        if (firstSample + 1 < active.length || start === gate.start)
          spans.push({ start: beginsAt, end: active.at(-1)!.end });
        break;
      }
      if (stop >= gate.end && start > gate.start && !(stop === gate.end && pendingEnabled)) {
        if (firstSample + 1 < active.length) {
          const held = stop > comparisonEnd && gate.end === comparisonEnd && sample.start < start;
          spans.push({ start: beginsAt, end: held ? active.at(-1)!.end : sample.end });
        }
        break;
      }
      for (let at = firstSample; at < active.length - 1; at++) {
        const window = active[at];
        const from = at === firstSample ? beginsAt : window.start;
        if (from >= stop) break;
        const to = at === firstSample && start === gate.start ? max(stop, window.start) : stop;
        spans.push({ start: from, end: min(to, window.end) });
      }
    }
  }
  return { spans, side, change: first.time, beganDifferent, exhaustedAt,
    reference: side === 0 ? mismatch : steady, candidate: side === 1 ? mismatch : steady };
}

function compareCycleChangesStartingInFinalGap(
  history: CycleHistory,
  steady: string,
  side: 0 | 1,
  windows: TimeWindow[],
  gates: TimeWindow[],
  comparisonEnd: bigint,
  pendingEnabled: boolean,
  options: DigitalMatchOptions,
) {
  const { initial, transitions } = history;
  const [first, ...following] = transitions;
  if (gates.length < 3 || following.length < 2 ||
      sameValue(steady, initial, options) === sameValue(steady, first.value, options))
    return undefined;
  const finalGate = gates.at(-1)!;
  const previousGate = gates.at(-2)!;
  const firstAfterReopen = following[0].time;
  const continuesBeyondSelection = finalGate.end === comparisonEnd && pendingEnabled;
  if (first.time < previousGate.end || first.time >= finalGate.start ||
      firstAfterReopen < finalGate.start || firstAfterReopen >= finalGate.end && !continuesBeyondSelection ||
      following.some((event, index) => event.value !== (index % 2 === 0 ? initial : first.value)))
    return undefined;

  const active = windows.filter(window => window.start >= finalGate.start);
  const prior = windows.filter(window => window.start >= gates[1].start && window.start < finalGate.start);
  if (prior.length < 3 || windows[0].start >= gates[0].end) return undefined;
  const beganDifferent = !sameValue(steady, initial, options);
  const spans = beganDifferent ? [windows[0]] : [];
  const mismatch = beganDifferent ? initial : first.value;
  let value = first.value;
  let nextChange = 0;
  if (side === 0) {
    for (let index = 0; index < active.length;) {
      const { start } = active[index];
      while (following[nextChange] && following[nextChange].time <= start)
        value = following[nextChange++].value;
      if (sameValue(value, steady, options)) {
        index++;
        continue;
      }
      const endpoint = prior[index];
      if (!endpoint) break;
      spans.push({ start, end: endpoint.end });
      index += 2;
    }
  } else {
    while (following[nextChange] && following[nextChange].time <= finalGate.start)
      value = following[nextChange++].value;
    if (!sameValue(value, steady, options)) {
      // The candidate retains earlier endpoints at the opening of the
      // enable. Its iterator consumes two sampling positions per record.
      const count = Math.ceil(Math.min(active.length, prior.length) / 2);
      for (let index = count * 2 - 2; index >= 0; index -= 2)
        spans.push({ start: finalGate.start, end: prior[index].end });
    }
  }
  return { spans, side, change: first.time, beganDifferent, exhaustedAt: finalGate.start,
    reference: side === 0 ? mismatch : steady, candidate: side === 1 ? mismatch : steady };
}

function compareCycleGapPulse(
  pulse: CycleChange & { last: bigint },
  steady: string,
  side: 0 | 1,
  windows: TimeWindow[],
  gates: TimeWindow[],
  comparisonEnd: bigint,
  returnsDuringEnable: boolean,
  options: DigitalMatchOptions,
) {
  const first = pulse.first.time;
  const nextGate = gates.findIndex((gate, index) => index > 0 &&
    first >= gates[index - 1].end && first < gate.start);
  if (nextGate < 0 || windows.length < 2 || windows[1].end > first ||
      sameValue(steady, pulse.initial, options) === sameValue(steady, pulse.first.value, options))
    return undefined;
  const beginsDifferent = !sameValue(steady, pulse.initial, options);
  const value = beginsDifferent ? pulse.initial : pulse.first.value;
  const finalGate = gates.at(-1)!;
  const result = { spans: [] as TimeWindow[], exhaustedAt: finalGate.start, side, change: first, beganDifferent: beginsDifferent,
    reference: side === 0 ? value : steady, candidate: side === 1 ? value : steady };
  if (beginsDifferent) {
    result.spans = [windows[0]];
    if (returnsDuringEnable) {
      if (pulse.last < finalGate.start) return undefined;
      const finalWindows = windows.filter(window => window.start >= finalGate.start);
      const startsInFinalGate = nextGate === gates.length - 1;
      const precedingCount = windows.length - finalWindows.length;
      const skippedStrobes = startsInFinalGate && precedingCount > 2;
      if (side === 0) {
        const resumed = finalWindows.findIndex(window => window.start >= pulse.last);
        if (resumed >= 0) {
          for (let index = resumed; index < finalWindows.length; index += 2) {
            const span = finalWindows[index];
            const previous = windows[precedingCount + index - 1];
            result.spans.push({ start: span.start, end: skippedStrobes ? previous.end : span.end });
          }
        }
      } else {
        if (skippedStrobes && pulse.last === finalGate.start)
          result.spans.push({ start: finalGate.start, end: windows[precedingCount - 1].end });
        let later = pulse.last > comparisonEnd
          ? skippedStrobes ? [] : finalWindows.slice(1)
          : finalWindows.filter(window => window.end > pulse.last);
        if (skippedStrobes) later = later.slice(0, -1);
        if (later.length > 1) {
          const atGateOpen = !skippedStrobes && pulse.last === finalGate.start;
          const start = atGateOpen ? finalGate.start :
            pulse.last > comparisonEnd ? later[0].start : max(later[0].start, pulse.last);
          result.spans.push({ start, end: later.at(-1)!.end });
        }
      }
    }
    return result;
  }

  const next = gates[nextGate];
  if (pulse.last < next.start) return undefined;
  const later = windows.filter(window => window.start >= next.start);
  if (!later.length || later[0].start >= next.end) return undefined;
  const precedingCount = windows.length - later.length;
  const startsInFinalGate = next === finalGate;
  const afterSkippedStrobes = startsInFinalGate && precedingCount > 2;
  if (side === 0) {
    for (let index = 0; index < later.length; index += 2) {
      const span = later[index];
      if (span.start >= pulse.last) break;
      const previous = windows[precedingCount + index - 1];
      result.spans.push({ start: span.start, end: afterSkippedStrobes ? previous.end : min(span.end, pulse.last) });
    }
  } else {
    const firstSpan = later[0];
    const beforeReturn = later.filter(window => window.start < pulse.last);
    const initialEnd = afterSkippedStrobes ? windows[precedingCount - 1].end : firstSpan.end;
    result.spans.push({ start: next.start, end: initialEnd });
    const continued = afterSkippedStrobes ? beforeReturn : beforeReturn.slice(1);
    const terminal = continued.filter(window => window.start >= finalGate.start);
    const finalWindows = later.filter(window => window.start >= finalGate.start);
    if (returnsDuringEnable && terminal.length) {
      const last = finalWindows.at(-1)!;
      const clipped = finalGate.end > last.end &&
        (pulse.last >= last.end || afterSkippedStrobes && finalGate.end === comparisonEnd);
      const omit = clipped ? (startsInFinalGate ? 2 : 1) : 0;
      const limit = finalWindows[finalWindows.length - omit - 1]?.start;
      for (const span of terminal) {
        if (limit === undefined || span.start > limit) break;
        result.spans.push({ start: span.start, end: min(span.end, pulse.last) });
      }
    } else if (terminal.length && ((!startsInFinalGate && finalWindows.length > 1) ||
        (afterSkippedStrobes && terminal.length > 2))) {
      result.spans.push(terminal[0]);
    }
  }
  return result;
}

async function* compareStrobeWindows(
  reference: AsyncGenerator<TimedValue>,
  candidate: AsyncGenerator<TimedValue>,
  windows: TimeWindow[],
  scales: readonly [bigint, bigint],
  candidateOffset: bigint,
  options: DigitalMatchOptions,
  operation: AbortSignal,
  setupOnly: boolean,
  condition: TimeWindow[],
  sharedEnables: boolean,
  closingStrobe: bigint | undefined,
  cycleGateEnd: bigint | undefined,
  comparisonEnd: bigint,
  onGlitch?: (row: Omit<ComparisonDifference, "pair" | "window">) => void,
  closingTimes?: readonly [bigint, bigint],
  separateBefore?: bigint,
  extendedStarts?: ReadonlyMap<bigint, bigint>,
  heldThrough?: bigint,
  splitWindows = false,
  measure?: (start: bigint, end: bigint, equal: boolean) => void,
): AsyncGenerator<Omit<ComparisonDifference, "pair" | "window">, {
  missing: boolean; exhaustedSide?: 0 | 1;
}> {
  let [a, b] = await Promise.all([reference.next(), candidate.next()]);
  let left: string | undefined;
  let right: string | undefined;
  let active: Omit<ComparisonDifference, "pair" | "window"> | undefined;
  let missing = false;
  let exhaustedSide: 0 | 1 | undefined;
  let sawMatchChange = false;
  let gateIndex = 0;
  let windowGate = 0;
  let mismatchGate: number | undefined;
  let advanceToClosingChange = false;
  let comparedMismatch = false;
  for (const [index, window] of windows.entries()) {
    const { end } = window;
    const start = (comparedMismatch ? extendedStarts?.get(window.start) : undefined) ?? window.start;
    if (active && start === separateBefore) {
      yield active;
      active = undefined;
    }
    while (condition[windowGate] && condition[windowGate].end <= start) windowGate++;
    const retainedSetup = setupOnly && sharedEnables &&
      mismatchGate !== undefined && mismatchGate < windowGate;
    let time = start;
    let outsideAtEntry: 0 | 1 | undefined;
    let changedInsideWindow = false;
    while (time < end) {
      operation.throwIfAborted();
      while ((!a.done && a.value.time <= time) || (!b.done && b.value.time <= time)) {
        const event = a.done ? b.value!.time : b.done ? a.value.time : min(a.value.time, b.value.time);
        changedInsideWindow ||= event > start;
        const matched = left !== undefined && right !== undefined ? sameValue(left, right, options) : undefined;
        const capture = onGlitch && event >= start;
        const referenceChanges: string[] | undefined = capture ? [] : undefined;
        const candidateChanges: string[] | undefined = capture ? [] : undefined;
        while (!a.done && a.value.time === event) {
          left = a.value.value;
          if (left !== undefined) referenceChanges?.push(left);
          a = await reference.next();
        }
        while (!b.done && b.value.time === event) {
          right = b.value.value;
          if (right !== undefined) candidateChanges?.push(right);
          b = await candidate.next();
        }
        if (onGlitch && referenceChanges && candidateChanges && left !== undefined && right !== undefined) {
          const order = firstDifferentIntermediate(referenceChanges, candidateChanges, left, right, options);
          if (order !== undefined) {
            comparedMismatch = true;
            const time = String(event);
            onGlitch({
              startFs: time, endFsExclusive: time, candidateStartFs: time, candidateEndFsExclusive: time,
              referenceSampleFs: time, candidateSampleFs: String(event - candidateOffset),
              referenceTick: String(event / scales[0]), candidateTick: String(event / scales[1]),
              referenceValue: referenceChanges[order] ?? left, candidateValue: candidateChanges[order] ?? right,
              orderedChanges: { reference: referenceChanges, candidate: candidateChanges },
              changeOrders: {
                reference: Math.min(order + 1, referenceChanges.length),
                candidate: Math.min(order + 1, candidateChanges.length),
              },
            });
          }
        }
        if (setupOnly && matched !== undefined && left !== undefined && right !== undefined) {
          while (condition[gateIndex] && condition[gateIndex].end <= event) gateIndex++;
          const gate = condition[gateIndex];
          sawMatchChange ||= !!gate && gate.start <= event && event < gate.end &&
            matched !== sameValue(left, right, options);
        }
      }
      if (time === start && closingStrobe !== undefined && !a.done && !b.done) {
        const leftEnd = closingTimes?.[0] ?? closingStrobe;
        const rightEnd = closingTimes?.[1] ?? closingStrobe;
        if (a.value.time >= leftEnd && b.value.time < rightEnd) outsideAtEntry = 0;
        if (b.value.time >= rightEnd && a.value.time < leftEnd) outsideAtEntry = 1;
      }
      const next = min(end, min(a.done ? end : a.value.time, b.done ? end : b.value.time));
      const equal = left !== undefined && right !== undefined ? sameValue(left, right, options) : undefined;
      if (equal === undefined) missing = true;
      else measure?.(time, next, equal);
      if (equal === false) {
        comparedMismatch = true;
        mismatchGate ??= windowGate;
        if (!active) active = {
          startFs: String(time), endFsExclusive: String(next),
          candidateStartFs: String(time), candidateEndFsExclusive: String(next),
          referenceSampleFs: String(time), candidateSampleFs: String(time - candidateOffset),
          referenceTick: String(time / scales[0]), candidateTick: String(time / scales[1]),
          referenceValue: left, candidateValue: right,
        };
        else active.endFsExclusive = active.candidateEndFsExclusive = String(next);
      } else if (active) {
        const nextLeft = a.done ? undefined : a.value;
        const nextRight = b.done ? undefined : b.value;
        const sampleLeft = nextLeft?.time === end ? nextLeft.value : left;
        const sampleRight = nextRight?.time === end ? nextRight.value : right;
        const mismatchAtSample = setupOnly && sharedEnables && condition.length > 1 &&
          (!nextLeft || nextLeft.time >= end) &&
          (!nextRight || nextRight.time >= end) &&
          sampleLeft !== undefined && sampleRight !== undefined &&
          !sameValue(sampleLeft, sampleRight, options);
        // In a later enable nCompare retains an already-open setup mismatch
        // through the sample boundary.
        if ((retainedSetup || mismatchAtSample) && time > start) {
          active.endFsExclusive = active.candidateEndFsExclusive = String(end);
          break;
        }
        yield active;
        active = undefined;
      }
      time = next;
    }
    if (closingStrobe !== undefined) {
      const leftOutside = !a.done && a.value.time >= (closingTimes?.[0] ?? closingStrobe);
      const rightOutside = !b.done && b.value.time >= (closingTimes?.[1] ?? closingStrobe);
      if (leftOutside || rightOutside) {
        const loneOutside = leftOutside !== rightOutside;
        const outside = leftOutside ? a.value! : b.value!;
        const other = leftOutside ? b : a;
        if (loneOutside && (outside.time <= comparisonEnd || !other.done))
          exhaustedSide = leftOutside ? 0 : 1;
        if (outsideAtEntry !== undefined && outside.time > comparisonEnd &&
            (other.done || !loneOutside && other.value.time > comparisonEnd)) {
          const openedInside = active !== undefined && BigInt(active.startFs) > start;
          exhaustedSide = openedInside ? (outsideAtEntry === 0 ? 1 : 0) : outsideAtEntry;
          if (active) {
            yield active;
            if (openedInside && index + 1 < windows.length) {
              const at = String(closingStrobe);
              yield { ...active, startFs: at, endFsExclusive: at, candidateStartFs: at,
                candidateEndFsExclusive: at, referenceTick: String(closingStrobe / scales[0]),
                candidateTick: String(closingStrobe / scales[1]), referenceSampleFs: undefined, candidateSampleFs: undefined };
            }
          }
          return { missing, exhaustedSide };
        }
        if ((index === 0 && !changedInsideWindow) || exhaustedSide !== undefined || !loneOutside) {
          if (active) yield active;
          return { missing, exhaustedSide };
        }
        // Once the comparison has advanced, a change beyond its selected end
        // leaves the last in-range value held through the closing strobe.
        if (active) {
          active.endFsExclusive = active.candidateEndFsExclusive = String(closingStrobe);
          yield active;
        }
        return { missing };
      }
    }
    if (cycleGateEnd !== undefined && index + 1 < windows.length) {
      // For a gate that closes between sampling points, a pending value beyond
      // the gate can terminate the iterator while a later strobe is still queued.
      const leftNext = a.done ? undefined : a.value.time;
      const rightNext = b.done ? undefined : b.value.time;
      const leftOutside = leftNext !== undefined && leftNext >= cycleGateEnd;
      const rightOutside = rightNext !== undefined && rightNext >= cycleGateEnd;
      const openedInside = active !== undefined && BigInt(active.startFs) > start;
      const last = windows.at(-1)!;
      advanceToClosingChange ||= openedInside && leftOutside && leftNext! > comparisonEnd &&
        rightNext !== undefined && rightNext >= last.start && rightNext < cycleGateEnd;
      if ((leftOutside || rightOutside) && !advanceToClosingChange) {
        let keepLastWindow = false;
        if (leftOutside && rightOutside && openedInside && leftNext === rightNext && leftNext! > comparisonEnd) {
          active!.endFsExclusive = active!.candidateEndFsExclusive = String(last.end);
        } else if (leftOutside !== rightOutside) {
          const outsideSide = leftOutside ? 0 : 1;
          const outside = (leftOutside ? leftNext : rightNext)!;
          const other = leftOutside ? rightNext : leftNext;
          if (outside <= comparisonEnd || other !== undefined) exhaustedSide = outsideSide;
          else if (openedInside && other === undefined && outsideSide === 0)
            active!.endFsExclusive = active!.candidateEndFsExclusive = String(last.end);
          else {
            // When the selected range ends before the sole pending transition,
            // the stream with no pending transition is the one reported exhausted.
            exhaustedSide = outsideSide === 0 ? 1 : 0;
            keepLastWindow = openedInside && index + 2 < windows.length;
          }
        } else if (openedInside && leftNext! > comparisonEnd && rightNext! > comparisonEnd) {
          exhaustedSide = leftNext! < rightNext! ? 0 : 1;
          keepLastWindow = index + 2 < windows.length;
        }
        if (active) {
          yield active;
          if (keepLastWindow) yield { ...active,
            startFs: String(last.start), endFsExclusive: String(last.end),
            candidateStartFs: String(last.start), candidateEndFsExclusive: String(last.end),
            referenceTick: String(last.start / scales[0]), candidateTick: String(last.start / scales[1]),
            referenceSampleFs: undefined, candidateSampleFs: undefined };
        }
        return { missing, exhaustedSide };
      }
    }
    // Setup-only comparisons keep separate windows after a change in match state.
    if (active && (splitWindows || !a.done || !b.done || setupOnly && sawMatchChange)) {
      yield active;
      active = undefined;
    }
  }
  if (active) {
    const close = heldThrough ?? closingStrobe;
    if (close !== undefined && a.done && b.done)
      active.endFsExclusive = active.candidateEndFsExclusive = String(close);
    yield active;
  }
  return { missing };
}

async function* sampledStability(
  source: CompareSource,
  signal: CompareSignal,
  clock: ClockSamples,
  first: number,
  count: number,
  scale: bigint,
  rule: ComparisonTrigger | undefined,
  selected: { start: bigint; end: bigint },
  operation: AbortSignal,
  clockGlitches = false,
  cycleEnds?: readonly bigint[],
  conditionStarts?: readonly bigint[],
  clipHoldToSelection = false,
): AsyncGenerator<Omit<StabilityViolation, "pair" | "side" | "window">[], undefined> {
  const before = BigInt(rule && "clock" in rule ? rule.setupFs ?? "0" : "0");
  const after = zeroPeriod(rule) ? max(0n, selected.end - clockSampleTime(clock, first, scale)) :
    BigInt(rule ? "clock" in rule ? rule.holdFs ?? "0" : rule.widthFs ?? "0" : "0");
  if (!before && !after) return undefined;
  const firstTime = clockSampleTime(clock, first, scale);
  const lastTime = clockSampleTime(clock, first + count - 1, scale);
  const waveStart = BigInt(source.meta.start) * scale;
  const waveEnd = BigInt(source.meta.end) * scale;
  const queryStart = max(waveStart, max(selected.start, firstTime - before));
  const queryEnd = min(waveEnd, min(selected.end, cycleEnds?.[first + count - 1] ?? lastTime + after));
  if (queryStart > queryEnd) return undefined;
  const events = physicalEvents(source, signal, queryStart, queryEnd, scale, 0n, operation,
    source.meta.supportsOrderedHistory === true);
  let previous: string | undefined;
  let observed = false;
  const nextChange = async () => {
    for (;;) {
      const event = await events.next();
      if (event.done) return undefined;
      const { time, value } = event.value;
      const prior = previous;
      const changed = observed && prior !== value;
      previous = value;
      observed = true;
      if (changed && time >= queryStart) return { time, prior, value };
    }
  };
  try {
    let next = await nextChange();
    let last: bigint | undefined;
    for (let index = first; index < first + count; index++) {
      const sample = clockSampleTime(clock, index, scale);
      while (next && next.time < sample) {
        last = next.time;
        next = await nextChange();
      }
      const begin = max(waveStart, sample - before);
      const holdEnd = cycleEnds?.[index] ?? sample + after;
      const reportLimit = clipHoldToSelection || rule && "periodFs" in rule
        ? min(waveEnd, selected.end) : waveEnd;
      const end = min(reportLimit, holdEnd);
      const violations: Omit<StabilityViolation, "pair" | "side" | "window">[] = [];
      const violation = (kind: StabilityViolation["kind"], start: bigint, endTime: bigint, change: bigint) => ({
        kind, sampleFs: String(sample), startFs: String(start), endFs: String(endTime),
        changeFs: String(change), changeTick: String(change / scale),
      });
      // A declared condition limits which changes can violate stability.
      // The report keeps the configured setup or hold aperture.
      const setupChange = last !== undefined && last > sample - before && last < sample &&
        (conditionStarts?.[index] === undefined || last >= conditionStarts[index]) ? last : undefined;
      const firstAtSample = next?.time === sample ? next : undefined;
      let sampleChanges = 0;
      let final = firstAtSample?.prior;
      while (next?.time === sample) {
        sampleChanges++;
        final = next.value;
        last = sample;
        next = await nextChange();
      }
      // A pulse that returns to its pre-sample value needs an aperture on both sides.
      const boundaryGlitch = clockGlitches && sampleChanges > 1 &&
        (before > 0n && after > 0n || final !== firstAtSample?.prior);
      if (boundaryGlitch)
        violations.push(violation("setup", begin, sample, sample));
      else if (setupChange !== undefined)
        violations.push(violation("setup", begin, sample, setupChange));
      if (next && next.time < holdEnd && next.time <= queryEnd) {
        const reportedEnd = conditionStarts ? min(waveEnd, sample + after) : end;
        violations.push(violation(rule && "clock" in rule ? "hold" : "cycle", sample, reportedEnd, next.time));
      }
      yield violations;
    }
  } finally {
    await events.return(undefined);
  }
  return undefined;
}

async function* sampledValues(
  source: CompareSource,
  descriptor: Signal,
  ticks: bigint[],
  first: number,
  last: number,
  operation: AbortSignal,
  trackChanges = false,
  orderedAtSample = false,
  historyStart?: bigint,
): AsyncGenerator<{ value: string | undefined; changed: boolean; changes?: string[]; before?: string; lastChange?: bigint }, undefined> {
  const firstRead = historyStart === undefined ? ticks[first] : min(ticks[first], historyStart);
  const start = trackChanges || orderedAtSample ? max(BigInt(source.meta.start), firstRead - 1n) : firstRead;
  const events = readSignalEvents(
    source,
    descriptor,
    start,
    ticks[last],
    operation,
    orderedAtSample,
  );
  try {
    let event = await events.next();
    let value: string | undefined;
    let lastChange: bigint | undefined;
    let previousSample: bigint | undefined;
    let sampleChanges: string[] | undefined;
  let before: string | undefined;
    for (let index = first; index <= last; index++) {
      if (previousSample !== ticks[index]) {
        sampleChanges = orderedAtSample ? [] : undefined;
        before = undefined;
        previousSample = ticks[index];
      }
      while (!event.done && event.value[0] <= ticks[index]) {
        const [tick, raw] = event.value;
        const next = comparisonValue(raw, descriptor);
        if (trackChanges && value !== undefined && next !== undefined && value !== next) {
          lastChange = tick;
        }
        if (tick === ticks[index] && next !== undefined && value !== next && sampleChanges) {
          if (!sampleChanges.length) before = value;
          sampleChanges.push(next);
        }
        value = next;
        event = await events.next();
      }
      yield { value, changed: lastChange === ticks[index], changes: sampleChanges, before, lastChange };
    }
  } finally {
    await events.return(undefined);
  }
  return undefined;
}

type MixedZeroClockOpening = "first" | "retained" | "independent";

async function* planWaveformGroup(
  reference: CompareSource,
  candidate: CompareSource,
  options: ComparisonOptions,
  operation: AbortSignal,
  maxDifferences = 1000,
  measurements?: ComparisonMeasurements,
  periodicExhaustionOrder: PeriodicExhaustionOrder = new WeakMap(),
  periodicReplay?: {
    cursor: PeriodicConditionCursor;
    initialCursor: InitialPeriodicCursor;
    group: number;
    firstOffset: bigint;
    lastOffset: bigint;
  },
) {
  const referenceScale = femtosecondsPerTick(reference.meta.scale);
  const candidateScale = femtosecondsPerTick(candidate.meta.scale);
  const declaredClockGate = declaredNCompareClockGate(options);
  const conditionClockPair = options.trigger && options.condition?.conditionOnly &&
    ("clock" in options.trigger.reference || "clock" in options.trigger.candidate);
  const mixedPrecisionGate = referenceScale !== candidateScale && conditionClockPair && zeroPeriodCondition(options);
  const zeroClock = [options.trigger?.reference, options.trigger?.candidate]
    .map(rule => rule && "periodFs" in rule && zeroPeriod(rule) && Boolean(rule.clockFilter));
  if (options.trigger) {
    const clockDefaults = <T extends Extract<ComparisonTrigger, { clock: string }>>(rule: T): T =>
      rule.useReferenceClockDefaults ? {
        ...rule,
        setupFs: rule.setupFs ?? String(20n * referenceScale),
        holdFs: rule.holdFs ?? String(20n * referenceScale),
      } : rule;
    const triggerDefaults = (rule: ComparisonTrigger, scale: bigint) => {
      if ("clock" in rule) {
        const clock = clockDefaults(rule);
        if (!mixedPrecisionGate && !declaredClockGate) return clock;
        const duration = (value?: string) => value === undefined ? value : String(BigInt(value) / scale * scale);
        return { ...clock, setupFs: duration(clock.setupFs), holdFs: duration(clock.holdFs),
          sampleFs: duration(clock.sampleFs) };
      }
      if (rule.clockFilter && zeroPeriod(rule)) return clockDefaults(rule.clockFilter);
      return rule.clockFilter?.useReferenceClockDefaults ? { ...rule, clockFilter: clockDefaults(rule.clockFilter) } : rule;
    };
    const trigger = {
      reference: triggerDefaults(options.trigger.reference, referenceScale),
      candidate: triggerDefaults(options.trigger.candidate, candidateScale),
    };
    options = { ...options, trigger };
  }
  const singlePeriod = options.trigger && [zeroPeriod(options.trigger.reference), zeroPeriod(options.trigger.candidate)];
  const sharedZeroPeriod = zeroPeriodCondition(options);
  const periodicGate = sharedZeroPeriod && sharedZeroPeriod.conditionSide !== sharedZeroPeriod.zeroSide;
  const gateOnZeroSide = pairsSeparateGateAndCycle(options, sharedZeroPeriod);
  const bothZero = sharedZeroPeriod?.bothZero === true;
  const independentZero = sharedZeroPeriod?.independent === true;
  const inheritedZero = bothZero && !independentZero && !options.condition?.declaredOnBoth;
  const explicitInheritedZero = inheritedZero && options.condition?.declaredOn !== undefined;
  if (options.condition && singlePeriod?.some(Boolean) && !sharedZeroPeriod)
    throw Error("Combining a zero-period strobe with a conditional trigger requires Verdi nCompare.");
  const combined = options.trigger && options.condition;
  const orderedStrobes = Boolean(combined && options.digitalSampling === "ordered");
  const orderedMixedPoints = orderedStrobes && sharedZeroPeriod && !bothZero && !independentZero &&
    [options.trigger!.reference, options.trigger!.candidate]
      .every(rule => "periodFs" in rule && BigInt(rule.widthFs ?? "0") === 0n);
  const orderedSharedPoint = orderedMixedPoints && !options.condition?.declaredOnBoth;
  const orderedDeclaredPoints = orderedMixedPoints && options.condition?.declaredOnBoth;
  const nativeClockPair = options.nativeMaxErrorsPerSignal !== undefined && options.trigger &&
    "clock" in options.trigger.reference && "clock" in options.trigger.candidate && !combined;
  const nativeTimeComparison = options.nativeMaxErrorsPerSignal !== undefined &&
    !options.trigger && !options.condition && !options.alignment && !options.analog;
  const nativePurePeriod = options.nativeMaxErrorsPerSignal !== undefined && options.trigger &&
    [options.trigger.reference, options.trigger.candidate].every(rule => "periodFs" in rule && !rule.clockFilter);
  const nativeFilteredPeriods = options.nativeMaxErrorsPerSignal !== undefined && options.trigger && !combined &&
    !nativePurePeriod && [options.trigger.reference, options.trigger.candidate].every(rule => "periodFs" in rule);
  let offset = BigInt(options.candidateOffsetFs ?? "0");
  const tolerance = BigInt(options.toleranceFs ?? "0");
  const starts = await Promise.all(
    ([reference, candidate] as const).map((source, side) => {
      const rule =
        side === 0
          ? options.alignment?.reference
          : options.alignment?.candidate;
      return rule?.gate
        ? gateTick(source, rule.gate, operation)
        : BigInt(source.meta.start);
    }),
  );
  const referenceStart = starts[0] * referenceScale;
  const candidateStart = starts[1] * candidateScale;
  if (options.alignment && !options.alignment.reference.clock)
    offset += referenceStart - candidateStart;
  const scales = [referenceScale, candidateScale] as const;
  const offsets = [0n, offset] as const;
  const clockHistory = nativeClockPair
    ? options.digitalSampling === "ordered" ? "native-ordered" : "native-last"
    : "stable";
  const clocks = options.trigger && !combined
    ? await Promise.all([
        triggerSamples(options.trigger.reference, 0, [reference, candidate], scales, offset, operation, clockHistory),
        triggerSamples(options.trigger.candidate, 1, [reference, candidate], scales, offset, operation, clockHistory),
      ])
    : options.alignment?.reference.clock && options.alignment.candidate.clock
    ? await Promise.all([
        clockTicks(
          reference,
          { ...options.alignment.reference, clock: options.alignment.reference.clock },
          starts[0],
          operation,
        ),
        clockTicks(
          candidate,
          { ...options.alignment.candidate, clock: options.alignment.candidate.clock },
          starts[1],
          operation,
        ),
      ])
    : undefined;
  const orderedHistory = {
    reference: reference.meta.supportsOrderedHistory === true,
    candidate: candidate.meta.supportsOrderedHistory === true,
  };
  const bothOrdered = orderedHistory.reference && orderedHistory.candidate;
  // nCompare accepts a mixture of slot-end and ordered streams. A native
  // glitch rule pairs the events each recording actually contains.
  const nativeGlitch = options.nativeMaxErrorsPerSignal !== undefined && options.digitalSampling === "ordered";
  const ordered = !combined && !clocks && options.digitalSampling !== "stable" && (bothOrdered || nativeGlitch);
  if (options.digitalSampling === "ordered" && !ordered && !(options.trigger && (bothOrdered || nativeGlitch)))
    throw Error("Ordered digital comparison requires event history from both waveforms and no clock alignment.");
  const overlapStart = clocks
    ? referenceStart
    : max(referenceStart, candidateStart + offset);
  const referenceEnd = BigInt(reference.meta.end) * referenceScale;
  const candidateEnd = BigInt(candidate.meta.end) * candidateScale;
  const overlapEnd = clocks ? referenceEnd : min(referenceEnd, candidateEnd + offset);
  const outerStart = max(overlapStart, BigInt(options.startFs ?? overlapStart));
  const outerEnd = min(overlapEnd, BigInt(options.endFs ?? overlapEnd));
  const windowBounds = (options.timeWindows ?? [{}]).flatMap((window, index) => {
    const start = max(outerStart, BigInt(window.startFs ?? outerStart));
    const requestedStart = options.startFs ?? window.startFs;
    const requestedEnd = options.endFs ?? window.endFs;
    // An unshifted explicit nCompare window can hold the candidate's last
    // value past the recording end while the reference condition advances.
    const orderedReferenceCondition = orderedSharedPoint && sharedZeroPeriod.zeroSide === 0 &&
      sharedZeroPeriod.conditionSide === 0;
    const extendCandidate = (nativeTimeComparison || orderedReferenceCondition ||
      orderedDeclaredPoints && sharedZeroPeriod.conditionSide === 0) && offset === 0n &&
      window.endFs !== undefined && start <= candidateEnd;
    const replayCandidate = nativeTimeComparison && offset === 0n &&
      window.endFs !== undefined && start > candidateEnd;
    const endLimit = extendCandidate || replayCandidate
      ? min(referenceEnd, BigInt(options.endFs ?? referenceEnd)) : outerEnd;
    const end = min(endLimit, BigInt(window.endFs ?? endLimit));
    const candidateBegin = BigInt(candidate.meta.start) * candidateScale;
    const shiftedCandidateEndsFirst = nativeFilteredPeriods && offset < 0n && candidateEnd < referenceEnd;
    if (((nativePurePeriod || nativeFilteredPeriods) && requestedEnd === undefined) || shiftedCandidateEndsFirst) {
      const explicitOpenRange = options.timeWindows && (!nativeFilteredPeriods || options.timeWindows.length > 1);
      const shiftedZeroPeriod = offset < 0n && singlePeriod?.some(Boolean);
      const recordingEnd = requestedEnd === undefined && explicitOpenRange && !shiftedCandidateEndsFirst && !shiftedZeroPeriod
        ? candidateEnd : candidateEnd + offset;
      const stop = min(end, recordingEnd);
      const candidateStop = min(candidateEnd, stop - offset);
      return start <= stop
        ? [{ index, start, end: stop, candidateStart: max(candidateBegin, start - offset), candidateStop, requestedStart }]
        : [];
    }
    if (nativeClockPair) {
      const stop = requestedEnd === undefined ? min(end, candidateEnd) : end;
      const first = max(start, candidateBegin + offset);
      const candidateStop = min(candidateEnd, stop - offset);
      // An explicit window can extend the reference clock schedule beyond
      // the end of the candidate recording.
      const last = stop > candidateEnd ? stop : min(stop, candidateStop + offset);
      return first <= last ? [{ index, start: first, end: last,
        candidateStart: first - offset, candidateStop, requestedStart }] : [];
    }
    const candidateStart = requestedStart === undefined ? candidateBegin : max(candidateBegin, start - offset);
    const candidateStop = requestedEnd === undefined ? candidateEnd : min(candidateEnd, end - offset);
    return start <= end ? [{ index, start, end, candidateStart, candidateStop, requestedStart, replayCandidate }] : [];
  });
  const mapping = await resolveComparisonPairs(
    reference.backend,
    candidate.backend,
    options,
    operation,
  );
  const allDifferences: ComparisonDifference[] = [];
  const allStabilityViolations: StabilityViolation[] = [];
  const allConditionExhaustions: ConditionExhaustion[] = [];
  const nativePairLimit = options.nativeMaxErrorsPerSignal;
  const repetitionLimit = Math.min(nativePairLimit ?? ncompareDefaultMaxErrorsPerSignal, maxDifferences);
  const strobeExhaustion = (side: 0 | 1, start: bigint, end: bigint) => ({
    side: side === 0 ? "reference" as const : "candidate" as const,
    startFs: String(start - offsets[side]),
    endFs: String(end - offsets[side]),
    startTick: String((start - offsets[side]) / scales[side]),
  });
  const issues: {
    pair: number;
    side?: "reference" | "candidate";
    reason: string;
  }[] = [];
  const clockCount = clocks
    ? Math.min(clocks[0].ticks.length, clocks[1].ticks.length)
    : 0;
  const hasClockFilter = clocks?.some(clock => clock.filteredCycles);
  const mixedSampleTriggers = options.trigger &&
    ("clock" in options.trigger.reference) !== ("clock" in options.trigger.candidate);
  const mixedZeroClock = nativePairLimit !== undefined && mixedSampleTriggers && zeroClock.some(Boolean);
  const nativePeriodic = nativePairLimit !== undefined && options.trigger &&
    [options.trigger.reference, options.trigger.candidate].some(rule => "periodFs" in rule);
  const clockSampleOffset = (side: 0 | 1) => {
    const rule = side === 0 ? options.trigger?.reference : options.trigger?.candidate;
    return nativeClockPair && rule && "clock" in rule ? BigInt(rule.sampleFs ?? "0") : 0n;
  };
  // A delayed sample must come from an edge at or after the window start.
  // An advanced sample can seed the start from an edge beyond the end.
  const insideClockWindow = (time: bigint, begin: bigint, end: bigint, shift: bigint) =>
    time <= end && (shift >= 0n || time - shift <= end || time === begin);
  let nextCycle = 0;
  let skippedClockSample: { side: 0 | 1; index: number } | undefined;
  let skipOpeningClockSide: 0 | 1 | undefined;
  let previousClockWindow: {
    end: bigint; reference?: number; candidate?: number; pairedReference?: number; referenceFirst: number;
  } | undefined;
  let previousFilteredWindow: {
    end: bigint; open: boolean; clocks: [ClockSamples, ClockSamples];
    first: number; last: number; candidateFirst: number;
  } | undefined;
  const windows = windowBounds.map(window => {
    let sampleClocks = clocks;
    let candidatePastEnd = false;
    const previousFiltered = previousFilteredWindow;
    const nestedFilteredWindow = nativeFilteredPeriods && previousFiltered?.open &&
      window.start < previousFiltered.end && options.timeWindows?.[window.index]?.endFs !== undefined;
    const retainedReferenceOpening = nestedFilteredWindow && !clocks?.[1].filteredCycles &&
      previousFiltered.first <= previousFiltered.last &&
      clockSampleTime(previousFiltered.clocks[0], previousFiltered.first, referenceScale) === window.start;
    if (clocks && options.trigger && (hasClockFilter || nativePeriodic) &&
        window.requestedStart !== undefined &&
        window.start > max(0n, offset)) {
      // Periods open on the comparison axis. The filter reads edges in each waveform's time.
      const rephase = (side: 0 | 1, rule: ComparisonTrigger, source: CompareSource) => {
        const samples = clocks[side];
        if ("clock" in rule) return samples;
        const scale = scales[side];
        if (singlePeriod?.[side]) {
          const time = side === 0 ? window.start : window.candidateStart;
          return { ticks: [time / scale], sampleTimes: [time], truncated: false };
        }
        const origin = window.start - offsets[side] + BigInt(rule.delayFs ?? "0");
        const recordingEnd = BigInt(source.meta.end) * scale;
        const { times, truncated } = periodicSampleTimes(
          BigInt(rule.periodFs), origin, BigInt(source.meta.start) * scale, recordingEnd, operation,
        );
        const filteredPeer = nativeFilteredPeriods && !samples.filteredCycles && !nestedFilteredWindow &&
          options.timeWindows?.[window.index]?.endFs !== undefined && window.candidateStart < recordingEnd;
        if (side === 1 && referenceEnd > recordingEnd && origin > recordingEnd && window.end > window.start &&
            (filteredPeer || mixedZeroClock && zeroClock[0] && window.candidateStart < recordingEnd ||
              nativePurePeriod && (offset === 0n || window.candidateStart <= recordingEnd))) {
          // The first planned candidate sample keeps its time. With a filtered
          // reference clock the candidate cursor stops at the selection boundary.
          candidatePastEnd = true;
          const sample = filteredPeer ? window.candidateStop : recordingEnd;
          return { ticks: [sample / scale], sampleTimes: [origin], truncated };
        }
        return samples.filteredCycles
          ? filterClockSamples(samples.filteredCycles.allClockTimes, times, BigInt(rule.widthFs ?? "0"),
            scale, truncated || samples.truncated, operation)
          : { ticks: times.map(time => time / scale), sampleTimes: times, truncated };
      };
      sampleClocks = [
        retainedReferenceOpening ? previousFiltered.clocks[0] : rephase(0, options.trigger.reference, reference),
        rephase(1, options.trigger.candidate, candidate),
      ];
    }
    const replayFilteredWindow = nestedFilteredWindow && previousFiltered.clocks === sampleClocks &&
      sampleClocks === clocks && !sampleClocks?.[1].filteredCycles;
    // Windows that keep the original period phase can replay the earlier
    // reference edges in their selection against the unfiltered peer.
    let firstCycle = replayFilteredWindow ? previousFiltered.first :
      sampleClocks === clocks ? nextCycle : 0;
    let lastCycle = -1;
    let candidateFirst = 0;
    let referenceSamples = 0;
    let candidateSamples = 0;
    let exhaustedSampleSide: 0 | 1 | undefined;
    let exhaustedClockTime: bigint | undefined;
    if (sampleClocks) {
      const referenceCount = options.trigger ? sampleClocks[0].ticks.length : clockCount;
      const referenceShift = clockSampleOffset(0);
      const overlappingClockWindow = nativeClockPair && previousClockWindow &&
        window.start < previousClockWindow.end;
      // An unpaired sample at a shared boundary is still pending when the next window opens.
      const retainedReference = nativeClockPair && previousClockWindow?.reference === firstCycle &&
        (overlappingClockWindow || window.start === previousClockWindow.end &&
          previousClockWindow.pairedReference !== firstCycle &&
          clockSampleTime(sampleClocks[0], firstCycle, referenceScale) === window.start);
      const referenceOpening = mixedZeroClock && zeroClock[0] && window.requestedStart !== undefined
        ? max(window.start, window.candidateStart + offset) : window.start;
      const referenceFirst = referenceOpening + (retainedReference ? 0n : max(0n, referenceShift));
      const retainedOutside = retainedReference &&
        clockSampleTime(sampleClocks[0], firstCycle, referenceScale) > window.end;
      if (retainedOutside) firstCycle = previousClockWindow!.referenceFirst;
      if (nativeClockPair && skippedClockSample?.side === 0)
        firstCycle = Math.max(firstCycle, skippedClockSample.index + 1);
      while (firstCycle < referenceCount && clockSampleTime(sampleClocks[0], firstCycle, referenceScale) < referenceFirst)
        firstCycle++;
      if (nativeClockPair && skipOpeningClockSide === 0 && firstCycle < referenceCount &&
          clockSampleTime(sampleClocks[0], firstCycle, referenceScale) === window.start)
        firstCycle++;
      lastCycle = firstCycle - 1;
      while (lastCycle + 1 < referenceCount &&
        insideClockWindow(clockSampleTime(sampleClocks[0], lastCycle + 1, referenceScale),
          window.start, window.end, referenceShift))
        lastCycle++;
      if (sampleClocks === clocks) nextCycle = Math.max(firstCycle, lastCycle);
      candidateFirst = firstCycle;
      if (options.trigger) {
        const candidateCount = sampleClocks[1].ticks.length;
        const candidateShift = clockSampleOffset(1);
        const retainedCandidate = nativeClockPair ? previousClockWindow?.candidate : undefined;
        const retainedCandidateTime = retainedCandidate === undefined ? undefined :
          clockSampleTime(sampleClocks[1], retainedCandidate, candidateScale);
        const firstCandidateTime = window.candidateStart +
          (retainedCandidateTime === window.candidateStart ? 0n : max(0n, candidateShift));
        candidateFirst = 0;
        if (nativeClockPair && skippedClockSample?.side === 1)
          candidateFirst = skippedClockSample.index + 1;
        while (candidateFirst < candidateCount &&
          clockSampleTime(sampleClocks[1], candidateFirst, candidateScale) < firstCandidateTime)
          candidateFirst++;
        if (nativeClockPair && skipOpeningClockSide === 1 && candidateFirst < candidateCount &&
            clockSampleTime(sampleClocks[1], candidateFirst, candidateScale) === window.candidateStart)
          candidateFirst++;
        let candidateLast = candidateFirst - 1;
        while (candidateLast + 1 < candidateCount &&
          insideClockWindow(clockSampleTime(sampleClocks[1], candidateLast + 1, candidateScale),
            window.candidateStart, window.candidateStop, candidateShift))
          candidateLast++;
        if (candidatePastEnd && candidateFirst < candidateCount)
          candidateLast = candidateFirst;
        if (nativeFilteredPeriods && !sampleClocks[1].filteredCycles && candidateLast < candidateFirst &&
            candidateFirst < candidateCount && firstCycle <= lastCycle && window.start > max(0n, offset) &&
            options.timeWindows?.[window.index]?.endFs !== undefined) {
          // A selected clock edge can pair with the opening of the peer period
          // before its end is clipped to the selected window.
          candidateLast = candidateFirst;
        }
        if (retainedCandidateTime !== undefined && candidateShift > 0n && lastCycle >= firstCycle &&
            candidateFirst === retainedCandidate! + 1 && candidateLast < candidateFirst &&
            candidateFirst < candidateCount) {
          const pending = clockSampleTime(sampleClocks[1], candidateFirst, candidateScale);
          // A boundary may compare the next delayed sample before clipping its duration.
          if (pending - candidateShift === window.candidateStart)
            candidateLast = candidateFirst;
        }
        const pairedReference = previousClockWindow?.pairedReference;
        if (retainedOutside && pairedReference === lastCycle + 1 && retainedCandidate === candidateLast + 1 &&
            lastCycle >= firstCycle && candidateLast >= candidateFirst &&
            clockSampleTime(sampleClocks[0], pairedReference, referenceScale) ===
              clockSampleTime(sampleClocks[1], retainedCandidate, candidateScale) + offset) {
          // An overlapping range can close on the next retained pair.
          lastCycle++;
          candidateLast++;
        }
        if (retainedOutside && lastCycle < firstCycle && previousClockWindow!.candidate === candidateFirst)
          candidateLast = candidateFirst - 1;
        // nCompare seeds the first reference period before checking the selected end.
        // It requires an in-range candidate period and clips the reference duration to the end.
        if (nativePurePeriod && lastCycle < firstCycle && firstCycle < referenceCount &&
            candidateLast >= candidateFirst)
          lastCycle = firstCycle;
        referenceSamples = lastCycle - firstCycle + 1;
        candidateSamples = candidateLast - candidateFirst + 1;
        if (nativeClockPair && windowBounds.length > 1) {
          skippedClockSample = undefined;
          skipOpeningClockSide = undefined;
          if (!referenceSamples && !candidateSamples && !overlappingClockWindow) {
            // Initializing an empty range advances the clock whose next sample
            // occurs first. The peer retains its pending edge.
            const nextReference = sampleClocks[0].edgeTimes?.find(time => time >= window.start);
            const nextCandidate = sampleClocks[1].edgeTimes?.find(time => time >= window.candidateStart);
            if (nextReference !== undefined && nextCandidate !== undefined &&
                nextReference !== nextCandidate + offset) {
              const side = nextReference < nextCandidate + offset ? 0 : 1;
              const index = side === 0 ? firstCycle : candidateFirst;
              const edge = side === 0 ? nextReference : nextCandidate;
              const start = side === 0 ? window.start : window.candidateStart;
              const stop = side === 0 ? window.end : window.candidateStop;
              const shift = clockSampleOffset(side);
              const sample = edge + shift;
              if (sampleClocks[side].sampleTimes?.[index] === sample || (edge === start && shift < 0n))
                skippedClockSample = { side, index };
              // A raw edge inside an empty range can leave the other cursor
              // advanced when it lands on the next range's opening.
              if (edge <= stop && sample > stop) skipOpeningClockSide = side === 0 ? 1 : 0;
            }
          }
          if (!overlappingClockWindow || referenceSamples || candidateSamples) {
            previousClockWindow = {
              end: window.end,
              reference: referenceSamples ? lastCycle : undefined,
              candidate: candidateSamples && referenceSamples
                ? candidateFirst + Math.min(referenceSamples, candidateSamples) - 1 : undefined,
              pairedReference: candidateSamples && referenceSamples
                ? firstCycle + Math.min(referenceSamples, candidateSamples) - 1 : undefined,
              referenceFirst: firstCycle,
            };
          }
        }
        const alignedCandidateLast = firstCycle + candidateLast - candidateFirst;
        if ((mixedSampleTriggers || nativeClockPair || hasClockFilter || nativePeriodic) &&
            alignedCandidateLast !== lastCycle)
          exhaustedSampleSide = lastCycle < alignedCandidateLast ? 0 : 1;
        if (nativeClockPair && window.index === 0 && offset === 0n && !referenceSamples && !candidateSamples) {
          const referenceEdge = sampleClocks[0].edgeTimes?.find(time => time >= window.start);
          const candidateEdge = sampleClocks[1].edgeTimes?.find(time => time >= window.candidateStart);
          // A delayed edge at the opening is visible when the peer has no edge in the range.
          if (referenceShift > 0n && referenceEdge === window.start &&
              (candidateEdge === undefined || candidateEdge > window.candidateStop))
            exhaustedSampleSide = 1;
          if (candidateShift > 0n && candidateEdge === window.candidateStart &&
              (referenceEdge === undefined || referenceEdge > window.end))
            exhaustedSampleSide = 0;
        }
        lastCycle = Math.min(lastCycle, alignedCandidateLast);
        if (exhaustedSampleSide !== undefined) {
          const side = exhaustedSampleSide;
          const begin = side === 0 ? window.start : window.candidateStart;
          const end = side === 0 ? window.end : window.candidateStop;
          const filtered = sampleClocks[side].filteredCycles;
          exhaustedClockTime = filtered?.allClockTimes.findLast(time => time >= begin && time <= end);
          if (exhaustedClockTime === undefined && firstCycle > lastCycle && hasClockFilter)
            exhaustedClockTime = nativeFilteredPeriods && side === 0 ? max(begin, offset) : begin;
          if (mixedZeroClock && zeroClock[side] && firstCycle > lastCycle)
            exhaustedClockTime = begin;
          if (nativeClockPair && firstCycle > lastCycle &&
              (side === 0 ? offset <= 0n : offset >= 0n))
            exhaustedClockTime = begin;
        }
      }
    }
    if (nativeFilteredPeriods && sampleClocks && options.trigger?.candidate && "periodFs" in options.trigger.candidate) {
      const currentOpen = options.timeWindows?.[window.index]?.endFs === undefined;
      const previous = previousFilteredWindow;
      if (previous && previous.first <= previous.last && !currentOpen) {
        const previousReference = clockSampleTime(previous.clocks[0], previous.last, referenceScale);
        const previousCandidateIndex = previous.candidateFirst + previous.last - previous.first;
        const previousCandidate = clockSampleTime(previous.clocks[1], previousCandidateIndex, candidateScale);
        const overlaps = previous.open && window.start < previous.end;
        const candidateRule = options.trigger.candidate;
        const candidateOrigin = window.candidateStart + BigInt(candidateRule.delayFs ?? "0");
        const candidateWidth = BigInt(candidateRule.widthFs ?? "0");
        const retainedShortCandidate = overlaps && referenceEnd > candidateEnd && offset > 0n &&
          sampleClocks.every(clock => clock.filteredCycles) &&
          window.start <= previousReference && previousReference <= window.end;
        if (!sampleClocks[1].filteredCycles && offset > 0n && overlaps && lastCycle >= firstCycle &&
            candidateFirst < sampleClocks[1].ticks.length &&
            clockSampleTime(sampleClocks[1], candidateFirst, candidateScale) === candidateOrigin &&
            candidateOrigin < previousCandidate) {
          let preceding = previousCandidateIndex;
          while (preceding >= previous.candidateFirst &&
              clockSampleTime(previous.clocks[1], preceding, candidateScale) > candidateOrigin)
            preceding--;
          if (preceding >= previous.candidateFirst &&
              clockSampleTime(previous.clocks[1], preceding, candidateScale) + candidateWidth <= candidateOrigin &&
              candidateOrigin + candidateWidth <= clockSampleTime(previous.clocks[1], preceding + 1, candidateScale)) {
            // The retained period cursor has already moved past this gap.
            lastCycle = firstCycle - 1;
            exhaustedSampleSide = 1;
            exhaustedClockTime = candidateOrigin;
            candidateSamples = 0;
          }
        } else if (!sampleClocks[1].filteredCycles && window.start === previous.end && window.start === window.end &&
            lastCycle < firstCycle && previousCandidate <= window.candidateStart &&
            previousCandidate + candidateWidth > window.candidateStart) {
          exhaustedSampleSide = 0;
          exhaustedClockTime = window.start;
          candidateSamples = 1;
        } else if (overlaps && sampleClocks.every(clock => clock.filteredCycles) &&
            previousReference < window.start && referenceEnd > candidateEnd && offset <= 0n) {
          const advancedToOpening = offset < 0n && previousCandidate === window.candidateStart &&
            candidateFirst < sampleClocks[1].ticks.length &&
            clockSampleTime(sampleClocks[1], candidateFirst, candidateScale) === candidateOrigin;
          const referenceRule = options.trigger.reference;
          const simultaneousOpening = offset === 0n && candidateOrigin === previousCandidate &&
            "periodFs" in referenceRule && candidateOrigin === window.start + BigInt(referenceRule.delayFs ?? "0");
          const retained = (previousCandidate > window.candidateStart && !simultaneousOpening &&
            candidateOrigin <= window.candidateStop) || advancedToOpening;
          lastCycle = firstCycle - 1;
          exhaustedSampleSide = retained ? 0 : undefined;
          exhaustedClockTime = retained ? window.start : undefined;
          referenceSamples = 0;
          candidateSamples = retained ? 1 : 0;
        } else if (overlaps && exhaustedSampleSide === 1 && referenceEnd < candidateEnd &&
            previous.first === previous.last && sampleClocks.every(clock => clock.filteredCycles) &&
            previousReference < previousCandidate + offset &&
            previousReference <= window.end && previousCandidate >= window.candidateStart &&
            (previousReference < window.start ? previousCandidate <= window.candidateStop :
              previousCandidate >= candidateOrigin && previousCandidate < window.candidateStop)) {
          // The longer capture can retain its pending sample from the open range.
          // When the selected range starts after the peer sample, it is the
          // reference cursor that runs out of a corresponding sample.
          sampleClocks = previous.clocks;
          firstCycle = previous.last;
          const paired = previousReference >= window.start;
          lastCycle = paired ? firstCycle : firstCycle - 1;
          candidateFirst = previousCandidateIndex;
          exhaustedSampleSide = paired ? undefined : 0;
          exhaustedClockTime = paired ? undefined : window.start;
          referenceSamples = Number(paired);
          candidateSamples = 1;
        } else if (retainedShortCandidate && previous.first < previous.last && previousReference === previousCandidate &&
            clockSampleTime(previous.clocks[0], previous.first, referenceScale) < window.start) {
          // The terminal candidate sample witnesses exhaustion. Earlier
          // retained candidates can still pair with the terminal reference edge.
          const firstPending = previous.clocks[1].sampleTimes!.findIndex((time, index) =>
            index >= previous.candidateFirst && index < previousCandidateIndex && time > window.start);
          const reachesTerminal = candidateOrigin <= window.candidateStop;
          sampleClocks = previous.clocks;
          firstCycle = previous.last;
          lastCycle = reachesTerminal && firstPending >= 0 ? firstCycle : firstCycle - 1;
          candidateFirst = firstPending >= 0 ? firstPending : previousCandidateIndex;
          exhaustedSampleSide = reachesTerminal ? 0 : undefined;
          exhaustedClockTime = reachesTerminal ? previousReference : undefined;
          referenceSamples = lastCycle - firstCycle + 1;
          candidateSamples = referenceSamples + Number(reachesTerminal);
        } else if (retainedShortCandidate && previous.first === previous.last && previousReference !== previousCandidate &&
            candidateOrigin > window.candidateStart && previousCandidate >= window.candidateStart) {
          // When there is one shifted pair, the new period must open inside the selection.
          sampleClocks = previous.clocks;
          firstCycle = previous.last;
          lastCycle = candidateOrigin <= window.candidateStop ? firstCycle : firstCycle - 1;
          candidateFirst = previousCandidateIndex;
          exhaustedSampleSide = exhaustedClockTime = undefined;
          referenceSamples = candidateSamples = lastCycle - firstCycle + 1;
        } else if (overlaps && sampleClocks.every(clock => clock.filteredCycles) &&
            offset > 0n && previousReference === previousCandidate &&
            window.start < previousReference && window.end >= previousReference &&
            window.candidateStop <= previousCandidate) {
          const referenceFilter = sampleClocks[0].filteredCycles!;
          const referenceTime = sampleClocks[0].sampleTimes?.indexOf(previousReference) ?? -1;
          if (referenceEnd < candidateEnd && referenceTime >= 0 && referenceFilter.widths[referenceTime] === 0n) {
            lastCycle = firstCycle - 1;
            exhaustedSampleSide = 1;
            exhaustedClockTime = previousCandidate;
            candidateSamples = 0;
          } else {
            sampleClocks = previous.clocks;
            firstCycle = previous.last;
            while (firstCycle > previous.first &&
                clockSampleTime(previous.clocks[0], firstCycle - 1, referenceScale) >= window.start &&
                clockSampleTime(previous.clocks[1], previous.candidateFirst + firstCycle - 1 - previous.first,
                  candidateScale) > window.candidateStart) firstCycle--;
            lastCycle = previous.last;
            candidateFirst = previous.candidateFirst + firstCycle - previous.first;
            exhaustedSampleSide = exhaustedClockTime = undefined;
            referenceSamples = candidateSamples = lastCycle - firstCycle + 1;
          }
        } else if (overlaps && sampleClocks.every(clock => clock.filteredCycles) &&
            offset > 0n && previousReference === window.start && previousCandidate >= window.candidateStop) {
          lastCycle = firstCycle - 1;
          exhaustedSampleSide = exhaustedClockTime = undefined;
          referenceSamples = candidateSamples = 0;
        }
      }
      if (currentOpen || !previous?.open)
        previousFilteredWindow = { end: window.end, open: currentOpen, clocks: sampleClocks,
          first: firstCycle, last: lastCycle, candidateFirst };
    }
    return { ...window, sampleClocks, firstCycle, lastCycle, candidateFirst, referenceSamples, candidateSamples, candidatePastEnd,
      exhaustedSampleSide, exhaustedClockTime };
  });
  const window = windows[0];
  const mixedZeroClockSample = mixedZeroClock && windows.length === 1 && window.sampleClocks &&
    window.firstCycle <= window.lastCycle && mapping.pairs.length > 0 ? {
      reference: clockSampleTime(window.sampleClocks[0], window.firstCycle, referenceScale),
      candidate: clockSampleTime(window.sampleClocks[1], window.candidateFirst, candidateScale),
      start: window.start,
      end: window.end,
      sampleCount: window.lastCycle - window.firstCycle + 1,
      clockSide: zeroClock[0] ? "reference" : "candidate",
      insideRecording: window.start > referenceStart,
      reopenedAtLastSample: zeroClock[0] && window.firstCycle === window.lastCycle && window.firstCycle > 0,
    } : undefined;
  const mixedZeroClockOpening: MixedZeroClockOpening = yield mixedZeroClockSample;
  const enables = await Promise.all(windows.map(async ({ start, end }) => {
    if (!options.condition) return undefined;
    const histories = await Promise.all(([options.condition.reference, options.condition.candidate] as const)
      .map(async (rule, side) => {
        const owner = rule.source === "reference" ? 0 : rule.source === "candidate" ? 1 : side;
        const source = owner ? candidate : reference;
        const scale = owner ? candidateScale : referenceScale;
        const targetScale = scales[side];
        const crossGate = mixedPrecisionGate && mixedPrecisionGate.conditionSide === side && owner !== side;
        const quantized = crossGate && scale < targetScale;
        const shiftScale = max(targetScale, candidateScale);
        const projection = crossGate
          ? offsets[side] + (offsets[owner] - offsets[side]) / shiftScale * shiftScale
          : offsets[owner];
        const delay = projection + BigInt(rule.delayFs ?? "0");
        const project = (time: bigint) => quantized ? projection + floorToTick(time - projection, targetScale) : time;
        const compiled = compileComparisonCondition(rule.expression, BigInt(rule.timeUnitFs ?? scale));
        if (!compiled) throw Error("Unsupported waveform comparison condition for the selected time unit.");
        // Verdi rounds signed condition offsets down to a tick of the selected waveform.
        const delays = compiled.operands.map(({ delay: operandDelay }) => delay + floorToTick(operandDelay, scale));
        const sourceStart = BigInt(source.meta.start) * scale;
        const sourceEnd = BigInt(source.meta.end) * scale;
        const recordedStart = delays.length
          ? project(delays.reduce((begin, delay) => max(begin, sourceStart + delay), sourceStart + delays[0]))
          : start;
        const first = max(start, recordedStart);
        const last = delays.reduce((end, delay) => min(end, project(sourceEnd + delay)), end);
        const history = async function* (from: bigint, through: bigint, ordered = false) {
          if (from > through) return;
          // Include the entire source bucket so an event inside the target tick
          // at the selection end is visible at that tick.
          const end = quantized ? project(through) + targetScale - scale : through;
          for await (const row of conditionEvents(rule, source, scale, compiled, delays,
            project(from), end, operation, ordered)) {
            yield quantized ? { ...row, time: max(from, project(row.time)) } : row;
          }
        };
        const rows: ConditionChange[] = [];
        let count = 0;
        let lastEnable = first;
        for await (const row of history(first, last, orderedStrobes)) {
          if (rows.length === 100000) throw Error("Comparison condition history exceeds 100000 changes.");
          rows.push(row);
          if (row.active) {
            count++;
            lastEnable = row.time;
          }
        }
        if (last < end && rows.at(-1)?.active) rows.push({ time: last, active: false });
        const enableAt = async (time: bigint) => {
          const through = delays.reduce((limit, delay) => min(limit, project(sourceEnd + delay)), time);
          if (through < time) return undefined;
          let opening: bigint | false = false;
          for await (const edge of history(end, through)) {
            opening = edge.active ? edge.time : false;
          }
          return opening;
        };
        const conditionAfterSelection = async (): Promise<FutureCondition> => {
          const through = delays.length
            ? project(delays.reduce((limit, delay) => min(limit, sourceEnd + delay), sourceEnd + delays[0]))
            : end;
          let closes: bigint | undefined;
          if (through <= end) return {};
          for await (const edge of history(end, through)) {
            if (!edge.active) closes = edge.time;
            else if (closes !== undefined) return { closes, opens: edge.time };
          }
          return { closes };
        };
        const openingBeforeSelection = async () => {
          // The initial state is seeded at the query boundary. Expand the query
          // until the transition that opened this interval is inside the history.
          for (let distance = max(end - start, quantized ? targetScale : scale); ; distance *= 2n) {
            const from = max(recordedStart, start - distance);
            let opening = from;
            let changes = 0;
            for await (const edge of history(from, start)) {
              if (++changes > 100000) throw Error("Comparison condition history exceeds 100000 changes.");
              if (edge.active) opening = edge.time;
            }
            if (opening !== from || from === recordedStart) return opening;
          }
        };
        return { rows, first, last, count, lastEnable, enableAt, openingBeforeSelection, conditionAfterSelection, recordedStart };
      }));
    const [golden, secondary] = histories;
    let exhausted: Omit<ConditionExhaustion, "pair" | "window"> | undefined;
    // nCompare 533 uses the last enable transition on the side with fewer trigger intervals.
    if (golden.count !== secondary.count && golden.first <= golden.last && secondary.first <= secondary.last) {
      const isReference = golden.count < secondary.count;
      const { lastEnable } = isReference ? golden : secondary;
      const sideOffset = isReference ? 0n : offset;
      exhausted = {
        side: isReference ? "reference" : "candidate",
        startFs: String(lastEnable - sideOffset),
        endFs: String(end - sideOffset),
        startTick: String((lastEnable - sideOffset) / (isReference ? referenceScale : candidateScale)),
      };
    }
    const synchronized = golden.rows.length === secondary.rows.length &&
      golden.rows.every((row, index) =>
        row.time === secondary.rows[index].time && row.active === secondary.rows[index].active);
    const coversWindow = histories.every(({ first, last }) => first === start && last === end);
    const independentWindows = (ordered || !options.trigger && nativePairLimit !== undefined) &&
      !synchronized && coversWindow
      ? histories.map(({ rows }) => conditionWindows(rows, end)) : undefined;
    const overlaps = independentWindows && intersectWindows(independentWindows[0], independentWindows[1]);
    const plainNativeWindows = !options.trigger && nativePairLimit !== undefined && coversWindow
      ? histories.map(({ rows }) => conditionWindows(rows, end)) : undefined;
    const pairedConditionWindows = plainNativeWindows && (() => {
      const [left, right] = plainNativeWindows;
      const count = Math.min(left.length, right.length);
      if (count < 2) return;
      const lastPairedClose = max(left[count - 1].end, right[count - 1].end);
      if ([left[count], right[count]].some(window => window && window.start < lastPairedClose)) return;
      return left.slice(0, count).map((window, index) => {
        const peer = right[index];
        const start = max(window.start, peer.start);
        const overlapEnd = min(window.end, peer.end);
        const end = index === count - 1 && exhausted && start < overlapEnd
          ? (exhausted.side === "reference" ? window : peer).end : overlapEnd;
        const nextLeft = left[index + 1];
        const nextRight = right[index + 1];
        let nextDisjointClose: bigint | undefined;
        if (start > end && index + 1 < count &&
            max(nextLeft.start, nextRight.start) > min(nextLeft.end, nextRight.end)) {
          // A mismatch can consume the following disjoint pair and end at the earlier side's next close.
          const [later, nextEarlier] = window.start < peer.start ? [peer, nextLeft] : [window, nextRight];
          if (later.end <= nextEarlier.start) nextDisjointClose = nextEarlier.end;
        }
        return { start, end, overlapEnd, nextDisjointClose };
      });
    })();
    let disjointSamples: ConditionSample[] | undefined;
    if (independentWindows && overlaps?.length === 0) {
      const [left, right] = independentWindows;
      if (left.length === 1 && right.length === 1)
        disjointSamples = [{ start: max(left[0].start, right[0].start), end: min(left[0].end, right[0].end) }];
      else if (left.length === 1 && right.some(window => window.end < left[0].start) &&
          right.some(window => window.start > left[0].end))
        disjointSamples = [left[0]];
      else if (right.length === 1 && left.some(window => window.end < right[0].start) &&
          left.some(window => window.start > right[0].end))
        disjointSamples = [right[0]];
      else if (left.length >= 2 && right.length >= 2) {
        const count = Math.min(left.length, right.length);
        const samples: ConditionSample[] = [];
        for (let index = 0; index < count; index++) {
          const [earlier, later, nextEarlier] = left[index].start < right[index].start
            ? [left[index], right[index], left[index + 1]]
            : [right[index], left[index], right[index + 1]];
          if (nextEarlier && later.end > nextEarlier.start) break;
          const consumesNext = earlier.end < later.start && index + 1 < count;
          samples.push({
            start: later.start,
            end: consumesNext ? nextEarlier.end : earlier.end,
            consumesNext,
          });
        }
        if (samples.length === count) disjointSamples = samples;
      }
    }
    const earlierOpeningSides = new Map<bigint, 0 | 1>();
    if (independentWindows && overlaps) {
      const openings = independentWindows.map(windows => new Set(windows.map(window => window.start)));
      for (const { start } of overlaps) {
        const referenceOpens = openings[0].has(start);
        if (referenceOpens !== openings[1].has(start)) earlierOpeningSides.set(start, referenceOpens ? 1 : 0);
      }
    }
    // When the shorter condition starts in the final enable of its peer,
    // nCompare keeps the first ordered change at the common opening and reports 533.
    const terminalOpeningSample: ConditionSample | undefined = ordered && independentWindows && exhausted && overlaps?.length === 1 &&
      independentWindows.some(windows => windows.length === 1) &&
      independentWindows.every(windows => windows.at(-1)!.end === overlaps[0].end &&
        windows.at(-1)!.start <= overlaps[0].start && windows.slice(0, -1).every(window => window.end <= overlaps[0].start))
      ? overlaps[0] : undefined;
    return {
      traces: histories.map(history => history.rows),
      enableAt: histories.map(history => history.enableAt),
      openingBeforeSelection: histories.map(history => history.openingBeforeSelection),
      conditionAfterSelection: histories.map(history => history.conditionAfterSelection),
      recordedStarts: histories.map(history => history.recordedStart),
      coversWindow,
      synchronized,
      independentOverlaps: overlaps?.length && (ordered || overlaps.length > 1 || exhausted) ? overlaps : undefined,
      conditionSamples: terminalOpeningSample ? [terminalOpeningSample] : disjointSamples,
      emptyCondition: independentWindows?.some(windows => windows.length === 0) && exhausted,
      earlierOpeningSides,
      pairedConditionWindows,
      exhausted,
    };
  }));
  const zeroPeriodStrobes = sharedZeroPeriod && await Promise.all(windows.map(async (window, position) => {
    const { zeroSide, conditionSide } = sharedZeroPeriod;
    const periodicSide = zeroSide === 0 ? 1 : 0;
    const periodic = periodicSide === 0 ? options.trigger!.reference : options.trigger!.candidate;
    const { start, end } = window;
    const enable = enables[position]!;
    const gatesFor = (side: 0 | 1) => {
      const trace = enable.traces[side];
      const gates = conditionWindows(trace, end);
      const last = trace.at(-1);
      if (last?.active && last.time === end) gates.push({ start: end, end });
      return gates;
    };
    const gates = gatesFor(conditionSide);
    const final = enable.traces[conditionSide].at(-1);
    // A delayed operand can move the initial trigger phase before pairing begins.
    const phase = max(start, enable.recordedStarts[conditionSide] - offsets[conditionSide]);
    if ("clock" in periodic || gateOnZeroSide) {
      let times: bigint[];
      let width: bigint;
      if ("clock" in periodic) {
        const history = orderedStrobes ? "native-ordered" : "native-last";
        const samples = await triggerSamples(periodic, periodicSide, [reference, candidate], scales, offset, operation,
          history, mixedPrecisionGate ? window : undefined);
        if (samples.truncated) throw Error("Combined trigger window exceeds 100000 strobes.");
        times = samples.sampleTimes!.map(time => time + offsets[periodicSide]).filter(time => time >= start && time <= end);
        width = BigInt(periodic.holdFs ?? "0");
      } else {
        const origin = phase + BigInt(periodic.delayFs ?? "0");
        const schedule = periodicSampleTimes(BigInt(periodic.periodFs), origin, start, end, operation);
        if (schedule.truncated) throw Error("Combined trigger window exceeds 100000 strobes.");
        ({ times } = schedule);
        width = BigInt(periodic.widthFs ?? "0");
      }
      // Each side has its own sequence of windows. Pair by occurrence, even
      // when a gate opening and a strobe do not overlap in time.
      const continuous = gates.length === 1 && gates[0].start === phase && gates[0].end === end && final?.active;
      const opening = continuous ? await enable.openingBeforeSelection[zeroSide]() : phase;
      const localBoundary = (time: bigint, side: 0 | 1) => mixedPrecisionGate
        ? floorToTick(time - offsets[side], scales[side]) + offsets[side] : time;
      const points = gates.slice(0, times.length).map((gate, index) => {
        const time = times[index];
        const gated = { time: gate.start, read: gate.start, end: max(gate.start, localBoundary(gate.end, zeroSide)) };
        const strobe = { time, read: time, end: min(localBoundary(end, periodicSide), time + width) };
        return zeroSide === 0 ? [gated, strobe] as const : [strobe, gated] as const;
      });
      const exhausted = gates.length < times.length
        ? strobeExhaustion(zeroSide, gates.at(-1)?.start ?? localBoundary(phase, zeroSide), end)
        : gates.length > times.length
          ? strobeExhaustion(periodicSide, times.at(-1) ?? localBoundary(phase, periodicSide), end) : undefined;
      return { points, phase, exhausted, pairedGate: true,
        earlierGateOpening: continuous && opening < phase ? opening : undefined };
    }
    const period = BigInt(periodic.periodFs);
    const delay = BigInt(periodic.delayFs ?? "0");
    const width = BigInt(periodic.widthFs ?? "0");
    const origin = phase + delay;
    const gateOnPeriodicSide = periodicGate && width > 0n && !independentZero && options.condition?.declaredOn !== undefined;
    if (width > 0n && !gateOnPeriodicSide && !gateOnZeroSide && start === phase && origin < end) {
      const staysEnabled = ([0, 1] as const).every(side => {
        const [gate] = gatesFor(side);
        return gate?.start === start && gate.end === end;
      });
      if (staysEnabled) {
        const aperture = { start: origin, end: min(end, origin + width) };
        const exhausted = origin + period <= end ? strobeExhaustion(zeroSide, phase, end) : undefined;
        const exhaustedOpening = exhausted ? strobeExhaustion(
          zeroSide, await enable.openingBeforeSelection[zeroSide](), end,
        ) : undefined;
        const mark = { time: origin, read: origin, end: phase };
        return { points: delay > 0n ? [[mark, mark] as const] : [], phase,
          firstAperture: aperture, firstApertureHold: end, exhausted, exhaustedOpening };
      }
    }
    if (independentZero && !bothZero || width > 0n) {
      const zeroWindows = gatesFor(zeroSide);
      const schedule = periodicSampleTimes(period, origin, start, end, operation);
      if (schedule.truncated) throw Error("Combined trigger window exceeds 100000 strobes.");
      let gateIndex = 0;
      const enabled: { time: bigint; close: bigint; cycle: bigint; gate: TimeWindow }[] = [];
      for (const time of schedule.times) {
        while (gates[gateIndex] && gates[gateIndex].end < time) gateIndex++;
        const limit = min(end, time + width);
        for (let index = gateIndex; index < gates.length && gates[index].start <= limit; index++) {
          const gate = gates[index];
          enabled.push({ time: max(time, gate.start), close: min(limit, gate.end), cycle: time, gate });
        }
      }
      if (gateOnPeriodicSide) {
        const [first, next] = enabled;
        // The zero-period side holds its selection-start value. The other
        // side reports the gate opening with the duration of the intersection.
        if (!first) return { points: [], phase, exhausted: strobeExhaustion(periodicSide, phase, end) };
        const held = { time: phase, read: phase, end };
        const strobe = { time: first.gate.start, read: first.time, end: first.gate.start + first.close - first.time };
        const point = zeroSide === 0 ? [held, strobe] as const : [strobe, held] as const;
        const exhausted = next ? strobeExhaustion(zeroSide, phase, end) : undefined;
        const periodicSample = { start: first.time, end: first.close };
        return { points: [point], phase, exhausted, periodicSample };
      }
      if (!independentZero) {
        const [first, next] = enabled;
        if (!first) return { points: [], phase, exhausted: strobeExhaustion(periodicSide, phase, end) };
        // The first signal pair reads inside the first intersection. Later
        // pairs retain its opening and can observe a same-tick change when
        // the condition opens again.
        const firstAperture = { start: first.time, end: first.close };
        const mark = { time: first.time, read: first.time, end: phase };
        const followingAperture = next && next.time > first.close ? { start: next.time, end: next.close } : undefined;
        const orderedReopen = orderedStrobes ? followingAperture?.start : undefined;
        const nextCycle = followingAperture && next.cycle !== first.cycle;
        return { points: [[mark, mark] as const], phase, firstAperture, followingAperture, orderedReopen,
          firstApertureHold: followingAperture ? end : undefined, nextCycle };
      }
      if (!enabled.length || !zeroWindows.length) {
        const side = enabled.length ? zeroSide : periodicSide;
        const opening = side === periodicSide ? gates.at(-1)?.start : zeroWindows.at(-1)?.start;
        return { points: [], phase, exhausted: strobeExhaustion(side, opening ?? start, end) };
      }
      // An enable already active at the selection boundary can leave an
      // opening before the first gated cycle. Keep the next cycle if an
      // independent zero-period interval reopens inside the same selection.
      const first = enabled[0];
      const advance = enabled.length > 1 && first.gate.start === phase && zeroWindows.length > 1 &&
        first.time >= zeroWindows[0].start && first.time <= zeroWindows[0].end;
      const sample = advance ? enabled.at(-1)! : first;
      const zeroOpening = advance ? zeroWindows.at(-1)! : zeroWindows[0];
      const time = max(sample.time, zeroOpening.start);
      const touchesCycleClose = width > 0n && time === sample.close && time > sample.time;
      const laterZero = zeroWindows.find(gate => gate !== zeroOpening && gate.start >= time);
      const terminalCycleOpening = width > 0n && sample.time === end && sample.gate.start === end &&
        zeroOpening.end < time && zeroWindows.length > 1;
      const zeroReopensAtEnd = !advance && zeroWindows.at(-1)?.start === end &&
        zeroOpening.start === phase && first.gate.start > phase;
      const hasPendingWindow = terminalCycleOpening || laterZero !== undefined && (enabled.length === 1 || zeroReopensAtEnd);
      const commonOpening = first.gate.start === phase && zeroOpening.start === phase;
      const afterInitialGate = commonOpening && laterZero?.start === end && sample.time === zeroOpening.end;
      const resumesOnOpening = advance && first.time === zeroWindows[0].start && sample.time === zeroOpening.start;
      const closeLimit = min(gates.at(-1)!.end, zeroWindows.at(-1)!.end);
      const closingSample = enabled[1]?.time;
      const closingSampleEnd = enabled[1]?.close;
      const lastSample = enabled.at(-1)!;
      const terminalCycle = width > 0n && lastSample.time === end && lastSample.gate.start === end && lastSample !== sample;
      const zeroReopensAfterCycle = zeroSide === 1 && terminalCycle && laterZero && closingSampleEnd !== undefined &&
        first.gate.start > phase && closingSampleEnd <= laterZero.start;
      const pendingZero = laterZero && first.gate.start === phase && first.time === first.gate.end &&
        first.time < zeroOpening.start && (enabled.length > 2 ||
          width > 0n && lastSample.gate.end < laterZero.end && lastSample.close === lastSample.gate.end);
      const zeroClosesOnCycle = zeroSide === 1 && zeroWindows.length === 1 && enabled.length > 1 &&
        first.time < zeroOpening.start && lastSample.gate.start === zeroOpening.end && lastSample.time === zeroOpening.end;
      let close = closeLimit;
      if (pendingZero && width === 0n && closingSample !== undefined)
        close = min(close, closingSample);
      else if (resumesOnOpening || hasPendingWindow && (commonOpening || gates.length === 1 && first.gate.start > phase))
        close = min(close, resumesOnOpening ? sample.time : sample.close);
      else if (!hasPendingWindow && !advance && closingSample !== undefined && closingSample > time && laterZero?.start === closingSample)
        close = min(close, closingSampleEnd!);
      else if (hasPendingWindow && time === sample.time && time === sample.gate.start && time === laterZero?.start)
        close = min(close, sample.time);
      else if (hasPendingWindow && zeroOpening.start === phase && zeroOpening.end < sample.time)
        close = min(close, zeroWindows.find(gate => gate.start <= time && gate.end >= time)?.end ?? close);
      else if (!hasPendingWindow && sample.time < zeroOpening.start)
        close = min(close, closingSample !== undefined && closingSample >= time ? closingSampleEnd! : sample.time);
      else if (!hasPendingWindow && first.time < time && closingSample !== undefined && closingSample >= time)
        close = min(close, closingSampleEnd!);
      const nextPeriodicGate = gates.find(gate => gate.start > sample.time);
      const zeroExhaustedAt = zeroClosesOnCycle ? zeroOpening.start
        : pendingZero || zeroReopensAfterCycle ? laterZero?.start : undefined;
      const exhausted = zeroExhaustedAt !== undefined ? strobeExhaustion(zeroSide, zeroExhaustedAt, end) :
        zeroReopensAtEnd && enabled.length > 1 ? strobeExhaustion(periodicSide, gates.at(-1)!.start, end) :
          hasPendingWindow ? strobeExhaustion(periodicSide, first.gate.start, end) :
          resumesOnOpening && nextPeriodicGate ? strobeExhaustion(periodicSide, sample.gate.start, end) : undefined;
      const originalOpening = hasPendingWindow && commonOpening
        ? await enable.openingBeforeSelection[periodicSide]() : gates.at(-1)!.start;
      const exhaustedOpening = resumesOnOpening ? strobeExhaustion(zeroSide, zeroOpening.start, end)
        : hasPendingWindow ? strobeExhaustion(periodicSide, originalOpening, end) : undefined;
      const mark = { time, read: time, end: close };
      const expiresAtSample = !hasPendingWindow && !resumesOnOpening &&
        (time === close && time === end && time === sample.time ||
          zeroOpening.start < zeroOpening.end && (time === sample.time && time === zeroOpening.start ||
            time === close && time === zeroOpening.end));
      const pendingAfterSelectionOpening = !advance && zeroOpening.start === phase &&
        time <= zeroOpening.end && (!hasPendingWindow || first.gate.start > phase);
      const reopenAfterSelectionOpening = !hasPendingWindow && pendingAfterSelectionOpening &&
        laterZero && first.time > first.gate.start && lastSample.time > time && laterZero.start < lastSample.time
        ? lastSample.time : undefined;
      const followingSample = terminalCycle && !zeroReopensAfterCycle ? lastSample.time : reopenAfterSelectionOpening;
      // Advancing both independent triggers can expose an ordered change
      // even when the stable comparison retains only the opening sample.
      const orderedReopen = orderedStrobes && !advance && enabled[1] && zeroWindows[1]
        ? max(enabled[1].time, zeroWindows[1].start) : undefined;
      const orderedReopenAtClose = orderedReopen !== undefined && enabled[1].close === orderedReopen;
      return { points: [[mark, mark] as const], phase, exhausted, exhaustedOpening,
        allPairsExhausted: hasPendingWindow || resumesOnOpening || zeroExhaustedAt !== undefined,
        closesOnJoin: expiresAtSample || pendingAfterSelectionOpening || afterInitialGate || touchesCycleClose,
        followingSample, sharesSelectionOpening: reopenAfterSelectionOpening !== undefined, orderedReopen, orderedReopenAtClose };
    }
    if (independentZero) {
      const left = gatesFor(0);
      const right = gates;
      if (!left.length || !right.length)
        return { points: [], phase, exhausted: strobeExhaustion(left.length ? 1 : 0, start, end) };
      const time = max(left[0].start, right[0].start);
      let orderedReopen: bigint | undefined;
      if (orderedStrobes) {
        const peerBoundaries = new Set(right.flatMap(gate => [gate.start, gate.end]));
        orderedReopen = left.flatMap(gate => [gate.start, gate.end]).find(at => at > time && peerBoundaries.has(at));
      }
      const fewer = left.length < right.length ? 0 : 1;
      const [shorter, longer] = fewer === 0 ? [left, right] : [right, left];
      const last = shorter.at(-1)!;
      const previous = longer.at(-2);
      const longerLast = longer.at(-1)!;
      if (shorter.length < longer.length && previous) {
        if (longerLast.start === end &&
            (last.start === previous.end || shorter.length > 1 && last.start === end && previous.end < end)) {
          const exhausted = strobeExhaustion(fewer, last.start, end);
          const mark = { time, read: time, end: previous.end };
          return { points: [[mark, mark] as const], phase, exhausted, allPairsExhausted: true,
            closesOnJoin: last.start === time && longer.length === 2, orderedReopen };
        }
        if (longer.length > 2 && last.start === longerLast.start && previous.end < last.start) {
          const mark = { time, read: time, end: previous.end };
          return { points: [[mark, mark] as const], phase, exhausted: strobeExhaustion(fewer, last.start, end),
            allPairsExhausted: true, orderedReopen };
        }
        if (left[0].start === right[0].start && last.end === end &&
            longerLast.start === end &&
            enable.traces[fewer].some(edge => !edge.active && edge.time === end)) {
          // The trailing enable cannot be paired after the common opening.
          // The first pair retains the original opening of the shorter side.
          const exhausted = strobeExhaustion(fewer, time, end);
          const exhaustedOpening = strobeExhaustion(fewer, await enable.openingBeforeSelection[fewer](), end);
          const mark = { time, read: time, end };
          return { points: [[mark, mark] as const], phase, exhausted, exhaustedOpening,
            allPairsExhausted: true, skipRetainedValue: true };
        }
      }
      const close = min(left.at(-1)!.end, right.at(-1)!.end);
      const mark = { time, read: time, end: close };
      const nextLeft = left.find(gate => gate.start > time);
      const nextRight = right.find(gate => gate.start > time);
      const followingOpening = nextLeft && nextRight ? min(close, max(nextLeft.start, nextRight.start)) : undefined;
      const closesOnJoin = close === time && enable.traces.some(trace =>
        trace.some(edge => !edge.active && edge.time === time));
      // A later opening may consume an earlier interval without comparing it.
      const consumed = left.some(gate => gate.end < time) || right.some(gate => gate.end < time);
      const shorterCloses = last.end === end && longerLast.end === end &&
        enable.traces[fewer].some(edge => !edge.active && edge.time === end);
      const peerReopens = longerLast.start === end && previous?.end === last.end && last.end < end;
      const allPairsExhausted = shorter.length < longer.length && (consumed || shorterCloses || peerReopens);
      const exhaustedAt = peerReopens || shorterCloses ? last.start : time;
      const exhausted = allPairsExhausted ? strobeExhaustion(fewer, exhaustedAt, end) : undefined;
      const closesAtEnd = close === time && time === end;
      const sharesSelectionOpening = time === phase && left[0].start === right[0].start;
      const followingSample = nextLeft && nextRight && nextLeft.start === end &&
        (nextRight.end < end || sharesSelectionOpening && nextRight.start === end) ? end : undefined;
      return { points: [[mark, mark] as const], phase, exhausted, allPairsExhausted, followingOpening,
        closesOnJoin: !allPairsExhausted && (closesOnJoin || closesAtEnd), followingSample, sharesSelectionOpening, orderedReopen };
    }
    if (bothZero) {
      const [first, next] = gates;
      if (!first)
        return { points: [], phase, exhausted: strobeExhaustion(conditionSide, phase, end) };
      if (options.condition!.declaredOnBoth) {
        // Two declared triggers bind both samples to the shared gate. A
        // condition declared once keeps the other side's inherited sample.
        const opening = first.start === phase ? next : first;
        const mark = opening && { time: opening.start, read: opening.start, end: phase };
        const orderedReopen = orderedStrobes && opening === first ? next?.start : undefined;
        return { points: mark ? [[mark, mark] as const] : [], phase,
          firstAperture: first, followingAperture: next, firstApertureHold: next ? end : undefined, orderedReopen };
      }
      const held = { time: phase, read: phase, end };
      const gated = { time: first.start, read: first.start, end: first.end };
      const point = zeroSide === 0 ? [held, gated] as const : [gated, held] as const;
      return { points: [point], phase, exhausted: next ? strobeExhaustion(zeroSide, phase, end) : undefined,
        allPairsExhausted: explicitInheritedZero && zeroSide === 1,
        inheritedAperture: explicitInheritedZero && zeroSide === 0 ? first : undefined };
    }
    if (orderedDeclaredPoints) {
      // Both declarations bind the periodic point to the shared condition.
      // Count closing edges as part of the aperture when selecting the point.
      const schedule = periodicSampleTimes(period, origin, start, end, operation);
      if (schedule.truncated) throw Error("Combined trigger window exceeds 100000 strobes.");
      const [first] = gates;
      const last = gates.at(-1);
      const initialOverlap = first?.start === phase && schedule.times[0] === phase;
      let overlap: { time: bigint; gate: TimeWindow } | undefined;
      let gateIndex = 0;
      for (const time of schedule.times) {
        while (gates[gateIndex] && gates[gateIndex].end < time) gateIndex++;
        const gate = gates[gateIndex];
        if (gate && gate.start <= time) {
          overlap = { time, gate };
          break;
        }
      }
      const time = !initialOverlap && overlap && overlap.time <= min(referenceEnd, candidateEnd + offset)
        ? overlap.time : undefined;
      const mark = time === undefined ? undefined : { time, read: time, end: phase };
      const exhausted = time === undefined || overlap?.gate !== first
        ? strobeExhaustion(periodicSide, last?.start ?? phase, end) : undefined;
      // At an initial common opening, the first pair advances through the
      // condition history. Later pairs retain the selection's opening.
      return { points: mark ? [[mark, mark] as const] : [], phase, exhausted,
        allPairsExhausted: true, closesOnJoin: Boolean(mark && !exhausted),
        firstDeclaredPointEnd: mark && exhausted && overlap
          ? overlap.gate === last ? mark.time : overlap.gate.end : undefined,
        exhaustedOpening: initialOverlap ? exhausted : undefined,
        retainedPointExhaustion: initialOverlap ? strobeExhaustion(periodicSide, phase, end) : undefined };
    }
    const schedule = periodicSampleTimes(period, origin, start, periodicGate ? end : max(end, origin), operation);
    if (schedule.truncated) throw Error("Combined trigger window exceeds 100000 strobes.");
    if (periodicGate) {
      // The active interval contributes its opening, including when the
      // cycle landed on the closing edge, rather than the planned tick.
      let gateIndex = 0;
      const enabled: { time: bigint; read: bigint; end: bigint }[] = [];
      for (const time of schedule.times) {
        while (gates[gateIndex] && gates[gateIndex].end < time) gateIndex++;
        const gate = gates[gateIndex];
        if (gate && gate.start <= time) enabled.push({ time: gate.start, read: time, end: gate.start });
        if (enabled.length > 1) break;
      }
      const [first, next] = enabled;
      if (first === undefined) {
        return { points: [], phase, exhausted: strobeExhaustion(periodicSide, gates.at(-1)?.start ?? phase, end) };
      }
      const held = { time: phase, read: phase, end };
      const point = zeroSide === 0 ? [held, first] as const : [first, held] as const;
      return { points: [point], phase, exhausted: next === undefined ? undefined : strobeExhaustion(zeroSide, phase, end) };
    }
    const periodicEnd = (periodicSide === 0 ? referenceEnd : candidateEnd) + offsets[periodicSide];
    const samples = schedule.times.map(time => ({ time, read: min(time, periodicEnd), end: min(time, end) }));
    const count = Math.min(gates.length, samples.length);
    const points = gates.slice(0, count).map((gate, index) => {
      const gated = { time: gate.start, read: gate.start, end: gate.end };
      return zeroSide === 0 ? [gated, samples[index]] as const : [samples[index], gated] as const;
    });
    const lastGate = gates.at(-1);
    const pendingSample = samples[count]?.time;
    // A gate that opens after the first periodic point can still advance
    // later signal pairs while retaining the selection's display boundary.
    const lateOrderedOpening = orderedSharedPoint && count > 0 &&
      samples[0].time < gates[0].start && samples[1] !== undefined &&
      gates.some(gate => gate.start >= samples[1].time);
    const directOrderedCondition = orderedSharedPoint &&
      options.condition!.reference.source === options.condition!.declaredOn;
    const inheritedCondition = orderedSharedPoint && !directOrderedCondition;
    const requestedEnd = options.endFs ?? options.timeWindows?.[window.index]?.endFs;
    const reportEnd = requestedEnd === undefined ? end : BigInt(requestedEnd);
    // The reference cycle can still exhaust an already closed candidate
    // condition after the candidate recording stops.
    const nativeCandidateTail = directOrderedCondition && zeroSide === 1 && offset === 0n &&
      lastGate && lastGate.end < candidateEnd && candidateEnd === end &&
      reportEnd > end && reportEnd <= referenceEnd && origin + BigInt(count) * period <= reportEnd;
    const unbrokenGate = gates.length === 1 && lastGate!.start === start && lastGate!.end === end && final?.active;
    const referencePoint = orderedSharedPoint && zeroSide === 0;
    const secondSample = samples[1]?.time;
    const secondGate = gates[1];
    // A retained opening keeps the original display boundary. The condition
    // can still advance to a later opening, or to the interval ending at a
    // shifted candidate cycle.
    const advanceRetainedOpening = referencePoint && samples[0]?.time === phase && gates[0]?.start === phase &&
      secondSample !== undefined && secondGate !== undefined &&
      (directOrderedCondition ? secondGate.start > secondSample : offset !== 0n && secondGate.end === secondSample);
    const exhaustsBeforeShiftedOpening = inheritedCondition && lateOrderedOpening && offset !== 0n &&
      count === 1 && pendingSample !== undefined && lastGate !== undefined && pendingSample < lastGate.start;
    const gateExhausted = pendingSample !== undefined && lastGate &&
      (pendingSample === end || pendingSample === lastGate.start || pendingSample === lastGate.end || unbrokenGate ||
        referencePoint && (pendingSample > lastGate.end || exhaustsBeforeShiftedOpening));
    const exhausted = !lastGate || gateExhausted || nativeCandidateTail
      ? strobeExhaustion(zeroSide, lastGate?.start ?? phase, nativeCandidateTail ? reportEnd : end)
      : gates.length > samples.length ? strobeExhaustion(periodicSide, samples.at(-1)!.time, end) : undefined;
    const exhaustedOpening = gateExhausted && unbrokenGate ? strobeExhaustion(
      zeroSide, await enable.openingBeforeSelection[zeroSide](), end,
    ) : undefined;
    const shiftedCandidateGate = inheritedCondition && lateOrderedOpening && zeroSide === 1 && offset !== 0n;
    const shiftedCandidateAperture = shiftedCandidateGate && count === 1 && lastGate?.start === secondSample
      ? lastGate : undefined;
    // If the next cycle also predates the first gate, an equal opening
    // consumes the comparison for that signal before the gate advances.
    const retainBeforeOpening = inheritedCondition && lateOrderedOpening && zeroSide === 0 && offset === 0n &&
      pendingSample !== undefined && secondSample !== undefined && secondSample < gates[0].start;
    const ambiguousOrderedOpening = shiftedCandidateGate && !shiftedCandidateAperture || lateOrderedOpening &&
      reportEnd > end && offset === 0n && !nativeCandidateTail;
    return { points, exhausted, exhaustedOpening, phase, lateOrderedOpening, retainBeforeOpening,
      ambiguousOrderedOpening, nativeCandidateTail, advanceRetainedOpening, referencePoint, shiftedCandidateAperture };
  }));
  const declaredClockPlans = declaredClockGate && options.trigger && await Promise.all(windows.map(async (window, index) => {
    const declaredSide = declaredClockGate === "reference" ? 0 : 1;
    const history = orderedStrobes ? "native-ordered" : "native-last";
    const samples = await Promise.all(([0, 1] as const).map(async side => {
      const rule = side === 0 ? options.trigger!.reference : options.trigger!.candidate;
      const clock = await triggerSamples(rule, side, [reference, candidate], scales, offset, operation,
        history, referenceScale !== candidateScale ? window : undefined);
      if (clock.truncated) throw Error("Combined trigger clock history exceeds 100000 samples.");
      const sideOffset = offsets[side];
      const raw = clock.sampleTimes!.filter(time => time + sideOffset >= window.start && time + sideOffset <= window.end);
      if (side !== declaredSide) {
        const clock: ClockSamples = { ticks: raw.map(time => time / scales[side]), sampleTimes: raw, truncated: false };
        return { raw, clock, count: raw.length, gateStarts: undefined, gateEnds: undefined };
      }
      const condition = side === 0 ? options.condition!.reference : options.condition!.candidate;
      const owner = condition.source === "reference" ? 0 : condition.source === "candidate" ? 1 : side;
      const gateStarts: bigint[] = [];
      const gateEnds: bigint[] = [];
      let sampleTimes: bigint[];
      if (scales[owner] !== scales[side] && raw.length) {
        const source = owner === 0 ? reference : candidate;
        const sourceScale = scales[owner];
        const parsed = compileComparisonCondition(condition.expression, BigInt(condition.timeUnitFs ?? sourceScale));
        if (!parsed) throw Error("Unsupported waveform comparison condition for the selected time unit.");
        const delays = parsed.operands.map(operand =>
          BigInt(condition.delayFs ?? "0") + floorToTick(operand.delay, sourceScale));
        const sourceEnd = BigInt(source.meta.end) * sourceScale;
        const through = min(sourceEnd, max(window.end - offsets[owner], raw.at(-1)! / scales[side] * sourceScale));
        // The native clock cursor tests a cross-recording condition in raw
        // ticks. The report still clips against the physical gate close.
        const active: ConditionChange[] = [];
        for await (const change of conditionEvents(condition, source, sourceScale, parsed,
          delays, BigInt(source.meta.start) * sourceScale, through, operation, orderedStrobes)) {
          if (active.length === 100000) throw Error("Comparison condition history exceeds 100000 changes.");
          active.push(change);
        }
        const sourceGates = conditionWindows(active, through);
        if (active.at(-1)?.active && active.at(-1)?.time === through)
          sourceGates.push({ start: through, end: through });
        let gateIndex = 0;
        sampleTimes = raw.filter(time => {
          const tick = time / scales[side] * sourceScale;
          while (sourceGates[gateIndex] && sourceGates[gateIndex].end <= tick &&
                 !(sourceGates[gateIndex].end === through && active.at(-1)?.active)) gateIndex++;
          const gate = sourceGates[gateIndex];
          if (!gate || gate.start > tick) return false;
          gateStarts.push(floorToTick(gate.start + offsets[owner] - sideOffset, scales[side]));
          gateEnds.push(floorToTick(gate.end + offsets[owner] - sideOffset, scales[side]));
          return true;
        });
      } else {
        const changes = enables[index]!.traces[side];
        const gates = conditionWindows(changes, window.end);
        const terminal = changes.at(-1);
        if (terminal?.active && terminal.time === window.end) gates.push({ start: window.end, end: window.end });
        let gateIndex = 0;
        sampleTimes = raw.filter(time => {
          const at = time + sideOffset;
          while (gates[gateIndex] && gates[gateIndex].end <= at && gates[gateIndex].start !== at) gateIndex++;
          const gate = gates[gateIndex];
          if (!gate || gate.start > at) return false;
          gateStarts.push(gate.start - sideOffset);
          gateEnds.push(gate.end - sideOffset);
          return true;
        });
      }
      const filtered: ClockSamples = { ticks: sampleTimes.map(time => time / scales[side]), sampleTimes, truncated: false };
      return { raw, clock: filtered, count: sampleTimes.length, gateStarts, gateEnds };
    }));
    const [left, right] = samples.map(({ count }) => count);
    const exhaustedSampleSide = left === right ? undefined : left < right ? 0 as const : 1 as const;
    const shorter = exhaustedSampleSide === undefined ? undefined : samples[exhaustedSampleSide];
    return {
      sampleClocks: [samples[0].clock, samples[1].clock] as const,
      gateStarts: [samples[0].gateStarts, samples[1].gateStarts] as const,
      gateEnds: [samples[0].gateEnds, samples[1].gateEnds] as const,
      firstCycle: 0, lastCycle: Math.min(left, right) - 1, candidateFirst: 0, exhaustedSampleSide,
      exhaustedClockTime: exhaustedSampleSide === undefined ? undefined :
        shorter!.clock.sampleTimes?.at(-1) ?? shorter!.raw.at(-1) ??
        floorToTick(window.start - offsets[exhaustedSampleSide], scales[exhaustedSampleSide]),
    };
  }));
  const strobes = !declaredClockGate && !sharedZeroPeriod && combined && options.trigger && await (async () => {
    const triggers = [options.trigger.reference, options.trigger.candidate] as const;
    const filteredSide = "periodFs" in triggers[0] && triggers[0].clockFilter ? 0 :
      "periodFs" in triggers[1] && triggers[1].clockFilter ? 1 : undefined;
    const effectiveRule = (rule: ComparisonTrigger) => "periodFs" in rule ? rule.clockFilter ?? rule : rule;
    const rules = [effectiveRule(triggers[0]), effectiveRule(triggers[1])] as const;
    const unequal = unequalPeriodicSettings(options);
    if (filteredSide !== undefined && !rules.every(rule => "clock" in rule))
      throw Error("Clock-filtered periodic triggers with a periodic peer and a condition require Verdi nCompare.");
    const sources = [reference, candidate] as const;
    const timing = await Promise.all(([0, 1] as const).map(async side => {
      const rule = rules[side];
      if (!("clock" in rule)) return undefined;
      const samples = await triggerSamples(rule, side, sources, scales, offset, operation, orderedStrobes ? "ordered" : "stable");
      return { ...samples, sampleTimes: samples.sampleTimes?.map(time => time + offsets[side]) };
    }));
    if (timing.some(samples => samples?.truncated))
      throw Error("Combined trigger clock history exceeds 100000 samples.");
    return Promise.all(windows.map(async ({ start, end, requestedStart }, index) => {
      const filter = filteredSide === undefined ? undefined : triggers[filteredSide];
      let accepted: ReadonlySet<bigint> | undefined;
      if (filteredSide !== undefined && filter && "periodFs" in filter) {
        const period = BigInt(filter.periodFs);
        if (period <= 0n) throw Error("Comparison trigger period must be positive.");
        const width = BigInt(filter.widthFs ?? "0");
        const origin = start + BigInt(filter.delayFs ?? "0");
        // Each selected range starts a new periodic trigger schedule. Clock
        // sample times here are already expressed on the comparison time axis.
        accepted = new Set(timing[filteredSide]?.sampleTimes?.filter(time =>
          time >= origin && time <= end && (time - origin) % period <= width));
      }
      const enable = enables[index]!;
      if (!enable.coversWindow)
        throw Error("The combined trigger condition does not cover the comparison window.");
      const recordedConditions = enable.traces.map(changes => conditionWindows(changes, end));
      let conditions = recordedConditions;
      const cyclePair = rules.every(rule => "periodFs" in rule);
      const restarts = enable.traces.map((trace, side) => {
        if (!cyclePair) return [];
        const boundaries = new Set(conditions[side].flatMap((gate, index, gates) =>
          gates[index - 1]?.end === gate.start ? [gate.start] : []));
        return trace.flatMap((edge, index) =>
          edge.active && boundaries.has(edge.time) && trace[index - 1]?.time === edge.time && !trace[index - 1].active
            ? [{ time: edge.time, handoff: Boolean(edge.handoff) }] : []);
      });
      const [[leftRestart], [rightRestart]] = restarts;
      const sharedRestart = leftRestart && rightRestart && leftRestart.handoff === rightRestart.handoff &&
        conditions.every(windows => windows.length === 2) &&
        conditions[0][0].start === conditions[1][0].start && conditions[0][1].end === conditions[1][1].end
        ? [leftRestart, rightRestart] as const : undefined;
      const repeatedRestarts = restarts[0].length > 1 && restarts[0].length === restarts[1].length &&
        restarts.every((edges, side) => edges.length === conditions[side].length - 1) &&
        restarts[0].every((edge, index) => edge.handoff === restarts[0][0].handoff &&
          edge.handoff === restarts[1][index].handoff &&
          edge.time === restarts[1][index].time) ? restarts[0] : undefined;
      const isolatedEnables = enable.traces.map((trace, side) => {
        if (!cyclePair || conditions[side].length) return undefined;
        const first = trace.findIndex(edge => edge.active);
        if (first > 0 && first === trace.length - 2 && trace[first + 1].time === trace[first].time)
          return trace[first].time;
      });
      const interruptions = rules.map((rule, side) => {
        const interrupted = new Set<bigint>();
        const trace = enable.traces[side];
        for (let index = 1; index < trace.length; index++)
          if (trace[index].time === trace[index - 1].time && (!trace[index].handoff || "periodFs" in rule))
            interrupted.add(trace[index].time);
        if (interrupted.size && "periodFs" in rule && isolatedEnables[side] === undefined &&
            !(sharedRestart && interrupted.size === 1 && interrupted.has(sharedRestart[side].time)) &&
            !(repeatedRestarts && interrupted.size === repeatedRestarts.length &&
              repeatedRestarts.every(edge => interrupted.has(edge.time))))
          throw Error("Ordered condition changes on periodic strobe boundaries require Verdi nCompare.");
        return interrupted;
      });
      let apertureStart = start;
      const clockWindows = (side: number, samples: ClockSamples | undefined, rule = rules[side]) =>
        strobeWindows(rule, samples, scales[side], { start: apertureStart, end }, operation, conditions[side], interruptions[side]);
      let continuouslyEnabled = conditions.every(gates =>
        gates.length === 1 && gates[0].start === start && gates[0].end === end);
      let gateTransparent = false;
      let clockApertureGates: TimeWindow[][] | undefined;
      const clockRules = rules.every(rule => "clock" in rule);
      const sampleDelays = rules.map(rule => "clock" in rule ? BigInt(rule.sampleFs ?? "0") : 0n);
      const shiftedClockRules = offset !== 0n && sampleDelays.every(delay => delay === 0n);
      const mixedClockAperture = nativePairLimit !== undefined && filteredSide === undefined &&
        referenceScale !== candidateScale && clockRules;
      const projectedSampleDelays = sampleDelays.map((delay, side) => floorToTick(delay, scales[side]));
      let apertureTiming = timing;
      let apertureShifts = [0n, 0n];
      let apertureOffset = offset;
      let delayedPointReports: (TimeWindow & { advancesSecondary: boolean; goldenRead?: bigint })[] | undefined;
      let apertureFallback: TimeWindow | undefined;
      let clippedClockExhaustion: Omit<ConditionExhaustion, "pair"> | undefined;
      let rephasedApertures: ClockReplayWindow[] | undefined;
      let independentlyGatedPoints = false;
      let independentlyGatedApertures: ClockReplayWindow[] | undefined;
      let secondaryHoldBoundary: { close: bigint; hold: bigint } | undefined;
      let retainedGoldenOpening: bigint | undefined;
      let unpairedGoldenSample: bigint | undefined;
      let shiftedBoundary: {
        window?: ClockReplayWindow;
        seek?: bigint;
        held: boolean;
        coarseCandidateRecovery?: boolean;
        exhaustion?: Omit<ConditionExhaustion, "pair">;
      } | undefined;
      if (mixedClockAperture && (shiftedClockRules || sampleDelays.some(delay => delay > 0n))) {
        const edges = timing.map((samples, side) =>
          samples!.sampleTimes!.map(time => time - sampleDelays[side] - offsets[side]));
        const pointRules = rules.every(rule => "clock" in rule &&
          !BigInt(rule.setupFs ?? "0") && !BigInt(rule.holdFs ?? "0"));
        const apertureRules = rules.every(rule => "clock" in rule &&
          (BigInt(rule.setupFs ?? "0") || BigInt(rule.holdFs ?? "0")));
        const sharedEdges = edges[0].length === edges[1].length &&
          edges[0].every((edge, index) => edge === edges[1][index]);
        if (!continuouslyEnabled && sharedEdges && offset !== 0n && sampleDelays.some(delay => delay > 0n) &&
            interruptions.every(changes => changes.size === 0)) {
          // A gate transition between complete apertures has no effect on
          // their comparison or the clock cursor that closes a difference.
          let clipsAperture = false;
          const coversClock = rules.every((rule, side) => {
            if (!("clock" in rule)) return false;
            const scale = scales[side];
            const setup = floorToTick(BigInt(rule.setupFs ?? "0"), scale);
            const hold = floorToTick(BigInt(rule.holdFs ?? "0"), scale);
            const origin = side === 0 ? BigInt(requestedStart ?? start) : start - offset;
            let gateIndex = 0;
            return edges[side].every(edge => {
              const sample = edge + projectedSampleDelays[side] + offsets[side];
              if (edge < floorToTick(origin, scale) || sample > end) return true;
              const at = max(start, sample);
              while (conditions[side][gateIndex]?.end <= at) gateIndex++;
              const gate = conditions[side][gateIndex];
              if (sample === end) {
                clipsAperture ||= setup > 0n;
                return enable.traces[side].at(-1)?.active;
              }
              if (!gate || gate.start > at) return false;
              clipsAperture ||= max(start, sample - setup) < gate.start || min(end, sample + hold) > gate.end;
              return true;
            });
          });
          if (coversClock) {
            if (clipsAperture) clockApertureGates = conditions;
            conditions = [[{ start, end }], [{ start, end }]];
            continuouslyEnabled = true;
            gateTransparent = true;
          }
        }
        if (!continuouslyEnabled && (pointRules || apertureRules) && sharedEdges && offset !== 0n &&
            sampleDelays.some(delay => delay > 0n) && interruptions.every(changes => changes.size === 0)) {
          const projectedOffset = offset / candidateScale * candidateScale;
          const selected = edges.map((sideEdges, side) => {
            const origin = side === 0 ? BigInt(requestedStart ?? start) : start - projectedOffset;
            const seek = floorToTick(origin, scales[side]);
            let gateIndex = 0;
            return sideEdges.flatMap(edge => {
              const recordedSample = edge + projectedSampleDelays[side];
              const sample = recordedSample + (side === 0 ? 0n : projectedOffset);
              if (edge < seek || sample > end) return [];
              const conditionTime = recordedSample + offsets[side];
              while (conditions[side][gateIndex]?.end <= conditionTime) gateIndex++;
              const gate = conditions[side][gateIndex];
              const active = conditionTime === end ? enable.traces[side].at(-1)?.active :
                gate && gate.start <= conditionTime;
              return active ? [{ sample, recordedSample }] : [];
            });
          });
          const [golden, secondary] = selected;
          const count = Math.min(golden.length, secondary.length);
          const exhaustedSide = golden.length === secondary.length ? undefined : golden.length < secondary.length ? 0 : 1;
          // A golden clock edge before the waveform overlap can seed a
          // pair through its sample delay. It cannot exhaust the peer.
          const seededGolden = exhaustedSide === 1 && count > 0 &&
            golden.length === secondary.length + 1 && golden[0].sample - projectedSampleDelays[0] < start;
          if (pointRules && count > 0 && exhaustedSide !== undefined && !seededGolden) {
            const lastSample = selected[exhaustedSide].at(-1)!.recordedSample + offsets[exhaustedSide];
            clippedClockExhaustion = strobeExhaustion(exhaustedSide, lastSample, end);
          }
          independentlyGatedPoints = pointRules && (count > 0 || exhaustedSide === undefined);
          if (independentlyGatedPoints) delayedPointReports = golden.slice(0, count).flatMap(({ sample }, index) => {
            const referencePoint = floorToTick(sample, candidateScale);
            const secondaryPoint = secondary[index].sample;
            const opening = max(referencePoint, secondaryPoint);
            if (opening < start ||
                referencePoint < secondaryPoint && (index !== 0 || count === 1 && exhaustedSide === undefined))
              return [];
            const next = index + 1 < count
              ? min(floorToTick(golden[index + 1].sample, candidateScale), secondary[index + 1].sample)
              : exhaustedSide === undefined ? secondaryPoint : opening;
            return [{ start: opening, end: min(end, next), advancesSecondary: referencePoint > secondaryPoint }];
          });
          if (apertureRules && count > 0) {
            const apertures = selected.map((schedule, side) => {
              const rule = rules[side];
              if (!("clock" in rule)) return [];
              const scale = scales[side];
              const setup = floorToTick(BigInt(rule.setupFs ?? "0"), scale);
              const hold = floorToTick(BigInt(rule.holdFs ?? "0"), scale);
              const translation = side === 0 ? 0n : projectedOffset - offset;
              let gateIndex = 0;
              return schedule.map(({ sample, recordedSample }) => {
                const at = recordedSample + offsets[side];
                while (conditions[side][gateIndex]?.end <= at) gateIndex++;
                const gate = conditions[side][gateIndex];
                return { start: max(sample - setup, gate ? gate.start + translation : start),
                  end: min(sample + hold, gate ? gate.end + translation : end), sample };
              });
            });
            const commonAperture = (a: ClockReplayWindow, b: ClockReplayWindow) => {
              const from = max(start, max(a.start, b.start));
              const to = min(end, min(a.end, b.end));
              return from < to ? { start: from, end: to, sample: a.sample } : undefined;
            };
            const overlap = apertures[0].slice(0, count).flatMap((a, index) => {
              const window = commonAperture(a, apertures[1][index]);
              return window ? [window] : [];
            });
            const [leftApertures, rightApertures] = apertures;
            if (overlap.length === count) independentlyGatedApertures = overlap;
            else if (offset > 0n && exhaustedSide === 1 &&
                (rightApertures.length === 1 || rightApertures.length === 2 && rightApertures[1].sample === end) &&
                leftApertures[0].end <= rightApertures[0].start && leftApertures.length > 1) {
              const next = commonAperture(leftApertures[1], rightApertures[0]);
              if (next) {
                independentlyGatedApertures = [next];
                if (referenceScale < candidateScale && leftApertures[0].start === start) {
                  // The coarse secondary has reached its sole enabled hold.
                  // Keep the opening value through the golden closing tick.
                  delayedPointReports = [{ start: next.start, end: floorToTick(next.end, candidateScale),
                    advancesSecondary: false }];
                }
              }
              else if (referenceScale > candidateScale && rightApertures[0].end <= leftApertures[1].start) {
                const opening = rightApertures[0].start;
                const requested = BigInt(requestedStart ?? start);
                const crossesOverlapStart = conditions[0][0]?.start === start &&
                  edges[0].some(edge => requested <= edge && edge < start);
                const close = crossesOverlapStart ? leftApertures[0].end : rightApertures[0].end;
                // The secondary stays at the value read when this isolated
                // aperture opened. The golden cursor may have already closed.
                independentlyGatedApertures = [];
                delayedPointReports = [{ start: opening, end: close, advancesSecondary: false }];
              }
            } else if (offset < 0n && referenceScale < candidateScale && exhaustedSide === undefined &&
                count === 2 && overlap.length === 1 && conditions[1][0]?.start > start &&
                conditions[1][0].start <= leftApertures[0].sample && rightApertures[1].start >= leftApertures[1].end) {
              // This gate opens after the selection seek and its next hold
              // cannot pair with the pending golden aperture.
              independentlyGatedApertures = [];
            } else if (offset > 0n && exhaustedSide === undefined && overlap.length === 1 &&
                commonAperture(leftApertures[0], rightApertures[0]) &&
                rightApertures.at(-1)!.end < leftApertures.at(-1)!.start) {
              independentlyGatedApertures = overlap;
            } else if (referenceScale < candidateScale && exhaustedSide === 0 && leftApertures.length === 1 &&
                rightApertures[0].end < leftApertures[0].start && rightApertures[1]) {
              // The first peer hold closes before the golden aperture opens.
              // The pending golden cursor exhausts without a paired hold.
              independentlyGatedApertures = [];
            }
            if (independentlyGatedApertures) {
              const seededAperture = seededGolden && offset !== projectedOffset &&
                golden.at(-1)!.sample < secondary[0].sample;
              if (exhaustedSide !== undefined && !seededAperture) {
                const lastSample = selected[exhaustedSide].at(-1)!.recordedSample + offsets[exhaustedSide];
                clippedClockExhaustion = strobeExhaustion(exhaustedSide, lastSample, end);
              }
            }
          }
          if (independentlyGatedPoints || independentlyGatedApertures) apertureOffset = projectedOffset;
        }
        if (continuouslyEnabled && (pointRules || apertureRules) && sharedEdges) {
          apertureOffset = offset / candidateScale * candidateScale;
          const delays = [projectedSampleDelays[0], projectedSampleDelays[1] + apertureOffset];
          // Aperture bounds advance on the secondary grid. Keep the
          // fractional part in the side's phase when the earlier clock is finer.
          const common = floorToTick(min(delays[0], delays[1]), candidateScale);
          apertureShifts = delays.map(time => time - common);
          apertureTiming = timing.map((samples, side) => {
            const sampleTimes = edges[side].map(edge => edge + common);
            return { ...samples!, sampleTimes, ticks: sampleTimes.map(time => time / scales[side]) };
          });
          const setupWidth = rules.map((rule, side) =>
            "clock" in rule ? floorToTick(BigInt(rule.setupFs ?? "0"), scales[side]) : 0n);
          const holdWidth = rules.map((rule, side) =>
            "clock" in rule ? floorToTick(BigInt(rule.holdFs ?? "0"), scales[side]) : 0n);
          const separatedWidth = setupWidth[0] + holdWidth[0];
          const separatedSetupOnly = setupWidth.every(width => width === separatedWidth) && holdWidth.every(width => width === 0n);
          const separatedHoldOnly = holdWidth.every(width => width === separatedWidth) && setupWidth.every(width => width === 0n);
          const separated = shiftedClockRules && -apertureOffset > separatedWidth &&
            (separatedSetupOnly || separatedHoldOnly) && edges[0][0] !== undefined &&
            edges[0][0] + apertureOffset >= start;
          const goldenStart = max(referenceStart, BigInt(requestedStart ?? referenceStart));
          const selectedEdges = edges[0].filter(edge => edge >= goldenStart && edge < end);
          // On a clipped selection, the secondary can retain a clock edge
          // before the golden cursor's first edge once that edge is shifted
          // into the range. Pair the two schedules from their own seeks.
          const secondaryStart = floorToTick(start - offset, candidateScale);
          const startsAfterSecondaryEdge = edges[1][0] !== undefined && edges[1][0] < secondaryStart;
          const trailingGoldenSample = edges[0].at(-1);
          const clipsSecondaryTail = trailingGoldenSample !== undefined && offset > 0n &&
            trailingGoldenSample + delays[0] <= end &&
            trailingGoldenSample + projectedSampleDelays[1] + offset > end;
          const clippedDelayedClocks = requestedStart !== undefined && apertureOffset !== 0n &&
            sampleDelays.some(delay => delay > 0n) &&
            (goldenStart > referenceStart || startsAfterSecondaryEdge || clipsSecondaryTail);
          const secondaryEdges = clippedDelayedClocks
            ? edges[1].filter(edge => edge >= secondaryStart && edge + delays[1] <= end)
            : [];
          const goldenSeek = floorToTick(goldenStart, referenceScale);
          const availableGolden = clippedDelayedClocks
            ? edges[0].filter(edge => edge >= goldenSeek && edge + delays[0] <= end) : [];
          const selectedGolden = secondaryEdges.length
            ? availableGolden : [];
          const coarseGolden = referenceScale > candidateScale;
          const fractionalShift = offset - apertureOffset;
          const finalGolden = availableGolden.length === 1 && availableGolden[0] === edges[0].at(-1);
          // At the last edge the secondary can exhaust during its initial
          // seek. Check the selection against the original shift and report
          // the seek in the secondary recording's own ticks.
          const terminalSecondaryExhausted = finalGolden && !gateTransparent &&
            !edges[1].some(edge => edge >= secondaryStart && edge + projectedSampleDelays[1] + offset <= end);
          const firstSecondaryGate = recordedConditions[1][0];
          const firstSecondaryEdge = secondaryEdges[0];
          if (!coarseGolden && apertureRules && apertureOffset < 0n && firstSecondaryGate &&
              firstSecondaryGate.end < end && firstSecondaryEdge !== undefined &&
              selectedGolden[0] < firstSecondaryEdge &&
              firstSecondaryGate.start <= firstSecondaryEdge + delays[1] + fractionalShift &&
              firstSecondaryEdge + delays[1] + fractionalShift < firstSecondaryGate.end) {
            // When the coarse secondary starts in an earlier gate, later
            // golden apertures can retain that hold only until its gate closes.
            secondaryHoldBoundary = { close: firstSecondaryGate.end - fractionalShift, hold: holdWidth[0] };
          }
          if (!coarseGolden && apertureRules && apertureOffset < 0n && firstSecondaryGate?.end < end &&
              firstSecondaryEdge !== undefined && selectedGolden.length && selectedGolden.length !== secondaryEdges.length &&
              selectedGolden[0] <= firstSecondaryEdge) {
            const limitedSide = selectedGolden.length < secondaryEdges.length ? 0 : 1;
            const lastEdge = (limitedSide === 0 ? selectedGolden : secondaryEdges).at(-1)!;
            const sample = lastEdge + projectedSampleDelays[limitedSide] + offsets[limitedSide];
            clippedClockExhaustion = strobeExhaustion(limitedSide, sample, end);
          }
          // The coarse secondary projects the shift for sampling, but its
          // remaining range is checked against the original shift.
          const leadingCoarseSecondary = !coarseGolden && fractionalShift > 0n && apertureOffset > 0n &&
            selectedGolden.length > 0 && delays[1] > delays[0];
          const fineGoldenEdges = leadingCoarseSecondary
            ? selectedGolden.filter(edge => edge + delays[0] > secondaryEdges[0] + delays[1]) : [];
          const retainedSecondary = leadingCoarseSecondary
            ? secondaryEdges.filter(edge => edge + delays[1] + fractionalShift <= end) : [];
          const rephasedFineGolden = fineGoldenEdges.length > 0 && retainedSecondary.length > 0 &&
            retainedSecondary[0] < fineGoldenEdges[0];
          const exactCoarseShift = !coarseGolden && fractionalShift === 0n && apertureOffset > 0n &&
            selectedGolden.length > 0 && delays[1] > delays[0];
          const secondaryLeadsFineGolden = exactCoarseShift && secondaryEdges[0] < selectedGolden[0] &&
            secondaryEdges[0] + delays[1] < selectedGolden[0] + delays[0];
          const exactFineGoldenExhausted = secondaryLeadsFineGolden && selectedGolden.length < secondaryEdges.length;
          const finalShiftedSample = fractionalShift === 0n && apertureOffset > 0n &&
            delays[1] > delays[0] && finalGolden && secondaryEdges.length === 1 &&
            availableGolden[0] === secondaryEdges[0];
          const lastFineGolden = fineGoldenEdges.at(-1);
          const fineGoldenExhausted = rephasedFineGolden && lastFineGolden! + delays[1] + fractionalShift <= end;
          const precedingGolden = edges[0].findLast(edge => edge < goldenSeek);
          // The fine seek can pass the clock while the original shift still
          // places the coarse seek in the preceding tick.
          const secondarySeekLags = precedingGolden !== undefined &&
            start < precedingGolden + fractionalShift &&
            secondaryStart < floorToTick(precedingGolden - apertureOffset, candidateScale);
          const initialSeekExhaustion = rephasedFineGolden && finalGolden && !gateTransparent &&
            precedingGolden !== undefined && goldenSeek === precedingGolden + referenceScale &&
            (secondarySeekLags || start === goldenSeek && referenceScale <= fractionalShift);
          const selectionOnGoldenEdge = !coarseGolden && selectedGolden[0] === goldenSeek && !gateTransparent;
          const selectionInsideGoldenEdge = selectionOnGoldenEdge && start > goldenSeek;
          const skippedSecondaryOpening = exactCoarseShift && selectionOnGoldenEdge &&
            firstSecondaryEdge === goldenSeek && selectedGolden.length > secondaryEdges.length &&
            precedingGolden !== undefined && precedingGolden + delays[1] === goldenSeek;
          const retainedExactOpening = secondaryLeadsFineGolden && !gateTransparent &&
            selectedGolden.length === 2 && secondaryEdges.length === 2 &&
            firstSecondaryEdge + delays[1] === selectedGolden[0] && start < selectedGolden[0];
          const lastSecondarySample = secondaryEdges.length ? secondaryEdges.at(-1)! + delays[1] : undefined;
          if (apertureRules && exactCoarseShift && selectionInsideGoldenEdge &&
              firstSecondaryEdge === goldenSeek && goldenSeek === edges[0][0] && common === 0n) {
            // The first edge remains addressable throughout its golden tick.
            // Rebuild the aperture when both gates also cover that seek.
            const openings = await Promise.all(enable.openingBeforeSelection.map(read => read()));
            if (openings.every(opening => opening <= goldenSeek)) {
              apertureStart = goldenSeek;
              conditions = [[{ start: apertureStart, end }], [{ start: apertureStart, end }]];
            }
          }
          const pairedSecondaryTail = exactCoarseShift && apertureRules && !gateTransparent &&
            selectedGolden.length === secondaryEdges.length + 1 && secondaryEdges.length >= 2 &&
            firstSecondaryEdge === selectedGolden[0] &&
            secondaryEdges.at(-1) === selectedGolden.at(-2) &&
            secondaryEdges.at(-2)! + delays[1] === secondaryEdges.at(-1);
          if (pairedSecondaryTail) {
            // Keep the earlier apertures when the unpaired golden sample is
            // reached. The exhaustion points to the last secondary sample.
            unpairedGoldenSample = selectedGolden.at(-1)! + common;
            clippedClockExhaustion = strobeExhaustion(1, lastSecondarySample!, end);
          }
          const retainedSecondaryOpening = !coarseGolden && apertureOffset < 0n && !gateTransparent &&
            selectedGolden.length > 1 && selectedGolden[0] === firstSecondaryEdge &&
            firstSecondaryEdge > edges[1][0] &&
            firstSecondaryEdge + delays[1] < start &&
            firstSecondaryEdge + delays[1] === floorToTick(start, candidateScale) &&
            start < selectedGolden[0];
          const leadingSecondary = coarseGolden && apertureOffset > 0n && selectedGolden.length > 0 &&
            secondaryEdges[0] < selectedGolden[0] &&
            secondaryEdges[0] + delays[1] < selectedGolden[0] + delays[0];
          const secondaryOpensAtSelection = leadingSecondary && secondaryEdges[0] + apertureOffset === start &&
            selectedGolden.length < secondaryEdges.length;
          if (apertureRules && coarseGolden && apertureOffset > 0n && !gateTransparent &&
              selectedGolden.length > 0 && selectedGolden[0] === secondaryEdges[0] &&
              selectedGolden[0] === goldenSeek && goldenSeek + common < start &&
              start < goldenSeek + referenceScale) {
            // A seek inside the coarse golden tick can still use its setup
            // opening. Even an empty first aperture determines the next read.
            retainedGoldenOpening = goldenSeek + common;
          }
          const positiveDelayedSecondary = coarseGolden && apertureOffset > 0n &&
            selectedGolden.length > secondaryEdges.length &&
            secondaryEdges[0] === selectedGolden[0] && delays[0] < delays[1];
          const negativeRephase = apertureOffset < 0n && selectedGolden.length > 1 &&
            selectedGolden[0] < secondaryEdges[0] &&
            selectedGolden[0] + delays[0] < secondaryEdges[0] + delays[1] &&
            secondaryEdges[0] + delays[1] < selectedGolden[1] + delays[0];
          const collapsedOpening = negativeRephase && !coarseGolden && apertureRules &&
            start === selectedGolden[0] && setupWidth[0] === setupWidth[1] &&
            holdWidth[0] === holdWidth[1] && holdWidth[0] > 0n && projectedSampleDelays[1] > 0n &&
            secondaryEdges[0] + delays[1] - (selectedGolden[0] + delays[0]) > holdWidth[0];
          const delayedSecondary = negativeRephase &&
            (coarseGolden || pointRules || secondaryEdges.length === 1 || collapsedOpening);
          const finishedSecondary = selectedGolden.length > secondaryEdges.length &&
            (delayedSecondary || negativeRephase && apertureRules && continuouslyEnabled && !gateTransparent);
          if (positiveDelayedSecondary || finishedSecondary) {
            // Keep the last secondary sample in recording coordinates when
            // another golden sample remains in the selected range.
            const lastSample = secondaryEdges.at(-1)! + delays[1];
            clippedClockExhaustion = strobeExhaustion(1, lastSample + fractionalShift, end);
          } else if (fineGoldenExhausted || initialSeekExhaustion) {
            clippedClockExhaustion = strobeExhaustion(0, lastFineGolden! + delays[0], end);
          } else if (exactFineGoldenExhausted || secondaryOpensAtSelection) {
            clippedClockExhaustion = strobeExhaustion(0, selectedGolden.at(-1)! + delays[0], end);
          } else if (leadingCoarseSecondary && !lastFineGolden && retainedSecondary[0] === selectedGolden[0]) {
            clippedClockExhaustion = strobeExhaustion(0, start, end);
          }
          const earlierSecondary = leadingSecondary || secondaryLeadsFineGolden;
          const goldenEdges = earlierSecondary ? selectedGolden.slice(0, secondaryEdges.length) : edges[0];
          if (earlierSecondary && apertureRules) {
            rephasedApertures = goldenEdges.flatMap((edge, index) => {
              const goldenSample = edge + delays[0];
              const secondarySample = secondaryEdges[index] + delays[1];
              const from = max(start, max(goldenSample - setupWidth[0], secondarySample - setupWidth[1]));
              const to = min(end, min(goldenSample + holdWidth[0], secondarySample + holdWidth[1]));
              return from < to ? [{ start: from, end: to, sample: goldenSample }] : [];
            });
          }
          if (apertureRules && delayedSecondary && setupWidth[0] === setupWidth[1] &&
              holdWidth[0] === holdWidth[1] && holdWidth[0] > 0n) {
            const goldenSample = selectedGolden[0] + delays[0];
            const secondGoldenSample = selectedGolden[1] + delays[0];
            const secondarySample = secondaryEdges[0] + delays[1];
            const from = max(start, secondarySample - setupWidth[1]);
            const goldenClose = goldenSample + holdWidth[0];
            const held = from >= goldenClose;
            const close = held && secondaryEdges.length > 1 ? secondGoldenSample + holdWidth[0] :
              held ? secondarySample + holdWidth[1] : min(goldenClose, secondarySample + holdWidth[1]);
            const to = min(end, close);
            shiftedBoundary = { window: from < to ? { start: from, end: to, sample: secondarySample } : undefined,
              held, coarseCandidateRecovery: coarseGolden };
          }
          if (apertureRules && positiveDelayedSecondary && setupWidth[0] === setupWidth[1] &&
              holdWidth[0] === holdWidth[1] && holdWidth[0] > 0n) {
            const opening = secondaryEdges[0] + delays[1] - setupWidth[1];
            const goldenClose = selectedGolden[0] + delays[0] + holdWidth[0];
            const nextGolden = selectedGolden[1] + delays[0];
            if (goldenClose < opening && opening < nextGolden) {
              const from = max(start, opening);
              // A later secondary aperture can open in the gap after a
              // golden hold. Its own hold closes before the next golden one.
              const close = secondaryEdges[0] === edges[1][0] ? nextGolden + holdWidth[0] :
                min(nextGolden + holdWidth[0], secondaryEdges[0] + delays[1] + holdWidth[1]);
              const to = min(end, close);
              shiftedBoundary = { window: from < to ? { start: from, end: to, sample: nextGolden } : undefined, held: true };
            }
          }
          if (apertureRules && rephasedFineGolden && setupWidth[0] === setupWidth[1] &&
              holdWidth[0] === holdWidth[1] && setupWidth[0] > 0n && holdWidth[0] > 0n) {
            const sample = floorToTick(fineGoldenEdges[0] + delays[0], candidateScale);
            const from = max(start, sample - setupWidth[0]);
            shiftedBoundary = { window: from < sample ? { start: from, end: sample, sample } : undefined, held: true };
            if (shiftedBoundary.window && !fineGoldenExhausted && fineGoldenEdges.length > 1 && retainedSecondary.length > 1) {
              const nextOpen = floorToTick(fineGoldenEdges[1] + delays[0], candidateScale) - setupWidth[0];
              const secondaryClose = retainedSecondary[1] + delays[1] + holdWidth[1];
              if (secondaryClose < nextOpen) apertureFallback = { start: nextOpen, end: secondaryClose };
            }
          }
          if (apertureRules && !coarseGolden && apertureOffset < 0n &&
              secondaryEdges.length > 1 && selectedGolden.length > 1 &&
              selectedGolden[0] < secondaryEdges[0] && setupWidth[0] === setupWidth[1] &&
              holdWidth[0] === holdWidth[1] && holdWidth[0] > 0n) {
            const goldenSample = selectedGolden[0] + delays[0];
            const secondarySample = secondaryEdges[0] + delays[1];
            if (goldenSample < secondarySample && secondarySample - goldenSample < candidateScale) {
              const from = max(start, floorToTick(goldenSample, candidateScale));
              const nextGolden = selectedGolden[1] + delays[0];
              const secondOpen = secondarySample + holdWidth[1];
              rephasedApertures = [
                { start: from, end: secondarySample, sample: goldenSample },
                { start: secondOpen, end: nextGolden, sample: nextGolden },
              ].filter(window => window.start < window.end);
            }
          }
          if (shiftedClockRules && separatedWidth > 0n && (separatedSetupOnly || separatedHoldOnly) &&
              selectedEdges.length > 1) {
            const [first, second] = selectedEdges;
            const last = selectedEdges.at(-1)!;
            const setup = setupWidth[0];
            const hold = holdWidth[0];
            if (referenceScale > candidateScale && first + apertureOffset < start) {
              const shiftedSecond = second + apertureOffset;
              const from = max(first - setup, shiftedSecond - setup);
              const to = min(first + hold, shiftedSecond + hold);
              if (from < to) {
                shiftedBoundary = { window: { start: from, end: to, sample: first }, held: false,
                  exhaustion: strobeExhaustion(1, last + offset, candidateEnd + offset) };
              }
            } else if (offset > second - first - separatedWidth && apertureOffset > separatedWidth &&
                first + apertureOffset < second) {
              if (referenceScale > candidateScale) {
                shiftedBoundary = { window: { start: second - setup, end: min(end, second + hold), sample: second },
                  seek: first + apertureOffset - setup, held: true };
              } else if (offset !== apertureOffset) {
                shiftedBoundary = {
                  window: hold > 0n ? { start: last, end: min(end, last + hold), sample: last } : undefined,
                  held: true, exhaustion: strobeExhaustion(0, last, end),
                };
              }
            }
          }
          if (skippedSecondaryOpening) {
            clippedClockExhaustion = strobeExhaustion(1, firstSecondaryEdge + delays[1], end);
            delayedPointReports = [];
          } else if (terminalSecondaryExhausted) {
            clippedClockExhaustion = strobeExhaustion(1, secondaryStart + offset, end);
            delayedPointReports = [];
          } else if (apertureRules && retainedExactOpening && holdWidth[1] > 0n) {
            // The secondary strobe opens on the selected golden clock edge.
            // Its own hold closes the difference before the next pair is read.
            const opening = firstSecondaryEdge + delays[1];
            delayedPointReports = [{ start: opening, end: min(end, opening + holdWidth[1]), advancesSecondary: false }];
          } else if (retainedSecondaryOpening && apertureRules) {
            const opening = floorToTick(selectedGolden[0] + delays[0] - setupWidth[0], candidateScale);
            const closing = firstSecondaryEdge + delays[1] + holdWidth[1];
            if (opening < closing) {
              delayedPointReports = [{ start: opening, end: min(end, closing), advancesSecondary: false }];
            }
          } else if (collapsedOpening) {
            const sample = secondaryEdges[0] + delays[1];
            delayedPointReports = secondaryHoldBoundary && selectedGolden[1] + delays[0] +
              secondaryHoldBoundary.hold > secondaryHoldBoundary.close
              ? [] : [{ start: sample, end: sample, advancesSecondary: false }];
          } else if (apertureRules && selectionInsideGoldenEdge && exactCoarseShift &&
              selectedGolden.length === 2 && secondaryEdges.length === 2 && firstSecondaryEdge === goldenSeek &&
              lastSecondarySample !== undefined && end <= lastSecondarySample + holdWidth[1] &&
              setupWidth[0] === setupWidth[1] && holdWidth[0] === holdWidth[1] && holdWidth[0] > 0n) {
            // A sub-tick selection still shares the exact clock seek. Retain
            // the last hold when the secondary aperture reaches the endpoint.
            const firstGoldenSample = goldenSeek + delays[0];
            const firstSecondarySample = firstSecondaryEdge + delays[1];
            const lastGoldenEdge = selectedGolden.at(-1)!;
            const goldenRead = lastGoldenEdge + delays[0];
            const opening = floorToTick(lastGoldenEdge, candidateScale);
            delayedPointReports = [];
            if (floorToTick(firstGoldenSample, candidateScale) === goldenSeek &&
                floorToTick(firstGoldenSample + holdWidth[0], candidateScale) === firstSecondarySample) {
              delayedPointReports.push({ start: goldenSeek, end: goldenSeek, advancesSecondary: false });
            }
            delayedPointReports.push({ start: opening, end: min(end, floorToTick(goldenRead + holdWidth[0], candidateScale)),
              goldenRead, advancesSecondary: false });
          } else if (pointRules || separated) {
            const advance = separated ? separatedWidth : 0n;
            const setup = separatedSetupOnly && separated ? separatedWidth : 0n;
            const independentSeeks = pointRules && (positiveDelayedSecondary || delayedSecondary);
            const pairedSecondary = rephasedFineGolden ? retainedSecondary :
              earlierSecondary || independentSeeks ? secondaryEdges : undefined;
            const referenceEdges = rephasedFineGolden ? fineGoldenEdges : independentSeeks ? selectedGolden : goldenEdges;
            const pointEdges = pairedSecondary ? referenceEdges.slice(0, pairedSecondary.length) : referenceEdges;
            const seekOnGoldenTick = pointRules && coarseGolden && clippedDelayedClocks &&
              start > goldenSeek && start < goldenSeek + referenceScale &&
              (delayedSecondary || apertureOffset > 0n && secondaryEdges[0] === selectedGolden[0]);
            const points = pointEdges.map((edge, index) => ({
              golden: floorToTick(edge + delays[0] - setup, candidateScale),
              secondary: (pairedSecondary?.[index] ?? edge) + delays[1] - setup,
              goldenSample: edge + delays[0] - setup,
            })).filter(point => max(point.golden, point.secondary) <= end &&
              (rephasedFineGolden ? point.goldenSample :
                secondaryLeadsFineGolden || retainedSecondaryOpening ? point.golden :
                positiveDelayedSecondary || seekOnGoldenTick ? point.secondary : min(point.golden, point.secondary)) +
                  advance >= start);
            delayedPointReports = points.flatMap((point, index) => {
              const next = points[index + 1];
              // A later secondary point uses the initial seek only. A later
              // golden point can close against a secondary point already read.
              if (point.golden === point.secondary ||
                  point.golden < point.secondary && (index !== 0 || !(next || delayedSecondary || finalShiftedSample))) return [];
              return [{
                start: max(point.golden, point.secondary),
                end: min(end, (next ? min(next.golden, next.secondary) :
                  initialSeekExhaustion && secondarySeekLags && retainedSecondary[1] !== undefined
                    ? retainedSecondary[1] + delays[1] :
                  fineGoldenExhausted || exactFineGoldenExhausted || finalShiftedSample
                    ? point.golden : point.secondary) + advance),
                advancesSecondary: point.golden > point.secondary,
              }];
            });
          }
        }
      }
      let unfiltered = rules.map((_, side) => clockWindows(side, apertureTiming[side]));
      const pointCounts = unfiltered.map(({ points }) => points.length);
      const missingClockSide: 0 | 1 = pointCounts[0] < pointCounts[1] ? 0 : 1;
      const commonPoints = unfiltered[missingClockSide].points;
      const alignedPrefix = commonPoints.every((point, at) => point === unfiltered[1 - missingClockSide].points[at]);
      const matchingPoints = pointCounts[0] === pointCounts[1] && alignedPrefix;
      const retainedPoints = filteredSide === undefined ? undefined :
        unfiltered[filteredSide].points.filter(point => accepted!.has(point));
      const emptyClockSide = retainedPoints?.length === 0 ? filteredSide : undefined;
      let synchronizedAperture: (ClockSetupReplay & { setup: bigint; firstSetup: bigint }) | undefined;
      if (mixedClockAperture && continuouslyEnabled && matchingPoints && (offset === 0n || apertureTiming !== timing) &&
          (sampleDelays.every(delay => delay === 0n) || apertureTiming !== timing)) {
        const holds = rules.map(rule => BigInt("clock" in rule ? rule.holdFs ?? "0" : "0"));
        const setups = rules.map(rule => BigInt("clock" in rule ? rule.setupFs ?? "0" : "0"));
        // Each recording first quantizes its own hold. The shared aperture
        // advances on the secondary timeline and may be shorter than a golden tick.
        const hold = floorToTick(min(apertureShifts[0] + floorToTick(holds[0], referenceScale),
          apertureShifts[1] + floorToTick(holds[1], candidateScale)), candidateScale);
        const setup = -floorToTick(apertureShifts[0] - floorToTick(setups[0], referenceScale), candidateScale);
        const secondarySetup = floorToTick(setups[1], candidateScale) - apertureShifts[1];
        const firstSetup = min(setup, secondarySetup);
        const fineSide = referenceScale < candidateScale ? 0 : 1;
        const coarseScale = scales[1 - fineSide];
        const delayedFineClock = hold > 0n && apertureShifts[1 - fineSide] === 0n &&
          apertureShifts[fineSide] >= coarseScale;
        // The first seek can land on a coarse tick either on the comparison
        // timeline or after translating back to the secondary recording.
        const alignedSecondaryOpening = apertureShifts[1] % coarseScale === 0n ||
          (apertureShifts[1] - apertureOffset) % coarseScale === 0n;
        const readFirstOpening = delayedFineClock &&
          (fineSide === 0 || alignedSecondaryOpening) ||
          hold === 0n && fineSide === 1 && apertureShifts[1] > 0n && firstSetup > coarseScale;
        const readLaterOpenings = delayedFineClock ||
          hold === 0n && projectedSampleDelays.every(delay => delay > 0n);
        synchronizedAperture = { setup, secondarySetup, firstSetup, hold, initialWindowEmpty: false,
          readFirstOpening, readLaterOpenings };
        if (holds.some(value => value !== hold) || setups.some(value => value !== firstSetup)) {
          unfiltered = rules.map((rule, side) =>
            clockWindows(side, apertureTiming[side], { ...rule, setupFs: String(firstSetup), holdFs: String(hold) }));
        }
      }
      const periods = unequal && [BigInt(unequal.reference.periodFs), BigInt(unequal.candidate.periodFs)] as const;
      const widths = unequal && [BigInt(unequal.reference.widthFs!), BigInt(unequal.candidate.widthFs!)] as const;
      const selectedOpening = requestedStart === undefined ? start : BigInt(requestedStart);
      const shortShift = offset < 0n ? -offset : offset;
      const opensAtSelection = widths && shortShift < min(...widths) &&
        conditions.every((gates, side) => gates.length === 1 && gates[0].end === end &&
          gates[0].start === max(start, selectedOpening + offsets[side]));
      const tails = unequal && (continuouslyEnabled || opensAtSelection)
        ? await Promise.all(enable.conditionAfterSelection.map(read => read())) : undefined;
      const openings = unequal && tails ? await Promise.all(enable.openingBeforeSelection.map(open => open())) : undefined;
      const initialPeriods = periods && widths && openings && opensAtSelection &&
        tails?.every(tail => tail.closes === undefined) &&
        openings.every((opening, side) =>
          (conditions[side][0].start > start ? conditions[side][0].start : opening) === selectedOpening + offsets[side])
        ? { origin: selectedOpening, periods, widths, delayed: selectedOpening > enable.recordedStarts[0] }
        : undefined;
      let unequalPeriods: {
        windows: TimeWindow[];
        exhaustion?: ReturnType<typeof strobeExhaustion>;
        secondaryClose: bigint;
        periods: readonly [bigint, bigint];
        widths: readonly [bigint, bigint];
        openings: readonly [bigint, bigint];
        tails: FutureCondition[];
      } | undefined;
      if (periods && widths && openings && tails && continuouslyEnabled && (enable.traces.every(trace => trace.at(-1)?.active) ||
          tails.every(tail => tail.opens !== undefined))) {
        const [golden, secondary] = unfiltered.map(strobe => strobe.points);
        const intervals = pairPeriodicWindows(golden, secondary, ...widths, end);
        const side = golden.length < secondary.length ? 0 : 1;
        const exhaustion = golden.length === secondary.length ? undefined
          : strobeExhaustion(side, openings[side], end);
        unequalPeriods = { windows: intervals, exhaustion, secondaryClose: min(end, secondary.at(-1)! + widths[1]),
          periods, widths, openings: [openings[0], openings[1]], tails };
      }
      let narrowClock: {
        windows: TimeWindow[];
        laggingSide: 0 | 1;
        holdBoth?: boolean;
        referenceOpening?: bigint;
        exhaustion?: ReturnType<typeof strobeExhaustion>;
        exhaustedGoldenWindow?: TimeWindow;
      } | undefined;
      let overlappingClockTail: {
        windows: TimeWindow[];
        finalPair?: {
          referenceAtSelectionEnd: boolean;
          secondaryEdgeAtOpening: boolean;
        };
        exhaustion?: {
          side: 0 | 1;
          lastEdge: bigint;
          pendingFrom: bigint;
          referenceOpening: bigint;
          hold: bigint;
          heldThrough: bigint;
          secondaryOpening?: bigint;
          cycleClose?: bigint;
          referenceReopens?: boolean;
        };
      } | undefined;
      if (offset && continuouslyEnabled && filteredSide !== undefined &&
          retainedPoints?.length === pointCounts[filteredSide] && commonPoints.length &&
          "clock" in rules[0] && "clock" in rules[1]) {
        const setup = BigInt(rules[0].setupFs ?? "0");
        const hold = BigInt(rules[0].holdFs ?? "0");
        const width = setup + hold;
        const lag = unfiltered[1].points[0] - unfiltered[0].points[0];
        const distance = lag < 0n ? -lag : lag;
        const leadingSide = lag > 0n ? 0 : 1;
        const matchingApertures = setup === BigInt(rules[1].setupFs ?? "0") &&
          hold === BigInt(rules[1].holdFs ?? "0") &&
          commonPoints.every((_, index) => unfiltered[1].points[index] - unfiltered[0].points[index] === lag);
        const countDifference = Math.abs(pointCounts[0] - pointCounts[1]);
        const halfWidth = distance > 0n && distance * 2n === width && countDifference <= 1 &&
          (offset < 0n && leadingSide === 0 || offset > 0n && leadingSide === 1);
        const continuousHalfWidth = halfWidth && hold > distance;
        if (!continuousHalfWidth && (filteredSide === leadingSide || halfWidth && hold <= distance) &&
            distance * 2n >= width && distance <= width &&
            (distance < width || leadingSide === 0) && matchingApertures) {
          const windows: TimeWindow[] = [];
          for (let index = 0; index < commonPoints.length; index++) {
            const golden = unfiltered[0].points[index];
            const secondary = unfiltered[1].points[index];
            // With a leading golden clock, after the first alignment the
            // full golden strobe bounds the comparison of subsequent values.
            const from = max(start, (leadingSide === 0 && index > 0 ? golden : max(golden, secondary)) - setup);
            const closingHold = halfWidth && leadingSide === 0 && filteredSide === 0 ? distance : hold;
            const to = min(end, min(golden, secondary) + closingHold);
            if (from < to) windows.push({ start: from, end: to });
          }
          const exhaustion = pointCounts[0] !== pointCounts[1]
            ? strobeExhaustion(missingClockSide, commonPoints.at(-1)!, end)
            : undefined;
          const finalGolden = unfiltered[0].points.at(-1)!;
          narrowClock = {
            windows, laggingSide: leadingSide === 0 ? 1 : 0, exhaustion,
            exhaustedGoldenWindow: leadingSide === 0 && pointCounts[0] < pointCounts[1]
              ? { start: max(start, finalGolden - setup), end: min(end, finalGolden + hold) }
              : undefined,
          };
        }
        if (offset < 0n && filteredSide === 0 && lag > width && matchingApertures &&
            pointCounts[0] === pointCounts[1] + 1 &&
            commonPoints.every((point, index) =>
              point < unfiltered[0].points[index + 1] &&
              point + hold >= unfiltered[0].points[index + 1] - setup)) {
          // The first secondary opening spans to the next golden close when
          // there is another secondary sample. The first golden window is
          // skipped, and subsequent comparisons use the full golden windows.
          const holdBoth = commonPoints.length === 1;
          const closingEdge = holdBoth ? commonPoints[0] : unfiltered[0].points[1];
          const windows = [
            { start: max(start, commonPoints[0] - setup), end: min(end, closingEdge + hold) },
            ...unfiltered[0].points.slice(2, commonPoints.length).map(point =>
              ({ start: max(start, point - setup), end: min(end, point + hold) })),
          ];
          if (windows.every(window => window.start < window.end)) {
            narrowClock = {
              windows, laggingSide: 1, holdBoth,
              referenceOpening: holdBoth ? undefined : unfiltered[0].points[1] - setup,
              exhaustion: strobeExhaustion(1, commonPoints.at(-1)!, end),
            };
          }
        }
        if (countDifference <= 1 &&
            distance > 0n && (distance * 2n < width || continuousHalfWidth) && matchingApertures) {
          const windows = commonPoints.map((_, index) => {
            const golden = unfiltered[0].points[index];
            const secondary = unfiltered[1].points[index];
            let opening = (leadingSide === 0 && index > 0 ? golden : max(golden, secondary)) - setup;
            if (continuousHalfWidth && filteredSide !== leadingSide) {
              if (leadingSide === 1) opening = secondary;
              else if (index === 0) opening = golden;
            }
            return {
              start: max(start, opening),
              end: min(end, min(golden, secondary) + hold),
            };
          });
          const goldenCycle = triggers[0];
          if (offset < 0n && leadingSide === 0 && filteredSide === 0 && "periodFs" in goldenCycle) {
            const cycleClose = unfiltered[0].points[0] + BigInt(goldenCycle.widthFs ?? "0");
            // The first golden cycle stays open through its periodic close.
            const boundary = min(windows[1]?.start ?? end, windows[0].start + width);
            windows[0].end = max(windows[0].end, min(boundary, cycleClose));
          }
          if (windows.every(window => window.start < window.end)) {
            const last = commonPoints.length - 1;
            const golden = unfiltered[0].points[last];
            const secondary = unfiltered[1].points[last];
            const secondaryEndsFirst = offset < 0n && missingClockSide === 1 && leadingSide === 0;
            const referenceReopens = continuousHalfWidth && leadingSide === 1 && missingClockSide === 0;
            const cycleRule = triggers[1];
            overlappingClockTail = {
              windows,
              finalPair: !countDifference && offset > 0n && leadingSide === 1 ? {
                referenceAtSelectionEnd: golden === end,
                secondaryEdgeAtOpening: golden - setup === secondary,
              } : undefined,
              exhaustion: countDifference ? {
                side: missingClockSide, lastEdge: commonPoints[last],
                pendingFrom: max(start, min(golden, secondary) - setup),
                referenceOpening: referenceReopens ? windows[last].start : max(start, golden - setup),
                hold, heldThrough: min(end, max(golden, secondary) + hold),
                secondaryOpening: secondaryEndsFirst ? secondary - setup : undefined,
                cycleClose: secondaryEndsFirst && filteredSide === 1 && "periodFs" in cycleRule
                  ? golden + BigInt(cycleRule.widthFs ?? "0") : undefined,
                referenceReopens,
              } : undefined,
            };
          }
        }
      }
      const clockTail = pointCounts[0] !== pointCounts[1] && alignedPrefix && commonPoints.length &&
        filteredSide !== undefined && retainedPoints?.length === pointCounts[filteredSide] &&
        commonPoints.every(point => {
          const left = unfiltered[0].clockIntervals.get(point);
          const right = unfiltered[1].clockIntervals.get(point);
          return left && right && left.start === right.start && left.end === right.end;
        }) &&
        continuouslyEnabled
        ? { side: missingClockSide, lastEdge: commonPoints.at(-1)! }
        : undefined;
      let separatedClock: {
        referenceWindows: TimeWindow[];
        candidateWindows: TimeWindow[];
        touching: boolean;
        exhaustion?: ReturnType<typeof strobeExhaustion>;
      } | undefined;
      if (offset > 0n && continuouslyEnabled && filteredSide === 1 && retainedPoints?.length === pointCounts[1] &&
          pointCounts[0] > 0 && pointCounts[0] <= pointCounts[1] && "clock" in rules[1]) {
        const [referenceWindows, candidateWindows] = unfiltered.map(({ clockIntervals }) => [...clockIntervals.values()]);
        // The next secondary strobe can close a held difference at the
        // selection boundary, even when its edge is at that boundary.
        if (candidateWindows.length + 1 === pointCounts[1] && unfiltered[1].points.at(-1) === end) {
          const opening = max(start, end - BigInt(rules[1].setupFs ?? "0"));
          if (opening < end) candidateWindows.push({ start: opening, end });
        }
        const separation = referenceWindows[0] && candidateWindows[0]
          ? referenceWindows[0].start - candidateWindows[0].end : -1n;
        if (separation >= 0n && referenceWindows.length === pointCounts[0] &&
            candidateWindows.length === pointCounts[1] && referenceWindows.every((window, index) =>
            window.start - candidateWindows[index].end === separation &&
            (!candidateWindows[index + 1] || window.start < candidateWindows[index + 1].start &&
              window.end <= candidateWindows[index + 1].end))) {
          const exhaustion = pointCounts[0] < pointCounts[1]
            ? strobeExhaustion(0, unfiltered[0].points.at(-1)!, end)
            : undefined;
          separatedClock = { referenceWindows, candidateWindows, touching: separation === 0n, exhaustion };
        }
      }
      let sparseClock: {
        exhaustion?: ReturnType<typeof strobeExhaustion>;
        subsequentExhaustion?: ReturnType<typeof strobeExhaustion>;
        single?: { window: TimeWindow; heldThrough: bigint; side: 0 | 1 };
        heldWindows?: TimeWindow[];
        firstWindowEnd?: bigint;
        pulseWindows?: ClockPulseWindow[];
        goldenEndsFirst?: boolean;
        shifted?: {
          retained: TimeWindow[];
          peer: TimeWindow[];
          first: TimeWindow;
          firstAtSecondEdge: boolean;
        };
      } | undefined;
      if (offset && filteredSide !== undefined && retainedPoints?.length && continuouslyEnabled &&
          commonPoints.every((point, index) =>
            point - offsets[missingClockSide] === unfiltered[1 - missingClockSide].points[index] - offsets[1 - missingClockSide])) {
        const peer = unfiltered[1 - filteredSide];
        const filtered = unfiltered[filteredSide];
        const firstIndex = filtered.points.indexOf(retainedPoints[0]);
        const correspondingPoint = peer.points[firstIndex];
        const peerWindow = peer.clockIntervals.get(correspondingPoint);
        const filteredWindow = filtered.clockIntervals.get(retainedPoints[0]);
        if (firstIndex >= 0 && firstIndex <= 1 && peerWindow && filteredWindow &&
            retainedPoints.length < filtered.points.length &&
            max(peerWindow.start, filteredWindow.start) < min(peerWindow.end, filteredWindow.end)) {
          const retained = retainedPoints.flatMap(point => {
            const window = filtered.clockIntervals.get(point);
            return window ? [window] : [];
          });
          if (retained.length === retainedPoints.length) {
            const peerSide: 0 | 1 = filteredSide === 0 ? 1 : 0;
            const shorter = retainedPoints.length < peer.points.length ? filteredSide : peerSide;
            const lastRawEdge = unfiltered[shorter].points.at(-1)!;
            const lastPairEdge = shorter === filteredSide ? retainedPoints.at(-1)! : lastRawEdge;
            const exhausted = retainedPoints.length !== peer.points.length;
            sparseClock = {
              exhaustion: exhausted ? strobeExhaustion(shorter, lastRawEdge, end) : undefined,
              subsequentExhaustion: exhausted ? strobeExhaustion(shorter, lastPairEdge, end) : undefined,
              shifted: {
                retained,
                peer: [...peer.clockIntervals.values()],
                first: {
                  start: firstIndex === 0 ? max(peerWindow.start, filteredWindow.start) : filteredWindow.start,
                  end: min(peerWindow.end, filteredWindow.end),
                },
                firstAtSecondEdge: firstIndex === 1,
              },
            };
          }
        }
      }
      if (filteredSide !== undefined && retainedPoints?.length && retainedPoints.length < pointCounts[filteredSide] &&
          continuouslyEnabled && alignedPrefix && commonPoints.length) {
        const peer: 0 | 1 = filteredSide === 0 ? 1 : 0;
        const peerClock = unfiltered[peer];
        const shorter = retainedPoints.length < peerClock.points.length ? filteredSide : peer;
        const exhaustion = retainedPoints.length === peerClock.points.length ? undefined :
          strobeExhaustion(shorter, unfiltered[shorter].points.at(-1)!, end);
        sparseClock = { exhaustion };
        const lastRetained = retainedPoints.at(-1)!;
        if ((retainedPoints.length > 1 || retainedPoints[0] !== peerClock.points[0]) &&
            retainedPoints.length < peerClock.points.length &&
            lastRetained !== unfiltered[filteredSide].points.at(-1)) {
          // The first signal pair starts with the raw clock iterator. Later
          // pairs in this group start with its retained cycle schedule.
          sparseClock.subsequentExhaustion = strobeExhaustion(filteredSide, lastRetained, end);
        }
        const [first, following] = peerClock.points;
        const from = unfiltered[filteredSide].clockIntervals.get(first);
        const to = peerClock.clockIntervals.get(first);
        const peerRule = rules[peer];
        if (retainedPoints.length === 1 && retainedPoints[0] === first && following !== undefined &&
            from && to && from.start === to.start && from.end === to.end && "clock" in peerRule) {
          sparseClock.single = {
            window: from,
            heldThrough: min(end, following + BigInt(peerRule.holdFs ?? "0")),
            side: filteredSide,
          };
        }
        const firstRetained = retainedPoints[0];
        const firstRetainedWindow = unfiltered[filteredSide].clockIntervals.get(firstRetained);
        const peerWindow = peerClock.clockIntervals.get(firstRetained);
        const firstAligned = firstRetained === first;
        if (!sparseClock.single && (firstAligned || firstRetained === following) &&
            firstRetainedWindow && peerWindow && firstRetainedWindow.start === peerWindow.start &&
            firstRetainedWindow.end === peerWindow.end && "clock" in peerRule) {
          const golden = unfiltered[0];
          const goldenPoints = filteredSide === 0 ? retainedPoints : golden.points;
          const startIndex = filteredSide === 1 && !firstAligned ? 1 : 0;
          const stopIndex = Math.min(Math.max(startIndex + 1, retainedPoints.length), peerClock.points.length);
          sparseClock.goldenEndsFirst = filteredSide === 1 && retainedPoints.length > peerClock.points.length;
          const hold = BigInt(peerRule.holdFs ?? "0");
          sparseClock.pulseWindows = goldenPoints.slice(startIndex, stopIndex).flatMap<ClockPulseWindow>((point, index) => {
            const span = golden.clockIntervals.get(point);
            if (!span) return [];
            if (firstAligned && index === 0) return [{ ...span, mode: "aligned" }];
            if (filteredSide === 1 && retainedPoints.length === 1)
              return [{ ...span, mode: "opening", heldEnd: span.end }];
            if (filteredSide === 1) return [{ ...span, mode: "goldenWindow" }];
            const closingPoint = peerClock.points[Math.min(index + 1, peerClock.points.length - 1)];
            return [{ ...span, mode: "opening", heldEnd: min(end, closingPoint + hold) }];
          });
        }
        if (!sparseClock.single && (firstRetained === first || firstRetained === following) &&
            firstRetainedWindow && peerWindow && firstRetainedWindow.start === peerWindow.start &&
            firstRetainedWindow.end === peerWindow.end && "clock" in peerRule) {
          const lastPeer = peerClock.points.length - 1;
          const peerEnd = (index: number) =>
            min(end, peerClock.points[Math.min(index, lastPeer)] + BigInt(peerRule.holdFs ?? "0"));
          const heldWindows: TimeWindow[] = [];
          if (filteredSide === 0) {
            // The golden strobe reopens the held mismatch on alternating pairs.
            const pairs = Math.min(retainedPoints.length, peerClock.points.length + 1);
            for (let index = 0; index < pairs; index += 2) {
              const span = unfiltered[0].clockIntervals.get(retainedPoints[index]);
              if (span) heldWindows.push({ start: span.start, end: peerEnd(index + 1) });
            }
          } else if (firstRetained === first) {
            heldWindows.push({ start: firstRetainedWindow.start, end: peerEnd(retainedPoints.length) });
          } else {
            const count = Math.min(Math.max(2, retainedPoints.length), peerClock.points.length);
            for (let index = 1; index < count; index++) {
              const span = peerClock.clockIntervals.get(peerClock.points[index]);
              if (span) heldWindows.push(span);
            }
          }
          sparseClock.heldWindows = heldWindows;
          sparseClock.firstWindowEnd = firstRetainedWindow.end;
        }
      }
      const condition = intersectWindows(conditions[0], conditions[1]);
      const laggingEnabledClock = offset < 0n && filteredSide === 0 && !continuouslyEnabled &&
        retainedPoints?.length === pointCounts[0] && commonPoints.length &&
        "clock" in rules[0] && "clock" in rules[1] &&
        BigInt(rules[0].setupFs ?? "0") === BigInt(rules[1].setupFs ?? "0") &&
        BigInt(rules[0].holdFs ?? "0") === BigInt(rules[1].holdFs ?? "0") &&
        interruptions.every(changes => !changes.size)
        ? laggingEnabledClockPlan(unfiltered[0], unfiltered[1], conditions[1],
          BigInt(rules[0].setupFs ?? "0"), BigInt(rules[0].holdFs ?? "0"), end,
          enable.traces[1].at(-1)?.active === true)
        : undefined;
      const leadingEnabledClock = offset > 0n && filteredSide === 1 && !continuouslyEnabled &&
        retainedPoints?.length === pointCounts[1] && commonPoints.length &&
        conditions[0].length === 1 && conditions[0][0].start === start && conditions[0][0].end === end &&
        "clock" in rules[0] && "clock" in rules[1] &&
        BigInt(rules[0].setupFs ?? "0") === BigInt(rules[1].setupFs ?? "0") &&
        BigInt(rules[0].holdFs ?? "0") === BigInt(rules[1].holdFs ?? "0") &&
        interruptions.every(changes => !changes.size)
        ? leadingEnabledClockPlan(unfiltered[0], unfiltered[1], conditions[1],
          BigInt(rules[0].setupFs ?? "0"), BigInt(rules[0].holdFs ?? "0"), end,
          enable.traces[1].at(-1)?.active === true)
        : undefined;
      let pairedEnabledWindows: TimeWindow[] | undefined;
      if (offset > 0n && filteredSide === 1 && conditions.every(gates => gates.length > 0 &&
          (gates.length > 1 || gates[0].start > start || gates[0].end < end)) &&
          retainedPoints?.length === pointCounts[1] && "clock" in rules[0] && "clock" in rules[1] &&
          unfiltered[1].points[0] < unfiltered[0].points[0] &&
          pointCounts[0] <= pointCounts[1] && pointCounts[0] + 1 >= pointCounts[1]) {
        const [golden, secondary] = unfiltered.map(({ clockIntervals }) => [...clockIntervals.values()]);
        // An enabled secondary strobe can pair with the following golden one
        // when the intervening strobes on both sides are disabled.
        if (golden.length === secondary.length && (golden.length > 0 || !condition.length) &&
            golden.every((window, index) => {
          const peer = secondary[index];
          return peer.start < window.start && window.start <= peer.end && peer.end <= window.end &&
            (index === 0 || peer.start >= golden[index - 1].end);
        })) {
          pairedEnabledWindows = golden.map((window, index) => ({
            start: window.start, end: secondary[index].end,
          })).filter(window => window.start < window.end);
        }
      }
      const complementaryGates = (gates: TimeWindow[], from: bigint, to: bigint) => {
        gates.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
        return gates[0]?.start === from && gates.at(-1)?.end === to &&
          gates.every((gate, index) => index === 0 || gates[index - 1].end === gate.start);
      };
      const complementary = complementaryGates(conditions.flat(), start, end);
      const complementaryClockGates = complementary && alignedPrefix && interruptions.every(changes => !changes.size);
      let shiftedComplementaryClockGates = false;
      if (offset !== 0n && start > max(0n, offset) && interruptions.every(changes => !changes.size) &&
          commonPoints.every((point, index) =>
            point - offsets[missingClockSide] === unfiltered[1 - missingClockSide].points[index] - offsets[1 - missingClockSide])) {
        const from = max(start, start - offset);
        const to = min(end, end - offset);
        const localGates = conditions.flatMap((gates, side) => gates.flatMap(gate => {
          const opening = max(from, gate.start - offsets[side]);
          const closing = min(to, gate.end - offsets[side]);
          return opening < closing ? [{ start: opening, end: closing }] : [];
        }));
        shiftedComplementaryClockGates = complementaryGates(localGates, from, to);
      }
      const complementaryClocks = complementaryClockGates && unfiltered.every(clock => clock.clockIntervals.size);
      const enabledFilterPoints = filteredSide !== undefined && offset === 0n && complementaryClocks
        ? unfiltered[filteredSide].enabled : undefined;
      // On complementary gates the filter may retain only clocks that the gate
      // already disables. The exhausted cursor still reports the last raw edge.
      const mutedClockSide = enabledFilterPoints && !enabledFilterPoints.some(point => accepted!.has(point))
        ? filteredSide : undefined;
      const cycleFilter = filteredSide === undefined ? undefined : triggers[filteredSide];
      const retainedAlternatingClock = (offset === 0n && complementaryClockGates || shiftedComplementaryClockGates) &&
        filteredSide !== undefined && cycleFilter && "periodFs" in cycleFilter
        ? retainedAlternatingClockPlan(unfiltered[filteredSide], unfiltered[1 - filteredSide], filteredSide === 0 ? 0 : 1,
          conditions[filteredSide], accepted!, BigInt(cycleFilter.periodFs))
        : undefined;
      let alternatingClock: {
        first: TimeWindow; shorterClose?: { holdEnd: bigint; firstEnd: bigint };
        second?: TimeWindow & { sample: bigint };
        exhaustion?: ReturnType<typeof strobeExhaustion>;
        retainedExhaustion?: ReturnType<typeof strobeExhaustion>;
      } | undefined;
      if (filteredSide !== undefined && complementaryClocks &&
          (retainedPoints?.length === pointCounts[filteredSide] ||
            enabledFilterPoints?.every(point => accepted!.has(point)))) {
        const earlierSide = conditions[0][0].start < conditions[1][0].start ? 0 : 1;
        const laterSide = 1 - earlierSide;
        const earlier = [...unfiltered[earlierSide].clockIntervals.values()];
        const later = [...unfiltered[laterSide].clockIntervals.values()];
        const opening = later[0].start;
        const closingGate = conditions[laterSide].find(gate => gate.start <= opening && opening < gate.end)!;
        const shorter: 0 | 1 = unfiltered[0].clockIntervals.size < unfiltered[1].clockIntervals.size ? 0 : 1;
        const unequal = earlier.length !== later.length;
        const exhaustion = unequal ? strobeExhaustion(shorter, unfiltered[shorter].points.at(-1)!, end) : undefined;
        const retainedExhaustion = unequal
          ? strobeExhaustion(shorter, [...unfiltered[shorter].clockIntervals.keys()].at(-1)!, end)
          : undefined;
        const interleaved = earlier.length >= later.length && later.every((window, index) =>
          earlier[index].end < window.start && (!earlier[index + 1] || window.end <= earlier[index + 1].start));
        if (interleaved) {
          const close = later[1] ? earlier[1].end : earlier[1] ? closingGate.end : earlier[0].end;
          alternatingClock = { first: { start: opening, end: close }, exhaustion, retainedExhaustion };
          if (earlier[1] && !later[1]) {
            alternatingClock.shorterClose = { holdEnd: later[0].end, firstEnd: earlier[0].end };
          } else if (later[1]) {
            const secondOpening = later[1].start;
            const secondGate = conditions[laterSide].find(gate => gate.start <= secondOpening && secondOpening < gate.end)!;
            const secondPoint = [...unfiltered[laterSide].clockIntervals.keys()][1];
            const laterRule = rules[laterSide];
            const clipped = "clock" in laterRule && secondOpening > secondPoint - BigInt(laterRule.setupFs ?? "0");
            alternatingClock.second = {
              start: earlierSide === 0 ? secondGate.start : secondOpening,
              end: earlier[2] ? later[1].end : earlier[1].end,
              sample: earlierSide === 0 && !clipped ? earlier[1].end : secondOpening,
            };
          }
        }
      }
      const lateEnabledClock = offset === 0n && alignedPrefix && filteredSide !== undefined &&
        interruptions.every(changes => !changes.size || start === 0n && changes.size === 1 && changes.has(start))
        ? lateEnabledClockPlan(unfiltered, conditions, filteredSide, accepted!, start, end) : undefined;
      const earlyEnabledClock = offset === 0n && alignedPrefix && filteredSide !== undefined &&
        interruptions.every(changes => !changes.size || start === 0n && changes.size === 1 && changes.has(start))
        ? earlyEnabledClockPlan(unfiltered, conditions, filteredSide, accepted!, start, end) : undefined;
      if (!independentlyGatedPoints && !independentlyGatedApertures && !matchingPoints && !initialPeriods && !unequalPeriods &&
          !clockTail && !sparseClock && !alternatingClock && !retainedAlternatingClock &&
          !lateEnabledClock && !earlyEnabledClock && !separatedClock && !narrowClock &&
          !overlappingClockTail && !pairedEnabledWindows && !laggingEnabledClock && !leadingEnabledClock &&
          emptyClockSide === undefined && mutedClockSide === undefined &&
          (filteredSide === undefined || pointCounts[0] !== pointCounts[1]))
        throw Error("Different strobe windows require a Verdi nCompare rule.");
      const sharedEnables = conditions[0].length === conditions[1].length &&
        conditions[0].every((gate, at) => gate.start === conditions[1][at].start &&
          gate.end === conditions[1][at].end);
      const differentClockEnables = filteredSide !== undefined && (!matchingPoints || condition.length > 0) &&
        unfiltered[0].points.some((point, at) =>
          unfiltered[0].clockIntervals.has(point) !== unfiltered[1].clockIntervals.has(unfiltered[1].points[at]));
      let shiftedWindows = unequalPeriods?.windows;
      let emptyClockExhaustion: ReturnType<typeof strobeExhaustion> | undefined;
      let exhaustedClockSide: 0 | 1 | undefined;
      const availableWindows: [TimeWindow[], TimeWindow[]] = [[], []];
      const peerClockStarts: [bigint[], bigint[]] = [[], []];
      const extendedStarts = new Map<bigint, bigint>();
      const skippedWindows: [TimeWindow[], TimeWindow[]] = [[], []];
      const unavailableClockSide = emptyClockSide ?? mutedClockSide;
      if (unavailableClockSide !== undefined) {
        shiftedWindows = [];
        const peer = 1 - unavailableClockSide;
        const { enabled, points } = unfiltered[peer];
        const activeAtEnd = points.at(-1) === end && enable.traces[peer].at(-1)?.active;
        if (enabled.length || activeAtEnd)
          emptyClockExhaustion = strobeExhaustion(unavailableClockSide, unfiltered[unavailableClockSide].points.at(-1) ?? start, end);
      } else if (alternatingClock || retainedAlternatingClock || lateEnabledClock || earlyEnabledClock || separatedClock || leadingEnabledClock) {
        shiftedWindows = [];
      } else if (narrowClock) {
        shiftedWindows = narrowClock.windows;
      } else if (overlappingClockTail) {
        shiftedWindows = overlappingClockTail.windows;
      } else if (pairedEnabledWindows) {
        shiftedWindows = pairedEnabledWindows;
      } else if (laggingEnabledClock) {
        shiftedWindows = laggingEnabledClock.windows;
      } else if (clockTail) {
        shiftedWindows = unfiltered[clockTail.side].intervals;
      } else if (sparseClock?.single) {
        shiftedWindows = [sparseClock.single.window];
      } else if (sparseClock && !matchingPoints) {
        shiftedWindows = [];
      } else if (filteredSide !== undefined && (!matchingPoints || differentClockEnables)) {
        shiftedWindows = [];
        for (const [at, referencePoint] of unfiltered[0].points.entries()) {
          const points = [referencePoint, unfiltered[1].points[at]] as const;
          const [referenceWindow, candidateWindow] = points.map((time, side) => unfiltered[side].clockIntervals.get(time));
          const acceptedPair = accepted!.has(points[filteredSide]);
          if (differentClockEnables) {
            const referenceAvailable = Boolean(referenceWindow) && (filteredSide === 1 || acceptedPair);
            const candidateAvailable = Boolean(candidateWindow) && (filteredSide === 0 || acceptedPair);
            for (const side of [0, 1] as const) {
              const available = side === 0 ? referenceAvailable : candidateAvailable;
              const span = side === 0 ? referenceWindow : candidateWindow;
              const peer = rules[1 - side];
              if (available && span && "clock" in peer) {
                availableWindows[side].push(span);
                peerClockStarts[side].push(points[1 - side] - BigInt(peer.setupFs ?? "0"));
              }
            }
            if (referenceAvailable !== candidateAvailable) {
              exhaustedClockSide ??= referenceAvailable ? 1 : 0;
              for (const side of [0, 1] as const) {
                const rule = rules[side];
                if (!("clock" in rule)) continue;
                // Until the peer advances, data can still be pending in its clock window.
                skippedWindows[side].push({
                  start: max(start, points[side] - BigInt(rule.setupFs ?? "0")),
                  end: min(end, points[side] + BigInt(rule.holdFs ?? "0")),
                });
              }
            }
            if (!referenceAvailable || !candidateAvailable) continue;
          } else if (!acceptedPair) {
            if (referenceWindow) skippedWindows[0].push(referenceWindow);
            if (candidateWindow) skippedWindows[1].push(candidateWindow);
            continue;
          }
          if (!referenceWindow || !candidateWindow) continue;
          const from = max(referenceWindow.start, candidateWindow.start);
          const to = min(referenceWindow.end, candidateWindow.end);
          if (from >= to) throw Error("Nonoverlapping shifted clock windows require Verdi nCompare.");
          const filteredWindow = filteredSide === 0 ? referenceWindow : candidateWindow;
          const skipped = skippedWindows.some(windows => windows.length > 0);
          const previous = shiftedWindows.at(-1);
          if (!skipped && previous && filteredSide === 1 && referenceWindow.start < from &&
              condition.some(gate => gate.start <= previous.start && gate.end >= to))
            extendedStarts.set(from, referenceWindow.start);
          const exhaustedWindow = exhaustedClockSide === 0 ? referenceWindow :
            exhaustedClockSide === 1 ? candidateWindow : undefined;
          shiftedWindows.push({
            start: exhaustedWindow?.start ?? (skipped ? min(from, filteredWindow.start) : from),
            end: to,
          });
        }
      }
      const filterTiming = (samples: ClockSamples, include: boolean, scale: bigint) => {
        const times = samples.sampleTimes!.filter(time => accepted!.has(time) === include);
        return { ...samples, ticks: times.map(time => time / scale), sampleTimes: times };
      };
      const filterLostSamples = shiftedWindows ? skippedWindows.some(windows => windows.length > 0) :
        accepted && unfiltered.some(window => window.enabled.some(time => !accepted.has(time)));
      const exhaustionSide = filterLostSamples ? exhaustedClockSide ?? filteredSide : undefined;
      const filterExhaustion = exhaustionSide === undefined ? undefined :
        strobeExhaustion(exhaustionSide, unfiltered[exhaustionSide].points.at(-1) ?? start, end);
      // With aligned clocks, one side's enable can exhaust its strobe sequence
      // even when the paired strobes saw equal data.
      const unpairedEnabledClock = offset === 0n && matchingPoints && !sharedEnables &&
        differentClockEnables && shiftedWindows !== undefined;
      const canPlanPulses = unpairedEnabledClock &&
        interruptions.every(changes => !changes.size || start === 0n && changes.size === 1 && changes.has(start));
      const pulsePlan = canPlanPulses
        ? reopenedClockPulsePlan(unfiltered[0], unfiltered[1], conditions, start, end) : undefined;
      const alignedPulsePlan = pulsePlan && filteredSide !== undefined &&
        (retainedPoints?.length === pointCounts[filteredSide] || filteredSide === pulsePlan.side &&
          unfiltered[filteredSide].enabled.every(point => accepted!.has(point))) ? pulsePlan : undefined;
      const reopenedClockPulses = alignedPulsePlan ?? (canPlanPulses && filteredSide === 1
        ? reopenedClockPulsePlan(unfiltered[0], unfiltered[1], conditions, start, end, accepted) : undefined);
      const filterEmpty = filterExhaustion && (shiftedWindows ? !shiftedWindows.length :
        !unfiltered.some(window => window.enabled.some(time => accepted!.has(time))));
      const [left, right] = accepted && !shiftedWindows ? rules.map((_, side) =>
        clockWindows(side, filterTiming(timing[side]!, true, scales[side])))
        : unfiltered;
      let disjoint: readonly [TimeWindow, TimeWindow] | undefined;
      let disjointSampleTimes: readonly [bigint, bigint] | undefined;
      let disjointExhaustion: typeof filterExhaustion;
      if (shiftedWindows && !shiftedWindows.length && availableWindows.every(windows => windows.length === 1)) {
        const referenceWindow = availableWindows[0][0];
        const candidateWindow = availableWindows[1][0];
        if (referenceWindow.end < candidateWindow.start || candidateWindow.end < referenceWindow.start) {
          disjoint = [referenceWindow, candidateWindow];
          disjointSampleTimes = referenceWindow.start < candidateWindow.start
            ? [min(referenceWindow.end, max(referenceWindow.start, peerClockStarts[0][0])), candidateWindow.start]
            : [referenceWindow.start, min(candidateWindow.end, max(candidateWindow.start, peerClockStarts[1][0]))];
        }
      }
      if (accepted && filteredSide !== undefined && !shiftedWindows && !sharedEnables && !filterEmpty) {
        const separate = unfiltered.map(({ intervals, points }, side) => {
          if (intervals.length === 1) return intervals[0];
          if (intervals.length) return undefined;
          const trace = enable.traces[side];
          const pulse = trace.find((edge, index) => edge.active && trace[index + 1]?.time === edge.time);
          if (pulse && points.includes(pulse.time)) return { start: pulse.time, end: pulse.time };
          return undefined;
        });
        const [referenceWindow, candidateWindow] = separate;
        if (!referenceWindow || !candidateWindow ||
            (referenceWindow.end >= candidateWindow.start && candidateWindow.end >= referenceWindow.start))
          throw Error("Clock-filtered periodic triggers with overlapping condition windows require Verdi nCompare.");
        if ([left, right][filteredSide].enabled.length ||
            separate[filteredSide]!.start === separate[filteredSide]!.end && accepted.has(separate[filteredSide]!.start))
          disjoint = [referenceWindow, candidateWindow];
        else disjointExhaustion = filterExhaustion;
      }
      const discarded = filterExhaustion && sharedEnables
        ? clockWindows(0, filterTiming(timing[0]!, false, scales[0])).intervals
        : [];
      const singleEnable = conditions.every(windows => windows.length === 1);
      const hasSample = (side: typeof left) => side.enabled.length || singleEnable &&
        (side.leadingBoundary !== undefined || side.trailingBoundary !== undefined);
      const isolatedSide = isolatedEnables[0] !== undefined ? 0 : isolatedEnables[1] !== undefined ? 1 : undefined;
      const empty = isolatedSide ?? (!hasSample(left) ? 0 : !hasSample(right) ? 1 : undefined);
      let exhausted: Omit<ConditionExhaustion, "pair" | "window"> | undefined =
        emptyClockExhaustion ?? (disjoint ? undefined : filterEmpty ? filterExhaustion : disjointExhaustion);
      let heldSpan: ReturnType<typeof heldStrobeSpan>;
      const exhaustedAt = async (side: 0 | 1, at: bigint) => {
        if (offset && "periodFs" in rules[side] && at === start && enable.traces[side][0]?.active)
          at = await enable.openingBeforeSelection[side]();
        return strobeExhaustion(side, at, end);
      };
      const fallingBoundary = left.trailingBoundary !== undefined || right.trailingBoundary !== undefined;
      const boundaryPair = empty === undefined && singleEnable && fallingBoundary &&
        (!left.leadingBoundary && !right.leadingBoundary || left.trailingBoundary !== right.trailingBoundary);
      const sameEnabledPoints = left.enabled.length === right.enabled.length &&
        left.enabled.every((sample, at) => sample === right.enabled[at]);
      const samePositiveWindows = sameEnabledPoints &&
        left.intervals.length === right.intervals.length &&
        left.intervals.every((span, at) => span.start === right.intervals[at].start && span.end === right.intervals[at].end);
      const sharedIntervals = intersectWindows(left.intervals, right.intervals);
      // Synchronous enabled edges share the shorter of the two hold windows.
      const unequalClockHold = nativePairLimit !== undefined && offset === 0n &&
        referenceScale === candidateScale && filteredSide === undefined && matchingPoints && sameEnabledPoints &&
        sharedIntervals.length > 0 && !samePositiveWindows &&
        rules.every(rule => "clock" in rule && BigInt(rule.setupFs ?? "0") === 0n &&
          BigInt(rule.holdFs ?? "0") > 0n && BigInt(rule.sampleFs ?? "0") === 0n);
      let retainedCommonApertures: TimeWindow[] | undefined;
      let retainedClockClose: { side: 0 | 1; lastSample: bigint; lastAperture: TimeWindow } | undefined;
      let clockGapExhaustion: { side: 0 | 1; aperture: TimeWindow; close: bigint; reopen: bigint; referenceHoldEnd: bigint } | undefined;
      let retainedTerminalClock: { stop: bigint; sample?: bigint; earlierClose?: bigint } | undefined;
      let retainedClockOpeningOnly = false;
      let skippedSecondaryEdge = false;
      let staggeredClockReopen: {
        prefix: TimeWindow;
        prefixClose: bigint;
        lateSide: 0 | 1;
        opening: bigint;
        resumed: TimeWindow[];
        commonCloses: bigint[];
      } | undefined;
      const alignedClockHolds = nativePairLimit !== undefined && offset === 0n &&
        referenceScale === candidateScale && filteredSide === undefined && matchingPoints &&
        rules.every(rule => "clock" in rule && BigInt(rule.setupFs ?? "0") === 0n &&
          BigInt(rule.holdFs ?? "0") > 0n && BigInt(rule.sampleFs ?? "0") === 0n);
      if (alignedClockHolds && conditions.every(gates => gates.length === 2 && gates[1].end === end) &&
          conditions[0][0].end === conditions[1][0].end && conditions[0][1].start !== conditions[1][1].start &&
          "clock" in rules[0] && "clock" in rules[1]) {
        const [prefix] = sharedIntervals;
        const close = conditions[0][0].end;
        const lateSide = conditions[0][1].start > conditions[1][1].start ? 0 : 1;
        const opening = conditions[lateSide][1].start;
        const terminal = left.points.at(-1) === end && enable.traces.every(trace => trace.at(-1)?.active);
        const [early, late] = (lateSide === 0 ? [right, left] : [left, right]).map(({ enabled }) =>
          terminal ? [...enabled.slice(1), end] : enabled.slice(1));
        const lead = early.length - late.length;
        if (prefix && prefix.end < close && left.enabled[0] === prefix.start && right.enabled[0] === prefix.start &&
            early[0] >= close && late.length > 0 && (lead === 1 || lateSide === 0 && lead === 2) &&
            late.every((sample, index) => sample === early[index + lead]) &&
            sharedIntervals.length === 1 + late.length - Number(terminal)) {
          const referenceHold = BigInt(rules[0].holdFs ?? "0");
          const candidateHold = BigInt(rules[1].holdFs ?? "0");
          const earlyHold = lateSide === 0 ? candidateHold : referenceHold;
          const commonHold = min(referenceHold, candidateHold);
          const commonCloses = late.map(sample => min(end, sample + commonHold));
          const resumed = late.map((sample, index) => ({
            start: sample,
            end: lead === 2 ? min(end, early[index + 1] + earlyHold) :
              index === late.length - 1 ? commonCloses[index] : min(end, sample + earlyHold),
          }));
          retainedCommonApertures = [prefix];
          staggeredClockReopen = {
            prefix, lateSide, opening, resumed, commonCloses,
            prefixClose: min(opening, early[0] + earlyHold),
          };
          clippedClockExhaustion = strobeExhaustion(lateSide, late.at(-1)!, end);
        }
      }
      if (alignedClockHolds && !staggeredClockReopen && conditions.every(gates => gates.length > 0) && sharedIntervals.length === 1) {
        const [aperture] = sharedIntervals;
        const close = conditions[0][0].end;
        const closedSide = conditions[0].length === 1 && conditions[1].length === 2 ? 0 :
          conditions[1].length === 1 && conditions[0].length === 2 ? 1 : undefined;
        // Until the next eligible clock edge, a reopened gate still has
        // only the cursor from its first opening.
        let side: 0 | 1 | undefined = closedSide;
        if (conditions.every(gates => gates.length === 2 && gates[1].end === end)) {
          if (left.enabled.length === 1 && right.enabled.length > 1 && right.enabled.at(-1)! < conditions[0][1].start)
            side = 0;
          else if (right.enabled.length === 1 && left.enabled.length > 1 && left.enabled.at(-1)! < conditions[1][1].start)
            side = 1;
        }
        if (side !== undefined && conditions[1][0].end === close) {
          const [closed, reopened] = side === 0 ? [left, right] : [right, left];
          // A clock edge at the selection end has no hold interval but can
          // still advance the cursor of the side that reopened.
          const terminalReopen = reopened.points.at(-1) === end &&
            enable.traces[1 - side].at(-1)?.active && !enable.traces[side].at(-1)?.active;
          const extra = terminalReopen ? end : reopened.enabled.length > 1 ? reopened.enabled.at(-1) : undefined;
          const referenceHoldEnd = left.clockIntervals.get(aperture.start)?.end;
          if (closed.enabled.length === 1 && extra !== undefined &&
              closed.enabled[0] === aperture.start && reopened.enabled[0] === aperture.start &&
              aperture.end < close && extra >= conditions[1 - side][1].start && referenceHoldEnd !== undefined) {
            retainedCommonApertures = sharedIntervals;
            clockGapExhaustion = { side, aperture, close, reopen: extra, referenceHoldEnd };
          }
        }
      }
      if (alignedClockHolds && singleEnable && "clock" in rules[0] && "clock" in rules[1]) {
        const shorterSide = left.enabled.length < right.enabled.length ? 0 : 1;
        const shorter = shorterSide === 0 ? left : right;
        const longer = shorterSide === 0 ? right : left;
        const leading = longer.enabled.length - shorter.enabled.length;
        const terminalEdge = left.points.at(-1) === end && enable.traces.every(trace => trace.at(-1)?.active);
        const suffix = conditions.every(gates => gates[0].end === end) && leading > 0 &&
            shorter.enabled.length > 0 && sharedIntervals.length === shorter.enabled.length &&
            shorter.enabled.every((point, index) => point === longer.enabled[index + leading]);
        const previousSelection = windows[index - 1];
        const previousTraces = enables[index - 1]?.traces;
        const sharedClose = previousTraces?.[0]?.find(change => !change.active)?.time;
        let resumedSecondaryEdge: bigint | undefined;
        if (suffix && shorterSide === 0 && leading === 1 && previousSelection && sharedClose !== undefined &&
            previousTraces?.[1]?.find(change => !change.active)?.time === sharedClose &&
            previousTraces.every(trace => trace[0]?.active) &&
            conditions[1][0].start === start && conditions[0][0].start > start) {
          const secondaryOpening = await enable.openingBeforeSelection[1]();
          if (secondaryOpening > sharedClose) {
            resumedSecondaryEdge = timing[1]?.sampleTimes?.find(sample =>
              sample >= secondaryOpening && sample < conditions[0][0].start);
          }
        }
        if (resumedSecondaryEdge !== undefined && previousSelection.end < resumedSecondaryEdge && !terminalEdge) {
          // The resumed selection checks its last edge only for a fresh change.
          const last = sharedIntervals.at(-1)!;
          retainedCommonApertures = sharedIntervals.slice(0, -1);
          retainedClockOpeningOnly = true;
          retainedTerminalClock = { sample: last.start, stop: last.end };
          clippedClockExhaustion = strobeExhaustion(shorterSide, last.start, end);
        } else if (suffix && terminalEdge && (leading === 1 || shorterSide === 0 && leading === 2 && sharedIntervals.length === 1)) {
          retainedClockOpeningOnly = true;
          // A one-edge lead keeps the leading cursor's closing point while the terminal
          // edge is reserved for the exhaustion record.
          retainedCommonApertures = leading === 1 ? sharedIntervals.map(window => ({
            start: window.start,
            end: longer.clockIntervals.get(window.start)?.end ?? window.end,
          })) : sharedIntervals;
          clippedClockExhaustion = strobeExhaustion(shorterSide, end, end);
          if (shorterSide === 0) {
            const earlierClose = leading === 2 ? longer.clockIntervals.get(longer.enabled[1])?.end : undefined;
            retainedTerminalClock = {
              stop: earlierClose === undefined ? end : longer.clockIntervals.get(shorter.enabled[0])?.end ?? sharedIntervals[0].end,
              earlierClose,
            };
          }
        } else if (suffix && (rules[0].holdFs === rules[1].holdFs || resumedSecondaryEdge !== undefined)) {
          // The golden cursor advances through the secondary's prefix before
          // comparing shared apertures. A secondary prefix can exhaust the golden cursor.
          retainedCommonApertures = shorterSide === 0 ? [] : sharedIntervals.slice(0, Math.max(0, sharedIntervals.length - leading));
          clippedClockExhaustion = strobeExhaustion(shorterSide, shorter.enabled.at(-1)!, end);
        } else if (rules[0].holdFs === rules[1].holdFs && conditions.every(gates => gates[0].end === end) && sameEnabledPoints && left.enabled.length > 0 &&
            conditions[1][0].start === start) {
          const [goldenOpening, secondaryOpening] = await Promise.all(conditions.map(([gate], side) =>
            gate.start === start ? enable.openingBeforeSelection[side]() : gate.start));
          const unmatched = timing[1]?.sampleTimes?.find(sample =>
            sample >= secondaryOpening && sample < goldenOpening && sample < start);
          if (unmatched !== undefined) {
            // Carry an unmatched secondary edge from the selected history.
            // An edge between two selections did not advance either cursor.
            skippedSecondaryEdge = previousSelection !== undefined && unmatched > previousSelection.end;
            if (!skippedSecondaryEdge) {
              retainedCommonApertures = [];
              clippedClockExhaustion = strobeExhaustion(0, left.enabled.at(-1)!, end);
            }
          }
        } else if (rules[0].holdFs === rules[1].holdFs && conditions[0][0].end !== conditions[1][0].end) {
          const side = conditions[0][0].end < conditions[1][0].end ? 0 : 1;
          const stopped = side === 0 ? left : right;
          const peer = side === 0 ? right : left;
          const lastAperture = sharedIntervals.at(-1);
          if (lastAperture && stopped.enabled.at(-1) === lastAperture.start &&
              peer.enabled.at(-1)! > lastAperture.start && sharedIntervals.every(window =>
                left.clockIntervals.get(window.start)?.end === window.end &&
                right.clockIntervals.get(window.start)?.end === window.end)) {
            retainedCommonApertures = sharedIntervals;
            retainedClockClose = { side, lastSample: stopped.points.at(-1)!, lastAperture };
          }
        }
      }
      const overlappingClockEnable = options.nativeMaxErrorsPerSignal !== undefined && !skippedSecondaryEdge &&
        !enable.synchronized && filteredSide === undefined && matchingPoints && singleEnable && sameEnabledPoints &&
        sharedIntervals.length === 1 && left.intervals.length === 1 && right.intervals.length === 1 &&
        !left.leadingBoundary && !right.leadingBoundary && !fallingBoundary &&
        "clock" in rules[0] && "clock" in rules[1] &&
        rules[0].setupFs === rules[1].setupFs && rules[0].holdFs === rules[1].holdFs;
      const closingSide = left.trailingBoundary !== undefined && right.trailingBoundary === undefined ? 0 :
        right.trailingBoundary !== undefined && left.trailingBoundary === undefined ? 1 : undefined;
      const orderedClosing = orderedStrobes && singleEnable && closingSide !== undefined &&
        !left.leadingBoundary && !right.leadingBoundary && sharedIntervals.length > 0 &&
        rules.every(rule => "periodFs" in rule && BigInt(rule.widthFs ?? "0") > 0n) &&
        [left, right].every(({ enabled, intervals }) => enabled.length === intervals.length) &&
        (() => {
          const [shorter, longer] = closingSide === 0 ? [left, right] : [right, left];
          return shorter.enabled.length + 1 === longer.enabled.length &&
            shorter.trailingBoundary === longer.enabled.at(-1) &&
            sharedIntervals.length === shorter.intervals.length &&
            shorter.enabled.every((point, index) => point === longer.enabled[index]);
        })();
      const clippedCycle = offset !== 0n && singleEnable && !left.leadingBoundary && !right.leadingBoundary &&
        !fallingBoundary && sameEnabledPoints && left.enabled.length > 0 &&
        rules.every(rule => "periodFs" in rule && BigInt(rule.widthFs ?? "0") > 0n) &&
        left.intervals.length === left.enabled.length && right.intervals.length === right.enabled.length &&
        left.intervals.every((span, at) => max(span.start, right.intervals[at].start) < min(span.end, right.intervals[at].end));
      const closingStrobe = orderedClosing ? left.trailingBoundary ?? right.trailingBoundary :
        boundaryPair && samePositiveWindows && left.trailingBoundary === right.trailingBoundary ? left.trailingBoundary : undefined;
      const cycleGateEnd = empty === undefined && singleEnable && samePositiveWindows &&
        !fallingBoundary && !left.leadingBoundary && !right.leadingBoundary &&
        rules.every(rule => "periodFs" in rule && BigInt(rule.widthFs ?? "0") > 0n) &&
        conditions[0][0].start === conditions[1][0].start && conditions[0][0].end === conditions[1][0].end &&
        conditions[0][0].end < end ? conditions[0][0].end : undefined;
      if (unequalClockHold || retainedCommonApertures || independentlyGatedPoints || independentlyGatedApertures ||
          initialPeriods || shiftedWindows || disjoint || disjointExhaustion) {
        // The retained clock windows are compared separately below.
      } else if (empty !== undefined && isolatedEnables[empty] !== undefined) {
        const at = isolatedEnables[empty]!;
        const otherSide = 1 - empty;
        const other = empty === 0 ? right : left;
        const closesAtSample = other.points.at(-1) === end &&
          enable.traces[otherSide].at(-1)?.active && other.enabled.at(-1) !== end;
        const sampleCount = other.enabled.length + Number(closesAtSample);
        // The zero-duration enable can consume one overlapping strobe.
        const paired = sampleCount === 1 && (other.intervals.some(span => span.start <= at && at < span.end) ||
          other.intervals.length === 0 && other.enabled[0] === at);
        if (sampleCount && !paired) exhausted = await exhaustedAt(empty, at);
      } else if (empty !== undefined && (hasSample(left) || hasSample(right))) {
        const clock = "clock" in rules[empty];
        if (clock !== ("clock" in rules[1 - empty]))
          throw Error("Mixed trigger exhaustion requires a Verdi nCompare rule.");
        const other = empty === 0 ? right : left;
        const lastActive = conditions[empty].at(-1)?.start;
        const lastCompared = other.trailingBoundary ?? other.intervals.at(-1)?.end;
        if (!clock && lastActive !== undefined && lastCompared !== undefined && lastActive >= lastCompared)
          throw Error("Cycle condition exhaustion after the last enabled strobe requires a Verdi nCompare rule.");
        const at = clock ? left.points.at(-1)! : lastActive ?? start;
        exhausted = await exhaustedAt(empty, at);
      } else if (!orderedClosing && !overlappingClockEnable && (boundaryPair && closingStrobe === undefined ||
          empty === undefined && left.leadingBoundary?.time !== right.leadingBoundary?.time ||
          !samePositiveWindows && !clippedCycle)) {
        heldSpan = heldStrobeSpan(rules, left, right, conditions, {
          time: end,
          strobe: left.points.at(-1) === end,
          sharedOpening: enable.traces.every(rows => rows.at(-1)?.time === end && rows.at(-1)?.active),
        });
        if (!heldSpan) throw Error("Different enabled strobe windows require a Verdi nCompare rule.");
        const side = heldSpan.exhaustedSide;
        if (side !== undefined) {
          const lastEdge = enable.traces[side].at(-1);
          const opensAtEnd = heldSpan.cycle?.heldOnly && lastEdge?.active && lastEdge.time === end;
          const at = opensAtEnd ? end : heldSpan.exhaustedStart ??
            ("clock" in rules[side] ? left.points.at(-1)! : conditions[side][0].start);
          exhausted = await exhaustedAt(side, at);
        }
      }
      const intervals = exhausted || isolatedEnables.some(at => at !== undefined) ? [] :
        shiftedWindows ?? (unequalClockHold || clippedCycle || orderedClosing ? sharedIntervals : left.intervals);
      const synchronizedClockWindows = filteredSide === undefined && matchingPoints && (enable.synchronized || gateTransparent) &&
        rules.every(rule => "clock" in rule) && sharedEnables &&
        !shiftedWindows && !exhausted && !heldSpan && !closingStrobe &&
        left.enabled.length === right.enabled.length &&
        left.intervals.length === right.intervals.length &&
        left.intervals.every((span, at) => span.start === right.intervals[at].start && span.end === right.intervals[at].end);
      let clockComparisonWindows = retainedCommonApertures ?? (overlappingClockEnable ? sharedIntervals :
        (orderedStrobes || synchronizedAperture) && synchronizedClockWindows ? intervals : undefined);
      let clockReplayWindows: ClockReplayWindow[] | undefined;
      let earlierShiftedOpening: bigint | undefined;
      if (synchronizedClockWindows && synchronizedAperture &&
          (synchronizedAperture.setup !== 0n || synchronizedAperture.firstSetup !== 0n ||
            synchronizedAperture.readFirstOpening || synchronizedAperture.readLaterOpenings)) {
        const { setup, firstSetup, hold } = synchronizedAperture;
        const apertures: ClockReplayWindow[] = [];
        // A delayed setup-only cursor keeps the value read at each later
        // opening through the displaced sampling point.
        let needsReplay = Boolean(synchronizedAperture.readFirstOpening || synchronizedAperture.readLaterOpenings);
        // The first pair seeks both setup bounds before replay starts. Later
        // pairs reopen on the golden setup bound projected to secondary ticks.
        const enabledPoints = retainedGoldenOpening === undefined ? left.enabled : [retainedGoldenOpening, ...left.enabled];
        for (const [index, point] of enabledPoints.entries()) {
          const opening = point - (index === 0 ? firstSetup : setup);
          if (point === unpairedGoldenSample) break;
          const previousClose = apertures.at(-1)?.end ?? apertureStart;
          const from = max(apertureStart, opening);
          const to = min(end, point + hold);
          if (from < to) {
            needsReplay ||= previousClose > from ||
              hold === 0n && index > 0 && enabledPoints[index - 1] >= from;
            apertures.push({ start: from, end: to, sample: point });
          }
          else if (index === 0) synchronizedAperture.initialWindowEmpty = true;
        }
        clockComparisonWindows = apertures;
        if (needsReplay) clockReplayWindows = apertures;
        const secondaryLag = apertureShifts[1] - apertureShifts[0];
        if (offset > 0n && (sampleDelays.some(delay => delay > 0n) || (setup === 0n) !== (hold === 0n)) &&
            secondaryLag > setup + hold && apertures.length && left.enabled.length > 1 &&
            apertures[0].sample === left.enabled[1]) {
          const seek = left.enabled[0] + apertureShifts[1] - setup;
          if (seek >= start && seek < apertures[0].start &&
              (candidateScale < referenceScale || seek + setup + hold >= apertures[0].start))
            earlierShiftedOpening = seek;
        }
      }
      if (shiftedBoundary && synchronizedAperture) {
        clockComparisonWindows = shiftedBoundary.window ? [shiftedBoundary.window] : [];
        earlierShiftedOpening = shiftedBoundary.seek;
        clockReplayWindows = (shiftedBoundary.held || shiftedBoundary.coarseCandidateRecovery) && shiftedBoundary.window
          ? [shiftedBoundary.window] : undefined;
        synchronizedAperture.coarseCandidateRecovery = shiftedBoundary.coarseCandidateRecovery;
        if (shiftedBoundary.held) {
          synchronizedAperture.readFirstOpening = true;
          synchronizedAperture.readLaterOpenings = true;
        }
      }
      if (rephasedApertures) {
        clockComparisonWindows = rephasedApertures;
        clockReplayWindows = undefined;
        earlierShiftedOpening = undefined;
      }
      if (independentlyGatedApertures) {
        clockComparisonWindows = independentlyGatedApertures;
      }
      if (clockApertureGates && clockComparisonWindows) {
        const correction = apertureOffset - offset;
        const rightGates = clockApertureGates[1].map(gate => ({
          start: gate.start === start ? start : gate.start + correction,
          end: gate.end === end ? end : gate.end + correction,
        }));
        const heldWindow = shiftedBoundary?.held ? shiftedBoundary.window : undefined;
        const heldBeforeReopen = offset < 0n && referenceScale > candidateScale && heldWindow &&
          clockApertureGates[0].some(gate => heldWindow.start < gate.start && gate.start < heldWindow.end);
        const shared = heldBeforeReopen ? rightGates : intersectWindows(clockApertureGates[0], rightGates);
        const seek = earlierShiftedOpening;
        if (seek !== undefined && !shared.some(gate => gate.start <= seek && seek < gate.end)) {
          earlierShiftedOpening = undefined;
        }
        if (clockReplayWindows) {
          let gateIndex = 0;
          clockReplayWindows = clockReplayWindows.flatMap((window, cycle) => {
            while (shared[gateIndex]?.end <= window.start) gateIndex++;
            const retained: ClockReplayWindow[] = [];
            for (let index = gateIndex; index < shared.length && shared[index].start < window.end; index++) {
              retained.push({ start: max(window.start, shared[index].start), end: min(window.end, shared[index].end),
                sample: window.sample, cycle: window.cycle ?? cycle });
            }
            return retained;
          });
          clockComparisonWindows = clockReplayWindows;
        } else clockComparisonWindows = intersectWindows(clockComparisonWindows, shared);
      }
      if (secondaryHoldBoundary && clockComparisonWindows) {
        const { close, hold } = secondaryHoldBoundary;
        const retainsHold = (window: ClockReplayWindow) => max(window.sample, window.end) + hold < close;
        if (clockReplayWindows) {
          clockReplayWindows = clockReplayWindows.filter(retainsHold);
          clockComparisonWindows = clockReplayWindows;
        } else {
          clockComparisonWindows = clockComparisonWindows.filter(window => window.end <= close - hold);
        }
      }
      const terminalPeriodicOpening = nativePairLimit !== undefined && !orderedStrobes && !unequalPeriods &&
        continuouslyEnabled && !shiftedWindows && enable.traces.every(trace => trace.at(-1)?.active) &&
        left.points.at(-1) === end && right.points.at(-1) === end &&
        "periodFs" in rules[0] && "periodFs" in rules[1] && rules[0].periodFs === rules[1].periodFs &&
        rules[0].delayFs === rules[1].delayFs && rules[0].widthFs === rules[1].widthFs ? end : undefined;
      // A shared clock edge on the selection end closes a mismatch that
      // retains its values after the final positive-width aperture.
      const terminalClockOpening = nativePairLimit !== undefined && !orderedStrobes && offset === 0n &&
        referenceScale === candidateScale && filteredSide === undefined && matchingPoints && (samePositiveWindows || unequalClockHold) &&
        left.points.at(-1) === end &&
        enable.traces.every(trace => trace.at(-1)?.active) &&
        rules.every(rule => "clock" in rule && BigInt(rule.setupFs ?? "0") === 0n && BigInt(rule.holdFs ?? "0") > 0n &&
          BigInt(rule.sampleFs ?? "0") === 0n) ? end : undefined;
      const terminalStrobeOpening = terminalPeriodicOpening ?? terminalClockOpening;
      return { intervals, condition, closingStrobe, cycleGateEnd, sharedRestart, repeatedRestarts, terminalStrobeOpening,
        enableStarts: orderedClosing ? conditions.map(gates => gates[0].start) : undefined,
        closingTimes: orderedClosing ? [conditions[0][0].end, conditions[1][0].end] as const : undefined,
        firstEnableEnd: min(conditions[0][0]?.end ?? end, conditions[1][0]?.end ?? end),
        multipleEnables: conditions.some(windows => windows.length > 1),
        sharedEnables, clockComparisonWindows, synchronizedAperture, clockReplayWindows, independentlyGatedApertures,
        retainedCommonApertures, retainedClockClose, retainedTerminalClock, retainedClockOpeningOnly, clockGapExhaustion,
        staggeredClockReopen,
        delayedPointReports, apertureFallback, clippedClockExhaustion, apertureOffset,
        earlierShiftedOpening, shiftedBoundary, apertureStart,
        exhausted, heldSpan, filterExhaustion, unpairedEnabledClock, reopenedClockPulses, unequalPeriods, initialPeriods,
        discarded, disjoint, disjointSampleTimes, filteredSide, shiftedWindows,
        skippedWindows, extendedStarts, clockTail, sparseClock, matchingPoints, alternatingClock, retainedAlternatingClock, lateEnabledClock, earlyEnabledClock,
        separatedClock, narrowClock,
        overlappingClockTail, pairedEnabledWindows,
        leadingEnabledClock: leadingEnabledClock && {
          ...leadingEnabledClock,
          exhaustion: leadingEnabledClock.exhausted
            ? strobeExhaustion(1, unfiltered[1].points.at(-1)!, end) : undefined,
        },
        laggingEnabledClock: laggingEnabledClock && {
          ...laggingEnabledClock,
          exhaustion: laggingEnabledClock.exhausted
            ? strobeExhaustion(1, unfiltered[1].points.at(-1)!, end) : undefined,
        },
        exhaustedClockLags: !matchingPoints && exhaustionSide !== undefined &&
          unfiltered[exhaustionSide].points[0] > unfiltered[1 - exhaustionSide].points[0] };
    }));
  })();
  if (measurements && options.condition && !options.trigger) {
    measurements.conditionHistoryGap = enables.some(enable => !enable?.coversWindow);
    measurements.conditionWindows = enables.flatMap((enable, index) => {
      if (!enable) return [];
      const { end } = windows[index];
      const [left, right] = enable.traces.map(trace => conditionWindows(trace, end));
      return intersectWindows(left, right);
    });
  }
  const sampleCounts = (pair: number, measure: "analogSamples" | "pairedSamples") => {
    if (!measurements) return undefined;
    const existing = measurements.samples.get(pair);
    if (existing) return existing;
    const counts = { measure, compared: 0, mismatched: 0, missing: 0, unstable: 0 };
    measurements.samples.set(pair, counts);
    return counts;
  };
  const measureStrobe = (pair: number, start: bigint, end: bigint, recordWindows = false) => {
    if (!measurements) return undefined;
    measurements.strobeDurations ??= new Map();
    const durations = measurements.strobeDurations.get(pair) ?? { compared: 0n, mismatched: 0n };
    measurements.strobeDurations.set(pair, durations);
    let through = measurements.referenceStartFs === undefined ? start : max(start, measurements.referenceStartFs);
    const cutoff = measurements.candidateCutoffFs;
    const limit = cutoff === undefined ? end : min(end, cutoff + offset);
    return (first: bigint, last: bigint, equal: boolean) => {
      const stop = min(last, limit);
      const begin = max(first, through);
      const duration = stop - begin;
      if (duration <= 0n) return;
      through = stop;
      durations.compared += duration;
      if (!equal) durations.mismatched += duration;
      if (recordWindows) {
        const windows = durations.candidateWindows ??= [];
        const start = begin - offset;
        const end = stop - offset;
        const previous = windows.at(-1);
        if (previous && start <= previous.end) previous.end = max(previous.end, end);
        else windows.push({ start, end });
      }
    };
  };
  let truncated = false;
  const diagnosedZeroGateWindows = new Set<number>();
  const exhaustedSharedApertures = new Map<number, Omit<ConditionExhaustion, "pair" | "window">>();
  const needsStrobeDuration = (window: TimeWindow) =>
    max(window.start, measurements?.referenceStartFs ?? window.start) <
    min(window.end, measurements?.candidateCutoffFs === undefined ? window.end : measurements.candidateCutoffFs + offset);
  const requiredStrobeWindows = measurements && strobes && !orderedStrobes
    ? windows.filter(needsStrobeDuration).length : 0;
  const groupOptions = options;
  const periodicConditionCursor = periodicReplay?.cursor ?? new Map();
  const initialPeriodicCursor: InitialPeriodicCursor = periodicReplay?.initialCursor ?? new Map();
  if (windows.length)
    for (const [pair, names] of mapping.pairs.entries()) {
      operation.throwIfAborted();
      const mapped = mapping.resolved.get(pair);
      const [leftSignal, rightSignal]: [CompareSignal | void, CompareSignal | void] = mapped
        ? [mapped.reference, mapped.candidate]
        : await Promise.all([
            findComparisonSignal(reference.backend, names.reference, names.noCase).then(signal => {
              if (names.noCase) names.reference = canonicalEndpoint(names.reference, signal);
              return signal;
            }).catch(
              (error) => {
                const reason = comparisonSignalIssue(error);
                if (!reason)
                  throw error;
                issues.push({
                  pair,
                  side: "reference",
                  reason,
                });
              },
            ),
            findCandidate(candidate.backend, names).then(({ name, signal }) => {
              names.candidate = name;
              return signal;
            }).catch(
              (error) => {
                const reason = comparisonSignalIssue(error);
                if (!reason)
                  throw error;
                issues.push({
                  pair,
                  side: "candidate",
                  reason,
                });
              },
            ),
          ]);
      if (!leftSignal || !rightSignal) continue;
      if (leftSignal.vhdlAggregate || rightSignal.vhdlAggregate) {
        if ([leftSignal, rightSignal].some(signal =>
          signal.vhdlAggregate && signal.members!.some(member => !member.vhdlStdLogic))) {
          issues.push({ pair, reason: "VHDL aggregate comparison requires recorded std_logic members." });
          continue;
        }
        const shape = (signal: CompareSignal) => signal.vhdlAggregate &&
          vhdlAggregateShape({ declaration: signal.declaration!, members: signal.members! });
        if (shape(leftSignal) !== shape(rightSignal)) {
          issues.push({ pair, reason: "incompatibleSignal" });
          continue;
        }
      }
      const textPair = leftSignal.text && rightSignal.text;
      if ((names.textValuePairs || names.objectReferenceAnchors) &&
          (!textPair || groupOptions.trigger || nativePairLimit !== undefined)) {
        issues.push({ pair, reason: "Text value pairs require two text signals and Workbench time or clock alignment." });
        continue;
      }
      const unmapped = new Set<"reference" | "candidate">();
      let textValuePairs = names.textValuePairs;
      if (names.objectReferenceAnchors) {
        if (!leftSignal.objectReference || !rightSignal.objectReference) {
          issues.push({ pair, reason: "Object reference anchors require two recorded object reference signals." });
          continue;
        }
        try {
          textValuePairs = await resolveObjectReferenceAnchors(reference, candidate, names, [leftSignal, rightSignal], operation);
          names.textValuePairs = textValuePairs;
        } catch (error) {
          operation.throwIfAborted();
          issues.push({ pair, reason: error instanceof Error ? error.message : String(error) });
          continue;
        }
      }
      // HDL logic rules apply only to bit vectors. Text labels compare as exact values.
      const options = textPair
        ? { ...groupOptions, ignoreX: false, ignoreZ: false, stateMap: undefined,
            matchTextValues: textValuePairs ? textValueMatcher(textValuePairs,
              names.objectReferenceAnchors ? side => { unmapped.add(side); } : undefined) :
              (reference: string, candidate: string) => reference === candidate }
        : groupOptions;
      const aggregate = Boolean(leftSignal.members || rightSignal.members);
      const requiresNativeAggregateTrigger = aggregate && !declaredClockGate && !nativeClockPair && !gateOnZeroSide && options.trigger &&
        [options.trigger.reference, options.trigger.candidate].some(rule => "clock" in rule || rule.clockFilter) &&
        (!combined || orderedStrobes);
      if (aggregate) {
        names.reference = leftSignal.declaration ?? names.reference;
        names.candidate = rightSignal.declaration ?? names.candidate;
      }
      const differences: ComparisonDifference[] = nativePairLimit === undefined ? allDifferences : [];
      const pairDifferenceStart = differences.length;
      const stabilityViolations: StabilityViolation[] = nativePairLimit === undefined ? allStabilityViolations : [];
      const conditionExhaustions: ConditionExhaustion[] = nativePairLimit === undefined ? allConditionExhaustions : [];
      let measuredStrobeWindows = 0;
      for (const [position, selection] of windows.entries()) {
        const clockPlan = declaredClockPlans && declaredClockPlans[position];
        const window = clockPlan ? { ...selection, ...clockPlan } : selection;
        const { index, start: windowStart, end, firstCycle, lastCycle, candidateFirst, candidateStart, candidateStop,
          exhaustedSampleSide, exhaustedClockTime } = window;
        const replayCandidate = "replayCandidate" in window && window.replayCandidate;
        let start = windowStart;
        const explicitWindow = options.timeWindows !== undefined;
        const windowIdentity = explicitWindow ? { window: index } : {};
        const enable = enables[position];
        const strobe = strobes?.[position];
        let clockComparisonWindows = nativePairLimit !== undefined
          ? strobe?.clockComparisonWindows : undefined;
        const apertureStart = clockComparisonWindows && strobe ? strobe.apertureStart : windowStart;
        let clockReplayWindows = strobe?.clockReplayWindows;
        let delayedPointReports = strobe?.delayedPointReports;
        if (strobe?.apertureFallback && clockReplayWindows?.length) {
          const opening = clockReplayWindows[0].start;
          try {
            const [a, b] = await Promise.all([
              heldValue(physicalEvents(reference, leftSignal, opening, opening, referenceScale, 0n, operation, false)),
              heldValue(physicalEvents(candidate, rightSignal, opening, opening, candidateScale,
                strobe.apertureOffset, operation, false)),
            ]);
            if (a !== undefined && b !== undefined && sameValue(a, b, options)) {
              // A matching opening lets the golden cursor reach its next
              // setup point after the secondary hold has already closed.
              delayedPointReports = [{ ...strobe.apertureFallback, advancesSecondary: false }];
            }
          } catch (error) {
            operation.throwIfAborted();
            issues.push({ pair, reason: error instanceof Error ? error.message : String(error) });
            continue;
          }
        }
        if (strobe?.shiftedBoundary?.exhaustion) {
          conditionExhaustions.push({ ...strobe.shiftedBoundary.exhaustion, pair, ...windowIdentity });
        }
        if (strobe?.clippedClockExhaustion) {
          conditionExhaustions.push({ ...strobe.clippedClockExhaustion, pair, ...windowIdentity });
        }
        if (clockComparisonWindows?.length && strobe?.earlierShiftedOpening !== undefined) {
          const seek = strobe.earlierShiftedOpening;
          const left = sampledValues(reference, leftSignal, [seek / referenceScale], 0, 0, operation);
          const right = sampledValues(candidate, rightSignal, [(seek - strobe.apertureOffset) / candidateScale], 0, 0, operation);
          try {
            const [a, b] = await Promise.all([left.next(), right.next()]);
            if (a.done !== true && b.done !== true && a.value.value !== undefined && b.value.value !== undefined &&
                !sameValue(a.value.value, b.value.value, options)) {
              clockComparisonWindows = [{ start: seek, end: clockComparisonWindows[0].end }, ...clockComparisonWindows.slice(1)];
              if (clockReplayWindows?.length) {
                clockReplayWindows = [{ ...clockReplayWindows[0], start: seek }, ...clockReplayWindows.slice(1)];
              }
            }
          } catch (error) {
            operation.throwIfAborted();
            issues.push({ pair, reason: error instanceof Error ? error.message : String(error) });
            continue;
          } finally {
            await Promise.all([left.return(undefined), right.return(undefined)]);
          }
        }
        if (requiresNativeAggregateTrigger && !clockComparisonWindows) {
          issues.push({ pair, reason: "Array aggregate edge triggers require Verdi nCompare for these sampling options." });
          continue;
        }
        const overlaps = aggregate || nativePairLimit !== undefined ? enable?.independentOverlaps : undefined;
        const conditionSamples = aggregate || nativePairLimit !== undefined ? enable?.conditionSamples : undefined;
        const emptyCondition = aggregate || nativePairLimit !== undefined ? enable?.emptyCondition : undefined;
        if (aggregate && ordered && enable && !declaredClockGate && !enable.synchronized && !overlaps && !conditionSamples && !emptyCondition) {
          issues.push({ pair, reason: "Ordered array comparison with independently timed condition windows requires Verdi nCompare." });
          continue;
        }
        const durationEnd = explicitWindow || options.condition || nativeTimeComparison ? end : end + 1n;
        const hasDuration = (difference: ComparisonDifference) =>
          BigInt(difference.endFsExclusive) - BigInt(difference.startFs) > tolerance ||
          ((explicitWindow || nativeTimeComparison) && tolerance === 0n &&
            difference.startFs === difference.endFsExclusive);
        if (
          leftSignal.real &&
          rightSignal.real &&
          options.analog &&
          !options.trigger &&
          !clocks &&
          leftSignal.supported &&
          rightSignal.supported
        ) {
          const { unit, sampleStepFs, absoluteTolerance } = options.analog;
          if (
            (leftSignal.unit ?? unit) !== (rightSignal.unit ?? unit) ||
            (unit &&
              ((leftSignal.unit && leftSignal.unit !== unit) ||
                (rightSignal.unit && rightSignal.unit !== unit)))
          ) {
            issues.push({ pair, reason: "incompatibleUnit" });
            break;
          }
          const step = BigInt(sampleStepFs);
          const left = analogGrid(
            reference,
            leftSignal,
            start,
            end,
            referenceScale,
            0n,
            options.analog,
            operation,
          );
          const right = analogGrid(
            candidate,
            rightSignal,
            start,
            end,
            candidateScale,
            offset,
            options.analog,
            operation,
          );
          let active: ComparisonDifference | undefined;
          let missing = false;
          const counts = sampleCounts(pair, "analogSamples");
          const gates = enable?.traces;
          const gateOffsets = [0, 0];
          const gateActive = [false, false];
          let mismatchSamples = 0;
          function flush() {
            const terminalSample = gates && tolerance === 0n && active?.startFs === String(end);
            if (active && (hasDuration(active) || terminalSample)) {
              differences.push(active);
              if (counts) counts.mismatched += mismatchSamples;
            }
            active = undefined;
            mismatchSamples = 0;
          }
          try {
            let count = 0;
            for (let time = start; time <= end; time += step) {
              if (++count > 100000) {
                issues.push({ pair, reason: "analogGridLimit" });
                break;
              }
              const [a, b] = await Promise.all([left.next(), right.next()]);
              let nextGrid = min(durationEnd, time + step);
              if (gates) {
                for (const [side, changes] of gates.entries()) {
                  while (changes[gateOffsets[side]]?.time <= time)
                    gateActive[side] = changes[gateOffsets[side]++].active;
                  const nextGate = changes[gateOffsets[side]];
                  if (nextGate) nextGrid = min(nextGrid, nextGate.time);
                }
                if (!gateActive.every(Boolean)) {
                  flush();
                  continue;
                }
                if (active && BigInt(active.endFsExclusive) < time) flush();
              }
              if (
                a.done ||
                b.done ||
                a.value === undefined ||
                b.value === undefined ||
                !Number.isFinite(a.value) ||
                !Number.isFinite(b.value)
              ) {
                missing = true;
                if (counts) counts.missing++;
                flush();
                continue;
              }
              if (counts) counts.compared++;
              if (Math.abs(a.value - b.value) > absoluteTolerance) {
                if (counts) mismatchSamples++;
                const next = String(nextGrid);
                if (active) active.endFsExclusive = next;
                else
                  active = {
                    pair,
                    ...windowIdentity,
                    startFs: String(time),
                    endFsExclusive: next,
                    referenceTick: String(time / referenceScale),
                    candidateTick: String((time - offset) / candidateScale),
                    referenceValue: String(a.value),
                    candidateValue: String(b.value),
                  };
              } else flush();
            }
            flush();
          } catch (error) {
            operation.throwIfAborted();
            issues.push({
              pair,
              reason: error instanceof Error ? error.message : String(error),
            });
          } finally {
            await Promise.all([left.return(undefined), right.return(undefined)]);
          }
          if (missing) issues.push({ pair, reason: "missingSample" });
          if (differences.length > maxDifferences) {
            differences.sort(compareDifferences);
            differences.length = maxDifferences;
            truncated = true;
          }
          continue;
        }
        if (
          !leftSignal.supported ||
          !rightSignal.supported ||
          leftSignal.real ||
          rightSignal.real ||
          Boolean(leftSignal.text) !== Boolean(rightSignal.text) ||
          leftSignal.width !== rightSignal.width
        ) {
          issues.push({ pair, reason: "incompatibleSignal" });
          break;
        }

        if (sharedZeroPeriod && zeroPeriodStrobes) {
          const { zeroSide } = sharedZeroPeriod;
          const { points, exhausted, exhaustedOpening, phase, allPairsExhausted, followingOpening, closesOnJoin,
            skipRetainedValue, followingSample, sharesSelectionOpening, orderedReopen, orderedReopenAtClose,
            firstAperture, firstApertureHold, followingAperture, nextCycle, inheritedAperture, periodicSample, pairedGate,
            earlierGateOpening, lateOrderedOpening, ambiguousOrderedOpening,
            nativeCandidateTail, advanceRetainedOpening, referencePoint, retainBeforeOpening, shiftedCandidateAperture,
            retainedPointExhaustion, firstDeclaredPointEnd } = zeroPeriodStrobes[position];
          const retainedOpening = !pairedGate && !periodicGate && pair > 0 && !diagnosedZeroGateWindows.has(position);
          if (ambiguousOrderedOpening) {
            issues.push({ pair, reason: "A delayed ordered zero-period condition spanning multiple periodic strobes requires Verdi nCompare." });
            break;
          }
          const retainedExhaustion = exhaustedSharedApertures.get(position);
          if (firstAperture && pair === 0) {
            const sources = [reference, candidate] as const;
            const signals = [leftSignal, rightSignal] as const;
            const apertures = followingAperture ? [firstAperture, followingAperture] : [firstAperture];
            const differenceStart = differences.length;
            const [left, right] = ([0, 1] as const).map(side => valueChanges(physicalEvents(
              sources[side], signals[side], max(start, firstAperture.start - scales[side]), apertures.at(-1)!.end,
              scales[side], offsets[side], operation, orderedStrobes,
            )));
            const append = (row: Omit<ComparisonDifference, "pair" | "window">) => {
              if (differences.length >= maxDifferences) {
                truncated = true;
                return;
              }
              differences.push({ ...row, pair, ...windowIdentity,
                candidateStartFs: String(BigInt(row.startFs) - offset),
                candidateEndFsExclusive: String(BigInt(row.endFsExclusive) - offset),
                candidateTick: String((BigInt(row.startFs) - offset) / candidateScale),
              });
            };
            const comparisons = compareStrobeWindows(left, right, apertures, scales, offset, options, operation,
              false, [], false, undefined, undefined, end, orderedStrobes ? append : undefined,
              undefined, undefined, undefined, firstApertureHold, false, measureStrobe(pair, windowStart, end));
            try {
              for (;;) {
                const next = await comparisons.next();
                if (next.done === true) {
                  if (next.value.missing) issues.push({ pair, reason: "missingSample" });
                  break;
                }
                append(next.value);
                if (truncated) break;
              }
            } finally {
              await Promise.all([comparisons.return({ missing: false }), left.return(undefined), right.return(undefined)]);
            }
            if (exhaustedOpening) conditionExhaustions.push({ pair, ...windowIdentity, ...exhaustedOpening });
            const lastDifference = differences.at(-1);
            if (nextCycle && followingAperture && differences.length > differenceStart && lastDifference &&
                BigInt(lastDifference.endFsExclusive) === firstAperture.end && firstAperture.end > firstAperture.start) {
              const values = await Promise.all(([0, 1] as const).map(async side => {
                const time = firstAperture.end;
                return heldValue(valueChanges(physicalEvents(sources[side], signals[side], time, time,
                  scales[side], offsets[side], operation, false)));
              }));
              if (values[0] !== undefined && values[1] !== undefined && sameValue(values[0], values[1], options)) {
                conditionExhaustions.push({ pair, ...windowIdentity, ...strobeExhaustion(zeroSide, followingAperture.start, end) });
                exhaustedSharedApertures.set(position, strobeExhaustion(zeroSide, firstAperture.start, end));
              }
            }
            break;
          }
          const nextMark = followingSample === undefined ? undefined : { time: followingSample, read: followingSample, end };
          let selectedPoints = points;
          if (pair > 0 && sharesSelectionOpening)
            selectedPoints = nextMark ? [[nextMark, nextMark]] : [];
          else if (pair > 0 && nextMark)
            selectedPoints = [...points, [nextMark, nextMark]];
          const retainsSinglePoint = retainedOpening && !advanceRetainedOpening && !lateOrderedOpening;
          const count = closesOnJoin && pair === 0 || skipRetainedValue && pair > 0
            ? 0 : retainsSinglePoint ? Math.min(1, selectedPoints.length) : selectedPoints.length;
          let mismatch = false;
          let lastSampleMismatch = false;
          let unstable = false;
          if (periodicGate && !independentZero && !firstAperture && !orderedDeclaredPoints && count) {
            for (const side of [zeroSide, zeroSide === 0 ? 1 : 0] as const) {
              const held = side === zeroSide;
              const sample = held ? { start: phase, end } : periodicSample;
              if (!sample || sample.start >= sample.end) continue;
              const source = side === 0 ? reference : candidate;
              const signal = side === 0 ? leftSignal : rightSignal;
              const scale = scales[side];
              const local = sample.start - offsets[side];
              const clock = { sampleTimes: [local], ticks: [local / scale], truncated: false };
              const rule = side === 0 ? options.trigger!.reference : options.trigger!.candidate;
              const width = sample.end - sample.start;
              for await (const rows of sampledStability(source, signal, clock, 0, 1, scale,
                held ? rule : { ...rule, widthFs: String(width) }, { start: local, end: local + width }, operation)) {
                unstable ||= rows.length > 0;
                for (const row of rows) stabilityViolations.push({
                  ...row, pair, ...windowIdentity, side: side === 0 ? "reference" : "candidate",
                });
              }
            }
          }
          const candidateAperture = inheritedAperture ?? (pair === 0 ? shiftedCandidateAperture : undefined);
          if (candidateAperture && count && candidateAperture.start < candidateAperture.end) {
            const local = candidateAperture.start - offset;
            const clock = { sampleTimes: [local], ticks: [local / candidateScale], truncated: false };
            for await (const rows of sampledStability(candidate, rightSignal, clock, 0, 1, candidateScale,
              options.trigger!.candidate, { start: local, end: candidateAperture.end - offset }, operation)) {
              unstable ||= rows.length > 0;
              for (const row of rows) stabilityViolations.push({
                ...row, pair, ...windowIdentity, side: "candidate",
                startFs: String(phase - offset), endFs: String(end - offset),
              });
            }
          }
          const samples = selectedPoints.slice(0, count);
          const counts = sampleCounts(pair, "pairedSamples");
          const withinCutoff = (point: (typeof samples)[number]) =>
            (measurements?.referenceStartFs === undefined || point[0].read >= measurements.referenceStartFs) &&
            (measurements?.candidateCutoffFs === undefined || point[1].read - offset <= measurements.candidateCutoffFs);
          if (counts && unstable) counts.unstable += samples.filter(withinCutoff).length;
          const firstIndependentZeroPair = bothZero && independentZero && pair === 0;
          // The first pair can read a shared boundary inside the range. At
          // the terminal boundary it reads only the pending exhausted pair.
          const canReopen = !firstIndependentZeroPair || (allPairsExhausted ? orderedReopen === end : orderedReopen !== end);
          if (!retainedExhaustion && orderedReopen !== undefined && orderedReopen > (samples.at(-1)?.[0].time ?? start) &&
              canReopen && (pair > 0 || !orderedReopenAtClose)) {
            const close = points[0]?.[0].end ?? orderedReopen;
            const mark = { time: orderedReopen, read: orderedReopen, end: min(close, orderedReopen) };
            samples.push([mark, mark]);
          }
          const ticks = ([0, 1] as const).map(side =>
            samples.map(point => (point[side].read - offsets[side]) / scales[side]));
          const unstableSamples = new Set<number>();
          if (pairedGate && count) {
            for (const side of [0, 1] as const) {
              const gated = side === zeroSide;
              if (gated && (pair !== 0 || options.condition?.conditionOnly)) continue;
              const source = side === 0 ? reference : candidate;
              const signal = side === 0 ? leftSignal : rightSignal;
              const local = samples.map(point => point[side].read - offsets[side]);
              const cycleEnds = gated ? samples.map(point => point[side].end - offsets[side]) : undefined;
              const clock = { sampleTimes: local, ticks: ticks[side], truncated: false };
              const rule = side === 0 ? options.trigger!.reference : options.trigger!.candidate;
              let index = 0;
              for await (const rows of sampledStability(source, signal, clock, 0, count, scales[side], rule,
                { start: start - offsets[side], end: end - offsets[side] }, operation, false, cycleEnds)) {
                if (rows.length) unstableSamples.add(index);
                for (const row of rows) stabilityViolations.push({
                  ...row, pair, ...windowIdentity, side: side === 0 ? "reference" : "candidate",
                  ...(gated && { startFs: String(phase - offsets[side]), endFs: String(end - offsets[side]) }),
                });
                index++;
              }
            }
          }
          const trackOpeningChange = pair === 0 && followingOpening !== undefined;
          const retainHeldMismatch = pairedGate && pair > 0 && !diagnosedZeroGateWindows.has(position);
          const trackChanges = trackOpeningChange || Boolean(retainHeldMismatch);
          // A single declared condition at zero-width strobes reads settled values.
          const readOrder = orderedStrobes && !inheritedZero && !orderedSharedPoint;
          const left = samples.length && !unstable
            ? sampledValues(reference, leftSignal, ticks[0], 0, samples.length - 1, operation,
              trackChanges, readOrder, retainHeldMismatch ? phase / referenceScale : undefined) : undefined;
          const right = samples.length && !unstable
            ? sampledValues(candidate, rightSignal, ticks[1], 0, samples.length - 1, operation,
              trackChanges, readOrder, retainHeldMismatch ? (phase - offset) / candidateScale : undefined) : undefined;
          let openingMismatch: readonly [string, string] | undefined;
          let reportedGatePulse = false;
          let heldMismatch: { values: readonly [string, string]; heldChange: bigint; periodicChange: bigint | undefined } | undefined;
          const differenceStart = differences.length;
          try {
            for (const [index, [golden, secondary]] of samples.entries()) {
              if (unstable) break;
              const measured = counts && withinCutoff(samples[index]) ? counts : undefined;
              const [a, b] = await Promise.all([left!.next(), right!.next()]);
              if (pairedGate) mismatch = false;
              if (unstableSamples.has(index)) {
                heldMismatch = undefined;
                if (measured) measured.unstable++;
                continue;
              }
              if (a.done || b.done || a.value.value === undefined || b.value.value === undefined) {
                if (measured) measured.missing++;
                issues.push({ pair, reason: "missingSample" });
                break;
              }
              const referenceChanges = a.value.changes ?? [];
              const candidateChanges = b.value.changes ?? [];
              const sameTickChanges = readOrder && (referenceChanges.length > 1 || candidateChanges.length > 1);
              if (index >= count && !sameTickChanges) continue;
              if (pairedGate && orderedStrobes && pair === 0 && !options.condition?.conditionOnly) {
                const gateSample = zeroSide === 0 ? a.value : b.value;
                if ((gateSample.changes?.length ?? 0) > 1 && gateSample.before === gateSample.value) {
                  if (!reportedGatePulse) {
                    const change = samples[index][zeroSide].read - offsets[zeroSide];
                    stabilityViolations.push({ pair, ...windowIdentity, side: zeroSide === 0 ? "reference" : "candidate",
                      kind: "cycle", startFs: String(phase - offsets[zeroSide]), endFs: String(end - offsets[zeroSide]),
                      changeFs: String(change), changeTick: String(ticks[zeroSide][index]) });
                    reportedGatePulse = true;
                  }
                  unstableSamples.add(index);
                  heldMismatch = undefined;
                  if (measured) measured.unstable++;
                  continue;
                }
              }
              // The first pair can advance through intermediate values when
              // it revisits a strobe. Later pairs sample the opening value.
              const change = pair === 0 && index >= count
                ? firstDifferentIntermediate(referenceChanges, candidateChanges, a.value.value, b.value.value, options) ?? 0 : 0;
              const settled = pairedGate || periodicSample !== undefined;
              const referenceValue = settled ? a.value.value : referenceChanges[change] ?? a.value.value;
              const candidateValue = settled ? b.value.value : candidateChanges[change] ?? b.value.value;
              const equal = sameValue(referenceValue, candidateValue, options);
              if (measured) {
                measured.compared++;
                if (!equal) measured.mismatched++;
              }
              if (equal) {
                if (retainBeforeOpening && index === 0) break;
                heldMismatch = undefined;
                continue;
              }
              // At a shifted terminal opening the existing mismatch owns
              // the report until the strobe advances past the selection.
              if (independentZero && offset !== 0n && golden.time === end && openingMismatch &&
                  (sameTickChanges || openingMismatch[0] === referenceValue && openingMismatch[1] === candidateValue)) continue;
              if (index === 0 && index < count) openingMismatch = [referenceValue, candidateValue];
              if (index < count) mismatch = true;
              if (index === count - 1) lastSampleMismatch = true;
              if (retainHeldMismatch) {
                const held = zeroSide === 0 ? a.value : b.value;
                const periodic = zeroSide === 0 ? b.value : a.value;
                if (heldMismatch && held.lastChange === heldMismatch.heldChange && periodic.lastChange === heldMismatch.periodicChange &&
                    referenceValue === heldMismatch.values[0] && candidateValue === heldMismatch.values[1]) continue;
                const inSelection = held.lastChange !== undefined && held.lastChange * scales[zeroSide] + offsets[zeroSide] > phase;
                // A held-side change that establishes a mismatch can carry
                // the original record across successive apertures.
                heldMismatch = inSelection && (!orderedStrobes || !held.changed) ? {
                  values: [referenceValue, candidateValue], heldChange: held.lastChange!, periodicChange: periodic.lastChange,
                } : undefined;
              }
              const pulseAtOpening = firstIndependentZeroPair && sameTickChanges &&
                sameValue(a.value.value, b.value.value, options);
              const retainedEnd = pulseAtOpening ? golden.time
                : pair === 0 && firstDeclaredPointEnd !== undefined ? firstDeclaredPointEnd
                : trackOpeningChange && (a.value.changed || b.value.changed) ? followingOpening : undefined;
              differences.push({
                pair, ...windowIdentity,
                startFs: String(golden.time),
                endFsExclusive: String(pair > 0 && (firstAperture || independentZero ||
                  !periodicGate && zeroSide === 0 && !options.condition?.conditionOnly || bothZero && zeroSide === 1)
                  ? phase : retainedEnd ?? golden.end),
                candidateStartFs: String(secondary.time - offset),
                candidateEndFsExclusive: String((pair > 0 && (firstAperture || independentZero ||
                  !periodicGate && zeroSide === 1 && !options.condition?.conditionOnly || bothZero && zeroSide === 0)
                  ? phase : retainedEnd ?? secondary.end) - offset),
                referenceTick: String(ticks[0][index]), candidateTick: String(ticks[1][index]),
                referenceSampleFs: String(golden.read),
                candidateSampleFs: String(secondary.read - offset),
                referenceValue, candidateValue,
                ...(sameTickChanges ? {
                  orderedChanges: { reference: referenceChanges, candidate: candidateChanges },
                  changeOrders: {
                    reference: settled ? referenceChanges.length : Math.min(change + 1, referenceChanges.length),
                    candidate: settled ? candidateChanges.length : Math.min(change + 1, candidateChanges.length),
                  },
                } : {}),
              });
              if (differences.length > maxDifferences) {
                truncated = true;
                differences.pop();
                break;
              }
            }
          } finally {
            await Promise.all([left?.return(undefined), right?.return(undefined)]);
          }
          if (pair === 0) {
            if (mismatch || unstable || pairedGate && (unstableSamples.size || differences.length > differenceStart))
              diagnosedZeroGateWindows.add(position);
            else if (inheritedZero && !explicitInheritedZero && zeroSide === 0 && exhausted) {
              // A change on the gated side can consume the opening even
              // when the first pair's sampled values match.
              const pending = await nextRecordedChange(candidate, rightSignal, phase - offset,
                candidateScale, operation, (end - offset) / candidateScale, candidate.meta.supportsOrderedHistory === true);
              if (pending !== undefined) diagnosedZeroGateWindows.add(position);
            }
          }
          // A matching first signal leaves the condition cursor at its initial
          // opening. Later signals compare against the retained sample.
          let remaining = pair === 0 ? exhaustedOpening ?? exhausted : retainedPointExhaustion ?? retainedExhaustion ?? exhausted;
          if (retainsSinglePoint && count && !orderedDeclaredPoints) {
            if (points.length > count)
              remaining = strobeExhaustion(zeroSide, points[pair === 1 ? count : 0][zeroSide].time, end);
            else if (!(referencePoint && lastSampleMismatch)) remaining = undefined;
          }
          const sharedCursorExhausted = !bothZero || independentZero || explicitInheritedZero ||
            !points.length || diagnosedZeroGateWindows.has(position);
          if (remaining && sharedCursorExhausted && (!(nativeCandidateTail || referencePoint) || lastSampleMismatch || !count) &&
              (!count || mismatch || unstable || unstableSamples.has(count - 1) || allPairsExhausted || firstAperture)) {
            let record = remaining;
            if (earlierGateOpening !== undefined && (mismatch || pair === 0 && unstableSamples.has(count - 1))) {
              const changedAtStart = await Promise.all(([0, 1] as const).map(async side => {
                const source = side === 0 ? reference : candidate;
                const signal = side === 0 ? leftSignal : rightSignal;
                const local = phase - offsets[side];
                if (local % scales[side] !== 0n) return false;
                const tick = local / scales[side];
                const values = sampledValues(source, signal, [tick], 0, 0, operation, true);
                try {
                  const row = await values.next();
                  if (row.done || !row.value.changed) return false;
                  return pair === 0 || await nextRecordedChange(source, signal, local, scales[side], operation,
                    (end - offsets[side]) / scales[side], orderedStrobes) === undefined;
                } finally { await values.return(undefined); }
              }));
              if (changedAtStart.some(Boolean)) record = strobeExhaustion(zeroSide, earlierGateOpening, end);
            }
            conditionExhaustions.push({ ...record, pair, ...windowIdentity });
            break;
          }
          continue;
        }
        if (strobe && delayedPointReports) {
          const reports = delayedPointReports;
          if (!reports.length) continue;
          const pointOffset = strobe.apertureOffset;
          const leftTicks = reports.map(report => (report.goldenRead ?? report.start) / referenceScale);
          const rightTicks = reports.map(report => (report.start - pointOffset) / candidateScale);
          const left = sampledValues(reference, leftSignal, leftTicks, 0, reports.length - 1, operation);
          const right = sampledValues(candidate, rightSignal, rightTicks, 0, reports.length - 1, operation);
          try {
            let skipFollowing = false;
            for (const report of reports) {
              const [a, b] = await Promise.all([left.next(), right.next()]);
              if (a.done === true || b.done === true || a.value.value === undefined || b.value.value === undefined) {
                issues.push({ pair, reason: "missingSample" });
                break;
              }
              if (skipFollowing) {
                // A golden-led mismatch closes at the next secondary point
                // and consumes that point for this signal pair.
                skipFollowing = false;
                continue;
              }
              if (sameValue(a.value.value, b.value.value, options)) continue;
              skipFollowing = report.advancesSecondary;
              const reportScale = max(referenceScale, candidateScale);
              const from = floorToTick(report.start, reportScale);
              const to = floorToTick(report.end, reportScale);
              differences.push({
                pair, ...windowIdentity, startFs: String(from), endFsExclusive: String(to),
                candidateStartFs: String(report.start - pointOffset), candidateEndFsExclusive: String(report.end - pointOffset),
                referenceTick: String(from / referenceScale), candidateTick: String((report.start - pointOffset) / candidateScale),
                ...(report.goldenRead !== undefined && { referenceSampleFs: String(report.goldenRead) }),
                referenceValue: a.value.value, candidateValue: b.value.value,
                ...(report.end < report.start && { nativeCode: 510 as const }),
              });
              if (differences.length > maxDifferences) {
                differences.pop();
                truncated = true;
                break;
              }
            }
          } catch (error) {
            operation.throwIfAborted();
            issues.push({ pair, reason: error instanceof Error ? error.message : String(error) });
          } finally {
            await Promise.all([left.return(undefined), right.return(undefined)]);
          }
          continue;
        }
        if (strobe && !clockComparisonWindows) {
          const precedingDifferences = differences.length;
          const { intervals, condition, firstEnableEnd, multipleEnables, sharedEnables, exhausted,
            heldSpan, closingStrobe, cycleGateEnd, enableStarts, closingTimes, sharedRestart, repeatedRestarts,
            filterExhaustion, unpairedEnabledClock, reopenedClockPulses, discarded, disjoint, disjointSampleTimes, filteredSide,
            shiftedWindows, skippedWindows,
            extendedStarts, exhaustedClockLags, clockTail, sparseClock, matchingPoints, alternatingClock, retainedAlternatingClock, lateEnabledClock, earlyEnabledClock,
            separatedClock, narrowClock, overlappingClockTail, pairedEnabledWindows, laggingEnabledClock,
            leadingEnabledClock, unequalPeriods, initialPeriods, terminalStrobeOpening } = strobe;
          const unequalExhaustion = unequalPeriods?.exhaustion;
          const cursorKey = `${start}/${end}`;
          const cursor = unequalPeriods && periodicConditionCursor.get(cursorKey);
          const periodicGroup = periodicReplay?.group ?? 0;
          if (!initialPeriods && unequalPeriods && unequalPeriods.openings[0] === start &&
              (unequalPeriods.periods[0] > unequalPeriods.periods[1] ||
                periodicReplay && periodicReplay.firstOffset !== offset)) {
            issues.push({ pair, reason: "Unequal periodic comparison at the original gate opening requires Verdi nCompare." });
            break;
          }
          const sameShift = cursor?.offset === offset &&
            (cursor.group === periodicGroup || periodicReplay?.firstOffset === offset);
          if (cursor?.selectionConsumed && cursor.offset === offset && cursor.group === periodicGroup) continue;
          const addPeriodicExhaustion = (record: NonNullable<typeof unequalExhaustion>, retained: boolean) => {
            const row = { pair, ...windowIdentity, ...record };
            const side = record.side === "reference" ? 0 : 1;
            const openingAfterRecordingStart = BigInt(record.startFs) + offsets[side] > enable!.recordedStarts[side];
            periodicExhaustionOrder.set(row, { offset, retained, openingAfterRecordingStart });
            conditionExhaustions.push(row);
          };
          const reopenedCursor = cursor?.reopened;
          if (!initialPeriods && cursor && !reopenedCursor && !cursor.selectionConsumed && (sameShift || cursor.side === "reference" || cursor.tail !== "none")) {
            // A later pair retains the exhausted condition at the selection
            // opening. Pending data consumes the rest of its shift group.
            if (cursor.tail === "unresolved" && (sameShift || cursor.side === "candidate")) {
              issues.push({ pair, reason: "Shared condition exhaustion after an unresolved periodic comparison requires Verdi nCompare." });
              break;
            }
            if (cursor.tail === "opening" && sameShift && unequalExhaustion) {
              addPeriodicExhaustion(unequalExhaustion, true);
            } else if (!sameShift || cursor.tail === "none") {
              const side = sameShift && cursor.side === "candidate" ? 1 : 0;
              addPeriodicExhaustion(strobeExhaustion(side, start, end), start > unequalPeriods!.openings[side]);
            }
            break;
          }
          const closingSides = unequalPeriods?.tails.map(tail => tail.closes !== undefined);
          const closesAfterSelection = closingSides?.some(Boolean) === true;
          let retainedUnequalData = false;
          const recordUnequalExhaustion = (tail: NonNullable<typeof cursor>["tail"], differs: boolean) => {
            if (!unequalExhaustion || !unequalPeriods) return;
            let side = unequalExhaustion.side;
            if (tail !== "closed") {
              if (!retainedUnequalData && closesAfterSelection && closingSides![0] !== closingSides![1]) {
                const closedSide = closingSides![0] ? 0 : 1;
                const at = differs ? unequalPeriods.openings[closedSide] : start;
                const record = strobeExhaustion(closedSide, at, end);
                side = record.side;
                addPeriodicExhaustion(record, at > unequalPeriods.openings[closedSide]);
              } else if (retainedUnequalData || !closesAfterSelection) {
                addPeriodicExhaustion(unequalExhaustion, tail === "opening");
              }
            }
            periodicConditionCursor.set(cursorKey, { offset, side, group: periodicGroup, tail });
          };
          if (!initialPeriods && exhausted && !heldSpan && !reopenedClockPulses) {
            conditionExhaustions.push({ pair, ...windowIdentity, ...exhausted });
            break;
          }
          const sources = [reference, candidate] as const;
          const signals = [leftSignal, rightSignal] as const;
          const events = (side: 0 | 1, until = end, ordered = false, from = start) => valueChanges(
            physicalEvents(sources[side], signals[side], from, until, scales[side], offsets[side], operation, ordered));
          const recordingEnd = (side: 0 | 1) => BigInt(sources[side].meta.end) * scales[side] + offsets[side];
          const cycleHistories = (shift: bigint) => Promise.all(([0, 1] as const).map(side => {
            const recordedStart = BigInt(sources[side].meta.start) * scales[side] + offsets[side];
            const beforeOpening = max(recordedStart, start - shift - scales[side]);
            return readCycleChanges(events(side, recordingEnd(side), false, beforeOpening), end, 3);
          }));
          const nextChange = async (side: 0 | 1, after: bigint, through = recordingEnd(side), ordered = false) => {
            const change = await nextRecordedChange(sources[side], signals[side], after - offsets[side],
              scales[side], operation, (through - offsets[side]) / scales[side], ordered);
            if (change !== undefined) return change + offsets[side];
          };
          const localCandidate = (time: bigint) => time - offset;
          const recordHeld = (from: bigint, to: bigint, values: (string | undefined)[]) => {
            const [referenceValue, candidateValue] = values;
            if (referenceValue === undefined || candidateValue === undefined ||
                sameValue(referenceValue, candidateValue, options)) return;
            const row: ComparisonDifference = {
              pair, ...windowIdentity, startFs: String(from), endFsExclusive: String(to),
              candidateStartFs: String(localCandidate(from)), candidateEndFsExclusive: String(localCandidate(to)),
              referenceTick: String(from / referenceScale), candidateTick: String(localCandidate(from) / candidateScale),
              referenceValue, candidateValue,
            };
            differences.push(row);
            return row;
          };
          const sampleAt = (time: bigint) => Promise.all(([0, 1] as const).map(side =>
            heldValue(valueChanges(physicalEvents(sources[side], signals[side], time, time,
              scales[side], offsets[side], operation, false)))));
          if (initialPeriods) {
            const { origin, periods: [golden, secondary], widths: [goldenWidth, secondaryWidth], delayed } = initialPeriods;
            const openingKey = `${origin}/${end}`;
            const state = initialPeriodicCursor.get(openingKey) ?? {
              pairs: 0, firstOffset: offset, firstMismatch: false, advancedPending: false,
            };
            initialPeriodicCursor.set(openingKey, state);
            const ordinal = state.pairs++;
            const first = ordinal === 0;
            const mixedShift = periodicReplay !== undefined && periodicReplay.firstOffset !== periodicReplay.lastOffset;
            const secondarySlower = golden < secondary;
            const mixedPositiveAtStart = !delayed && mixedShift && state.firstOffset > 0n &&
              periodicReplay!.lastOffset === 0n;
            const phase = delayed ? origin : max(origin, origin + offset);
            const lastGolden = (end - phase) / golden;
            const lastSecondary = (end - phase) / secondary;
            const fasterOrdinal = max(lastGolden, lastSecondary);
            const slowerOrdinal = min(lastGolden, lastSecondary);
            const exhaustedInitial = lastGolden !== lastSecondary;
            const equalShiftedSchedules = !exhaustedInitial && offset !== 0n && lastGolden > 0n;
            let side: 0 | 1 = secondarySlower ? 1 : 0;
            let cursorStart = origin + offsets[side];
            if (secondarySlower && mixedShift && offset < 0n ||
                secondarySlower && delayed && !first && offset > 0n && lastSecondary > 0n) {
              side = 0;
              cursorStart = origin;
            } else if (secondarySlower && !first && offset < 0n) {
              cursorStart = origin;
            } else if (!secondarySlower && !delayed && (!first || mixedPositiveAtStart) && offset > 0n) {
              cursorStart += offset;
            }
            const shiftedExhaustion = strobeExhaustion(side, cursorStart, end);
            const exhaustion = { pair, ...windowIdentity, ...shiftedExhaustion };
            const reverseTies = delayed && !(secondarySlower && !mixedShift && offset < 0n) ||
              secondarySlower && !first && !mixedShift && offset < 0n;
            periodicExhaustionOrder.set(exhaustion, { offset, retained: false,
              openingAfterRecordingStart: delayed, openingOrder: mixedPositiveAtStart || reverseTies ? -ordinal : ordinal });

            const histories = await cycleHistories(offset < 0n ? -offset : offset);
            const [left, right] = histories;
            if (!left || !right) {
              if (exhaustedInitial) conditionExhaustions.push(exhaustion);
              issues.push({ pair, reason: "The initial unequal periodic condition needs additional signal history." });
              if (exhaustedInitial) break;
              continue;
            }
            const peerChanges = (history: CycleHistory) => history.transitions.some(change => change.time <= end);
            const sameHeldValue = !peerChanges(left) && !peerChanges(right) && sameValue(left.initial, right.initial, options);
            const pending = sameHeldValue &&
              left.transitions[0] && right.transitions[0]?.time === left.transitions[0].time + offset &&
              sameValue(left.transitions[0].value, right.transitions[0].value, options) &&
              !sameValue(right.initial, right.transitions[0].value, options) ? right.transitions[0] : undefined;
            const sample = cycleValueAt;
            const pairedLimit = lastSecondary;
            const recordPending = (at: bigint, close: bigint, next: NonNullable<typeof pending>) => {
              const row = recordHeld(at, close, [sample(left, at), next.value]);
              if (row) row.nativeOutOfWindowValues = [{
                side: "candidate", anchorFs: String(at - offset), anchorValue: sample(right, at),
                reportedValue: next.value, windowEndFs: String(end - offset), recordedFs: String(next.time - offset),
              }];
            };
            const goldenCycles = (end - origin) / golden;
            const candidateCycles = (end - origin) / secondary;
            // With a faster candidate, the recording boundary keeps the
            // shifted reference opening and the peer's unshifted range end.
            if (mixedShift && sameHeldValue && state.firstOffset > 0n && !delayed &&
                goldenCycles < candidateCycles && candidateCycles <= 6n) {
              const peerEnd = end - origin - periodicReplay!.lastOffset;
              if (first || periodicReplay!.lastOffset <= 0n || peerEnd / secondary > peerEnd / golden) {
                const at = first ? origin + offset : origin;
                const row = { pair, ...windowIdentity, ...strobeExhaustion(0, at, end) };
                periodicExhaustionOrder.set(row, { offset, retained: true, openingAfterRecordingStart: false });
                conditionExhaustions.push(row);
                break;
              }
              continue;
            }
            if (mixedShift && sameHeldValue && state.firstOffset > 0n && !delayed &&
                goldenCycles > candidateCycles && goldenCycles <= 6n) {
              const smallerShift = periodicReplay!.lastOffset;
              const length = end - origin;
              const peerEnd = length - max(0n, smallerShift);
              const bothReachSameOrdinal = peerEnd / golden === peerEnd / secondary;
              if (bothReachSameOrdinal) {
                if (first) {
                  const row = { pair, ...windowIdentity, ...strobeExhaustion(0, origin + offset, end) };
                  periodicExhaustionOrder.set(row, { offset, retained: true, openingAfterRecordingStart: false });
                  conditionExhaustions.push(row);
                }
                break;
              }
              const primaryClipped = length - state.firstOffset < goldenCycles * golden;
              const needsPrimary = goldenCycles > 2n || !primaryClipped;
              if (!first || needsPrimary) {
                const retainsStart = first && goldenCycles === 1n && smallerShift < 0n;
                const at = origin + offset + (retainsStart ? offset : 0n);
                const row = { pair, ...windowIdentity, ...strobeExhaustion(1, at, end) };
                periodicExhaustionOrder.set(row, { offset, retained: true, openingAfterRecordingStart: false,
                  openingOrder: -ordinal });
                conditionExhaustions.push(row);
              }
              const next = right.transitions[0];
              if (first && next) {
                if (goldenCycles === 2n && smallerShift < 0n) {
                  const at = origin + offset + golden;
                  const close = primaryClipped ? at + goldenWidth : origin + secondary + secondaryWidth + 2n * offset;
                  recordPending(at, close, next);
                } else if (goldenCycles >= 4n) {
                  const advanced = (length - secondary) / (2n * secondary);
                  const close = origin + offset + (advanced + 2n) * golden + goldenWidth;
                  recordPending(origin + offset + 2n * golden, close, next);
                }
              }
              break;
            }
            if (mixedShift && goldenCycles === candidateCycles && goldenCycles <= 4n) {
              const exhaustedAtRecordingStart = !delayed && first && state.firstOffset > 0n;
              const singleAperture = goldenCycles === 1n;
              const changingApertures = !sameHeldValue && !singleAperture && !exhaustedAtRecordingStart &&
                goldenWidth === secondaryWidth
                ? compareInitialPeriodicChanges([left, right], {
                  origin, start, end, golden, secondary, width: goldenWidth, offset,
                  firstOffset: state.firstOffset, first, delayed,
                }, options)
                : undefined;
              if (!sameHeldValue && !exhaustedAtRecordingStart && !singleAperture && !changingApertures) {
                issues.push({ pair, reason: "Mixed shifts with changing data at the first unequal periodic gate require Verdi nCompare." });
                continue;
              }
              const smallerShift = periodicReplay!.lastOffset;
              const slowerPeriod = max(golden, secondary);
              const clippedPeer = smallerShift > 0n &&
                (end - origin - smallerShift) / slowerPeriod < goldenCycles;
              const referenceReachedNextWindow = !secondarySlower && offset === 0n &&
                (end - origin + state.firstOffset) / secondary > candidateCycles;
              const retainedReference = !first && goldenCycles >= 2n && offset !== 0n;
              // At recording start a positive shift exhausts the reference
              // cursor. If the peer's closing aperture is also clipped, the
              // report keeps one exhaustion row for each shift group.
              const recordingStartExhausted = !delayed && state.firstOffset > 0n && (first || clippedPeer);
              const side: 0 | 1 = recordingStartExhausted && secondarySlower && clippedPeer ? 1 : 0;
              const reportAt = recordingStartExhausted ?
                origin + (side === 1 || first ? offset : 0n) :
                (delayed || state.firstOffset === 0n) && (retainedReference || delayed && referenceReachedNextWindow)
                  ? origin : undefined;
              const compareRetainedApertures = !sameHeldValue && singleAperture && delayed && !first && offset === 0n;
              if (reportAt !== undefined) {
                const row = { pair, ...windowIdentity, ...strobeExhaustion(side, reportAt, end) };
                periodicExhaustionOrder.set(row, { offset, retained: true, openingAfterRecordingStart: delayed,
                  openingOrder: -ordinal });
                conditionExhaustions.push(row);
                if (!compareRetainedApertures && !changingApertures) break;
              }
              if (changingApertures) {
                for (const { start, end: close, values, pending } of changingApertures) {
                  const row = recordHeld(start, close, values);
                  if (!row) continue;
                  if (!pending) {
                    row.referenceSampleFs = row.startFs;
                    row.candidateSampleFs = row.candidateStartFs;
                    continue;
                  }
                  const { side, change } = pending;
                  row.nativeOutOfWindowValues = [{
                    side: side === 0 ? "reference" : "candidate", anchorFs: String(start - offsets[side]),
                    anchorValue: sample(side === 0 ? left : right, start), reportedValue: change.value,
                    windowEndFs: String(end - offsets[side]), recordedFs: String(change.time - offsets[side]),
                  }];
                }
                if (reportAt !== undefined) break;
                continue;
              }
              if (!sameHeldValue && singleAperture) {
                const peerClip = delayed && !first && offset === 0n ? max(0n, state.firstOffset) : 0n;
                const peerEnd = end - peerClip;
                const transitions = [...left.transitions, ...right.transitions]
                  .map(change => change.time).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
                const recordApertureMismatch = (at: bigint, stop: bigint, values: [string, string]) => {
                  const row = recordHeld(at, stop, values);
                  if (row) {
                    row.referenceSampleFs = row.startFs;
                    row.candidateSampleFs = row.candidateStartFs;
                  }
                };
                for (const cycle of [0n, 1n]) {
                  const opening = max(start, origin + cycle * golden);
                  const apertureEnd = min(origin + cycle * golden + goldenWidth,
                    origin + cycle * secondary + secondaryWidth);
                  const clippedAperture = cycle === 0n || !secondarySlower;
                  const close = min(peerEnd, clippedAperture ? apertureEnd - peerClip : apertureEnd);
                  if (opening > end || opening === close) continue;
                  // A clipped aperture can retain its opening value even
                  // when the peer's range ends before that opening.
                  if (opening > close) {
                    recordApertureMismatch(opening, close, [sample(left, opening), sample(right, opening)]);
                    continue;
                  }
                  let mismatch: { at: bigint; values: [string, string] } | undefined;
                  const points = [opening, ...new Set(transitions.filter(time => opening < time && time < close))];
                  for (const at of points) {
                    const values: [string, string] = [sample(left, at), sample(right, at)];
                    if (!sameValue(values[0], values[1], options)) mismatch ??= { at, values };
                    else if (mismatch) {
                      recordApertureMismatch(mismatch.at, at, mismatch.values);
                      mismatch = undefined;
                    }
                  }
                  if (mismatch) recordApertureMismatch(mismatch.at, close, mismatch.values);
                }
                if (reportAt !== undefined) break;
                continue;
              }
              const next = right.transitions[0];
              if (delayed && offset > 0n && next && goldenCycles > 0n) {
                const at = origin + golden;
                const fasterWidth = secondarySlower ? goldenWidth : secondaryWidth;
                const peerEnd = end - (state.firstOffset - offset);
                const lastAperture = origin + goldenCycles * min(golden, secondary) + fasterWidth;
                const retainedOpening = origin + goldenCycles * golden;
                const resumesAfterClose = !secondarySlower && goldenCycles === 4n &&
                  retainedOpening <= peerEnd && retainedOpening > lastAperture;
                const close = resumesAfterClose ? lastAperture - secondary : min(peerEnd, lastAperture);
                if (at < close || !first && at <= end && close < at) recordPending(at, close, next);
                if (resumesAfterClose) recordPending(retainedOpening, lastAperture, next);
              }
              continue;
            }
            if (equalShiftedSchedules) {
              if (mixedShift || !sameHeldValue) {
                issues.push({ pair, reason: "Changing values or shifts in equal-length periodic schedules require Verdi nCompare." });
                continue;
              }
              // The first signal pair consumes the aligned apertures. After
              // two cycles a peer can report exhaustion on the displaced side.
              const consumed = lastGolden >= 2n;
              if (consumed && !first) {
                const exhaustedSide = offset < 0n ? 1 : 0;
                const at = offset > 0n && !delayed ? phase : origin;
                const row = { pair, ...windowIdentity, ...strobeExhaustion(exhaustedSide, at, end) };
                periodicExhaustionOrder.set(row, { offset, retained: true, openingAfterRecordingStart: delayed,
                  openingOrder: -ordinal });
                conditionExhaustions.push(row);
                break;
              }
              if (delayed && offset > 0n) {
                // The candidate can supply its next value after the selection.
                // Its reported interval ends at the faster side's last close.
                const at = origin + golden;
                const faster = min(golden, secondary);
                const fasterWidth = secondarySlower ? goldenWidth : secondaryWidth;
                const close = min(end, origin + lastGolden * faster + fasterWidth);
                const next = right.transitions[0];
                if (next && at < close) recordPending(at, close, next);
              }
              continue;
            }
            const shortMixedAfterGate = mixedShift && delayed && state.firstOffset > 0n && sameHeldValue &&
              fasterOrdinal >= 1n && fasterOrdinal <= 6n;
            if (shortMixedAfterGate && exhaustedInitial) {
              const oddOrdinal = fasterOrdinal % 2n === 1n;
              const reachesPeer = (end - origin + state.firstOffset) / secondary > candidateCycles;
              if (first || !secondarySlower && (offset !== 0n || oddOrdinal)) {
                conditionExhaustions.push(exhaustion);
              } else if (secondarySlower) {
                const retainsCandidate = fasterOrdinal === 1n && (offset < 0n || end === origin + golden) ||
                  offset === 0n && oddOrdinal && !reachesPeer &&
                    (fasterOrdinal >= 5n || end - origin - fasterOrdinal * golden <= state.firstOffset);
                if (retainsCandidate || offset !== 0n && fasterOrdinal >= 4n || offset === 0n && !oddOrdinal && reachesPeer) {
                  const side = retainsCandidate ? 1 : 0;
                  const row = { pair, ...windowIdentity, ...strobeExhaustion(side, origin + offsets[side], end) };
                  periodicExhaustionOrder.set(row, { offset, retained: true, openingAfterRecordingStart: true,
                    openingOrder: -ordinal });
                  conditionExhaustions.push(row);
                }
              }
              const next = right.transitions[0];
              // A zero or earlier shift in the later group inherits the
              // exhaustion without sampling the pending candidate value.
              if (first && next && fasterOrdinal > 1n) {
                const at = origin + golden;
                const close = min(end, !secondarySlower && fasterOrdinal >= 4n ?
                  origin + 3n * secondary + secondaryWidth :
                  origin + slowerOrdinal * max(golden, secondary) + (secondarySlower ? goldenWidth : secondaryWidth));
                if (at < close) recordPending(at, close, next);
                if (!secondarySlower && fasterOrdinal >= 5n) {
                  const resumedOpening = origin + 4n * golden;
                  const resumedApertureEnd = fasterOrdinal === 5n
                    ? resumedOpening + goldenWidth : origin + 5n * secondary + secondaryWidth;
                  const resumedClose = min(end, resumedApertureEnd);
                  if (resumedOpening < resumedClose) recordPending(resumedOpening, resumedClose, next);
                }
              }
              break;
            }
            const shortShifted = exhaustedInitial && !mixedShift && offset !== 0n && sameHeldValue && fasterOrdinal <= 4n;
            if (shortShifted && !first &&
                (fasterOrdinal === 2n && (secondarySlower && offset < 0n || !secondarySlower && !delayed && offset > 0n) ||
                  delayed && secondarySlower && offset > 0n && fasterOrdinal >= 2n && fasterOrdinal < 4n)) {
              // The opening already belongs to the preceding signal pair.
              continue;
            }
            if (exhaustedInitial) conditionExhaustions.push(exhaustion);
            if (shortShifted && delayed && offset > 0n) {
              const next = right.transitions[0];
              if (next && fasterOrdinal >= 2n && (first || !secondarySlower && slowerOrdinal === 1n)) {
                const at = origin + golden;
                const closingPeriod = !secondarySlower && slowerOrdinal >= 3n ? secondary : max(golden, secondary);
                const closingWidth = secondarySlower ? goldenWidth : secondaryWidth;
                const close = min(end, origin + slowerOrdinal * closingPeriod + closingWidth);
                if (at < close) recordPending(at, close, next);
              }
              break;
            }
            if (secondarySlower && !delayed && offset > 0n && pending) {
              if (pairedLimit < 3n) {
                if (exhaustedInitial) break;
                continue;
              }
              if (mixedShift || !first && !state.firstMismatch) {
                const advanced = (end - (mixedShift ? origin : phase) - secondary) / (2n * secondary);
                const close = phase + (advanced + 2n) * golden + goldenWidth;
                recordPending(phase + 2n * golden, close, pending);
              }
              if (exhaustedInitial) break;
              continue;
            }
            if (first && pending && offset > 0n && delayed && lastGolden > 0n && lastSecondary > 0n) {
              state.advancedPending = true;
              if (secondarySlower) {
                recordPending(phase + golden, phase + (pairedLimit + 1n) * golden + goldenWidth, pending);
              } else {
                for (let index = 1n; phase + index * golden <= end; index = index === 1n ? 4n : index + 2n) {
                  const close = phase + (index === 1n ? 3n : index + 1n) * secondary + secondaryWidth;
                  recordPending(phase + index * golden, close, pending);
                }
              }
              if (exhaustedInitial) break;
              continue;
            }
            if (!secondarySlower && mixedPositiveAtStart && offset > 0n ||
                !first && !delayed && !mixedShift && state.firstOffset > 0n && !state.firstMismatch ||
                !first && secondarySlower && !mixedShift && offset < 0n) {
              if (exhaustedInitial) break;
              continue;
            }
            const shiftOnFasterReference = secondarySlower && offset > 0n;
            const retainedUnshifted = !first && secondarySlower && mixedShift && offset < 0n;
            const retainedShifted = shiftOnFasterReference && state.advancedPending;
            const openings = new Set<bigint>();
            if (shiftOnFasterReference && !delayed && first) {
              const change = left.transitions[0]?.time;
              const firstReference = change === undefined ? undefined : phase + (change - phase + golden - 1n) / golden * golden;
              // The reference can change between paired samples before the candidate pulse reaches the next one.
              if (change !== undefined && firstReference !== undefined && change > phase && change % golden !== origin % golden &&
                  firstReference - change > offset && (firstReference - phase) / golden <= pairedLimit)
                openings.add(change);
            }
            for (let at = phase; at <= end; at += golden) openings.add(at);
            let lastMismatch: bigint | undefined;
            let referenceChangedFirst = false;
            for (const at of openings) {
              operation.throwIfAborted();
              const index = (at - phase) / golden;
              if (at < start || secondarySlower && !retainedUnshifted && !retainedShifted && index > pairedLimit) continue;
              const values = [sample(left, at), sample(right, at)];
              if (sameValue(values[0], values[1], options)) continue;
              let close = min(end, at + goldenWidth);
              if (shiftOnFasterReference && (at - phase) % golden !== 0n)
                close = min(close, at + offset);
              if (shiftOnFasterReference && values.includes(left.initial)) {
                const settles = (values[0] === left.initial ? right : left).transitions.find(change => change.time > at);
                if (settles?.value === left.initial) close = min(close, settles.time);
              }
              if (retainedUnshifted || retainedShifted) {
                const advanced = (end - phase - (retainedUnshifted ? secondary : 0n)) / (2n * secondary);
                close = min(close, phase + (index - advanced) * secondary + secondaryWidth);
              }
              if (!secondarySlower) {
                const count = (end - origin) / golden;
                let peer = index + 1n;
                if (!first && !state.firstMismatch) {
                  if (offset < 0n || state.advancedPending && state.firstOffset === offset) peer -= count / 2n;
                  else if (state.advancedPending) peer++;
                  else if (offset === 0n && !mixedShift) peer += count % 2n;
                }
                close = min(close, phase + peer * secondary + secondaryWidth -
                  (state.advancedPending && state.firstOffset !== offset ? state.firstOffset : 0n));
              }
              const row = recordHeld(at, close, values);
              if (row) {
                row.referenceSampleFs = row.startFs;
                row.candidateSampleFs = row.candidateStartFs;
                if (first) state.firstMismatch = true;
                lastMismatch = at;
                referenceChangedFirst = values[0] !== left.initial;
              }
            }
            if (shiftOnFasterReference && first && lastMismatch !== undefined && (!delayed || referenceChangedFirst)) {
              const next = right.transitions.find(change => change.time > end);
              const anchor = phase + ((lastMismatch - phase) / golden + 2n) * golden;
              const close = phase + (pairedLimit + 1n) * golden + goldenWidth;
              if (next && anchor + golden <= close) recordPending(anchor, close, next);
            }
            if (exhaustedInitial) break;
            continue;
          }
          if (reopenedCursor && unequalPeriods) {
            const { side, sample } = reopenedCursor;
            const time = reopenedCursor.atReopen ? unequalPeriods.tails[side].opens ?? start : start;
            if (unequalExhaustion || reopenedCursor.emitWithoutExhaustion)
              addPeriodicExhaustion(strobeExhaustion(side, time, end), true);
            if (sample !== undefined) {
              const [left, right] = unequalPeriods.tails;
              const time = max(left.opens ?? sample, right.opens ?? sample);
              const values = await sampleAt(time);
              const row = recordHeld(time, end, values);
              if (row) {
                row.referenceSampleFs = row.startFs;
                row.candidateSampleFs = row.candidateStartFs;
              }
            }
            continue;
          }
          if (reopenedClockPulses && filterExhaustion &&
              sources.every(source => source.meta.supportsOrderedHistory === true)) {
            const [left, right] = await Promise.all(([0, 1] as const).map(side =>
              readCycleChanges(events(side, end, true), end)));
            const leftPulses = left && sameTickPulses(left);
            const rightPulses = right && sameTickPulses(right);
            if (left && right && leftPulses && rightPulses && (!leftPulses.size || !rightPulses.size) &&
                sameValue(left.initial, right.initial, options)) {
              const { first, openings, side, lastEdge, trailingClose, peerHasTail, usePlannedExhaustion } = reopenedClockPulses;
              const times = orderedStrobes ? [...new Set([...leftPulses.keys(), ...rightPulses.keys()])] : [];
              for (const time of times) {
                const close = pair === 0 && trailingClose?.at === time ? trailingClose.end : openings.get(time);
                if (close === undefined && (!first || time < first.start || time >= first.end)) continue;
                const referenceChanges = leftPulses.get(time) ?? [];
                const candidateChanges = rightPulses.get(time) ?? [];
                const order = firstDifferentIntermediate(referenceChanges, candidateChanges,
                  left.initial, right.initial, options);
                if (order === undefined) continue;
                const row = recordHeld(time, close ?? time, [referenceChanges[order] ?? left.initial,
                  candidateChanges[order] ?? right.initial]);
                if (row) {
                  row.orderedChanges = { reference: referenceChanges, candidate: candidateChanges };
                  row.changeOrders = {
                    reference: Math.min(order + 1, referenceChanges.length),
                    candidate: Math.min(order + 1, candidateChanges.length),
                  };
                }
              }
              const exhaustion = usePlannedExhaustion || pair > 0
                ? strobeExhaustion(side, lastEdge, end) : filterExhaustion;
              if (peerHasTail !== false) conditionExhaustions.push({ pair, ...windowIdentity, ...exhaustion });
              if (differences.length > maxDifferences) {
                differences.sort(compareDifferences);
                differences.length = maxDifferences;
                truncated = true;
              }
              continue;
            }
          }
          if (exhausted && !heldSpan) {
            conditionExhaustions.push({ pair, ...windowIdentity, ...exhausted });
            break;
          }
          if (leadingEnabledClock) {
            const { first, second, third, queued, exhaustion } = leadingEnabledClock;
            if (first) recordHeld(first.start, first.end, await sampleAt(first.start));
            let held = false;
            if (second) {
              const values = await sampleAt(second.start);
              let close = second.end;
              if (second.holdEnd > close && second.nextOpening !== undefined &&
                  values[0] !== undefined && values[1] !== undefined && !sameValue(values[0], values[1], options)) {
                const through = min(end, second.nextOpening);
                const changes = await Promise.all(([0, 1] as const).map(side => nextChange(side, second.start, through)));
                if (changes.every(change => change === undefined)) close = second.holdEnd;
              }
              held = recordHeld(second.start, close, values) !== undefined && close > second.end;
            }
            let reopened: ComparisonDifference | undefined;
            if (third && !held) {
              const values = await sampleAt(third.start);
              reopened = recordHeld(third.start, third.end, values);
              if (!reopened && exhaustion && values[0] !== undefined && values[1] !== undefined &&
                  sameValue(values[0], values[1], options)) {
                const [pendingReference, pendingSecondary] = await Promise.all([
                  nextChange(0, start),
                  nextChange(1, start),
                ]);
                // With the secondary value held, the reference iterator can
                // supply its first pending change to the reopening window.
                if (pendingReference !== undefined && pendingReference > end && pendingSecondary === undefined) {
                  const [referenceValue] = await sampleAt(pendingReference);
                  reopened = recordHeld(third.start, third.end, [referenceValue, values[1]]);
                }
              }
            }
            if (!reopened)
              for (const window of queued)
                if (recordHeld(window.start, window.end, await sampleAt(window.start))) break;
            if (exhaustion) conditionExhaustions.push({ pair, ...windowIdentity, ...exhaustion });
            if (differences.length > maxDifferences) {
              differences.length = maxDifferences;
              truncated = true;
            }
            continue;
          }
          if (laggingEnabledClock) {
            const { first, queued, exhaustion } = laggingEnabledClock;
            const firstValues = first && await sampleAt(first.start);
            if (first && firstValues) recordHeld(first.start, first.end, firstValues);
            for (const [index, window] of queued.entries()) {
              const values = await sampleAt(window.start);
              if (index === 0 && firstValues?.every((value, side) => value === values[side])) continue;
              if (recordHeld(window.start, window.end, values)) break;
            }
            if (exhaustion) conditionExhaustions.push({ pair, ...windowIdentity, ...exhaustion });
          }
          if (separatedClock) {
            const { referenceWindows, candidateWindows, touching, exhaustion } = separatedClock;
            if (!touching) {
              for (let index = 0; index < referenceWindows.length; index += 2) {
                const first = referenceWindows[index];
                const following = referenceWindows[index + 1];
                const close = (candidateWindows[index + 1] ?? candidateWindows[index]).end;
                if (!recordHeld(first.start, close, await sampleAt(first.start)) && following)
                  recordHeld(following.start, following.end, await sampleAt(following.start));
                if (differences.length > maxDifferences) {
                  differences.length = maxDifferences;
                  truncated = true;
                  break;
                }
              }
            }
            if (exhaustion) conditionExhaustions.push({ pair, ...windowIdentity, ...exhaustion });
            continue;
          }
          const openingPlan = lateEnabledClock ?? earlyEnabledClock ?? retainedAlternatingClock;
          const sampleOpening = async (opening: bigint) => {
            const values = await sampleAt(opening);
            if (!orderedStrobes) return { values, changes: undefined };
            const [referenceChanges, candidateChanges] = await Promise.all(([0, 1] as const).map(async side => {
              const history = valueChanges(physicalEvents(sources[side], signals[side],
                max(start, opening - scales[side]), opening, scales[side], offsets[side], operation, true));
              const atOpening: string[] = [];
              for await (const event of history)
                if (event.time === opening && event.value !== undefined) atOpening.push(event.value);
              return atOpening;
            }));
            // The paired window samples the first ordered value at its opening.
            return { values: [referenceChanges[0] ?? values[0], candidateChanges[0] ?? values[1]],
              changes: { reference: referenceChanges, candidate: candidateChanges } };
          };
          if (openingPlan) {
            let previous: ComparisonDifference | undefined;
            if (earlyEnabledClock) {
              const synchronized = earlyEnabledClock.synchronized;
              const last = synchronized?.last ?? earlyEnabledClock.first;
              const left = events(0, last.end, orderedStrobes);
              const right = events(1, last.end, orderedStrobes);
              const onGlitch = orderedStrobes ? (row: Omit<ComparisonDifference, "pair" | "window">) => {
                differences.push({ ...row, pair, ...windowIdentity });
              } : undefined;
              const windows = synchronized ? [earlyEnabledClock.first, last] : [last];
              const samples = compareStrobeWindows(left, right, windows, scales, offset, options, operation,
                false, [], false, undefined, undefined, end, onGlitch);
              try {
                for await (const row of samples) {
                  const to = BigInt(row.endFsExclusive) === earlyEnabledClock.first.end
                    ? String(earlyEnabledClock.heldThrough) : row.endFsExclusive;
                  previous = { ...row, pair, ...windowIdentity, endFsExclusive: to, candidateEndFsExclusive: to };
                  differences.push(previous);
                }
              } finally {
                await Promise.all([left.return(undefined), right.return(undefined)]);
              }
              if (synchronized) {
                const pending = async (from: bigint, until: bigint) => {
                  const times = await Promise.all(([0, 1] as const).map(side => nextChange(side, from - scales[side], until,
                    sources[side].meta.supportsOrderedHistory === true)));
                  return times[0] === undefined ? times[1] : times[1] === undefined ? times[0] : min(times[0], times[1]);
                };
                const next = await pending(last.end, end) ?? await pending(earlyEnabledClock.first.end, last.end - 1n);
                conditionExhaustions.push({ pair, ...windowIdentity,
                  ...strobeExhaustion(earlyEnabledClock.side, next === undefined ? synchronized.edge : max(last.start, next), end) });
              }
            }
            for (let index = 0; index < openingPlan.windows.length; index++) {
              const window = openingPlan.windows[index];
              const { values, changes } = await sampleOpening(window.start);
              // A held mismatch can span two paired openings without a new row.
              if (previous && !previous.orderedChanges && !changes?.reference.length && !changes?.candidate.length &&
                  previous.referenceValue === values[0] && previous.candidateValue === values[1]) {
                if (earlyEnabledClock) previous = undefined;
                continue;
              }
              const row = recordHeld(window.start, pair === 0 ? window.firstEnd ?? window.end : window.end, values);
              if (row && changes && (changes.reference.length > 1 || changes.candidate.length > 1)) {
                row.orderedChanges = changes;
                row.changeOrders = { reference: Number(changes.reference.length > 0), candidate: Number(changes.candidate.length > 0) };
              }
              if (row && retainedAlternatingClock?.skipFollowingWindow) {
                index++;
                previous = undefined;
              } else previous = row;
            }
            const exhaustionAt = pair === 0 ? openingPlan.exhaustion?.first : openingPlan.exhaustion?.following;
            if (exhaustionAt !== undefined) conditionExhaustions.push({ pair, ...windowIdentity,
              ...strobeExhaustion(openingPlan.side, exhaustionAt, end) });
            if (differences.length > maxDifferences) {
              differences.sort(compareDifferences);
              differences.length = maxDifferences;
              truncated = true;
            }
            continue;
          }
          if (alternatingClock) {
            const { first, second, shorterClose } = alternatingClock;
            const values = await sampleAt(first.start);
            let close = first.end;
            if (shorterClose) {
              if (pair > 0) {
                // Later pairs start on the enabled clock schedule. Their held
                // difference ends at the shorter side's only enabled strobe.
                close = shorterClose.holdEnd;
              } else {
                const changes = await Promise.all(([0, 1] as const).map(side =>
                  firstEnableTail(events(side, recordingEnd(side), orderedStrobes), shorterClose.firstEnd)));
                if (changes.some(change => change?.changes === 1 && !change.withinFirstEnable))
                  close = shorterClose.holdEnd;
              }
            }
            if (!recordHeld(first.start, close, values) && second)
              recordHeld(second.start, second.end, await sampleAt(second.sample));
            const exhaustion = pair > 0 ? alternatingClock.retainedExhaustion : alternatingClock.exhaustion;
            if (exhaustion) conditionExhaustions.push({ pair, ...windowIdentity, ...exhaustion });
            if (differences.length > maxDifferences) {
              differences.sort(compareDifferences);
              differences.length = maxDifferences;
              truncated = true;
            }
            continue;
          }
          if (sparseClock?.shifted) {
            const { retained, peer, first, firstAtSecondEdge } = sparseClock.shifted;
            let exhaustedAt = pair === 0 ? sparseClock.exhaustion : sparseClock.subsequentExhaustion;
            if (pair > 0 && filteredSide === 1 && retained.length === 1 && !firstAtSecondEdge) {
              // After a single secondary strobe the next pending data event
              // supplies the later signal pair's exhaustion anchor.
              const pending = await nextChange(1, first.end, recordingEnd(1),
                sources[1].meta.supportsOrderedHistory === true);
              if (pending !== undefined) exhaustedAt = strobeExhaustion(1, pending, end);
            }
            if (exhaustedAt) conditionExhaustions.push({ pair, ...windowIdentity, ...exhaustedAt });
            const peerEnd = (index: number) => peer[Math.min(index, peer.length - 1)].end;
            const [referenceTail, candidateTail] = await Promise.all(([0, 1] as const).map(side =>
              firstEnableTail(events(side, recordingEnd(side), orderedStrobes, first.start), first.end)));
            // Preserve pulses at the first opening, including those seen
            // before the read iterator has reached a subsequent timestamp.
            const firstOpening = await sampleOpening(first.start);
            const steady = referenceTail?.changes === 0 && candidateTail?.changes === 0 &&
              !firstOpening.changes?.reference.length && !firstOpening.changes?.candidate.length;
            const compare = async (windows: TimeWindow[], heldCandidate: boolean, extendTo?: bigint) => {
              if (!windows.length) return;
              const stop = windows.at(-1)!;
              const left = events(0, stop.end, orderedStrobes);
              const right = heldCandidate ? strobeOpeningValues(events(1, stop.start, orderedStrobes), windows) :
                events(1, stop.end, orderedStrobes);
              const localize = (row: Omit<ComparisonDifference, "pair" | "window">) => {
                const reportedEnd = BigInt(row.endFsExclusive);
                const close = extendTo === undefined ? reportedEnd : max(reportedEnd, extendTo);
                const candidateStart = localCandidate(BigInt(row.candidateStartFs!));
                differences.push({ ...row, pair, ...windowIdentity,
                  endFsExclusive: String(close),
                  candidateStartFs: String(candidateStart),
                  candidateEndFsExclusive: String(localCandidate(close)),
                  candidateTick: String(candidateStart / candidateScale) });
              };
              try {
                for await (const row of compareStrobeWindows(left, right, windows, scales, offset, options, operation,
                  false, [], true, undefined, undefined, end, orderedStrobes ? localize : undefined,
                  undefined, undefined, undefined, undefined, true)) localize(row);
              } finally {
                await Promise.all([left.return(undefined), right.return(undefined)]);
              }
            };
            if (filteredSide === 0) {
              const holdFirst = steady || firstAtSecondEdge;
              if (!holdFirst) await compare([first], false);
              // With a leading reference strobe, the next pending candidate
              // value can remain queued after the selected end.
              const futureChange = offset > 0n && orderedStrobes && referenceTail?.changes === 0 &&
                candidateTail?.changeTime === undefined &&
                await nextChange(1, first.start, end, true) === undefined
                ? await nextChange(1, end, recordingEnd(1), true) : undefined;
              const pending = futureChange === undefined ? undefined :
                (await sampleOpening(futureChange)).values[1];
              let previous: ComparisonDifference | undefined;
              const count = Math.min(retained.length, peer.length);
              for (let index = holdFirst ? 0 : 1; index < count; index++) {
                const opening = index === 0 ? first.start : retained[index].start;
                const { values, changes } = index === 0 ? firstOpening : await sampleOpening(opening);
                if (index > 0 && pending !== undefined && !changes?.candidate.length &&
                    values[0] !== undefined && values[1] !== undefined && sameValue(values[0], values[1], options))
                  values[1] = pending;
                if (previous && !changes?.reference.length && !changes?.candidate.length &&
                    values[0] === previous.referenceValue && values[1] === previous.candidateValue) {
                  previous = undefined;
                  continue;
                }
                previous = recordHeld(opening, peerEnd(index + 1), values);
                if (previous && changes && (changes.reference.length > 1 || changes.candidate.length > 1)) {
                  previous.orderedChanges = changes;
                  previous.changeOrders = {
                    reference: Number(changes.reference.length > 0), candidate: Number(changes.candidate.length > 0),
                  };
                }
              }
            } else if (steady && !firstAtSecondEdge) {
              const close = retained.length === 1 ? first.end : peerEnd(retained.length);
              recordHeld(first.start, close, firstOpening.values);
            } else {
              await compare([first], false, firstAtSecondEdge ? steady ? peerEnd(1) : peer[1].start : undefined);
              await compare(peer.slice(firstAtSecondEdge ? 2 : 1, retained.length), true);
            }
            if (differences.length > maxDifferences) {
              differences.sort(compareDifferences);
              differences.length = maxDifferences;
              truncated = true;
            }
            continue;
          }
          if (sparseClock && !sparseClock.single) {
            const { heldWindows, firstWindowEnd, pulseWindows } = sparseClock;
            const sparseExhaustion = pair > 0 && sparseClock.subsequentExhaustion || sparseClock.exhaustion;
            const [left, right] = await Promise.all(([0, 1] as const).map(side =>
              firstEnableTail(events(side, end, orderedStrobes ||
                sparseClock.goldenEndsFirst && sources[side].meta.supportsOrderedHistory === true),
              firstWindowEnd ?? start)));
            if (left && right) {
              const changes = left.changes + right.changes;
              const equal = sameValue(left.value, right.value, options);
              const open = left.changeTime ?? right.changeTime ?? start;
              const firstWindow = pulseWindows?.[0];
              const openingHeld = firstWindow && firstWindow.mode !== "aligned" && open > firstWindow.start &&
                (filteredSide === 0 || right.changes > 0);
              const goldenAperture = filteredSide === 1 && firstWindow?.mode === "aligned" && left.changes === 1 &&
                !right.changes && pulseWindows?.find(window => open < window.end);
              if (changes === 0 && equal || heldWindows?.length && !equal && (changes === 0 ||
                  changes === 1 && !openingHeld && (goldenAperture || left.withinFirstEnable && right.withinFirstEnable) &&
                  sameValue(left.initial, right.initial, options))) {
                if (!equal && heldWindows) {
                  for (const span of heldWindows)
                    recordHeld(max(goldenAperture ? goldenAperture.start : span.start, open), span.end, [left.value, right.value]);
                  if (differences.length > maxDifferences) {
                    differences.sort(compareDifferences);
                    differences.length = maxDifferences;
                    truncated = true;
                  }
                }
                if (sparseExhaustion)
                  conditionExhaustions.push({ pair, ...windowIdentity, ...sparseExhaustion });
                continue;
              }
            }
            if (pulseWindows?.length && sources.every(source => source.meta.supportsOrderedHistory === true)) {
              const [left, right] = await Promise.all(([0, 1] as const).map(side =>
                readCycleChanges(events(side, end, true), end)));
              const leftPulses = left && sameTickPulses(left);
              const rightPulses = right && sameTickPulses(right);
              if (left && right && leftPulses && rightPulses && sameValue(left.initial, right.initial, options)) {
                const times = orderedStrobes ? [...new Set([...leftPulses.keys(), ...rightPulses.keys()])]
                  .sort((a, b) => a < b ? -1 : a > b ? 1 : 0) : [];
                let next = 0;
                for (const span of pulseWindows) {
                  while (next < times.length && times[next] < span.end) {
                    const time = times[next++];
                    if (time < span.start || span.mode === "opening" && time !== span.start) continue;
                    const referenceChanges = leftPulses.get(time) ?? [];
                    const candidateChanges = span.mode === "aligned" || time === span.start
                      ? rightPulses.get(time) ?? [] : [];
                    const order = firstDifferentIntermediate(referenceChanges, candidateChanges,
                      left.initial, right.initial, options);
                    if (order === undefined) continue;
                    // At a later opening the secondary value can remain held
                    // through the golden strobe after the secondary iterator advances.
                    const close = span.heldEnd ??
                      (span.mode === "goldenWindow" && !referenceChanges.length ? span.end : time);
                    const row = recordHeld(time, close, [referenceChanges[order] ?? left.initial,
                      candidateChanges[order] ?? right.initial]);
                    if (row) {
                      row.orderedChanges = { reference: referenceChanges, candidate: candidateChanges };
                      row.changeOrders = {
                        reference: Math.min(order + 1, referenceChanges.length),
                        candidate: Math.min(order + 1, candidateChanges.length),
                      };
                    }
                    break;
                  }
                }
                if (differences.length > maxDifferences) {
                  differences.sort(compareDifferences);
                  differences.length = maxDifferences;
                  truncated = true;
                }
                if (sparseExhaustion) {
                  let exhaustion = sparseExhaustion;
                  const final = pulseWindows.at(-1)!;
                  const previous = pulseWindows.at(-2);
                  if (sparseClock.goldenEndsFirst && previous && leftPulses.size) {
                    const following = await nextChange(0, final.end - referenceScale, recordingEnd(0), true);
                    const pending = following ?? await nextChange(0, previous.end - referenceScale, end, true);
                    if (pending !== undefined) exhaustion = strobeExhaustion(0, max(final.start, pending), end);
                  }
                  conditionExhaustions.push({ pair, ...windowIdentity, ...exhaustion });
                }
                continue;
              }
            }
            if (pulseWindows?.length && offset === 0n) {
              let previousOpening: ComparisonDifference | undefined;
              for (const window of pulseWindows) {
                if (window.mode === "opening") {
                  const { values, changes } = await sampleOpening(window.start);
                  if (previousOpening && !changes?.reference.length && !changes?.candidate.length &&
                      previousOpening.referenceValue === values[0] && previousOpening.candidateValue === values[1]) {
                    previousOpening = undefined;
                    continue;
                  }
                  const row = recordHeld(window.start, window.heldEnd ?? window.end, values);
                  if (row && changes && (changes.reference.length > 1 || changes.candidate.length > 1)) {
                    row.orderedChanges = changes;
                    row.changeOrders = { reference: Number(changes.reference.length > 0), candidate: Number(changes.candidate.length > 0) };
                  }
                  previousOpening = row;
                  continue;
                }
                const left = events(0, window.end, orderedStrobes);
                const right = window.mode === "aligned" ? events(1, window.end, orderedStrobes) :
                  strobeOpeningValues(events(1, window.start, orderedStrobes), [window]);
                const onGlitch = orderedStrobes ? (row: Omit<ComparisonDifference, "pair" | "window">) => {
                  differences.push({ ...row, pair, ...windowIdentity });
                } : undefined;
                try {
                  for await (const row of compareStrobeWindows(left, right, [window], scales, offset, options, operation,
                    false, [], true, undefined, undefined, end, onGlitch)) {
                    differences.push({ ...row, pair, ...windowIdentity });
                  }
                } finally {
                  await Promise.all([left.return(undefined), right.return(undefined)]);
                }
              }
              if (sparseExhaustion) conditionExhaustions.push({ pair, ...windowIdentity, ...sparseExhaustion });
              if (differences.length > maxDifferences) {
                differences.sort(compareDifferences);
                differences.length = maxDifferences;
                truncated = true;
              }
              continue;
            }
            if (!matchingPoints) {
              issues.push({ pair, reason: "Changing data in different cycle-filtered clock sequences requires Verdi nCompare." });
              continue;
            }
          }
          if (!intervals.length && !heldSpan && !disjoint) {
            if (narrowClock?.exhaustion)
              conditionExhaustions.push({ pair, ...windowIdentity, ...narrowClock.exhaustion });
            if (laggingEnabledClock && differences.length > maxDifferences) {
              differences.length = maxDifferences;
              truncated = true;
            }
            continue;
          }
          if (disjoint) {
            const values = await Promise.all(([0, 1] as const).map(side => {
              const window = disjoint[side];
              const sample = disjointSampleTimes?.[side];
              const from = sample ?? window.start;
              const to = sample ?? max(window.start, window.end - 1n);
              return heldValue(valueChanges(physicalEvents(sources[side], signals[side], from,
                to, scales[side], offsets[side], operation, sample === undefined && orderedStrobes)));
            }));
            recordHeld(max(disjoint[0].start, disjoint[1].start), min(disjoint[0].end, disjoint[1].end), values);
            continue;
          }
          if (filterExhaustion && (discarded.length || shiftedWindows)) {
            const boundary = intervals[0]?.start ?? end;
            const owners = [0, 1] as const;
            const pending = await Promise.all(owners.map(async side => {
              const earlier = (shiftedWindows ? skippedWindows[side] : discarded)
                .filter(span => span.end <= boundary);
              for (const range of earlier) {
                const change = await nextChange(side, range.start - scales[side], range.end - scales[side], orderedStrobes);
                if (change !== undefined && change < range.end) return true;
              }
              return false;
            }));
            if (pending.some(Boolean)) {
              if (exhaustedClockLags && intervals.length) {
                const { start, end } = intervals[0];
                const values = await Promise.all(owners.map(side => heldValue(valueChanges(physicalEvents(
                  sources[side], signals[side], start, start, scales[side], offsets[side], operation, false,
                )))));
                recordHeld(start, end, values);
              }
              conditionExhaustions.push({ pair, ...windowIdentity, ...filterExhaustion });
              continue;
            }
          }
          if (heldSpan) {
            if (orderedStrobes) {
              issues.push({ pair, reason: "Ordered comparison of different enabled strobe sequences requires Verdi nCompare." });
              continue;
            }
            let spans: CycleComparisonSpan[] | undefined;
            if (heldSpan.cycle) {
              const [left, right] = await Promise.all([
                readCycleChanges(events(0, recordingEnd(0)), end),
                readCycleChanges(events(1, recordingEnd(1)), end),
              ]);
              if (left && right) spans = multiEnableCycleDifferences(heldSpan.cycle, heldSpan, left, right, end, options);
            } else {
              const [referenceValue, candidateValue] = await Promise.all([heldValue(events(0)), heldValue(events(1))]);
              if (referenceValue !== undefined && candidateValue !== undefined) {
                const values = [referenceValue, candidateValue] as const;
                spans = sameValue(...values, options) ? [] : heldSpan.spans.map(window => ({ ...window, values }));
              }
            }
            if (!spans) {
              issues.push({ pair, reason: "Comparison of different enabled strobe windows with changing data requires Verdi nCompare." });
              continue;
            }
            if (spans.length) {
              for (const { start, end, values } of spans)
                differences.push({
                  pair, ...windowIdentity,
                  startFs: String(start), endFsExclusive: String(end),
                  candidateStartFs: String(localCandidate(start)), candidateEndFsExclusive: String(localCandidate(end)),
                  referenceTick: String(start / referenceScale), candidateTick: String(localCandidate(start) / candidateScale),
                  referenceValue: values![0], candidateValue: values![1],
                });
              if (differences.length > maxDifferences) {
                differences.sort(compareDifferences);
                differences.length = maxDifferences;
                truncated = true;
              }
            }
            if (exhausted) {
              conditionExhaustions.push({ pair, ...windowIdentity, ...exhausted });
              break;
            }
            continue;
          }
          const rules = options.trigger!;
          const cycle = filteredSide === undefined && ("periodFs" in rules.reference || "periodFs" in rules.candidate);
          const { reference: referenceRule, candidate: candidateRule } = rules;
          let unequalHistories: Awaited<ReturnType<typeof cycleHistories>> | undefined;
          let retainedCycle: ReturnType<typeof retainedUnequalCycleData>;
          let reopenCycle: ReturnType<typeof reopenedUnequalCycle>;
          if (unequalPeriods && "periodFs" in referenceRule) {
            const shift = offset < 0n ? -offset : offset;
            const histories = await cycleHistories(shift);
            const [left, right] = histories;
            const inRangeChanges = histories.map(history => history?.transitions.filter(change => change.time <= end));
            const bounded = left && right && sameValue(left.initial, right.initial, options) &&
              inRangeChanges.every((changes, side) => changes &&
                (!changes.length || changes.length === 2 && changes[1].value === histories[side]!.initial));
            const staticSingleWindow = intervals.length === 1 && inRangeChanges.every(changes => changes?.length === 0);
            retainedCycle = retainedUnequalCycleData(histories, { start, end }, unequalPeriods.periods,
              unequalPeriods.widths, offset, options);
            if (retainedCycle && unequalPeriods.tails.some((tail, side) => {
              const pending = retainedCycle!.pendingTimes[side];
              return pending !== undefined && tail.closes !== undefined && tail.closes <= pending;
            })) retainedCycle = undefined;
            retainedUnequalData = retainedCycle !== undefined;
            if (!bounded && !staticSingleWindow && !retainedCycle) {
              issues.push({ pair, reason: "Held or repeated changes across unequal periodic apertures require Verdi nCompare." });
              if (unequalExhaustion) {
                recordUnequalExhaustion("unresolved", false);
                break;
              }
              continue;
            }
            if (!retainedCycle && closesAfterSelection && unequalPeriods.tails.some(tail => tail.opens !== undefined) &&
                !histories.every((history, side) => history?.transitions.find(change => change.time > end)?.time ===
                  unequalPeriods.tails[side].closes)) {
              reopenCycle = bounded ? reopenedUnequalCycle(histories, unequalPeriods.tails,
                { start, end }, unequalPeriods.periods, unequalPeriods.widths, offset) : undefined;
              if (!reopenCycle) {
                issues.push({ pair, reason: "An unequal periodic condition reopens after the selection." });
                recordUnequalExhaustion("unresolved", false);
                continue;
              }
              retainedUnequalData = reopenCycle.mode === "original";
            }
            if (bounded) unequalHistories = histories;
          }
          const periodicLookahead = (offset !== 0n || orderedStrobes) && nativePairLimit !== undefined &&
            sharedEnables && condition.length === 1 && condition[0].start === start && condition[0].end === end &&
            "periodFs" in referenceRule && "periodFs" in candidateRule &&
            referenceRule.periodFs === candidateRule.periodFs && referenceRule.delayFs === candidateRule.delayFs &&
            referenceRule.widthFs === candidateRule.widthFs;
          const setupOnly = [rules.reference, rules.candidate].every(rule =>
            "clock" in rule && BigInt(rule.holdFs ?? "0") === 0n);
          const opensAtSelectionEnd = sharedEnables && condition.length === 1 &&
            enables[position]?.traces.every(rows => rows.at(-1)?.time === end && rows.at(-1)?.active);
          let comparisonWindows = retainedCycle ? intervals.filter(window => window.start < retainedCycle!.comparisonStop) : intervals;
          let restartExhaustion: 0 | 1 | undefined;
          let restartExhaustionAt: bigint | undefined;
          let glitchBefore: bigint | undefined;
          let retainedEnd: ReopenedCyclePlan["retainedEnd"];
          let repeatedRow: ReopenedCyclePlan["repeatedRow"];
          if ((sharedRestart || repeatedRestarts && sharedEnables) && intervals.length) {
            const [left, right] = await Promise.all([
              readCycleChanges(events(0, recordingEnd(0), true), end),
              readCycleChanges(events(1, recordingEnd(1), true), end),
            ]);
            const resumed = left && right && (sharedRestart
              ? sharedRestart[0].time === sharedRestart[1].time
                ? reopenedCycleWindows([left, right], intervals, sharedRestart[0].time, sharedRestart[0].handoff, options)
                : staggeredCycleWindows([left, right], intervals, sharedRestart, options)
              : repeatedCycleWindows([left, right], intervals, repeatedRestarts!, options, repetitionLimit));
            if (!resumed) {
              issues.push({ pair, reason: "Ordered data transitions across this periodic enable restart require Verdi nCompare." });
              continue;
            }
            comparisonWindows = resumed.windows;
            restartExhaustion = resumed.exhaustedSide;
            glitchBefore = resumed.glitchBefore;
            restartExhaustionAt = resumed.exhaustedAt;
            retainedEnd = resumed.retainedEnd;
            repeatedRow = resumed.repeatedRow;
          } else if (orderedStrobes && cycle && (multipleEnables || opensAtSelectionEnd)) {
            issues.push({ pair, reason: "Ordered comparison across periodic enable intervals requires Verdi nCompare." });
            continue;
          }
          if (!orderedStrobes && cycle && (multipleEnables || opensAtSelectionEnd)) {
            const finalGate = condition.at(-1);
            const lastSpan = intervals.at(-1);
            const openAtEnd = sharedEnables && finalGate?.end === end && lastSpan && lastSpan.end < end;
            const tailBoundary = openAtEnd ? end : undefined;
            const [leftTail, rightTail] = await Promise.all([
              firstEnableTail(events(0), firstEnableEnd, tailBoundary),
              firstEnableTail(events(1), firstEnableEnd, tailBoundary),
            ]);
            const cycleRule = sharedEnables && "periodFs" in rules.reference && "periodFs" in rules.candidate
              ? rules.reference : undefined;
            const convergence = cycleRule && compareCycleGapConvergence(
              leftTail, rightTail, intervals, condition, cycleRule, { start, end }, options);
            let changeResult: ReturnType<typeof compareCycleChangeInEnable> |
              ReturnType<typeof compareCycleChangeAfterSelection>;
            const singleChange = (tail: Awaited<ReturnType<typeof firstEnableTail>>) => {
              if (tail?.changes === 1 && !tail.atEnd) return tail;
              if (tail?.changes === 0 && tail.atEnd?.value !== undefined)
                return { ...tail, value: tail.atEnd.value, changeTime: tail.atEnd.time };
            };
            const leftChange = singleChange(leftTail);
            const rightChange = singleChange(rightTail);
            if (!convergence && cycleRule && leftChange && rightChange &&
                min(leftChange.changeTime!, rightChange.changeTime!) < end) {
              const latest = max(leftChange.changeTime!, rightChange.changeTime!);
              const enabledAtEnd = latest !== end || enables[position]?.traces.every(rows => rows.at(-1)?.active);
              const pending = await Promise.all([
                nextChange(0, end), nextChange(1, end),
              ]);
              if (enabledAtEnd && pending.every(change => change === undefined))
                changeResult = comparePairedCycleTransitions(leftChange, rightChange, intervals, condition,
                  cycleRule, { start, end }, options);
            }
            const bothHeld = leftTail?.changes === 0 && rightTail?.changes === 0 &&
              !leftTail.atEnd && !rightTail.atEnd;
            const heldUntilEnd = leftTail && rightTail && [leftTail, rightTail].every(tail =>
              tail.changes === 0 || tail.changes === 1 && tail.changeTime === end);
            if (!convergence && cycleRule && heldUntilEnd && condition.length <= 3 && intervals.length > 1) {
              const tails = [leftTail, rightTail] as const;
              const pending = await Promise.all(([0, 1] as const).map(side => {
                const tail = tails[side]!;
                return tail.atEnd?.time ?? tail.changeTime ?? nextChange(side, end);
              }));
              if (pending[0] !== undefined && pending[1] !== undefined) {
                const [leftOpening, rightOpening] = await Promise.all([
                  enables[position]?.enableAt[0](pending[0]), enables[position]?.enableAt[1](pending[1]),
                ]);
                if (leftOpening !== undefined && rightOpening !== undefined)
                  changeResult = compareCycleChangesAfterSelection([leftTail.initial, rightTail.initial],
                    [pending[0], pending[1]], [leftOpening, rightOpening], intervals, condition,
                    { start, end }, cycleRule, options);
              } else if (bothHeld && condition.length === 2) {
                const side = pending[0] !== undefined ? 0 : pending[1] !== undefined ? 1 : undefined;
                if (side !== undefined) {
                  const change = pending[side]!;
                  const nextEnable = await enables[position]?.enableAt[side](change);
                  if (nextEnable !== undefined)
                    changeResult = compareCycleChangeAfterSelection(
                      side === 0 ? leftTail.initial : rightTail.initial,
                      side === 0 ? rightTail.initial : leftTail.initial,
                      side, change, nextEnable, intervals, condition, { start, end }, cycleRule, options);
                }
              }
            }
            if (!convergence && !changeResult && !bothHeld && cycleRule && intervals.length > 1 && condition.length > 1) {
              const steadySide = leftTail?.changes === 0 && !leftTail.atEnd ? 0 :
                rightTail?.changes === 0 && !rightTail.atEnd ? 1 : undefined;
              if (steadySide !== undefined) {
                const movingSide = steadySide === 0 ? 1 : 0;
                const history = await readCycleChanges(events(movingSide, recordingEnd(movingSide)), end);
                if (history?.transitions.length && history.transitions[0].time <= end &&
                    await nextChange(steadySide, start) === undefined) {
                  const steady = (steadySide === 0 ? leftTail : rightTail)!.initial;
                  const { initial, transitions } = history;
                  const [first, second] = transitions;
                  const returnedAt = transitions.length > 2
                    ? transitions.find(event => event.time >= end)?.time
                    : second?.time;
                  const enableCheck = returnedAt ?? (first.time === end ? end : undefined);
                  const returnEnable = enableCheck === undefined || (enableCheck < end
                    ? condition.some(gate => gate.start <= enableCheck && enableCheck < gate.end)
                    : await enables[position]?.enableAt[movingSide](enableCheck));
                  if (returnEnable !== undefined) {
                    changeResult = compareCycleChangesInLastEnable(history, steady, movingSide,
                      intervals, condition, { start, end }, cycleRule, returnEnable !== false, options);
                    changeResult ??= compareCycleChangesAcrossEnables(history, steady, movingSide,
                      intervals, condition, end, returnEnable !== false, options);
                    changeResult ??= compareCycleChangesStartingInFirstGap(history, steady, movingSide,
                      intervals, condition, { start, end }, cycleRule, returnEnable !== false, options);
                    changeResult ??= compareCycleChangesStartingInFinalGap(history, steady, movingSide,
                      intervals, condition, end, returnEnable !== false, options);
                    if (!changeResult && transitions.length > 2) {
                      changeResult = compareCycleChangesInEnable(history, steady, movingSide,
                        intervals, condition, end, returnEnable !== false, options);
                    } else if (!changeResult && (!second || second.value === initial)) {
                      let endSample: { enabled: boolean; strobe: boolean } | undefined;
                      if (condition.length === 2 && (first.time === end || returnedAt !== undefined && returnedAt >= end)) {
                        const origin = start + BigInt(cycleRule.delayFs ?? "0");
                        const period = BigInt(cycleRule.periodFs);
                        const enabled = await enables[position]?.enableAt[movingSide](end);
                        if (enabled !== undefined)
                          endSample = { enabled: enabled !== false,
                            strobe: end >= origin && (end - origin) % period === 0n };
                      }
                      changeResult = compareCycleChangeInEnable({ initial, first, last: returnedAt }, steady, movingSide,
                        intervals, condition, end, returnEnable !== false, options, endSample);
                      if (!changeResult && returnedAt !== undefined)
                        changeResult = compareCycleGapPulse({ initial, first, last: returnedAt }, steady, movingSide,
                          intervals, condition, end, returnEnable !== false, options);
                    }
                  }
                }
              }
            }
            const resolvedChanges = convergence ?? changeResult;
            const gap = resolvedChanges ?? (cycleRule && compareCycleEnableGap(
              leftTail, rightTail, intervals, condition, cycleRule, start, options));
            if (gap) {
              const stableSide = gap.side === 0 ? 1 : 0;
              const stableSignal = signals[stableSide];
              const stableScale = scales[stableSide];
              const finalGate = condition.at(-1)!;
              const afterGap = intervals.filter(span => span.start > gap.change);
              const stableNext = resolvedChanges ? undefined : await nextChange(stableSide, openAtEnd ? end - 1n : end);
              const stableChangesAtEnd = stableNext === end;
              const enableAt = enables[position]?.enableAt;
              const futureGate = stableNext !== undefined && !stableChangesAtEnd &&
                  gap.exhaustedAt !== undefined && finalGate.end === end
                ? await enableAt?.[stableSide](stableNext) : undefined;
              if (futureGate === false) {
                // nCompare advances the continuing data stream past the selected
                // range before reaching the next enable and reports it exhausted.
                const at = condition[0].start;
                conditionExhaustions.push({ pair, ...windowIdentity,
                  ...strobeExhaustion(stableSide, at, end),
                });
                continue;
              }
              // A packed slice may retain its value while the owning dump
              // record advances. nCompare advances the owning signal stream.
              let comparedTail = resolvedChanges !== undefined;
              if (!gap.beganDifferent && stableChangesAtEnd && gap.exhaustedAt === finalGate.start &&
                  afterGap.length === 1 && intervals.length >= 2) {
                const previous = intervals[intervals.length - 2];
                gap.spans = [{ start: gap.side === 0 ? afterGap[0].start : finalGate.start, end: previous.end }];
                comparedTail = true;
              }
              if (!gap.beganDifferent && typeof futureGate === "bigint" && futureGate > end &&
                  gap.exhaustedAt === finalGate.start && afterGap.length === 1 && intervals.length >= 2 &&
                  await enableAt?.[gap.side](stableNext!) === futureGate) {
                const changingNext = await nextChange(gap.side === 0 ? 0 : 1, end - 1n);
                const previous = intervals[intervals.length - 2];
                gap.spans = changingNext === undefined || changingNext > futureGate
                  ? [{ start: futureGate, end: previous.end }] : [];
                comparedTail = true;
              }
              if (!comparedTail && !gap.beganDifferent && stableNext === undefined && gap.exhaustedAt === finalGate.start &&
                  finalGate.end === end && afterGap.length === 1 && afterGap[0].start >= finalGate.start &&
                  ("slice" in stableSignal || stableSignal.bitOffset !== undefined)) {
                const signalChange = await nextChange(stableSide, gap.change - stableScale, end);
                if (signalChange === gap.change) {
                  const laterChange = await nextChange(stableSide, finalGate.start - stableScale, end);
                  comparedTail = true;
                  if (laterChange === undefined) {
                    gap.spans = afterGap;
                    gap.exhaustedAt = undefined;
                  } else {
                    const previous = intervals[intervals.length - 2];
                    gap.spans = [{ start: gap.side === 0 ? afterGap[0].start : finalGate.start, end: previous.end }];
                  }
                }
              }
              // With one remaining positive strobe, a later transition of the
              // changing stream leaves the mismatch already opened in that gate.
              if (openAtEnd && !gap.beganDifferent && stableNext === undefined &&
                  gap.exhaustedAt === finalGate.start && afterGap.length === 1)
                comparedTail = true;
              const tails = comparedTail ? [] : await Promise.all(([0, 1] as const).map(side => {
                const last = recordingEnd(side);
                if (end >= last) return true;
                return heldValue(valueChanges(physicalEvents(
                  sources[side], signals[side], end, last, scales[side], offsets[side], operation, false)))
                  .then(value => value !== undefined);
              }));
              if (!comparedTail && (stableNext !== undefined || tails.some(held => !held))) {
                issues.push({ pair, reason: "A multi-enable cycle with further data changes beyond the selected range requires Verdi nCompare." });
                continue;
              }
              const spans: CycleComparisonSpan[] = gap.spans;
              for (const { start: from, end: to, values } of spans) differences.push({
                pair, ...windowIdentity, startFs: String(from), endFsExclusive: String(to),
                candidateStartFs: String(localCandidate(from)), candidateEndFsExclusive: String(localCandidate(to)),
                referenceTick: String(from / referenceScale), candidateTick: String(localCandidate(from) / candidateScale),
                referenceValue: values?.[0] ?? gap.reference, candidateValue: values?.[1] ?? gap.candidate,
              });
              if (differences.length > maxDifferences) {
                differences.sort(compareDifferences);
                differences.length = maxDifferences;
                truncated = true;
              }
              if (gap.exhaustedAt !== undefined) {
                const side = "exhaustedSide" in gap ? gap.exhaustedSide : gap.side;
                conditionExhaustions.push({
                  pair, ...windowIdentity, ...strobeExhaustion(side === 0 ? 0 : 1, gap.exhaustedAt, end),
                });
              }
              continue;
            }
            if (multipleEnables && (!leftTail?.withinFirstEnable || !rightTail?.withinFirstEnable ||
                ((leftTail.changes || rightTail.changes) && !sameValue(leftTail.value, rightTail.value, options)))) {
              issues.push({ pair, reason: "A multi-enable cycle comparison with changing data requires Verdi nCompare." });
              continue;
            }
          }
          let overlapExhaustionTime: bigint | undefined;
          let overlapHeldThrough: bigint | undefined;
          let overlapClosing: { window: TimeWindow; time: bigint } | undefined;
          const overlapExhaustion = overlappingClockTail?.exhaustion;
          if (overlapExhaustion) {
            const { side, lastEdge, pendingFrom, referenceOpening, hold, heldThrough,
              secondaryOpening, cycleClose, referenceReopens } = overlapExhaustion;
            let pending = await nextChange(side, pendingFrom - scales[side], end,
              sources[side].meta.supportsOrderedHistory === true);
            const previous = comparisonWindows.at(-2);
            // A stable change between the strobes can still be pending when
            // the secondary stream has no later change to advance to.
            if (pending === undefined && (secondaryOpening !== undefined || referenceReopens) &&
                previous && previous.end < pendingFrom)
              pending = await nextChange(side, previous.end - scales[side], pendingFrom - scales[side]);
            overlapExhaustionTime = pending === undefined ? lastEdge : max(referenceOpening, pending);
            if (pending === undefined) {
              overlapHeldThrough = heldThrough;
            } else {
              const last = comparisonWindows.at(-1)!;
              if (pending < last.end) {
                let close = overlapExhaustionTime + hold;
                if (secondaryOpening === undefined && !referenceReopens) close = min(last.end, close);
                // A value already pending at the secondary opening is also
                // held through the secondary periodic filter's close.
                else if (cycleClose !== undefined && secondaryOpening !== undefined && pending <= secondaryOpening)
                  close = max(close, cycleClose);
                overlapClosing = { window: last, time: min(end, close) };
              }
            }
          }
          // A later value change can end the native iterator's held mismatch even outside the selected range.
          const lookAhead = closingStrobe !== undefined || cycleGateEnd !== undefined;
          const comparisonEvents = (side: 0 | 1) => {
            const history = events(side, lookAhead ? recordingEnd(side) : end, orderedStrobes);
            if (pairedEnabledWindows || laggingEnabledClock && (side === 1 || laggingEnabledClock.holdGolden) ||
                narrowClock && (narrowClock.laggingSide === side || narrowClock.holdBoth))
              return strobeOpeningValues(history, comparisonWindows);
            // Before the first golden strobe opens, retain the value from
            // the secondary opening and ignore intervening golden changes.
            if (side === 0 && narrowClock?.referenceOpening !== undefined)
              return holdUntilStrobeOpens(history, comparisonWindows[0].start, narrowClock.referenceOpening);
            return history;
          };
          const left = comparisonEvents(0);
          const right = comparisonEvents(1);
          const retained: ComparisonDifference[] = [];
          const glitches: ComparisonDifference[] = [];
          let completeMeasurement = false;
          let pendingPeriodicData: boolean | undefined = false;
          const finalPair = overlappingClockTail?.finalPair;
          const finalWindow = comparisonWindows.at(-1);
          const localRow = (row: Omit<ComparisonDifference, "pair" | "window">) => {
            const candidateStart = localCandidate(BigInt(row.candidateStartFs!));
            const rowStart = BigInt(row.startFs);
            const rowEnd = BigInt(row.endFsExclusive);
            const retained = retainedEnd && rowStart === retainedEnd.start ? retainedEnd.end :
              overlapClosing && rowStart >= overlapClosing.window.start &&
                rowStart < overlapClosing.time && rowEnd >= overlapClosing.window.end ? overlapClosing.time : undefined;
            return { ...row, pair, ...windowIdentity, candidateStartFs: String(candidateStart),
              endFsExclusive: retained === undefined ? row.endFsExclusive : String(retained),
              candidateEndFsExclusive: String(localCandidate(retained ?? BigInt(row.candidateEndFsExclusive!))),
              candidateTick: String(candidateStart / candidateScale) };
          };
          const onGlitch = orderedStrobes ? (row: Omit<ComparisonDifference, "pair" | "window">) => {
            const time = BigInt(row.startFs);
            if (glitchBefore !== undefined && time >= glitchBefore ||
                finalPair?.referenceAtSelectionEnd && finalWindow && time >= finalWindow.start) return;
            const changes = row.orderedChanges;
            if (periodicLookahead && changes) {
              const reference = changes.reference;
              const candidate = changes.candidate;
              const count = Math.max(reference.length, candidate.length);
              // A mismatch that lasts through the entire tick is already reported by the strobe span.
              const staysDifferent = Array.from({ length: count }, (_, index) => !sameValue(
                reference[Math.min(index, reference.length - 1)] ?? row.referenceValue,
                candidate[Math.min(index, candidate.length - 1)] ?? row.candidateValue, options,
              )).every(Boolean);
              if (staysDifferent) return;
            }
            if (glitches.length < maxDifferences) glitches.push(localRow(row));
            else truncated = true;
          } : undefined;
          const samples = compareStrobeWindows(left, right, comparisonWindows, scales, offset, options, operation, setupOnly,
            condition, sharedEnables, closingStrobe, cycleGateEnd, end, onGlitch, closingTimes, retainedEnd?.start,
            extendedStarts, overlapHeldThrough ?? sparseClock?.single?.heldThrough ?? terminalStrobeOpening,
            unequalPeriods !== undefined || narrowClock !== undefined ||
              pairedEnabledWindows !== undefined || laggingEnabledClock !== undefined,
            measureStrobe(pair, windowStart, end, requiredStrobeWindows > 0));
          try {
            for (;;) {
              const row = await samples.next();
              if (row.done === true) {
                if (row.value.missing) issues.push({ pair, reason: "missingSample" });
                if (requiredStrobeWindows && needsStrobeDuration(window) && !row.value.missing &&
                    !retainedEnd && !overlapClosing && !finalPair && !repeatedRow &&
                    differences.length === precedingDifferences && retained.every(row => row.candidateSampleFs !== undefined))
                  completeMeasurement = true;
                const side = restartExhaustion ?? row.value.exhaustedSide;
                if (side !== undefined) {
                  const at = restartExhaustionAt ?? sharedRestart?.[side].time ?? enableStarts?.[side] ?? condition[0].start;
                  conditionExhaustions.push({ pair, ...windowIdentity,
                    ...strobeExhaustion(side, at, end),
                  });
                }
                break;
              }
              retained.push(localRow(row.value));
              if (retained.length > maxDifferences) {
                retained.pop();
                truncated = true;
                break;
              }
            }
            if (repeatedRow) {
              const rows = [...retained, ...glitches];
              for (const row of rows) {
                const repeats = BigInt(row.startFs) === repeatedRow.start ? repeatedRow.count : 1;
                for (let count = 0; count < repeats; count++) differences.push(row);
              }
              truncated ||= repeatedRow.truncated === true;
            } else differences.push(...retained, ...glitches);
            if (periodicLookahead && !lookAhead) {
              const period = BigInt(referenceRule.periodFs);
              const delay = BigInt(referenceRule.delayFs ?? "0");
              const width = BigInt(referenceRule.widthFs ?? "0");
              const shift = offset < 0n ? -offset : offset;
              if (width > 0n && shift < width && shift < period - width && end >= start + delay + 2n * period) {
                // The pending datum uses the settled value. The strobe comparison above retains ordered changes.
                const histories = await cycleHistories(shift);
                const lookahead = shiftedCycleLookahead(histories, { start, end }, period, delay, width, offsets, options);
                const row = lookahead && recordHeld(lookahead.start, lookahead.end, lookahead.values);
                if (row && lookahead) row.nativeOutOfWindowValues = [lookahead.evidence];
              }
            }
            if (unequalPeriods && unequalHistories && retained.length &&
                (!closesAfterSelection || reopenCycle?.mode === "original" && !reopenCycle.suppressLookahead) &&
                "periodFs" in referenceRule) {
              const [goldenPeriod, secondaryPeriod] = unequalPeriods.periods;
              const width = BigInt(referenceRule.widthFs!);
              const lastDifference = BigInt(retained.at(-1)!.startFs);
              const aperture = intervals.find(window => window.start <= lastDifference && lastDifference < window.end);
              const pending = aperture && shiftedCycleLookahead(
                unequalHistories, { start, end }, goldenPeriod, 0n, width, offsets, options, aperture,
              );
              if (pending) {
                const paired = intervals.find(window => window.start === pending.start);
                let pendingWindows: TimeWindow[] = [];
                let complete = true;
                let consumesPeer = true;
                if (goldenPeriod < secondaryPeriod && secondaryPeriod < 2n * goldenPeriod) {
                  if (paired) pendingWindows.push({ start: pending.start,
                    end: end < pending.start + goldenPeriod ? paired.end : min(pending.end, unequalPeriods.secondaryClose) });
                } else if (goldenPeriod > secondaryPeriod && goldenPeriod < 2n * secondaryPeriod &&
                    (pending.start - start) % secondaryPeriod !== 0n) {
                  ({ windows: pendingWindows, complete, pending: consumesPeer } = fasterSecondaryPendingWindows(
                    start, pending.start, end, goldenPeriod, secondaryPeriod, ...unequalPeriods.widths,
                  ));
                } else if (goldenPeriod > secondaryPeriod || paired) {
                  complete = false;
                }
                for (const window of pendingWindows) {
                  const row = recordHeld(window.start, window.end, pending.values);
                  if (row) row.nativeOutOfWindowValues = [{ ...pending.evidence,
                    anchorFs: String(window.start - offsets[pending.evidence.side === "reference" ? 0 : 1]) }];
                }
                if (!complete) {
                  issues.push({ pair, reason: "Pending data at the end of unequal periodic apertures requires Verdi nCompare." });
                  completeMeasurement = false;
                  pendingPeriodicData = undefined;
                } else if (pendingWindows.length) {
                  completeMeasurement = false;
                  pendingPeriodicData = consumesPeer;
                }
              }
            }
            if (reopenCycle?.mode === "reopen" && unequalHistories && retained.length && reopenCycle.limits.length) {
              const { anchor, limits, shiftedSide } = reopenCycle;
              const next = reopenCycle.next[shiftedSide]!;
              const values = unequalHistories.map(history => history!.initial);
              const anchorValue = (await sampleAt(anchor))[shiftedSide];
              values[shiftedSide] = next.value;
              for (const stop of limits) {
                const row = recordHeld(anchor, stop, values);
                if (row && anchorValue !== undefined) row.nativeOutOfWindowValues = [{
                  side: shiftedSide === 0 ? "reference" : "candidate",
                  anchorFs: String(anchor - offsets[shiftedSide]), anchorValue, reportedValue: next.value,
                  windowEndFs: String(end - offsets[shiftedSide]), recordedFs: String(next.time - offsets[shiftedSide]),
                }];
              }
              completeMeasurement = false;
            }
            if (retainedCycle && retained.length) {
              if (retainedCycle.closing !== undefined && retained.length > 1) {
                const last = retained.at(-1)!;
                last.endFsExclusive = String(retainedCycle.closing);
                last.candidateEndFsExclusive = String(retainedCycle.closing - offset);
                pendingPeriodicData = true;
              } else if (retainedCycle.windows) {
                const firstWindow = retainedCycle.windows.windows[0];
                const readAt = max(firstWindow.start, retainedCycle.settledAt ?? firstWindow.start);
                const [referenceValue, candidateValue] = await sampleAt(readAt);
                for (const window of retainedCycle.windows.windows) {
                  const from = max(window.start, readAt);
                  if (from !== window.start && from >= window.end) continue;
                  const row = recordHeld(from, window.end, [referenceValue, candidateValue]);
                  if (row) {
                    row.referenceSampleFs = row.startFs;
                    row.candidateSampleFs = row.candidateStartFs;
                  }
                }
                pendingPeriodicData = retainedCycle.windows.complete ? retainedCycle.windows.pending : undefined;
                if (!retainedCycle.windows.complete)
                  issues.push({ pair, reason: "Held data resumes beyond the verified unequal periodic apertures." });
              }
              completeMeasurement = false;
            }
            if (completeMeasurement) measuredStrobeWindows++;
            const previousWindow = comparisonWindows.at(-2);
            const lastDifference = retained.at(-1);
            if (finalPair?.secondaryEdgeAtOpening && finalWindow && previousWindow && lastDifference &&
                BigInt(lastDifference.endFsExclusive) <= previousWindow.start) {
              // A pending secondary change beyond the selection can supply
              // the last pair after the iterator has already reported a difference.
              const pending = await nextChange(1, end);
              if (pending !== undefined) {
                const [values, pendingValues] = await Promise.all([sampleAt(finalWindow.start), sampleAt(pending)]);
                if (values[0] !== undefined && values[1] !== undefined && sameValue(values[0], values[1], options))
                  recordHeld(finalWindow.start, finalWindow.end, [values[0], pendingValues[1]]);
              }
            }
            if (narrowClock?.exhaustion) {
              const goldenWindow = narrowClock.exhaustedGoldenWindow;
              const pending = goldenWindow && await nextChange(0, goldenWindow.start - scales[0],
                goldenWindow.end, sources[0].meta.supportsOrderedHistory === true);
              const exhaustion = pending !== undefined && pending < goldenWindow!.end
                ? strobeExhaustion(0, pending, end)
                : narrowClock.exhaustion;
              conditionExhaustions.push({ pair, ...windowIdentity, ...exhaustion });
            }
            if (overlapExhaustion && overlapExhaustionTime !== undefined)
              conditionExhaustions.push({ pair, ...windowIdentity,
                ...strobeExhaustion(overlapExhaustion.side, overlapExhaustionTime, end) });
            if (sparseClock?.single && sparseClock.exhaustion) {
              let exhaustion = sparseClock.exhaustion;
              if (pair > 0) {
                const { side } = sparseClock.single;
                const ordered = sources[side].meta.supportsOrderedHistory === true;
                const firstChange = await nextChange(side, start - scales[side], recordingEnd(side), ordered);
                exhaustion = strobeExhaustion(side, firstChange ?? start, end);
              }
              conditionExhaustions.push({ pair, ...windowIdentity, ...exhaustion });
            }
            if (clockTail) {
              const close = comparisonWindows.at(-1)!.end;
              // nCompare advances to the next recorded data change before reporting
              // the missing clock, even if same-tick glitches are excluded from differences.
              const pending = await Promise.all(([0, 1] as const).map(side =>
                nextChange(side, close - scales[side], end, sources[side].meta.supportsOrderedHistory === true)));
              const next = pending.reduce<bigint | undefined>((earliest, time) =>
                time === undefined ? earliest : earliest === undefined ? time : min(earliest, time), undefined);
              conditionExhaustions.push({ pair, ...windowIdentity,
                ...strobeExhaustion(clockTail.side, next ?? clockTail.lastEdge, end) });
            }
            if (filterExhaustion) {
              const last = comparisonWindows.at(-1);
              const activeSide = filterExhaustion.side === "reference" ? 1 : 0;
              const remainingClock = last && shiftedWindows &&
                skippedWindows[activeSide].some(span => span.start >= last.end);
              const changedAtClose = remainingClock &&
                await nextChange(activeSide, last.end - scales[activeSide], last.end, orderedStrobes) === last.end;
              if (unpairedEnabledClock || retained.length || glitches.length || changedAtClose)
                conditionExhaustions.push({ pair, ...windowIdentity, ...filterExhaustion });
            }
            differences.sort(compareDifferences);
            if (differences.length > maxDifferences) {
              differences.length = maxDifferences;
              truncated = true;
            }
          } catch (error) {
            operation.throwIfAborted();
            issues.push({ pair, reason: error instanceof Error ? error.message : String(error) });
            pendingPeriodicData = undefined;
          } finally {
            await Promise.all([
              samples.return({ missing: false }), left.return(undefined), right.return(undefined),
            ]);
          }
          if (reopenCycle?.mode === "reopen") {
            if (unequalExhaustion) {
              const { side, time } = reopenCycle;
              addPeriodicExhaustion(strobeExhaustion(side, time ?? unequalPeriods!.openings[side], end), time !== undefined);
            }
            periodicConditionCursor.set(cursorKey, {
              offset, side: reopenCycle.peer.side === 0 ? "reference" : "candidate", group: periodicGroup, tail: "none",
              reopened: reopenCycle.peer,
            });
            break;
          }
          if (unequalExhaustion && reopenCycle?.mode === "original" && reopenCycle.side !== undefined) {
            const side = reopenCycle.side;
            addPeriodicExhaustion(strobeExhaustion(side, unequalPeriods!.openings[side], end), false);
            periodicConditionCursor.set(cursorKey, { offset, side: side === 0 ? "reference" : "candidate", group: periodicGroup, tail: "none" });
            break;
          }
          if (unequalExhaustion) {
            const tail = retainedCycle?.retainsOriginalOpening ? "opening" : pendingPeriodicData === undefined ? "unresolved" :
              pendingPeriodicData ? "pending" : !retainedUnequalData && closingSides?.every(Boolean) ? "closed" : "none";
            recordUnequalExhaustion(tail, differences.length > precedingDifferences);
            break;
          }
          if (retainedCycle && pendingPeriodicData !== undefined && differences.length > precedingDifferences)
            periodicConditionCursor.set(cursorKey, {
              offset, side: "reference", group: periodicGroup, tail: "none", selectionConsumed: true,
            });
          continue;
        }
        if (window.sampleClocks) {
          const clocks = window.sampleClocks;
          if (firstCycle > lastCycle) {
            if (exhaustedSampleSide !== undefined && exhaustedClockTime !== undefined) {
              const at = exhaustedClockTime + offsets[exhaustedSampleSide];
              conditionExhaustions.push({ pair, ...windowIdentity, ...strobeExhaustion(exhaustedSampleSide, at, end) });
              if ((hasClockFilter || nativeClockPair || declaredClockGate) && nativePairLimit !== undefined) break;
            }
            continue;
          }
          const count = lastCycle - firstCycle + 1;
          const referenceRule = options.trigger?.reference;
          const candidateRule = options.trigger?.candidate;
          const width = (rule?: ComparisonTrigger) => BigInt(
            !rule ? "0" : "periodFs" in rule ? rule.widthFs ?? "0" :
              mixedSampleTriggers || nativeClockPair || declaredClockGate ? rule.holdFs ?? "0" : "0",
          );
          const referenceWidth = singlePeriod?.[0] ? end - start : width(referenceRule);
          const candidateWidth = singlePeriod?.[1] ? candidateStop - candidateStart : width(candidateRule);
          const hasWidth = referenceWidth > 0n || candidateWidth > 0n;
          const replayMixedZeroClockSample = mixedZeroClockSample && mixedZeroClockOpening !== "independent";
          const firstMixedZeroClockPair = mixedZeroClockOpening === "first" && pair === 0;
          const left = sampledValues(
            reference,
            leftSignal,
            clocks[0].ticks,
            firstCycle,
            lastCycle,
            operation,
            Boolean(mixedZeroClock),
          );
          const right = sampledValues(
            candidate,
            rightSignal,
            clocks[1].ticks,
            candidateFirst,
            candidateFirst + count - 1,
            operation,
            Boolean(mixedZeroClock),
          );
          const referenceCycles = clocks[0].filteredCycles;
          const candidateCycles = clocks[1].filteredCycles;
          const primaryRule = (rule: ComparisonTrigger | undefined) =>
            rule && "periodFs" in rule ? rule.clockFilter ?? rule : rule;
          const holdEnds = (side: 0 | 1, width: bigint) => clockPlan && clockPlan.gateEnds[side]?.map((close, cycle) =>
            min(close, clockSampleTime(clocks[side], cycle, scales[side]) + width));
          const referenceHoldEnds = holdEnds(0, referenceWidth);
          const candidateHoldEnds = holdEnds(1, candidateWidth);
          const setupHold = [
            sampledStability(reference, leftSignal, clocks[0], firstCycle, count,
              referenceScale, primaryRule(referenceRule), { start, end }, operation,
              Boolean((nativeClockPair || clockPlan) && options.digitalSampling === "ordered"),
              referenceHoldEnds || undefined, clockPlan ? clockPlan.gateStarts[0] : undefined, Boolean(nativeClockPair)),
            sampledStability(candidate, rightSignal, clocks[1], candidateFirst, count,
              candidateScale, primaryRule(candidateRule), { start: candidateStart, end: candidateStop }, operation,
              Boolean((nativeClockPair || clockPlan) && options.digitalSampling === "ordered"),
              candidateHoldEnds || undefined, clockPlan ? clockPlan.gateStarts[1] : undefined, Boolean(nativeClockPair)),
          ];
          const cycleChecks = [
            referenceCycles && sampledStability(reference, leftSignal, referenceCycles.periodSamples, firstCycle, count,
              referenceScale, referenceRule, { start, end }, operation),
            candidateCycles && sampledStability(candidate, rightSignal, candidateCycles.periodSamples, candidateFirst, count,
              candidateScale, candidateRule, { start: candidateStart, end: candidateStop }, operation),
          ];
          let missing = false;
          const counts = sampleCounts(pair, "pairedSamples");
          let terminalMismatch = false;
          let reportedExhaustion = false;
          try {
            for (let cycle = firstCycle; cycle <= lastCycle; cycle++) {
              operation.throwIfAborted();
              const candidateCycle = candidateFirst + cycle - firstCycle;
              const referenceTime = clockSampleTime(clocks[0], cycle, referenceScale);
              const candidateTime = clockSampleTime(clocks[1], candidateCycle, candidateScale);
              const measured = counts &&
                (measurements?.referenceStartFs === undefined || referenceTime >= measurements.referenceStartFs) &&
                (measurements?.candidateCutoffFs === undefined || candidateTime <= measurements.candidateCutoffFs)
                ? counts : undefined;
              const [a, b, leftClock, rightClock, leftPeriod, rightPeriod] = await Promise.all([
                left.next(), right.next(), setupHold[0].next(), setupHold[1].next(),
                cycleChecks[0]?.next(), cycleChecks[1]?.next(),
              ]);
              const leftStability = [...(leftClock.value ?? []), ...(leftPeriod?.value ?? [])];
              const rightStability = [...(rightClock.value ?? []), ...(rightPeriod?.value ?? [])];
              if (replayMixedZeroClockSample && firstMixedZeroClockPair) {
                const sample = zeroClock[0] ? a.value : b.value;
                const time = zeroClock[0] ? clockSampleTime(clocks[0], cycle, referenceScale)
                  : clockSampleTime(clocks[1], candidateFirst, candidateScale);
                const begin = zeroClock[0] ? start : candidateStart;
                const stop = zeroClock[0] ? end : candidateStop;
                const scale = zeroClock[0] ? referenceScale : candidateScale;
                if (sample?.changed && begin < time && time < stop) {
                  // The first pair checks the zero-period span before the clock
                  // cursor has advanced to the comparison sample.
                  const rows = zeroClock[0] ? leftStability : rightStability;
                  rows.push({ kind: "cycle", startFs: String(begin), endFs: String(stop),
                    sampleFs: String(begin), changeFs: String(time), changeTick: String(time / scale) });
                }
              }
              if (leftStability.length || rightStability.length) {
                if (measured) measured.unstable++;
                terminalMismatch = cycle === lastCycle;
                for (const row of leftStability)
                  stabilityViolations.push({ ...row, pair, ...windowIdentity, side: "reference" });
                for (const row of rightStability)
                  stabilityViolations.push({ ...row, pair, ...windowIdentity, side: "candidate" });
                if (stabilityViolations.length > maxDifferences) {
                  stabilityViolations.sort(compareStability);
                  stabilityViolations.length = maxDifferences;
                  truncated = true;
                }
                continue;
              }
              if (
                a.done ||
                b.done ||
                a.value.value === undefined ||
                b.value.value === undefined
              ) {
                missing = true;
                if (measured) measured.missing++;
                continue;
              }
              if (clockPlan && ((clockPlan.gateEnds[0]?.[cycle] ?? end) < start ||
                  (clockPlan.gateEnds[1]?.[candidateCycle] ?? candidateStop) < candidateStart))
                continue;
              if (measured) measured.compared++;
              if (sameValue(a.value.value, b.value.value, options)) continue;
              if (measured) measured.mismatched++;
              terminalMismatch = cycle === lastCycle;
              const referenceTick = clocks[0].ticks[cycle];
              const candidateTick = clocks[1].ticks[candidateCycle];
              // The period selects eligible clock edges and limits the hold interval.
              const referenceSpan = referenceCycles && referenceRule && "periodFs" in referenceRule
                ? min(referenceCycles.widths[cycle], BigInt(referenceRule.clockFilter?.holdFs ?? "0")) : referenceWidth;
              const candidateSpan = candidateCycles && candidateRule && "periodFs" in candidateRule
                ? min(candidateCycles.widths[candidateCycle], BigInt(candidateRule.clockFilter?.holdFs ?? "0")) : candidateWidth;
              // A change on the retained clock sample keeps the opening of
              // the selection as its report endpoint.
              const alignedChange = candidateTime + offset === referenceTime;
              const referenceChangedAtOpening = mixedZeroClock && zeroClock[0] &&
                (replayMixedZeroClockSample ? !firstMixedZeroClockPair :
                  a.value.changed || (alignedChange || window.candidatePastEnd) && b.value.changed);
              const candidateChangedAtOpening = mixedZeroClock && zeroClock[1] &&
                (replayMixedZeroClockSample ? !firstMixedZeroClockPair : b.value.changed || alignedChange && a.value.changed);
              const referenceStop = referenceChangedAtOpening ? max(start, candidateStart + offset) :
                window.candidatePastEnd && nativePurePeriod && offset < 0n ? candidateEnd + offset : end;
              const candidateClose = window.candidatePastEnd && nativePurePeriod && offset === 0n ? candidateTime :
                candidateChangedAtOpening ? candidateStart :
                  min(candidateStop, candidateHoldEnds?.[candidateCycle] ?? candidateTime + candidateSpan);
              differences.push({
                pair,
                ...windowIdentity,
                cycle,
                startFs: String(referenceTime),
                endFsExclusive: String(options.trigger
                  ? min(referenceStop, referenceHoldEnds?.[cycle] ?? referenceTime + referenceSpan)
                  : referenceTime + 1n),
                ...(options.trigger && { candidateSampleFs: String(candidateTime) }),
                ...(clockPlan && { referenceSampleFs: String(referenceTime) }),
                ...((hasWidth || declaredClockGate || window.candidatePastEnd || (nativeClockPair || nativeFilteredPeriods) &&
                  candidateTime > candidateStop) &&
                  { candidateStartFs: String(candidateTime), candidateEndFsExclusive: String(candidateClose) }),
                referenceTick: String(referenceTick),
                candidateTick: String(candidateTick),
                referenceValue: a.value.value,
                candidateValue: b.value.value,
              });
              if (differences.length > maxDifferences) {
                differences.sort(compareDifferences);
                differences.pop();
                truncated = true;
                // Later cycles for this signal cannot improve the retained prefix.
                if (
                  BigInt(differences.at(-1)?.startFs ?? "0") <=
                  referenceTime
                )
                  break;
              }
            }
            if (!window.candidatePastEnd && terminalMismatch && exhaustedSampleSide !== undefined &&
                !(nativePurePeriod && exhaustedSampleSide === 1 &&
                  clockSampleTime(clocks[1], candidateFirst + count - 1, candidateScale) + candidateWidth > candidateStop)) {
              const sampleIndex = exhaustedSampleSide === 0 ? lastCycle : candidateFirst + count - 1;
              // The first signal pair reports the raw terminal edge. Subsequent pairs use the retained edge.
              const useRawClock = pair === 0 || !clocks[exhaustedSampleSide].filteredCycles;
              const localTime = (useRawClock ? exhaustedClockTime : undefined) ??
                clockSampleTime(clocks[exhaustedSampleSide], sampleIndex, scales[exhaustedSampleSide]);
              const at = localTime + offsets[exhaustedSampleSide];
              conditionExhaustions.push({ pair, ...windowIdentity, ...strobeExhaustion(exhaustedSampleSide, at, end) });
              reportedExhaustion = true;
            }
          } catch (error) {
            operation.throwIfAborted();
            issues.push({
              pair,
              reason: error instanceof Error ? error.message : String(error),
            });
          } finally {
            await Promise.all([
              left.return(undefined), right.return(undefined),
              ...setupHold.map(iterator => iterator.return(undefined)),
              ...cycleChecks.map(iterator => iterator?.return(undefined)),
            ]);
          }
          if (missing) issues.push({ pair, reason: "missingSample" });
          if ((hasClockFilter || nativeClockPair || nativePurePeriod || declaredClockGate) && nativePairLimit !== undefined && reportedExhaustion)
            break;
          continue;
        }

        if (emptyCondition) {
          conditionExhaustions.push({ ...emptyCondition, pair, ...windowIdentity });
          break;
        }
        const pairedWindows = enable?.pairedConditionWindows;
        if (pairedWindows?.some(window => window.start < window.end) &&
            pairedWindows.some(window => window.start > window.end)) {
          const rows: ComparisonDifference[][] = pairedWindows.map(() => []);
          let missing = false;
          try {
            for (const [index, window] of pairedWindows.entries()) {
              const { start: opening, end: closing } = window;
              if (opening === closing) continue;
              const left = physicalEvents(reference, leftSignal, opening, max(opening, closing),
                referenceScale, 0n, operation, ordered);
              const right = physicalEvents(candidate, rightSignal, opening, max(opening, closing),
                candidateScale, offset, operation, ordered);
              if (opening > closing) {
                const [referenceValue, candidateValue] = await Promise.all([
                  conditionOpeningValue(left, opening), conditionOpeningValue(right, opening),
                ]);
                if (referenceValue === undefined || candidateValue === undefined) missing = true;
                else if (!sameValue(referenceValue, candidateValue, options)) {
                  const through = window.nextDisjointClose ?? pairedWindows[index + 1]?.start ?? closing;
                  rows[index].push({
                    pair, ...windowIdentity,
                    startFs: String(opening), endFsExclusive: String(through),
                    candidateStartFs: String(opening - offset), candidateEndFsExclusive: String(through - offset),
                    referenceTick: String(opening / referenceScale),
                    candidateTick: String((opening - offset) / candidateScale),
                    referenceValue, candidateValue,
                    ...(through < opening && { nativeCode: 510 as const }),
                  });
                }
                continue;
              }
              const edges = compareToleranceEdges(left, right, { start: opening, end: closing },
                { reference: referenceScale, candidate: candidateScale, offset }, options, ordered, operation,
                [{ time: opening, active: true }, { time: closing, active: false }], enable.earlierOpeningSides);
              try {
                for (;;) {
                  const entry = await edges.next();
                  if (entry.done === true) {
                    missing ||= entry.value;
                    break;
                  }
                  // At exhaustion the shorter side can close a held mismatch after the common window.
                  // Only mismatches that started within the common window are reported.
                  if (closing > window.overlapEnd && BigInt(entry.value.startFs) >= window.overlapEnd) continue;
                  rows[index].push({ pair, ...windowIdentity, ...entry.value });
                  if (rows[index].length > maxDifferences) {
                    truncated = true;
                    break;
                  }
                }
              } finally {
                await edges.return(false);
              }
            }
            let pending: { report: ComparisonDifference; values: ComparisonDifference } | undefined;
            for (let index = 0; index < rows.length; index++) {
              const windowRows = rows[index];
              const window = pairedWindows[index];
              const first = windowRows[0];
              const last = windowRows.at(-1);
              const previous = pending;
              pending = undefined;
              if (previous && first?.startFs === String(window.start)) {
                const previousWindow = pairedWindows[index - 1];
                const previousDisjoint = previousWindow.start > previousWindow.end;
                const currentDisjoint = window.start > window.end;
                const matchesPrevious = previous.values.referenceValue === first.referenceValue &&
                  previous.values.candidateValue === first.candidateValue;
                let retain = previousDisjoint && !currentDisjoint;
                if (!previousDisjoint && matchesPrevious) {
                  const unchangedInGap = async (events: AsyncGenerator<TimedValue>, value: string) => {
                    for await (const event of events) {
                      if (event.time >= window.start) break;
                      if (event.time >= previousWindow.end && event.value !== value) return false;
                    }
                    return true;
                  };
                  const unchanged = await Promise.all([
                    unchangedInGap(physicalEvents(reference, leftSignal, previousWindow.end, window.start,
                      referenceScale, 0n, operation, ordered), first.referenceValue),
                    unchangedInGap(physicalEvents(candidate, rightSignal, previousWindow.end, window.start,
                      candidateScale, offset, operation, ordered), first.candidateValue),
                  ]);
                  retain = unchanged.every(Boolean);
                }
                if (retain) {
                  const through = currentDisjoint ? window.end : BigInt(first.endFsExclusive);
                  previous.report.endFsExclusive = String(through);
                  previous.report.candidateEndFsExclusive = String(through - offset);
                  windowRows.shift();
                  if (!currentDisjoint && first === last && through === window.end)
                    pending = { report: previous.report, values: first };
                }
              }
              if (windowRows.length && window.nextDisjointClose !== undefined) {
                index++;
              } else if (last && windowRows.length && (window.start > window.end || last.endFsExclusive === String(window.end))) {
                pending = { report: last, values: last };
              }
              differences.push(...windowRows);
            }
          } catch (error) {
            operation.throwIfAborted();
            issues.push({ pair, reason: error instanceof Error ? error.message : String(error) });
          }
          if (missing) issues.push({ pair, reason: "missingSample" });
          if (enable.exhausted) {
            conditionExhaustions.push({ ...enable.exhausted, pair, ...windowIdentity });
            break;
          }
          continue;
        }
        if (conditionSamples) {
          for (let sampleIndex = 0; sampleIndex < conditionSamples.length; sampleIndex++) {
            const { start: sample, end: close, consumesNext } = conditionSamples[sampleIndex];
            if (sample === close) continue;
            try {
              const [referenceValue, candidateValue] = await Promise.all([
                conditionOpeningValue(physicalEvents(reference, leftSignal, sample, sample, referenceScale, 0n, operation, ordered), sample),
                conditionOpeningValue(physicalEvents(candidate, rightSignal, sample, sample, candidateScale, offset, operation, ordered), sample),
              ]);
              if (referenceValue === undefined || candidateValue === undefined)
                issues.push({ pair, reason: "missingSample" });
              else if (!sameValue(referenceValue, candidateValue, options)) {
                differences.push({
                  pair, ...windowIdentity,
                  startFs: String(sample), endFsExclusive: String(close),
                  candidateStartFs: String(sample - offset), candidateEndFsExclusive: String(close - offset),
                  referenceTick: String(sample / referenceScale), candidateTick: String((sample - offset) / candidateScale),
                  referenceValue, candidateValue,
                  ...(close < sample && { nativeCode: 510 as const }),
                });
                // The report closing in the next window consumes that comparison for this signal.
                if (consumesNext) sampleIndex++;
              }
            } catch (error) {
              operation.throwIfAborted();
              issues.push({ pair, reason: error instanceof Error ? error.message : String(error) });
            }
          }
          if (enable?.exhausted) {
            conditionExhaustions.push({ ...enable.exhausted, pair, ...windowIdentity });
            break;
          }
          continue;
        }
        const orderedComparison = ordered || Boolean(clockComparisonWindows && orderedStrobes);
        const projectedClockWindows = clockComparisonWindows && (strobe?.synchronizedAperture || strobe?.independentlyGatedApertures);
        const comparisonOffset = projectedClockWindows ? strobe.apertureOffset : offset;
        let candidateSeed: TimedValue | undefined;
        if (replayCandidate) {
          const previous = windows[position - 1];
          const first = previous ? previous.end + 1n : BigInt(candidate.meta.start) * candidateScale;
          const remaining = valueChanges(physicalEvents(candidate, rightSignal, first, candidateEnd,
            candidateScale, 0n, operation, orderedComparison));
          try {
            for await (const event of remaining) {
              if (event.time < first) continue;
              if (!candidateSeed) candidateSeed = event;
              else {
                start = candidateSeed.time;
                break;
              }
            }
          } finally {
            await remaining.return(undefined);
          }
          if (!previous && candidateSeed) start = candidateSeed.time;
        }
        const referenceEvents = physicalEvents(
          reference,
          leftSignal,
          apertureStart,
          end,
          referenceScale,
          0n,
          operation,
          orderedComparison,
        );
        let right = physicalEvents(
          candidate,
          rightSignal,
          replayCandidate ? min(start, candidateEnd) : apertureStart,
          nativeTimeComparison && offset === 0n ? min(end, candidateEnd) : end,
          candidateScale,
          comparisonOffset,
          operation,
          orderedComparison,
        );
        let left = referenceEvents;
        const openingChanges = strobe?.retainedClockOpeningOnly && orderedStrobes
          ? { reference: new Map<bigint, string[]>(), candidate: new Map<bigint, string[]>() }
          : undefined;
        if (strobe?.retainedClockOpeningOnly && clockComparisonWindows) {
          left = strobeOpeningValues(left, clockComparisonWindows, openingChanges?.reference);
          right = strobeOpeningValues(right, clockComparisonWindows, openingChanges?.candidate);
        }
        if (candidateSeed && start !== windowStart) {
          // An out-of-recording seek in an unshifted nCompare window
          // resumes with the candidate event already read for the window.
          const referenceValue = await heldValue(physicalEvents(reference, leftSignal, windowStart, windowStart,
            referenceScale, 0n, operation, false));
          if (referenceValue === undefined || candidateSeed.value === undefined ||
              !sameValue(referenceValue, candidateSeed.value, options))
            continue;
          left = (async function* () {
            yield { time: start, value: referenceValue };
            for await (const event of referenceEvents)
              if (event.time > windowStart) yield event;
          })();
        }
        const clippedWindows = clockComparisonWindows ?? overlaps;
        if (measurements && clockComparisonWindows)
          measurements.strobeWindows = clockComparisonWindows;
        const condition = clippedWindows
          ? clippedWindows.flatMap(({ start, end }) => [{ time: start, active: true }, { time: end, active: false }])
          : ordered && enable?.synchronized && (aggregate || nativePairLimit !== undefined) ? enable.traces[0] : undefined;
        if (options.edgeTolerance || condition) {
          const comparisonScales = { reference: referenceScale, candidate: candidateScale, offset: comparisonOffset };
          const replayAperture = clockReplayWindows && clockComparisonWindows && strobe?.synchronizedAperture;
          const stableSharedAperture = !orderedComparison && !replayAperture && clockComparisonWindows &&
            comparisonOffset === 0n && referenceScale === candidateScale && options.trigger &&
            "clock" in options.trigger.reference && "clock" in options.trigger.candidate;
          const apertureCycles = strobe?.retainedCommonApertures &&
            new Map(strobe.retainedCommonApertures.map(({ start }, cycle) => [String(start), cycle]));
          const edges = replayAperture
            ? replayClockWindows(left, right, clockReplayWindows, apertureStart, comparisonScales,
              options, orderedComparison, operation, replayAperture,
              Boolean(leftSignal.slice || rightSignal.slice || leftSignal.sourceWidth || rightSignal.sourceWidth))
            : compareToleranceEdges(left, right, { start: clockComparisonWindows ? apertureStart : start, end }, comparisonScales, options, orderedComparison,
              operation, condition, orderedComparison && overlaps ? enable?.earlierOpeningSides : undefined,
              nativePairLimit !== undefined && !options.trigger && options.condition !== undefined && !enable?.exhausted,
              clockComparisonWindows && strobe?.synchronizedAperture?.setup ? strobe.synchronizedAperture : undefined);
          const retainedClose = strobe?.retainedClockClose;
          const retainedTerminal = strobe?.retainedTerminalClock;
          const gapExhaustion = strobe?.clockGapExhaustion;
          const staggeredReopen = strobe?.staggeredClockReopen;
          let terminalMismatch = false;
          let apertureRow: ComparisonDifference | undefined;
          try {
            for (;;) {
              const entry = await edges.next();
              if (entry.done === true) {
                if (entry.value) issues.push({ pair, reason: "missingSample" });
                break;
              }
              const row = entry.value;
              if (retainedClose && BigInt(row.endFsExclusive) === retainedClose.lastAperture.end) terminalMismatch = true;
              if (retainedTerminal?.earlierClose !== undefined)
                row.endFsExclusive = row.candidateEndFsExclusive = String(retainedTerminal.earlierClose);
              if (projectedClockWindows) {
                const referenceReportScale = max(referenceScale, candidateScale);
                const referenceTime = floorToTick(BigInt(row.startFs), referenceReportScale);
                const candidateTime = floorToTick(BigInt(row.candidateStartFs ?? row.startFs), candidateScale);
                const candidateEnd = floorToTick(BigInt(row.candidateEndFsExclusive ?? row.endFsExclusive), candidateScale);
                row.startFs = String(referenceTime);
                row.endFsExclusive = String(floorToTick(BigInt(row.endFsExclusive), referenceReportScale));
                row.referenceTick = String(referenceTime / referenceScale);
                row.candidateStartFs = String(candidateTime);
                row.candidateEndFsExclusive = String(candidateEnd);
                row.candidateTick = String(candidateTime / candidateScale);
              }
              const difference = { pair, ...windowIdentity, ...row, ...(stableSharedAperture &&
                row.startFs === row.candidateStartFs && { referenceSampleFs: row.startFs, candidateSampleFs: row.startFs,
                  ...(apertureCycles?.has(row.startFs) && { cycle: apertureCycles.get(row.startFs) }) }) } as ComparisonDifference;
              if (openingChanges) {
                const reference = openingChanges.reference.get(BigInt(row.startFs)) ?? [];
                const candidate = openingChanges.candidate.get(BigInt(row.candidateStartFs)) ?? [];
                if (reference.length || candidate.length) {
                  difference.orderedChanges = { reference, candidate };
                  difference.changeOrders = { reference: Number(reference.length > 0), candidate: Number(candidate.length > 0) };
                }
              }
              differences.push(difference);
              if (gapExhaustion && BigInt(row.startFs) === gapExhaustion.aperture.start &&
                  BigInt(row.endFsExclusive) === gapExhaustion.aperture.end) apertureRow = difference;
              if (staggeredReopen && BigInt(row.startFs) === staggeredReopen.prefix.start &&
                  BigInt(row.endFsExclusive) === staggeredReopen.prefix.end) apertureRow = difference;
              if (differences.length > maxDifferences) {
                differences.sort(compareDifferences);
                const latest = differences.pop()!;
                truncated = true;
                if (!replayAperture && BigInt(latest.startFs) <= BigInt(row.startFs)) break;
              }
            }
            if (retainedClose) {
              const { side, lastSample, lastAperture } = retainedClose;
              conditionExhaustions.push({ pair, ...windowIdentity,
                ...strobeExhaustion(side, terminalMismatch ? lastAperture.start : lastSample, end) });
            }
            if (gapExhaustion && !truncated) {
              const { side, aperture, close, reopen, referenceHoldEnd } = gapExhaustion;
              const [referenceNext, candidateNext] = await Promise.all([
                nextRecordedChange(reference, leftSignal, aperture.end - referenceScale, referenceScale, operation, undefined, orderedStrobes),
                nextRecordedChange(candidate, rightSignal, aperture.end - candidateScale, candidateScale, operation, undefined, orderedStrobes),
              ]);
              const held = apertureRow && referenceNext === undefined && candidateNext === undefined;
              const pendingCandidatePulse = side === 1 && orderedStrobes && candidateNext === undefined && !held
                ? await nextRecordedChange(candidate, rightSignal, aperture.start, candidateScale, operation,
                  aperture.end / candidateScale, true)
                : undefined;
              const anchor = (side === 1 ? candidateNext ?? pendingCandidatePulse : referenceNext) ?? (held ? reopen : aperture.start);
              if (apertureRow && referenceNext === undefined) {
                const stop = held || side === 1 && candidateNext !== undefined && candidateNext > end ? close :
                  side === 0 && candidateNext !== undefined && candidateNext > end ? referenceHoldEnd : aperture.end;
                apertureRow.endFsExclusive = apertureRow.candidateEndFsExclusive = String(stop);
              }
              conditionExhaustions.push({ pair, ...windowIdentity, ...strobeExhaustion(side, anchor, end) });
            }
            if (staggeredReopen && !truncated) {
              const { prefix, prefixClose, lateSide, opening, resumed, commonCloses } = staggeredReopen;
              const stopTick = end / referenceScale;
              const [referenceNext, candidateNext] = apertureRow ? await Promise.all([
                nextRecordedChange(reference, leftSignal, prefix.start, referenceScale, operation, stopTick, orderedStrobes),
                nextRecordedChange(candidate, rightSignal, prefix.start, candidateScale, operation, stopTick, orderedStrobes),
              ]) : [undefined, undefined];
              const heldPrefix = apertureRow !== undefined && referenceNext === undefined && candidateNext === undefined;
              if (apertureRow && heldPrefix) {
                apertureRow.endFsExclusive = apertureRow.candidateEndFsExclusive = String(prefixClose);
                if (resumed.length === 1) break;
              }
              const samplesAt = lateSide === 1 ? [opening, ...resumed.map(window => window.start)] :
                resumed.map(window => window.start);
              const ticks = samplesAt.map(time => time / referenceScale);
              const samples = [
                sampledValues(reference, leftSignal, ticks, 0, ticks.length - 1, operation, false, orderedStrobes),
                sampledValues(candidate, rightSignal, ticks, 0, ticks.length - 1, operation, false, orderedStrobes),
              ];
              let previousMismatch: [string, string] | undefined;
              try {
                for (const [index, from] of samplesAt.entries()) {
                  const [a, b] = await Promise.all(samples.map(sample => sample.next()));
                  const referenceValue = a.value?.changes?.[0] ?? a.value?.value;
                  const candidateValue = b.value?.changes?.[0] ?? b.value?.value;
                  if (referenceValue === undefined || candidateValue === undefined) {
                    issues.push({ pair, reason: "missingSample" });
                    break;
                  }
                  const priorMismatch = previousMismatch;
                  previousMismatch = undefined;
                  if (sameValue(referenceValue, candidateValue, options)) continue;
                  const returnsAtOpening = a.value?.value !== undefined && b.value?.value !== undefined &&
                    sameValue(a.value.value, b.value.value, options);
                  let to: bigint;
                  if (lateSide === 1) {
                    // The candidate reopening can consume its first common edge.
                    // A retained prefix instead resumes at that edge and stays
                    // held through the last common aperture.
                    if (heldPrefix) {
                      if (index !== 1) continue;
                      to = commonCloses.at(-1)!;
                    } else if (index === 0) {
                      to = returnsAtOpening && resumed.length > 1 ? resumed[0].start : resumed[0].end;
                    } else {
                      if (index === 1 && priorMismatch || index === resumed.length) continue;
                      to = index === 1 && !returnsAtOpening ? commonCloses[0] : resumed[index - 1].end;
                    }
                  } else {
                    // A repeated mismatch consumes the next opening before
                    // the two cursors can report those values again.
                    if (index === 0 && heldPrefix ||
                        priorMismatch?.[0] === referenceValue && priorMismatch[1] === candidateValue) continue;
                    to = resumed[index].end;
                  }
                  previousMismatch = [referenceValue, candidateValue];
                  const orderedChanges = orderedStrobes ? {
                    reference: a.value?.changes ?? [], candidate: b.value?.changes ?? [],
                  } : undefined;
                  const hasChanges = orderedChanges && (orderedChanges.reference.length > 0 || orderedChanges.candidate.length > 0);
                  differences.push({ pair, ...windowIdentity, startFs: String(from), endFsExclusive: String(to),
                    candidateStartFs: String(from), candidateEndFsExclusive: String(to),
                    referenceTick: String(ticks[index]), candidateTick: String(ticks[index]),
                    referenceValue, candidateValue, ...(hasChanges && { orderedChanges,
                      changeOrders: { reference: Number(orderedChanges.reference.length > 0), candidate: Number(orderedChanges.candidate.length > 0) } }),
                    ...(to < from && { nativeCode: 510 as const }) });
                  if (differences.length > maxDifferences) {
                    differences.sort(compareDifferences);
                    differences.length = maxDifferences;
                    truncated = true;
                    break;
                  }
                  if (heldPrefix && lateSide === 1) break;
                }
              } finally {
                await Promise.all(samples.map(sample => sample.return(undefined)));
              }
            }
            if (retainedTerminal && !truncated) {
              const sampleFs = retainedTerminal.sample ?? end;
              const tick = sampleFs / referenceScale;
              const samples = [sampledValues(reference, leftSignal, [tick], 0, 0, operation, true, orderedStrobes),
                sampledValues(candidate, rightSignal, [tick], 0, 0, operation, true, orderedStrobes)];
              try {
                const [a, b] = (await Promise.all(samples.map(sample => sample.next()))).map(item => item.value);
                const referenceValue = a?.changes?.[0] ?? a?.value;
                const candidateValue = b?.changes?.[0] ?? b?.value;
                if (referenceValue !== undefined && candidateValue !== undefined &&
                    (a?.changed || b?.changed) && !sameValue(referenceValue, candidateValue, options)) {
                  if (differences.length >= maxDifferences) truncated = true;
                  else differences.push({ pair, ...windowIdentity, startFs: String(sampleFs), endFsExclusive: String(retainedTerminal.stop),
                    candidateStartFs: String(sampleFs), candidateEndFsExclusive: String(retainedTerminal.stop),
                    referenceTick: String(tick), candidateTick: String(tick), referenceValue, candidateValue,
                    ...(orderedStrobes && { orderedChanges: { reference: a?.changes ?? [], candidate: b?.changes ?? [] },
                      changeOrders: { reference: Number(Boolean(a?.changes?.length)), candidate: Number(Boolean(b?.changes?.length)) } }) });
                }
              } finally {
                await Promise.all(samples.map(sample => sample.return(undefined)));
              }
            }
          } catch (error) {
            operation.throwIfAborted();
            issues.push({ pair, reason: error instanceof Error ? error.message : String(error) });
          } finally {
            await edges.return(false);
          }
          if (overlaps && enable?.exhausted) {
            conditionExhaustions.push({ ...enable.exhausted, pair, ...windowIdentity });
            break;
          }
          if (gapExhaustion || staggeredReopen) break;
          continue;
        }
        let active: ComparisonDifference | undefined;
        let skippedWhileDifferent = false;
        let lastComparedLeft: string | undefined;
        let lastComparedRight: string | undefined;
        let leftValue: string | undefined;
        let rightValue: string | undefined;
        let missing = false;
        const gates = enables[position]?.traces;
        // For synchronous nCompare enables, a mismatch still present at the
        // selection end can span a closed interval. A recovered pair reports
        // the enabled intervals separately.
        let splitClosedIntervals = false;
        const gateIndex = [0, 0];
        const gateActive = [false, false];
        let anyEnabled = false;
        let bothEnabled = false;
        const pairDifferences: ComparisonDifference[] = [];
        try {
          if (nativePairLimit !== undefined && !ordered && !options.trigger && enable?.synchronized &&
              enable.traces[0].filter(change => change.active).length > 1) {
            const [referenceEnd, candidateEnd] = await Promise.all([
              heldValue(physicalEvents(reference, leftSignal, end, end, referenceScale, 0n, operation, false)),
              heldValue(physicalEvents(candidate, rightSignal, end, end, candidateScale, offset, operation, false)),
            ]);
            splitClosedIntervals = referenceEnd !== undefined && candidateEnd !== undefined &&
              sameValue(referenceEnd, candidateEnd, options);
          }
          let [a, b] = await Promise.all([left.next(), right.next()]);
          let time = start;
          function flush() {
            if (
              active &&
              hasDuration(active)
            )
              pairDifferences.push(active);
            active = undefined;
          }
          while (time <= end) {
            operation.throwIfAborted();
            const referenceChanges: string[] = [];
            const candidateChanges: string[] = [];
            while (!a.done && a.value.time <= time) {
              if (
                ordered &&
                a.value.time === time &&
                a.value.value !== leftValue
              ) {
                if (a.value.value === undefined) missing = true;
                else referenceChanges.push(a.value.value);
              }
              leftValue = a.value.value;
              a = await left.next();
            }
            while (!b.done && b.value.time <= time) {
              if (
                ordered &&
                b.value.time === time &&
                b.value.value !== rightValue
              ) {
                if (b.value.value === undefined) missing = true;
                else candidateChanges.push(b.value.value);
              }
              rightValue = b.value.value;
              b = await right.next();
            }
            let next = min(
              a.done ? end + 1n : a.value.time,
              b.done ? end + 1n : b.value.time,
            );
            if (gates) {
              for (const [side, rows] of gates.entries()) {
                while (rows[gateIndex[side]]?.time <= time)
                  gateActive[side] = rows[gateIndex[side]++].active;
                const boundary = rows[gateIndex[side]]?.time;
                if (boundary !== undefined) next = min(next, boundary);
              }
            }
            const enabled = !gates || gateActive.every(Boolean);
            anyEnabled ||= gateActive.some(Boolean);
            bothEnabled ||= enabled;
            if (enabled && (leftValue === undefined || rightValue === undefined))
              missing = true;
            const different =
              enabled &&
              leftValue !== undefined &&
              rightValue !== undefined &&
              !sameValue(leftValue, rightValue, options);
            if (!enabled && active) {
              if (splitClosedIntervals) flush();
              else skippedWhileDifferent = true;
            }
            if (different) {
              // Retain the interval through inactive gaps only when the values still match the last reported mismatch.
              if (skippedWhileDifferent && (leftValue !== lastComparedLeft || rightValue !== lastComparedRight)) flush();
              if (active) active.endFsExclusive = String(min(durationEnd, next));
              else {
                active = {
                  pair,
                  ...windowIdentity,
                  startFs: String(time),
                  endFsExclusive: String(min(durationEnd, next)),
                  referenceTick: String(time / referenceScale),
                  candidateTick: String((time - offset) / candidateScale),
                  referenceValue: leftValue,
                  candidateValue: rightValue,
                };
              }
              lastComparedLeft = leftValue;
              lastComparedRight = rightValue;
            } else if (enabled) flush();
            if (enabled) skippedWhileDifferent = false;
            // Compare intermediate recorded values in order. The final values
            // also participate in the duration-based comparison above.
            if (
              ordered &&
              enabled &&
              leftValue !== undefined &&
              rightValue !== undefined &&
              firstDifferentIntermediate(
                referenceChanges,
                candidateChanges,
                leftValue,
                rightValue,
                options,
              ) !== undefined
            ) {
              pairDifferences.push({
                pair,
                ...windowIdentity,
                startFs: String(time),
                endFsExclusive: String(time),
                referenceTick: String(time / referenceScale),
                candidateTick: String((time - offset) / candidateScale),
                referenceValue: leftValue,
                candidateValue: rightValue,
                orderedChanges: {
                  reference: referenceChanges,
                  candidate: candidateChanges,
                },
              });
            }
            if (pairDifferences.length > maxDifferences) break;
            time = next;
          }
          flush();
        } catch (error) {
          operation.throwIfAborted();
          issues.push({
            pair,
            reason: error instanceof Error ? error.message : String(error),
          });
        } finally {
          await Promise.all([left.return(undefined), right.return(undefined)]);
        }
        if (missing) issues.push({ pair, reason: "missingSample" });
        if (anyEnabled && !bothEnabled) issues.push({ pair, reason: "Condition windows did not overlap." });
        differences.push(...pairDifferences);
        differences.sort(compareDifferences);
        if (differences.length > maxDifferences) {
          differences.length = maxDifferences;
          truncated = true;
        }
        const exhausted = enables[position]?.exhausted;
        if (exhausted) {
          conditionExhaustions.push({ ...exhausted, pair, ...windowIdentity });
          // nCompare stops this signal pair at its first exhaustion report.
          break;
        }
      }
      for (const side of unmapped)
        issues.push({ pair, side, reason: "unmappedObjectReference" });
      if (leftSignal.vhdlAggregate && rightSignal.vhdlAggregate) {
        for (const row of differences.slice(pairDifferenceStart)) {
          row.referenceValue = row.referenceValue.toUpperCase();
          row.candidateValue = row.candidateValue.toUpperCase();
        }
      }
      if (measurements && requiredStrobeWindows && measuredStrobeWindows === requiredStrobeWindows) {
        measurements.completeStrobeDurations ??= new Set();
        measurements.completeStrobeDurations.add(pair);
      }
      if (nativePairLimit !== undefined) {
        differences.sort(compareDifferences);
        stabilityViolations.sort(compareStability);
        truncated = limitConditionExhaustions(conditionExhaustions, maxDifferences) || truncated;
        truncated = limitNativeErrors(differences, stabilityViolations, conditionExhaustions, nativePairLimit) || truncated;
        allDifferences.push(...differences);
        allStabilityViolations.push(...stabilityViolations);
        allConditionExhaustions.push(...conditionExhaustions);
        if (allDifferences.length > maxDifferences) {
          allDifferences.sort(compareDifferences);
          allDifferences.length = maxDifferences;
          truncated = true;
        }
        if (allStabilityViolations.length > maxDifferences) {
          allStabilityViolations.sort(compareStability);
          allStabilityViolations.length = maxDifferences;
          truncated = true;
        }
        truncated = limitConditionExhaustions(allConditionExhaustions, maxDifferences) || truncated;
      }
    }
  const differences = allDifferences;
  const stabilityViolations = allStabilityViolations;
  const conditionExhaustions = allConditionExhaustions;
  issues.sort(
    (a, b) => a.pair - b.pair || (a.side ?? "").localeCompare(b.side ?? ""),
  );
  differences.sort(compareDifferences);
  stabilityViolations.sort(compareStability);
  truncated = limitConditionExhaustions(conditionExhaustions, maxDifferences) || truncated;
  if (options.nativeMaxErrors !== undefined)
    truncated = limitNativeErrors(differences, stabilityViolations, conditionExhaustions, options.nativeMaxErrors) || truncated;
  if (sharedZeroPeriod) differences.sort(compareMixedZeroClockReport);
  if (gateOnZeroSide) conditionExhaustions.sort(compareMixedZeroClockReport);
  if (nativeGlitch && !bothOrdered) {
    for (const row of differences) {
      if (row.changeOrders) {
        const { reference, candidate } = row.changeOrders;
        row.changeOrders = orderedHistory.reference && reference !== undefined ? { reference } :
          orderedHistory.candidate && candidate !== undefined ? { candidate } : undefined;
      }
      if (row.orderedChanges) {
        const reference = orderedHistory.reference ? row.orderedChanges.reference : [];
        const candidate = orderedHistory.candidate ? row.orderedChanges.candidate : [];
        row.orderedChanges = reference.length || candidate.length ? { reference, candidate } : undefined;
      }
    }
  }
  const ranges = windows.map(({ index, start, end, sampleClocks, firstCycle, lastCycle, candidateFirst }) => ({
    index,
    reference: { startFs: String(start), endFs: String(end) },
    candidate: sampleClocks
      ? (firstCycle <= lastCycle ? {
        startFs: String(clockSampleTime(sampleClocks[1], candidateFirst, candidateScale)),
        endFs: String(clockSampleTime(sampleClocks[1], candidateFirst + lastCycle - firstCycle, candidateScale)),
      } : null)
      : { startFs: String(start - offset), endFs: String(end - offset) },
  }));
  if (measurements?.pairedCycleStarts) {
    for (const { index, sampleClocks, firstCycle, lastCycle } of windows)
      if (sampleClocks && firstCycle <= lastCycle) measurements.pairedCycleStarts.set(index, firstCycle);
  }
  const candidateRanges = ranges.flatMap(({ candidate }) => candidate ? [candidate] : []);
  const rephased = windows.some(window => window.sampleClocks !== clocks);
  const referenceCycles = rephased
    ? windows.reduce((total, window) => total + window.referenceSamples, 0)
    : clocks?.[0].ticks.length;
  const candidateCycles = rephased
    ? windows.reduce((total, window) => total + window.candidateSamples, 0)
    : clocks?.[1].ticks.length;
  const pairedCycles = rephased
    ? windows.reduce((total, window) => total + window.lastCycle - window.firstCycle + 1, 0)
    : clockCount;
  const clockHistoryTruncated = clocks &&
    (clocks.some(clock => clock.truncated) || windows.some(window => window.sampleClocks?.some(clock => clock.truncated)));
  const clockGap = clocks &&
    ((!candidateRanges.length && !hasClockFilter && !nativePurePeriod && !nativeClockPair &&
      !windows.some(window => mixedZeroClock && window.exhaustedClockTime !== undefined)) || clockHistoryTruncated ||
      (!options.trigger && clocks[0].ticks.length !== clocks[1].ticks.length));
  const unpairedTriggerSamples = options.trigger && referenceCycles !== undefined && candidateCycles !== undefined ? {
    reference: referenceCycles - pairedCycles,
    candidate: candidateCycles - pairedCycles,
  } : undefined;
  const { pairs: _explicitPairs, ...appliedOptions } = options;
  return {
    pairs: mapping.pairs.map(({ reference, candidate, textValuePairs, objectReferenceAnchors }): ComparisonOptions["pairs"][number] => ({
      reference, candidate, ...(textValuePairs && { textValuePairs }), ...(objectReferenceAnchors && { objectReferenceAnchors }),
    })),
    options: appliedOptions,
    range: ranges.length ? {
      startFs: ranges[0].reference.startFs, endFs: ranges.at(-1)!.reference.endFs,
    } : null,
    candidateRange: candidateRanges.length ? {
      startFs: candidateRanges[0].startFs, endFs: candidateRanges.at(-1)!.endFs,
    } : null,
    windows: options.timeWindows ? ranges : undefined,
    reason: !ranges.length ? "noOverlap" : undefined,
    digitalSampling: clocks ? "cycle" : (ordered || orderedStrobes) && (orderedHistory.reference || orderedHistory.candidate)
      ? "ordered" : "stable",
    ...(nativeGlitch && !bothOrdered && { orderedHistory }),
    alignment: {
      rule: options.alignment,
      mode: clocks ? "cycle" : "time",
      candidateOffsetFs: clocks ? undefined : String(offset),
      referenceStartTick: String(starts[0]),
      candidateStartTick: String(starts[1]),
      referenceCycles,
      candidateCycles,
      clockHistoryTruncated,
      clockGap: Boolean(clockGap),
      ...(unpairedTriggerSamples && { unpairedTriggerSamples }),
    },
    firstDifference: differences[0] ?? null,
    differences,
    stabilityViolations,
    conditionExhaustions,
    issues,
    mappingIssues: mapping.issues,
    omittedMappingIssues: mapping.omittedIssues,
    truncated,
    complete:
      !truncated &&
      !issues.length &&
      !mapping.issues.length &&
      !clockGap &&
      (ranges.length > 0 || nativeTimeComparison && options.timeWindows !== undefined),
  };
}

async function finishWaveformGroup(plan: ReturnType<typeof planWaveformGroup>, opening: MixedZeroClockOpening) {
  const result = await plan.next(opening);
  if (!result.done) throw Error("Waveform comparison is awaiting its schedule.");
  return result.value;
}

type GroupResult = Awaited<ReturnType<typeof finishWaveformGroup>>;
type ComparisonOutput = Omit<GroupResult, "digitalSampling" | "orderedHistory"> & {
  digitalSampling: GroupResult["digitalSampling"] | "mixed";
  orderedHistory?: GroupResult["orderedHistory"];
  ruleDiagnostics?: {
    code: "101";
    line?: number;
    side?: "reference" | "candidate";
    clock?: string;
    text: string;
  }[];
  groups?: (Pick<GroupResult, "range" | "candidateRange" | "windows" | "alignment" |
    "options" | "digitalSampling"> & {
      firstPair: number; pairCount: number; complete?: boolean; orderedHistory?: GroupResult["orderedHistory"];
    })[];
};

export async function compareWaveforms(
  reference: CompareSource,
  candidate: CompareSource,
  options: ComparisonOptions,
  operation: AbortSignal,
  maxDifferences = 1000,
  measurements?: ComparisonMeasurements,
): Promise<ComparisonOutput> {
  const sources = { reference, candidate };
  const checks: NCompareRuleCheck[] = [...options.ncompareRuleChecks ?? []];
  for (const group of options.groups ?? [options]) {
    if (!group.trigger) continue;
    for (const side of ["reference", "candidate"] as const) {
      const rule = group.trigger[side];
      const clock = "clock" in rule ? rule : rule.clockFilter;
      if (clock) checks.push({ clock: clock.clock, side: clock.source ?? side, noCase: !!clock.noCase });
    }
  }
  const ruleFailure = (...diagnostics: NonNullable<ComparisonOutput["ruleDiagnostics"]>): ComparisonOutput => ({
    options: {}, pairs: [], groups: [], range: null, candidateRange: null, windows: undefined, reason: undefined,
    alignment: {
      mode: "time", candidateOffsetFs: undefined, referenceStartTick: "0", candidateStartTick: "0",
      clockGap: false, rule: undefined, referenceCycles: undefined, candidateCycles: undefined,
      clockHistoryTruncated: undefined, unpairedTriggerSamples: undefined,
    },
    digitalSampling: "mixed", differences: [], firstDifference: null, stabilityViolations: [],
    conditionExhaustions: [], issues: [], mappingIssues: [], omittedMappingIssues: 0, truncated: false,
    complete: false, ruleDiagnostics: diagnostics,
  });
  const referenceScale = femtosecondsPerTick(reference.meta.scale);
  const referenceEnd = BigInt(reference.meta.end) * referenceScale;
  const timeWindows = new Map<number, NonNullable<ComparisonGroup["timeWindows"]>>();
  const validated = new Set<string>();
  for (const [index, check] of checks.entries()) {
    operation.throwIfAborted();
    if ("timeRanges" in check) {
      const result = parseNCompareTimeRanges(check.timeRanges, BigInt(check.timeUnitFs ?? referenceScale),
        check.beforeOpen ? 0n : referenceEnd);
      const diagnostics: NonNullable<ComparisonOutput["ruleDiagnostics"]> = [];
      if (check.beforeOpen) diagnostics.push({ code: "101", line: check.line,
        text: "You must declare a waveform file first." });
      if ("error" in result) diagnostics.push({ code: "101", line: check.line, text: result.error });
      else timeWindows.set(index, result.windows);
      if (diagnostics.length) return ruleFailure(...diagnostics);
      continue;
    }
    if ("error" in check)
      return ruleFailure({ code: "101", line: check.line, text: check.error });
    if ("periodFs" in check) {
      const { meta } = sources[check.side];
      const span = (BigInt(meta.end) - BigInt(meta.start)) * femtosecondsPerTick(meta.scale);
      if (BigInt(check.periodFs) > span)
        return ruleFailure({ code: "101", line: check.line, side: check.side, text: "<-cycle> out of range." });
      continue;
    }
    if ("durations" in check) {
      const { meta } = sources[check.side];
      const span = (BigInt(meta.end) - BigInt(meta.start)) * femtosecondsPerTick(meta.scale);
      const defaults = 20n * femtosecondsPerTick(reference.meta.scale);
      const { setupFs, holdFs, sampleFs } = check.durations;
      const values = [["setup", BigInt(setupFs ?? defaults)], ["hold", BigInt(holdFs ?? defaults)],
        ["sample", BigInt(sampleFs ?? 0n)]] as const;
      const invalid = values.find(([, value]) => value > span || value < -span);
      if (invalid) return ruleFailure({ code: "101", line: check.line,
        side: check.side, text: "<-" + invalid[0] + "> out of range." });
      continue;
    }
    const condition = "conditionSignal" in check;
    const signal = condition ? check.conditionSignal : check.clock;
    const key = JSON.stringify([condition, check.side, signal, check.noCase]);
    if (validated.has(key)) continue;
    try {
      if (condition) await findComparisonSignal(sources[check.side].backend, signal, check.noCase);
      else {
        const clock = await findSignal(sources[check.side].backend, signal, ".", check.noCase);
        if (check.line !== undefined && (clock.width !== 1 || clock.real || clock.text)) {
          const spelling = check.spelling ?? signal;
          return ruleFailure({ code: "101", line: check.line, side: check.side, clock: spelling,
            text: "Clock <" + spelling + "> should be digital and should be only one-bit." });
        }
      }
    } catch (error) {
      operation.throwIfAborted();
      const issue = error instanceof Error && comparisonSignalIssue(error);
      if (issue !== "missingSignal" && !(condition && issue === "invalidSlice")) throw error;
      const spelling = check.spelling ?? signal;
      const waveform = check.side === "reference" ? "GOLDEN" : "SECONDARY";
      return ruleFailure({ code: "101", line: check.line, side: check.side,
        ...(!condition && { clock: spelling }),
        text: "Can't find signal <" + spelling + "> in " + waveform + " waveform file." });
    }
    validated.add(key);
  }
  const applyTimeWindows = (group: ComparisonGroup): ComparisonGroup => {
    const { ncompareTimeCheck, ...settings } = group;
    if (ncompareTimeCheck === undefined) return settings;
    const windows = timeWindows.get(ncompareTimeCheck);
    if (!windows) throw Error("Invalid nCompare time range reference.");
    return { ...settings, timeWindows: windows };
  };
  const periodicExhaustionOrder: PeriodicExhaustionOrder = new WeakMap();
  if (!options.groups) {
    if (!options.pairs.length && !options.pairRules?.length) throw Error("Specify signal pairs or comparison scope rules.");
    const settings = applyTimeWindows(options);
    const plan = planWaveformGroup(reference, candidate, settings, operation, maxDifferences, measurements,
      periodicExhaustionOrder);
    await plan.next();
    const result = await finishWaveformGroup(plan, "first");
    if (unequalPeriodicSettings(settings) && result.conditionExhaustions.every(row => periodicExhaustionOrder.has(row)))
      sortPeriodicExhaustions(result.conditionExhaustions, periodicExhaustionOrder);
    if (reverseMixedZeroClockTies(settings, result.windows?.length ?? 1)) {
      result.differences.sort(compareMixedZeroClockReport);
      result.firstDifference = result.differences[0] ?? null;
    }
    return result;
  }
  const pairs: GroupResult["pairs"] = [];
  const differences: GroupResult["differences"] = [];
  const stabilityViolations: GroupResult["stabilityViolations"] = [];
  const conditionExhaustions: GroupResult["conditionExhaustions"] = [];
  const issues: GroupResult["issues"] = [];
  const mappingIssues: GroupResult["mappingIssues"] = [];
  const groups: NonNullable<ComparisonOutput["groups"]> = [];
  const reverseReportGroups = new Map<number, number>();
  const reverseExhaustionGroups = new Map<number, number>();
  let omittedMappingIssues = 0;
  let ruleCount = 0;
  let complete = true;
  let truncated = false;
  const envelope = (current: GroupResult["range"], incoming: GroupResult["range"]) => {
    if (!current || !incoming) return current ?? incoming;
    return {
      startFs: String(min(BigInt(current.startFs), BigInt(incoming.startFs))),
      endFs: String(max(BigInt(current.endFs), BigInt(incoming.endFs))),
    };
  };
  let range: GroupResult["range"] = null;
  let candidateRange: GroupResult["candidateRange"] = null;
  const settings = options.groups.map(group => {
    const startFs = options.startFs === undefined ? group.startFs :
      String(max(BigInt(options.startFs), BigInt(group.startFs ?? options.startFs)));
    const endFs = options.endFs === undefined ? group.endFs :
      String(min(BigInt(options.endFs), BigInt(group.endFs ?? options.endFs)));
    return applyTimeWindows({ ...group, startFs, endFs });
  });
  const groupMeasurements = measurements && settings.map((): ComparisonMeasurements => ({
    candidateCutoffFs: measurements.candidateCutoffFs,
    referenceStartFs: measurements.referenceStartFs,
    samples: new Map(),
  }));
  const unequalPeriodicGroups = new Map<string, number[]>();
  for (const [index, group] of settings.entries()) {
    const trigger = unequalPeriodicSettings(group);
    if (!trigger) continue;
    const key = JSON.stringify([trigger, group.timeWindows, group.startFs, group.endFs]);
    const related = unequalPeriodicGroups.get(key);
    if (related) related.push(index);
    else unequalPeriodicGroups.set(key, [index]);
  }
  const periodicResults = new Map<number, GroupResult>();
  for (const indices of unequalPeriodicGroups.values()) {
    if (indices.length < 2) continue;
    const offsetFor = (index: number) => BigInt(settings[index].candidateOffsetFs ?? "0");
    // Native rules compare larger shifts first. Emit groups in declaration
    // order so pair IDs and navigation stay associated with the input rule.
    indices.sort((a, b) => offsetFor(a) === offsetFor(b) ? a - b : offsetFor(a) > offsetFor(b) ? -1 : 1);
    const cursor: PeriodicConditionCursor = new Map();
    const initialCursor: InitialPeriodicCursor = new Map();
    const firstOffset = offsetFor(indices[0]);
    const lastOffset = offsetFor(indices.at(-1)!);
    for (const index of indices) {
      const plan = planWaveformGroup(reference, candidate, settings[index], operation, maxDifferences,
        groupMeasurements?.[index], periodicExhaustionOrder, { cursor, initialCursor, group: index, firstOffset, lastOffset });
      await plan.next();
      periodicResults.set(index, await finishWaveformGroup(plan, "independent"));
    }
  }
  const staged = [];
  if (settings.every(group => reverseMixedZeroClockTies(group, group.timeWindows?.length ?? 1))) {
    for (const [index, group] of settings.entries()) {
      const plan = planWaveformGroup(reference, candidate, group, operation, maxDifferences, groupMeasurements?.[index]);
      const opening = await plan.next();
      const sample = opening.done ? undefined : opening.value;
      staged.push({ plan, sample });
    }
  }
  const anchor = staged[0]?.sample;
  const nativeGroupOrder = anchor && staged.every(({ sample }) => sample?.clockSide === anchor.clockSide)
    ? staged.map(({ sample }, index) => ({ ...sample!, index }))
      .sort((a, b) => {
        if (a.start !== b.start) return a.start < b.start ? -1 : 1;
        if (a.reference !== b.reference) return a.reference < b.reference ? -1 : 1;
        if (a.candidate !== b.candidate) return a.candidate < b.candidate ? -1 : 1;
        return a.end === b.end ? a.index - b.index : a.end > b.end ? -1 : 1;
      })
    : undefined;
  const firstGroups = new Set<number>();
  const initializedWindows = new Set<string>();
  for (const { start, end, reference: sample, sampleCount, index } of nativeGroupOrder ?? []) {
    const key = `${start}/${end}/${sample}`;
    if (sampleCount > 1 || !initializedWindows.has(key)) firstGroups.add(index);
    initializedWindows.add(key);
  }
  const groupRanks = new Map(nativeGroupOrder?.map(({ index }, rank) => [index, rank]));
  const comparisonOrder = nativeGroupOrder ? new Map<number, number>() : undefined;
  const ruleOrderOnReopen = new Set(nativeGroupOrder?.filter(group => group.reopenedAtLastSample &&
    (settings[group.index].nativeMaxErrorsPerSignal ?? 0) > 1 &&
    nativeGroupOrder.some(peer => peer.sampleCount > 1 && peer.start < group.start &&
      peer.reference < group.reference && peer.end >= group.reference)).map(group => group.index));
  const coincidentOpenings = !!(anchor && nativeGroupOrder &&
    nativeGroupOrder.every(sample => sample.sampleCount > 1 && sample.start === anchor.start &&
      sample.reference === anchor.reference && sample.candidate === anchor.candidate) &&
    nativeGroupOrder.some(sample => sample.end !== anchor.end));
  const staggeredOpening = anchor && nativeGroupOrder &&
    nativeGroupOrder.every(sample => sample.sampleCount > 1 && sample.reference === anchor.reference) &&
    nativeGroupOrder.some(sample => sample.start !== anchor.start)
    ? anchor.reference : undefined;
  for (const [index, group] of settings.entries()) {
    operation.throwIfAborted();
    const measured = groupMeasurements?.[index];
    let partial = periodicResults.get(index);
    if (!partial) {
      const plan = staged[index]?.plan ??
        planWaveformGroup(reference, candidate, group, operation, maxDifferences, measured, periodicExhaustionOrder);
      if (!staged[index]) await plan.next();
      partial = await finishWaveformGroup(plan,
        !nativeGroupOrder ? "independent" : firstGroups.has(index) ? "first" : "retained");
    }
    const firstPair = pairs.length;
    if (measurements && measured) {
      for (const [pair, counts] of measured.samples) measurements.samples.set(firstPair + pair, counts);
      for (const [pair, duration] of measured.strobeDurations ?? []) {
        measurements.strobeDurations ??= new Map();
        measurements.strobeDurations.set(firstPair + pair, duration);
      }
      for (const pair of measured.completeStrobeDurations ?? []) {
        measurements.completeStrobeDurations ??= new Set();
        measurements.completeStrobeDurations.add(firstPair + pair);
      }
      measurements.conditionHistoryGap ||= measured.conditionHistoryGap;
    }
    if (comparisonOrder)
      for (let pair = 0; pair < partial.pairs.length; pair++) comparisonOrder.set(firstPair + pair, groupRanks.get(index)!);
    if (reverseMixedZeroClockTies(group, partial.windows?.length ?? 1) || zeroPeriodCondition(group))
      for (let pair = 0; pair < partial.pairs.length; pair++) reverseReportGroups.set(firstPair + pair, firstPair);
    if (pairsSeparateGateAndCycle(group))
      for (let pair = 0; pair < partial.pairs.length; pair++) reverseExhaustionGroups.set(firstPair + pair, firstPair);
    groups.push({ firstPair, pairCount: partial.pairs.length, complete: partial.complete, range: partial.range,
      candidateRange: partial.candidateRange, windows: partial.windows, alignment: partial.alignment,
      digitalSampling: partial.digitalSampling, orderedHistory: partial.orderedHistory, options: partial.options });
    for (const row of partial.differences) differences.push({ ...row, pair: row.pair + firstPair });
    for (const row of partial.stabilityViolations)
      stabilityViolations.push({ ...row, pair: row.pair + firstPair });
    for (const row of partial.conditionExhaustions) {
      const rebased = { ...row, pair: row.pair + firstPair };
      const order = periodicExhaustionOrder.get(row);
      if (order) periodicExhaustionOrder.set(rebased, order);
      conditionExhaustions.push(rebased);
    }
    if (stabilityViolations.length > maxDifferences) {
      stabilityViolations.sort(compareStability);
      stabilityViolations.length = maxDifferences;
      truncated = true;
    }
    if (differences.length > maxDifferences) {
      differences.sort(compareDifferences);
      differences.length = maxDifferences;
      truncated = true;
    }
    for (const issue of partial.issues) issues.push({ ...issue, pair: issue.pair + firstPair });
    for (const issue of partial.mappingIssues) mappingIssues.push({ ...issue, rule: issue.rule + ruleCount });
    // Native rule sections can deliberately compare the same signal pair with distinct settings.
    for (const pair of partial.pairs) pairs.push(pair);
    ruleCount += group.pairRules?.length ?? 0;
    omittedMappingIssues += partial.omittedMappingIssues;
    complete &&= partial.complete;
    truncated ||= partial.truncated;
    truncated = limitConditionExhaustions(conditionExhaustions, maxDifferences) || truncated;
    range = envelope(range, partial.range);
    candidateRange = envelope(candidateRange, partial.candidateRange);
  }
  differences.sort(compareDifferences);
  stabilityViolations.sort(compareStability);
  const groupsWithMultipleErrors = new Set<number>();
  for (const [rank, { index }] of (nativeGroupOrder ?? []).entries())
    if ((settings[index].nativeMaxErrorsPerSignal ?? 0) > 1) groupsWithMultipleErrors.add(rank);
  const sharedOpening = options.nativeMaxErrors === 1 && anchor?.clockSide === "reference" &&
    anchor.insideRecording && nativeGroupOrder &&
    nativeGroupOrder.every(group => group.start === anchor.start && group.reference === anchor.reference)
    ? String(anchor.reference) : undefined;
  const openingViolation = sharedOpening === undefined ? undefined : stabilityViolations.find(row =>
    row.side === "reference" && row.kind === "cycle" && row.changeFs === sharedOpening);
  const openingDifference = openingViolation && differences.find(row => row.startFs === sharedOpening &&
    row.endFsExclusive === row.startFs &&
    groups.some(group => group.firstPair === row.pair) &&
    comparisonOrder?.get(row.pair) !== comparisonOrder?.get(openingViolation.pair));
  if (openingDifference && openingViolation) {
    // Both opening pairs are already active when the first cycle check
    // stops the comparison. Keep the pending value from the peer window.
    differences.splice(0, differences.length, openingDifference);
    stabilityViolations.splice(0, stabilityViolations.length, openingViolation);
    conditionExhaustions.length = 0;
    truncated = true;
  } else if (options.nativeMaxErrors !== undefined) {
    truncated = limitNativeErrors(differences, stabilityViolations, conditionExhaustions,
      options.nativeMaxErrors, comparisonOrder, coincidentOpenings, staggeredOpening, groupsWithMultipleErrors) || truncated;
  }
  const allGroupsUseReverseTies = reverseReportGroups.size === pairs.length;
  if (reverseExhaustionGroups.size)
    conditionExhaustions.sort((a, b) => {
      const group = reverseExhaustionGroups.get(a.pair);
      return group !== undefined && group === reverseExhaustionGroups.get(b.pair)
        ? compareMixedZeroClockReport(a, b) : compareDifferences(a, b);
    });
  if (unequalPeriodicGroups.size && conditionExhaustions.every(row => periodicExhaustionOrder.has(row)))
    sortPeriodicExhaustions(conditionExhaustions, periodicExhaustionOrder);
  if (reverseReportGroups.size)
    differences.sort((a, b) => {
      const group = reverseReportGroups.get(a.pair);
      const peer = reverseReportGroups.get(b.pair);
      if (allGroupsUseReverseTies && a.startFs === b.startFs) {
        const candidateA = BigInt(a.candidateStartFs ?? a.candidateSampleFs ?? a.startFs);
        const candidateB = BigInt(b.candidateStartFs ?? b.candidateSampleFs ?? b.startFs);
        if (nativeGroupOrder) {
          const byPair = (pair: number) => nativeGroupOrder[comparisonOrder!.get(pair)!];
          const aa = byPair(a.pair);
          const bb = byPair(b.pair);
          if (group !== peer) {
            if (aa.reference !== bb.reference) return aa.reference > bb.reference ? -1 : 1;
            if (aa.start !== bb.start) {
              const opening = BigInt(a.startFs) === aa.reference;
              return (aa.start < bb.start) === opening ? -1 : 1;
            }
            if (candidateA !== candidateB) return candidateA > candidateB ? -1 : 1;
            if (aa.end !== bb.end) return aa.end > bb.end ? -1 : 1;
          } else if (candidateA === candidateB && ruleOrderOnReopen.has(aa.index)) {
            // A later group joining the last edge of an open window reports
            // its signal pairs in their rule order.
            return compareDifferences(a, b);
          }
        }
        if (candidateA !== candidateB) return candidateA > candidateB ? -1 : 1;
      }
      return group !== undefined && group === peer
        ? compareMixedZeroClockReport(a, b) : compareDifferences(a, b);
    });
  const { alignment: firstAlignment, digitalSampling: firstSampling } = groups[0];
  const alignment = {
    ...firstAlignment,
    candidateOffsetFs: groups.every(group => group.alignment.candidateOffsetFs === firstAlignment.candidateOffsetFs)
      ? firstAlignment.candidateOffsetFs : undefined,
    clockGap: groups.some(group => group.alignment.clockGap),
  };
  const { pairs: _explicitPairs, groups: _groups, ...appliedOptions } = options;
  return {
    pairs, groups, options: appliedOptions, range, candidateRange, windows: undefined,
    reason: range ? undefined : "noOverlap", alignment,
    digitalSampling: groups.every(group => group.digitalSampling === firstSampling) ? firstSampling : "mixed",
    orderedHistory: groups.find(group => group.orderedHistory)?.orderedHistory,
    differences, stabilityViolations, conditionExhaustions, firstDifference: differences[0] ?? null, issues, mappingIssues,
    omittedMappingIssues, truncated, complete: complete && !truncated,
  };
}

type ComparisonPosition = Pick<ComparisonDifference, "startFs" | "pair" | "window">;

function compareDifferences(a: ComparisonPosition, b: ComparisonPosition) {
  return a.startFs === b.startFs
    ? a.pair - b.pair || (a.window ?? 0) - (b.window ?? 0)
    : BigInt(a.startFs) < BigInt(b.startFs)
      ? -1
      : 1;
}

function compareMixedZeroClockReport(a: ComparisonPosition, b: ComparisonPosition) {
  // The error limits are applied in comparison order before reversing ties.
  return (a.startFs === b.startFs ? b.pair - a.pair : 0) || compareDifferences(a, b);
}

function compareStability(a: StabilityViolation, b: StabilityViolation) {
  const delta = BigInt(a.startFs) - BigInt(b.startFs);
  return delta < 0n ? -1 : delta > 0n ? 1 : a.pair - b.pair;
}

function limitConditionExhaustions(rows: ConditionExhaustion[], limit: number) {
  rows.sort((a, b) => {
    const delta = BigInt(a.startFs) - BigInt(b.startFs);
    return delta < 0n ? -1 : delta > 0n ? 1 : a.pair - b.pair;
  });
  const truncated = rows.length > limit;
  if (truncated) rows.length = limit;
  return truncated;
}

function limitNativeErrors(
  differences: ComparisonDifference[],
  stabilityViolations: StabilityViolation[],
  conditionExhaustions: ConditionExhaustion[],
  limit: number,
  comparisonOrder?: ReadonlyMap<number, number>,
  coincidentOpenings = false,
  staggeredOpening?: bigint,
  groupsWithMultipleErrors?: ReadonlySet<number>,
) {
  const count = differences.length + stabilityViolations.length + conditionExhaustions.length;
  if (count <= limit) return count === limit;
  if (!comparisonOrder && !stabilityViolations.length && !conditionExhaustions.length) {
    differences.length = limit;
    return true;
  }
  const lastByWindow = new Map<string, bigint>();
  const visitsByGroup = new Map<string, number>();
  const ranked = [differences, stabilityViolations, conditionExhaustions].flatMap((rows, kind) =>
    rows.map((row, index) => {
      const key = `${row.pair}/${row.window ?? 0}`;
      const start = BigInt(row.startFs);
      const last = lastByWindow.get(key) ?? start;
      // An exhaustion can point back to its enable transition. It is
      // reported after the pending mismatches from that signal and window.
      const time = max(start, last);
      if (kind < 2) lastByWindow.set(key, time);
      let visit = 0;
      if (staggeredOpening !== undefined && kind === 0) {
        const key = `${comparisonOrder?.get(row.pair)}/${start}`;
        visit = visitsByGroup.get(key) ?? 0;
        visitsByGroup.set(key, visit + 1);
      }
      return { kind, index, pair: row.pair, time: kind === 2 ? time : start, visit };
    }));
  ranked.sort((a, b) => {
    if (comparisonOrder) {
      const groupOrder = (comparisonOrder.get(a.pair) ?? 0) - (comparisonOrder.get(b.pair) ?? 0);
      if (coincidentOpenings || staggeredOpening !== undefined) {
        // Distinct windows at the same opening share the sample budget.
        // Tied value differences from the shorter window are charged first.
        if (a.time !== b.time) return a.time < b.time ? -1 : 1;
        if ((a.kind === 0) !== (b.kind === 0)) return a.kind === 0 ? 1 : -1;
        if (coincidentOpenings && a.kind === 0 && b.kind === 0)
          return -groupOrder || b.pair - a.pair || a.index - b.index;
        if (staggeredOpening !== undefined && a.time > staggeredOpening && a.kind === 0 && b.kind === 0) {
          // Allow each group to advance its current sample before charging
          // the next signal pair at that reference time.
          if (a.visit !== b.visit) return a.visit - b.visit;
          const left = differences[a.index];
          const right = differences[b.index];
          const candidateA = BigInt(left.candidateStartFs ?? left.candidateSampleFs ?? left.startFs);
          const candidateB = BigInt(right.candidateStartFs ?? right.candidateSampleFs ?? right.startFs);
          if (candidateA !== candidateB) return candidateA < candidateB ? -1 : 1;
          if (groupOrder) return -groupOrder;
        }
      }
      return groupOrder || a.pair - b.pair || a.kind - b.kind || a.index - b.index;
    }
    return a.time === b.time
      ? a.pair - b.pair || a.kind - b.kind || a.index - b.index
      : a.time < b.time ? -1 : 1;
  });
  let stop = limit;
  const last = ranked[limit - 1];
  const lastGroup = last && comparisonOrder?.get(last.pair);
  if (staggeredOpening !== undefined && last?.kind === 0 && last.time === staggeredOpening &&
      last.visit === 0 && lastGroup !== undefined && lastGroup > 0 && groupsWithMultipleErrors?.has(lastGroup) &&
      ranked[limit]?.kind === 0) {
    const earlier = ranked.slice(0, limit - 1);
    const firstGroup = (row: typeof last) => comparisonOrder?.get(row.pair) === 0;
    if (earlier.filter(row => row.kind === 1 && firstGroup(row)).length > 1 &&
        earlier.some(row => row.kind === 0 && firstGroup(row))) {
      // The later window reaches the cap while opening its first pair,
      // after the earlier window has already advanced its clock cursor.
      stop++;
    }
  }
  const retained = [new Set<number>(), new Set<number>(), new Set<number>()];
  for (const { kind, index } of ranked.slice(0, stop)) retained[kind].add(index);
  const trim = <T>(rows: T[], indices: Set<number>) => {
    let kept = 0;
    for (const [index, row] of rows.entries()) {
      if (indices.has(index)) rows[kept++] = row;
    }
    rows.length = kept;
  };
  trim(differences, retained[0]);
  trim(stabilityViolations, retained[1]);
  trim(conditionExhaustions, retained[2]);
  return true;
}

async function* analogGrid(
  source: CompareSource,
  descriptor: Signal,
  start: bigint,
  end: bigint,
  scale: bigint,
  offset: bigint,
  options: NonNullable<ComparisonOptions["analog"]>,
  operation: AbortSignal,
): AsyncGenerator<number | undefined, undefined> {
  const step = BigInt(options.sampleStepFs);
  const events = readSignalEvents(
    source,
    descriptor,
    (start - offset) / scale,
    BigInt(source.meta.end),
    operation,
  );
  const number = (raw: string) => {
    if (!raw.trim()) return undefined;
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  };
  try {
    let previous: [bigint, number | undefined] | undefined;
    let next = await events.next();
    for (let time = start; time <= end; time += step) {
      operation.throwIfAborted();
      while (!next.done && next.value[0] * scale + offset <= time) {
        previous = [next.value[0] * scale + offset, number(next.value[1])];
        next = await events.next();
      }
      const left = previous?.[1];
      if (left === undefined || !previous) yield undefined;
      else if (options.interpolation === "hold" || time === previous[0])
        yield left;
      else if (next.done) yield undefined;
      else {
        const right = number(next.value[1]);
        const fraction =
          Number(time - previous[0]) /
          Number(next.value[0] * scale + offset - previous[0]);
        yield right === undefined
          ? undefined
          : (1 - fraction) * left + fraction * right;
      }
    }
  } finally {
    await events.return(undefined);
  }
  return undefined;
}
