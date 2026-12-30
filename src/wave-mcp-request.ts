// SPDX-License-Identifier: MPL-2.0

import type { Metadata } from "./shared/protocol";
import type { CompareSource } from "./wave-compare";
import { findMcpSignal } from "./wave-mcp-signal";
import { questionDigest, type McpFingerprint } from "./wave-mcp-identity";
import { formatTime, mcpTick, wireTick } from "./wave-mcp-time";

type Args = Record<string, unknown>;
export class McpFailure extends Error {
  constructor(
    readonly type: string,
    message: string,
    readonly fields: Args = {},
  ) {
    super(message);
  }
  reply() {
    return {
      status: "error",
      error_type: this.type,
      error: this.message,
      ...this.fields,
    };
  }
}

export function invalidArgument(
  parameter: string,
  message: string,
  details: Args = {},
): never {
  throw new McpFailure("invalid_argument", message, { parameter, ...details });
}

function pathsList(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value] : [];
  return Array.isArray(value) ? value.slice() : [];
}

function resolveTick(
  meta: Metadata | undefined,
  text: string,
  field: string,
  allowLimits = false,
): bigint {
  if (!meta)
    throw new McpFailure("unavailable", "Time bounds require a waveform.", {
      parameter: field,
    });
  if (field === "start" && (!text || text === "min")) return BigInt(meta.start);
  if (field === "end" && (!text || text === "max")) return BigInt(meta.end);
  // Defaults and downstream timing can pin either bound. A window's start
  // and end accept only their own sentinel, and point reads use literal time.
  if (allowLimits && text === "min") return BigInt(meta.start);
  if (allowLimits && text === "max") return BigInt(meta.end);
  try {
    return mcpTick(text, meta.scale);
  } catch (error) {
    return invalidArgument(field, (error as Error).message);
  }
}

export interface McpDefaults {
  paths: string[];
  start?: bigint;
  end?: bigint;
  revision: number;
}
export function defaultsInfo(state: McpDefaults, scale?: string) {
  const { paths, start, end, revision } = state;
  return {
    paths: [...paths],
    revision,
    start: start === undefined ? null : wireTick(start),
    end: end === undefined ? null : wireTick(end),
    is_set: Boolean(paths.length || start !== undefined || end !== undefined),
    ...(scale && {
      start_time: start !== undefined ? formatTime(start, scale) : null,
      end_time: end !== undefined ? formatTime(end, scale) : null,
    }),
  };
}

export function checkRevision(expected: unknown, current: number) {
  if (expected !== undefined && expected !== current)
    throw new McpFailure("defaults_conflict", "Query defaults have changed.", {
      current_revision: current,
      defaults_revision: expected,
      hint: "Read query_defaults_get and retry.",
    });
}

// Publish an immutable snapshot. A queued query uses the revision it acquired
// even if another caller updates or clears the defaults during the read.
export async function changeDefaults(
  name: string,
  args: Args,
  target: { defaults: McpDefaults },
  source: CompareSource | undefined,
  signal: AbortSignal,
) {
  const state = target.defaults;
  checkRevision(args.defaults_revision, state.revision);
  const next: McpDefaults =
    name === "query_defaults_clear"
      ? { paths: [], revision: state.revision + 1 }
      : { ...state, revision: state.revision + 1 };
  if (args.paths !== undefined) next.paths = pathsList(args.paths);
  for (const field of ["start", "end"] as const) {
    const text = args[field];
    if (typeof text === "string")
      next[field] =
        text === "" ? undefined : resolveTick(source?.meta, text, field, true);
  }
  if (
    next.start !== undefined &&
    next.end !== undefined &&
    next.start > next.end
  )
    invalidArgument("end", "end precedes start");
  const unknown = [];
  if (source) {
    for (const path of next.paths) {
      signal.throwIfAborted();
      if (!(await findMcpSignal(source.backend, path).catch(() => undefined)))
        unknown.push(path);
    }
  }
  signal.throwIfAborted();
  target.defaults = next;
  return {
    status: "ok",
    query_defaults: defaultsInfo(next, source?.meta.scale),
    ...(unknown.length && {
      warnings: [`not found in the waveform: ${unknown.join(", ")}`],
    }),
  };
}

const multiPath = new Set([
  "signal_values",
  "signal_activity",
  "sample_at_clock",
]);
const windowed = new Set([
  ...multiPath,
  "find_time_windows",
  "fold_transactions",
  "fsm_transitions",
]);
const pointTraces = new Set(["active_drivers", "trace_value", "trace_x"]);
const singlePath = new Set([
  ...pointTraces,
  "signal_info",
  "signal_connectivity",
  "signal_drivers",
  "signal_loads",
  "signal_fanin",
  "signal_downstream",
  "fsm_transitions",
]);

export function resolveMcpRequest(
  name: string,
  input: Args,
  defaults: McpDefaults,
  dataset: McpFingerprint,
  meta?: Metadata,
) {
  checkRevision(input.defaults_revision, defaults.revision);
  const { session_id, defaults_revision, ...effective } = input;
  let mode: string | undefined;
  const inherited: string[] = [];
  const noWave = !meta && (windowed.has(name) || pointTraces.has(name));
  if (!noWave && multiPath.has(name)) {
    const omitted =
      input.paths === undefined ||
      (Array.isArray(input.paths) && !input.paths.length);
    const paths = omitted ? defaults.paths : pathsList(input.paths);
    if (!paths.length)
      invalidArgument(
        "paths",
        "Specify at least one signal or set default paths.",
      );
    if (omitted) inherited.push("paths");
    effective.paths = paths;
  }
  if (!noWave && singlePath.has(name) && !input.path) {
    if (!defaults.paths.length)
      invalidArgument("path", "path is required", {
        hint: "pass path, or set a one-signal default with query_defaults_set(paths=[...])",
      });
    if (defaults.paths.length > 1)
      invalidArgument(
        "path",
        `path is required: the query defaults hold ${defaults.paths.length} signals, so there is no single default`,
        {
          default_paths: defaults.paths,
          hint: "name one of their signals explicitly",
        },
      );
    effective.path = defaults.paths[0];
    inherited.push("path");
  }
  const isPoint =
    name === "signal_values" && input.time !== undefined && input.time !== "";
  if (
    meta &&
    (isPoint ||
      pointTraces.has(name) ||
      (name === "signal_downstream" &&
        (input.time !== undefined || defaults.start !== undefined)))
  ) {
    mode = "point";
    if (isPoint || input.time)
      effective.time = resolveTick(
        meta,
        String(input.time),
        "time",
        name === "signal_downstream",
      );
    else {
      if (defaults.start === undefined)
        invalidArgument(
          "time",
          "Specify a time or set the default window start.",
        );
      effective.time = defaults.start;
      inherited.push("time");
    }
  } else if (meta && windowed.has(name)) {
    mode = "window";
    for (const key of ["start", "end"] as const) {
      if (input[key] === undefined && defaults[key] !== undefined) {
        effective[key] = defaults[key];
        inherited.push(key);
      } else effective[key] = resolveTick(meta, String(input[key] ?? ""), key);
    }
    if ((effective.start as bigint) > (effective.end as bigint))
      invalidArgument("end", "end precedes start");
    if (
      ["signal_values", "sample_at_clock", "fold_transactions"].includes(name)
    )
      effective.limit = Math.max(1, Number(input.limit ?? 1000));
  }

  const query: Args = { defaults_revision: defaults.revision };
  if (mode) query.mode = mode;
  if (inherited.length) query.from_defaults = inherited.sort();
  const args = { ...effective };
  for (const key of ["path", "paths", "time", "start", "end", "limit"]) {
    const value = effective[key];
    if (value === undefined) continue;
    if (meta && typeof value === "bigint") {
      query[key] = formatTime(value, meta.scale);
      args[key] = String(value);
    } else query[key] = value;
  }
  return {
    args,
    noWave,
    annotate(result: unknown) {
      if (
        !result ||
        typeof result !== "object" ||
        (result as Args).status === "error"
      )
        return result;
      // An empty fan-out is a reachability query. The reference only converts
      // the caller's time to ticks if a downstream waveform is actually read.
      if (name === "signal_downstream" && !("after" in result)) {
        mode = undefined;
        delete query.mode;
        if (input.time !== undefined) query.time = effective.time = input.time;
        else if (!(result as Args).available && inherited.includes("time")) {
          inherited.splice(inherited.indexOf("time"), 1);
          if (!inherited.length) delete query.from_defaults;
          delete query.time;
          delete effective.time;
        }
      }
      // The trace envelope echoes the caller's time spelling. The effective
      // coordinate in _query and _fp is shared with default-supplied times.
      const originalTime =
        pointTraces.has(name) && input.time && "time" in result
          ? { time: input.time }
          : {};
      return {
        ...result,
        ...originalTime,
        ...(inherited.length && { _defaults_used: true }),
        _query: query,
        _fp: {
          dataset,
          query: questionDigest(name, effective, mode, meta?.scale),
        },
      };
    },
  };
}
