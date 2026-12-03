// SPDX-License-Identifier: MPL-2.0

import { findSignal } from "./signal-lookup";
import type { Signal } from "./shared/protocol";
import {
  digitalValue,
  readSignalEvents,
  type CompareSource,
} from "./wave-compare";

type StateTransition = { tick: string; from: string; to: string };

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
) {
  const name = String(args.signal);
  const descriptor = await findSignal(source.backend, name, ".");
  if (!descriptor.supported || descriptor.real || descriptor.text)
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
  const entries = [
    ...decoderStateLabels(descriptor.width, descriptor.decoder?.rules),
    ...(map ? Object.entries(map) : []),
  ];
  if (entries) {
    for (const [key, label] of entries) {
      if (
        !/^[01xz]+$/i.test(key) ||
        key.length !== descriptor.width ||
        typeof label !== "string" ||
        !label ||
        labels.size >= 512
      )
        throw Error(
          "Use four-state keys of the signal width and a label for each state.",
        );
      labels.set(key.toLowerCase(), label);
    }
  }
  const sequence = (args.sequence as string[] | undefined) ?? [];
  if (sequence.length > 64)
    throw Error("State sequences are limited to 64 entries.");
  const sequenceValues = sequence.map((item) => {
    if (/^[01xz]+$/i.test(item) && item.length === descriptor.width)
      return item.toLowerCase();
    const matches = [...labels].filter(([, label]) => label === item);
    if (matches.length !== 1)
      throw Error("State name is missing or ambiguous: " + item);
    return matches[0][0];
  });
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
  const matches = [];
  const recent: { bits: string; tick: string }[] = [];
  let active: string | undefined;
  let activeTransition: StateTransition | undefined;
  let previous: string | undefined;
  let truncated = false;
  let transitionTruncated = false;
  let sequenceTruncated = false;
  for await (const [tick, raw] of readSignalEvents(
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
      recent.length = 0;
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
    if (!sequenceValues.length) continue;
    recent.push({ bits, tick: String(tick < start ? start : tick) });
    if (recent.length > sequenceValues.length) recent.shift();
    if (
      recent.length === sequenceValues.length &&
      recent.every((event, index) => event.bits === sequenceValues[index])
    ) {
      if (matches.length < 1000)
        matches.push({
          start: recent[0].tick,
          end: String(tick < start ? start : tick),
        });
      else {
        sequenceTruncated = true;
        truncated = true;
      }
    }
  }
  const describe = (bits: string) => ({
    bits,
    label: labels.get(bits),
    invalid: labels.size > 0 && !labels.has(bits),
    action: typeof stateActions?.[bits] === "string" ? stateActions[bits] as string : undefined,
  });
  return {
    signal: name,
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
