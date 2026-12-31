// SPDX-License-Identifier: MPL-2.0

import { hasVectorDriverEvidence, reconcileExecutionCallbacks, type ExecutionEvent } from "./rtl-execution";
import { LIVE_EXECUTION_BUFFER_LIMIT, type LiveTraceSession } from "./rtl-live-trace";
import { declaredSignalName, type VideTrace } from "./rtl-trace";
import { sliceTraceBits } from "./rtl-trace-values";
import type { LiveContext } from "./wave-analysis-context";
import type { ObservedContext } from "./wave-analysis-observations";
import { unknownTraceCandidates } from "./wave-trace-unknown";
import {
  isDriverOverride, needsXAnalysis, sampledXCauses, xEvidenceGaps, type XCausePage, type XEvidence,
} from "./wave-x-causes";

type Observation = LiveContext["liveObservations"][number];
type Change = { tick: string; ordinal: number; before: string; value: string };
type History = { seed: { tick: string; value: string }; changes: Change[] };
type Window = Pick<LiveContext["context"], "historyStart" | "tick">;
type SlotContext = LiveContext["context"] | ObservedContext["context"];
type SlotCallbacks = {
  events: ExecutionEvent[];
  coverage: {
    overrideEvents?: boolean;
    driverChangeSamples?: boolean;
    driverChangeMask?: string;
    noPriorOverrides?: boolean;
  };
};

// Only live snapshots and callbacks can establish live values. The archived
// waveform supplies declaration names and ranges for source navigation.
function candidates(trace: VideTrace, { context }: { context: SlotContext }, gap: string): XEvidence {
  const unique = new Map<string, XEvidence["causes"][number]>();
  for (const candidate of unknownTraceCandidates(trace, context.temporalTrace)) {
    if (!candidate.signal) continue;
    const { tick, value, changeOrder, kind } = candidate;
    const signal = [candidate.instance, candidate.signal].filter(Boolean).join(".");
    const key = JSON.stringify([signal, tick, changeOrder, value, kind]);
    unique.set(key, { signal, tick, value, changeOrder, candidateKind: kind, evidence: "temporalCandidate" });
  }
  return { causes: [...unique.values()], gaps: [gap] };
}

function capturedHistory(point: Observation, events: readonly ExecutionEvent[],
  { historyStart, tick }: Window): History | undefined {
  if (point.projected || point.real || point.status !== "observed" || point.historyTruncated) return;
  const result = reconcileExecutionCallbacks(point, events, historyStart, tick, historyStart, true);
  if (!result && (events.some(event => event.kind === "signal-value-changed") ||
      point.history.length > (point.initial ? 0 : 1))) return;
  const seed = point.initial ?? result?.history[0] ?? point.history[0];
  if (!seed?.value || seed.value.length !== point.width || BigInt(seed.tick) > BigInt(historyStart)) return;
  const changes: Change[] = [];
  let before = seed.value;
  for (const [time, slot] of result?.changes ?? []) {
    for (const { ordinal, value } of slot) {
      changes.push({ tick: time, ordinal, before, value });
      before = value;
    }
  }
  if (before !== point.value) return;
  return { seed: { tick: seed.tick, value: seed.value }, changes };
}

function fragmentHistory(history: History, range: readonly [number, number]): History | undefined {
  const width = history.seed.value.length;
  const fragment = (value: string) => sliceTraceBits(value, [width - 1, 0], ...range);
  const value = fragment(history.seed.value);
  if (!value || value.length !== Math.abs(range[0] - range[1]) + 1) return;
  const changes = history.changes.map(change => ({
    ...change, before: fragment(change.before), value: fragment(change.value),
  })).filter(change => change.before !== change.value);
  return { seed: { tick: history.seed.tick, value }, changes };
}

// Keep all declaration changes, including those on adjacent bits. A projected
// change order counts only transitions of the selected bit.
function samples(point: Observation, history: History | undefined, tick: string, cutoff: number): Observation {
  if (!history) return {
    ...point, value: undefined, status: "unavailable", history: [], initial: undefined,
    cursorSamples: { events: [], truncated: true },
  };
  const offset = point.projected ? Math.abs(point.bit - point.range[0]) : undefined;
  const project = ({ tick, value }: { tick: string; value: string }) =>
    ({ tick, value: offset === undefined ? value : value[offset] });
  const seed = project(history.seed);
  const end = BigInt(tick);
  const changes = history.changes.filter(change => change.ordinal <= cutoff && BigInt(change.tick) <= end).map(project);
  const measured = point.initial ? changes : [seed, ...changes];
  return {
    ...point, value: changes.at(-1)?.value ?? seed.value,
    initial: point.initial && seed, history: measured,
    cursorSamples: {
      initial: measured.findLast(sample => BigInt(sample.tick) < end) ?? (point.initial && seed),
      events: measured.filter(sample => sample.tick === tick), truncated: false,
    },
  };
}

function readCallbacks(session: LiveTraceSession, path: string, context: Window, verifyOverridePrefix = false) {
  const dot = path.lastIndexOf(".");
  const { events, coverage } = session.executionWindow(path.slice(0, dot), path.slice(dot + 1),
    context.historyStart, context.tick, LIVE_EXECUTION_BUFFER_LIMIT, [], verifyOverridePrefix);
  if (!coverage.valueChangeEvents || coverage.missingOrdinals || coverage.olderEventsDiscarded ||
      coverage.responseOmitted) return;
  return { coverage, events: events.filter(event => event.instance + "." + event.signal === path) };
}

// A reference dump may have a different sequence of changes in the same time slot.
export async function liveSlotChanges(session: LiveTraceSession, signal: string, tick: string, operation: AbortSignal) {
  const path = declaredSignalName(signal);
  const snapshot = session.committedSnapshot();
  if (!snapshot || !Object.hasOwn(snapshot.values, path)) return;
  const paths = new Map([[0, path]]);
  const archive = await session.traceWindow(paths, operation, tick);
  const window = session.observations(paths, undefined, undefined, undefined, tick, 0, undefined, archive);
  const recording = readCallbacks(session, path, window);
  const point = window.observations[0];
  const history = recording && capturedHistory(point, recording.events, window);
  if (!history) return;
  const changes = history.changes.filter(change => change.tick === tick)
    .map(({ value }, index) => ({ value, order: index + 1 }));
  return { ordered: true, truncated: false, stable: point.value, changes };
}

// Reconcile the watched signals once. A range can contain multiple transitions
// at one tick, and the tick preceding a carried X need not have a snapshot.
function liveXWindow(trace: VideTrace, evidence: LiveContext, session: LiveTraceSession,
  operation: AbortSignal): ReturnType<typeof slotXWindow> {
  const { context, liveRoot, liveObservations, livePaths, liveBindings, buildVerification } = evidence;
  if (!buildVerification?.executionReplayEligible)
    return { gap: "The live build identity could not be verified." };
  return slotXWindow(trace, context, liveRoot, liveObservations, liveBindings, operation, id => {
    const path = id === trace.root ? liveRoot.path : livePaths.get(id);
    return path ? readCallbacks(session, path, context, id === trace.root && !!context.focusedHistory) : undefined;
  });
}

function slotXWindow(
  trace: VideTrace, context: SlotContext, liveRoot: LiveContext["liveRoot"],
  liveObservations: Observation[], liveBindings: LiveContext["liveBindings"],
  operation: AbortSignal, read: (id: number) => SlotCallbacks | undefined,
) {
  const root = liveObservations.find(row => row.signal === trace.root);
  const recording = read(trace.root);
  if (!root || !recording || root.historyTruncated)
    return { gap: "VPI value-change callbacks do not cover the selected history." };
  const { coverage, events } = recording;
  if (!coverage.overrideEvents)
    return { gap: "Force and release callbacks were not enabled for this VPI capture." };
  const whole = liveRoot.observation;
  const range = whole?.range ?? [(whole?.width ?? root.width) - 1, 0];
  if (!whole || Math.abs(range[0] - range[1]) + 1 !== whole.width ||
      root.projected && (!root.range || root.bit === undefined))
    return { gap: "The watched declaration range is unavailable." };
  const declaration = capturedHistory(whole, events, context);
  const history = declaration && (root.projected || root.width === whole.width ? declaration :
    root.range && fragmentHistory(declaration, root.range));
  if (!history || !root.projected && history.seed.value.length !== root.width)
    return { gap: "No aligned callback history for this X." };
  const index = root.projected ? Math.abs(root.bit - range[0]) : undefined;
  const slots = new Map<string, Change[]>();
  for (const change of history.changes) {
    if (index !== undefined && change.before[index] === change.value[index]) continue;
    const slot = slots.get(change.tick) ?? [];
    slot.push(change);
    slots.set(change.tick, slot);
  }
  const inputs = liveObservations.map(point => {
    operation.throwIfAborted();
    if (point.signal === trace.root) return { point, history };
    const input = read(point.signal);
    return {
      point,
      history: input?.coverage.overrideEvents && capturedHistory(point, input.events, context),
      override: input?.events.find(isDriverOverride),
    };
  });
  const sampleAt = (time: string, through: number) => inputs.map(({ point, history, override }) => {
    const binding = liveBindings.get(point.signal);
    const overridden = override && override.ordinal <= through && BigInt(override.tick) <= BigInt(time);
    const observation = samples(point, overridden ? undefined : history, time, through);
    if (binding && binding.width === point.width) observation.recordedSignal = binding;
    return observation;
  });
  const driverChangeMask = coverage.driverChangeSamples ? coverage.driverChangeMask : "0".repeat(whole.width);
  return {
    history, events, driverChangeMask,
    at(tick: string, changeOrder?: number) {
      operation.throwIfAborted();
      const cursor = changeOrder === undefined ? undefined : slots.get(tick)?.[changeOrder - 1];
      if (changeOrder !== undefined && !cursor) return;
      const selectedTransition = cursor && changeOrder !== undefined ? {
        signal: trace.root, tick, orderAtTick: changeOrder, value: index === undefined ? cursor.value : cursor.value[index],
      } : undefined;
      const observations = sampleAt(tick, cursor ? cursor.ordinal : Infinity);
      const wholeRoot = samples(whole, declaration, tick, Infinity);
      const fragment = {
        recordedPath: liveRoot.path,
        fragment: declaration === history ? wholeRoot : samples(root, history, tick, Infinity),
      };
      const packed = liveRoot.packed;
      const end = BigInt(tick);
      const through = tick === context.tick ? events : events.filter(event => BigInt(event.tick) <= end);
      const aligned = {
        ...context, tick, historyEnd: tick, selectedTransition,
        temporalTrace: tick === context.tick && changeOrder === context.selectedTransition?.orderAtTick
          ? context.temporalTrace : undefined,
        observations: observations.map(point => point.signal === trace.root && cursor
          ? samples(root, history, tick, Infinity) : point),
        recordedPackedRoot: packed ? { ...packed, ...fragment } : undefined,
        recordedVectorRoot: !packed && through.some(hasVectorDriverEvidence) ? fragment : undefined,
      };
      const captured = {
        events: through, wholeRoot, driverChangeMask, noPriorOverrides: coverage.noPriorOverrides,
        samples: { observations, partialPackedSamples: undefined },
        atChange(time: string, order: number) {
          const change = slots.get(time)?.[order - 1];
          if (change && BigInt(time) <= end)
            return { observations: sampleAt(time, change.ordinal), partialPackedSamples: undefined };
        },
      };
      return { ...trace, context: aligned, captured };
    },
  };
}

export async function liveXCauses(trace: VideTrace, evidence: LiveContext, session: LiveTraceSession,
  operation: AbortSignal, declarationView = false, sampling?: XCausePage["sampling"]): Promise<XEvidence | undefined> {
  const { context, replayMatch, liveObservations } = evidence;
  if (!liveObservations.some(row => row.signal === trace.root) || !needsXAnalysis({ ...trace, context })) return;
  const mismatches = xEvidenceGaps(context, replayMatch);
  if (mismatches.length) return { causes: [], gaps: mismatches };
  const window = liveXWindow(trace, evidence, session, operation);
  return explainSlotX(trace, context, window, operation, declarationView, sampling);
}

function recordedXWindow(trace: VideTrace, context: ObservedContext["context"],
  recordedWatches: NonNullable<ObservedContext["recordedWatches"]>, operation: AbortSignal) {
  return slotXWindow(trace, context, recordedWatches.root, context.observations,
    recordedWatches.bindings, operation, id => {
      const recording = recordedWatches.recordings.get(id);
      const coverage = recording?.observationCoverage;
      if (recording?.waveformMatch !== "verified" || coverage?.status !== "complete") return;
      return {
        events: recording.events,
        coverage: {
          ...coverage,
          overrideEvents: coverage.overrideEvents ?? !!coverage.driverChangeMask,
          driverChangeSamples: !!coverage.driverChangeMask,
        },
      };
    });
}

export async function recordedXCauses(trace: VideTrace, evidence: ObservedContext, operation: AbortSignal,
  declarationView = false, sampling?: XCausePage["sampling"]): Promise<XEvidence | undefined> {
  const { context, recordedWatches } = evidence;
  if (!recordedWatches || !needsXAnalysis({ ...trace, context })) return;
  const mismatches = xEvidenceGaps(context);
  if (mismatches.length) return { causes: [], gaps: mismatches };
  const window = recordedXWindow(trace, context, recordedWatches, operation);
  return explainSlotX(trace, context, window, operation, declarationView, sampling);
}

function explainSlotX(trace: VideTrace, context: SlotContext, window: ReturnType<typeof liveXWindow>,
  operation: AbortSignal, declarationView: boolean, sampling?: XCausePage["sampling"]) {
  if (window.gap !== undefined) return candidates(trace, { context }, window.gap);
  const selected = context.selectedTransition;
  const point = window.at(context.tick, selected?.orderAtTick);
  if (!point || selected && point.context.selectedTransition?.value !== selected.value)
    return candidates(trace, { context }, "The selected change does not align with VPI value callbacks.");
  return sampledXCauses(trace, point.context, point.captured, operation, declarationView, sampling);
}

export function liveContentionWindow(trace: VideTrace, evidence: LiveContext, session: LiveTraceSession,
  operation: AbortSignal) {
  const { context, replayMatch } = evidence;
  const mismatches = xEvidenceGaps(context, replayMatch);
  if (mismatches.length) throw Error(mismatches.join(" "));
  const window = liveXWindow(trace, evidence, session, operation);
  return contentionWindow(trace, context, window, evidence.liveBindings, evidence.liveRoot.packed, operation, session.id);
}

export function recordedContentionWindow(trace: VideTrace, evidence: ObservedContext, operation: AbortSignal) {
  const { context, recordedWatches } = evidence;
  if (!recordedWatches) throw Error("Missing recorded VPI samples.");
  const mismatches = xEvidenceGaps(context);
  if (mismatches.length) throw Error(mismatches.join(" "));
  const window = recordedXWindow(trace, context, recordedWatches, operation);
  return contentionWindow(trace, context, window, recordedWatches.bindings, recordedWatches.root.packed, operation);
}

function contentionWindow(trace: VideTrace, context: SlotContext, window: ReturnType<typeof slotXWindow>,
  bindings: LiveContext["liveBindings"], packed: LiveContext["liveRoot"]["packed"],
  operation: AbortSignal, liveSessionId?: string) {
  if (window.gap !== undefined) throw Error(window.gap);
  // The simulator watches a packed declaration as one word. A reference
  // FSDB can bind the selected bit to a separately dumped row of that word.
  // Use row-local offsets only for scanning. Attribution needs the full word
  // to distinguish force/release callbacks on different rows.
  const binding = bindings.get(trace.root);
  let history = window.history;
  if (packed && binding?.packedRange && history.seed.value.length !== (binding.sourceWidth ?? binding.width)) {
    const row = fragmentHistory(history, binding.packedRange);
    if (!row) throw Error("The live declaration does not contain the selected row.");
    history = row;
  }
  const { seed, changes } = history;
  return {
    ...window, history, packed, liveSessionId, start: context.historyStart, end: context.tick,
    async *read(start: bigint, end: bigint): AsyncGenerator<[bigint, string]> {
      // Include the value immediately before the slot, just as waveform
      // window queries do. Keep every declaration change in callback order.
      let low = 0;
      let high = changes.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (BigInt(changes[mid].tick) < start) low = mid + 1;
        else high = mid;
      }
      const previous = changes[low - 1] ?? seed;
      yield [BigInt(previous.tick), previous.value];
      for (let i = low; i < changes.length && BigInt(changes[i].tick) <= end; i++) {
        operation.throwIfAborted();
        yield [BigInt(changes[i].tick), changes[i].value];
      }
    },
  };
}
