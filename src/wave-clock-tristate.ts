// SPDX-License-Identifier: MPL-2.0

import { declaredSignalName, isDirectTracePort, traceSignalScope, type VideTrace } from "./rtl-trace";
import { evaluateTraceValue } from "./rtl-trace-values";
import type { ClockTrace } from "./wave-clock-observation";
import { replayClockDrive } from "./wave-clock-drive-delay";

type Context = NonNullable<ClockTrace["context"]>;
type Observation = Context["observations"][number];
type Graph = NonNullable<Context["temporalTrace"]>;
type Assignment = VideTrace["assignments"][number];
type Drive = { drive: string; strength: readonly [number, number] };
type ReplayedDrive = NonNullable<ReturnType<typeof replayClockDrive>>["before"];
type ClockDriver = Drive & {
  fullDrive: string;
  data: number;
  signal: string;
  dataSignal: string;
  location: Assignment["location"];
  dataObservation?: Observation;
  stableData?: ReplayedDrive["dataSample"];
  delay?: ReplayedDrive["lanes"];
  delayModel?: NonNullable<ReturnType<typeof replayClockDrive>>["model"];
  observedPulse?: boolean;
};
const defaultStrength = [3, 3] as const;

function resolvesBit(drivers: readonly Drive[], bit: number) {
  const known = [0, 0];
  const possible = [0, 0];
  for (const { drive, strength } of drivers) {
    const value = drive[bit];
    if (value === "z") continue;
    if (value === "x") {
      possible[0] = Math.max(possible[0], strength[0]);
      possible[1] = Math.max(possible[1], strength[1]);
    } else {
      const rail = value === "0" ? 0 : 1;
      known[rail] = Math.max(known[rail], strength[rail]);
      possible[rail] = Math.max(possible[rail], strength[rail]);
    }
  }
  if (known[0] > possible[1]) return { value: "0", decisive: known[0] };
  if (known[1] > possible[0]) return { value: "1", decisive: known[1] };
  return { value: possible[0] || possible[1] ? "x" : "z" };
}

function orderedDriverStates(
  choices: readonly ClockDriver[][],
  combinations: readonly ClockDriver[][],
  recorded: readonly (string | undefined)[],
) {
  if (choices.some(options => options.length > 2 || options.some(driver => driver.observedPulse))) return;
  let stride = 1;
  const steps: number[] = [];
  for (const options of [...choices].reverse()) {
    if (options.length === 2) steps.push(stride);
    stride *= options.length;
  }
  const values = recorded.filter((value, index) => index === 0 || value !== recorded[index - 1]);
  // Require evidence of intermediate net values in the recording.
  if (values.length < 3 || values.length > steps.length + 1 || values.includes(undefined)) return;
  const width = values[0]!.length;
  if (!width || values.some(value => value?.length !== width) ||
      choices.some(options => options.some(driver => driver.fullDrive.length !== width))) return;
  const resolved = combinations.map(drivers => {
    const full = drivers.map(({ fullDrive: drive, strength }) => ({ drive, strength }));
    return Array.from({ length: width }, (_, bit) => resolvesBit(full, bit).value).join("");
  });
  const states = new Set<number>();
  const complete = combinations.length - 1;
  const memo = new Map<string, boolean>();
  function visit(mask: number, index: number): boolean {
    if (resolved[mask] !== values[index]) return false;
    const key = mask + ":" + index;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let compatible = mask === complete && index === values.length - 1;
    for (const step of steps) {
      if (mask & step) continue;
      const next = mask | step;
      // A masked or redundant driver can change without changing the net.
      const nextIndex = resolved[next] === resolved[mask] ? index : index + 1;
      if (visit(next, nextIndex)) compatible = true;
    }
    if (compatible) states.add(mask);
    memo.set(key, compatible);
    return compatible;
  }
  if (visit(0, 0)) return states;
}

function stableSample(observation: Observation | undefined, tick: string) {
  if (!observation || observation.projected || observation.real ||
      observation.recordedSignal?.text || observation.historyTruncated) return;
  const time = BigInt(tick);
  const before = observation.history.findLast(sample => BigInt(sample.tick) < time) ?? observation.initial;
  const value = before?.value;
  if (!before || !value || value.length !== observation.width || !/^[01xz]+$/.test(value) ||
      observation.history.some(sample => sample.tick === tick && sample.value !== value)) return;
  return { tick: before.tick, bits: value };
}

function triStateDriver(assignment: Assignment, width: number) {
  if (assignment.kind !== "continuous" ||
      (!assignment.delayFreeContinuous && !assignment.continuousDriveStrength && !assignment.continuousDelayFs &&
        !assignment.continuousVariableDelay && !assignment.continuousDelayExpression && !assignment.continuousDelayTuple) ||
      assignment.hasUnresolvedOperands || assignment.targets.length !== 1 || assignment.guards?.length ||
      assignment.targetRange || assignment.targetIndex || assignment.targetField || assignment.targetElementIndex ||
      assignment.value?.op !== "conditional") return;
  const [, yes, no] = assignment.value.args;
  const releases = (arm: typeof yes) =>
    arm.op === "fillUnknown" && arm.args === "z" ||
    arm.op === "literal" && arm.args[0].length >= width && /^z+$/.test(arm.args[0]);
  if (yes.op === "signal" && releases(no)) return yes.args;
  if (no.op === "signal" && releases(yes)) return no.args;
}

export function sampleClockTriState(
  trace: ClockTrace,
  context: Context,
  graph: Graph,
  anchor: number,
  operation: AbortSignal,
) {
  const sample = graph.nodes[anchor];
  if (trace.scope !== "elaborated" || trace.compilation?.complete !== true || context.sourceMatch === "mismatched" ||
      sample.initialSample || sample.sampleOnly || sample.beforeTick ||
      sample.recordedWriter && sample.recordedWriter.evaluation?.tick !== sample.tick ||
      BigInt(sample.tick) < BigInt(context.historyStart) || BigInt(sample.tick) > BigInt(context.historyEnd)) return;

  const incoming = graph.edges.filter(edge => edge.target === anchor);
  const writers = new Set(incoming.map(edge => edge.assignment));
  if (writers.size !== 1) return;
  const [writerId] = writers;
  const writer = trace.assignments[writerId];
  if (writer?.kind !== "nonblocking" || writer.value?.op !== "signal" || writer.targets.length !== 1 ||
      writer.targetRange || writer.targetIndex || writer.targetField || writer.targetElementIndex ||
      writer.hasUnresolvedOperands || !incoming.some(edge => edge.kind === "trigger" &&
        graph.nodes[edge.source].tick === sample.tick && writer.inputs.some(input =>
          input.kind === "trigger" && (input.edge === "rising" || input.edge === "falling") &&
          input.signal === graph.nodes[edge.source].signal))) return;

  const bus = writer.value.args;
  const declarations = new Map(trace.signals.map(signal => [signal.id, signal]));
  const observations = new Map(context.observations.map(observation => [observation.signal, observation]));
  const binding = observations.get(bus)?.recordedSignal;
  const destinationRange = declarations.get(trace.root)?.packedRange;
  if (!binding || !destinationRange || Math.abs(destinationRange[0] - destinationRange[1]) + 1 !== binding.width)
    return;
  const bit = sample.bit;
  if (bit !== undefined && (bit < Math.min(...destinationRange) || bit > Math.max(...destinationRange))) return;
  const offset = bit === undefined ? undefined : Math.abs(destinationRange[0] - bit);
  const project = (bits: string) => offset === undefined ? bits : bits[offset];
  const busObservation = observations.get(bus);
  if (!busObservation || busObservation.historyTruncated || busObservation.projected || busObservation.real ||
      busObservation.recordedSignal?.text || !sample.value) return;
  const recorded = stableSample(busObservation, sample.tick);
  const boundary = BigInt(sample.tick);
  const previous = busObservation.history.findLast(event => BigInt(event.tick) < boundary) ??
    busObservation.initial;
  const recordedValues = new Set(
    [previous, ...busObservation.history.filter(event => event.tick === sample.tick)]
      .flatMap(event => event?.value ? [project(event.value)] : []),
  );
  if (!recordedValues.has(sample.value)) return;
  const stableRecordedValue = recorded ? project(recorded.bits)
    : offset !== undefined && recordedValues.size === 1 && previous?.value !== undefined &&
      busObservation.history.filter(event => event.tick === sample.tick)
        .every(event => event.value !== undefined && project(event.value) === project(previous.value))
      ? project(previous.value) : undefined;

  const name = (id: number) => {
    const declaration = declarations.get(id);
    const scope = declaration && traceSignalScope(declaration);
    if (declaration && scope) return scope + "." + declaredSignalName(declaration.name);
  };
  const byTarget = new Map<number, Assignment[]>();
  const assignmentIds = new Map(trace.assignments.map((assignment, index) => [assignment, index]));
  const ports = new Map<number, Set<number>>();
  for (const assignment of trace.assignments) {
    for (const target of assignment.targets) {
      const list = byTarget.get(target) ?? [];
      list.push(assignment);
      byTarget.set(target, list);
    }
    if (!isDirectTracePort(assignment) || assignment.targetIndex) continue;
    const [target] = assignment.targets;
    const { signal: source } = assignment.inputs[0];
    const links = ports.get(target) ?? new Set();
    links.add(source);
    ports.set(target, links);
  }
  // Reciprocal elaborated links and a common wave ID identify the same
  // resolved net across hierarchy. A directed port can be a separate driver.
  const network = new Set([bus]);
  for (const target of network) {
    operation.throwIfAborted();
    for (const source of ports.get(target) ?? []) {
      const sourceBinding = observations.get(source)?.recordedSignal;
      if (ports.get(source)?.has(target) && sourceBinding?.id === binding.id &&
          sourceBinding.width === binding.width && !observations.get(source)?.projected) network.add(source);
    }
  }
  const busName = name(bus);
  if (!busName || trace.frontier.some(entry => network.has(entry.signal))) return;
  const netAssignments = [...network].flatMap(target => (byTarget.get(target) ?? []).flatMap(assignment =>
    isDirectTracePort(assignment) && !assignment.targetIndex && network.has(assignment.inputs[0].signal)
      ? [] : [{ target, assignment }],
  ));
  const singlePlainDriver = netAssignments.length === 1 &&
    [...network].every(id => declarations.get(id)?.plainResolvedNet);
  const orderedNetValues = context.vcsFsdb && context.provider.sampling === "orderedChanges" &&
    netAssignments.length > 1 && [...network].every(id => declarations.get(id)?.plainResolvedNet)
    ? [previous?.value, ...busObservation.history.filter(event => event.tick === sample.tick).map(event => event.value)]
    : undefined;
  const netWave = binding.width === 1 && singlePlainDriver ? busObservation : undefined;
  const singleDriverWave = netWave && (context.vcsFsdb && context.provider.sampling === "orderedChanges"
    ? { observation: netWave, ordered: true as const }
    : context.verilatorVcd ? { observation: netWave, ordered: false as const } : undefined);
  const choices: ClockDriver[][] = [];
  let hasExplicitStrength = false;
  let hasDelay = false;
  for (const { target, assignment } of netAssignments) {
    const data = triStateDriver(assignment, binding.width);
    const signal = name(target);
    const dataSignal = data === undefined ? undefined : name(data);
    if (data === undefined || !signal || !dataSignal || !assignment.value) return;
    const strength = assignment.continuousDriveStrength ?? defaultStrength;
    hasExplicitStrength ||= assignment.continuousDriveStrength !== undefined;
    const delayedAssignment = assignment.continuousDelayFs || assignment.continuousVariableDelay ||
      assignment.continuousDelayExpression || assignment.continuousDelayTuple;
    const delayed = delayedAssignment && replayClockDrive(
      assignment, data, observations, binding.width, offset, context.scale,
      context.historyStart, sample.tick, !!context.vcsFsdb, context.elaborationBackend === "verilator",
      context.verilatorDelayArity?.[assignmentIds.get(assignment)!], operation,
      assignment.continuousDriveStrength ? undefined : singleDriverWave,
      offset !== undefined && (orderedNetValues?.length ?? 0) >= 3,
    );
    if (delayedAssignment && !delayed) return;
    hasDelay ||= !!delayed;
    const driven = !delayed && evaluateTraceValue(assignment.value, binding.width, id => {
      const observation = observations.get(id);
      if (network.has(id) || !observation || observation.projected || observation.real || observation.recordedSignal?.text)
        return;
      return {
        width: observation.width, signed: observation.signed, range: observation.range,
        bits: stableSample(observation, sample.tick)?.bits,
      };
    });
    const fullBits = delayed?.before.fullBits ?? driven?.bits;
    if (fullBits === undefined) return;
    const withStrength = (bits: string) => [...bits].map(value =>
      value === "0" && strength[0] === 0 || value === "1" && strength[1] === 0 ? "z" : value,
    ).join("");
    const dataObservation = observations.get(data);
    const base = {
      data, signal, dataSignal, strength, location: assignment.location, dataObservation,
      drive: withStrength(project(fullBits)),
      fullDrive: withStrength(fullBits),
      stableData: delayed ? delayed.before.dataSample : stableSample(dataObservation, sample.tick),
      delay: delayed?.before.lanes,
      delayModel: delayed?.model,
      observedPulse: delayed?.observedPulse,
    };
    const samples = [base];
    for (const drive of [delayed?.during, delayed?.after]) {
      if (!drive) continue;
      samples.push({
        ...base, drive: withStrength(drive.bits), fullDrive: withStrength(drive.fullBits),
        stableData: drive.dataSample, delay: drive.lanes,
      });
    }
    choices.push(samples);
  }
  if (!choices.length) return;
  if ((hasExplicitStrength || hasDelay) && [...network].some(id => !declarations.get(id)?.plainResolvedNet)) return;
  const observed = sample.value;
  const sameTick = choices.some(options => options.length > 1);
  if (!sameTick && stableRecordedValue !== observed) return;
  let drivers = choices.map(options => options[0]);
  let matchingChoices: typeof drivers[] | undefined;
  let matchedOrderedDrivers = false;
  let matchedWholeSample = false;
  if (sameTick) {
    const verilator = context.elaborationBackend === "verilator";
    const confirmedAtCapture = singleDriverWave && choices.length === 1 && choices[0].some(driver =>
      driver.delay?.some(lane => lane.collision?.tick === sample.tick ||
        lane.effectiveTick === sample.tick && lane.observedDelay));
    const before = choices[0][0];
    const after = choices[0].at(-1)!;
    const asBinary = (bits: string) => bits.replace(/z/g, "0");
    const settled = busObservation.history.findLast(event => event.tick === sample.tick)?.value;
    const recordedVerilatorEdge = context.verilatorVcd && singlePlainDriver && !hasExplicitStrength &&
      choices[0].length === 2 && (after.delayModel === "verilatorRiseFall" || after.delayModel === "verilatorSingleDelay") &&
      after.delay?.some(lane => lane.effectiveTick === sample.tick) && previous?.value !== undefined &&
      settled !== undefined && /^[01]+$/.test(project(previous.value)) && /^[01]+$/.test(project(settled)) &&
      asBinary(before.drive) !== asBinary(after.drive) &&
      asBinary(before.drive) === project(previous.value) && asBinary(after.drive) === project(settled);
    if (verilator && !confirmedAtCapture && !recordedVerilatorEdge) return;
    const highImpedanceAsZero = verilator && (recordedVerilatorEdge || choices[0].some(driver =>
      driver.delay?.some(lane => lane.effectiveTick === sample.tick && lane.highImpedanceRecordedAsZero)));
    let combinations: typeof drivers[] = [[]];
    for (const options of choices) {
      if (combinations.length * options.length > 64) return;
      combinations = combinations.flatMap(combination => options.map(driver => [...combination, driver]));
    }
    const orderedStates = orderedNetValues && orderedDriverStates(choices, combinations, orderedNetValues);
    const destinationObservation = observations.get(trace.root);
    const recordsFourStates = destinationObservation && [
      destinationObservation.initial, ...destinationObservation.history,
    ].some(event => event?.value && /[xz]/.test(event.value));
    let matching = combinations.map((combination, index) => ({
      combination,
      index,
      resolved: Array.from(observed, (_, index) => resolvesBit(combination, index).value).join(""),
    })).filter(({ resolved, index }) => {
      if (orderedStates && !orderedStates.has(index)) return false;
      if (verilator) {
        const recordedValue = highImpedanceAsZero ? asBinary(resolved) : resolved;
        return !resolved.includes("x") && recordedValues.has(recordedValue) && recordedValue === observed;
      }
      return recordedValues.has(resolved) && (resolved === observed ||
        // A two-state destination may also have sampled a four-state input.
        !recordsFourStates && resolved.replace(/[xz]/g, "0") === observed);
    });
    const wholeDestination = context.wholeClockDestination;
    if (orderedStates && offset !== undefined && wholeDestination?.width === binding.width &&
        !trace.assignments.some((assignment, index) => index !== writerId && assignment.targets.includes(trace.root))) {
      const prior = wholeDestination.history.findLast(event => BigInt(event.tick) < boundary) ?? wholeDestination.initial;
      const events = wholeDestination.history.filter(event => event.tick === sample.tick);
      let wholeValue = events.length === 1 ? events[0].value : undefined;
      const selectedChange = context.selectedTransition;
      if (prior?.value?.length === binding.width && events.length > 1 && selectedChange?.tick === sample.tick &&
          events.every(event => event.value?.length === binding.width)) {
        let previousBit = project(prior.value);
        const bitChanges = events.filter(({ value }) => {
          const bit = project(value!);
          const changed = bit !== previousBit;
          previousBit = bit;
          return changed;
        });
        wholeValue = bitChanges[selectedChange.orderAtTick - 1]?.value;
      }
      const fourStateDestination = /[xz]/.test(wholeDestination.initial?.value ?? "") ||
        wholeDestination.history.some(event => BigInt(event.tick) <= boundary && /[xz]/.test(event.value ?? ""));
      if (wholeValue && prior?.value && wholeValue.length === binding.width && wholeValue !== prior.value &&
          fourStateDestination && project(wholeValue) === observed) {
        const wholeMatching = matching.filter(({ combination }) => {
          const full = combination.map(({ fullDrive: drive, strength }) => ({ drive, strength }));
          return Array.from(wholeValue, (_, bit) => resolvesBit(full, bit).value).join("") === wholeValue;
        });
        if (wholeMatching.length) {
          matching = wholeMatching;
          matchedWholeSample = true;
        }
      }
    }
    if (!matching.length || (verilator ? matching.length !== 1 :
      matching.some(({ resolved }) => resolved !== observed))) return;
    matchedOrderedDrivers = !!orderedStates;
    drivers = matching[0].combination;
    if (matching.length > 1) matchingChoices = matching.map(({ combination }) => combination);
  }
  const active = drivers.filter(driver => /[^z]/.test(driver.drive));
  const opposed = Array.from(observed).some((_, bit) =>
    active.some(driver => driver.drive[bit] === "0") && active.some(driver => driver.drive[bit] === "1"));
  const bits = Array.from(observed, (_, index) => resolvesBit(active, index));
  const expected = bits.map(bit => bit.value).join("");
  const matchesWave = expected === observed;
  const strengthModelOnly = hasExplicitStrength && context.elaborationBackend === "verilator";
  const useStrength = hasExplicitStrength && !strengthModelOnly && matchesWave &&
    (!matchingChoices || matchedOrderedDrivers);
  const contributes = (driver: Drive, resolved: typeof bits) => resolved.some(({ value, decisive }, index) => {
    const drive = driver.drive[index];
    if (drive === "z") return false;
    if (!useStrength || decisive === undefined) return true;
    return drive === value && driver.strength[value === "0" ? 0 : 1] === decisive;
  });
  const contributors = new Set(active.filter(driver => contributes(driver, bits)));
  const strengthResolved = useStrength && !matchingChoices && bits.some(({ value, decisive }, index) =>
    decisive !== undefined && active.some(({ drive, strength }) =>
      drive[index] !== "z" && (drive[index] !== value || strength[value === "0" ? 0 : 1] !== decisive)));
  const state = matchingChoices ? "ambiguousSameTick" as const
    : expected !== observed ? "waveformMismatch" as const
    : !active.length ? "released" as const
    : expected.includes("x") && active.some(driver => driver.drive.includes("x")) ? "unknownDrive" as const
    : expected.includes("x") && opposed ? "opposedDrivers" as const
    : strengthResolved ? "strengthResolved" as const
    : active.length === 1 ? "singleDriver" as const : "multipleDrivers" as const;
  const netIds = new Map([...network].map(id => [name(id), id]));
  const possibleDrivers = matchingChoices && new Set(matchingChoices.flatMap(combination => {
    const resolved = Array.from(observed, (_, index) => resolvesBit(combination, index));
    return combination.filter(driver => contributes(driver, resolved));
  }));

  return {
    evidence: {
      signal: busName, tick: sample.tick, value: observed, expected, state,
      ...(sameTick && { timing: "compatibleWithSampledValue" as const }),
      ...(matchedOrderedDrivers && { matchedOrderedDrivers: true as const }),
      ...(matchedWholeSample && { matchedWholeSample: true as const }),
      ...(strengthModelOnly && { strengthModelOnly: true as const }),
      drivers: drivers.map((driver, index) => {
        const alternatives = matchingChoices && [...new Set(matchingChoices.map(choice => choice[index]))];
        const variable = alternatives && alternatives.length > 1;
        return {
          signal: driver.signal, dataSignal: driver.dataSignal, location: driver.location,
          possibleDrives: variable ? [...new Set(alternatives.map(choice => choice.drive))] : undefined,
          drive: variable ? undefined : driver.drive,
          delay: variable ? undefined : driver.delay,
          delayModel: driver.delayModel,
          ...(driver.observedPulse && { observedPulse: true as const }),
          ...(hasExplicitStrength && { strength: driver.strength }),
          ...(matchesWave && !variable && active.includes(driver) &&
            !(possibleDrivers ?? contributors).has(driver) && { masked: true as const }),
        };
      }),
    },
    route(path: readonly string[]) {
      const [source, target] = path;
      const nets = path.slice(1, -1);
      if (!nets.length || nets.at(-1) !== busName || !nets.every(net => netIds.has(net))) return;
      const candidates = drivers.filter(driver => driver.signal === target && driver.dataSignal === source);
      if (!candidates.length) return;
      // A recording can omit the input event or the four-state drive value.
      if (hasDelay && !matchesWave) return { status: "possible" as const };
      const driver = [...(possibleDrivers ?? contributors)].find(entry => entry.signal === target && entry.dataSignal === source);
      if (!driver) return { status: "unobserved" as const };
      const value = driver.stableData?.bits;
      const sourceRange = declarations.get(driver.data)?.packedRange;
      const sourceBit = offset === undefined || !sourceRange || value?.length !== binding.width
        ? undefined : sourceRange[0] + (sourceRange[1] >= sourceRange[0] ? offset : -offset);
      if (!value || !driver.stableData) return;
      const witness = [{
        signal: source, binding: driver.dataObservation?.waveformSignal,
        bit: sourceBit, tick: driver.stableData.tick,
        value: sourceBit === undefined ? value : project(value), changeOrder: undefined,
      }, ...path.slice(1, -1).map(signal => {
        const id = netIds.get(signal);
        const range = id === undefined ? undefined : declarations.get(id)?.packedRange;
        const bit = offset === undefined || !range
          ? undefined : range[0] + (range[1] >= range[0] ? offset : -offset);
        return {
          signal, binding: id === undefined ? undefined : observations.get(id)?.waveformSignal,
          bit, tick: sample.tick, value: observed, changeOrder: undefined,
        };
      })];
      return {
        status: contributors.size === 1 && matchesWave && !strengthModelOnly && !sameTick &&
          !!recorded && !driver.observedPulse &&
          !expected.includes("x") && !sample.inferredClockSample
          ? "consistentWithObservations" as const : "possible" as const,
        witness,
      };
    },
  };
}
