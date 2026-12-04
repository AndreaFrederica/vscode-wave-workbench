// SPDX-License-Identifier: MPL-2.0

import type { VerificationEvent } from "./verification-events";
import { readVerificationEvents, type VerificationBackend } from "./verification-events";
import { selectAssertionStages, type AssertionStage } from "./verification-assertion-stages";
import { resolve } from "node:path";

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
) {
  if (typeof args.path !== "string" || !args.path) throw Error("Choose an assertion recording.");
  const property = args.property;
  if (property !== undefined &&
      (typeof property !== "string" || !property || property.length > 4096 || /[\0\r\n]/.test(property)))
    throw Error("Choose a valid assertion property path.");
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
      !/\.fsdb$/i.test(args.path)))
    throw Error("Choose an FSDB attempt recording and its simulator stage log.");
  const recording = await readVerificationEvents(resolve(workspace, args.path), {
    scale: typeof args.scale === "string" ? args.scale : undefined,
    limit: typeof args.limit === "number" ? args.limit : undefined,
    kind: "assertion",
    backend,
  }, operation);
  const events = property === undefined
    ? recording.events
    : recording.events.filter((event) => event.path === property);
  const filtered = events.filter((event) =>
    (result === undefined || event.result === result) &&
    (nativeStatus === undefined || event.nativeStatus === nativeStatus));
  const stageEvidence = typeof stageLog === "string" ? await assertionStagesForAttempts(resolve(workspace, stageLog),
    events, !recording.truncated && !recording.invalid && recording.coverage?.complete === true, operation) : undefined;
  return {
    filename: recording.filename,
    property,
    result,
    nativeStatus,
    summaries: summarizeAssertionAttempts(filtered),
    attempts: assertionAttemptDetails(filtered).map(attempt => {
      const evidence = stageEvidence?.evidence.get(attempt.record);
      return evidence ? { ...attempt, stageEvidence: evidence } : attempt;
    }),
    ...(stageEvidence && { stageLog: { filename: stageEvidence.filename, invalid: stageEvidence.invalid,
      truncated: stageEvidence.truncated } }),
    coverage: recording.coverage,
    truncated: recording.truncated,
    invalid: recording.invalid,
  };
}
