// SPDX-License-Identifier: MPL-2.0

import { access, readFile, realpath, stat } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { indexLogLines, logRecordWindows, type LogCheckpoint, type LogWindow } from "./verification-log-index";
import { dirname, isAbsolute, resolve } from "node:path";
import { readSimulationFilelist } from "./vide-project-config";
import type { HdlSourceCompiler } from "./verification-uvm-history";
import {
  readVerificationEvents,
  isVerificationFailure,
  vcsLogHeader,
  type VerificationEvent,
  type VerificationBackend,
} from "./verification-events";
import { femtosecondsPerTick } from "./wave-compare";
import { parseComparisonOptions, type ComparisonOptions } from "./wave-compare-project";
import { comparisonSettingsFor, nativeReportNeedsSample, type ComparisonResult, type createComparisonRunner } from "./wave-compare-run";
import type { createComparisonTracer } from "./wave-divergence";
import type { compareDutBoundary } from "./wave-dut-boundary";
import { compiledRegressionAssertions, correlateRegressionChanges, findCompiledAssertionPair, findIncludedAssertionPair, findLogicalAssertionSource,
  gitSourceRenames, mapGitRenameSourceLines,
  mapRegressionSource, mapRegressionSourceLines, readAssertionSourcePair, sourceWithinResolved,
  type AssertionSourcePair, type SourceFilePair, type SourceRename } from "./regression-source-changes";

const referenceIssues = ["missingReferenceRun", "ambiguousReferenceRun", "unavailableReferenceWaveform"] as const;
export type RegressionReferenceIssue = typeof referenceIssues[number];

interface RegressionRun {
  name: string;
  project?: string;
  status?: "passed" | "failed" | "killed" | "running" | "archived" | "unknown";
  reference?: string;
  referenceRun?: string;
  referenceIssue?: RegressionReferenceIssue;
  referenceSourceRoot?: string;
  referenceSourcePathMappings?: Record<string, string>;
  dutScope?: string;
  referenceDutScope?: string;
  seed: string;
  scale?: string;
  build?: string;
  inputs?: string[];
  events?: string;
  comparison?: string;
  comparisonOptions?: ComparisonOptions;
  sourceRoot?: string;
  sourceWorkingDirectory?: string;
  sourceCompiler?: HdlSourceCompiler;
  sourceEnvironment?: Record<string, string>;
  sourcePathMappings?: Record<string, string>;
  sourceFilePairs?: SourceFilePair[];
  assertionSourcePairs?: AssertionSourcePair[];
  traceFilelist?: string;
  referenceTraceFilelist?: string;
  referenceSourceWorkingDirectory?: string;
  referenceSourceCompiler?: HdlSourceCompiler;
  referenceSourceEnvironment?: Record<string, string>;
  rebuildUnavailable?: true;
  vcsDebug?: { program: string; cwd?: string; plusargs?: string[]; reverse?: boolean };
  rerun?: unknown;
}

export type Group = {
  key: string;
  label: string;
  category?: "constraint" | "nullObject" | "assertion";
  editedSource?: { run: string; file: string; line: number };
  failures: { run: string; file: string; event: VerificationEvent; physicalSource?: VerificationEvent["source"] }[];
};
export type Triage = Awaited<ReturnType<typeof triageVerificationRegression>>;
type Failure = Group["failures"][number];
type Compare = Pick<ReturnType<typeof createComparisonRunner>, "regressionInput" | "prepareNativeTrace">;
type Trace = ReturnType<typeof createComparisonTracer>;
type DutBoundary = Awaited<ReturnType<typeof compareDutBoundary>>;
export const regressionGroupRunLimit = 8;

function dutLocation(scope: string | undefined, instances: (string | undefined)[]) {
  if (scope === undefined) return undefined;
  const inside = instances.some(instance => instance === scope || instance?.startsWith(scope + "."));
  const outside = instances.some(instance => instance && instance !== scope && !instance.startsWith(scope + "."));
  if (inside && outside) return "mixed";
  if (instances.includes(undefined)) return "unresolved";
  return inside ? "withinDut" : outside ? "outsideDut" : "unresolved";
}

export function failureTime(event: VerificationEvent, scaleFs?: bigint) {
  const native = event.nativeTime;
  const point = event.kind === "assertion" ? undefined : event.tick;
  const tick = native
    ? native.end ?? (event.kind === "assertion" ? undefined : native.start)
    : event.endTick ?? point;
  const scale = native ? BigInt(native.scaleFs) : scaleFs;
  return tick === undefined || scale === undefined ? undefined : BigInt(tick) * scale;
}

function indexRegressionDifferences(result: ComparisonResult, operation: AbortSignal) {
  const scale = femtosecondsPerTick(result.candidate.scale);
  type Entry = { row: ComparisonResult["differences"][number]; index: number; time: bigint };
  let earliest: Entry | undefined;
  let unresolvedNativeSamples = 0;
  const bySignal = new Map<string, Entry>();
  for (const [index, row] of result.differences.entries()) {
    operation.throwIfAborted();
    if (row.nativeOutOfWindowValues?.length ||
        nativeReportNeedsSample(result, row.pair) && row.candidateSampleFs === undefined) {
      unresolvedNativeSamples++;
      continue;
    }
    const { alignment } = comparisonSettingsFor(result, row.pair);
    const time = row.candidateSampleFs !== undefined ? BigInt(row.candidateSampleFs)
      : alignment.mode === "cycle" ? BigInt(row.candidateTick) * scale
      : row.candidateStartFs !== undefined ? BigInt(row.candidateStartFs)
      : BigInt(row.startFs) - BigInt(alignment.candidateOffsetFs ?? "0");
    const entry = { row, index, time };
    if (!earliest || time < earliest.time) earliest = entry;
    const signal = result.pairs[row.pair].candidate;
    const first = bySignal.get(signal);
    if (!first || time < first.time) bySignal.set(signal, entry);
  }
  return { earliest, bySignal, unresolvedNativeSamples };
}

export async function diagnoseRegressionFailure(
  triage: Omit<Triage, "groups" | "gaps">,
  failure: Failure,
  compare: Compare,
  trace: Trace,
  operation: AbortSignal,
  indexDifferences = indexRegressionDifferences,
) {
  operation.throwIfAborted();
  const run = triage.runs.find(({ name }) => name === failure.run)!;
  const { event } = failure;
  const evidence = { ...failure, seed: run.seed, comparison: run.comparison };
  if (!run.comparison) return { evidence, reason: "missingComparison" };
  const referenceProject = run.reference ?? triage.reference;
  if (!run.project || !referenceProject) return { evidence, reason: "missingComparisonProjects" };
  const cutoff = failureTime(event, !event.nativeTime && run.scale ? femtosecondsPerTick(run.scale) : undefined);
  if (cutoff === undefined)
    return { evidence, reason: "unresolvedFailureTime" };
  const timing = { candidateFailureFs: String(cutoff) };
  const input = await compare.regressionInput(run.comparison, referenceProject, run.project, operation);
  if (!input) return { evidence, ...timing, reason: "comparisonRunMismatch" };
  const { result } = input;
  const signals = new Set(event.signals);
  const { earliest, bySignal, unresolvedNativeSamples } = indexDifferences(result, operation);
  let matched: typeof earliest;
  for (const signal of signals) {
    const entry = bySignal.get(signal);
    if (entry && entry.time <= cutoff && (!matched || entry.time < matched.time ||
        entry.time === matched.time && entry.index < matched.index)) matched = entry;
  }
  const selection = matched ?? (earliest && earliest.time <= cutoff ? earliest : undefined);
  const { candidateRange } = result;
  const signalGroups = result.groups?.filter(group =>
    result.pairs.slice(group.firstPair, group.firstPair + group.pairCount).some(pair => signals.has(pair.candidate)));
  const candidateWindows = (signalGroups?.length ? signalGroups : result.groups ?? [result]).flatMap(settings =>
    settings.windows?.map(window => window.candidate) ?? [settings.candidateRange]);
  const coversFailure = candidateWindows.some(range => range &&
    cutoff >= BigInt(range.startFs) && cutoff <= BigInt(range.endFs));
  const coverage = {
    complete: result.complete,
    truncated: result.truncated,
    issues: result.issues,
    mappingIssues: result.mappingIssues,
    omittedMappingIssues: result.omittedMappingIssues,
    alignment: result.alignment,
    range: result.range,
    candidateRange,
    ...(result.windows && { windows: result.windows }),
    ...(result.groups && { groups: result.groups }),
    ...(result.nativeSampleReplay && { nativeSampleReplay: result.nativeSampleReplay }),
    ...(unresolvedNativeSamples > 0 && { unresolvedNativeSamples }),
    ...(result.differences.some(row => row.nativeOutOfWindowValues?.length) && {
      nativeOutOfWindowValues: result.differences.flatMap((row, difference) =>
        row.nativeOutOfWindowValues?.map(value => ({ difference, pair: result.pairs[row.pair], ...value })) ?? []),
    }),
    coversFailure,
  };
  if (!selection)
    return {
      evidence, ...timing, coverage,
      reason: !result.complete ? "incompleteComparison"
        : !coversFailure ? "failureOutsideComparison"
        : unresolvedNativeSamples ? "unresolvedComparisonSamples"
        : "noDifferenceAtOrBeforeFailure",
    };
  const { row, index, time } = selection;
  const selected = {
    reason: matched ? "recordedSignal" : "earliestComparedDifference",
    pair: result.pairs[row.pair],
    candidateEvidenceFs: String(time),
    ...(result.nativeReport && { candidateEvidenceSource: row.candidateSampleFs === undefined ? "reportAnchor" : "verifiedSample" }),
    difference: row,
  };
  try {
    const prepared = result.nativeReport ? await compare.prepareNativeTrace(result, index, operation, {
      reference: referenceProject, candidate: run.project,
    }) : input;
    const traced = await trace(prepared.project, prepared.result, operation, {
      difference: index, sourceEvidence: true,
      rankThroughCandidateFs: String(cutoff),
      dutScope: run.dutScope ?? triage.dutScope,
      referenceDutScope: run.referenceDutScope ?? triage.referenceDutScope,
    });
    const { sourceEvidence, ...divergence } = traced;
    const findWorktree = cachedWorktreeRoots();
    const rootFor = async (file: string) => (await findWorktree(dirname(file))) ?? dirname(file);
    const [reference, candidate] = await Promise.all([
      run.referenceSourceRoot ??
        (referenceProject === triage.reference ? triage.referenceSourceRoot : undefined) ??
        rootFor(referenceProject),
      run.sourceRoot ?? rootFor(run.project),
    ]);
    const designChanges = await correlateRegressionChanges(
      { reference, candidate }, sourceEvidence ?? [], operation,
      {
        reference: run.referenceSourcePathMappings ??
          (referenceProject === triage.reference ? triage.referenceSourcePathMappings : undefined),
        candidate: run.sourcePathMappings,
      }, run.sourceFilePairs,
    );
    return { evidence, ...timing, coverage, selected, divergence, designChanges };
  } catch (error) {
    operation.throwIfAborted();
    return { evidence, ...timing, coverage, selected, traceError: String(error) };
  }
}

function* timedGroupFailures(triage: Triage, group: Group) {
  const scales = new Map(triage.runs.map(({ name, scale }) => {
    try {
      return [name, scale ? femtosecondsPerTick(scale) : undefined] as const;
    } catch {
      return [name, undefined] as const;
    }
  }));
  for (const failure of group.failures)
    yield { failure, time: failureTime(failure.event, scales.get(failure.run)) };
}

export function regressionGroupRepresentatives(triage: Triage, group: Group) {
  const firstByRun = new Map<string, { failure: Failure; time?: bigint }>();
  for (const { failure, time } of timedGroupFailures(triage, group)) {
    const previous = firstByRun.get(failure.run);
    if (!previous || (time !== undefined && (previous.time === undefined || time < previous.time)))
      firstByRun.set(failure.run, { failure, time });
  }
  return firstByRun;
}

export async function diagnoseRegressionGroup(
  triage: Triage,
  group: Group,
  compare: Compare,
  trace: Trace,
  operation: AbortSignal,
  maxRuns = regressionGroupRunLimit,
) {
  const firstByRun = regressionGroupRepresentatives(triage, group);
  const runs = [];
  const supplementalRuns = new Set<string>();
  const changes = new Map<string, {
    file: string;
    fingerprint: string;
    fileChange?: "added" | "deleted";
    rename?: SourceRename;
    reference: { start: number; count: number };
    reports: {
      run: string;
      seed: string;
      record: number;
      candidate: { start: number; count: number };
      paths: { reference: string; candidate: string };
      origins: string[];
      rename?: SourceRename;
      instances: string[];
      dutLocation?: ReturnType<typeof dutLocation>;
    }[];
  }>();
  const pending = triage.runs.filter(({ name }) => firstByRun.has(name));
  const dutReports = new Map<string, DutBoundary>();
  for (const run of pending.slice(0, maxRuns)) {
    operation.throwIfAborted();
    const { failure } = firstByRun.get(run.name)!;
    const row = { run: run.name, seed: run.seed, record: failure.event.record };
    try {
      let opened: ReturnType<Compare["regressionInput"]> | undefined;
      const runComparison: Compare = {
        regressionInput: (...args) => opened ??= compare.regressionInput(...args),
        prepareNativeTrace: (...args) => compare.prepareNativeTrace(...args),
      };
      let indexed: ReturnType<typeof indexRegressionDifferences> | undefined;
      const index = (result: ComparisonResult, signal: AbortSignal) => indexed ??= indexRegressionDifferences(result, signal);
      let report = await diagnoseRegressionFailure(triage, failure, runComparison, trace, operation, index);
      let diagnosedRecord = row.record;
      let firstFailure: { reason: string; candidateFailureFs?: string; comparisonCoverage?: unknown } | undefined;
      let supplementalRecords: number[] | undefined;
      let supplementalTraceError: string | undefined;
      if ("reason" in report && ["failureOutsideComparison", "unresolvedComparisonSamples", "noDifferenceAtOrBeforeFailure"]
        .includes(report.reason)) {
        firstFailure = { reason: report.reason,
          candidateFailureFs: "candidateFailureFs" in report ? report.candidateFailureFs : undefined,
          comparisonCoverage: "coverage" in report ? report.coverage : undefined };
        const firstTime = firstByRun.get(run.name)!.time;
        const earliest = indexed?.earliest?.time;
        const later: { failure: Failure; time: bigint }[] = [];
        if (firstTime !== undefined && earliest !== undefined) {
          for (const { failure: other, time } of timedGroupFailures(triage, group)) {
            operation.throwIfAborted();
            if (other.run === run.name && time !== undefined && time > firstTime && time >= earliest)
              later.push({ failure: other, time });
          }
        }
        later.sort((left, right) => left.time < right.time ? -1 : left.time > right.time ? 1 : 0);
        supplementalRecords = [];
        for (const { failure: other } of later) {
          supplementalRecords.push(other.event.record);
          const attempt = await diagnoseRegressionFailure(triage, other, runComparison, trace, operation, index);
          if ("divergence" in attempt) {
            report = attempt;
            diagnosedRecord = other.event.record;
            supplementalRuns.add(run.name);
            break;
          }
          if ("traceError" in attempt) supplementalTraceError ??= attempt.traceError;
        }
      }
      const supplemental = supplementalRecords?.length ? { firstFailure, supplementalRecords,
        ...(supplementalTraceError && { supplementalTraceError }) } : {};
      if (!("divergence" in report)) {
        runs.push({
          ...row, ...supplemental,
          reason: "reason" in report ? report.reason : report.traceError,
          candidateFailureFs: "candidateFailureFs" in report ? report.candidateFailureFs : undefined,
          comparisonCoverage: "coverage" in report ? report.coverage : undefined,
        });
        continue;
      }
      const { matches, ...sourceCoverage } = report.designChanges;
      if ("dutBoundary" in report.divergence && "inputCoverage" in report.divergence.dutBoundary)
        dutReports.set(run.name, report.divergence.dutBoundary);
      runs.push({
        ...row, ...supplemental, ...(diagnosedRecord !== row.record && { diagnosedRecord }),
        candidateFailureFs: report.candidateFailureFs,
        selected: report.selected, comparisonCoverage: report.coverage,
        ...("nativeRule" in report.divergence && { nativeRule: report.divergence.nativeRule }),
        earliestUpstream: report.divergence.earliestUpstream,
        ...("scope" in report.divergence && { traceScope: report.divergence.scope }),
        ...("seedSampleSource" in report.divergence && { seedSampleSource: report.divergence.seedSampleSource }),
        ...("waveformRanking" in report.divergence && { waveformRanking: report.divergence.waveformRanking }),
        ...("dutBoundary" in report.divergence && { dutBoundary: report.divergence.dutBoundary }),
        traceComplete: report.divergence.complete, traceIssues: report.divergence.issues,
        sourceCoverage, matchedChanges: matches.length,
      });
      for (const { file, fingerprint, hunk, paths, evidence, fileChange, rename } of matches) {
        // The reference anchor keeps identical changes at different source sites separate.
        const canonical = rename?.configured ? rename.reference : file;
        const key = JSON.stringify([rename?.reference ?? file, canonical, hunk.reference.start, hunk.reference.count, fingerprint]);
        const entry = changes.get(key) ?? { file: canonical, fingerprint, reference: hunk.reference, reports: [],
          ...(fileChange && { fileChange }), ...(rename && !rename.configured && { rename }) };
        const instances = [...new Set(evidence.map(({ instance }) => instance))];
        const scope = run.dutScope ?? triage.dutScope;
        entry.reports.push({
          ...row, record: diagnosedRecord, candidate: hunk.candidate, paths,
          instances: instances.filter((instance): instance is string => instance !== undefined),
          origins: [...new Set(evidence.map(({ support }) => support))],
          ...(rename?.configured && { rename }),
          dutLocation: dutLocation(scope, instances),
        });
        changes.set(key, entry);
      }
    } catch (error) {
      operation.throwIfAborted();
      runs.push({ ...row, reason: String(error) });
    }
  }
  const dutAttribution = pending.some(run => run.dutScope ?? triage.dutScope)
    ? summarizeDutAttribution(pending, dutReports, supplementalRuns) : undefined;
  return {
    key: group.key, label: group.label, totalFailures: group.failures.length,
    runs, omittedRuns: pending.slice(maxRuns).map(({ name }) => name),
    ...(dutAttribution && { dutAttribution }),
    changes: [...changes.values()].map(change => ({
      ...change, runCount: new Set(change.reports.map(({ run }) => run)).size,
      seedCount: new Set(change.reports.map(({ seed }) => seed)).size,
    })).sort((left, right) => right.runCount - left.runCount || right.seedCount - left.seedCount),
  };
}

function summarizeDutAttribution(runs: Pick<RegressionRun, "name" | "seed">[], reports: Map<string, DutBoundary>,
  supplementalRuns: Set<string>) {
  const assessments = new Map<DutBoundary["assessment"], string[]>();
  type InputPort = { reference: string; candidate: string; direction: "input" | "inout" };
  type Observation = { continuous?: "linked" | "observed"; sampled?: "linked" | "observed" };
  const inputPorts = new Map<string, InputPort & { reports: (Observation & { run: string; seed: string })[] }>();
  const partialInputRuns: string[] = [];
  const unresolvedRuns: string[] = [];
  for (const run of runs) {
    const boundary = reports.get(run.name);
    if (!boundary) {
      unresolvedRuns.push(run.name);
      continue;
    }
    const matching = assessments.get(boundary.assessment) ?? [];
    matching.push(run.name);
    assessments.set(boundary.assessment, matching);
    if (!boundary.inputCoverage || boundary.sampled?.inputCoverage === false) partialInputRuns.push(run.name);
    const observations = new Map<string, Observation & { port: InputPort }>();
    for (const [kind, changes] of [["continuous", boundary.changes], ["sampled", boundary.sampled?.changes ?? []]] as const) {
      for (const { reference, candidate, direction, linked } of changes) {
        if (direction === "output") continue;
        const key = JSON.stringify([reference, candidate, direction]);
        const entry = observations.get(key) ?? { port: { reference, candidate, direction } };
        entry[kind] = linked || entry[kind] === "linked" ? "linked" : "observed";
        observations.set(key, entry);
      }
    }
    for (const [key, { port, ...evidence }] of observations) {
      const entry = inputPorts.get(key) ?? { ...port, reports: [] };
      entry.reports.push({ run: run.name, seed: run.seed, ...evidence });
      inputPorts.set(key, entry);
    }
  }
  const [onlyAssessment] = assessments.keys();
  const complete = unresolvedRuns.length === 0 && partialInputRuns.length === 0 && supplementalRuns.size === 0 &&
    !assessments.has("inconclusive");
  return {
    totalRuns: runs.length, assessedRuns: reports.size, complete, unresolvedRuns, partialInputRuns,
    ...(supplementalRuns.size && { supplementalRuns: [...supplementalRuns] }),
    assessments: [...assessments].map(([assessment, runs]) => ({ assessment, runs })),
    ...(complete && assessments.size === 1 && { commonAssessment: onlyAssessment }),
    inputPorts: [...inputPorts.values()].map(port => {
      const linked = port.reports.filter(row => row.continuous === "linked" || row.sampled === "linked");
      return { ...port, runCount: port.reports.length, seedCount: new Set(port.reports.map(row => row.seed)).size,
        linkedRunCount: linked.length, linkedSeedCount: new Set(linked.map(row => row.seed)).size };
    }).sort((left, right) => right.linkedSeedCount - left.linkedSeedCount || right.linkedRunCount - left.linkedRunCount ||
      right.runCount - left.runCount || right.seedCount - left.seedCount),
  };
}

export async function regressionTriageTool(
  workspace: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
  backend: VerificationBackend,
  compare: Compare,
  trace: ReturnType<typeof createComparisonTracer>,
) {
  const filename = resolve(workspace, String(args.path));
  if (args.page !== undefined) {
    if (args.group !== undefined || args.failure !== undefined)
      throw Error("Select either a regression page or a diagnosis.");
    const page = args.page as { group?: unknown; offset?: unknown; limit?: unknown } | null;
    if (!page || typeof page !== "object" || Array.isArray(page))
      throw Error("Specify a regression page object.");
    const { group: key, offset = 0, limit = 100 } = page;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
        typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
      throw Error("Specify a nonnegative offset and a page size from 1 to 1000.");
    if (key !== undefined) {
      if (typeof key !== "string") throw Error("Specify a regression failure group key.");
      const index = await indexVerificationRegressionGroup(filename, key, operation, backend);
      if (!index) throw Error("Regression failure group not found.");
      const { key: groupKey, label, category, total, gaps } = index;
      return {
        key: groupKey, label, category, total, offset,
        nextOffset: offset + limit < total ? offset + limit : undefined,
        failures: await index.page(offset, limit, operation), gaps,
      };
    }
    const triage = await summarizeVerificationRegression(filename, operation, backend);
    const total = triage.groups.length;
    return {
      total, offset, nextOffset: offset + limit < total ? offset + limit : undefined,
      groups: triage.groups.slice(offset, offset + limit),
      gaps: triage.gaps,
    };
  }
  const triage = await triageVerificationRegression(filename, operation, backend);
  if (args.group !== undefined) {
    if (args.failure !== undefined || typeof args.group !== "string")
      throw Error("Select one regression failure or group.");
    const group = triage.groups.find(({ key }) => key === args.group);
    if (!group) throw Error("Regression failure group not found.");
    const maxRuns = args.maxRuns ?? regressionGroupRunLimit;
    if (typeof maxRuns !== "number" || !Number.isSafeInteger(maxRuns) || maxRuns < 1 || maxRuns > 32)
      throw Error("Select between 1 and 32 regression runs.");
    return diagnoseRegressionGroup(triage, group, compare, trace, operation, maxRuns);
  }
  if (args.failure === undefined) return triage;
  const selection = args.failure as { run?: unknown; record?: unknown } | null;
  if (typeof selection?.run !== "string" ||
      typeof selection.record !== "number" ||
      !Number.isSafeInteger(selection.record) || selection.record < 1)
    throw Error("Specify a regression run name and positive failure record number.");
  const failure = triage.groups.flatMap(({ failures }) => failures).find(
    ({ run, event }) => run === selection.run && event.record === selection.record,
  );
  if (!failure) throw Error("Regression failure record not found.");
  return diagnoseRegressionFailure(triage, failure, compare, trace, operation);
}

function cachedWorktreeRoots() {
  const roots = new Map<string, Promise<string | undefined>>();
  function find(directory: string): Promise<string | undefined> {
    const cached = roots.get(directory);
    if (cached) return cached;
    const pending = access(resolve(directory, ".git")).then(
      () => directory,
      () => {
        const parent = dirname(directory);
        return parent === directory ? undefined : find(parent);
      },
    );
    roots.set(directory, pending);
    return pending;
  }
  return find;
}

function failureLabel(event: VerificationEvent) {
  if (event.kind === "assertion" || !event.message) return event.path;
  const header = event.kind === "log" ? vcsLogHeader.exec(event.message) : null;
  const message = header
    ? event.message.slice(header[0].length)
    : event.message;
  return (
    message
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^[:,]\s*/, "") || event.path
  );
}

export async function readRegressionManifest(
  filename: string,
  operation: AbortSignal,
) {
  const info = await stat(filename);
  if (!info.isFile() || info.size > 4 * 1024 * 1024)
    throw Error("Invalid regression manifest size.");
  const manifest = JSON.parse(
    await readFile(filename, { encoding: "utf8", signal: operation }),
  );
  if (
    manifest?.version !== 1 ||
    !Array.isArray(manifest.runs) ||
    manifest.runs.length > 200
  )
    throw Error(
      "Specify up to 200 runs in a version 1 regression manifest.",
    );
  const root = dirname(filename);
  const file = (value: unknown) => {
    if (typeof value !== "string" || !value || value.includes("\0"))
      throw Error("Invalid regression evidence path.");
    return resolve(root, value);
  };
  const optionalFile = (value: unknown) =>
    value === undefined ? undefined : file(value);
  const sourceCompiler = (value: unknown): HdlSourceCompiler | undefined => {
    if (value === undefined) return;
    if (value === "vcs" || value === "verilator") return value;
    throw Error("Specify vcs or verilator as the regression source compiler.");
  };
  const sourceEnvironment = (value: unknown) => {
    if (value === undefined) return;
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error("Specify source environment variables as an object.");
    const entries = Object.entries(value);
    if (entries.some(([name, text]) => !/^[A-Za-z_]\w*$/.test(name) ||
        typeof text !== "string" || text.includes("\0")))
      throw Error("Specify source environment names and string values.");
    return Object.fromEntries(entries) as Record<string, string>;
  };
  const sourceMappings = (value: unknown) => {
    if (value === undefined) return;
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error("Specify source mappings from original absolute paths to local paths.");
    return Object.fromEntries(Object.entries(value).map(([from, to]) => {
      if (!isAbsolute(from) || from.includes("\0"))
        throw Error("Source mapping prefixes must be absolute paths.");
      return [resolve(from), file(to)];
    }));
  };
  const sourceRelativePath = (name: unknown) => {
    if (typeof name !== "string" || /[\\:\0]/.test(name) ||
        name.split("/").some(part => !part || part === "." || part === ".."))
      throw Error("Source file pairs require checkout-relative paths with forward slashes.");
    return name;
  };
  const sourceFilePairs = (value: unknown): SourceFilePair[] | undefined => {
    if (value === undefined) return;
    if (!Array.isArray(value)) throw Error("Specify sourceFilePairs as an array of reference and candidate paths.");
    const pairs = value.map((pair) => {
      const reference = sourceRelativePath(pair?.reference);
      const candidate = sourceRelativePath(pair?.candidate);
      if (reference === candidate) throw Error("Source file pairs require distinct paths.");
      return { reference, candidate };
    });
    if (new Set(pairs.map(pair => pair.reference)).size !== pairs.length ||
        new Set(pairs.map(pair => pair.candidate)).size !== pairs.length)
      throw Error("Source file pairs must match each path at most once per side.");
    return pairs;
  };
  const assertionSourcePairs = (value: unknown): AssertionSourcePair[] | undefined => {
    if (value === undefined) return;
    if (!Array.isArray(value) || value.length > 512)
      throw Error("Specify up to 512 assertion source pairs per run.");
    const point = (entry: unknown) => {
      const { file, line } = (entry ?? {}) as { file?: unknown; line?: unknown };
      if (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1)
        throw Error("Assertion source pairs require a positive declaration line.");
      return { file: sourceRelativePath(file), line };
    };
    const pairs = value.map(pair => {
      const path = pair?.path;
      if (typeof path !== "string" || !path || /[\0\r\n]/.test(path))
        throw Error("Assertion source pairs require the complete recorded assertion path.");
      return { path, reference: point(pair.reference), candidate: point(pair.candidate) };
    });
    for (const side of ["reference", "candidate"] as const) {
      if (new Set(pairs.map(pair => JSON.stringify([pair.path, pair[side]]))).size !== pairs.length)
        throw Error("Duplicate assertion source location on the " + side + " side.");
    }
    return pairs;
  };
  const optionalScope = (value: unknown) => {
    if (value === undefined) return;
    if (typeof value !== "string" || !value || value.includes("\0"))
      throw Error("Specify a DUT instance path.");
    return value;
  };
  const vcsDebug = (value: unknown): RegressionRun["vcsDebug"] => {
    if (value === undefined) return;
    const config = value as NonNullable<RegressionRun["vcsDebug"]>;
    if (!config || typeof config !== "object" || Array.isArray(config) ||
        (config.plusargs !== undefined &&
          (!Array.isArray(config.plusargs) || config.plusargs.length > 127 ||
           config.plusargs.some(arg => typeof arg !== "string" || !arg.startsWith("+") || /[\0\r\n]/.test(arg)))) ||
        (config.reverse !== undefined && typeof config.reverse !== "boolean"))
      throw Error("Specify a VCS debug executable, working directory, plusargs and optional reverse mode.");
    return { program: file(config.program), cwd: optionalFile(config.cwd), plusargs: config.plusargs, reverse: config.reverse };
  };
  const runs: RegressionRun[] = manifest.runs.map((data: RegressionRun) => {
    if (
      !data ||
      typeof data.name !== "string" ||
      !data.name ||
      typeof data.seed !== "string" ||
      !data.seed ||
      (data.project === undefined && data.events === undefined) ||
      (data.status !== undefined && !["passed", "failed", "killed", "running", "archived", "unknown"].includes(data.status)) ||
      (data.referenceRun !== undefined && (typeof data.referenceRun !== "string" || !data.referenceRun || data.referenceRun.includes("\0"))) ||
      (data.referenceIssue !== undefined && !referenceIssues.includes(data.referenceIssue)) ||
      (data.rebuildUnavailable !== undefined && data.rebuildUnavailable !== true) ||
      (data.scale !== undefined && typeof data.scale !== "string") ||
      (data.inputs !== undefined &&
        (!Array.isArray(data.inputs) || data.inputs.length > 200))
    )
      throw Error("Each regression run requires a name, seed and a project or evidence file.");
    return {
      name: data.name,
      seed: data.seed,
      scale: data.scale,
      project: optionalFile(data.project),
      status: data.status,
      reference: optionalFile(data.reference),
      referenceRun: data.referenceRun,
      referenceIssue: data.referenceIssue,
      referenceSourceRoot: optionalFile(data.referenceSourceRoot),
      referenceSourcePathMappings: sourceMappings(data.referenceSourcePathMappings),
      dutScope: optionalScope(data.dutScope),
      referenceDutScope: optionalScope(data.referenceDutScope),
      build: optionalFile(data.build),
      events: optionalFile(data.events),
      comparison: optionalFile(data.comparison),
      comparisonOptions: data.comparisonOptions === undefined
        ? undefined
        : parseComparisonOptions({ ...data.comparisonOptions }),
      sourceRoot: optionalFile(data.sourceRoot),
      sourceWorkingDirectory: optionalFile(data.sourceWorkingDirectory),
      sourceCompiler: sourceCompiler(data.sourceCompiler),
      sourceEnvironment: sourceEnvironment(data.sourceEnvironment),
      sourcePathMappings: sourceMappings(data.sourcePathMappings),
      sourceFilePairs: sourceFilePairs(data.sourceFilePairs),
      assertionSourcePairs: assertionSourcePairs(data.assertionSourcePairs),
      traceFilelist: optionalFile(data.traceFilelist),
      referenceTraceFilelist: optionalFile(data.referenceTraceFilelist),
      referenceSourceWorkingDirectory: optionalFile(data.referenceSourceWorkingDirectory),
      referenceSourceCompiler: sourceCompiler(data.referenceSourceCompiler),
      referenceSourceEnvironment: sourceEnvironment(data.referenceSourceEnvironment),
      rebuildUnavailable: data.rebuildUnavailable,
      vcsDebug: vcsDebug(data.vcsDebug),
      inputs: data.inputs?.map(file),
      rerun: data.rerun,
    };
  });
  if (new Set(runs.map(({ name }) => name)).size !== runs.length)
    throw Error("Regression run names must be unique.");
  return {
    filename,
    reference: optionalFile(manifest.reference),
    referenceSourceRoot: optionalFile(manifest.referenceSourceRoot),
    referenceSourcePathMappings: sourceMappings(manifest.referenceSourcePathMappings),
    dutScope: optionalScope(manifest.dutScope),
    referenceDutScope: optionalScope(manifest.referenceDutScope),
    runs,
  };
}

type GroupIdentity = Omit<Group, "failures">;

export function resolveRegressionSource(
  run: Pick<RegressionRun, "sourceRoot" | "sourceWorkingDirectory" | "sourcePathMappings">,
  filename: string,
  fallbackDirectory: string,
) {
  const original = resolve(run.sourceWorkingDirectory ?? run.sourceRoot ?? fallbackDirectory, filename);
  return mapRegressionSource(original, run.sourcePathMappings);
}

function classifyRegressionFailures(
  run: RegressionRun,
  eventsFile: string,
  findWorktree: ReturnType<typeof cachedWorktreeRoots>,
  referenceRoot: string | undefined,
  referenceCompilation: { filelist: string; directory?: string; mappings?: Record<string, string>;
    compiler?: HdlSourceCompiler; environment?: Record<string, string> } | undefined,
  declarationsFor: (
    root: string, filelist: string, directory: string, mappings?: Record<string, string>, compiler?: HdlSourceCompiler,
    environment?: Record<string, string>,
  ) => ReturnType<typeof compiledRegressionAssertions>,
  findRenames: (reference: string, candidate: string) => Promise<ReadonlyMap<string, SourceRename>>,
  operation: AbortSignal,
) {
  type SourceKey = string | [string, "reused" | "unmapped"];
  type SourceIdentity = {
    path: SourceKey;
    mapLine?: Awaited<ReturnType<typeof mapRegressionSourceLines>>;
    local?: string;
    root?: string;
    relative?: string;
  };
  const sourceKeys = new Map<string, SourceIdentity>();
  const assertionPairs = new Map(run.assertionSourcePairs?.map(pair =>
    [JSON.stringify([pair.candidate.file, pair.candidate.line, pair.path]), pair]));
  const verifiedPairs = new Map<AssertionSourcePair, ReturnType<typeof readAssertionSourcePair>>();
  const inferredPairs = new Map<string, ReturnType<typeof findIncludedAssertionPair>>();
  let candidateCompilation: ReturnType<typeof readSimulationFilelist> | undefined;
  const canonical = new Map(run.sourceFilePairs?.map(pair => [pair.candidate, pair.reference]));
  const moved = new Set(canonical.values());
  return (event: VerificationEvent, accept: (group: GroupIdentity, physicalSource?: VerificationEvent["source"]) => void) => {
    let physicalSource: VerificationEvent["source"];
    const label = failureLabel(event);
    const severity = event.severity?.replace(/^UVM_/, "");
    const category = event.diagnostic?.type ?? (event.kind === "assertion" ? "assertion" : undefined);
    const emit = (
      source?: SourceIdentity,
      relocation?: NonNullable<Awaited<ReturnType<typeof readAssertionSourcePair>>> & { groupPath?: string },
    ) => {
      let sourceKey = source?.path;
      let line = physicalSource?.line ?? event.source?.line;
      let groupPath = event.path;
      let edit: { fingerprint: string; offset: number } | undefined;
      if (relocation) {
        sourceKey = relocation.file;
        line = relocation.line;
        groupPath = relocation.groupPath ?? event.path;
        if (relocation.fingerprint) edit = { fingerprint: relocation.fingerprint, offset: 0 };
      } else if (source?.local && line && line > 0) {
        const mapped = source.mapLine?.(line, event.kind === "assertion" ? event.path : undefined);
        if (mapped !== undefined && event.kind === "assertion") {
          const referenceLine = typeof mapped === "number" ? mapped : mapped.referenceStart;
          groupPath = source.mapLine?.assertionGroupPath(line, referenceLine, event.path) ?? event.path;
        }
        if (mapped === undefined) sourceKey = [source.local, "unmapped"];
        else if (typeof mapped === "number") line = mapped;
        else {
          line = mapped.referenceStart;
          edit = { fingerprint: mapped.fingerprint, offset: mapped.offset };
        }
      }
      const key = JSON.stringify([event.kind, groupPath, event.result ?? severity,
        event.kind === "assertion" ? groupPath : label, sourceKey, line,
        ...(edit ? [edit] : [])]);
      const editedSource = (edit || relocation) && event.source && { run: run.name, ...event.source };
      accept({ key, label, category, ...(editedSource && { editedSource }) }, physicalSource);
    };
    const classify = (source?: SourceIdentity) => {
      const line = physicalSource?.line ?? event.source?.line;
      if (event.kind !== "assertion" || !source?.root || !referenceRoot || !source.relative || !line) return emit(source);
      const key = JSON.stringify([source.relative, line, event.path]);
      const pair = assertionPairs.get(key);
      const roots = { reference: referenceRoot, candidate: source.root };
      if (pair) {
        let verified = verifiedPairs.get(pair);
        if (!verified) {
          verified = readAssertionSourcePair(roots, pair, operation);
          verifiedPairs.set(pair, verified);
        }
        return verified.then(relocation => emit(source, relocation));
      }
      if (canonical.has(source.relative) || (source.mapLine && source.path !== source.relative))
        return emit(source);
      const file = source.relative;
      const header = !source.mapLine && /\.(?:svh|vh)$/i.test(file);
      const compilation = run.traceFilelist;
      const compiledSource = compilation && /\.(?:svh?|vh?)$/i.test(file);
      const sameCheckout = roots.reference === roots.candidate;
      const compareCompilations = compiledSource && referenceCompilation && (
        !sameCheckout || compilation !== referenceCompilation.filelist ||
        (run.sourceWorkingDirectory ?? dirname(compilation)) !==
          (referenceCompilation.directory ?? dirname(referenceCompilation.filelist)) ||
        JSON.stringify(run.sourcePathMappings) !== JSON.stringify(referenceCompilation.mappings) ||
        JSON.stringify(run.sourceEnvironment) !== JSON.stringify(referenceCompilation.environment) ||
        (run.sourceCompiler && referenceCompilation.compiler && run.sourceCompiler !== referenceCompilation.compiler)
      );
      const normalizeInvocation = compiledSource && sameCheckout && !compareCompilations &&
        (event.attempt?.startsWith("verilator:") || /\.genblk\d+(?:\[-?\d+\])?\./.test(event.path));
      if (!header && !compareCompilations && !normalizeInvocation)
        return emit(source);
      let inferred = inferredPairs.get(key);
      if (!inferred) {
        inferred = (async () => {
          if (!compilation) return findIncludedAssertionPair(roots, file, line, event.path, operation);
          const candidateDirectory = run.sourceWorkingDirectory ?? dirname(compilation);
          const compiler = run.sourceCompiler ?? (event.attempt?.startsWith("verilator:") ? "verilator" :
            event.attempt?.startsWith("log:") ? "vcs" : undefined);
          if (header) {
            candidateCompilation ??= readSimulationFilelist(compilation, candidateDirectory, undefined, undefined,
              undefined, undefined, compiler, run.sourceEnvironment);
            const manifest = await candidateCompilation.catch(() => undefined);
            const included = await findIncludedAssertionPair(roots, file, line, event.path, operation,
              manifest && { manifest, mappings: run.sourcePathMappings });
            if (included) return included;
          }
          if (normalizeInvocation) {
            const declarations = await declarationsFor(roots.candidate, compilation, candidateDirectory,
              run.sourcePathMappings, compiler, run.sourceEnvironment);
            const location = findCompiledAssertionPair(declarations, declarations, file, line, event.path);
            if (location && (location.line !== line || location.groupPath)) return location;
            return;
          }
          if (!compareCompilations || !referenceCompilation) return;
          const { filelist, directory, mappings } = referenceCompilation;
          const [referenceIndex, candidateIndex] = await Promise.all([
            declarationsFor(roots.reference, filelist, directory ?? dirname(filelist), mappings,
              referenceCompilation.compiler, referenceCompilation.environment),
            declarationsFor(roots.candidate, compilation, candidateDirectory, run.sourcePathMappings, compiler, run.sourceEnvironment),
          ]);
          return findCompiledAssertionPair(referenceIndex, candidateIndex, file, line, event.path);
        })();
        inferredPairs.set(key, inferred);
      }
      return inferred.then(relocation => emit(source, relocation));
    };
    const filename = event.source?.file;
    if (filename === undefined) return classify();
    const fallback = dirname(run.project ?? eventsFile);
    const recorded = resolveRegressionSource(run, filename, fallback);
    if (event.kind !== "assertion" || !run.traceFilelist) {
      const cached = sourceKeys.get(recorded);
      if (cached !== undefined) return classify(cached);
    }
    return (async () => {
      let absolute = recorded;
      let sourceRoot = run.sourceRoot;
      if (sourceRoot === undefined) {
        if (isAbsolute(filename) || run.sourceWorkingDirectory) {
          const physical = await realpath(absolute).catch(() => undefined);
          sourceRoot = await findWorktree(dirname(physical ?? absolute));
          if (sourceRoot === undefined && physical !== undefined && physical !== absolute)
            sourceRoot = await findWorktree(dirname(absolute));
        } else sourceRoot = fallback;
      }
      if (event.kind === "assertion" && event.source && sourceRoot && run.traceFilelist && (referenceCompilation ||
          !await access(recorded).then(() => true, () => false))) {
        const directory = run.sourceWorkingDirectory ?? dirname(run.traceFilelist);
        const compiler = run.sourceCompiler ?? (event.attempt?.startsWith("verilator:") ? "verilator" :
          event.attempt?.startsWith("log:") ? "vcs" : undefined);
        const declarations = await declarationsFor(sourceRoot, run.traceFilelist, directory,
          run.sourcePathMappings, compiler, run.sourceEnvironment);
        const location = findLogicalAssertionSource(declarations, filename, event.source.line, event.path, directory, compiler);
        if (location) {
          absolute = resolve(sourceRoot, location.file);
          physicalSource = { file: absolute, line: location.line };
        }
      }
      const cached = sourceKeys.get(absolute);
      if (cached !== undefined) return classify(cached);
      const within = sourceRoot && await sourceWithinResolved(sourceRoot, absolute);
      const paired = within && canonical.get(within);
      const path: SourceKey = paired || (within
        ? moved.has(within) ? [within, "reused"] : within
        : run.sourceWorkingDirectory ? absolute : filename);
      const sourceKey: SourceIdentity = { path, root: sourceRoot, relative: within || undefined };
      if (within && referenceRoot && (paired || !moved.has(within))) {
        const mapLine = await mapRegressionSourceLines({
          reference: resolve(referenceRoot, paired ?? within), candidate: absolute,
        }, operation);
        if (paired || mapLine) {
          sourceKey.local = within;
          sourceKey.mapLine = mapLine;
        }
      }
      if (!sourceKey.mapLine && !paired && within && sourceRoot && referenceRoot && !moved.has(within)) {
        const rename = (await findRenames(referenceRoot, sourceRoot)).get(within);
        if (rename && !moved.has(rename.reference)) {
          const mapLine = await mapGitRenameSourceLines({ reference: referenceRoot, candidate: sourceRoot }, rename, operation);
          if (mapLine) Object.assign(sourceKey, { path: rename.reference, local: within, mapLine });
        }
      }
      sourceKeys.set(absolute, sourceKey);
      return classify(sourceKey);
    })();
  };
}

function duplicateDiagnosticKey(event: VerificationEvent) {
  if (event.kind === "log" && event.message?.startsWith('Error: "'))
    return JSON.stringify([event.path, event.source, event.tick]);
}

function assertionDiagnosticKey(event: VerificationEvent) {
  if (event.kind === "assertion" && event.result === "fail")
    return JSON.stringify([event.path, event.source, event.endTick]);
}

type GroupCount = GroupIdentity & { failureCount: number };
type FailurePosition = { tick?: bigint; record: number };
type OrderedGroupCount = FailurePosition & { group: GroupCount };

function failurePosition(event: VerificationEvent, fsdb: boolean): FailurePosition {
  const rawTick = fsdb ? event.nativeTime?.end ?? event.nativeTime?.start
    : event.tick === undefined ? undefined : event.endTick ?? event.tick;
  return { tick: rawTick === undefined ? undefined : BigInt(rawTick), record: event.record };
}

function compareFailurePosition(a: FailurePosition, b: FailurePosition) {
  if (a.tick === b.tick) return a.record - b.record;
  return b.tick === undefined || (a.tick !== undefined && a.tick < b.tick) ? -1 : 1;
}

type EvidenceRead = (
  visitFailure?: (event: VerificationEvent) => void | Promise<void>,
  signal?: AbortSignal,
  assertionRecords?: readonly number[],
  textWindow?: LogWindow,
) => ReturnType<typeof readVerificationEvents>;

function sameEvidenceFile(before: BigIntStats, after: BigIntStats) {
  return before.dev === after.dev && before.ino === after.ino &&
    before.size === after.size && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

function addGroupCount(groups: Map<string, OrderedGroupCount>, entry: OrderedGroupCount) {
  const previous = groups.get(entry.group.key);
  if (!previous) {
    groups.set(entry.group.key, entry);
    return;
  }
  const { tick } = entry;
  const earlier = tick === previous.tick ? entry.record < previous.record
    : tick !== undefined && (previous.tick === undefined || tick < previous.tick);
  if (earlier) {
    previous.tick = tick;
    previous.record = entry.record;
    previous.group.category = entry.group.category;
  }
  previous.group.failureCount += entry.group.failureCount;
}

async function scanRegression(
  filename: string, operation: AbortSignal, backend: VerificationBackend | undefined,
  visitRun: (
    run: RegressionRun, eventsFile: string,
    classify: ReturnType<typeof classifyRegressionFailures>,
    read: EvidenceRead,
  ) => Promise<Awaited<ReturnType<typeof readVerificationEvents>>>,
) {
  const manifest = await readRegressionManifest(filename, operation);
  const findWorktree = cachedWorktreeRoots();
  const renameCache = new Map<string, Promise<ReadonlyMap<string, SourceRename>>>();
  const declarationCache = new Map<string, ReturnType<typeof compiledRegressionAssertions>>();
  const declarationsFor = (root: string, filelist: string, directory: string, mappings?: Record<string, string>,
    compiler?: HdlSourceCompiler, environment?: Record<string, string>) => {
    const key = JSON.stringify([root, filelist, directory, mappings, compiler, environment]);
    const cached = declarationCache.get(key);
    if (cached) return cached;
    const sourceSpellings = new Map<string, string | null>();
    const includeSpellings = new Map<string, string | null>();
    const pending = readSimulationFilelist(filelist, directory, undefined, undefined, sourceSpellings, includeSpellings,
      compiler, environment).then(
      manifest => compiledRegressionAssertions(root, { manifest, mappings, compiler, sourceSpellings, includeSpellings }, operation),
      () => undefined,
    );
    declarationCache.set(key, pending);
    return pending;
  };
  const findRenames = (reference: string, candidate: string) => {
    const key = JSON.stringify([reference, candidate]);
    const cached = renameCache.get(key);
    if (cached) return cached;
    const pending = gitSourceRenames({ reference, candidate }, operation)
      .then(renames => new Map(renames.map(rename => [rename.candidate, rename])));
    renameCache.set(key, pending);
    return pending;
  };
  const gaps = [];
  for (const run of manifest.runs) {
    operation.throwIfAborted();
    if (!run.project) gaps.push({ run: run.name, reason: "missingWaveformProject" });
    if (run.referenceIssue) gaps.push({ run: run.name, reason: run.referenceIssue });
    if (run.rebuildUnavailable) gaps.push({ run: run.name, reason: "rebuildUnavailable" });
    const eventsFile = run.events;
    if (!eventsFile) {
      gaps.push({ run: run.name, reason: "missingEvents" });
      continue;
    }
    try {
      const reference = run.reference ?? manifest.reference;
      const referenceDirectory = reference && dirname(reference);
      const referenceRoot = run.referenceSourceRoot ??
        (reference === manifest.reference ? manifest.referenceSourceRoot : undefined) ??
        (referenceDirectory && (await findWorktree(referenceDirectory) ??
          (run.sourceFilePairs?.length || run.assertionSourcePairs?.length ? referenceDirectory : undefined)));
      const matchingReferences = manifest.runs.filter(entry => entry !== run && entry.traceFilelist &&
        (run.referenceRun ? entry.name === run.referenceRun :
          reference ? entry.project === reference : referenceRoot && entry.sourceRoot === referenceRoot));
      const referenceRun = matchingReferences.length === 1 ? matchingReferences[0] : undefined;
      const filelist = run.referenceTraceFilelist ?? referenceRun?.traceFilelist;
      const referenceCompilation = filelist ? {
        filelist, directory: run.referenceSourceWorkingDirectory ?? referenceRun?.sourceWorkingDirectory,
        mappings: run.referenceSourcePathMappings ?? referenceRun?.sourcePathMappings ?? manifest.referenceSourcePathMappings,
        compiler: run.referenceSourceCompiler ?? referenceRun?.sourceCompiler,
        environment: run.referenceSourceEnvironment ?? referenceRun?.sourceEnvironment,
      } : undefined;
      const result = await visitRun(run, eventsFile,
        classifyRegressionFailures(run, eventsFile, findWorktree, referenceRoot, referenceCompilation, declarationsFor, findRenames, operation),
        (visitFailure, signal = operation, assertionRecords, textWindow) => readVerificationEvents(eventsFile, {
          scale: run.scale, backend, visitFailure, assertionRecords, textWindow,
          failuresOnly: true, limit: Infinity,
          ...(/\.fsdb$/i.test(eventsFile) && { kind: "assertion" }),
        }, signal),
      );
      if (result.truncated || result.invalid || result.coverage?.complete === false)
        gaps.push({
          run: run.name,
          reason: "partialEvents",
          truncated: result.truncated,
          invalid: result.invalid,
          ...(result.coverage && { coverage: result.coverage }),
        });
    } catch (error) {
      operation.throwIfAborted();
      gaps.push({ run: run.name, reason: String(error) });
    }
  }
  return { ...manifest, gaps };
}

export async function summarizeVerificationRegression(
  filename: string, operation: AbortSignal, backend?: VerificationBackend,
) {
  const groups = new Map<string, GroupCount>();
  const result = await scanRegression(filename, operation, backend, async (_run, eventsFile, classify, read) => {
    const fsdb = /\.fsdb$/i.test(eventsFile);
    const snapshot = fsdb ? undefined : await stat(eventsFile, { bigint: true });
    const counts = new Map<string, OrderedGroupCount>();
    const candidates = new Map<string, Map<string, OrderedGroupCount>>();
    const evidence = await read(event => {
      const position = failurePosition(event, fsdb);
      return classify(event, group => {
        const key = duplicateDiagnosticKey(event);
        let bucket = counts;
        if (key !== undefined) {
          bucket = candidates.get(key) ?? new Map();
          candidates.set(key, bucket);
        }
        addGroupCount(bucket, {
          group: { ...group, failureCount: 1 }, ...position,
        });
      });
    });
    if (candidates.size) {
      // Pair VCS diagnostics even when the corresponding assertion is earlier in the log.
      await read(event => {
        const key = assertionDiagnosticKey(event);
        if (key !== undefined) candidates.delete(key);
      });
      const current = await stat(eventsFile, { bigint: true });
      const fields = ["dev", "ino", "size", "mtimeNs", "ctimeNs"] as const;
      if (!snapshot || fields.some(field => snapshot[field] !== current[field]))
        throw Error("The log changed while matching paired VCS diagnostics.");
      for (const bucket of candidates.values())
        for (const entry of bucket.values()) addGroupCount(counts, entry);
    }
    const ordered = [...counts.values()].sort(compareFailurePosition);
    for (const { group } of ordered) {
      const previous = groups.get(group.key);
      if (previous) previous.failureCount += group.failureCount;
      else groups.set(group.key, group);
    }
    return evidence;
  });
  return { ...result, groups: [...groups.values()].sort((a, b) => b.failureCount - a.failureCount) };
}

export async function indexVerificationRegressionGroup(
  filename: string, groupKey: string, operation: AbortSignal, backend?: VerificationBackend,
) {
  type IndexedRun = {
    run: string;
    file: string;
    records: Float64Array;
    read: EvidenceRead;
    snapshot: BigIntStats;
    sampled: boolean;
    checkpoints?: LogCheckpoint[];
    physicalSources: Map<number, NonNullable<VerificationEvent["source"]>>;
  };
  const indexed: IndexedRun[] = [];
  let identity: GroupIdentity | undefined;
  let total = 0;
  const manifest = await scanRegression(filename, operation, backend, async (run, file, classify, read) => {
    const fsdb = /\.fsdb$/i.test(file);
    const snapshot = await stat(file, { bigint: true });
    const positions: FailurePosition[] = [];
    const diagnostics = new Map<string, FailurePosition[]>();
    let first: { position: FailurePosition; group: GroupIdentity } | undefined;
    const physicalSources = new Map<number, NonNullable<VerificationEvent["source"]>>();
    const evidence = await read(event => classify(event, (group, physicalSource) => {
      if (group.key !== groupKey) return;
      if (physicalSource) physicalSources.set(event.record, physicalSource);
      const position = failurePosition(event, fsdb);
      if (!first || compareFailurePosition(position, first.position) < 0)
        first = { position, group };
      const key = duplicateDiagnosticKey(event);
      if (key === undefined) positions.push(position);
      else {
        const candidates = diagnostics.get(key) ?? [];
        candidates.push(position);
        diagnostics.set(key, candidates);
      }
    }));
    if (diagnostics.size) {
      await read(event => {
        const key = assertionDiagnosticKey(event);
        if (key !== undefined) diagnostics.delete(key);
      });
      for (const candidates of diagnostics.values())
        for (const position of candidates) positions.push(position);
    }
    const sampled = "hasAssertionSamples" in evidence && evidence.hasAssertionSamples === true;
    const checkpoints = positions.length && !fsdb && !sampled && !evidence.coverage && snapshot.isFile()
      ? await indexLogLines(file, operation) : undefined;
    if (!sameEvidenceFile(snapshot, await stat(file, { bigint: true })))
      throw Error("The regression evidence changed while indexing its failure group.");
    if (positions.length) {
      positions.sort(compareFailurePosition);
      const records = Float64Array.from(positions, position => position.record);
      indexed.push({ run: run.name, file, records, read, snapshot, sampled, checkpoints, physicalSources });
      identity ??= first?.group;
      total += positions.length;
    }
    return evidence;
  });
  if (!identity) return;
  const runs = indexed.map(run => run.run);
  const load = async (run: IndexedRun, pageRecords: Float64Array | number[], signal: AbortSignal) => {
    if (!pageRecords.length) return [];
    signal.throwIfAborted();
    if (!sameEvidenceFile(run.snapshot, await stat(run.file, { bigint: true })))
      throw Error("The regression evidence changed. Reopen the failure group.");
    const records = new Set(pageRecords);
    const events = new Map<number, VerificationEvent>();
    const collect = (event: VerificationEvent) => {
      if (records.has(event.record)) events.set(event.record, event);
    };
    if (run.sampled) {
      // Sample values can be ambiguous across assertions outside the requested page.
      const evidence = await run.read(undefined, signal);
      for (const event of evidence.events) collect(event);
    } else if (run.checkpoints) {
      for (const window of logRecordWindows(run.checkpoints, records)) {
        const evidence = await run.read(undefined, signal, undefined, window);
        for (const event of evidence.events) collect(event);
      }
    } else {
      const nativeRecords = /\.fsdb$/i.test(run.file) ? [...records].sort((a, b) => a - b) : undefined;
      await run.read(collect, signal, nativeRecords);
    }
    if (!sameEvidenceFile(run.snapshot, await stat(run.file, { bigint: true })) || events.size !== records.size)
      throw Error("The regression evidence changed. Reopen the failure group.");
    return Array.from(pageRecords, record => {
      const physicalSource = run.physicalSources.get(record);
      return { run: run.run, file: run.file, event: events.get(record)!, ...(physicalSource && { physicalSource }) };
    });
  };
  return {
    ...manifest, ...identity, total, groupRuns: runs,
    async page(offset: number, limit: number, signal: AbortSignal) {
      const failures: Failure[] = [];
      for (const run of indexed) {
        if (offset >= run.records.length) {
          offset -= run.records.length;
          continue;
        }
        const selected = run.records.subarray(offset, offset + limit - failures.length);
        const details = await load(run, selected, signal);
        failures.push(...details);
        if (failures.length === limit) break;
        offset = 0;
      }
      return failures;
    },
    find(record: number, runName?: string) {
      let match: IndexedRun | undefined;
      for (const run of indexed) {
        if (runName !== undefined && runName !== run.run) continue;
        if (!run.records.includes(record)) continue;
        if (match) return;
        match = run;
      }
      if (!match) return;
      const run = match;
      return async (signal: AbortSignal) => (await load(run, [record], signal))[0];
    },
  };
}

export async function triageVerificationRegression(
  filename: string, operation: AbortSignal, backend?: VerificationBackend, groupKey?: string,
) {
  const groups = new Map<string, Group>();
  const result = await scanRegression(filename, operation, backend, async (run, eventsFile, classify, read) => {
    const evidence = await read();
    const duplicateCandidates = new Set<string>();
    for (const event of evidence.events) {
      const key = duplicateDiagnosticKey(event);
      if (key !== undefined) duplicateCandidates.add(key);
    }
    const assertionFailures = new Set<string>();
    if (duplicateCandidates.size) {
      for (const event of evidence.events) {
        const key = assertionDiagnosticKey(event);
        if (key !== undefined && duplicateCandidates.has(key)) assertionFailures.add(key);
      }
    }
    for (const event of evidence.events) {
      operation.throwIfAborted();
      if (!isVerificationFailure(event)) continue;
      const duplicate = duplicateDiagnosticKey(event);
      if (duplicate !== undefined && assertionFailures.has(duplicate)) continue;
      const classified = classify(event, (identity, physicalSource) => {
        if (groupKey !== undefined && identity.key !== groupKey) return;
        const group = groups.get(identity.key) ?? { ...identity, failures: [] };
        group.failures.push({ run: run.name, file: eventsFile, event, ...(physicalSource && { physicalSource }) });
        groups.set(group.key, group);
      });
      if (classified) await classified;
    }
    return evidence;
  });
  return { ...result, groups: [...groups.values()].sort((a, b) => b.failures.length - a.failures.length) };
}
