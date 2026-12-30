// SPDX-License-Identifier: MPL-2.0

import { tool } from "./mcp-stdio";
import type { CompareSource } from "./wave-compare";
import { queryProperties, queryRange } from "./wave-query-batch";

type Defaults = {
  revision: number;
  signals: string[];
  start?: string;
  end?: string;
};

// Backend identity scopes settings to a live recording, even when two views
// open the same file. A new backend never inherits stale coordinates.
const sessions = new WeakMap<CompareSource["backend"], Defaults>();
const { waveform, start, end, defaultsRevision } = queryProperties;
export const querySignals = {
  type: "array",
  items: { type: "string" },
  maxItems: 64,
};

export const defaultTools = [
  tool(
    "wave_query_defaults_get",
    "Read this recording's digital query defaults and revision.",
    { waveform },
    [],
  ),
  tool(
    "wave_query_defaults_set",
    "Update digital query defaults atomically. Pass signals: [] or start: min / end: max to remove individual defaults.",
    { waveform, signals: querySignals, start, end, defaultsRevision },
    [],
  ),
  tool(
    "wave_query_defaults_clear",
    "Clear all digital query defaults on this recording.",
    { waveform, defaultsRevision },
    [],
  ),
];

export function digitalQueryArguments(
  source: CompareSource,
  name: string,
  args: Record<string, unknown>,
) {
  const current: Defaults = sessions.get(source.backend) ?? {
    revision: 0,
    signals: [],
  };
  if (
    args.defaultsRevision !== undefined &&
    args.defaultsRevision !== current.revision
  )
    throw Error(
      `Query defaults revision conflict: expected ${args.defaultsRevision}, current ${current.revision}.`,
    );
  if (name.startsWith("wave_query_defaults_")) {
    let next = current;
    if (name === "wave_query_defaults_clear") {
      next = { revision: current.revision + 1, signals: [] };
    } else if (name === "wave_query_defaults_set") {
      const start = args.start ?? current.start;
      const end = args.end ?? current.end;
      const range = queryRange(source.meta, { start, end });
      next = {
        revision: current.revision + 1,
        signals: [
          ...new Set((args.signals as string[] | undefined) ?? current.signals),
        ],
        ...(start !== undefined &&
          start !== "min" && { start: String(range.start) }),
        ...(end !== undefined && end !== "max" && { end: String(range.end) }),
      };
    }
    sessions.set(source.backend, next);
    return { defaults: { ...next, signals: [...next.signals] } };
  }

  const effective = { ...args };
  const inherited: string[] = [];
  if (
    ["wave_sample_at_clock", "wave_activity", "wave_signal_values"].includes(
      name,
    )
  ) {
    if (!Array.isArray(args.signals) || !args.signals.length) {
      if (!current.signals.length)
        throw Error(
          "Specify signals or set them with wave_query_defaults_set.",
        );
      effective.signals = [...current.signals];
      inherited.push("signals");
    }
    if (
      name === "wave_sample_at_clock" &&
      (effective.signals as string[]).length > 32
    )
      throw Error("Select at most 32 signals for clock sampling.");
  }
  if (args.time !== undefined) {
    effective.start = effective.end = args.time;
  } else {
    for (const key of ["start", "end"] as const) {
      if (args[key] === undefined && current[key] !== undefined) {
        effective[key] = current[key];
        inherited.push(key);
      }
    }
  }
  return { effective, inherited, revision: current.revision };
}
