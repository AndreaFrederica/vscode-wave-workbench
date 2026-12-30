// SPDX-License-Identifier: MPL-2.0

import type { CompareSource } from "./wave-compare";
import { tool } from "./mcp-stdio";
import {
  queryProperties,
  readQueryBatch,
  uniformOrdinals,
  type AnalysisBatch,
} from "./wave-query-batch";
import {
  defaultTools,
  digitalQueryArguments,
  querySignals,
} from "./wave-query-defaults";
import {
  clockQuerySignals,
  clockQueryTools,
  runClockQuery,
} from "./wave-clock-queries";
import {
  runWindowQuery,
  windowQuerySignals,
  windowQueryTools,
} from "./wave-window-queries";

export const digitalQueryTools = [
  ...clockQueryTools,
  ...windowQueryTools,
  ...defaultTools,
  tool(
    "wave_signal_values",
    "Read digital values held at time, or stable changes in an inclusive range. Signals and bounds may use recording defaults.",
    {
      ...queryProperties,
      signals: querySignals,
      time: {
        type: "string",
        description: "Tick or physical time. Overrides start and end.",
      },
      limit: {
        ...queryProperties.limit,
        description:
          "Uniformly sample at most this many changes per signal (default 1000).",
      },
    },
    [],
  ),
];

function signalValues(batch: AnalysisBatch, names: string[], point: boolean) {
  const signals = names.map((signal) => {
    const trace = batch.traces.get(signal);
    if (!trace) return { signal, error: "missingSignal" };
    if (point) return { signal, value: trace.events.at(-1)?.[1] ?? null };
    // The preceding sample is a seed, not a change inside the requested range.
    const offset =
      trace.events.length && trace.events.at(0)![0] < batch.start ? 1 : 0;
    const total = trace.events.length - offset;
    const values = uniformOrdinals(total, batch.limit).map((ordinal) => {
      const [tick, value] = trace.events.at(offset + ordinal)!;
      return { tick: String(tick), value };
    });
    return {
      signal,
      values,
      total,
      count: values.length,
      sampled: values.length < total,
    };
  });
  return {
    signals,
    sampled: signals.some((row) => row.sampled),
    truncated: false,
  };
}

export function isDigitalQuery(name: string) {
  return digitalQueryTools.some((tool) => tool.name === name);
}

export async function runDigitalQuery(
  source: CompareSource,
  name: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const request = digitalQueryArguments(source, name, input);
  if (request.defaults) return { defaults: request.defaults };
  const args = request.effective;
  const values = name === "wave_signal_values";
  if (values) args.limit ??= 1000;
  const clocked = clockQueryTools.some((tool) => tool.name === name);
  const names = values
    ? [...new Set(args.signals as string[])]
    : clocked
      ? clockQuerySignals(name, args)
      : windowQuerySignals(name, args);
  const { batch, missingInitial, requestedEnd } = await readQueryBatch(
    source,
    names,
    args,
    signal,
    { allowMissing: values || name === "wave_sample_at_clock" },
  );
  const result = values
    ? signalValues(batch, names, args.time !== undefined)
    : clocked
      ? await runClockQuery(name, args, batch)
      : await runWindowQuery(name, args, batch);
  signal.throwIfAborted();
  const inputTruncated = batch.end < requestedEnd;
  const truncated = inputTruncated || result.truncated;
  return {
    ...result,
    ...(request.inherited.length && {
      defaultsUsed: request.inherited,
      defaultsRevision: request.revision,
    }),
    start: String(batch.start),
    end: String(batch.end),
    timescale: batch.scale,
    missingInitial,
    inputTruncated,
    ...(inputTruncated && { requestedEnd: String(requestedEnd) }),
    truncated,
    complete:
      !truncated &&
      !missingInitial.length &&
      !("sampled" in result && result.sampled),
  };
}
