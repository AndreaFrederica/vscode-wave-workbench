// SPDX-License-Identifier: MPL-2.0

import { setImmediate } from "node:timers/promises";
import { runClockQuery } from "./wave-clock-queries";
import { readQueryBatch, type AnalysisBatch } from "./wave-query-batch";
import { runWindowQuery } from "./wave-window-queries";
import { compileWindowPredicate } from "./wave-window-predicate";
import {
  annotateMcpFsmTransitions,
  type McpTraceContext,
} from "./wave-mcp-trace";
import { formatTime, mcpTick, wireTick } from "./wave-mcp-time";
import { findMcpSignal, signalOrigin } from "./wave-mcp-signal";
import { invalidArgument, McpFailure } from "./wave-mcp-request";
import {
  fstActivity,
  fstTimelines,
  mcpSampleAtClock,
  mcpSignalValues,
  missingSignal,
  sampled,
} from "./wave-mcp-values";

type Args = Record<string, unknown>;
export const mcpQueryNames = new Set([
  "signal_values",
  "signal_activity",
  "sample_at_clock",
  "fsm_transitions",
  "find_time_windows",
  "fold_transactions",
]);

async function fsmTransitions(
  path: string,
  batch: AnalysisBatch,
  context: McpTraceContext,
) {
  const { events, width } = batch.traces.get(path)!;
  const states = new Map<string, number>();
  const annotate = Boolean(context.staticId || context.maps);
  const ticks = new BigUint64Array(annotate ? events.length : 0);
  const limit = Math.max(1, Math.floor((8 * 1024 * 1024) / (128 + width * 2)));
  let changes = 0;
  // Distinct state IDs avoid retaining two wide bit strings in every key.
  // Keep counting after the reply budget is full without formatting omitted rows.
  const seen = new Map<number, number>();
  const rows: {
    from: string;
    to: string;
    count: number;
    first_time: string;
    first_time_units: number | string;
  }[] = [];
  let previous: string | undefined;
  const eventAtStart =
    events.at(0)?.[0] === batch.start || events.at(1)?.[0] === batch.start;
  if (!events.length) states.set("", 0);
  for (const [tick, value] of events) {
    if (tick < batch.start && eventAtStart) continue;
    if (!states.has(value)) states.set(value, states.size);
    if (tick > batch.start && previous !== undefined && previous !== value) {
      const key = states.get(previous)! * events.length + states.get(value)!;
      const index = seen.get(key);
      if (index === undefined) {
        seen.set(key, seen.size);
        if (rows.length < limit)
          rows.push({
            from: previous,
            to: value,
            count: 1,
            first_time: formatTime(tick, batch.scale),
            first_time_units: wireTick(tick),
          });
      } else if (index < rows.length) rows[index].count++;
      if (annotate) ticks[changes] = tick;
      if (++changes % 4096 === 0)
        await setImmediate(undefined, { signal: batch.signal });
    }
    previous = value;
  }
  const origin = signalOrigin(
    await findMcpSignal(context.source!.backend, path),
  );
  const branches = annotate
    ? await annotateMcpFsmTransitions(
        origin.select_of ?? path,
        ticks.subarray(0, changes),
        context,
        batch.signal,
      )
    : { branches_note: "Supply a netlist to evaluate RTL branch guards." };
  const stateNames = new Map<string, string>();
  if (context.staticId && !origin.select_of) {
    const info = (await context
      .call(
        "wave_static_signal_info",
        { sessionId: context.staticId, path },
        batch.signal,
      )
      .catch(() => undefined)) as
      | { enumValues?: { name: string; bits: string }[] }
      | undefined;
    for (const item of info?.enumValues ?? [])
      stateNames.set(item.bits, item.name);
  }
  batch.signal.throwIfAborted();
  return {
    status: "ok",
    signal: path,
    states_seen: [...states.keys()].sort().slice(0, 200),
    state_count: states.size,
    transitions: rows,
    changes,
    ...origin,
    ...branches,
    ...(seen.size > limit && { truncated: true, total_transitions: seen.size }),
    ...(stateNames.size && { state_names: Object.fromEntries(stateNames) }),
    note: "Simulation observations only. Unseen states are not coverage evidence.",
  };
}

async function activity(
  batch: AnalysisBatch,
  names: string[],
  truncated: boolean,
) {
  const found = names.filter((name) => batch.traces.has(name));
  const rows = new Map<string, Args>();
  const format = (tick: string | null) =>
    tick === null ? null : formatTime(tick, batch.scale);
  if (found.length) {
    const result = await runWindowQuery(
      "wave_activity",
      { boundary: "closed", signals: found },
      batch,
    );
    if (!("signals" in result)) throw Error("Expected an activity summary.");
    for (const row of result.signals) {
      rows.set(row.signal, {
        path: row.signal,
        toggles: row.changes,
        x_ratio: row.xRatio,
        z_ratio: row.zRatio,
        is_constant: row.constant,
        first_change: format(row.firstChange),
        last_change: format(row.lastChange),
        value_first: row.initialValue,
        value_last: row.finalValue,
        truncated,
      });
    }
  }
  return {
    count: found.length,
    signals: names.map(
      (name) =>
        rows.get(name) ?? {
          ...missingSignal(name),
          reason: "Path is absent from this waveform.",
        },
    ),
  };
}

async function windows(batch: AnalysisBatch, names: string[], args: Args) {
  let duration: string | undefined;
  if (args.min_duration) {
    try {
      duration = String(mcpTick(String(args.min_duration), batch.scale));
    } catch (error) {
      invalidArgument("min_duration", error.message);
    }
  }
  const result = await runWindowQuery(
    "wave_find_windows",
    { predicate: args.predicate, minDuration: duration },
    batch,
  );
  if (!("windows" in result)) throw Error("Expected matching windows.");
  const time = (tick: string) => formatTime(tick, batch.scale);
  return {
    windows: result.windows.map((row) => ({
      start: time(row.start),
      end: time(row.end),
      duration: time(row.duration),
      open_ended: row.openEnded,
    })),
    total_hits: result.totalWindows,
    truncated: result.truncated,
    undecidable_units: wireTick(result.undecidableTicks),
    undecidable_time: time(result.undecidableTicks),
    signals: names,
  };
}

function transactionOptions(args: Args) {
  // The compatibility API pairs IDs by their complete recorded strings,
  // including equal X and Z positions.
  return {
    beginPredicate: args.start_cond,
    finishPredicate: args.end_cond,
    id: args.id_field,
    fields: args.fields,
    sampling: "uniform",
    allowConstant: true,
    matchFourStateId: true,
  };
}
async function transactions(batch: AnalysisBatch, names: string[], args: Args) {
  const result = await runClockQuery(
    "wave_fold_transactions",
    transactionOptions(args),
    batch,
  );
  if (!("transactions" in result)) throw Error("Expected paired transactions.");
  const rows = result.transactions.map((row) => {
    const record: Args = {};
    if (row.id !== undefined) record.id = row.id;
    if (row.unknownId) record.unknown_id = true;
    for (const [key, tick] of [
      ["start", row.startTick],
      ["end", row.endTick],
      ["duration", row.durationTicks],
    ]) {
      if (tick === undefined) continue;
      record[key!] = formatTime(tick, batch.scale);
      record[key + "_units"] = wireTick(tick);
    }
    if (row.fieldsAtStart) record.fields_at_start = row.fieldsAtStart;
    if (row.status === "complete" && row.fieldsAtEnd)
      record.fields_at_end = row.fieldsAtEnd;
    if (row.status === "incomplete") {
      record.incomplete = true;
      record.note = "Open at the end of the observation window.";
    }
    if (row.status === "unmatchedEnd") {
      record.unmatched_end = true;
      record.note = "No corresponding start was observed.";
    }
    return record;
  });
  const unknown = result.undecidableTicks;
  return {
    status: "ok",
    transactions: rows,
    count: rows.length,
    complete: result.matched,
    incomplete: result.open,
    unmatched_ends: result.unmatchedEnds,
    pairing: args.id_field ? "id_field" : "fifo",
    watched_signals: names,
    ...sampled(rows.length, result.totalCount),
    ...(unknown &&
      unknown !== "0" && {
        undecidable_units: wireTick(unknown),
        undecidable_time: formatTime(unknown, batch.scale),
        undecidable_note:
          "Unknown predicate values prevent boundary detection during these intervals.",
      }),
  };
}

function watchedSignals(tool: string, args: Args) {
  if (tool === "signal_activity") return args.paths as string[];
  if (tool === "fsm_transitions") return [String(args.path)];
  const predicates =
    tool === "find_time_windows" ? ["predicate"] : ["start_cond", "end_cond"];
  const signals = new Set<string>();
  const hint = 'Use a signal leaf such as {"k":"sig","name":"top.valid"}.';
  for (const field of predicates) {
    try {
      for (const name of compileWindowPredicate(args[field], true).signals)
        signals.add(name);
    } catch (error) {
      invalidArgument(field, error.message, { hint });
    }
  }
  if (!signals.size)
    throw new McpFailure(
      "empty_predicate",
      "The predicate must reference a signal.",
      { parameter: predicates[0], hint },
    );
  if (args.id_field) signals.add(String(args.id_field));
  for (const field of (args.fields ?? []) as string[]) signals.add(field);
  return [...signals];
}

export async function runMcpQueries(
  tool: string,
  args: Args,
  context: McpTraceContext,
  operation: AbortSignal,
  original: Args,
) {
  const source = context.source!;
  if (tool === "signal_values")
    return mcpSignalValues(source, args, original.time, operation);
  if (tool === "sample_at_clock")
    return mcpSampleAtClock(source, args, operation);
  const names = watchedSignals(tool, args);
  if (tool === "signal_activity") {
    const summary = await fstActivity(
      source,
      names,
      BigInt(String(args.start)),
      BigInt(String(args.end)),
      operation,
    );
    if (summary) return summary;
  }
  const limit = tool === "find_time_windows" ? 200 : (args.limit ?? 1000);
  const timelines =
    tool === "signal_activity"
      ? undefined
      : await fstTimelines(
          source,
          names,
          BigInt(String(args.start)),
          BigInt(String(args.end)),
          Number(limit),
          operation,
        );
  const { batch, requestedEnd } =
    timelines ??
    (await readQueryBatch(source, names, { ...args, limit }, operation, {
      allowMissing: true,
      allowOutside: true,
      prefetch: true,
      resolveSignal: findMcpSignal,
      maxSignals: 4096,
    }));
  const truncated = batch.end < requestedEnd;
  const missing = names.filter((name) => !batch.traces.has(name));
  if (tool !== "signal_activity" && missing.length)
    throw new McpFailure(
      "signal_not_found",
      `Missing signals: ${missing.join(", ")}`,
      tool === "fsm_transitions" ? { parameter: "path" } : { missing },
    );
  const window = {
    start: formatTime(batch.start, batch.scale),
    end: formatTime(batch.end, batch.scale),
  };
  let result: Args;
  if (tool === "signal_activity")
    result = await activity(batch, names, truncated);
  else if (tool === "fsm_transitions")
    result = await fsmTransitions(names[0], batch, context);
  else if (tool === "find_time_windows")
    result = await windows(batch, names, args);
  else result = await transactions(batch, names, args);
  return {
    ...result,
    window,
    ...(truncated && {
      truncated: true,
      requested_end: formatTime(requestedEnd, batch.scale),
    }),
  };
}
