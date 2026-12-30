// SPDX-License-Identifier: MPL-2.0

import type { IndexedPartSelect, Signal } from "./shared/protocol";
import {
  traceFeedback,
  type AssignmentValue,
  type GuardExpression,
  type TraceDirection,
  type VideTrace,
} from "./rtl-trace";
import { tracePackedSelection } from "./rtl-trace-observations";
import { constantOperand, staticLoopWrites, type SignalMap } from "./rtl-trace-loops";
import { packedCoordinateSelectionWidth } from "./wave-compare-project";
import {
  caseEntryOperandIds,
  convertTracePortValue,
  evaluateTraceValue,
  isTraceArithmetic,
  resolvePackedPartSelection,
  resolvePackedSelection,
  traceInteger,
  traceValueShapes,
  type TraceOperand,
} from "./rtl-trace-values";

type Assignment = VideTrace["assignments"][number];
type Range = readonly [number, number];
type IntegerRange = readonly [bigint, bigint];
type IntegerRanges = { ranges: IntegerRange[]; exact: boolean };
type PackedInterval = [number, number];
type Demand = { signal: number; bit?: number };
type Reads = Map<number, Set<number>>;
type Relation = { assignment: number; source: number; target: number };

function contains([left, right]: Range, bit: number) {
  return Math.min(left, right) <= bit && bit <= Math.max(left, right);
}

// Separate gates on disjoint fixed bits do not compete for the same net
// value. An overlapping pin, variable target or unresolved device prevents
// treating the vector as a collection of independent scalar outputs.
export function gateDriversByBit(drivers: readonly Assignment[]) {
  if (!drivers.length || drivers[0].kind !== "primitive") return;
  const pins = new Map<number, Assignment>();
  for (const driver of drivers) {
    const range = driver.targetRange;
    if (driver.kind !== "primitive" || !driver.delayFreeContinuous || !driver.value ||
        driver.hasUnresolvedOperands || driver.targets.length !== 1 || driver.targetIndex ||
        driver.targetElementIndex || driver.targetCoordinates?.length || driver.targetField ||
        !range || range[0] !== range[1] || pins.has(range[0])) return;
    pins.set(range[0], driver);
  }
  return pins;
}

function indexFromRight([left, right]: Range, slot: number) {
  return right + (left >= right ? slot : -slot);
}

function integerRange(width: number, signed: boolean | undefined): IntegerRange {
  const signBit = 1n << BigInt(width - 1);
  return [signed === false ? 0n : -signBit,
    signed === true ? signBit - 1n : 2n * signBit - 1n];
}

function wrapIntegerRange(
  [first, last]: IntegerRange,
  width: number,
  signed: boolean,
): IntegerRange[] {
  const [minimum, maximum] = integerRange(width, signed);
  const span = last - first;
  if (span >= maximum - minimum) return [[minimum, maximum]];
  const fit = signed ? BigInt.asIntN : BigInt.asUintN;
  const start = fit(width, first);
  const end = start + span;
  return end <= maximum
    ? [[start, end]]
    : [[minimum, fit(width, last)], [start, maximum]];
}

function mergeIntegerRanges(ranges: IntegerRange[], exact: boolean): IntegerRanges {
  ranges.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  const merged: IntegerRange[] = [];
  for (const [first, last] of ranges) {
    const previous = merged.at(-1);
    if (!previous || first > previous[1] + 1n) merged.push([first, last]);
    else if (last > previous[1]) merged[merged.length - 1] = [previous[0], last];
  }
  // Bound the cost of composing ranges for nested expressions.
  if (merged.length <= 4) return { ranges: merged, exact };
  return { ranges: [[merged[0][0], merged.at(-1)![1]]], exact: false };
}

export function flattenCoordinateRanges(
  dimensions: [number, number][],
  selectors: IntegerRange[][],
  part?: IndexedPartSelect,
): PackedInterval[] | undefined {
  const limit = 4096;
  let stride = packedCoordinateSelectionWidth(dimensions, selectors.length);
  let intervals: PackedInterval[] = [[0, stride]];
  for (let axis = selectors.length - 1; axis >= 0; axis--) {
    const [left, right] = dimensions[axis];
    const min = BigInt(Math.min(left, right));
    const max = BigInt(Math.max(left, right));
    const extension = part && axis === selectors.length - 1 ? BigInt(part.width - 1) : 0n;
    const next: PackedInterval[] = [];
    for (const [first, last] of selectors[axis]) {
      const firstBit = part?.ascendingIndices ? first : first - extension;
      const lastBit = part?.ascendingIndices ? last + extension : last;
      const low = firstBit < min ? min : firstBit;
      const high = lastBit > max ? max : lastBit;
      if (low > high) continue;
      const begin = Number(left >= right ? low - min : max - high);
      const end = Number(left >= right ? high - min : max - low) + 1;
      if (intervals.length === 1 && intervals[0][0] === 0 && intervals[0][1] === stride) {
        next.push([begin * stride, end * stride]);
        continue;
      }
      if (next.length + (end - begin) * intervals.length > limit) return;
      for (let index = begin; index < end; index++)
        for (const [start, stop] of intervals)
          next.push([index * stride + start, index * stride + stop]);
    }
    if (!next.length) return [];
    intervals = next;
    stride *= Math.abs(left - right) + 1;
  }
  return intervals;
}

export function directPortValue(
  assignment: Pick<
    Assignment,
    "kind" | "port" | "inputs" | "targets" | "hasUnresolvedOperands"
  >,
) {
  const { port, inputs } = assignment;
  if (
    assignment.kind !== "port" ||
    !port ||
    assignment.hasUnresolvedOperands ||
    inputs.length !== 1 ||
    inputs[0].kind !== "data" ||
    assignment.targets.length !== 1 ||
    port.fromField ||
    port.toField ||
    port.expression ||
    port.indexSignal !== undefined ||
    port.indexSignals?.length ||
    port.indexedPart
  )
    return;
  const { signal } = inputs[0];
  const range =
    port.fromBit === undefined
      ? port.fromRange
      : ([port.fromBit, port.fromBit] as const);
  const value: AssignmentValue = range
    ? { op: "select", args: [signal, ...range] }
    : { op: "signal", args: signal };
  return convertTracePortValue(value, port.conversion);
}

export function hasPackedSelection(
  value: AssignmentValue | undefined,
  multidimensionalOnly = false,
): boolean {
  switch (value?.op) {
    case "select":
    case "boundSelect":
    case "scopedSelect":
    case "slice":
    case "bitSelect":
    case "indexedPartSelect":
      return !multidimensionalOnly;
    case "packedCoordinateSelect":
    case "packedIndexedSelect":
    case "packedBoundSelect":
    case "packedPartSelect":
      return true;
    case "concat":
    case "boundRepeat":
      return value.args.some(part => hasPackedSelection(part, multidimensionalOnly));
    case "caseMatch":
    case "membership":
      return hasPackedSelection(value.args[0], multidimensionalOnly) ||
        value.args[1].some(pair => pair.some(part => hasPackedSelection(part, multidimensionalOnly)));
    case "repeat":
    case "unary":
      return hasPackedSelection(value.args[1], multidimensionalOnly);
    case "binary":
      return (
        !multidimensionalOnly && (value.args[0] === "shiftLeft" ||
        value.args[0] === "shiftRight" ||
        value.args[0] === "arithmeticShiftRight") ||
        hasPackedSelection(value.args[1], multidimensionalOnly) ||
        hasPackedSelection(value.args[2], multidimensionalOnly)
      );
    case "conditional":
      return !multidimensionalOnly || value.args.some(part => hasPackedSelection(part, true));
    case "cast":
      return hasPackedSelection(value.args[3], multidimensionalOnly);
    default:
      return false;
  }
}

export function packedIndexAnalysis(
  rangeOf: (id: number) => Range | undefined,
  signedness: (id: number) => boolean | undefined,
) {
  const shape = traceValueShapes((id) => {
    const range = rangeOf(id);
    return (
      range && {
        width: Math.abs(range[0] - range[1]) + 1,
        signed: signedness(id),
      }
    );
  });
  const constants = new Map<
    AssignmentValue,
    ReturnType<typeof evaluateTraceValue>
  >();
  const indexRanges = new Map<AssignmentValue, Map<string, IntegerRanges>>();
  function constantValue(value: AssignmentValue) {
    if (!constants.has(value))
      constants.set(
        value,
        evaluateTraceValue(value, undefined, () => undefined),
      );
    return constants.get(value);
  }

  function possibleRanges(
    node: AssignmentValue,
    width: number,
    signed: boolean | undefined,
  ): IntegerRanges {
    const cached = indexRanges.get(node) ?? new Map<string, IntegerRanges>();
    const key = width + ":" + signed;
    const previous = cached.get(key);
    if (previous) return previous;
    const ranges = calculateRanges(node, width, signed);
    cached.set(key, ranges);
    indexRanges.set(node, cached);
    return ranges;
  }

  function calculateRanges(
    node: AssignmentValue,
    width: number,
    signed: boolean | undefined,
  ): IntegerRanges {
    const type = shape(node);
    const full = { ranges: [integerRange(width, signed)], exact: false };
    if (!type || signed === undefined) return full;
    if (type.width === width && type.signed === signed) {
      const constant = constantValue(node);
      if (constant) {
        const value = traceInteger(constant.bits, signed);
        return { ranges: value === undefined ? [] : [[value, value]], exact: true };
      }
    }
    switch (node.op) {
      case "signal":
        return { ranges: [integerRange(Math.min(type.width, width), signed)], exact: true };
      case "select": {
        const [id, left, right] = node.args;
        const range = rangeOf(id);
        const exact = !!range && contains(range, left) && contains(range, right) &&
          (left === right || (left < right) === (range[0] < range[1]));
        return { ranges: [integerRange(Math.min(type.width, width), signed)], exact };
      }
      case "slice":
      case "bitSelect":
      case "indexedPartSelect":
        return { ranges: [integerRange(Math.min(type.width, width), signed)], exact: false };
      case "unsignedBit": {
        const value = node.args ? 1n : 0n;
        return { ranges: [[value, value]], exact: true };
      }
      case "literal": {
        if (/[xz]/i.test(node.args[0])) return { ranges: [], exact: true };
        const value = traceInteger(node.args[0], signed);
        return value === undefined ? full : {
          ranges: wrapIntegerRange([value, value], width, signed), exact: true,
        };
      }
      case "cast": {
        const [, , twoState, child] = node.args;
        const childType = shape(child);
        // Unknown bits can become zero during a two-state conversion.
        if (!childType || twoState)
          return { ranges: [integerRange(Math.min(type.width, width), signed)], exact: false };
        const input = possibleRanges(child, Math.max(type.width, childType.width), childType.signed);
        return mergeIntegerRanges(input.ranges.flatMap(range =>
          wrapIntegerRange(range, Math.min(type.width, width), signed)), input.exact);
      }
      case "binary": {
        const [op, left, right] = node.args;
        if (op !== "add" && op !== "subtract") return full;
        const lhs = possibleRanges(left, width, signed);
        const rhs = possibleRanges(right, width, signed);
        const singleton = (ranges: IntegerRange[]) =>
          ranges.length === 1 && ranges[0][0] === ranges[0][1];
        const ranges: IntegerRange[] = [];
        for (const [lhsFirst, lhsLast] of lhs.ranges)
          for (const [rhsFirst, rhsLast] of rhs.ranges) {
            const result: IntegerRange = op === "add"
              ? [lhsFirst + rhsFirst, lhsLast + rhsLast]
              : [lhsFirst - rhsLast, lhsLast - rhsFirst];
            ranges.push(...wrapIntegerRange(result, width, signed));
          }
        // A single varying operand avoids assuming independence between signals.
        return mergeIntegerRanges(ranges, lhs.exact && rhs.exact &&
          (!ranges.length || singleton(lhs.ranges) || singleton(rhs.ranges)));
      }
      default:
        return full;
    }
  }

  function selectorRanges(node: AssignmentValue, exact = false) {
    const type = shape(node);
    if (!type) return;
    const result = possibleRanges(node, type.width, type.signed);
    if (!exact || result.exact) return result.ranges;
  }

  function collectReads(node: AssignmentValue, reads: Map<number, Range[]>): boolean {
    if (constantValue(node)) return true;
    switch (node.op) {
      case "signal":
      case "unsignedLookup":
      case "select": {
        const id = node.op === "signal" ? node.args : node.args[0];
        const range = rangeOf(id);
        if (!range) return false;
        const bounds: Range = node.op === "select" ? [node.args[1], node.args[2]] : range;
        const spans = reads.get(id) ?? [];
        spans.push(bounds);
        reads.set(id, spans);
        return true;
      }
      case "cast":
        return collectReads(node.args[3], reads);
      case "binary": {
        const [operator, left, right] = node.args;
        return (operator === "add" || operator === "subtract") &&
          collectReads(left, reads) && collectReads(right, reads);
      }
      default:
        return false;
    }
  }

  function coordinateRanges(
    selectors: AssignmentValue[],
    dimensions: [number, number][],
    part?: IndexedPartSelect,
  ): PackedInterval[] | undefined {
    if (!selectors.length || selectors.length > dimensions.length ||
        (part && (!Number.isSafeInteger(part.width) || part.width < 1)) ||
        dimensions.some(range => !range.every(Number.isSafeInteger)) ||
        !Number.isSafeInteger(packedCoordinateSelectionWidth(dimensions, 0))) return;
    const spans = new Map<number, Range[]>();
    let overlapping = false;
    for (const selector of selectors) {
      const reads = new Map<number, Range[]>();
      if (!collectReads(selector, reads)) return;
      for (const [id, ranges] of reads) {
        const previous = spans.get(id) ?? [];
        overlapping ||= ranges.some(range => previous.some(other =>
          Math.max(Math.min(...range), Math.min(...other)) <=
          Math.min(Math.max(...range), Math.max(...other))));
        spans.set(id, [...previous, ...ranges]);
      }
    }
    const starts = selectors.map(selector => selectorRanges(selector, true));
    if (!overlapping && starts.every(range => range !== undefined))
      return flattenCoordinateRanges(dimensions, starts, part);

    // Evaluate jointly when a bit contributes to more than one index.
    const operands = new Map<number, TraceOperand>();
    const readBits: { id: number; offset: number }[] = [];
    for (const [id, ranges] of spans) {
      const range = rangeOf(id)!;
      const positions = new Set<number>();
      for (const span of ranges) {
        if (!contains(range, span[0]) || !contains(range, span[1])) return;
        for (let bit = Math.min(...span); bit <= Math.max(...span); bit++) {
          positions.add(Math.abs(bit - range[0]));
          if (readBits.length + positions.size > 4) return;
        }
      }
      const width = Math.abs(range[1] - range[0]) + 1;
      if (width > 4096) return;
      operands.set(id, { range, width, signed: signedness(id) });
      for (const offset of positions) readBits.push({ id, offset });
    }
    const intervals = new Map<number, PackedInterval>();
    const states = "01xz";
    for (let pattern = 0; pattern < 4 ** readBits.length; pattern++) {
      const bits = new Map(Array.from(operands, ([id, operand]) => [id, Array<string>(operand.width).fill("0")]));
      for (const [bit, { id, offset }] of readBits.entries())
        bits.get(id)![offset] = states[(pattern >> (2 * bit)) & 3];
      for (const [id, operand] of operands) operand.bits = bits.get(id)!.join("");
      const indices = selectors.map(selector => evaluateTraceValue(selector, undefined, id => operands.get(id)));
      if (indices.some(value => value && /[xz]/i.test(value.bits))) continue;
      const point = indices.map(value => value && traceInteger(value.bits, value.signed));
      if (!point.every(index => index !== undefined)) return;
      const ranges = flattenCoordinateRanges(dimensions, point.map(index => [[index, index]]), part);
      if (!ranges) return;
      for (const [start, end] of ranges)
        intervals.set(start, [start, Math.max(end, intervals.get(start)?.[1] ?? end)]);
    }
    return [...intervals.values()];
  }

  return { shape, constantValue, selectorRanges, coordinateRanges };
}

// Negation preserves the bits read by a guard. A logical operation on the
// value requests its truth dependencies even when the value is a packed bus.
export function guardReadExpression(guard: GuardExpression): AssignmentValue {
  switch (guard.op) {
    case "not":
      return guardReadExpression(guard.args);
    case "and":
    case "or":
      return {
        op: "binary",
        args: [
          guard.op,
          guardReadExpression(guard.args[0]),
          guardReadExpression(guard.args[1]),
        ],
      };
    case "value":
    case "signal":
      return {
        op: "binary",
        args: [
          "or",
          guard.op === "signal"
            ? { op: "signal", args: guard.args }
            : guard.args,
          { op: "literal", args: ["0", false] },
        ],
      };
  }
}

export function packedDependencies(
  rangeOf: (id: number) => Range | undefined,
  signedness: (id: number) => boolean | undefined,
  structural = false,
) {
  const { shape, constantValue, selectorRanges } = packedIndexAnalysis(rangeOf, signedness);
  const selectorStarts = new Map<AssignmentValue, ReadonlySet<bigint> | undefined>();
  type PackedSelect = Extract<AssignmentValue, { op: "packedIndexedSelect" | "packedPartSelect" }>;
  type PackedWindow = { range?: Range; empty?: boolean; after?: number };
  const packedWindows = new Map<PackedSelect, PackedWindow[] | undefined>();
  return function dependencies(
    assignment: Parameters<typeof directPortValue>[0] &
      Pick<Assignment, "value" | "unresolvedControlOnly" | "targetIndex" | "targetIndexedPart">,
    ordinal: number,
    resolveSelector?: (
      selector: AssignmentValue,
      use: "index" | "packedIndex" | "shift" | "condition",
    ) => ReturnType<typeof evaluateTraceValue>,
    targetWidth?: number,
    spendStructuralWork?: (count: number) => boolean,
    observedBits?: {
      visit(expression: AssignmentValue, slot: number, width: number): boolean;
      read(signal: number, bit: number, selection?: Range | "declaration"): void;
      value?(expression: AssignmentValue, width: number): string | undefined;
      zeroDivisor?(operator: "divide" | "modulo"): void;
    },
  ) {
    const value = assignment.value ?? directPortValue(assignment);
    if (
      !value ||
      (assignment.hasUnresolvedOperands && !assignment.unresolvedControlOnly) ||
      (assignment.targetIndex && !structural) ||
      assignment.targets.length !== 1
    )
      return;
    const reads = new Map<number, Set<number>>();
    const spend = (count: number) => spendStructuralWork?.(count) ?? true;
    let arithmeticBits = 4096;
    function record(signal: number, index: number, selection?: Range | "declaration") {
      const indices = reads.get(signal) ?? new Set<number>();
      indices.add(index);
      reads.set(signal, indices);
      observedBits?.read(signal, index, selection);
    }
    function visitLanes(operand: AssignmentValue, width: number, signed: boolean | undefined): boolean {
      if (structural && !spend(width)) return false;
      for (let bit = 0; bit < width; bit++)
        if (!visit(operand, bit, signed, width)) return false;
      return true;
    }
    function visitTruth(operand: AssignmentValue): boolean {
      if (operand.op === "binary" && ["equal", "notEqual", "caseEqual", "caseNotEqual",
        "less", "lessEqual", "greater", "greaterEqual"].includes(operand.args[0])) {
        return visitTruth(operand.args[1]) && visitTruth(operand.args[2]);
      }
      const type = shape(operand);
      return !!type && visitLanes(operand, type.width, type.signed);
    }
    function possibleStarts(index: AssignmentValue): ReadonlySet<bigint> | undefined {
      if (selectorStarts.has(index)) return selectorStarts.get(index);
      const operands = new Map<number, TraceOperand>();
      let width = 0;
      for (const id of reads.keys()) {
        const range = rangeOf(id);
        if (!range) return;
        const bits = Math.abs(range[0] - range[1]) + 1;
        width += bits;
        if (width > 4) {
          selectorStarts.set(index, undefined);
          return;
        }
        operands.set(id, { range, width: bits, signed: signedness(id) });
      }
      const patternCount = 4 ** width;
      if (!spend(patternCount)) return;
      // Include X and Z because a two-state cast can turn either into a valid index.
      const states = "01xz";
      const starts = new Set<bigint>();
      for (let pattern = 0; pattern < patternCount; pattern++) {
        let remaining = pattern;
        for (const operand of operands.values()) {
          let bits = "";
          for (let bit = 0; bit < operand.width; bit++) {
            bits = states[remaining & 3] + bits;
            remaining >>= 2;
          }
          operand.bits = bits;
        }
        const value = evaluateTraceValue(index, undefined, id => operands.get(id));
        if (value && /[xz]/i.test(value.bits)) continue;
        const start = value && traceInteger(value.bits, value.signed);
        if (start === undefined) {
          selectorStarts.set(index, undefined);
          return;
        }
        starts.add(start);
      }
      selectorStarts.set(index, starts);
      return starts;
    }
    function packedSelectors(node: PackedSelect) {
      return node.op === "packedIndexedSelect"
        ? node.args[1] : [...node.args[1], node.args[3]];
    }
    function structuralWindows(node: PackedSelect) {
      const selectors = packedSelectors(node);
      if (!selectors.every(visitTruth)) return;
      if (packedWindows.has(node)) return packedWindows.get(node);
      const operands = new Map<number, TraceOperand>();
      let count = 0;
      for (const selector of selectors) {
        const ids = caseEntryOperandIds(selector, true);
        if (!ids) return;
        for (const id of ids) {
          if (operands.has(id)) continue;
          const range = rangeOf(id);
          if (!range) return;
          const width = Math.abs(range[0] - range[1]) + 1;
          count += width;
          if (count > 4) {
            packedWindows.set(node, undefined);
            return;
          }
          operands.set(id, { range, width, signed: signedness(id) });
        }
      }
      const combinations = 4 ** count;
      if (!spend(combinations)) return;
      const windows = new Map<string, PackedWindow>();
      for (let pattern = 0; pattern < combinations; pattern++) {
        let digits = pattern;
        for (const operand of operands.values()) {
          let bits = "";
          for (let bit = 0; bit < operand.width; bit++) {
            bits = "01xz"[digits % 4] + bits;
            digits = Math.floor(digits / 4);
          }
          operand.bits = bits;
        }
        const read = (selector: AssignmentValue) => evaluateTraceValue(selector, undefined, id => operands.get(id));
        const window = node.op === "packedIndexedSelect"
          ? resolvePackedSelection(node, read) : resolvePackedPartSelection(node, read);
        if (!window) return;
        if (window.range) windows.set(JSON.stringify(window), window);
      }
      const result = [...windows.values()];
      packedWindows.set(node, result);
      return result;
    }
    function visit(
      node: AssignmentValue,
      slot: number,
      signed: boolean | undefined,
      width: number,
      wholeShiftOperand = false,
    ): boolean {
      if (observedBits && !observedBits.visit(node, slot, width)) return true;
      const type = shape(node);
      if (!type) return false;
      const contextSized =
        node.op === "binary" ||
        node.op === "conditional" ||
        (node.op === "unary" && node.args[0] === "bitNot");
      if (slot >= type.width && !type.fill && !contextSized) {
        if (signed === false) return true;
        if (signed === undefined) return false;
        slot = type.width - 1;
      }
      switch (node.op) {
        case "signal": {
          const range = rangeOf(node.args);
          if (!range) return false;
          record(node.args, indexFromRight(range, slot), wholeShiftOperand ? "declaration" : undefined);
          return true;
        }
        case "unsignedLookup": {
          const id = node.args[0];
          const range = rangeOf(id);
          if (!range || Math.abs(range[0] - range[1]) >= 4096) return false;
          for (let bit = 0; bit <= Math.abs(range[0] - range[1]); bit++)
            record(id, indexFromRight(range, bit), "declaration");
          return true;
        }
        case "select": {
          const [id, left, right] = node.args;
          record(id, indexFromRight([left, right], slot), [left, right]);
          return true;
        }
        case "packedIndexedSelect":
        case "packedPartSelect": {
          const read = (selector: AssignmentValue) =>
            constantValue(selector) ?? resolveSelector?.(selector, "packedIndex");
          const selected = node.op === "packedIndexedSelect"
            ? resolvePackedSelection(node, read) : resolvePackedPartSelection(node, read);
          const windows: PackedWindow[] | undefined = selected ? [selected] :
            structural ? structuralWindows(node) : undefined;
          if (!windows) return false;
          for (const { range, after } of windows) {
            if (!range) continue;
            const bit = range[1] + slot - (after ?? 0);
            if (bit >= range[1] && bit <= range[0]) record(node.args[0], bit);
          }
          return true;
        }
        case "slice": {
          const input = shape(node.args[0]);
          return (
            !!input &&
            visit(node.args[0], slot + node.args[2], input.signed, input.width)
          );
        }
        case "bitSelect":
        case "indexedPartSelect": {
          const [id, index] = node.args;
          const range = rangeOf(id);
          if (!range) return false;
          const resolved =
            constantValue(index) ?? resolveSelector?.(index, "index");
          const up = node.op === "bitSelect" || node.args[2].ascendingIndices;
          const leftToRight = range[0] <= range[1];
          const lastOffset =
            leftToRight === up ? (type.width - 1) * (up ? 1 : -1) : 0;
          const offset = BigInt(lastOffset + slot * (leftToRight ? -1 : 1));
          if (resolved) {
            const start = traceInteger(resolved.bits, resolved.signed);
            if (start === undefined) return structural && /[xz]/i.test(resolved.bits);
            const selected = start + offset;
            if (selected >= BigInt(Math.min(...range)) &&
                selected <= BigInt(Math.max(...range)))
              record(id, Number(selected), constantValue(index) ? undefined : "declaration");
            return true;
          }
          if (!structural) return false;
          const ranges = selectorRanges(index);
          if (!ranges || !visitTruth(index)) return false;
          const starts = index.op === "signal" ? undefined : possibleStarts(index);
          if (starts) {
            for (const start of starts) {
              const selected = start + offset;
              if (selected >= BigInt(Math.min(...range)) && selected <= BigInt(Math.max(...range)))
                record(id, Number(selected));
            }
            return true;
          }
          for (const [low, high] of ranges) {
            const first = Math.max(Math.min(...range), Number(low + offset));
            const last = Math.min(Math.max(...range), Number(high + offset));
            if (last < first) continue;
            if (!spend(last - first + 1)) return false;
            for (let bit = first; bit <= last; bit++) record(id, bit);
          }
          return true;
        }
        case "concat":
          for (let index = node.args.length - 1; index >= 0; index--) {
            const part = node.args[index];
            const member = shape(part);
            if (!member) return false;
            if (slot < member.width)
              return visit(part, slot, member.signed, member.width);
            slot -= member.width;
          }
          return false;
        case "repeat": {
          const member = shape(node.args[1]);
          return (
            !!member &&
            visit(
              node.args[1],
              slot % member.width,
              member.signed,
              member.width,
            )
          );
        }
        case "unary":
          if (node.args[0] === "clog2") return visitTruth(node.args[1]);
          if (node.args[0] === "reduceOr" || node.args[0] === "reduceAnd" || node.args[0] === "reduceXor")
            return slot > 0 || visitTruth(node.args[1]);
          return (
            node.args[0] === "bitNot" &&
            visit(node.args[1], slot, signed, width)
          );
        case "binary": {
          const [op, left, right] = node.args;
          if (op === "and" || op === "or")
            return slot > 0 || (visitTruth(left) && visitTruth(right));
          if (observedBits && isTraceArithmetic(op)) {
            if ((op === "divide" || op === "modulo") &&
                /^[01]+$/.test(observedBits.value?.(left, width) ?? "") &&
                /^0+$/.test(observedBits.value?.(right, width) ?? "")) {
              observedBits.zeroDivisor?.(op);
              return true;
            }
            return visitLanes(left, width, signed) && visitLanes(right, width, signed);
          }
          // An X/Z anywhere in an arithmetic operand can affect even its
          // low result bit. Keep all bits of the selected word, without
          // pulling in sibling counters through a feedback path.
          if (!structural && isTraceArithmetic(op) && hasPackedSelection(node, true)) {
            arithmeticBits -= 2 * width;
            if (arithmeticBits < 0) return false;
            return visitLanes(left, width, signed) && visitLanes(right, width, signed);
          }
          if (structural && (op === "add" || op === "subtract")) {
            if (!spend(slot + 1)) return false;
            for (let bit = 0; bit <= slot; bit++)
              if (!visit(left, bit, signed, width) ||
                  !visit(right, bit, signed, width)) return false;
            return true;
          }
          if (
            op === "shiftLeft" ||
            op === "shiftRight" ||
            op === "arithmeticShiftRight"
          ) {
            const amount = (
              constantValue(right) ?? resolveSelector?.(right, "shift")
            )?.bits;
            const shiftLeft = op === "shiftLeft";
            const arithmetic = op === "arithmeticShiftRight";
            const visitAtShift = (offset: number): boolean => {
              const source = shiftLeft ? slot - offset : slot + offset;
              if (source < 0) return true;
              if (source < width) return visit(left, source, signed, width, true);
              if (!arithmetic || signed === false) return true;
              return signed === true && visit(left, width - 1, signed, width, true);
            };
            if (amount !== undefined) {
              if (/[xz]/.test(amount))
                return !observedBits || visitTruth(right);
              const shift = BigInt("0b" + amount);
              return visitAtShift(shift >= BigInt(width) ? width : Number(shift));
            }
            if (!structural) return false;
            const shiftType = shape(right);
            if (!shiftType || !visitTruth(right)) return false;
            // Once the shift fills this lane, greater amounts have the same effect.
            const limit = shiftLeft ? slot : width - slot - (arithmetic ? 1 : 0);
            const maximum = integerRange(shiftType.width, false)[1];
            const last = maximum > BigInt(limit) ? limit : Number(maximum);
            if (!spend(last + 1)) return false;
            for (let offset = 0; offset <= last; offset++)
              if (!visitAtShift(offset)) return false;
            return true;
          }
          return (
            ["bitAnd", "bitOr", "bitXor"].includes(op) &&
            visit(left, slot, signed, width) &&
            visit(right, slot, signed, width)
          );
        }
        case "conditional": {
          const [condition, yes, no] = node.args;
          const test = (
            constantValue(condition) ??
            resolveSelector?.(condition, "condition")
          )?.bits;
          // An unordered select still fixes the lane within each mux arm.
          // Falling back to the entire operand can pull every unrelated
          // lane of the same packed array into a feedback trace.
          if (test === undefined)
            return (
              (structural || (assignment.kind === "continuous" && !!resolveSelector && !observedBits)) &&
              visitTruth(condition) &&
              visit(yes, slot, signed, width) &&
              visit(no, slot, signed, width)
            );
          if (test.includes("1")) return visit(yes, slot, signed, width);
          if (/[xz]/.test(test) && observedBits?.value) {
            const yesBit = observedBits.value(yes, width)?.at(-1 - slot);
            const noBit = observedBits.value(no, width)?.at(-1 - slot);
            // An unknown condition can change this bit if at least one arm
            // supplies a known value and the arm values differ.
            if (yesBit === undefined || noBit === undefined) return false;
            if (yesBit !== noBit && (assignment.kind === "primitive" || /[01]/.test(yesBit + noBit)) &&
                !visitTruth(condition))
              return false;
          }
          return (
            visit(no, slot, signed, width) &&
            (!/[xz]/.test(test) || visit(yes, slot, signed, width))
          );
        }
        case "cast": {
          const member = shape(node.args[3]);
          return (
            !!member &&
            visit(
              node.args[3],
              slot,
              member.signed,
              Math.max(type.width, member.width),
            )
          );
        }
        case "literal":
        case "unsignedBit":
        case "fillBit":
        case "fillUnknown":
          return true;
        default:
          return false;
      }
    }
    const result = shape(value);
    if (!result) return;
    const index = assignment.targetIndex;
    if (index?.op === "packedIndexedSelect" || index?.op === "packedPartSelect") {
      const windows = structuralWindows(index);
      const type = shape(index);
      if (!windows || !type) return;
      let reachesBit = false;
      for (const { range, after } of windows) {
        if (!range || ordinal < range[1] || ordinal > range[0]) continue;
        reachesBit = true;
        if (!visit(value, ordinal - range[1] + (after ?? 0), result.signed, Math.max(type.width, result.width))) return;
      }
      if (!reachesBit) return null;
    } else if (index) {
      const range = rangeOf(assignment.targets[0]);
      if (!range || index.op === "packedCoordinateSelect")
        return;
      const partWidth = assignment.targetIndexedPart?.width ?? 1;
      const up = assignment.targetIndexedPart?.ascendingIndices ?? true;
      const leftToRight = range[0] <= range[1];
      const rightOffset = leftToRight === up ? (partWidth - 1) * (up ? 1 : -1) : 0;
      const bit = BigInt(indexFromRight(range, ordinal) - rightOffset);
      const constant = constantValue(index);
      const start = constant && traceInteger(constant.bits, constant.signed);
      if (constant && start === undefined)
        return /[xz]/i.test(constant.bits) ? null : undefined;
      const ranges: IntegerRange[] | undefined = start === undefined
        ? selectorRanges(index) : [[start, start]];
      if (!ranges) return;
      const slots = ranges.flatMap(([low, high]) => {
        const first = leftToRight ? low - bit : bit - high;
        const last = leftToRight ? high - bit : bit - low;
        const begin = Math.max(0, Number(first));
        const end = Math.min(partWidth - 1, Number(last));
        return begin <= end ? [[begin, end]] : [];
      });
      if (!slots.length) return null;
      if (!constant && !visitTruth(index)) return;
      const starts = !constant && index.op !== "signal"
        ? possibleStarts(index)
        : undefined;
      const width = Math.max(partWidth, result.width);
      let reachable = false;
      for (const [begin, end] of slots) {
        if (!spend(end - begin + 1)) return;
        for (let slot = begin; slot <= end; slot++) {
          const start = bit + BigInt(leftToRight ? slot : -slot);
          if (starts && !starts.has(start)) continue;
          reachable = true;
          if (!visit(value, slot, result.signed, width)) return;
        }
      }
      if (!reachable) return null;
    } else if (!visit(
      value,
      ordinal,
      result.signed,
      Math.max(targetWidth ?? result.width, result.width),
    )) return;
    const dataInputs = new Set(
      assignment.inputs
        .filter(({ kind }) =>
          kind === "data" || ((structural || assignment.kind === "primitive") && kind === "control"),
        )
        .map(({ signal }) => signal),
    );
    if ([...reads.keys()].every((signal) => dataInputs.has(signal)))
      return reads;
  };
}

function loopReads(
  dependencies: ReturnType<typeof packedDependencies>,
  assignment: Assignment,
  writes: NonNullable<ReturnType<typeof staticLoopWrites>>,
  bit: number,
) {
  const combined: Reads = new Map();
  for (const { range, read } of writes.iterations) {
    if (!contains(range, bit)) continue;
    const reads = dependencies(
      { ...assignment, targetIndex: undefined },
      Math.abs(bit - range[1]),
      selector => evaluateTraceValue(selector, undefined, read),
      Math.abs(range[0] - range[1]) + 1,
    );
    if (!reads || !writes.reduction) return reads;
    for (const [signal, bits] of reads) {
      const selected = combined.get(signal);
      if (!selected) combined.set(signal, bits);
      else for (const index of bits) selected.add(index);
    }
  }
  return writes.reduction ? combined : null;
}

function bitDependency(targetBit: number, reads: Reads) {
  return {
    targetBit,
    reads: [...reads].map(([signal, bits]) => ({
      signal,
      bits: [...bits].sort((a, b) => a - b),
    })),
  };
}

// Unfocused snapshots also accept bit path selectors. Materialize the lane
// table before merging segments, while counters and guards still use local ids.
export function loopBitDependencies(assignment: Assignment, signals: SignalMap, budget: number) {
  const range = signals.get(assignment.targets[0])?.packedRange;
  if (!range) return;
  const width = Math.abs(range[0] - range[1]) + 1;
  let work = width * Math.max(1, assignment.inputs.length);
  if (!Number.isSafeInteger(work) || work > budget) return;
  const writes = staticLoopWrites(assignment, signals);
  if (!writes) return;
  if (writes.reduction) work *= writes.iterations.length;
  if (work > budget) return;
  const dependencies = packedDependencies(
    id => signals.get(id)?.packedRange,
    id => signals.get(id)?.signed,
  );
  const mappings = [];
  for (let offset = 0; offset < width; offset++) {
    const bit = Math.min(...range) + offset;
    const reads = loopReads(dependencies, assignment, writes, bit);
    if (reads === undefined) return { work };
    if (reads) mappings.push(bitDependency(bit, reads));
  }
  return { work, mappings, reduction: writes.reduction };
}

export function focusPackedTrace(
  trace: VideTrace,
  selection: number | [number, number] | undefined,
  direction: TraceDirection,
  bindings: ReadonlyMap<number, Signal>,
  mode: "static" | "temporal" = "static",
): VideTrace {
  const limit = 16384;
  const descriptors = new Map(
    trace.signals.map((signal) => [signal.id, signal]),
  );
  const ranges = new Map<number, Range>();
  const implicitScalars = new Set<number>();
  for (const [id, binding] of bindings) {
    const width = binding.sourceWidth ?? binding.width;
    const range = tracePackedSelection(binding).range;
    if (range && Math.abs(range[0] - range[1]) + 1 === width)
      ranges.set(id, range);
    else if (width === 1) {
      ranges.set(id, [0, 0]);
      if (selection === undefined) implicitScalars.add(id);
    }
  }
  for (const { id, packedRange } of trace.signals) {
    if (packedRange?.length === 2 && packedRange.every(Number.isSafeInteger))
      ranges.set(id, packedRange);
  }
  const selectedRange =
    typeof selection === "number"
      ? [selection, selection]
      : (selection ?? ranges.get(trace.root));
  if (
    !selectedRange ||
    (selection === undefined && selectedRange[0] !== selectedRange[1])
  )
    return trace;
  const dependencies = packedDependencies(
    (id) => ranges.get(id),
    (id) => descriptors.get(id)?.signed,
  );

  const rootSelection: Omit<
    NonNullable<VideTrace["bitSelection"]>,
    "feedbackEdges"
  > = typeof selection === "number" ? { bit: selection } : { range: selection };
  function budgetFallback(): VideTrace {
    return {
      ...trace,
      frontier: [
        ...trace.frontier,
        { signal: trace.root, reason: "bitTraceBudget" },
      ],
      bitSelection: { ...rootSelection, feedbackEdges: traceFeedback(trace) },
    };
  }

  const bySignal = new Map<number, number[]>();
  trace.assignments.forEach((assignment, id) => {
    const signals =
      direction === "drivers"
        ? assignment.targets
        : assignment.inputs.map(({ signal }) => signal);
    for (const signal of new Set(signals)) {
      const entries = bySignal.get(signal) ?? [];
      entries.push(id);
      bySignal.set(signal, entries);
    }
  });

  const states: Demand[] = [];
  const ids = new Map<string, number>();
  const reachableSignals = new Set<number>();
  const used = new Map<
    number,
    {
      inputs: Map<number, Set<number> | null>;
      outputs: Set<number> | null;
      dependencies: Map<number, Reads | null>;
    }
  >();
  const edgeStates: Relation[] = [];
  function enqueue(signal: number, selected?: number) {
    const range = ranges.get(signal);
    const bit =
      selected ?? (range?.[0] === range?.[1] ? range?.[0] : undefined);
    const key = signal + ":" + (bit ?? "*");
    const existing = ids.get(key);
    if (existing !== undefined) return existing;
    const id = states.length;
    ids.set(key, id);
    states.push({ signal, bit });
    reachableSignals.add(signal);
    return id;
  }

  const start = Math.min(...selectedRange);
  const end = Math.max(...selectedRange);
  if (end - start + 1 > limit) return budgetFallback();
  for (let bit = start; bit <= end; bit++) enqueue(trace.root, bit);

  // Temporal analysis needs both accepted and rejected writer candidates.
  // It evaluates the counter and selector using the samples at the chosen tick.
  const writesByAssignment = new Map<number, ReturnType<typeof staticLoopWrites>>();
  function loopWrites(id: number) {
    if (mode === "temporal") return;
    if (!writesByAssignment.has(id))
      writesByAssignment.set(id, staticLoopWrites(trace.assignments[id], descriptors));
    return writesByAssignment.get(id);
  }
  const constants = new Map<number, TraceOperand>();
  if (mode === "static") {
    for (const [id, signal] of descriptors) {
      const operand = constantOperand(signal);
      if (operand) constants.set(id, operand);
    }
  }
  const resolveConstant = (selector: AssignmentValue) =>
    evaluateTraceValue(selector, undefined, id => constants.get(id));
  function selectorInput(input: Assignment["inputs"][number]) {
    return mode === "static" && (!!input.loopIndex || constants.has(input.signal));
  }
  const lookup = new Map<number, Map<number, Reads | null | undefined>>();
  function readsAt(id: number, range: Range, bit: number) {
    const values = lookup.get(id) ?? new Map<number, Reads | null | undefined>();
    if (!lookup.has(id)) lookup.set(id, values);
    if (!values.has(bit)) {
      const assignment = trace.assignments[id];
      const writes = loopWrites(id);
      if (writes?.reduction) examined += writes.iterations.length;
      values.set(bit, writes
        ? loopReads(dependencies, assignment, writes, bit)
        : dependencies(
            assignment,
            Math.abs(bit - range[1]),
            constants.size && assignment.inputs.some(selectorInput) ? resolveConstant : undefined,
            Math.abs(range[0] - range[1]) + 1,
          ));
    }
    return values.get(bit);
  }

  function include(
    id: number,
    targetSignal: number | undefined,
    output: number | undefined,
    reads: Reads | null | undefined,
    state: number,
  ) {
    if (reads === null) return;
    const assignment = trace.assignments[id];
    const relation = used.get(id) ?? {
      inputs: new Map<number, Set<number> | null>(),
      outputs: new Set<number>(),
      dependencies: new Map<number, Reads | null>(),
    };
    used.set(id, relation);
    if (output === undefined) relation.outputs = null;
    else {
      relation.outputs?.add(output);
      relation.dependencies.set(output, reads ?? null);
    }
    const target =
      direction === "drivers"
        ? state
        : targetSignal === undefined
          ? undefined
          : enqueue(targetSignal, output);
    for (const input of assignment.inputs) {
      const { signal, kind, readBits } = input;
      // A gate can have a known pin selection even when its electrical
      // resolution (and therefore its expression dependencies) is unknown.
      const selected = assignment.primitive && readBits?.length
        ? readBits
        : kind === "data" ? reads?.get(signal) : undefined;
      if (kind === "data" && reads && !selected && !selectorInput(input)) continue;
      const known = relation.inputs.get(signal);
      if (!selected) relation.inputs.set(signal, null);
      else if (known !== null) {
        const bits = known ?? new Set<number>();
        for (const bit of selected) bits.add(bit);
        relation.inputs.set(signal, bits);
      }
      if (direction === "drivers") {
        const sources = selected
          ? [...selected].map((bit) => enqueue(signal, bit))
          : [enqueue(signal)];
        for (const source of sources)
          edgeStates.push({ assignment: id, source, target: state });
      }
    }
    if (direction === "loads" && target !== undefined)
      edgeStates.push({ assignment: id, source: state, target });
  }

  let examined = 0;
  function overBudget() {
    return ++examined + states.length + edgeStates.length > limit;
  }
  const loadOutputs = new Map<
    string,
    { byBit: Map<number, number[]>; all: number[]; possible: number[] }
  >();
  for (let state = 0; state < states.length; state++) {
    const demand = states[state];
    for (const id of bySignal.get(demand.signal) ?? []) {
      if (overBudget()) return budgetFallback();
      const assignment = trace.assignments[id];
      if (direction === "drivers") {
        const range =
          assignment.targets.length === 1
            ? (assignment.targetRange ?? ranges.get(demand.signal))
            : undefined;
        const bit = !range || (assignment.targetIndex && !loopWrites(id)) ? undefined : demand.bit;
        if (bit !== undefined && range && !contains(range, bit)) continue;
        include(
          id,
          demand.signal,
          bit,
          range && bit !== undefined ? readsAt(id, range, bit) : undefined,
          state,
        );
        continue;
      }
      const demandedBit = demand.bit;
      if (
        assignment.primitive &&
        demandedBit !== undefined &&
        !assignment.inputs.some(input => input.signal === demand.signal &&
          (!input.readBits?.length || input.readBits.includes(demandedBit)))
      ) continue;
      const target = assignment.targets[0];
      const range = assignment.targetRange ?? ranges.get(target);
      if (!range || (assignment.targetIndex && !loopWrites(id)) || assignment.targets.length !== 1) {
        for (const target of new Set(
          assignment.targets.length ? assignment.targets : [undefined],
        ))
          include(id, target, undefined, undefined, state);
        continue;
      }
      const key = id + ":" + demand.signal;
      let outputs = loadOutputs.get(key);
      if (!outputs) {
        outputs = { byBit: new Map(), all: [], possible: [] };
        const controls = assignment.inputs.some(
          input => input.signal === demand.signal && (input.kind !== "data" || selectorInput(input)),
        );
        const first = Math.min(...range);
        const last = Math.max(...range);
        for (let bit = first; bit <= last; bit++) {
          if (overBudget()) return budgetFallback();
          const reads = readsAt(id, range, bit);
          if (reads === null) continue;
          if (!reads || controls) {
            outputs.possible.push(bit);
            outputs.all.push(bit);
          } else {
            const selected = reads.get(demand.signal);
            if (!selected) continue;
            outputs.all.push(bit);
            for (const sourceBit of selected) {
              const matched = outputs.byBit.get(sourceBit) ?? [];
              matched.push(bit);
              outputs.byBit.set(sourceBit, matched);
            }
          }
        }
        loadOutputs.set(key, outputs);
      }
      const bits =
        demand.bit === undefined
          ? outputs.all
          : [...outputs.possible, ...(outputs.byBit.get(demand.bit) ?? [])];
      for (const bit of bits) {
        if (overBudget()) return budgetFallback();
        include(id, target, bit, readsAt(id, range, bit), state);
      }
    }
  }

  const retained = new Set(reachableSignals);
  const assignmentIds = new Map<number, number>();
  const assignments = trace.assignments.flatMap((assignment, id) => {
    const relation = used.get(id);
    if (!relation) return [];
    assignmentIds.set(id, assignmentIds.size);
    for (const target of assignment.targets) retained.add(target);
    const inputs = assignment.inputs.flatMap((input) => {
      const bits = relation.inputs.get(input.signal);
      if (bits === undefined) return [];
      const selected =
        bits &&
        [...bits].filter(
          (bit) => !input.interfaceRange || contains(input.interfaceRange, bit),
        );
      if (selected?.length === 0) return [];
      retained.add(input.signal);
      return [
        {
          ...input,
          readBits: assignment.primitive
            ? input.readBits
            : implicitScalars.has(input.signal)
            ? undefined
            : selected?.sort((a, b) => a - b),
        },
      ];
    });
    return [
      {
        ...assignment,
        inputs,
        writtenBits:
          relation.outputs && !implicitScalars.has(assignment.targets[0])
            ? [...relation.outputs].sort((a, b) => a - b)
            : undefined,
        bitDependencies:
          relation.outputs && assignment.targets.length === 1
            ? [...relation.dependencies]
                .flatMap(([targetBit, reads]) => reads ? [bitDependency(targetBit, reads)] : [])
                .sort((a, b) => a.targetBit - b.targetBit)
            : undefined,
        value:
          inputs.length === assignment.inputs.length
            ? assignment.value
            : undefined,
      },
    ];
  });
  const frontierSignals = new Set(trace.frontier.map(({ signal }) => signal));
  const frontierBits = new Map<number, number[]>();
  const wholeFrontierSignals = new Set<number>();
  for (const { signal, bit } of states) {
    if (!frontierSignals.has(signal)) continue;
    const range = ranges.get(signal);
    if (bit === undefined || !range || range[0] === range[1]) {
      wholeFrontierSignals.add(signal);
      continue;
    }
    const bits = frontierBits.get(signal) ?? [];
    bits.push(bit);
    frontierBits.set(signal, bits);
  }
  const projected: VideTrace = {
    ...trace,
    assignments,
    signals: trace.signals.filter(({ id }) => retained.has(id)),
    frontier: trace.frontier.flatMap((stop) => {
      if (!reachableSignals.has(stop.signal)) return [];
      const bits = wholeFrontierSignals.has(stop.signal)
        ? undefined
        : frontierBits.get(stop.signal);
      return [
        bits?.length
          ? { ...stop, bits: [...bits].sort((left, right) => left - right) }
          : stop,
      ];
    }),
  };
  const feedbackEdges = states.some((state) => state.bit === undefined)
    ? traceFeedback(projected)
    : traceFeedback({
        ...projected,
        signals: states.map(({ signal }, id) => ({
          ...descriptors.get(signal)!,
          id,
        })),
        assignments: edgeStates.map(({ assignment, source, target }) => ({
          ...trace.assignments[assignment],
          inputs: [
            {
              signal: source,
              kind: "data",
              edge: null,
              location: trace.assignments[assignment].location,
            },
          ],
          targets: [target],
        })),
      }).map((edge) => ({
        ...edge,
        signal: states[edge.signal].signal,
        assignment: assignmentIds.get(edgeStates[edge.assignment].assignment)!,
      }));
  return { ...projected, bitSelection: { ...rootSelection, feedbackEdges } };
}
