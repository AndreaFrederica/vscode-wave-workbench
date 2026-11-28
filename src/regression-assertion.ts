// SPDX-License-Identifier: MPL-2.0

import { readVerificationEvents, type VerificationBackend, type VerificationEvent } from "./verification-events";
import { selectAssertionStages } from "./verification-assertion-stages";

function interval(event: VerificationEvent, scale?: bigint) {
  const start = event.nativeTime?.start ?? event.tick;
  const end = event.nativeTime?.end ?? event.endTick;
  const factor = event.nativeTime ? BigInt(event.nativeTime.scaleFs) : scale;
  if (start === undefined || end === undefined || factor === undefined) return;
  return { startFs: String(BigInt(start) * factor), endFs: String(BigInt(end) * factor) };
}

export async function readRerunAssertion(
  path: string, expected: { startFs: string; endFs: string }, log: string, operation: AbortSignal,
  attemptsAtStart: number,
) {
  const recording = await readVerificationEvents(log, {
    kind: "assertion", replayAssertion: { path, ...expected },
  }, operation);
  const sampleAssociation = "sampleAssociation" in recording ? recording.sampleAssociation : undefined;
  const stageLog = "assertionStageLog" in recording ? recording.assertionStageLog : undefined;
  const stageEvidence = stageLog && {
    ...selectAssertionStages(stageLog, path, expected.startFs, expected.endFs, attemptsAtStart),
    invalid: stageLog.invalid,
    truncated: stageLog.truncated,
  };
  const matches = recording.truncated || recording.invalid ? [] : recording.events.filter(event => {
    if (event.path !== path || event.result !== "fail") return false;
    const time = interval(event);
    return time?.startFs === expected.startFs && time.endFs === expected.endFs;
  });
  return { event: matches.length === 1 ? matches[0] : undefined, sampleAssociation, stageEvidence };
}

export async function matchRegressionAssertion(
  original: VerificationEvent,
  scale: bigint | undefined,
  waveform: string,
  backend: VerificationBackend,
  operation: AbortSignal,
) {
  const expected = interval(original, scale);
  if (!expected) return { status: "untimed" as const, original };
  const assertionQuery = { path: original.path, startFs: expected.startFs };
  const recording = await readVerificationEvents(waveform, { kind: "assertion", backend, assertionQuery }, operation);
  const sameStart = recording.events.filter(event => {
    if (event.path !== original.path) return false;
    const time = event.nativeTime;
    return time && String(BigInt(time.start) * BigInt(time.scaleFs)) === expected.startFs;
  });
  const sameInterval = sameStart.filter(event => interval(event)?.endFs === expected.endFs);
  const candidates = sameInterval.filter(event => event.result === "fail");
  const complete = !recording.truncated && !recording.invalid && recording.coverage?.complete === true;
  const status = candidates.length > 1 ? "ambiguous"
    : !complete ? "incomplete"
    : candidates.length ? "matched" : "notObserved";
  return {
    status, original, expected, candidates,
    attemptsAtStart: sameStart.length, attemptsAtInterval: sameInterval.length, coverage: recording.coverage,
  };
}
