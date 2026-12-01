// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { isFsdb } from "./backend-selection";
import { KdbSession } from "./kdb";
import { declaredSignalName, traceSignalScope } from "./rtl-trace";
import { readTraceObservations, tracePackedSelection } from "./rtl-trace-observations";
import { type TemporalLimits } from "./rtl-trace-candidates";
import { LiveTraceSession } from "./rtl-live-trace";
import { nativeStatementLayout, nativeStatementSites } from "./rtl-execution";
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
import type { AnalysisBindings, TraceBindings } from "./wave-analysis-bindings";
import type { AnalysisObservations } from "./wave-analysis-observations";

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
  ) {
    const { trace } = result;
    bindingResult ??= await bindTraceObservations(viewer, result, undefined, operation);
    const observations = (anchor?: string) =>
      readTraceObservations(
        viewer.backend,
        viewer.meta,
        bindingResult.bindings,
        tick,
        historyStart,
        trace.root,
        traceSignedness(trace),
        operation,
        anchor,
        bindingResult.packedBindings,
        !!limits?.clockSample?.length && result.design instanceof KdbSession && isFsdb(viewer.uri.fsPath),
      );
    const context = (
      evidence: Awaited<ReturnType<typeof readTraceObservations>>,
    ) =>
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
  ) {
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
        livePath(traceSignalScope(node, instance), node.name),
      ]),
    );
    const packedRoot = result.packedRoot;
    const packedBit = tracePackedSelection(result.signal).bit;
    const sampled = live.observations(
      paths,
      historyStart,
      traceSignedness(trace),
      bindingResult.bindings,
      tick,
      trace.root,
      packedRoot && packedBit !== undefined ? { width: packedRoot.width, bit: packedBit } : undefined,
    );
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
      historyStart ?? sampled.historyStart,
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
    return {
      ...evidence,
      context: { ...evidence.context, mode: "live" as const },
      execution: events,
      executionCoverage,
      buildVerification,
    };
  }

  return { traceWaveContext, verifyWaveTrace, traceLiveContext };
}

export type AnalysisContext<V extends AnalysisView> = ReturnType<
  typeof createAnalysisContext<V>
>;
export type LiveContext = Awaited<
  ReturnType<AnalysisContext<AnalysisView>["traceLiveContext"]>
>;
