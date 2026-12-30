// SPDX-License-Identifier: MPL-2.0

import type { AssignmentValue, VideTrace } from "./rtl-trace";
import {
  evaluateGuard,
  evaluateTraceValue,
  partSelectWindow,
  resolvePackedPartSelection,
  resolvePackedSelection,
  traceInteger,
  type TraceOperand,
} from "./rtl-trace-values";

type Assignment = VideTrace["assignments"][number];
type TemporalInput = Assignment["inputs"][number];
export type SignalMap = ReadonlyMap<number, VideTrace["signals"][number]>;
type Range = readonly [number, number];

export interface LoopIndexCandidate {
  start: number;
  endExclusive: number;
  index: number;
  selection: "element" | "lane";
  targetRange?: Range;
  writeBits?: string;
}

export function constantOperand(signal: VideTrace["signals"][number] | undefined): TraceOperand | undefined {
  const value = signal?.parameterValue ?? signal?.instanceParameterValue ??
    signal?.packageParameterValue ?? signal?.enumValue;
  if (value) return { ...value, width: value.bits.length, range: signal?.packedRange };
}

function loopOperands(signals: SignalMap, counter: number, iteration: number) {
  const operand = {
    bits: iteration.toString(2).padStart(32, "0"), width: 32,
    signed: signals.get(counter)?.signed,
  };
  return (id: number): TraceOperand | undefined => {
    if (id === counter) return operand;
    return constantOperand(signals.get(id));
  };
}

function iterationRange(
  base: AssignmentValue,
  part: Assignment["targetIndexedPart"],
  range: Range,
  read: (id: number) => TraceOperand | undefined,
): Range | undefined {
  const evaluate = (value: AssignmentValue) => evaluateTraceValue(value, undefined, read);
  if (base.op === "packedIndexedSelect") {
    return resolvePackedSelection(base, evaluate)?.range;
  }
  if (base.op === "packedPartSelect") {
    const selected = resolvePackedPartSelection(base, evaluate);
    if (!selected || selected.empty || selected.before || selected.after) return;
    return selected.range;
  }
  const value = evaluate(base);
  if (!value) return;
  const window = partSelectWindow(range, value, part ?? { width: 1, ascendingIndices: true });
  if (!window || window.empty || window.before || window.after) return;
  const step = range[0] <= range[1] ? 1 : -1;
  return [range[0] + step * window.start, range[0] + step * (window.end - 1)];
}

function loopBounds(input: TemporalInput, assignment: Assignment, signals: SignalMap) {
  const index = input.loopIndex;
  if (!index) return;
  let bounds: { start: number; endExclusive: number };
  if ("endParameter" in index) {
    const { start, endParameter } = index;
    const parameter = signals.get(endParameter);
    if (!parameter || !assignment.inputs.some(item =>
      item.signal === endParameter && item.kind === "control")) return;
    const value = parameter.parameterValue ?? parameter.instanceParameterValue ?? parameter.packageParameterValue;
    const limit = value && traceInteger(value.bits, value.signed);
    if (limit === undefined || limit <= 0n || limit > 0x7fff_ffffn) return;
    bounds = { start, endExclusive: Number(limit) };
  } else bounds = index;
  if (!Number.isSafeInteger(bounds.start) || bounds.start < 0 ||
      !Number.isSafeInteger(bounds.endExclusive) || bounds.endExclusive <= bounds.start ||
      bounds.endExclusive > 0x7fff_ffff) return;
  return bounds;
}

export function possibleLoopIndexes(
  input: TemporalInput,
  assignment: Assignment,
  signals: SignalMap,
  element: number | undefined,
  bit: number | undefined,
  observedRange: Range | undefined,
): LoopIndexCandidate[] | undefined {
  const bounds = loopBounds(input, assignment, signals);
  if (!bounds) return;
  // A split FSDB fragment can be one row of a packed array. Validate
  // all iterations against the declaration, including the other rows.
  const range = signals.get(assignment.targets[0])?.packedRange ?? observedRange;
  const wordIndex = assignment.targetElementIndex;
  if (wordIndex?.op === "signal" && wordIndex.args === input.signal) {
    if (element === undefined || element < bounds.start || element >= bounds.endExclusive)
      return;
    const rhs = assignment.elementValue;
    const writeBits = !assignment.targetIndex && rhs?.op === "literal" && range &&
      rhs.args[0].length === Math.abs(range[0] - range[1]) + 1 ? rhs.args[0] : undefined;
    return [{ ...bounds, index: element, selection: "element", writeBits }];
  }
  const base = assignment.targetIndex;
  const part = assignment.targetIndexedPart;
  if (!base || !range) return;
  const width = part?.width ?? 1;
  if (!Number.isSafeInteger(width) || width < 1) return;
  const isCounter = (expr: AssignmentValue) => expr.op === "signal" && expr.args === input.signal;
  const isWidth = (expr: AssignmentValue) => expr.op === "literal" && traceInteger(...expr.args) === BigInt(width);
  // Direct selectors can be inverted without enumerating a large loop.
  const direct = width === 1 && isCounter(base) ||
    base.op === "binary" && base.args[0] === "multiply" &&
      (isCounter(base.args[1]) && isWidth(base.args[2]) || isCounter(base.args[2]) && isWidth(base.args[1]));
  let first = bounds.start;
  let last = bounds.endExclusive;
  if (direct && part?.ascendingIndices !== false) {
    if (width * first < Math.min(...range) ||
        width * last > Math.min(Math.max(...range) + 1, 0x8000_0000)) return;
    if (bit !== undefined) {
      first = Math.floor(bit / width);
      last = first + 1;
    }
  }
  if (first < bounds.start || last > bounds.endExclusive || last - first > 64) return;
  // For multidimensional or computed selectors require a complete, disjoint
  // mapping. A clipped or unknown write could alias another iteration.
  const candidates: LoopIndexCandidate[] = [];
  const spans: [number, number][] = [];
  for (let index = first; index < last; index++) {
    const targetRange = iterationRange(base, part, range, loopOperands(signals, input.signal, index));
    if (!targetRange) return;
    const low = Math.min(...targetRange);
    const high = Math.max(...targetRange);
    if (low < Math.min(...range) || high > Math.max(...range)) return;
    spans.push([low, high]);
    if (bit === undefined || (low <= bit && bit <= high)) {
      candidates.push({ ...bounds, index, selection: "lane", targetRange });
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  if (spans.some(([low], i) => i > 0 && low <= spans[i - 1][1])) return;
  return candidates.length ? candidates : undefined;
}

// A lane write selects part of the output. A bitwise accumulator may read
// every lane for the same output bit, so retain all such iterations.
export function staticLoopWrites(assignment: Assignment, signals: SignalMap) {
  if (assignment.targets.length !== 1 ||
      assignment.targetElementIndex || assignment.targetRange) return;
  const input = assignment.inputs.find(item => item.loopIndex);
  if (!input || !signals.get(input.signal)?.proceduralLoopVariable ||
      assignment.inputs.some(item => item.loopIndex && item.signal !== input.signal)) return;
  if (!assignment.targetIndex) {
    const { value, targets: [target] } = assignment;
    if (value?.op !== "binary" || assignment.kind !== "blocking" ||
        assignment.targetField || assignment.guards?.length) return;
    const [operator, prior] = value.args;
    if ((operator !== "bitOr" && operator !== "bitAnd" && operator !== "bitXor") ||
        prior.op !== "signal" || prior.args !== target) return;
    const range = signals.get(target)?.packedRange;
    const bounds = loopBounds(input, assignment, signals);
    if (!range || !bounds || bounds.endExclusive - bounds.start > 256) return;
    const iterations = [];
    for (let index = bounds.start; index < bounds.endExclusive; index++)
      iterations.push({ range, read: loopOperands(signals, input.signal, index) });
    return { iterations, reduction: { ...bounds, counter: input.signal, operator } };
  }
  const candidates = possibleLoopIndexes(input, assignment, signals, undefined, undefined, undefined);
  if (!candidates) return;
  const lanes = [];
  for (const candidate of candidates) {
    if (!candidate.targetRange) return;
    const read = loopOperands(signals, input.signal, candidate.index);
    const excluded = assignment.guards?.some(guard => {
      if (!guard.expression) return false;
      const value = evaluateGuard(guard.expression, read);
      return (value === 0 || value === 1) && (value === 1) !== guard.takenWhenTrue;
    });
    if (!excluded) lanes.push({ range: candidate.targetRange, read });
  }
  return { iterations: lanes };
}

// The selected target bit may have exactly one legal loop iteration. Reuse
// that constraint for RHS and guard selects without recording it as a sample.
export function selectedLoopLane(
  assignment: Assignment,
  signals: SignalMap,
  observations: ReadonlyMap<number, unknown>,
  bit: number,
  range: Range | undefined,
) {
  const checked = new Set<number>();
  for (const input of assignment.inputs) {
    if (!input.loopIndex || checked.has(input.signal) || observations.has(input.signal)) continue;
    checked.add(input.signal);
    const candidates = possibleLoopIndexes(input, assignment, signals, undefined, bit, range);
    if (candidates?.length !== 1 || !candidates[0].targetRange) continue;
    return {
      signal: input.signal,
      candidate: candidates[0],
      range: candidates[0].targetRange,
      read: loopOperands(signals, input.signal, candidates[0].index),
    };
  }
}
