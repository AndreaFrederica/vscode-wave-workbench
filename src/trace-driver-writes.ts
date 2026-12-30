// SPDX-License-Identifier: MPL-2.0

import type { VideTrace } from "./rtl-trace";
import type { readTraceObservations } from "./rtl-trace-observations";
import {
  matchNativeStatementWrites,
  nativeStatementLayout,
  resolveStatementTargets,
  type ExecutionEvent,
} from "./rtl-execution";

type InputWrite = {
  assignment: number;
  entryOrdinal: number;
  valueChangeOrdinal: number;
  range: [number, number];
};
export type DriverInputWrites = Record<number, Record<string, InputWrite>>;
type Capture = { events: readonly ExecutionEvent[]; statementScope?: boolean };

// A driver can change without a new transition on the resolved net. Collect
// source evidence for those inputs independently of the net's temporal nodes.
export function matchDriverInputWrites(
  trace: VideTrace,
  observations: Awaited<ReturnType<typeof readTraceObservations>>["observations"],
  capture: (id: number) => Capture | undefined,
  sourceDirectory: string,
  dirtySources: ReadonlySet<string>,
): DriverInputWrites | undefined {
  const root = capture(trace.root);
  if (!root?.events.some(event => event.continuousDrivers || event.continuousDriverBits)) return;
  const inputs = new Set(trace.assignments.flatMap(site =>
    site.targets.includes(trace.root) && (site.kind === "continuous" || site.kind === "primitive")
      ? site.inputs.map(input => input.signal) : []));
  const result: DriverInputWrites = {};
  for (const point of observations) {
    if (!inputs.has(point.signal) || point.status !== "observed" || !point.history.length ||
        point.historyLimitedToTransition || point.historyTruncated) continue;
    const stream = capture(point.signal);
    const layout = nativeStatementLayout(point);
    if (!layout || !stream?.statementScope ||
        !stream.events.some(event => event.kind === "assignment-entered") ||
        stream.events.some(event => event.kind === "signal-forced" || event.kind === "signal-released")) continue;
    // Keep this source association local to the driver input. In particular,
    // an observed entry is not a recorded commit on the resolved net.
    const events = stream.events.map(event => ({ ...event }));
    resolveStatementTargets(trace, events, point.signal, layout, sourceDirectory, dirtySources);
    const { matches, changes } = matchNativeStatementWrites(events, point);
    for (const [tick, { callbacks }] of changes) {
      if (callbacks.length !== 1) continue;
      const valueChangeOrdinal = callbacks[0].ordinal;
      const match = matches.get(valueChangeOrdinal);
      if (!match) continue;
      const { assignment, entryOrdinal, range } = match;
      (result[point.signal] ??= {})[tick] = { assignment, entryOrdinal, valueChangeOrdinal, range };
    }
  }
  if (Object.keys(result).length) return result;
}
