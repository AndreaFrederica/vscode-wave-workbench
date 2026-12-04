// SPDX-License-Identifier: MPL-2.0

import type { ObservedContext } from "./wave-analysis-observations";
import { comparisonSettingsFor, nativeReportNeedsSample, referenceWindowFor, type ComparisonResult } from "./wave-compare-run";
import { comparisonSelection, zeroPeriodCondition, type ComparisonGroup, type ComparisonProject } from "./wave-compare-project";
import type { VhdlActiveTrace, VhdlTraceReport, VhdlTracePosition } from "./wave-vhdl-trace";
import type { VideTrace } from "./rtl-trace";
import type { BackendProtocol } from "./shared/protocol";
import { compareDutBoundary } from "./wave-dut-boundary";
import { mappedChangeOrders } from "./wave-ordered-projection";
import { vhdlAggregateTraceMembers } from "./wave-aggregate-trace";
import {
  compareWaveforms,
  digitalValue,
  femtosecondsPerTick,
  findComparisonSignal,
  readSignalEvents,
  sameValue,
  firstDifferentIntermediate,
  type CompareSource,
  type ComparisonDifference,
  type ComparisonMeasurements,
} from "./wave-compare";

const sides = ["reference", "candidate"] as const;
type Side = (typeof sides)[number];
type TraceContext = ObservedContext["context"];
type TraceReply = {
  context?: TraceContext;
  assignments?: VideTrace["assignments"];
  signals?: VideTrace["signals"];
  staticTrace?: VhdlTraceReport;
  activeTrace?: VhdlActiveTrace;
};
type Trace = (
  side: Side,
  args: Record<string, unknown>,
  operation: AbortSignal,
  attachedDesignOnly?: boolean,
) => Promise<unknown>;
export type VhdlSourceTrace<Owner> = (owner: Owner, signals: string[], operation: AbortSignal,
  positions?: (VhdlTracePosition | undefined)[]) => Promise<VhdlTraceReport[] | undefined>;
type TraceOptions = {
  difference?: number;
  referenceChangeOrder?: number;
  candidateChangeOrder?: number;
  startFs?: string;
  maxDepth?: number;
  maxSignals?: number;
  sourceEvidence?: boolean;
  dutScope?: string;
  referenceDutScope?: string;
  rankThroughCandidateFs?: string;
};

export function createComparisonTracer<Source extends CompareSource>(
  open: (file: string, operation: AbortSignal) => Promise<Source | undefined>,
  trace: (
    source: Source,
    args: Record<string, unknown>,
    operation: AbortSignal,
  ) => Promise<unknown>,
  scanPorts?: (
    source: Source,
    scope: string,
    operation: AbortSignal,
  ) => Promise<BackendProtocol["kdbPortLinks"]["result"]>,
  staticTrace?: VhdlSourceTrace<Source>,
) {
  return async (
    project: ComparisonProject,
    result: ComparisonResult,
    operation: AbortSignal,
    options: TraceOptions = {},
  ) => {
    if (!result.differences.length)
      return traceComparisonDivergence(result, undefined, undefined, operation, options);
    if (result.reference.path === result.candidate.path)
      throw Error("Dual-run tracing requires two distinct waveform files.");
    const reference = await open(project.reference, operation);
    operation.throwIfAborted();
    const candidate = await open(project.candidate, operation);
    operation.throwIfAborted();
    if (!reference || !candidate) throw Error("Unable to open both comparison runs.");
    const sources = { reference, candidate };
    const divergence = await traceComparisonDivergence(
      result, sources, (side, args, signal) => trace(sources[side], args, signal),
      operation, options, staticTrace && ((side, signals, signal, positions) => staticTrace(sources[side], signals, signal, positions)),
    );
    if (!options.dutScope || !scanPorts || !("scope" in divergence))
      return divergence;
    const referenceScope = options.referenceDutScope ?? options.dutScope;
    try {
      const dutBoundary = await compareDutBoundary(sources,
        (side, scope, signal) => scanPorts(sources[side], scope, signal),
        result, options.dutScope, referenceScope,
        divergence.seed, divergence.scope, divergence.upstream, operation);
      return { ...divergence, dutBoundary };
    } catch (error) {
      operation.throwIfAborted();
      return { ...divergence, dutBoundary: {
        scope: options.dutScope, referenceScope, assessment: "inconclusive", error: String(error),
      } };
    }
  };
}
type Observation = {
  signal: string;
  tick: string;
  beforeTick?: true;
  sampleOnly?: true;
  orderAtTick?: number;
  value?: string;
  structField?: true;
  kind: string;
  confidence: string;
  path: string[];
};
type Pair = ComparisonResult["pairs"][number];
function compareVhdlInputs(target: Pair, traces: Record<Side, VhdlActiveTrace>,
  options: Parameters<typeof sameValue>[2], peer: (signal: string) => string | undefined) {
  const observations = (side: Side) => {
    const { behavior, cursorTick } = traces[side];
    const observed = new Map<string, {
      signal: string; cursorTick: string; recordedTick?: string; cursorValue: string;
      groups: string[]; markers: { tick: string; value: string }[];
    }>();
    for (const [group, rows] of Object.entries(behavior!.groups)) {
      for (const { signal, cursorValue, recordedTick, markers } of rows) {
        if (!signal || cursorValue === undefined ||
            comparisonSelection(signal).name === comparisonSelection(target[side]).name) continue;
        const sample = observed.get(signal) ?? { signal, cursorTick, cursorValue, recordedTick, groups: [], markers: [] };
        if (!sample.groups.includes(group)) sample.groups.push(group);
        for (const marker of markers ?? []) {
          if (marker.status === "verified" && marker.value !== undefined && !sample.markers.some(row => row.tick === marker.tick))
            sample.markers.push({ tick: marker.tick, value: marker.value });
        }
        observed.set(signal, sample);
      }
    }
    return observed;
  };
  const reference = observations("reference");
  const candidate = observations("candidate");
  return [...reference].flatMap(([signal, left]) => {
    const name = peer(signal);
    const right = name && candidate.get(name);
    if (!right || left.cursorValue.length !== right.cursorValue.length || sameValue(left.cursorValue, right.cursorValue, options))
      return [];
    return [{ target, reference: left, candidate: right }];
  });
}

type VhdlInputDifference = ReturnType<typeof compareVhdlInputs>[number] & {
  history?: {
    onset: ComparisonDifference;
    throughFs: string;
    startsAtWindowBoundary: boolean;
    sampling?: "cycle";
    throughCycle?: number;
  };
};

async function traceVhdlInputHistory(
  inputs: VhdlInputDifference[],
  sources: Record<Side, CompareSource>,
  options: Omit<ComparisonGroup, "pairs">,
  start: bigint,
  offset: bigint,
  operation: AbortSignal,
  cycleWindow?: { startFs: string; endFs: string; cycle?: number; nativeSeed?: {
    pair: Pair; row: ComparisonDifference; compare?: NonNullable<ComparisonResult["compareNativeFanIn"]>;
  } },
) {
  const referenceScale = femtosecondsPerTick(sources.reference.meta.scale);
  const candidateScale = femtosecondsPerTick(sources.candidate.meta.scale);
  const bySample = new Map<bigint, VhdlInputDifference[]>();
  for (const input of inputs) {
    const time = BigInt(input.reference.cursorTick) * referenceScale;
    if (time <= start || !cycleWindow && time !== BigInt(input.candidate.cursorTick) * candidateScale + offset) continue;
    const group = bySample.get(time) ?? [];
    group.push(input);
    bySample.set(time, group);
  }
  for (const [time, group] of bySample) {
    operation.throwIfAborted();
    const indices = new Map<string, number>();
    const pairs: Pair[] = [];
    const keys = group.map(({ reference, candidate }) => {
      const pair = { reference: reference.signal, candidate: candidate.signal };
      const key = JSON.stringify(pair);
      if (!indices.has(key)) {
        indices.set(key, pairs.length);
        pairs.push(pair);
      }
      return key;
    });
    const nativeSeed = cycleWindow?.nativeSeed;
    const combinedReplay = nativeSeed?.compare;
    const nativeWindow = nativeSeed ? nativeSeed.row.window ?? 0 : undefined;
    const pairedCycleStarts = nativeSeed ? new Map<number, number>() : undefined;
    const seedPair = pairs.length;
    if (nativeSeed) pairs.push(nativeSeed.pair);
    const { ignoreX, ignoreZ, stateMap } = options;
    const alignment = nativeSeed ? {
      trigger: options.trigger,
      candidateOffsetFs: options.candidateOffsetFs,
      startFs: options.startFs,
      endFs: options.endFs,
      timeWindows: options.timeWindows,
      nativeMaxErrorsPerSignal: 10000,
    } : cycleWindow ? {
      alignment: options.alignment,
      startFs: cycleWindow.startFs,
      endFs: cycleWindow.endFs,
    } : { startFs: String(start), endFs: String(time), candidateOffsetFs: String(offset) };
    const comparison = combinedReplay ? await combinedReplay(pairs, sources, operation) :
      await compareWaveforms(sources.reference, sources.candidate, {
        pairs, ignoreX, ignoreZ, stateMap, ...alignment, digitalSampling: "stable",
      }, operation, 10000, pairedCycleStarts && { samples: new Map(), pairedCycleStarts });
    if (!comparison.range || comparison.truncated ||
        (cycleWindow ? (!combinedReplay && comparison.alignment.mode !== "cycle") ||
          comparison.alignment.clockGap || comparison.alignment.clockHistoryTruncated : BigInt(comparison.range.endFs) !== time)) continue;
    const unavailable = new Set(comparison.issues.map(issue => issue.pair));
    let cycle = cycleWindow?.cycle;
    if (nativeSeed) {
      if (unavailable.has(seedPair)) continue;
      const seed = nativeSeed.row;
      const referenceFs = seed.referenceSampleFs ?? seed.startFs;
      const candidateFs = seed.candidateSampleFs ?? seed.candidateStartFs;
      const matches = comparison.differences.filter(row => row.pair === seedPair &&
        (row.window ?? 0) === nativeWindow &&
        (row.referenceSampleFs ?? row.startFs) === referenceFs &&
        row.candidateSampleFs === candidateFs &&
        row.endFsExclusive === seed.endFsExclusive &&
        (row.candidateEndFsExclusive ?? row.candidateSampleFs) === (seed.candidateEndFsExclusive ?? candidateFs) &&
        row.referenceTick === seed.referenceTick && row.candidateTick === seed.candidateTick &&
        row.referenceValue === seed.referenceValue && row.candidateValue === seed.candidateValue);
      if (matches.length !== 1 || (!combinedReplay && matches[0].cycle === undefined)) continue;
      cycle = matches[0].cycle;
    }
    const byPair = new Map<number, ComparisonDifference[]>();
    for (const difference of comparison.differences) {
      if (nativeWindow !== undefined && (difference.window ?? 0) !== nativeWindow) continue;
      const rows = byPair.get(difference.pair) ?? [];
      rows.push(difference);
      byPair.set(difference.pair, rows);
    }
    for (const [index, input] of group.entries()) {
      const pair = indices.get(keys[index])!;
      if (unavailable.has(pair)) continue;
      const rows = byPair.get(pair);
      if (combinedReplay && cycle === undefined) {
        const matches = rows?.filter(row => row.referenceSampleFs !== undefined &&
          row.referenceSampleFs === row.candidateSampleFs && BigInt(row.referenceSampleFs) >= start &&
          BigInt(row.referenceSampleFs) < time && BigInt(row.endFsExclusive) > time &&
          row.candidateEndFsExclusive !== undefined && BigInt(row.candidateEndFsExclusive) > time &&
          time === BigInt(input.candidate.cursorTick) * candidateScale &&
          row.referenceValue === input.reference.cursorValue && row.candidateValue === input.candidate.cursorValue);
        if (matches?.length === 1) input.history = {
          onset: matches[0], throughFs: String(time), startsAtWindowBoundary: matches[0].referenceSampleFs === cycleWindow!.startFs,
        };
        continue;
      }
      if (!rows?.length || combinedReplay && rows.some(row => row.cycle === undefined)) continue;
      if (combinedReplay) rows.sort((a, b) => a.cycle! - b.cycle!);
      const terminal = cycleWindow ? rows.findIndex(row => row.cycle === cycle &&
        row.referenceTick === input.reference.cursorTick && row.candidateTick === input.candidate.cursorTick) : rows.length - 1;
      let onset = rows[terminal];
      if (!onset || (!cycleWindow && BigInt(onset.endFsExclusive) < time)) continue;
      if (cycleWindow) {
        let previous = terminal - 1;
        while (previous >= 0 && rows[previous].cycle === onset.cycle! - 1 &&
               BigInt(rows[previous].referenceSampleFs ?? rows[previous].startFs) >= start) {
          onset = rows[previous--];
        }
        if (onset === rows[terminal]) continue;
        input.history = {
          onset,
          throughFs: String(time),
          startsAtWindowBoundary: (onset.referenceSampleFs ?? onset.startFs) === cycleWindow.startFs ||
            Boolean(combinedReplay && onset.cycle === 0) ||
            nativeWindow !== undefined && onset.cycle === pairedCycleStarts?.get(nativeWindow) ||
            previous >= 0 && rows[previous].cycle === onset.cycle! - 1 &&
              BigInt(rows[previous].referenceSampleFs ?? rows[previous].startFs) < start,
          sampling: "cycle",
          throughCycle: cycle,
        };
        continue;
      }
      // Follow overlapping or adjacent mismatch spans back to the last agreement.
      for (let prior = terminal - 1; prior >= 0; prior--) {
        const difference = rows![prior];
        if (BigInt(difference.endFsExclusive) < BigInt(onset.startFs)) break;
        onset = difference;
      }
      const startFs = BigInt(onset.startFs);
      const candidateFs = BigInt(onset.candidateStartFs ?? String(startFs - offset));
      if (startFs >= time) continue;
      input.history = {
        onset: {
          ...onset,
          referenceTick: String(startFs / referenceScale),
          candidateTick: String(candidateFs / candidateScale),
        },
        throughFs: String(time),
        startsAtWindowBoundary: onset.startFs === comparison.range.startFs,
      };
    }
  }
}

type Evidence = Observation & { side: Side; heldAtTick?: string };
export type DivergenceSource = {
  side: Side;
  instance?: string;
  location: VideTrace["assignments"][number]["location"];
  role: "driver" | "guard";
  source?: string;
  target?: string;
  tick: string;
  confidence: string;
  support: "temporalEdge" | "unobservedOperand";
};

function traceSources(side: Side, reply: TraceReply) {
  const { context, assignments, signals } = reply;
  const graph = context?.temporalTrace;
  if (!graph || !assignments) return [];
  const name = ({ signal, bit }: (typeof graph.nodes)[number]) =>
    context.waveformBindings?.[signal + ":" + (bit ?? "")];
  const sites = new Map<string, DivergenceSource>();
  const record = (site: DivergenceSource) => {
    const { instance, location, role, source, target, tick, support } = site;
    const key = JSON.stringify([instance, location, role, source, target, tick, support]);
    const previous = sites.get(key);
    if (!previous || previous.confidence === "possible") sites.set(key, site);
  };
  for (const edge of graph.edges) {
    const target = graph.nodes[edge.target];
    const from = graph.nodes[edge.source];
    if (!target || !from) continue;
    const source = name(from);
    const targetName = name(target);
    for (const index of [edge.assignment, ...(edge.alsoAssignments ?? [])]) {
      const assignment = assignments[index];
      if (!assignment) continue;
      const add = (role: DivergenceSource["role"], location: DivergenceSource["location"]) => {
        record({
          side, location, role, instance: assignment.instance, source, target: targetName,
          tick: target.tick, confidence: edge.confidence, support: "temporalEdge",
        });
      };
      add("driver", assignment.location);
      if (edge.role === "condition" || edge.kind === "control")
        for (const guard of assignment.guards ?? []) add("guard", guard.location);
    }
  }
  const drivers = new Map<number, VideTrace["assignments"]>();
  for (const assignment of assignments)
    for (const id of assignment.targets) {
      const entries = drivers.get(id) ?? [];
      entries.push(assignment);
      drivers.set(id, entries);
    }
  const signalNames = new Map(signals?.map(({ id, name }) => [id, name]));
  for (const { reason, signal, use, bit, tick } of graph.gaps) {
    if (reason !== "unmapped" || !use) continue;
    const consumer = graph.nodes[use.target];
    if (!consumer) continue;
    for (const driver of drivers.get(signal) ?? []) {
      if (bit !== undefined && driver.targetRange &&
        (bit < Math.min(...driver.targetRange) || bit > Math.max(...driver.targetRange)))
        continue;
      record({
        side, location: driver.location, role: "driver", instance: driver.instance,
        source: signalNames.get(signal), target: name(consumer), tick,
        confidence: "possible", support: "unobservedOperand",
      });
    }
  }
  return [...sites.values()];
}

function compareTicks(a: bigint, b: bigint) {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function rankNativeFanIn(measure: NonNullable<ComparisonResult["measureNativeFanIn"]>, pairs: Pair[],
  indices: number[], referenceStart: bigint, candidateCutoff: bigint,
  coverage: { reference: ComparisonResult["range"]; candidate: ComparisonResult["candidateRange"];
    sampling: string; windows?: ComparisonResult["windows"] },
  operation: AbortSignal) {
  const measurements = await measure(indices, operation);
  const rows = measurements.flatMap(row => "reason" in row ? [] : [row]);
  rows.sort((left, right) => compareTicks(right.mismatch * left.total, left.mismatch * right.total));
  const first = rows[0];
  return {
    coverage: { ...coverage, referenceStartFs: String(referenceStart), candidateCutoffFs: String(candidateCutoff) },
    ...(first && { verifiedBy: "nativeComparisonReplay" }),
    ...(first && rows.every(row => row.measure === first.measure) && { measure: first.measure }),
    ...(first && rows.every(row => row.total === first.total && row.measure === first.measure) && { total: String(first.total) }),
    candidates: rows.map(({ pair, total, mismatch, ...row }) => ({ ...row, pair: pairs[pair],
      total: String(total), mismatch: String(mismatch), mismatchPpm: Number(mismatch * 1000000n / total) })),
    unranked: measurements.flatMap(row => "reason" in row
      ? [{ pair: pairs[row.pair], issues: [{ reason: row.reason }] }] : []),
  };
}

export async function rankUpstreamWaveforms(
  sources: Record<Side, CompareSource>,
  pairs: Pair[],
  settings: Omit<ComparisonGroup, "pairs">,
  start: bigint,
  end: bigint,
  operation: AbortSignal,
  eligible?: ReadonlySet<Pair>,
  candidateCutoffFs?: bigint,
) {
  if (!pairs.length || eligible?.size === 0) return { reason: "noObservedUpstreamDifferences" } as const;
  const { pairRules: _rules, nativeMaxErrorsPerSignal: _limit, timeWindows: _windows, ...options } = settings;
  const measurements: ComparisonMeasurements = { samples: new Map(), candidateCutoffFs };
  const startFs = String(start);
  const endFs = String(end);
  const compared = await compareWaveforms(sources.reference, sources.candidate, {
    ...options, pairs, startFs, endFs,
    ...(settings.timeWindows && zeroPeriodCondition(settings) && { timeWindows: [{ startFs, endFs }] }),
  }, operation, 10000, measurements);
  if (!compared.range) return { reason: "noCommonRankingWindow" } as const;
  const sampling = compared.digitalSampling;
  const coveredStart = BigInt(compared.range.startFs);
  const coveredEnd = BigInt(compared.range.endFs);
  const coverage = {
    reference: compared.range, candidate: compared.candidateRange, sampling,
    ...(compared.alignment.clockGap && { clockGap: true }),
    ...(compared.alignment.unpairedTriggerSamples && { unpairedTriggerSamples: compared.alignment.unpairedTriggerSamples }),
  };
  if (compared.truncated || compared.alignment.clockHistoryTruncated || measurements.conditionHistoryGap)
    return { reason: "incompleteRankingHistory", coverage, issues: compared.issues } as const;
  const windows = measurements.strobeWindows ?? measurements.conditionWindows ??
    [{ start: coveredStart, end: coveredEnd }];
  let accumulated = 0n;
  const durations = windows.map(({ start, end }) => {
    const previous = accumulated;
    accumulated += end - start;
    return { start, end, previous };
  });
  const enabledBefore = (time: bigint) => {
    let first = 0;
    let last = durations.length;
    while (first < last) {
      const middle = (first + last) >>> 1;
      if (durations[middle].end <= time) first = middle + 1;
      else last = middle;
    }
    const window = durations[first];
    return window ? window.previous + (time > window.start ? time - window.start : 0n) : accumulated;
  };
  const pairIssues = new Map<number, typeof compared.issues>();
  for (const issue of compared.issues) {
    const list = pairIssues.get(issue.pair) ?? [];
    list.push(issue);
    pairIssues.set(issue.pair, list);
  }
  const totals = pairs.map(() => ({ mismatch: 0n, through: coveredStart, orderedTicks: new Set<string>() }));
  for (const row of compared.differences) {
    if (candidateCutoffFs !== undefined && row.candidateSampleFs !== undefined &&
        BigInt(row.candidateSampleFs) > candidateCutoffFs) continue;
    const entry = totals[row.pair];
    if (row.orderedChanges) {
      entry.orderedTicks.add(row.startFs);
    } else if (!measurements.samples.has(row.pair) && !measurements.strobeDurations?.has(row.pair)) {
      const lo = BigInt(row.startFs) > entry.through ? BigInt(row.startFs) : entry.through;
      const hi = BigInt(row.endFsExclusive) < coveredEnd ? BigInt(row.endFsExclusive) : coveredEnd;
      if (hi > lo) {
        entry.mismatch += enabledBefore(hi) - enabledBefore(lo);
        entry.through = hi;
      }
    }
  }
  const unranked: { pair: Pair; issues: { reason: string }[];
    exhausted?: typeof compared.conditionExhaustions }[] = [];
  const candidates = totals.flatMap(({ mismatch, orderedTicks }, index) => {
    const pair = pairs[index];
    if (eligible && !eligible.has(pair)) return [];
    const samples = measurements.samples.get(index);
    const strobe = measurements.strobeDurations?.get(index);
    const issues = pairIssues.get(index) ?? [];
    const exhausted = compared.conditionExhaustions.filter(row => row.pair === index);
    const exhaustion = exhausted.length ? { exhausted } : {};
    const measured = samples ? BigInt(samples.compared) : strobe?.compared ?? accumulated;
    const unmeasuredStrobes = settings.trigger && settings.condition &&
      !strobe && !measurements.strobeWindows && !samples;
    if (issues.some(issue => !samples || issue.reason !== "missingSample") ||
        unmeasuredStrobes ||
        compared.alignment.mode === "cycle" && !samples ||
        measured === 0n && !orderedTicks.size && (samples || settings.condition)) {
      unranked.push({ pair, ...exhaustion, issues: issues.length ? issues : [{
        reason: unmeasuredStrobes ? "unmeasuredConditionalStrobes" : "noComparableSamples",
      }] });
      return [];
    }
    return [{
      pair,
      measure: samples?.measure ?? "durationFs",
      total: measured,
      mismatch: samples ? BigInt(samples.mismatched) : strobe?.mismatched ?? mismatch,
      orderedTicks: orderedTicks.size,
      ...exhaustion,
      ...(samples && { missingSamples: samples.missing, unstableSamples: samples.unstable }),
    }];
  });
  candidates.sort((left, right) => compareTicks(
    right.mismatch * (left.total || 1n), left.mismatch * (right.total || 1n),
  ) || right.orderedTicks - left.orderedTicks);
  const first = candidates[0];
  return {
    coverage,
    ...(first && candidates.every(row => row.measure === first.measure) && { measure: first.measure }),
    ...(first && candidates.every(row => row.total === first.total && row.measure === first.measure) &&
      { total: String(first.total) }),
    candidates: candidates.map(({ mismatch, total, ...row }) => ({
      ...row,
      total: String(total),
      mismatch: String(mismatch),
      ...(total > 0n && { mismatchPpm: Number(mismatch * 1000000n / total) }),
    })),
    unranked,
  } as const;
}

function observedCone(context: TraceContext) {
  const graph = context.temporalTrace;
  if (!graph?.nodes.length) return [];
  const observations: Observation[] = [];
  const structFields = new Set(context.waveformStructFields);
  const incoming = new Map<number, typeof graph.edges>();
  for (const edge of graph.edges) {
    const list = incoming.get(edge.target) ?? [];
    list.push(edge);
    incoming.set(edge.target, list);
  }
  const name = (index: number) => {
    const node = graph.nodes[index];
    if (!node) return undefined;
    const key = node.signal + ":" + (node.bit ?? "");
    return context.waveformCoordinates?.[key] ?? context.waveformBindings?.[key];
  };
  const queue = (graph.rootNodes ?? [0]).map((index) => ({
    index,
    path: [name(index) ?? "(output)"],
  }));
  const visited = new Set(queue.map(({ index }) => index));
  for (let index = 0; index < queue.length; index++) {
    const parent = queue[index];
    for (const edge of incoming.get(parent.index) ?? []) {
      if (visited.has(edge.source)) continue;
      visited.add(edge.source);
      const node = graph.nodes[edge.source];
      if (!node) continue;
      const signal = name(edge.source);
      const path = signal ? [signal, ...parent.path] : parent.path;
      queue.push({ index: edge.source, path });
      if (!signal || (node.beforeTick && node.orderAtTick !== undefined))
        continue;
      observations.push({
        signal,
        tick: node.tick,
        beforeTick: node.beforeTick,
        sampleOnly: node.sampleOnly,
        orderAtTick: node.orderAtTick,
        value: node.value,
        ...(structFields.has(node.signal) && { structField: true }),
        kind: edge.role === "condition" ? "control" : edge.kind,
        confidence: edge.confidence,
        path,
      });
    }
  }
  return observations;
}

function priority(evidence: Observation) {
  if (!evidence.sampleOnly && evidence.orderAtTick !== undefined) return 0;
  if (evidence.kind === "control") return 1;
  if (evidence.kind === "data") return 2;
  return 3;
}

export async function traceComparisonDivergence(
  result: ComparisonResult,
  sources: Record<Side, CompareSource> | undefined,
  trace: Trace | undefined,
  operation: AbortSignal,
  options: TraceOptions = {},
  staticTrace?: VhdlSourceTrace<Side>,
) {
  const reported = result.differences[options.difference ?? 0];
  const chosenOrders = { ...reported?.changeOrders };
  for (const [side, order] of [["reference", options.referenceChangeOrder], ["candidate", options.candidateChangeOrder]] as const) {
    if (order === undefined) continue;
    const evidence = reported?.nativeChangeEvidence?.[side];
    if (evidence?.status !== "ambiguous" || !evidence.orders.includes(order))
      throw Error("Choose a recorded change order from the reported " + side + " candidates.");
    chosenOrders[side] = order;
  }
  const hasSelection = options.referenceChangeOrder !== undefined || options.candidateChangeOrder !== undefined;
  const seed = reported && hasSelection ? { ...reported, changeOrders: chosenOrders } : reported;
  if (!seed || !result.range) {
    if (options.difference !== undefined)
      throw Error("The selected waveform difference is unavailable.");
    return {
      seed: null,
      earliestUpstream: null,
      upstream: [],
      issues: result.issues,
      ...(options.sourceEvidence && { sourceEvidence: [] as DivergenceSource[] }),
      complete: result.complete,
    };
  }
  if (!sources || !trace) throw Error("Open both comparison runs first.");
  const referenceRange = referenceWindowFor(result, seed)!;
  const { options: pairOptions, alignment } = comparisonSettingsFor(result, seed.pair);
  const names = result.pairs[seed.pair];
  const cycles = alignment.mode === "cycle";
  const offset = BigInt(alignment.candidateOffsetFs ?? "0");
  const hasComparedSamples = (difference: ComparisonDifference) =>
    difference.referenceSampleFs !== undefined && difference.candidateSampleFs !== undefined;
  const comparisonTime = (difference: ComparisonDifference) => {
    const reference = BigInt(difference.referenceSampleFs ?? difference.startFs);
    if (!hasComparedSamples(difference) || cycles) return reference;
    const candidate = BigInt(difference.candidateSampleFs!) + offset;
    return reference > candidate ? reference : candidate;
  };
  if (options.startFs !== undefined && !/^-?\d{1,30}$/.test(options.startFs))
    throw Error("The divergence start must be an integer in femtoseconds.");
  const historyStart = BigInt(options.startFs ?? referenceRange.startFs);
  if (
    historyStart < BigInt(referenceRange.startFs) ||
    historyStart > BigInt(seed.referenceSampleFs ?? seed.startFs)
  )
    throw Error(
      "The divergence start must lie within the selected comparison window and precede or equal the difference.",
    );
  const sideOffset = { reference: 0n, candidate: offset };
  const firstIntermediate = (difference: ComparisonDifference) => {
    const changes = difference.orderedChanges;
    return (
      changes &&
      firstDifferentIntermediate(
        changes.reference,
        changes.candidate,
        difference.referenceValue,
        difference.candidateValue,
        pairOptions,
      )
    );
  };
  const seedOrdinal = firstIntermediate(seed);
  const mismatch = seed.changeOrders ? { reference: seed.referenceValue, candidate: seed.candidateValue }
    : seedOrdinal === undefined ? undefined : {
    reference: seed.orderedChanges?.reference[seedOrdinal] ?? seed.referenceValue,
    candidate: seed.orderedChanges?.candidate[seedOrdinal] ?? seed.candidateValue,
  };
  const scales = {
    reference: femtosecondsPerTick(sources.reference.meta.scale),
    candidate: femtosecondsPerTick(sources.candidate.meta.scale),
  };
  const issues: { side?: Side; signal?: string; reason: string }[] = [];
  let aggregateMembers: Awaited<ReturnType<typeof vhdlAggregateTraceMembers>>;
  let aggregateUnavailable = false;
  try {
    aggregateMembers = await vhdlAggregateTraceMembers(result, seed, sources, operation);
  } catch (error) {
    operation.throwIfAborted();
    aggregateUnavailable = true;
    issues.push({ reason: String(error instanceof Error ? error.message : error) });
  }
  const needsNativeSample = nativeReportNeedsSample(result, seed.pair);
  const seedSampleSource = needsNativeSample
    ? seed.candidateSampleFs !== undefined ? "verifiedSample" : "reportAnchor"
    : undefined;
  const staticSourceTraces: ({ side: Side } & VhdlTraceReport)[] = [];
  const projectedTransitions: { side: Side; signal: string; orderAtTick: number }[] = [];
  const contexts = (await Promise.all(
    sides.map(async (side) => {
      if (aggregateUnavailable) return [];
      const outOfWindow = seed.nativeOutOfWindowValues?.find(value => value.side === side);
      if (outOfWindow) {
        issues.push({ side, reason: "The waveform holds " + outOfWindow.anchorValue +
          " at the report anchor. The first change after the selection records the reported value " + outOfWindow.reportedValue +
          " at " + outOfWindow.recordedFs + " fs after the comparison window." });
        return [];
      }
      const nativeEvidence = seed.nativeChangeEvidence?.[side];
      if (nativeEvidence && seed.changeOrders?.[side] === undefined) {
        issues.push({ side, reason: nativeEvidence.status === "ambiguous" ?
          "The reported value matches several changes at this tick (" + nativeEvidence.orders.join(", ") + ")." :
          nativeEvidence.status === "unavailable" ? nativeEvidence.reason : "The reported value is unavailable." });
        return [];
      }
      const selection = comparisonSelection(names[side]);
      const signals = aggregateMembers?.map(member => member[side].signal) ?? selection.bits?.flatMap((bit, index) =>
        !mismatch || !sameValue(mismatch.reference[index], mismatch.candidate[index], pairOptions)
          ? [selection.name + "[" + bit + "]"] : [],
      ) ?? [names[side]];
      if (signals.length > 32) issues.push({ side, reason: aggregateMembers ? "aggregateSeedMemberLimit" : "mappedSeedBitLimit" });
      const retained = signals.slice(0, 32);
      if (aggregateMembers && staticTrace) {
        try {
          const positions = aggregateMembers.slice(0, retained.length).map(member => {
            const sample = member[side];
            const before = sample.orderAtTick === 0 && BigInt(sample.tick) > BigInt(sources[side].meta.start);
            return before ? { tick: String(BigInt(sample.tick) - 1n) } : { tick: sample.tick, changeOrder: sample.orderAtTick };
          });
          const reports = await staticTrace(side, retained, operation, positions);
          if (reports) {
            for (const report of reports) staticSourceTraces.push({ ...report, side });
            issues.push({ side, reason: "The VHDL temporal fan-in graph is unavailable." });
            return retained.map(signal => ({ side, signal, context: undefined, sourceEvidence: [] }));
          }
        } catch (error) {
          operation.throwIfAborted();
          issues.push({ side, reason: error instanceof Error ? error.message : String(error) });
          return [];
        }
      }
      const tick =
        side === "reference" ? seed.referenceTick : seed.candidateTick;
      const floor = BigInt(sources[side].meta.start);
      const alignedStart = (historyStart - sideOffset[side]) / scales[side];
      const lower = cycles
        ? BigInt(
            side === "reference"
              ? alignment.referenceStartTick
              : alignment.candidateStartTick,
          )
        : alignedStart;
      const changes = seed.orderedChanges?.[side];
      const changeOrder =
        seed.changeOrders?.[side] ?? (seedOrdinal !== undefined && changes?.[seedOrdinal] !== undefined
          ? seedOrdinal + 1
          : undefined);
      let projectedOrders: number[] | undefined;
      if (selection.bits && mismatch && retained.length) {
        try {
          projectedOrders = changeOrder === 0 ? retained.map(() => 0) : await mappedChangeOrders(
            sources[side], names[side], retained, tick, changeOrder, operation,
          );
        } catch (error) {
          operation.throwIfAborted();
          issues.push({ side, reason: "Mapped change order unavailable: " + String(error) });
          return [];
        }
      }
      const traces = [];
      for (const [index, signal] of retained.entries()) {
        const memberSample = aggregateMembers?.[index]?.[side];
        const orderAtTick = projectedOrders?.[index];
        if (orderAtTick !== undefined) {
          projectedTransitions.push({ side, signal, orderAtTick });
          if (orderAtTick === 0) continue;
        }
        try {
          operation.throwIfAborted();
          const at = BigInt(memberSample?.tick ?? tick);
          const memberOrder = memberSample ? memberSample.traceOrderAtTick : changeOrder;
          if (memberSample?.orderAtTick && memberOrder === undefined)
            throw Error("The recorded member change has no four-state RTL transition.");
          const traceTick = memberOrder === 0 && at > floor ? at - 1n : at;
          let traceStart = lower < floor ? floor : lower > traceTick ? traceTick : lower;
          if (seedSampleSource === "verifiedSample" && options.startFs === undefined && memberOrder === 0 && traceStart > floor) {
            // Recover the held seed's provenance even when its last change
            // precedes the selected comparison window or shifted run start.
            // The comparison and ranking still use historyStart.
            const descriptor = await findComparisonSignal(sources[side].backend, signal);
            for await (const [recorded] of readSignalEvents(sources[side], descriptor, traceTick, traceTick, operation)) {
              if (recorded >= floor && recorded < traceStart) traceStart = recorded;
            }
          }
          const reply = (await trace(
            side,
            {
              signal,
              tick: String(traceTick),
              historyStart: String(traceStart),
              changeOrder: memberSample ? memberOrder || undefined : selection.bits ? orderAtTick : changeOrder || undefined,
              maxDepth: options.maxDepth ?? 8,
              maxSignals: 512,
              maxAssignments: 1024,
              maxTemporalNodes: 1024,
              maxTemporalEdges: 4096,
              output: "trace",
            },
            operation,
            aggregateMembers !== undefined,
          )) as TraceReply;
          if (reply.staticTrace) staticSourceTraces.push({ side, ...reply.staticTrace, active: reply.activeTrace ?? reply.staticTrace.active });
          if (!reply.context?.temporalTrace)
            issues.push({ side, signal: selection.bits || aggregateMembers ? signal : undefined, reason: "noTemporalTrace" });
          traces.push({
            side,
            signal,
            context: reply.context,
            sourceEvidence: options.sourceEvidence ? traceSources(side, reply) : [],
          });
        } catch (error) {
          operation.throwIfAborted();
          issues.push({
            side,
            signal: selection.bits || aggregateMembers ? signal : undefined,
            reason: error instanceof Error ? error.message : String(error),
          });
          traces.push({ side, signal, context: undefined, sourceEvidence: [] });
        }
      }
      return traces;
    }),
  )).flat();
  operation.throwIfAborted();
  const pairsBySide = {
    reference: new Map<string, Set<string>>(),
    candidate: new Map<string, Set<string>>(),
  };
  const mappingsByBase = {
    reference: new Map<string, Pair[]>(),
    candidate: new Map<string, Pair[]>(),
  };
  const rangesBySide = {
    reference: new Map<string, Promise<readonly [number, number] | undefined>>(),
    candidate: new Map<string, Promise<readonly [number, number] | undefined>>(),
  };
  const declaredRange = (side: Side, signal: string) => {
    let pending = rangesBySide[side].get(signal);
    if (!pending) {
      pending = findComparisonSignal(sources[side].backend, signal).then(
        (descriptor) => descriptor.packedRange ?? comparisonSelection(descriptor.name).range ??
          [descriptor.width - 1, 0] as const,
        (error) => {
          operation.throwIfAborted();
          if (String(error.message).startsWith("Dumped signal not found:")) return undefined;
          throw error;
        },
      );
      rangesBySide[side].set(signal, pending);
    }
    return pending;
  };
  const scopes = { reference: options.referenceDutScope ?? options.dutScope, candidate: options.dutScope };
  const canonicalBit = (name: string) => {
    const selection = comparisonSelection(name);
    return selection.range?.[0] === selection.range?.[1] && selection.range
      ? selection.name + "[" + selection.range[0] + "]" : name;
  };
  for (const pair of [...result.pairs, ...(aggregateMembers ?? []).map(({ reference, candidate }) =>
    ({ reference: reference.signal, candidate: candidate.signal }))])
    for (const side of sides) {
      const otherSide = side === "reference" ? "candidate" : "reference";
      const signal = canonicalBit(pair[side]);
      const matches = pairsBySide[side].get(signal) ?? new Set<string>();
      matches.add(canonicalBit(pair[otherSide]));
      pairsBySide[side].set(signal, matches);
      if (pair.reference !== pair.candidate) {
        const { name: base } = comparisonSelection(signal);
        const mappings = mappingsByBase[side].get(base) ?? [];
        if (!mappings.some(existing => existing.reference === pair.reference && existing.candidate === pair.candidate))
          mappings.push(pair);
        mappingsByBase[side].set(base, mappings);
      }
    }
  const reportsBySide = {
    reference: new Map(staticSourceTraces.filter(row => row.side === "reference").map(row => [row.signal, row])),
    candidate: new Map(staticSourceTraces.filter(row => row.side === "candidate").map(row => [row.signal, row])),
  };
  const vhdlInputDifferences: VhdlInputDifference[] = [];
  if (seedSampleSource !== "reportAnchor") {
    const targetPairs = aggregateMembers?.map(({ reference, candidate }) => ({
      reference: reference.signal, candidate: candidate.signal,
    })) ?? [names];
    for (const target of targetPairs) {
      const reference = reportsBySide.reference.get(target.reference)?.active;
      const candidate = reportsBySide.candidate.get(target.candidate)?.active;
      if (!reference?.behavior || !candidate?.behavior) continue;
      const matchesSample = (side: Side, active: VhdlActiveTrace) => {
        const sampled = side === "reference" ? seed.referenceSampleFs : seed.candidateSampleFs;
        return sampled === undefined || BigInt(active.cursorTick) * scales[side] === BigInt(sampled);
      };
      if (!matchesSample("reference", reference) || !matchesSample("candidate", candidate)) continue;
      vhdlInputDifferences.push(...compareVhdlInputs(target, { reference, candidate }, pairOptions, signal => {
        const known = pairsBySide.reference.get(canonicalBit(signal));
        if (known && known.size !== 1) return;
        const explicit = known?.values().next().value;
        const prefix = scopes.reference ? scopes.reference + "." : undefined;
        const peer = explicit ?? (prefix && scopes.candidate && signal.startsWith(prefix)
          ? scopes.candidate + "." + signal.slice(prefix.length) : signal);
        const inverse = pairsBySide.candidate.get(canonicalBit(peer));
        return !inverse || inverse.size === 1 && inverse.has(canonicalBit(signal)) ? peer : undefined;
      }));
    }
  }
  // Use the same paired clocks and verify the selected native report row before deriving its cycle.
  const nativeCycle = cycles && result.nativeReport?.resolvedRule && seed.nativeCode === 510 &&
    pairOptions.trigger && !pairOptions.condition &&
    pairOptions.digitalSampling !== "ordered" && !alignment.clockGap &&
    "clock" in pairOptions.trigger.reference && "clock" in pairOptions.trigger.candidate;
  const combinedClock = result.compareNativeFanIn && result.nativeReport?.pairTriggers[seed.pair]?.every(trigger =>
    trigger.clock && !trigger.cycle);
  const cycleWindow = cycles && pairOptions.alignment && !pairOptions.trigger && !pairOptions.condition && seed.cycle !== undefined
    ? { ...referenceRange, cycle: seed.cycle }
    : nativeCycle || combinedClock && pairOptions.digitalSampling !== "ordered" && hasComparedSamples(seed) && !seed.changeOrders
      ? { ...referenceRange, nativeSeed: { pair: names, row: seed, compare: combinedClock ? result.compareNativeFanIn : undefined } }
      : undefined;
  if (vhdlInputDifferences.length && ((!cycles && !combinedClock) || cycleWindow)) {
    try {
      await traceVhdlInputHistory(vhdlInputDifferences, sources, pairOptions, historyStart, offset, operation, cycleWindow);
    } catch (error) {
      operation.throwIfAborted();
      issues.push({ reason: "VHDL input history could not be checked: " + String(error) });
    }
  }
  const earliestVhdlInputDifference = vhdlInputDifferences
    .filter(row => row.history !== undefined)
    .sort((left, right) => compareTicks(
      BigInt(left.history!.onset.referenceSampleFs ?? left.history!.onset.startFs),
      BigInt(right.history!.onset.referenceSampleFs ?? right.history!.onset.startFs),
    ))[0];
  const candidates = new Map<
    string,
    { pair: Pair; observations: Evidence[] }
  >();
  for (const { side, context } of contexts) {
    if (!context) continue;
    const otherSide = side === "reference" ? "candidate" : "reference";
    for (const observation of observedCone(context)) {
      const signal = canonicalBit(observation.signal);
      const known = pairsBySide[side].get(signal);
      if (known && known.size !== 1) {
        issues.push({
          side,
          signal: observation.signal,
          reason: "ambiguousSignalMapping",
        });
        continue;
      }
      const prefix = scopes[side] && scopes[side] + ".";
      const inferred = prefix && scopes[otherSide] && signal.startsWith(prefix)
        ? scopes[otherSide] + "." + observation.signal.slice(prefix.length) : observation.signal;
      const other = known?.values().next().value ?? inferred;
      const fallback = { [side]: observation.signal, [otherSide]: other } as Pair;
      const mapped: { pair: Pair; value?: string }[] = [];
      const selection = comparisonSelection(signal);
      const explicit = mappingsByBase[side].get(selection.name);
      if (!known && explicit?.length) {
        const observed = selection.range ?? await declaredRange(side, selection.name);
        if (observed) {
          const direction = observed[0] >= observed[1] ? 1 : -1;
          for (const pair of explicit) {
            const mapping = comparisonSelection(pair[side]);
            const width = Math.abs(observed[0] - observed[1]) + 1;
            const bits = observation.value;
            if (mapping.bits) {
              const offsets = mapping.bits.map(bit => (observed[0] - bit) * direction);
              if (offsets.some(offset => offset < 0 || offset >= width)) continue;
              const value = bits?.length === width ? offsets.map(offset => bits[offset]).join("") : undefined;
              mapped.push({ pair, value });
              continue;
            }
            const target = mapping.range ?? await declaredRange(side, selection.name);
            if (!target) continue;
            const from = (observed[0] - target[0]) * direction;
            const to = (observed[0] - target[1]) * direction;
            if (from < 0 || to < from || to >= width) continue;
            const value = bits?.length === width ? bits.slice(from, to + 1) : undefined;
            mapped.push({ pair, value });
          }
        }
      }
      for (const { pair, value } of mapped.length ? mapped : [{ pair: fallback, value: observation.value }]) {
        if (
          canonicalBit(pair.reference) === canonicalBit(names.reference) &&
          canonicalBit(pair.candidate) === canonicalBit(names.candidate) ||
          aggregateMembers?.some(member => canonicalBit(pair.reference) === canonicalBit(member.reference.signal) &&
            canonicalBit(pair.candidate) === canonicalBit(member.candidate.signal))
        ) continue;
        const key = JSON.stringify([pair.reference, pair.candidate]);
        const entry = candidates.get(key) ?? { pair, observations: [] };
        entry.observations.push({ ...observation, value, side });
        candidates.set(key, entry);
      }
    }
  }
  const ranked = [...candidates.values()]
    .map((item) => ({
      ...item,
      priority: Math.min(...item.observations.map(priority)),
    }))
    .sort((a, b) => a.priority - b.priority);
  const selected = ranked.slice(0, options.maxSignals ?? 64);
  const zeroStrobe = zeroPeriodCondition(pairOptions);
  if (selected.length < ranked.length)
    issues.push({ reason: "faninSignalLimit" });

  const upstream: {
    pair: Pair;
    difference: ComparisonDifference;
    evidence: Evidence[];
    priority: number;
    comparisonTimeFs: string;
    sampleSource?: "nativeDifferenceStart" | "verifiedSample" | "reportAnchor";
    conditionExhaustions?: ComparisonResult["conditionExhaustions"];
  }[] = [];
  let nativeMeasure: ComparisonResult["measureNativeFanIn"];
  if (selected.length) {
    const { pairRules: _rules, ...settings } = pairOptions;
    const symptom = BigInt(seed.referenceSampleFs ?? seed.startFs);
    const runEnd = BigInt(referenceRange.endFs);
    const tolerance = cycles ? 0n : BigInt(settings.toleranceFs ?? "0");
    const candidateSymptom = seed.candidateSampleFs !== undefined
      ? BigInt(seed.candidateSampleFs) + offset
      : seed.changeOrders && seed.candidateStartFs !== undefined
      ? BigInt(seed.candidateStartFs) + offset : symptom;
    const lastSymptom = hasComparedSamples(seed) ? comparisonTime(seed) :
      symptom > candidateSymptom ? symptom : candidateSymptom;
    // A zero-period condition that opens at the symptom needs its remaining
    // gate history to establish the pairing. Check the read ticks below.
    const sampleEnd = zeroStrobe ? runEnd : lastSymptom + tolerance < runEnd ? lastSymptom + tolerance : runEnd;
    const pairs = selected.map(({ pair }) => pair);
    const native = result.compareNativeFanIn;
    const measuredStrobes: ComparisonMeasurements | undefined = zeroStrobe && !native
      ? { samples: new Map() } : undefined;
    const rankThrough = options.rankThroughCandidateFs;
    const nativeResult = native && await native(pairs, sources, operation, rankThrough === undefined ? undefined : {
      referenceStartFs: historyStart, candidateCutoffFs: BigInt(rankThrough),
    });
    nativeMeasure = nativeResult?.measureNativeFanIn;
    const compared = nativeResult ?? await compareWaveforms(
      sources.reference,
      sources.candidate,
      {
        ...settings,
        pairs,
        startFs: String(historyStart),
        endFs: String(sampleEnd),
      },
      operation,
      10000,
      measuredStrobes,
    );
    for (const issue of compared.issues)
      issues.push({
        side: issue.side,
        signal: selected[issue.pair]?.pair[issue.side ?? "reference"],
        reason: issue.reason,
      });
    if (compared.truncated) issues.push({ reason: "faninDifferenceLimit" });
    if (compared.alignment.clockGap)
      issues.push({ reason: "faninClockHistoryGap" });

    const observedPairs = new Set<number>();
    const timedDifferences = compared.differences.map(difference => ({ difference, time: comparisonTime(difference) }));
    timedDifferences.sort((a, b) => compareTicks(a.time, b.time));
    for (const { difference, time } of timedDifferences) {
      if (difference.nativeOutOfWindowValues?.length) continue;
      const index = difference.pair;
      if (observedPairs.has(index)) continue;
      const item = selected[index];
      const lo = BigInt(difference.startFs);
      if (time > lastSymptom && !zeroStrobe) break;
      const hi = BigInt(difference.endFsExclusive);
      const verifiedNativeSample = native && hasComparedSamples(difference);
      if (native && (verifiedNativeSample ? time : hi) < historyStart) continue;
      const strobePoint = verifiedNativeSample || measuredStrobes?.samples.has(index);
      if ((zeroStrobe || verifiedNativeSample && seedSampleSource === "verifiedSample") && sides.some(side => {
        const sample = difference[side === "reference" ? "referenceSampleFs" : "candidateSampleFs"];
        const selectedSample = seed[side === "reference" ? "referenceSampleFs" : "candidateSampleFs"];
        const tick = side === "reference" ? "referenceTick" : "candidateTick";
        return (sample === undefined ? BigInt(difference[tick]) * scales[side] : BigInt(sample)) >
          (selectedSample === undefined ? BigInt(seed[tick]) * scales[side] : BigInt(selectedSample));
      })) continue;
      const ordinal = firstIntermediate(difference);
      const orders = new Map<string, number>();
      if (difference.changeOrders || ordinal !== undefined && difference.orderedChanges) {
        for (const side of sides) {
          const endpoint = item.pair[side];
          if (!comparisonSelection(endpoint).bits) continue;
          const tick = side === "reference" ? difference.referenceTick : difference.candidateTick;
          const signals = [...new Set(item.observations
            .filter(observation => observation.side === side && observation.tick === tick && !observation.beforeTick)
            .map(observation => observation.signal))];
          if (!signals.length) continue;
          try {
            const selectedOrdinal = difference.changeOrders?.[side] ??
              (ordinal !== undefined && difference.orderedChanges?.[side][ordinal] !== undefined ? ordinal + 1 : undefined);
            const projected = selectedOrdinal === 0 ? signals.map(() => 0) :
              await mappedChangeOrders(sources[side], endpoint, signals, tick, selectedOrdinal, operation);
            signals.forEach((signal, index) => orders.set(side + "/" + signal, projected[index]));
          } catch (error) {
            operation.throwIfAborted();
            issues.push({ side, signal: endpoint, reason: "Mapped change order unavailable: " + String(error) });
          }
        }
      }
      const evidence = item.observations.filter((observation) => {
        const { side } = observation;
        if (cycles)
          return (
            !observation.beforeTick &&
            observation.tick ===
              (side === "reference"
                ? difference.referenceTick
                : difference.candidateTick)
          );
        const instant =
          BigInt(observation.tick) * scales[side] +
          sideOffset[side] -
          (observation.beforeTick ? 1n : 0n);
        if (difference.changeOrders || difference.orderedChanges) {
          const mapped = comparisonSelection(item.pair[side]).bits;
          const order = mapped ? orders.get(side + "/" + observation.signal)
            : difference.changeOrders?.[side] ?? (ordinal === undefined ? undefined : ordinal + 1);
          return (
            !observation.beforeTick && observation.tick ===
              (side === "reference" ? difference.referenceTick : difference.candidateTick) &&
            order !== undefined && order > 0 &&
            (mapped || difference.changeOrders ? observation.orderAtTick ?? 1 : observation.orderAtTick) === order
          );
        }
        if (strobePoint)
          return !observation.beforeTick &&
            observation.tick === (side === "reference" ? difference.referenceTick : difference.candidateTick) &&
            observation.value === (side === "reference" ? difference.referenceValue : difference.candidateValue);
        if (native && difference.nativeCode === 510) {
          const start = side === "reference" ? lo : BigInt(difference.candidateStartFs!) + offset;
          const end = side === "reference" ? hi : BigInt(difference.candidateEndFsExclusive!) + offset;
          const value = side === "reference" ? difference.referenceValue : difference.candidateValue;
          return observation.value === value && instant >= start && (start === end ? instant === start : instant < end);
        }
        if (instant < lo || instant >= hi) return false;
        if (instant !== lo || observation.orderAtTick === undefined)
          return true;
        // A recorded intermediate event at the interval start can precede its mismatch.
        return (
          observation.value ===
          (side === "reference"
            ? difference.referenceValue
            : difference.candidateValue)
        );
      });
      const heldAnalog = settings.analog?.interpolation === "hold";
      if (native && difference.nativeCode === 510 || heldAnalog || strobePoint ||
          measuredStrobes?.strobeDurations?.has(index)) {
        for (const side of sides) {
          const changeOrder = difference.changeOrders?.[side];
          const heldBeforeSample = verifiedNativeSample && changeOrder === 0;
          if (evidence.some(row => row.side === side) || changeOrder !== undefined && !heldBeforeSample) continue;
          const sideTick = side === "reference" ? difference.referenceTick : difference.candidateTick;
          const tick = BigInt(sideTick);
          const value = side === "reference" ? difference.referenceValue : difference.candidateValue;
          const sameReal = (raw: string | undefined) => !!raw?.trim() && Number(raw) === Number(value);
          const prior = item.observations.filter(row => row.side === side &&
            (heldAnalog ? sameReal(row.value) : row.value === value) &&
            !row.beforeTick && !row.sampleOnly && BigInt(row.tick) < tick);
          if (!prior.length) continue;
          try {
            const descriptor = await findComparisonSignal(sources[side].backend, item.pair[side]);
            let last: [bigint, string] | undefined;
            const heldTick = heldBeforeSample ? tick - 1n : tick;
            for await (const event of readSignalEvents(sources[side], descriptor, heldTick, heldTick, operation)) last = event;
            if (last && (heldAnalog && descriptor.real ? sameReal(last[1]) : digitalValue(last[1], descriptor) === value)) {
              const previousTick = String(last[0]);
              const held = prior.find(row => row.tick === previousTick);
              if (held) evidence.push({ ...held, heldAtTick: sideTick });
            }
          } catch (error) {
            operation.throwIfAborted();
            issues.push({ side, signal: item.pair[side], reason: String(error) });
          }
        }
      }
      if (evidence.length) {
        const conditionExhaustions = native && compared.conditionExhaustions.filter(row => row.pair === index);
        upstream.push({
          pair: item.pair,
          difference,
          evidence: evidence.slice(0, 16),
          priority: Math.min(...evidence.map(priority)),
          comparisonTimeFs: String(time),
          ...(native && difference.nativeCode === 510 && {
            sampleSource: verifiedNativeSample ? "verifiedSample" as const : "reportAnchor" as const,
          }),
          ...(conditionExhaustions && conditionExhaustions.length && { conditionExhaustions }),
        });
        observedPairs.add(index);
      }
    }
    if (native && seed.nativeCode === 510 && !seed.nativeChangeEvidence &&
        !seed.changeOrders && BigInt(seed.endFsExclusive) > symptom &&
        seed.candidateStartFs !== undefined && seed.candidateEndFsExclusive !== undefined &&
        BigInt(seed.candidateEndFsExclusive) > BigInt(seed.candidateStartFs)) {
      const unrecognized = new Set(compared.issues
        .filter(({ reason }) => reason.startsWith("Can't find signal <"))
        .map(({ pair }) => pair));
      for (const index of unrecognized) {
        if (observedPairs.has(index)) continue;
        const item = selected[index];
        if (!sides.every(side => item.observations.some(row =>
          row.side === side && row.structField && row.signal === item.pair[side])))
          continue;
        try {
          const sampled = await Promise.all(sides.map(async side => {
            const sideTick = side === "reference" ? seed.referenceTick : seed.candidateTick;
            const tick = BigInt(sideTick);
            const descriptor = await findComparisonSignal(sources[side].backend, item.pair[side]);
            let last: [bigint, string] | undefined;
            for await (const event of readSignalEvents(sources[side], descriptor, tick, tick, operation)) last = event;
            const value = last && digitalValue(last[1], descriptor);
            const observed = item.observations.find(row => row.side === side && row.value === value &&
              row.structField && row.signal === item.pair[side] && !row.beforeTick &&
              last && row.tick === String(last[0]) && (!row.sampleOnly || row.tick === sideTick));
            return { sideTick, value, observed };
          }));
          const [reference, candidate] = sampled;
          if (!reference.value || !candidate.value || reference.value.length !== candidate.value.length ||
              sameValue(reference.value, candidate.value, settings)) continue;
          const evidence = sampled.flatMap(({ sideTick, observed }) => observed
            ? [{ ...observed, ...(observed.tick !== sideTick && { heldAtTick: sideTick }) }]
            : []);
          if (evidence.length !== 2) continue;
          upstream.push({
            pair: item.pair,
            difference: {
              pair: index, window: seed.window,
              startFs: seed.startFs, endFsExclusive: seed.startFs,
              candidateStartFs: seed.candidateStartFs, candidateEndFsExclusive: seed.candidateStartFs,
              referenceTick: reference.sideTick, candidateTick: candidate.sideTick,
              referenceValue: reference.value, candidateValue: candidate.value,
            },
            evidence,
            priority: Math.min(...evidence.map(priority)),
            comparisonTimeFs: String(comparisonTime(seed)),
            sampleSource: "nativeDifferenceStart",
          });
        } catch (error) {
          operation.throwIfAborted();
          issues.push({ signal: item.pair.reference, reason: String(error) });
        }
      }
    }
  }
  upstream.sort(
    (a, b) =>
      compareTicks(
        BigInt(a.comparisonTimeFs),
        BigInt(b.comparisonTimeFs),
      ) || a.priority - b.priority,
  );
  let waveformRanking: Awaited<ReturnType<typeof rankUpstreamWaveforms>> |
    Awaited<ReturnType<typeof rankNativeFanIn>> |
    { error: string } | { reason: "nativeSamplingPlanUnavailable" } | undefined;
  if (options.rankThroughCandidateFs !== undefined) {
    const end = cycles ? BigInt(seed.startFs) : BigInt(options.rankThroughCandidateFs) + offset;
    const windowEnd = BigInt(referenceRange.endFs);
    const candidates = upstream.map(({ pair }) => pair);
    try {
      if (result.nativeReport?.combinedTriggers) {
        if (!candidates.length) waveformRanking = { reason: "noObservedUpstreamDifferences" };
        else if (!nativeMeasure) waveformRanking = { reason: "nativeSamplingPlanUnavailable" };
        else {
          const indices = candidates.map(pair => selected.findIndex(row => row.pair === pair));
          const { range, candidateRange, digitalSampling, windows } = comparisonSettingsFor(result, seed.pair);
          waveformRanking = await rankNativeFanIn(nativeMeasure, selected.map(row => row.pair), indices,
            historyStart, BigInt(options.rankThroughCandidateFs),
            { reference: range, candidate: candidateRange, sampling: digitalSampling, windows }, operation);
        }
      } else waveformRanking = await rankUpstreamWaveforms(sources,
        zeroStrobe ? selected.map(({ pair }) => pair) : candidates,
        pairOptions, historyStart, zeroStrobe || end > windowEnd ? windowEnd : end, operation,
        zeroStrobe ? new Set(candidates) : undefined,
        zeroStrobe ? BigInt(options.rankThroughCandidateFs) : undefined);
    } catch (error) {
      operation.throwIfAborted();
      waveformRanking = { error: String(error) };
    }
  }
  const coverage = contexts.map(({ side, signal, context }) => ({
    side,
    ...((comparisonSelection(names[side]).bits || aggregateMembers) && { signal }),
    sourceMatch: context?.sourceMatch,
    temporal: context?.temporalTrace?.coverage,
    historyStart: context?.historyStart,
  }));
  const conditionExhaustions = result.nativeReport && result.conditionExhaustions.filter(row => row.pair === seed.pair);
  const unverifiedUpstreamSamples = upstream.filter(row => row.sampleSource === "reportAnchor").length;
  return {
    seed: { pair: names, difference: seed },
    ...(aggregateMembers && { aggregateMembers }),
    ...(staticSourceTraces.length && { staticSourceTraces: staticSourceTraces.sort((a, b) => sides.indexOf(a.side) - sides.indexOf(b.side)) }),
    ...(vhdlInputDifferences.length && { vhdlInputDifferences, earliestVhdlInputDifference }),
    ...(seedSampleSource && { seedSampleSource }),
    ...(result.nativeReport?.resolvedRule && { nativeRule: result.nativeReport.resolvedRule }),
    ...(conditionExhaustions && conditionExhaustions.length && { conditionExhaustions }),
    ...(mismatch && sides.some(side => comparisonSelection(names[side]).bits) && {
      projectedTransitions: projectedTransitions.sort((a, b) => sides.indexOf(a.side) - sides.indexOf(b.side)),
    }),
    earliestUpstream: upstream[0] ?? null,
    ...(waveformRanking && { waveformRanking }),
    upstream,
    issues,
    coverage,
    ...(options.sourceEvidence && {
      sourceEvidence: contexts.flatMap(({ sourceEvidence }) => sourceEvidence),
    }),
    examinedSignals: selected.length,
    scope: {
      startFs: String(historyStart),
      endFs: String(comparisonTime(seed)),
      sampling: result.digitalSampling,
      ...(unverifiedUpstreamSamples > 0 && { unverifiedUpstreamSamples }),
    },
    complete:
      seedSampleSource !== "reportAnchor" &&
      unverifiedUpstreamSamples === 0 &&
      !result.issues.length &&
      !result.mappingIssues.length &&
      !alignment.clockGap &&
      !issues.length &&
      coverage.every(
        ({ temporal }) => temporal?.status === "resolvedWithinWindow",
      ),
  };
}
