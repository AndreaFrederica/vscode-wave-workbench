// SPDX-License-Identifier: MPL-2.0

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { declaredSignalName, traceSignalPath, traceSignalScope, type AssignmentValue, type VideTrace } from "./rtl-trace";
import { gateDriversByBit, packedDependencies } from "./rtl-trace-bits";
import { evaluateTraceValue, isTraceArithmetic, partSelectWindow, resolvePackedPartSelection,
  resolvePackedSelection, sliceTraceBits, traceInteger } from "./rtl-trace-values";
import type { AnalysisView } from "./wave-analysis-types";
import type { ObservedContext } from "./wave-analysis-observations";
import type { LiveContext } from "./wave-analysis-context";
import { firstUnknown, packedUnknownOnsets, unknownOnsets, unknownOnsetsFromEvents,
  unknownTraceCandidates, type UnknownOnsetPosition } from "./wave-trace-unknown";
import type { liveContentionWindow } from "./wave-live-x";
import { findExactSignal, findSignal } from "./signal-lookup";
import { tracePackedSelection, tracePartSelection } from "./rtl-trace-observations";
import { label } from "./shared/signals";
import { parseWaveTick } from "./shared/wave-tick";
import { digitalValue, readSignalEvents } from "./wave-compare";
import { coordinateEndpoint, packedCoordinatesAtOffset, packedCoordinateRange } from "./wave-compare-project";
import { recordedSwitchStrengths, binarySwitchPathConflicts, type ExecutionEvent, type RecordedContinuousDriver, type RecordedDefiniteContention, type RecordedSwitchHop,
  type readExecutionEvidence } from "./rtl-execution";
import { codeOnly } from "./rtl-selection";
import { compareDriverSamples, linkDriverInputs, type DriverDelta, type DriverInput, type SwitchInput } from "./trace-driver-changes";
import { firstSampleAtOrAfter } from "./rtl-trace-candidates";

type Trace = VideTrace & {
  context?: ObservedContext["context"] | LiveContext["context"];
  execution?: ObservedContext["execution"];
};
type Assignment = VideTrace["assignments"][number];
type WaveformObservation = NonNullable<Trace["context"]>["observations"][number];
type CursorObservation = Pick<WaveformObservation, "signal" | "value" | "recordedSignal" | "cursorSamples"> &
  Partial<Pick<WaveformObservation, "waveformSignal">>;
type PackedRange = readonly [number, number];
type ReportSelection = PackedRange | "declaration";
const driveStrength = { highz: 0, weak: 1, pull: 2, strong: 3, supply: 4 };

function continuousDriveStrength(prefix: string): readonly [number, number] | undefined {
  const code = codeOnly(prefix);
  if (/\bassign\s*$/.test(code)) return [driveStrength.strong, driveStrength.strong];
  const pair = /\bassign\s*\(\s*(highz|weak|pull|strong|supply)([01])\s*,\s*(highz|weak|pull|strong|supply)([01])\s*\)\s*$/.exec(code);
  if (!pair || pair[2] === pair[4]) return;
  const first = driveStrength[pair[1] as keyof typeof driveStrength];
  const second = driveStrength[pair[3] as keyof typeof driveStrength];
  return pair[2] === "0" ? [first, second] : [second, first];
}

function plainScalarNet(prefix: string) {
  return /(?:(?:^|;)\s*|(?:^|[(,])\s*(?:input|output|inout)\s+)(?:wire|tri)\s+(?:[A-Za-z_$][\w$]*\s*,\s*)*$/.test(codeOnly(prefix));
}

const causeLabels = {
  noDriver: "X from FSDB (net without driver)",
  uninitializedInteger: "X from uninitialized integer",
  uninitializedStorage: "X from uninitialized storage element",
  initialBlock: "X from initial block",
  busContention: "X from bus contention",
  indeterminateSwitch: "X from indeterminate switch control",
  mixedContention: "Bus contention with indeterminate switch drive",
  uninitializedMemory: "X from uninitialized array (memory) element",
  constantX: "X from constant X",
  forcedX: "X from force",
};
type CauseReason = keyof typeof causeLabels;
export function xCauseReasonLabel(reason: CauseReason | undefined) {
  return reason && causeLabels[reason];
}
type Cause = {
  signal: string;
  waveformCoordinate?: string;
  waveformSelection?: string;
  tick: string;
  value: string;
  changeOrder?: number;
  // Older force records use declaration order, while bit contention uses
  // projected order. Preserve changeOrder and expose both coordinates.
  rootChangeOrder?: number;
  waveformChangeOrder?: number;
  afterChangeOrder?: number;
  driverSampleOrder?: number;
  callbackOrdinal?: number;
  candidateKind?: ReturnType<typeof unknownTraceCandidates>[number]["kind"];
  forceEntry?: { file: string; line: number; ordinal: number };
  releaseEntry?: { file: string; line: number; ordinal: number };
  precedingForce?: { file: string; line: number; ordinal: number; tick: string };
  outputBits?: number[];
  evidence: "settledExpression" | "temporalCandidate" | "declarationRange";
  reason?: CauseReason;
  possibleAssignment?: { uri: string; line: number };
  recordedOverride?: { kind: "force" | "release"; tick: string; ordinal: number };
  continuousDrivers?: RecordedContinuousDriver[];
  driverDelta?: DriverDelta;
  driverInputs?: DriverInput[];
  switchInputs?: SwitchInput[];
  switchRoutes?: RecordedSwitchHop[];
  binaryBlockedDrivers?: number[];
  binaryBlockedDriverPairs?: [number, number][];
  definiteContention?: RecordedDefiniteContention;
  sameValueAssignment?: { tick: string; ordinal: number; file: string; line: number };
  sameValueForce?: { tick: string; ordinal: number; file: string; line: number };
  declaration?: { signal: string; tick: string; value?: string };
};
type LocatedCause = Cause & {
  reportRanges?: PackedRange[];
};

type CauseRow = Cause & { members?: Cause[] };

export function xCauseOrderLabel(cause: Cause) {
  const order = cause.waveformChangeOrder ?? cause.changeOrder;
  if (order === undefined) return;
  return cause.rootChangeOrder !== undefined && cause.rootChangeOrder !== order
    ? `bit change #${order} · vector change #${cause.rootChangeOrder}`
    : `change #${order}`;
}

type XOrigin = { reason: CauseReason; possibleAssignment?: Cause["possibleAssignment"] };

function assignmentSite({ location }: VideTrace["assignments"][number]) {
  return { uri: location.uri, line: location.range.start.line + 1 };
}

function recordedForceSite(entry: ExecutionEvent | undefined) {
  if (entry?.kind !== "force-entered" || !entry.statementSite || entry.statementSite.ambiguous) return;
  return { ordinal: entry.ordinal, file: entry.statementSite.file, line: entry.statementSite.line };
}

function alignedReportExpression(expression: AssignmentValue, condition: (expression: AssignmentValue) => string | undefined): boolean {
  switch (expression.op) {
    case "signal":
    case "literal":
    case "unsignedBit":
    case "fillBit":
    case "fillUnknown":
      return true;
    case "unary":
      return expression.args[0] === "bitNot" && alignedReportExpression(expression.args[1], condition);
    case "binary": {
      const [operator, left, right] = expression.args;
      return ["bitAnd", "bitOr", "bitXor"].includes(operator) &&
        alignedReportExpression(left, condition) && alignedReportExpression(right, condition);
    }
    case "conditional": {
      const [selector, yes, no] = expression.args;
      const bits = condition(selector);
      return bits !== undefined && (bits.includes("1")
        ? alignedReportExpression(yes, condition)
        : /^0+$/.test(bits) && alignedReportExpression(no, condition));
    }
    default:
      return false;
  }
}

export type XCausePage = {
  signal: string;
  tick: string;
  liveSessionId?: string;
  observationSource?: "recording";
  heldSample?: LiveContext["context"]["heldSample"];
  changeOrder?: number;
  sampling?: "transition" | "endOfTick";
  causes: CauseRow[];
  driverChanges?: Cause[];
  continuationCursor?: string;
  gaps: string[];
};

function overrideRange(selection: ExecutionEvent["statementSelection"], declaration: PackedRange): PackedRange | undefined {
  if (!selection) return;
  if ("wholeWidth" in selection)
    return selection.wholeWidth === Math.abs(declaration[0] - declaration[1]) + 1 ? declaration : undefined;
  if ("range" in selection) return selection.range;
  if (!("indexBits" in selection) || !selection.direction) return;
  const window = partSelectWindow(declaration, { bits: selection.indexBits, signed: selection.signed }, {
    width: selection.width, ascendingIndices: selection.direction === "+:",
  });
  if (!window || window.empty || window.before || window.after) return;
  const step = declaration[0] <= declaration[1] ? 1 : -1;
  return [declaration[0] + step * window.start, declaration[0] + step * (window.end - 1)];
}

function overrideStatement(callback: ExecutionEvent, byOrdinal: ReadonlyMap<number, ExecutionEvent>) {
  if (!isDriverOverride(callback)) return;
  let entry = byOrdinal.get(callback.ordinal - 1);
  if (entry?.kind === "signal-value-changed") {
    if (entry.tick !== callback.tick || entry.value !== callback.value) return;
    entry = byOrdinal.get(callback.ordinal - 2);
  }
  const kind = callback.kind === "signal-forced" ? "force-entered" : "release-entered";
  if (entry?.kind === kind && entry.tick === callback.tick &&
      entry.instance === callback.instance && entry.signal === callback.signal) return entry;
}

function vectorOverrideRange(entry: ExecutionEvent | undefined, range: PackedRange) {
  const selection = entry?.statementSelection;
  if (!selection || selection.packedPrefix?.length) return;
  const target = overrideRange(selection, range);
  if (!target || target.some(bit => bit < Math.min(...range) || bit > Math.max(...range))) return;
  return target;
}

function containsBit(range: PackedRange, bit: number) {
  return bit >= Math.min(...range) && bit <= Math.max(...range);
}

type ReleaseEvidence = Required<Pick<Cause, "recordedOverride" | "releaseEntry">> & Pick<Cause, "precedingForce">;

// A release callback is synchronous, but the driver monitor runs at the
// end of the slot. Other signals and sibling bits can change in between.
// Match only the first settled sample for each released, uninterrupted X.
function driverRecording(events: readonly ExecutionEvent[], range: PackedRange | undefined) {
  const byOrdinal = new Map(events.map(event => [event.ordinal, event]));
  const samples = new Map<number, Map<number, ReleaseEvidence>>();
  const resumed = new Map<number, Map<number, ExecutionEvent>>();
  const recording = { events, byOrdinal, samples, resumed };
  if (!events.some(event => event.kind === "signal-released")) return recording;
  const forced = new Map<number, NonNullable<Cause["precedingForce"]>>();
  const pending = new Map<number, ReleaseEvidence>();
  let tick: string | undefined;
  for (const event of events) {
    if (tick !== event.tick) {
      pending.clear();
      tick = event.tick;
    }
    if (isDriverOverride(event)) {
      const entry = overrideStatement(event, byOrdinal);
      const declaration = event.value?.length === 1 ? [0, 0] as const : range;
      const selection = declaration && vectorOverrideRange(entry, declaration);
      if (!declaration || !selection || !event.value) {
        forced.clear();
        pending.clear();
        continue;
      }
      const first = Math.abs(selection[0] - declaration[0]);
      const last = Math.abs(selection[1] - declaration[0]);
      for (let offset = Math.min(first, last); offset <= Math.max(first, last); offset++) {
        const precedingForce = forced.get(offset);
        forced.delete(offset);
        pending.delete(offset);
        if (event.value[offset] !== "x" || !entry?.statementSite || entry.statementSite.ambiguous) continue;
        const site = { file: entry.statementSite.file, line: entry.statementSite.line, ordinal: entry.ordinal };
        if (event.kind === "signal-forced") {
          forced.set(offset, { ...site, tick: event.tick });
          continue;
        }
        if (entry.targetValueAtEntry?.[offset] !== "x") continue;
        pending.set(offset, {
          recordedOverride: { kind: "release", tick: event.tick, ordinal: event.ordinal },
          releaseEntry: site, precedingForce,
        });
      }
    } else if (event.kind === "signal-value-changed") {
      for (const offset of forced.keys()) if (event.value?.[offset] !== "x") forced.delete(offset);
      for (const offset of pending.keys()) if (event.value?.[offset] !== "x") pending.delete(offset);
    } else if (pending.size && event.kind === "contention-sampled") {
      const matched = new Map<number, ReleaseEvidence>();
      for (const { offset } of driverRows(event)) {
        const release = pending.get(offset);
        pending.delete(offset);
        if (!release || event.value?.[offset] !== "x") continue;
        matched.set(offset, release);
        const ordinal = release.recordedOverride.ordinal;
        const lanes = resumed.get(ordinal) ?? new Map<number, ExecutionEvent>();
        lanes.set(offset, event);
        resumed.set(ordinal, lanes);
      }
      if (matched.size) samples.set(event.ordinal, matched);
    }
  }
  return recording;
}

function recordedBitCause(
  context: NonNullable<Trace["context"]>,
  root: NonNullable<Trace["context"]>["observations"][number],
  selectedBit: number,
  recording: ReturnType<typeof driverRecording>,
  coverageStart: string,
  ordered: boolean,
): LocatedCause | undefined {
  const packed = context.recordedPackedRoot;
  const vector = context.recordedVectorRoot;
  const fragment = packed?.fragment ?? vector?.fragment ??
    context.observations.find(point => point.signal === root.signal);
  const width = packed?.width ?? vector?.fragment.width ?? 1;
  const bit = packed || vector ? selectedBit : 0;
  const recordedPath = packed?.recordedPath ?? vector?.recordedPath ?? root.waveformSignal;
  if (!fragment || !recordedPath ||
      fragment.historyTruncated || fragment.cursorSamples.truncated ||
      BigInt(context.historyEnd) < BigInt(context.tick)) return;
  const range = fragment.range ?? [0, 0] as const;
  if (!Number.isSafeInteger(bit) || bit < Math.min(...range) || bit > Math.max(...range)) return;
  const fragmentValue = (value: string | undefined) =>
    value?.length === width ? packed ? sliceTraceBits(value, [width - 1, 0], ...range) : value : undefined;
  const bitValue = (value: string | undefined) =>
    value && sliceTraceBits(value, range, bit, bit);
  const initial = fragment.initial ?? fragment.history[0];
  if (!initial?.value || BigInt(initial.tick) < BigInt(coverageStart)) return;
  const changes = fragment.initial ? fragment.history : fragment.history.slice(1);
  const { events: recorded, byOrdinal, resumed } = recording;
  const transitions: { event: ExecutionEvent; before: string; value: string }[] = [];
  let previous = initial.value;
  // VPI reports changes to the entire declaration, including changes in other FSDB fragments.
  // Only a sample before the window already includes all changes of its tick.
  for (const event of recorded) {
    if (event.kind !== "signal-value-changed" || BigInt(event.tick) < BigInt(initial.tick) ||
        fragment.initial && event.tick === initial.tick) continue;
    const value = fragmentValue(event.value);
    if (value === undefined) return;
    if (value === previous) continue;
    const observed = changes[transitions.length];
    if (observed?.tick !== event.tick || observed.value !== value) return;
    transitions.push({ event, before: previous, value });
    previous = value;
  }
  if (transitions.length !== changes.length) return;
  const bitChanges = transitions.filter(({ before, value }) => bitValue(before) !== bitValue(value));
  const selectedOrder = context.selectedTransition?.orderAtTick;
  const selectionChanges = root.projected ? bitChanges : transitions;
  const cursor = selectedOrder === undefined ? undefined :
    selectionChanges.filter(({ event }) => event.tick === context.tick)[selectedOrder - 1];
  if (selectedOrder !== undefined &&
      (!cursor || (root.projected ? bitValue(cursor.value) : cursor.value) !== context.selectedTransition?.value))
    return;
  const selected = cursor ? bitChanges.findLast(({ event }) => event.ordinal <= cursor.event.ordinal) :
    bitChanges.at(-1);
  if (!selected || bitValue(selected.value) !== "x" ||
      !/^[01z]$/.test(bitValue(selected.before) ?? "")) return;
  const { event: change } = selected;
  // Resolved nets and variables can report cbForce on opposite sides of cbValueChange.
  const priorEvent = byOrdinal.get(change.ordinal - 1);
  const force = priorEvent?.kind === "signal-forced" && priorEvent.tick === change.tick &&
      priorEvent.value === change.value ? priorEvent : byOrdinal.get(change.ordinal + 1);
  const start = force && overrideStatement(force, byOrdinal);
  const changeOrder = bitChanges.filter(({ event }) =>
    event.tick === change.tick && event.ordinal <= change.ordinal).length;
  const rootChangeOrder = vector && !root.projected
    ? transitions.filter(({ event }) => event.tick === change.tick && event.ordinal <= change.ordinal).length
    : undefined;
  const orders = rootChangeOrder === undefined ? {} : { rootChangeOrder, waveformChangeOrder: changeOrder };
  const bitPath = `${declaredSignalName(recordedPath)}[${bit}]`;
  if (vector) {
    const overridesBit = (event: ExecutionEvent) => {
      if (!isDriverOverride(event)) return false;
      const selection = vectorOverrideRange(overrideStatement(event, byOrdinal), range);
      return !selection || containsBit(selection, bit);
    };
    const offset = Math.abs(bit - range[0]);
    let sample = change.continuousDriverBits?.find(sample => sample.offset === offset);
    let callbackOrdinal = change.ordinal;
    let sampleTick = change.tick;
    let updatedSample = false;
    if (sample && ordered && !cursor) {
      const later = recorded.filter(event => event.ordinal > change.ordinal);
      if (!later.some(overridesBit)) {
        let signature = driverSignature(sample.drivers, sample.switchRoutes, sample.definiteContention);
        for (const event of later) {
          if (event.kind !== "signal-value-changed" ||
              bitValue(fragmentValue(event.value)) !== "x") continue;
          const next = event.continuousDriverBits?.find(row =>
            row.offset === offset && row.switchRoutes?.some(hop => hop.control !== undefined));
          if (!next || !switchRouteEndsAt(next.switchRoutes, bitPath) ||
              next.definiteContention && !switchRouteEndsAt(next.definiteContention.switchRoutes, bitPath)) continue;
          const key = driverSignature(next.drivers, next.switchRoutes, next.definiteContention);
          if (key === signature) continue;
          signature = key;
          sample = next;
          callbackOrdinal = event.ordinal;
          sampleTick = event.tick;
          updatedSample = true;
        }
      }
    }
    const drivers = sample?.drivers;
    const indeterminate = sample?.switchRoutes?.some(hop => hop.control !== undefined);
    const prior = recorded.findLast(event => event.ordinal < change.ordinal && overridesBit(event));
    if (drivers && (indeterminate ? switchRouteEndsAt(sample.switchRoutes, bitPath) : recordedBusContention(drivers)) &&
        (!sample.definiteContention || switchRouteEndsAt(sample.definiteContention.switchRoutes, bitPath)) &&
        (!force || !overridesBit(force)) &&
        prior?.kind !== "signal-forced" && (prior || context.historyStart === coverageStart)) {
      const signal = root.projected && root.waveformSignal
        ? root.waveformSignal : `${declaredSignalName(root.waveformSignal ?? recordedPath)}[${bit}]`;
      return {
        signal,
        tick: sampleTick, value: "x", callbackOrdinal, ...(!updatedSample && { changeOrder, ...orders }),
        reason: recordedContentionReason(drivers, sample.switchRoutes, sample.definiteContention),
        evidence: "settledExpression", continuousDrivers: drivers,
        switchRoutes: sample.switchRoutes,
        ...binarySwitchEvidence(drivers, sample.switchRoutes),
        ...(sample.definiteContention && { definiteContention: sample.definiteContention }),
      };
    }
  }
  const target = (entry: ExecutionEvent) => {
    const selection = entry.statementSelection;
    if (!selection) return;
    if (vector) return vectorOverrideRange(entry, range);
    if ("wholeWidth" in selection)
      return selection.wholeWidth === width ? [width - 1, 0] as const : undefined;
    if (!packed || selection.packedPrefix?.length !== packed.dimensions.length - 1) return;
    const indices = overrideRange(selection, packed.dimensions.at(-1)!);
    if (!indices) return;
    const prefix = selection.packedPrefix.map(index => Number(traceInteger(index.indexBits, index.signed)));
    const left = packedCoordinateRange(packed.dimensions, [...prefix, indices[0]]);
    const right = packedCoordinateRange(packed.dimensions, [...prefix, indices[1]]);
    if (left && right && left[0] >= right[1]) return [left[0], right[1]] as const;
  };
  const selectsX = (entry: ExecutionEvent) => {
    const selection = target(entry);
    if (!selection || !containsBit(selection, bit)) return false;
    // For an unbased 'x VCS can expose a one-bit RHS. The force callback
    // and the recorded net value must still confirm X on the selected bit.
    return entry.rhsSample === "x" || entry.rhsSample?.length === Math.abs(selection[0] - selection[1]) + 1 &&
      sliceTraceBits(entry.rhsSample, selection, bit, bit) === "x";
  };
  if (start?.kind !== "force-entered" || force?.kind !== "signal-forced" ||
      start.tick !== change.tick || force.tick !== change.tick || force.value !== change.value ||
      fragmentValue(start.targetValueAtEntry) !== selected.before || !selectsX(start)) return;
  const next = cursor && transitions.find(({ event }) => event.ordinal > cursor.event.ordinal);
  let sameValueForce: Cause["sameValueForce"];
  let recordedOverride: Cause["recordedOverride"] = { kind: "force", tick: force.tick, ordinal: force.ordinal };
  for (const callback of recorded) {
    if (callback.ordinal <= force.ordinal) continue;
    if (next && callback.ordinal >= next.event.ordinal) break;
    const entry = overrideStatement(callback, byOrdinal);
    if (callback.kind === "signal-released") {
      const released = entry?.kind === "release-entered" && entry.tick === callback.tick && target(entry);
      if (!released) return;
      if (!containsBit(released, bit)) continue;
      if (packed) return;
      const offset = Math.abs(range[0] - bit);
      const sample = resumed.get(callback.ordinal)?.get(offset);
      if (!sample || next && sample.ordinal >= next.event.ordinal ||
          !recordedDriverX(sample, offset, vector ? bitPath : recordedPath)) return;
      recordedOverride = { kind: "release", tick: callback.tick, ordinal: callback.ordinal };
    }
    if (callback.kind === "signal-forced" && entry?.kind === "force-entered" &&
        entry.tick === callback.tick && callback.value === entry.targetValueAtEntry &&
        bitValue(fragmentValue(callback.value)) === "x" && entry.statementSite && selectsX(entry)) {
      sameValueForce = { tick: entry.tick, ordinal: entry.ordinal,
        file: entry.statementSite.file, line: entry.statementSite.line };
    }
  }
  const signal = packed
    ? packed.name + packedCoordinatesAtOffset(packed.dimensions, bit).map(index => "[" + index + "]").join("")
    : vector ? bitPath : recordedPath;
  return {
    signal,
    tick: change.tick, value: "x", changeOrder: rootChangeOrder ?? changeOrder, ...orders, callbackOrdinal: change.ordinal,
    forceEntry: recordedForceSite(start),
    reason: "forcedX", evidence: "settledExpression",
    recordedOverride, sameValueForce,
  };
}

function switchRouteEndsAt(routes: readonly RecordedSwitchHop[] | undefined, signal: string) {
  return !!routes?.some(hop => hop.to === signal) && !routes.some(hop => hop.from === signal);
}

export function isDriverOverride(event: ExecutionEvent) {
  return event.kind === "signal-forced" || event.kind === "signal-released";
}

function driverSignature(drivers: readonly RecordedContinuousDriver[], routes?: readonly RecordedSwitchHop[],
                         fixed?: RecordedDefiniteContention) {
  return JSON.stringify([drivers.map(driver => JSON.stringify(driver)).sort(),
    routes?.map(hop => JSON.stringify(hop)).sort(), fixed]);
}

function driverSnapshot(tick: string, ordinal: number | undefined, drivers: readonly RecordedContinuousDriver[],
                        routes?: readonly RecordedSwitchHop[], fixed?: RecordedDefiniteContention) {
  return { tick, ordinal, drivers, signature: driverSignature(drivers, routes, fixed) };
}
type DriverSnapshot = ReturnType<typeof driverSnapshot>;

function isSwitchXCallback(event: ExecutionEvent) {
  return event.kind === "signal-value-changed" && (
    event.value === "x" && !!event.continuousDrivers?.length && !!event.switchRoutes?.some(hop => hop.control !== undefined) ||
    !!event.continuousDriverBits?.some(row => row.switchRoutes?.some(hop => hop.control !== undefined)));
}

function driverRows(event: ExecutionEvent) {
  return event.continuousDrivers
    ? [{ offset: 0, drivers: event.continuousDrivers, switchRoutes: event.switchRoutes,
      definiteContention: event.definiteContention }]
    : event.continuousDriverBits ?? [];
}

function matchRecordedChanges(events: readonly ExecutionEvent[], values: readonly (string | undefined)[],
                              initial: string | undefined, allowSwitchCallbacks: boolean) {
  const changes: ExecutionEvent[] = [];
  let previous = initial;
  for (const event of events) {
    if (changes.length >= values.length || event.value !== values[changes.length]) {
      if (allowSwitchCallbacks && event.value === previous && isSwitchXCallback(event)) continue;
      return;
    }
    changes.push(event);
    previous = event.value;
  }
  return changes.length === values.length ? changes : undefined;
}

function recordedBusContention(drivers: readonly RecordedContinuousDriver[]) {
  const strongest = { "0": 1, "1": 1 };
  for (const driver of drivers)
    if (driver.value !== "z") strongest[driver.value] = Math.max(strongest[driver.value], driver.strength);
  return strongest["0"] > 1 && strongest["0"] === strongest["1"];
}

function binarySwitchEvidence(drivers: readonly RecordedContinuousDriver[], routes?: readonly RecordedSwitchHop[]) {
  if (!routes) return {};
  const { blockedDrivers, blockedPairs } = binarySwitchPathConflicts(drivers, routes);
  return {
    ...(blockedDrivers.length && { binaryBlockedDrivers: blockedDrivers }),
    ...(blockedPairs.length && { binaryBlockedDriverPairs: blockedPairs }),
  };
}

function recordedContentionReason(drivers: readonly RecordedContinuousDriver[], routes?: readonly RecordedSwitchHop[],
                                  fixed?: RecordedDefiniteContention) {
  if (fixed) return "mixedContention";
  if (routes?.some(hop => hop.control !== undefined))
    return recordedSwitchStrengths(drivers, routes).mixed ? "mixedContention" : "indeterminateSwitch";
  return recordedBusContention(drivers) ? "busContention" : undefined;
}

async function observationsAtTransition(
  viewer: AnalysisView,
  { observations, selectedTransition, tick, waveformFragments, partialPackedSamples }: NonNullable<Trace["context"]>,
  inferScalarRoot: number | undefined,
  operation: AbortSignal,
) {
  if (!viewer.meta.supportsEventSequence || selectedTransition && selectedTransition.tick !== tick) return;
  const selected = observations.find(point => point.signal === (selectedTransition?.signal ?? inferScalarRoot));
  if (!selected) return;
  let previous = selected.cursorSamples.initial?.value;
  const indices = selected.cursorSamples.events.flatMap(({ value }, index) => {
    const changed = previous !== undefined && value !== undefined && value !== previous;
    previous = value;
    return changed ? [index] : [];
  });
  let selectedIndex: number | undefined;
  if (selectedTransition) {
    selectedIndex = indices[selectedTransition.orderAtTick - 1];
    if (selectedIndex === undefined ||
        selected.cursorSamples.events[selectedIndex]?.value !== selectedTransition.value) return;
  } else {
    // Attribute a scalar's final X run at its entry, before later operand
    // changes. A vector can have a separate entry for each bit.
    if (selected.width !== 1 || selected.value !== "x" ||
        selected.cursorSamples.initial?.value === undefined ||
        selected.cursorSamples.events.some(({ value }) => value === undefined)) return;
    selectedIndex = indices.at(-1);
    if (selectedIndex === undefined || selected.cursorSamples.events[selectedIndex].value !== "x") return;
  }
  const sampleAt = await transitionSampler(viewer, { observations, tick, waveformFragments, partialPackedSamples }, operation);
  return sampleAt?.(selected, selectedIndex);
}

async function transitionSampler(viewer: AnalysisView,
  { observations, tick, waveformFragments, partialPackedSamples }: Pick<NonNullable<Trace["context"]>,
    "observations" | "tick" | "waveformFragments" | "partialPackedSamples">, operation: AbortSignal) {
  const changing = observations.filter(point => point.cursorSamples.events.length);
  const fragments = partialPackedSamples ? Object.values(partialPackedSamples).flat() : [];
  if ([...observations, ...fragments].some(point => point.cursorSamples.truncated)) return;
  const samples = new Map<CursorObservation, number[]>();
  const physicalEvents = new Map<number, string>();
  function rememberSequence(sequence: number, id: string) {
    const previous = physicalEvents.get(sequence);
    if (previous !== undefined && previous !== id) return false;
    physicalEvents.set(sequence, id);
    return true;
  }
  const direct: CursorObservation[] = [
    ...changing.filter(point => !waveformFragments?.[point.signal]),
    ...fragments.filter(point => point.cursorSamples.events.length),
  ];
  for (const point of changing) {
    if (!waveformFragments?.[point.signal]) continue;
    const orders: number[] = [];
    for (const { value, recordedEvent } of point.cursorSamples.events) {
      if (value === undefined || !recordedEvent ||
          recordedEvent.sequence <= (orders.at(-1) ?? -1) ||
          !rememberSequence(recordedEvent.sequence, recordedEvent.id)) return;
      orders.push(recordedEvent.sequence);
    }
    samples.set(point, orders);
  }
  for (let offset = 0; offset < direct.length; offset += 64) {
    operation.throwIfAborted();
    const points = direct.slice(offset, offset + 64);
    const descriptors = await Promise.all(points.map(async point => {
      if (point.recordedSignal) return point.recordedSignal;
      if (!point.waveformSignal) return;
      try {
        return await findSignal(viewer.backend, point.waveformSignal, ".");
      } catch {
        operation.throwIfAborted();
      }
    }));
    if (descriptors.some(descriptor => !descriptor)) return;
    const query = await viewer.backend.request("query", {
      signals: [...new Set(descriptors.map(descriptor => descriptor!.id))],
      start: tick, end: tick, limit: 128, preserveSameTick: true, includeEventSequence: true,
    });
    for (const [index, point] of points.entries()) {
      const descriptor = descriptors[index]!;
      const block = query[descriptor.id];
      if (!block?.eventSequence || block.truncated) return;
      const orders: number[] = [];
      let valid = true;
      for (const [rowIndex, [time, raw]] of block.events.entries()) {
        if (time !== tick) continue;
        const sequence = block.eventSequence[rowIndex];
        if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) ||
            (orders.length && sequence <= orders.at(-1)!) || !rememberSequence(sequence, descriptor.id) ||
            point.cursorSamples.events[orders.length]?.value !== digitalValue(raw, descriptor)) {
          valid = false;
          break;
        }
        orders.push(sequence);
      }
      if (!valid || orders.length !== point.cursorSamples.events.length) return;
      samples.set(point, orders);
    }
  }
  operation.throwIfAborted();
  return (selected: WaveformObservation, selectedIndex: number) => {
    const cutoff = samples.get(selected)?.[selectedIndex];
    if (cutoff === undefined) return;
    function atCutoff<T extends CursorObservation>(point: T): T {
      const orders = samples.get(point) ?? [];
      const events = point.cursorSamples.events.filter((_sample, index) => orders[index] <= cutoff);
      return { ...point, value: (events.at(-1) ?? point.cursorSamples.initial)?.value,
        cursorSamples: { ...point.cursorSamples, events } };
    }
    return {
      observations: observations.map(atCutoff),
      partialPackedSamples: partialPackedSamples && Object.fromEntries(Object.entries(partialPackedSamples)
        .map(([id, pieces]) => [id, pieces.map(atCutoff)] as const)),
    };
  };
}

type TransitionSamples = NonNullable<Awaited<ReturnType<typeof observationsAtTransition>>>;

function recordedBitSignal(point: WaveformObservation, bit: number | undefined,
  fragments: NonNullable<Trace["context"]>["waveformFragments"]) {
  if (bit !== undefined) {
    const fragment = fragments?.[point.signal]?.find(({ signal, offset }) =>
      bit >= offset && bit < offset + signal.width);
    if (fragment) return fragment.signal.width === 1 ? fragment.signal : {
      ...fragment.signal, width: 1, sourceWidth: fragment.signal.width, bitOffset: bit - fragment.offset,
    };
  }
  const signal = point.recordedSignal;
  if (!signal || bit === undefined || point.bit === bit) return signal;
  const range = point.range;
  if (signal.bitOffset !== undefined || !range || Math.abs(range[0] - range[1]) + 1 !== signal.width) return;
  const bitOffset = (bit - range[1]) * (range[0] >= range[1] ? 1 : -1);
  if (bitOffset < 0 || bitOffset >= signal.width) return;
  return { ...signal, width: 1, sourceWidth: signal.width, bitOffset };
}

function observedChangeCount(point: Pick<WaveformObservation, "range" | "cursorSamples">, bit: number | undefined) {
  const project = (value: string | undefined) =>
    value !== undefined && bit !== undefined
      ? sliceTraceBits(value, point.range, bit, bit) : value;
  let previous = project(point.cursorSamples.initial?.value);
  let count = 0;
  for (const sample of point.cursorSamples.events) {
    const value = project(sample.value);
    if (previous !== undefined && value !== undefined && value !== previous) count++;
    previous = value;
  }
  return count;
}

function compareCauses(a: CauseRow, b: CauseRow) {
  if (a.tick === b.tick)
    return (b.changeOrder ?? 0) - (a.changeOrder ?? 0) || a.signal.localeCompare(b.signal);
  return BigInt(a.tick) > BigInt(b.tick) ? -1 : 1;
}

// The live history starts at a retained snapshot and ends at a reconciled
// callback. Count changes on the requested bit, including repeated ticks.
function capturedXEntry(point: WaveformObservation, bit: number | undefined, state: string) {
  let entrance: Awaited<ReturnType<typeof firstUnknown>> = null;
  let previous: string | undefined;
  let tick: string | undefined;
  let order = 0;
  for (const sample of [point.initial, ...point.history]) {
    if (!sample?.value) continue;
    const value = bit === undefined || point.projected ? sample.value
      : sliceTraceBits(sample.value, point.range ?? [point.width - 1, 0], bit, bit);
    if (value === undefined) return;
    if (value === previous) continue;
    if (sample.tick !== tick) order = 0;
    tick = sample.tick;
    const changeOrder = previous === undefined ? undefined : ++order;
    if (value.includes(state) && !previous?.includes(state))
      entrance = { tick, value, previous, changeOrder, firstObservedSample: previous === undefined,
        ordered: true, enteredBits: [] };
    previous = value;
  }
  return previous?.includes(state) ? entrance : undefined;
}

// Live callbacks have been reconciled against the retained snapshots. The
// entire declaration is needed for force/release even on a projected bit.
type CapturedWindow = {
  events: readonly ExecutionEvent[];
  noPriorOverrides?: boolean;
  wholeRoot: WaveformObservation;
  samples: TransitionSamples;
  atChange(tick: string, order: number): TransitionSamples | undefined;
  driverChangeMask?: string;
};

function combinationalDrive(assignment: Assignment) {
  return assignment.kind === "continuous" ||
    (assignment.kind === "primitive" && assignment.delayFreeContinuous);
}

// For a single combinational expression, the input values at X entry can
// differ from the settled slot. Force and contention require the full episode.
function expressionEntry(trace: VideTrace, events: readonly ExecutionEvent[]) {
  const writers = trace.assignments.filter(writer => writer.targets.includes(trace.root));
  return writers.length === 1 && combinationalDrive(writers[0]) && !!writers[0].value &&
    !writers[0].hasUnresolvedOperands && !writers[0].guards?.length &&
    !events.some(event => isDriverOverride(event) || event.continuousDrivers || event.continuousDriverBits);
}

function sampleSettled(trace: Trace, declarationView: boolean, sampling: XCausePage["sampling"],
  events: readonly ExecutionEvent[]) {
  if (sampling !== undefined) return sampling === "endOfTick";
  return declarationView && !trace.context?.selectedTransition && expressionEntry(trace, events);
}

export async function sampledXCauses(trace: VideTrace, context: LiveContext["context"] | ObservedContext["context"],
  captured: CapturedWindow, operation: AbortSignal, declarationView: boolean,
  sampling?: XCausePage["sampling"]): Promise<XEvidence> {
  const observed = { ...trace, context };
  const byEntry = sampling === "transition" || sampling === undefined && !declarationView;
  const entries = byEntry ? await traceVectorEntries(captured, observed, operation, declarationView) : undefined;
  const result = entries ?? await locateCauses(captured, observed, context.tick, operation, declarationView,
    sampleSettled(observed, declarationView, sampling, captured.events));
  const changes = context.selectedTransition ? [] :
    driverHistory(captured.events, result, context.tick, captured.driverChangeMask, captured.wholeRoot.range);
  linkDriverInputs(trace, context, changes, true);
  return presentCauses(result, changes, declarationView);
}

async function locateCauses(source: AnalysisView | CapturedWindow, trace: Trace, tick: string, operation: AbortSignal,
  declarationView: boolean, endOfTick = false,
  laneSample?: { samples: TransitionSamples; bits: ReadonlySet<number> }) {
  const context = trace.context;
  const causes = new Map<string, LocatedCause>();
  const gaps = new Set<string>();
  const selectionGaps = new Set<string>();
  const rangeOnly: CauseRow[] = [];
  if (!context) return { causes: [], rangeOnly, gaps: ["Waveform trace evidence is unavailable."] };
  const viewer = "backend" in source ? source : undefined;
  const captured = "wholeRoot" in source ? source : undefined;
  const ordered = !!captured || viewer?.meta.supportsOrderedHistory === true;
  let selectedSamples = endOfTick ? undefined : laneSample?.samples ?? captured?.samples;
  if (!endOfTick && !selectedSamples && viewer) {
    const infer = !trace.execution || expressionEntry(trace, trace.execution.events);
    selectedSamples = await observationsAtTransition(viewer, context, infer ? trace.root : undefined, operation);
  }
  if (!endOfTick && captured && !laneSample && !context.selectedTransition &&
      expressionEntry(trace, captured.events)) {
    const root = context.observations.find(point => point.signal === trace.root);
    if (root?.width === 1 && root.value === "x") {
      const order = observedChangeCount(root, undefined);
      if (order) selectedSamples = captured.atChange(tick, order) ?? selectedSamples;
    }
  }
  const observations = new Map((selectedSamples?.observations ?? context.observations).map(point => [point.signal, point]));
  const partialSamples = selectedSamples?.partialPackedSamples ?? context.partialPackedSamples;
  const coverageBySignal = new Map(context.packedWaveformCoverage?.map(coverage => [coverage.signal, coverage]));
  const sampleFragment = (id: number, bit: number) =>
    partialSamples?.[id]?.find(({ range }) => range && bit <= range[0] && bit >= range[1]);
  function readPartialSlice(id: number, first: number, last: number) {
    let bits = "";
    for (let high = first; high >= last;) {
      const fragment = sampleFragment(id, high);
      if (!fragment?.range || fragment.value === undefined) return;
      const low = Math.max(last, fragment.range[1]);
      const value = sliceTraceBits(fragment.value, fragment.range, high, low);
      if (value === undefined) return;
      bits += value;
      high = low - 1;
    }
    return bits || undefined;
  }
  function missingPackedBits(id: number, offsets: number[]) {
    const coverage = coverageBySignal.get(id);
    const name = observations.get(id)?.waveformSignal;
    if (!coverage || !name) return;
    const missing = offsets.filter(offset => coverage.missingOffsets.some(([low, high]) => low <= offset && offset <= high));
    if (missing.length) {
      const coordinates = missing.map(offset => packedCoordinatesAtOffset(coverage.dimensions, offset));
      return `${coordinateEndpoint(name, coverage.dimensions, coordinates)}: packed waveform bits are not recorded`;
    }
  }
  const operandWithCoverage = (id: number, unavailable?: Set<string>) => {
    const point = observations.get(id);
    if (!point) return;
    const coverage = coverageBySignal.get(id);
    return { bits: point.value, width: point.width, signed: point.signed, range: point.range,
      readSlice: coverage && ((first: number, last: number) => {
        const value = readPartialSlice(id, first, last);
        if (value === undefined && unavailable) {
          const missing = coverage.missingOffsets.flatMap(([low, high]) => {
            const start = Math.min(high, first);
            const end = Math.max(low, last);
            return Array.from({ length: Math.max(0, start - end + 1) }, (_, index) => start - index);
          });
          if (missing.length && point.waveformSignal) {
            const coordinates = missing.map(offset => packedCoordinatesAtOffset(coverage.dimensions, offset));
            unavailable.add(`${coordinateEndpoint(point.waveformSignal, coverage.dimensions, coordinates)}: packed waveform bits are not recorded`);
          }
        }
        return value;
      }),
    };
  };
  const operand = (id: number) => operandWithCoverage(id);
  const rangeOf = (id: number): readonly [number, number] | undefined => {
    const point = observations.get(id);
    return point?.range ?? (point ? [point.width - 1, 0] : undefined);
  };
  const dependencies = packedDependencies(rangeOf, id => observations.get(id)?.signed);
  const sampledBit = (id: number, bit: number | undefined) => {
    const point = observations.get(id);
    if (!point || bit === undefined || point.bit === bit) return point?.value;
    return point.value === undefined ? readPartialSlice(id, bit, bit)
      : sliceTraceBits(point.value, rangeOf(id), bit, bit);
  };
  function evaluateRecordedLane(assignment: VideTrace["assignments"][number], width: number, slot: number,
    observed: Map<AssignmentValue, string>, unavailable: Set<string>) {
    if (!assignment.value || !assignment.inputs.some(({ signal }) => coverageBySignal.has(signal))) return;
    // Collect every read that can affect this lane. Selectors are resolved
    // from waveform evidence before completing any unrelated bits.
    const reads = dependencies(assignment, slot,
      selector => evaluateTraceValue(selector, undefined, operand), width, undefined,
      { visit: () => true, read() {} });
    if (!reads) return;
    let allRecorded = true;
    for (const [id, indices] of reads) {
      const missing = [...indices].filter(bit => sampledBit(id, bit) === undefined);
      if (!missing.length) continue;
      allRecorded = false;
      const gap = missingPackedBits(id, missing);
      if (gap) unavailable.add(gap);
    }
    if (!allRecorded) return;
    // The dependency walk established that the remaining missing bits
    // cannot affect this lane. Use a completion only for expression evaluation.
    return evaluateTraceValue(assignment.value, width, id => {
      const read = operand(id);
      if (!read || read.bits !== undefined || !coverageBySignal.has(id)) return read;
      const range = rangeOf(id);
      if (!range) return read;
      const step = range[0] <= range[1] ? 1 : -1;
      const bits = Array.from({ length: read.width }, (_, offset) =>
        sampledBit(id, range[0] + offset * step) ?? "0").join("");
      return { ...read, bits };
    }, (expression, bits) => {
      if (bits !== undefined) observed.set(expression, bits);
    });
  }
  const names = new Map(trace.signals.map(signal => [
    signal.id, traceSignalPath(signal),
  ]));
  const retainDeclaration = (id: number) => {
    if (!declarationView) return;
    const input = observations.get(id);
    const change = input?.cursorSamples.events.at(-1) ?? input?.cursorSamples.initial;
    if (input?.waveformSignal && input.value?.includes("x") && change &&
        !input.cursorSamples.truncated && !rangeOnly.some(cause => cause.signal === input.waveformSignal))
      rangeOnly.push({ signal: input.waveformSignal, tick: change.tick, value: input.value,
        evidence: "declarationRange" });
  };
  const drivers = new Map<number, VideTrace["assignments"]>();
  for (const assignment of trace.assignments) {
    for (const target of assignment.targets) {
      const list = drivers.get(target) ?? [];
      list.push(assignment);
      drivers.set(target, list);
    }
  }
  const pointIds = new Map(trace.signals.map(signal => [
    [signal.instance, signal.name].filter(Boolean).join("."), signal.id,
  ]));
  const signalById = new Map(trace.signals.map(signal => [signal.id, signal]));
  const sourceLines = new Map<string, Promise<string[] | undefined>>();
  async function sourceLine(location: VideTrace["assignments"][number]["location"] | null | undefined) {
    if (!location?.uri.startsWith("file:") || context!.sourceMatch === "mismatched") return;
    if (!sourceLines.has(location.uri)) {
      const lines = readFile(fileURLToPath(location.uri), { encoding: "utf8", signal: operation })
        .then(value => value.split(/\r?\n/), () => {
          operation.throwIfAborted();
          return undefined;
        });
      sourceLines.set(location.uri, lines);
    }
    return (await sourceLines.get(location.uri))?.[location.range.start.line];
  }
  const startupStorage = (id: number, writers: VideTrace["assignments"]) =>
    writers.length > 0 && writers.every(writer => writer.kind === "nonblocking" && !writer.hasUnresolvedOperands &&
      writer.value && !writer.guards?.length &&
      writer.inputs.some(input => input.kind === "trigger" && (input.edge === "rising" || input.edge === "falling")) &&
      /^[01]+$/.test(evaluateTraceValue(writer.value, observations.get(id)?.width, () => undefined)?.bits ?? ""));
  const contendedBus = async (id: number, writers: VideTrace["assignments"],
      read?: typeof operand) => {
    if (observations.get(id)?.width !== 1 || writers.length < 2) return false;
    const strongest = { "0": 0, "1": 0 };
    for (const writer of writers) {
      if (writer.kind !== "continuous" || writer.hasUnresolvedOperands || (!read && writer.inputs.length) ||
          writer.guards?.length || writer.targets.length !== 1 || writer.targetRange ||
          writer.targetIndex || writer.targetElementIndex || !writer.value) return false;
      const line = await sourceLine(writer.location);
      const strengths = line && continuousDriveStrength(line.slice(0, writer.location.range.start.character));
      if (!strengths) return false;
      const value = evaluateTraceValue(writer.value, 1, read ?? (() => undefined))?.bits;
      if (value !== "0" && value !== "1" && value !== "z") return false;
      if (value !== "z") strongest[value] = Math.max(strongest[value], strengths[value === "0" ? 0 : 1]);
    }
    return strongest["0"] > 0 && strongest["0"] === strongest["1"];
  };
  const reasonAt = async (id: number, entrance: NonNullable<Awaited<ReturnType<typeof firstUnknown>>>,
      bit: number | undefined): Promise<XOrigin | undefined> => {
    if (!entrance.value?.includes("x") || trace.scope !== "elaborated" || context.sourceMatch === "mismatched") return;
    const signal = signalById.get(id);
    const writers = drivers.get(id) ?? [];
    if (!signal || !signal.declaration) return;
    const declaration = await sourceLine(signal.declaration);
    const prefix = declaration?.slice(0, signal.declaration.range.start.character);
    if (entrance.tick === "0" && entrance.firstObservedSample &&
        trace.compilation?.complete && !trace.frontier.some(item => item.signal === id)) {
      if (writers.every(writer => writer.kind === "initialization")) {
        if (prefix && /(?:^|[;])\s*integer\s*$/.test(prefix) && !writers.length) return { reason: "uninitializedInteger" };
        // An undriven wire/tri resolves to Z. Startup X on a net needs
        // positive driver evidence, even when the static index has no edges.
        if (prefix && /(?:^|[;])\s*(?:reg|logic)\b/.test(prefix)) return { reason: "noDriver" };
      }
      if (startupStorage(id, writers)) return { reason: "uninitializedStorage" };
      if (prefix && plainScalarNet(prefix) && await contendedBus(id, writers))
        return { reason: "busContention" };
    }
    const candidates = writers.filter(writer => writer.kind !== "initialization");
    if (entrance.tick === "0" || !candidates.length) return;
    if (candidates.length > 1 && (!trace.compilation?.complete || trace.frontier.some(item =>
      item.signal === id && item.reason !== "unresolvedProceduralTiming"))) return;
    const declarationRange = rangeOf(id);
    const matchingWriters: VideTrace["assignments"] = [];
    for (const writer of candidates) {
      const targetRange = writer.targetRange;
      if (targetRange && bit !== undefined && !writer.targetIndex && !writer.targetElementIndex &&
          (bit < Math.min(...targetRange) || bit > Math.max(...targetRange))) continue;
      if (writer.kind !== "blocking" || writer.inputs.length || writer.guards?.length ||
          writer.targetIndex || writer.targetIndexedPart || writer.targetElementIndex || writer.targetField ||
          (targetRange && bit === undefined) ||
          (writer.value?.op !== "literal" && writer.value?.op !== "fillUnknown" && writer.value?.op !== "fillBit")) return;
      const range = targetRange ?? declarationRange;
      const width = range ? Math.abs(range[0] - range[1]) + 1 : observations.get(id)?.width;
      const expected = evaluateTraceValue(writer.value, width, () => undefined)?.bits;
      const target = bit === undefined || !range ? expected : sliceTraceBits(expected ?? "", range, bit, bit);
      if (target === undefined) return;
      if (target !== entrance.value) continue;
      const start = writer.process?.range.start.character;
      const process = (await sourceLine(writer.process))?.slice(start);
      if (!process || !/^initial\b/.test(process)) return;
      matchingWriters.push(writer);
    }
    if (matchingWriters.length) return {
      reason: "initialBlock",
      possibleAssignment: matchingWriters.length === 1 ? assignmentSite(matchingWriters[0]) : undefined,
    };
  };
  const classifications = trace.scope === "elaborated" && trace.compilation?.complete &&
    context.sourceMatch !== "mismatched";
  const recording = trace.execution;
  const coverageStart = captured ? "0" : recording?.observationCoverage?.status === "complete"
    ? recording.observationCoverage.start : undefined;
  const recordedEvents = classifications ? captured?.events ??
    (recording?.waveformMatch === "verified" && !recording.truncated ? recording.events : []) : [];
  const staticValue = (expression: AssignmentValue | undefined, width?: number) =>
    expression && evaluateTraceValue(expression, width, () => undefined);
  const constantIndex = (expression: AssignmentValue | undefined) => {
    const value = staticValue(expression);
    return value && traceInteger(value.bits, value.signed);
  };
  async function memoryCause(id: number, name: string, bit: number | undefined,
      assignment: VideTrace["assignments"][number]): Promise<Cause | undefined> {
    const read = assignment.wordRead;
    if (!viewer || !read || assignment.kind !== "continuous" || assignment.hasUnresolvedOperands ||
        assignment.guards?.length || assignment.targetRange || assignment.targetIndex ||
        trace.frontier.some(item => item.signal === id || item.signal === read.signal)) return;
    const memory = signalById.get(read.signal);
    const address = constantIndex(read.index);
    if (!memory?.declaration || address === undefined) return;
    const writers = drivers.get(read.signal) ?? [];
    if (writers.some(writer => constantIndex(writer.targetElementIndex) === undefined)) return;
    const wordPath = [traceSignalScope(memory), `${memory.name}[${address}]`].filter(Boolean).join(".");
    const word = await findExactSignal(viewer.backend, wordPath);
    const output = observations.get(id);
    if (!word?.supported || word.real || word.width !== output?.width) return;
    const state = bit !== undefined && word.width > 1 ? `${wordPath}[${bit}]` : wordPath;
    let initial: Awaited<ReturnType<typeof firstUnknown>> = null;
    for await (const event of unknownOnsets(viewer, state, undefined, tick, operation)) initial = event;
    if (initial?.tick !== "0" || !initial.firstObservedSample || sampledBit(id, bit) !== initial.value) return;
    if (writers.some(writer => constantIndex(writer.targetElementIndex) === address)) {
      // An element with its own writes can only use the startup class while it still holds the initial X.
      const current = output?.cursorSamples;
      if (current?.truncated || current?.events.length || current?.initial?.tick !== "0") return;
    }
    const signal = writers.length ? state : bit !== undefined && word.width > 1
      ? `${declaredSignalName(name)}[${bit}]` : name;
    return { signal, tick: initial.tick, value: initial.value,
      evidence: "settledExpression", reason: "uninitializedMemory",
      outputBits: bit === undefined ? undefined : [bit] };
  }
  async function localXReason(id: number, bit: number | undefined, writers: VideTrace["assignments"]):
      Promise<(XOrigin & { inputIds?: number[] }) | undefined> {
    const width = observations.get(id)?.width;
    const range = rangeOf(id);
    const lane = (bits: string | undefined) =>
      bit === undefined || !range ? bits : bits && sliceTraceBits(bits, range, bit, bit);
    const active = writers.filter(writer => writer.kind !== "initialization" && writer.kind !== "release");
    const force = active.filter(writer => writer.kind === "force");
    if (force.length === 1 && width === 1 && writers.every(writer => writer === force[0] ||
        writer.kind === "release" || /^[01]$/.test(staticValue(writer.value, width)?.bits ?? ""))) {
      const statement = force[0];
      const { start, end } = statement.location.range;
      const line = await sourceLine(statement.location);
      if (start.line === end.line && !statement.guards?.length &&
          /^force\s+[A-Za-z_$][\w$]*\s*=\s*(?:1'bx|'x)\s*;?$/i.test(line?.slice(start.character, end.character) ?? ""))
        return { reason: "forcedX", possibleAssignment: assignmentSite(statement) };
    }
    if (active.length !== 1) return;
    const [writer] = active;
    if (!writer.value || writer.targets.length !== 1 || writer.targetIndex || writer.targetRange ||
        writer.targetElementIndex || writer.guards?.length) return;
    if (writer.kind === "continuous" && !writer.hasUnresolvedOperands &&
        (writer.value.op === "literal" || writer.value.op === "fillUnknown") &&
        lane(staticValue(writer.value, width)?.bits) === "x")
      return { reason: "constantX", possibleAssignment: assignmentSite(writer) };
    if (writer.kind !== "blocking" || !writer.process || writer.value.op !== "conditional" ||
        (writer.hasUnresolvedOperands && !writer.unresolvedControlOnly)) return;
    const start = writer.process.range.start;
    const process = (await sourceLine(writer.process))?.slice(start.character);
    if (!process || !/^(?:always_comb\b|always\s*@\s*(?:\*|\(\s*\*\s*\)))\s*$/
        .test(process.slice(0, writer.location.range.start.character - start.character)) ||
        start.line !== writer.location.range.start.line) return;
    const [test, yes, no] = writer.value.args;
    const condition = evaluateTraceValue(test, undefined, operand);
    if (!condition || !/^[01]+$/.test(condition.bits)) return;
    const selected = condition.bits.includes("1") ? yes : no;
    if ((selected.op === "literal" || selected.op === "fillUnknown") &&
        lane(staticValue(selected, width)?.bits) === "x")
      return { reason: "constantX", inputIds: condition.inputs, possibleAssignment: assignmentSite(writer) };
  }
  const temporalCandidates = async () => {
    for (const candidate of unknownTraceCandidates(trace, context.temporalTrace)) {
      if (!candidate.signal) continue;
      const signal = [candidate.instance, candidate.signal].filter(Boolean).join(".");
      const id = pointIds.get(signal);
      const point = id === undefined ? undefined : observations.get(id);
      const previous = point?.cursorSamples.initial;
      const { value } = candidate;
      let { tick: causeTick, changeOrder } = candidate;
      let origin: XOrigin | undefined;
      // A history query can already contain the entry that a point query
      // would have to look up. Keep its RTL site and projected change order.
      if (id !== undefined && point && !point.historyTruncated && !candidate.sampleOnly && value.includes("x")) {
        const entrance = capturedXEntry(point, point.bit, "x");
        if (entrance?.tick === causeTick && entrance.value === value &&
            (changeOrder === undefined || changeOrder === entrance.changeOrder)) {
          if (!viewer || viewer.meta.supportsOrderedHistory) changeOrder = entrance.changeOrder;
          origin = await reasonAt(id, entrance, point.bit);
        }
      }
      if (viewer && id !== undefined && point?.waveformSignal && previous && candidate.sampleOnly &&
          candidate.tick === tick && value === previous.value && !point.cursorSamples.events.length &&
          !point.cursorSamples.truncated && BigInt(previous.tick) < BigInt(tick) && value.includes("x")) {
        let entrance: Awaited<ReturnType<typeof firstUnknown>> = null;
        for await (const event of unknownOnsets(viewer, point.recordedSignal ?? point.waveformSignal,
          undefined, tick, operation)) entrance = event;
        if (entrance?.value === value) {
          causeTick = entrance.tick;
          changeOrder = entrance.changeOrder;
          origin = await reasonAt(id, entrance, point.bit);
        }
      }
      const key = JSON.stringify([signal, causeTick, changeOrder, value]);
      if (!causes.has(key)) causes.set(key, { signal, tick: causeTick, value, changeOrder,
        evidence: "temporalCandidate", ...origin });
    }
  };
  // Slot-end samples can only stand in for the selected event if the slot is unambiguous.
  const partialFragments = partialSamples ? Object.values(partialSamples).flat() : [];
  const orderedSlot = !endOfTick && !selectedSamples && [...context.observations, ...partialFragments].some(point =>
    point.cursorSamples.events.length > 1 || (context.selectedTransition && point.signal !== trace.root &&
      point.cursorSamples.events.length));
  const root = observations.get(trace.root);
  const rootWriters = drivers.get(trace.root) ?? [];
  const continuous = rootWriters.filter(combinationalDrive);
  const rootStatement = continuous.length === 1 && rootWriters.every(writer =>
    combinationalDrive(writer) || writer.kind === "force" || writer.kind === "release")
    ? continuous[0] : undefined;
  const fullRoot = context.observations.find(point => point.signal === trace.root);
  const rootPath = root?.waveformSignal;
  const rootRange = rangeOf(trace.root);
  const storagePath = root?.projected ? rootPath?.replace(/\[-?\d+\]$/, "") : rootPath && declaredSignalName(rootPath);
  const rootEvents = storagePath && rootRange && coverageStart !== undefined
    ? recordedEvents.filter(event => event.instance + "." + event.signal === storagePath) : [];
  let rootTransitions = fullRoot?.cursorSamples.events.map(event => event.value) ?? [];
  let rootOrder = context.selectedTransition?.orderAtTick ?? rootTransitions.length;
  const projectedStorage = viewer && root?.projected && rootEvents.length && storagePath && rootRange
    ? await findExactSignal(viewer.backend, storagePath) : undefined;
  if (captured && root?.projected) {
    rootTransitions = captured.wholeRoot.cursorSamples.events.map(sample => sample.value);
    rootOrder = selectedSamples ? root.cursorSamples.events.length : rootTransitions.length;
  } else if (viewer && root?.projected && rootEvents.length && storagePath && rootRange) {
    const descriptor = projectedStorage;
    if (descriptor && descriptor.width === Math.abs(rootRange[0] - rootRange[1]) + 1) {
      const query = await viewer.backend.request("query", {
        signals: [descriptor.id], start: tick, end: tick, limit: 128, preserveSameTick: true,
      });
      const block = query[descriptor.id];
      rootTransitions = block && !block.truncated
        ? block.events.filter(([time]) => time === tick).map(([, raw]) => digitalValue(raw, descriptor)) : [];
      rootOrder = selectedSamples ? root.cursorSamples.events.length : rootTransitions.length;
    } else {
      rootTransitions = [];
    }
  }
  const slotEvents = rootEvents.filter(event => event.tick === tick);
  const rootChanges = slotEvents.filter(event => event.kind === "signal-value-changed");
  const matchedChanges = !fullRoot?.cursorSamples.truncated
    ? matchRecordedChanges(rootChanges, rootTransitions, fullRoot?.cursorSamples.initial?.value,
      root?.width === 1 && !root.projected && ordered &&
      !slotEvents.some(isDriverOverride))
    : undefined;
  const matchingChange = matchedChanges?.[rootOrder - 1];
  const nextChange = (matchedChanges ?? rootChanges)[rootOrder];
  const forceAtChange = matchingChange && slotEvents.find(event =>
    event.ordinal === matchingChange.ordinal + 1 &&
    event.kind === "signal-forced" && event.value === matchingChange.value);
  const priorOverride = matchingChange && rootEvents.findLast(event => event.ordinal < matchingChange.ordinal &&
    (event.kind === "signal-forced" || event.kind === "signal-released"));
  const observedUnforced = matchingChange && !forceAtChange && priorOverride?.kind === "signal-released" &&
    !slotEvents.some(event => event.ordinal > matchingChange.ordinal &&
      (nextChange === undefined || event.ordinal < nextChange.ordinal) && event.kind === "signal-forced");
  const ordinary = rootRange && rootStatement?.value && !rootStatement.hasUnresolvedOperands &&
    !rootStatement.guards?.length && !rootStatement.targetIndex && !rootStatement.targetRange &&
    !rootStatement.targetElementIndex &&
    evaluateTraceValue(rootStatement.value, Math.abs(rootRange[0] - rootRange[1]) + 1, operand);
  const ordinaryValue = ordinary ? ordinary.bits : undefined;
  const selectedRange = trace.bitSelection?.range;
  const selectedValue = root?.value && selectedRange && root.width > 1
    ? sliceTraceBits(root.value, rangeOf(trace.root), ...selectedRange)
    : root?.value;
  const firstBit = root?.bit ?? selectedRange?.[0] ?? rootRange?.[0];
  const selectedBits = firstBit === undefined || !rootRange ? [] : [...(selectedValue ?? "")].flatMap(
    (value, index) => {
      const bit = firstBit + Math.sign(rootRange[1] - rootRange[0]) * index;
      return value === "x" && (!laneSample || laneSample.bits.has(bit)) ? [bit] : [];
    });
  const precedingValue = rootOrder > 1 ? rootTransitions[rootOrder - 2] : fullRoot?.cursorSamples.initial?.value;
  const forceValue = forceAtChange?.value;
  const orderedForce = forceValue && ordinaryValue && rootRange && precedingValue && selectedBits.length &&
    (selectedSamples || !context.selectedTransition) && selectedBits.every(bit =>
      sliceTraceBits(forceValue, rootRange, bit, bit) === "x" &&
      /^[01z]$/.test((root?.projected && rootOrder === 1 ? precedingValue :
        sliceTraceBits(precedingValue, rootRange, bit, bit)) ?? "") &&
      /^[01]$/.test(sliceTraceBits(ordinaryValue, rootRange, bit, bit) ?? ""))
    ? forceAtChange : undefined;
  const heldForces = new Map<number, { tick: string; order: number; ordinal: number }>();
  if (!orderedForce && rootRange && fullRoot && !fullRoot.historyTruncated &&
      !fullRoot.cursorSamples.truncated && rootEvents.length && ordinary && !context.selectedTransition &&
      (!orderedSlot || fullRoot.projected && matchingChange) && selectedBits.length) {
    const declaration = captured?.wholeRoot ?? fullRoot;
    let history = [declaration.initial, ...declaration.history].filter(sample => sample !== undefined);
    if (viewer && fullRoot.projected) {
      history = [];
      if (projectedStorage && projectedStorage.width === Math.abs(rootRange[0] - rootRange[1]) + 1) {
        operation.throwIfAborted();
        const query = await viewer.backend.request("query", {
          signals: [projectedStorage.id], start: context.historyStart, end: tick,
          limit: 4096, preserveSameTick: true,
        });
        operation.throwIfAborted();
        const block = query[projectedStorage.id];
        if (block && !block.truncated)
          history = block.events.map(([time, raw]) => ({ tick: time, value: digitalValue(raw, projectedStorage) }));
      }
    }
    for (const bit of selectedBits) {
      const valueAtBit = (value: string | undefined) => value && sliceTraceBits(value, rootRange, bit, bit);
      const beforeX = history.findLastIndex(sample => valueAtBit(sample.value) !== "x");
      const previous = history[beforeX];
      const onset = history[beforeX + 1];
      if (!previous || !onset || !/^[01z]$/.test(valueAtBit(previous.value) ?? "") ||
          valueAtBit(onset.value) !== "x" || !/^[01]$/.test(valueAtBit(ordinary.bits) ?? "")) continue;
      if (ordinary.inputs.some(input => {
        const point = observations.get(input);
        const start = BigInt(onset.tick);
        if (!point?.value || point.historyTruncated) return true;
        const samples = [point.initial, ...point.history].filter(sample => sample !== undefined);
        return samples.findLast(sample => BigInt(sample.tick) < start)?.value !== point.value ||
          samples.some(sample => BigInt(sample.tick) >= start && sample.value !== point.value);
      })) continue;
      const slot = history.filter(sample => sample.tick === onset.tick);
      const changes = rootEvents.filter(event => event.tick === onset.tick && event.kind === "signal-value-changed");
      if (slot.length !== changes.length || changes.some((event, index) => event.value !== slot[index].value)) continue;
      const order = slot.indexOf(onset) + 1;
      const change = changes[order - 1];
      const match = change && rootEvents.find(event => event.tick === onset.tick &&
        event.kind === "signal-forced" && event.ordinal === change.ordinal + 1 && event.value === change.value);
      if (match) {
        let bitOrder = order;
        if (fullRoot.projected) {
          let last = valueAtBit(history.findLast(sample => BigInt(sample.tick) < BigInt(onset.tick))?.value);
          bitOrder = 0;
          for (const sample of slot.slice(0, order)) {
            const value = valueAtBit(sample.value);
            if (value !== last) bitOrder++;
            last = value;
          }
        }
        heldForces.set(bit, { tick: match.tick, order: bitOrder, ordinal: match.ordinal });
      }
    }
  }
  const exactForces = new Map<number, LocatedCause>();
  const packedRoot = context.recordedPackedRoot;
  const vectorRoot = context.recordedVectorRoot;
  if (root && (packedRoot || vectorRoot || !root.projected && root.width === 1 && continuous.length > 1) &&
      (!context.selectedTransition || selectedSamples) && coverageStart !== undefined) {
    const path = packedRoot?.recordedPath ?? vectorRoot?.recordedPath ?? root.waveformSignal;
    const record = driverRecording(recordedEvents.filter(event => event.instance + "." + event.signal === path),
      vectorRoot?.fragment.range);
    for (const bit of selectedBits) {
      const cause = recordedBitCause(context, root, bit, record, coverageStart, ordered);
      if (cause) exactForces.set(bit, cause);
    }
    if (packedRoot && !root.projected && root.width > 1 && rootPath) {
      const innerIndex = (bit: number) => packedCoordinatesAtOffset(packedRoot.dimensions, bit).at(-1)!;
      const declaredRange = packedRoot.dimensions.at(-1)!;
      const physicalRange: PackedRange = selectedRange
        ? [innerIndex(selectedRange[0]), innerIndex(selectedRange[1])]
        : declaredRange;
      const declarationTick = (root.cursorSamples.events.at(-1) ?? root.cursorSamples.initial)?.tick;
      const allResolved = exactForces.size === selectedBits.length;
      for (const [bit, cause] of exactForces) {
        cause.outputBits = [innerIndex(bit)];
        if (allResolved && declarationTick) {
          const base = cause.signal.replace(/\[-?\d+\]$/, "");
          cause.declaration = { signal: `${base}[${declaredRange.join(":")}]`, tick: declarationTick, value: root.value };
          cause.reportRanges = [physicalRange];
        }
      }
    }
    if (vectorRoot && rootPath && rootRange) {
      const declarationTick = (root.cursorSamples.events.at(-1) ?? root.cursorSamples.initial)?.tick;
      for (const [bit, cause] of exactForces) {
        if (root.projected) {
          if (cause.reason === "forcedX" && declarationTick && declarationTick !== cause.tick) {
            cause.declaration = { signal: `${storagePath}[${rootRange.join(":")}]`, tick: declarationTick };
            cause.reportRanges = [[bit, bit]];
          }
          continue;
        }
        cause.outputBits = [bit];
        if (declarationTick && exactForces.size === selectedBits.length) {
          cause.declaration = {
            signal: `${declaredSignalName(rootPath)}[${rootRange.join(":")}]`,
            tick: declarationTick, value: root.value,
          };
          cause.reportRanges = [selectedRange ?? rootRange];
        }
      }
    }
  }
  const contention = async (): Promise<LocatedCause | undefined> => {
    if (!rootPath || root?.width !== 1 || root.projected || selectedValue !== "x" ||
        fullRoot?.historyTruncated || !rootEvents.length) return;
    const isOverride = isDriverOverride;
    let change: ExecutionEvent | undefined;
    let heldDriverChange = false;
    if (context.selectedTransition) {
      if (!selectedSamples || !matchingChange?.continuousDrivers || !/^[01z]$/.test(precedingValue ?? "") ||
          slotEvents.some(event => event.ordinal === matchingChange.ordinal + 1 && isOverride(event))) return;
      change = matchingChange;
    } else {
      const samples = [fullRoot?.initial, ...(fullRoot?.history ?? [])].filter(sample => sample !== undefined);
      const preceding = samples.findLastIndex(sample => sample.value !== "x");
      const onset = samples[preceding + 1];
      if (!onset || !/^[01z]$/.test(samples[preceding]?.value ?? "") || onset.value !== "x") return;
      const onsetSlot = rootEvents.filter(event => event.tick === onset.tick);
      if (onsetSlot.some(isOverride)) return;
      const changes = onsetSlot.filter(event => event.kind === "signal-value-changed");
      if (changes.length === 1) {
        change = changes[0];
      } else if (ordered) {
        const firstAtTick = samples.findIndex(sample => sample.tick === onset.tick);
        const values = samples.slice(firstAtTick).filter(sample => sample.tick === onset.tick).map(sample => sample.value);
        const matched = matchRecordedChanges(changes, values, samples[firstAtTick - 1]?.value, true);
        change = matched?.[preceding + 1 - firstAtTick];
      }
      if (samples[preceding]?.value === "z" && !change?.switchRoutes?.some(hop => hop.control)) return;
      // VCS can report a strength change as another value callback with X.
      // Use it only within the same uninterrupted, ordered X episode.
      if (ordered && change &&
          !rootEvents.some(event => event.ordinal > change!.ordinal && isOverride(event))) {
        const latest = rootEvents.findLast(event => event.kind === "signal-value-changed");
        if (latest && latest.ordinal > change.ordinal && isSwitchXCallback(latest) &&
            switchRouteEndsAt(latest.switchRoutes, rootPath) &&
            (!latest.definiteContention || switchRouteEndsAt(latest.definiteContention.switchRoutes, rootPath))) {
          change = latest;
          heldDriverChange = true;
        }
      }
    }
    if (change?.value !== "x") return;
    const prior = rootEvents.findLast(event => event.ordinal < change.ordinal && isOverride(event));
    const prefixVerified = context.historyStart === coverageStart ||
      captured?.noPriorOverrides || recording?.observationCoverage?.noPriorOverrides;
    if (prior?.kind !== "signal-released" && (prior || !prefixVerified))
      return;
    const continuousDrivers = change.continuousDrivers;
    const indeterminate = change.switchRoutes?.some(hop => hop.control !== undefined);
    if (change.switchRoutes && !switchRouteEndsAt(change.switchRoutes, rootPath)) return;
    if (change.definiteContention && !switchRouteEndsAt(change.definiteContention.switchRoutes, rootPath)) return;
    if (indeterminate && continuousDrivers) {
      return { signal: rootPath, tick: change.tick, value: "x", callbackOrdinal: change.ordinal,
        ...(heldDriverChange ? {} : { changeOrder: context.selectedTransition?.orderAtTick ?? 1 }),
        reason: recordedContentionReason(continuousDrivers, change.switchRoutes, change.definiteContention),
        evidence: "settledExpression", continuousDrivers, switchRoutes: change.switchRoutes,
        ...binarySwitchEvidence(continuousDrivers, change.switchRoutes),
        ...(change.definiteContention && { definiteContention: change.definiteContention }) };
    }
    if (continuousDrivers) {
      // VPI samples drivers only for resolved wire/tri nets.
      if (!recordedBusContention(continuousDrivers)) return;
    } else {
      const declaration = signalById.get(trace.root)?.declaration;
      const line = await sourceLine(declaration);
      if (!line || !declaration || !plainScalarNet(line.slice(0, declaration.range.start.character)))
        return;
      if (continuous.length < 2 || rootWriters.some(writer =>
          writer.kind !== "continuous" && writer.kind !== "force" && writer.kind !== "release")) return;
      const onsetTick = change.tick;
      const since = BigInt(onsetTick);
      const read = (id: number) => {
        const point = observations.get(id);
        if (!point || point.historyTruncated) return;
        const samples = [point.initial, ...point.history].filter(sample => sample !== undefined);
        if (samples.filter(sample => sample.tick === onsetTick).length > 1) return;
        const sample = samples.findLast(sample => BigInt(sample.tick) <= since);
        if (sample?.value === undefined || samples.some(other => BigInt(other.tick) > since && other.value !== sample.value))
          return;
        return { ...operand(id), bits: sample.value, width: point.width };
      };
      if (!await contendedBus(trace.root, continuous, read)) return;
    }
    const later = rootEvents.filter(event => event.ordinal > change.ordinal &&
      (!context.selectedTransition || !nextChange || event.ordinal < nextChange.ordinal));
    const override = later.findLast(isOverride);
    const repeated = later.findLast((event, index) => {
      const callback = later[index + 1];
      return event.kind === "force-entered" &&
        event.targetValueAtEntry === "x" && event.rhsSample === "x" && event.statementSelection?.wholeWidth === 1 &&
        event.statementSite && callback?.kind === "signal-forced" &&
        callback.ordinal === event.ordinal + 1 && callback.tick === event.tick && callback.value === "x";
    });
    return { signal: rootPath, tick: change.tick, value: "x", changeOrder: context.selectedTransition?.orderAtTick ?? 1,
      ...(continuousDrivers && { callbackOrdinal: change.ordinal }),
      reason: "busContention", evidence: "settledExpression", continuousDrivers, switchRoutes: change.switchRoutes,
      recordedOverride: override && { kind: override.kind === "signal-forced" ? "force" : "release",
        tick: override.tick, ordinal: override.ordinal },
      sameValueForce: repeated?.statementSite && { tick: repeated.tick, ordinal: repeated.ordinal,
        file: repeated.statementSite.file, line: repeated.statementSite.line } };
  };
  for (const cause of exactForces.values()) causes.set(cause.signal, cause);
  const rootCause = exactForces.size ? undefined : await contention();
  const conflicts = rootCause ? [rootCause] : [...exactForces.values()];
  if (conflicts.some(cause => cause.continuousDrivers) && context.sourceMatch !== "mismatched" &&
      !context.runtimeMismatches?.length && (!context.selectedTransition || selectedSamples)) {
    // A later change in this same slot may undo the input change. Use only
    // the samples up to the selected sequence number, for each resolved bit.
    const inputs = context.selectedTransition && selectedSamples
      ? selectedSamples.observations.map(point => {
          // Keep preceding ticks for delayed switches. Only this slot must
          // be cut back to the selected callback's event sequence.
          const prior = firstSampleAtOrAfter(point.history, tick);
          return {
            ...point, history: [...point.history.slice(0, prior), ...point.cursorSamples.events],
            initial: prior ? point.initial : point.cursorSamples.initial,
            historyTruncated: point.cursorSamples.truncated || point.historyTruncated,
          };
        })
      : context.observations;
    linkDriverInputs(trace, { scale: context.scale, observations: inputs,
      driverInputWrites: context.driverInputWrites }, conflicts, false);
  }
  if (exactForces.size && exactForces.size === selectedBits.length) {
    // All requested X bits have recorded causes.
  } else if (rootCause) {
    causes.set(rootCause.signal, rootCause);
  } else if (context.selectedTransition && !/[x?]/.test(context.selectedTransition.value)) {
    gaps.add("No X is observed at the selected point.");
  } else if ((orderedForce || heldForces.size > 0 && heldForces.size === selectedBits.length) && rootPath && rootRange) {
    // For a selected change, later changes in the same tick belong to other waveform states.
    const statementEvents = context.selectedTransition
      ? slotEvents.filter(event => nextChange === undefined || event.ordinal < nextChange.ordinal)
      : rootEvents;
    for (const bit of selectedBits) {
      if (exactForces.has(bit)) continue;
      const signal = root.width > 1 ? `${storagePath}[${bit}]` : rootPath;
      const held = heldForces.get(bit);
      const forceTick = held?.tick ?? tick;
      const ordinal = held?.ordinal ?? orderedForce?.ordinal;
      if (ordinal === undefined) continue;
      const changed = statementEvents.find(event => event.ordinal === ordinal - 1 &&
        event.tick === forceTick && event.kind === "signal-value-changed");
      const entry = changed && statementEvents.find(event =>
        event.ordinal === changed.ordinal - 1 && event.tick === forceTick);
      let sameValueForce: Cause["sameValueForce"];
      for (let index = statementEvents.length - 1; index > 0; index--) {
        const callback = statementEvents[index];
        const entry = statementEvents[index - 1];
        if (entry.ordinal <= ordinal) break;
        if (callback.kind !== "signal-forced" || entry.kind !== "force-entered" ||
            callback.ordinal !== entry.ordinal + 1 || callback.tick !== entry.tick ||
            callback.value !== entry.targetValueAtEntry ||
            !entry.rhsSample || !entry.statementSite) continue;
        const selection = !entry.statementSelection?.packedPrefix && overrideRange(entry.statementSelection, rootRange);
        if (!selection || bit < Math.min(...selection) || bit > Math.max(...selection) ||
            entry.rhsSample.length !== Math.abs(selection[0] - selection[1]) + 1 ||
            sliceTraceBits(entry.rhsSample, selection, bit, bit) !== "x" ||
            sliceTraceBits(callback.value ?? "", rootRange, bit, bit) !== "x") continue;
        sameValueForce = { tick: entry.tick, ordinal: entry.ordinal,
          file: entry.statementSite.file, line: entry.statementSite.line };
        break;
      }
      const range: PackedRange = root.projected ? [bit, bit] : selectedRange ?? rootRange;
      const declarationTick = root.cursorSamples.events.at(-1)?.tick ?? root.cursorSamples.initial?.tick ?? tick;
      const declaration = root.width > 1 || root.projected && declarationTick !== forceTick ? {
        signal: `${storagePath}[${rootRange.join(":")}]`,
        tick: declarationTick,
        value: root.projected ? undefined : root.value,
      } : undefined;
      causes.set(signal, { signal, tick: forceTick, value: "x",
        callbackOrdinal: changed?.ordinal, forceEntry: recordedForceSite(entry),
        changeOrder: held?.order ?? context.selectedTransition?.orderAtTick ?? (root.projected ? undefined : rootOrder),
        outputBits: root.width > 1 ? [bit] : undefined,
        reason: "forcedX", evidence: "settledExpression",
        recordedOverride: { kind: "force", tick: forceTick, ordinal },
        sameValueForce, declaration, reportRanges: declaration ? [range] : undefined });
    }
  } else if (selectedValue && !/[x?]/.test(selectedValue)) {
    gaps.add("No X is observed at the selected point.");
  } else if (tick === "0" && selectedBits.length && selectedBits.every(bit =>
      rootWriters.some(site => site.primitive?.bidirectional && site.primitive.delayed &&
        (!site.targetRange || bit >= Math.min(...site.targetRange) && bit <= Math.max(...site.targetRange))))) {
    // A delayed pass device can still be settling when the first dump
    // sample is taken. Its static connectivity alone cannot prove a cause.
    gaps.add("Startup X on a delayed switch net requires recorded driver and control evidence.");
  } else if (orderedSlot) {
    await temporalCandidates();
    gaps.add("The selected X requires transition-level evidence.");
  } else if (endOfTick && selectedValue === undefined) {
    gaps.add("The end-of-tick value is unavailable.");
  } else if (selectedValue?.includes("?") && !selectedValue.includes("x")) {
    // Coverage is reported separately by the full declaration query.
  } else if (!root || !selectedValue?.includes("x")) {
    gaps.add("No X is observed at the selected point.");
  } else {
    type Demand = { id: number; bit?: number; outputBit?: number; selection?: ReportSelection };
    const pending: Demand[] = [];
    const seen = new Set<string>();
    const enqueue = (demand: Demand) => {
      const key = JSON.stringify([demand.id, demand.bit, demand.outputBit, demand.selection]);
      if (seen.has(key)) return;
      seen.add(key);
      pending.push(demand);
    };
    if (root.width > 1) {
      for (const bit of selectedBits) {
        if (!exactForces.has(bit)) enqueue({ id: trace.root, bit, outputBit: bit });
      }
    } else {
      enqueue({ id: trace.root, bit: root.bit, outputBit: root.bit });
    }
    const entrances = new Map<string, Awaited<ReturnType<typeof firstUnknown>>>();
    const gatePins = new Map<number, Map<number, Assignment>>();
    const incomplete = new Set(trace.frontier.map(item => item.signal));
    for (const [id, writers] of drivers) {
      if (incomplete.has(id)) continue;
      const pins = gateDriversByBit(writers);
      if (pins) gatePins.set(id, pins);
    }
    const evaluations = new Map<Assignment, {
      observed: Map<AssignmentValue, string>;
      value: ReturnType<typeof evaluateTraceValue>;
      unavailable: Set<string>;
    }>();
    for (const { id, bit, outputBit, selection } of pending) {
      operation.throwIfAborted();
      const point = observations.get(id);
      const name = point?.waveformSignal ?? names.get(id) ?? String(id);
      const value = sampledBit(id, bit);
      const writers = drivers.get(id) ?? [];
      const pin = bit === undefined ? undefined : gatePins.get(id)?.get(bit);
      const assignment = pin ?? (writers.length === 1 ? writers[0]
        : id === trace.root && selectedSamples && observedUnforced ? rootStatement : undefined);
      if (classifications && assignment?.wordRead && value?.includes("x")) {
        const cause = await memoryCause(id, name, bit, assignment);
        if (cause) {
          const key = JSON.stringify([cause.signal, cause.tick, undefined, cause.value]);
          causes.set(key, cause);
          continue;
        }
      }
      const local = classifications && value === "x" &&
        writers.some(writer => writer.kind === "force" || writer.value?.op === "conditional" ||
          writer.value?.op === "literal" || writer.value?.op === "fillUnknown")
        ? await localXReason(id, bit, writers) : undefined;
      if (!local && point && assignment && combinationalDrive(assignment) && assignment.value &&
          !assignment.hasUnresolvedOperands && !assignment.guards?.length &&
          assignment.targets.length === 1 && (!assignment.targetRange || pin) && !assignment.targetElementIndex) {
        const [left, right] = pin?.targetRange ?? rangeOf(id)!;
        const width = Math.abs(left - right) + 1;
        let evaluation = evaluations.get(assignment);
        if (!evaluation) {
          const observed = new Map<AssignmentValue, string>();
          const unavailable = new Set<string>();
          const value = evaluateTraceValue(assignment.value, width, id => operandWithCoverage(id, unavailable), (expression, bits) => {
            if (bits !== undefined) observed.set(expression, bits);
          });
          evaluation = { observed, value, unavailable };
          evaluations.set(assignment, evaluation);
        }
        const expression = assignment.value;
        const indexed = expression.op === "bitSelect" || expression.op === "indexedPartSelect" ? expression : undefined;
        const packed = expression.op === "packedIndexedSelect" || expression.op === "packedPartSelect" ? expression : undefined;
        const arithmetic = expression.op === "binary" && isTraceArithmetic(expression.args[0]) ? expression : undefined;
        const selectsBit = width === 1 && (expression.op === "select" || expression.op === "slice");
        let slot = bit === undefined
          ? (indexed || packed || arithmetic || selectsBit || assignment.kind === "primitive" ? 0 : undefined)
          : Math.abs(bit - right);
        let { observed, value: evaluated } = evaluation;
        let unavailable = evaluation.unavailable;
        if (!evaluated && (slot !== undefined || width === 1)) {
          observed = new Map();
          const laneUnavailable = new Set<string>();
          evaluated = evaluateRecordedLane(assignment, width, slot ?? 0, observed, laneUnavailable);
          if (laneUnavailable.size) unavailable = laneUnavailable;
          if (evaluated) slot ??= 0;
        }
        const result = slot === undefined ? evaluated?.bits : evaluated?.bits.at(-1 - slot);
        if (!evaluated || result !== value) {
          if (unavailable.size) {
            for (const gap of unavailable) gaps.add(gap);
          } else {
            gaps.add(name);
          }
          continue;
        }
        if (arithmetic) for (const input of evaluated.inputs) retainDeclaration(input);
        let zeroDivisor = false;
        const explainZeroDivisor = (operator: "divide" | "modulo") => {
          zeroDivisor = true;
          selectionGaps.add(`${name}: ${operator === "divide" ? "division" : "remainder"} by zero`);
        };
        function followUnknownIndex(selector: AssignmentValue, bits: string, samples: Map<AssignmentValue, string>) {
          let found = false;
          let incomplete = false;
          for (let offset = 0; offset < bits.length; offset++) {
            if (!/[xz]/.test(bits.at(-1 - offset)!)) continue;
            const reads = dependencies({ ...assignment!, value: selector }, offset,
              node => evaluateTraceValue(node, undefined, operand), bits.length, undefined, {
                visit(node, slot, width) {
                  const value = samples.get(node);
                  return value?.length !== width || /[xz]/.test(value.at(-1 - slot) ?? "x");
                },
                value(node, width) {
                  const value = samples.get(node);
                  return value?.length === width ? value : undefined;
                },
                zeroDivisor: explainZeroDivisor,
                read() {},
              });
            if (!reads) {
              incomplete = true;
              continue;
            }
            for (const [input, indices] of reads) {
              for (const index of indices) {
                const sample = sampledBit(input, index);
                if (!/[xz]/.test(sample ?? "")) continue;
                found = true;
                if (declarationView && sample === "z") continue;
                enqueue({ id: input, bit: observations.get(input)?.width === 1 ? undefined : index,
                  outputBit, selection: "declaration" });
              }
            }
          }
          return { found, incomplete };
        }
        if (packed) {
          const selectors = packed.op === "packedIndexedSelect" ? packed.args[1] : [...packed.args[1], packed.args[3]];
          const samples = new Map(selectors.map(selector => {
            const observed = new Map<AssignmentValue, string>();
            const value = evaluateTraceValue(selector, undefined, operand, (node, bits) => {
              if (bits !== undefined) observed.set(node, bits);
            });
            return [selector, { value, observed }] as const;
          }));
          const read = (selector: AssignmentValue) => samples.get(selector)?.value;
          const part = packed.op === "packedPartSelect" ? resolvePackedPartSelection(packed, read) : undefined;
          const coordinate = packed.op === "packedIndexedSelect" ? resolvePackedSelection(packed, read) : undefined;
          const valid = coordinate?.range || part && !part.empty &&
            slot! >= part.after && slot! < part.after + Math.abs(part.range[0] - part.range[1]) + 1;
          if (!valid) {
            const prefix = packed.args[1];
            const dimensions = packed.args[2];
            const outside = dimensions && prefix.some((selector, index) => {
              const sample = read(selector);
              const value = sample && traceInteger(sample.bits, sample.signed);
              const bounds = dimensions[index];
              return value !== undefined && bounds &&
                (value < BigInt(Math.min(...bounds)) || value > BigInt(Math.max(...bounds)));
            });
            let found = false;
            let incomplete = false;
            let unknown = false;
            if (!outside) {
              for (const [selector, { value: index, observed }] of samples) {
                if (!index) {
                  incomplete = true;
                  continue;
                }
                if (!/[xz]/.test(index.bits)) continue;
                unknown = true;
                const result = followUnknownIndex(selector, index.bits, observed);
                found ||= result.found;
                incomplete ||= result.incomplete;
              }
            }
            if (incomplete || unknown && !found && !zeroDivisor) selectionGaps.add(`${name}: unresolved index`);
            else if (!unknown) selectionGaps.add(`${name}: index outside the declared range`);
            retainDeclaration(packed.args[0]);
            continue;
          }
        }
        if (indexed) {
          const [data, selector] = indexed.args;
          const indexSamples = new Map<AssignmentValue, string>();
          const index = evaluateTraceValue(selector, undefined, operand, (expression, bits) => {
            if (bits !== undefined) indexSamples.set(expression, bits);
          });
          for (const input of index?.inputs ?? []) retainDeclaration(input);
          const dataRange = rangeOf(data);
          const part = indexed.op === "bitSelect" ? { width: 1, ascendingIndices: true } : indexed.args[2];
          const window = index && dataRange && partSelectWindow(dataRange, index, part);
          const unknownIndex = !!index && /[xz]/.test(index.bits);
          if (!window || window.empty || slot! < window.after || slot! >= part.width - window.before) {
            if (unknownIndex && index) {
              const { found, incomplete } = followUnknownIndex(selector, index.bits, indexSamples);
              if (incomplete || (!found && !zeroDivisor))
                selectionGaps.add(`${name}: unresolved index`);
            } else {
              selectionGaps.add(`${name}: ${!window || unknownIndex ? "unresolved index" : "index outside the declared range"}`);
            }
            // Verdi's report retains the data declaration in this case.
            // It has no bit-level evidence when the selection is invalid.
            retainDeclaration(data);
            continue;
          }
        }
        if (slot === undefined) {
          let hasInputs = false;
          for (const input of evaluated.inputs) {
            if (!/[xz]/.test(sampledBit(input, undefined) ?? "")) continue;
            const inputPoint = observations.get(input);
            if (inputPoint?.width !== 1) {
              gaps.add(inputPoint?.waveformSignal ?? name);
            } else {
              enqueue({ id: input, outputBit });
            }
            hasInputs = true;
          }
          if (hasInputs) continue;
        } else {
          let unresolvedSelector = false;
          const selections = new Map<string, (ReportSelection | undefined)[]>();
          const reads = dependencies(assignment, slot, (selector, use) => {
            const sample = evaluateTraceValue(selector, undefined, operand);
            unresolvedSelector ||= !sample ||
              ((use === "index" || use === "packedIndex") && /[xz]/.test(sample.bits));
            return sample;
          }, width, undefined, {
            visit(expression, offset, expressionWidth) {
              const bits = observed.get(expression);
              // Require the evaluator and dependency walk to agree on the context width.
              return bits?.length !== expressionWidth || /[xz]/.test(bits.at(-1 - offset) ?? "x");
            },
            value(expression, expressionWidth) {
              const bits = observed.get(expression);
              return bits?.length === expressionWidth ? bits : undefined;
            },
            zeroDivisor: explainZeroDivisor,
            read(signal, index, selection) {
              const key = signal + ":" + index;
              const existing = selections.get(key) ?? [];
              existing.push(selection);
              selections.set(key, existing);
            },
          });
          if (!reads || unresolvedSelector) {
            gaps.add(name);
            continue;
          }
          let hasInputs = false;
          for (const [input, indices] of reads) {
            for (const index of indices) {
              if (!/[xz]/.test(sampledBit(input, index) ?? "")) continue;
              for (const sourceSelection of selections.get(input + ":" + index) ?? [undefined])
                enqueue({ id: input, bit: observations.get(input)?.width === 1 ? undefined : index, outputBit,
                  selection: sourceSelection ?? (arithmetic || selection === "declaration" ? "declaration" : undefined) });
              hasInputs = true;
            }
          }
          if (hasInputs || zeroDivisor) continue;
        }
      } else if (!local && writers.some(writer => writer.inputs.length || writer.kind === "continuous")) {
        const first = point?.initial ?? point?.history[0];
        const startup = first?.tick === "0" && first.value === point.value && !point.historyTruncated &&
          point.history.length === (point.initial ? 0 : 1);
        if (!startup || (!startupStorage(id, writers) && !await contendedBus(id, writers))) {
          gaps.add(name);
          continue;
        }
      }

      if (!point?.waveformSignal || !value) {
        gaps.add(name);
        continue;
      }
      const descriptor = recordedBitSignal(point, bit, context.waveformFragments);
      const partial = bit === undefined ? undefined : sampleFragment(id, bit);
      const path = descriptor ? descriptor.scope + "." + label(descriptor)
        : bit === undefined || point.bit === bit ? point.waveformSignal
          : `${declaredSignalName(point.waveformSignal)}[${bit}]`;
      // Use the most recent entry into the held X run, even when the output changed earlier.
      const state = value === "z" ? "z" : "x";
      const entranceKey = JSON.stringify([path, descriptor?.id, descriptor?.bitOffset, state]);
      if (!viewer && !entrances.has(entranceKey))
        entrances.set(entranceKey, capturedXEntry(point, bit, state));
      if (viewer && !entrances.has(entranceKey)) {
        let entrance: Awaited<ReturnType<typeof firstUnknown>> = null;
        const limit = selectedSamples ? observedChangeCount(partial ?? point, point.bit === bit ? undefined : bit) : undefined;
        for await (const event of unknownOnsets(viewer, descriptor ?? path, undefined, tick, operation, undefined, state,
          limit !== undefined || point.projected || bit !== undefined)) {
          if (limit !== undefined && event.tick === tick && event.changeOrder !== undefined &&
              event.changeOrder > limit) break;
          entrance = event;
        }
        entrances.set(entranceKey, entrance);
      }
      const entrance = entrances.get(entranceKey);
      if (!entrance) {
        gaps.add(name);
        continue;
      }
      if (local?.inputIds?.some(input => {
        const samples = observations.get(input)?.cursorSamples;
        const current = samples?.events.at(-1) ?? samples?.initial;
        return !current || samples?.truncated || BigInt(current.tick) > BigInt(entrance.tick);
      }) || (local?.reason === "forcedX" && !/^[01]+$/.test(entrance.previous ?? ""))) {
        gaps.add(name);
        continue;
      }
      const signalEvents = bit === undefined && id === trace.root && !context.selectedTransition
        ? recordedEvents.filter(event => event.instance + "." + event.signal === name) : [];
      const overrides = signalEvents.filter(event => event.kind === "signal-forced" || event.kind === "signal-released");
      const onsetOverrides = overrides.filter(event => event.tick === entrance.tick);
      const onsetChanges = signalEvents.filter(event => event.kind === "signal-value-changed" && event.tick === entrance.tick);
      const forced = onsetOverrides.length === 1 && onsetOverrides[0].kind === "signal-forced" &&
        onsetOverrides[0].value === entrance.value && onsetChanges.length === 1 &&
        onsetChanges[0].value === entrance.value;
      const latest = overrides.at(-1);
      const recordedOverride: Cause["recordedOverride"] = latest && {
        kind: latest.kind === "signal-forced" ? "force" : "release",
        tick: latest.tick,
        ordinal: latest.ordinal,
      };
      const sameValueEntry = forced && latest?.kind === "signal-released" && coverageStart !== undefined
        ? signalEvents.findLast(event => event.kind === "assignment-entered" &&
          event.ordinal > latest.ordinal && event.writeKind === "blocking" &&
          event.statementSelection?.wholeWidth === 1 && event.targetValueAtEntry === "x" &&
          event.rhsSample === "x" && event.statementSite && !event.statementSite.ambiguous)
        : undefined;
      if (!forced && !local && classifications && writers.some(writer => writer.kind === "force"))
        selectionGaps.add(`${name}: force activation is not established by the recorded evidence`);
      const dimensions = partial && coverageBySignal.get(id)?.dimensions;
      const waveformCoordinate = descriptor?.sourceWidth && descriptor.sourceWidth > 1
        ? context.waveformCoordinates?.[id + ":" + (bit ?? point.bit ?? "")] ??
          (dimensions && bit !== undefined
            ? coordinateEndpoint(point.waveformSignal, dimensions, [packedCoordinatesAtOffset(dimensions, bit)])
            : undefined)
        : undefined;
      const waveformSelection = descriptor?.sourceWidth && descriptor.sourceWidth > 1 && descriptor.bitOffset !== undefined
        ? path.replace(/\[(-?\d+)\]$/, "[$1:$1]") : undefined;
      const origin = forced ? undefined : local ?? await reasonAt(id, entrance, bit);
      const forceChange = forced && onsetChanges[0].ordinal + 1 === onsetOverrides[0].ordinal
        ? onsetChanges[0] : undefined;
      const forceEntry = forceChange && signalEvents.find(event =>
        event.ordinal === forceChange.ordinal - 1 && event.tick === forceChange.tick &&
        event.targetValueAtEntry === entrance.previous && event.rhsSample === entrance.value);
      const cause: LocatedCause = { signal: path, waveformCoordinate, waveformSelection, tick: entrance.tick, value: entrance.value,
        changeOrder: entrance.changeOrder, evidence: "settledExpression",
        reason: forced ? "forcedX" : origin?.reason, possibleAssignment: origin?.possibleAssignment,
        callbackOrdinal: forceChange?.ordinal, forceEntry: recordedForceSite(forceEntry),
        recordedOverride,
        sameValueAssignment: sameValueEntry?.statementSite && {
          tick: sameValueEntry.tick, ordinal: sameValueEntry.ordinal,
          file: sameValueEntry.statementSite.file, line: sameValueEntry.statementSite.line,
        } };
      const fragment = bit === undefined ? undefined : context.waveformFragments?.[id]?.find(piece =>
        piece.signal.id === descriptor?.id && bit >= piece.offset && bit < piece.offset + piece.signal.width);
      const storage = fragment?.signal ?? point.recordedSignal;
      const sourceRange = fragment
        ? [fragment.offset + fragment.signal.width - 1, fragment.offset] as const : point.range;
      const recordedRange = storage && tracePackedSelection({ ...storage, packedRange: undefined }).range;
      const displayRange = recordedRange ?? sourceRange;
      if (bit !== undefined && sourceRange && displayRange && sourceRange[0] !== sourceRange[1] &&
          !(partial ?? point).cursorSamples.truncated) {
        const { events, initial } = (partial ?? point).cursorSamples;
        const change = (fragment && !partial && events.some(sample => sample.recordedEvent)
          ? events.findLast(sample => sample.recordedEvent?.id === storage?.id) : events.at(-1)) ?? initial;
        if (change?.value !== undefined && BigInt(change.tick) >= BigInt(entrance.tick)) {
          const base = fragment ? [fragment.signal.scope, declaredSignalName(fragment.signal.name)].filter(Boolean).join(".")
            : point.bit === undefined ? declaredSignalName(point.waveformSignal)
            : point.waveformSignal.replace(/\[-?\d+\]$/, "");
          const value = fragment && !partial
            ? sliceTraceBits(change.value, point.range, sourceRange[0], sourceRange[1])
            : point.projected ? undefined : change.value;
          cause.declaration = {
            signal: `${base}[${displayRange.join(":")}]`,
            tick: change.tick,
            value,
          };
        }
      }
      const key = JSON.stringify([path, entrance.tick, entrance.changeOrder, entrance.value]);
      const result = causes.get(key) ?? cause;
      if (cause.declaration && sourceRange && displayRange && bit !== undefined) {
        const reported = selection === "declaration" ? sourceRange
          : root.width === 1 || selectedRange ? [bit, bit] as const : selection ?? sourceRange;
        const displayIndex = (index: number) => {
          const clipped = Math.min(Math.max(index, Math.min(...sourceRange)), Math.max(...sourceRange));
          return displayRange[1] + Math.abs(clipped - sourceRange[1]) *
          (displayRange[0] >= displayRange[1] ? 1 : -1);
        };
        const compatible = Math.abs(displayRange[0] - displayRange[1]) === Math.abs(sourceRange[0] - sourceRange[1]);
        const display = compatible ? [displayIndex(reported[0]), displayIndex(reported[1])] as const : reported;
        result.reportRanges ??= [];
        if (!result.reportRanges.some(([left, right]) => left === display[0] && right === display[1]))
          result.reportRanges.push(display);
      }
      if (outputBit !== undefined) {
        result.outputBits ??= [];
        if (!result.outputBits.includes(outputBit)) result.outputBits.push(outputBit);
      }
      causes.set(key, result);
    }
    if (gaps.size && !laneSample) await temporalCandidates();
    if (declarationView && !laneSample && root.width > 1 && selectedValue.length > 1) {
      // The native declaration report retains the requested span through
      // lane-aligned vector expressions, even across a masked operand.
      // Only the independent, pruned bit walk supplies source events.
      const range = selectedRange ?? rangeOf(trace.root)!;
      const rootRange = rangeOf(trace.root)!;
      const condition = (expression: AssignmentValue) => evaluateTraceValue(expression, undefined, operand);
      const pending = new Set([trace.root]);
      const sources: CauseRow[] = [];
      let supported = true;
      for (const id of pending) {
        operation.throwIfAborted();
        const point = observations.get(id);
        const bounds = rangeOf(id);
        if (!point?.value || bounds?.[0] !== rootRange[0] || bounds[1] !== rootRange[1]) {
          supported = false;
          break;
        }
        const assignments = drivers.get(id) ?? [];
        if (assignments.some(assignment => assignment.kind === "continuous" || assignment.inputs.length)) {
          const [assignment] = assignments;
          if (assignments.length !== 1 || assignment.kind !== "continuous" || !assignment.value ||
              assignment.hasUnresolvedOperands || assignment.guards?.length || assignment.targets.length !== 1 ||
              assignment.targetRange || assignment.targetElementIndex || assignment.targetIndex ||
              !alignedReportExpression(assignment.value, expression => condition(expression)?.bits)) {
            supported = false;
            break;
          }
          const [left, right] = range;
          const step = left <= right ? 1 : -1;
          for (let bit = left; ; bit += step) {
            const inputs = dependencies(assignment, Math.abs(bit - rootRange[1]), condition, root.width);
            if (!inputs || [...inputs.values()].some(indices => indices.size !== 1 || !indices.has(bit))) {
              supported = false;
              break;
            }
            for (const input of inputs.keys()) pending.add(input);
            if (bit === right) break;
          }
          if (!supported) break;
          continue;
        }
        const value = sliceTraceBits(point.value, bounds, ...range);
        const samples = point.cursorSamples;
        const change = samples.events.at(-1) ?? samples.initial;
        if (!point.waveformSignal || !value?.includes("x") || !change || samples.truncated) continue;
        const base = declaredSignalName(point.waveformSignal);
        sources.push({
          signal: `${base}[${range.join(":")}]`, tick: change.tick, value,
          declaration: { signal: `${base}[${bounds.join(":")}]`, tick: change.tick, value: point.value },
          evidence: "declarationRange",
        });
      }
      if (supported) {
        for (const source of sources) {
          const members = [...causes.values()].filter(cause => cause.declaration?.signal === source.declaration?.signal);
          if (members.length) {
            for (const member of members) member.reportRanges = [range];
          } else {
            rangeOnly.push(source);
          }
        }
      }
    }
  }
  for (const gap of selectionGaps) gaps.add(gap);
  if (!causes.size && !gaps.size) gaps.add("No terminal cause was resolved.");
  return {
    rangeOnly,
    causes: [...causes.values()].sort(compareCauses),
    gaps: [...gaps],
  };
}

function causesByDeclaration(causes: LocatedCause[], rangeOnly: CauseRow[]): CauseRow[] {
  const groups = new Map<string, {
    declaration: NonNullable<Cause["declaration"]>;
    spans: { lo: number; hi: number; members: Set<Cause> }[];
  }>();
  const rows: CauseRow[] = [];
  for (const { reportRanges, ...cause } of causes) {
    const declaration = cause.declaration;
    if (!declaration || !reportRanges?.length) {
      rows.push(cause);
      continue;
    }
    const key = JSON.stringify([declaration.signal, declaration.tick, declaration.value]);
    const group = groups.get(key) ?? { declaration, spans: [] };
    for (const [left, right] of reportRanges) {
      group.spans.push({ lo: Math.min(left, right), hi: Math.max(left, right), members: new Set([cause]) });
    }
    groups.set(key, group);
  }
  for (const { declaration, spans } of groups.values()) {
    const [, left, right] = /\[(-?\d+):(-?\d+)\]$/.exec(declaration.signal)!;
    const declarationRange = [Number(left), Number(right)] as const;
    const joined: typeof spans = [];
    for (const span of spans.sort((a, b) => a.lo - b.lo)) {
      const last = joined.at(-1);
      if (last && span.lo <= last.hi + 1) {
        last.hi = Math.max(last.hi, span.hi);
        for (const cause of span.members) last.members.add(cause);
      } else joined.push(span);
    }
    const base = declaredSignalName(declaration.signal);
    for (const { lo, hi, members: membersSet } of joined) {
      const [first, last] = declarationRange[0] >= declarationRange[1] ? [hi, lo] : [lo, hi];
      const signal = base + (lo === hi ? `[${lo}]` : `[${first}:${last}]`);
      const members = [...membersSet].sort((a, b) => BigInt(a.tick) === BigInt(b.tick)
        ? (b.changeOrder ?? 0) - (a.changeOrder ?? 0) : BigInt(a.tick) > BigInt(b.tick) ? -1 : 1);
      const value = declaration.value && sliceTraceBits(declaration.value, declarationRange, first, last);
      const outputBits = [...new Set(members.flatMap(cause => cause.outputBits ?? []))].sort((a, b) => b - a);
      const recordedOverride = members[0].recordedOverride;
      const repeatedForce = members[0].sameValueForce;
      rows.push({ signal, tick: declaration.tick, value: value ?? members[0].value,
        evidence: members[0].evidence, outputBits, members,
        continuousDrivers: members.length === 1 ? members[0].continuousDrivers : undefined,
        driverInputs: members.length === 1 ? members[0].driverInputs : undefined,
        switchRoutes: members.length === 1 ? members[0].switchRoutes : undefined,
        recordedOverride: recordedOverride && members.every(member =>
          member.recordedOverride?.ordinal === recordedOverride.ordinal) ? recordedOverride : undefined,
        sameValueForce: repeatedForce && members.every(member =>
          member.sameValueForce?.ordinal === repeatedForce.ordinal) ? repeatedForce : undefined,
        reason: members.every(member => member.reason === members[0].reason) ? members[0].reason : undefined });
    }
  }
  for (const range of rangeOnly) {
    if (!rows.some(row => row.signal === range.signal && row.tick === range.tick))
      rows.push(range);
  }
  return rows.sort((a, b) => a.tick === b.tick ? a.signal.localeCompare(b.signal)
    : BigInt(a.tick) > BigInt(b.tick) ? -1 : 1);
}

export async function contentionByTimeRange(
  viewer: AnalysisView,
  args: Record<string, unknown>,
  source: ((signal: string, position: UnknownOnsetPosition) => Promise<Trace>) | ReturnType<typeof liveContentionWindow>,
  operation: AbortSignal,
  readDriverEvidence?: (signal: string, from: string, to: string) => ReturnType<typeof readExecutionEvidence>,
) {
  const { signal, from, to, resumeFrom } = args;
  const lower = parseWaveTick(from);
  const upper = parseWaveTick(to);
  const limit = args.maxOnsets ?? 16;
  if (typeof signal !== "string" || !signal.trim() ||
      typeof from !== "string" || lower === undefined || typeof to !== "string" || upper === undefined)
    throw Error("Specify a dumped signal and exact start and end ticks.");
  const live = typeof source === "function" ? undefined : source;
  const fileStart = BigInt(live?.start ?? viewer.meta.start);
  if (lower < fileStart || upper > BigInt(live?.end ?? viewer.meta.end) || upper < lower)
    throw Error(live ? `Choose a range within the retained live ticks ${live.start}–${live.end}.`
      : "The contention range is outside the waveform or reversed.");
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 32)
    throw Error("Specify 1–32 X onsets per page.");
  type ContentionPosition = UnknownOnsetPosition & { driverSample?: true };
  let resume: ContentionPosition | undefined;
  if (resumeFrom !== undefined) {
    const position = resumeFrom as Partial<ContentionPosition> | null;
    if (!position || typeof position.tick !== "string" || parseWaveTick(position.tick) === undefined ||
        (position.changeOrder !== undefined && (!Number.isSafeInteger(position.changeOrder) || position.changeOrder < 1)) ||
        (position.driverSample !== undefined && (position.driverSample !== true || position.changeOrder !== undefined)))
      throw Error("Use the next onset position from the previous page.");
    resume = { tick: String(BigInt(position.tick)), changeOrder: position.changeOrder, driverSample: position.driverSample };
    if (BigInt(resume.tick) < lower || BigInt(resume.tick) > upper)
      throw Error("Unknown search position outside its time range.");
  }
  const descriptor = await findSignal(viewer.backend, signal, ".");
  if (!descriptor.supported || descriptor.real) throw Error("Choose a dumped digital signal.");
  const selection = [descriptor.scope, label({ ...descriptor, displayName: undefined })].filter(Boolean).join(".");
  const { range, bit: selectedBit } = tracePackedSelection(descriptor);
  if (descriptor.width > 1 && (!range || Math.abs(range[0] - range[1]) + 1 !== descriptor.width))
    throw Error("Select a dumped bit or a vector with a known index range.");
  const base = declaredSignalName(selection);
  const projected = descriptor.bitOffset !== undefined;
  const part = tracePartSelection(signal, descriptor);
  const firstOffset = range && part ? Math.abs(part[0] - range[0]) : 0;
  const lastOffset = range && part ? Math.abs(part[1] - range[0]) : descriptor.width - 1;
  const selected = (offset: number) => firstOffset <= offset && offset <= lastOffset;
  const recordingSignal = projected ? selection.replace(/\[-?\d+\]$/, "") : base;
  const fullWidth = projected ? descriptor.sourceWidth : descriptor.width;
  const storage = projected && fullWidth ? { ...descriptor, width: fullWidth, bitOffset: undefined } : descriptor;
  const selectedOffset = projected && range && selectedBit !== undefined ? Math.abs(range[0] - selectedBit) : undefined;
  const ordered = !!live || viewer.meta.supportsOrderedHistory === true;
  if (live && (live.history.seed.value.length !== fullWidth || projected && selectedOffset === undefined))
    throw Error("The live signal does not match the selected declaration.");
  const read = (signal: typeof descriptor, start: bigint, end: bigint) =>
    live ? live.read(start, end) : readSignalEvents(viewer, signal, start, end, operation, ordered);
  async function observe(position: UnknownOnsetPosition): Promise<Trace & { captured?: CapturedWindow }> {
    if (typeof source === "function") return source(selection, position);
    const point = source.at(position.tick, position.changeOrder);
    if (!point) throw Error("The selected change does not align with live value callbacks.");
    return point;
  }
  const incidents: (Cause & { carriedIntoRangeAt?: string })[] = [];
  const indeterminateSwitches: typeof incidents = [];
  const unresolved: { tick: string; changeOrder?: number; signals: string[]; gaps: string[] }[] = [];
  let nextOnset: ContentionPosition | undefined;
  let scannedOnsets = 0;
  const driverChanges: Cause[] = [];
  let driverChangeSlots = 0;
  let driverHistoryGap: string | undefined;
  const unmonitored = new Set<string>();
  const snapshots = new Map<string, DriverSnapshot>();
  let releases: ReturnType<typeof driverRecording>["samples"] | undefined;
  let onsetTick: string | undefined;
  const slotStart = new Map<string, DriverSnapshot | undefined>();
  const boundaryTick = resume ? BigInt(resume.tick) : lower;
  const samples = await driverSamples(upper);
  let sampleIndex = 0;
  if (boundaryTick > fileStart && boundaryTick <= upper) {
    let previous: string | undefined;
    let boundary: string | undefined;
    for await (const [tick, raw] of read(descriptor, boundaryTick, boundaryTick)) {
      const value = digitalValue(raw, descriptor);
      if (tick === boundaryTick) {
        boundary = value;
        break;
      }
      previous = value;
    }
    const carried = enteringBits(previous, boundary ?? previous, true);
    if (ordered) {
      // The seed is also needed when X ends at the first value change in this slot.
      const seedOnly = enteringBits(previous, previous, true);
      if (!resume) for (const signal of carried) seedOnly.delete(signal);
      if (seedOnly.size)
        await resolve({ tick: String(boundaryTick - 1n) }, seedOnly, String(boundaryTick), true);
    }
    if (!resume && carried.size)
      await resolve({ tick: String(boundaryTick - 1n) }, carried, String(boundaryTick));
  }
  const onsetEvents = read(descriptor, boundaryTick > fileStart ? boundaryTick - 1n : boundaryTick, upper);
  for await (const { tick, changeOrder, value, previous } of
    unknownOnsetsFromEvents(onsetEvents, descriptor, boundaryTick, ordered, resume, "x", true)) {
    if (resume?.driverSample && tick === resume.tick) continue;
    const pending = enteringBits(value, previous);
    if (!pending.size) continue;
    await appendDriverChanges(BigInt(tick));
    if (nextOnset) break;
    if (scannedOnsets + driverChangeSlots === limit) {
      nextOnset = { tick, changeOrder };
      break;
    }
    scannedOnsets++;
    if (onsetTick !== tick) {
      onsetTick = tick;
      slotStart.clear();
    }
    for (const signal of pending) {
      if (!slotStart.has(signal)) slotStart.set(signal, snapshots.get(signal));
    }
    await resolve({ tick, changeOrder }, pending);
  }
  if (!nextOnset) await appendDriverChanges(upper + 1n);
  let driverInputGap: string | undefined;
  if (driverChanges.some(change => change.driverDelta || change.releaseEntry)) {
    // The onset trace ends before later handoffs. Read one window for this
    // entire page, including any driver changes carried past its first tick.
    try {
      const last = driverChanges.at(-1)!;
      const observed = await observe({ tick: last.tick });
      if (observed.context && observed.context.sourceMatch !== "mismatched" && !observed.context.runtimeMismatches?.length) {
        // A clipped range or a continuation may start after the force.
        // Match the full recording by callback and lane, never by tick alone.
        const execution = observed.execution;
        if (driverChanges.some(row => row.releaseEntry && !row.precedingForce) &&
            execution?.waveformMatch === "verified" && !execution.truncated &&
            execution.observationCoverage?.status === "complete") {
          const full = driverRecording(execution.events, range);
          for (const change of driverChanges) {
            if (!change.releaseEntry || change.callbackOrdinal === undefined) continue;
            for (const [offset, release] of full.samples.get(change.callbackOrdinal) ?? []) {
              if (signalAtOffset(offset) === change.signal && release.releaseEntry.ordinal === change.releaseEntry.ordinal)
                change.precedingForce = release.precedingForce;
            }
          }
        }
        linkDriverInputs(observed, observed.context, driverChanges, true);
      }
    } catch (error) {
      operation.throwIfAborted();
      driverInputGap = error instanceof Error ? error.message : String(error);
    }
  }
  return { signal: part ? `${base}[${part[0]}:${part[1]}]` : selection,
    from, to, ordered, incidents, unresolved, scannedOnsets, nextOnset,
    ...(live?.liveSessionId && { liveSessionId: live.liveSessionId }),
    ...(driverChanges.length ? { driverChanges } : {}),
    ...(indeterminateSwitches.length ? { indeterminateSwitches } : {}), driverHistoryGap, driverInputGap };

  async function driverSamples(end: bigint) {
    if (projected && selectedOffset === undefined) return [];
    if (live?.packed) {
      // Multi-dimensional force/release selectors are resolved from the full
      // word in recordedBitCause. Driver offsets would refer to that word,
      // not the independently dumped row used for this scan.
      if (live.events.some(event => event.kind === "contention-sampled"))
        driverHistoryGap = "Packed driver samples cannot be mapped to this waveform row.";
      return [];
    }
    try {
      const evidence = await readDriverEvidence?.(recordingSignal, resume?.tick ?? from as string, to as string);
      if (!live && !evidence) return [];
      const verified = !!live || evidence?.waveformMatch === "verified";
      const mask = live?.driverChangeMask ?? evidence?.observationCoverage?.driverChangeMask;
      if (mask && verified) {
        for (let offset = 0; offset < mask.length; offset++) {
          if (mask[offset] === "0" && (projected ? offset === selectedOffset : selected(offset)))
            unmonitored.add(signalAtOffset(offset));
        }
      }
      const events = live ? live.events.filter(event =>
        BigInt(event.tick) >= boundaryTick && BigInt(event.tick) <= end) : evidence?.events ?? [];
      const complete = !!live || evidence?.observationCoverage?.status === "complete" && !evidence.truncated;
      const explicit = events.filter(event => event.kind === "contention-sampled");
      let samples = explicit;
      if (ordered && complete) {
        const slots = new Set(events.filter(isSwitchXCallback).map(event => event.tick));
        samples = events.filter(event => event.kind === "contention-sampled" || slots.has(event.tick));
      }
      if (!samples.length && !evidence?.truncated) return [];
      if (!complete)
        driverHistoryGap = "The execution recording does not cover the entire driver history in this range.";
      if (!verified || !live && !evidence?.observationCoverage) return [];
      releases = driverRecording(live?.events ?? events, range).samples;
      return samples;
    } catch (error) {
      operation.throwIfAborted();
      driverHistoryGap = error instanceof Error ? error.message : String(error);
      return [];
    }
  }

  async function appendDriverChanges(before: bigint) {
    while (sampleIndex < samples.length && BigInt(samples[sampleIndex].tick) < before) {
      const { tick } = samples[sampleIndex];
      const start = sampleIndex;
      while (sampleIndex < samples.length && samples[sampleIndex].tick === tick) sampleIndex++;
      const observations = samples.slice(start, sampleIndex);
      const explicit = observations.filter(event => event.kind === "contention-sampled");
      if (explicit.length > 1 && !ordered) {
        driverHistoryGap = `Ordered waveform history is required to confirm driver changes within tick ${tick}.`;
        continue;
      }
      const explicitOffsets = new Set(explicit.flatMap(event => driverRows(event).map(row => row.offset)));
      const candidates = observations.flatMap(sample => {
        const fromCallback = sample.kind === "signal-value-changed";
        if (fromCallback && !isSwitchXCallback(sample) ||
            !fromCallback && sample.kind !== "contention-sampled") return [];
        return driverRows(sample).flatMap(row => {
          if (projected ? row.offset !== selectedOffset : !selected(row.offset)) return [];
          if (fromCallback && explicitOffsets.has(row.offset)) return [];
          if (row.switchRoutes && !switchRouteEndsAt(row.switchRoutes, signalAtOffset(row.offset)) ||
              row.definiteContention &&
              !switchRouteEndsAt(row.definiteContention.switchRoutes, signalAtOffset(row.offset))) return [];
          const reason = recordedContentionReason(row.drivers, row.switchRoutes, row.definiteContention);
          return reason === "mixedContention" ||
            (fromCallback ? reason === "indeterminateSwitch" : reason === "busContention")
            ? [{ ...row, reason, sampleValue: sample.value, fromCallback, ordinal: sample.ordinal,
              release: releases?.get(sample.ordinal)?.get(row.offset) } as const] : [];
        });
      });
      if (!candidates.length) continue;
      const at = BigInt(tick);
      const stableBits = new Set(candidates.map(({ offset }) => offset));
      const observedValues = new Set<string>();
      const changes: (string | undefined)[] = [];
      let value: string | undefined;
      let seed: string | undefined;
      for await (const [time, raw] of read(storage, at, at)) {
        value = digitalValue(raw, storage);
        if (value !== undefined) observedValues.add(value);
        if (time < at) seed = value;
        else changes.push(value);
        for (const offset of stableBits)
          if (value?.[offset] !== "x") stableBits.delete(offset);
      }
      // A callback on a new X is reported by the onset scan.
      if (candidates.some(row => !row.fromCallback &&
          (seed === undefined || row.sampleValue !== value || !stableBits.has(row.offset))))
        driverHistoryGap = `The waveform does not confirm all uninterrupted X bits at tick ${tick}.`;
      if (seed === undefined) continue;
      type DriverOnset = { ordinal: number; changeOrder: number; snapshot: DriverSnapshot; end?: number };
      const onsetDrivers = new Map<number, DriverOnset[]>();
      const activeOnsets = new Map<number, DriverOnset>();
      if (ordered && !observations.some(isDriverOverride)) {
        const valueCallbacks = observations.filter(event => event.kind === "signal-value-changed");
        const matched = matchRecordedChanges(valueCallbacks, changes, seed, true);
        if (matched) {
          for (const offset of new Set(candidates.map(row => row.offset))) {
            if (seed[offset] !== "x" || stableBits.has(offset)) continue;
            const signal = signalAtOffset(offset);
            const snapshot = onsetTick === tick && slotStart.has(signal)
              ? slotStart.get(signal) : snapshots.get(signal);
            if (!snapshot) continue;
            const onset = { ordinal: -1, changeOrder: 0, snapshot };
            onsetDrivers.set(offset, [onset]);
            activeOnsets.set(offset, onset);
          }
          let previous = seed;
          let projectedOrder = 0;
          for (const [index, event] of matched.entries()) {
            const next = changes[index]!;
            if (selectedOffset !== undefined && previous[selectedOffset] !== next[selectedOffset]) projectedOrder++;
            for (const [offset, onset] of activeOnsets) {
              if (next[offset] !== "x") {
                onset.end = event.ordinal;
                activeOnsets.delete(offset);
              }
            }
            for (const row of driverRows(event)) {
              if (previous[row.offset] !== "x" && next[row.offset] === "x" &&
                  (!row.switchRoutes || switchRouteEndsAt(row.switchRoutes, signalAtOffset(row.offset)))) {
                const onset = { ordinal: event.ordinal, changeOrder: projected ? projectedOrder : index + 1,
                  snapshot: driverSnapshot(tick, event.ordinal, row.drivers, row.switchRoutes, row.definiteContention) };
                const episodes = onsetDrivers.get(row.offset);
                if (episodes) episodes.push(onset);
                else onsetDrivers.set(row.offset, [onset]);
                activeOnsets.set(row.offset, onset);
              }
            }
            previous = next;
          }
        }
      }
      const latest = new Map<string, DriverSnapshot>();
      const episodeSamples = new Map<DriverOnset, DriverSnapshot>();
      const totals = new Map<number, number>();
      const confirmed = [];
      for (const row of candidates) {
        const onset = row.fromCallback ? onsetDrivers.get(row.offset)?.findLast(episode =>
          row.ordinal > episode.ordinal && (episode.end === undefined || row.ordinal < episode.end)) : undefined;
        if ((!stableBits.has(row.offset) && !onset) || row.sampleValue === undefined) continue;
        // A callback can precede a sibling bit's change within the slot.
        if (row.fromCallback ? !observedValues.has(row.sampleValue) : row.sampleValue !== value) continue;
        const signal = signalAtOffset(row.offset);
        const snapshot = driverSnapshot(tick, row.ordinal, row.drivers, row.switchRoutes, row.definiteContention);
        const prior = onset ? episodeSamples.get(onset) ?? onset.snapshot : latest.get(signal) ?? snapshots.get(signal);
        if (row.fromCallback && (prior?.signature === snapshot.signature || !prior && storage.width > 1)) continue;
        if (onset) episodeSamples.set(onset, snapshot);
        if (!onset || onset.end === undefined) latest.set(signal, snapshot);
        totals.set(row.offset, (totals.get(row.offset) ?? 0) + 1);
        confirmed.push({ ...row, signal, afterChangeOrder: onset?.changeOrder,
          driverDelta: compareDriverSamples(prior, row.drivers) });
      }
      if (!confirmed.length) continue;
      if (scannedOnsets + driverChangeSlots === limit) {
        nextOnset = storage.width > 1 || confirmed.length > 1 || explicit.length > 1 ||
            confirmed.some(row => row.afterChangeOrder !== undefined)
          ? { tick, driverSample: true } : { tick };
        return;
      }
      driverChangeSlots++;
      for (const [signal, snapshot] of latest) snapshots.set(signal, snapshot);
      const orders = new Map<number, number>();
      for (const { offset, signal, drivers, switchRoutes, definiteContention, reason, afterChangeOrder, ordinal,
                   driverDelta, release } of confirmed) {
        const order = (orders.get(offset) ?? 0) + 1;
        orders.set(offset, order);
        driverChanges.push({
          signal, tick, value: "x", reason, callbackOrdinal: ordinal,
          evidence: "settledExpression", continuousDrivers: drivers, switchRoutes, driverDelta, ...release,
          ...binarySwitchEvidence(drivers, switchRoutes),
          ...(definiteContention && { definiteContention }),
          ...(afterChangeOrder !== undefined && { afterChangeOrder }),
          ...((totals.get(offset)! > 1 || explicit.length > 1 || afterChangeOrder !== undefined)
            ? { driverSampleOrder: order } : {}),
        });
      }
    }
  }

  function enteringBits(value: string | undefined, other: string | undefined, held = false) {
    const pending = new Set<string>();
    for (let offset = 0; value && offset < value.length; offset++) {
      if (!selected(offset) || value[offset] !== "x" || (other?.[offset] === "x") !== held) continue;
      pending.add(signalAtOffset(offset));
    }
    return pending;
  }

  function signalAtOffset(offset: number) {
    if (descriptor.width === 1 || !range) return selection;
    const index = range[0] + Math.sign(range[1] - range[0]) * offset;
    return `${base}[${index}]`;
  }

  async function resolve(position: UnknownOnsetPosition, pending: Set<string>, carriedIntoRangeAt?: string,
                         seedOnly = false) {
    const { tick, changeOrder } = position;
    const observation = carriedIntoRangeAt ?? tick;
    for (const signal of pending) snapshots.delete(signal);
    try {
      const observed = await observe(position);
      const result = await locateCauses(observed.captured ?? viewer, observed, tick, operation, false);
      // At a clipped start or page boundary the original X onset can be
      // several handoffs old. Restore the last verified sample of each bit.
      const carried = new Map<string, Cause>();
      const { execution, context, captured } = observed;
      const carriedEvents = captured?.events ?? (execution && !execution.truncated &&
        execution.waveformMatch === "verified" && execution.observationCoverage?.status === "complete"
          ? execution.events : undefined);
      if (carriedIntoRangeAt && carriedEvents) {
        const causes = result.causes.filter(cause => pending.has(cause.signal)).map(cause => ({ ...cause }));
        for (const change of driverHistory(carriedEvents, { causes, gaps: [] }, tick,
          captured?.driverChangeMask ?? execution?.observationCoverage?.driverChangeMask,
          captured?.wholeRoot.range ?? context?.recordedVectorRoot?.fragment.range))
          carried.set(change.signal, change);
      }
      for (const { reportRanges, ...cause } of result.causes) {
        if (!pending.has(cause.signal) || !cause.reason ||
            (carriedIntoRangeAt ? BigInt(cause.tick) > BigInt(tick) : cause.tick !== tick)) continue;
        if (descriptor.width === 1 && changeOrder !== undefined && cause.changeOrder !== changeOrder) continue;
        const last = carried.get(cause.signal) ?? cause;
        if (last.continuousDrivers)
          snapshots.set(cause.signal, driverSnapshot(last.tick, last.callbackOrdinal, last.continuousDrivers,
            last.switchRoutes, last.definiteContention));
        if (seedOnly) continue;
        if (cause.continuousDrivers && (unmonitored.has(cause.signal) || context?.onsetOnlyDriverRecording) &&
            BigInt(cause.tick) < upper)
          driverHistoryGap ??= unmonitoredHistoryGap(cause.signal);
        if (cause.reason === "busContention" || cause.reason === "mixedContention")
          incidents.push({ ...cause, carriedIntoRangeAt });
        if (cause.reason === "indeterminateSwitch") indeterminateSwitches.push({ ...cause, carriedIntoRangeAt });
        pending.delete(cause.signal);
      }
      if (!seedOnly && pending.size) {
        const gaps = changeOrder === undefined && !carriedIntoRangeAt && BigInt(tick) === fileStart
          ? result.gaps.map(gap => gap === "No X is observed at the selected point."
            ? "The first waveform sample contains X before the value settles in the initial tick." : gap)
          : result.gaps;
        unresolved.push({ tick: observation, changeOrder, signals: [...pending], gaps });
      }
    } catch (error) {
      operation.throwIfAborted();
      if (!seedOnly) unresolved.push({ tick: observation, changeOrder, signals: [...pending],
        gaps: [error instanceof Error ? error.message : String(error)] });
    }
  }
}

async function traceVectorEntries(source: AnalysisView | CapturedWindow, trace: Trace, operation: AbortSignal,
  declarationView: boolean, traceAt?: (tick: string) => Promise<Trace>) {
  const context = trace.context;
  const viewer = "backend" in source ? source : undefined;
  const captured = "wholeRoot" in source ? source : undefined;
  if (!context || context.selectedTransition || viewer && !viewer.meta.supportsEventSequence) return;
  const root = context.observations.find(point => point.signal === trace.root);
  if (!root?.value || root.width < 2 && (!root.projected || root.bit === undefined)) return;
  const events = captured?.events ?? trace.execution?.events;
  if ((events || root.projected) && !expressionEntry(trace, events ?? [])) return;
  const fragments = context.waveformFragments?.[trace.root];
  const range: PackedRange = root.projected ? [root.bit, root.bit] : root.range ?? [root.width - 1, 0];
  const selection = root.projected ? range : trace.bitSelection?.range ?? range;
  const final = sliceTraceBits(root.value, range, ...selection);
  if (!final?.includes("x")) return;
  const indexOf = (bit: number) => Math.abs(bit - range[0]);
  const step = range[0] < range[1] ? 1 : -1;
  const demanded = new Set([...final].flatMap((value, offset) => value === "x" ? [selection[0] + step * offset] : []));
  const entries = new Map<number, { tick: string; changeOrder: number }>();
  let previous = captured ? root.initial?.value : root.cursorSamples.initial?.value;
  let slot: string | undefined;
  let changeOrder = 0;
  if (!captured && (!previous || previous.length !== root.width)) return;
  for (const { tick, value } of captured ? root.history : root.cursorSamples.events) {
    if (!value || value.length !== root.width) return;
    if (tick !== slot) changeOrder = 0;
    slot = tick;
    if (previous === undefined) {
      previous = value;
      continue;
    }
    if (value === previous) continue;
    changeOrder++;
    for (const bit of demanded) {
      const index = indexOf(bit);
      if (value[index] === "x" && previous[index] !== "x") entries.set(bit, { tick, changeOrder });
    }
    previous = value;
  }
  const held = [...demanded].filter(bit => !entries.has(bit));
  if (viewer && held.length && traceAt && (root.recordedSignal || fragments?.length) &&
      BigInt(context.tick) > BigInt(viewer.meta.start)) {
    const offsets = new Map(held.map(bit => [indexOf(bit), bit]));
    const before = String(BigInt(context.tick) - 1n);
    const onsets = root.recordedSignal
      ? unknownOnsets(viewer, root.recordedSignal, undefined, before, operation, undefined, "x", true)
      : packedUnknownOnsets(viewer, root.width, fragments!.map(({ signal, offset }) => ({
        signal, offset: root.width - offset - signal.width,
      })), undefined, before, operation);
    for await (const onset of onsets) {
      for (const { offset } of onset.enteredBits ?? []) {
        const bit = offsets.get(offset);
        if (bit === undefined) continue;
        if (onset.changeOrder === undefined) entries.delete(bit);
        else entries.set(bit, { tick: onset.tick, changeOrder: onset.changeOrder });
      }
    }
  }
  // An initial X has no entry ordinal. Retain startup analysis when there
  // are no observed changes or entry events for any of the selected lanes.
  if ((!changeOrder || captured && slot !== context.tick) && !entries.size) return;
  const groups = new Map<string, Map<number, Set<number>>>();
  const gaps = new Set<string>();
  const causes = new Map<string, LocatedCause>();
  const rangeOnly: CauseRow[] = [];
  const target = (bit: number) => root.projected ? root.waveformSignal : `${declaredSignalName(root.waveformSignal)}[${bit}]`;
  for (const bit of demanded) {
    const entry = entries.get(bit);
    if (!entry) {
      gaps.add(`${target(bit)}: the X entry is outside the available ordered trace`);
      continue;
    }
    const atTick = groups.get(entry.tick) ?? new Map<number, Set<number>>();
    const bits = atTick.get(entry.changeOrder) ?? new Set<number>();
    bits.add(bit);
    atTick.set(entry.changeOrder, bits);
    groups.set(entry.tick, atTick);
  }
  for (const [tick, orders] of groups) {
    operation.throwIfAborted();
    let entryTrace: Trace;
    try {
      entryTrace = captured || tick === context.tick ? trace : await traceAt!(tick);
    } catch {
      operation.throwIfAborted();
      for (const bits of orders.values())
        for (const bit of bits) gaps.add(`${target(bit)}: the X entry could not be traced at tick ${tick}`);
      continue;
    }
    const entryContext = entryTrace.context;
    const point = entryContext?.observations.find(row => row.signal === entryTrace.root);
    const entryFragments = entryContext?.waveformFragments?.[entryTrace.root];
    const sameRecord = point && point.recordedSignal?.id === root.recordedSignal?.id &&
      point.waveformSignal === root.waveformSignal &&
      entryFragments?.length === fragments?.length && fragments?.every(({ offset, signal }, index) =>
        entryFragments?.[index].offset === offset && entryFragments[index].signal.id === signal.id) !== false &&
      point.projected === root.projected && point.bit === root.bit &&
      point.recordedSignal?.bitOffset === root.recordedSignal?.bitOffset &&
      point.width === root.width && point.range?.[0] === root.range?.[0] && point.range?.[1] === root.range?.[1];
    const sampleAt = viewer && entryContext && sameRecord
      ? await transitionSampler(viewer, entryContext, operation) : undefined;
    const indices: number[] = [];
    if (viewer && point) {
      let previous = point.cursorSamples.initial?.value;
      for (const [index, { value }] of point.cursorSamples.events.entries()) {
        if (previous !== undefined && value !== undefined && previous !== value) indices.push(index);
        previous = value;
      }
    }
    for (const [orderAtTick, bits] of orders) {
      const index = indices[orderAtTick - 1];
      const samples = captured ? captured.atChange(tick, orderAtTick) : point && sampleAt?.(point, index);
      const value = samples?.observations.find(row => row.signal === entryTrace.root)?.value;
      if (!entryContext || !point || !samples || !value || value.length !== root.width ||
          [...bits].some(bit => value[indexOf(bit)] !== "x")) {
        for (const bit of bits) gaps.add(`${target(bit)}: the X entry requires transition-level evidence`);
        continue;
      }
      const selectedTransition = { signal: point.signal, tick, orderAtTick, value };
      const result = await locateCauses(source, { ...entryTrace, context: { ...entryContext, tick, selectedTransition } },
        tick, operation, declarationView, false, { samples, bits });
      for (const gap of result.gaps) gaps.add(gap);
      rangeOnly.push(...result.rangeOnly);
      for (const cause of result.causes) {
        const key = JSON.stringify([cause.signal, cause.tick, cause.changeOrder, cause.declaration?.value]);
        const prior = causes.get(key);
        if (prior) prior.outputBits = [...new Set([...(prior.outputBits ?? []), ...(cause.outputBits ?? [])])];
        else causes.set(key, cause);
      }
    }
  }
  return { causes: [...causes.values()].sort(compareCauses), gaps: [...gaps], rangeOnly };
}

function withPartialRoot(trace: Trace): Trace {
  const context = trace.context;
  const cursorSamples = context?.partialPackedRoot;
  if (!context || !cursorSamples) return trace;
  const value = cursorSamples.truncated ? undefined : (cursorSamples.events.at(-1) ?? cursorSamples.initial)?.value;
  const observations = context.observations.map(point =>
    point.signal === trace.root ? { ...point, value, cursorSamples } : point);
  return { ...trace, context: { ...context, observations } };
}

// A selected delta change can be X even when the value at the cursor has
// settled to 0 or 1. A bit projection must ignore X on unselected lanes.
export function needsXAnalysis(trace: Trace) {
  const context = withPartialRoot(trace).context;
  const point = context?.observations.find(row => row.signal === trace.root);
  const value = context?.selectedTransition?.value ?? point?.value;
  if (context?.packedWaveformCoverage?.some(row => row.signal === trace.root && row.missingOffsets.length))
    return true;
  if (!point || !value?.includes("x")) return false;
  const selection = trace.bitSelection?.range;
  if (!selection || point.projected || value.length !== point.width) return true;
  const bits = sliceTraceBits(value, point.range ?? [point.width - 1, 0], ...selection);
  return bits?.includes("x") === true;
}

export type XEvidence = Pick<XCausePage, "causes" | "gaps" | "driverChanges">;

export function xEvidenceGaps(context: Trace["context"], replay?: LiveContext["replayMatch"]) {
  const gaps: string[] = [];
  if (context?.sourceMatch === "mismatched") gaps.push("The source build differs from the recording.");
  if (context?.runtimeMismatches?.length)
    gaps.push(`Simulation inputs differ from the recording (${context.runtimeMismatches.join(", ")}).`);
  if (replay && replay.status !== "matched") gaps.push(`Live execution replay is ${replay.status}.`);
  return gaps;
}

function recordedDriverX(event: ExecutionEvent, offset: number, signal: string): Cause | undefined {
  if (event.value?.[offset] !== "x") return;
  const row = driverRows(event).find(item => item.offset === offset);
  if (!row) return;
  const { drivers, switchRoutes, definiteContention } = row;
  if (switchRoutes && !switchRouteEndsAt(switchRoutes, signal)) return;
  if (definiteContention && !switchRouteEndsAt(definiteContention.switchRoutes, signal)) return;
  const reason = recordedContentionReason(drivers, switchRoutes, definiteContention);
  if (!reason) return;
  return {
    signal, value: "x", tick: event.tick, callbackOrdinal: event.ordinal,
    evidence: "settledExpression", reason, continuousDrivers: drivers, switchRoutes,
    ...binarySwitchEvidence(drivers, switchRoutes), definiteContention,
  };
}

// Follow the established episode on this lane. An override on a sibling
// lane does not interrupt the driver history of the selected bit.
function heldDriverChanges(recording: ReturnType<typeof driverRecording>, start: number, onset: Cause, offset: number,
  range: PackedRange | undefined, gaps: string[]) {
  const changes: Cause[] = [];
  let prior = onset.continuousDrivers &&
    driverSnapshot(onset.tick, start, onset.continuousDrivers, onset.switchRoutes, onset.definiteContention);
  let beforeCallback: DriverSnapshot | undefined;
  const { events, byOrdinal, samples } = recording;
  const bit = range ? range[0] + Math.sign(range[1] - range[0]) * offset : 0;
  let forced = !onset.continuousDrivers;
  for (const event of events) {
    if (event.ordinal <= start) continue;
    if (isDriverOverride(event)) {
      const entry = overrideStatement(event, byOrdinal);
      if (entry && entry.ordinal === onset.forceEntry?.ordinal) continue;
      const selection = range && vectorOverrideRange(entry, range);
      if (selection && !containsBit(selection, bit)) continue;
      beforeCallback = undefined;
      if (!entry || (!selection && event.value?.length !== 1)) {
        gaps.push(`${onset.signal}: the override at tick ${event.tick} has no confirmed bit selection.`);
        break;
      }
      if (event.value?.[offset] !== "x" || entry.targetValueAtEntry?.[offset] !== "x") break;
      forced = event.kind === "signal-forced";
      onset.recordedOverride = { kind: forced ? "force" : "release", tick: event.tick, ordinal: event.ordinal };
      if (forced && entry.statementSite)
        onset.sameValueForce = { tick: entry.tick, ordinal: entry.ordinal,
          file: entry.statementSite.file, line: entry.statementSite.line };
      continue;
    }
    if (event.kind !== "contention-sampled" && event.kind !== "signal-value-changed") continue;
    if (event.value?.[offset] !== "x") break;
    if (forced) continue;
    const sample = recordedDriverX(event, offset, onset.signal);
    if (!sample?.continuousDrivers) continue;
    const next = driverSnapshot(sample.tick, event.ordinal, sample.continuousDrivers, sample.switchRoutes, sample.definiteContention);
    const release = samples.get(event.ordinal)?.get(offset);
    if (!prior && !release) continue;
    if (prior && next.signature === prior.signature && !release) {
      // A sibling value callback can expose the same drive before the lane's
      // explicit monitor fires. Use the monitor ordinal as in a range scan,
      // including when restoring the previous change at a page boundary.
      if (!beforeCallback || event.kind !== "contention-sampled" || event.tick !== prior.tick) continue;
      changes.pop();
      prior = beforeCallback;
    }
    beforeCallback = event.kind === "signal-value-changed" ? prior : undefined;
    sample.driverDelta = compareDriverSamples(prior, sample.continuousDrivers);
    changes.push({ ...sample, ...release });
    prior = next;
  }
  return changes;
}

function unmonitoredHistoryGap(signal: string) {
  return `${signal}: driver changes while X persisted were not monitored for this bit.`;
}

function driverHistory(events: readonly ExecutionEvent[], { causes, gaps }: XEvidence, tick: string,
  driverChangeMask?: string, range?: PackedRange, onsetOnly = false) {
  const changes: Cause[] = [];
  const recordings = new Map<string, ReturnType<typeof driverRecording>>();
  for (const cause of causes) {
    if (cause.callbackOrdinal === undefined) continue;
    const start = events.find(event => event.ordinal === cause.callbackOrdinal);
    if (!start?.signal) continue;
    let offset = driverRows(start).find(row => row.drivers === cause.continuousDrivers)?.offset;
    if (!cause.continuousDrivers && cause.reason === "forcedX" && cause.recordedOverride?.kind === "release") {
      // A net can become contended while it is forced. The first observed
      // resolution is the release sample, with no previous drives to diff.
      if (start.value === "x") offset = 0;
      else if (range) {
        const match = /\[(-?\d+)\]$/.exec(cause.signal);
        if (match && containsBit(range, Number(match[1]))) offset = Math.abs(range[0] - Number(match[1]));
      }
    }
    if (offset === undefined) continue;
    const key = `${start.instance}.${start.signal}`;
    let recording = recordings.get(key);
    if (!recording) {
      const matching = events.filter(event => event.instance === start.instance && event.signal === start.signal);
      recording = driverRecording(matching, range);
      recordings.set(key, recording);
    }
    // A released variable can simply retain its forced value. Only follow
    // resolution if the monitor actually observed contention on this lane.
    if (!cause.continuousDrivers) {
      const sample = cause.recordedOverride && recording.resumed.get(cause.recordedOverride.ordinal)?.get(offset);
      if (!sample || !recordedDriverX(sample, offset, cause.signal)) continue;
    }
    if ((onsetOnly || driverChangeMask !== undefined && driverChangeMask[offset] !== "1") && cause.tick !== tick)
      gaps.push(unmonitoredHistoryGap(cause.signal));
    changes.push(...heldDriverChanges(recording, start.ordinal, cause, offset, range, gaps));
  }
  return changes.sort((a, b) => a.callbackOrdinal! - b.callbackOrdinal!);
}

export async function reportXCauses(viewer: AnalysisView, trace: Trace, tick: string,
  operation: AbortSignal, declarationView = false,
  sampling?: XCausePage["sampling"], traceAt?: (tick: string) => Promise<Trace>,
  automaticHistory = false): Promise<XEvidence> {
  const mismatches = xEvidenceGaps(trace.context);
  if (mismatches.length) return { causes: [], gaps: mismatches };
  const byEntry = sampling === "transition" || sampling === undefined && !declarationView;
  // A force can precede the automatic window. A release or a drive change
  // can also follow the last transition while the net remains X.
  const held = trace.execution && trace.context && BigInt(trace.context.historyEnd) < BigInt(tick);
  const coverageStart = trace.execution?.observationCoverage?.start;
  const missingPrefix = automaticHistory && trace.context && coverageStart !== undefined &&
    BigInt(trace.context.historyStart) > BigInt(coverageStart);
  const partial = withPartialRoot((held || missingPrefix) && traceAt ? await traceAt(tick) : trace);
  const entries = byEntry ? await traceVectorEntries(viewer, partial, operation, declarationView,
    traceAt && (async tick => withPartialRoot(await traceAt(tick)))) : undefined;
  const result = entries ?? await locateCauses(viewer, partial, tick, operation, declarationView,
    sampleSettled(partial, declarationView, sampling, partial.execution?.events ?? []));
  const coverage = trace.context?.packedWaveformCoverage?.find(item => item.signal === trace.root);
  const name = trace.context?.observations.find(point => point.signal === trace.root)?.waveformSignal;
  const gaps = result.gaps.filter(gap => !coverage || gap !== "No terminal cause was resolved.");
  if (coverage && name) {
    const coordinates = coverage.missingOffsets.flatMap(([low, high]) =>
      Array.from({ length: high - low + 1 }, (_, index) => packedCoordinatesAtOffset(coverage.dimensions, high - index)));
    gaps.push(`${coordinateEndpoint(name, coverage.dimensions, coordinates)}: packed waveform bits are not recorded`);
  }
  const { execution, context } = partial;
  const driverChanges = execution && context && !context.selectedTransition && !execution.truncated &&
    execution.waveformMatch === "verified" && execution.observationCoverage?.status === "complete"
    ? driverHistory(execution.events, { causes: result.causes, gaps }, tick,
        execution.observationCoverage.driverChangeMask, context.recordedVectorRoot?.fragment.range,
        context.onsetOnlyDriverRecording)
    : [];
  if (context) linkDriverInputs(partial, context, driverChanges, true);
  return presentCauses({ ...result, gaps }, driverChanges, declarationView);
}

function presentCauses(result: Awaited<ReturnType<typeof locateCauses>>, driverChanges: Cause[],
  declarationView: boolean): XEvidence {
  return {
    gaps: result.gaps,
    ...(driverChanges.length && { driverChanges }),
    causes: declarationView ? causesByDeclaration(result.causes, result.rangeOnly)
      : result.causes.map(({ reportRanges, ...cause }) => cause),
  };
}

export function createXCausePages() {
  const retained = new Map<string, { page: XCausePage; viewer: AnalysisView; backend: AnalysisView["backend"] }>();
  return async (
    viewer: AnalysisView,
    args: Record<string, unknown>,
    trace: (tick?: string) => Promise<Trace>,
    operation: AbortSignal,
    sampled?: { id?: string; query: () => Promise<XEvidence | undefined> },
  ): Promise<XCausePage> => {
    const limit = args.maxCauses ?? 8;
    operation.throwIfAborted();
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 32)
      throw Error("Specify 1–32 X causes per page.");
    let page: XCausePage;
    let offset = 0;
    let id: string;
    if (typeof args.continuationCursor === "string") {
      const parts = args.continuationCursor.split(":");
      [id] = parts;
      offset = Number(parts[1]);
      const prior = retained.get(id);
      if (!prior || parts.length !== 2 || !Number.isSafeInteger(offset) || offset < 1 ||
          offset >= Math.max(prior.page.causes.length, prior.page.driverChanges?.length ?? 0) ||
          prior.viewer !== viewer || prior.page.liveSessionId !== sampled?.id ||
          prior.backend !== viewer.backend || viewer.disposed)
        throw Error("This X cause continuation is unavailable. Start a new trace.");
      page = prior.page;
    } else {
      const { signal, tick, changeOrder, presentation } = args;
      const sampling = args.sampling === "transition" || args.sampling === "endOfTick" ? args.sampling : undefined;
      if (typeof signal !== "string" || !signal.trim() || typeof tick !== "string" || !/^\d{1,20}$/.test(tick))
        throw Error("Specify the X signal and observation tick.");
      if (changeOrder !== undefined &&
          (typeof changeOrder !== "number" || !Number.isSafeInteger(changeOrder) || changeOrder < 1))
        throw Error("Specify a positive X transition sequence number.");
      if (presentation !== undefined && presentation !== "bit" && presentation !== "declaration")
        throw Error("Choose bit or declaration presentation.");
      if (args.sampling !== undefined && sampling === undefined)
        throw Error("Choose transition or end-of-tick sampling.");
      if (sampling === "endOfTick" && changeOrder !== undefined)
        throw Error("End-of-tick sampling uses the tick alone.");
      const result = sampled
        ? await sampled.query() ?? { causes: [], gaps: ["No X is observed at the selected point."] }
        : await reportXCauses(viewer, await trace(), tick, operation, presentation === "declaration", sampling, trace,
            args.historyStart === "auto");
      page = { signal, tick, changeOrder: changeOrder as number | undefined,
        sampling, ...(sampled?.id && { liveSessionId: sampled.id }),
        ...(args.observationSource === "recording" && { observationSource: "recording" as const }), ...result };
      operation.throwIfAborted();
      id = randomUUID();
      if (Math.max(page.causes.length, page.driverChanges?.length ?? 0) > limit) {
        if (retained.size >= 4) retained.delete(retained.keys().next().value!);
        retained.set(id, { page, viewer, backend: viewer.backend });
      }
    }
    const next = offset + limit;
    return { ...page, causes: page.causes.slice(offset, next),
      ...(page.driverChanges && { driverChanges: page.driverChanges.slice(offset, next) }),
      ...(next < Math.max(page.causes.length, page.driverChanges?.length ?? 0) && { continuationCursor: id + ":" + next }) };
  };
}
