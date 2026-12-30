// SPDX-License-Identifier: MPL-2.0

import type { VideTrace } from "./rtl-trace";
import { caseEntryOperandIds, evaluateTraceValue, traceInteger } from "./rtl-trace-values";
import type { AssignmentValue } from "./shared/protocol";
import { timeScaleRatio } from "./shared/time";
import type { ClockTrace } from "./wave-clock-observation";

export const MAX_DRIVE_EVENTS = 4096;

type Observation = NonNullable<ClockTrace["context"]>["observations"][number];
type DataPoint = { tick: string; bits: string; changeOrder?: number };
type DrivePoint = {
  value: string; evaluated: bigint; effective: bigint; data?: DataPoint; observedDelay?: true;
  highImpedanceRecordedAsZero?: true;
  outsideModeledDelay?: true;
  unknownDelayAsZero?: true;
  collision?: { tick: string; outcome: "committed" | "canceled" };
};
type DriveState = {
  effective?: DrivePoint;
  pending?: DrivePoint & { possibleTicks?: bigint[] };
  requested?: string;
};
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
  verilator: boolean,
  verilatorDelayArity: 1 | 2 | undefined,
  operation: AbortSignal | undefined,
  singleDriverWave?: { observation: Observation; ordered: boolean },
  retainFullTransition = false,
  competingOrderedDrivers = false,
) {
  const expression = assignment.value;
  const delayFs = assignment.continuousDelayFs;
  const signalDelay = assignment.continuousVariableDelay;
  const expressionDelay = assignment.continuousDelayExpression;
  const variable: [AssignmentValue[], string] | undefined = assignment.continuousDelayTuple ?? (signalDelay
    ? [[{ op: "signal", args: signalDelay[0] }], signalDelay[1]]
    : expressionDelay && [[expressionDelay[0]], expressionDelay[1]]);
  if (!expression || !delayFs && !variable || delayFs?.some(value => !/^\d{1,20}$/.test(value))) return;
  const delayOperandIds = new Set<number>();
  const delayOperands: number[][] = [];
  if (variable) {
    if (!(vcsFsdb || verilator) || !/^[1-9]\d{0,16}$/.test(variable[1]) ||
        variable[0].length < 1 || variable[0].length > 3 ||
        verilator && variable[0].length > 1 && verilatorDelayArity === undefined) return;
    for (const value of variable[0]) {
      const operands = caseEntryOperandIds(value);
      if (!operands) return;
      delayOperands.push(operands);
      for (const id of operands) delayOperandIds.add(id);
    }
  }
  const [numerator, denominator] = timeScaleRatio(scale);
  const divisor = numerator * 1_000_000_000_000_000n;
  const fixed = delayFs?.map(value => BigInt(value) * denominator) ?? [0n, 0n, 0n];
  const physical = verilatorDelayArity === 1 ? [fixed[0], fixed[0], fixed[0]]
    : verilatorDelayArity === 2 ? [fixed[0], fixed[1], fixed[1]] : fixed;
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
    !delayOperandIds.has(input.signal) || input.kind !== "control").map(input => input.signal);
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
      if (++eventCount > MAX_DRIVE_EVENTS) return;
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
  const model = verilatorDelayArity === 1 ? "verilatorSingleDelay" as const
    : verilatorDelayArity === 2 ? "verilatorRiseFall" as const
    : width > 1 ? (vcsFsdb ? "vcsVector" as const : "systemVerilogVector" as const) : undefined;
  const unknownDelay = delays.reduce((longest, delay) => delay > longest ? delay : longest);
  const delayValues = new Map<string, bigint[]>();
  const zeroFromUnknown = new Set<string>();
  const variableUnit = variable && BigInt(variable[1]) * denominator;
  function variableDelaysAt(time: bigint, next: string): bigint[] {
    if (!variable || variableUnit === undefined) return [];
    // The tuple uses one expression per transition. A two-expression SV
    // delay releases after the shorter delay in that same operand state.
    const releaseExpressions = variable[0].length === 3 ? [2] : [0, 1];
    let indexes: number[];
    if (variable[0].length === 1 || model === "verilatorSingleDelay") {
      indexes = [0];
    } else if (model === "verilatorRiseFall") {
      if (next.includes("x")) return [];
      indexes = [/^[0z]+$/.test(next) ? 1 : 0];
    } else if (vcsFsdb && width === 1 && next === "x") {
      // VCS takes the shortest of the runtime delay terms for a scalar X.
      indexes = variable[0].map((_, index) => index);
    } else {
      const value = model === "vcsVector" ? next.at(-1) : next;
      if (value === "1") indexes = [0];
      else if (value === "0") indexes = [1];
      else if (value === "z" || model === "vcsVector" && value === "x") indexes = releaseExpressions;
      else return [];
    }
    const key = time + ":" + next;
    const cached = delayValues.get(key);
    if (cached) return cached;
    const tick = time.toString();
    const ids = new Set(indexes.flatMap(index => delayOperands[index]));
    const operands = [];
    for (const id of ids) {
      const observation = observations.get(id);
      if (!observation || observation.projected || observation.real ||
          observation.recordedSignal?.text || observation.historyTruncated) return [];
      const before = observation.history.findLast(sample => BigInt(sample.tick) < time) ?? observation.initial;
      const slot = observation.history.filter(sample => sample.tick === tick);
      const candidates = new Set([before?.value ?? (time === 0n ? slot[0]?.value : undefined),
        ...slot.map(sample => sample.value)]);
      operands.push({ id, observation, candidates: [...candidates] });
    }
    const limit = operands.reduce((count, operand) => count * operand.candidates.length, 1);
    const delays = new Set<bigint>();
    let everyChoiceUsesUnknown = limit > 0 && limit <= 64;
    for (let index = 0; index < limit && limit <= 64; index++) {
      let combination = index;
      const samples = new Map(operands.map(({ id, observation, candidates }) => {
        const bits = candidates[combination % candidates.length];
        combination = Math.floor(combination / candidates.length);
        return [id, { width: observation.width, signed: observation.signed, range: observation.range, bits }] as const;
      }));
      let coerced = false;
      const candidates = indexes.map(index => {
        const expression = variable[0][index];
        const evaluated = evaluateTraceValue(expression, undefined, id => samples.get(id));
        const integer = evaluated && traceInteger(evaluated.bits, evaluated.signed);
        if (integer === undefined) {
          // Coerce an evaluated X/Z delay when all operands were recorded.
          // A missing waveform operand cannot establish an unknown value.
          if (vcsFsdb && evaluated && /^[01xz]*[xz][01xz]*$/.test(evaluated.bits) &&
              delayOperands[index].every(id => /^[01xz]+$/.test(samples.get(id)?.bits ?? ""))) {
            coerced = true;
            return 0n;
          }
          return;
        }
        const physical = integer * variableUnit;
        if (physical >= 0n && physical % divisor === 0n) return physical / divisor;
      });
      if (!candidates.every(candidate => candidate !== undefined)) return [];
      everyChoiceUsesUnknown &&= coerced;
      delays.add(candidates.reduce((shortest, delay) => delay < shortest ? delay : shortest));
    }
    const result = [...delays];
    delayValues.set(key, result);
    if (everyChoiceUsesUnknown) zeroFromUnknown.add(key);
    return result;
  }
  function delayFor(next: string, current: string | undefined, time: bigint) {
    if (variable) {
      const candidates = variableDelaysAt(time, next);
      if (candidates.length === 1) return candidates[0];
      return;
    }
    if (model === "verilatorSingleDelay") return rise;
    if (model === "verilatorRiseFall") {
      // The lowered assignment selects fall delay for an all-zero RHS.
      // The Verilator tri-state lowering records a released lane as zero.
      if (next.includes("x")) return;
      return /^[0z]+$/.test(next) ? fall : rise;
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
  function readSlot(group: OperandEvent[], time: bigint): {
    raw: string; changed: boolean;
    replay?: { state: DriveState; transitions: DrivePoint[]; mayCoalesce?: true };
  } | undefined {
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
      const replay = () => {
        const competing = competingOrderedDrivers && time === end && delayFs && delays.every(delay => delay === 0n);
        if ((!singleDriverWave?.ordered && !competing) || updates.size !== 1 || state.pending ||
            state.requested !== before || state.effective?.value !== before) return;
        const [id, { prior: priorOperand, samples }] = [...updates][0];
        if (samples.length > 6) return;
        const atSourceBit = (point?: DataPoint) => point &&
          (selectedOffset === undefined ? point.bits
            : point.bits.length === width ? point.bits[selectedOffset] : undefined);
        let lastSourceValue = atSourceBit(priorOperand);
        let sourceOrder = 0;
        const requests = samples.map(point => {
          values.set(id, point);
          let dataSample = values.get(data);
          if (id === data && dataSample) {
            const sourceValue = atSourceBit(dataSample);
            if (sourceValue !== undefined && lastSourceValue !== undefined && sourceValue !== lastSourceValue)
              dataSample = { ...dataSample, changeOrder: ++sourceOrder };
            lastSourceValue = sourceValue;
          }
          return { raw: readDriver(), data: dataSample };
        });
        if (competing) {
          // The resolved net can hide individual commits. Retain the request
          // sequence and let the net matcher account for coalescing.
          const next = { ...state };
          const transitions: DrivePoint[] = [];
          for (const { raw, data } of requests) {
            const old = next.effective;
            if (raw === undefined || !schedule(next, raw, time, data, false)) return;
            if (next.effective && next.effective !== old) transitions.push(next.effective);
          }
          if (transitions.length) return { state: next, transitions, mayCoalesce: true as const };
          return;
        }
        if (!singleDriverWave?.ordered) return;
        const { history, initial } = singleDriverWave.observation;
        const observed = history.filter(event => event.tick === time.toString());
        const prior = history.findLast(event => BigInt(event.tick) < time) ?? initial;
        if (prior?.value !== before || !observed.length) return;
        let last = before;
        const changes = observed.flatMap(({ value }) => {
          if (value === last) return [];
          last = value;
          return [value];
        });
        if (!changes.length) return;
        const candidates = new Map<string, { state: DriveState; transitions: DrivePoint[] }>();
        const limit = 1 << (requests.length - 1);
        for (let mask = 0; mask < limit; mask++) {
          const next = { ...state };
          const transitions: DrivePoint[] = [];
          for (const [index, request] of requests.entries()) {
            if (index < requests.length - 1 && !(mask & (1 << index))) continue;
            if (request.raw === undefined) return;
            const old = next.effective;
            if (!schedule(next, request.raw, time, request.data, false)) return;
            if (next.effective && next.effective !== old) transitions.push(next.effective);
          }
          if (transitions.length !== changes.length || transitions.some((drive, index) => drive.value !== changes[index]))
            continue;
          const candidate = { state: next, transitions };
          const key = JSON.stringify(candidate, (_key, value) => typeof value === "bigint" ? value.toString() : value);
          candidates.set(key, candidate);
        }
        if (candidates.size !== 1) return;
        return candidates.values().next().value;
      };
      const matched = replay();
      if (matched) return { raw: after, changed: true, replay: matched };

      // Repeated updates can coalesce before evaluation. A return to the
      // settled RHS preserves that drive if all intermediate delays are positive.
      if (before !== after || state.requested !== before ||
          state.effective?.value !== before && state.pending?.value !== before) return;
      if (state.pending && state.pending.effective >= time) return;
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
          if (delay === 0n) return;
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
  let nextOperandTick: bigint | undefined;
  function delayFromNet(state: DriveState, next: string, time: bigint, candidates: bigint[]) {
    if (!singleDriverWave || width !== 1 || state.pending || !state.effective || time <= start) return;
    const current = state.effective.value;
    const { ordered, observation: { history, initial } } = singleDriverWave;
    if (!ordered && (current === "x" || next === "x")) return;
    const before = history.findLast(event => BigInt(event.tick) < time) ?? initial;
    if (!before || before.value === undefined) return;
    const limit = nextOperandTick ?? end;
    const events = history.filter(event => {
      const tick = BigInt(event.tick);
      // A transition at the capture tick establishes the due time. The
      // caller still needs the destination value to select a sampled drive.
      return tick >= time && tick <= end && (nextOperandTick === undefined || tick < nextOperandTick);
    });
    const changeIndex = events.findIndex(event => event.value !== before.value);
    const change = events[changeIndex];
    if (!change) {
      if (ordered && before.value === current && limit === end) {
        return { remaining: candidates.filter(candidate => time + candidate >= end) };
      }
      return;
    }
    if (events.slice(changeIndex).some(event => event.value !== change.value)) return;
    const latency = BigInt(change.tick) - time;
    const matchesDelay = candidates.includes(latency);
    if (matchesDelay && before.value === current && change.value === next) return { latency };
    if (ordered) return;
    const recordedCurrent = current === "z" ? "0" : current;
    const recordedNext = next === "z" ? "0" : next;
    if (recordedCurrent !== recordedNext && before.value === recordedCurrent && change.value === recordedNext) {
      if (matchesDelay) return { latency, highImpedanceRecordedAsZero: true as const };
      // Verilator can schedule the enable and data of a tri-state assignment
      // separately. The net proves when the release became visible, while the
      // source-level request cannot establish when its enable was evaluated.
      if (assignment.continuousDelayExpression && current === "1" && next === "z") {
        return { latency, highImpedanceRecordedAsZero: true as const, outsideModeledDelay: true as const };
      }
    }
  }
  function schedule(state: DriveState, next: string, time: bigint, data: DataPoint | undefined, inferTiming = true) {
    if (next === state.requested) return true;
    state.requested = next;
    if (next === state.effective?.value) {
      state.pending = undefined;
      return true;
    }
    const delay = delayFor(next, state.effective?.value, time);
    if (delay === undefined && !inferTiming) return false;
    const candidates = delay === undefined ? variableDelaysAt(time, next) : [];
    const selectTiming = candidates.length > 1;
    const netTiming = selectTiming ? delayFromNet(state, next, time, candidates) : undefined;
    const remaining = netTiming?.remaining ?? candidates;
    const observedDelay = netTiming?.latency;
    // Keep the common effective value when all alternatives are still in
    // flight at the capture and no intervening RHS event can cancel them.
    const ticks = remaining.map(candidate => time + candidate);
    const possibleTicks = ticks.length > 1 && observedDelay === undefined &&
      (nextOperandTick === undefined || nextOperandTick === end) && ticks.every(tick => tick > end)
      ? ticks.sort((a, b) => a < b ? -1 : a > b ? 1 : 0) : undefined;
    const latency = delay ?? observedDelay ?? (remaining.length === 1 ? remaining[0] : possibleTicks && possibleTicks[0] - time);
    if (latency === undefined) return false;
    const drive = {
      value: next, evaluated: time, effective: time + latency, data,
      ...(observedDelay !== undefined && { observedDelay: true as const }),
      ...(netTiming?.highImpedanceRecordedAsZero && { highImpedanceRecordedAsZero: true as const }),
      ...(netTiming?.outsideModeledDelay && { outsideModeledDelay: true as const }),
      ...(latency === 0n && zeroFromUnknown.has(time + ":" + next) && { unknownDelayAsZero: true as const }),
      possibleTicks,
    };
    if (latency === 0n) {
      state.effective = drive;
      state.pending = undefined;
    } else {
      state.pending = drive;
    }
    return true;
  }
  function resolveCollision(time: bigint, raw: string) {
    if (!singleDriverWave || width !== 1 || !state.effective || !state.pending) return;
    const effective = state.effective;
    const pending = state.pending;
    const { observation, ordered } = singleDriverWave;
    const tick = time.toString();
    const before = observation.history.findLast(event => BigInt(event.tick) < time) ?? observation.initial;
    const events = observation.history.filter(event => event.tick === tick);
    const lastValue = events.at(-1)?.value ?? before?.value;
    const project = (value: string) => ordered ? value : value.replace(/z/g, "0");
    if (before?.value !== project(effective.value) || lastValue === undefined ||
        !ordered && [effective.value, pending.value, raw].includes("x")) return;
    let last = before.value;
    const observed = events.flatMap(event => {
      if (event.value === last) return [];
      last = event.value;
      return [event.value];
    });
    const matching = [];
    // A settled VCD value can rule out a candidate only when the two
    // schedules leave distinguishable values at the end of the tick.
    for (const commit of [false, true]) {
      const settled = commit ? pending : effective;
      const candidate: DriveState = { ...state, effective: settled, pending: undefined };
      if (!schedule(candidate, raw, time, values.get(data), false) || !candidate.effective) return;
      const final = candidate.effective;
      const changes = [
        ...(settled.value !== effective.value ? [settled] : []),
        ...(final.value !== settled.value ? [final] : []),
      ];
      if (ordered ? changes.length !== observed.length ||
          changes.some((drive, index) => drive.value !== observed[index]) : project(final.value) !== lastValue) continue;
      const collision = { tick, outcome: commit ? "committed" as const : "canceled" as const };
      const encoding = !ordered && (effective.value === "z" || final.value === "z");
      matching.push({
        state: {
          ...candidate,
          effective: { ...final, collision, ...(encoding && { highImpedanceRecordedAsZero: true as const }) },
        },
        intermediate: ordered && changes.length === 2 ? { ...changes[0], collision } : undefined,
      });
    }
    if (matching.length === 1) return matching[0];
  }
  const ordered = [...events].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  for (const [index, [time, group]] of ordered.entries()) {
    if (time === end) break;
    nextOperandTick = ordered[index + 1]?.[0];
    operation?.throwIfAborted();
    if (state.pending && state.pending.effective < time) {
      state.effective = state.pending;
      state.pending = undefined;
    }
    const slot = readSlot(group, time);
    if (!slot) return;
    if (slot.replay) {
      state = slot.replay.state;
      observedPulse = true;
      continue;
    }
    const { raw } = slot;
    if (time === 0n && /^x+$/.test(raw)) {
      state.requested = raw;
      continue;
    }
    if (state.pending?.effective === time) {
      if (raw !== state.requested) {
        const collision = resolveCollision(time, raw);
        if (!collision) return;
        state = collision.state;
        continue;
      }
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
      fullBits: effective.value,
      dataSample: /[^z]/.test(bits) ? effective.data : undefined,
      lanes: offsets.map(offset => ({
        offset, value: effective.value[offset],
        effectiveTick: effective.effective.toString(),
        ...(effective.outsideModeledDelay
          ? { requestedTick: effective.evaluated.toString(), outsideModeledDelay: true as const }
          : { evaluatedTick: effective.evaluated.toString() }),
        ...(effective.observedDelay && { observedDelay: true as const }),
        ...(effective.highImpedanceRecordedAsZero && { highImpedanceRecordedAsZero: true as const }),
        ...(effective.unknownDelayAsZero && { unknownDelayAsZero: true as const }),
        ...(effective.collision && { collision: effective.collision }),
        ...(effective.evaluated === start && start > 0n && { seeded: true as const }),
        ...(pending && { pending: {
          value: pending.value[offset],
          ...(pending.possibleTicks ? { possibleTicks: pending.possibleTicks.map(String) } :
            { tick: pending.effective.toString() }),
        } }),
      })),
    };
  }
  const before = snapshot(state);
  if (!before) return;
  const appliesAtEnd = state.pending?.effective === end;
  const slot = readSlot(events.get(end) ?? [], end);
  if (!slot) return;
  if (slot.replay) {
    const after = snapshot(slot.replay.state);
    if (!after) return;
    const repeated = slot.replay.transitions.slice(0, -1).flatMap(effective => {
      const sample = snapshot({ effective });
      return sample ? [sample] : [];
    });
    return { before, repeated, after, model,
      mayCoalesce: slot.replay.mayCoalesce, observedPulse: !slot.replay.mayCoalesce };
  }
  if (!appliesAtEnd && !slot.changed) return { before, model, observedPulse };
  let afterState = { ...state };
  let intermediate: DrivePoint | undefined;
  const raw = slot.changed ? slot.raw : undefined;
  if (afterState.pending?.effective === end) {
    if (raw !== undefined && raw !== afterState.requested) {
      const collision = resolveCollision(end, raw);
      if (!collision) return;
      afterState = collision.state;
      intermediate = collision.intermediate;
    } else {
      afterState.effective = afterState.pending;
      afterState.pending = undefined;
    }
  }
  nextOperandTick = undefined;
  if (raw !== undefined && !schedule(afterState, raw, end, values.get(data))) return;
  const after = snapshot(afterState);
  if (!after) return { before, model, observedPulse };
  if (intermediate) {
    return { before, during: snapshot({ effective: intermediate }), after, model, observedPulse: true };
  }
  if (after.bits === before.bits && (!retainFullTransition || after.fullBits === before.fullBits)) {
    return { before: afterState.effective?.collision?.tick === sampleTick ? after : before, model, observedPulse };
  }
  return { before, after, model, observedPulse };
}
