// SPDX-License-Identifier: MPL-2.0

import type { TemporalGap, TraceBindingIssue } from "./rtl-trace-candidates";

const emptyCounts = { joined: 0, pending: 0, unmatched: 0, unresolved: 0 };

export type TimeGraphGap = {
  segment: number;
  gap: number;
  signal: string;
  evidence: TemporalGap;
  target?: number;
  anchor?: number;
  nextSegment?: number;
  source?: number;
  status: keyof typeof emptyCounts;
  additionalSources?: {
    segment: number;
    gap: number;
    assignment: number;
    staticDriverAssignments?: number[];
  }[];
};

export function summarizeTemporalGaps(
  gaps: readonly TimeGraphGap[],
  nodes: readonly { signal: string; point: { tick: string } }[],
) {
  const counts = { ...emptyCounts };
  const byReason: Partial<Record<TemporalGap["reason"], typeof emptyCounts>> = {};
  const byBindingIssue: Partial<Record<TraceBindingIssue, number>> = {};
  const timeZero = {
    unresolved: 0,
    byReason: {} as Partial<Record<TemporalGap["reason"], number>>,
    triggerEdges: { rising: 0, falling: 0, other: 0 },
    triggerRelations: 0,
    runtimeArguments: 0,
  };
  const targets = new Map<string, Set<string>>();
  for (const gap of gaps) {
    const { evidence, status } = gap;
    const { reason, bindingIssue } = evidence;
    counts[status]++;
    (byReason[reason] ??= { ...emptyCounts })[status]++;
    if (bindingIssue)
      byBindingIssue[bindingIssue] = (byBindingIssue[bindingIssue] ?? 0) + 1;

    // An earlier sample at zero can feed a much later assignment.
    if (status !== "unresolved" || evidence.tick !== "0") continue;
    const id = gap.target ?? gap.anchor;
    if (id === undefined || nodes[id]?.point.tick !== "0") continue;
    timeZero.unresolved++;
    timeZero.byReason[reason] = (timeZero.byReason[reason] ?? 0) + 1;
    if (evidence.runtimeArgument) timeZero.runtimeArguments++;
    if (reason !== "unprovenTrigger") continue;
    const edge = evidence.use?.edge;
    timeZero.triggerEdges[edge === "rising" || edge === "falling" ? edge : "other"]++;
    // Different continuation paths can reach the same register clock.
    const key = `${edge ?? ""}:${gap.signal}`;
    let signals = targets.get(key);
    if (!signals) {
      signals = new Set();
      targets.set(key, signals);
    }
    signals.add(nodes[id].signal);
  }
  for (const signals of targets.values()) timeZero.triggerRelations += signals.size;
  return {
    ...counts,
    byReason,
    byBindingIssue,
    ...(timeZero.unresolved ? { timeZero } : {}),
  };
}

export function timeZeroGapNotes(summary: ReturnType<typeof summarizeTemporalGaps>) {
  const zero = summary.timeZero;
  if (!zero) return [];
  const notes = [
    `${zero.unresolved} of ${summary.unresolved} unresolved records have both input and target at tick 0.`,
  ];
  const { rising, falling, other } = zero.triggerEdges;
  if (zero.triggerRelations) notes.push(
    `Trigger edges at tick 0 lack transition evidence (${rising} rising, ${falling} falling` +
    `${other ? `, ${other} other` : ""}). These records cover ${zero.triggerRelations} distinct source, target and edge combinations.`,
  );
  if (zero.runtimeArguments) notes.push(
    `${zero.runtimeArguments} of the tick 0 records identify a runtime argument without a sampled HDL value.`,
  );
  return notes;
}
