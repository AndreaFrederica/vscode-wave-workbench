// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isFsdb } from "./backend-selection";
import * as WaveSignal from "./shared/signals";
import { KdbSession } from "./kdb";
import { VerilatorDesign } from "./verilator";
import { declaredSignalName, traceSignalScope } from "./rtl-trace";
import { readTraceObservations } from "./rtl-trace-observations";
import { sliceTraceBits } from "./rtl-trace-values";
import { coordinateEndpoint, packedCoordinatesAtOffset } from "./wave-compare-project";
import { traceRuntimeInputs } from "./rtl-runtime-inputs";
import {
  buildTemporalTrace,
  temporalTransitionKey,
  traceAssignmentCandidates,
  traceCursorWriters,
  type ObservedTraceWord,
  type RecordedOperandHistory,
  type RecordedCursorWrite,
  type RecordedWriter,
  type RecordedWordAttribution,
  type RecordedValueCallbacks,
  type RecordedTraceField,
  type TemporalLimits,
} from "./rtl-trace-candidates";
import {
  annotateRecordedValueChanges,
  attachRecordedTaskTransfers,
  reconcileRecordedWordHistory,
  correlateExecutionTransitions,
  ExecutionRecordingIdentityError,
  linkExecutionAssignments,
  matchRecordedModportComponents,
  matchNativeStatementWrites,
  nativeStatementLayout,
  nativeStatementSites,
  preserveDumpedTransitionEvidence,
  readExecutionEvidenceBatch,
  reachedWriteEvents,
  recordedCursorWrite,
  recordedProcessEntries,
  recordedOperandHistory,
  recordedWriters,
  resolveStatementTargets,
  nativeOperandSamples,
  prepareLiveWriteTrace,
  restoreLiveCommitHistory,
  restoreLiveSignalHistory,
  restoreRecordedSignalHistory,
} from "./rtl-execution";
import {
  LIVE_EXECUTION_BUFFER_LIMIT,
  LiveTraceSession,
  matchLiveExecution,
} from "./rtl-live-trace";
import {
  type verifyLiveTraceBuild,
  type verifyTraceBuild,
} from "./rtl-build-verification";

import type {
  AnalysisView,
  GetLiveTrace,
  TraceHost,
} from "./wave-analysis-types";
import type { WaveTraceResult } from "./wave-analysis-projects";
import type { AnalysisBindings, TraceBindings } from "./wave-analysis-bindings";

export function createAnalysisObservations<V extends AnalysisView>(
  host: TraceHost,
  getLive: GetLiveTrace,
  bindings: Pick<
    AnalysisBindings<V>,
    | "withElaboratedPackedRanges"
    | "bindObservedTraceWords"
    | "readTraceFields"
  >,
) {
  const {
    withElaboratedPackedRanges,
    bindObservedTraceWords,
    readTraceFields,
  } = bindings;

  async function traceObservedContext(
    viewer: V,
    result: WaveTraceResult,
    evidence: Awaited<ReturnType<typeof readTraceObservations>>,
    { bindings, issues, packedRanges, packedBindings }: TraceBindings,
    verification?:
      | Awaited<ReturnType<typeof verifyTraceBuild>>
      | ReturnType<typeof verifyLiveTraceBuild>,
    operation?: AbortSignal,
    executionFile?: string,
    live?: LiveTraceSession,
    expandReachable?: boolean,
    runtimeMismatches?: string[],
    limits?: TemporalLimits,
  ) {
    const { design, instance, signal } = result;
    const trace = withElaboratedPackedRanges(result.trace, packedRanges);
    function buildObservedTrace(
      ...args: Parameters<typeof buildTemporalTrace>
    ) {
      const [trace, evidence, ...options] = args;
      return buildTemporalTrace(
        trace,
        {
          ...evidence,
          bindingIssues: issues,
          externalPliCallbacks: !!verification?.vcsPli?.length,
        },
        ...options,
      );
    }
    const waveformBindings = new Map(bindings);
    const mismatched =
      verification?.status === "mismatched" ||
      trace.frontier.some(
        ({ reason }) => reason === "unverifiedVcsParameterPath",
      );
    const verifiedLive = !!live && verification &&
      "executionReplayEligible" in verification &&
      verification.executionReplayEligible && !runtimeMismatches?.length;
    const readRecording = executionFile && (!live || verifiedLive);
    const readLive = verifiedLive && !executionFile &&
      (design instanceof KdbSession || design instanceof VerilatorDesign);
    let temporalTrace = mismatched
      ? undefined
      : buildObservedTrace(
          trace,
          evidence,
          undefined,
          expandReachable,
          undefined,
          limits,
        );
    let words: ObservedTraceWord[] | undefined;
    const initialWordReads = temporalTrace?.wordReads ?? [];
    if (!live && temporalTrace?.wordReads?.length) {
      const extra = await bindObservedTraceWords(
        viewer,
        result,
        temporalTrace.wordReads,
        operation,
      );
      if (extra.words.length) {
        for (const [id, binding] of extra.bindings)
          waveformBindings.set(id, binding);
        const sampledWords = await readTraceObservations(
          viewer.backend,
          viewer.meta,
          extra.bindings,
          evidence.historyEnd,
          evidence.historyStart,
          undefined,
          undefined,
          operation,
        );
        words = extra.words;
        evidence = {
          ...evidence,
          observations: [
            ...evidence.observations,
            ...sampledWords.observations,
          ],
        };
        temporalTrace = buildObservedTrace(
          trace,
          evidence,
          undefined,
          expandReachable,
          undefined,
          limits,
          words,
        );
      }
    }
    let fields: RecordedTraceField[] | undefined;
    let waveformStructFields: number[] | undefined;
    if (!live && temporalTrace) {
      const observedFields = await readTraceFields(
        viewer,
        trace,
        result,
        temporalTrace,
        evidence,
        executionFile,
        operation,
      );
      if (observedFields.fields.length) {
        fields = observedFields.fields;
        if (observedFields.bindings.size) waveformStructFields = [...observedFields.bindings.keys()];
        for (const [id, binding] of observedFields.bindings)
          waveformBindings.set(id, binding);
        evidence = {
          ...evidence,
          observations: [...evidence.observations, ...observedFields.observations],
        };
        temporalTrace = buildObservedTrace(
          trace,
          evidence,
          undefined,
          expandReachable,
          undefined,
          limits,
          words,
          fields,
        );
        const priorWords = new Set(
          words?.map(({ array, index }) => array + ":" + index),
        );
        if (
          temporalTrace.wordReads?.some(
            ({ signal, index }) => !priorWords.has(signal + ":" + index),
          )
        ) {
          const extra = await bindObservedTraceWords(
            viewer,
            result,
            [...initialWordReads, ...temporalTrace.wordReads],
            operation,
          );
          if (extra.words.length) {
            for (const [id, binding] of extra.bindings)
              waveformBindings.set(id, binding);
            const samples = await readTraceObservations(
              viewer.backend,
              viewer.meta,
              extra.bindings,
              evidence.historyEnd,
              evidence.historyStart,
              undefined,
              undefined,
              operation,
            );
            const priorIds = new Set(words?.map(({ id }) => id));
            words = extra.words;
            evidence = {
              ...evidence,
              observations: [
                ...evidence.observations.filter(
                  ({ signal }) => !priorIds.has(signal),
                ),
                ...samples.observations,
              ],
            };
            temporalTrace = buildObservedTrace(
              trace,
              evidence,
              undefined,
              expandReachable,
              undefined,
              limits,
              words,
              fields,
            );
          }
        }
      }
    }
    const rootIndex = trace.signals.find(
      ({ id }) => id === trace.root,
    )?.selectedElement;
    const rootSignal = result.aggregateRoot?.declaration ?? result.packedRoot?.declaration ?? declaredSignalName(signal.name);
    const rootWord: ObservedTraceWord | undefined =
      rootIndex === undefined || live || !(design instanceof KdbSession)
        ? undefined
        : {
            id: trace.root,
            array: trace.root,
            index: String(rootIndex),
            name: rootSignal,
            instance,
          };
    const replayWords = rootWord ? [rootWord, ...(words ?? [])] : words;
    const wordChanges = new Map<
      number,
      NonNullable<ReturnType<typeof reconcileRecordedWordHistory>>["changes"]
    >();
    if (!live && executionFile && temporalTrace && replayWords?.length) {
      const observations = new Map(
        evidence.observations.map((item) => [item.signal, item]),
      );
      const recordings = await readExecutionEvidenceBatch(
        executionFile,
        viewer.uri.fsPath,
        evidence.scale,
        replayWords.map(({ instance, name: signal }) => ({ instance, signal })),
        viewer.meta.start,
        evidence.historyEnd,
        256,
        operation,
      );
      for (const [index, recording] of recordings.entries()) {
        const observation = observations.get(replayWords[index].id);
        if (!observation) continue;
        const refined = reconcileRecordedWordHistory(
          observation,
          recording,
          evidence.historyStart,
          evidence.historyEnd,
        );
        if (!refined) continue;
        const cursorSamples = observation.cursorSamples;
        observations.set(observation.signal, {
          ...observation,
          history: refined.history,
          ...(cursorSamples &&
            !cursorSamples.truncated && {
              cursorSamples: {
                ...cursorSamples,
                events: refined.history.filter(
                  ({ tick }) => tick === evidence.tick,
                ),
              },
            }),
        });
        wordChanges.set(observation.signal, refined.changes);
      }
      if (wordChanges.size) {
        evidence = { ...evidence, observations: [...observations.values()] };
        temporalTrace = buildObservedTrace(
          trace,
          evidence,
          undefined,
          expandReachable,
          undefined,
          limits,
          words,
          fields,
        );
      }
    }
    const sampled = new Set(
      readRecording || readLive
        ? evidence.observations.flatMap(({ signal, history, status }) =>
            history.length || (readLive && status === "observed") ? [signal] : [],
          )
        : [],
    );
    if (readRecording && temporalTrace) {
      for (const assignment of trace.assignments) {
        const captureTriggers = limits?.clockSample?.length && assignment.targets.includes(trace.root);
        const captureControls = captureTriggers &&
          (assignment.waitPredicates?.length || assignment.inputs.some(input => input.triggerQualifier));
        for (const input of assignment.inputs) {
          if (!input.hierarchical && (input.kind === "data" || captureTriggers && input.kind === "trigger" ||
              captureControls && input.kind === "control")) sampled.add(input.signal);
        }
      }
    }
    const selected: {
      id: number;
      instance: string;
      signal: string;
      word?: ObservedTraceWord;
    }[] = [
      { id: trace.root, instance, signal: rootSignal },
      ...trace.signals
        .flatMap((entry) =>
          entry.id !== trace.root && sampled.has(entry.id) && entry.instance
            ? [{ id: entry.id, instance: live && !executionFile
                ? traceSignalScope(entry) : entry.instance, signal: entry.name }]
            : [],
        )
        .sort((left, right) => left.id - right.id),
      ...(!live
        ? (words ?? []).map((word) => ({
            id: word.id,
            instance: word.instance,
            signal: word.name,
            word,
          }))
        : []),
    ];
    const dirtySources = new Set(
      host.workspace.textDocuments.flatMap((document) =>
        document.uri.scheme === "file" && document.isDirty
          ? [document.uri.fsPath]
          : [],
      ),
    );
    const statementSites = selected.map(({ id, instance, word }) => {
      if (word || mismatched || verification?.status !== "matched") return [];
      const observation = evidence.wholeRoot?.signal === id
        ? evidence.wholeRoot : evidence.observations.find(({ signal }) => signal === id);
      return observation?.status === "observed"
        ? nativeStatementSites(trace, id, instance, nativeStatementLayout(observation), dirtySources)
        : [];
    });
    let replayIdentityMismatch = false;
    const [execution, ...upstream] = readRecording
      ? await readExecutionEvidenceBatch(
          executionFile,
          viewer.uri.fsPath,
          evidence.scale,
          selected.map(({ instance, signal }, index) => ({
            instance, signal, ...(statementSites[index].length ? { statementSites: statementSites[index] } : {}),
          })),
          evidence.historyStart,
          evidence.tick,
          live ? LIVE_EXECUTION_BUFFER_LIMIT : undefined,
          operation,
        ).catch((error: unknown) => {
          if (!live || !(error instanceof ExecutionRecordingIdentityError))
            throw error;
          replayIdentityMismatch = true;
          return [];
        })
      : [];
    operation?.throwIfAborted();
    if (live && live !== getLive())
      throw Error("The live simulation session changed.");
    if (viewer.disposed || viewer.kdb !== design)
      throw Error("The waveform design changed during trace sampling.");
    const replayMatch =
      live && executionFile
        ? {
            status: execution
              ? matchLiveExecution(
                  execution,
                  live.executionWindow(
                    instance,
                    selected[0].signal,
                    evidence.historyStart,
                    evidence.tick,
                    LIVE_EXECUTION_BUFFER_LIMIT,
                    statementSites[0],
                  ),
                  true,
                )
              : replayIdentityMismatch
                ? ("recordingIdentityMismatch" as const)
                : runtimeMismatches?.length
                  ? ("runtimeInputsDiffer" as const)
                  : ("buildUnverified" as const),
            upstream: upstream.flatMap((recording, index) => {
              if (
                !recording.coverage.declared &&
                !recording.observationCoverage
              )
                return [];
              const { id, instance, signal } = selected[index + 1];
              return [
                {
                  id,
                  instance,
                  signal,
                  status: matchLiveExecution(
                    recording,
                    live.executionWindow(
                      instance,
                      signal,
                      evidence.historyStart,
                      evidence.tick,
                      LIVE_EXECUTION_BUFFER_LIMIT,
                      statementSites[index + 1],
                    ),
                    false,
                  ),
                },
              ];
            }),
          }
        : undefined;
    if (executionFile && verification?.status === "matched" && !mismatched) {
      const recordings = [execution, ...upstream];
      const operandSamples = new Map(recordings.flatMap((recording, index) => {
        const target = selected[index];
        if (!target || target.word || recording?.waveformMatch !== "verified" ||
            recording.observationCoverage?.status !== "complete") return [];
        const observation = evidence.observations.find(({ signal }) => signal === target.id);
        const read = nativeOperandSamples(observation, recording.events);
        return read ? [[target.id, read] as const] : [];
      }));
      for (const [index, recording] of recordings.entries()) {
        const target = selected[index];
        if (!recording || !target || target.word) continue;
        const observation = evidence.wholeRoot?.signal === target.id
          ? evidence.wholeRoot : evidence.observations.find(({ signal }) => signal === target.id);
        if (observation?.status === "observed" && recording.waveformMatch === "verified")
          resolveStatementTargets(trace, recording.events, target.id, nativeStatementLayout(observation),
            dirname(executionFile), dirtySources, (id, tick) => operandSamples.get(id)?.(tick));
      }
    }
    const executionAssignments =
      execution &&
      !mismatched &&
      (!replayMatch || replayMatch.status === "matched")
        ? linkExecutionAssignments(
            trace,
            execution,
            dirtySources,
            trace.root,
            rootWord,
          )
        : undefined;
    const processEntries = limits?.clockSample?.length && design instanceof KdbSession &&
      execution && executionAssignments ? recordedProcessEntries(execution, executionAssignments) : undefined;
    const upstreamRecordings = upstream.flatMap((recording, index) => {
      if (
        !recording.coverage.declared &&
        !recording.observationCoverage &&
        !recording.events.some((event) => event.kind === "signal-value-changed")
      )
        return [];
      const target = selected[index + 1];
      const { id, instance, signal } = target;
      if (
        replayMatch &&
        replayMatch.upstream.find((entry) => entry.id === id)?.status !==
          "matched"
      )
        return [];
      return [
        {
          id,
          instance,
          signal,
          word: target.word !== undefined,
          recording,
          assignments: linkExecutionAssignments(
            trace,
            recording,
            dirtySources,
            id,
            target.word,
          ),
        },
      ];
    });
    const waveformEvidence = evidence;
    let liveWriterCount: number | undefined;
    let liveCursorWrite: RecordedCursorWrite | undefined;
    if (readLive && live && temporalTrace) {
      const streams = new Map(selected.flatMap((target, index) => {
        const { id, instance, signal } = target;
        const full = instance + "." + signal;
        const livePath = design instanceof VerilatorDesign
          ? live.sampledPath(full, design.liveScopeAliases(instance).map((scope) => scope + "." + signal))
          : full;
        const scope = livePath.slice(0, -(signal.length + 1));
        const probes = live.compiledWriteProbes(scope, signal);
        const { events, coverage } = live.executionWindow(
          scope, signal, evidence.historyStart, evidence.tick, LIVE_EXECUTION_BUFFER_LIMIT,
          statementSites[index],
        );
        return (probes?.size || coverage.valueChangeEvents) && !coverage.missingOrdinals &&
          !coverage.olderEventsDiscarded && !coverage.responseOmitted
          ? [[id, { events, scope, probes, callbacks: coverage.valueChangeEvents,
              statementScope: coverage.statementScope }] as const] : [];
      }));
      const prepared = (await Promise.all(selected.filter(({ id }) => streams.has(id)).map(async (target) => {
        const { events, scope, probes } = streams.get(target.id)!;
        const sampled = design instanceof VerilatorDesign && probes
          ? { probes, statements: await design.executionStatements(scope, target.signal, target.instance) }
          : undefined;
        return [target.id, await prepareLiveWriteTrace(
          trace, { ...target, instance: scope }, events, waveformEvidence, dirtySources, sampled,
          design instanceof KdbSession ? probes : undefined,
        )] as const;
      }))).flatMap(([id, entry]) => entry ? [[id, entry] as const] : []);
      const restored = restoreLiveSignalHistory(evidence, new Map([...streams].flatMap(([id, stream]) =>
        stream.callbacks ? [[id, stream.events] as const] : [])));
      const expanded = restoreLiveCommitHistory(restored ?? evidence, new Map(prepared.flatMap(([id, entry]) =>
        entry.expansion ? [[id, entry.expansion] as const] : [])));
      if (limits?.changeOrder === undefined)
        liveCursorWrite = prepared.find(([id]) => id === trace.root)?.[1].cursorWrite;
      const refined = expanded ?? restored;
      const liveCallbacks = new Map<number, Map<string, { ordinal: number; value: string }[]>>();
      for (const [id, { events, callbacks }] of streams) {
        if (!callbacks) continue;
        const slots = new Map<string, { ordinal: number; value: string }[]>();
        for (const { kind, tick, ordinal, value } of events) {
          if (kind !== "signal-value-changed" || value === undefined) continue;
          const changes = slots.get(tick) ?? [];
          changes.push({ ordinal, value });
          slots.set(tick, changes);
        }
        liveCallbacks.set(id, slots);
      }
      evidence = refined ?? evidence;
      const liveEvidence = {
        ...evidence,
        recordedValueCallbacks: (id: number, tick: string) => {
          const slots = liveCallbacks.get(id);
          return slots && (slots.get(tick) ?? []);
        },
      };
      const liveOperands = new Map(prepared.map(([id, entry]) => [id, entry.operandHistory]));
      const liveOperandHistory: RecordedOperandHistory = (id, tick, ordinal, value, bit) =>
        liveOperands.get(id)?.(tick, ordinal, value, bit);
      if (refined || liveCursorWrite || liveCallbacks.size) {
        temporalTrace = buildObservedTrace(
          trace, liveEvidence, undefined, expandReachable, liveOperandHistory, limits,
          undefined, undefined, liveCursorWrite,
        );
      }
      let writers = new Map<string, RecordedWriter | RecordedWordAttribution>();
      let callbacks = new Map<string, number>();
      let expandedPoints = new Set<string>();
      for (let pass = 0; pass < 8; pass++) {
        operation?.throwIfAborted();
        const graph = temporalTrace;
        const points = new Set(graph.nodes.filter(({ sampleOnly }) => !sampleOnly)
          .map(({ signal }) => signal));
        const matches = prepared.flatMap(([id, entry]) => points.has(id) ? [entry.match(graph)] : []);
        const nextWriters = new Map(matches.flatMap(({ writers }) => [...writers]));
        callbacks = new Map(matches.flatMap(({ callbacks }) => [...callbacks]));
        expandedPoints = new Set(matches.flatMap(({ expanded }) => [...expanded]));
        if ([...nextWriters.keys()].every((key) => writers.has(key))) break;
        writers = new Map([...writers, ...nextWriters]);
        temporalTrace = buildObservedTrace(
          trace, liveEvidence, writers, expandReachable, liveOperandHistory, limits,
          undefined, undefined, liveCursorWrite,
        );
      }
      liveWriterCount = 0;
      for (const node of temporalTrace.nodes) {
        const key = temporalTransitionKey(node);
        const ordinal = callbacks.get(key);
        if (ordinal !== undefined) node.valueChangeOrdinal = ordinal;
        if (expandedPoints.has(key)) node.restoredFromCommits = true;
        if (node.recordedWriter || node.recordedWordWriters?.length) liveWriterCount++;
      }
      if (verification?.status === "matched") {
        const sourceDirectory = live.runtimeInputs().workingDirectory;
        const operandSamples = new Map([...streams].flatMap(([id, stream]) => {
          if (!stream.callbacks) return [];
          const observation = evidence.observations.find(({ signal }) => signal === id);
          const read = nativeOperandSamples(observation, stream.events);
          return read ? [[id, read] as const] : [];
        }));
        for (const [id, stream] of streams) {
          if (!stream.statementScope) continue;
          const whole = evidence.wholeRoot?.signal === id
            ? evidence.wholeRoot : evidence.observations.find(({ signal }) => signal === id);
          if (whole?.status !== "observed") continue;
          const layout = nativeStatementLayout(whole);
          if (!layout) continue;
          const events = stream.events.map((event) => ({ ...event }));
          resolveStatementTargets(trace, events, id, layout, sourceDirectory, dirtySources,
            (signal, tick) => operandSamples.get(signal)?.(tick));
          const { matches, changes } = matchNativeStatementWrites(events, whole);
          for (const node of temporalTrace.nodes) {
            if (node.signal !== id || node.initialSample || node.sampleOnly ||
                node.executionOnly || node.recordedWriter) continue;
            const slot = changes.get(node.tick);
            if (!slot) continue;
            const bit = node.bit;
            const project = (value: string) => bit === undefined
              ? value : sliceTraceBits(value, layout, bit, bit);
            let previous = project(slot.before);
            const projected = slot.callbacks.flatMap(({ ordinal, value }) => {
              const next = project(value);
              const changed = next !== undefined && next !== previous;
              previous = next;
              return changed ? [{ ordinal, value: next }] : [];
            });
            const callback = projected[(node.orderAtTick ?? 1) - 1];
            if (!callback || callback.value !== node.value) continue;
            node.valueChangeOrdinal = callback.ordinal;
            const writer = matches.get(callback.ordinal);
            if (writer) {
              node.nativeStatementWrite = writer;
              liveWriterCount++;
            }
          }
        }
      }
      annotateRecordedValueChanges(temporalTrace, []);
    }
    const recordings = new Map([
      ...(execution ? [[trace.root, execution] as const] : []),
      ...upstreamRecordings.map(
        ({ id, recording }) => [id, recording] as const,
      ),
    ]);
    const valueCallbackCache = new Map<
      number,
      Map<string, { ordinal: number; value: string }[]>
    >();
    const recordedValueCallbacks: RecordedValueCallbacks = (id, tick) => {
      const recording = recordings.get(id);
      if (
        !recording ||
        recording.waveformMatch !== "verified" ||
        recording.observationCoverage?.status !== "complete" ||
        recording.truncated ||
        BigInt(tick) < BigInt(recording.start) ||
        BigInt(tick) > BigInt(recording.end)
      )
        return;
      let byTick = valueCallbackCache.get(id);
      if (!byTick) {
        byTick = new Map();
        for (const event of recording.events) {
          if (
            event.kind !== "signal-value-changed" ||
            event.value === undefined
          )
            continue;
          const slot = byTick.get(event.tick) ?? [];
          slot.push({ ordinal: event.ordinal, value: event.value });
          byTick.set(event.tick, slot);
        }
        valueCallbackCache.set(id, byTick);
      }
      return byTick.get(tick) ?? [];
    };
    const canRestoreHistory = live
      ? replayMatch?.status === "matched"
      : isFsdb(viewer.uri.fsPath);
    if (
      canRestoreHistory &&
      temporalTrace &&
      execution &&
      design instanceof KdbSession
    ) {
      const restored = restoreRecordedSignalHistory(
        evidence,
        new Map(
          [...recordings].filter(
            ([id]) => bindings.has(id) && id !== rootWord?.id,
          ),
        ),
      );
      if (restored) {
        evidence = restored;
        temporalTrace = buildObservedTrace(
          trace,
          evidence,
          undefined,
          expandReachable,
          undefined,
          limits,
          words,
          fields,
        );
      }
    }
    const compare = (
      graph: NonNullable<typeof temporalTrace>,
      samples = evidence,
    ) => {
      const reached = new Map<number, Set<number | undefined>>();
      for (const point of graph.nodes) {
        if (
          point.signal === trace.root ||
          (point.sampleOnly && point.operandEvaluationOrdinal === undefined)
        )
          continue;
        const bits = reached.get(point.signal) ?? new Set<number | undefined>();
        bits.add(point.bit);
        reached.set(point.signal, bits);
      }
      return {
        root:
          execution && executionAssignments
            ? correlateExecutionTransitions(
                trace.root,
                samples,
                graph,
                execution,
                executionAssignments,
                { word: rootWord !== undefined },
              )
            : undefined,
        upstream: upstreamRecordings.flatMap((entry) =>
          [...(reached.get(entry.id) ?? [])].map((bit) => ({
            ...entry,
            bit,
            transitions: correlateExecutionTransitions(
              entry.id,
              samples,
              graph,
              entry.recording,
              entry.assignments,
              { compareCursor: false, bit, word: entry.word },
            ),
          })),
        ),
      };
    };
    const operandHistories = new Map(
      upstreamRecordings.flatMap(({ id, recording, assignments }) => {
        const resolve = recordedOperandHistory(
          recording,
          assignments,
          dirtySources,
        );
        return resolve ? [[id, resolve] as const] : [];
      }),
    );
    if (execution && executionAssignments && !rootWord) {
      const resolve = recordedOperandHistory(execution, executionAssignments, dirtySources);
      if (resolve) operandHistories.set(trace.root, resolve);
    }
    const operandHistory: RecordedOperandHistory = (
      id,
      tick,
      ordinal,
      value,
      bit,
    ) => operandHistories.get(id)?.(tick, ordinal, value, bit);
    const cursorWrite =
      execution && executionAssignments && (limits?.changeOrder === undefined || limits?.clockSample?.length)
        ? recordedCursorWrite(
            trace,
            evidence,
            execution,
            executionAssignments,
            dirtySources,
            !!limits?.clockSample?.length,
          )
        : liveCursorWrite;
    const callbackDriven =
      execution &&
      trace.assignments.some(
        ({ delayFreeContinuous }) => delayFreeContinuous,
      ) &&
      [execution, ...upstreamRecordings.map(({ recording }) => recording)].some(
        ({ observationCoverage }) => observationCoverage?.status === "complete",
      );
    if (
      temporalTrace &&
      (callbackDriven ||
        (execution && cursorWrite &&
          BigInt(cursorWrite.tick) <= BigInt(evidence.historyEnd)))
    )
      temporalTrace = buildObservedTrace(
        trace,
        { ...evidence, recordedValueCallbacks, recordedProcessEntries: processEntries },
        undefined,
        expandReachable,
        operandHistory,
        limits,
        words,
        fields,
        cursorWrite,
      );
    let comparisons =
      temporalTrace && execution ? compare(temporalTrace) : undefined;
    if (temporalTrace && comparisons && execution) {
      const attributed = new Map() as ReturnType<typeof recordedWriters>;
      const components = new Map() as ReturnType<
        typeof matchRecordedModportComponents
      >;
      const canMatchComponents =
        design instanceof KdbSession &&
        !mismatched &&
        (!live || replayMatch?.status === "matched") &&
        trace.assignments.some(
          ({ overlappingModportWrite }) => overlappingModportWrite,
        );
      const maxPasses = 8;
      for (let pass = 0; ; pass++) {
        operation?.throwIfAborted();
        const writers = recordedWriters(
          temporalTrace,
          comparisons.root ?? [],
          execution.events,
          dirtySources,
          executionAssignments,
          execution.coverage.declared?.start,
          rootWord?.id,
        );
        for (const {
          transitions,
          recording,
          assignments,
        } of comparisons.upstream)
          for (const [key, writer] of recordedWriters(
            temporalTrace,
            transitions,
            recording.events,
            dirtySources,
            assignments,
            recording.coverage.declared?.start,
          ))
            writers.set(key, writer);
        const nextComponents = canMatchComponents
          ? matchRecordedModportComponents(
              trace,
              evidence,
              temporalTrace,
              [
                ...(comparisons.root ?? []),
                ...comparisons.upstream.flatMap(
                  ({ transitions }) => transitions,
                ),
              ],
              recordings,
              dirtySources,
            )
          : undefined;
        if (
          [...writers.keys()].every((key) => attributed.has(key)) &&
          (!nextComponents ||
            [...nextComponents.keys()].every((key) => components.has(key)))
        )
          break;
        if (pass === maxPasses) {
          temporalTrace.coverage.status = "partial";
          temporalTrace.coverage.reasons.push("recordedAttributionBudget");
          break;
        }
        for (const [key, writer] of writers) attributed.set(key, writer);
        for (const [key, component] of nextComponents ?? [])
          components.set(key, component);
        temporalTrace = buildObservedTrace(
          trace,
          { ...evidence, recordedValueCallbacks, recordedProcessEntries: processEntries },
          attributed,
          expandReachable,
          operandHistory,
          limits,
          words,
          fields,
          cursorWrite,
          components,
        );
        comparisons = compare(temporalTrace);
      }
      if (evidence !== waveformEvidence) {
        const dumped = compare(temporalTrace, waveformEvidence);
        if (comparisons.root && dumped.root)
          comparisons.root = preserveDumpedTransitionEvidence(
            comparisons.root,
            dumped.root,
          );
        const replayed = new Map(
          comparisons.upstream.map((entry) => [
            entry.id + ":" + (entry.bit ?? "*"),
            entry.transitions,
          ]),
        );
        comparisons.upstream = dumped.upstream.map((entry) => ({
          ...entry,
          transitions: preserveDumpedTransitionEvidence(
            replayed.get(entry.id + ":" + (entry.bit ?? "*")) ?? [],
            entry.transitions,
          ),
        }));
      }
      annotateRecordedValueChanges(temporalTrace, [
        ...(comparisons.root ?? []),
        ...comparisons.upstream.flatMap(({ transitions }) => transitions),
      ]);
      const nativeWrites = new Map<number, ReturnType<typeof matchNativeStatementWrites>>();
      for (const node of temporalTrace.nodes) {
        if (node.valueChangeOrdinal === undefined || node.recordedWriter || !recordings.has(node.signal)) continue;
        if (!nativeWrites.has(node.signal)) {
          const observation = evidence.wholeRoot?.signal === node.signal ? evidence.wholeRoot :
            evidence.observations.find(({ signal }) => signal === node.signal);
          const recording = recordings.get(node.signal)!;
          if (!recording.statementScope || recording.truncated ||
              recording.waveformMatch !== "verified" || recording.observationCoverage?.status !== "complete")
            continue;
          nativeWrites.set(node.signal, matchNativeStatementWrites(recording.events, observation));
        }
        const writer = nativeWrites.get(node.signal)?.matches.get(node.valueChangeOrdinal);
        if (writer) node.nativeStatementWrite = writer;
      }
    }
    if (!live && executionFile && temporalTrace)
      await attachRecordedTaskTransfers(
        executionFile,
        viewer.uri.fsPath,
        evidence.scale,
        evidence.tick,
        trace,
        temporalTrace,
        dirtySources,
        operation,
      );
    if (temporalTrace && wordChanges.size) {
      for (const node of temporalTrace.nodes) {
        if (node.bit !== undefined || node.sampleOnly || node.executionOnly)
          continue;
        const changes = wordChanges.get(node.signal)?.get(node.tick);
        const sample = changes?.[(node.orderAtTick ?? 1) - 1];
        if (sample) node.valueChangeOrdinal = sample.ordinal;
        if (changes && changes.length > 1) node.recordedWordChanges = changes;
      }
      annotateRecordedValueChanges(temporalTrace, []);
    }
    if (temporalTrace) {
      const observations = new Map(
        evidence.observations.map((item) => [item.signal, item]),
      );
      const dumpedWords = new Set(words?.map(({ id }) => id));
      for (const gap of temporalTrace.gaps) {
        const historyCutoff =
          !live &&
          gap.historyCutoff !== undefined &&
          BigInt(gap.historyCutoff) >= BigInt(viewer.meta.start)
            ? gap.historyCutoff
            : undefined;
        if (
          gap.sampleOnly ||
          (historyCutoff === undefined &&
            gap.reason !== "nodeBudget" &&
            gap.reason !== "edgeBudget" &&
            gap.reason !== "staticBudget") ||
          (!bindings.has(gap.signal) && !dumpedWords.has(gap.signal))
        )
          continue;
        const observation = observations.get(gap.signal);
        if (observation?.status !== "observed") continue;
        const binding = bindings.get(gap.signal);
        const path =
          live && binding
            ? binding.scope +
              "." +
              WaveSignal.label({ ...binding, displayName: undefined })
            : observation.waveformSignal;
        const at = {
          tick: historyCutoff ?? gap.tick,
          ...(historyCutoff === undefined
            ? {}
            : { historyStart: "auto" as const }),
          ...(live ? { liveSessionId: live.id } : {}),
          ...(gap.orderAtTick !== undefined &&
          (!live || gap.use?.evidence?.waitResumeCause === "orderedCallbacks")
            ? { changeOrder: gap.orderAtTick }
            : {}),
        };
        if (
          gap.bit === undefined ||
          observation.projected ||
          (observation.width === 1 && !observation.range)
        ) {
          gap.continuation = { signal: path, ...at };
        } else if (
          observation.range &&
          gap.bit >= Math.min(...observation.range) &&
          gap.bit <= Math.max(...observation.range)
        ) {
          gap.continuation = {
            signal: declaredSignalName(path) + "[" + gap.bit + "]",
            ...at,
          };
        }
      }
    }
    const upstreamExecution = comparisons?.upstream
      .filter(({ transitions }) => transitions.length)
      .map(
        ({
          id,
          instance,
          signal,
          bit,
          recording,
          assignments,
          transitions,
        }) => {
          const ordinals = new Set(
            transitions.flatMap(
              ({ callbackOrdinals }) => callbackOrdinals ?? [],
            ),
          );
          const statementEvents = recording.events.filter(
            ({ kind }) => kind === "assignment-entered",
          );
          const writeEvents = reachedWriteEvents(
            recording.events,
            transitions,
            bit,
          );
          for (const { valueChangeOrdinal } of writeEvents)
            if (valueChangeOrdinal !== undefined)
              ordinals.add(valueChangeOrdinal);
          return {
            id,
            instance,
            signal,
            bit,
            coverage: recording.coverage,
            ...(recording.observationCoverage
              ? { observationCoverage: recording.observationCoverage }
              : {}),
            assignments,
            transitions,
            ...(ordinals.size
              ? {
                  callbackEvents: recording.events.filter(({ ordinal }) =>
                    ordinals.has(ordinal),
                  ),
                }
              : {}),
            ...(statementEvents.length ? { statementEvents } : {}),
            ...(writeEvents.length ? { writeEvents } : {}),
          };
        },
      );
    const runtimeInputs =
      verification && !mismatched && result.buildManifest
        ? await traceRuntimeInputs(
            result.buildManifest,
            trace,
            live?.runtimeInputs(),
          )
        : [];
    operation?.throwIfAborted();
    if (live && live !== getLive())
      throw Error("The live simulation session changed.");
    if (viewer.disposed || viewer.kdb !== design)
      throw Error("The waveform design changed during trace sampling.");
    const changeOrder = limits?.changeOrder;
    const selectedNode =
      changeOrder === undefined ? undefined : temporalTrace?.nodes[0];
    const partialRoot = waveformEvidence.partialPackedRoot;
    let partialTransition: { signal: number; tick: string; value: string; orderAtTick: number } | undefined;
    if (changeOrder !== undefined && !selectedNode && partialRoot && !partialRoot.truncated) {
      let previous = partialRoot.initial?.value;
      let order = 0;
      for (const { value } of partialRoot.events) {
        if (previous === undefined || value === undefined) break;
        if (value !== previous && ++order === changeOrder) {
          partialTransition = { signal: trace.root, tick: evidence.tick, value, orderAtTick: order };
          break;
        }
        previous = value;
      }
    }
    if (changeOrder !== undefined && !selectedNode && !partialTransition)
      throw Error(
        "The selected signal change is unavailable at tick " +
          evidence.tick +
          ".",
      );
    const selectedTransition = selectedNode ? {
      signal: selectedNode.signal,
      tick: selectedNode.tick,
      value: selectedNode.value,
      orderAtTick: selectedNode.orderAtTick ?? 1,
    } : partialTransition;
    const { wholeRoot: _wholeRoot, packedFragments: _packedFragments, ...observations } = waveformEvidence;
    const partialPackedSamples = (observations.packedWaveformCoverage ?? []).flatMap(({ signal }) => {
      const fragments = _packedFragments?.get(signal)?.map(({ signal, range, value, recordedSignal,
        cursorSamples }) => ({ signal, range, value, recordedSignal, cursorSamples }));
      return fragments?.length ? [[signal, fragments] as const] : [];
    });
    const recordedFragment = execution && result.packedRoot &&
      (_wholeRoot ?? observations.observations.find(point => point.signal === trace.root && !point.projected));
    const recordedVector = !result.packedRoot && execution?.events.some(event => event.continuousDriverBits) &&
      (_wholeRoot ?? observations.observations.find(point => point.signal === trace.root && point.width > 1));
    const waveformSelections: Record<string, string> = {};
    const waveformCoordinates: Record<string, string> = {};
    const rootBit = waveformEvidence.observations.find(({ signal }) => signal === trace.root)?.bit;
    for (const { signal, bit } of temporalTrace?.nodes ?? []) {
      const key = signal + ":" + (bit ?? "");
      if (signal === trace.root && result.packedRoot && bit === rootBit && bit !== undefined) {
        const { name, dimensions } = result.packedRoot;
        waveformCoordinates[key] = coordinateEndpoint(name, dimensions, [packedCoordinatesAtOffset(dimensions, bit)]);
      }
      const packed = packedBindings.get(signal);
      if (packed && bit !== undefined) {
        const piece = packed.pieces.find(({ offset, signal }) => bit >= offset && bit < offset + signal.width);
        if (!piece) continue;
        if (!packed.struct)
          waveformCoordinates[key] = coordinateEndpoint(packed.name, packed.dimensions,
            [packedCoordinatesAtOffset(packed.dimensions, bit)]);
        const fragment = piece.signal;
        const name = WaveSignal.label({ ...fragment, bitOffset: bit - piece.offset, displayName: undefined });
        waveformSelections[key] = [fragment.scope, name].filter(Boolean).join(".");
        continue;
      }
      const binding = waveformBindings.get(signal);
      if (!binding?.supported) continue;
      const name =
        bit !== undefined &&
        binding.bitOffset === undefined &&
        binding.width > 1
          ? declaredSignalName(binding.name) + "[" + bit + "]"
          : WaveSignal.label({ ...binding, displayName: undefined });
      waveformSelections[key] = [binding.scope, name]
        .filter(Boolean)
        .join(".");
    }
    const verilatorDelayArity: Record<number, 1 | 2> = {};
    if (design instanceof VerilatorDesign && !mismatched) {
      const signals = new Map(trace.signals.map(signal => [signal.id, signal]));
      for (const [index, assignment] of trace.assignments.entries()) {
        const delays = assignment.continuousDelayFs;
        if (!(assignment.continuousDelayTuple || delays?.some(delay => delay !== delays[0])) ||
            assignment.targets.length !== 1 ||
            !assignment.location.uri.startsWith("file:")) continue;
        const target = signals.get(assignment.targets[0]);
        const scope = target && traceSignalScope(target);
        if (!target || !scope) continue;
        const arity = design.continuousDelayArity(scope, declaredSignalName(target.name),
          fileURLToPath(assignment.location.uri), assignment.location.range.start);
        if (arity) verilatorDelayArity[index] = arity;
      }
    }
    return {
      context: {
        ...observations,
        schemaVersion: 1 as const,
        provider: live
          ? {
              kind: "live" as const,
              sampling: "endOfSlot" as const,
              liveSessionId: live.id,
            }
          : {
              kind: "waveform" as const,
              sampling: viewer.meta.supportsOrderedHistory
                ? ("orderedChanges" as const)
                : ("waveformChanges" as const),
            },
        mode: "observations" as const,
        ...(design instanceof VerilatorDesign && { elaborationBackend: "verilator" as const }),
        ...(Object.keys(verilatorDelayArity).length > 0 && { verilatorDelayArity }),
        ...(!live && design instanceof VerilatorDesign && /\.vcd$/i.test(viewer.uri.fsPath) && { verilatorVcd: true as const }),
        ...(design instanceof KdbSession && isFsdb(viewer.uri.fsPath) && { vcsFsdb: true as const }),
        sourceMatch: verification?.status ?? ("unverified" as const),
        sourceVerification: verification,
        ...(selectedTransition ? { selectedTransition } : {}),
        ...(!live && !mismatched && limits?.clockSample?.length && _wholeRoot && !_wholeRoot.historyTruncated &&
          design instanceof KdbSession && isFsdb(viewer.uri.fsPath) && viewer.meta.supportsOrderedHistory && { wholeClockDestination: {
            width: _wholeRoot.width, initial: _wholeRoot.initial, history: _wholeRoot.history,
          } }),
        ...(recordedFragment && result.packedRoot && {
          recordedPackedRoot: {
            ...result.packedRoot,
            recordedPath: instance + "." + rootSignal,
            fragment: recordedFragment,
          },
        }),
        ...(recordedVector && { recordedVectorRoot: {
          recordedPath: instance + "." + rootSignal,
          fragment: recordedVector,
        } }),
        ...(runtimeInputs.length
          ? {
              runtimeInputs,
              runtimeInputSource: live
                ? ("liveLaunch" as const)
                : ("runManifest" as const),
            }
          : {}),
        ...(runtimeMismatches ? { runtimeMismatches } : {}),
        assignmentCandidates: mismatched
          ? undefined
          : traceAssignmentCandidates(trace, evidence),
        cursorWriters: mismatched
          ? undefined
          : traceCursorWriters(trace, evidence),
        temporalTrace,
        waveformBindings: waveformSelections,
        ...(packedBindings.size > 0 && { waveformFragments: Object.fromEntries(
          [...packedBindings].filter(([, binding]) => binding.pieces.length).map(([id, binding]) => [id, binding.pieces]),
        ) }),
        ...(partialPackedSamples.length && {
          partialPackedSamples: Object.fromEntries<(typeof partialPackedSamples)[number][1]>(partialPackedSamples),
        }),
        ...(waveformStructFields && { waveformStructFields }),
        ...(Object.keys(waveformCoordinates).length ? { waveformCoordinates } : {}),
        unmapped: trace.signals
          .filter(
            ({ id, enumValue, enumValueUnavailable }) =>
              !enumValue && !enumValueUnavailable && !bindings.has(id) &&
              (live || !packedBindings.get(id)?.pieces.length),
          )
          .map(({ id }) => id),
      },
      execution,
      liveWriterCount,
      replayMatch,
      executionAssignments,
      executionTransitions: comparisons?.root,
      cursorWrite,
      upstreamExecution,
    };
  }

  return { traceObservedContext };
}

export type AnalysisObservations<V extends AnalysisView> = ReturnType<
  typeof createAnalysisObservations<V>
>;
export type ObservedContext = Awaited<
  ReturnType<AnalysisObservations<AnalysisView>["traceObservedContext"]>
>;
