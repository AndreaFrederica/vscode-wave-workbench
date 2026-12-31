// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import * as path from "node:path";
import {
  appendContinuationReport,
  declaredSignalName,
  followTemporalFrontier,
  observationMermaidPages,
  observationReport,
  staticTraceCoverage,
  staticTracePage,
  temporalMermaidOutput,
  temporalContinuationHistoryStart,
  temporalNames,
  temporalTraceReferences,
  temporalWaveformSignals,
  traceFeedback,
  traceContinuationTimeout,
  traceMermaidPages,
  traceReport,
  type TraceSourceLink,
  type TraceOptions,
  type TemporalContinuation,
} from "./rtl-trace";
import {
  mergeStaticContinuationGraph,
  mergedStaticMermaid,
  pageStaticContinuationGraph,
  staticContinuationMermaid,
  staticContinuationReport,
  summarizeStaticWalk,
  type StaticWalk,
} from "./rtl-static-continuations";
import type { TemporalLimits } from "./rtl-trace-candidates";
import { executionReport } from "./rtl-execution";
import { mermaidMarkdown, mermaidOutput } from "./trace-mermaid";
import { readTraceBuildManifest } from "./rtl-build-verification";

import type {
  AnalysisView,
  GetLiveTrace,
  TraceHost,
} from "./wave-analysis-types";
import {
  type AnalysisProjects,
  type TraceRequestProject,
  traceProjectOverride,
} from "./wave-analysis-projects";
import type { AnalysisBindings } from "./wave-analysis-bindings";
import type { ObservedContext } from "./wave-analysis-observations";
import type { AnalysisContext, LiveContext } from "./wave-analysis-context";
import { continuationLimit, type TraceGraphs } from "./wave-analysis-graphs";
import { signalDrivers, signalLoads } from "./wave-signal-report";
import { contentionByTimeRange, type XEvidence } from "./wave-x-causes";
import { liveContentionWindow, liveXCauses, recordedContentionWindow, recordedXCauses } from "./wave-live-x";
import { traceableLiveSnapshot } from "./wave-live-tools";
import { previewXCauses, xDiagrams, xExplanation, xPreviewClipped } from "./wave-x-report";
import {
  traceExecutionComparisonReport,
  traceExecutionGraph,
  liveTraceReport,
} from "./wave-analysis-reports";

type AnalysisRequest = (
  name: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
  requestProject: TraceRequestProject,
) => Promise<unknown>;

export function createTraceTool<V extends AnalysisView>(
  host: TraceHost,
  getLive: GetLiveTrace,
  projects: Pick<
    AnalysisProjects<V>,
    "traceWaveSignal" | "createContinuationGuard"
  >,
  bindings: Pick<
    AnalysisBindings<V>,
    "createStaticWalk" | "bindStaticFrontier" | "focusWaveTrace"
  >,
  context: AnalysisContext<V>,
  workspace: string,
) {
  const { traceWaveSignal, createContinuationGuard } = projects;
  const { createStaticWalk, bindStaticFrontier, focusWaveTrace } = bindings;
  const { traceWaveContext, verifyWaveTrace, traceLiveContext, traceWaveX } = context;
  return async function queryTraceTool(
    name: string,
    args: Record<string, unknown>,
    viewer: V,
    operation: AbortSignal,
    requestProject: TraceRequestProject,
    pagedGraph: boolean,
    request: AnalysisRequest,
    graphs: TraceGraphs,
  ): Promise<unknown> {
    const { pagedStatic, retain, continuationOutput, pagedTemporal } = graphs;
    const contentionRange = name === "wave_trace_contention_range";
    const useLive = name === "wave_live_trace" || (contentionRange && args.liveSessionId !== undefined);
    if (useLive && args.observationSource !== undefined)
      throw Error("Choose observationSource for an offline trace.");
    const live = useLive ? getLive() : undefined;
    if (useLive && !live)
      throw Error("Start a live simulation harness first.");
    if (
      live &&
      args.liveSessionId !== undefined &&
      args.liveSessionId !== live.id
    )
      throw Error("The live simulation session changed.");
    const anchor = args.continueFrom as
      | (Pick<TemporalContinuation, "signal" | "tick" | "changeOrder"> & {
          historyStart?: string;
        })
      | undefined;
    // A continuation queries one segment with both follow flags cleared.
    // Only the outer walk owns the long-running job's budget.
    const requestedFollowLimit = continuationLimit(args, undefined, requestProject.signalWalk?.limit);
    const decimalTick = (value: unknown) =>
      typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value);
    if (
      anchor &&
      (typeof anchor.signal !== "string" ||
        !anchor.signal ||
        !decimalTick(anchor.tick) ||
        (anchor.historyStart !== undefined &&
          !decimalTick(anchor.historyStart)) ||
        (anchor.changeOrder !== undefined &&
          (!Number.isSafeInteger(anchor.changeOrder) ||
            anchor.changeOrder < 1)))
    )
      throw Error(
        "continueFrom requires a signal and decimal tick, with optional changeOrder and historyStart.",
      );
    if (anchor && requestedFollowLimit !== undefined)
      throw Error(
        "Choose either continueFrom or an automatic continuation budget.",
      );
    if (
      anchor?.historyStart !== undefined &&
      BigInt(anchor.historyStart) > BigInt(anchor.tick)
    )
      throw Error(
        "The continuation history must start at or before its transition.",
      );
    const followLimit = anchor ? 1 : requestedFollowLimit;
    const overview = requestProject.signalReportDeadline !== undefined;
    const continuationDeadline =
      followLimit === undefined
        ? undefined
        : requestProject.signalReportDeadline ?? AbortSignal.timeout(traceContinuationTimeout);
    const direction = name === "wave_trace_loads" ? "loads" : "drivers";
    const signal = String(args.signal);
    const override = traceProjectOverride(workspace, args);
    const buildManifest =
      typeof args.buildManifest === "string"
        ? await readTraceBuildManifest(
            path.resolve(workspace, args.buildManifest),
          )
        : undefined;
    operation.throwIfAborted();
    const cancellation = host.cancellation();
    const cancel = () => cancellation.cancel();
    operation.addEventListener("abort", cancel, { once: true });
    const expand = args.expandReachable === true;
    const traceOptions: TraceOptions = {
      allowUndumped: (name === "wave_trace_drivers" || name === "wave_trace_loads") && args.allowUndumped === true
        ? true : undefined,
      maxDepth:
        (args.maxDepth as number | undefined) ?? (expand ? 256 : undefined),
      maxSignals:
        (args.maxSignals as number | undefined) ?? (expand ? 4096 : undefined),
      maxAssignments:
        (args.maxAssignments as number | undefined) ??
        (expand ? 4096 : undefined),
      includeCompilation:
        buildManifest || followLimit !== undefined ? true : undefined,
    };
    const limits = {
      nodes: args.maxTemporalNodes as number | undefined,
      edges: args.maxTemporalEdges as number | undefined,
      gaps: args.maxTemporalGaps as number | undefined,
      changeOrder: args.changeOrder as number | undefined,
      observationSource: args.observationSource as TemporalLimits["observationSource"],
      clockSample: args.clockSample as TemporalLimits["clockSample"],
    };
    const staticQuery =
      name === "wave_trace_drivers" || name === "wave_trace_loads";
    // A focused timing pass retains rejected writer candidates. Recompute
    // that projection for the static graph, which can exclude entire lanes.
    const preview = overview && pagedGraph && name === "wave_trace_drivers" &&
      !requestProject.signalPreview?.result.trace.bitSelection
      ? requestProject.signalPreview : undefined;
    let result = await (preview ? Promise.resolve(preview.result) : traceWaveSignal(
      viewer,
      direction,
      // Bind a part to the recorded declaration before [i:i] can become
      // a projected bit. The range scanner filters the original selection.
      contentionRange ? declaredSignalName(signal) : signal,
      traceOptions,
      cancellation.token,
      override,
      buildManifest,
      requestProject,
    )).finally(() => {
      operation.removeEventListener("abort", cancel);
      cancellation.dispose();
    });
    operation.throwIfAborted();
    if (preview) await requestProject.assertSignalContext();
    const recording = typeof args.executionLog === "string"
      ? path.resolve(workspace, args.executionLog) : undefined;
    // Timing, drivers and loads must refer to the same compilation and dump.
    const reportGuard = overview && pagedGraph && !requestProject.assertSignalContext
      ? await createContinuationGuard(viewer, result, live, recording) : undefined;
    if (reportGuard) requestProject.assertSignalContext = reportGuard.assertCurrent;
    // A range scan uses the declaration's change ordinals, then filters lanes.
    // Focusing a [bit:bit] part here would renumber the callback sequence.
    const sampleSlots = live || (!staticQuery && limits.observationSource === "recording");
    if (!preview && !contentionRange)
      result = await focusWaveTrace(viewer, result, signal, direction,
        staticQuery ? "static" : sampleSlots ? "sampled" : "temporal");
    operation.throwIfAborted();
    const trace = preview ? result.trace : await bindStaticFrontier(viewer, result);
    operation.throwIfAborted();
    result = { ...result, trace };
    if (contentionRange && live) {
      const snapshot = traceableLiveSnapshot(live);
      if (!snapshot) throw Error("Pause at the end of a simulation time slot to scan live contention.");
      const guard = await createContinuationGuard(viewer, result, live, recording);
      const evidence = await traceLiveContext(viewer, result, live, operation, undefined, recording,
        expand, limits, await live.rangeTraceEnd(args.to, operation), args.from as string);
      const window = liveContentionWindow(trace, evidence, live, operation);
      const page = await contentionByTimeRange(viewer, args, window, operation);
      await guard.assertCurrent();
      operation.throwIfAborted();
      if (traceableLiveSnapshot(live) !== snapshot)
        throw Error("The live simulation changed during the contention scan.");
      return page;
    }
    if (contentionRange) {
      const guard = await createContinuationGuard(viewer, result, undefined, recording);
      const evidence = await traceWaveContext(viewer, result, String(args.to), "0",
        await verifyWaveTrace(viewer, result), undefined, operation, recording, expand, limits, String(args.from));
      const window = recordedContentionWindow(trace, evidence, operation);
      const page = await contentionByTimeRange(viewer, args, window, operation);
      await guard.assertCurrent();
      operation.throwIfAborted();
      return { ...page, observationSource: "recording" };
    }
    const { instance } = result;
    const feedbackEdges = traceFeedback(trace);
    const staticCoverage = staticTraceCoverage(trace);
    const verification = live
      ? undefined
      : await verifyWaveTrace(viewer, result);
    operation.throwIfAborted();
    let staticAppendix: string | undefined;
    const staticOutput: {
      continuationCursor?: string;
      staticContinuationWalk?: StaticWalk;
      staticContinuationGraph?: ReturnType<typeof mergeStaticContinuationGraph>;
      staticContinuationMermaid?: string;
      staticContinuationMermaidPages?: string[];
      staticContinuationGraphMermaid?: string;
      staticContinuationGraphMermaidPages?: string[];
    } = {};
    const graphOnly = staticQuery && args.output === "graph";
    const paginating =
      args.pageSize !== undefined || args.pageCursor !== undefined;
    let staticWalk: StaticWalk | undefined;
    if (staticQuery && followLimit !== undefined && continuationDeadline) {
      const state = await createStaticWalk(
        viewer,
        signal,
        result,
        direction,
        traceOptions,
        override,
      );
      staticWalk = await state.run(
        followLimit,
        operation,
        typeof continuationDeadline === "function" ? continuationDeadline() : continuationDeadline,
        undefined,
        requestProject,
      );
      operation.throwIfAborted();
      if (args.pageCursor === undefined)
        staticOutput.continuationCursor = retain({
          ...state,
          kind: "static",
          root: signal,
          initial: trace,
          direction,
          instance,
          walk: staticWalk,
          waveform: viewer.uri.fsPath,
        });
    }
    if (staticQuery && pagedGraph) {
      if (overview && direction === "drivers" && !requestProject.signalPreview)
        requestProject.signalPreview = { result };
      return {
        output: "paged",
        signal,
        instance,
        direction,
        buildVerification: verification,
        ...(overview && { summary: direction === "loads" ? signalLoads(trace) : signalDrivers({ ...trace, signal, staticCoverage }) }),
        continuationCursor: staticOutput.continuationCursor,
        graphSnapshot: pagedStatic(
          trace, direction, signal,
          link => traceReport(trace, direction, signal, feedbackEdges, staticCoverage, link),
          args,
          staticWalk,
          viewer.uri.fsPath,
        ),
        ...(staticWalk
          ? {
              continuation: {
                queried: staticWalk.segments.length,
                remaining: staticWalk.remaining.length,
                stopReasons: staticWalk.stopReasons,
              },
            }
          : {}),
      };
    }
    if (graphOnly) {
      operation.throwIfAborted();
      const combined = mergeStaticContinuationGraph(trace, staticWalk);
      const { graph, page } = paginating
        ? pageStaticContinuationGraph(
            combined,
            direction,
            signal,
            args.pageSize as number | undefined,
            args.pageCursor as string | undefined,
          )
        : { graph: combined, page: undefined };
      const diagram =
        args.format === "mermaid" ? mergedStaticMermaid(graph) : undefined;
      return {
        output: "graph",
        signal,
        instance,
        direction,
        staticCoverage,
        continuationCursor: staticOutput.continuationCursor,
        staticContinuationGraph: graph,
        page,
        ...(verification ? { buildVerification: verification } : {}),
        ...(staticWalk
          ? {
              staticContinuationWalk: summarizeStaticWalk(staticWalk),
            }
          : {}),
        ...(diagram
          ? mermaidOutput("staticContinuationGraphMermaid", diagram)
          : {}),
        ...(args.detail === "full"
          ? {
              report: appendContinuationReport(
                traceReport(
                  trace,
                  direction,
                  signal,
                  feedbackEdges,
                  staticCoverage,
                ),
                staticWalk
                  ? staticContinuationReport(
                      direction,
                      staticWalk,
                      staticContinuationMermaid(signal, staticWalk),
                      mergedStaticMermaid(combined),
                    )
                  : undefined,
              ),
            }
          : {}),
      };
    }
    if (staticWalk) {
      staticOutput.staticContinuationWalk = staticWalk;
      const combined = mergeStaticContinuationGraph(trace, staticWalk);
      staticOutput.staticContinuationGraph = combined;
      if (args.format === "mermaid" || args.detail === "full") {
        const diagrams = staticContinuationMermaid(signal, staticWalk);
        const merged = mergedStaticMermaid(combined);
        if (args.format === "mermaid")
          Object.assign(
            staticOutput,
            mermaidOutput("staticContinuationMermaid", diagrams),
            mermaidOutput("staticContinuationGraphMermaid", merged),
          );
        if (args.detail === "full")
          staticAppendix = staticContinuationReport(
            direction,
            staticWalk,
            diagrams,
            merged,
          );
      }
    }
    if (paginating) {
      const paged = staticTracePage(
        trace,
        direction,
        signal,
        args.pageSize as number | undefined,
        args.pageCursor as string | undefined,
      );
      const { assignmentOffset, assignmentCount } = paged.page;
      const feedback = feedbackEdges.flatMap((edge) =>
        edge.assignment >= assignmentOffset &&
        edge.assignment < assignmentOffset + assignmentCount
          ? [
              {
                ...edge,
                assignment: edge.assignment - assignmentOffset,
              },
            ]
          : [],
      );
      return {
        ...paged.trace,
        signal,
        instance,
        direction,
        staticCoverage,
        ...staticOutput,
        ...(verification ? { buildVerification: verification } : {}),
        feedbackEdges: feedback,
        page: paged.page,
        ...(args.format === "mermaid"
          ? mermaidOutput("mermaid", traceMermaidPages(paged.trace, feedback))
          : {}),
        ...(args.detail === "full"
          ? {
              report: appendContinuationReport(
                traceReport(
                  paged.trace,
                  direction,
                  signal,
                  feedback,
                  staticCoverage,
                ),
                staticAppendix,
              ),
            }
          : {}),
      };
    }
    const reportOnly = args.output === "report";
    const temporalOnly =
      args.output === "temporal" ||
      (args.output === undefined && followLimit !== undefined);
    const fullReport = reportOnly || args.detail === "full";
    const includeX = overview ? pagedGraph : fullReport;
    function describeX(x: XEvidence | undefined) {
      if (!includeX || !x) return;
      const directory = trace.simulationProject?.workingDirectory ??
        (live ? workspace : path.dirname(recording ?? viewer.uri.fsPath));
      const preview = previewXCauses(x, 16, host, viewer, directory);
      // The combined signal report renders its own X section ahead of the drivers.
      if (overview) {
        if (xPreviewClipped(preview))
          requestProject.fullXReport = () => previewXCauses(x, Infinity, host, viewer, directory);
        return { preview };
      }
      const diagrams = args.format === "mermaid" && preview.causes.length ? xDiagrams(signal, preview) : [];
      const markdown = "\n\n" + xExplanation(preview, workspace) +
        (diagrams.length ? "\n\n" + mermaidMarkdown(diagrams) : "");
      return { preview, markdown, graphs: diagrams.length ? mermaidOutput("xMermaid", diagrams) : undefined };
    }
    const temporalOutput = (
      context: ObservedContext["context"] | LiveContext["context"],
    ) => {
      const {
        schemaVersion,
        tick,
        historyStart,
        historyEnd,
        scale,
        provider,
        mode,
        sourceMatch,
        selectedTransition,
        temporalTrace,
        observations,
        runtimeInputs,
        runtimeInputSource,
        runtimeMismatches,
        waveformBindings,
      } = context;
      return {
        output: "temporal",
        ...temporalTraceReferences(trace, temporalTrace),
        waveformSignals: temporalWaveformSignals(context),
        context: {
          schemaVersion,
          tick,
          historyStart,
          historyEnd,
          ...("heldSample" in context && { heldSample: context.heldSample }),
          scale,
          provider,
          mode,
          sourceMatch,
          selectedTransition,
          temporalTrace,
          observations: observations.filter(
            ({ signal }) => signal === trace.root,
          ),
          runtimeInputs,
          runtimeInputSource,
          runtimeMismatches,
          waveformBindings,
          ...("packedSignalIds" in context && { packedSignalIds: context.packedSignalIds }),
        },
      };
    };
    const follow = async (
      context: Parameters<typeof temporalOutput>[0],
      rootReport: (link?: TraceSourceLink) => string,
      xEvidence?: XEvidence,
    ) => {
      const initialTrace = () => ({ ...temporalOutput(context), ...(xEvidence && { xEvidence }) });
      if (followLimit === undefined || !continuationDeadline) {
        if (pagedGraph) {
          return {
            graphSnapshot: pagedTemporal(
              initialTrace(),
              args.format,
              fullReport,
              rootReport,
              undefined,
              viewer.uri.fsPath,
            ),
            walkReport: undefined,
          };
        }
        return { walkReport: undefined };
      }
      const root = {
        signal,
        tick: context.tick,
        changeOrder: limits.changeOrder,
        liveSessionId: live?.id,
      };
      const { assertCurrent } = reportGuard ?? await createContinuationGuard(
        viewer,
        result,
        live,
        recording,
      );
      const initial = initialTrace();
      const defaultHistoryStart = args.historyStart as string | undefined;
      const graph = initial.context.temporalTrace;
      let selected: TemporalContinuation[] | undefined;
      if (anchor) {
        const names = temporalNames(context, trace.signals, initial.waveformSignals);
        const matches = graph?.nodes.flatMap((point, index) => {
          const waveform = initial.waveformSignals[point.signal];
          if (
            !waveform ||
            index === 0 ||
            point.sampleOnly ||
            point.executionOnly ||
            point.initialSample ||
            point.value === undefined ||
            point.tick !== anchor.tick ||
            (anchor.changeOrder !== undefined &&
              (point.unorderedMembers || (point.orderAtTick ?? 1) !== anchor.changeOrder))
          )
            return [];
          const name = names.point(point);
          return name === anchor.signal ||
            (point.bit === undefined &&
              declaredSignalName(name) === anchor.signal)
            ? [{ index, point, name }]
            : [];
        });
        if (matches?.length !== 1 || !graph)
          throw Error(
            "Select a unique upstream waveform transition from the first graph.",
          );
        const [{ index, point, name }] = matches;
        const continuation = {
          signal: ("waveformCoordinates" in context &&
            context.waveformCoordinates?.[point.signal + ":" + (point.bit ?? "")]) || name,
          tick: point.tick,
          changeOrder: point.orderAtTick,
          liveSessionId: live?.id,
          historyStart: anchor.historyStart,
        };
        selected = [continuation];
        initial.context.temporalTrace = {
          ...graph,
          gaps: [
            ...graph.gaps,
            {
              signal: point.signal,
              bit: point.bit,
              tick: point.tick,
              value: point.value,
              orderAtTick: point.orderAtTick,
              reason: "selectedContinuation",
              anchor: index,
              continuation,
            },
          ],
        };
      }
      const query = async (
        continuation: TemporalContinuation,
        abort: AbortSignal,
        batchProject: TraceRequestProject,
      ) => {
        const historyStart = temporalContinuationHistoryStart(
          continuation,
          defaultHistoryStart,
        );
        const reply = await request(
          name,
          {
            ...args,
            changeOrder: undefined,
            ...continuation,
            historyStart,
            waveform: viewer.uri.fsPath,
            output: "temporal",
            detail: undefined,
            format: undefined,
            followContinuations: undefined,
            followAllContinuations: undefined,
            continueFrom: undefined,
          },
          abort,
          batchProject,
        );
        return reply as ReturnType<typeof temporalOutput>;
      };
      const walk = await followTemporalFrontier(
        root,
        initial.context.temporalTrace,
        followLimit,
        operation,
        anchor
          ? AbortSignal.timeout(traceContinuationTimeout)
          : typeof continuationDeadline === "function" ? continuationDeadline() : continuationDeadline,
        (point, abort) => query(point, abort, requestProject),
        { assertCurrent, defaultHistoryStart, selected, progress: requestProject.signalWalk },
      );
      operation.throwIfAborted();
      if (pagedGraph) {
        return {
          graphSnapshot: pagedTemporal(
            initial,
            args.format,
            fullReport,
            rootReport,
            { root, walk },
            viewer.uri.fsPath,
          ),
          continuationCursor: retain({
            kind: "temporal",
            root,
            initial,
            rootReport,
            waveform: viewer.uri.fsPath,
            walk,
            assertCurrent,
            defaultHistoryStart,
            query,
          }),
          continuation: {
            queried: walk.segments.length,
            remaining: walk.remaining.length,
            stopReasons: walk.stopReasons,
          },
          walkReport: undefined,
        };
      }
      return {
        ...continuationOutput(
          root,
          initial,
          walk,
          args.format === "mermaid",
          fullReport,
        ),
        continuationCursor: retain({
          kind: "temporal",
          root,
          initial,
          rootReport,
          waveform: viewer.uri.fsPath,
          walk,
          assertCurrent,
          defaultHistoryStart,
          query,
        }),
      };
    };
    if (live) {
      const evidence = await traceLiveContext(
        viewer,
        result,
        live,
        operation,
        args.historyStart as string | undefined,
        typeof args.executionLog === "string"
          ? path.resolve(workspace, args.executionLog)
          : undefined,
        expand,
        limits,
        args.tick as string | undefined,
      );
      const {
        context,
        buildVerification,
        execution,
        executionCoverage,
        liveWriterCount,
        replayMatch: executionReplayMatch,
        executionAssignments,
        executionTransitions,
        upstreamExecution,
      } = evidence;
      const x = includeX || args.output === "trace"
        ? await liveXCauses(trace, evidence, live, operation, args.presentation === "declaration",
          args.sampling === "transition" || args.sampling === "endOfTick" ? args.sampling : undefined) : undefined;
      operation.throwIfAborted();
      if (live !== getLive()) throw Error("The live simulation session changed.");
      const details = describeX(x);
      const report = (link?: TraceSourceLink) =>
        traceReport(trace, "drivers", signal, feedbackEdges, staticCoverage, link) +
        liveTraceReport(evidence, trace, link) + (details?.markdown ?? "");
      const { walkReport, ...continuations } = await follow(context, report, x);
      if (overview && pagedGraph) requestProject.signalPreview = { result, context };
      if (pagedGraph)
        return {
          output: "paged",
          signal,
          instance,
          tick: context.tick,
          liveSessionId: live.id,
          buildVerification,
          executionCoverage,
          liveWriterCount,
          executionReplayMatch,
          ...(overview && { summary: signalDrivers({ ...trace, signal, context, staticCoverage }, evidence,
            details?.preview) }),
          ...continuations,
        };
      return {
        ...(temporalOnly
          ? temporalOutput(context)
          : reportOnly
            ? {}
            : {
                ...trace,
                feedbackEdges,
                context,
                execution,
                ...(x && { xEvidence: x }),
                executionAssignments,
                executionTransitions,
                upstreamExecution,
              }),
        signal,
        instance,
        liveSessionId: live.id,
        staticCoverage,
        buildVerification,
        executionCoverage,
        liveWriterCount,
        executionReplayMatch,
        ...continuations,
        ...details?.graphs,
        ...(reportOnly
          ? {
              tick: context.tick,
              temporalCoverage: context.temporalTrace?.coverage,
            }
          : {}),
        ...(args.format === "mermaid"
          ? {
              ...(!temporalOnly
                ? mermaidOutput(
                    "mermaid",
                    traceMermaidPages(trace, feedbackEdges),
                  )
                : {}),
              ...(execution.length || upstreamExecution?.length
                ? mermaidOutput(
                    "executionMermaid",
                    traceExecutionGraph(execution, upstreamExecution),
                  )
                : {}),
              ...(context.temporalTrace
                ? temporalMermaidOutput(
                    context.temporalTrace,
                    context,
                    undefined,
                    trace.signals,
                  )
                : {}),
            }
          : {}),
        ...(fullReport
          ? {
              report: appendContinuationReport(report(), walkReport),
            }
          : {}),
      };
    }
    const evidence =
      name === "wave_trace_context"
        ? await traceWaveContext(
            viewer,
            result,
            String(args.tick),
            args.historyStart as string | undefined,
            verification,
            undefined,
            operation,
            recording,
            expand,
            limits,
          )
        : undefined;
    const {
      context,
      execution,
      executionAssignments,
      executionTransitions,
      upstreamExecution,
    } = evidence ?? {};
    const x = evidence?.recordedWatches && (includeX || args.output === "trace")
      ? await recordedXCauses(trace, evidence, operation, args.presentation === "declaration",
          args.sampling === "transition" || args.sampling === "endOfTick" ? args.sampling : undefined)
      : includeX && evidence
        ? await traceWaveX(viewer, result, evidence, operation, verification, recording, expand, limits,
            args.historyStart === "auto")
        : undefined;
    const details = describeX(x);
    const report = (link?: TraceSourceLink) =>
      traceReport(trace, direction, signal, feedbackEdges, staticCoverage, link) +
      (context ? observationReport(context, trace, link) : "") +
      (execution ? executionReport(execution) : "") +
      traceExecutionComparisonReport(evidence, execution?.events) + (details?.markdown ?? "");
    const observed = { ...trace, signal, context, execution, staticCoverage };
    const { walkReport, ...continuations } = context
      ? await follow(context, report, x)
      : { walkReport: undefined };
    if (overview && pagedGraph && context)
      requestProject.signalPreview = { result, context };
    if (pagedGraph && context)
      return {
        output: "paged",
        signal,
        instance,
        direction,
        tick: context.tick,
        buildVerification: verification,
        ...(overview && evidence?.watchNames && { recordedSignals: evidence.watchNames() }),
        ...(overview && { summary: signalDrivers(observed, evidence, details?.preview) }),
        ...continuations,
      };
    return {
      ...(temporalOnly && context
        ? temporalOutput(context)
        : reportOnly
          ? {}
          : {
              ...trace,
              feedbackEdges,
              context,
              execution,
              ...(evidence?.recordedWatches && x && { xEvidence: x }),
              ...(executionAssignments?.length ? { executionAssignments } : {}),
              ...(executionTransitions?.length ? { executionTransitions } : {}),
              ...(upstreamExecution?.length ? { upstreamExecution } : {}),
            }),
      direction,
      signal,
      instance,
      staticCoverage,
      ...staticOutput,
      ...continuations,
      ...details?.graphs,
      ...(verification ? { buildVerification: verification } : {}),
      ...(reportOnly
        ? {
            tick: context?.tick,
            temporalCoverage: context?.temporalTrace?.coverage,
            selectedTransition: context?.selectedTransition,
          }
        : {}),
      ...(execution && args.format === "mermaid"
        ? mermaidOutput(
            "executionMermaid",
            traceExecutionGraph(execution.events, upstreamExecution),
          )
        : {}),
      ...(context && args.format === "mermaid"
        ? {
            ...(!temporalOnly
              ? mermaidOutput(
                  "observationMermaid",
                  observationMermaidPages(context),
                )
              : {}),
            ...(context.temporalTrace
              ? temporalMermaidOutput(
                  context.temporalTrace,
                  context,
                  new Map(
                    executionTransitions?.flatMap(
                      ({ links }) =>
                        links?.map(
                          ({ node, ordinal }) => [node, ordinal] as const,
                        ) ?? [],
                    ),
                  ),
                  trace.signals,
                )
              : {}),
          }
        : {}),
      ...(args.format === "mermaid" && !temporalOnly
        ? mermaidOutput("mermaid", traceMermaidPages(trace, feedbackEdges))
        : {}),
      ...(fullReport
        ? {
            report: appendContinuationReport(
              report(),
              walkReport ?? staticAppendix,
            ),
          }
        : {}),
    };
  };
}
