// SPDX-License-Identifier: MPL-2.0

import type { DesignSession } from "./kdb";
import { pathToFileURL } from "node:url";
import type { LibertyCell } from "./wave-clock-liberty";
import { flattenCoordinateRanges, packedDependencies, packedIndexAnalysis } from "./rtl-trace-bits";
import { evaluateGuard } from "./rtl-trace-candidates";
import { remapValue } from "./rtl-trace-instances";
import { caseEntryOperandIds, convertTracePortValue, evaluateTraceValue, traceInteger, type TraceOperand } from "./rtl-trace-values";
import {
  coordinateEndpoint,
  packedBitCoverage,
  packedCoordinateRange,
  packedCoordinateSelectionWidth,
  packedCoordinatesAtOffset,
} from "./wave-compare-project";
import {
  declaredSignalName,
  traceSignalScope,
  type GuardExpression,
  type VideTrace,
} from "./rtl-trace";
import {
  portSources,
  type AssignmentValue,
  type DesignPortEndpoint,
  type DesignPortLink,
  type Location,
} from "./shared/protocol";

type Edge = "rising" | "falling" | "either" | "high" | "low";
type Assignment = VideTrace["assignments"][number];
type Register = {
  signal: string;
  clock: string;
  edge: Edge;
  location: Assignment["location"];
  latchBitRanges?: [number, number][];
  latchPackedRanges?: { dimensions: [number, number][]; offsets: [number, number][] };
};
type StorageCoverage = {
  ranges: [number, number][];
  width?: number;
  unresolved: boolean;
};

function storageWriteRange(
  assignment: Assignment,
  dimensions: [number, number][],
  width: number,
  indexAnalysis: ReturnType<typeof packedIndexAnalysis>,
  boundedPoints?: bigint[][],
): [number, number][] | undefined {
  if (assignment.targetField || assignment.targetElementIndex ||
      assignment.overlappingModportWrite || assignment.targets.length !== 1)
    return;
  if (assignment.targetIndex) {
    if (assignment.targetCoordinates?.length || assignment.targetRange || assignment.writtenBits)
      return;
    const index = assignment.targetIndex;
    if (index.op === "packedIndexedSelect") {
      const [target, selectors, described] = index.args;
      if (target !== assignment.targets[0] || assignment.targetIndexedPart ||
          (described && JSON.stringify(dimensions) !== JSON.stringify(described))) return;
      return boundedPoints ? boundedCoordinateWrites(dimensions, boundedPoints) :
        indexAnalysis.coordinateRanges(selectors, dimensions);
    }
    if (index.op === "packedPartSelect") {
      const [target, prefix, described, base, part] = index.args;
      if (target !== assignment.targets[0] || assignment.targetIndexedPart ||
          (described && JSON.stringify(dimensions) !== JSON.stringify(described))) return;
      return boundedPoints ? boundedCoordinateWrites(dimensions, boundedPoints, part) :
        indexAnalysis.coordinateRanges([...prefix, base], dimensions, part);
    }
    if (dimensions.length !== 1) return;
    const ranges = boundedPoints?.map(([start]): [bigint, bigint] => [start, start]) ??
      indexAnalysis.selectorRanges(index, true);
    if (!ranges) return;
    const part = assignment.targetIndexedPart;
    const extension = BigInt((part?.width ?? 1) - 1);
    const minimum = BigInt(Math.min(...dimensions[0]));
    const maximum = BigInt(Math.max(...dimensions[0]));
    const ascending = part?.ascendingIndices ?? true;
    const lanes: [number, number][] = [];
    for (const [first, last] of ranges) {
      const low = first - (ascending ? 0n : extension);
      const high = last + (ascending ? extension : 0n);
      const start = low < minimum ? minimum : low;
      const end = high > maximum ? maximum : high;
      if (start <= end)
        lanes.push([Number(start - minimum), Number(end - minimum + 1n)]);
    }
    return lanes;
  }
  const range = assignment.targetCoordinates?.length
    ? packedCoordinateRange(dimensions, assignment.targetCoordinates)
    : assignment.targetRange;
  if (assignment.targetCoordinates?.length && !range) return;
  if (!assignment.writtenBits && !range) {
    // Trace producers may omit the selection when the target could not be lowered.
    if (assignment.hasUnresolvedOperands && !assignment.unresolvedControlOnly) return;
    return [[0, width]];
  }
  // Vide reports constant selects in flattened bit offsets for packed arrays.
  if (dimensions.length > 1 && assignment.writtenBits && !assignment.targetCoordinates?.length) return;
  const minimum = dimensions.length === 1 && !assignment.targetCoordinates?.length
    ? Math.min(...dimensions[0]) : 0;
  const offset = (first: number, last: number): [number, number] => [
    Math.max(0, Math.min(first, last) - minimum),
    Math.min(width, Math.max(first, last) - minimum + 1),
  ];
  const lanes = assignment.writtenBits
    ? assignment.writtenBits.map(bit => offset(bit, bit))
    : range ? [offset(...range)] : [];
  return lanes.filter(([start, end]) => start < end);
}

function boundedCoordinateWrites(
  dimensions: [number, number][],
  points: bigint[][],
  part?: Assignment["targetIndexedPart"],
) {
  const ranges = new Map<number, number>();
  for (const point of points) {
    if (!point.length || point.length > dimensions.length) return;
    // Keep the selectors from the same valuation together.
    const intervals = flattenCoordinateRanges(dimensions, point.map(index => [[index, index]]), part);
    if (!intervals) return;
    for (const [start, end] of intervals) ranges.set(start, Math.max(ranges.get(start) ?? end, end));
  }
  return [...ranges.entries()];
}

function countStorageBits(coverages: ReadonlyMap<string, StorageCoverage>) {
  let count = 0;
  let complete = true;
  for (const { ranges, width, unresolved } of coverages.values()) {
    const { coveredBits } = packedBitCoverage(ranges, width ?? 0);
    count += coveredBits;
    if (unresolved && (width === undefined || coveredBits !== width))
      complete = false;
  }
  return { count, complete };
}
type Driver = { signal: string; relation: "alias" | "inverter" | "logic" };
type GateInput = { signal: string; inverted: boolean };
type Gate = { op: "and" | "or"; inputs: [GateInput, GateInput] };
type GateEvidence = {
  signal: string;
  op: Gate["op"];
  carrier: GateInput;
  enable: GateInput;
  kind: "combinational" | "latchHeldEnable";
  parentClockGroup: string;
};
type ModuleEvidence = {
  trace?: VideTrace;
  liberty?: LibertyCell;
  ports: DesignPortLink[];
  inputPorts?: string[];
  portGaps?: boolean;
  packedPortGaps?: { instance: string; signal: string | null }[];
  inputs?: string[];
  outputs?: string[];
};

function sensitivity(assignment: Assignment) {
  return assignment.inputs.filter(
    ({ kind, edge }) =>
      kind === "trigger" &&
      (edge === "rising" || edge === "falling" || edge === "either"),
  );
}

function processKey(assignment: Assignment) {
  const site = assignment.process ?? assignment.location;
  return JSON.stringify([
    site.uri,
    site.range.start,
    assignment.instance ?? "",
    assignment.generateIndices,
  ]);
}

function singleBitGuard(guard: NonNullable<Assignment["guards"]>[number]) {
  const expression = guard.expression;
  if (expression?.op === "signal")
    return { signal: expression.args, high: guard.takenWhenTrue };
  if (expression?.op === "not" && expression.args.op === "signal")
    return { signal: expression.args.args, high: !guard.takenWhenTrue };
}

function resetGuard(guard: NonNullable<Assignment["guards"]>[number], scalar: ReadonlySet<number>) {
  const simple = singleBitGuard(guard);
  if (simple) return simple;
  const expression = guard.expression;
  if (expression?.op !== "value" || expression.args.op !== "binary") return;
  const [operator, left, right] = expression.args.args;
  if (operator !== "equal" && operator !== "caseEqual") return;
  const [input, constant] = left.op === "signal" ? [left, right] : [right, left];
  if (input.op !== "signal" || !scalar.has(input.args)) return;
  const bit = constant.op === "unsignedBit" || constant.op === "fillBit"
    ? (constant.args ? "1" : "0")
    : constant.op === "literal" && /^0*[01]$/.test(constant.args[0])
      ? constant.args[0].at(-1) : undefined;
  if (bit === "0" || bit === "1") return { signal: input.args, high: (bit === "1") === guard.takenWhenTrue };
}

type LatchPredicate = { signal: number; inverted?: true } |
  { op: "and" | "or"; inputs: [LatchPredicate, LatchPredicate] };
type LatchEnable = { predicate: LatchPredicate; high: boolean };
type LatchWrite = { enable: LatchEnable; ranges?: [number, number][] };

function latchPredicate(expression: GuardExpression | undefined | null, scalar: ReadonlySet<number>): LatchPredicate | undefined {
  if (!expression) return;
  if (expression.op === "signal") return scalar.has(expression.args) ? { signal: expression.args } : undefined;
  if (expression.op === "not" && expression.args.op === "signal")
    return scalar.has(expression.args.args) ? { signal: expression.args.args, inverted: true } : undefined;
  const value = expression.op === "value" && expression.args;
  if (value && value.op === "unary" && ["not", "bitNot"].includes(value.args[0]) && value.args[1].op === "signal")
    return scalar.has(value.args[1].args) ? { signal: value.args[1].args, inverted: true } : undefined;
  const operator = value && value.op === "binary" ? value.args[0] : expression.op;
  const op = operator === "and" || operator === "bitAnd" ? "and" :
    operator === "or" || operator === "bitOr" ? "or" : undefined;
  if (!op) return;
  const operands: [GuardExpression, GuardExpression] | undefined =
    expression.op === "and" || expression.op === "or" ? expression.args :
    value && value.op === "binary" ? [{ op: "value", args: value.args[1] }, { op: "value", args: value.args[2] }] : undefined;
  if (!operands) return;
  const read = (operand: GuardExpression) =>
    operand.op === "value" && operand.args.op === "signal"
      ? latchPredicate({ op: "signal", args: operand.args.args }, scalar)
      : latchPredicate(operand, scalar);
  const left = read(operands[0]);
  const right = read(operands[1]);
  if (!left || !right) return;
  const order = JSON.stringify(left).localeCompare(JSON.stringify(right));
  if (order === 0) return left;
  return { op, inputs: order < 0 ? [left, right] : [right, left] };
}

function latchGuard(guard: NonNullable<Assignment["guards"]>[number], scalar: ReadonlySet<number>): LatchEnable | undefined {
  const level = resetGuard(guard, scalar);
  if (level && scalar.has(level.signal)) return { predicate: { signal: level.signal }, high: level.high };
  const expression = guard.expression;
  const inverted = expression?.op === "not";
  const predicate = latchPredicate(inverted ? expression.args : expression, scalar);
  if (!predicate) return;
  const high = guard.takenWhenTrue !== inverted;
  return "signal" in predicate
    ? { predicate: { signal: predicate.signal }, high: high !== Boolean(predicate.inverted) }
    : { predicate, high };
}

function latchPredicateReads(predicate: LatchPredicate, signal: number): boolean {
  return "signal" in predicate ? predicate.signal === signal :
    predicate.inputs.some(input => latchPredicateReads(input, signal));
}

function guardedSelectorPoints(
  selectors: AssignmentValue[],
  guard: NonNullable<Assignment["guards"]>[number],
  operand: (id: number) => TraceOperand | undefined,
): bigint[][] | undefined {
  if (!selectors.length || !guard.expression) return;
  const selectorReads = selectors.map(selector => caseEntryOperandIds(selector, true));
  if (selectorReads.some(ids => !ids)) return;
  const operands = new Map<number, TraceOperand>();
  let bitCount = 0;
  const resolve = (id: number) => {
    let shape = operands.get(id);
    if (!shape) {
      shape = operand(id);
      if (shape) {
        shape.bits = "x".repeat(shape.width);
        operands.set(id, shape);
        bitCount += shape.width;
      }
    }
    return shape;
  };
  if (!selectorReads.every(ids => ids?.every(id => resolve(id)))) return;
  const collectGuard = (expression: GuardExpression): boolean => {
    switch (expression.op) {
      case "signal": return Boolean(resolve(expression.args));
      case "value": return caseEntryOperandIds(expression.args, true)?.every(id => resolve(id)) ?? false;
      case "not": return collectGuard(expression.args);
      default: return expression.args.every(collectGuard);
    }
  };
  if (!collectGuard(guard.expression) || bitCount > 4) return;
  const points = new Map<string, bigint[]>();
  for (let pattern = 0; pattern < 4 ** bitCount; pattern++) {
    let digits = pattern;
    for (const shape of operands.values()) {
      let bits = "";
      for (let bit = 0; bit < shape.width; bit++) {
        bits = "01xz"[digits % 4] + bits;
        digits = Math.floor(digits / 4);
      }
      shape.bits = bits;
    }
    const condition = evaluateGuard(guard.expression, id => operands.get(id));
    if (condition === undefined) return;
    if ((condition === 1) !== guard.takenWhenTrue) continue;
    const results = selectors.map(selector => evaluateTraceValue(selector, undefined, id => operands.get(id)));
    if (results.some(result => !result)) return;
    const point = results.map(result => traceInteger(result!.bits, result!.signed));
    if (point.every((index): index is bigint => index !== undefined))
      points.set(point.join(","), point);
  }
  return [...points.values()];
}

function subtractWriteRanges(
  ranges: [number, number][],
  other: [number, number][],
): [number, number][] {
  const covered = packedBitCoverage(other, 0);
  // missingOffsets describe the gaps before and between writes. Include all
  // ranges beyond the last write so that overlap never creates storage bits.
  const gaps = covered.missingOffsets.map(([start, end]) => [start, end + 1]);
  gaps.push([covered.end, Number.MAX_SAFE_INTEGER]);
  return ranges.flatMap(([first, last]) => gaps.flatMap(([start, end]) => {
    const from = Math.max(first, start);
    const to = Math.min(last, end);
    return from < to ? [[from, to] as [number, number]] : [];
  }));
}

function latchEnables(
  assignments: Assignment[],
  scalar: ReadonlySet<number>,
  writeRanges: (assignment: Assignment, enable?: LatchEnable) => [number, number][] | undefined,
) {
  const writes = new Map<
    string,
    Map<number, Map<string, LatchEnable>>
  >();
  const implicitWriters = new Map<number, Assignment[]>();
  const inferred = new Map<Assignment, LatchWrite>();
  for (const assignment of assignments)
    if (assignment.implicitSensitivityProcess)
      for (const target of assignment.targets) implicitWriters.set(target, []);
  for (const assignment of assignments) {
    if (["initialization", "taskInput", "port"].includes(assignment.kind)) continue;
    for (const target of assignment.targets) implicitWriters.get(target)?.push(assignment);
  }
  for (const group of implicitWriters.values()) {
    if (!group.length || !group.every(assignment => assignment.implicitSensitivityProcess)) continue;
    const owner = processKey(group[0]);
    const candidates = group.map(assignment => {
      if (processKey(assignment) !== owner ||
          !["blocking", "nonblocking"].includes(assignment.kind) ||
          assignment.hasUnresolvedOperands || assignment.inputs.some(input => input.kind === "trigger"))
        return;
      const guard = assignment.guards?.length === 1 ? latchGuard(assignment.guards[0], scalar) : undefined;
      return { assignment, ranges: writeRanges(assignment, guard), guard, key: JSON.stringify(guard) };
    });
    if (!candidates.every(candidate => candidate?.ranges !== undefined)) continue;
    const resolved = candidates as (NonNullable<(typeof candidates)[number]> & { ranges: [number, number][] })[];
    for (const { assignment, ranges, guard, key } of resolved) {
      if (!guard) continue;
      const competing = resolved.flatMap(candidate => candidate.key === key ? [] : candidate.ranges);
      const retained = competing.length ? subtractWriteRanges(ranges, competing) : ranges;
      if (retained.length) inferred.set(assignment, { enable: guard, ranges: retained });
    }
  }
  for (const assignment of assignments) {
    if (!assignment.latchProcess) continue;
    const key = processKey(assignment);
    const targets = writes.get(key) ?? new Map();
    writes.set(key, targets);
    const guards = new Map(
      (assignment.guards ?? []).flatMap((guard) => {
        const enable = latchGuard(guard, scalar);
        return enable ? [[JSON.stringify(enable), enable] as const] : [];
      }),
    );
    for (const target of assignment.targets) {
      const common = targets.get(target);
      targets.set(
        target,
        common === undefined
          ? guards
          : new Map([...common].filter(([id]) => guards.has(id))),
      );
    }
  }
  return { explicit: writes, inferred };
}

function invertEdge(edge: Edge): Edge {
  switch (edge) {
    case "rising":
      return "falling";
    case "falling":
      return "rising";
    case "high":
      return "low";
    case "low":
      return "high";
    case "either":
      return "either";
  }
}

function groupEdge(edge: Edge) {
  if (edge === "high") return "rising";
  if (edge === "low") return "falling";
  return edge;
}

function clockGroup(source: string, edge: Edge) {
  return source + ":" + groupEdge(edge);
}

function gateInput(
  expression: AssignmentValue,
  signals: ReadonlyMap<number, string>,
  scalar: ReadonlySet<number>,
): GateInput | undefined {
  const operand =
    expression.op === "unary" &&
    (expression.args[0] === "not" || expression.args[0] === "bitNot")
      ? expression.args[1]
      : expression;
  if (operand.op !== "signal" || !scalar.has(operand.args)) return;
  const signal = signals.get(operand.args);
  if (signal) return { signal, inverted: operand !== expression };
}

function clockGate(
  value: AssignmentValue | undefined,
  signals: ReadonlyMap<number, string>,
  scalar: ReadonlySet<number>,
): Gate | undefined {
  if (value?.op !== "binary") return;
  const [operator, left, right] = value.args;
  const op =
    operator === "and" || operator === "bitAnd"
      ? "and"
      : operator === "or" || operator === "bitOr"
        ? "or"
        : undefined;
  if (!op) return;
  const a = gateInput(left, signals, scalar);
  const b = gateInput(right, signals, scalar);
  if (a && b && a.signal !== b.signal) return { op, inputs: [a, b] };
}

function directSample(
  assignment: Assignment,
  asynchronous: ReadonlySet<number> | undefined,
  scalar: ReadonlySet<number>,
) {
  const value = assignment.value;
  const guards = assignment.guards ?? [];
  const inReset = guards.some((guard) => {
    const input = resetGuard(guard, scalar);
    const event =
      input &&
      sensitivity(assignment).find(({ signal }) => signal === input.signal);
    return (
      input &&
      asynchronous?.has(input.signal) &&
      event?.edge === (input.high ? "rising" : "falling")
    );
  });
  if (
    inReset &&
    value &&
    ["literal", "fillBit", "unsignedBit"].includes(value.op)
  )
    return undefined;
  if (
    assignment.kind !== "nonblocking" ||
    assignment.hasUnresolvedOperands ||
    assignment.targetRange ||
    assignment.targetIndex ||
    assignment.targetElementIndex ||
    assignment.targetField ||
    guards.some((guard) => {
      const input = resetGuard(guard, scalar);
      return !input || !asynchronous?.has(input.signal);
    }) ||
    value?.op !== "signal" ||
    !scalar.has(value.args)
  )
    return null;
  return value.args;
}

const hierarchyLimit = 12000;
const pathLimit = 10000;
const edgeLimit = 250000;
const packedPortWidthLimit = 4096;
const packedLogicWorkLimit = 250000;

type PackedSignal = { name: string; range: [number, number] | null; dimensions?: [number, number][] };
type PackedAssignment = {
  scope: string;
  signals: ReadonlyMap<number, PackedSignal>;
  assignment: Assignment;
  readsAt: ReturnType<typeof packedDependencies>;
  sequential: boolean;
  writeRanges?: [number, number][];
};

function packedSignalName(signal: PackedSignal, bit: number) {
  if (signal.dimensions)
    return coordinateEndpoint(signal.name, undefined, [packedCoordinatesAtOffset(signal.dimensions, bit)]);
  return signal.range ? signal.name + "[" + bit + "]" : signal.name;
}

function endpointName({ instance, signal }: DesignPortEndpoint) {
  return instance + "." + signal;
}

function packedBits(signal: PackedSignal, [left, right]: [number, number]) {
  const width = Math.abs(left - right) + 1;
  if (width > packedPortWidthLimit) return;
  const step = left <= right ? 1 : -1;
  return Array.from({ length: width }, (_, index) => packedSignalName(signal, left + step * index));
}

export async function analyzeClockDomains(
  design: DesignSession,
  root: string | undefined,
  readModule: (scope: Location) => Promise<ModuleEvidence>,
  operation: AbortSignal,
  knownSources: readonly string[] = [],
  synchronizerStages = 2,
) {
  const issues: { scope: string; reason: string; message?: string }[] = [];
  const issueKeys = new Set<string>();
  const issue = (scope: string, reason: string, message?: string) => {
    const key = scope + ":" + reason + ":" + (message ?? "");
    if (issueKeys.has(key)) return;
    issueKeys.add(key);
    if (issues.length < 1000) issues.push({ scope, reason, message });
  };
  const registers = new Map<string, Register[]>();
  const storage = new Map<Register, StorageCoverage>();
  const storageDimensions = new Map<string, [number, number][]>();
  const scalarStorage = new Set<string>();
  const packedStorage = new Set<string>();
  const mixedLatchSignals = new Set<string>();
  const projectedRegisterBits = new Map<string, Set<string>>();
  const unresolvedStorage = new Set<string>();
  const gates = new Map<string, Gate | null>();
  const predicateClocks = new Map<string, GateInput[]>();
  const samples = new Map<string, string | null>();
  const exposedOutputs = new Set<string>();
  const drivers = new Map<string, Map<string, Driver>>();
  const primaryInputs = new Set<string>();
  const inputPins = new Set<string>();
  const libertyCells: { instance: string; cell: string; file: string }[] = [];
  const packedLinks = new Map<string, Set<DesignPortLink>>();
  const unresolvedPackedPorts = new Set<string>();
  const packedAssignments = new Map<string, PackedAssignment[]>();
  const libraryBuses = new Set<string>();
  const resolvedLocations = new Map<string, Promise<Location | undefined>>();
  const resolveLocation = (name: string) => {
    const cached = resolvedLocations.get(name);
    if (cached) return cached;
    const pending = design.resolve(name).catch(() => {
      operation.throwIfAborted();
      return undefined;
    });
    resolvedLocations.set(name, pending);
    return pending;
  };
  const resolvedShapes = new Map<
    string,
    Promise<Omit<PackedSignal, "name"> & { signed?: boolean } | undefined>
  >();
  const packedShape = (name: string) => {
    const found = resolvedShapes.get(name);
    if (found) return found;
    const shape = resolveLocation(name).then(
      (signal) => {
        if (!signal) return;
        const dimensions = (signal.packedDimensions?.length ?? 0) > 1 ? signal.packedDimensions : undefined;
        return {
          range: dimensions ? [packedCoordinateSelectionWidth(dimensions, 0) - 1, 0] as [number, number] :
            signal.packedRange ?? signal.packedDimensions?.[0] ?? null,
          dimensions,
          signed: signal.packedSigned,
        };
      },
    );
    resolvedShapes.set(name, shape);
    return shape;
  };
  const portBits = async (endpoint: DesignPortEndpoint) => {
    const name = endpointName(endpoint);
    if (endpoint.field) return;
    const shape = await packedShape(name);
    const range = shape?.range;
    if (endpoint.bit !== undefined) return packedBits({ name, range: range ?? [endpoint.bit, endpoint.bit], dimensions: shape?.dimensions },
      [endpoint.bit, endpoint.bit]);
    if (endpoint.range) return packedBits({ name, range: range ?? endpoint.range, dimensions: shape?.dimensions }, endpoint.range);
    // KDB also reports [0:0] for unindexed scalar ports.
    if (range === null || (range?.every((bound) => bound === 0) && !libraryBuses.has(name)))
      return [name];
    return range && packedBits({ name, range, dimensions: shape?.dimensions }, range);
  };
  const userSources = new Set<string>();
  for (const source of knownSources) {
    operation.throwIfAborted();
    if (await design.resolve(source)) userSources.add(source);
    else issue(source, "unknownClockSource");
  }
  let relationCount = 0;
  let moduleCount = 0;
  const connect = (
    target: string,
    source: string,
    relation: Driver["relation"],
  ) => {
    if (relationCount >= edgeLimit) {
      issue(root ?? "", "relationLimit");
      return;
    }
    const entries = drivers.get(target) ?? new Map();
    const key = JSON.stringify([source, relation]);
    if (!entries.has(key)) relationCount++;
    entries.set(key, { signal: source, relation });
    drivers.set(target, entries);
  };
  const top = root ? await design.resolve(root) : undefined;
  if (
    root &&
    (!top || !["npiModule", "npiGenScope", "npiInterface"].includes(top.kind))
  )
    throw Error("Unknown elaborated scope: " + root);
  const queue = top ? [top] : await design.children("", true);
  const seenScopes = new Set<string>();
  for (let index = 0; index < queue.length; index++) {
    operation.throwIfAborted();
    if (seenScopes.size >= hierarchyLimit) {
      issue(root ?? "", "hierarchyLimit");
      break;
    }
    const scope = queue[index];
    if (seenScopes.has(scope.fullname)) continue;
    if (!["npiModule", "npiGenScope", "npiInterface"].includes(scope.kind))
      continue;
    seenScopes.add(scope.fullname);
    try {
      const children = await design.children(scope.fullname, true);
      if (children.length >= 1500 && design.kind === "kdb")
        issue(scope.fullname, "hierarchyPageLimit");
      queue.push(...children);
    } catch (error) {
      operation.throwIfAborted();
      issue(scope.fullname, "hierarchyUnavailable", String(error));
    }
    if (scope.kind !== "npiModule" && scope.kind !== "npiInterface") continue;
    try {
      const { trace, liberty, ports, inputs, outputs, portGaps, packedPortGaps, inputPorts } =
        await readModule(scope);
      operation.throwIfAborted();
      moduleCount++;
      if (portGaps) issue(scope.fullname, "portCoverage");
      for (const gap of packedPortGaps ?? [])
        if (gap.signal !== null)
          unresolvedPackedPorts.add(gap.instance + "." + gap.signal);
      for (const reason of trace?.diagnostics ?? [])
        if (
          reason === "unresolvedOperands" ||
          reason.includes("limit") ||
          /[Uu]nresolved.*generate/.test(reason)
        )
          issue(scope.fullname, reason);
      for (const input of inputs ?? []) primaryInputs.add(input);
      for (const output of outputs ?? []) exposedOutputs.add(output);
      for (const pin of inputPorts ?? []) inputPins.add(pin);
      for (const link of ports) {
        const destination = endpointName(link.to);
        const sources = portSources(link);
        for (const source of sources)
          connect(
            destination,
            source.instance + "." + source.signal,
            sources.length === 1 &&
              !link.expression &&
              !link.selectIndex &&
              !link.targetSelectIndex &&
              !link.from.field &&
              link.from.bit === undefined &&
              !link.from.range &&
              !link.to.field &&
              link.to.bit === undefined &&
              !link.to.range
              ? "alias"
              : "logic",
          );
        for (const name of new Set([destination, ...sources.map(endpointName)])) {
          const links = packedLinks.get(name) ?? new Set();
          links.add(link);
          packedLinks.set(name, links);
        }
      }

      if (liberty) {
        libertyCells.push({
          instance: scope.fullname,
          cell: scope.module,
          file: liberty.file,
        });
        const fullname = (pin: string) => scope.fullname + "." + pin;
        const inputNames = new Set(inputPorts ?? []);
        const invalidBusPins = new Set<string>();
        for (const { pin, range } of liberty.buses) {
          const name = fullname(pin);
          const actual = (await packedShape(name))?.range;
          const lanes = packedBits({ name, range }, range) ?? [];
          if (!actual ||
              Math.min(...actual) !== Math.min(...range) ||
              Math.max(...actual) !== Math.max(...range)) {
            issue(scope.fullname, "libertyPinBinding", pin);
            for (const lane of lanes) invalidBusPins.add(lane);
            continue;
          }
          libraryBuses.add(name);
          if (inputNames.has(name)) {
            for (const lane of lanes) {
              inputNames.add(lane);
              inputPins.add(lane);
            }
          }
          if (exposedOutputs.has(name))
            for (const lane of lanes) exposedOutputs.add(lane);
        }
        const requiredInputs = (pins: string[]) =>
          pins.every((pin) => inputNames.has(fullname(pin)));
        for (const pin of liberty.missing)
          issue(scope.fullname, "libertyCellCoverage", pin);
        for (const stage of liberty.storage) {
          if (invalidBusPins.has(fullname(stage.pin))) continue;
          if (!requiredInputs([stage.clock, ...stage.data])) {
            issue(scope.fullname, "libertyPinBinding", stage.pin);
            continue;
          }
          const signal = fullname(stage.pin);
          registers.set(signal, [
            {
              signal,
              clock: fullname(stage.clock),
              edge: stage.edge,
              location: {
                uri: pathToFileURL(
                  scope.definitionFile || scope.file || liberty.file,
                ).toString(),
                range: {
                  start: {
                    line: Math.max(
                      0,
                      (scope.definitionLine || scope.line || 1) - 1,
                    ),
                    character: 0,
                  },
                },
              },
            },
          ]);
          scalarStorage.add(signal);
          samples.set(signal, stage.direct && fullname(stage.direct));
          for (const pin of stage.data) connect(signal, fullname(pin), "logic");
        }
        const statePins = new Set(liberty.storage.map(({ pin }) => pin));
        for (const output of liberty.outputs) {
          if (invalidBusPins.has(fullname(output.pin)) ||
              output.inputs.some((pin) => invalidBusPins.has(fullname(pin))))
            continue;
          const inputs = output.inputs.filter((pin) => !statePins.has(pin));
          if (!requiredInputs(inputs)) {
            issue(scope.fullname, "libertyPinBinding", output.pin);
            continue;
          }
          for (const pin of output.inputs)
            connect(fullname(output.pin), fullname(pin), output.relation);
        }
        continue;
      }
      if (!trace) continue;

      const signals = new Map(
        trace.signals.map((signal) => [
          signal.id,
          [
            traceSignalScope(signal, scope.fullname),
            declaredSignalName(signal.name),
          ]
            .filter(Boolean)
            .join("."),
        ]),
      );
      const descriptions = new Map(trace.signals.map(signal => [signal.id, signal]));
      const storageIndices = packedIndexAnalysis(
        id => {
          const signal = descriptions.get(id);
          if (!signal || signal.packedStruct ||
              (signal.packedDimensionCount ?? signal.packedDimensions?.length ?? 0) > 1)
            return;
          return signal.packedRange ?? signal.packedDimensions?.[0];
        },
        id => descriptions.get(id)?.signed,
      );
      const scalarSignals = new Set(
        trace.signals
          .filter(
            ({ packedRange, packedDimensions }) =>
              packedDimensions?.every(([left, right]) => left === right) ??
                (!packedRange || packedRange[0] === packedRange[1]),
          )
          .map(({ id }) => id),
      );
      const packedSignals = new Map<number, PackedSignal>();
      const signed = new Map<number, boolean | undefined>();
      const packedShapes = new Map<number, [number, number][]>();
      {
        for (const signal of trace.signals) {
          const name = signals.get(signal.id);
          const dimensions = signal.packedDimensionCount ??
            signal.packedDimensions?.length ?? 0;
          if (!name || !signal.declaration || signal.packedStruct ||
              dimensions > 1 && dimensions !== signal.packedDimensions?.length)
            continue;
          const packedDimensions = dimensions > 1 ? signal.packedDimensions : undefined;
          const range: [number, number] | null = packedDimensions
            ? [packedCoordinateSelectionWidth(packedDimensions, 0) - 1, 0]
            : signal.packedDimensions?.[0] ??
            (signal.packedRange?.some((bound) => bound !== 0) ? signal.packedRange : null);
          packedSignals.set(signal.id, { name, range, dimensions: packedDimensions });
          if (packedDimensions) packedShapes.set(signal.id, packedDimensions);
          signed.set(signal.id, signal.signed);
        }
      }
      const readsAt = packedDependencies(
        (id) => {
          const signal = packedSignals.get(id);
          return signal && (signal.range ?? [0, 0]);
        },
        (id) => signed.get(id),
        true,
      );
      const boundedWrites = new Map<Assignment, [number, number][]>();
      const latches = latchEnables(trace.assignments, scalarSignals, (assignment, enable) => {
        if (assignment.hierarchicalTargets?.length ||
            assignment.inputs.some(input => input.hierarchical || input.interfacePath)) return;
        const selector = assignment.targetIndex;
        if (selector?.op === "packedCoordinateSelect") return;
        const selectors = selector?.op === "packedIndexedSelect" ? selector.args[1] :
          selector?.op === "packedPartSelect" ? [...selector.args[1], selector.args[3]] : selector && [selector];
        let points: bigint[][] | undefined;
        const restrictedSelector = selectors?.some(index => !storageIndices.constantValue(index) &&
          (!enable || index.op !== "signal" || latchPredicateReads(enable.predicate, index.args)));
        if (restrictedSelector) {
          if (!enable || !assignment.guards?.[0] || !selectors) return;
          points = guardedSelectorPoints(selectors, assignment.guards[0], id => {
            const signal = packedSignals.get(id);
            if (!signal) return;
            const range = signal.range ?? [0, 0] as [number, number];
            const width = Math.abs(range[0] - range[1]) + 1;
            if (width > 4) return;
            return { range, width, signed: signed.get(id) };
          });
          if (!points) return;
        }
        const id = assignment.targets[0];
        const description = descriptions.get(id);
        const dimensions = description?.packedDimensions ??
          (description?.packedRange ? [description.packedRange] :
            description?.packedDimensionCount === 0 || scalarSignals.has(id) ? [] : undefined);
        if (!dimensions || description?.packedStruct ||
            (description?.packedDimensionCount ?? dimensions.length) !== dimensions.length) return;
        const width = packedCoordinateSelectionWidth(dimensions, 0);
        if (Number.isSafeInteger(width) && width > 0) {
          const ranges = storageWriteRange(assignment, dimensions, width, storageIndices, points);
          if (points && ranges) boundedWrites.set(assignment, ranges);
          return ranges;
        }
      });
      function predicateClock(target: string, predicate: LatchPredicate) {
        const operands = new Map<string, GateInput>();
        function render(node: LatchPredicate): string | undefined {
          if ("signal" in node) {
            const name = signals.get(node.signal);
            if (name) {
              operands.set((node.inverted ? "!" : "") + name, { signal: name, inverted: Boolean(node.inverted) });
              return (node.inverted ? "!" : "") + name;
            }
            return;
          }
          const left = render(node.inputs[0]);
          const right = render(node.inputs[1]);
          if (left && right) return "(" + left + (node.op === "and" ? " && " : " || ") + right + ")";
        }
        if ("signal" in predicate) return signals.get(predicate.signal);
        const expression = render(predicate);
        if (!expression) return;
        const clock = target + " enable " + expression;
        if (!predicateClocks.has(clock)) {
          predicateClocks.set(clock, [...operands.values()]);
          for (const { signal } of operands.values()) connect(clock, signal, "logic");
          const input = (value: LatchPredicate): GateInput | undefined => {
            if (!("signal" in value)) return;
            const signal = signals.get(value.signal);
            if (signal) return { signal, inverted: Boolean(value.inverted) };
          };
          const first = input(predicate.inputs[0]);
          const second = input(predicate.inputs[1]);
          if (first && second && first.signal !== second.signal)
            gates.set(clock, { op: predicate.op, inputs: [first, second] });
        }
        return clock;
      }
      const asynchronousByProcess = new Map<string, Set<number>>();
      for (const assignment of trace.assignments) {
        const active = sensitivity(assignment);
        const value = assignment.value;
        if (
          active.length < 2 ||
          !value ||
          !["literal", "fillBit", "unsignedBit", "fillUnknown"].includes(
            value.op,
          )
        )
          continue;
        const key = processKey(assignment);
        const asynchronous =
          asynchronousByProcess.get(key) ?? new Set<number>();
        for (const guard of assignment.guards ?? []) {
          if (!guard.takenWhenTrue) continue;
          const input = resetGuard(guard, scalarSignals);
          if (input && active.some(event => event.signal === input.signal &&
              event.edge === (input.high ? "rising" : "falling")))
            asynchronous.add(input.signal);
        }
        if (asynchronous.size) asynchronousByProcess.set(key, asynchronous);
      }
      for (const assignment of trace.assignments) {
        if (
          assignment.kind === "initialization" ||
          assignment.kind === "taskInput"
        )
          continue;
        if (
          assignment.hierarchicalTargets?.length ||
          assignment.inputs.some(
            ({ hierarchical, interfacePath }) => hierarchical || interfacePath,
          )
        ) {
          issue(scope.fullname, "unboundHierarchicalOperand");
          continue;
        }
        const active = sensitivity(assignment);
        const asynchronous =
          active.length > 1
            ? asynchronousByProcess.get(processKey(assignment))
            : undefined;
        const clocks = active.filter(
          ({ signal }) => !asynchronous?.has(signal),
        );
        const data = assignment.inputs.filter(
          ({ kind, signal }) =>
            kind !== "trigger" && !asynchronous?.has(signal),
        );
        const explicitLatches = assignment.latchProcess ? latches.explicit.get(processKey(assignment)) : undefined;
        const inferredLatch = latches.inferred.get(assignment);
        if (assignment.kind !== "port") {
          const endpoints = [
            ...assignment.targets,
            ...data.map(({ signal }) => signal),
          ];
          if (endpoints.some((id) => packedSignals.get(id)?.range)) {
            const projected = {
              scope: scope.fullname, signals: packedSignals,
              assignment: {
                ...assignment,
                inputs: active.length ? data : assignment.inputs,
                value: assignment.value && packedShapes.size
                  ? remapValue(assignment.value, { get: id => id }, undefined, undefined, packedShapes)
                  : assignment.value,
                targetIndex: assignment.targetIndex && packedShapes.size
                  ? remapValue(assignment.targetIndex, { get: id => id }, undefined, undefined, packedShapes)
                  : assignment.targetIndex,
              },
              readsAt,
              sequential: Boolean(active.length || assignment.latchProcess || inferredLatch),
              writeRanges: boundedWrites.get(assignment),
            };
            for (const id of new Set(endpoints)) {
              const name = signals.get(id);
              if (!name) continue;
              const entries = packedAssignments.get(name) ?? [];
              entries.push(projected);
              packedAssignments.set(name, entries);
            }
          }
        }
        for (const id of assignment.targets) {
          const target = signals.get(id);
          if (!target) continue;
          const transparent =
            assignment.delayFreeContinuous &&
            !assignment.targetRange &&
            !assignment.targetIndex &&
            !assignment.targetElementIndex &&
            !assignment.targetField &&
            !assignment.hasUnresolvedOperands;
          const gate =
            transparent && scalarSignals.has(id)
              ? clockGate(assignment.value, signals, scalarSignals)
              : undefined;
          // Every assignment counts as a writer, even if its value cannot be lowered.
          gates.set(target, gates.has(target) ? null : (gate ?? null));
          const enables = explicitLatches?.get(id);
          const latchProcess = assignment.latchProcess || inferredLatch !== undefined;
          if (assignment.implicitSensitivityProcess && assignment.targetIndex &&
              assignment.guards?.length && !inferredLatch && !boundedWrites.has(assignment))
            issue(scope.fullname, "unresolvedLatchWriteSelection", target);
          if (active.length || latchProcess) {
            const enable = inferredLatch?.enable ??
              (enables?.size === 1 ? enables.values().next().value : undefined);
            const clock = latchProcess
              ? enable && predicateClock(target, enable.predicate)
              : clocks.length === 1 && signals.get(clocks[0].signal);
            if (
              !clock ||
              (latchProcess
                ? active.length > 0
                : !(
                    assignment.triggerResolved ??
                    !assignment.hasUnresolvedOperands
                  ))
            ) {
              samples.set(target, null);
              unresolvedStorage.add(target);
              issue(
                scope.fullname,
                latchProcess
                  ? "ambiguousLatchEnable"
                  : "ambiguousSequentialEvent",
                target,
              );
              continue;
            }
            const entries = registers.get(target) ?? [];
            const edge = enable
              ? enable.high
                ? "high"
                : "low"
              : (clocks[0].edge as Edge);
            let member = entries.find(entry => entry.clock === clock && entry.edge === edge);
            if (!member) {
              member = {
                signal: target,
                clock,
                edge,
                location: assignment.location,
              };
              entries.push(member);
            }
            registers.set(target, entries);
            const coverage = storage.get(member) ?? { ranges: [], unresolved: false };
            storage.set(member, coverage);
            const description = descriptions.get(id);
            const described = description?.packedDimensions ??
              (description?.packedRange && [description.packedRange]);
            let dimensions = storageDimensions.get(target) ??
              (!description?.packedStruct && described &&
                (description?.packedDimensionCount ?? described.length) === described.length
                ? described : undefined);
            if (!dimensions) {
              const location = await resolveLocation(target);
              dimensions = location?.packedDimensions ??
                (location?.packedRange && (description?.packedDimensionCount ?? 1) <= 1
                  ? [location.packedRange] : undefined) ??
                (description?.packedDimensionCount === 0 ? [] : undefined);
            }
            if (dimensions) {
              storageDimensions.set(target, dimensions);
              const width = packedCoordinateSelectionWidth(dimensions, 0);
              if (Number.isSafeInteger(width) && width > 0) {
                coverage.width = width;
                const lanes = inferredLatch?.ranges ?? storageWriteRange(assignment, dimensions, width, storageIndices);
                if (lanes) {
                  coverage.ranges.push(...lanes);
                  if (inferredLatch && dimensions.length > 1) {
                    mixedLatchSignals.add(target);
                    member.latchPackedRanges ??= { dimensions, offsets: coverage.ranges };
                  }
                  if (inferredLatch && dimensions.length === 1 && width > 1) {
                    mixedLatchSignals.add(target);
                    const base = Math.min(...dimensions[0]);
                    member.latchBitRanges ??= [];
                    member.latchBitRanges.push(...lanes.map(([first, end]): [number, number] =>
                      [base + first, base + end - 1]));
                  }
                }
                else coverage.unresolved = true;
              } else coverage.unresolved = true;
            } else coverage.unresolved = true;
            if (scalarSignals.has(id)) scalarStorage.add(target);
            if (packedSignals.has(id) && assignment.targets.length === 1 &&
                !assignment.targetRange && !assignment.writtenBits &&
                !assignment.targetIndex && !assignment.targetElementIndex &&
                !assignment.targetField && !assignment.targetCoordinates?.length &&
                !assignment.overlappingModportWrite)
              packedStorage.add(target);
            const captured =
              enable || !scalarSignals.has(id)
                ? null
                : directSample(assignment, asynchronous, scalarSignals);
            if (captured !== undefined) {
              const source =
                captured === null ? null : (signals.get(captured) ?? null);
              samples.set(target, samples.has(target) ? null : source);
            }
            for (const input of data) {
              if (enable && "signal" in enable.predicate && enable.predicate.signal === input.signal) continue;
              if (input.kind === "control" &&
                  predicateClocks.get(clock)?.some(operand => operand.signal === signals.get(input.signal))) continue;
              // Keep register inputs for crossing discovery. Traversal from
              // another register stops at the first sequential boundary.
              const source = signals.get(input.signal);
              if (source) connect(target, source, "logic");
            }
          } else {
            samples.set(target, null);
            for (const input of assignment.inputs) {
              const source = signals.get(input.signal);
              if (!source) continue;
              const value = assignment.value;
              const alias =
                transparent &&
                assignment.inputs.length === 1 &&
                value?.op === "signal" &&
                value.args === input.signal;
              const inverter =
                transparent &&
                assignment.inputs.length === 1 &&
                value?.op === "unary" &&
                (value.args[0] === "bitNot" || value.args[0] === "not") &&
                value.args[1].op === "signal" &&
                value.args[1].args === input.signal;
              connect(
                target,
                source,
                alias ? "alias" : inverter ? "inverter" : "logic",
              );
            }
          }
        }
      }
    } catch (error) {
      operation.throwIfAborted();
      issue(scope.fullname, "moduleEvidenceUnavailable", String(error));
    }
  }

  // Liberty bounds determine bank lanes. HDL bounds determine how those lanes
  // connect across each port boundary, including opposite vector directions.
  const visitedLinks = new Set<DesignPortLink>();
  const visitedAssignments = new Set<PackedAssignment>();
  const packedNets = [...new Set([...libraryBuses, ...mixedLatchSignals])];
  const scannedNets = new Set(packedNets);
  let packedLogicWork = packedLogicWorkLimit;
  const spendPackedLogic = (work: number) => {
    if (work > packedLogicWork) return false;
    packedLogicWork -= work;
    return true;
  };
  const enqueuePackedNet = (name: string) => {
    if (scannedNets.has(name)) return;
    scannedNets.add(name);
    packedNets.push(name);
  };
  const markPackedEndpoint = (name: string, bits: Iterable<string>) => {
    for (const bit of bits) {
      if (exposedOutputs.has(name)) exposedOutputs.add(bit);
      if (primaryInputs.has(name)) primaryInputs.add(bit);
      if (inputPins.has(name)) inputPins.add(bit);
    }
  };
  const projectAssignment = ({ scope, assignment, signals, readsAt, sequential, writeRanges }: PackedAssignment) => {
    const [id, ...otherTargets] = assignment.targets;
    const target = signals.get(id);
    const targetRange = assignment.targetCoordinates?.length
      ? packedCoordinateRange(target?.dimensions, assignment.targetCoordinates)
      : assignment.targetRange ?? target?.range ?? [0, 0];
    const gap = () => issue(scope, mixedLatchSignals.size ? "packedRtlBitCoverage" : "libertyRtlBitCoverage", target?.name);
    if (!target || !targetRange || otherTargets.length || assignment.targetField ||
        assignment.targetElementIndex ||
        (assignment.targetIndex && assignment.targetRange) || assignment.overlappingModportWrite ||
        assignment.hasUnresolvedOperands || !assignment.value) {
      gap();
      return;
    }
    const [left, right] = targetRange;
    const width = Math.abs(left - right) + 1;
    const work = width * Math.max(1, assignment.inputs.length);
    if (width > packedPortWidthLimit || !spendPackedLogic(work)) {
      issue(scope, "libertyRtlBitLimit", target.name);
      return;
    }
    const step = left < right ? -1 : 1;
    const writes = assignment.writtenBits && new Set(assignment.writtenBits);
    // A procedural guard can select a write even when its value is constant.
    const controls = assignment.guards?.length
      ? assignment.inputs.filter(({ kind }) => kind === "control")
      : [];
    const value = assignment.value;
    let relation: Driver["relation"] = "logic";
    if (assignment.delayFreeContinuous && !assignment.guards?.length && !assignment.targetIndex) {
      if (value.op === "signal") relation = "alias";
      if (value.op === "unary" && value.args[0] === "bitNot" &&
          value.args[1].op === "signal") relation = "inverter";
    }
    for (let offset = 0; offset < width; offset++) {
      operation.throwIfAborted();
      const bit = right + offset * step;
      if (writes && !writes.has(bit)) continue;
      if (writeRanges && !writeRanges.some(([start, end]) => {
        const lane = bit - Math.min(...(target.range ?? [0, 0]));
        return start <= lane && lane < end;
      })) continue;
      const reads = readsAt(assignment, offset, undefined, width, (cost) => {
        if (spendPackedLogic(cost)) return true;
        issue(scope, "libertyRtlBitLimit", target.name);
        return false;
      });
      if (reads === null) continue;
      if (!reads) {
        gap();
        continue;
      }
      for (const { signal, readBits } of controls) {
        const input = signals.get(signal);
        const range = input?.range ?? [0, 0];
        const count = Math.abs(range[0] - range[1]) + 1;
        if (!input || count > packedPortWidthLimit) {
          gap();
          continue;
        }
        if (!spendPackedLogic(count)) {
          issue(scope, "libertyRtlBitLimit", target.name);
          continue;
        }
        const selected = reads.get(signal) ?? new Set<number>();
        for (const index of readBits ?? Array.from(
          { length: count }, (_, step) => Math.min(...range) + step,
        )) selected.add(index);
        reads.set(signal, selected);
      }
      const output = packedSignalName(target, bit);
      if (sequential && target.range && packedStorage.has(target.name) && mixedLatchSignals.size) {
        const bits = projectedRegisterBits.get(target.name) ?? new Set<string>();
        bits.add(output);
        projectedRegisterBits.set(target.name, bits);
      }
      markPackedEndpoint(target.name, [output]);
      if (target.range) enqueuePackedNet(target.name);
      for (const [source, bits] of reads) {
        const input = signals.get(source);
        if (!input) continue;
        const names = [...bits].map((index) => packedSignalName(input, index));
        for (const name of names) connect(output, name, relation);
        // Preserve the bit in the witness and stop at the vector register.
        if (input.range && packedStorage.has(input.name) && !mixedLatchSignals.has(input.name))
          for (const name of names) connect(name, input.name, "alias");
        markPackedEndpoint(input.name, names);
        if (input.range) enqueuePackedNet(input.name);
      }
    }
  };
  const projectPortExpression = async (link: DesignPortLink, net: string) => {
    const { from, to, expression, targetSelectIndex, selectIndex } = link;
    const gap = () => issue(to.instance, "libertyPortCoverage", net);
    const operands = portSources(link);
    if (to.field || operands.some(endpoint => "field" in endpoint && endpoint.field)) {
      gap();
      return;
    }
    const endpoints = [...operands, to];
    const bindings = await Promise.all(endpoints.map(async endpoint => {
      const name = endpointName(endpoint);
      const shape = await packedShape(name);
      if (!shape) return;
      const range = shape.range?.every(bound => bound === 0) &&
        !libraryBuses.has(name) ? null : shape.range;
      return { name, range, dimensions: shape.dimensions, signed: shape.signed };
    }));
    const signals = new Map<number, PackedSignal>();
    for (const [id, binding] of bindings.entries()) {
      if (!binding) {
        gap();
        return;
      }
      signals.set(id, binding);
    }
    if (expression?.operands.some(({ bit, range }) => bit !== undefined || range)) {
      gap();
      return;
    }
    const target = operands.length;
    const identity = new Map(operands.map((_, id) => [id, id]));
    const index = { op: "signal", args: 1 } as const;
    let value: AssignmentValue | undefined;
    if (expression) value = remapValue(expression.value, identity, undefined, undefined,
      new Map([...signals].flatMap(([id, signal]) => signal.dimensions ? [[id, signal.dimensions] as const] : [])));
    else if (selectIndex)
      value = selectIndex.part
        ? { op: "indexedPartSelect", args: [0, index, selectIndex.part] }
        : { op: "bitSelect", args: [0, index] };
    else if (from?.bit !== undefined)
      value = { op: "select", args: [0, from.bit, from.bit] };
    else if (from?.range) value = { op: "select", args: [0, ...from.range] };
    else if (from) value = { op: "signal", args: 0 };
    const targetIndex = targetSelectIndex && remapValue(
      targetSelectIndex.value,
      new Map(targetSelectIndex.operands.map((_, id) => [id, id + 1])),
    );
    if (!value || (targetSelectIndex && !targetIndex)) {
      gap();
      return;
    }
    const location = {
      uri: pathToFileURL(link.file).toString(),
      range: { start: { line: Math.max(0, link.line - 1), character: 0 } },
    };
    const assignment: Assignment = {
      kind: "port", location, targets: [target], hasUnresolvedOperands: false,
      inputs: operands.map((_, signal) => ({ signal, kind: "data", edge: null, location })),
      value: convertTracePortValue(value, link.conversion),
      targetRange: to.bit === undefined ? to.range : [to.bit, to.bit],
      targetIndex,
      targetIndexedPart: targetSelectIndex?.part,
    };
    projectAssignment({
      scope: to.instance,
      assignment,
      signals,
      sequential: false,
      readsAt: packedDependencies(
        (id) => signals.has(id) ? signals.get(id)?.range ?? [0, 0] : undefined,
        (id) => bindings[id]?.signed,
        true,
      ),
    });
  };
  for (let index = 0; index < packedNets.length; index++) {
    operation.throwIfAborted();
    const net = packedNets[index];
    if (unresolvedPackedPorts.has(net))
      issue(net.slice(0, net.lastIndexOf(".")), "libertyPortCoverage", net);
    for (const assignment of packedAssignments.get(net) ?? []) {
      if (visitedAssignments.has(assignment)) continue;
      if (assignment.sequential && !mixedLatchSignals.size) continue;
      visitedAssignments.add(assignment);
      projectAssignment(assignment);
    }
    for (const link of packedLinks.get(net) ?? []) {
      if (visitedLinks.has(link)) continue;
      visitedLinks.add(link);
      const { from, to } = link;
      if (!from || link.selectIndex || link.targetSelectIndex) {
        await projectPortExpression(link, net);
        continue;
      }
      const [inputs, outputs] = await Promise.all([portBits(from), portBits(to)]);
      const conversion = link.conversion;
      if (!inputs || !outputs ||
          (conversion && (conversion.fromWidth !== inputs.length ||
                          conversion.toWidth !== outputs.length))) {
        issue(to.instance, "libertyPortCoverage", net);
        continue;
      }
      const relation = conversion?.twoState ? "logic" : "alias";
      const extra = outputs.length - inputs.length;
      const signExtend = extra > 0
        ? conversion?.signExtend ?? (
            from.bit !== undefined || from.range
              ? false
              : (await packedShape(endpointName(from)))?.signed
          )
        : false;
      if (signExtend === undefined)
        issue(to.instance, "libertyPortCoverage", net);
      for (const [bit, output] of outputs.entries()) {
        const input = bit - extra;
        if (input >= 0) connect(output, inputs[input], relation);
        else if (signExtend) connect(output, inputs[0], relation);
      }
      for (const [endpoint, bits] of [[from, inputs], [to, outputs]] as const) {
        const name = endpointName(endpoint);
        markPackedEndpoint(name, bits);
        if (!scannedNets.has(name) && (await packedShape(name))?.range)
          enqueuePackedNet(name);
      }
    }
  }

  const domainsByKey = new Map<
    string,
    {
      id: string;
      clock: string;
      edge: Edge;
      source: string;
      sourceEdge: Edge;
      resolveType:
        | "primaryInput"
        | "userSpecified"
        | "registerOutput"
        | "unresolved"
        | "combinational"
        | "gated"
        | "multipleClocks"
        | "loop"
        | "undriven";
      sourcePath: string[];
      gate?: GateEvidence;
      clockPredicateInputs?: GateInput[];
      sourceClockCandidates?: string[];
      members: Register[];
    }
  >();
  const domainsByRegister = new Map<string, Set<string>>();
  const addRegisterDomain = (signal: string, domain: string) => {
    const ids = domainsByRegister.get(signal) ?? new Set<string>();
    ids.add(domain);
    domainsByRegister.set(signal, ids);
  };
  for (const [signal, memberships] of registers) {
    operation.throwIfAborted();
    for (const entry of memberships) {
      const id = entry.clock + ":" + entry.edge;
      let domain = domainsByKey.get(id);
      if (!domain) {
        const sourcePath = [entry.clock];
        const visited = new Set(sourcePath);
        let source = entry.clock;
        let sourceEdge = entry.edge;
        let resolveType: NonNullable<typeof domain>["resolveType"] =
          "unresolved";
        while (true) {
          if (userSources.has(source)) {
            resolveType = "userSpecified";
            break;
          }
          if (registers.has(source)) {
            resolveType = "registerOutput";
            break;
          }
          if (primaryInputs.has(source)) {
            resolveType = "primaryInput";
            break;
          }
          const incoming = [...(drivers.get(source)?.values() ?? [])];
          if (incoming.length !== 1 || incoming[0].relation === "logic") {
            resolveType = incoming.length ? "combinational" : "undriven";
            break;
          }
          const next = incoming[0];
          if (visited.has(next.signal)) {
            resolveType = "loop";
            break;
          }
          if (next.relation === "inverter") sourceEdge = invertEdge(sourceEdge);
          source = next.signal;
          visited.add(source);
          sourcePath.push(source);
        }
        domain = {
          id,
          clock: entry.clock,
          edge: entry.edge,
          source,
          sourceEdge,
          resolveType,
          sourcePath,
          members: [],
          ...(predicateClocks.has(entry.clock) && { clockPredicateInputs: predicateClocks.get(entry.clock) }),
        };
        domainsByKey.set(id, domain);
      }
      domain.members.push(entry);
      if (mixedLatchSignals.has(signal) && entry.latchPackedRanges) {
        const { dimensions, offsets } = entry.latchPackedRanges;
        for (const [first, end] of offsets) {
          if (end - first > packedPortWidthLimit) {
            issue(signal, "packedRtlBitLimit");
            continue;
          }
          for (let bit = first; bit < end; bit++)
            addRegisterDomain(coordinateEndpoint(signal, undefined, [packedCoordinatesAtOffset(dimensions, bit)]), id);
        }
      } else if (mixedLatchSignals.has(signal) && entry.latchBitRanges) {
        for (const [first, last] of entry.latchBitRanges) {
          if (last - first >= packedPortWidthLimit) {
            issue(signal, "packedRtlBitLimit");
            continue;
          }
          for (let bit = first; bit <= last; bit++)
            addRegisterDomain(packedSignalName({ name: signal, range: [last, first] }, bit), id);
        }
      } else if (projectedRegisterBits.has(signal)) {
        for (const bit of projectedRegisterBits.get(signal)!) addRegisterDomain(bit, id);
      } else addRegisterDomain(signal, id);
    }
  }

  const domains = [...domainsByKey.values()].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  const sources = new Set([
    ...userSources,
    ...domains.map(({ source }) => source),
  ]);
  function resolveAliases(start: string, edge: Edge) {
    const visited = new Set<string>();
    let signal = start;
    while (!visited.has(signal)) {
      visited.add(signal);
      if (userSources.has(signal) || registers.has(signal)) break;
      const incoming = drivers.get(signal);
      if (incoming?.size !== 1) break;
      const driver = incoming.values().next().value!;
      if (driver.relation === "logic") break;
      if (driver.relation === "inverter") edge = invertEdge(edge);
      signal = driver.signal;
    }
    return { signal, edge };
  }
  for (const domain of domains) {
    operation.throwIfAborted();
    if (domain.resolveType !== "combinational") continue;
    const gate = gates.get(domain.source);
    if (!gate || drivers.get(domain.source)?.size !== gate.inputs.length) {
      if (domain.clockPredicateInputs) {
        domain.sourceClockCandidates = [...new Set(domain.clockPredicateInputs.flatMap(input => {
          const parent = resolveAliases(input.signal, input.inverted ? invertEdge(domain.sourceEdge) : domain.sourceEdge);
          return sources.has(parent.signal) ? [clockGroup(parent.signal, parent.edge)] : [];
        }))];
      }
      continue;
    }
    const inputs = gate.inputs.map((input) => ({
      input,
      parent: resolveAliases(
        input.signal,
        input.inverted ? invertEdge(domain.sourceEdge) : domain.sourceEdge,
      ),
    }));
    const known = inputs.filter(
      ({ parent }) =>
        parent.signal !== domain.source && sources.has(parent.signal),
    );
    if (known.length > 1) {
      domain.resolveType = "multipleClocks";
      domain.sourceClockCandidates = [
        ...new Set(
          known.map(({ parent }) => clockGroup(parent.signal, parent.edge)),
        ),
      ];
      continue;
    }
    if (!known.length) continue;
    const carrier = known[0];
    const enable = inputs.find((entry) => entry !== carrier)!;
    const held = registers.get(enable.parent.signal);
    const inactive: Edge = gate.op === "and" ? "low" : "high";
    const carrierLevel = resolveAliases(
      carrier.input.signal,
      carrier.input.inverted ? invertEdge(inactive) : inactive,
    );
    const latchHeld =
      held?.length === 1 &&
      !unresolvedStorage.has(enable.parent.signal) &&
      ["high", "low"].includes(held[0].edge) &&
      (() => {
        const latch = resolveAliases(held[0].clock, held[0].edge);
        return (
          latch.signal === carrierLevel.signal &&
          latch.edge === carrierLevel.edge
        );
      })();
    domain.resolveType = "gated";
    domain.gate = {
      signal: domain.source,
      op: gate.op,
      carrier: carrier.input,
      enable: enable.input,
      kind: latchHeld ? "latchHeldEnable" : "combinational",
      parentClockGroup: clockGroup(carrier.parent.signal, carrier.parent.edge),
    };
  }

  const crossings: {
    source: string;
    destination: string;
    from: string;
    to: string;
    path: string[];
    synchronizer?: { stages: string[]; rule: "directSingleBitStages" };
  }[] = [];
  const consumers = new Map<string, Map<string, Driver["relation"]>>();
  for (const [target, incoming] of drivers)
    for (const driver of incoming.values()) {
      const outgoing = consumers.get(driver.signal) ?? new Map();
      outgoing.set(target, driver.relation);
      consumers.set(driver.signal, outgoing);
    }
  const directlyClocking = new Set(
    domains.flatMap(({ sourcePath }) => sourcePath),
  );
  const sampledSignal = (target: string) => {
    const source = samples.get(target);
    if (!source || drivers.get(target)?.size !== 1) return;
    return resolveAliases(source, "rising");
  };
  function synchronizer(source: string, target: string, id: string) {
    const domain = domainsByKey.get(id)!;
    if (domain.edge !== "rising" && domain.edge !== "falling") return;
    if (
      domainsByRegister.get(target)?.size !== 1 ||
      unresolvedStorage.has(target) ||
      !scalarStorage.has(source)
    )
      return;
    const firstSample = sampledSignal(target);
    if (firstSample?.signal !== source || firstSample.edge !== "rising") return;
    const stages = [target];
    while (stages.length < synchronizerStages) {
      operation.throwIfAborted();
      const stage = stages.at(-1)!;
      let fanout = stage;
      const scanned = new Set(stages.slice(0, -1));
      while (true) {
        if (
          scanned.has(fanout) ||
          exposedOutputs.has(fanout) ||
          directlyClocking.has(fanout)
        )
          return;
        scanned.add(fanout);
        const outgoing = consumers.get(fanout);
        if (outgoing?.size !== 1) return;
        const [next, relation] = outgoing.entries().next().value!;
        fanout = next;
        if (relation !== "alias") break;
      }
      if (
        scanned.has(fanout) ||
        unresolvedStorage.has(fanout) ||
        domainsByRegister.get(fanout)?.size !== 1
      )
        return;
      const nextDomain = domainsByKey.get(
        domainsByRegister.get(fanout)!.values().next().value!,
      )!;
      const sample = sampledSignal(fanout);
      if (
        nextDomain.source !== domain.source ||
        nextDomain.sourceEdge !== domain.sourceEdge ||
        sample?.signal !== stage ||
        sample.edge !== "rising"
      )
        return;
      stages.push(fanout);
    }
    return { stages, rule: "directSingleBitStages" as const };
  }
  const crossingKeys = new Set<string>();
  for (const [destination, targetDomains] of domainsByRegister) {
    operation.throwIfAborted();
    if (crossings.length >= pathLimit) {
      issue(root ?? "", "crossingLimit");
      break;
    }
    const queue = [destination];
    const downstream = new Map<string, string | undefined>([
      [destination, undefined],
    ]);
    search: for (let index = 0; index < queue.length; index++) {
      operation.throwIfAborted();
      const source = queue[index];
      const sourceDomains =
        index === 0 ? undefined : domainsByRegister.get(source);
      if (sourceDomains) {
        for (const from of sourceDomains)
          for (const to of targetDomains) {
            const a = domainsByKey.get(from)!;
            const b = domainsByKey.get(to)!;
            if (
              from === to ||
              (a.source === b.source &&
                a.sourceEdge === b.sourceEdge &&
                a.resolveType !== "loop" &&
                b.resolveType !== "loop")
            )
              continue;
            const key = JSON.stringify([source, destination, from, to]);
            if (crossingKeys.has(key)) continue;
            if (crossings.length >= pathLimit) {
              issue(root ?? "", "crossingLimit");
              break search;
            }
            crossingKeys.add(key);
            const path = [source];
            for (
              let child = downstream.get(source);
              child !== undefined;
              child = downstream.get(child)
            )
              path.push(child);
            crossings.push({
              source,
              destination,
              from,
              to,
              path,
              synchronizer: synchronizer(source, destination, to),
            });
          }
        continue;
      }
      if (index > 0 && (mixedLatchSignals.has(source) || projectedRegisterBits.has(source))) continue;
      if (index > 0 && unresolvedStorage.has(source)) continue;
      for (const driver of drivers.get(source)?.values() ?? []) {
        if (downstream.has(driver.signal)) continue;
        if (queue.length >= pathLimit) {
          issue(destination, "pathSearchLimit");
          break;
        }
        downstream.set(driver.signal, source);
        queue.push(driver.signal);
      }
    }
  }

  // Evaluate through points on individual routes in the same graph used
  // above. Stop at sequential boundaries and discard combinational loops.
  let remainingThroughSteps = edgeLimit;
  function visitCrossingPaths(
    crossing: (typeof crossings)[number],
    visit: (path: string[]) => boolean,
  ) {
    type Frame = { signal: string; inputs: Iterator<Driver> };
    const path: Frame[] = [];
    const active = new Set<string>();
    let remaining = pathLimit;
    const push = (signal: string) => {
      const inputs = drivers.get(signal)?.values() ?? [][Symbol.iterator]();
      path.push({
        signal,
        inputs,
      });
      active.add(signal);
    };
    push(crossing.destination);
    while (path.length) {
      operation.throwIfAborted();
      if (remaining-- <= 0 || remainingThroughSteps-- <= 0) return false;
      const frame = path.at(-1)!;
      if (frame.signal === crossing.source) {
        const witness = path.map(({ signal }) => signal).reverse();
        if (visit(witness)) return true;
      } else {
        const next = frame.inputs.next();
        if (!next.done) {
          const { signal } = next.value;
          if (
            !active.has(signal) &&
            (signal === crossing.source ||
              (!domainsByRegister.has(signal) &&
                !mixedLatchSignals.has(signal) && !projectedRegisterBits.has(signal) &&
                !unresolvedStorage.has(signal)))
          )
            push(signal);
          continue;
        }
      }
      active.delete(frame.signal);
      path.pop();
    }
    return true;
  }
  if (!moduleCount) issue(root ?? "", "noModuleEvidence");
  const groups = new Map<
    string,
    {
      source: string;
      edge: Edge;
      resolveType: (typeof domains)[number]["resolveType"];
      clocks: string[];
      registers: Set<string>;
      latches: Set<string>;
      flipFlopBits: Map<string, StorageCoverage>;
      latchBits: Map<string, StorageCoverage>;
      parentClockGroups: string[];
      gates: GateEvidence[];
    }
  >();
  for (const domain of domains) {
    const id = clockGroup(domain.source, domain.sourceEdge);
    const group = groups.get(id) ?? {
      source: domain.source,
      edge: groupEdge(domain.sourceEdge),
      resolveType: domain.resolveType,
      clocks: [],
      registers: new Set<string>(),
      latches: new Set<string>(),
      flipFlopBits: new Map<string, StorageCoverage>(),
      latchBits: new Map<string, StorageCoverage>(),
      gates: [],
      parentClockGroups: [...(domainsByRegister.get(domain.source) ?? [])]
        .map((id) => domainsByKey.get(id)!)
        .map(({ source, sourceEdge }) => clockGroup(source, sourceEdge))
        .filter((parent) => parent !== id),
    };
    group.clocks.push(domain.id);
    if (domain.clockPredicateInputs && domain.sourceClockCandidates?.length)
      group.parentClockGroups.push(...domain.sourceClockCandidates);
    if (domain.gate) {
      group.gates.push(domain.gate);
      group.parentClockGroups.push(domain.gate.parentClockGroup);
    }
    for (const member of domain.members) {
      group.registers.add(member.signal);
      const latch = member.edge === "high" || member.edge === "low";
      if (latch) group.latches.add(member.signal);
      const bits = latch ? group.latchBits : group.flipFlopBits;
      const coverage = bits.get(member.signal) ?? { ranges: [], unresolved: false };
      // Each Liberty storage member already represents one lane.
      const measured = storage.get(member) ?? { width: 1, ranges: [[0, 1] as [number, number]], unresolved: false };
      coverage.width ??= measured.width;
      coverage.unresolved ||= measured.unresolved;
      for (const range of measured.ranges) coverage.ranges.push(range);
      bits.set(member.signal, coverage);
    }
    groups.set(id, group);
  }
  return {
    schemaVersion: 1,
    root: root ?? null,
    moduleCount,
    domains,
    sourceGroups: [...groups].map(
      ([id, { registers, latches, flipFlopBits, latchBits, parentClockGroups, ...group }]) => {
        const flops = countStorageBits(flipFlopBits);
        const held = countStorageBits(latchBits);
        return {
          id,
          ...group,
          registerCount: registers.size,
          latchCount: latches.size,
          flipFlopCount: flops.count,
          latchBitCount: held.count,
          storageCountComplete: flops.complete && held.complete,
          parentClockGroups: [...new Set(parentClockGroups)],
        };
      },
    ),
    crossings,
    visitCrossingPaths,
    inputPins,
    ...(libertyCells.length && { libertyCells }),
    issues,
    issuesOmitted: issueKeys.size - issues.length,
    complete: !issueKeys.size,
  };
}
