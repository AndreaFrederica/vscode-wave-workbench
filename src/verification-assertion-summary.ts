// SPDX-License-Identifier: MPL-2.0

import type { VerificationEvent } from "./verification-events";

export type AssertionAttemptSummary = {
  path: string;
  attempts: number;
  results: Record<string, number>;
  nativeStatuses: Record<string, number>;
  firstTimeFs?: string;
  lastTimeFs?: string;
  records: number[];
};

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
