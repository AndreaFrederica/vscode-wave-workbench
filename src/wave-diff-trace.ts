// SPDX-License-Identifier: MPL-2.0

import { dirname, resolve } from "node:path";
import { resolveCallbackSource } from "./rtl-project-binding";
import { contentionSchematic } from "./rtl-schematic";
import type { WaveAnalysis } from "./wave-extension-types";
import type { AnalysisView } from "./wave-analysis-types";
import { traceableLiveSnapshot } from "./wave-live-tools";
import { femtosecondsPerTick } from "./wave-time";
import type { WaveToolHandler } from "./wave-tools";
import type { runWaveDiff } from "./wave-run-diff";
import { presentTraceResult } from "./wave-trace-presentation";
import type { XCausePage } from "./wave-x-causes";
import { summarizeDrivers, type DriverTrace } from "./wave-active-drivers";
import { isVhdlTrace, type VhdlTraceReply } from "./wave-vhdl-evidence";

async function findContention(
  query: WaveToolHandler, args: Record<string, unknown>, ordinal: number, operation: AbortSignal,
) {
  const { signal, tick, waveform, liveSessionId } = args;
  let continuationCursor: string | undefined;
  let gaps: string[] = [];
  do {
    operation.throwIfAborted();
    const request = continuationCursor ? { waveform, liveSessionId, continuationCursor } : args;
    const page = await query("wave_trace_x_causes", {
      ...request, maxCauses: 32,
    }, operation) as XCausePage;
    gaps = page.gaps;
    const row = [...page.causes, ...(page.driverChanges ?? [])].find(cause =>
      cause.signal === signal && cause.tick === tick && cause.callbackOrdinal === ordinal && cause.continuousDrivers?.length);
    if (row?.continuousDrivers)
      return { occurrence: { ...row, continuousDrivers: row.continuousDrivers }, gaps };
    continuationCursor = page.continuationCursor;
  } while (continuationCursor);
  const detail = gaps.slice(0, 3).join(" ") || "Use the signal bit and tick from the X cause or driver change.";
  throw Error(`No contention callback #${ordinal} for ${signal} at tick ${tick}. ${detail}`);
}

export async function presentWaveTrace(
  view: Parameters<typeof presentTraceResult>[1] & Pick<AnalysisView, "uri" | "kdb" | "document" | "disposed">,
  waveform: string,
  args: Record<string, unknown>,
  query: WaveToolHandler,
  operation: AbortSignal,
  project: ReturnType<WaveAnalysis["presentationContext"]>,
) {
  const { apply, show, markerName, maxNodes, maxViewSignals, contentionCallback, ...traceArgs } = args;
  const { backend, meta } = view;
  const live = args.liveSessionId === undefined ? undefined : project.getLive();
  const recordedSlots = args.observationSource === "recording";
  if (live && args.observationSource !== undefined)
    throw Error("Choose observationSource for an offline trace schematic.");
  if (args.liveSessionId !== undefined && (!live || live.id !== args.liveSessionId))
    throw Error("The live simulation session changed. Start a new trace.");
  const snapshot = live && traceableLiveSnapshot(live);
  if (live && !snapshot) throw Error("Pause at the end of a simulation time slot to trace the signal.");
  const verifySource = () => {
    if (view.disposed || view.backend !== backend || view.meta !== meta)
      throw Error("The waveform changed during trace presentation.");
    if (live && (live !== project.getLive() || traceableLiveSnapshot(live) !== snapshot))
      throw Error("The live simulation snapshot changed. Start a new trace.");
  };
  const options = {
    waveform,
    signal: String(args.signal),
    tick: String(args.tick),
    verifySource,
    apply: apply === true,
    markerName: String(markerName ?? "RTL Trace"),
    maxNodes: maxNodes as number | undefined,
    maxSignals: maxViewSignals as number | undefined,
  };
  if (contentionCallback !== undefined) {
    if (typeof contentionCallback !== "number" || !Number.isSafeInteger(contentionCallback) || contentionCallback < 0)
      throw Error("Specify a non-negative integer contention callback ordinal.");
    if (args.liveSessionId === undefined && !args.executionLog)
      throw Error("Provide an execution recording or live session for the contention callback.");
    const { occurrence, gaps } = await findContention(query, { ...traceArgs, waveform }, contentionCallback, operation);
    verifySource();
    const directory = project.workingDirectory ?? (typeof args.executionLog === "string"
      ? dirname(resolve(project.workspace, args.executionLog)) : dirname(waveform));
    const mappings = project.host.workspace.getConfiguration("waveWorkbench", view.uri)
      .get<Record<string, string>>("sourcePathMappings");
    const diagram = contentionSchematic(occurrence, file =>
      resolveCallbackSource(file, directory, view.kdb?.path, view.document?.rtlBinding, mappings));
    diagram.graph.partial = gaps.length > 0;
    const presentation = await presentTraceResult(undefined, view, {
      ...options, contention: { diagram, callbackOrdinal: contentionCallback, gaps },
    }, operation);
    verifySource();
    return {
      ...presentation, contention: occurrence,
      ...(recordedSlots && { observationSource: "recording" as const }),
      complete: !presentation.diagnostics.length && !presentation.signals.omitted.length,
    };
  }
  let trace: DriverTrace | VhdlTraceReply | undefined;
  let traceError: string | undefined;
  const historyStart = args.historyStart ?? (recordedSlots ? "0" : "auto");
  try {
    const result = (await query(
      live ? "wave_live_trace" : "wave_trace_context",
      {
        ...traceArgs,
        historyStart,
        waveform,
        output: "trace",
      },
      operation,
    )) as DriverTrace | VhdlTraceReply;
    if (isVhdlTrace(result) || (result.signals && result.assignments)) trace = result;
    else traceError = "This trace provider has no signal-level VIDE graph.";
  } catch (error) {
    operation.throwIfAborted();
    if (live || recordedSlots) throw error;
    traceError = error instanceof Error ? error.message : String(error);
  }
  verifySource();
  const presentation = await presentTraceResult(trace, view, options, operation);
  verifySource();
  if (traceError) presentation.diagnostics.push(traceError);
  const drivers = trace && !isVhdlTrace(trace) ? summarizeDrivers(trace) : undefined;
  return {
    ...presentation,
    ...(live && { liveSessionId: live.id }),
    ...(recordedSlots && { observationSource: "recording" as const }),
    drivers,
    complete: Boolean(
      drivers?.complete &&
        !presentation.diagnostics.length &&
        !presentation.signals.omitted.length,
    ),
  };
}

type Comparison = Awaited<ReturnType<typeof runWaveDiff>>;
type TraceView = Awaited<ReturnType<typeof presentWaveTrace>>;

export async function traceFirstDifference(
  args: Record<string, unknown>,
  request: WaveToolHandler,
  operation: AbortSignal,
) {
  const { projects, apply, show, maxNodes, maxViewSignals, ...diffArgs } = args;
  const paths = args.paths as string[];
  const settings = projects as Record<string, unknown>[] | undefined;
  if (settings && settings.length !== paths.length)
    throw Error(
      "Provide one trace project per waveform path, using {} for defaults.",
    );
  const comparison = (await request(
    "wave_diff",
    diffArgs,
    operation,
  )) as Comparison;
  const first = comparison.firstDifference;
  if (!first) return { comparison, traces: [], complete: comparison.complete };
  // Group order follows run order. Trace the reference and first run that disagrees.
  const indices = [0, first.groups[1].runs[0]];
  const traces = [];
  for (const index of indices) {
    operation.throwIfAborted();
    const run = comparison.runs[index];
    const scale = femtosecondsPerTick(run.timescale);
    const time = BigInt(first.timeFs);
    const tick = String(time / scale);
    const value = first.groups.find((group) =>
      group.runs.includes(index),
    )!.value;
    const sample = {
      index,
      waveform: run.path,
      tick,
      value,
      offsetFs: String(time % scale),
    };
    try {
      const { design, ...source } = settings?.[index] ?? {};
      const opened = (await request(
        "wave_open",
        { path: paths[index] },
        operation,
      )) as { waveform: string; scale: string };
      if (opened.waveform !== run.path || opened.scale !== run.timescale)
        throw Error("The waveform or its time scale changed after comparison.");
      if (design)
        await request(
          "wave_design_attach",
          { waveform: run.path, path: design },
          operation,
        );
      operation.throwIfAborted();
      const view = (await request(
        "wave_present_trace",
        {
          ...source,
          waveform: run.path,
          signal: first.path,
          tick,
          apply,
          show,
          maxNodes,
          maxViewSignals,
          markerName: "First divergence",
        },
        operation,
      )) as TraceView;
      traces.push({ ...sample, view });
    } catch (error) {
      operation.throwIfAborted();
      traces.push({
        ...sample,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return {
    comparison,
    traces,
    complete: comparison.complete && traces.every((row) => row.view?.complete),
  };
}
