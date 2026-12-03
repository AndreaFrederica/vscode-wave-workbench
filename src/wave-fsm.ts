// SPDX-License-Identifier: MPL-2.0

import { findSignal } from "./signal-lookup";
import { inspectFsmRtl, type FsmRtlEvidence, type FsmRtlQuery } from "./wave-fsm-rtl";
import { accumulateFsmReports } from "./wave-fsm-report";
import type { Signal } from "./shared/protocol";
import {
  digitalValue,
  readSignalEvents,
  type CompareSource,
} from "./wave-compare";

type StateTransition = { tick: string; from: string; to: string };
type StateMatch = { start: string; end: string };
type StateSample = { tick: bigint; bits: string | undefined };
export type FsmClock = { signal: string; edge: "rising" | "falling"; delay?: string };
export type FsmSequence = { name: string; states: string[] };

export function readFsmClock(value: unknown): FsmClock | undefined {
  if (value === undefined) return undefined;
  const clock = value as Partial<FsmClock> | null;
  if (!clock || typeof clock.signal !== "string" || !clock.signal || clock.signal.length > 1024 ||
      (clock.edge !== "rising" && clock.edge !== "falling") ||
      (clock.delay !== undefined && (typeof clock.delay !== "string" || !/^\d{1,20}$/.test(clock.delay))))
    throw Error("Use a named FSM clock, a rising or falling edge, and a nonnegative delay in waveform ticks.");
  return { signal: clock.signal, edge: clock.edge, ...(clock.delay !== undefined && { delay: clock.delay }) };
}

export async function findFsmClockSignal(source: CompareSource, clock: FsmClock) {
  const signal = await findSignal(source.backend, clock.signal, ".");
  if (!signal.supported || signal.width !== 1 || signal.real || signal.text)
    throw Error("Choose a single-bit digital FSM clock.");
  return signal;
}

export function readFsmSequences(value: unknown): FsmSequence[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64) throw Error("Use at most 64 named FSM sequences.");
  const names = new Set<string>();
  return value.map((item: Partial<FsmSequence> | null) => {
    if (!item || typeof item.name !== "string" || !item.name.trim() || item.name.length > 160 ||
        /[\x00-\x1f]/.test(item.name) || names.has(item.name) ||
        !Array.isArray(item.states) || item.states.length === 0 || item.states.length > 64 ||
        item.states.some(state => typeof state !== "string" || !state.trim() || state.length > 256 || /[\x00-\x1f]/.test(state)))
      throw Error("Use a unique sequence name and 1 to 64 state entries.");
    names.add(item.name);
    return { name: item.name, states: [...item.states] };
  });
}

async function* fsmClockEdges(
  source: CompareSource, signal: Signal, edge: FsmClock["edge"],
  start: bigint, end: bigint, operation: AbortSignal,
) {
  if (start > end) return;
  const lower = BigInt(source.meta.start);
  const before = edge === "rising" ? "0" : "1";
  const after = edge === "rising" ? "1" : "0";
  let previous: string | undefined;
  for await (const [tick, raw] of readSignalEvents(source, signal,
    start > lower ? start - 1n : start, end, operation, source.meta.supportsOrderedHistory === true)) {
    const level = digitalValue(raw, signal);
    if (previous === before && level === after && tick >= start) yield tick;
    previous = level;
  }
}

export async function detectFsmStateDelay(
  source: CompareSource, state: Signal, clock: FsmClock, operation: AbortSignal,
  start = BigInt(source.meta.start), end = BigInt(source.meta.end),
) {
  const clockSignal = await findFsmClockSignal(source, clock);
  const edges = fsmClockEdges(source, clockSignal, clock.edge, start, end, operation);
  let lastBits: string | undefined;
  let clockTick: bigint | undefined;
  let lastTransitionEdge: bigint | undefined;
  let delay: bigint | undefined;
  let observations = 0;
  try {
    let next = await edges.next();
    for await (const [tick, raw] of readSignalEvents(source, state, start, end, operation,
      source.meta.supportsOrderedHistory === true)) {
      const bits = digitalValue(raw, state);
      const changed = bits !== undefined && lastBits !== undefined && bits !== lastBits &&
        /^[01]+$/.test(bits) && /^[01]+$/.test(lastBits);
      lastBits = bits;
      if (!changed || tick < start) continue;
      while (next.done === false && next.value <= tick) {
        clockTick = next.value;
        next = await edges.next();
      }
      if (clockTick === undefined) continue;
      const offset = tick - clockTick;
      observations++;
      if (clockTick === lastTransitionEdge || (delay !== undefined && offset !== delay)) {
        return { status: "ambiguous" as const, observations,
          offsets: [String(delay), String(offset)], tick: String(tick) };
      }
      delay = offset;
      lastTransitionEdge = clockTick;
    }
  } finally {
    await edges.return(undefined);
  }
  return observations > 1 && delay !== undefined
    ? { status: "detected" as const, delay: String(delay), observations }
    : { status: "insufficient" as const, observations };
}

async function* stateSamples(
  source: CompareSource,
  state: Signal,
  start: bigint,
  end: bigint,
  operation: AbortSignal,
  clock?: FsmClock,
  clockSignal?: Signal,
): AsyncGenerator<StateSample> {
  const ordered = source.meta.supportsOrderedHistory === true;
  if (!clock) {
    let previous: string | undefined;
    for await (const [tick, raw] of readSignalEvents(source, state, start, end, operation, ordered)) {
      const bits = digitalValue(raw, state);
      if (bits !== previous || bits === undefined) yield { tick: tick < start ? start : tick, bits };
      previous = bits;
    }
    return;
  }
  if (start > end) return;
  clockSignal ??= await findFsmClockSignal(source, clock);
  const delay = BigInt(clock.delay ?? "0");
  const lower = BigInt(source.meta.start);
  if (end - delay < lower) return;
  const firstEdge = start - delay > lower ? start - delay : lower;
  const samples = readSignalEvents(source, state, start, end, operation, false);
  try {
    let sample = await samples.next();
    let bits: string | undefined;
    for await (const edge of fsmClockEdges(source, clockSignal, clock.edge, firstEdge, end - delay, operation)) {
      const tick = edge + delay;
      while (!sample.done && sample.value[0] <= tick) {
        bits = digitalValue(sample.value[1], state);
        sample = await samples.next();
      }
      yield { tick, bits };
    }
  } finally {
    await samples.return(undefined);
  }
}

export async function analyzeFsm(
  source: CompareSource, signal: string, descriptor: Signal | undefined,
  window: { start: string; end: string }, labels: Record<string, string>,
  operation: AbortSignal, clock?: FsmClock, rtl?: FsmRtlEvidence,
) {
  const mode = !descriptor ? "rtl-only" : clock ? "clock" : "changes";
  const states = new Map<string, { count: bigint; tick?: string }>();
  const edges = new Map<string, { from: string; to: string; count: bigint; tick?: string; rtlCandidates: number[] }>();
  const state = (bits: string) => {
    if (!states.has(bits)) states.set(bits, { count: 0n });
    return states.get(bits)!;
  };
  const edge = (from: string, to: string) => {
    const key = from + ">" + to;
    if (!edges.has(key)) edges.set(key, { from, to, count: 0n, rtlCandidates: [] });
    return edges.get(key)!;
  };
  for (const bits of Object.keys(labels)) state(bits);
  rtl?.candidates.forEach(({ from, to }, index) => {
    state(from);
    state(to);
    edge(from, to).rtlCandidates.push(index);
  });
  // Bound the number of additional distinct values when a wide data bus is
  // selected as an FSM. Declared states and RTL candidates remain reportable.
  const stateLimit = states.size + 4096;
  const edgeLimit = edges.size + 4096;
  const knownCodes = new Set([...Object.keys(labels), ...Object.keys(rtl?.states ?? {})]);
  let omittedStates = 0n, omittedTransitions = 0n, missingSamples = 0n;
  let unknownSamples = 0n, unlistedSamples = 0n;
  let previous: string | undefined;
  let first: { bits: string; tick: string } | undefined;
  if (descriptor) for await (const sample of stateSamples(
    source, descriptor, BigInt(window.start), BigInt(window.end), operation, clock,
  )) {
    const { bits } = sample;
    if (bits === undefined) {
      missingSamples++;
      previous = undefined;
      continue;
    }
    const tick = String(sample.tick);
    first ??= { bits, tick };
    if (/[xz]/.test(bits)) unknownSamples++;
    else if (knownCodes.size && !knownCodes.has(bits)) unlistedSamples++;
    if (states.has(bits) || states.size < stateLimit) {
      const entry = state(bits);
      entry.count++;
      entry.tick ??= tick;
    } else omittedStates++;
    if (previous !== undefined) {
      if (edges.has(previous + ">" + bits) || edges.size < edgeLimit) {
        const entry = edge(previous, bits);
        entry.count++;
        entry.tick ??= tick;
      } else omittedTransitions++;
    }
    previous = bits;
  }
  let beforeFirstClock: { bits: string; tick: string } | undefined;
  if (descriptor && clock && first && BigInt(first.tick) > BigInt(window.start)) {
    const start = BigInt(window.start);
    for await (const [, raw] of readSignalEvents(source, descriptor, start, start, operation)) {
      const bits = digitalValue(raw, descriptor);
      if (bits !== undefined) beforeFirstClock = { bits, tick: window.start };
    }
  }
  operation.throwIfAborted();
  return {
    version: 1, signal, window, scale: source.meta.scale, mode, clock, first, missingSamples: String(missingSamples),
    beforeFirstClock, unknownSamples: String(unknownSamples), unlistedSamples: String(unlistedSamples),
    omittedStates: String(omittedStates), omittedTransitions: String(omittedTransitions),
    states: [...states].map(([bits, { count, tick }]) => ({
      bits, label: labels[bits] ?? rtl?.states[bits] ?? bits,
      count: descriptor ? String(count) : undefined, tick,
    })),
    transitions: [...edges.values()].map(({ count, rtlCandidates, ...entry }) => ({
      ...entry, count: descriptor && (clock || entry.from !== entry.to) ? String(count) : undefined, rtlCandidates,
    })),
    rtl,
  };
}

async function recentFsmSamples(
  source: CompareSource, state: Signal, end: bigint, clock: FsmClock,
  operation: AbortSignal, count: number, requireValue: boolean,
) {
  const clockSignal = await findFsmClockSignal(source, clock);
  const lower = BigInt(source.meta.start);
  const recent: StateSample[] = [];
  // Query disjoint windows from newest to oldest, retaining the latest samples in each.
  for (let width = 1n; end >= lower && recent.length < count; width *= 4n) {
    const start = end - width + 1n > lower ? end - width + 1n : lower;
    const needed = count - recent.length;
    const samples: StateSample[] = [];
    for await (const sample of stateSamples(source, state, start, end, operation, clock, clockSignal)) {
      if (requireValue && sample.bits === undefined) continue;
      samples.push(sample);
      if (samples.length > needed) samples.shift();
    }
    recent.push(...samples.reverse());
    end = start - 1n;
  }
  return recent;
}

export async function fsmClockAnnotation(
  source: CompareSource, state: Signal, cursor: string, clock: FsmClock, operation: AbortSignal,
) {
  const [sample, previous] = await recentFsmSamples(source, state, BigInt(cursor), clock, operation, 2, false);
  if (!sample) return;
  const tick = String(sample.tick);
  const transition = sample.bits !== undefined && previous?.bits !== undefined
    ? { tick, from: previous.bits, to: sample.bits } : undefined;
  return { tick, bits: sample.bits, transition };
}

export async function findFsmSample(
  source: CompareSource, state: Signal, tick: string, direction: "previous" | "next",
  clock: FsmClock, operation: AbortSignal,
) {
  const cursor = BigInt(tick);
  if (direction === "next") {
    for await (const sample of stateSamples(source, state, cursor + 1n, BigInt(source.meta.end), operation, clock))
      if (sample.bits !== undefined) return String(sample.tick);
    return;
  }
  const [target] = await recentFsmSamples(source, state, cursor - 1n, clock, operation, 1, true);
  if (target) return String(target.tick);
}

export function resolveFsmSequence(sequence: unknown, width: number, labels: ReadonlyMap<string, string>) {
  if (!Array.isArray(sequence) || sequence.length > 64)
    throw Error("State sequences are limited to 64 entries.");
  const resolve = (name: string) => {
    if (/^[01xz]+$/i.test(name) && name.length === width) return name.toLowerCase();
    const matches = [...labels].filter(([, label]) => label === name);
    if (matches.length > 1) throw Error("Ambiguous state name: " + name);
    return matches[0]?.[0];
  };
  return sequence.map((item: unknown) => {
    if (typeof item !== "string") throw Error("Enter a state name or a four-state encoding.");
    const direct = resolve(item);
    if (direct !== undefined) return { bits: direct, count: 1 };
    const suffix = /^(.+):(\*|[1-9]\d{0,3})$/.exec(item);
    const bits = suffix && resolve(suffix[1]);
    if (!suffix || !bits) throw Error("State name is missing or ambiguous: " + item);
    return { bits, count: suffix[2] === "*" ? Infinity : Number(suffix[2]) };
  });
}

async function* sequenceMatches(
  source: CompareSource, state: Signal, start: bigint, end: bigint,
  stages: ReturnType<typeof resolveFsmSequence>, operation: AbortSignal, clock?: FsmClock,
): AsyncGenerator<StateMatch> {
  if (!stages.length) return;
  type Progress = { stage: number; count: number; start: bigint };
  let progress = new Map<string, Progress>();
  for await (const sample of stateSamples(source, state, start, end, operation, clock)) {
    const next = new Map<string, Progress>();
    const keep = (stage: number, count: number, first: bigint) => {
      const key = stage + "/" + count;
      const old = next.get(key);
      if (!old || first < old.start) next.set(key, { stage, count, start: first });
    };
    let match: bigint | undefined;
    const advance = ({ stage, count, start: first }: Progress) => {
      const expected = stages[stage];
      if (sample.bits !== expected.bits) return;
      const indefinite = expected.count === Infinity;
      if (indefinite || count + 1 < expected.count) keep(stage, indefinite ? 1 : count + 1, first);
      if (indefinite || count + 1 === expected.count) {
        if (stage + 1 < stages.length) keep(stage + 1, 0, first);
        else if (match === undefined || first < match) match = first;
      }
    };
    for (const candidate of progress.values()) advance(candidate);
    advance({ stage: 0, count: 0, start: sample.tick });
    progress = next;
    if (match !== undefined) yield { start: String(match), end: String(sample.tick) };
  }
}

export async function findFsmSequence(
  source: CompareSource, state: Signal, tick: string, direction: "previous" | "next",
  sequence: string[], labels: ReadonlyMap<string, string>, operation: AbortSignal, clock?: FsmClock,
) {
  const cursor = BigInt(tick);
  const stages = resolveFsmSequence(sequence, state.width, labels);
  const end = direction === "previous" ? cursor - 1n : BigInt(source.meta.end);
  let found: StateMatch | undefined;
  for await (const match of sequenceMatches(source, state, BigInt(source.meta.start), end, stages, operation, clock)) {
    if (direction === "previous") found = match;
    else if (BigInt(match.end) > cursor) return match;
  }
  return found;
}

async function* stateTransitions(
  source: CompareSource,
  descriptor: Signal,
  start: bigint,
  end: bigint,
  operation: AbortSignal,
) {
  const lower = BigInt(source.meta.start);
  let previous: string | undefined;
  for await (const [tick, raw] of readSignalEvents(
    source, descriptor, start > lower ? start - 1n : start, end,
    operation, source.meta.supportsOrderedHistory === true,
  )) {
    const next = digitalValue(raw, descriptor);
    if (tick >= start && previous !== undefined && next !== undefined && previous !== next)
      yield { tick: String(tick), from: previous, to: next };
    previous = next;
  }
}

export async function findStateTransition(
  source: CompareSource,
  descriptor: Signal,
  tick: string,
  direction: "previous" | "next" | "active",
  operation: AbortSignal,
): Promise<StateTransition | undefined> {
  const lower = BigInt(source.meta.start);
  const upper = BigInt(source.meta.end);
  const cursor = BigInt(tick);
  if (cursor < lower || cursor > upper) throw Error("The cursor is outside the waveform.");
  if (direction === "next") {
    for await (const transition of stateTransitions(source, descriptor, cursor + 1n, upper, operation))
      return transition;
    return;
  }
  let end = direction === "active" ? cursor : cursor - 1n;
  // Walk backwards in disjoint windows. Sparse histories need only logarithmic seeks.
  for (let width = 1n; end >= lower; width *= 4n) {
    const start = end - width + 1n > lower ? end - width + 1n : lower;
    let latest: StateTransition | undefined;
    for await (const transition of stateTransitions(source, descriptor, start, end, operation))
      latest = transition;
    if (latest) return latest;
    end = start - 1n;
  }
}

const decoderFieldPattern = /\{(\d{1,3}):(\d{1,3}):(hex|dec|signed|bin)\}/g;

function formatDecoderLabel(label: string, value: bigint): string | undefined {
  let foundField = false;
  const formatted = label.replace(
    decoderFieldPattern,
    (_, msbText: string, lsbText: string, radix: string) => {
      foundField = true;
      const msb = Number(msbText);
      const lsb = Number(lsbText);
      const width = msb - lsb + 1;
      const field = (value >> BigInt(lsb)) & ((1n << BigInt(width)) - 1n);
      if (radix === "hex") return "0x" + field.toString(16);
      if (radix === "bin") return field.toString(2).padStart(width, "0");
      if (radix === "signed") return BigInt.asIntN(width, field).toString();
      return field.toString();
    },
  );
  return foundField || !label.includes("{") ? formatted : undefined;
}

export function decoderStateLabels(
  width: number,
  rules: readonly {
    mask: string;
    value: string;
    label: string;
    branches?: readonly unknown[];
  }[] | undefined,
) {
  if (!rules) return [] as [string, string][];
  const fullMask = (1n << BigInt(width)) - 1n;
  return rules.flatMap((rule) => {
    const value = BigInt(rule.value);
    const validBranch = (branch: unknown) => {
      if (typeof branch !== "object" || branch === null || !("when" in branch))
        return false;
      const conditions = (branch as { when: unknown }).when;
      return Array.isArray(conditions) && conditions.length > 0 && conditions.every((condition) =>
        typeof condition === "object" &&
        condition !== null &&
        "mask" in condition &&
        "value" in condition,
      );
    };
    if (rule.branches?.some((branch) => !validBranch(branch))) return [];
    const selectedBranch = rule.branches?.find((branch) => {
      const conditions = (branch as { when: unknown }).when;
      return (conditions as unknown[]).every((condition) => {
        const match = condition as { mask: unknown; value: unknown };
        try {
          const mask = BigInt(String(match.mask));
          return (value & mask) === BigInt(String(match.value));
        } catch {
          return false;
        }
      });
    });
    const label = selectedBranch && typeof selectedBranch === "object" && "label" in selectedBranch
      ? String((selectedBranch as { label: unknown }).label)
      : rule.label;
    if (
      label === undefined ||
      BigInt(rule.mask) !== fullMask
    )
      return [];
    const formatted = formatDecoderLabel(label, BigInt(rule.value));
    if (formatted === undefined) return [];
    return [[
      BigInt(rule.value).toString(2).padStart(width, "0"),
      formatted,
    ] as [string, string]];
  });
}

export async function inspectStateMachine(
  source: CompareSource,
  args: Record<string, unknown>,
  operation: AbortSignal,
  queryRtl?: FsmRtlQuery,
) {
  const name = String(args.signal);
  const descriptor = await findSignal(source.backend, name, ".").catch(error => {
    if (!queryRtl || !(error instanceof Error) || error.message !== "Dumped signal not found: " + name) throw error;
    return undefined;
  });
  if (descriptor && (!descriptor.supported || descriptor.real || descriptor.text))
    throw Error("Choose a digital state signal.");
  const lower = BigInt(source.meta.start),
    upper = BigInt(source.meta.end);
  function bound(value: unknown, fallback: bigint) {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !/^\d{1,20}$/.test(value))
      throw Error("Use exact decimal waveform ticks.");
    const tick = BigInt(value);
    if (tick < lower || tick > upper)
      throw Error("FSM tick is outside the waveform.");
    return tick;
  }
  const start = bound(args.start, lower),
    end = bound(args.end, upper);
  const cursor = bound(args.tick, start);
  if (start > end || cursor < start || cursor > end)
    throw Error("The FSM window and cursor are inconsistent.");
  const labels = new Map<string, string>();
  const map = args.states as Record<string, unknown> | undefined;
  function readLabels(width: number) {
    const entries = [
      ...decoderStateLabels(width, descriptor?.decoder?.rules),
      ...(map ? Object.entries(map) : []),
    ];
    for (const [key, label] of entries) {
      if (!/^[01xz]+$/i.test(key) || key.length !== width ||
          typeof label !== "string" || !label || labels.size >= 512)
        throw Error("Use four-state keys of the signal width and a label for each state.");
      labels.set(key.toLowerCase(), label);
    }
    return Object.fromEntries(labels);
  }
  const rtl = queryRtl ? await inspectFsmRtl(queryRtl, descriptor?.width, readLabels, operation) : undefined;
  if (!rtl && descriptor) readLabels(descriptor.width);
  const width = descriptor?.width ?? rtl!.width;
  const clock = readFsmClock(args.clock);
  for (const [bits, name] of Object.entries(rtl?.states ?? {})) {
    if ((!descriptor || bits !== name) && !labels.has(bits)) labels.set(bits, name);
  }
  if (args.detectStateDelay === true && !clock) throw Error("Bind an FSM clock to detect a state delay.");
  if (!descriptor && args.detectStateDelay === true) throw Error("State delay detection requires a recorded state signal.");
  const sequences = readFsmSequences(args.sequences);
  const selected = args.sequenceName === undefined ? undefined
    : sequences?.find(entry => entry.name === args.sequenceName);
  if (args.sequenceName !== undefined && !selected) throw Error("Unknown FSM sequence name.");
  const stages = resolveFsmSequence(selected?.states ?? args.sequence ?? [], width, labels);
  const transitionLabels = args.transitionLabels as Record<string, unknown> | undefined;
  if (transitionLabels !== undefined &&
      (!transitionLabels || typeof transitionLabels !== "object" || Array.isArray(transitionLabels) ||
        Object.keys(transitionLabels).length > 512 ||
        Object.entries(transitionLabels).some(([key, label]) =>
          !/^[01xz]+>[01xz]+$/i.test(key) || typeof label !== "string" || !label || label.length > 256)))
    throw Error("Use four-state transition keys and labels of at most 256 characters.");
  const transitionConditions = args.transitionConditions as Record<string, unknown> | undefined;
  if (transitionConditions !== undefined &&
      (!transitionConditions || typeof transitionConditions !== "object" || Array.isArray(transitionConditions) ||
        Object.keys(transitionConditions).length > 512 ||
        Object.entries(transitionConditions).some(([key, condition]) =>
          !/^[01xz]+>[01xz]+$/i.test(key) || typeof condition !== "string" || !condition ||
          condition.length > 4096 || /[\x00-\x1f]/.test(condition))))
    throw Error("Use four-state transition keys and conditions of at most 4096 characters.");
  const transitionActions = args.transitionActions as Record<string, unknown> | undefined;
  if (transitionActions !== undefined &&
      (!transitionActions || typeof transitionActions !== "object" || Array.isArray(transitionActions) ||
        Object.keys(transitionActions).length > 512 ||
        Object.entries(transitionActions).some(([key, action]) =>
          !/^[01xz]+>[01xz]+$/i.test(key) || typeof action !== "string" || !action ||
          action.length > 4096 || /[\x00-\x1f]/.test(action))))
    throw Error("Use four-state transition keys and actions of at most 4096 characters.");
  const stateActions = args.stateActions as Record<string, unknown> | undefined;
  if (stateActions !== undefined &&
      (!stateActions || typeof stateActions !== "object" || Array.isArray(stateActions) ||
        Object.keys(stateActions).length > 512 ||
        Object.entries(stateActions).some(([key, action]) =>
          !/^[01xz]+$/i.test(key) || typeof action !== "string" || !action ||
          action.length > 4096 || /[\x00-\x1f]/.test(action))))
    throw Error("Use four-state state keys and actions of at most 4096 characters.");
  const transitions = new Map<
    string,
    { from: string; to: string; occurrence: string; occurrences: string[]; count: number; occurrencesTruncated?: boolean }
  >();
  const matches: StateMatch[] = [];
  let active: string | undefined;
  let activeTransition: StateTransition | undefined;
  let previous: string | undefined;
  let truncated = false;
  let transitionTruncated = false;
  let sequenceTruncated = false;
  if (descriptor) for await (const [tick, raw] of readSignalEvents(
    source,
    descriptor,
    start,
    end,
    operation,
    source.meta.supportsOrderedHistory === true,
  )) {
    const bits = digitalValue(raw, descriptor);
    if (tick <= cursor) active = bits;
    if (bits === undefined) {
      previous = undefined;
      if (tick <= cursor) activeTransition = undefined;
      continue;
    }
    if (bits === previous) continue;
    if (previous !== undefined) {
      const key = previous + ">" + bits;
      if (tick >= start && tick <= cursor)
        activeTransition = { tick: String(tick), from: previous, to: bits };
      const existing = transitions.get(key);
      if (existing) {
        existing.count++;
        if (existing.occurrences.length < 256) existing.occurrences.push(String(tick));
        else {
          existing.occurrencesTruncated = true;
          transitionTruncated = true;
          truncated = true;
        }
      }
      else if (transitions.size < 4096)
        transitions.set(key, {
          from: previous,
          to: bits,
          occurrence: String(tick),
          occurrences: [String(tick)],
          count: 1,
        });
      else {
        transitionTruncated = true;
        truncated = true;
      }
    }
    previous = bits;
  }
  if (descriptor) for await (const match of sequenceMatches(source, descriptor, start, end, stages, operation, clock)) {
    if (matches.length >= 1000) {
      sequenceTruncated = true;
      truncated = true;
      break;
    }
    matches.push(match);
  }
  const describe = (bits: string) => ({
    bits,
    label: labels.get(bits),
    invalid: labels.size > 0 && !labels.has(bits),
    action: typeof stateActions?.[bits] === "string" ? stateActions[bits] as string : undefined,
  });
  const clockSample = clock && descriptor ? await fsmClockAnnotation(source, descriptor, String(cursor), clock, operation) : undefined;
  const stateDelay = clock && descriptor && args.detectStateDelay === true
    ? await detectFsmStateDelay(source, descriptor, clock, operation, start, end) : undefined;
  const window = { start: String(start), end: String(end) };
  const analysisReport = args.analysisReport === true || args.priorReports !== undefined
    ? accumulateFsmReports(await analyzeFsm(source, name, descriptor, window, Object.fromEntries(labels),
      operation, clock, rtl), args.priorReports, width) : undefined;
  return {
    signal: name,
    window,
    ...(analysisReport && { analysisReport }),
    ...(!descriptor && { recorded: false as const }),
    ...(rtl && { rtl }),
    ...(clock && { clock }),
    ...(clockSample && { clockSample }),
    ...(stateDelay && { stateDelay }),
    ...(sequences && { sequences }),
    ...(selected && { sequenceName: selected.name }),
    tick: String(cursor),
    current: active === undefined ? undefined : describe(active),
    activeTransition: activeTransition?.to === active ? activeTransition : undefined,
    states: Object.fromEntries(labels),
    stateActions: stateActions && Object.fromEntries(Object.entries(stateActions)),
    transitions: [...transitions.values()].map((edge) => ({
      ...edge,
      from: describe(edge.from),
      to: describe(edge.to),
      label: typeof transitionLabels?.[edge.from + ">" + edge.to] === "string"
        ? transitionLabels[edge.from + ">" + edge.to] as string
        : undefined,
      condition: typeof transitionConditions?.[edge.from + ">" + edge.to] === "string"
        ? transitionConditions[edge.from + ">" + edge.to] as string
        : undefined,
      action: typeof transitionActions?.[edge.from + ">" + edge.to] === "string"
        ? transitionActions[edge.from + ">" + edge.to] as string
        : undefined,
    })),
    matches,
    truncated,
    transitionTruncated,
    sequenceTruncated,
  };
}
