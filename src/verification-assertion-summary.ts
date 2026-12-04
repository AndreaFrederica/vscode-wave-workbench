// SPDX-License-Identifier: MPL-2.0

import type { VerificationEvent } from "./verification-events";
import { readVerificationEvents, type VerificationBackend } from "./verification-events";
import { selectAssertionStages, type AssertionStage } from "./verification-assertion-stages";
import { resolve } from "node:path";
import { realpath } from "node:fs/promises";
import { readVerdiAssertionReport } from "./verdi-assertion-operations";
import { assertFsdbRecordingIdentity, inspectFsdbRecording, isFsdb, isVirtualFsdb } from "./fsdb-recording";

type ExpressionWindow = { startFs: string; endFs: string };

export type AssertionAttemptSummary = {
  path: string;
  attempts: number;
  results: Record<string, number>;
  nativeStatuses: Record<string, number>;
  firstTimeFs?: string;
  lastTimeFs?: string;
  records: number[];
};

export type AssertionAttemptDetail = {
  path: string;
  attempt?: string;
  result?: VerificationEvent["result"];
  nativeStatus?: string;
  tick?: string;
  endTick?: string;
  nativeTime?: VerificationEvent["nativeTime"];
  record: number;
  subsequences?: string[];
  localVariables?: VerificationEvent["localVariables"];
  offendingExpressions?: string[];
};

export async function assertionStagesForAttempts(
  filename: string, attempts: readonly VerificationEvent[], complete: boolean, operation: AbortSignal,
) {
  const log = await readVerificationEvents(filename, { kind: "assertion", assertionStagesOnly: true }, operation);
  const recorded = "assertionStageLog" in log ? log.assertionStageLog : undefined;
  const atStart = (path: string, startFs: string) => JSON.stringify([path, startFs]);
  const timings = attempts.flatMap(event => {
    const time = event.nativeTime;
    if (event.kind !== "assertion" || !time) return [];
    return [{ event, startFs: String(BigInt(time.start) * BigInt(time.scaleFs)),
      endFs: time.end === undefined ? undefined : String(BigInt(time.end) * BigInt(time.scaleFs)) }];
  });
  const attemptCounts = new Map<string, number>();
  for (const { event, startFs } of timings) {
    const key = atStart(event.path, startFs);
    attemptCounts.set(key, (attemptCounts.get(key) ?? 0) + 1);
  }
  const stagesByStart = new Map<string, AssertionStage[]>();
  for (const stage of recorded?.stages ?? []) {
    const key = atStart(stage.path, stage.startFs);
    const stages = stagesByStart.get(key);
    if (stages) stages.push(stage);
    else stagesByStart.set(key, [stage]);
  }
  const evidence = new Map<number, ReturnType<typeof selectAssertionStages>>();
  for (const { event, startFs, endFs } of timings) {
    if (endFs === undefined) continue;
    const key = atStart(event.path, startFs);
    evidence.set(event.record, selectAssertionStages({
      complete: complete && (recorded?.complete ?? true),
      stages: stagesByStart.get(key) ?? [],
    }, event.path, startFs, endFs, attemptCounts.get(key) ?? 0));
  }
  return { filename: log.filename, evidence, invalid: recorded?.invalid ?? 0, truncated: recorded?.truncated ?? false };
}

export function assertionAttemptDetails(events: readonly VerificationEvent[]) {
  return events
    .filter((event) => event.kind === "assertion")
    .map((event): AssertionAttemptDetail => ({
      path: event.path,
      ...(event.attempt === undefined ? {} : { attempt: event.attempt }),
      ...(event.result === undefined ? {} : { result: event.result }),
      ...(event.nativeStatus === undefined ? {} : { nativeStatus: event.nativeStatus }),
      ...(event.tick === undefined ? {} : { tick: event.tick }),
      ...(event.endTick === undefined ? {} : { endTick: event.endTick }),
      ...(event.nativeTime === undefined ? {} : { nativeTime: event.nativeTime }),
      record: event.record,
      ...(event.subsequences === undefined ? {} : { subsequences: event.subsequences }),
      ...(event.localVariables === undefined ? {} : { localVariables: event.localVariables }),
      ...(event.offendingExpressions === undefined ? {} : { offendingExpressions: event.offendingExpressions }),
    }));
}

function eventTime(event: VerificationEvent) {
  if (event.nativeTime) {
    const tick = event.nativeTime.end ?? event.nativeTime.start;
    return BigInt(tick) * BigInt(event.nativeTime.scaleFs);
  }
  const tick = event.endTick ?? event.tick;
  return tick === undefined ? undefined : BigInt(tick);
}

export function summarizeAssertionAttempts(events: readonly VerificationEvent[]) {
  const summaries = new Map<string, AssertionAttemptSummary>();
  for (const event of events) {
    if (event.kind !== "assertion") continue;
    const summary = summaries.get(event.path) ?? {
      path: event.path, attempts: 0, results: {}, nativeStatuses: {}, records: [],
    };
    summary.attempts++;
    const result = event.result ?? event.nativeStatus ?? "unknown";
    summary.results[result] = (summary.results[result] ?? 0) + 1;
    if (event.nativeStatus)
      summary.nativeStatuses[event.nativeStatus] = (summary.nativeStatuses[event.nativeStatus] ?? 0) + 1;
    summary.records.push(event.record);
    const time = eventTime(event);
    if (time !== undefined) {
      const text = time.toString();
      if (summary.firstTimeFs === undefined || time < BigInt(summary.firstTimeFs))
        summary.firstTimeFs = text;
      if (summary.lastTimeFs === undefined || time > BigInt(summary.lastTimeFs))
        summary.lastTimeFs = text;
    }
    summaries.set(event.path, summary);
  }
  return [...summaries.values()].sort((left, right) => left.path.localeCompare(right.path));
}

export async function assertionSummaryTool(
  workspace: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
  backend: VerificationBackend,
  independentBackend?: VerificationBackend,
) {
  if (typeof args.path !== "string" || !args.path) throw Error("Choose an assertion recording.");
  const independent = args.backend === "independent";
  if (independent && (!independentBackend || !isFsdb(args.path)))
    throw Error("Select an FSDB recording and configure the independent assertion backend.");
  const property = args.property;
  if (property !== undefined &&
      (typeof property !== "string" || !property || property.length > 4096 || /[\0\r\n]/.test(property)))
    throw Error("Choose a valid assertion property path.");
  const expressions = args.recordedExpressions === true;
  if (expressions && (!independentBackend || typeof property !== "string" ||
      !isFsdb(args.path) || isVirtualFsdb(args.path)))
    throw Error("Recorded expressions require a property path and a physical FSDB.");
  let expressionWindow: ExpressionWindow | undefined;
  if (args.expressionWindow !== undefined) {
    const window = args.expressionWindow as Partial<ExpressionWindow> | null;
    if (!expressions || typeof window?.startFs !== "string" || typeof window.endFs !== "string" ||
        !/^\d{1,39}$/.test(window.startFs) || !/^\d{1,39}$/.test(window.endFs) ||
        BigInt(window.startFs) > BigInt(window.endFs))
      throw Error("Choose an ordered expression window in integer femtoseconds.");
    expressionWindow = { startFs: window.startFs, endFs: window.endFs };
  }
  const result = args.result;
  if (result !== undefined &&
      (typeof result !== "string" ||
        !["pass", "fail", "vacuous", "disabled", "accepted", "incomplete", "no-match", "unknown"].includes(result)))
    throw Error("Choose a valid normalized assertion result.");
  const nativeStatus = args.nativeStatus;
  if (nativeStatus !== undefined &&
      (typeof nativeStatus !== "string" || !nativeStatus || nativeStatus.length > 256 || /[\0\r\n]/.test(nativeStatus)))
    throw Error("Choose a valid native assertion status.");
  const stageLog = args.stageLog;
  if (stageLog !== undefined && (typeof stageLog !== "string" || !stageLog || /[\0\r\n]/.test(stageLog) ||
      !isFsdb(args.path)))
    throw Error("Choose an FSDB attempt recording and its simulator stage log.");
  const analyzerReport = args.analyzerReport;
  if (analyzerReport !== undefined && (typeof analyzerReport !== "string" || !analyzerReport || /[\0\r\n]/.test(analyzerReport) ||
      !isFsdb(args.path)))
    throw Error("Choose an FSDB attempt recording and its collected Verdi Analyzer report.");
  const filename = resolve(workspace, args.path);
  const recordingIdentity = expressions ? (await inspectFsdbRecording(filename))?.identity : undefined;
  const recording = await readVerificationEvents(filename, {
    scale: typeof args.scale === "string" ? args.scale : undefined,
    limit: typeof args.limit === "number" ? args.limit : undefined,
    kind: "assertion",
    backend: independent ? independentBackend : backend,
    independentAssertions: independent,
    recordingIdentity,
    ...(typeof property === "string" && isFsdb(args.path) && { assertionWindow: { paths: [property] } }),
  }, operation);
  const events = property === undefined
    ? recording.events
    : recording.events.filter((event) => event.path === property);
  const filtered = events.filter((event) =>
    (result === undefined || event.result === result) &&
    (nativeStatus === undefined || event.nativeStatus === nativeStatus));
  const complete = !recording.truncated && !recording.invalid && recording.coverage?.complete === true;
  const stageEvidence = typeof stageLog === "string" ? await assertionStagesForAttempts(resolve(workspace, stageLog),
    events, complete, operation) : undefined;
  const recordedExpressions = expressions && typeof property === "string" && independentBackend
    ? await readRecordedExpressions(independentBackend, filename, property, operation,
      { window: expressionWindow, limit: typeof args.limit === "number" ? args.limit : undefined, recordingIdentity })
    : undefined;
  await assertFsdbRecordingIdentity(filename, recordingIdentity);
  let nativeAnalysis: { report: string; status: string; record?: number } | undefined;
  let nativeOperations: Awaited<ReturnType<typeof readVerdiAssertionReport>>["operations"] | undefined;
  if (typeof analyzerReport === "string") {
    const report = resolve(workspace, analyzerReport);
    const { analysis, operations } = await readVerdiAssertionReport(report, operation);
    const [source, original] = await Promise.all([realpath(recording.filename), realpath(analysis.waveform)]);
    if (source !== original) throw Error("The collected Verdi analysis belongs to a different waveform.");
    const physical = (tick: string, scaleFs: string) => BigInt(tick) * BigInt(scaleFs);
    const start = physical(analysis.start, analysis.scaleFs);
    const end = physical(analysis.end, analysis.scaleFs);
    const evidence = complete ? recording : await readVerificationEvents(recording.filename, {
      kind: "assertion", backend: independent ? independentBackend : backend, independentAssertions: independent,
      recordingIdentity: analysis.recordingIdentity,
      assertionWindow: { paths: [analysis.path], firstStartFs: String(start), lastStartFs: String(start) },
    }, operation);
    const evidenceComplete = !evidence.truncated && !evidence.invalid && evidence.coverage?.complete === true;
    const matches = evidence.events.filter(event => {
      const time = event.nativeTime;
      return event.path === analysis.path && time?.end !== undefined &&
        physical(time.start, time.scaleFs) === start && physical(time.end, time.scaleFs) === end;
    });
    const record = evidenceComplete && matches.length === 1 ? matches[0].record : undefined;
    nativeAnalysis = { report, record, status: !evidenceComplete ? "incomplete" :
      matches.length > 1 ? "ambiguous" : record === undefined ? "notObserved" :
        !recording.events.some(event => event.record === record) ? "outsidePage" :
        filtered.some(event => event.record === record) ? "associated" : "filtered" };
    if (nativeAnalysis.status === "associated") nativeOperations = operations;
  }
  return {
    filename: recording.filename,
    property,
    result,
    nativeStatus,
    summaries: summarizeAssertionAttempts(filtered),
    attempts: assertionAttemptDetails(filtered).map(attempt => {
      const evidence = stageEvidence?.evidence.get(attempt.record);
      return {
        ...attempt,
        ...(evidence && { stageEvidence: evidence }),
        ...(nativeOperations && nativeAnalysis?.record === attempt.record && {
          nativeAnalysis: {
            localValues: nativeOperations.filter(row => row.local),
            sequences: nativeOperations.filter(row => row.declaration === "sequence"),
            operations: nativeOperations,
          },
        }),
      };
    }),
    ...(nativeAnalysis && { analyzerReport: nativeAnalysis }),
    ...(recordedExpressions && { recordedExpressions }),
    ...(stageEvidence && { stageLog: { filename: stageEvidence.filename, invalid: stageEvidence.invalid,
      truncated: stageEvidence.truncated } }),
    coverage: recording.coverage,
    truncated: recording.truncated,
    invalid: recording.invalid,
  };
}

export async function readRecordedExpressions(
  backend: VerificationBackend, filename: string, property: string, operation: AbortSignal,
  options: { window?: ExpressionWindow; limit?: number; recordingIdentity?: string } = {},
) {
  operation.throwIfAborted();
  const recording = await inspectFsdbRecording(filename);
  if (!recording || recording.segmented) throw Error("Choose a physical FSDB for recorded expressions.");
  if (options.recordingIdentity !== undefined && recording.identity !== options.recordingIdentity)
    throw Error("The FSDB recording changed. Reload assertion attempts from the current recording.");
  operation.throwIfAborted();
  const reader = backend(filename);
  const dispose = () => reader.dispose();
  operation.addEventListener("abort", dispose, { once: true });
  try {
    const result = await reader.request("fsdbAssertionExpressions", {
      path: filename, query: property, limit: options.limit,
      start: options.window?.startFs, end: options.window?.endFs,
    });
    await assertFsdbRecordingIdentity(filename, recording.identity);
    return result;
  } finally {
    operation.removeEventListener("abort", dispose);
    dispose();
  }
}
