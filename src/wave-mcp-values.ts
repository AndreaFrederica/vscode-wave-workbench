// SPDX-License-Identifier: MPL-2.0

import {
  comparisonSignalIssue,
  digitalValue,
  readSignalEvents,
  type CompareSource,
} from "./wave-compare";
import type { FstColumn } from "./shared/protocol";
import {
  prefetchEventPage,
  uniformOrdinals,
  type AnalysisBatch,
} from "./wave-query-batch";
import { digitalColumn, fstEvents } from "./wave-fst-columns";
import { invalidArgument } from "./wave-mcp-request";
import { findMcpSignal, signalOrigin, type McpSignal } from "./wave-mcp-signal";
import { formatTime, wireTick } from "./wave-mcp-time";

export function missingSignal(path: string) {
  return {
    path,
    error: `signal not found: ${path}`,
    hint: "Use list_signals to find the exact path.",
  };
}
export function sampled(count: number, total: number, resume?: string) {
  if (count === total) return {};
  return {
    sampled: true,
    sample_rate: Number((count / total).toFixed(6)),
    total_available: total,
    note: `Uniformly sampled ${count} of ${total} rows. Narrow the time window for full detail.`,
    ...(resume && { resume_from: resume }),
  };
}
export function when(tick: bigint | string, scale: string) {
  return { time: formatTime(tick, scale), time_units: wireTick(tick) };
}

async function lookup(source: CompareSource, name: string) {
  try {
    return await findMcpSignal(source.backend, name);
  } catch (error) {
    const reason = comparisonSignalIssue(error);
    if (reason === "missingSignal" || reason === "invalidSlice")
      return undefined;
    throw error;
  }
}

async function fstColumns(
  source: CompareSource,
  paths: string[],
  operation: AbortSignal,
) {
  if (!source.meta.supportsFstAnalysis) return;
  const columns: FstColumn[] = [];
  const positions = new Map<string, number>();
  for (const path of new Set(paths)) {
    operation.throwIfAborted();
    const signal = await lookup(source, path);
    if (!signal) continue;
    const column = digitalColumn(signal);
    if (!column) return;
    positions.set(path, columns.length);
    columns.push(column);
  }
  operation.throwIfAborted();
  return { columns, positions };
}

export async function fstTimelines(
  source: CompareSource,
  paths: string[],
  start: bigint,
  requestedEnd: bigint,
  limit: number,
  signal: AbortSignal,
) {
  const found = await fstColumns(source, paths, signal);
  if (!found) return;
  const { columns, positions } = found;
  const reply = await source.backend.request("fstAnalyze", {
    analysis: {
      kind: "timelines",
      columns,
      start: String(start),
      end: String(requestedEnd),
    },
  });
  signal.throwIfAborted();
  if (reply.kind !== "timelines" || reply.columns.length !== columns.length)
    throw Error("Incomplete FST timeline response.");
  const end =
    reply.truncatedAt === null ? requestedEnd : BigInt(reply.truncatedAt) - 1n;
  if (end < start)
    throw Error("Reduce the number or width of the selected signals.");
  const traces: AnalysisBatch["traces"] = new Map();
  for (const [path, index] of positions) {
    const { width } = columns[index];
    traces.set(path, {
      width,
      events: fstEvents(reply.columns[index], width, end),
    });
  }
  return {
    batch: { start, end, scale: source.meta.scale, traces, limit, signal },
    requestedEnd,
  };
}

export async function fstActivity(
  source: CompareSource,
  paths: string[],
  start: bigint,
  end: bigint,
  operation: AbortSignal,
) {
  const found = await fstColumns(source, paths, operation);
  if (!found) return;
  const { columns, positions } = found;
  const reply = await source.backend.request("fstAnalyze", {
    analysis: {
      kind: "activity",
      columns,
      start: String(start),
      end: String(end),
    },
  });
  operation.throwIfAborted();
  if (reply.kind !== "activity" || reply.columns.length !== columns.length)
    throw Error("Incomplete FST activity summary.");
  const { scale } = source.meta;
  const format = (tick: string | null) =>
    tick == null ? null : formatTime(tick, scale);
  const ratio = (ticks: string) =>
    end === start
      ? 0
      : Number((Number(ticks) / Number(end - start)).toFixed(6));
  const signals = paths.map((path) => {
    const index = positions.get(path);
    if (index === undefined)
      return {
        ...missingSignal(path),
        reason: "the path is not in this waveform's hierarchy",
      };
    const row = reply.columns[index];
    return {
      path,
      toggles: row.toggles,
      x_ratio: ratio(row.x),
      z_ratio: ratio(row.z),
      is_constant: !row.toggles,
      first_change: format(row.first),
      last_change: format(row.last),
      value_first: row.initial,
      value_last: row.final,
      truncated: row.truncated,
    };
  });
  return {
    signals,
    count: signals.filter((row) => !("error" in row)).length,
    window: { start: formatTime(start, scale), end: formatTime(end, scale) },
  };
}

// Keep at most the selected rows, including for long, high-frequency clocks.
// Only oversubscribed streams need the second pass.
async function sample<T>(read: () => AsyncGenerator<T>, limit: number) {
  let total = 0;
  const rows: T[] = [];
  for await (const row of read()) {
    if (++total <= limit) rows.push(row);
  }
  if (total > limit) {
    rows.length = 0;
    const selected = uniformOrdinals(total, limit);
    let i = 0;
    for await (const row of read()) {
      if (i++ === selected[rows.length]) rows.push(row);
    }
    if (i !== total || rows.length !== limit)
      throw Error("Recording changed between sampling passes.");
  }
  return { rows, total };
}

type Change = [time: bigint, value: string];
function readBounds(source: CompareSource, start: bigint, end: bigint) {
  const lower = BigInt(source.meta.start);
  const upper = BigInt(source.meta.end);
  const from = start > lower ? start - 1n : lower;
  const until = end > upper ? upper : end;
  return { from, until };
}

async function* changes(
  source: CompareSource,
  signal: McpSignal,
  start: bigint,
  end: bigint,
  operation: AbortSignal,
  scan?: { limit: number; truncated: boolean },
): AsyncGenerator<Change> {
  const { from, until } = readBounds(source, start, end);
  if (start > until) return;
  const page = Math.min(
    8192,
    Math.max(
      4,
      Math.floor(
        1048576 / (signal.sourceWidth ?? signal.slice?.width ?? signal.width),
      ),
    ),
  );
  let previous: string | undefined;
  let count = 0;
  for await (const [tick, raw] of readSignalEvents(
    source,
    signal,
    from,
    until,
    operation,
    false,
    page,
  )) {
    operation.throwIfAborted();
    // A part-select uses the raw handle's scan budget before projecting and
    // dropping unchanged bits. Its seed belongs to the preceding window.
    if (scan && tick >= start && ++count > scan.limit) {
      scan.truncated = true;
      return;
    }
    const value = signal.real || signal.text ? raw : digitalValue(raw, signal);
    if (value === undefined)
      throw Error(`Unsupported sample for ${signal.name}`);
    // A full handle exposes every recorded write. Only slices discard writes
    // to unrelated bits of the parent vector.
    if (
      previous === value &&
      (!scan || signal.slice || signal.bitOffset !== undefined)
    )
      continue;
    previous = value;
    yield [tick, value];
  }
}

async function* valueChanges(
  source: CompareSource,
  signal: McpSignal,
  start: bigint,
  end: bigint,
  operation: AbortSignal,
  scan: { limit: number; truncated: boolean },
): AsyncGenerator<Change> {
  let held: string | undefined;
  let last: bigint | undefined;
  for await (const [tick, value] of changes(
    source,
    signal,
    start,
    end,
    operation,
    scan,
  )) {
    if (tick >= start) {
      if (
        signal.members &&
        last === undefined &&
        tick > start &&
        held !== undefined
      )
        yield [start, held];
      yield [tick, value];
      last = tick;
    }
    held = value;
  }
  if (signal.members && last !== undefined && last < end) yield [end, held!];
}

export async function mcpSignalValues(
  source: CompareSource,
  args: Record<string, unknown>,
  originalTime: unknown,
  operation: AbortSignal,
) {
  const { scale } = source.meta;
  const point = originalTime !== undefined && originalTime !== "";
  if (!point) source = { ...source, includeInitial: false };
  const start = BigInt(String(point ? args.time : args.start));
  const end = point ? start : BigInt(String(args.end));
  const paths = args.paths as string[];
  const signals = [];
  const columns = new Map<string, McpSignal>();
  for (const path of paths) {
    operation.throwIfAborted();
    const signal = await lookup(source, path);
    if (signal) columns.set(path, signal);
  }
  const { from, until } = readBounds(source, start, end);
  source = await prefetchEventPage(
    source,
    columns.values(),
    from,
    until,
    operation,
  );
  for (const path of paths) {
    operation.throwIfAborted();
    const signal = columns.get(path);
    if (!signal) {
      signals.push(missingSignal(path));
      continue;
    }
    const origin = signalOrigin(signal);
    const row = ([tick, value]: Change) => ({
      ...when(tick, scale),
      value,
      hex:
        !signal.real && !signal.text && /^[01]+$/.test(value)
          ? BigInt("0b" + value).toString(16)
          : null,
      ...origin,
    });
    if (point) {
      let value = "";
      for await (const [, bits] of changes(
        source,
        signal,
        start,
        end,
        operation,
      ))
        value = bits;
      signals.push({ path, ...row([start, value]) });
    } else {
      const rowBudget = Math.max(
        1,
        Math.floor(
          (16 * 1024 * 1024) / paths.length / (256 + signal.width * 2),
        ),
      );
      const scan = {
        limit: Math.min(2000000, Math.max(100000, Number(args.limit) * 50)),
        truncated: false,
      };
      const { rows, total } = await sample(
        () => valueChanges(source, signal, start, end, operation, scan),
        Math.min(Number(args.limit), rowBudget),
      );
      const values = rows.map(row);
      signals.push({
        path,
        values,
        count: rows.length,
        ...sampled(rows.length, total, values[1]?.time),
        ...(scan.truncated && { truncated: true, scan_limit: scan.limit }),
      });
    }
  }
  return point
    ? { time: originalTime, signals }
    : {
        signals,
        window: {
          start: formatTime(start, scale),
          end: formatTime(end, scale),
        },
      };
}

export async function mcpSampleAtClock(
  source: CompareSource,
  args: Record<string, unknown>,
  operation: AbortSignal,
) {
  const start = BigInt(String(args.start));
  const end = BigInt(String(args.end));
  const { scale } = source.meta;
  const name = String(args.clock ?? "");
  if (!name) invalidArgument("clock", "clock is required");
  const clock = await lookup(source, name);
  if (!clock) invalidArgument("clock", `Clock signal not in waveform: ${name}`);
  const edge = args.edge ?? "rising";
  if (edge !== "rising" && edge !== "falling" && edge !== "both")
    invalidArgument("edge", "Use rising, falling or both.");
  async function* edges() {
    let previous: string | undefined;
    for await (const [tick, value] of changes(
      source,
      clock,
      start,
      end,
      operation,
    )) {
      if (
        tick > start &&
        ((previous === "0" && value === "1" && edge !== "falling") ||
          (previous === "1" && value === "0" && edge !== "rising"))
      )
        yield tick;
      previous = value;
    }
  }
  const columns = new Map<string, McpSignal>();
  const known: string[] = [];
  const unknown: string[] = [];
  let rowSize = 128;
  for (const path of args.paths as string[]) {
    operation.throwIfAborted();
    const signal = await lookup(source, path);
    if (!signal) {
      unknown.push(path);
      continue;
    }
    known.push(path);
    columns.set(path, signal);
    rowSize += signal.width + Buffer.byteLength(JSON.stringify(path)) + 8;
  }
  const limit = Math.min(
    Number(args.limit),
    Math.max(1, Math.floor((16 * 1024 * 1024) / rowSize)),
  );
  const describe = (
    cycles: (ReturnType<typeof when> & {
      values: Record<string, string | null>;
    })[],
    total: number,
  ) => ({
    clock: name,
    edge,
    signals: known,
    cycles,
    count: cycles.length,
    ...sampled(cycles.length, total, cycles[1]?.time),
    ...(unknown.length && { unknown_paths: unknown }),
    window: { start: formatTime(start, scale), end: formatTime(end, scale) },
  });
  if (clock.width !== 1 || clock.real || clock.members) return describe([], 0);
  const clockColumn = digitalColumn(clock);
  const inputs = [...columns.values()].map(digitalColumn);
  if (
    source.meta.supportsFstAnalysis &&
    clockColumn &&
    inputs.every((column) => column !== undefined)
  ) {
    operation.throwIfAborted();
    const reply = await source.backend.request("fstAnalyze", {
      analysis: {
        kind: "clock",
        clock: clockColumn,
        edge,
        start: String(start),
        end: String(end),
        columns: inputs,
        limit,
      },
    });
    operation.throwIfAborted();
    if (
      reply.kind !== "clock" ||
      reply.columns.length !== inputs.length ||
      reply.columns.some((column) => column.length !== reply.ticks.length)
    )
      throw Error("Incomplete FST clock samples.");
    const names = [...columns.keys()];
    return describe(
      reply.ticks.map((tick, index) => ({
        ...when(tick, scale),
        values: Object.fromEntries(
          names.map((path, i) => [path, reply.columns[i][index]]),
        ),
      })),
      reply.total,
    );
  }
  const { from, until } = readBounds(source, start, end);
  source = await prefetchEventPage(
    source,
    [clock, ...columns.values()],
    from,
    until,
    operation,
  );
  const { rows, total } = await sample(edges, limit);
  const cycles = rows.map((tick) => ({
    ...when(tick, scale),
    values: Object.create(null) as Record<string, string | null>,
  }));
  for (const [path, signal] of columns) {
    if (!rows.length) break;
    let index = 0;
    let held: string | null = null;
    for await (const [tick, value] of changes(
      source,
      signal,
      start,
      end,
      operation,
    )) {
      while (index < rows.length && rows[index] < tick)
        cycles[index++].values[path] = held;
      if (index === rows.length) break;
      held = value;
    }
    while (index < rows.length) cycles[index++].values[path] = held;
  }
  return describe(cycles, total);
}
