// SPDX-License-Identifier: MPL-2.0

import { resolve } from "node:path";
import { fileVersion, questionDigest } from "./wave-mcp-identity";
import { formatTime, wireTick } from "./wave-mcp-time";
import { femtosecondsPerTick } from "./wave-time";

type Difference = {
  path: string;
  timeFs: string;
  groups: { value: string; runs: number[] }[];
};
type Comparison = {
  runs: { timescale: string }[];
  startFs: string;
  sampling: "stableEvents" | "risingEdge";
  compared: { eligible: number; identical: number; diverging: number };
  differences: Difference[];
  omittedIssues: number;
  issues: { path?: string; reason: string; runs?: number[] }[];
};

const earliestHint =
  "earliest diverger — backtrack with signal_fanin/active_drivers, then open_wave_view the runs with a marker here";
const laterHint = "likely downstream of earlier divergers";

export async function diffMcpWaveforms(
  workspace: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
  runDiff: (
    args: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<unknown>,
) {
  operation.throwIfAborted();
  const paths = Array.isArray(args.fst_paths)
    ? args.fst_paths.filter(
        (path): path is string => typeof path === "string" && path.length > 0,
      )
    : [];
  const invalid = (
    parameter: string,
    error: string,
    extra?: Record<string, unknown>,
  ) => ({
    status: "error",
    error_type: "invalid_argument",
    error,
    parameter,
    ...extra,
  });
  if (paths.length < 2)
    return invalid("fst_paths", "fst_paths needs at least two waveforms", {
      hint: "pass the runs to compare, e.g. [pass.fst, fail.fst]",
    });
  const scope = typeof args.scope === "string" ? args.scope : undefined;
  const signals =
    Array.isArray(args.signals) && args.signals.length
      ? args.signals
      : undefined;
  const clock = typeof args.clock === "string" ? args.clock : undefined;
  const after =
    typeof args.after === "string" && args.after ? args.after : undefined;
  try {
    const absolute = paths.map((file) => resolve(workspace, file));
    const versions = await Promise.all(absolute.map(fileVersion));
    const result = (await runDiff(
      {
        paths: absolute,
        ...(signals ? { signals } : { scope: scope?.replace(/\.+$/, "") }),
        clock,
        after,
        // Divide a shared catalogue budget across the runs. The interactive
        // wave_diff picker has a smaller per-run limit for its own requests.
        maxSignals: signals ? undefined : Math.floor(524288 / paths.length),
        limit: 50,
      },
      operation,
    )) as Comparison;
    operation.throwIfAborted();
    const absent = new Set(
      result.issues
        .filter(
          (issue) =>
            issue.reason === "missingSignal" || issue.reason === "invalidSlice",
        )
        .map((issue) => issue.path!),
    );
    // Each requested column counts once, even if several runs omitted it.
    const missing = signals
      ? signals.filter((path) => absent.has(path))
      : [...absent];
    if (!result.compared.eligible)
      return {
        status: "error",
        error: "no comparable signals across the waveforms",
        missing_examples: missing.slice(0, 10),
      };
    const partial =
      result.omittedIssues > 0 ||
      result.issues.some((issue) =>
        [
          "eventLimit",
          "clockEventLimit",
          "totalEventLimit",
          "catalogueLimit",
          "unscannedSignal",
          "nonDigitalSignal",
          "ambiguousSignal",
          "widthMismatch",
        ].includes(issue.reason),
      );
    const mode =
      result.sampling === "risingEdge" ? "clock-aligned" : "event-based";
    const scale = result.runs[0].timescale;
    const toTick = (fs: string) => BigInt(fs) / femtosecondsPerTick(scale);
    const afterTicks = toTick(result.startFs);
    const rows = result.differences.map(({ path, timeFs, groups }, index) => {
      const tick = toTick(timeFs);
      return {
        path,
        time_units: wireTick(tick),
        time:
          BigInt(timeFs) === tick * femtosecondsPerTick(scale)
            ? formatTime(tick, scale)
            : formatTime(timeFs, "1fs"),
        groups: Object.fromEntries(
          groups.map((group) => [group.value, group.runs]),
        ),
        ...(paths.length === 2 && {
          value_a:
            groups.find((group) => group.runs.includes(0))?.value ?? null,
          value_b:
            groups.find((group) => group.runs.includes(1))?.value ?? null,
        }),
        hint: index === 0 ? earliestHint : laterHint,
      };
    });
    const first = rows[0];
    const diverging = result.compared.diverging;
    const runs = paths.map((fst, index) => ({ index, fst }));
    return {
      status: "ok",
      runs,
      compared: {
        signals: result.compared.eligible,
        identical: result.compared.identical,
        diverging,
        missing_in_one: missing.length,
      },
      coverage: partial ? "truncated" : "complete",
      sampling: mode,
      ...(result.runs.some((run) => run.timescale !== scale) && {
        time_basis: {
          unit: "tick",
          timescales: result.runs.map((run) => run.timescale),
        },
        timing_note:
          "The recordings have different timescales. diff_waveforms compares raw ticks in the first run's units. Use wave_diff to align physical time.",
      }),
      after_units: wireTick(afterTicks),
      first_divergence: first
        ? { time: first.time, time_units: first.time_units }
        : null,
      ...(first
        ? {
            diverging_signals: rows,
            ...(diverging > rows.length
              ? { diverging_truncated: diverging - rows.length }
              : {}),
          }
        : {
            note:
              "waveforms are identical over the compared signals" +
              (partial
                ? " (coverage truncated — narrow scope or time window before concluding clean)"
                : ""),
          }),
      ...(partial
        ? {
            hint: "some signals exceeded the comparison budget or could not be compared; re-run with a narrower scope, an explicit signal list, or a later `after` time",
          }
        : {}),
      _query: {
        mode,
        runs: paths.length,
        ...(scope ? { scope } : {}),
        ...(clock ? { clock } : {}),
        ...(after ? { after } : {}),
      },
      _fp: {
        runs: versions.map((wave, index) => ({ index, wave })),
        query: questionDigest("diff_waveforms", {
          runs: versions,
          scope,
          signals,
          clock,
          after_units: afterTicks,
        }),
      },
    };
  } catch (error) {
    operation.throwIfAborted();
    const message = error instanceof Error ? error.message : String(error);
    const missingClock = (error as Error & { missingRuns?: number[] })
      ?.missingRuns;
    if (missingClock)
      return invalid("clock", message, {
        missing_in: missingClock.map((index) => paths[index]),
      });
    if (message.startsWith("Invalid diff after: "))
      return invalid("after", message.slice(20));
    return { status: "error", error: message };
  }
}
