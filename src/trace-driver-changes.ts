// SPDX-License-Identifier: MPL-2.0

import { fileURLToPath } from "node:url";
import type { RecordedContinuousDriver, RecordedSwitchHop } from "./rtl-execution";
import { declaredSignalName, type VideTrace } from "./rtl-trace";
import { packedDependencies } from "./rtl-trace-bits";
import { firstSampleAtOrAfter } from "./rtl-trace-candidates";
import type { readTraceObservations } from "./rtl-trace-observations";
import type { DriverInputWrites } from "./trace-driver-writes";
import { evaluateTraceValue, sliceTraceBits, type TraceOperand } from "./rtl-trace-values";
import { fixedDriveDelay, initialScheduleAt, offsetTicks, type DriveDelay } from "./wave-time";

export { inputDelayLabel } from "./wave-time";

type Drive = Pick<RecordedContinuousDriver, "value" | "strength" | "sourceStrength">;
export type DriverDelta = {
  fromTick: string;
  fromCallbackOrdinal: number;
  changes: { index: number; before: Drive }[];
};

type ObservedInput = {
  signal: string;
  tick: string;
  before: string;
  value: string;
  evidence: "consistentWithObservations";
  matchingWrite?: { uri: string; line: number } & (
    { initialOffsetFs: string } | { entryOrdinal: number; valueChangeOrdinal: number }
  );
};
export type DriverInput = ObservedInput & { driverIndex: number } &
  (DriveDelay | { delayFs?: undefined; delayKind?: undefined });
export type SwitchInput = ObservedInput & {
  switchName: string;
  delayFs: string;
  delayKind: "turnOn" | "turnOff";
};

function identity(driver: RecordedContinuousDriver) {
  return JSON.stringify([driver.file, driver.line, driver.kind, driver.port, driver.primitive, driver.net]);
}

// VPI handles may be enumerated in a different order at each callback. Only
// pair unique sites on an unchanged set of drivers for the same resolved bit.
export function compareDriverSamples(
  previous: { tick: string; ordinal?: number; drivers: readonly RecordedContinuousDriver[] } | undefined,
  current: readonly RecordedContinuousDriver[],
): DriverDelta | undefined {
  if (previous?.ordinal === undefined || previous.drivers.length !== current.length) return;
  const sites = new Map(previous.drivers.map(driver => [identity(driver), driver]));
  if (sites.size !== current.length) return;
  const changes: DriverDelta["changes"] = [];
  for (const [index, driver] of current.entries()) {
    const site = identity(driver);
    const prior = sites.get(site);
    if (!prior) return;
    sites.delete(site);
    const { value, strength, sourceStrength } = prior;
    if (driver.value !== value || driver.strength !== strength || driver.sourceStrength !== sourceStrength)
      changes.push({ index, before: { value, strength, sourceStrength } });
  }
  if (changes.length) return { fromTick: previous.tick, fromCallbackOrdinal: previous.ordinal, changes };
}

type Assignment = VideTrace["assignments"][number];
type Context = Pick<Awaited<ReturnType<typeof readTraceObservations>>, "scale" | "observations"> & {
  driverInputWrites?: DriverInputWrites;
};
type Observation = Context["observations"][number];
type BitRange = readonly [number, number];
type InputTransition = { id: number; signal: string; tick: string; range: BitRange; bit: number; before: string; value: string };
type DriverEvent = {
  signal: string;
  tick: string;
  callbackOrdinal?: number;
  precedingForce?: { tick: string };
  continuousDrivers?: RecordedContinuousDriver[];
  driverDelta?: DriverDelta;
  driverInputs?: DriverInput[];
  switchRoutes?: RecordedSwitchHop[];
  switchInputs?: SwitchInput[];
};

function matchesFile(uri: string, file: string) {
  if (!uri.startsWith("file:")) return false;
  try {
    const source = fileURLToPath(uri).replaceAll("\\", "/");
    const recorded = file.replaceAll("\\", "/").replace(/^\.\//, "");
    return source === recorded || !recorded.startsWith("/") && source.endsWith("/" + recorded);
  } catch {
    return false;
  }
}

function fixedTarget(site: Assignment, declared: BitRange) {
  if (site.targetIndex || site.targetIndexedPart || site.targetCoordinates || site.targetElementIndex ||
      site.targetField || site.overlappingModportWrite || site.targets.length !== 1) return;
  return site.targetRange ?? declared;
}

function scheduledWrite(writes: readonly Assignment[], scale: string, input: InputTransition) {
  const candidates = writes.filter(write => {
    const range = fixedTarget(write, input.range);
    if (!range || !write.value || !initialScheduleAt(write.initialOffsetFs, scale, input.tick)?.match) return false;
    const bits = evaluateTraceValue(write.value, Math.abs(range[0] - range[1]) + 1, () => undefined)?.bits;
    return bits && sliceTraceBits(bits, range, input.bit, input.bit) === input.value;
  });
  if (candidates.length !== 1) return;
  const { location, initialOffsetFs } = candidates[0];
  return { uri: location.uri, line: location.range.start.line + 1, initialOffsetFs: initialOffsetFs! };
}

function sampledRange(point: Observation) {
  if (point.range) return point.range;
  if (point.width === 1 && !point.projected) return [0, 0] as const;
}

function outputBit(root: Observation, signal: string, range: BitRange) {
  if (!root.waveformSignal) return;
  if (root.projected) return signal === root.waveformSignal ? root.bit : undefined;
  if (root.width === 1 && signal === root.waveformSignal) return range[0];
  if (Math.abs(range[0] - range[1]) + 1 !== root.width) return;
  const match = /^(.*)\[(-?\d+)\]$/.exec(signal);
  if (!match || match[1] !== declaredSignalName(root.waveformSignal)) return;
  const bit = Number(match[2]);
  if (bit >= Math.min(...range) && bit <= Math.max(...range)) return bit;
}

function driveWindow(
  site: Assignment, range: BitRange, value: string, tick: string, scale: string, forceTick?: string,
): { start: string; delay?: DriveDelay } | undefined {
  const end = BigInt(tick);
  // Under a force, an undelayed driver can change at any point before release.
  if (site.delayFreeContinuous)
    return { start: forceTick !== undefined && BigInt(forceTick) < end ? String(BigInt(forceTick) + 1n) : tick };
  const delays = site.continuousDelayFs;
  if (!delays || forceTick !== undefined || site.continuousDriveStrength) return;
  // Only use per-bit timing if the vector has a uniform delay. A scalar X
  // also needs the prior effective drive to choose between competing delays.
  if (range[0] !== range[1] && !delays.every(delay => delay === delays[0])) return;
  const delay = fixedDriveDelay(delays, value);
  if (!delay) return;
  const offset = offsetTicks(delay.delayFs, scale);
  if (offset === undefined || offset > end) return;
  return { start: String(end - offset), delay };
}

// Require one observed change among all inputs that can affect this output
// bit. Independent changes on neighboring bus lanes do not change its order.
function drivingTransition(
  site: Assignment, range: BitRange, bit: number, points: ReadonlyMap<number, Observation>,
  dependencies: ReturnType<typeof packedDependencies>, tick: string, currentDrive: string, previousDrive?: string,
  start = tick,
) {
  const expression = site.value;
  if (!expression) return;
  const width = Math.abs(range[0] - range[1]) + 1;
  if (bit < Math.min(...range) || bit > Math.max(...range) || width > 4096) return;
  const reads = dependencies(site, Math.abs(bit - range[1]), undefined, width);
  if (!reads?.size) return;
  const priorInputs = new Map<number, TraceOperand>();
  const nextInputs = new Map<number, TraceOperand>();
  let change: InputTransition | undefined;
  const end = BigInt(tick);
  for (const { signal: id } of site.inputs) {
    if (priorInputs.has(id)) continue;
    const input = points.get(id);
    if (!input?.waveformSignal || input.projected || input.real || input.historyTruncated ||
        input.historyLimitedToTransition || input.status !== "observed" || site.targets.includes(id)) return;
    const bounds = sampledRange(input);
    if (!bounds || Math.abs(bounds[0] - bounds[1]) + 1 !== input.width) return;
    const first = firstSampleAtOrAfter(input.history, start);
    const prior = first ? input.history[first - 1] : input.initial;
    if (prior?.value?.length !== input.width || BigInt(prior.tick) >= BigInt(start)) return;
    const operand = { width: input.width, range: bounds, signed: input.signed, bits: prior.value };
    priorInputs.set(id, operand);
    let bits = prior.value;
    for (let i = first; i < input.history.length && BigInt(input.history[i].tick) <= end; i++) {
      const next = input.history[i].value;
      if (next?.length !== input.width) return;
      for (const index of reads.get(id) ?? []) {
        const before = sliceTraceBits(bits, bounds, index, index);
        const value = sliceTraceBits(next, bounds, index, index);
        if (!before || !value) return;
        if (before === value) continue;
        if (change) return;
        const signal = input.width === 1 ? input.waveformSignal : `${declaredSignalName(input.waveformSignal)}[${index}]`;
        change = { id, signal, tick: input.history[i].tick, range: bounds, bit: index, before, value };
      }
      bits = next;
    }
    nextInputs.set(id, { ...operand, bits });
  }
  if (!change) return;
  // Compare the driver's contribution on both sides of the change. The bus
  // can stay X even when a contributor switches between 0, 1 and high-Z.
  const drive = (inputs: ReadonlyMap<number, TraceOperand>) => {
    const bits = evaluateTraceValue(expression, width, id => inputs.get(id))?.bits;
    return bits && sliceTraceBits(bits, range, bit, bit);
  };
  const before = drive(priorInputs);
  if (before === undefined || before === currentDrive || previousDrive !== undefined && before !== previousDrive) return;
  if (drive(nextInputs) === currentDrive) return change;
}

// Only attribute the directly connected switch. A multi-hop path may have
// additional delays and the VPI snapshot does not order its internal nets.
function switchTransition(
  site: Assignment, hop: RecordedSwitchHop, tick: string, scale: string,
  points: ReadonlyMap<number, Observation>, findWrite: (input: InputTransition) => ObservedInput["matchingWrite"],
): SwitchInput | undefined {
  const gate = site.primitive;
  if (!gate?.bidirectional || gate.kind !== hop.kind || !hop.control || !hop.controlValue ||
      site.inputs.length !== 2 || !hop.file || !matchesFile(site.location.uri, hop.file) ||
      site.location.range.start.line + 1 !== hop.line) return;
  const pin = site.inputs.find(input => input.kind === "control");
  const input = pin && points.get(pin.signal);
  if (!pin || !input?.waveformSignal || input.real || input.historyTruncated ||
      input.historyLimitedToTransition || input.status !== "observed") return;
  const range = sampledRange(input);
  if (!range || input.projected || Math.abs(range[0] - range[1]) + 1 !== input.width) return;
  const bit = pin.readBits?.[0] ?? (input.width === 1 ? range[0] : undefined);
  if (bit === undefined || (pin.readBits?.length ?? 0) > 1) return;
  const signal = input.width === 1 ? input.waveformSignal : `${declaredSignalName(input.waveformSignal)}[${bit}]`;
  if (signal !== hop.control) return;
  const end = BigInt(tick);
  const last = firstSampleAtOrAfter(input.history, String(end + 1n)) - 1;
  const current = input.history[last];
  const prior = last > 0 ? input.history[last - 1] : input.initial;
  if (!current?.value || !prior?.value || prior.tick === current.tick) return;
  const before = sliceTraceBits(prior.value, range, bit, bit);
  const value = sliceTraceBits(current.value, range, bit, bit);
  if (value !== hop.controlValue || (before !== "0" && before !== "1")) return;
  const wasOn = gate.kind.endsWith(before);
  const delayFs = gate.delayed ? gate.switchDelayFs?.[wasOn ? 1 : 0] : "0";
  if (!delayFs || offsetTicks(delayFs, scale) !== end - BigInt(current.tick)) return;
  const transition = { id: pin.signal, signal, bit, range, before, value, tick: current.tick };
  return {
    signal, tick: current.tick, before, value, switchName: hop.name, delayFs,
    delayKind: wasOn ? "turnOff" : "turnOn", evidence: "consistentWithObservations",
    matchingWrite: findWrite(transition),
  };
}

export function linkDriverInputs(trace: VideTrace, context: Context, events: DriverEvent[], held: boolean) {
  if (!events.some(event => event.continuousDrivers?.length)) return;
  const points = new Map(context.observations.map(point => [point.signal, point]));
  const root = points.get(trace.root);
  const declared = root && sampledRange(root);
  if (!root || !declared) return;
  const packed = new Set(trace.signals.filter(signal => (signal.packedDimensions?.length ?? 0) > 1)
    .map(signal => signal.id));
  if (packed.has(trace.root)) return;
  const dependencies = packedDependencies(id => {
    const point = points.get(id);
    return point && !packed.has(id) ? sampledRange(point) : undefined;
  }, id => points.get(id)?.signed, true);
  const sites = new Map<number, Assignment[]>();
  const switches = new Map<string, Assignment[]>();
  const writes = new Map<number, Assignment[]>();
  for (const assignment of trace.assignments) {
    if (assignment.primitive?.name && assignment.primitive.bidirectional && assignment.targets.includes(trace.root)) {
      const name = `${assignment.instance}.${assignment.primitive.name}`;
      const group = switches.get(name) ?? [];
      group.push(assignment);
      switches.set(name, group);
    }
    if (assignment.targets.includes(trace.root) && (assignment.kind === "continuous" ||
        assignment.kind === "primitive" && assignment.primitive?.name)) {
      const line = assignment.location.range.start.line + 1;
      const group = sites.get(line) ?? [];
      group.push(assignment);
      sites.set(line, group);
    }
    if (assignment.initialOffsetFs && assignment.targets.length === 1 && !assignment.inputs.length &&
        !assignment.hasUnresolvedOperands && !assignment.guards?.length) {
      const id = assignment.targets[0];
      const group = writes.get(id) ?? [];
      group.push(assignment);
      writes.set(id, group);
    }
  }
  for (const event of events) {
    if (event.callbackOrdinal === undefined || !event.continuousDrivers) continue;
    const bit = outputBit(root, event.signal, declared);
    if (bit === undefined) continue;
    const callback = event.callbackOrdinal;
    const findWrite = (input: InputTransition): ObservedInput["matchingWrite"] => {
      const scheduled = scheduledWrite(writes.get(input.id) ?? [], context.scale, input);
      const recorded = context.driverInputWrites?.[input.id]?.[input.tick];
      if (!recorded || recorded.valueChangeOrdinal >= callback) return scheduled;
      const { range, entryOrdinal, valueChangeOrdinal } = recorded;
      if (input.bit < Math.min(...range) || input.bit > Math.max(...range)) return scheduled;
      const { location } = trace.assignments[recorded.assignment];
      const line = location.range.start.line + 1;
      if (scheduled?.uri === location.uri && scheduled.line === line) return scheduled;
      return { uri: location.uri, line, entryOrdinal, valueChangeOrdinal };
    };
    for (const hop of event.switchRoutes ?? []) {
      if (hop.to !== event.signal || !hop.control || event.precedingForce) continue;
      const matches = switches.get(hop.name);
      if (matches?.length !== 1) continue;
      const [site] = matches;
      const range = fixedTarget(site, declared);
      if (!range || bit < Math.min(...range) || bit > Math.max(...range)) continue;
      const change = switchTransition(site, hop, event.tick, context.scale, points, findWrite);
      if (change) (event.switchInputs ??= []).push(change);
    }
    const drivers = event.continuousDrivers;
    const changed = new Map(event.driverDelta?.changes.map(change => [change.index, change.before.value]));
    for (const [driverIndex, driver] of drivers.entries()) {
      if (driver.kind === "port" || driver.net || held && !changed.has(driverIndex) && !event.precedingForce) continue;
      const matches = sites.get(driver.line)?.filter(site => {
        if (!matchesFile(site.location.uri, driver.file)) return false;
        if (driver.kind !== "primitive") return site.kind === "continuous";
        return site.kind === "primitive" && driver.primitive === `${site.instance}.${site.primitive?.name}`;
      });
      if (matches?.length !== 1) continue;
      const [site] = matches;
      const range = fixedTarget(site, declared);
      if (!range || site.hasUnresolvedOperands || site.guards?.length) continue;
      const window = driveWindow(site, range, driver.value, event.tick, context.scale, event.precedingForce?.tick);
      if (!window) continue;
      const transition = drivingTransition(site, range, bit, points, dependencies, event.tick, driver.value,
        changed.get(driverIndex), window.start);
      if (!transition || (window.delay && transition.tick !== window.start)) continue;
      const { signal, tick, before, value } = transition;
      (event.driverInputs ??= []).push({
        driverIndex, signal, tick, before, value, ...window.delay,
        evidence: "consistentWithObservations",
        matchingWrite: findWrite(transition),
      });
    }
  }
}

const strengths: Record<number, string> = {
  1: "high-Z", 2: "small", 4: "medium", 8: "weak", 16: "large", 32: "pull", 64: "strong", 128: "supply",
};

function driveStrength({ strength, sourceStrength }: Drive) {
  const effective = strengths[strength] ?? String(strength);
  if (sourceStrength === undefined) return effective;
  return `${strengths[sourceStrength] ?? sourceStrength} → ${effective}`;
}

export function driveLabel(current: Drive, before?: Drive) {
  const value = current.value.toUpperCase();
  const strength = driveStrength(current);
  if (!before) return `${value} · ${strength}`;
  if (before.value !== current.value) return `${before.value.toUpperCase()} → ${value} · ${strength}`;
  return `${value} · ${driveStrength(before)} → ${strength}`;
}
