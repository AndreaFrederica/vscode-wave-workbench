// SPDX-License-Identifier: MPL-2.0

import {
  comparisonSignalIssue,
  digitalValue,
  findComparisonSignal,
  readSignalEvents,
  type CompareSource,
} from "./wave-compare";
import { femtosecondsPerTick, timeFs } from "./wave-time";
import type { QueryResult } from "./shared/protocol";

export const queryProperties = {
  waveform: {
    type: "string",
    description: "Open waveform path. Defaults to the active waveform.",
  },
  start: {
    type: "string",
    description: "First tick, physical time (e.g. 2.5ns), or min.",
  },
  end: {
    type: "string",
    description: "Last tick, physical time, or max.",
  },
  defaultsRevision: {
    type: "integer",
    minimum: 0,
    description: "Require this wave_query_defaults_get revision.",
  },
  limit: {
    type: "integer",
    minimum: 1,
    maximum: 5000,
    description: "Maximum result rows. Defaults to 500.",
  },
};

type DigitalEvent = [bigint, string];
type EventSeries = Iterable<DigitalEvent> &
  Pick<DigitalEvent[], "length" | "at">;

export interface AnalysisBatch {
  start: bigint;
  end: bigint;
  scale: string;
  traces: Map<string, { width: number; events: EventSeries }>;
  limit: number;
  signal: AbortSignal;
}

// Same endpoint-preserving ordinals as wave-mcp, including ties to even.
export function uniformOrdinals(total: number, limit: number) {
  const count = Math.min(limit, total);
  const step = count > 1 ? (total - 1) / (count - 1) : 0;
  return Array.from({ length: count }, (_, i) => {
    const index = i * step;
    const rounded = Math.round(index);
    return rounded % 2 && rounded - index === 0.5 ? rounded - 1 : rounded;
  });
}

export function queryTick(value: unknown, scale: string) {
  if (typeof value !== "string" || value.length > 80)
    throw Error("Expected a decimal waveform tick or physical time.");
  if (/^\d+$/.test(value)) return BigInt(value);
  if (!/^\d+(?:\.\d+)?\s*[fpnum]?s$/i.test(value))
    throw Error("Expected a decimal waveform tick or physical time.");
  const fs = BigInt(timeFs(value));
  const unit = femtosecondsPerTick(scale);
  const tick = fs / unit;
  const twice = 2n * (fs % unit);
  // Match the reference's nearest-tick rounding, including half to even.
  return twice > unit || (twice === unit && tick % 2n === 1n)
    ? tick + 1n
    : tick;
}

export function queryRange(
  meta: CompareSource["meta"],
  args: Record<string, unknown>,
  allowOutside = false,
) {
  const lower = BigInt(meta.start);
  const upper = BigInt(meta.end);
  const start =
    args.start === undefined || args.start === "min"
      ? lower
      : queryTick(args.start, meta.scale);
  const end =
    args.end === undefined || args.end === "max"
      ? upper
      : queryTick(args.end, meta.scale);
  if ((!allowOutside && (start < lower || end > upper)) || start > end)
    throw Error("Choose an ordered tick range within the waveform.");
  return { start, end };
}

// Read one bounded page per physical handle. The native FST reader decodes
// the requested columns together. Multiple bit selections can reuse a block.
export async function prefetchEventPage(
  source: CompareSource,
  signals: Iterable<Awaited<ReturnType<typeof findComparisonSignal>>>,
  start: bigint,
  end: bigint,
  operation: AbortSignal,
  ordered = false,
): Promise<CompareSource> {
  if (end < start) return source;
  const widths = new Map<string, number>();
  let columns = 0;
  for (const descriptor of signals) {
    for (const signal of descriptor.members ?? [descriptor]) {
      const width =
        signal.sourceWidth ?? descriptor.slice?.width ?? signal.width;
      widths.set(signal.id, width);
      columns++;
    }
  }
  if (columns < 2) return source;
  const ids = [...widths.keys()];
  // Leave space for the decimal tick, JSON framing and decoded array objects.
  const bytes = [...widths.values()].reduce(
    (sum, width) => sum + width + 96,
    0,
  );
  const limit = Math.min(8192, Math.floor((8 * 1024 * 1024) / bytes));
  if (limit < 4) return source;
  const blocks: QueryResult = Object.create(null);
  for (let index = 0; index < ids.length; index += 64) {
    operation.throwIfAborted();
    Object.assign(
      blocks,
      await source.backend.request("query", {
        signals: ids.slice(index, index + 64),
        start: String(start),
        end: String(end),
        limit,
        preserveSameTick: ordered,
        rawLogic: true,
      }),
    );
  }
  operation.throwIfAborted();
  return {
    backend: source.backend,
    meta: source.meta,
    includeInitial: source.includeInitial,
    firstPage: { start, end, blocks, ordered },
  };
}

export async function readQueryBatch(
  source: CompareSource,
  names: string[],
  args: Record<string, unknown>,
  signal: AbortSignal,
  {
    allowMissing = false,
    allowOutside = false,
    prefetch = false,
    resolveSignal = findComparisonSignal,
    maxSignals = 64,
  } = {},
) {
  signal.throwIfAborted();
  const lower = BigInt(source.meta.start);
  const upper = BigInt(source.meta.end);
  const { start, end } = queryRange(source.meta, args, allowOutside);
  const paths = [...new Set(names)];
  if (!paths.length || paths.length > maxSignals)
    throw Error(`Specify 1–${maxSignals} distinct digital signals.`);

  // Include the preceding value to distinguish a real edge at start from an initial sample.
  const from = start > upper ? start : start > lower ? start - 1n : lower;
  const until = end > upper ? upper : end;
  const traces = new Map<string, { width: number; events: DigitalEvent[] }>();
  const missingInitial: string[] = [];
  let firstOmitted: bigint | undefined;
  // Bound both the number of retained events and the decoded bit strings. Keep
  // each input's own budget so the covered time is independent of read order.
  const eventBudget = Math.floor(262144 / paths.length);
  const bitBudget = Math.floor((32 * 1024 * 1024) / paths.length);
  const descriptors = new Map<
    string,
    Awaited<ReturnType<typeof findComparisonSignal>>
  >();
  for (const name of paths) {
    signal.throwIfAborted();
    const descriptor = await resolveSignal(source.backend, name).catch(
      (error) => {
        const issue = comparisonSignalIssue(error);
        if (
          allowMissing &&
          (issue === "missingSignal" || issue === "invalidSlice")
        )
          return undefined;
        throw error;
      },
    );
    if (!descriptor) {
      missingInitial.push(name);
      continue;
    }
    if (
      !descriptor.supported ||
      descriptor.real ||
      descriptor.text ||
      !descriptor.width
    )
      throw Error(`Expected a supported digital signal: ${name}`);
    descriptors.set(name, descriptor);
  }
  if (prefetch)
    source = await prefetchEventPage(
      source,
      descriptors.values(),
      from,
      until,
      signal,
    );
  for (const [name, descriptor] of descriptors) {
    signal.throwIfAborted();
    const capacity = Math.min(
      eventBudget,
      Math.floor(bitBudget / descriptor.width),
    );
    const events: DigitalEvent[] = [];
    const pageSize = Math.min(
      4096,
      Math.max(
        4,
        Math.floor(
          1048576 /
            (descriptor.sourceWidth ??
              descriptor.slice?.width ??
              descriptor.width),
        ),
      ),
    );
    for await (const [time, raw] of readSignalEvents(
      source,
      descriptor,
      from,
      source.firstPage ? until : (firstOmitted ?? until),
      signal,
      false,
      pageSize,
    )) {
      if (firstOmitted !== undefined && time >= firstOmitted) break;
      const value = digitalValue(raw, descriptor)
        ?.replace(/[uw-]/g, "x")
        .replace(/h/g, "1")
        .replace(/l/g, "0");
      if (value === undefined)
        throw Error(`Invalid digital sample for ${name} at ${time}.`);
      if (events.at(-1)?.[1] === value) continue;
      if (events.length >= capacity) {
        firstOmitted = time;
        break;
      }
      events.push([time < from ? from : time, value]);
    }
    if (!events.length || events[0][0] > start) missingInitial.push(name);
    traces.set(name, { width: descriptor.width, events });
  }
  // Only expose a prefix for which *every* signal was read. Never extend a
  // truncated trace's last level across unknown clock edges or handshakes.
  const coveredEnd = firstOmitted === undefined ? end : firstOmitted - 1n;
  if (coveredEnd < start)
    throw Error(
      "Signal batch too large. Reduce the number or width of the signals.",
    );
  if (firstOmitted !== undefined) {
    for (const { events } of traces.values()) {
      while (events.length && events.at(-1)![0] > coveredEnd) events.pop();
    }
  }
  signal.throwIfAborted();
  const batch: AnalysisBatch = {
    start,
    end: coveredEnd,
    scale: source.meta.scale,
    traces,
    limit: Number(args.limit ?? 500),
    signal,
  };
  return { batch, missingInitial, requestedEnd: end };
}
