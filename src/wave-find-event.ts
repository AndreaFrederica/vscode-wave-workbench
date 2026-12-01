// SPDX-License-Identifier: MPL-2.0

import { findSignal } from "./signal-lookup";
import type { Signal } from "./shared/protocol";
import {
  digitalValue,
  matchesDigitalPattern,
  readSignalEvents,
  type CompareSource,
} from "./wave-compare";

export interface EventCondition {
  signal: string;
  value: string;
  from?: string;
}

export async function findWaveEvent(
  source: CompareSource,
  args: Record<string, unknown>,
  operation: AbortSignal,
) {
  const conditions = args.conditions as EventCondition[];
  if (
    !Array.isArray(conditions) ||
    !conditions.length ||
    conditions.length > 16
  )
    throw Error("Specify 1–16 digital event conditions.");
  const lower = BigInt(source.meta.start);
  const upper = BigInt(source.meta.end);
  const tick = (key: string, fallback: bigint) => {
    const raw = args[key];
    if (raw === undefined) return fallback;
    if (typeof raw !== "string" || !/^\d{1,20}$/.test(raw))
      throw Error("Invalid search tick " + key + ".");
    const value = BigInt(raw);
    if (value < lower || value > upper)
      throw Error("Search tick is outside the waveform.");
    return value;
  };
  const backwards = args.direction === "previous";
  const anchor = tick("tick", backwards ? upper : lower);
  const start = tick("start", backwards ? lower : anchor);
  const end = tick("end", backwards ? anchor : upper);
  if (start > end) throw Error("The search starts after its end.");
  const inputs = await Promise.all(
    conditions.map(async (condition) => {
      if (!condition || typeof condition.signal !== "string")
        throw Error("Specify the full signal path for each condition.");
      const descriptor = await findSignal(
        source.backend,
        condition.signal,
        ".",
      );
      if (!descriptor.supported || descriptor.real || descriptor.text)
        throw Error("Event search requires a supported digital signal.");
      const pattern = (value: unknown) => {
        if (
          typeof value !== "string" ||
          !/^[01xz?]+$/i.test(value) ||
          value.length !== descriptor.width
        )
          throw Error(
            "Search pattern must match the signal width using 0, 1, X, Z or ?.",
          );
        return value.toLowerCase();
      };
      return {
        name: condition.signal,
        target: pattern(condition.value),
        from:
          condition.from === undefined ? undefined : pattern(condition.from),
        descriptor,
      };
    }),
  );
  const iterators = inputs.map(({ descriptor }) =>
    readSignalEvents(
      source,
      descriptor,
      start > lower ? start - 1n : start,
      end,
      operation,
    ),
  );
  const values: (string | undefined)[] = new Array(inputs.length);
  let best: { tick: string; values: string[] } | null = null;
  try {
    const next = await Promise.all(
      iterators.map((iterator) => iterator.next()),
    );
    for (;;) {
      operation.throwIfAborted();
      let time: bigint | undefined;
      for (const event of next)
        if (!event.done && (time === undefined || event.value[0] < time))
          time = event.value[0];
      if (time === undefined) break;
      const previous = values.slice();
      for (const [index, event] of next.entries()) {
        let current = event;
        while (!current.done && current.value[0] === time) {
          values[index] = digitalValue(
            current.value[1],
            inputs[index].descriptor,
          );
          current = await iterators[index].next();
        }
        next[index] = current;
      }
      if (
        time < start ||
        (args.tick !== undefined &&
          (backwards ? time >= anchor : time <= anchor))
      )
        continue;
      if (
        !inputs.every(
          ({ target, from }, index) =>
            matchesDigitalPattern(values[index], target) &&
            (from === undefined ||
              (previous[index] !== values[index] &&
                matchesDigitalPattern(previous[index], from))),
        )
      )
        continue;
      best = { tick: String(time), values: values.slice() as string[] };
      if (!backwards) break;
    }
    return best;
  } finally {
    await Promise.all(iterators.map((iterator) => iterator.return(undefined)));
  }
}

export async function orderedWaveEvents(
  source: CompareSource,
  signal: string | Signal,
  tick: string,
  operation: AbortSignal,
  includeOrdered = true,
) {
  if (
    !/^\d{1,20}$/.test(tick) ||
    BigInt(tick) < BigInt(source.meta.start) ||
    BigInt(tick) > BigInt(source.meta.end)
  )
    throw Error("The cursor is outside the waveform.");
  const descriptor = typeof signal === "string" ? await findSignal(source.backend, signal, ".") : signal;
  const ordered = includeOrdered && source.meta.supportsOrderedHistory === true;
  const { [descriptor.id]: block } = await source.backend.request("query", {
    signals: [descriptor.id],
    start: tick,
    end: tick,
    limit: 4096,
    preserveSameTick: ordered,
  });
  operation.throwIfAborted();
  if (!block) throw Error("Missing signal query result.");
  const selected = block.events.filter(
    ([time]) => BigInt(time) === BigInt(tick),
  );
  const observedValue = (raw: string | undefined) =>
    descriptor.text || descriptor.real ? raw : digitalValue(raw, descriptor);
  return {
    tick,
    ordered,
    truncated: block.truncated,
    stable: block.truncated
      ? undefined
      : observedValue(block.events.at(-1)?.[1]),
    changes: selected.map(([, raw], index) => ({
      order: ordered ? index + 1 : undefined,
      value: observedValue(raw),
    })),
  };
}
