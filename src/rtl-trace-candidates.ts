// SPDX-License-Identifier: MPL-2.0

import {
  isDirectTracePort,
  isPortIndex,
  isStaticBudgetStop,
  packedStructPorts,
  traceSignalScope,
  type GuardExpression,
  type AssignmentValue,
  type VideTrace,
} from "./rtl-trace";
import { gateDriversByBit, guardReadExpression, hasPackedSelection, packedDependencies } from "./rtl-trace-bits";
import { createDriverHints, type LoopReduction, type StaticDriverInputs } from "./rtl-trace-driver-inputs";
import { delayedScalarCause } from "./rtl-trace-delay";
import { possibleLoopIndexes, selectedLoopLane, type LoopIndexCandidate, type SignalMap } from "./rtl-trace-loops";
import { temporalFeedback } from "./rtl-trace-feedback";
import type {
  NativeStatementWrite,
  RecordedTaskTransfer,
  ResolvedExternalStep,
} from "./rtl-execution";
import type { readTraceObservations } from "./rtl-trace-observations";
import type { MemoryWordSource } from "./rtl-runtime-inputs";
import { coordinateEndpoint, packedCoordinatesAtOffset } from "./wave-compare-project";
import { initialScheduleAt, type DelayedDrive } from "./wave-time";
import {
  evaluateGuard,
  evaluateTraceValue,
  guardTruth,
  normalizeBits,
  resolvePackedPartSelection,
  resolvePackedSelection,
  sliceTraceBits,
  traceInteger,
  type TraceOperand,
} from "./rtl-trace-values";

type Evidence = Awaited<ReturnType<typeof readTraceObservations>>;
export type TraceBindingIssue =
  | "missingDeclaration"
  | "waveformMissing"
  | "liveSignalUnavailable"
  | "waveformUnsupported"
  | "waveformAmbiguous"
  | "designObjectMissing"
  | "designLocationMissing"
  | "declarationMismatch";
type Observation = Evidence["observations"][number] & {
  partialRange?: readonly [number, number];
  packedFragments?: Evidence["observations"];
};
type RhsTrim = { before: number; after: number };
type TargetIndex =
  | { status: "unresolved"; index?: undefined }
  | { status: "outOfRange" | "differentBit"; index: string }
  | {
      status: "selected";
      index: string;
      inputs: number[];
      targetRange?: [number, number];
      rhsTrim?: RhsTrim;
      layout?: "flattenedObserved";
    };
export type ObservedTraceWord = {
  id: number;
  array: number;
  index: string;
  name: string;
  instance: string;
};
export type RecordedTraceField = {
  id: number;
  signal: number;
  field: string;
  name: string;
  instance: string;
  portAssignments?: number[];
};
type IndexedAssignment = {
  id: number;
  assignment: VideTrace["assignments"][number];
};
type TemporalInput = VideTrace["assignments"][number]["inputs"][number];

type MissingReason =
  | "unmapped"
  | "enumValueUnavailable"
  | "packageParameterValueUnavailable"
  | "instanceParameterValueUnavailable"
  | "truncated"
  | "noChangeInWindow"
  | "noMatchingOperandChange"
  | "projectedDependency"
  | "waveformBitsUnavailable"
  | "unprovenTrigger"
  | "unprovenInitialOrder"
  | "unprovenMemberOrder"
  | "unprovenPackedIndexOrder"
  | "unrecordedTaskInput";
export type TemporalEdgeEvidence = {
  kind: TemporalInput["kind"];
  role?: "index" | "condition";
  confidence: "possible" | "consistentWithObservations";
  timing?: "sameTickUnordered";
  callbackOrder?: "sourceBeforeTarget" | "sourceAfterTarget";
  portTransfer?: "input" | "output";
  continuousCause?: { sourceOrdinal: number; targetOrdinal: number };
  driveDelay?: DelayedDrive;
  rhsSample?: "matches" | "differs";
  rhsSampleEvidence?: "recordedEvaluation" | "waveformCombination";
  sourceWriteEvidence?: "recordedSameValueWrite";
  controlSampleEvidence?:
    | "recordedEvaluation"
    | "recordedBranchEntry"
    | "recordedWaitResume";
  branchEntry?: {
    line: number;
    column: number;
    tick?: string;
    nextOrdinal?: number;
  };
  waitResumeCause?: "uniqueObservedTransition" | "orderedCallbacks";
  waitResumeCallbackOrdinal?: number;
  recordedCommitOrdinal?: number;
  arrayIndexEvidence?: "recordedTarget";
  packedIndexEvidence?: "recordedTarget";
};
export type TemporalGap = {
  signal: number;
  bit?: number;
  coordinate?: string;
  tick: string;
  value?: string;
  reason:
    | MissingReason
    | "nodeBudget"
    | "edgeBudget"
    | "staticBudget"
    | "selectedContinuation";
  bindingIssue?: TraceBindingIssue;
  watchSignal?: string;
  // A sampled address may change in the same time slot as a memory read.
  // Retain all supported candidates until the word samples disambiguate it.
  watchSignals?: string[];
  runtimeArgument?: { format: string; path: string };
  declaration?: VideTrace["signals"][number]["declaration"];
  // Segment-local RTL sites for an input without samples. These are never
  // temporal predecessors and cannot establish that an assignment executed.
  staticDrivers?: { assignments: number[]; total: number; partial?: true };
  loopReductions?: LoopReduction[];
  driverInputs?: StaticDriverInputs[];
  anchor?: number;
  sampleOnly?: true;
  initialSample?: true;
  orderAtTick?: number;
  historyCutoff?: string;
  continuation?: {
    signal: string;
    tick: string;
    changeOrder?: number;
    liveSessionId?: string;
    historyStart?: string;
  };
  use?: {
    target: number;
    assignment: number;
    kind: TemporalInput["kind"];
    edge?: TemporalInput["edge"];
    evidence?: TemporalEdgeEvidence;
  };
};
export type RecordedWriter = {
  assignment: number;
  commitOrdinal: number;
  targetRange?: [number, number];
  attemptedTargetRange?: [number, number];
  evaluation?: {
    ordinal: number;
    tick: string;
    value?: string;
    operandValues?: Record<string, string>;
    guardEntryValues?: Record<string, string>;
    guardEntryTicks?: Record<string, string>;
    guardEntryNextOrdinals?: Record<string, number>;
    externalSteps?: ResolvedExternalStep[];
  };
};

export type RecordedCursorWrite = {
  tick: string;
  value: string;
  writer: RecordedWriter;
  earlierWriters?: RecordedWriter[];
  wordWriters?: RecordedWordWriter[];
} | {
  tick: string;
  mixedWrites: { value: string; writer: RecordedWriter; changeOrder?: number }[];
};

export type RecordedModportComponent = {
  assignment: number;
  ordinal: number;
  range: [number, number];
  evaluationOrdinal?: number;
};

export type RecordedWordWriter = RecordedWriter & {
  contributingRanges?: [number, number][];
};

export type RecordedWordAttribution = {
  writer?: RecordedWriter;
  wordWriters: RecordedWordWriter[];
  unresolved: [number, number][];
};

export type RecordedOperandHistory = (
  signal: number,
  tick: string,
  evaluationOrdinal: number,
  value: string,
  bit?: number,
) =>
  | { tick: string; value: string; bit?: number; writer?: RecordedWriter }[]
  | undefined;

export function temporalTransitionKey({
  signal,
  bit,
  tick,
  orderAtTick,
  initialSample,
  unorderedMembers,
}: {
  signal: number;
  bit?: number;
  tick: string;
  orderAtTick?: number;
  initialSample?: true;
  unorderedMembers?: true;
}) {
  return (
    signal +
    ":" +
    (bit ?? "*") +
    "@" +
    tick +
    ":" +
    (initialSample ? "initial" : unorderedMembers ? "settled" : (orderAtTick ?? 1))
  );
}
export { evaluateGuard };

export function firstSampleAtOrAfter(history: Observation["history"], tick: string) {
  const cutoff = BigInt(tick);
  let first = 0;
  let end = history.length;
  while (first < end) {
    const middle = first + Math.floor((end - first) / 2);
    if (BigInt(history[middle].tick) < cutoff) first = middle + 1;
    else end = middle;
  }
  return first;
}

function previousValue(observation: Observation, tick: string) {
  const index = firstSampleAtOrAfter(observation.history, tick);
  const previous = observation.history[index - 1];
  return previous ? previous.value : observation.initial?.value;
}

function sequencedSlot(observation: Observation, tick: string) {
  const id = observation.recordedSignal?.id;
  if (id === undefined || observation.recordedSignal?.text || observation.projected || observation.partialRange ||
      observation.real || observation.historyTruncated || observation.historyLimitedToTransition) return;
  const first = firstSampleAtOrAfter(observation.history, tick);
  const slot = [];
  let previous = -1;
  for (let index = first; observation.history[index]?.tick === tick; index++) {
    const event = observation.history[index];
    const sequence = event.recordedEvent?.sequence;
    if (event.recordedEvent?.id !== id || sequence === undefined ||
        !Number.isSafeInteger(sequence) || sequence <= previous) return;
    const value = normalizeBits(event.value, observation.width);
    if (value === undefined) return;
    slot.push({ id, sequence, value });
    previous = sequence;
  }
  return slot;
}

function valueAtStableTick(
  observation: Observation | undefined,
  tick: string,
  project: (bits: string | undefined) => string | undefined = bits => bits,
) {
  if (!observation || observation.historyTruncated) return undefined;
  const { history, initial } = observation;
  const index = firstSampleAtOrAfter(history, tick);
  const before = project(index === 0 ? initial?.value : history[index - 1].value);
  if (before === undefined) return undefined;
  for (let cursor = index; history[cursor]?.tick === tick; cursor++)
    if (project(history[cursor].value) !== before) return undefined;
  return before;
}

export function stableOperand(observation: Observation | undefined, tick: string): TraceOperand | undefined {
  if (!observation || observation.projected || observation.real)
    return undefined;
  const fragments = observation.packedFragments;
  if (observation.partialRange)
    return {
      width:
        Math.abs(observation.partialRange[0] - observation.partialRange[1]) + 1,
      signed: observation.signed,
      range: observation.partialRange,
      sampledRange: observation.range,
      bits:
        observation.range &&
        observedBits(valueAtStableTick(observation, tick), observation),
    };
  return {
    width: observation.width,
    signed: observation.signed,
    range: observation.range,
    bits: valueAtStableTick(observation, tick),
    readSlice: (first, last) => {
      // A change elsewhere on a flat bus does not make an unchanged
      // selector ambiguous. Compare the selected slice at every event.
      if (!fragments) {
        return valueAtStableTick(observation, tick, raw => {
          const bits = observedBits(raw, observation);
          return bits && sliceTraceBits(bits, observation.range, first, last);
        });
      }
      let high = first;
      let bits = "";
      while (high >= last) {
        const fragment = fragments.find(({ range }) =>
          range && high <= range[0] && high >= range[1]);
        if (!fragment?.range) return;
        const low = Math.max(last, fragment.range[1]);
        const value = valueAtStableTick(fragment, tick, raw => {
          const sample = observedBits(raw, fragment);
          return sample && sliceTraceBits(sample, fragment.range, high, low);
        });
        if (value === undefined) return;
        bits += value;
        high = low - 1;
      }
      return bits || undefined;
    },
  };
}

function observedBits(value: string | undefined, observation: Observation) {
  return observation.real ? undefined : normalizeBits(value, observation.width);
}

function wordIndexFromBits(expression: AssignmentValue, item: Observation, bits: string) {
  if (expression.op === "signal") return traceInteger(bits, item.signed);
  if (expression.op === "select") {
    const selected = sliceTraceBits(bits, item.range, expression.args[1], expression.args[2]);
    if (selected) return traceInteger(selected, false);
  }
}

function singleWordWrite(item: Observation | undefined, tick: string) {
  if (!item || item.projected || item.partialRange || item.historyTruncated ||
      item.historyLimitedToTransition || item.real) return;
  const first = firstSampleAtOrAfter(item.history, tick);
  if (item.history[first]?.tick !== tick || item.history[first + 1]?.tick === tick) return;
  return observedBits(item.history[first].value, item);
}

function sampleWordIndexes(
  expression: AssignmentValue,
  observations: ReadonlyMap<number, Observation>,
  tick: string,
  inputs: Set<number>,
  recorded: (id: number) => TraceOperand | undefined,
  atEvaluation: (id: number) => string | undefined,
) {
  const indexes = new Map<bigint, true | undefined>();
  const sampled = evaluateTraceValue(expression, undefined, (id) => {
    inputs.add(id);
    const captured = recorded(id);
    if (captured) return captured;
    const operand = stableOperand(observations.get(id), tick);
    const bits = atEvaluation(id);
    return operand && !operand.sampledRange && bits !== undefined ? { ...operand, bits } : operand;
  });
  if (sampled) {
    const index = traceInteger(sampled.bits, sampled.signed);
    if (index !== undefined) indexes.set(index, undefined);
    return indexes;
  }
  // A synchronous read can use the old address even when the address and
  // the destination change on the same tick. Without an evaluation record
  // retain each observed address, including addresses sliced from a bus.
  if (expression.op !== "signal" && expression.op !== "select") return indexes;
  const id = expression.op === "signal" ? expression.args : expression.args[0];
  const item = observations.get(id);
  if (!item || item.real || item.projected || item.partialRange || item.historyTruncated ||
      item.historyLimitedToTransition || recorded(id) || atEvaluation(id) !== undefined) return indexes;
  const add = (value: string | undefined) => {
    const bits = observedBits(value, item);
    if (!bits) return;
    const index = wordIndexFromBits(expression, item, bits);
    if (index !== undefined) indexes.set(index, true);
  };
  add(previousValue(item, tick));
  for (let i = firstSampleAtOrAfter(item.history, tick); item.history[i]?.tick === tick; i++) {
    add(item.history[i].value);
    if (indexes.size > 64) {
      indexes.clear();
      break;
    }
  }
  return indexes;
}

export function resolveTargetIndex(
  expression: VideTrace["assignments"][number]["targetIndex"],
  root: Observation,
  read: (id: number) => TraceOperand | undefined,
  part?: VideTrace["assignments"][number]["targetIndexedPart"],
  observation?: {
    assignment: VideTrace["assignments"][number];
    change: Observation["history"][number];
  },
): TargetIndex | undefined {
  if (!expression) return undefined;
  const range = root.partialRange ?? root.range;
  if (
    !range ||
    (root.projected
      ? root.bit === undefined
      : Math.abs(range[0] - range[1]) + 1 !== root.width)
  )
    return { status: "unresolved" as const };
  if (expression.op === "packedIndexedSelect") {
    const inputs = new Set<number>();
    const result = resolvePackedSelection(expression, selector => {
      const evaluated = evaluateTraceValue(selector, undefined, read);
      for (const id of evaluated?.inputs ?? []) inputs.add(id);
      return evaluated;
    });
    if (!result || result.unknown) return { status: "unresolved" as const };
    const selection = result.range;
    if (!selection)
      return { status: "outOfRange" as const, index: result.point.join(",") };
    const [high, low] = selection;
    if (low < Math.min(...range) || high > Math.max(...range))
      return { status: "unresolved" as const };
    const index = String(low);
    if (root.bit !== undefined && (root.bit < low || root.bit > high))
      return { status: "differentBit" as const, index };
    return { status: "selected" as const, index, inputs: [...inputs], targetRange: selection };
  }
  if (expression.op === "packedPartSelect") {
    const inputs = new Set<number>();
    const coordinates: bigint[] = [];
    const samples = new Map<AssignmentValue, ReturnType<typeof evaluateTraceValue>>();
    const sample = (selector: AssignmentValue) => {
      if (samples.has(selector)) return samples.get(selector);
      const value = evaluateTraceValue(selector, undefined, read);
      for (const id of value?.inputs ?? []) inputs.add(id);
      const coordinate = value && traceInteger(value.bits, value.signed);
      if (coordinate !== undefined) coordinates.push(coordinate);
      const result = coordinate === undefined ? undefined : value;
      samples.set(selector, result);
      return result;
    };
    const selected = resolvePackedPartSelection(expression, sample);
    if (!selected) return { status: "unresolved" as const };
    let written = selected;
    let flattenedObserved = false;
    if (selected.empty || selected.before || selected.after) {
      const flattened = resolvePackedPartSelection(expression, sample, true);
      if (!flattened) return { status: "unresolved" as const };
      if (!flattened.empty && (selected.empty ||
          flattened.range[0] !== selected.range[0] || flattened.range[1] !== selected.range[1])) {
        const prior = observation && !root.historyTruncated &&
          observedBits(previousValue(root, observation.change.tick), root);
        const after = observation && observedBits(observation.change.value, root);
        const containsBit = ([high, low]: [number, number], bit: number) => bit >= low && bit <= high;
        if (prior && after && observation && root.range && (root.projected || !root.partialRange)) {
          let changedOutsideRow = false;
          let changedOutsideWrite = false;
          for (let offset = 0; offset < after.length; offset++) {
            if (after[offset] === prior[offset]) continue;
            const bit = root.bit ?? root.range[0] + offset * (root.range[0] < root.range[1] ? 1 : -1);
            changedOutsideRow ||= selected.empty || !containsBit(selected.range, bit);
            changedOutsideWrite ||= !containsBit(flattened.range, bit);
          }
          if (flattened.empty === false && changedOutsideRow && !changedOutsideWrite &&
              compareAssignmentValue(observation.assignment, root, observation.change,
                read, flattened.range, [],
                { before: flattened.before, after: flattened.after })?.match) {
            written = flattened;
            flattenedObserved = true;
          }
          if (changedOutsideRow && !flattenedObserved)
            return { status: "unresolved" as const };
        }
        if (!flattenedObserved && (selected.empty ||
            (root.bit !== undefined && containsBit(flattened.range, root.bit) &&
              !containsBit(selected.range, root.bit))))
          return { status: "unresolved" as const };
      }
    }
    if (written.empty) return { status: "outOfRange" as const, index: coordinates.join(",") };
    const [high, low] = written.range;
    if (low < Math.min(...range) || high > Math.max(...range))
      return { status: "unresolved" as const };
    const index = String(low);
    if (root.bit !== undefined && (root.bit < low || root.bit > high))
      return { status: "differentBit" as const, index };
    return {
      status: "selected" as const, index, inputs: [...inputs], targetRange: written.range,
      ...(written.before || written.after
        ? { rhsTrim: { before: written.before, after: written.after } }
        : {}),
      ...(flattenedObserved ? { layout: "flattenedObserved" as const } : {}),
    };
  }
  const result = evaluateTraceValue(expression, undefined, read);
  const value = result && traceInteger(result.bits, result.signed);
  if (value === undefined) return { status: "unresolved" as const };
  const index = value.toString();
  const delta = BigInt((part?.width ?? 1) - 1);
  const low = part && !part.ascendingIndices ? value - delta : value;
  const high = part?.ascendingIndices ? value + delta : value;
  if (high < BigInt(Math.min(...range)) || low > BigInt(Math.max(...range)))
    return { status: "outOfRange" as const, index };
  if (low < BigInt(Math.min(...range)) || high > BigInt(Math.max(...range)))
    return { status: "unresolved" as const };
  if (
    root.bit !== undefined &&
    (BigInt(root.bit) < low || BigInt(root.bit) > high)
  )
    return { status: "differentBit" as const, index };
  const targetRange: [number, number] =
    range[0] <= range[1]
      ? [Number(low), Number(high)]
      : [Number(high), Number(low)];
  return {
    status: "selected" as const,
    index,
    inputs: result.inputs,
    ...(part ? { targetRange } : {}),
  };
}

function compareAssignmentValue(
  assignment: VideTrace["assignments"][number],
  root: Observation,
  change: Observation["history"][number],
  read: (id: number) => TraceOperand | undefined,
  targetRange = assignment.targetRange,
  indexInputs: number[] = [],
  trim?: RhsTrim,
) {
  const expression = assignment.value;
  if (
    !expression ||
    (root.projected ? root.bit === undefined : root.partialRange)
  )
    return undefined;
  const evaluatedRange = targetRange ?? root.partialRange ?? root.range;
  const wholeValue = observedBits(change.value, root);
  const observed =
    wholeValue &&
    (!root.projected && targetRange
      ? sliceTraceBits(wholeValue, root.range, ...targetRange)
      : wholeValue);
  if (!observed) return undefined;
  const expectedWidth =
    root.projected && evaluatedRange
      ? Math.abs(evaluatedRange[0] - evaluatedRange[1]) + 1
      : observed.length;
  const evaluated = evaluateTraceValue(expression, expectedWidth +
    (trim ? trim.before + trim.after : 0), read);
  if (!evaluated) return undefined;
  const { inputs } = evaluated;
  const bits = trim ? evaluated.bits.slice(trim.before, evaluated.bits.length - trim.after)
    : evaluated.bits;
  const expected =
    root.bit === undefined
      ? bits
      : sliceTraceBits(bits, evaluatedRange, root.bit, root.bit);
  if (!expected) return undefined;
  const prior =
    !root.projected && targetRange && !root.historyTruncated
      ? observedBits(previousValue(root, change.tick), root)
      : undefined;
  const previousSlice =
    prior && targetRange && sliceTraceBits(prior, root.range, ...targetRange);
  return {
    expected,
    observed,
    match: expected === observed,
    inputs: [...new Set([...indexInputs, ...inputs])],
    targetRange,
    targetChanged:
      previousSlice === undefined ? undefined : previousSlice !== observed,
  };
}

function compareSampleCombinations(
  assignment: VideTrace["assignments"][number],
  observations: ReadonlyMap<number, Observation>,
  tick: string,
  compare: (
    read: (signal: number) => TraceOperand | undefined,
  ) => { match: boolean; inputs: number[] } | undefined,
  evidence: "procedural" | "recorded" | "continuous" = "procedural",
  order?: {
    valueAtEvaluation?: (signal: number) => string | undefined;
    valuesBeforeOutput?: (signal: number) => readonly string[] | undefined;
    captureSnapshots?: readonly ReadonlyMap<number, string>[];
  },
) {
  const alternatives: {
    signal: number;
    values: Set<string>;
    matching: Set<string>;
  }[] = [];
  const matchingCombinations: { signal: number; bits: string }[][] = [];
  const orderedStableSamples = new Map<number, string>();
  const captureSnapshots = order?.captureSnapshots;
  const orderedInputs = captureSnapshots?.[0];
  let combinations = 1;
  const inputs = new Set(
    assignment.inputs
      .filter(({ kind }) => drivesExpression(assignment, kind))
      .map(({ signal }) => signal),
  );
  for (const signal of inputs) {
    const observation = observations.get(signal);
    if (!observation) {
      if (evidence !== "procedural") return;
      continue;
    }
    const samples = observation.history.filter(
      (sample) => sample.tick === tick,
    );
    if (!samples.length && evidence === "procedural") continue;
    if (
      observation.projected ||
      observation.partialRange ||
      observation.historyTruncated
    )
      return;
    const before = observedBits(previousValue(observation, tick), observation);
    if (
      before === undefined ||
      (evidence === "recorded" && !/^[01]+$/.test(before))
    )
      return;
    if (orderedInputs?.has(signal)) continue;
    const evaluated = order?.valueAtEvaluation?.(signal);
    if (evaluated !== undefined) {
      if (!/^[01]+$/.test(evaluated)) return;
      orderedStableSamples.set(signal, evaluated);
      continue;
    }
    const orderedSamples = order?.valuesBeforeOutput?.(signal);
    const values = new Set([before]);
    for (const sample of samples) {
      const bits = observedBits(sample.value, observation);
      if (
        bits === undefined ||
        (evidence === "recorded" && !/^[01]+$/.test(bits))
      )
        return;
      if (!orderedSamples || orderedSamples.includes(bits)) values.add(bits);
    }
    if (values.size < 2) {
      if (orderedSamples) orderedStableSamples.set(signal, before);
      continue;
    }
    combinations *= values.size;
    if (combinations > 32) return;
    alternatives.push({ signal, values, matching: new Set() });
  }
  if (!alternatives.length && !captureSnapshots?.length || combinations * (captureSnapshots?.length ?? 1) > 32) return;

  const sampled = new Map<number, string>();
  let captureSample: ReadonlyMap<number, string> | undefined;
  const read = (signal: number) => {
    const operand = stableOperand(observations.get(signal), tick);
    if (!operand) return;
    return {
      ...operand,
      bits:
        sampled.get(signal) ?? captureSample?.get(signal) ?? orderedStableSamples.get(signal) ?? operand.bits,
    };
  };
  function visit(index: number): boolean {
    const alternative = alternatives[index];
    if (alternative) {
      for (const bits of alternative.values) {
        sampled.set(alternative.signal, bits);
        if (!visit(index + 1)) return false;
      }
      return true;
    }
    const comparison = compare(read);
    if (!comparison) return false;
    if (comparison.match) {
      matchingCombinations.push([
        ...[...(captureSample ?? [])].map(([signal, bits]) => ({ signal, bits })),
        ...alternatives.map(({ signal }) => ({
          signal,
          bits: sampled.get(signal)!,
        })),
      ]);
      for (const { signal, values, matching } of alternatives) {
        if (comparison.inputs.includes(signal))
          matching.add(sampled.get(signal)!);
        else for (const bits of values) matching.add(bits);
      }
    }
    return true;
  }
  for (const snapshot of captureSnapshots ?? [undefined]) {
    captureSample = snapshot;
    if (!visit(0)) return;
  }
  const orderedSamples = [...(orderedInputs?.keys() ?? [])].map(signal => {
    const values = new Set(captureSnapshots!.map(snapshot => snapshot.get(signal)!));
    const matching = new Set(matchingCombinations.map(samples => samples.find(entry => entry.signal === signal)!.bits));
    return { signal, values: [...values].map(bits => ({ bits, match: matching.has(bits) })) };
  });
  return {
    samples: [...orderedSamples, ...alternatives.map(({ signal, values, matching }) => ({
      signal,
      values: [...values].map((bits) => ({ bits, match: matching.has(bits) })),
    }))],
    matchingCombinations,
  };
}

function captureTrigger(assignment: VideTrace["assignments"][number]) {
  const triggers = assignment.inputs.filter(input => input.kind === "trigger");
  if (triggers.length !== 1 || assignment.triggerResolved === false || assignment.guards?.length ||
      assignment.waitEntries?.length || assignment.standaloneWaitEntries?.length ||
      assignment.caseEntries?.length || assignment.hasUnresolvedOperands) return;
  const { edge, triggerQualifier } = triggers[0];
  if (triggerQualifier !== undefined || edge !== "rising" && edge !== "falling" && edge !== "either") return;
  return { signal: triggers[0].signal, edge };
}

function captureChanges(observation: Observation, tick: string) {
  const slot = sequencedSlot(observation, tick);
  let prior = observedBits(previousValue(observation, tick), observation);
  if (!slot || prior === undefined) return;
  const changes = slot.flatMap(event => {
    const previous = prior!;
    prior = event.value;
    return previous === event.value ? [] : [{ ...event, previous }];
  });
  return { changes, slot };
}

function addCaptureSequences(
  sequences: Map<number, string>,
  slot: readonly { sequence: number; id: string }[],
) {
  for (const { sequence, id } of slot) {
    const owner = sequences.get(sequence);
    if (owner !== undefined && owner !== id) return false;
    sequences.set(sequence, id);
  }
  return true;
}

function packedCaptureSamples(
  assignment: VideTrace["assignments"][number],
  observations: ReadonlyMap<number, Observation>,
  tick: string,
  clock: number,
  destination: number | undefined,
  sequenceOwners: Map<number, string>,
) {
  const valuesAtClock = new Map<number, string>();
  const changesInWindow: { signal: number; sequence: number; value: string }[] = [];
  const inputIds = new Set(assignment.inputs.filter(({ kind }) => kind === "data").map(({ signal }) => signal));
  for (const id of inputIds) {
    const operand = observations.get(id);
    if (!operand || stableOperand(operand, tick)?.bits !== undefined) continue;
    const slot = sequencedSlot(operand, tick);
    if (!slot?.length) continue;
    if (!addCaptureSequences(sequenceOwners, slot)) return;
    const first = slot.findLast(event => event.sequence <= clock)?.value ??
      observedBits(previousValue(operand, tick), operand);
    if (first === undefined) continue;
    // An update between the clock and the write may precede the RHS evaluation.
    valuesAtClock.set(id, first);
    for (const { sequence, value } of slot)
      if (sequence > clock && (destination === undefined || sequence < destination))
        changesInWindow.push({ signal: id, sequence, value });
  }
  if (changesInWindow.length >= 32) return;
  changesInWindow.sort((left, right) => left.sequence - right.sequence);
  const captureSnapshots = [new Map(valuesAtClock)];
  for (const [index, { signal, value, sequence }] of changesInWindow.entries()) {
    valuesAtClock.set(signal, value);
    if (changesInWindow[index + 1]?.sequence !== sequence) captureSnapshots.push(new Map(valuesAtClock));
  }
  return { clock, destination, captureSnapshots };
}

function packedCaptureWindow(
  assignment: VideTrace["assignments"][number],
  observations: ReadonlyMap<number, Observation>,
  destination: Observation,
  tick: string,
  order: number | undefined,
  inferredSample: boolean,
) {
  const trigger = captureTrigger(assignment);
  const clock = trigger && observations.get(trigger.signal);
  if (!trigger || clock?.width !== 1 || clock.recordedSignal?.id === destination.recordedSignal?.id) return;
  const clockEvents = captureChanges(clock, tick);
  const destinationEvents = captureChanges(destination, tick);
  if (!clockEvents || !destinationEvents) return;
  const edges = clockEvents.changes.filter(({ previous, value }) => matchesEdge(previous, value, trigger.edge));
  const writes = destinationEvents.changes;
  const writeIndex = (order ?? 1) - 1;
  const write = writes[writeIndex];
  const sequenceOwners = new Map<number, string>();
  if (!addCaptureSequences(sequenceOwners, clockEvents.slot) || !addCaptureSequences(sequenceOwners, destinationEvents.slot)) return;
  if (inferredSample) {
    if (writes.length || edges.length !== 1) return;
  } else {
    if (!write || edges.length < writes.length || edges[writeIndex].sequence >= write.sequence) return;
    // Visible NBA writes are an ordered subsequence of the eligible edges.
    // Equal earliest and latest matches establish a unique edge for this write.
    let cursor = edges.length - 1;
    let lastPossible: number | undefined;
    for (let index = writes.length - 1; index >= 0; index--) {
      while (cursor >= 0 && edges[cursor].sequence >= writes[index].sequence) cursor--;
      if (cursor < 0) return;
      if (index === writeIndex) lastPossible = cursor;
      cursor--;
    }
    if (lastPossible !== writeIndex) return;
  }
  const window = packedCaptureSamples(assignment, observations, tick, edges[writeIndex].sequence, write?.sequence, sequenceOwners);
  if (window?.captureSnapshots[0].size) return window;
}

export function uniqueCaptureEvent(windows: readonly (readonly number[])[], selected: number) {
  const assigned = new Map<number, number>();
  function assign(write: number, visited: Set<number>, excluded?: number): boolean {
    for (const edge of windows[write]) {
      if (visited.has(edge) || write === selected && excluded === edge) continue;
      visited.add(edge);
      const previous = assigned.get(edge);
      if (previous !== undefined && !assign(previous, visited, excluded)) continue;
      assigned.set(edge, write);
      return true;
    }
    return false;
  }
  for (const write of windows.keys())
    if (!assign(write, new Set())) return;
  const edge = [...assigned].find(([, write]) => write === selected)?.[0];
  if (edge === undefined) return;
  assigned.delete(edge);
  if (!assign(selected, new Set(), edge)) return edge;
}

function competingPackedCapture(
  drivers: readonly IndexedAssignment[],
  observations: ReadonlyMap<number, Observation>,
  destination: Observation,
  tick: string,
  order: number | undefined,
) {
  if (!drivers.some(({ assignment }) => hasPackedSelection(assignment.value, true))) return;
  const destinationEvents = captureChanges(destination, tick);
  const writes = destinationEvents?.changes;
  const selected = (order ?? 1) - 1;
  if (!writes?.[selected] || writes.length > 32) return;
  const sequences = new Map<number, string>();
  if (!addCaptureSequences(sequences, destinationEvents.slot)) return;
  const processes = new Set<string>();
  const edges = [];
  for (const { assignment, id } of drivers) {
    if (assignment.kind !== "nonblocking" || assignment.targets.length !== 1 || !assignment.value ||
        assignment.targetIndex || assignment.targetRange || assignment.targetCoordinates?.length ||
        assignment.targetField || assignment.targetElementIndex || !assignment.process) return;
    const process = JSON.stringify([assignment.instance, assignment.process.uri, assignment.process.range]);
    if (processes.has(process)) return;
    processes.add(process);
    const trigger = captureTrigger(assignment);
    const clock = trigger && observations.get(trigger.signal);
    if (!trigger || clock?.width !== 1 || clock.recordedSignal?.id === destination.recordedSignal?.id) return;
    const recording = captureChanges(clock, tick);
    if (!recording || !addCaptureSequences(sequences, recording.slot)) return;
    for (const input of assignment.inputs) {
      const operand = input.kind === "data" && observations.get(input.signal);
      const slot = operand && sequencedSlot(operand, tick);
      if (slot && !addCaptureSequences(sequences, slot)) return;
    }
    for (const { sequence, previous, value } of recording.changes) {
      if (!matchesEdge(previous, value, trigger.edge)) continue;
      const edge = matchesEdge(previous, value, "rising") ? "rising" as const : "falling" as const;
      edges.push({ assignment, id, signal: trigger.signal, edge, sequence });
      if (edges.length > 32) return;
    }
  }
  const samples = writes.map(write => edges.map(edge => {
    if (edge.sequence >= write.sequence) return;
    const window = packedCaptureSamples(edge.assignment, observations, tick, edge.sequence, write.sequence, sequences);
    const rhs = window && compareSampleCombinations(edge.assignment, observations, tick, read =>
      compareAssignmentValue(edge.assignment, destination, { tick, value: write.value }, read), "procedural", window);
    // Missing operand evidence leaves this edge eligible for the write.
    if (rhs && !rhs.matchingCombinations.length) return;
    return { window, rhs };
  }));
  const choices = samples.map(row => row.flatMap((sample, index) => sample ? [index] : []));
  const match = uniqueCaptureEvent(choices, selected);
  if (match === undefined) return;
  const { id, signal, edge, sequence } = edges[match];
  return { id, signal, edge, clock: sequence, destination: writes[selected].sequence, ...samples[selected][match] };
}

function samplesMatchingRecordedRhs(
  assignment: VideTrace["assignments"][number],
  observations: ReadonlyMap<number, Observation>,
  evaluation: RecordedWriter["evaluation"],
  signalNames: ReadonlyMap<number, VideTrace["signals"][number]>,
  valueAtEvaluation: (signal: number) => string | undefined,
) {
  const value = evaluation?.value;
  const expression = assignment.value;
  if (
    !evaluation ||
    !value ||
    !/^[01]+$/.test(value) ||
    !expression ||
    (assignment.hasUnresolvedOperands && !assignment.unresolvedControlOnly)
  )
    return;
  const result = compareSampleCombinations(
    assignment,
    observations,
    evaluation.tick,
    (read) => {
      const computed = evaluateTraceValue(expression, value.length, read);
      if (!computed) return;
      const matchesOperands = computed.inputs.every((id) => {
        const captured = recordedOperandValue(
          evaluation,
          assignment.instance,
          signalNames.get(id),
        );
        return captured === undefined || read(id)?.bits === captured;
      });
      return {
        match: computed.bits === value && matchesOperands,
        inputs: computed.inputs,
      };
    },
    "recorded",
    { valueAtEvaluation },
  );
  if (result?.matchingCombinations.length) return result;
}

function recordedOperandValue(
  evaluation: RecordedWriter["evaluation"],
  instance: string | undefined,
  signal: VideTrace["signals"][number] | undefined,
) {
  const values = evaluation?.operandValues;
  return values &&
    signal &&
    signal.instance === instance &&
    Object.hasOwn(values, signal.name)
    ? values[signal.name].toLowerCase()
    : undefined;
}

type AssignmentGuard = NonNullable<
  VideTrace["assignments"][number]["guards"]
>[number];

function readsGuard(input: TemporalInput, guard: AssignmentGuard) {
  return readsControlLocation(input, guard.location);
}

function readsControlLocation(input: TemporalInput, location: AssignmentGuard["location"]) {
  const { start, end } = location.range;
  const { line, character } = input.location.range.start;
  return (
    input.location.uri === location.uri &&
    !!end &&
    (line > start.line ||
      (line === start.line && character >= start.character)) &&
    (line < end.line || (line === end.line && character < end.character))
  );
}

export function guardSampleKey(guard: AssignmentGuard, operand: string) {
  const { line, character } = guard.location.range.start;
  return (
    "g" +
    (line + 1) +
    "_" +
    (character + 1) +
    (guard.takenWhenTrue ? "_" : "f_") +
    operand
  );
}

export function caseEntrySampleKey(
  selector: NonNullable<AssignmentGuard["caseSelector"]>,
  defaultBranch: boolean,
  operand: string,
) {
  const { line, character } = selector.range.start;
  return "c" + (line + 1) + "_" + (character + 1) + (defaultBranch ? "d_" : "_") + operand;
}

function recordedBranchValue(
  evaluation: RecordedWriter["evaluation"],
  assignment: VideTrace["assignments"][number],
  input: VideTrace["assignments"][number]["inputs"][number],
  signal: VideTrace["signals"][number] | undefined,
) {
  const values = evaluation?.guardEntryValues;
  if (!values || !signal || signal.instance !== assignment.instance)
    return undefined;
  const { line, character } = input.location.range.start;
  for (const condition of [
    ...(assignment.waitEntries ?? []),
    ...(assignment.standaloneWaitEntries ?? []),
  ]) {
    const { start, end } = condition.range;
    if (
      condition.uri !== input.location.uri ||
      !end ||
      line < start.line ||
      line > end.line ||
      (line === start.line && character < start.character) ||
      (line === end.line && character >= end.character)
    )
      continue;
    const suffix =
      start.line + 1 + "_" + (start.character + 1) + "_" + signal.name;
    for (const prefix of ["w", "p"]) {
      const key = prefix + suffix;
      const value = values[key];
      const tick = evaluation!.guardEntryTicks?.[key];
      // An operand of a resumed compound predicate may be false or unknown.
      if (
        tick !== undefined &&
        value !== undefined &&
        (prefix === "p" || value.includes("1"))
      )
        return { value: value.toLowerCase(), tick, wait: true };
    }
  }
  for (const { selector, defaultBranch } of assignment.caseEntries ?? []) {
    const start = selector.range.start;
    if (
      readsControlLocation(input, selector) ||
      assignment.guards?.some(guard =>
        guard.caseSelector?.uri === selector.uri &&
        guard.caseSelector.range.start.line === start.line &&
        guard.caseSelector.range.start.character === start.character &&
        readsGuard(input, guard))
    ) {
      const key = caseEntrySampleKey(selector, defaultBranch, signal.name);
      if (Object.hasOwn(values, key))
        return {
          value: values[key].toLowerCase(),
          tick: evaluation!.guardEntryTicks?.[key],
          nextOrdinal: evaluation!.guardEntryNextOrdinals?.[key],
          guardStart: start,
        };
    }
  }
  for (const guard of assignment.guards ?? []) {
    if (!readsGuard(input, guard)) continue;
    const key = guardSampleKey(guard, signal.name);
    if (Object.hasOwn(values, key))
      return {
        value: values[key].toLowerCase(),
        tick: evaluation!.guardEntryTicks?.[key],
        nextOrdinal: evaluation!.guardEntryNextOrdinals?.[key],
        guardStart: guard.location.range.start,
      };
  }
}

type RecordedChange = {
  tick: string;
  value: string;
  prior?: string;
  orderAtTick?: number;
  initialSample?: true;
  unorderedMembers?: true;
};

function recordedChanges(observation: Observation, atSimulationStart: boolean) {
  const groups: { tick: bigint; changes: RecordedChange[] }[] = [];
  if (observation.historyTruncated) return groups;
  let previous = observation.initial?.value;
  for (const [index, event] of observation.history.entries()) {
    // Only bridge the explicit inter-member ordering barrier. Missing data
    // and unreadable samples must still break the chain of observations.
    if (event.value === undefined) {
      const settled = observation.history[index + 1];
      if (settled?.unorderedMembers && settled.tick === event.tick) continue;
    }
    if (
      previous !== undefined &&
      event.value !== undefined &&
      previous !== event.value
    ) {
      const tick = BigInt(event.tick);
      let group = groups.at(-1);
      if (!group || group.tick !== tick) {
        group = { tick, changes: [] };
        groups.push(group);
      }
      const first = group.changes[0];
      if (first) first.orderAtTick = 1;
      group.changes.push({
        tick: event.tick,
        value: event.value,
        prior: previous,
        orderAtTick: first ? group.changes.length + 1 : undefined,
        ...(event.unorderedMembers && { unorderedMembers: true }),
      });
    }
    previous = event.value;
  }
  const first = observation.history[1]?.unorderedMembers && observation.history[0].tick === "0"
    ? observation.history[1] : observation.history[0];
  if (
    atSimulationStart &&
    !observation.initial &&
    first?.tick === "0" &&
    first.value !== undefined &&
    groups[0]?.tick !== 0n
  ) {
    groups.unshift({
      tick: 0n,
      changes: [{ tick: first.tick, value: first.value, initialSample: true }],
    });
  }
  return groups;
}

function changesAtOrBefore(
  groups: ReturnType<typeof recordedChanges>,
  cutoff: bigint,
) {
  let first = 0;
  let end = groups.length;
  while (first < end) {
    const middle = first + Math.floor((end - first) / 2);
    if (groups[middle].tick <= cutoff) first = middle + 1;
    else end = middle;
  }
  return groups[first - 1]?.changes ?? [];
}

export type RecordedValueCallbacks = (
  signal: number,
  tick: string,
) => readonly { ordinal: number; value: string }[] | undefined;

// On a tri-state gate the enable is a control pin, but changing it also
// changes the value driven onto the net.
function drivesExpression(
  assignment: VideTrace["assignments"][number],
  kind: TemporalInput["kind"],
) {
  return kind === "data" || (assignment.kind === "primitive" && kind === "control");
}

function orderedContinuousCause(
  assignment: VideTrace["assignments"][number],
  output: Observation,
  change: RecordedChange,
  observations: ReadonlyMap<number, Observation>,
  callbacks: RecordedValueCallbacks,
  targetOrdinal: number,
  previousOutput?: { ordinal: number; value: string },
) {
  const beforeOutput =
    previousOutput?.value ?? previousValue(output, change.tick);
  if (beforeOutput === undefined) return;
  const inputs = new Set(
    assignment.inputs
      .filter(({ kind }) => drivesExpression(assignment, kind))
      .map(({ signal }) => signal),
  );
  const samples = new Map<number, TraceOperand>();
  const ordered: { signal: number; ordinal: number; bits: string }[] = [];
  const ordinals = new Set([targetOrdinal, previousOutput?.ordinal]);
  for (const signal of inputs) {
    const input = observations.get(signal);
    const recorded = callbacks(signal, change.tick);
    if (!input || !recorded) return;
    const bits = observedBits(previousValue(input, change.tick), input);
    if (bits === undefined) return;
    samples.set(signal, {
      bits,
      width: input.width,
      signed: input.signed,
      range: input.range,
    });
    for (const { ordinal, value } of recorded) {
      if (ordinals.has(ordinal)) return;
      if (ordinal > targetOrdinal) break;
      const bits = observedBits(value, input);
      if (bits === undefined || ordered.length >= 128) return;
      ordinals.add(ordinal);
      ordered.push({ signal, ordinal, bits });
    }
  }

  ordered.sort((a, b) => a.ordinal - b.ordinal);
  const apply = ({ signal, bits }: (typeof ordered)[number]) => {
    samples.get(signal)!.bits = bits;
  };
  // A second output transition in this slot starts at the preceding verified
  // output callback. Reconstruct that snapshot before attributing the change.
  let start = 0;
  while (
    start < ordered.length &&
    ordered[start].ordinal < (previousOutput?.ordinal ?? 0)
  )
    apply(ordered[start++]);
  const read = (signal: number) => samples.get(signal);
  const before = compareAssignmentValue(
    assignment,
    output,
    { tick: change.tick, value: beforeOutput },
    read,
  );
  const after = compareAssignmentValue(assignment, output, change, read);
  if (!before?.match || !after || after.match) return;

  let cause: (typeof ordered)[number] | undefined;
  for (let index = start; index < ordered.length; index++) {
    const update = ordered[index];
    apply(update);
    const sample = compareAssignmentValue(assignment, output, change, read);
    if (!sample || (cause && !sample.match)) return;
    if (sample.match) cause ??= update;
  }
  return cause;
}

type WaitCause = Pick<
  TemporalEdgeEvidence,
  "waitResumeCause" | "waitResumeCallbackOrdinal"
>;

type WaitTransition = { evidence: WaitCause; orderAtTick?: number };

function orderedWaitCause(
  expression: GuardExpression,
  before: ReadonlyMap<number, TraceOperand>,
  resumed: ReadonlyMap<number, TraceOperand>,
  changes: ReadonlyMap<number, readonly RecordedChange[]>,
  tick: string,
  evaluation: NonNullable<RecordedWriter["evaluation"]>,
  callbacks: RecordedValueCallbacks,
  resumeNextOrdinal?: number,
) {
  const ordered: {
    signal: number;
    ordinal: number;
    operand: TraceOperand;
    orderAtTick?: number;
  }[] = [];
  const ordinals = new Set<number>();
  for (const [signal, operand] of resumed) {
    const recorded = callbacks(signal, tick);
    const observed = changes.get(signal) ?? [];
    if (!recorded || recorded.length !== observed.length) return;
    if (ordered.length + recorded.length > 128) return;
    for (const [index, { ordinal, value }] of recorded.entries()) {
      const change = observed[index];
      const bits = normalizeBits(value, operand.width);
      if (
        bits === undefined ||
        bits !== normalizeBits(change.value, operand.width) ||
        ordinals.has(ordinal) ||
        (index > 0 && ordinal <= recorded[index - 1].ordinal) ||
        (resumeNextOrdinal === undefined &&
          tick === evaluation.tick &&
          ordinal >= evaluation.ordinal)
      )
        return;
      ordinals.add(ordinal);
      ordered.push({
        signal,
        ordinal,
        operand: { ...operand, bits },
        orderAtTick: change.orderAtTick,
      });
    }
  }
  const samples = new Map(before);
  let cause: (typeof ordered)[number] | undefined;
  for (const change of ordered.sort((a, b) => a.ordinal - b.ordinal)) {
    if (resumeNextOrdinal !== undefined && change.ordinal >= resumeNextOrdinal)
      break;
    samples.set(change.signal, change.operand);
    const result = evaluateGuard(expression, (id) => samples.get(id));
    if (result === undefined) return;
    if (result === 1) cause ??= change;
    else if (cause) {
      if (resumeNextOrdinal === undefined) return;
      cause = undefined;
    }
  }
  if (
    [...resumed].some(([id, operand]) => samples.get(id)?.bits !== operand.bits)
  )
    return;
  return cause;
}

function observedWaitCauses(
  assignment: VideTrace["assignments"][number],
  evaluation: RecordedWriter["evaluation"],
  signals: ReadonlyMap<number, VideTrace["signals"][number]>,
  observations: ReadonlyMap<number, Observation>,
  historyStart: bigint,
  observed: (signal: number, tick: bigint) => readonly RecordedChange[],
  callbacks?: RecordedValueCallbacks,
) {
  const causes = new Map<number, Map<string, WaitTransition>>();
  const values = evaluation?.guardEntryValues;
  const ticks = evaluation?.guardEntryTicks;
  if (!values || !ticks) return causes;
  for (const { location, expression } of assignment.waitPredicates ?? []) {
    const { line, character } = location.range.start;
    const suffix = line + 1 + "_" + (character + 1) + "_";
    const sample = Object.entries(ticks).find(
      ([name]) =>
        name.startsWith("p" + suffix) || name.startsWith("w" + suffix),
    );
    if (!sample) continue;
    const [firstKey, tick] = sample;
    const prefix = firstKey[0] + suffix;
    const resumeNextOrdinal = evaluation?.guardEntryNextOrdinals?.[firstKey];
    const time = BigInt(tick);
    if (time <= historyStart) continue;
    const before = new Map<number, TraceOperand>();
    const resumed = new Map<number, TraceOperand>();
    const changes = new Map<number, readonly RecordedChange[]>();
    let complete = true;
    const result = evaluateGuard(expression, (id) => {
      if (resumed.has(id)) return resumed.get(id);
      const signal = signals.get(id);
      const observation = observations.get(id);
      const key = prefix + signal?.name;
      const sample = values[key]?.toLowerCase();
      if (
        !signal ||
        signal.instance !== assignment.instance ||
        !observation ||
        observation.projected ||
        observation.partialRange ||
        observation.historyTruncated ||
        observation.historyLimitedToTransition ||
        observation.real ||
        ticks[key] !== tick ||
        evaluation?.guardEntryNextOrdinals?.[key] !== resumeNextOrdinal ||
        sample?.length !== observation.width
      ) {
        complete = false;
        return;
      }
      const prior = observedBits(previousValue(observation, tick), observation);
      const concurrent = observed(id, time).filter(
        (change) => change.tick === tick,
      );
      if (
        prior === undefined ||
        (concurrent.length &&
          observedBits(concurrent[0].prior, observation) !== prior) ||
        (resumeNextOrdinal === undefined &&
          (concurrent.length
            ? observedBits(concurrent.at(-1)?.value, observation)
            : prior) !== sample)
      ) {
        complete = false;
        return;
      }
      if (concurrent.length) changes.set(id, concurrent);
      const operand = {
        width: observation.width,
        signed: observation.signed,
        bits: sample,
      };
      before.set(id, { ...operand, bits: prior });
      resumed.set(id, operand);
      return operand;
    });
    if (!complete || result !== 1) continue;
    const previous = evaluateGuard(expression, (id) => before.get(id));
    if (previous !== 0 && previous !== "x") continue;
    const unique = changes.size === 1 && [...changes.values()][0].length === 1;
    const ordered =
      (!unique || resumeNextOrdinal !== undefined) && callbacks && evaluation
        ? orderedWaitCause(
            expression,
            before,
            resumed,
            changes,
            tick,
            evaluation,
            callbacks,
            resumeNextOrdinal,
          )
        : undefined;
    if ((!unique || resumeNextOrdinal !== undefined) && !ordered) continue;
    const signal = ordered?.signal ?? [...changes.keys()][0];
    const resumeTicks = causes.get(signal) ?? new Map<string, WaitTransition>();
    resumeTicks.set(
      tick,
      ordered
        ? {
            evidence: {
              waitResumeCause: "orderedCallbacks",
              waitResumeCallbackOrdinal: ordered.ordinal,
            },
            orderAtTick: ordered.orderAtTick,
          }
        : { evidence: { waitResumeCause: "uniqueObservedTransition" } },
    );
    causes.set(signal, resumeTicks);
  }
  return causes;
}

export function matchesEdge(prior: string, next: string, edge: string | null) {
  const before = prior.toLowerCase();
  const after = next.toLowerCase();
  if (edge === "change" || edge === null) return before !== after;
  if (!/^[01xz]$/.test(before) || !/^[01xz]$/.test(after)) return null;
  const rising = before !== after && (before === "0" || after === "1");
  const falling = before !== after && (before === "1" || after === "0");
  if (edge === "rising") return rising;
  if (edge === "falling") return falling;
  return rising || falling;
}

export function observeTrigger(
  input: TemporalInput,
  observation: Observation | undefined,
  tick: string,
  readQualifier?: (signal: number) => TraceOperand | undefined,
) {
  const events = observation?.history.filter((event) => event.tick === tick);
  let prior = observation && previousValue(observation, tick);
  let match: boolean | null = null;
  if (
    observation &&
    !observation.projected &&
    !observation.partialRange &&
    !observation.historyTruncated &&
    events
  ) {
    match = prior === undefined ? null : false;
    for (const { value } of events) {
      const edge =
        prior === undefined || value === undefined
          ? null
          : matchesEdge(prior, value, input.edge);
      if (edge === true) {
        match = true;
        break;
      }
      if (edge === null) match = null;
      prior = value;
    }
  }
  if (match === true && input.triggerQualifier !== undefined) {
    const qualifies = input.triggerQualifier && readQualifier && evaluateGuard(input.triggerQualifier, readQualifier);
    match = qualifies == null ? null : qualifies === 1;
  }
  return {
    signal: input.signal,
    edge: input.edge,
    match,
    multipleSamplesAtTick:
      (events?.length ?? 0) > 1 ? (true as const) : undefined,
  };
}

function fullObservations(evidence: Evidence, trace: VideTrace) {
  const observations = new Map<number, Observation>(
    evidence.observations.map((signal) => [signal.signal, signal]),
  );
  if (evidence.wholeRoot)
    observations.set(evidence.wholeRoot.signal, evidence.wholeRoot);
  for (const { signal } of evidence.packedWaveformCoverage ?? []) {
    const observation = observations.get(signal);
    if (observation) observations.set(signal, {
      ...observation,
      packedFragments: evidence.packedFragments?.get(signal),
    });
  }
  // These source literals are stable operands, independent of the dump window.
  for (const signal of trace.signals ?? []) {
    const { id } = signal;
    const observation = observations.get(id);
    const declared = signal.packedRange;
    if (
      observation &&
      !observation.real &&
      declared?.length === 2 &&
      declared.every(Number.isSafeInteger)
    ) {
      const [left, right] = declared;
      const range = observation.range;
      if (
        Math.abs(left - right) + 1 !==
          (observation.projected && range
            ? Math.abs(range[0] - range[1]) + 1
            : observation.width) ||
        (range && (range[0] !== left || range[1] !== right))
      )
        observations.set(id, { ...observation, partialRange: declared });
    }
    const constant =
      signal.enumValue ??
      signal.packageParameterValue ??
      signal.instanceParameterValue ??
      signal.parameterValue;
    if (!constant || observations.has(id)) continue;
    const { bits, signed } = constant;
    const initial = { tick: evidence.historyStart, value: bits };
    observations.set(id, {
      signal: id,
      value: bits,
      width: bits.length,
      signed,
      initial,
      history: [],
      historyTruncated: false,
      projected: false,
      status: "observed",
      cursorSamples: { initial, events: [], truncated: false },
    } as Observation);
  }
  return observations;
}

function traceSignalMap(trace: VideTrace): SignalMap {
  return new Map((trace.signals ?? []).map(signal => [signal.id, signal]));
}

export function traceAssignmentCandidates(
  trace: VideTrace,
  evidence: Evidence,
) {
  const observations = fullObservations(evidence, trace);
  const root = evidence.observations.find(
    ({ signal }) => signal === trace.root,
  );
  return candidatesAt(
    directDrivers(trace),
    observations,
    traceSignalMap(trace),
    evidence.scale,
    root
      ? changesAtOrBefore(
          recordedChanges(root, evidence.historyStart === "0"),
          BigInt(evidence.tick),
        )
      : [],
    root && {
      ...root,
      partialRange: observations.get(trace.root)?.partialRange,
    },
    trace.signals?.find(({ id }) => id === trace.root)?.selectedElement,
  );
}

function directDrivers(trace: VideTrace) {
  return trace.assignments.flatMap((assignment, id) =>
    assignment.targets.includes(trace.root) ? [{ id, assignment }] : [],
  );
}

// A state register can select the branch that updates itself. Evaluate
// that branch with the previous state and only stable external inputs.
// Keep this comparison separate from evidence of which process ran.
function feedbackBeforeChange(
  assignment: VideTrace["assignments"][number],
  root: Observation,
  change: Observation["history"][number],
  read: (id: number) => TraceOperand | undefined,
) {
  if (
    assignment.kind !== "nonblocking" ||
    !assignment.triggerResolved ||
    assignment.hasUnresolvedOperands ||
    assignment.unresolvedControlOnly ||
    assignment.delayedNonblockingValue ||
    assignment.waitEntries?.length ||
    assignment.targets.length !== 1 ||
    assignment.targetRange || assignment.targetIndex || assignment.targetElementIndex ||
    root.projected || root.partialRange || root.real ||
    root.historyTruncated || root.historyLimitedToTransition ||
    !assignment.guards?.length ||
    !assignment.inputs.some(input => input.kind === "control" && input.signal === root.signal)
  ) return;
  const previous = observedBits(previousValue(root, change.tick), root);
  const observed = observedBits(change.value, root);
  if (!previous || !observed || previous === observed) return;
  const prior = { ...read(root.signal), width: root.width, bits: previous };
  const before = (id: number) => id === root.signal ? prior : read(id);
  const matches = assignment.guards.map(guard => {
    const value = guard.expression && evaluateGuard(guard.expression, before);
    if (value == null || value === "x") return;
    return (value === 1) === guard.takenWhenTrue;
  });
  if (!matches.includes(false) && matches.includes(undefined)) return;
  const value = compareAssignmentValue(assignment, root, change, before);
  return {
    tick: change.tick,
    previous,
    guardMatched: !matches.includes(false),
    observed,
    expected: value?.expected,
    rhsMatched: value?.match,
  };
}

function candidatesAt(
  drivers: readonly IndexedAssignment[],
  observations: ReadonlyMap<number, Observation>,
  signals: SignalMap,
  scale: string,
  changes: readonly RecordedChange[],
  root?: Observation,
  selectedElement?: number,
) {
  const change = changes.at(-1);
  if (!root || !change)
    return { status: "noObservedChange" as const, candidates: [] };
  const multipleChangesAtTick = changes.length > 1;
  const point = {
    tick: change.tick, value: change.value,
    ...(change.unorderedMembers && { unorderedMembers: true as const }),
  };
  return {
    status: change.initialSample
      ? ("initialSample" as const)
      : ("observedChange" as const),
    change: point,
    multipleChangesAtTick,
    changesAtTick: multipleChangesAtTick
      ? changes.map(({ tick, value, orderAtTick }) => ({
          tick,
          value,
          orderAtTick,
        }))
      : undefined,
    candidates: evaluateCandidates(
      drivers,
      observations,
      signals,
      root,
      point,
      change.initialSample || change.unorderedMembers ? undefined : scale,
      multipleChangesAtTick || !!change.unorderedMembers,
      selectedElement,
    ),
  };
}

function evaluateCandidates(
  drivers: readonly IndexedAssignment[],
  observations: ReadonlyMap<number, Observation>,
  signals: SignalMap,
  root: Observation,
  change: Observation["history"][number],
  scale: string | undefined,
  multipleChangesAtTick = false,
  selectedElement?: number,
) {
  const read = (id: number) => stableOperand(observations.get(id), change.tick);
  const bit = root.bit;
  const declared = signals.get(root.signal)?.packedRange;
  const fragment = root.range && declared && !root.projected &&
    Math.min(...root.range) >= Math.min(...declared) &&
    Math.max(...root.range) <= Math.max(...declared) &&
    root.width < Math.abs(declared[0] - declared[1]) + 1;
  const selection = bit === undefined ? (fragment ? root.range : undefined) : [bit, bit];
  const selected = selection ? drivers.filter(({ assignment }) => {
    const range = assignment.targetRange;
    return !range || (Math.min(...range) <= Math.max(...selection) &&
      Math.max(...range) >= Math.min(...selection));
  }) : drivers;
  return selected.map(({ assignment: original, id }) => {
    const elementExpression = original.targetElementIndex;
    const element =
      selectedElement === undefined || !elementExpression
        ? undefined
        : evaluateTraceValue(elementExpression, undefined, read);
    const elementIndex = element && traceInteger(element.bits, element.signed);
    const targetElement =
      selectedElement === undefined || !elementExpression
        ? undefined
        : elementIndex === undefined
          ? { status: "unresolved" as const }
          : {
              status:
                elementIndex === BigInt(selectedElement)
                  ? ("selected" as const)
                  : ("differentElement" as const),
              index: elementIndex.toString(),
            };
    const assignment =
      targetElement?.status === "selected" && original.elementValue
        ? { ...original, value: original.elementValue }
        : original;
    const targetIndex = resolveTargetIndex(
      assignment.targetIndex,
      root,
      read,
      assignment.targetIndexedPart,
      !multipleChangesAtTick ? { assignment, change } : undefined,
    );
    const indexStatus = targetIndex?.status;
    const index =
      indexStatus === "selected" ? Number(targetIndex.index) : undefined;
    const targetRange: [number, number] | undefined =
      targetIndex?.status === "selected" && targetIndex.targetRange
        ? targetIndex.targetRange
        : index === undefined
          ? assignment.targetRange
          : [index, index];
    const indexExcluded =
      indexStatus === "outOfRange" ||
      indexStatus === "differentBit" ||
      targetElement?.status === "differentElement";
    const value =
      multipleChangesAtTick ||
      (assignment.kind === "primitive" && assignment.primitive?.delayed) ||
      (indexStatus && indexStatus !== "selected") ||
      (targetElement && targetElement.status !== "selected")
        ? undefined
        : compareAssignmentValue(assignment, root, change, read, targetRange, [
            ...(targetIndex?.status === "selected" ? targetIndex.inputs : []),
            ...(element?.inputs ?? []),
          ], targetIndex?.status === "selected" ? targetIndex.rhsTrim : undefined);
    if (assignment.kind === "continuous" || assignment.kind === "port" ||
        assignment.kind === "primitive")
      return {
        assignment: id,
        status: indexExcluded
          ? ("contradictedByObservations" as const)
          : ("possible" as const),
        location: assignment.location,
        targetIndex,
        targetElement,
        value,
        rhsSamples: undefined,
        initializationOutsideStart: undefined,
        triggers: [],
        guards: [],
      };
    if (
      assignment.kind === "force" ||
      assignment.kind === "release" ||
      assignment.kind === "proceduralAssign" ||
      assignment.kind === "deassign" ||
      assignment.kind === "subroutineCall"
    )
      return {
        assignment: id,
        status: "possible" as const,
        location: assignment.location,
        targetIndex,
        targetElement,
        rhsSamples: undefined,
        initializationOutsideStart: undefined,
        triggers: [],
        guards: [],
      };
    const triggerEvidence = assignment.inputs
      .filter(({ kind }) => kind === "trigger")
      .map((input) =>
        observeTrigger(input, observations.get(input.signal), change.tick, id => stableOperand(observations.get(id), change.tick)),
      );
    const loop = bit !== undefined && assignment.targetIndex && assignment.guards?.length
      ? selectedLoopLane(assignment, signals, observations, bit,
          root.partialRange ?? root.range ?? signals.get(root.signal)?.packedRange)
      : undefined;
    const guards = (assignment.guards ?? []).map((guard) => {
      let counterRead = false;
      const fixed = guard.expression && loop && evaluateGuard(guard.expression, id => {
        if (id === loop.signal) counterRead = true;
        return loop.read(id);
      });
      const iteration = counterRead && (fixed === 0 || fixed === 1) ? loop?.candidate : undefined;
      const value = iteration ? fixed : guard.expression && evaluateGuard(guard.expression, read);
      return {
        location: guard.location,
        iteration,
        expected: guard.takenWhenTrue,
        value: value ?? null,
        match: value == null ? null : (value === 1) === guard.takenWhenTrue,
      };
    });
    const hasTrigger = triggerEvidence.some(
      (trigger) => trigger.match === true,
    );
    const triggerOrderAmbiguous = triggerEvidence.some(
      ({ match, multipleSamplesAtTick }) =>
        match === true && multipleSamplesAtTick,
    );
    const guardsMatch = guards.every((guard) => guard.match === true);
    const initialSchedule = initialScheduleAt(assignment.initialOffsetFs, scale, change.tick);
    const initializationOutsideStart =
      assignment.kind === "initialization" &&
      assignment.initializationAtStart &&
      BigInt(change.tick) !== 0n;
    const contradicted =
      indexExcluded ||
      guards.some(guard => guard.iteration && guard.match === false) ||
      initializationOutsideStart ||
      initialSchedule?.match === false ||
      (!assignment.hasUnresolvedOperands &&
        (guards.some((guard) => guard.match === false) ||
          (triggerEvidence.length > 0 &&
            triggerEvidence.every((trigger) => trigger.match === false))));
    const status = contradicted
      ? "contradictedByObservations"
      : !multipleChangesAtTick &&
          !triggerOrderAmbiguous &&
          indexStatus !== "unresolved" &&
          targetElement?.status !== "unresolved" &&
          (hasTrigger || (initialSchedule?.match && value?.match)) &&
          guardsMatch &&
          !assignment.hasUnresolvedOperands &&
          value?.match !== false
        ? "consistentWithObservations"
        : "possible";
    const rhsSamples =
      !value &&
      status === "consistentWithObservations" &&
      assignment.kind === "nonblocking" &&
      assignment.value &&
      assignment.targets.length === 1 &&
      !assignment.targetIndex
        ? compareSampleCombinations(
            assignment,
            observations,
            change.tick,
            (read) => compareAssignmentValue(assignment, root, change, read),
          )?.samples
        : undefined;
    return {
      assignment: id,
      status,
      location: assignment.location,
      targetIndex,
      targetElement,
      value,
      beforeChange: hasTrigger && !triggerOrderAmbiguous && !multipleChangesAtTick
        ? feedbackBeforeChange(assignment, root, change, read)
        : undefined,
      initializationOutsideStart: initializationOutsideStart || undefined,
      initialSchedule,
      rhsSamples,
      triggers: triggerEvidence,
      guards,
    };
  });
}

export function traceCursorWriters(trace: VideTrace, evidence: Evidence) {
  const root = evidence.observations.find(
    ({ signal }) => signal === trace.root,
  );
  const samples = root?.cursorSamples;
  if (
    !root ||
    samples?.truncated !== false ||
    root.value === undefined ||
    samples.initial?.value !== root.value
  )
    return undefined;
  if (samples.events.some(({ value }) => value !== root.value))
    return undefined;
  const observations = new Map(
    [...fullObservations(evidence, trace).values()].map((item) => [
      item.signal,
      {
        ...item,
        initial: item.cursorSamples?.initial,
        history: item.cursorSamples?.events ?? [],
        historyTruncated: item.cursorSamples?.truncated ?? true,
      },
    ]),
  );
  const candidates = evaluateCandidates(
    directDrivers(trace),
    observations,
    traceSignalMap(trace),
    { ...root, partialRange: observations.get(trace.root)?.partialRange },
    {
      tick: evidence.tick,
      value: root.value,
    },
    evidence.scale,
    false,
    trace.signals?.find(({ id }) => id === trace.root)?.selectedElement,
  );
  const candidateStatus =
    !candidates.length ||
    trace.frontier.some(({ signal }) => signal === trace.root)
      ? "incomplete"
      : candidates.every(
            ({ status }) => status === "contradictedByObservations",
          )
        ? "writersExcluded"
        : candidates.some(
              candidate => candidate.status !== "contradictedByObservations" &&
                (candidate.value?.match || sampledRhsMatches(trace, root, candidate)),
            )
          ? "sameValueWritePossible"
          : "inconclusive";
  return {
    tick: evidence.tick,
    value: root.value,
    candidateStatus,
    candidates,
  };
}

function sampledRhsMatches(
  trace: VideTrace,
  root: Observation,
  candidate: ReturnType<typeof evaluateCandidates>[number],
) {
  const assignment = trace.assignments[candidate.assignment];
  if (candidate.value || assignment?.kind !== "nonblocking" || assignment.targetRange ||
      assignment.targetIndex || assignment.targetField || assignment.targetElementIndex)
    return false;
  if (hasPackedSelection(assignment.value, true))
    return candidate.rhsSamples?.some(({ values }) => values.some(({ match }) => match)) ?? false;
  if (!root.projected || root.bit === undefined || assignment.value?.op !== "signal") return false;
  return candidate.rhsSamples?.length === 1 &&
    candidate.rhsSamples[0].signal === assignment.value.args &&
    candidate.rhsSamples[0].values.some(({ match }) => match);
}

export type TemporalLimits = {
  nodes?: number;
  edges?: number;
  gaps?: number;
  changeOrder?: number;
  observationSource?: "waveform" | "recording";
  clockSample?: readonly { clock: string; edge: "rising" | "falling" | "either" }[];
};

export function matchesObservedClockTrigger(
  signals: VideTrace["signals"],
  triggers: ReturnType<typeof observeTrigger>[],
  clocks: NonNullable<TemporalLimits["clockSample"]>,
) {
  return triggers.some(({ signal, edge, match, multipleSamplesAtTick }) => {
    if (!match || multipleSamplesAtTick) return false;
    const declaration = signals.find(({ id }) => id === signal);
    if (!declaration) return false;
    const scope = traceSignalScope(declaration);
    const path = scope ? scope + "." + declaration.name : declaration.name;
    return clocks.some(trigger => trigger.clock === path && trigger.edge === edge);
  });
}

export function buildTemporalTrace(
  trace: VideTrace,
  evidence: Evidence & {
    operation?: AbortSignal;
    verilator?: boolean;
    bindingIssues?: ReadonlyMap<number, TraceBindingIssue>;
    externalPliCallbacks?: boolean;
    recordedValueCallbacks?: RecordedValueCallbacks;
    recordedProcessEntries?: (ordinal: number) => { tick: string; entry: number; previousEntry?: number } | undefined;
  },
  recordedWriters?: ReadonlyMap<
    string,
    RecordedWriter | RecordedWordAttribution
  >,
  expandReachable = false,
  operandHistory?: RecordedOperandHistory,
  limits?: TemporalLimits,
  words: readonly ObservedTraceWord[] = [],
  fields: readonly RecordedTraceField[] = [],
  cursorWrite?: RecordedCursorWrite,
  modportComponents?: ReadonlyMap<string, RecordedModportComponent>,
) {
  const observations = fullObservations(evidence, trace);
  const incompletePackedSignals = new Map(evidence.packedWaveformCoverage?.map(row => [row.signal, row]));
  const signalNames = traceSignalMap(trace);
  const parameters = new Map(
    (trace.signals ?? []).flatMap(({ id, parameterValue }) =>
      parameterValue ? [[id, parameterValue] as const] : [],
    ),
  );
  const rootView = evidence.observations.find(
    ({ signal }) => signal === trace.root,
  );
  const span = (id: number) => {
    const item = observations.get(id);
    if (!item || item.projected || item.real) return undefined;
    if (item.partialRange) return item.partialRange;
    if (
      item.range &&
      Math.abs(item.range[0] - item.range[1]) + 1 === item.width
    )
      return item.range;
    return item.width === 1 ? ([0, 0] as const) : undefined;
  };
  const dependencies = packedDependencies(
    span,
    (id) => observations.get(id)?.signed,
  );
  const selectionKey = (signal: number, bit?: number) =>
    signal + ":" + (bit ?? "*");
  const views = new Map<string, Observation>();
  function view(signal: number, bit?: number): Observation | undefined {
    if (signal === trace.root && rootView?.bit === bit && rootView?.projected)
      return rootView;
    const fragments = evidence.packedFragments?.get(signal);
    const whole: Observation | undefined = bit === undefined || !fragments
      ? observations.get(signal)
      : fragments.find(({ range }) => range && bit >= range[1] && bit <= range[0]);
    if (!whole || bit === undefined || whole.projected) return whole;
    const key = selectionKey(signal, bit);
    const existing = views.get(key);
    if (existing) return existing;
    const project = (bits?: string) => {
      const normalized = observedBits(bits, whole);
      return (
        normalized &&
        sliceTraceBits(
          normalized,
          whole.range ?? (whole.partialRange ? undefined : span(signal)),
          bit,
          bit,
        )
      );
    };
    const sample = ({ tick, value }: Observation["history"][number]) => ({
      tick,
      value: project(value),
    });
    const result = {
      ...whole,
      bit,
      projected: true,
      width: 1,
      value: project(whole.value),
      initial: whole.initial && sample(whole.initial),
      history: whole.history.map(sample),
    };
    views.set(key, result);
    return result;
  }
  const byTarget = new Map<number, IndexedAssignment[]>();
  trace.assignments.forEach((assignment, id) => {
    const entry = { id, assignment };
    for (const target of new Set(assignment.targets)) {
      const entries = byTarget.get(target) ?? [];
      entries.push(entry);
      byTarget.set(target, entries);
    }
  });
  const incompleteDrivers = new Set(
    (trace.frontier ?? []).map(({ signal }) => signal),
  );
  const independentGates = new Set<number>();
  for (const [signal, drivers] of byTarget) {
    if (drivers.length > 1 && drivers[0].assignment.kind === "primitive" &&
        gateDriversByBit(drivers.map(({ assignment }) => assignment)))
      independentGates.add(signal);
  }
  const staticStops = new Map<number, VideTrace["frontier"]>();
  for (const stop of trace.frontier ?? []) {
    if (!isStaticBudgetStop(stop.reason) || stop.continuation === null)
      continue;
    const stops = staticStops.get(stop.signal) ?? [];
    stops.push(stop);
    staticStops.set(stop.signal, stops);
  }
  const wordsByAddress = new Map(
    words.map((word) => [word.array + ":" + word.index, word]),
  );
  const fieldsByName = new Map(
    fields.map((field) => [field.signal + ":" + field.field, field]),
  );
  const recordedFieldIds = new Set(fields.map(({ id }) => id));
  for (const word of words) {
    byTarget.set(word.id, byTarget.get(word.array) ?? []);
  }
  if (fields.length) {
    const fieldsByBase = new Map<number, RecordedTraceField[]>();
    for (const field of fields) {
      const group = fieldsByBase.get(field.signal) ?? [];
      group.push(field);
      fieldsByBase.set(field.signal, group);
    }
    const elaborated = new Set(fields.flatMap(({ portAssignments }) => portAssignments ?? []));
    for (const { id, target, source } of packedStructPorts(trace, elaborated)) {
      for (const field of fieldsByBase.get(target) ?? []) {
        const upstream = fieldsByName.get(source + ":" + field.field);
        if (
          !upstream ||
          observations.get(upstream.id)?.width !==
            observations.get(field.id)?.width
        )
          continue;
        const port = trace.assignments[id];
        const entries = byTarget.get(field.id) ?? [];
        entries.push({
          id,
          assignment: {
            ...port,
            targets: [field.id],
            inputs: [{ ...port.inputs[0], signal: upstream.id }],
          },
        });
        byTarget.set(field.id, entries);
      }
    }
    trace.assignments.forEach((assignment, id) => {
      const selected = assignment.targetField;
      if (selected) {
        const target = fieldsByName.get(selected.signal + ":" + selected.field);
        if (target) {
          const entries = byTarget.get(target.id) ?? [];
          entries.push({
            id,
            assignment: {
              ...assignment,
              targets: [target.id],
              targetRange: undefined,
              value: assignment.fieldValue,
            },
          });
          byTarget.set(target.id, entries);
        }
        return;
      }
      const field = assignment.port?.toField;
      if (
        !field ||
        assignment.targets.length !== 1 ||
        assignment.inputs.length !== 1 ||
        assignment.port?.conversion
      )
        return;
      const target = fieldsByName.get(assignment.targets[0] + ":" + field);
      if (!target) return;
      const entries = byTarget.get(target.id) ?? [];
      entries.push({ id, assignment: { ...assignment, targets: [target.id] } });
      byTarget.set(target.id, entries);
    });
  }
  const nodes: {
    signal: number;
    bit?: number;
    compatibleModportComponent?: Omit<RecordedModportComponent, "assignment">;
    nativeStatementWrite?: NativeStatementWrite;
    tick: string;
    value?: string;
    sampleOnly?: true;
    initialSample?: true;
    unorderedMembers?: true;
    initializationAssignments?: number[];
    unchangedTargets?: number[];
    orderAtTick?: number;
    beforeTick?: true;
    elaboratedParameter?: true;
    loopIndex?: LoopIndexCandidate;
    memorySources?: MemoryWordSource[];
    enumConstant?: true;
    packageParameter?: true;
    recordedWriter?: RecordedWriter;
    recordedTriggerCallbacks?: { signal: number; edge: TemporalInput["edge"]; ordinal: number }[];
    recordedTriggerQualifications?: { signal: number; waveformSequence: number; enabled: boolean }[];
    recordedProcessEntry?: number;
    recordedProcessEntryTick?: string;
    recordedWaitResumes?: { signal: number; tick: string; callbackOrdinal?: number }[];
    recordedWordWriters?: RecordedWordWriter[];
    recordedWordUnresolved?: [number, number][];
    operandEvaluationOrdinal?: number;
    branchEntrySample?: true;
    waitResumeSample?: true;
    executionOnly?: true;
    sameValueWrite?: true;
    inferredClockSample?: true;
    packedSampleSequence?: { clock: number; destination?: number };
    sequencedPackedWriter?: { assignment: number; signal: number; edge: "rising" | "falling"; clock: number; destination: number };
    recordedRhsCombinations?: { signal: number; bits: string }[][];
    valueChangeOrdinal?: number;
    initialCallbackOrdinal?: number;
    restoredFromCallbacks?: true;
    restoredFromCommits?: true;
    recordedWordChanges?: { ordinal: number; value: string }[];
    recordedTaskTransfer?: RecordedTaskTransfer;
  }[] = [];
  const edges: (TemporalEdgeEvidence & {
    source: number;
    target: number;
    assignment: number;
    alsoAssignments?: number[];
  })[] = [];
  const wordReads: {
    signal: number;
    index: string;
    tick: string;
    target: number;
    assignment: number;
    timing?: "sameTickUnordered";
    match?: boolean;
  }[] = [];
  const seenWordReads = new Set<string>();
  const byEvent = new Map<string, number>();
  const frontier = new Set<number>();
  const missing = new Map<
    string,
    { signal: number; bit?: number; reason: MissingReason }
  >();
  const maxNodes = limits?.nodes ?? (expandReachable ? 1024 : 256);
  const maxEdges = limits?.edges ?? (expandReachable ? 4096 : 1024);
  const maxGaps = limits?.gaps ?? maxEdges;
  const gaps = new Map<string, TemporalGap>();
  const retainedContinuations = new Set<string>();
  const replaceableGaps = new Set<string>();
  const anchoredBits = new Map<number, Set<number | undefined>>();
  let gapsTruncated = false;
  const driverHints = new Map<string, TemporalGap["staticDrivers"]>();
  const driverInputs = createDriverHints(trace, signalNames, span, (signal, bit, tick) => {
    const row = view(signal, bit);
    if (!row || row.bit !== bit || row.real) return;
    const { waveformSignal } = row;
    if (row.status !== "observed" || row.historyTruncated || row.historyLimitedToTransition)
      return { waveformSignal };
    const priorValue = previousValue(row, tick);
    const endValue = previousValue(row, String(BigInt(tick) + 1n));
    if (!endValue || !/^[01xz]$/i.test(endValue)) return { waveformSignal };
    return {
      waveformSignal, endValue,
      ...(priorValue && /^[01xz]$/i.test(priorValue) && { priorValue }),
    };
  });
  function staticDrivers(selection: string, signal: number, bit?: number) {
    if (driverHints.has(selection)) return driverHints.get(selection);
    const drivers = byTarget.get(signal);
    if (!drivers) return;
    // Bound the per-gap preview on wide buses. The static graph keeps
    // the remaining sites and its own traversal frontier.
    const assignments: number[] = [];
    let total = 0;
    for (const { id, assignment } of drivers) {
      const range = assignment.targetRange;
      if (bit !== undefined && range && (bit < Math.min(...range) || bit > Math.max(...range)))
        continue;
      if (assignments.length < 32) assignments.push(id);
      total++;
    }
    const hints = total ? {
      assignments,
      total,
      ...(incompleteDrivers.has(signal) && { partial: true as const }),
    } : undefined;
    driverHints.set(selection, hints);
    return hints;
  }
  const recordGap = (gap: TemporalGap) => {
    const selection = selectionKey(gap.signal, gap.bit);
    if (gap.reason === "nodeBudget" || gap.reason === "edgeBudget") {
      frontier.add(gap.signal);
    } else if (
      gap.reason !== "staticBudget" &&
      gap.reason !== "selectedContinuation"
    ) {
      missing.set(selection + "/" + gap.reason, {
        signal: gap.signal,
        ...(gap.bit === undefined ? {} : { bit: gap.bit }),
        reason: gap.reason,
      });
    }
    const key = [
      selection,
      gap.tick,
      gap.value,
      gap.reason,
      gap.use?.target,
      gap.use?.assignment,
      gap.use?.kind,
      gap.use?.edge,
      gap.use?.evidence && JSON.stringify(gap.use.evidence),
      gap.sampleOnly,
      gap.initialSample,
      gap.orderAtTick,
      gap.historyCutoff,
      gap.anchor,
    ].join("/");
    if (gaps.has(key)) return;
    const continuation =
      !gap.sampleOnly &&
      (gap.historyCutoff !== undefined ||
        gap.reason === "nodeBudget" ||
        gap.reason === "edgeBudget" ||
        gap.reason === "staticBudget")
        ? JSON.stringify([
            selection,
            gap.historyCutoff ?? gap.tick,
            gap.orderAtTick,
            gap.initialSample,
            gap.historyCutoff !== undefined,
          ])
        : undefined;
    // Keep an entry for each reachable transition before repeated uses and diagnostics.
    const retainContinuation =
      continuation !== undefined && !retainedContinuations.has(continuation);
    if (gaps.size >= maxGaps) {
      gapsTruncated = true;
      const replace = retainContinuation
        ? replaceableGaps.values().next().value
        : undefined;
      if (replace === undefined) return;
      replaceableGaps.delete(replace);
      gaps.delete(replace);
    }
    if (gap.reason === "unmapped" || gap.reason === "waveformBitsUnavailable") {
      const declaration = signalNames.get(gap.signal)?.declaration;
      if (declaration) gap.declaration = declaration;
      const drivers = staticDrivers(selection, gap.signal, gap.bit);
      if (drivers) {
        gap.staticDrivers = drivers;
        Object.assign(gap, driverInputs(gap, drivers.assignments));
      }
    }
    gaps.set(key, gap);
    if (retainContinuation) retainedContinuations.add(continuation);
    else replaceableGaps.add(key);
  };
  const recordMissing = (
    signal: number,
    bit: number | undefined,
    tick: string,
    observation?: Observation,
    use?: TemporalGap["use"],
  ) => {
    const subject = signalNames.get(signal);
    const unavailable = subject?.enumValueUnavailable
      ? "enumValueUnavailable"
      : subject?.packageParameterValueUnavailable
        ? "packageParameterValueUnavailable"
        : subject?.instanceParameter
          ? "instanceParameterValueUnavailable"
          : undefined;
    if (!observation && unavailable) {
      recordGap({
        signal,
        bit,
        tick,
        use,
        reason: unavailable,
        declaration: subject.declaration ?? undefined,
      });
      return;
    }
    recordGap({
      signal,
      bit,
      tick,
      use,
      reason: !observation
        ? "unmapped"
        : observation.historyTruncated
          ? "truncated"
          : "noChangeInWindow",
      ...(!observation && evidence.bindingIssues?.has(signal)
        ? { bindingIssue: evidence.bindingIssues.get(signal) }
        : {}),
    });
  };
  const missingEvidence = () => [...missing.values()];
  const hasUnanchoredStaticStop = (stop: VideTrace["frontier"][number]) => {
    if (!isStaticBudgetStop(stop.reason) || stop.continuation === null)
      return true;
    const anchored = anchoredBits.get(stop.signal);
    if (!anchored) return true;
    if (anchored.has(undefined)) return false;
    const rootBit =
      stop.signal === trace.root ? trace.bitSelection?.bit : undefined;
    const bits = stop.bits?.length
      ? stop.bits
      : rootBit === undefined
        ? []
        : [rootBit];
    return !bits.length || !bits.every((bit) => anchored.has(bit));
  };
  const graph = (rootNodes: number[] = []) => {
    const reasons = [
      ...(frontier.size ? ["traversalBudget"] : []),
      ...(anchoredBits.size ? ["staticTraversalBudget"] : []),
      ...(missing.size ? ["missingObservations"] : []),
      ...(nodes.some(
        ({ recordedWordUnresolved }) => recordedWordUnresolved?.length,
      )
        ? ["arrayWordWriterUnresolved"]
        : []),
      ...(gapsTruncated ? ["gapBudget"] : []),
      ...(evidence.automaticSearchLimited ? ["historySearchLimit"] : []),
      ...(trace.frontier?.some(hasUnanchoredStaticStop) ||
      trace.assignments.some(
        ({ hasUnresolvedOperands }) => hasUnresolvedOperands,
      )
        ? ["staticFrontier"]
        : []),
      ...(trace.simulationProject?.limitations.length ||
      trace.compilation?.complete === false
        ? ["compilationInputs"]
        : []),
      ...(evidence.externalPliCallbacks ||
      trace.simulationProject?.vcsPli?.length
        ? ["externalPliCallbacks"]
        : []),
    ];
    return {
      schemaVersion: 1 as const,
      nodes,
      edges,
      feedbackEdges: temporalFeedback(nodes.length, edges),
      rootNodes: rootNodes.length > 1 ? rootNodes : undefined,
      frontier: [...frontier],
      missing: [...new Set(missingEvidence().map(({ signal }) => signal))],
      missingEvidence: missingEvidence(),
      gaps: [...gaps.values()],
      wordReads: wordReads.length ? wordReads : undefined,
      wordSignals: words.length ? words : undefined,
      recordedFieldSignals: fields.length ? fields : undefined,
      gapsTruncated: gapsTruncated || undefined,
      coverage: {
        status: reasons.length
          ? ("partial" as const)
          : ("resolvedWithinWindow" as const),
        reasons,
      },
    };
  };
  const seenEdges = new Map<string, (typeof edges)[number]>();
  const changeHistories = new Map<string, ReturnType<typeof recordedChanges>>();
  const observed = (
    signal: number,
    bit: number | undefined,
    cutoff: bigint,
  ) => {
    const key = selectionKey(signal, bit);
    let history = changeHistories.get(key);
    if (!history) {
      const observation = view(signal, bit);
      history = observation
        ? recordedChanges(observation, evidence.historyStart === "0")
        : [];
      changeHistories.set(key, history);
    }
    return changesAtOrBefore(history, cutoff);
  };

  // A simulator can notify both names of a port in either order. Match
  // both sides of the transition and keep callback order as separate evidence.
  function matchingPortTransition(source: Observation, target: Observation, tick: string) {
    if (source.signal === target.signal || source.width !== target.width ||
        incompleteDrivers.has(target.signal) || byTarget.get(target.signal)?.length !== 1) return false;
    for (const point of [source, target]) {
      if (point.status !== "observed" || point.projected || point.partialRange || point.real ||
          point.historyTruncated || point.historyLimitedToTransition || incompletePackedSignals.has(point.signal))
        return false;
    }
    const at = BigInt(tick);
    const inputs = observed(source.signal, undefined, at);
    const outputs = observed(target.signal, undefined, at);
    if (inputs.length !== 1 || outputs.length !== 1 || inputs[0].tick !== tick || outputs[0].tick !== tick)
      return false;
    const prior = observedBits(outputs[0].prior, target);
    const next = observedBits(outputs[0].value, target);
    return !!prior && !!next && prior !== next && /^[01]+$/.test(prior) && /^[01]+$/.test(next) &&
      observedBits(inputs[0].prior, source) === prior && observedBits(inputs[0].value, source) === next;
  }

  // A fixed slice can be excluded from this transition even when its RHS
  // cannot be evaluated (e.g. a bidirectional switch). Compare adjacent
  // observations, since another slice may change again in the same tick.
  function unchangedTargets(
    event: (typeof nodes)[number],
    driven: Observation | undefined,
    changes: readonly RecordedChange[],
    drivers: IndexedAssignment[] | undefined,
  ) {
    if (!driven?.range || driven.projected || driven.partialRange || driven.real ||
        event.initialSample || event.executionOnly || event.inferredClockSample ||
        !drivers?.some(({ assignment }) => assignment.targetRange)) return;
    const change = changes[(event.orderAtTick ?? 1) - 1];
    if (!change || change.tick !== event.tick || change.value !== event.value) return;
    const before = observedBits(change.prior, driven);
    const after = observedBits(change.value, driven);
    if (!before || !after) return;
    const held = new Set<number>();
    for (const { id, assignment } of drivers) {
      const range = assignment.targetRange;
      if (!range || assignment.targets.length !== 1 || assignment.targetIndex ||
          assignment.targetElementIndex || assignment.targetCoordinates?.length ||
          event.recordedWriter?.assignment === id ||
          event.recordedWordWriters?.some(writer => writer.assignment === id)) continue;
      const previous = sliceTraceBits(before, driven.range, ...range);
      if (previous !== undefined && previous === sliceTraceBits(after, driven.range, ...range))
        held.add(id);
    }
    return held.size ? held : undefined;
  }

  function callbacksAt(signal: number, bit: number | undefined, tick: string, initialSample = false) {
    const callbacks = evidence.recordedValueCallbacks?.(signal, tick);
    const whole = observations.get(signal);
    if (
      !callbacks ||
      !whole ||
      whole.projected ||
      whole.partialRange ||
      whole.historyTruncated ||
      whole.historyLimitedToTransition ||
      whole.real
    )
      return;
    const time = BigInt(tick);
    const changes = observed(signal, undefined, time).filter(
      (change) => change.tick === tick,
    );
    if (
      changes.length !== callbacks.length ||
      changes.some((change, index) => {
        const bits = observedBits(change.value, whole);
        const { ordinal, value } = callbacks[index];
        return (
          (change.initialSample && !initialSample) || change.unorderedMembers ||
          bits === undefined ||
          bits !== normalizeBits(value, whole.width) ||
          (index > 0 && ordinal <= callbacks[index - 1].ordinal)
        );
      })
    )
      return;
    if (bit === undefined) return callbacks;
    const range = span(signal);
    const initial = observedBits(previousValue(whole, tick), whole);
    let prior = initial && sliceTraceBits(initial, range, bit, bit);
    if (prior === undefined) return;
    return callbacks.flatMap(({ ordinal, value }) => {
      const bits = sliceTraceBits(
        normalizeBits(value, whole.width)!,
        range,
        bit,
        bit,
      );
      const changed = bits !== undefined && bits !== prior;
      prior = bits;
      return changed ? [{ ordinal, value: bits }] : [];
    });
  }
  function triggerCallbacks(assignment: VideTrace["assignments"][number], evaluation: NonNullable<RecordedWriter["evaluation"]>) {
    const triggers = assignment.inputs.filter(input => input.kind === "trigger");
    const activation = evidence.recordedProcessEntries?.(evaluation.ordinal);
    if (!triggers.length || (triggers.length < 2 && !activation) || assignment.triggerResolved === false) return;
    const tick = activation?.tick ?? evaluation.tick;
    const waitLocations = [...(assignment.waitEntries ?? []), ...(assignment.standaloneWaitEntries ?? [])];
    if (waitLocations.length) {
      if (!activation || !waitLocations.every(({ range }) => {
        const suffix = (range.start.line + 1) + "_" + (range.start.character + 1) + "_";
        return Object.entries(evaluation.guardEntryTicks ?? {}).some(([key, resumeTick]) =>
          (key.startsWith("p" + suffix) || key.startsWith("w" + suffix)) &&
          BigInt(resumeTick) >= BigInt(tick) && BigInt(resumeTick) <= BigInt(evaluation.tick) &&
          (evaluation.guardEntryNextOrdinals?.[key] ?? -1) > activation.entry &&
          evaluation.guardEntryNextOrdinals![key] <= evaluation.ordinal);
      })) return;
    } else if (tick !== evaluation.tick ||
        Object.values(evaluation.guardEntryTicks ?? {}).some(entryTick => entryTick !== evaluation.tick)) return;
    const matches = [];
    const qualifications = [];
    for (const { signal, edge, triggerQualifier } of triggers) {
      const observation = observations.get(signal);
      if (observation?.width !== 1 || (edge !== "rising" && edge !== "falling" && edge !== "either")) return;
      const callbacks = callbacksAt(signal, undefined, tick);
      let prior = observedBits(previousValue(observation, tick), observation);
      if (!callbacks || prior === undefined) return;
      for (const [index, { value, ordinal }] of callbacks.entries()) {
        if (ordinal >= (activation?.entry ?? evaluation.ordinal)) break;
        const match = matchesEdge(prior, value, edge);
        if (match === null) return;
        if (match && ordinal > (activation?.previousEntry ?? -1)) {
          if (triggerQualifier === null) return;
          let waveformSequence: number | undefined;
          let sequenceMismatch = false;
          let sequenceOwners: Map<number, string> | undefined;
          const qualifies = triggerQualifier ? evaluateGuard(triggerQualifier, id => {
            const operand = observations.get(id);
            if (!operand) return;
            const changes = callbacksAt(id, undefined, tick);
            let bits: string | undefined;
            if (changes) {
              const sample = changes.findLast(change => change.ordinal <= ordinal);
              bits = observedBits(sample?.value ?? previousValue(operand, tick), operand);
            } else {
              if (!sequenceOwners) {
                // Pair the callback to the same clock change before comparing sequence numbers across signals.
                const clock = sequencedSlot(observation, tick);
                if (!clock || clock.length !== callbacks.length ||
                    !clock.every((event, i) => event.value === normalizeBits(callbacks[i].value, observation.width))) return;
                sequenceOwners = new Map(clock.map(event => [event.sequence, event.id]));
                waveformSequence = clock[index].sequence;
              }
              const slot = sequencedSlot(operand, tick);
              if (!slot) return;
              for (const event of slot) {
                const owner = sequenceOwners.get(event.sequence);
                if (owner !== undefined && owner !== event.id) {
                  sequenceMismatch = true;
                  return;
                }
                sequenceOwners.set(event.sequence, event.id);
              }
              const sample = slot.findLast(event => event.sequence <= waveformSequence!);
              bits = observedBits(sample?.value ?? previousValue(operand, tick), operand);
            }
            return bits === undefined ? undefined : { bits, width: operand.width, signed: operand.signed, range: operand.range };
          }) : 1;
          if (qualifies === undefined || sequenceMismatch) return;
          if (waveformSequence !== undefined)
            qualifications.push({ signal, waveformSequence, enabled: qualifies === 1 });
          if (qualifies !== 1) {
            prior = value;
            continue;
          }
          const observedEdge = edge === "either" ? (matchesEdge(prior, value, "rising") ? "rising" : "falling") : edge;
          matches.push({ signal, edge: observedEdge, ordinal });
        }
        prior = value;
      }
    }
    return { matches: matches.sort((left, right) => left.ordinal - right.ordinal), activation, qualifications };
  }
  const rootChanges = observed(
    trace.root,
    rootView?.bit,
    BigInt(evidence.tick),
  );
  const requestedChanges =
    limits?.changeOrder === undefined
      ? rootChanges
      : rootChanges.filter(
          ({ tick, orderAtTick, initialSample, unorderedMembers }) =>
            !initialSample && !unorderedMembers &&
            tick === evidence.tick &&
            (orderAtTick ?? 1) === limits.changeOrder,
        );
  const selectedElements = new Map(
    trace.signals?.flatMap(({ id, selectedElement }) =>
      selectedElement === undefined ? [] : [[id, selectedElement] as const],
    ),
  );
  for (const { id, index } of words) selectedElements.set(id, Number(index));
  const root = candidatesAt(
    byTarget.get(trace.root) ?? [],
    observations,
    signalNames,
    evidence.scale,
    rootChanges,
    rootView,
    selectedElements.get(trace.root),
  );
  const heldWrite =
    limits?.changeOrder === undefined &&
    cursorWrite &&
    "writer" in cursorWrite &&
    rootView &&
    evidence.historyStart !== undefined &&
    BigInt(cursorWrite.tick) >= BigInt(evidence.historyStart) &&
    BigInt(cursorWrite.tick) <= BigInt(evidence.historyEnd ?? evidence.tick) &&
    (!rootChanges.length ||
      BigInt(rootChanges[0].tick) < BigInt(cursorWrite.tick)) &&
    valueAtStableTick(rootView, cursorWrite.tick) === cursorWrite.value
      ? cursorWrite
      : undefined;
  const mixed = cursorWrite && "mixedWrites" in cursorWrite ? cursorWrite : undefined;
  // A clock edge, stable operands and a unique eligible writer can explain a
  // sample even when the destination did not generate a waveform transition.
  const cursorSample = limits?.clockSample?.length && limits.changeOrder === undefined &&
    !heldWrite && !mixed && rootView && (!rootView.projected || rootView.bit !== undefined) &&
    evidence.historyEnd === evidence.tick && rootChanges.at(-1)?.tick !== evidence.tick
    ? traceCursorWriters(trace, evidence) : undefined;
  const eligible = cursorSample?.candidates.filter(candidate => candidate.status !== "contradictedByObservations");
  const sampleWriter = eligible?.length === 1 ? eligible[0] : undefined;
  const inferredSample = cursorSample?.candidateStatus === "sameValueWritePossible" &&
    sampleWriter?.status === "consistentWithObservations" && rootView &&
    ((sampleWriter.value?.match === true &&
      (rootView.projected || sampleWriter.value.expected.length === cursorSample.value.length)) ||
      sampledRhsMatches(trace, rootView, sampleWriter)) &&
    trace.assignments[sampleWriter.assignment]?.kind === "nonblocking" &&
    matchesObservedClockTrigger(trace.signals, sampleWriter.triggers, limits?.clockSample ?? [])
    ? cursorSample : undefined;
  if (root.status === "noObservedChange" && !heldWrite && !inferredSample) {
    const unavailable = rootView?.status === "unavailable" &&
      evidence.bindingIssues?.get(trace.root) === "liveSignalUnavailable";
    recordMissing(trace.root, rootView?.bit, evidence.tick, unavailable ? undefined : rootView);
    return graph();
  }
  function nodeKey(
    signal: number,
    event: Omit<(typeof nodes)[number], "signal">,
  ) {
    return (
      selectionKey(signal, event.bit) +
      "@" +
      event.tick +
      ":" +
      (event.executionOnly
        ? "commit:" + event.recordedWriter?.commitOrdinal
        : event.sampleOnly
          ? event.loopIndex
            ? "loop:" + JSON.stringify(event.loopIndex)
            : event.operandEvaluationOrdinal !== undefined
            ? (event.waitResumeSample
                ? "wait:"
                : event.branchEntrySample
                  ? "branch:"
                  : "operand:") +
              event.operandEvaluationOrdinal +
              ":" +
              event.value
            : event.beforeTick
              ? "before"
              : "sample"
          : event.initialSample
            ? "initial"
            : event.inferredClockSample
              ? "clock-sample"
            : (event.orderAtTick ?? ""))
    );
  }
  function add(signal: number, event: Omit<(typeof nodes)[number], "signal">) {
    const key = nodeKey(signal, event);
    const existing = byEvent.get(key);
    if (existing !== undefined) return existing;
    if (nodes.length >= maxNodes) return undefined;
    const id = nodes.length;
    const { orderAtTick, beforeTick, ...sample } = event;
    nodes.push({
      signal,
      ...sample,
      ...(orderAtTick === undefined ? {} : { orderAtTick }),
      ...(beforeTick ? { beforeTick } : {}),
    });
    byEvent.set(key, id);
    return id;
  }
  const rootNodes: number[] = [];
  const historyBoundary = BigInt(evidence.historyStart ?? "0") - 1n;
  if (heldWrite) {
    for (const writer of [heldWrite.writer, ...(heldWrite.earlierWriters ?? [])]) {
      const id = add(trace.root, {
        tick: heldWrite.tick,
        value: heldWrite.value,
        bit: rootView?.bit,
        executionOnly: true,
        sameValueWrite: true,
        recordedWriter: writer,
        ...(heldWrite.wordWriters && { recordedWordWriters: heldWrite.wordWriters }),
      });
      if (id === undefined) {
        recordGap({
          signal: trace.root,
          bit: rootView?.bit,
          tick: heldWrite.tick,
          value: heldWrite.value,
          reason: "nodeBudget",
        });
        break;
      }
      rootNodes.push(id);
    }
  }
  if (inferredSample) {
    const id = add(trace.root, {
      tick: inferredSample.tick,
      value: inferredSample.value,
      bit: rootView?.bit,
      inferredClockSample: true,
    });
    if (id !== undefined) rootNodes.push(id);
  }
  for (const { tick, value, orderAtTick, initialSample, unorderedMembers } of heldWrite || inferredSample
    ? []
    : [...requestedChanges].reverse()) {
    const id = add(trace.root, {
      tick,
      value,
      orderAtTick,
      ...(initialSample ? { initialSample } : {}),
      ...(unorderedMembers && { unorderedMembers }),
      ...(rootView?.bit === undefined ? {} : { bit: rootView.bit }),
      ...(tick === mixed?.tick && !initialSample && !unorderedMembers && {
        recordedWriter: mixed.mixedWrites.find(write =>
          write.changeOrder === (orderAtTick ?? 1) && write.value === value)?.writer,
      }),
    });
    if (id === undefined) {
      recordGap({
        signal: trace.root,
        bit: rootView?.bit,
        tick,
        value,
        reason: "nodeBudget",
        ...(initialSample ? { initialSample } : {}),
        ...(orderAtTick === undefined ? {} : { orderAtTick }),
      });
      continue;
    }
    rootNodes.push(id);
  }
  if (mixed && limits?.changeOrder === undefined) {
    const present = new Set(rootNodes.flatMap(id => {
      const node = nodes[id];
      return node.tick === mixed.tick && node.recordedWriter ? [node.recordedWriter.commitOrdinal] : [];
    }));
    if (mixed.mixedWrites.every(write => write.changeOrder === undefined || present.has(write.writer.commitOrdinal))) {
      for (const { value, writer, changeOrder } of mixed.mixedWrites) {
        if (changeOrder !== undefined) continue;
        const id = add(trace.root, { tick: mixed.tick, value, bit: rootView?.bit,
          executionOnly: true, sameValueWrite: true, recordedWriter: writer });
        if (id === undefined) {
          recordGap({ signal: trace.root, bit: rootView?.bit, tick: mixed.tick, value, reason: "nodeBudget" });
          break;
        }
        rootNodes.push(id);
      }
    }
  }
  for (let target = 0; target < nodes.length; target++) {
    const event = nodes[target];
    if (event.sampleOnly) continue;
    if (event.unorderedMembers) {
      recordGap({
        signal: event.signal, bit: event.bit, tick: event.tick, value: event.value,
        reason: "unprovenMemberOrder", anchor: target,
      });
    }
    if (
      !event.executionOnly &&
      event.value !== undefined &&
      staticStops
        .get(event.signal)
        ?.some(
          ({ bits }) =>
            event.bit === undefined ||
            !bits?.length ||
            bits.includes(event.bit!),
        )
    ) {
      const bits = anchoredBits.get(event.signal) ?? new Set();
      bits.add(event.bit);
      anchoredBits.set(event.signal, bits);
      recordGap({
        signal: event.signal,
        bit: event.bit,
        tick: event.tick,
        value: event.value,
        orderAtTick: event.orderAtTick,
        ...(event.initialSample ? { initialSample: true } : {}),
        reason: "staticBudget",
        anchor: target,
      });
    }
    const attribution =
      event.recordedWriter ??
      recordedWriters?.get(temporalTransitionKey(event));
    if (attribution && "wordWriters" in attribution) {
      event.recordedWordWriters = attribution.wordWriters;
      event.recordedWordUnresolved = attribution.unresolved.length
        ? attribution.unresolved
        : undefined;
      event.recordedWriter = attribution.writer;
    } else if (attribution && "commitOrdinal" in attribution) {
      event.recordedWriter = attribution;
    }
    const evaluation = event.recordedWriter?.evaluation;
    if (limits?.clockSample?.length && event.signal === trace.root && event.recordedWriter && evaluation) {
      const assignment = trace.assignments[event.recordedWriter.assignment];
      const triggers = assignment && triggerCallbacks(assignment, evaluation);
      if (triggers) {
        event.recordedTriggerCallbacks = triggers.matches;
        if (triggers.qualifications.length) event.recordedTriggerQualifications = triggers.qualifications;
        event.recordedProcessEntry = triggers.activation?.entry;
        event.recordedProcessEntryTick = triggers.activation?.tick;
      }
    }
    const driven = view(event.signal, event.bit);
    const drivers = byTarget.get(event.signal);
    const isRootChange = target < rootNodes.length && !event.executionOnly;
    const changes = isRootChange ? rootChanges : observed(event.signal, event.bit, BigInt(event.tick));
    // Value callbacks identify transitions even without any matching writer.
    // Verify the whole slot before projecting a bus callback onto a bit.
    if (evidence.recordedValueCallbacks && driven &&
        !event.executionOnly && !event.inferredClockSample) {
      const callback = callbacksAt(event.signal, event.bit, event.tick, event.initialSample)?.[(event.orderAtTick ?? 1) - 1];
      const value = observedBits(event.value, driven);
      if (callback && value !== undefined && value === observedBits(callback.value, driven)) {
        // A single tick-zero callback can identify the initial whole value.
        // It cannot establish a predecessor, a changed bit or an executing writer.
        if (!event.initialSample) event.valueChangeOrdinal = callback.ordinal;
        else if (event.bit === undefined && event.tick === "0") event.initialCallbackOrdinal = callback.ordinal;
      }
    }
    const traceCandidates =
      event.inferredClockSample
        ? { candidates: [sampleWriter!] }
        : isRootChange
        ? root
        : candidatesAt(
            drivers ?? [],
            observations,
            signalNames,
            evidence.scale,
            changes,
            driven,
            selectedElements.get(event.signal),
          );
    const held = unchangedTargets(event, driven, changes, drivers);
    if (held) event.unchangedTargets = [...held];
    let candidates = traceCandidates.candidates.filter(
      ({ assignment, status, value }) =>
        status !== "contradictedByObservations" && !held?.has(assignment) &&
        (event.inferredClockSample || value?.targetChanged !== false),
    );
    if (event.initialSample) {
      const initializers = candidates.flatMap(({ assignment, value }) =>
        byTarget
          .get(event.signal)
          ?.some(
            ({ id, assignment: driver }) =>
              id === assignment && driver.kind === "initialization",
          ) && value?.match !== false
          ? [assignment]
          : [],
      );
      if (initializers.length) event.initializationAssignments = initializers;
    }
    const writers: RecordedWordWriter[] | undefined =
      event.recordedWordWriters ??
      (event.recordedWriter ? [event.recordedWriter] : undefined);
    const sequencedCapture = !writers && !event.initialSample && !event.inferredClockSample && driven &&
      drivers && drivers.length > 1 && !incompleteDrivers.has(event.signal)
      ? competingPackedCapture(drivers, observations, driven, event.tick, event.orderAtTick)
      : undefined;
    if (sequencedCapture && candidates.some(candidate => candidate.assignment === sequencedCapture.id)) {
      const { id, signal, edge, clock, destination } = sequencedCapture;
      event.sequencedPackedWriter = { assignment: id, signal, edge, clock, destination };
      event.packedSampleSequence = { clock, destination };
      candidates = candidates.filter(candidate => candidate.assignment === id);
    }
    const component =
      !writers && modportComponents?.get(temporalTransitionKey(event));
    if (
      component &&
      candidates.some(({ assignment }) => assignment === component.assignment)
    ) {
      candidates = candidates.filter(
        ({ assignment }) =>
          !trace.assignments[assignment].overlappingModportWrite ||
          assignment === component.assignment,
      );
      const { assignment: _assignment, ...measured } = component;
      event.compatibleModportComponent = measured;
    }
    const attributions = writers
      ? writers.map((writer) => {
          const inferred = candidates.find(
            ({ assignment }) => assignment === writer.assignment,
          );
          // Recordings identify the writer even when waveform guards or RHS samples are ambiguous.
          const candidate: (typeof candidates)[number] =
            inferred &&
            inferred.value?.match !== false &&
            (writer.evaluation?.tick ?? event.tick) === event.tick
              ? inferred
              : {
                  assignment: writer.assignment,
                  location: trace.assignments[writer.assignment].location,
                  status: "possible",
                  triggers: [],
                  guards: [],
                };
          return { candidate, writer };
        })
      : candidates.map((candidate) => ({ candidate, writer: undefined }));
    for (const { candidate, writer } of attributions) {
      const original =
        (recordedFieldIds.has(event.signal)
          ? byTarget
              .get(event.signal)
              ?.find(({ id }) => id === candidate.assignment)?.assignment
          : undefined) ?? trace.assignments[candidate.assignment];
      const directDriver =
        !writer && !event.initialSample && !event.unorderedMembers &&
        trace.scope === "elaborated" && trace.compilation?.complete !== false &&
        (original.kind === "continuous" || original.kind === "primitive") &&
        !original.hasUnresolvedOperands && !original.targetIndex && !original.targetElementIndex &&
        !original.targetField && original.targets.length === 1 && !incompleteDrivers.has(event.signal);
      const delays = original.continuousDelayFs;
      const delayed =
        delays && directDriver && !event.executionOnly && !event.inferredClockSample &&
        drivers?.length === 1 && driven && !driven.partialRange &&
        changes.length === 1 && changes[0].tick === event.tick &&
        (!evidence.verilator || delays.every(delay => delay === delays[0]))
          ? delayedScalarCause(
              original, driven, changes[0], observations, evidence.scale, evidence.historyStart,
              (id, tick) => callbacksAt(id, undefined, tick), evidence.operation,
            )
          : undefined;
      const sampleTick = writer?.evaluation?.tick ?? delayed?.delay.evaluatedTick ?? event.tick;
      const tick = BigInt(sampleTick);
      // A recorded branch entry bounds the trigger time even if a procedural
      // delay separates the trigger from the evaluated write.
      const triggerTick = event.recordedProcessEntryTick ?? Object.values<string>(
        writer?.evaluation?.guardEntryTicks ?? {},
      ).reduce(
        (earliest, entry) =>
          BigInt(entry) < BigInt(earliest) ? entry : earliest,
        sampleTick,
      );
      if (original.kind === "taskInput") {
        recordGap({
          signal: event.signal,
          tick: sampleTick,
          use: { target, assignment: candidate.assignment, kind: "data" },
          reason: "unrecordedTaskInput",
        });
        continue;
      }
      const assignment =
        (candidate.targetElement?.status === "selected" ||
          (writer && selectedElements.has(event.signal))) &&
        original.elementValue
          ? { ...original, value: original.elementValue }
          : original;
      const directPort = isDirectTracePort(assignment);
      const port = assignment.port;
      if (
        (port?.toField || (assignment.targetField && !assignment.targetRange)) &&
        !recordedFieldIds.has(event.signal)
      ) {
        recordMissing(event.signal, event.bit, sampleTick, undefined, {
          target,
          assignment: candidate.assignment,
          kind: "data",
        });
        continue;
      }
      const evaluation = writer?.evaluation;
      const valueAtEvaluation = (signal: number) => {
        if (!evaluation) return;
        const observation = observations.get(signal);
        const callbacks = callbacksAt(signal, undefined, evaluation.tick);
        if (!observation || !callbacks) return;
        const sample = callbacks.findLast(({ ordinal }) => ordinal < evaluation.ordinal);
        return observedBits(sample?.value ?? previousValue(observation, evaluation.tick), observation);
      };
      const recordedRhs = samplesMatchingRecordedRhs(
        assignment,
        observations,
        evaluation,
        signalNames,
        valueAtEvaluation,
      );
      if (
        recordedRhs &&
        recordedRhs.samples.length > 1 &&
        writer?.commitOrdinal === event.recordedWriter?.commitOrdinal
      )
        event.recordedRhsCombinations = recordedRhs.matchingCombinations;
      const rhsSamples = new Map<number, { bits: string; match: boolean }[]>(
        candidate.rhsSamples?.map(
          ({ signal, values }) => [signal, values] as const,
        ),
      );
      const change = { tick: event.tick, value: event.value };
      const undelayedDriver =
        directDriver && assignment.delayFreeContinuous &&
        (drivers?.length === 1 || independentGates.has(event.signal)) &&
        driven &&
        event.value !== undefined &&
        /^[01xz]+$/i.test(event.value);
      const outputCallbacks = undelayedDriver
        ? callbacksAt(event.signal, event.bit, event.tick)
        : undefined;
      const outputIndex = (event.orderAtTick ?? 1) - 1;
      const outputCallback = outputCallbacks?.[outputIndex]?.ordinal;
      const continuousCause =
        outputCallback === undefined
          ? undefined
          : orderedContinuousCause(
              assignment,
              driven,
              change,
              observations,
              (signal, tick) => callbacksAt(signal, undefined, tick),
              outputCallback,
              outputCallbacks[outputIndex - 1],
            );
      const packedRead = !writer && driven && !event.initialSample && assignment.kind === "nonblocking" &&
        assignment.targets.length === 1 && !assignment.targetIndex && !assignment.targetElementIndex &&
        !assignment.targetField && hasPackedSelection(assignment.value, true);
      const packedWindow = event.sequencedPackedWriter ? sequencedCapture?.window
        : packedRead && drivers?.length === 1 &&
        !incompleteDrivers.has(event.signal)
        ? packedCaptureWindow(assignment, observations, driven, event.tick, event.orderAtTick, !!event.inferredClockSample)
        : undefined;
      const packedSample = packedRead && (packedWindow || candidate.status === "consistentWithObservations");
      const observedRhs = event.sequencedPackedWriter ? sequencedCapture?.rhs
        : undelayedDriver || packedSample
        ? compareSampleCombinations(
            assignment,
            observations,
            event.tick,
            (read) => compareAssignmentValue(assignment, driven, change, read),
            undelayedDriver ? "continuous" : "procedural",
            outputCallback === undefined
              ? packedWindow
              : { valuesBeforeOutput: (signal) =>
                  callbacksAt(signal, undefined, event.tick)
                    ?.filter(({ ordinal }) => ordinal < outputCallback)
                    .map(({ value }) =>
                      observedBits(value, observations.get(signal)!),
                    ) },
          )
        : undefined;
      const compatibleRhs =
        observedRhs &&
        new Map(
          observedRhs.samples.map(
            ({ signal, values }) =>
              [
                signal,
                values.filter(({ match }) => match).map(({ bits }) => bits),
              ] as const,
          ),
        );
      const indexSignals = new Set<number>(
        candidate.targetIndex?.status === "selected"
          ? candidate.targetIndex.inputs
          : undefined,
      );
      if (assignment.targetElementIndex?.op === "signal")
        indexSignals.add(assignment.targetElementIndex.args);
      const recordedElement =
        event.recordedWordWriters &&
        assignment.targetElementIndex?.op === "signal"
          ? {
              signal: assignment.targetElementIndex.args,
              index: selectedElements.get(event.signal),
            }
          : undefined;
      const readRecordedOperand = (id: number) => {
        const signal = signalNames.get(id);
        const value = recordedOperandValue(evaluation, assignment.instance, signal);
        const observation = observations.get(id);
        const range = signal?.packedRange ?? observation?.partialRange ?? span(id);
        const width = range ? Math.abs(range[0] - range[1]) + 1
          : observation?.projected ? undefined : observation?.width;
        if (observation?.real || width === undefined || value?.length !== width) return;
        const bits = normalizeBits(value, width);
        return bits ? { bits, width, range, signed: signal?.signed ?? observation?.signed } : undefined;
      };
      const wordRead = assignment.wordRead;
      const resolvedWords: { signal: number; unordered?: true; match?: boolean }[] = [];
      const rejectedAddresses = new Set<bigint>();
      if (
        wordRead &&
        (assignment.kind === "continuous" ||
          ((assignment.kind === "nonblocking" || assignment.kind === "blocking") &&
            (evaluation || (assignment.triggerResolved && !assignment.hasUnresolvedOperands &&
              !assignment.delayedNonblockingValue)))) &&
        wordReads.length < maxEdges
      ) {
        const indexes = sampleWordIndexes(
          wordRead.index, observations, sampleTick, indexSignals, readRecordedOperand, valueAtEvaluation,
        );
        // Even for a bit trace the dumped destination may prove that only
        // one whole word could have produced the synchronous read.
        const output = !event.executionOnly && !event.inferredClockSample && !assignment.targetRange &&
          !assignment.targetIndex && !assignment.targetElementIndex && assignment.targets.length === 1
          ? singleWordWrite(observations.get(event.signal), event.tick) : undefined;
        for (const [index, unordered] of indexes) {
          const word = wordsByAddress.get(wordRead.signal + ":" + index);
          const source = word && observations.get(word.id);
          const data = source && output && source.width === output.length &&
            !source.projected && !source.partialRange && !source.historyLimitedToTransition
            ? observedBits(valueAtStableTick(source, sampleTick), source) : undefined;
          const match = output && data && /^[01]+$/.test(data) ? output === data : undefined;
          if (match === false) rejectedAddresses.add(index);
          if (word) resolvedWords.push({ signal: word.id, unordered, match });
          const key = `${target}:${candidate.assignment}:${index}`;
          if (seenWordReads.has(key) || wordReads.length >= maxEdges) continue;
          seenWordReads.add(key);
          wordReads.push({
            signal: wordRead.signal,
            index: index.toString(),
            tick: sampleTick,
            target,
            assignment: candidate.assignment,
            timing: unordered ? "sameTickUnordered" : undefined,
            match,
          });
        }
        if (indexes.size && rejectedAddresses.size === indexes.size)
          recordGap({
            signal: wordRead.signal, tick: sampleTick, reason: "noMatchingOperandChange",
            use: { target, assignment: candidate.assignment, kind: "data" },
          });
        if (resolvedWords.length && resolvedWords.length < indexes.size)
          recordMissing(wordRead.signal, undefined, sampleTick, undefined, {
            target,
            assignment: candidate.assignment,
            kind: "data",
          });
      }
      const fieldRead =
        assignment.kind === "continuous" ? assignment.fieldRead : undefined;
      const field =
        fieldRead && fieldsByName.get(fieldRead.signal + ":" + fieldRead.field);
      const portField =
        port?.fromField &&
        fieldsByName.get(assignment.inputs[0]?.signal + ":" + port.fromField);
      if (port?.fromField && !portField) {
        recordMissing(
          assignment.inputs[0]?.signal ?? event.signal,
          undefined,
          sampleTick,
          undefined,
          {
            target,
            assignment: candidate.assignment,
            kind: "data",
          },
        );
        continue;
      }
      const recordedIndex = writer?.targetRange && assignment.targetIndex;
      if (recordedIndex?.op === "signal") indexSignals.add(recordedIndex.args);
      const recordedRange = writer?.attemptedTargetRange ?? writer?.targetRange;
      const recordedPackedIndex =
        recordedIndex?.op === "signal" &&
        recordedRange &&
        Math.abs(recordedRange[0] - recordedRange[1]) + 1 ===
          (assignment.targetIndexedPart?.width ?? 1)
          ? assignment.targetIndexedPart?.ascendingIndices === false
            ? Math.max(...recordedRange)
            : Math.min(...recordedRange)
          : undefined;
      const loopLane = !writer && assignment.targetIndex && event.bit !== undefined
        ? selectedLoopLane(assignment, signalNames, observations, event.bit,
            observations.get(event.signal)?.range ?? signalNames.get(event.signal)?.packedRange)
        : undefined;
      if (loopLane) indexSignals.add(loopLane.signal);
      const targetRange =
        writer?.targetRange ??
        candidate.value?.targetRange ??
        assignment.targetRange ??
        loopLane?.range ??
        span(event.signal);
      const contributingRanges = writer?.contributingRanges;
      const canResolveIndex =
        assignment.kind === "continuous" ||
        assignment.kind === "port" ||
        (candidate.status === "consistentWithObservations" &&
          candidate.value?.match);
      const canResolvePackedIndex =
        canResolveIndex ||
        (candidate.status === "consistentWithObservations" &&
          assignment.inputs.some(({ signal }) => incompletePackedSignals.has(signal)));
      type SelectorCache = Map<
        AssignmentValue,
        ReturnType<typeof evaluateTraceValue>
      >;
      const selectorCaches = {
        index: new Map() as SelectorCache,
        packedIndex: new Map() as SelectorCache,
        shift: new Map() as SelectorCache,
        condition: new Map() as SelectorCache,
      };
      const conditionSignals = new Set<number>();
      const conditionReads = new Map<number, Set<number> | undefined>();
      const unorderedPackedSelectors = new Set<number>();
      let selectorUsesSameTickSamples = false;
      if (evaluation?.operandValues && (recordedIndex?.op === "packedIndexedSelect" ||
          recordedIndex?.op === "packedPartSelect")) {
        const sampled = new Set<number>();
        const readIndex = (selector: AssignmentValue) => {
          const value = evaluateTraceValue(selector, undefined, readRecordedOperand);
          for (const id of value?.inputs ?? []) sampled.add(id);
          return value;
        };
        const part = recordedIndex.op === "packedPartSelect"
          ? resolvePackedPartSelection(recordedIndex, readIndex, true) : undefined;
        const selected = recordedIndex.op === "packedIndexedSelect"
          ? resolvePackedSelection(recordedIndex, readIndex)?.range
          : part && !part.empty
            ? [part.range[0] + part.before, part.range[1] - part.after]
            : undefined;
        if (selected && recordedRange &&
            selected[0] === recordedRange[0] && selected[1] === recordedRange[1]) {
          for (const id of sampled) indexSignals.add(id);
        }
      }
      const resolveSelector =
        loopLane || canResolvePackedIndex || evaluation?.operandValues || hasPackedSelection(assignment.value)
          ? (
              selector: AssignmentValue,
              use: "index" | "packedIndex" | "shift" | "condition",
            ) => {
              const stable = use === "packedIndex" ? canResolvePackedIndex : canResolveIndex;
              const isIndex = use === "index" || use === "packedIndex";
              if (loopLane) {
                const fixed = evaluateTraceValue(selector, undefined, loopLane.read);
                if (fixed) {
                  const inputs = use === "condition" ? conditionSignals : indexSignals;
                  for (const id of fixed.inputs) inputs.add(id);
                  return fixed;
                }
              }
              const mayUseRecorded = use !== "index" && evaluation?.operandValues;
              if (use === "index" && !stable) return;
              const cache = selectorCaches[use];
              if (cache.has(selector)) return cache.get(selector);
              const accessed = new Set<number>();
              const evaluate = (
                samples: readonly { signal: number; bits: string }[] = [],
              ) =>
                evaluateTraceValue(selector, undefined, (id) => {
                  accessed.add(id);
                  const operand = stableOperand(
                    observations.get(id),
                    sampleTick,
                  );
                  const sample = samples.find(({ signal }) => signal === id);
                  const bits = sample?.bits ?? (use === "packedIndex"
                    ? valueAtEvaluation(id)
                    : undefined);
                  return operand && bits !== undefined ? { ...operand, bits } : operand;
                });
              let evaluated =
                mayUseRecorded
                  ? evaluateTraceValue(selector, undefined, (id) => {
                      accessed.add(id);
                      return readRecordedOperand(id);
                    })
                  : undefined;
              if (!evaluated && (stable || (evaluation && use === "packedIndex")))
                evaluated = evaluate();
              if (!evaluated && use === "packedIndex") {
                if (!stable) evaluate();
                for (const id of accessed) {
                  const observation = observations.get(id);
                  if (!observation || observation.historyTruncated) continue;
                  const prior = previousValue(observation, sampleTick);
                  if (prior !== undefined && observation.history.some(
                    sample => sample.tick === sampleTick && sample.value !== prior,
                  )) unorderedPackedSelectors.add(id);
                }
              }
              if (
                !evaluated &&
                !isIndex &&
                observedRhs?.matchingCombinations.length
              ) {
                let agreed: ReturnType<typeof evaluateTraceValue>;
                for (const samples of observedRhs.matchingCombinations) {
                  const value = evaluate(samples);
                  if (
                    !value ||
                    (agreed &&
                      (use === "condition"
                        ? guardTruth(value.bits) !== guardTruth(agreed.bits)
                        : value.bits !== agreed.bits))
                  ) {
                    agreed = undefined;
                    break;
                  }
                  agreed = value;
                }
                if (agreed) {
                  evaluated = agreed;
                  selectorUsesSameTickSamples = true;
                }
              }
              if (use === "condition") {
                const reads = selector.op === "signal" ? undefined : dependencies({
                  ...assignment, targetIndex: undefined,
                  value: guardReadExpression({ op: "value", args: selector }),
                }, 0);
                for (const id of accessed) {
                  const bits = reads?.get(id);
                  const previous = conditionReads.get(id);
                  if (!conditionReads.has(id)) conditionReads.set(id, bits);
                  else if (!bits) conditionReads.set(id, undefined);
                  else if (previous) for (const bit of bits) previous.add(bit);
                }
              }
              const selectorSignals =
                use === "condition" ? conditionSignals : indexSignals;
              for (const signal of accessed) selectorSignals.add(signal);
              cache.set(selector, evaluated);
              return evaluated;
            }
          : undefined;
      const selectedBit =
        event.bit ??
        (targetRange?.[0] === targetRange?.[1] ? targetRange?.[0] : undefined);
      const projected = assignment.bitDependencies?.find(
        ({ targetBit }) =>
          targetBit === selectedBit &&
          (event.bit !== undefined ||
            observations.get(event.signal)?.width === 1),
      );
      let bitReads =
        projected &&
        new Map(
          projected.reads.map(({ signal, bits }) => [signal, new Set(bits)]),
        );
      if (
        !bitReads &&
        targetRange &&
        (!assignment.targetIndex ||
          loopLane ||
          recordedIndex ||
          (canResolveIndex && candidate.targetIndex?.status === "selected"))
      ) {
        const width = Math.abs(targetRange[0] - targetRange[1]) + 1;
        const attempted = writer?.attemptedTargetRange;
        const trim = candidate.targetIndex?.status === "selected" && !writer
          ? candidate.targetIndex.rhsTrim : undefined;
        const evaluationWidth = attempted
          ? Math.abs(attempted[0] - attempted[1]) + 1
          : width + (trim ? trim.before + trim.after : 0);
        const rhsRight =
          assignment.kind === "blocking" && attempted
            ? attempted[1]
            : targetRange[1];
        const selectedAssignment = assignment.targetIndex
          ? { ...assignment, targetIndex: undefined }
          : assignment;
        const readDependencies = (slot: number) => {
          const stable = dependencies(selectedAssignment, slot, resolveSelector, evaluationWidth);
          const combinations = packedSample && observedRhs?.matchingCombinations;
          if (stable || !combinations || !combinations.length) return stable;
          const reads = new Map<number, Set<number>>();
          for (const samples of combinations) {
            const bitsAtTick = new Map(samples.map(({ signal, bits }) => [signal, bits]));
            const selected = dependencies(selectedAssignment, slot, selector =>
              evaluateTraceValue(selector, undefined, id => {
                indexSignals.add(id);
                const operand = stableOperand(observations.get(id), sampleTick);
                return operand && { ...operand, bits: bitsAtTick.get(id) ?? operand.bits };
              }), evaluationWidth);
            if (!selected) return;
            for (const [signal, bits] of selected) {
              const all = reads.get(signal) ?? new Set<number>();
              for (const bit of bits) all.add(bit);
              reads.set(signal, all);
            }
          }
          selectorUsesSameTickSamples = true;
          if (packedWindow)
            event.packedSampleSequence = { clock: packedWindow.clock, destination: packedWindow.destination };
          return reads;
        };
        const hasFixedModportMapping =
          assignment.inputs.some(
            (input) =>
              input.kind === "data" &&
              (input.interfaceRange || input.interfaceComponent),
          ) ||
          assignment.hierarchicalTargets?.some(
            (target) => target.interfaceComponent,
          );
        if (event.bit !== undefined) {
          bitReads = readDependencies(Math.abs(event.bit - rhsRight) + (trim?.after ?? 0));
        } else if (
          contributingRanges ||
          attempted ||
          hasFixedModportMapping ||
          (canResolveIndex && indexSignals.size) ||
          assignment.inputs.some(
            ({ signal }) => observations.get(signal)?.partialRange,
          ) ||
          hasPackedSelection(assignment.value)
        ) {
          if (width <= 64) {
            const combined = new Map<number, Set<number>>();
            let resolved = true;
            for (let slot = 0; slot < width; slot++) {
              const bit =
                targetRange[1] +
                slot * (targetRange[0] < targetRange[1] ? -1 : 1);
              if (
                contributingRanges &&
                !contributingRanges.some(
                  ([left, right]) =>
                    bit >= Math.min(left, right) &&
                    bit <= Math.max(left, right),
                )
              )
                continue;
              const reads = readDependencies(Math.abs(bit - rhsRight) + (trim?.after ?? 0));
              if (!reads) {
                resolved = false;
                break;
              }
              for (const [signal, bits] of reads) {
                const all = combined.get(signal) ?? new Set<number>();
                for (const bit of bits) all.add(bit);
                combined.set(signal, all);
              }
            }
            const narrowsRead = [...combined].some(([signal, bits]) => {
              const observation = observations.get(signal);
              if (observation?.partialRange) return true;
              const width = observation?.width;
              return width !== undefined && bits.size < width;
            });
            if (
              resolved &&
              (contributingRanges ||
                hasFixedModportMapping ||
                indexSignals.size ||
                conditionSignals.size ||
                narrowsRead)
            )
              bitReads = combined;
          }
        }
      }
      const waitCauses = assignment.waitPredicates?.length
        ? observedWaitCauses(
            assignment,
            writer?.evaluation,
            signalNames,
            observations,
            historyBoundary + 1n,
            (id, tick) => observed(id, undefined, tick),
            evidence.recordedValueCallbacks,
          )
        : undefined;
      if (event.signal === trace.root && limits?.clockSample?.length && writer && waitCauses?.size) {
        event.recordedWaitResumes = [...waitCauses].flatMap(([signal, resumes]) =>
          [...resumes].map(([tick, { evidence }]) => ({
            signal, tick, callbackOrdinal: evidence.waitResumeCallbackOrdinal,
          })));
      }
      const guardBits = new Map<TemporalInput, Set<number>>();
      const guardIndexes = new Set<TemporalInput>();
      if (evaluation?.guardEntryValues || loopLane) {
        for (const guard of assignment.guards ?? []) {
          if (!guard.expression) continue;
          const controlInputs = assignment.inputs.filter(
            (input) =>
              input.kind === "control" &&
              !input.hierarchical &&
              readsGuard(input, guard),
          );
          const read = (id: number) => {
            if (loopLane) return loopLane.read(id);
            const subject = signalNames.get(id);
            if (!subject || subject.instance !== assignment.instance) return;
            const bits =
              evaluation?.guardEntryValues?.[
                guardSampleKey(guard, subject.name)
              ]?.toLowerCase();
            if (bits === undefined) return;
            const range = subject.packedRange ?? span(id);
            if (range && Math.abs(range[0] - range[1]) + 1 !== bits.length)
              return;
            return { bits, width: bits.length, range, signed: subject.signed };
          };
          if (!loopLane) {
            const truth = evaluateGuard(guard.expression, read);
            if (truth === undefined || (truth === 1) !== guard.takenWhenTrue)
              continue;
          }
          const indexes = new Set<number>();
          const reads = dependencies(
            {
              ...assignment,
              hasUnresolvedOperands: false,
              targetIndex: undefined,
              inputs: controlInputs.map((input) => ({
                ...input,
                kind: "data",
              })),
              value: guardReadExpression(guard.expression),
            },
            0,
            (selector) => {
              const resolved = evaluateTraceValue(selector, undefined, read);
              for (const id of resolved?.inputs ?? []) indexes.add(id);
              return resolved;
            },
          );
          if (!reads) continue;
          for (const input of controlInputs) {
            const bits = reads.get(input.signal);
            if (bits && (loopLane || read(input.signal))) guardBits.set(input, bits);
            if (indexes.has(input.signal)) guardIndexes.add(input);
          }
        }
      }
      const dataInputs = assignment.inputs.flatMap((input) =>
        input.kind === "data" && portField
          ? [{ ...input, signal: portField.id, selectedData: true as const }]
          : input.kind === "data" && field
            ? input.signal === fieldRead?.signal
              ? [{ ...input, signal: field.id, selectedData: true as const }]
              : []
            : input.kind === "data" &&
                input.signal === wordRead?.signal &&
                resolvedWords.length
              ? resolvedWords.filter(word => word.match !== false).map(({ signal, unordered }) => ({
                  ...input,
                  signal,
                  selectedData: true as const,
                  wordIndexUnordered: unordered,
                }))
              : [input],
      );
      for (const input of dataInputs) {
        const selectedData = "selectedData" in input || !!port?.toField;
        const parameter = parameters.get(input.signal);
        const subject = signalNames.get(input.signal);
        const enumValue = subject?.enumValue;
        const packageParameter = subject?.packageParameterValue;
        const elaboratedParameter =
          parameter ?? subject?.instanceParameterValue;
        const role = conditionSignals.has(input.signal)
          ? "condition"
          : parameter !== undefined ||
              indexSignals.has(input.signal) ||
              (input.kind === "control" && guardIndexes.has(input)) ||
              isPortIndex(assignment.port, input.signal)
            ? "index"
            : undefined;
        if (unorderedPackedSelectors.has(input.signal)) recordGap({
          signal: input.signal,
          tick: sampleTick,
          reason: "unprovenPackedIndexOrder",
          use: { target, assignment: candidate.assignment, kind: input.kind },
        });
        if (
          !role &&
          input.kind === "data" &&
          !assignment.hasUnresolvedOperands &&
          candidate.value?.match &&
          !candidate.value.inputs.includes(input.signal)
        )
          continue;
        const sourceObservation = observations.get(input.signal);
        const wordRange =
          "wordIndexUnordered" in input && event.bit !== undefined
            ? span(input.signal)
            : undefined;
        const readTargetRange =
          targetRange ?? signalNames.get(event.signal)?.packedRange;
        const readBitOffset =
          selectedData &&
          readTargetRange &&
          event.bit !== undefined &&
          event.bit >= Math.min(...readTargetRange) &&
          event.bit <= Math.max(...readTargetRange)
            ? Math.abs(event.bit - readTargetRange[1])
            : undefined;
        const projectedWordBits =
          wordRange &&
          readTargetRange &&
          readBitOffset !== undefined &&
          Math.abs(wordRange[0] - wordRange[1]) ===
            Math.abs(readTargetRange[0] - readTargetRange[1])
            ? new Set([
                wordRange[1] +
                  readBitOffset * (wordRange[0] < wordRange[1] ? -1 : 1),
              ])
            : undefined;
        const selected = assignment.primitive && input.readBits?.length
          ? input.readBits
          : input.kind === "data"
            ? (projectedWordBits ?? bitReads?.get(input.signal))
            : input.kind === "control" &&
                !input.hierarchical &&
                sourceObservation?.width >
                  (guardBits.get(input)?.size ?? Infinity)
              ? guardBits.get(input)
              : undefined;
        if (input.kind === "data" && bitReads && !selected && !role) continue;
        const condition = role === "condition" && bitReads ? conditionReads.get(input.signal) : undefined;
        const selectedCondition = sourceObservation?.range && condition?.size && condition.size < sourceObservation.width
          ? condition : undefined;
        const readBits = selectedCondition ? new Set([...(selected ?? []), ...selectedCondition]) : selected;
        const bits: (number | undefined)[] = readBits && (sourceObservation?.range || sourceObservation?.partialRange)
          ? [...readBits] : [undefined];
        if (role && !selectedCondition && !bits.includes(undefined)) bits.push(undefined);
        const packedIndex =
          input.kind === "data" &&
          recordedIndex?.op === "signal" &&
          recordedIndex.args === input.signal
            ? recordedPackedIndex
            : undefined;
        const use = {
          target,
          assignment: candidate.assignment,
          kind: input.kind,
          edge: input.kind === "trigger" ? input.edge : undefined,
        };
        const branch =
          input.kind === "control" && !input.hierarchical && !parameter
            ? recordedBranchValue(
                writer?.evaluation,
                assignment,
                input,
                subject,
              )
            : undefined;
        const branchValue = branch?.value;
        const inputTick =
          branch?.tick ?? (input.kind === "trigger" ? triggerTick : sampleTick);
        const inputTime = BigInt(inputTick);
        const capturedOperand =
          branchValue ??
          ((input.kind === "data" || input.kind === "control") &&
          !input.hierarchical &&
          !parameter
            ? recordedOperandValue(
                writer?.evaluation,
                assignment.instance,
                subject,
              )
            : undefined);
        for (const bit of bits) {
          const upstream = view(input.signal, bit);
          const loopIndexes = !upstream && bit === undefined &&
            capturedOperand === undefined && input.loopIndex
            ? loopLane?.signal === input.signal ? [loopLane.candidate] : possibleLoopIndexes(
                input, assignment, signalNames, selectedElements.get(event.signal), event.bit,
                observations.get(event.signal)?.range ?? readTargetRange,
              )
            : undefined;
          const packed = incompletePackedSignals.get(input.signal);
          const captured =
            capturedOperand === undefined
              ? undefined
              : bit === undefined
                ? capturedOperand
                : sliceTraceBits(
                    capturedOperand,
                    span(input.signal) ?? upstream?.range,
                    bit,
                    bit,
                  );
          const unavailableBits =
            (packed && (bit === undefined || !upstream)) ||
            (upstream?.partialRange &&
              (bit === undefined ||
                !upstream.range ||
                bit < Math.min(...upstream.range) ||
                bit > Math.max(...upstream.range)));
          const projectedDependency =
            upstream?.projected && (bit === undefined || upstream.bit !== bit);
          const usableHistory =
            upstream &&
            !unavailableBits &&
            !projectedDependency &&
            inputTime > historyBoundary &&
            !upstream.historyTruncated;
          if (branch?.tick !== undefined && inputTime <= historyBoundary) {
            recordGap({
              signal: input.signal,
              bit,
              tick: inputTick,
              use,
              reason: "noChangeInWindow",
              value: captured,
              historyCutoff: inputTick,
            });
          } else if (unavailableBits || projectedDependency) {
            recordGap({
              signal: input.signal,
              bit,
              ...(unavailableBits && packed && bit !== undefined && sourceObservation?.waveformSignal && {
                coordinate: coordinateEndpoint(sourceObservation.waveformSignal, packed.dimensions,
                  [packedCoordinatesAtOffset(packed.dimensions, bit)]),
              }),
              tick: inputTick,
              use,
              reason: unavailableBits
                ? "waveformBitsUnavailable"
                : "projectedDependency",
            });
          } else if (!parameter && !usableHistory && !loopIndexes) {
            // Bit pruning can identify the undumped input slice even when
            // there is no sample from which to derive a waveform range.
            const declaredBits = !upstream && bit === undefined && !role &&
              input.kind === "data" && subject?.packedRange && captured === undefined
              ? input.readBits : undefined;
            if (declaredBits?.length) {
              for (const index of readBits ?? declaredBits)
                recordMissing(input.signal, index, inputTick, upstream, use);
            } else {
              recordMissing(input.signal, bit, inputTick, upstream, use);
            }
          }
          let latest =
            parameter || !usableHistory
              ? []
              : observed(input.signal, bit, inputTime);
          let orderedData = false;
          let beforeTick = false;
          // A guard can run earlier than its assignment. Its recorded entry
          // is the tighter bound, otherwise the evaluation still excludes
          // callbacks that occurred after the assignment was evaluated.
          const beforeOrdinal = branch?.nextOrdinal ??
            (evaluation?.tick === inputTick ? evaluation.ordinal : undefined);
          if (beforeOrdinal !== undefined && latest[0]?.tick === inputTick) {
            const callbacks = callbacksAt(input.signal, bit, inputTick);
            if (callbacks) {
              orderedData = input.kind === "data";
              latest = latest.filter(
                ({ orderAtTick }) =>
                  callbacks[(orderAtTick ?? 1) - 1].ordinal < beforeOrdinal,
              );
              if (!latest.length) {
                beforeTick = true;
                latest = observed(input.signal, bit, inputTime - 1n);
              }
              else if (orderedData) latest = latest.slice(-1);
            }
          }
          const concurrent = latest[0]?.tick === inputTick;
          let stableWithoutChange = false;
          const possibilities: Omit<(typeof nodes)[number], "signal">[] = [];
          if (loopIndexes) {
            for (const loopIndex of loopIndexes) possibilities.push({
              tick: inputTick,
              value: loopIndex.index.toString(2).padStart(32, "0"),
              loopIndex,
              sampleOnly: true,
            });
          } else if (enumValue) {
            possibilities.push({
              tick: inputTick,
              value: enumValue.bits,
              sampleOnly: true,
              enumConstant: true,
            });
          } else if (packageParameter) {
            possibilities.push({
              tick: inputTick,
              value: packageParameter.bits,
              sampleOnly: true,
              packageParameter: true,
            });
          } else if (elaboratedParameter) {
            possibilities.push({
              tick: inputTick,
              value: elaboratedParameter.bits,
              sampleOnly: true,
              elaboratedParameter: true,
            });
          } else if (usableHistory && input.kind === "trigger") {
            if (concurrent)
              for (const { tick, value, prior, orderAtTick, unorderedMembers } of latest) {
                if (
                  !unorderedMembers && prior !== undefined &&
                  matchesEdge(prior, value, input.edge)
                )
                  possibilities.push({ tick, value, orderAtTick });
              }
            if (
              !possibilities.length &&
              observeTrigger(input, upstream, inputTick).match === null
            )
              recordGap({
                signal: input.signal,
                bit,
                tick: inputTick,
                use,
                reason: "unprovenTrigger",
              });
          } else if (usableHistory) {
            if (
              concurrent &&
              (input.signal !== event.signal ||
                bit !== event.bit ||
                inputTick !== event.tick)
            ) {
              for (const { prior: _prior, ...sample } of latest)
                possibilities.push(sample);
            }
            const prior = concurrent
              ? observed(input.signal, bit, inputTime - 1n).at(-1)
              : latest.at(-1);
            if (prior) {
              const { prior: _prior, ...sample } = prior;
              possibilities.push(sample);
            } else {
              const stable = concurrent || beforeTick
                ? previousValue(upstream, inputTick)
                : valueAtStableTick(upstream, inputTick);
              if (stable !== undefined) {
                stableWithoutChange = true;
                possibilities.push({
                  tick: inputTick,
                  value: stable,
                  sampleOnly: true,
                  beforeTick: concurrent || beforeTick ? true : undefined,
                });
              } else if (concurrent && latest[0].initialSample) {
                if (captured === undefined)
                  recordGap({
                    signal: input.signal,
                    bit,
                    tick: inputTick,
                    value: latest[0].value,
                    use,
                    reason: "unprovenInitialOrder",
                  });
              } else {
                recordMissing(input.signal, bit, inputTick, upstream, use);
              }
            }
            if (orderedData && concurrent && possibilities.length > 1)
              possibilities.splice(1);
          }
          const recordedSamples =
            input.kind === "data" &&
            recordedRhs?.samples.find(({ signal }) => signal === input.signal);
          const selectedIndex =
            input.signal === recordedElement?.signal && bit === undefined
              ? recordedElement.index
              : bit === undefined
                ? packedIndex
                : undefined;
          const compatibleValues =
            captured !== undefined
              ? new Set([captured])
              : recordedSamples
                ? new Set(
                    recordedSamples.values
                      .filter(({ match }) => match)
                      .map(({ bits }) =>
                        bit === undefined
                          ? bits
                          : sliceTraceBits(bits, upstream?.range, bit, bit),
                      ),
                  )
                : undefined;
          const useRecordedRhs =
            compatibleValues &&
            upstream &&
            possibilities.some((sample) =>
              compatibleValues.has(observedBits(sample.value, upstream)),
            );
          // A direct port transfers the same bits. Other samples of the source
          // cannot explain this transition when the matching sample is present.
          const portTarget = directPort
            ? view(event.signal, event.bit)
            : undefined;
          const portValue =
            portTarget &&
            upstream &&
            !upstream.real &&
            event.bit === bit &&
            upstream.width === portTarget.width
              ? observedBits(event.value, portTarget)
              : undefined;
          const hasMatchingPortSample =
            portValue !== undefined &&
            upstream &&
            possibilities.some(
              (sample) => observedBits(sample.value, upstream) === portValue,
            );
          const portTransfer =
            hasMatchingPortSample && portTarget && upstream && !event.executionOnly && !event.inferredClockSample &&
            event.bit === undefined && !assignment.targetIndex && !assignment.targetIndexedPart &&
            (port?.direction === "input" || port?.direction === "output") &&
            matchingPortTransition(upstream, portTarget, event.tick)
              ? port.direction : undefined;
          const rhsValues =
            drivesExpression(assignment, input.kind) && compatibleRhs?.get(input.signal);
          const observedValues =
            rhsValues &&
            upstream &&
            new Set(
              rhsValues
                .map((value) =>
                  bit === undefined
                    ? value
                    : sliceTraceBits(value, upstream.range, bit, bit),
                )
                .filter((value) => value !== undefined),
            );
          const useObservedRhs =
            observedValues &&
            upstream &&
            possibilities.some(({ value }) =>
              observedValues.has(observedBits(value, upstream)),
            );
          const targetView = selectedData
            ? view(event.signal, event.bit)
            : undefined;
          const targetBits =
            targetView && observedBits(event.value, targetView);
          const sourceRange = port?.toField ? port.fromRange : undefined;
          const targetRange = portField ? port?.toRange : undefined;
          const expected =
            targetBits &&
            (targetRange
              ? sliceTraceBits(targetBits, targetView?.range, ...targetRange)
              : targetBits);
          // The recorder supplies the packed member value in significance
          // order even when it cannot report the member's declared bounds.
          const fieldBitOffset =
            input.signal === field?.id &&
            readTargetRange &&
            readBitOffset !== undefined &&
            upstream?.width ===
              Math.abs(readTargetRange[0] - readTargetRange[1]) + 1
              ? readBitOffset
              : undefined;
          const selectedWidth = sourceRange
            ? Math.abs(sourceRange[0] - sourceRange[1]) + 1
            : fieldBitOffset === undefined
              ? upstream?.width
              : 1;
          const selectedValue =
            expected?.length === selectedWidth ? expected : undefined;
          if (
            selectedData &&
            (selectedValue === undefined ||
              (usableHistory && !possibilities.length))
          )
            recordGap({
              signal: input.signal,
              bit,
              tick: inputTick,
              use,
              reason: "noMatchingOperandChange",
            });
          let recordedSameValueWrite = false;
          if (captured !== undefined && writer?.evaluation) {
            const { ordinal } = writer.evaluation;
            const history =
              branchValue === undefined
                ? operandHistory?.(
                    input.signal,
                    inputTick,
                    ordinal,
                    capturedOperand!,
                    bit,
                  )
                : undefined;
            if (
              useRecordedRhs &&
              usableHistory &&
              history?.every((part) => part.writer)
            ) {
              let newerWrite = false;
              const compatibleHistory = history.every((part) => {
                const change = observed(input.signal, part.bit, inputTime).at(
                  -1,
                );
                if (!change) {
                  const stable = valueAtStableTick(view(input.signal, part.bit), inputTick);
                  if (stable !== part.value || BigInt(part.tick) <= historyBoundary)
                    return false;
                  newerWrite = true;
                  return true;
                }
                if (
                  change.value !== part.value ||
                  BigInt(part.tick) < BigInt(change.tick)
                )
                  return false;
                newerWrite ||= BigInt(part.tick) > BigInt(change.tick);
                return true;
              });
              // A covered write can replace the origin of a held value without
              // producing a new waveform transition.
              recordedSameValueWrite = compatibleHistory && newerWrite;
            }
            if (!useRecordedRhs && latest.length)
              recordGap({
                signal: input.signal,
                bit,
                tick: inputTick,
                use,
                reason: "noMatchingOperandChange",
              });
            if (
              !useRecordedRhs ||
              recordedSameValueWrite ||
              (concurrent && latest[0].initialSample)
            ) {
              const fallback = {
                tick: inputTick,
                sampleOnly: true as const,
                operandEvaluationOrdinal: ordinal,
                ...(branch?.wait
                  ? { waitResumeSample: true as const }
                  : branchValue === undefined
                    ? {}
                    : { branchEntrySample: true as const }),
              };
              possibilities.splice(
                0,
                possibilities.length,
                ...(history
                  ? history.map((part) =>
                      part.writer
                        ? {
                            tick: part.tick,
                            bit: part.bit,
                            value: part.value,
                            executionOnly: true as const,
                            recordedWriter: part.writer,
                          }
                        : { ...fallback, bit: part.bit, value: part.value },
                    )
                  : [{ ...fallback, value: captured }]),
              );
            }
          }
          const candidateSamples =
            selectedIndex === undefined
              ? possibilities
              : possibilities.filter(({ value }) => {
                  if (loopIndexes) return value === selectedIndex.toString(2).padStart(32, "0");
                  const bits = upstream && observedBits(value, upstream);
                  return (
                    bits &&
                    traceInteger(bits, upstream.signed) ===
                      BigInt(selectedIndex)
                  );
                });
          if (
            selectedIndex !== undefined &&
            usableHistory &&
            !candidateSamples.length
          ) {
            recordGap({
              signal: input.signal,
              bit,
              tick: inputTick,
              use,
              reason: "noMatchingOperandChange",
            });
          }
          for (const sample of candidateSamples) {
            const driveDelay = delayed?.signal === input.signal ? delayed.delay : undefined;
            // A held pre-transition sample can have the same timestamp as
            // the transition. Only the actual edge scheduled the output.
            if (driveDelay && (sample.tick !== driveDelay.evaluatedTick ||
                sample.sampleOnly || sample.initialSample || sample.executionOnly)) continue;
            const callback =
              outputCallback !== undefined &&
              drivesExpression(assignment, input.kind) &&
              !sample.initialSample &&
              !sample.sampleOnly &&
              !sample.executionOnly &&
              sample.tick === event.tick
                ? callbacksAt(input.signal, bit, event.tick)?.[
                    (sample.orderAtTick ?? 1) - 1
                  ]
                : undefined;
            if (callback && callback.ordinal >= outputCallback) continue;
            const causedOutput =
              callback &&
              continuousCause?.signal === input.signal &&
              callback.ordinal === continuousCause.ordinal;
            const normalized = upstream && observedBits(sample.value, upstream);
            if (wordRead && rejectedAddresses.size && indexSignals.has(input.signal) &&
                bit === undefined && normalized && upstream &&
                (wordRead.index.op === "signal" && wordRead.index.args === input.signal ||
                 wordRead.index.op === "select" && wordRead.index.args[0] === input.signal)) {
              const address = wordIndexFromBits(wordRead.index, upstream, normalized);
              if (address !== undefined && rejectedAddresses.has(address)) continue;
            }
            const waitCause =
              branch?.wait && sample.tick === inputTick && !sample.sampleOnly
                ? waitCauses?.get(input.signal)?.get(inputTick)
                : undefined;
            const enablingChange =
              waitCause && waitCause.orderAtTick === sample.orderAtTick;
            if (
              !enablingChange &&
              selectedIndex === undefined &&
              useRecordedRhs &&
              !sample.executionOnly &&
              normalized !== undefined &&
              !compatibleValues.has(normalized)
            )
              continue;
            if (hasMatchingPortSample && normalized !== portValue) continue;
            const matchedPort = portTransfer && !sample.unorderedMembers && !event.unorderedMembers &&
              sample.tick === event.tick &&
              !sample.initialSample && !sample.sampleOnly && !sample.executionOnly;
            if (useObservedRhs && !observedValues.has(normalized)) continue;
            if (
              selectedData &&
              (selectedValue === undefined ||
                (normalized && sourceRange
                  ? sliceTraceBits(normalized, upstream?.range, ...sourceRange)
                  : normalized && fieldBitOffset !== undefined
                    ? normalized.at(-1 - fieldBitOffset)
                    : normalized) !== selectedValue)
            )
              continue;
            const timing =
              ("wordIndexUnordered" in input && input.wordIndexUnordered) ||
              (selectorUsesSameTickSamples &&
                !!bitReads &&
                input.kind === "data") ||
              (!driveDelay && !orderedData && !sample.sampleOnly &&
                !sample.executionOnly &&
                sample.tick === inputTick &&
                (input.kind !== "trigger" ||
                  latest.length > 1 ||
                  event.orderAtTick !== undefined))
                ? ("sameTickUnordered" as const)
                : undefined;
            const match = useObservedRhs
              ? true
              : bit === undefined && input.kind === "data"
                ? rhsSamples
                    .get(input.signal)
                    ?.find(({ bits }) => bits === normalized)?.match
                : undefined;
            const properties: TemporalEdgeEvidence = {
              kind: input.kind,
              role: sample.loopIndex ? "index" : bit === undefined || selectedCondition?.has(bit) ? role : undefined,
              ...(event.recordedWordWriters && writer
                ? { recordedCommitOrdinal: writer.commitOrdinal }
                : {}),
              ...(driveDelay && { driveDelay }),
              ...(matchedPort && { portTransfer }),
              confidence: sample.loopIndex || sample.unorderedMembers || event.unorderedMembers ? "possible" :
                driveDelay || matchedPort ? "consistentWithObservations" :
                ("wordIndexUnordered" in input && input.wordIndexUnordered) ||
                (input.kind === "trigger" && inputTick !== sampleTick) ||
                (packedSample && selectorUsesSameTickSamples && !!bitReads && input.kind === "data") ||
                (concurrent && (input.kind !== "trigger" || timing))
                  ? ("possible" as const)
                  : candidate.status,
              timing,
              ...(causedOutput
                ? ({
                    continuousCause: {
                      sourceOrdinal: callback.ordinal,
                      targetOrdinal: outputCallback,
                    },
                    callbackOrder: "sourceBeforeTarget",
                  } as const)
                : {}),
              ...(enablingChange ? waitCause.evidence : {}),
              ...(input.kind === "control" &&
              branch?.guardStart &&
              captured !== undefined &&
              (normalized === captured ||
                (sample.branchEntrySample && sample.value === captured))
                ? {
                    branchEntry: {
                      line: branch.guardStart.line + 1,
                      column: branch.guardStart.character + 1,
                      tick: branch.tick,
                      nextOrdinal: branch.nextOrdinal,
                    },
                  }
                : {}),
              ...(recordedSameValueWrite
                ? ({ sourceWriteEvidence: "recordedSameValueWrite" } as const)
                : {}),
              ...(selectedIndex !== undefined
                ? packedIndex !== undefined
                  ? ({ packedIndexEvidence: "recordedTarget" } as const)
                  : ({ arrayIndexEvidence: "recordedTarget" } as const)
                : input.kind === "control" &&
                    captured !== undefined &&
                    (!enablingChange || normalized === captured)
                  ? ({
                      controlSampleEvidence:
                        branchValue === undefined
                          ? "recordedEvaluation"
                          : branch?.wait
                            ? "recordedWaitResume"
                            : "recordedBranchEntry",
                    } as const)
                  : sample.operandEvaluationOrdinal !== undefined ||
                      sample.executionOnly ||
                      (useRecordedRhs && compatibleValues.has(normalized))
                    ? ({
                        rhsSample: "matches",
                        rhsSampleEvidence: "recordedEvaluation",
                      } as const)
                    : useObservedRhs
                      ? {
                          rhsSample: "matches" as const,
                          rhsSampleEvidence: "waveformCombination" as const,
                        }
                      : match === undefined
                        ? {}
                        : {
                            rhsSample: match
                              ? ("matches" as const)
                              : ("differs" as const),
                          }),
            };
            if (
              stableWithoutChange &&
              sample.sampleOnly &&
              sample.operandEvaluationOrdinal === undefined
            ) {
              const cutoff = sample.beforeTick ? inputTime - 1n : inputTime;
              const seed = upstream?.initial;
              const seeded =
                historyBoundary >= 0n &&
                cutoff >= historyBoundary &&
                seed?.value === sample.value &&
                upstream.history.every(
                  ({ tick, value }) =>
                    BigInt(tick) > cutoff || value === sample.value,
                );
              // The reader supplies the last sample before the window. Its
              // timestamp lets equivalent held values share an earlier query.
              const historyCutoff = seeded
                ? seed.tick !== undefined &&
                  BigInt(seed.tick) <= historyBoundary
                  ? seed.tick
                  : historyBoundary.toString()
                : undefined;
              recordGap({
                signal: input.signal,
                bit,
                tick: inputTick,
                reason: "noChangeInWindow",
                value: sample.value,
                historyCutoff,
                use: { ...use, evidence: properties },
              });
            }
            const point = bit === undefined ? sample : { ...sample, bit };
            const key = JSON.stringify([
              nodeKey(input.signal, point),
              target,
              properties,
            ]);
            const previous = seenEdges.get(key);
            if (previous) {
              if (
                previous.assignment !== candidate.assignment &&
                !previous.alsoAssignments?.includes(candidate.assignment)
              )
                (previous.alsoAssignments ??= []).push(candidate.assignment);
              continue;
            }
            const source =
              edges.length < maxEdges ? add(input.signal, point) : undefined;
            if (source === undefined) {
              recordGap({
                signal: input.signal,
                bit,
                tick: sample.tick,
                value: sample.value,
                ...(sample.initialSample ? { initialSample: true } : {}),
                ...(sample.sampleOnly || sample.executionOnly
                  ? { sampleOnly: true as const }
                  : {}),
                ...(sample.orderAtTick === undefined
                  ? {}
                  : { orderAtTick: sample.orderAtTick }),
                use: { ...use, evidence: properties },
                reason: edges.length >= maxEdges ? "edgeBudget" : "nodeBudget",
              });
              continue;
            }
            const edge = {
              source,
              target,
              assignment: candidate.assignment,
              ...properties,
            };
            seenEdges.set(key, edge);
            edges.push(edge);
          }
        }
      }
    }
  }
  return graph(rootNodes);
}
