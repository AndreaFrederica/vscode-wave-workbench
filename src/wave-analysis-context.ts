// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { isFsdb } from "./backend-selection";
import { KdbSession } from "./kdb";
import { declaredSignalName, traceSignalName, traceSignalScope } from "./rtl-trace";
import { delayedDriveHistory } from "./rtl-trace-delay";
import { automaticTraceSpan, readTraceObservations, tracePackedSelection } from "./rtl-trace-observations";
import { type TemporalLimits } from "./rtl-trace-candidates";
import { isVcsLiveSignal, LiveTraceSession } from "./rtl-live-trace";
import { nativeStatementLayout, nativeStatementSites } from "./rtl-execution";
import { recordedTraceWindow } from "./rtl-recorded-samples";
import { VerilatorDesign } from "./verilator";
import {
  verifyLiveTraceBuild,
  verifyTraceBuild,
} from "./rtl-build-verification";

import type {
  AnalysisView,
  GetLiveTrace,
  TraceHost,
} from "./wave-analysis-types";
import type { WaveTraceResult } from "./wave-analysis-projects";
import { bindPackedFeedback, type AnalysisBindings, type TraceBindings } from "./wave-analysis-bindings";
import type { AnalysisObservations, ObservedContext } from "./wave-analysis-observations";
import { needsXAnalysis, reportXCauses, type XEvidence } from "./wave-x-causes";

// Keep room for a seed and multiple changes per tick in a 128-event query.
// Re-read all inputs over the same suffix so their samples stay aligned.
function recentHistoryStart(anchor: string, minimumTicks = 0n) {
  const span = minimumTicks > 64n ? minimumTicks : 64n;
  const start = BigInt(anchor) - span;
  return start > 0n ? String(start) : undefined;
}

export function createAnalysisContext<V extends AnalysisView>(
  host: TraceHost,
  getLive: GetLiveTrace,
  bindings: Pick<
    AnalysisBindings<V>,
    "bindTraceObservations" | "traceSignedness"
  >,
  observations: AnalysisObservations<V>,
) {
  const { bindTraceObservations, traceSignedness } = bindings;
  const { traceObservedContext } = observations;

  function selectSampleHistory(
    readWindow: (start?: string) => ReturnType<LiveTraceSession["observations"]>,
    { trace, packedRoot }: WaveTraceResult,
    bindingResult: TraceBindings,
    historyStart?: string,
    limits?: TemporalLimits,
    rangeStart?: string,
  ) {
    const automatic = historyStart === "auto";
    if (automatic) historyStart = undefined;
    let sampled = readWindow(historyStart);
    let focusedHistory;
    const root = sampled.observations.find(point => point.signal === trace.root);
    if ((historyStart === undefined || historyStart === "0") && root?.width === 1 && !root.projected &&
        !root.real && !packedRoot && (root.value === "x" || limits?.changeOrder !== undefined || rangeStart) &&
        (root.historyTruncated || sampled.automaticSearchLimited || root.history.length >= 128)) {
      const boundary = rangeStart && /^\d{1,20}$/.test(rangeStart) ? BigInt(rangeStart) : BigInt(sampled.tick);
      const anchor = root.history.findLast(change => BigInt(change.tick) <= boundary);
      const start = anchor && recentHistoryStart(anchor.tick,
        delayedDriveHistory(trace, bindingResult.bindings, sampled.scale)?.minimumTicks);
      if (start && BigInt(start) > BigInt(sampled.historyStart)) {
        sampled = { ...readWindow(start), automaticSearchLimited: true };
        focusedHistory = { requestedStart: historyStart ?? "auto", start };
      }
    } else if (automatic && root?.history.length && !root.real && !rangeStart && root.value !== "x") {
      const delay = delayedDriveHistory(trace, bindingResult.bindings, sampled.scale);
      const anchor = BigInt(root.history.at(-1)!.tick);
      const start = anchor - automaticTraceSpan(sampled.scale, delay?.minimumTicks);
      if (start > BigInt(sampled.historyStart)) sampled = readWindow(String(start));
    }
    return { ...sampled, focusedHistory };
  }

  function annotateMissingWatches(
    evidence: Awaited<ReturnType<typeof traceObservedContext>>,
    bindingResult: TraceBindings,
    paths: ReadonlyMap<number, string>,
  ) {
    for (const gap of evidence.context.temporalTrace?.gaps ?? []) {
      if (gap.bindingIssue !== "liveSignalUnavailable" || gap.watchSignal || gap.watchSignals) continue;
      const packed = bindingResult.packedBindings.get(gap.signal);
      if (!bindingResult.bindings.has(gap.signal) && !packed?.pieces.length) continue;
      // Use the path actually requested from VPI. A displayed bit or
      // packed row can describe only part of the declaration to watch.
      const path = paths.get(gap.signal);
      if (path && isVcsLiveSignal(path)) gap.watchSignal = path;
    }
  }

  async function traceWaveContext(
    viewer: V,
    result: WaveTraceResult,
    tick: string,
    historyStart?: string,
    verification?: Awaited<ReturnType<typeof verifyTraceBuild>>,
    bindingResult?: TraceBindings,
    operation?: AbortSignal,
    executionFile?: string,
    expandReachable?: boolean,
    limits?: TemporalLimits,
    rangeStart?: string,
  ): Promise<ObservedContext & { watchNames?: () => string[] }> {
    const { trace } = result;
    bindingResult ??= await bindTraceObservations(viewer, result, undefined, operation);
    if (limits?.observationSource === "recording") {
      if (!executionFile || !(result.design instanceof KdbSession) || !isFsdb(viewer.uri.fsPath))
        throw Error("Recorded observations require a VCS executionLog and its matching FSDB and KDB.");
      const paths = new Map(trace.signals.map(node => [
        node.id, traceSignalScope(node, result.instance) + "." + traceSignalName(node),
      ]));
      const { readWindow, watchNames } = await recordedTraceWindow(executionFile, viewer.uri.fsPath, viewer.meta.scale, tick, {
        signals: paths, signedness: traceSignedness(trace), bindings: bindingResult.bindings,
        root: trace.root, packedRoot: result.packedRoot && {
          width: result.packedRoot.width, bit: tracePackedSelection(result.signal).bit,
        },
      }, operation);
      const sampled = selectSampleHistory(readWindow, result, bindingResult, historyStart, limits, rangeStart);
      const evidence = await traceObservedContext(viewer, result, sampled, bindingResult,
        verification, operation, executionFile, undefined, expandReachable, undefined, limits);
      annotateMissingWatches(evidence, bindingResult, paths);
      return { ...evidence, watchNames };
    }
    const feedback = await bindPackedFeedback(viewer, result, operation);
    if (feedback) {
      const packedBindings = new Map(bindingResult.packedBindings);
      packedBindings.set(trace.root, feedback);
      bindingResult = { ...bindingResult, packedBindings };
    }
    const driveHistory = delayedDriveHistory(trace, bindingResult.bindings, viewer.meta.scale);
    const observations = (anchor?: string, start = historyStart) =>
      readTraceObservations(
        viewer.backend,
        viewer.meta,
        bindingResult.bindings,
        tick,
        start,
        trace.root,
        traceSignedness(trace),
        operation,
        anchor,
        bindingResult.packedBindings,
        !!limits?.clockSample?.length && result.design instanceof KdbSession && isFsdb(viewer.uri.fsPath),
        driveHistory,
      );
    const context = (evidence: Parameters<typeof traceObservedContext>[2]) =>
      traceObservedContext(
        viewer,
        result,
        evidence,
        bindingResult,
        verification,
        operation,
        executionFile,
        undefined,
        expandReachable,
        undefined,
        limits,
      );
    if (limits?.clockSample?.length && limits.changeOrder === undefined && historyStart === "auto") {
      const atCursor = await context(await observations(tick));
      const point = atCursor.context.temporalTrace?.nodes[0];
      if (point?.signal === trace.root && (point.tick === tick || point.sameValueWrite)) return atCursor;
    }
    const evidence = await observations();
    const root = evidence.observations.find(point => point.signal === trace.root);
    const binding = bindingResult.bindings.get(trace.root);
    if (executionFile && (historyStart === "0" || historyStart === "auto") && root?.historyTruncated &&
        binding?.width === 1 && !binding.real && binding.bitOffset === undefined && !result.packedRoot) {
      const cursor = await viewer.backend.request("query", {
        signals: [binding.id], start: tick, end: tick, limit: 2,
      });
      const point = cursor[binding.id]?.events.at(-1);
      if (point && (point[1].toLowerCase() === "x" || limits?.changeOrder !== undefined)) {
        const start = recentHistoryStart(point[0], driveHistory?.minimumTicks);
        if (start && BigInt(start) > BigInt(evidence.historyStart)) {
          const recent = await observations(undefined, start);
          return context({
            ...recent, automaticSearchLimited: true, focusedHistory: { requestedStart: historyStart, start },
          });
        }
      }
    }
    const replayAfterHistory =
      historyStart === "auto" &&
      executionFile &&
      result.design instanceof KdbSession &&
      isFsdb(viewer.uri.fsPath) &&
      verification?.status !== "mismatched" &&
      BigInt(evidence.historyEnd) < BigInt(tick);
    if (replayAfterHistory && limits?.changeOrder !== undefined)
      return context(await observations(tick));
    const original = await context(evidence);
    if (replayAfterHistory) {
      const recording = original.execution;
      if (recording?.observationCoverage?.status === "complete") {
        const changes = recording.events.filter(
          ({ kind, tick }) =>
            kind === "signal-value-changed" &&
            BigInt(tick) > BigInt(evidence.historyEnd),
        );
        const latest = changes.findLast(
          ({ tick }, index) => changes[index - 1]?.tick === tick,
        )?.tick;
        if (latest) {
          const centered = await context(await observations(latest));
          if (
            centered.context.temporalTrace?.nodes.some(
              (node) =>
                node.signal === trace.root && node.restoredFromCallbacks,
            )
          )
            return centered;
        }
      }
    }
    const anchor = original.cursorWrite?.tick;
    if (
      historyStart !== "auto" ||
      !anchor ||
      BigInt(anchor) <= BigInt(evidence.historyEnd)
    )
      return original;
    const centered = await context(await observations(anchor));
    return centered.context.temporalTrace?.nodes[0]?.sameValueWrite
      ? centered
      : original;
  }

  function verifyWaveTrace(viewer: V, result: WaveTraceResult) {
    if (!result.buildManifest) return undefined;
    return verifyTraceBuild(
      result.buildManifest,
      viewer.uri.fsPath,
      result.trace.compilation,
      new Map(
        host.workspace.textDocuments
          .filter(
            (document) => document.uri.scheme === "file" && document.isDirty,
          )
          .map((document) => [document.uri.fsPath, document.getText()]),
      ),
      result.trace.simulationProject?.limitations,
      result.design.verilatorArtifacts,
    );
  }

  async function traceLiveContext(
    viewer: V,
    result: WaveTraceResult,
    live: LiveTraceSession,
    operation: AbortSignal,
    historyStart?: string,
    executionFile?: string,
    expandReachable?: boolean,
    limits?: TemporalLimits,
    tick?: string,
    rangeStart?: string,
  ) {
    const automatic = historyStart === "auto";
    if (automatic) historyStart = undefined;
    const bindingResult = await bindTraceObservations(viewer, result, undefined, operation);
    const verification = await verifyWaveTrace(viewer, result);
    operation.throwIfAborted();
    if (live !== getLive()) throw Error("The live simulation session changed.");
    if (viewer.disposed || viewer.kdb !== result.design)
      throw Error("The waveform design changed during live trace sampling.");
    const { trace, instance } = result;
    const design = result.design;
    const livePath = (scope: string, name: string) => {
      const full = scope + "." + name;
      if (!(design instanceof VerilatorDesign)) return full;
      return live.sampledPath(
        full,
        design.liveScopeAliases(scope).map((alias) => alias + "." + name),
      );
    };
    const paths = new Map(
      trace.signals.map((node) => [
        node.id,
        livePath(traceSignalScope(node, instance), traceSignalName(node)),
      ]),
    );
    const packedRoot = result.packedRoot;
    const packedBit = tracePackedSelection(result.signal).bit;
    const archive = await live.traceWindow(paths, operation, tick, historyStart);
    const readWindow = (start?: string) => live.observations(
      paths,
      start,
      traceSignedness(trace),
      bindingResult.bindings,
      tick,
      trace.root,
      packedRoot && { width: packedRoot.width, bit: packedBit },
      archive,
    );
    const sampled = selectSampleHistory(readWindow, result, bindingResult,
      automatic ? "auto" : historyStart, limits, rangeStart);
    const buildVerification = verifyLiveTraceBuild(
      result.buildManifest,
      verification,
      live.status().harnessSha256,
      sampled.scale,
      viewer.meta.scale,
      result.design.verilatorArtifacts,
      trace.frontier.some(({ reason }) => reason === "mismatchedDesign"),
    );
    const runtimeMismatches = result.buildManifest?.runtime
      ? await live.runtimeDifferences(result.buildManifest.runtime)
      : undefined;
    operation.throwIfAborted();
    if (live !== getLive()) throw Error("The live simulation session changed.");
    const rootName = result.aggregateRoot?.declaration ?? packedRoot?.declaration ?? declaredSignalName(result.signal.name);
    const rootPath = livePath(instance, rootName);
    const rootObservation = sampled.wholeRoot ?? sampled.observations.find(({ signal }) => signal === trace.root);
    const statementSites = buildVerification?.status === "matched" && !runtimeMismatches?.length &&
      rootObservation?.status === "observed"
      ? nativeStatementSites(trace, trace.root, instance, nativeStatementLayout(rootObservation),
          new Set(host.workspace.textDocuments.flatMap(document =>
            document.uri.scheme === "file" && document.isDirty ? [document.uri.fsPath] : [])))
      : [];
    const { events, coverage: executionCoverage } = live.executionWindow(
      rootPath.slice(0, -(rootName.length + 1)),
      rootName,
      sampled.focusedHistory?.start ?? historyStart ?? sampled.historyStart,
      sampled.tick,
      undefined,
      statementSites,
    );
    const evidence = await traceObservedContext(
      viewer,
      result,
      sampled,
      bindingResult,
      buildVerification,
      operation,
      executionFile,
      live,
      expandReachable,
      runtimeMismatches,
      limits,
    );
    if (live.backend === "vcs") annotateMissingWatches(evidence, bindingResult, paths);
    return {
      ...evidence,
      context: { ...evidence.context, mode: "live" as const, heldSample: sampled.heldSample },
      execution: events,
      executionCoverage,
      liveRoot: { path: rootPath, observation: rootObservation, packed: packedRoot },
      livePaths: paths,
      liveBindings: bindingResult.bindings,
      liveObservations: sampled.observations,
      buildVerification,
    };
  }

  async function traceWaveX(
    viewer: V,
    result: WaveTraceResult,
    evidence: Awaited<ReturnType<typeof traceWaveContext>>,
    operation: AbortSignal,
    verification: Awaited<ReturnType<typeof verifyWaveTrace>>,
    executionFile?: string,
    expandReachable?: boolean,
    limits?: TemporalLimits,
    automaticHistory = true,
  ): Promise<XEvidence | undefined> {
    const { context, execution } = evidence;
    const observed = { ...result.trace, context, execution };
    if (!needsXAnalysis(observed)) return;
    try {
      return await reportXCauses(viewer, observed, context.tick, operation, false, "transition", async tick => {
        const start = executionFile ? String(viewer.meta.start) : "auto";
        const prior = await traceWaveContext(
          viewer, result, tick, start, verification, undefined, operation, executionFile, expandReachable, limits,
        );
        return { ...result.trace, context: prior.context, execution: prior.execution };
      }, automaticHistory);
    } catch (error) {
      operation.throwIfAborted();
      const reason = error instanceof Error ? error.message : String(error);
      return { causes: [], gaps: [`X source analysis failed: ${reason}`] };
    }
  }

  return { traceWaveContext, verifyWaveTrace, traceLiveContext, traceWaveX };
}

export type AnalysisContext<V extends AnalysisView> = ReturnType<
  typeof createAnalysisContext<V>
>;
export type LiveContext = Awaited<
  ReturnType<AnalysisContext<AnalysisView>["traceLiveContext"]>
>;
