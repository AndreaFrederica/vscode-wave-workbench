// SPDX-License-Identifier: MPL-2.0

import type { VideTrace } from "./rtl-trace";
import type { RecordedValueCallbacks } from "./rtl-trace-candidates";
import type { readTraceObservations } from "./rtl-trace-observations";
import type { Signal } from "./shared/protocol";
import { MAX_DRIVE_EVENTS, replayClockDrive } from "./wave-clock-drive-delay";
import { fixedDriveDelay, offsetTicks, type DelayedDrive } from "./wave-time";

type Observation = Awaited<ReturnType<typeof readTraceObservations>>["observations"][number];

export const MAX_DENSE_DRIVE_SIGNALS = 16;

// A watched pin may have several statement entries per waveform transition.
// Keep enough of its recording to validate the same slots as a live query.
export function delayedReplaySignals(trace: VideTrace, observations: readonly Observation[]) {
  const pins = new Set<number>();
  for (const assignment of trace.assignments) {
    if (!assignment.continuousDelayFs) continue;
    for (const id of assignment.targets) pins.add(id);
    for (const input of assignment.inputs) pins.add(input.signal);
  }
  if (!pins.size) return;
  const dense = observations
    .filter(point => pins.has(point.signal) && point.width === 1 && !point.historyTruncated)
    .sort((a, b) => b.history.length - a.history.length)
    .slice(0, MAX_DENSE_DRIVE_SIGNALS);
  return new Set(dense.map(point => point.signal));
}

// Replay needs both the input transition and a settled value before it.
// A clipped history may start with another update still in flight.
export function delayedDriveHistory(trace: VideTrace, bindings: ReadonlyMap<number, Signal>, scale: string) {
  if (!trace.assignments.some(assignment => assignment.continuousDelayFs)) return;
  const drivers = new Map<number, VideTrace["assignments"][number] | undefined>();
  for (const assignment of trace.assignments) {
    for (const id of assignment.targets) drivers.set(id, drivers.has(id) ? undefined : assignment);
  }
  const spans = new Map<number, bigint>();
  const signalIds = new Set<string>();
  function span(id: number): bigint {
    const cached = spans.get(id);
    if (cached !== undefined) return cached;
    const signal = bindings.get(id);
    const driver = drivers.get(id);
    if (signal?.width !== 1 || signal.bitOffset !== undefined || !driver || driver.targets.length !== 1 ||
        (driver.kind !== "continuous" && driver.kind !== "primitive" && driver.kind !== "port") ||
        driver.continuousDriveStrength || driver.targetRange || driver.hasUnresolvedOperands) return 0n;
    let delay = 0n;
    for (const offset of driver.continuousDelayFs ?? []) {
      const ticks = offsetTicks(offset, scale);
      if (ticks === undefined) return 0n;
      if (ticks > delay) delay = ticks;
    }
    // Stop at feedback. Parallel fan-in shares a single time window.
    spans.set(id, 0n);
    if (delay) signalIds.add(signal.id);
    let prior = delay;
    for (const input of driver.inputs) {
      const binding = bindings.get(input.signal);
      if (delay && binding?.width === 1 && binding.bitOffset === undefined) signalIds.add(binding.id);
      const upstream = span(input.signal);
      if (upstream > prior) prior = upstream;
    }
    spans.set(id, prior + delay);
    return prior + delay;
  }
  const minimumTicks = span(trace.root) + 2n;
  if (signalIds.size) return { minimumTicks, signalIds };
}

// An input can change again while a gate's output is pending. Replay the
// inertial delay before using the earlier input sample for a temporal edge.
export function delayedScalarCause(
  assignment: VideTrace["assignments"][number],
  output: Observation,
  change: { tick: string; value: string; prior?: string },
  observations: ReadonlyMap<number, Observation>,
  scale: string,
  historyStart: string,
  callbacks: RecordedValueCallbacks,
  operation?: AbortSignal,
): { signal: number; delay: DelayedDrive } | undefined {
  const delays = assignment.continuousDelayFs;
  if (!delays || !historyStart || !assignment.value || assignment.continuousDriveStrength || assignment.targetRange ||
      assignment.hasUnresolvedOperands || assignment.guards?.length || output.width !== 1 ||
      output.projected || output.historyTruncated || output.historyLimitedToTransition ||
      !change.prior || change.prior === change.value) return;
  const delay = fixedDriveDelay(delays, change.value);
  const ticks = delay && offsetTicks(delay.delayFs, scale);
  if (!delay || !ticks || BigInt(change.tick) - ticks <= BigInt(historyStart)) return;
  const evaluatedTick = String(BigInt(change.tick) - ticks);
  let signal: number | undefined;
  for (const id of new Set(assignment.inputs.map(input => input.signal))) {
    const point = observations.get(id);
    if (!point || point.status !== "observed" || point.width !== 1 || point.projected ||
        point.historyTruncated || point.historyLimitedToTransition || point.real ||
        id === output.signal || point.history.length > MAX_DRIVE_EVENTS) return;
    for (const event of point.history) {
      if (event.tick !== evaluatedTick) continue;
      if (signal !== undefined) return;
      signal = id;
    }
  }
  if (signal === undefined) return;
  const result = replayClockDrive(
    assignment, signal, observations, 1, undefined, scale, historyStart, change.tick,
    false, false, undefined, operation,
  );
  const lane = result?.after?.lanes[0];
  if (!result || result.before.bits !== change.prior || lane?.value !== change.value ||
      lane.effectiveTick !== change.tick || !("evaluatedTick" in lane) || lane.evaluatedTick !== evaluatedTick ||
      lane.collision || lane.seeded || result.observedPulse) return;
  const source = callbacks(signal, evaluatedTick);
  const target = callbacks(output.signal, change.tick);
  const ordered = source?.length === 1 && target?.length === 1 && source[0].ordinal < target[0].ordinal;
  return {
    signal,
    delay: {
      ...delay, evaluatedTick,
      ...(ordered && { callbacks: { sourceOrdinal: source[0].ordinal, targetOrdinal: target[0].ordinal } }),
    },
  };
}
