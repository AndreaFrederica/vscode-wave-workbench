// SPDX-License-Identifier: MPL-2.0

import { declaredSignalName, isDirectTracePort, traceSignalScope, type VideTrace } from "./rtl-trace";
import { evaluateGuard, matchesEdge, resolveTargetIndex } from "./rtl-trace-candidates";
import { evaluateTraceValue } from "./rtl-trace-values";
import type { ClockTrace } from "./wave-clock-observation";
import { replayClockDrive } from "./wave-clock-drive-delay";
import { packedCoordinateRange, packedCoordinateSelectionWidth } from "./wave-compare-project";

type Context = NonNullable<ClockTrace["context"]>;
type Observation = Context["observations"][number];
type Graph = NonNullable<Context["temporalTrace"]>;
type Assignment = VideTrace["assignments"][number];
type Trigger = Assignment["inputs"][number];
type CaptureSource = { writer: Assignment; trigger: Trigger };
type WaveformQualification = { sequence: number; enabled: boolean };
type OperandSample = typeof stableSample;
type CaptureEdge = {
  clock: string; edge: "rising" | "falling"; order: number;
  waveformSequence?: { clock: number; destination: number };
  qualifierWaveform?: (WaveformQualification & { clock: string })[];
};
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
  return possible[0] || possible[1] ? { value: "x", rails: possible } : { value: "z" };
}

function orderedDriverStates(
  choices: readonly ClockDriver[][],
  combinations: readonly ClockDriver[][],
  recorded: readonly (string | undefined)[],
  coalescingDrivers: ReadonlySet<number>,
) {
  if (choices.some((options, index) => !coalescingDrivers.has(index) &&
    (options.length > 2 || options.some(driver => driver.observedPulse)))) return;
  let stride = 1;
  const steps: { stride: number; options: ClockDriver[]; coalesces: boolean }[] = [];
  for (let index = choices.length - 1; index >= 0; index--) {
    const options = choices[index];
    if (options.length > 1) steps.push({ stride, options, coalesces: coalescingDrivers.has(index) });
    stride *= options.length;
  }
  const values = recorded.filter((value, index) => index === 0 || value !== recorded[index - 1]);
  // Require evidence of intermediate net values in the recording.
  const maxChanges = steps.reduce((total, { options }) => total + options.length - 1, 0);
  if (values.length < 3 || values.length > maxChanges + 1 || values.includes(undefined)) return;
  const width = values[0]!.length;
  if (!width || values.some(value => value?.length !== width) ||
      choices.some(options => options.some(driver => driver.fullDrive.length !== width))) return;
  const resolved = combinations.map(drivers => {
    const full = drivers.map(({ fullDrive: drive, strength }) => ({ drive, strength }));
    return Array.from({ length: width }, (_, bit) => resolvesBit(full, bit).value).join("");
  });
  const states = values.map(() => new Set<number>());
  const memo = new Map<string, boolean>();
  function visit(state: number, index: number): boolean {
    if (resolved[state] !== values[index]) return false;
    const key = state + ":" + index;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    // If the last request repeats the current drive, the intervening
    // requests may all coalesce. The effective drive retains its provenance.
    let compatible = index === values.length - 1 && steps.every(({ stride, options, coalesces }) => {
      const position = Math.floor(state / stride) % options.length;
      return position === options.length - 1 || coalesces &&
        options[position].fullDrive === options.at(-1)!.fullDrive;
    });
    for (const { stride, options, coalesces } of steps) {
      const position = Math.floor(state / stride) % options.length;
      for (let candidate = position + 1; candidate < options.length; candidate++) {
        if (coalesces && options[position].fullDrive === options[candidate].fullDrive) continue;
        const next = state + (candidate - position) * stride;
        // A masked change can advance one driver without changing the net.
        // Skipping an intermediate request also covers coalesced evaluation.
        const nextIndex = resolved[next] === resolved[state] ? index : index + 1;
        if (visit(next, nextIndex)) compatible = true;
      }
    }
    if (compatible) states[index].add(state);
    memo.set(key, compatible);
    return compatible;
  }
  if (visit(0, 0)) return { values: values as string[], states };
}

function matchingNetOccurrences(net: readonly string[], captures: readonly string[], selection: number) {
  const value = captures[selection];
  if (value === undefined) return;
  // Consecutive destination changes must read successive occurrences in
  // the same net history. Keep the full range admitted by both directions.
  let earliest = 0;
  for (let capture = 0; capture < selection; capture++) {
    const index = net.indexOf(captures[capture], earliest);
    if (index < 0) return;
    earliest = index + 1;
  }
  let latest = net.length - 1;
  for (let capture = captures.length - 1; capture > selection; capture--) {
    if (latest < 0) return;
    const index = net.lastIndexOf(captures[capture], latest);
    if (index < 0) return;
    latest = index - 1;
  }
  const matches = new Set<number>();
  for (let occurrence = earliest; occurrence <= latest; occurrence++) {
    if (net[occurrence] === value) matches.add(occurrence);
  }
  if (matches.size) return matches;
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

function directClockWrite(assignment: Assignment | undefined, target: number) {
  return assignment?.kind === "nonblocking" &&
    assignment.targets.length === 1 && assignment.targets[0] === target &&
    !assignment.targetField && !assignment.targetElementIndex && !assignment.hasUnresolvedOperands &&
    !assignment.waitEntries?.length && !assignment.standaloneWaitEntries?.length;
}

function fullClockWrite(assignment: Assignment, target: number) {
  return directClockWrite(assignment, target) && !assignment.targetRange && !assignment.targetCoordinates?.length &&
    !assignment.targetIndex && !assignment.targetIndexedPart;
}

function clockCaptureBus(assignment: Assignment | undefined, target: number) {
  if (!assignment || !fullClockWrite(assignment, target) || assignment.value?.op !== "signal") return;
  return assignment.value.args;
}

function stableCaptureGuard(
  assignment: Assignment, observations: ReadonlyMap<number, Observation>, tick: string,
  sampleOperand = stableSample,
) {
  if (assignment.hasUnresolvedOperands || assignment.caseEntries?.length ||
      assignment.waitEntries?.length || assignment.standaloneWaitEntries?.length) return;
  let uncertain = false;
  for (const guard of assignment.guards ?? []) {
    const value = guard.expression && evaluateGuard(guard.expression, id => {
      const observation = observations.get(id);
      const sample = sampleOperand(observation, tick);
      return observation && sample && { bits: sample.bits, width: observation.width,
        signed: observation.signed, range: observation.range };
    });
    if (value == null) uncertain = true;
    else if ((value === 1) !== guard.takenWhenTrue) return false;
  }
  if (!uncertain) return true;
}

function exclusiveCaptureBranches(a: Assignment, b: Assignment) {
  return a.process?.uri !== undefined && !!b.process && a.process.uri === b.process.uri &&
    a.instance === b.instance && a.process.range.start.line === b.process.range.start.line &&
    a.process.range.start.character === b.process.range.start.character &&
    (a.guards ?? []).some(left => left.expression && (b.guards ?? []).some(right =>
      right.expression && left.takenWhenTrue !== right.takenWhenTrue &&
      left.location.uri === right.location.uri &&
      left.location.range.start.line === right.location.range.start.line &&
      left.location.range.start.character === right.location.range.start.character &&
      JSON.stringify(left.expression) === JSON.stringify(right.expression)));
}

function uniqueCaptureSource(windows: readonly ReadonlyMap<number, CaptureSource[]>[]) {
  const selected = windows.length - 1;
  const assigned = new Map<number, number>();
  function assign(write: number, visited: Set<number>, excludedSelectedEdge?: number): boolean {
    for (const edge of windows[write].keys()) {
      if ((write === selected && edge === excludedSelectedEdge) || visited.has(edge)) continue;
      visited.add(edge);
      const previous = assigned.get(edge);
      if (previous !== undefined && !assign(previous, visited, excludedSelectedEdge)) continue;
      assigned.set(edge, write);
      return true;
    }
    return false;
  }
  for (let write = 0; write <= selected; write++) {
    if (!assign(write, new Set())) return;
  }
  const edge = [...assigned].find(([, write]) => write === selected)![0];
  const sources = windows[selected].get(edge)!;
  if (sources.length !== 1) return;
  // Removing the selected edge from the matching lets an augmenting path
  // find any alternative allocation for the selected write.
  assigned.delete(edge);
  if (assign(selected, new Set(), edge)) return;
  return { edge, writer: sources[0].writer };
}

function orderedCaptureEdge(
  writers: readonly Assignment[], observations: ReadonlyMap<number, Observation>,
  tick: string, captures: Observation["history"], selected: number,
  guards: ReadonlyMap<Assignment, boolean | undefined>,
  mayWriteBit: (writer: Assignment, sampleOperand?: OperandSample) => boolean | undefined,
  target: number, fullDestination: boolean,
) {
  if (!writers.length) return;
  const clocks = new Map<number, Map<CaptureEdge["edge"], CaptureSource[]>>();
  let hasQualifiers = false;
  let sharedProcess = false;
  for (const writer of writers) {
    const triggers = writer.inputs.filter(input => input.kind === "trigger");
    if (!triggers.length || writer.triggerResolved === false) return;
    sharedProcess ||= triggers.length > 1;
    for (const trigger of triggers) {
      if (trigger.edge !== "rising" && trigger.edge !== "falling" && trigger.edge !== "either") return;
      hasQualifiers ||= trigger.triggerQualifier !== undefined;
      const edges = clocks.get(trigger.signal) ?? new Map<CaptureEdge["edge"], CaptureSource[]>();
      const directions: CaptureEdge["edge"][] = trigger.edge === "either" ? ["rising", "falling"] : [trigger.edge];
      for (const edge of directions) {
        const candidates = edges.get(edge) ?? [];
        if (candidates.some(candidate => !exclusiveCaptureBranches(candidate.writer, writer))) return;
        sharedProcess ||= candidates.length > 0;
        edges.set(edge, [...candidates, { writer, trigger }]);
      }
      clocks.set(trigger.signal, edges);
    }
  }
  const boundary = BigInt(tick);
  type RecordedEvent = Observation["history"][number]["recordedEvent"];
  const ordered = (events: readonly { recordedEvent?: Observation["history"][number]["recordedEvent"] }[]) =>
    events.every(({ recordedEvent }, index) => recordedEvent &&
      recordedEvent.id === events[0].recordedEvent?.id && recordedEvent.sequence >= 0 &&
      recordedEvent.sequence > (events[index - 1]?.recordedEvent?.sequence ?? -1));
  const edges: { signal: number; edge: CaptureEdge["edge"]; sources: CaptureSource[]; recordedEvent?: RecordedEvent }[] = [];
  const recordIds = new Set([captures[0]?.recordedEvent?.id]);
  const recorded = [...captures];
  let globalSequence = ordered(captures);
  for (const [signal, triggerEdges] of clocks) {
    const clock = observations.get(signal);
    if (!clock || clock.width !== 1 || clock.projected || clock.historyTruncated ||
        clock.historyLimitedToTransition) return;
    let prior = (clock.history.findLast(event => BigInt(event.tick) < boundary) ?? clock.initial)?.value;
    if (!prior || !/^[01xz]$/.test(prior)) return;
    const events = clock.history.filter(event => event.tick === tick);
    if (events.length) {
      const id = events[0].recordedEvent?.id;
      globalSequence &&= !recordIds.has(id) && ordered(events);
      recordIds.add(id);
      recorded.push(...events);
    }
    for (const { value, recordedEvent } of events) {
      if (!value || !/^[01xz]$/.test(value)) return;
      for (const [edge, sources] of triggerEdges) {
        if (matchesEdge(prior, value, edge)) edges.push({ signal, edge, sources, recordedEvent });
      }
      prior = value;
    }
  }
  if (!edges[selected] || !captures[selected]) return;
  const sequences = recorded.map(event => event.recordedEvent?.sequence);
  if (globalSequence && new Set(sequences).size === sequences.length) {
    edges.sort((left, right) => left.recordedEvent!.sequence - right.recordedEvent!.sequence);
    const sequenceOwners = new Map(recorded.map(({ recordedEvent }) => [recordedEvent!.sequence, recordedEvent!.id]));
    let conflictingOperandSequence = false;
    const qualifierWaveform: (WaveformQualification & { signal: number })[] = [];
    const eligibleAt = (event: typeof edges[number], cutoff: number, expected?: string) => {
      const sequence = event.recordedEvent!.sequence;
      const sampleOrdered = (observation: Observation | undefined, atTrigger: boolean) => {
        if (observation?.historyLimitedToTransition) return;
        const stable = stableSample(observation, tick);
        if (stable || !observation || !observation.recordedSignal || observation.recordedSignal.text ||
            observation.projected || observation.real || observation.historyTruncated)
          return stable;
        const slot = observation.history.filter(event => event.tick === tick);
        const id = slot[0]?.recordedEvent?.id;
        if (id !== observation.recordedSignal.id ||
            (!sharedProcess && !atTrigger && recordIds.has(id)) || !ordered(slot)) return;
        for (const { recordedEvent } of slot) {
          const order = recordedEvent!.sequence;
          const owner = sequenceOwners.get(order);
          if (owner !== undefined && owner !== id) {
            conflictingOperandSequence = true;
            return;
          }
          sequenceOwners.set(order, id);
        }
        const atEdge = slot.findLast(sample => sample.recordedEvent!.sequence < sequence ||
          (atTrigger || sharedProcess) && sample.recordedEvent!.sequence === sequence) ??
          observation.history.findLast(event => BigInt(event.tick) < boundary) ?? observation.initial;
        const bits = atEdge?.value;
        if (!atEdge || !bits || bits.length !== observation.width || !/^[01xz]+$/.test(bits) ||
            (!atTrigger && slot.some(sample => sample.recordedEvent!.sequence > sequence &&
              sample.recordedEvent!.sequence < cutoff && sample.value !== bits))) return;
        return { bits, tick: atEdge.tick };
      };
      const sampleOperand: OperandSample = observation => sampleOrdered(observation, false);
      return event.sources.filter(({ writer, trigger }) => {
        const qualifier = trigger.triggerQualifier;
        const qualifies = qualifier && evaluateGuard(qualifier, id => {
          const observation = observations.get(id);
          const value = sampleOrdered(observation, true);
          return observation && value && { bits: value.bits, width: observation.width,
            range: observation.range, signed: observation.signed };
        });
        if (qualifies != null) {
          if (!qualifierWaveform.some(item => item.sequence === sequence))
            qualifierWaveform.push({ signal: event.signal, sequence, enabled: qualifies === 1 });
          if (qualifies !== 1) return false;
        }
        const enabled = guards.get(writer) === true || stableCaptureGuard(writer, observations, tick, sampleOperand) !== false;
        if (!enabled || mayWriteBit(writer, sampleOperand) === false) return false;
        if (!expected || !writer.value || !fullClockWrite(writer, target)) return true;
        const computed = evaluateTraceValue(writer.value, expected.length, id => {
          const observation = observations.get(id);
          const sample = sampleOperand(observation, tick);
          return observation && sample && { bits: sample.bits, width: observation.width,
            range: observation.range, signed: observation.signed };
        });
        return !computed || !/^[01]+$/.test(computed.bits) || computed.bits === expected;
      });
    };
    const destination = captures[selected].recordedEvent!.sequence;
    if (sharedProcess) {
      const windows = captures.slice(0, selected + 1).map(({ value, recordedEvent }) => {
        const candidates = new Map<number, CaptureSource[]>();
        const expected = fullDestination && value && /^[01]+$/.test(value) ? value : undefined;
        for (const [index, event] of edges.entries()) {
          if (event.recordedEvent!.sequence >= recordedEvent!.sequence) break;
          const sources = eligibleAt(event, recordedEvent!.sequence, expected);
          if (sources.length) candidates.set(index, sources);
        }
        return candidates;
      });
      const match = !conflictingOperandSequence && uniqueCaptureSource(windows);
      if (!match) return;
      const { signal, edge, recordedEvent } = edges[match.edge];
      return { signal, edge, order: selected + 1, writer: match.writer,
        waveformSequence: { clock: recordedEvent!.sequence, destination }, qualifierWaveform };
    }
    const enabledEdges = edges.filter(event => eligibleAt(event, Number.POSITIVE_INFINITY).length);
    const possibleEdges = conflictingOperandSequence ? edges : enabledEdges;
    const edge = possibleEdges[selected];
    // At most one write can come from each edge. Two saturated prefixes
    // make exactly one new edge available for the selected visible write.
    const priorCommit = captures[selected - 1]?.recordedEvent?.sequence ?? -1;
    const available = (sequence: number) =>
      possibleEdges.filter(event => event.recordedEvent!.sequence < sequence).length;
    if (!conflictingOperandSequence && edge && captures.slice(0, selected).every(({ recordedEvent }, index) =>
      available(recordedEvent!.sequence) >= index + 1) &&
      available(priorCommit) === selected && available(destination) === selected + 1)
      return { signal: edge.signal, edge: edge.edge, order: selected + 1, writer: edge.sources[0].writer,
        waveformSequence: { clock: edge.recordedEvent!.sequence, destination },
        qualifierWaveform: qualifierWaveform.filter(qualification => qualification.sequence < destination) };
    if (possibleEdges.length !== captures.length || captures.some(({ recordedEvent }, index) =>
      available(recordedEvent!.sequence) < index + 1)) return;
  }
  if (!hasQualifiers && !sharedProcess && clocks.size === 1 && edges.length === captures.length &&
      writers.every(writer => guards.get(writer) === true && mayWriteBit(writer) === true)) {
    const edge = edges[selected];
    return { signal: edge.signal, edge: edge.edge, order: selected + 1, writer: edge.sources[0].writer };
  }
}

function clockCaptureSlot(trace: ClockTrace, context: Context, sample: Graph["nodes"][number], bitOnly = false) {
  if (sample.initialSample || sample.sampleOnly || sample.beforeTick ||
      sample.inferredClockSample || sample.sameValueWrite) return;
  const destination = context.observations.find(observation => observation.signal === trace.root);
  if (bitOnly && sample.bit !== undefined && destination?.projected && destination.bit === sample.bit &&
      destination.width === 1 && !destination.historyTruncated) {
    let prior = (destination.history.findLast(event => BigInt(event.tick) < BigInt(sample.tick)) ?? destination.initial)?.value;
    const slot = destination.history.filter(event => event.tick === sample.tick);
    if (!prior || slot.some(event => !event.value)) return;
    const events = slot.filter(event => {
      const changed = event.value !== prior;
      prior = event.value;
      return changed;
    });
    const selection = context.selectedTransition;
    if (selection && selection.tick !== sample.tick) return;
    const selected = selection ? selection.orderAtTick - 1 : events.length === 1 ? 0 : -1;
    if (events[selected]?.value === sample.value) return { full: destination, events, selected };
    return;
  }
  const full = sample.bit === undefined ? destination && !destination.historyTruncated && !destination.projected
    ? destination : undefined : context.wholeClockDestination;
  if (!full) return;
  const boundary = BigInt(sample.tick);
  const prior = full.history.findLast(event => BigInt(event.tick) < boundary) ?? full.initial;
  const slot = full.history.filter(event => event.tick === sample.tick);
  if (prior?.value?.length !== full.width || slot.some(event => event.value?.length !== full.width)) return;
  let previous = prior.value;
  const events = slot.filter(event => {
    if (event.value === previous) return false;
    previous = event.value!;
    return true;
  });
  if (sample.bit === undefined) {
    const selected = (sample.orderAtTick ?? 1) - 1;
    if (events[selected]?.value === sample.value) return { full, events, selected };
    return;
  }
  const selection = context.selectedTransition;
  const range = trace.signals.find(signal => signal.id === trace.root)?.packedRange;
  if (selection && selection.tick !== sample.tick || !range || Math.abs(range[0] - range[1]) + 1 !== full.width) return;
  const offset = Math.abs(range[0] - sample.bit);
  if (offset >= full.width || sample.bit < Math.min(...range) || sample.bit > Math.max(...range)) return;
  let previousBit = prior.value[offset];
  if (bitOnly || !selection) {
    const changes = events.filter(event => {
      const value = event.value![offset];
      const changed = value !== previousBit;
      previousBit = value;
      return changed;
    });
    const selected = selection ? selection.orderAtTick - 1 : changes.length === 1 ? 0 : -1;
    const event = changes[selected];
    if (event?.value?.[offset] === sample.value)
      return bitOnly ? { full, events: changes, selected } : { full, events, selected: events.indexOf(event) };
    return;
  }
  let order = 0;
  for (const [selected, event] of events.entries()) {
    const value = event.value![offset];
    if (value !== previousBit && ++order === selection.orderAtTick)
      return value === sample.value ? { full, events, selected } : undefined;
    previousBit = value;
  }
}

export function clockCaptureWrite(trace: ClockTrace, context: Context, sample: Graph["nodes"][number]) {
  if (!context.vcsFsdb || context.provider.sampling !== "orderedChanges" || context.sourceMatch === "mismatched" ||
      trace.scope !== "elaborated" || trace.compilation?.complete !== true ||
      trace.frontier.some(entry => entry.signal === trace.root)) return;
  const writers = trace.assignments.filter(assignment => assignment.targets.includes(trace.root));
  const observations = new Map(context.observations.map(observation => [observation.signal, observation]));
  const guards = new Map(writers.map(writer => [writer, stableCaptureGuard(writer, observations, sample.tick)]));
  let possible = writers.filter(writer => guards.get(writer) !== false);
  const partial = possible.some(writer => writer.targetRange || writer.targetCoordinates?.length || writer.targetIndex);
  let mayWriteBit: (writer: Assignment, sampleOperand?: OperandSample) => boolean | undefined = () => true;
  if (partial) {
    const bit = sample.bit;
    const declaration = trace.signals.find(signal => signal.id === trace.root);
    const destination = observations.get(trace.root);
    if (bit === undefined || !declaration || !destination) return;
    const dimensions = declaration.packedDimensions;
    const multidimensional = (dimensions?.length ?? 0) > 1;
    const range: [number, number] | undefined = multidimensional
      ? [packedCoordinateSelectionWidth(dimensions!, 0) - 1, 0] : declaration.packedRange;
    if (!range || bit < Math.min(...range) || bit > Math.max(...range)) return;
    const root = { ...destination, range, bit, projected: true };
    mayWriteBit = (writer, sampleOperand = stableSample) => {
      if (writer.targetIndex) {
        if (writer.targetRange || writer.targetCoordinates?.length || writer.hasUnresolvedOperands ||
            (multidimensional && writer.targetIndex.op !== "packedIndexedSelect" &&
              writer.targetIndex.op !== "packedPartSelect")) return;
        const index = resolveTargetIndex(writer.targetIndex,
          root, id => {
            const observation = observations.get(id);
            const operand = sampleOperand(observation, sample.tick);
            return observation && operand && { bits: operand.bits, width: observation.width,
              signed: observation.signed, range: observation.range };
          }, writer.targetIndexedPart);
        if (!index || index.status === "unresolved") return;
        return index.status === "selected";
      }
      const lanes = writer.targetCoordinates?.length
        ? packedCoordinateRange(dimensions, writer.targetCoordinates) : writer.targetRange ?? range;
      return lanes && bit >= Math.min(...lanes) && bit <= Math.max(...lanes);
    };
    possible = possible.filter(writer => mayWriteBit(writer) !== false);
  } else if (writers.length === 1) {
    const triggers = writers[0].inputs.filter(input => input.kind === "trigger");
    if (triggers.length < 2 && !triggers.some(trigger => trigger.edge === "either")) return;
  }
  if (possible.some(writer => !directClockWrite(writer, trace.root) || writer.caseEntries?.length)) return;
  const slot = clockCaptureSlot(trace, context, sample, partial);
  if (!slot) return;
  const edge = orderedCaptureEdge(possible, observations, sample.tick, slot.events, slot.selected, guards, mayWriteBit,
    trace.root, !partial);
  if (!edge) return;
  const bus = clockCaptureBus(edge.writer, trace.root);
  if (!edge.waveformSequence && (partial || bus === undefined ||
      possible.some(writer => clockCaptureBus(writer, trace.root) !== bus)))
    return;
  const assignment = trace.assignments.indexOf(edge.writer);
  if (sample.recordedWriter && (sample.recordedWriter.assignment !== assignment ||
      sample.recordedWriter.evaluation?.tick !== sample.tick)) return;
  const declaration = trace.signals.find(signal => signal.id === edge.signal);
  const scope = declaration && traceSignalScope(declaration);
  if (!scope || !declaration) return;
  const qualifierWaveform = edge.qualifierWaveform?.flatMap(({ signal, sequence, enabled }) => {
    const input = trace.signals.find(signalDecl => signalDecl.id === signal);
    if (!input) return [];
    const inputScope = traceSignalScope(input);
    const name = declaredSignalName(input.name);
    return [{ clock: inputScope ? inputScope + "." + name : name, sequence, enabled }];
  });
  const captureEdge: CaptureEdge = { clock: scope + "." + declaredSignalName(declaration.name),
    edge: edge.edge, order: edge.order, ...(edge.waveformSequence && { waveformSequence: edge.waveformSequence }),
    ...(qualifierWaveform?.length && { qualifierWaveform }) };
  return { captureEdge, assignment, location: edge.writer.location };
}

export function sampleClockTriState(
  trace: ClockTrace,
  context: Context,
  graph: Graph,
  anchor: number,
  operation: AbortSignal,
  capture?: ReturnType<typeof clockCaptureWrite>,
) {
  const sample = graph.nodes[anchor];
  if (trace.scope !== "elaborated" || trace.compilation?.complete !== true || context.sourceMatch === "mismatched" ||
      sample.initialSample || sample.sampleOnly || sample.beforeTick ||
      sample.recordedWriter && sample.recordedWriter.evaluation?.tick !== sample.tick ||
      BigInt(sample.tick) < BigInt(context.historyStart) || BigInt(sample.tick) > BigInt(context.historyEnd)) return;

  const incoming = graph.edges.filter(edge => edge.target === anchor);
  const observations = new Map(context.observations.map(observation => [observation.signal, observation]));
  const orderedFsdb = context.vcsFsdb && context.provider.sampling === "orderedChanges";
  const captureWriters = trace.assignments.filter(assignment => assignment.targets.includes(trace.root));
  const guards = new Map(captureWriters.map(assignment => [assignment,
    orderedFsdb ? stableCaptureGuard(assignment, observations, sample.tick)
      : assignment.guards?.length ? undefined : true]));
  const knownWriter = capture?.assignment ?? sample.recordedWriter?.assignment;
  const edgeWriters = (edge: Graph["edges"][number]) =>
    [edge.assignment, ...(edge.alsoAssignments ?? [])].filter(id =>
      knownWriter === undefined ? guards.get(trace.assignments[id]) !== false : id === knownWriter);
  const writers = new Set(incoming.flatMap(edgeWriters));
  const [writerId] = writers;
  const bus = clockCaptureBus(trace.assignments[writerId], trace.root);
  if (bus === undefined || [...writers].some(id => clockCaptureBus(trace.assignments[id], trace.root) !== bus) ||
      !incoming.some(edge => edge.kind === "trigger" && graph.nodes[edge.source].tick === sample.tick &&
        edgeWriters(edge).some(id => trace.assignments[id].inputs.some(input =>
          input.kind === "trigger" && (input.edge === "rising" || input.edge === "falling") &&
          input.signal === graph.nodes[edge.source].signal)))) return;
  const declarations = new Map(trace.signals.map(signal => [signal.id, signal]));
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
  const netWave = singlePlainDriver ? busObservation : undefined;
  const singleDriverWave = netWave && (context.vcsFsdb && context.provider.sampling === "orderedChanges"
    ? { observation: netWave, ordered: true as const }
    : context.verilatorVcd && binding.width === 1 ? { observation: netWave, ordered: false as const } : undefined);
  const choices: ClockDriver[][] = [];
  const coalescingDrivers = new Set<number>();
  let hasExplicitStrength = false;
  let hasDelay = false;
  let matchedRepeatedDriver = false;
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
      (orderedNetValues?.length ?? 0) >= 3 && strength.every(rank => rank > 0),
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
    if (delayed?.mayCoalesce) coalescingDrivers.add(choices.length);
    else matchedRepeatedDriver ||= !!delayed?.repeated;
    for (const drive of [delayed?.during, ...(delayed?.repeated ?? []), delayed?.after]) {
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
  let matchedOrderedCaptures = false;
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
    const orderedHistory = orderedNetValues &&
      orderedDriverStates(choices, combinations, orderedNetValues, coalescingDrivers);
    let orderedStates = matchedRepeatedDriver ? new Set(combinations.keys())
      : orderedHistory && new Set(orderedHistory.states.flatMap(states => [...states]));
    if (coalescingDrivers.size && !orderedStates) return;
    const destinationObservation = observations.get(trace.root);
    const wholeDestination = context.wholeClockDestination;
    const possibleCaptureWriters = captureWriters.filter(assignment => guards.get(assignment) !== false);
    const sameCaptureBus = !trace.frontier.some(entry => entry.signal === trace.root) &&
      possibleCaptureWriters.every(assignment =>
        clockCaptureBus(assignment, trace.root) === bus &&
        !assignment.waitEntries?.length && !assignment.standaloneWaitEntries?.length &&
        assignment.inputs.some(input => input.kind === "trigger" && (input.edge === "rising" || input.edge === "falling")));
    if (coalescingDrivers.size && orderedHistory && orderedStates && sameCaptureBus &&
        new Set(orderedHistory.values).size < orderedHistory.values.length) {
      const slot = clockCaptureSlot(trace, context, sample);
      if (slot?.full.width === binding.width &&
          (/[xz]/.test(slot.full.initial?.value ?? "") ||
            slot.full.history.some(event => BigInt(event.tick) <= boundary && /[xz]/.test(event.value ?? "")))) {
        const matches = matchingNetOccurrences(orderedHistory.values, slot.events.map(event => event.value!), slot.selected);
        if (matches) {
          const states = new Set([...matches].flatMap(index => [...orderedHistory.states[index]]));
          matchedOrderedCaptures = states.size < orderedStates.size;
          orderedStates = states;
        }
      }
    }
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
    if (orderedStates && offset !== undefined && wholeDestination?.width === binding.width &&
        sameCaptureBus) {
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
  const contributes = (driver: Drive, resolved: typeof bits) => resolved.some(({ value, decisive, rails }, index) => {
    const drive = driver.drive[index];
    if (drive === "z") return false;
    if (!useStrength) return true;
    if (rails) return rails.some((rank, rail) =>
      rank > 0 && driver.strength[rail] === rank && (drive === "x" || drive === String(rail)));
    if (decisive === undefined) return false;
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
      ...(matchedOrderedCaptures && { matchedOrderedCaptures: true as const }),
      ...(capture && { captureEdge: capture.captureEdge }),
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
      const sourceDrivers = [...(possibleDrivers ?? contributors)]
        .filter(entry => entry.signal === target && entry.dataSignal === source);
      const [driver] = sourceDrivers;
      if (!driver) return { status: "unobserved" as const };
      const value = driver.stableData?.bits;
      const sourceRange = declarations.get(driver.data)?.packedRange;
      const sourceBit = offset === undefined || !sourceRange || value?.length !== binding.width
        ? undefined : sourceRange[0] + (sourceRange[1] >= sourceRange[0] ? offset : -offset);
      if (!value || !driver.stableData) return;
      const witness = [{
        signal: source, binding: driver.dataObservation?.waveformSignal,
        bit: sourceBit, tick: driver.stableData.tick,
        value: sourceBit === undefined ? value : project(value),
        changeOrder: (offset === undefined || sourceBit !== undefined) && sourceDrivers.every(({ stableData }) =>
          stableData?.tick === driver.stableData?.tick && stableData?.changeOrder === driver.stableData?.changeOrder)
          ? driver.stableData.changeOrder : undefined,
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
