// SPDX-License-Identifier: MPL-2.0

import type { VideTrace } from "./rtl-trace";
import { evaluateTraceValue, traceInteger } from "./rtl-trace-values";
import { timeScaleRatio } from "./shared/time";
import type { ClockTrace } from "./wave-clock-observation";

type Observation = NonNullable<ClockTrace["context"]>["observations"][number];
type DataPoint = { tick: string; bits: string };
type DrivePoint = { value: string; evaluated: bigint; effective: bigint; data?: DataPoint };
type DriveState = { effective?: DrivePoint; pending?: DrivePoint; requested?: string };
type OperandEvent = { id: number; value?: string };

export function replayClockDrive(
  assignment: VideTrace["assignments"][number],
  data: number,
  observations: ReadonlyMap<number, Observation>,
  width: number,
  selectedOffset: number | undefined,
  scale: string,
  historyStart: string,
  sampleTick: string,
  vcsFsdb: boolean,
  operation: AbortSignal,
  singleDriverWave?: Observation,
) {
  const expression = assignment.value;
  const delayFs = assignment.continuousDelayFs;
  const variable = assignment.continuousVariableDelay;
  const variableObservation = variable && observations.get(variable[0]);
  if (!expression || !delayFs && !variable || delayFs?.some(value => !/^\d{1,20}$/.test(value))) return;
  if (variable && (!vcsFsdb || !variableObservation || variableObservation.projected ||
      variableObservation.real || variableObservation.recordedSignal?.text || variableObservation.historyTruncated ||
      !/^[1-9]\d{0,16}$/.test(variable[1]))) return;
  const [numerator, denominator] = timeScaleRatio(scale);
  const divisor = numerator * 1_000_000_000_000_000n;
  const physical = delayFs?.map(value => BigInt(value) * denominator) ?? [0n, 0n, 0n];
  if (physical.some(value => value % divisor !== 0n)) return;
  const delays = physical.map(value => value / divisor);
  const [rise, fall, release] = delays;
  const start = BigInt(historyStart);
  const end = BigInt(sampleTick);
  const inputs = new Map<number, Observation>();
  const values = new Map<number, DataPoint>();
  const events = new Map<bigint, OperandEvent[]>();
  let eventCount = 0;
  const operandIds = assignment.inputs.filter(input =>
    input.signal !== variable?.[0] || input.kind !== "control").map(input => input.signal);
  for (const id of new Set(operandIds)) {
    const observation = observations.get(id);
    if (!observation || observation.projected || observation.real ||
        observation.recordedSignal?.text || observation.historyTruncated) return;
    inputs.set(id, observation);
    const initial = observation.initial;
    if (initial && typeof initial.value === "string") values.set(id, { tick: initial.tick, bits: initial.value });
    for (const event of observation.history) {
      const time = BigInt(event.tick);
      if (time < start || time > end) continue;
      if (++eventCount > 4096) return;
      const group = events.get(time) ?? [];
      group.push({ id, value: event.value });
      events.set(time, group);
    }
  }
  if (!events.has(start)) events.set(start, []);
  const offsets = selectedOffset === undefined
    ? Array.from({ length: width }, (_, index) => index) : [selectedOffset];
  let state: DriveState = {};
  let observedPulse = false;
  const model = width > 1 ? (vcsFsdb ? "vcsVector" as const : "systemVerilogVector" as const) : undefined;
  const unknownDelay = delays.reduce((longest, delay) => delay > longest ? delay : longest);
  const delayValues = new Map<bigint, bigint | undefined>();
  function delayFor(next: string, current: string | undefined, time: bigint) {
    if (variable && variableObservation) {
      if (delayValues.has(time)) return delayValues.get(time);
      const tick = time.toString();
      const before = variableObservation.history.findLast(sample => BigInt(sample.tick) < time) ??
        variableObservation.initial;
      const slot = variableObservation.history.filter(sample => sample.tick === tick);
      const bits = before?.value ?? (time === 0n ? slot[0]?.value : undefined);
      const integer = bits && slot.every(sample => sample.value === bits)
        ? traceInteger(bits, variableObservation.signed) : undefined;
      const physical = integer === undefined ? undefined : integer * BigInt(variable[1]) * denominator;
      const delay = physical !== undefined && physical >= 0n && physical % divisor === 0n
        ? physical / divisor : undefined;
      delayValues.set(time, delay);
      return delay;
    }
    if (model === "vcsVector") {
      // Verified with a vector continuous assignment in VCS T-2022.06-SP2.
      const low = next.at(-1);
      return low === "1" ? rise : low === "0" ? fall : release;
    }
    if (model === "systemVerilogVector") {
      // IEEE 1800-2017 section 10.3.3.
      if (/^z+$/.test(next)) return release;
      return /^0+$/.test(next) && current?.includes("1") ? fall : rise;
    }
    if (next === "1") return rise;
    if (next === "0") return fall;
    if (next === "z") return release;
    const candidates = current === "0" ? [rise, release] : current === "1" ? [fall, release]
      : current === "z" ? [rise, fall] : undefined;
    return candidates ? (candidates[0] < candidates[1] ? candidates[0] : candidates[1]) : unknownDelay;
  }
  const readDriver = () => {
    const bits = evaluateTraceValue(expression, width, id => {
      const observation = inputs.get(id);
      return observation && {
        width: observation.width, signed: observation.signed, range: observation.range,
        bits: values.get(id)?.bits,
      };
    })?.bits;
    if (bits?.length === width && /^[01xz]+$/.test(bits)) return bits;
  };
  function readSlot(group: OperandEvent[], time: bigint) {
    const before = readDriver();
    const updates = new Map<number, { prior?: DataPoint; next: DataPoint; samples: DataPoint[] }>();
    let repeated = false;
    for (const { id, value } of group) {
      if (!value || !/^[01xz]+$/.test(value)) return;
      if (values.get(id)?.bits === value) continue;
      const update = updates.get(id);
      repeated ||= update !== undefined;
      const next = { tick: time.toString(), bits: value };
      if (update) {
        update.next = next;
        update.samples.push(next);
      } else {
        updates.set(id, { prior: values.get(id), next, samples: [next] });
      }
      values.set(id, next);
    }
    const after = readDriver();
    if (after === undefined) return;
    if (updates.size <= 1 && !repeated || time === 0n) return { raw: after, changed: updates.size > 0 };
    if (before === undefined || updates.size > 6) return;

    if (repeated) {
      // Repeated updates can have been coalesced before the driver evaluated.
      // If the RHS returns to a settled value, either evaluation behavior
      // gives the same drive when every intermediate update has positive delay.
      if (before !== after || state.requested !== before ||
          state.effective?.value !== before && state.pending?.value !== before) return;
      if (state.pending && state.pending.effective >= time) return;
      const pulse = () => {
        if (!singleDriverWave || updates.size !== 1 || time >= end || state.pending ||
            state.effective?.value !== before) return;
        const [id, { samples }] = [...updates][0];
        if (samples.length > 6) return;
        const observed = singleDriverWave.history.filter(event => event.tick === time.toString());
        const prior = singleDriverWave.history.findLast(event => BigInt(event.tick) < time) ??
          singleDriverWave.initial;
        if (prior?.value !== before || !observed.length) return;
        let last = before;
        const changes = observed.flatMap(({ value }) => {
          if (value === last) return [];
          last = value;
          return [value];
        });
        if (!changes.length) return;
        const requests = samples.map(point => {
          values.set(id, point);
          return { raw: readDriver(), data: values.get(data) };
        });
        const candidates = new Map<string, DriveState>();
        const limit = 1 << (requests.length - 1);
        for (let mask = 0; mask < limit; mask++) {
          const next = { ...state };
          const transitions = [];
          for (const [index, request] of requests.entries()) {
            if (index < requests.length - 1 && !(mask & (1 << index))) continue;
            if (request.raw === undefined) return;
            const old = next.effective;
            if (!schedule(next, request.raw, time, request.data)) return;
            if (next.effective !== old) transitions.push(next.effective?.value);
          }
          if (transitions.length !== changes.length || transitions.some((value, index) => value !== changes[index]))
            continue;
          const key = JSON.stringify(next, (_key, value) => typeof value === "bigint" ? value.toString() : value);
          candidates.set(key, next);
        }
        if (candidates.size !== 1) return;
        state = candidates.values().next().value!;
        observedPulse = true;
        return { raw: after, changed: true };
      };
      const operands = [...updates];
      const combinations = operands.reduce((count, [, update]) => count * (update.samples.length + 1), 1);
      if (combinations > 64) return;
      for (let index = 0; index < combinations; index++) {
        let remaining = index;
        for (const [id, { prior, samples }] of operands) {
          const position = remaining % (samples.length + 1);
          remaining = Math.floor(remaining / (samples.length + 1));
          const point = position === 0 ? prior : samples[position - 1];
          if (point) values.set(id, point);
          else values.delete(id);
        }
        const value = readDriver();
        if (value === undefined) return;
        if (value !== before) {
          const delay = delayFor(value, before, time);
          if (delay === undefined) return;
          if (delay === 0n) return pulse();
        }
      }
      return { raw: after, changed: true };
    }

    // Every prefix of any same-tick order must give the old or final RHS.
    // Once it gives the final RHS, no later operand update may undo it.
    const operands = [...updates];
    const updatedData = updates.get(data)?.next.bits;
    const limit = 1 << operands.length;
    const evaluated: string[] = [];
    for (let subset = 0; subset < limit; subset++) {
      for (const [index, [id, { prior, next }]] of operands.entries()) {
        const point = subset & (1 << index) ? next : prior;
        if (point) values.set(id, point);
        else values.delete(id);
      }
      const value = readDriver();
      if (value !== before && value !== after) return;
      if (before !== after && value === before) {
        for (let index = 0; index < operands.length; index++) {
          const bit = 1 << index;
          if ((subset & bit) && evaluated[subset ^ bit] === after) return;
        }
      }
      if (before !== after && value === after && /[^z]/.test(after) &&
          updatedData !== undefined && values.get(data)?.bits !== updatedData) return;
      evaluated.push(value);
    }
    return { raw: after, changed: true };
  }
  function schedule(state: DriveState, next: string, time: bigint, data: DataPoint | undefined) {
    if (next === state.requested) return true;
    state.requested = next;
    if (next === state.effective?.value) {
      state.pending = undefined;
      return true;
    }
    const latency = delayFor(next, state.effective?.value, time);
    if (latency === undefined) return false;
    const drive = { value: next, evaluated: time, effective: time + latency, data };
    if (latency === 0n) {
      state.effective = drive;
      state.pending = undefined;
    } else {
      state.pending = drive;
    }
    return true;
  }
  const ordered = [...events].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  for (const [time, group] of ordered) {
    if (time === end) break;
    operation.throwIfAborted();
    if (state.pending && state.pending.effective < time) {
      state.effective = state.pending;
      state.pending = undefined;
    }
    const slot = readSlot(group, time);
    if (!slot) return;
    const { raw } = slot;
    if (time === 0n && /^x+$/.test(raw)) {
      state.requested = raw;
      continue;
    }
    if (state.pending?.effective === time) {
      if (raw !== state.requested) return;
      state.effective = state.pending;
      state.pending = undefined;
    }
    if (!schedule(state, raw, time, values.get(data))) return;
  }
  if (state.pending && state.pending.effective < end) {
    state.effective = state.pending;
    state.pending = undefined;
  }
  const project = (bits: string) => selectedOffset === undefined ? bits : bits[selectedOffset];
  function snapshot({ effective, pending }: DriveState) {
    if (!effective) return;
    const bits = project(effective.value);
    return {
      bits,
      dataSample: /[^z]/.test(bits) ? effective.data : undefined,
      lanes: offsets.map(offset => ({
        offset, value: effective.value[offset],
        evaluatedTick: effective.evaluated.toString(), effectiveTick: effective.effective.toString(),
        ...(effective.evaluated === start && start > 0n && { seeded: true as const }),
        ...(pending && { pending: { value: pending.value[offset], tick: pending.effective.toString() } }),
      })),
    };
  }
  const before = snapshot(state);
  if (!before) return;
  const appliesAtEnd = state.pending?.effective === end;
  const slot = readSlot(events.get(end) ?? [], end);
  if (!slot) return;
  if (!appliesAtEnd && !slot.changed) return { before, model, observedPulse };
  const afterState = { ...state };
  const raw = slot.changed ? slot.raw : undefined;
  if (afterState.pending?.effective === end) {
    // Both inertial cancellation and commitment are possible in this slot.
    if (raw !== undefined && raw !== afterState.requested) return;
    afterState.effective = afterState.pending;
    afterState.pending = undefined;
  }
  if (raw !== undefined && !schedule(afterState, raw, end, values.get(data))) return;
  const after = snapshot(afterState);
  if (!after || after.bits === before.bits) return { before, model, observedPulse };
  return { before, after, model, observedPulse };
}
