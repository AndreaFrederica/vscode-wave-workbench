// SPDX-License-Identifier: MPL-2.0

import { findSignal } from "./signal-lookup";
import type { Signal } from "./shared/protocol";
import {
  digitalValue,
  readSignalEventRecords,
  readSignalEvents,
  type CompareSource,
} from "./wave-compare";
import type { AssignmentValue, GuardExpression, VideTrace } from "./rtl-trace";
import {
  caseEntrySampleKey,
  evaluateGuard,
  guardSampleKey,
  type buildTemporalTrace,
  type RecordedWriter,
  type RecordedWordWriter,
} from "./rtl-trace-candidates";
import { caseEntryOperandIds, evaluateTraceValue, resolvePackedSelection, sliceTraceBits, traceInteger, traceValueShapes, type TraceOperand } from "./rtl-trace-values";

type Graph = ReturnType<typeof buildTemporalTrace>;
type UnknownTrace = Pick<VideTrace, "signals" | "root" | "assignments" | "scope" | "frontier">;
type ExpressionStage = {
  target: number;
  expression: AssignmentValue;
  location: VideTrace["assignments"][number]["location"];
  operands: Map<number, number>;
  observed: string;
  offset: number;
  contributions: { offset: number; width: number }[];
  targetRange?: [number, number];
  contributingRanges?: [number, number][];
  evaluation?: { tick: string; ordinal: number; commitOrdinal: number };
  branches?: BranchEvidence[];
  waits?: ControlEvidence[];
  cases?: CaseEvidence[];
};

type ControlEvidence = {
  location: VideTrace["assignments"][number]["location"];
  tick: string;
  nextOrdinal: number;
  testedCompletions: number;
};

type BranchEvidence = ControlEvidence & { takenWhenTrue: boolean };
type CaseEvidence = ControlEvidence & {
  body: ControlEvidence["location"];
  defaultBranch: boolean;
};

function recordedCaseGuard(
  expression: GuardExpression,
  shape: ReturnType<typeof traceValueShapes>,
  operands: Set<number>,
): GuardExpression | undefined {
  if (expression.op !== "value" || expression.args.op !== "caseMatch") return;
  const [selector, labels, [first, last], kind] = expression.args.args;
  if (first < 0 || first >= last || last > labels.length || !addOperands(selector, true)) return;
  const prepared: typeof labels = [];
  for (const [index, [label, end]] of labels.entries()) {
    if (end && kind !== "inside") return;
    const lower = prepareTerm(label, index, !end);
    const upper = end && prepareTerm(end, index, false);
    if (!lower || (end && !upper)) return;
    prepared.push(upper ? [lower, upper] : [lower]);
  }
  return { op: "value", args: { op: "caseMatch", args: [selector, prepared, [first, last], kind] } };

  function prepareTerm(term: AssignmentValue, index: number, fourState: boolean): AssignmentValue | undefined {
    if (index >= first && index < last)
      return addOperands(term, fourState) ? term : undefined;
    // Inactive labels still determine the comparison width and signedness.
    const type = shape(term);
    if (type?.signed === undefined) return;
    if (type.fill) return term;
    return { op: "typeShape", args: [type.width, type.signed] };
  }

  function addOperands(term: AssignmentValue, fourState: boolean) {
    const ids = caseEntryOperandIds(term, fourState);
    if (!ids) return false;
    for (const id of ids) operands.add(id);
    return true;
  }
}

function supportsGuardCompletions(guard: GuardExpression): boolean {
  switch (guard.op) {
    case "signal": return true;
    case "value": return supportsBinaryCompletions(guard.args);
    case "not": return supportsGuardCompletions(guard.args);
    case "and":
    case "or": return guard.args.every(supportsGuardCompletions);
  }
}

function supportsBinaryCompletions(expression: AssignmentValue): boolean {
  switch (expression.op) {
    case "signal":
    case "select":
    case "unsignedBit":
    case "fillBit":
      return true;
    case "literal":
      return /^[01]+$/.test(expression.args[0]);
    case "slice":
      return supportsBinaryCompletions(expression.args[0]);
    case "repeat":
      return supportsBinaryCompletions(expression.args[1]);
    case "concat":
    case "conditional":
      return expression.args.every(supportsBinaryCompletions);
    case "unary":
      return expression.args[0] !== "negate" && supportsBinaryCompletions(expression.args[1]);
    case "binary": {
      const [op, left, right] = expression.args;
      return ["bitAnd", "bitOr", "bitXor", "and", "or"].includes(op) &&
        supportsBinaryCompletions(left) && supportsBinaryCompletions(right);
    }
    default:
      return false;
  }
}

function unknownOffsets(samples: ReadonlyMap<number, TraceOperand>, includeHighImpedance = false) {
  const unknowns: { node: number; offset: number }[] = [];
  for (const [node, { bits }] of samples) {
    if (!bits) continue;
    for (let offset = 0; offset < bits.length; offset++) {
      const bit = bits[offset];
      if (bit !== "x" && !(includeHighImpedance && bit === "z")) continue;
      unknowns.push({ node, offset });
      if (unknowns.length > 8) return;
    }
  }
  return unknowns;
}

function completeSamples(
  samples: ReadonlyMap<number, TraceOperand>,
  unknowns: NonNullable<ReturnType<typeof unknownOffsets>>,
  completion: number,
) {
  const filled = new Map<number, TraceOperand>();
  for (const [bit, { node, offset }] of unknowns.entries()) {
    const operand = filled.get(node) ?? samples.get(node)!;
    const value = operand.bits!;
    const binary = (completion >> bit) & 1;
    filled.set(node, { ...operand, bits: value.slice(0, offset) + binary + value.slice(offset + 1) });
  }
  return filled;
}

function recordedControl(
  assignment: VideTrace["assignments"][number],
  evaluation: NonNullable<RecordedWriter["evaluation"]>,
  signals: ReadonlyMap<number, VideTrace["signals"][number]>,
  control: {
    location: ControlEvidence["location"];
    sampleKey(name: string): string;
  } & (
    | { expression: GuardExpression; takenWhenTrue: boolean; wait?: true; caseEntry?: CaseEvidence }
    | { caseGuards: { expression: GuardExpression; takenWhenTrue: boolean }[]; operands: ReadonlySet<number> }
  ),
): ControlEvidence | undefined {
  const isCase = "caseGuards" in control;
  const predicates = isCase ? control.caseGuards : [control];
  if (!isCase && !supportsGuardCompletions(control.expression)) return;
  // Bare if predicates captured for a case arm share that arm's entry coordinates.
  const caseEntry = !isCase ? control.caseEntry : undefined;
  const allowsEarlierSample = isCase || (!isCase && control.wait) || caseEntry;
  // Check every relevant item against one entry snapshot. A single
  // completion must preserve all the decisions that selected the arm.
  const includeHighImpedance = isCase;
  const sampleAlphabet = includeHighImpedance ? /^[01xz]+$/ : /^[01x]+$/;
  const samples = new Map<number, TraceOperand>();
  let entry: { tick: string; nextOrdinal: number } | undefined;
  let incomplete = false;
  const read = (id: number) => {
    const cached = samples.get(id);
    if (cached) return cached;
    const signal = signals.get(id);
    if (signal && signal.instance === assignment.instance) {
      const key = control.sampleKey(signal.name);
      const bits = evaluation.guardEntryValues?.[key]?.toLowerCase();
      const tick = evaluation.guardEntryTicks?.[key];
      const ordinal = evaluation.guardEntryNextOrdinals?.[key];
      const range = signal.packedRange;
      if (bits && sampleAlphabet.test(bits) && tick !== undefined &&
          (allowsEarlierSample ? BigInt(tick) <= BigInt(evaluation.tick) : tick === evaluation.tick) &&
          ordinal !== undefined && ordinal <= evaluation.ordinal &&
          (!caseEntry || caseEntry.tick === tick && caseEntry.nextOrdinal === ordinal) &&
          (!entry || entry.tick === tick && entry.nextOrdinal === ordinal) &&
          (!range || Math.abs(range[0] - range[1]) + 1 === bits.length)) {
        entry = { tick, nextOrdinal: ordinal };
        const sample = { bits, width: bits.length, signed: signal.signed, range };
        samples.set(id, sample);
        return sample;
      }
    }
    incomplete = true;
    return undefined;
  };
  if (isCase) {
    // Completing an unknown index can make a previously unread vector visible.
    for (const id of control.operands) if (!read(id)) return;
  }
  const consistent = predicates.every(({ expression, takenWhenTrue }) => {
    const observed = evaluateGuard(expression, read);
    return observed !== undefined && (observed === 1) === takenWhenTrue;
  });
  if (!consistent || incomplete || !entry) return;
  const unknowns = unknownOffsets(samples, includeHighImpedance);
  if (!unknowns) return;
  const testedCompletions = 2 ** unknowns.length;
  for (let completion = 0; completion < testedCompletions; completion++) {
    const filled = completeSamples(samples, unknowns, completion);
    if (!predicates.every(({ expression, takenWhenTrue }) =>
      evaluateGuard(expression, id => filled.get(id) ?? samples.get(id)) === Number(takenWhenTrue)
    )) return;
  }
  return { location: control.location, ...entry, testedCompletions };
}

function sameControlLocation(a: ControlEvidence["location"], b: ControlEvidence["location"]) {
  return a.uri === b.uri && a.range.start.line === b.range.start.line &&
    a.range.start.character === b.range.start.character;
}

function recordedCases(
  assignment: VideTrace["assignments"][number],
  evaluation: NonNullable<RecordedWriter["evaluation"]>,
  signals: ReadonlyMap<number, VideTrace["signals"][number]>,
): CaseEvidence[] | undefined {
  const guards = assignment.guards?.filter(guard => guard.caseSelector) ?? [];
  const shape = traceValueShapes(id => {
    const signal = signals.get(id);
    const range = signal?.packedRange;
    return range && { range, width: Math.abs(range[0] - range[1]) + 1, signed: signal.signed };
  });
  const evidence: CaseEvidence[] = [];
  for (const { selector, body, defaultBranch } of assignment.caseEntries ?? []) {
    const matches = guards.filter(guard => sameControlLocation(guard.caseSelector!, selector));
    if (!matches.length || matches.filter(guard => guard.takenWhenTrue).length !== Number(!defaultBranch))
      return;
    const operands = new Set<number>();
    const caseGuards = matches.flatMap(({ expression, takenWhenTrue }) => {
      const prepared = expression && recordedCaseGuard(expression, shape, operands);
      return prepared ? [{ expression: prepared, takenWhenTrue }] : [];
    });
    if (caseGuards.length !== matches.length) return;
    const entry = recordedControl(assignment, evaluation, signals, {
      location: selector, caseGuards, operands,
      sampleKey: name => caseEntrySampleKey(selector, defaultBranch, name),
    });
    if (!entry) return;
    evidence.push({ ...entry, body, defaultBranch });
  }
  if (guards.some(guard => !evidence.some(entry => sameControlLocation(entry.location, guard.caseSelector!)))) return;
  return evidence;
}

export function unknownPessimism(trace: UnknownTrace, graph?: Graph) {
  if (!graph || trace.scope !== "elaborated") return;
  const { nodes, edges } = graph;
  const target = nodes.findIndex(point => point.signal === trace.root && point.value?.includes("x"));
  const point = nodes[target];
  if (!point?.value || point.bit !== undefined || point.sampleOnly || !/^[01x]+$/.test(point.value)) return;
  const signals = new Map(trace.signals.map(signal => [signal.id, signal]));
  const frontier = new Map<number, UnknownTrace["frontier"]>();
  for (const entry of trace.frontier) {
    const entries = frontier.get(entry.signal) ?? [];
    entries.push(entry);
    frontier.set(entry.signal, entries);
  }
  const drivers = new Map<number, number[]>();
  for (const [index, assignment] of trace.assignments.entries()) {
    for (const id of assignment.targets) {
      const indices = drivers.get(id) ?? [];
      indices.push(index);
      drivers.set(id, indices);
    }
  }
  const incoming = new Map<number, Graph["edges"]>();
  for (const edge of edges) {
    const targetEdges = incoming.get(edge.target) ?? [];
    targetEdges.push(edge);
    incoming.set(edge.target, targetEdges);
  }

  const samples = new Map<number, TraceOperand>();
  const recordedSamples = new Map<string, number>();
  const sampledSignals = new Map<number, number>();
  const leaves = new Map<number, TraceOperand>();
  const stages: ExpressionStage[] = [];
  const active = new Set<number>();

  function collectSample(node: number) {
    let sample = samples.get(node);
    if (sample) return sample;
    const point = nodes[node];
    const signal = point && signals.get(point.signal);
    const bits = point?.value;
    if (!signal || point.bit !== undefined || !bits || !/^[01x]+$/.test(bits)) return;
    const range = signal.packedRange;
    if (range && Math.abs(range[0] - range[1]) + 1 !== bits.length) return;
    sample = { bits, width: bits.length, range, signed: signal.signed };
    samples.set(node, sample);
    return sample;
  }

  function expressionAt(
    node: number,
    writer?: RecordedWordWriter,
    word = false,
  ): ExpressionStage | undefined {
    const point = nodes[node];
    const indices = drivers.get(point.signal);
    if (point.sampleOnly) return;
    const recorded = writer?.evaluation;
    const index = recorded ? writer.assignment : indices?.length === 1 ? indices[0] : undefined;
    if (index === undefined || !indices?.includes(index)) return;
    const assignment = trace.assignments[index];
    const expression = assignment.value;
    if (assignment.hasUnresolvedOperands && !assignment.unresolvedControlOnly ||
        assignment.targets.length !== 1 ||
        assignment.targetCoordinates || assignment.targetElementIndex || assignment.targetField ||
        !expression || !supportsBinaryCompletions(expression)) return;

    const procedural = assignment.kind === "blocking" || assignment.kind === "nonblocking";
    const sample = samples.get(node)!;
    const targetRange = assignment.targetIndex ? writer?.targetRange : assignment.targetRange;
    const targetValue = sample.bits!;
    let observed = targetValue;
    let offset = 0;
    let clipped = false;
    if (assignment.targetIndex) {
      if (!procedural || !sample.range || !targetRange || !recorded?.operandValues) return;
      const attempted = writer?.attemptedTargetRange ?? targetRange;
      const read = (id: number) => {
        const signal = signals.get(id);
        if (!signal || signal.instance !== assignment.instance) return;
        const bits = recorded.operandValues?.[signal.name];
        const range = signal.packedRange;
        if (!bits || !/^[01]+$/.test(bits) ||
            (range && Math.abs(range[0] - range[1]) + 1 !== bits.length)) return;
        return { bits, width: bits.length, signed: signal.signed, range };
      };
      const selector = assignment.targetIndex;
      if (selector.op === "packedIndexedSelect") {
        const selection = resolvePackedSelection(selector, term => evaluateTraceValue(term, undefined, read));
        if (selection?.range?.[0] !== attempted[0] || selection.range[1] !== attempted[1]) return;
      } else {
        if (selector.op !== "signal") return;
        const operand = read(selector.args);
        const base = operand && traceInteger(operand.bits, operand.signed);
        if (base === undefined) return;
        const part = assignment.targetIndexedPart;
        const delta = BigInt((part?.width ?? 1) - 1);
        const low = part?.ascendingIndices === false ? base - delta : base;
        const high = part?.ascendingIndices === false ? base : base + delta;
        const ascending = sample.range[0] <= sample.range[1];
        if (BigInt(attempted[0]) !== (ascending ? low : high) ||
            BigInt(attempted[1]) !== (ascending ? high : low)) return;
        const first = Math.max(Number(low), Math.min(...sample.range));
        const last = Math.min(Number(high), Math.max(...sample.range));
        if (first > last || targetRange[0] !== (ascending ? first : last) ||
            targetRange[1] !== (ascending ? last : first)) return;
      }
      clipped = writer?.attemptedTargetRange !== undefined;
    }
    if (targetRange) {
      if (!procedural || !sample.range ||
          writer?.targetRange?.[0] !== targetRange[0] ||
          writer.targetRange[1] !== targetRange[1])
        return;
      const written = sliceTraceBits(observed, sample.range, ...targetRange);
      if (!written) return;
      observed = written;
      offset = Math.abs(targetRange[0] - sample.range[0]);
    } else if (writer?.targetRange) return;
    const contributingRanges = writer?.contributingRanges;
    const contributions = [];
    const evaluationValue = recorded?.value;
    if (clipped) {
      const attempted = writer!.attemptedTargetRange!;
      const width = Math.abs(attempted[0] - attempted[1]) + 1;
      if (!evaluationValue || evaluationValue.length !== width || !/^[01x]+$/.test(evaluationValue))
        return;
      const rhsOffset = assignment.kind === "blocking"
        ? Math.abs(targetRange![0] - attempted[0])
        : width - observed.length;
      if (!contributingRanges && observed !== evaluationValue.slice(rhsOffset, rhsOffset + observed.length))
        return;
      if (!contributingRanges) contributions.push({ offset, width: observed.length });
      offset -= rhsOffset;
      observed = evaluationValue;
    }
    if (contributingRanges) {
      if (!word || !sample.range) return;
      const evaluated = evaluationValue;
      if (!evaluated || evaluated.length !== observed.length || !/^[01x]+$/.test(evaluated))
        return;
      for (const range of contributingRanges) {
        const visible = sliceTraceBits(targetValue, sample.range, ...range);
        const start = Math.abs(range[0] - sample.range[0]);
        const rhsOffset = start - offset;
        if (!visible || rhsOffset < 0 ||
            visible !== evaluated.slice(rhsOffset, rhsOffset + visible.length))
          return;
        contributions.push({ offset: start, width: visible.length });
      }
      observed = evaluated;
    } else if (!clipped) contributions.push({ offset, width: observed.length });
    if (!contributions.some(part => targetValue.slice(part.offset, part.offset + part.width).includes("x")))
      return;
    let branches: BranchEvidence[] | undefined;
    let waits: ControlEvidence[] | undefined;
    let cases: CaseEvidence[] | undefined;
    if (procedural) {
      if (!recorded?.operandValues || recorded.value !== observed) return;
      if (assignment.caseEntries?.length || assignment.guards?.some(guard => guard.caseSelector)) {
        cases = recordedCases(assignment, recorded, signals);
        if (!cases) return;
      }
      if (assignment.guards?.length) {
        for (const guard of assignment.guards) {
          if (guard.caseSelector) continue;
          if (!guard.expression) return;
          const selectedCase = assignment.caseEntries?.find(entry =>
            entry.localCaptureIfPredicates?.some(predicate => sameControlLocation(predicate, guard.location)));
          const caseEntry = selectedCase && cases?.find(entry => sameControlLocation(entry.location, selectedCase.selector));
          const evidence = recordedControl(assignment, recorded, signals, {
            ...guard, expression: guard.expression, caseEntry, sampleKey: name => guardSampleKey(guard, name),
          });
          if (!evidence) return;
          (branches ??= []).push({ ...evidence, takenWhenTrue: guard.takenWhenTrue });
        }
      }
      const waitLocations = [...assignment.waitEntries ?? [], ...assignment.standaloneWaitEntries ?? []];
      if (waitLocations.length) {
        waits = [];
        for (const location of waitLocations) {
          const predicate = assignment.waitPredicates?.find(({ location: source }) => sameControlLocation(source, location));
          if (!predicate) return;
          const { line, character } = location.range.start;
          const suffix = (line + 1) + "_" + (character + 1) + "_";
          const evidence = (["w", "p"] as const).map(prefix => recordedControl(assignment, recorded, signals, {
            ...predicate, takenWhenTrue: true, wait: true, sampleKey: name => prefix + suffix + name,
          })).find(candidate => candidate !== undefined);
          if (!evidence) return;
          waits.push(evidence);
        }
      }
    } else if (!assignment.delayFreeContinuous || indices.length !== 1 || assignment.hasUnresolvedOperands) return;
    if (assignment.hasUnresolvedOperands && !waits?.length) return;
    if (frontier.get(point.signal)?.some(entry => {
      const location = entry.location;
      return entry.reason !== "unresolvedProceduralTiming" || !location ||
        !waits?.some(wait => sameControlLocation(wait.location, location));
    })) return;

    const operands = new Map<number, number>();
    const useRecordedOperands = word || !!assignment.targetIndex;
    for (const edge of incoming.get(node) ?? []) {
      if (edge.assignment !== index || edge.kind === "trigger" ||
          (word && edge.recordedCommitOrdinal !== writer?.commitOrdinal)) continue;
      const source = nodes[edge.source];
      if (useRecordedOperands && source.bit !== undefined) continue;
      if (procedural) {
        const signal = source && signals.get(source.signal);
        const values = recorded!.operandValues!;
        if (edge.rhsSampleEvidence !== "recordedEvaluation" ||
            !signal || signal.instance !== assignment.instance ||
            !Object.hasOwn(values, signal.name) || values[signal.name].toLowerCase() !== source.value)
          continue;
      } else {
        // Earlier states can also explain a same-tick continuous transition.
        if (source?.beforeTick) continue;
        if (source?.tick !== point.tick || edge.rhsSample === "differs") return;
      }
      if (!collectSample(edge.source)) return;
      const previous = operands.get(source.signal);
      if (previous !== undefined && previous !== edge.source) return;
      operands.set(source.signal, edge.source);
    }
    const evaluated = evaluateTraceValue(expression, observed.length, id => {
      const source = operands.get(id);
      if (source !== undefined) return samples.get(source);
      if (!useRecordedOperands) return;
      // The graph can project a writer's inputs onto its contributing bits.
      // Re-evaluate at assignment width with the full sample from its log.
      const signal = signals.get(id);
      if (!signal || signal.instance !== assignment.instance ||
          !assignment.inputs.some(input =>
            input.signal === id && input.kind === "data" && !input.hierarchical))
        return;
      const bits = recorded?.operandValues?.[signal.name]?.toLowerCase();
      const range = signal.packedRange;
      if (!bits || !/^[01x]+$/.test(bits) ||
          (range && Math.abs(range[0] - range[1]) + 1 !== bits.length)) return;
      const key = recorded!.ordinal + ":" + id;
      let sampleId = recordedSamples.get(key);
      if (sampleId === undefined) {
        sampleId = nodes.length + recordedSamples.size;
        recordedSamples.set(key, sampleId);
        sampledSignals.set(sampleId, id);
        samples.set(sampleId, { bits, width: bits.length, signed: signal.signed, range });
      }
      operands.set(id, sampleId);
      return samples.get(sampleId);
    });
    if (evaluated?.bits !== observed) return;
    return {
      target: node, expression, location: assignment.location, operands, observed, offset,
      targetRange, contributions, contributingRanges,
      evaluation: procedural && recorded && writer
        ? { tick: recorded.tick, ordinal: recorded.ordinal, commitOrdinal: writer.commitOrdinal }
        : undefined,
      branches,
      waits,
      cases,
    };
  }

  const visited = new Set<number>();
  function collect(node: number): boolean {
    if (active.has(node)) return false;
    if (visited.has(node)) return true;
    visited.add(node);
    const sample = samples.get(node)!;
    const point = nodes[node];
    const writers = point?.recordedWordWriters;
    const current = !point || !sample.bits!.includes("x") ? [] :
      writers ? writers.flatMap(writer => expressionAt(node, writer, true) ?? []) :
      [expressionAt(node, point.recordedWriter)].filter(stage => stage !== undefined);
    if (node === target && !current.length) return false;
    if (!current.length) {
      leaves.set(node, sample);
      return true;
    }
    const coverage = new Set<number>();
    const unresolved = nodes[node].recordedWordUnresolved ?? [];
    for (const stage of current) {
      for (const part of stage.contributions) {
        for (let offset = part.offset; offset < part.offset + part.width; offset++) {
          if (coverage.has(offset)) return false;
          const range = sample.range;
          const bit = range && range[0] + offset * (range[0] <= range[1] ? 1 : -1);
          if (bit !== undefined && unresolved.some(([left, right]) =>
            bit >= Math.min(left, right) && bit <= Math.max(left, right))) return false;
          coverage.add(offset);
        }
      }
    }
    if (node !== target && coverage.size < sample.width) {
      // Unknown bits outside the proven contributions are independent inputs
      // when the word is read by another expression.
      const outside = Array.from(sample.bits!, (bit, offset) =>
        coverage.has(offset) ? "0" : bit).join("");
      if (outside.includes("x")) leaves.set(node, { ...sample, bits: outside });
    }
    active.add(node);
    for (const stage of current)
      for (const source of stage.operands.values())
        if (!collect(source)) return false;
    active.delete(node);
    stages.push(...current);
    return true;
  }

  if (!collectSample(target) || !collect(target)) return;
  const rootStages = stages.filter(stage => stage.target === target);

  const unknownBits = unknownOffsets(leaves);
  if (!unknownBits?.length) return;
  const observed = point.value;
  const resolved = new Array<string>(observed.length);
  const count = 2 ** unknownBits.length;
  for (let completion = 0; completion < count; completion++) {
    const filled = completeSamples(samples, unknownBits, completion);
    for (const stage of stages) {
      const sample = filled.get(stage.target) ?? samples.get(stage.target)!;
      const bits = evaluateTraceValue(stage.expression, stage.observed.length, id => {
        const source = stage.operands.get(id);
        return source === undefined ? undefined : filled.get(source) ?? samples.get(source);
      })?.bits;
      if (!bits || !/^[01]+$/.test(bits) || bits.length !== stage.observed.length) return;
      let full = sample.bits!;
      for (const { offset, width } of stage.contributions) {
        const rhsOffset = offset - stage.offset;
        const value = bits.slice(rhsOffset, rhsOffset + width);
        for (let bit = 0; bit < width; bit++) {
          if (stage.observed[rhsOffset + bit] !== "x" &&
              stage.observed[rhsOffset + bit] !== value[bit]) return;
        }
        full = full.slice(0, offset) + value + full.slice(offset + width);
      }
      filled.set(stage.target, { ...sample, bits: full });
    }
    const result = filled.get(target)!.bits!;
    for (let bit = 0; bit < result.length; bit++) {
      resolved[bit] = completion === 0 || resolved[bit] === result[bit] ? result[bit] : "x";
    }
  }
  const binaryCompletions = resolved.join("");
  if (binaryCompletions === observed) return;
  const root = rootStages.find(stage => stage.contributions.some(({ offset, width }) =>
    binaryCompletions.slice(offset, offset + width) !== observed.slice(offset, offset + width)
  ))!;
  return {
    kind: "possiblePessimism" as const,
    tick: point.tick,
    observed,
    binaryCompletions,
    testedCompletions: count,
    assignment: root.location,
    targetRange: root.targetRange,
    evaluation: root.evaluation,
    branches: root.branches,
    waits: root.waits,
    cases: root.cases,
    writes: point.recordedWordWriters ? rootStages.map(stage => ({
      assignment: stage.location,
      targetRange: stage.targetRange,
      contributingRanges: stage.contributingRanges,
      evaluation: stage.evaluation,
      branches: stage.branches,
      waits: stage.waits,
      cases: stage.cases,
    })) : undefined,
    through: stages.length > rootStages.length ? stages.filter(stage => stage.target !== target).map(stage => ({
      signal: signals.get(nodes[stage.target].signal)!.name,
      instance: signals.get(nodes[stage.target].signal)!.instance,
      assignment: stage.location,
      targetRange: stage.targetRange,
      contributingRanges: stage.contributingRanges,
      evaluation: stage.evaluation,
      branches: stage.branches,
      waits: stage.waits,
      cases: stage.cases,
    })) : undefined,
    inputs: [...leaves.keys()].map(node => {
      const { name, instance } = signals.get(nodes[node]?.signal ?? sampledSignals.get(node)!)!;
      return { signal: name, instance, value: samples.get(node)?.bits };
    }),
  };
}

export async function firstUnknown(
  source: CompareSource,
  signal: string,
  from: string | undefined,
  to: string,
  operation: AbortSignal,
) {
  for await (const event of unknownOnsets(source, signal, from, to, operation))
    return event;
  return null;
}

export type UnknownOnsetPosition = { tick: string; changeOrder?: number };
type EnteredBit = { offset: number; changeOrder?: number };

function unknownWindow(source: CompareSource, from: string | undefined, to: string, resumeFrom?: UnknownOnsetPosition) {
  const lower = BigInt(source.meta.start);
  const upper = BigInt(source.meta.end);
  const parse = (raw: string) => {
    if (!/^\d{1,20}$/.test(raw))
      throw Error("Use an exact decimal waveform tick.");
    const result = BigInt(raw);
    if (result < lower || result > upper)
      throw Error("Unknown search tick outside the waveform.");
    return result;
  };
  const first = from === undefined ? lower : parse(from);
  const begin = resumeFrom ? parse(resumeFrom.tick) : first;
  const end = parse(to);
  if (begin < first || end < begin) throw Error("Unknown search position outside its time range.");
  return { begin, end, seed: begin > lower ? begin - 1n : begin };
}

function enteredUnknownBits(value: string, previous: string | undefined, state: "x" | "z",
  orders?: Uint32Array, firstOffset = 0): EnteredBit[] {
  const entered: EnteredBit[] = [];
  for (let offset = 0; offset < value.length; offset++) {
    if (value[offset] === previous?.[offset]) continue;
    if (orders && previous !== undefined) orders[offset]++;
    if (value[offset] === state)
      entered.push({ offset: firstOffset + offset, changeOrder: previous !== undefined ? orders?.[offset] : undefined });
  }
  return entered;
}

export async function* unknownOnsets(
  source: CompareSource,
  signal: string | Signal,
  from: string | undefined,
  to: string,
  operation: AbortSignal,
  resumeFrom?: UnknownOnsetPosition,
  state: "x" | "z" = "x",
  byBit = false,
) {
  const { begin, end, seed } = unknownWindow(source, from, to, resumeFrom);
  const descriptor = typeof signal === "string" ? await findSignal(source.backend, signal, ".") : signal;
  if (!descriptor.supported || descriptor.real)
    throw Error("Choose a dumped digital signal.");
  const ordered = source.meta.supportsOrderedHistory === true;
  const events = readSignalEvents(source, descriptor, seed, end, operation, ordered);
  yield* unknownOnsetsFromEvents(events, descriptor, begin, ordered, resumeFrom, state, byBit);
}

export async function* unknownOnsetsFromEvents(
  events: AsyncIterable<[bigint, string]>,
  descriptor: Signal,
  begin: bigint,
  ordered: boolean,
  resumeFrom: UnknownOnsetPosition | undefined,
  state: "x" | "z",
  byBit: boolean,
) {
  const bitOrders = byBit && ordered && descriptor.width > 1 ? new Uint32Array(descriptor.width) : undefined;
  let previous: string | undefined;
  let lastTick: bigint | undefined;
  let order = 0;
  for await (const [tick, raw] of events) {
    const value = digitalValue(raw, descriptor);
    if (byBit && value === previous) continue;
    if (tick !== lastTick) {
      order = 0;
      bitOrders?.fill(0);
    }
    lastTick = tick;
    if (!byBit || (previous !== undefined && value !== undefined)) order++;
    const changeOrder = ordered && previous !== undefined ? order : undefined;
    const enteredBits = byBit && value ? enteredUnknownBits(value, previous, state, bitOrders) : [];
    const enters = byBit ? enteredBits.length > 0 : value?.includes(state) && !previous?.includes(state);
    if (tick >= begin && (tick > begin || resumeFrom?.changeOrder === undefined ||
        (changeOrder ?? 0) >= resumeFrom.changeOrder) && value && enters)
      yield {
        tick: String(tick),
        value,
        previous,
        changeOrder,
        firstObservedSample: previous === undefined,
        ordered,
        ...(byBit && { enteredBits }),
      };
    previous = value;
  }
}

export async function* packedUnknownOnsets(source: CompareSource, width: number, pieces: { signal: Signal; offset: number }[],
  from: string | undefined, to: string, operation: AbortSignal, resumeFrom?: UnknownOnsetPosition) {
  const { begin, end, seed } = unknownWindow(source, from, to, resumeFrom);
  const localOrder = source.meta.supportsOrderedHistory === true;
  const sequenceRecorded = localOrder && source.meta.supportsEventSequence === true;
  const parts = pieces.map(({ signal, offset }) => ({
    signal, offset, value: undefined as string | undefined,
    orders: localOrder ? new Uint32Array(signal.width) : undefined,
    iterator: readSignalEventRecords(source, signal, seed, end, operation, localOrder, 4096, sequenceRecorded),
  }));
  const valueAt = () => {
    if (!parts.some(part => part.value !== undefined)) return;
    const samples = Array<string>(width).fill("?");
    for (const { offset, value } of parts)
      if (value !== undefined)
        for (let i = 0; i < value.length; i++) samples[offset + i] = value[i];
    return samples.join("");
  };
  type Change = { part: typeof parts[number]; value: string; sequence: number | null | undefined };
  try {
    const heads = await Promise.all(parts.map(({ iterator }) => iterator.next()));
    for (;;) {
      operation.throwIfAborted();
      let tick: bigint | undefined;
      for (const head of heads)
        if (!head.done && (tick === undefined || head.value[0] < tick)) tick = head.value[0];
      if (tick === undefined) return;
      const changes: Change[] = [];
      let changedParts = 0;
      let ordered = localOrder;
      const sequences = new Set<number>();
      await Promise.all(parts.map(async (part, index) => {
        let head = heads[index];
        let prior = part.value;
        let priorSequence = -1;
        let changed = false;
        part.orders?.fill(0);
        while (!head.done && head.value[0] === tick) {
          const [, raw, sequence] = head.value;
          const value = digitalValue(raw, part.signal);
          if (value === undefined) throw Error("A packed fragment contains an unsupported waveform value.");
          if (value !== prior) {
            changes.push({ part, value, sequence });
            changed = true;
            prior = value;
            if (typeof sequence !== "number" || sequence <= priorSequence || sequences.has(sequence)) {
              ordered = false;
            } else {
              sequences.add(sequence);
              priorSequence = sequence;
            }
          }
          head = await part.iterator.next();
        }
        if (changed) changedParts++;
        heads[index] = head;
      }));
      ordered = localOrder && (changedParts <= 1 || (sequenceRecorded && ordered));
      if (ordered && changedParts > 1) changes.sort((a, b) => a.sequence! - b.sequence!);
      const beforeSlot = valueAt();
      let current = beforeSlot;
      const slotEntries: EnteredBit[] = [];
      let order = 0;
      for (const { part, value } of changes) {
        const firstSample = part.value === undefined;
        const enteredBits = enteredUnknownBits(value, part.value, "x", part.orders, part.offset);
        part.value = value;
        if (!ordered) {
          slotEntries.push(...enteredBits);
          continue;
        }
        const previous = current;
        current = valueAt();
        if (!firstSample) order++;
        const entries = previous === undefined && current ? enteredUnknownBits(current, undefined, "x") : enteredBits;
        if (tick >= begin && current && entries.length &&
            (tick > begin || resumeFrom?.changeOrder === undefined || order >= resumeFrom.changeOrder))
          yield { tick: String(tick), value: current, previous, changeOrder: firstSample ? undefined : order,
            firstObservedSample: firstSample, ordered: true, enteredBits: entries };
      }
      const value = valueAt();
      if (tick >= begin && value && slotEntries.length && (tick > begin || resumeFrom?.changeOrder === undefined))
        yield { tick: String(tick), value, previous: beforeSlot, firstObservedSample: beforeSlot === undefined,
          changeOrder: undefined, ordered: false, enteredBits: slotEntries.sort((a, b) => a.offset - b.offset) };
    }
  } finally {
    await Promise.all(parts.map(({ iterator }) => iterator.return(undefined)));
  }
}

export function unknownTraceCandidates(
  trace: Pick<VideTrace, "signals" | "root">,
  graph?: Graph,
) {
  if (!graph) return [];
  const pending = graph.nodes
    .flatMap((point, index) =>
      point.signal === trace.root && point.value.includes("x") ? [index] : [],
    )
    .slice(0, 1);
  const edgesByTarget = new Map<number, Graph["edges"]>();
  for (const edge of graph.edges) {
    const group = edgesByTarget.get(edge.target) ?? [];
    group.push(edge);
    edgesByTarget.set(edge.target, group);
  }
  const visited = new Set<number>();
  const signalById = new Map(
    trace.signals.map((signal) => [signal.id, signal]),
  );
  const results = [];
  for (let index = 0; index < pending.length; index++) {
    const target = pending[index];
    if (visited.has(target)) continue;
    visited.add(target);
    const inputs = edgesByTarget.get(target) ?? [];
    const unknownInputs = inputs.filter((edge) =>
      /[xz]/.test(graph.nodes[edge.source]?.value ?? ""),
    );
    for (const edge of unknownInputs) {
      const input = graph.nodes[edge.source];
      const signal = signalById.get(input.signal);
      results.push({
        signal: signal?.name,
        instance: signal?.instance,
        tick: input.tick,
        value: input.value,
        sampleOnly: input.sampleOnly,
        changeOrder: input.orderAtTick,
        kind:
          edge.role === "condition" || edge.kind === "control"
            ? "control"
            : input.value.includes("z")
              ? "highImpedance"
              : input.initialSample
                ? "initialUnknown"
                : "data",
        confidence: edge.confidence,
        target,
      });
      if (input.value.includes("x")) pending.push(edge.source);
    }
    const point = graph.nodes[target];
    const binaryDrivers = inputs.filter((edge) => {
      const source = graph.nodes[edge.source];
      return (
        edge.assignment !== undefined &&
        edge.kind === "data" &&
        !edge.role &&
        source?.tick === point.tick &&
        /^[01]+$/.test(source.value)
      );
    });
    // Known operand values can suggest competing drivers. The temporal graph
    // does not by itself prove strength resolution or simultaneous enables.
    const distinct = new Map<number, (typeof binaryDrivers)[number]>();
    const firstDriver = binaryDrivers[0];
    if (firstDriver) {
      const baseline = graph.nodes[firstDriver.source].value;
      for (const edge of binaryDrivers) {
        const value = graph.nodes[edge.source].value;
        if (
          edge.assignment !== firstDriver.assignment &&
          value.length === point.value.length &&
          baseline.length === point.value.length &&
          Array.from(point.value).some(
            (bit, bitIndex) =>
              bit === "x" && baseline[bitIndex] !== value[bitIndex],
          )
        )
          distinct.set(edge.assignment!, edge);
      }
    }
    if (distinct.size && firstDriver) {
      for (const edge of [firstDriver, ...distinct.values()]) {
        const input = graph.nodes[edge.source];
        const signal = signalById.get(input.signal);
        results.push({
          signal: signal?.name,
          instance: signal?.instance,
          tick: input.tick,
          value: input.value,
          changeOrder: input.orderAtTick,
          kind: "competingDriver",
          confidence: "possible",
          target,
          assignment: edge.assignment,
        });
      }
    }
  }
  return results;
}
