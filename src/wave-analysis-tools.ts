// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type {
  AnalysisView,
  GetLiveTrace,
  TraceHost,
} from "./wave-analysis-types";
import type {
  AnalysisProjects,
  TraceRequestProject,
} from "./wave-analysis-projects";
import type { AnalysisBindings } from "./wave-analysis-bindings";
import type { AnalysisContext, LiveContext } from "./wave-analysis-context";
import type { AnalysisDesign } from "./wave-analysis-design";
import { createTraceGraphs, createTraceStorage } from "./wave-analysis-graphs";
import { exportResumedTrace, exportSignalReport } from "./wave-signal-export";
import { createTraceTool } from "./wave-analysis-trace-tool";
import { traceSignalReport, type PresentSignalTrace } from "./wave-signal-report";
import type { createTraceJobs, TraceJobProgress } from "./wave-trace-jobs";
import type { createStaticTools } from "./wave-static-tools";
import { summarizeDriverContributors, summarizeDrivers, traceDriverTarget } from "./wave-active-drivers";
import { firstUnknown, packedUnknownOnsets, unknownOnsets, unknownPessimism, unknownTraceCandidates, type UnknownOnsetPosition } from "./wave-trace-unknown";
import { declaredSignalName, traceContinuationTimeout, traceSignalName, traceSignalPath, traceSignalScope, type staticTraceCoverage, type VideTrace } from "./rtl-trace";
import { tracePackedSelection } from "./rtl-trace-observations";
import { findSignal } from "./signal-lookup";
import { findPackedFragments, type PackedWaveFragment } from "./wave-compare";
import { findPackedRecordingConflicts, type PackedRecordingConflict } from "./wave-packed-conflicts";
import { coordinateEndpoint, packedBitCoverage, packedCoordinatesAtOffset, packedCoordinateSelectionWidth } from "./wave-compare-project";
import { traceDesignScope } from "./wave-analysis-static";
import type { Signal } from "./shared/protocol";
import type { ObservedContext } from "./wave-analysis-observations";
import { contentionByTimeRange, reportXCauses, type createXCausePages, type XEvidence } from "./wave-x-causes";
import { readExecutionEvidence } from "./rtl-execution";
import { resolve } from "node:path";
import { clockObservationSignal, destinationClockEdges, observeClockCrossings } from "./wave-clock-observation";
import type { applyClockSdc } from "./wave-clock-sdc";
import { traceDownstream } from "./wave-downstream";
import { femtosecondsPerTick, timeFs } from "./wave-time";

type UnknownTrace = VideTrace & Pick<ObservedContext, "context" | "execution">;

type UnknownCause = {
  signal: string;
  instance?: string;
  waveformCoordinate?: string;
  waveformSelection?: string;
  tick: string;
  value: string;
  changeOrder?: number;
  symptoms: string[];
};

type UnknownOnset = Omit<NonNullable<Awaited<ReturnType<typeof firstUnknown>>>, "enteredBits">;
type UnknownTraceEvidence = {
  coverage?: NonNullable<NonNullable<UnknownTrace["context"]>["temporalTrace"]>["coverage"];
  error?: string;
  pessimism?: NonNullable<ReturnType<typeof unknownPessimism>>;
};
type UnknownBitTrace = UnknownTraceEvidence & {
  signal: string;
  changeOrder?: number;
  sources?: Awaited<ReturnType<typeof reportXCauses>>;
};
type UnknownSummaryOnset = UnknownTraceEvidence & { observed: UnknownOnset; bitTraces?: UnknownBitTrace[] };
type ReportedUnknownCause = UnknownCause & { kinds: string[] };
export type UnknownContinuation = UnknownOnsetPosition & { signal: string };

function driverSelector(args: Record<string, unknown>) {
  if (typeof args.driverId === "string" && args.assignment === undefined) return args.driverId;
  if (typeof args.assignment === "number" && args.driverId === undefined) return args.assignment;
  throw Error("Specify either a driver ID or an assignment index.");
}

export type UnknownTraceSummary = {
  symptoms: (UnknownTraceEvidence & {
    signal: string;
    firstUnknown?: UnknownOnset | null;
    aggregate?: "fragments";
    packedCoverage?: { totalBits: number; coveredBits: number; missingOffsets: [number, number][] };
    packedConflicts?: PackedRecordingConflict[];
    onsets?: UnknownSummaryOnset[];
    truncated?: boolean;
  })[];
  possibleCauses: ReportedUnknownCause[];
  nextOnsets?: UnknownContinuation[];
  causeGroups?: {
    instance?: string;
    signal: string;
    kinds: string[];
    occurrences: ReportedUnknownCause[];
  }[];
  complete: boolean;
};

function recurringUnknownSummary(
  symptoms: UnknownTraceSummary["symptoms"],
  possibleCauses: ReportedUnknownCause[],
  nextOnsets: UnknownContinuation[],
): UnknownTraceSummary {
  const groups = new Map<string, NonNullable<UnknownTraceSummary["causeGroups"]>[number]>();
  for (const cause of possibleCauses) {
    const { instance, signal } = cause;
    const kinds = [...cause.kinds].sort();
    const key = JSON.stringify([instance, signal, cause.waveformSelection ?? cause.waveformCoordinate, kinds]);
    const group = groups.get(key) ?? { instance, signal, kinds, occurrences: [] };
    group.occurrences.push(cause);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.occurrences.sort((a, b) => a.tick === b.tick
      ? (a.changeOrder ?? 0) - (b.changeOrder ?? 0)
      : BigInt(a.tick) < BigInt(b.tick) ? -1 : 1);
  }
  return {
    symptoms, possibleCauses, nextOnsets, causeGroups: [...groups.values()],
    complete: symptoms.every(item => !item.error && !item.truncated && !item.packedCoverage?.missingOffsets.length &&
      !item.packedConflicts?.length &&
      item.onsets?.every(onset => !onset.error && onset.coverage?.status === "resolvedWithinWindow" &&
        !(item.aggregate && !onset.observed.ordered) &&
        !onset.bitTraces?.some(bit => bit.sources?.gaps.length))),
  };
}

function unknownCauseKey(cause: UnknownCause) {
  return JSON.stringify([cause.instance, cause.signal, cause.waveformSelection ?? cause.waveformCoordinate,
    cause.tick, cause.value, cause.changeOrder]);
}

export function appendUnknownTraceSummary(previous: UnknownTraceSummary, page: UnknownTraceSummary) {
  const updates = new Map(page.symptoms.map(symptom => [symptom.signal, symptom]));
  const symptoms = previous.symptoms.map(symptom => {
    const next = updates.get(symptom.signal);
    if (!next) return symptom;
    const conflicts = [...(symptom.packedConflicts ?? []), ...(next.packedConflicts ?? [])];
    const firstConflicts = new Map<string, PackedRecordingConflict>();
    for (const conflict of conflicts) {
      const key = JSON.stringify([conflict.primary, conflict.alternative, conflict.offset]);
      if (!firstConflicts.has(key)) firstConflicts.set(key, conflict);
    }
    return {
      ...symptom,
      error: symptom.error ?? next.error,
      truncated: next.truncated,
      onsets: [...(symptom.onsets ?? []), ...(next.onsets ?? [])],
      ...(conflicts.length && { packedConflicts: [...firstConflicts.values()] }),
    };
  });
  const causes = new Map<string, ReportedUnknownCause>();
  for (const cause of [...previous.possibleCauses, ...page.possibleCauses]) {
    const key = unknownCauseKey(cause);
    const prior = causes.get(key);
    causes.set(key, prior ? {
      ...prior,
      symptoms: [...new Set([...prior.symptoms, ...cause.symptoms])],
      kinds: [...new Set([...prior.kinds, ...cause.kinds])],
    } : cause);
  }
  return recurringUnknownSummary(symptoms,
    [...causes.values()].sort((a, b) => b.symptoms.length - a.symptoms.length),
    page.nextOnsets ?? []);
}

export type UnknownFanin = {
  signals: string[];
  unmapped: string[];
  possible: string[];
  complete: boolean;
  marks?: { signal: string; role: "root" | "active" | "possible" | "other"; tick?: string }[];
};

function unknownFanin(
  trace: Pick<VideTrace, "root" | "signals" | "assignments"> & {
    context?: ObservedContext["context"];
    staticCoverage: ReturnType<typeof staticTraceCoverage>;
  },
  active: boolean,
  direct: boolean,
): UnknownFanin {
  const { root, context } = trace;
  const declarations = new Map(trace.signals.map(signal => [signal.id, signal]));
  const observations = new Map(context?.observations.map(observation => [observation.signal, observation]));
  const bindings = (id: number) => observations.get(id)?.waveformSignal;
  const mapped = new Set<string>();
  const unmapped = new Set<string>();
  const possible = new Set<string>();
  const directInputs = new Map<string, { role: "active" | "possible"; tick?: string }>();
  const directMarks = new Map<string, { role: "root" | "other"; tick?: string }>();
  let anchorFound = false;
  const observedTick = (id: number, path: string) => {
    const observation = observations.get(id);
    if (observation?.waveformSignal !== path || observation.historyTruncated) return;
    return observation.history?.at(-1)?.tick ?? observation.initial?.tick;
  };
  const add = (id: number, path = bindings(id), uncertain = false) => {
    if (id === root && !direct) return;
    if (!path) {
      const signal = declarations.get(id);
      if (signal && !signal.parameterValue && !signal.instanceParameter && !signal.enumValue &&
          !signal.enumValueUnavailable && !signal.packageParameterValue && !signal.packageParameterValueUnavailable)
        unmapped.add(traceSignalPath(signal));
      return;
    }
    mapped.add(path);
    if (direct && !directMarks.has(path))
      directMarks.set(path, { role: id === root ? "root" : "other", tick: observedTick(id, path) });
    if (uncertain) possible.add(path);
  };
  const graph = context?.temporalTrace;
  if (graph && (active || direct)) {
    const incoming = new Map<number, typeof graph.edges>();
    for (const edge of graph.edges) {
      const edges = incoming.get(edge.target) ?? [];
      edges.push(edge);
      incoming.set(edge.target, edges);
    }
    const anchor = graph.nodes.findIndex(node => node.signal === root &&
      (!context.selectedTransition || (node.tick === context.selectedTransition.tick &&
        (node.orderAtTick ?? 1) === context.selectedTransition.orderAtTick)));
    anchorFound = anchor >= 0;
    if (direct && anchorFound) {
      const point = graph.nodes[anchor];
      const path = context.waveformBindings?.[root + ":" + (point.bit ?? "")] ?? bindings(root);
      if (path) directMarks.set(path, { role: "root", tick: point.tick });
      if (active) add(root, path);
    }
    const pending = new Set(anchor < 0 ? [] : [anchor]);
    for (const target of pending) {
      for (const edge of incoming.get(target) ?? []) {
        const point = graph.nodes[edge.source];
        const path = context.waveformBindings?.[point.signal + ":" + (point.bit ?? "")];
        const uncertain = edge.confidence === "possible";
        if (active) add(point.signal, path, uncertain);
        const boundPath = path ?? bindings(point.signal);
        if (direct && boundPath && directInputs.get(boundPath)?.role !== "active") {
          const tick = point.sampleOnly ? observedTick(point.signal, boundPath) : point.tick;
          directInputs.set(boundPath, { role: uncertain ? "possible" : "active", tick });
        }
        if (!direct) pending.add(edge.source);
      }
    }
    for (const gap of graph.gaps) {
      if (active && gap.use && pending.has(gap.use.target) && gap.reason === "unmapped")
        add(gap.signal);
    }
  }
  if (!active) {
    if (direct) add(root);
    const incoming = new Map<number, number[]>();
    for (const assignment of trace.assignments) {
      for (const target of assignment.targets) {
        const sources = incoming.get(target) ?? [];
        for (const input of assignment.inputs) sources.push(input.signal);
        incoming.set(target, sources);
      }
    }
    const pending = new Set([root]);
    for (const target of pending) {
      for (const source of incoming.get(target) ?? []) {
        add(source);
        if (!direct) pending.add(source);
      }
    }
  }
  return {
    signals: [...mapped],
    unmapped: [...unmapped],
    possible: [...possible],
    ...(direct && { marks: [...mapped].map(signal => ({
      signal,
      ...(directMarks.get(signal)?.role === "root" ? directMarks.get(signal)!
        : directInputs.get(signal) ?? directMarks.get(signal)!),
    })) }),
    complete: !unmapped.size && !possible.size && (active
      ? anchorFound && graph?.coverage.status === "resolvedWithinWindow"
      : trace.staticCoverage.status === "resolvedWithinScope"),
  };
}

export function createAnalysisTools<V extends AnalysisView>(
  host: TraceHost,
  getLive: GetLiveTrace,
  projects: AnalysisProjects<V>,
  bindings: AnalysisBindings<V>,
  evidence: AnalysisContext<V>,
  design: AnalysisDesign<V>,
  workspace: string,
  findView: (waveform?: unknown) => V | undefined,
  xCausePages: ReturnType<typeof createXCausePages>,
  staticRtl: ReturnType<typeof createStaticTools>,
  jobs: ReturnType<typeof createTraceJobs>,
  ensureDesign: (viewer: V) => Promise<unknown> = async () => {},
  presentSignalTrace?: PresentSignalTrace<V>,
) {
  const sessionGraphs = createTraceGraphs(undefined, workspace);
  const queryTraceTool = createTraceTool(
    host,
    getLive,
    projects,
    bindings,
    evidence,
    workspace,
  );
  async function request(
    name: string,
    args: Record<string, unknown>,
    operation: AbortSignal,
    requestProject: TraceRequestProject,
    graphs = sessionGraphs,
    progress?: TraceJobProgress,
  ): Promise<unknown> {
    if (name.startsWith("wave_static_"))
      return staticRtl.request(name, args, operation, workspace);
    const viewer = findView(args.waveform);
    const pagedGraph =
      args.output === "paged" ||
      (args.output === undefined && args.followAllContinuations === true);
    if (
      pagedGraph &&
      (args.pageSize !== undefined || args.pageCursor !== undefined)
    )
      throw Error(
        "Paged graph output uses wave_trace_graph_page for page bounds.",
      );
    if (name === "wave_trace_graph_page" || name === "wave_trace_graph_path")
      return graphs.readGraph(name, args, operation);
    if (name === "wave_trace_resume") {
      if (args.reportDirectory !== undefined)
        return exportResumedTrace(workspace, args, graphs, operation, requestProject);
      return graphs.resume(args, operation, requestProject, pagedGraph);
    }
    if (name === "wave_trace_signal") {
      if (args.sessionId === undefined) await viewer?.ready;
      if (progress) graphs.releaseIndexes();
      const storage = createTraceStorage({ linkSignals: true });
      const batch = createTraceGraphs(storage, workspace);
      const budget = progress?.continuationBudgetMs ?? Number(args.continuationBudgetMs ?? traceContinuationTimeout);
      if (!progress && budget > traceContinuationTimeout)
        throw Error("Use background tracing for a continuation budget over 100000 ms.");
      const end = performance.now() + budget;
      const deadline = AbortSignal.timeout(budget);
      const show = (args.show === true || args.preview === true) && presentSignalTrace;
      const queryPart = async (tool: string, params: Record<string, unknown>, output: typeof batch) => {
        // Allocate the remaining time after indexing. Timing gets two shares,
        // drivers and loads one each. A finished walk leaves its time to the next.
        const timing = tool === "wave_live_trace" || tool === "wave_trace_context";
        const later = Number(timing) + Number(tool !== "wave_trace_loads" && args.includeLoads !== false);
        const shares = timing ? 2 : 1;
        const walkDeadline = () => {
          if (!later || deadline.aborted || args.maxStaticContinuations === 0) return deadline;
          const ms = Math.floor((end - performance.now()) * shares / (shares + later));
          return ms > 0 ? AbortSignal.any([deadline, AbortSignal.timeout(ms)]) : AbortSignal.abort();
        };
        requestProject.signalReportDeadline = walkDeadline;
        const direction = timing ? "timing" : tool === "wave_trace_loads" ? "downstream" : "upstream";
        requestProject.signalWalk = progress?.begin(direction);
        const part = args.sessionId !== undefined
          ? await staticRtl.traceGraph(params, direction === "downstream" ? "loads" : "drivers",
              output, operation, walkDeadline, requestProject)
          : await request(tool, params, operation, requestProject, output);
        progress?.finish(direction, part);
        if (progress && args.reportDirectory !== undefined) {
          const snapshot = (part as { graphSnapshot?: { graphCursor: string } }).graphSnapshot;
          if (snapshot) await output.prepareExport(snapshot.graphCursor, operation);
        }
        return part;
      };
      const collect = async (directory?: string) => {
        const options = show || directory ? { ...args, detail: "full" } : args;
        const output = directory ? createTraceGraphs(storage, directory) : batch;
        const report = await traceSignalReport(
          options, viewer, output, operation, directory ?? workspace,
          (name, params) => queryPart(name, params, output),
          args.liveSessionId !== undefined || args.mode === "live" ? getLive() : undefined,
        );
        await requestProject.assertSignalContext?.();
        operation.throwIfAborted();
        if (directory) progress?.exporting();
        return report;
      };
      const { result: report, reportFiles } = args.reportDirectory === undefined
        ? { result: await collect(), reportFiles: undefined }
        : await exportSignalReport(workspace, args.reportDirectory, collect, batch,
          operation, () => requestProject.assertSignalContext?.(), () => requestProject.fullXReport?.());
      graphs.publish(storage);
      if (show) {
        const cursor = (report.timing ?? report.upstream).graphSnapshot?.graphCursor;
        const preview = cursor && !report.localPreview ? graphs.combined(cursor) : undefined;
        const recording = typeof args.executionLog === "string" ? resolve(workspace, args.executionLog) : undefined;
        await presentSignalTrace(args.sessionId === undefined ? viewer : undefined, report,
          requestProject.signalPreview, preview, recording, args.preview === true,
          reportFiles?.index, {
            signal: report.signal,
            tick: report.timing?.tick,
            timing: report.timing?.graphSnapshot?.graphCursor,
            upstream: report.upstream.graphSnapshot?.graphCursor,
            downstream: report.downstream?.graphSnapshot?.graphCursor,
            openGapCounts: {
              timing: report.timing?.graphSnapshot?.openGapCounts,
              upstream: report.upstream.graphSnapshot?.openGapCounts,
              downstream: report.downstream?.graphSnapshot?.openGapCounts,
            },
            graphs,
          });
      }
      return reportFiles ? { ...report, reportFiles } : report;
    }
    if (name === "wave_execution_trace")
      return design.readExecutionTrace(workspace, viewer, args, operation);
    if (name === "wave_trace_downstream") {
      const maxDepth = Number(args.maxDepth ?? 1);
      const limit = Number(args.limit ?? 500);
      const traceLimits = {
        maxDepth: maxDepth + 1,
        maxSignals: args.maxSignals ?? Math.min(4096, Math.max(1024, limit + 1)),
        maxAssignments: args.maxAssignments,
      };
      if (args.sessionId !== undefined) {
        if (args.tick !== undefined || args.end !== undefined)
          throw Error("A static RTL session has no waveform time.");
        const { signal, ...selection } = args;
        const reply = await staticRtl.request("wave_static_trace", {
          ...selection,
          ...(selection.file === undefined && signal !== undefined
            ? { path: signal } : { signal }),
          ...traceLimits, direction: "loads",
        }, operation, workspace);
        if (!("trace" in reply)) throw Error("The static RTL session returned no trace.");
        return traceDownstream(
          { ...reply.trace, staticCoverage: reply.coverage },
          { maxDepth, limit, path: traceSignalPath, operation },
        );
      }
      if (!viewer?.meta) throw Error("Open a waveform or specify a static RTL session.");
      if (typeof args.signal !== "string") throw Error("Specify the full signal path.");
      const signal = args.signal;
      if (args.end !== undefined && args.tick === undefined)
        throw Error("Specify a starting tick when limiting the timing search.");
      let timing: Parameters<typeof traceDownstream>[1]["timing"];
      if (args.tick !== undefined) {
        if (viewer.meta.axis && viewer.meta.axis !== "time")
          throw Error("Downstream changes require a time-domain waveform.");
        const wave = viewer.meta;
        const parse = (value: unknown) => {
          const text = String(value);
          if (/^\d+$/.test(text)) return BigInt(text);
          const fs = BigInt(timeFs(text));
          const scale = femtosecondsPerTick(wave.scale);
          if (fs % scale) throw Error("Time must align with the waveform tick.");
          return fs / scale;
        };
        const tick = parse(args.tick);
        const end = args.end === undefined ? BigInt(wave.end) : parse(args.end);
        if (tick < BigInt(wave.start) || end < tick || end > BigInt(wave.end))
          throw Error("The timing window must be within the recorded waveform interval.");
        timing = { source: { backend: viewer.backend, meta: wave }, tick, end, maxEvents: Number(args.maxEvents ?? 100000) };
      }
      const trace = await request("wave_trace_loads",
        { ...args, ...traceLimits, output: "trace", allowUndumped: true },
        operation, requestProject) as VideTrace;
      if (!trace.signals || !trace.assignments)
        throw Error("A signal-level VIDE trace is required for downstream reachability.");
      return traceDownstream(trace, {
        maxDepth, limit, operation, timing,
        path: row => row.id === trace.root
          ? signal
          : [projects.dumpScope(viewer, traceSignalScope(row)), traceSignalName(row)].filter(Boolean).join("."),
      });
    }
    if ((name === "wave_driver_contributors" || name === "wave_trace_active_drivers") &&
      args.sessionId !== undefined) {
      if (args.tick !== undefined || args.changeOrder !== undefined || args.executionLog !== undefined ||
          args.observationSource !== undefined)
        throw Error("A static RTL session has no waveform time or execution recording.");
      const selector = name === "wave_driver_contributors" ? driverSelector(args) : undefined;
      const selection = args.file === undefined && args.path === undefined
        ? {
            path: args.signal ?? (typeof selector === "string" ? traceDriverTarget(selector) : undefined),
            signal: undefined,
          }
        : {};
      const reply = await staticRtl.request("wave_static_trace", { ...args, ...selection, direction: "drivers" }, operation, workspace);
      if (!("trace" in reply)) throw Error("The static RTL session returned no trace.");
      const trace = { ...reply.trace, staticCoverage: reply.coverage };
      return selector === undefined
        ? summarizeDrivers(trace, undefined, { maxDrivers: args.maxDrivers as number | undefined })
        : summarizeDriverContributors(trace, selector);
    }
    if (!viewer) throw Error("Open a waveform first");
    if (name === "wave_trace_active_drivers" || name === "wave_driver_contributors") {
      const { maxDrivers, ...query } = args;
      const selector = name === "wave_driver_contributors" ? driverSelector(args) : undefined;
      let signal = args.signal;
      if (signal === undefined && typeof selector === "string") {
        const target = traceDriverTarget(selector);
        const split = target.lastIndexOf(".");
        signal = split === -1 ? target : projects.dumpScope(viewer, target.slice(0, split)) + target.slice(split);
      }
      if (typeof signal !== "string") throw Error("Specify the full waveform signal path.");
      if (args.observationSource !== undefined && args.tick === undefined)
        throw Error("Specify a tick when choosing the driver observation source.");
      if (args.changeOrder !== undefined && args.tick === undefined)
        throw Error("Specify a tick when selecting a change order.");
      const trace = await request(
        args.tick === undefined ? "wave_trace_drivers" : "wave_trace_context",
        { historyStart: args.observationSource === "recording" ? "0" : "auto", ...query, signal, output: "trace" },
        operation, requestProject,
      ) as UnknownTrace;
      if (!trace.signals || !trace.assignments)
        throw Error("A signal-level VIDE trace is required for driver analysis.");
      return selector !== undefined
        ? summarizeDriverContributors(trace, selector)
        : summarizeDrivers(trace, undefined, { maxDrivers: maxDrivers as number | undefined });
    }
    if (name === "wave_trace_contention_range" && args.liveSessionId === undefined &&
        args.observationSource !== "recording") {
      const { from, to, resumeFrom, maxOnsets, ...traceArgs } = args;
      return contentionByTimeRange(viewer, args, async (signal, position) =>
        await request("wave_trace_context", {
          ...traceArgs, signal, ...position, output: "trace",
          ...(typeof traceArgs.executionLog === "string" && traceArgs.historyStart === undefined &&
            { historyStart: String(viewer.meta.start) }),
        }, operation, requestProject) as VideTrace & { context?: ObservedContext["context"] }, operation,
        typeof traceArgs.executionLog === "string" ? (position, start, end) => {
          const split = position.lastIndexOf(".");
          return readExecutionEvidence(resolve(workspace, traceArgs.executionLog as string),
            viewer.uri.fsPath, viewer.meta.scale, position.slice(0, split), position.slice(split + 1),
            start, end, 4096, operation);
        } : undefined);
    }
    if (name === "wave_trace_x_causes") {
      const { maxCauses, continuationCursor, presentation, sampling, ...traceArgs } = args;
      // A point sample has no incoming transitions when X began before the
      // cursor. Anchor waveform history at the last change, as in a signal report.
      const start = typeof traceArgs.executionLog === "string" ? String(viewer.meta.start) : "auto";
      const live = args.liveSessionId === undefined ? undefined : getLive();
      const recordedSlots = args.observationSource === "recording";
      if (live && args.observationSource !== undefined)
        throw Error("Choose observationSource for offline X analysis.");
      if (args.liveSessionId !== undefined && (!live || live.id !== args.liveSessionId))
        throw Error("The live simulation session changed. Start a new X trace.");
      return xCausePages(viewer, args, async (tick) => await request(
        "wave_trace_context",
        { ...traceArgs, ...(tick !== undefined && { tick }), output: "trace",
          historyStart: tick === undefined ? traceArgs.historyStart ?? start : start },
        operation,
        requestProject,
      ) as VideTrace & {
        context?: ObservedContext["context"];
      }, operation, (live || recordedSlots) ? {
        id: live?.id,
        query: async () => {
          const reply = await request(live ? "wave_live_trace" : "wave_trace_context",
            { ...traceArgs, presentation, sampling, output: "trace" },
            operation, requestProject) as { xEvidence?: XEvidence; context?: LiveContext["context"] };
          const heldSample = reply.context?.heldSample;
          if (!heldSample) return reply.xEvidence;
          return { ...(reply.xEvidence ?? { causes: [], gaps: ["No X is observed at the selected point."] }), heldSample };
        },
      } : undefined);
    }
    if (name === "wave_trace_x_fanin") {
      const { mode, faninDepth, ...traceArgs } = args;
      if (mode !== "all" && mode !== "active")
        throw Error("Choose all or active X fan-in.");
      if (faninDepth !== undefined && faninDepth !== "direct" && faninDepth !== "transitive")
        throw Error("Choose direct or transitive X fan-in.");
      const live = traceArgs.liveSessionId !== undefined;
      const trace = await request(live ? "wave_live_trace" : "wave_trace_context", {
        ...traceArgs, output: "trace",
        ...(!live && traceArgs.historyStart === undefined &&
          { historyStart: typeof traceArgs.executionLog === "string" ? String(viewer.meta.start) : "auto" }),
      }, operation, requestProject) as Parameters<typeof unknownFanin>[0];
      return unknownFanin(trace, mode === "active", faninDepth === "direct");
    }
    if (name === "wave_trace_x_summary") {
      const { signals, maxOnsetsPerSignal, resumeFrom, onsetMode = "signal", ...traceArgs } = args;
      if (onsetMode !== "signal" && onsetMode !== "bits") throw Error("Choose signal or bit X onsets.");
      if (
        !Array.isArray(signals) ||
        !signals.length ||
        signals.length > 32 ||
        signals.some((signal) => typeof signal !== "string" || !signal.trim())
      )
        throw Error("Specify 1–32 dumped digital signal paths.");
      if (maxOnsetsPerSignal !== undefined &&
          (typeof maxOnsetsPerSignal !== "number" || !Number.isInteger(maxOnsetsPerSignal) ||
           maxOnsetsPerSignal < 1 || maxOnsetsPerSignal > 32))
        throw Error("Specify 1–32 X onsets per signal.");
      const limit = maxOnsetsPerSignal ?? 1;
      const positions = new Map<string, UnknownContinuation>();
      if (resumeFrom !== undefined) {
        if (maxOnsetsPerSignal === undefined || !Array.isArray(resumeFrom) ||
            !resumeFrom.length || resumeFrom.length > 32)
          throw Error("Provide 1–32 continuation positions and a per-signal onset limit.");
        for (const position of resumeFrom) {
          if (!position || typeof position.signal !== "string" || !signals.includes(position.signal) ||
              positions.has(position.signal) || typeof position.tick !== "string" ||
              (position.changeOrder !== undefined &&
                (!Number.isSafeInteger(position.changeOrder) || position.changeOrder < 1)))
            throw Error("Invalid X continuation position.");
          positions.set(position.signal, position);
        }
      }
      const symptoms: UnknownTraceSummary["symptoms"] = [];
      const nextOnsets: UnknownContinuation[] = [];
      const causes = new Map<string, UnknownCause & { kinds: Set<string> }>();
      for (const signal of new Set<string>(signals)) {
        if (resumeFrom !== undefined && !positions.has(signal)) continue;
        operation.throwIfAborted();
        try {
          const packed = onsetMode === "bits" ? await xOnsetSelection(viewer, signal, operation) : undefined;
          const from = traceArgs.from as string | undefined;
          const tick = String(traceArgs.tick);
          const resume = positions.get(signal);
          const conflictStart = from ?? String(viewer.meta.start);
          const recording = packed?.recording;
          const bitPath = packed?.bitPath;
          const conflictEvidence = recording && /^\d{1,20}$/.test(conflictStart) && /^\d{1,20}$/.test(tick)
            ? await findPackedRecordingConflicts(viewer, recording.base, recording.dimensions,
              recording.records, BigInt(conflictStart), BigInt(tick), operation)
            : undefined;
          const packedConflicts = conflictEvidence?.conflicts;
          const events = packed?.pieces
            ? packedUnknownOnsets(viewer, packed.width, packed.pieces, from, tick, operation, resume)
            : unknownOnsets(viewer, packed?.descriptor ?? signal, from, tick, operation, resume, "x", onsetMode === "bits");
          const onsets: NonNullable<UnknownTraceSummary["symptoms"][number]["onsets"]> = [];
          let truncated = false;
          for await (const { enteredBits, ...observed } of events) {
            if (onsets.length === limit) {
              truncated = true;
              nextOnsets.push({ signal, tick: observed.tick, changeOrder: observed.changeOrder });
              break;
            }
            try {
              const bits = bitPath && enteredBits?.map(({ offset, changeOrder }) => ({
                signal: bitPath(offset), changeOrder,
                disputed: recording && conflictEvidence?.isDisputed(recording.width - 1 - offset, BigInt(observed.tick)),
              }));
              const traces: UnknownBitTrace[] = [];
              const candidates: (Omit<UnknownCause, "symptoms"> & { kind: string })[] = [];
              for (const { signal: target, changeOrder, disputed } of bits ?? [{ signal, changeOrder: observed.changeOrder, disputed: false }]) {
                if (disputed) {
                  traces.push({ signal: target, changeOrder,
                    sources: { causes: [], gaps: ["Overlapping waveform records disagree for this bit."] } });
                  continue;
                }
                try {
                  const includeHistory = bits && typeof traceArgs.executionLog === "string" && traceArgs.historyStart === undefined;
                  const found = await traceUnknownAt({ ...traceArgs, signal: target,
                    ...(includeHistory && { historyStart: String(viewer.meta.start) }) }, { ...observed, changeOrder });
                  const sources = bits ? await reportXCauses(viewer, found.trace, observed.tick, operation) : undefined;
                  traces.push({ signal: target, changeOrder, coverage: found.trace.context?.temporalTrace?.coverage,
                    pessimism: found.pessimism, sources });
                  if (sources?.causes.length) {
                    for (const source of sources.causes) {
                      const split = source.signal.lastIndexOf(".");
                      candidates.push({
                        ...source, signal: source.signal.slice(split + 1),
                        instance: split < 0 ? undefined : source.signal.slice(0, split),
                        kind: source.reason ?? source.evidence,
                      });
                    }
                  } else {
                    candidates.push(...found.candidates);
                  }
                } catch (error) {
                  operation.throwIfAborted();
                  if (!bits) throw error;
                  traces.push({ signal: target, changeOrder, error: error instanceof Error ? error.message : String(error) });
                }
              }
              const weakest = traces.find(row => row.coverage?.status !== "resolvedWithinWindow") ?? traces[0];
              onsets.push({ observed, coverage: weakest?.coverage, error: traces.find(row => row.error)?.error,
                ...(bits ? { bitTraces: traces } : { pessimism: traces[0]?.pessimism }) });
              for (const cause of candidates) {
                if (!cause.signal) continue;
                const { instance, waveformCoordinate, waveformSelection, tick, value, changeOrder, kind } = cause;
                const key = unknownCauseKey({ ...cause, symptoms: [] });
                const group = causes.get(key) ?? {
                  signal: cause.signal, instance, waveformCoordinate, waveformSelection, tick, value, changeOrder,
                  symptoms: [], kinds: new Set<string>(),
                };
                if (group.symptoms.at(-1) !== signal) group.symptoms.push(signal);
                group.kinds.add(kind);
                causes.set(key, group);
              }
            } catch (error) {
              operation.throwIfAborted();
              if (maxOnsetsPerSignal === undefined) throw error;
              onsets.push({ observed, error: error instanceof Error ? error.message : String(error) });
            }
            if (maxOnsetsPerSignal === undefined) break;
          }
          const first = onsets[0];
          symptoms.push({
            signal, firstUnknown: first?.observed ?? null,
            coverage: first?.coverage, pessimism: first?.pessimism, error: first?.error,
            ...(packed?.pieces && { aggregate: "fragments" as const }),
            ...(packed?.packedCoverage && { packedCoverage: packed.packedCoverage }),
            ...(packedConflicts?.length && { packedConflicts }),
            ...(maxOnsetsPerSignal !== undefined || onsetMode === "bits" ? { onsets, truncated } : {}),
          });
        } catch (error) {
          operation.throwIfAborted();
          symptoms.push({
            signal,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const possibleCauses = [...causes.values()]
        .sort((a, b) => b.symptoms.length - a.symptoms.length)
        .map(({ kinds, ...cause }) => ({ ...cause, kinds: [...kinds] }));
      if (maxOnsetsPerSignal !== undefined)
        return recurringUnknownSummary(symptoms, possibleCauses, nextOnsets);
      return {
        symptoms, possibleCauses,
        complete: symptoms.every(
          (item) => !item.error &&
            !item.packedCoverage?.missingOffsets.length &&
            !item.packedConflicts?.length &&
            (item.firstUnknown === null || item.coverage?.status === "resolvedWithinWindow") &&
            !(item.aggregate && item.firstUnknown && !item.firstUnknown.ordered) &&
            !item.onsets?.[0]?.bitTraces?.some(bit => bit.sources?.gaps.length),
        ),
      } satisfies UnknownTraceSummary;
    }
    if (name === "wave_trace_x") {
      const observed = await firstUnknown(
        viewer,
        String(args.signal),
        args.from as string | undefined,
        String(args.tick),
        operation,
      );
      if (!observed) return { signal: args.signal, firstUnknown: null };
      const { trace, candidates, pessimism } = await traceUnknownAt(args, observed);
      return { ...trace, firstUnknown: observed, unknownCandidates: candidates, pessimism };
    }
    async function traceUnknownAt(unknownArgs: Record<string, unknown>, observed: UnknownOnset) {
      const result = (await request(
        "wave_trace_context",
        {
          ...unknownArgs,
          tick: observed.tick,
          changeOrder: observed.changeOrder,
          output: "trace",
        },
        operation,
        requestProject,
      )) as UnknownTrace;
      return {
        trace: result,
        pessimism: unknownPessimism(result, result.context?.temporalTrace),
        candidates: unknownTraceCandidates(
          result,
          result.context?.temporalTrace,
        ),
      };
    }
    await ensureDesign(viewer);
    if (name === "wave_clock_domains" && args.observation !== undefined) {
      const observation = args.observation as
        { destination?: string; source?: string; through?: string[]; tick?: string; bit?: number; coordinates?: number[]; changeOrder?: number;
          executionLog?: string; buildManifest?: string; commitOrdinal?: number } | null;
      if (!observation?.destination || typeof observation.destination !== "string" ||
          typeof observation.tick !== "string" || !/^\d{1,20}$/.test(observation.tick)) {
        throw Error("Clock crossing observation requires a destination and a decimal waveform tick.");
      }
      const { destination, source, through, tick, bit, coordinates, changeOrder, executionLog, buildManifest, commitOrdinal } = observation;
      if (through !== undefined && (!Array.isArray(through) || !through.length || through.length > 16 ||
          through.some(path => typeof path !== "string" || !path.trim())))
        throw Error("Specify 1–16 intermediate signal paths for the clock crossing.");
      if (bit !== undefined && !Number.isSafeInteger(bit))
        throw Error("Clock crossing bit must be a declared integer HDL index.");
      if (coordinates !== undefined && (bit !== undefined || !Array.isArray(coordinates) ||
          coordinates.length < 2 || coordinates.length > 8 || !coordinates.every(Number.isSafeInteger)))
        throw Error("Specify either an HDL bit index or 2–8 integer packed coordinates.");
      if (commitOrdinal !== undefined && (!Number.isSafeInteger(commitOrdinal) || commitOrdinal < 0 ||
          changeOrder !== undefined || typeof executionLog !== "string" || !executionLog))
        throw Error("Clock crossing commitOrdinal requires an execution recording and a nonnegative integer ordinal. Use it by itself in place of changeOrder.");
      const report = await design.queryDesign(workspace, viewer, name, args, operation) as ReturnType<typeof applyClockSdc>;
      if (!report.crossings.some(crossing => crossing.destination === destination &&
          (source === undefined || crossing.source === source))) {
        if (commitOrdinal !== undefined) throw Error("No clock crossing matches the observation destination and source.");
        return { ...report, observation: { destination, ...(through && { through }), observationTick: tick, crossings: [] } };
      }
      const trace = await request("wave_trace_context", {
        waveform: args.waveform, signal: clockObservationSignal(destination, bit, coordinates),
        tick, changeOrder, executionLog, buildManifest,
        historyStart: "auto", output: "trace", clockSample: destinationClockEdges(report, destination),
      }, operation, requestProject) as UnknownTrace;
      return { ...report, observation: observeClockCrossings(report, destination, source, trace, operation, undefined, commitOrdinal, through) };
    }
    if (
      name === "wave_source" ||
      name === "wave_clock_domains" ||
      name === "wave_module_schematic" ||
      name === "wave_schematic" ||
      name === "wave_execution_map"
    )
      return design.queryDesign(workspace, viewer, name, args, operation);
    if (name === "wave_trace_drivers" || name === "wave_trace_loads" || name === "wave_trace_context") {
      const direction = name === "wave_trace_loads" ? "loads" : "drivers";
      const position = name === "wave_trace_context" ? {
        tick: String(args.tick ?? viewer.meta.start),
        changeOrder: args.changeOrder === undefined ? undefined : Number(args.changeOrder),
      } : undefined;
      const report = (await design.vhdlSourceTrace(viewer, [String(args.signal)], direction,
        operation, position && [position]))?.[0];
      if (report) {
        if (position && args.observationSource === "recording")
          throw Error("Recorded VPI observations require a SystemVerilog signal.");
        const { active, ...staticTrace } = report;
        return { staticTrace, ...(position && {
          activeTrace: active,
          complete: false,
          reason: active?.issue ?? "Verdi Behavior Trace provides signal groups. Per-edge evaluation times are unavailable.",
        }) };
      }
    }
    if (
      name === "wave_trace_drivers" ||
      name === "wave_trace_loads" ||
      name === "wave_trace_context" ||
      name === "wave_trace_contention_range" ||
      name === "wave_live_trace"
    )
      return queryTraceTool(
        name,
        args,
        viewer,
        operation,
        requestProject,
        pagedGraph,
        request,
        graphs,
      );
    throw Error("Unknown RTL analysis tool: " + name);
  }
  async function xOnsetSelection(viewer: V, signal: string, operation: AbortSignal): Promise<
    ({ descriptor: Signal; bitPath?: (offset: number) => string; pieces?: never; width?: never; packedCoverage?: never } |
    { pieces: { signal: Signal; offset: number }[]; width: number; descriptor?: never;
      packedCoverage: UnknownTraceSummary["symptoms"][number]["packedCoverage"]; bitPath: (offset: number) => string }) &
    { recording?: { base: string; dimensions: [number, number][]; records: PackedWaveFragment[]; width: number } }
  > {
    const base = declaredSignalName(signal);
    const split = base.lastIndexOf(".");
    const descriptor = await findSignal(viewer.backend, signal, ".").catch(error => {
      if (!String(error).includes("Dumped signal not found:")) throw error;
      return undefined;
    });
    if (descriptor?.width === 1) return { descriptor };
    let dimensions: [number, number][] | undefined;
    if (viewer.kdb && split > 0 && !base.endsWith("]")) {
      const rtlScope = traceDesignScope(host, viewer, base.slice(0, split));
      const object = await viewer.kdb.resolve(rtlScope + "." + base.slice(split + 1)).catch(() => undefined);
      dimensions = object?.packedDimensions;
    }
    operation.throwIfAborted();
    if (dimensions && dimensions.length > 1) {
      const width = packedCoordinateSelectionWidth(dimensions, 0);
      if (!Number.isSafeInteger(width) || width < 1 || width > 4096)
        throw Error("The elaborated packed width is unavailable or exceeds the trace limit.");
      const bitPath = (offset: number) =>
        coordinateEndpoint(base, dimensions, [packedCoordinatesAtOffset(dimensions, width - 1 - offset)]);
      if (descriptor?.supported && !descriptor.real && descriptor.width === width)
        return { descriptor, bitPath, recording: { base, dimensions, records: [{ signal: descriptor, offset: 0 }], width } };
      const records = await findPackedFragments(viewer.backend, base, dimensions, operation);
      if (!records.length) throw Error("No compatible waveform fragments for packed declaration: " + base);
      const { coveredBits, missingOffsets } = packedBitCoverage(records.map(({ offset, signal }) =>
        [offset, offset + signal.width]), width);
      const pieces = [...records].reverse().map(({ offset, signal }) => ({ signal, offset: width - signal.width - offset }));
      return { pieces, width, bitPath, packedCoverage: { totalBits: width, coveredBits, missingOffsets },
        recording: { base, dimensions, records, width } };
    }
    if (!descriptor) throw Error("Dumped signal not found: " + signal);
    const range = tracePackedSelection(descriptor).range;
    if (!range || Math.abs(range[0] - range[1]) + 1 !== descriptor.width)
      throw Error("Bit onset tracing requires a known packed range.");
    return { descriptor, bitPath: offset => `${base}[${range[0] + offset * Math.sign(range[1] - range[0])}]` };
  }
  async function execute(
    name: string,
    args: Record<string, unknown>,
    operation: AbortSignal,
    progress?: TraceJobProgress,
  ) {
    const requestProject: TraceRequestProject = {};
    let succeeded = false;
    try {
      const result = await request(name, args, operation, requestProject, sessionGraphs, progress);
      succeeded = true;
      return result;
    } finally {
      await Promise.all(
        [requestProject.pending, requestProject.build?.pending].map((pending) =>
          pending?.then(
            async ({ session }) => {
              if (succeeded && !operation.aborted &&
                  await requestProject.keepSession?.(session).catch(() => false)) return;
              session.dispose();
            },
            () => undefined,
          ),
        ),
      );
    }
  }

  return async (name: string, args: Record<string, unknown>, operation: AbortSignal) => {
    operation.throwIfAborted();
    if (name === "wave_trace_job") return jobs.query(args);
    if (name === "wave_trace_signal") {
      if (args.background === true) {
        const continuationBudgetMs = args.continuationBudgetMs ?? host.workspace
          .getConfiguration("waveWorkbench", findView(args.waveform)?.uri)
          .get<number>("traceBackgroundBudgetMs");
        return jobs.start({ ...args, continuationBudgetMs },
          (signal, progress) => execute(name, args, signal, progress));
      }
      if (args.maxContinuations !== undefined)
        throw Error("maxContinuations requires background tracing.");
      if (args.maxStaticContinuations !== undefined)
        throw Error("maxStaticContinuations requires background tracing.");
    }
    return execute(name, args, operation);
  };
}

export function isAnalysisTool(name: string) {
  return (
    name.startsWith("wave_trace_") ||
    name.startsWith("wave_static_") ||
    [
      "wave_schematic",
      "wave_module_schematic",
      "wave_clock_domains",
      "wave_source",
      "wave_driver_contributors",
      "wave_execution_map",
      "wave_execution_trace",
      "wave_live_trace",
    ].includes(name)
  );
}
