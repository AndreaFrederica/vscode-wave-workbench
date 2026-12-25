// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { localize } from "./shared/localization";
import type * as vscode from "vscode";

import {
  backendChoices,
  backendPlan,
  backendSetting,
  isFsdb,
  isShm,
  shmBackendChoices,
  type WaveBackend,
} from "./backend-selection";
import { quote } from "./commands";
import { label } from "./shared/signals";
import type { Signal } from "./shared/protocol";
import { findWaveEvent, orderedWaveEvents } from "./wave-find-event";
import { addWaveBreakpoint, launchWaveBreakpoints, manageWaveBreakpoints } from "./wave-breakpoints";
import {
  decoderVerificationResult,
  readVerificationEvents,
  type VerificationEvent,
} from "./verification-events";
import {
  activeUvmObjections, hasOrderedUvmObjectionLifecycle, uvmComponentCreationStream, uvmComponentObjectIdStream,
  compareUvmSequences, preferredRecordedUvmFactoryOverride, recordedUvmClassSourceLocations,
  recordedUvmFactoryRelation, recordedUvmFactoryResolution, recordedUvmFactorySourceOrigin, recordedUvmFactoryTypeOrigin, recordedUvmSequenceRows, relatedRecordedUvmFactory, uvmHistoryStream,
  uvmSequenceSortColumns, type RecordedUvmCompilationUnit,
  uvmObjectionStreams, uvmPhaseBreakpoint, uvmPhaseIdentity, verdiActiveUvmObjectionRows,
} from "./verification-uvm-history";
import { recordedUvmObjectMembers } from "./verification-uvm-wave";
import { readUvmFactoryCreations } from "./uvm-factory-creation-recording";
import { liveDebugType } from "./live-debug";
import { diagnoseRegressionFailure, diagnoseRegressionGroup, failureTime, indexVerificationRegressionGroup, resolveRegressionSource, summarizeVerificationRegression, triageVerificationRegression, type Group } from "./verification-regression";
import {
  collectRecordedVerdiAssertion, evaluateRecordedVerdiAssertions, importAssertionEvaluation, readAssertionEvaluation,
  regressionRerunTool, rerunRegressionGroups, rerunVerificationRegression,
} from "./regression-rerun";
import { showLogTrack } from "./wave-log-track";
import { assertionStagesForAttempts, readRecordedExpressions, summarizeAssertionAttempts } from "./verification-assertion-summary";
import { compareAssertionRecordings } from "./verification-assertion-compare";
import { readVerdiAssertionReport } from "./verdi-assertion-operations";
import { importDvsimRegression } from "./regression-dvsim";
import { createComparisonRunner } from "./wave-compare-run";
import { digitalValue, femtosecondsPerTick, findComparisonSignal } from "./wave-compare";
import { comparisonSelection, coordinateEndpoint, packedCoordinateLayouts, packedCoordinatesAtOffset, parseComparisonOptions, type ComparisonOptions } from "./wave-compare-project";
import { createComparisonTracer } from "./wave-divergence";
import { scanDutPorts } from "./wave-dut-boundary";
import { firstUnknown } from "./wave-trace-unknown";
import { appendUnknownTraceSummary, type UnknownContinuation, type UnknownFanin, type UnknownTraceSummary } from "./wave-analysis-tools";
import { xCauseReasonLabel, type contentionByTimeRange, type XCausePage } from "./wave-x-causes";
import type { applyClockSdc } from "./wave-clock-sdc";
import { clockObservationSignal, destinationClockEdges, observeClockCrossings, type ClockTrace } from "./wave-clock-observation";
import { findSignal, readSignalAt } from "./signal-lookup";
import { tracePackedSelection } from "./rtl-trace-observations";
import { addDirectFanin, editWaveView } from "./wave-view-tools";

import { decoderStateLabels, inspectStateMachine } from "./wave-fsm";
import type { FsmRtlQuery } from "./wave-fsm-rtl";
import { showSavedPartialFsm, showStateGraph } from "./wave-fsm-view";
import {
  formatFsdbTransactionComparison,
  fsdbComparisonPageSize,
  readTransactionComparisonOptions,
  transactionComparisonOptions,
  transactionComparisonTable,
  transactionTable,
} from "./wave-transaction-table";
import { compareTransactions } from "./wave-transaction-compare";
import { compareFsdbTransactions } from "./wave-fsdb-transaction-compare";
import { showTransactionRelations, transactionClassName, transactionLinkIndex } from "./wave-transaction-relations";
import { onTransactionSelected, resolveProtocolSelection, selectTransaction, transactionRecording, type ProtocolSelection, type TransactionSelection } from "./wave-transaction-selection";
import {
  prepareVirtualStream, showTransactionTimeline, virtualStreamClock, virtualStreamScope,
  type TransactionOverviewMode, type TransactionTimelineClock, type TransactionTimelineOrdering, type TransactionTimelineTab,
  type TransactionTrackSource,
} from "./wave-transaction-timeline";
import type {
  TransactionScope, TransactionTrackConditions, TransactionTrackRef, TransactionTrackText, VerdiTransactionRows, VirtualStreamDefinition,
} from "./wave-virtual-stream-project";
import { isHierarchyRowMode, isVerdiHierarchyMode, separatesTransactionMessages } from "./wave-virtual-stream-project";
import { transactionDisplayRows, transactionHierarchyRows } from "./wave-transaction-display-rows";
import { readNativeVerdiTransactionRows, verifyVerdiTransactionRows } from "./wave-verdi-transaction-rows";
import { fsdbContentHash, waveformHash } from "./rtl-execution";
import {
  matchRecordedUvmSequenceThreads, readRecordedUvmSequenceExecution, uvmSequenceSegment, type UvmSequenceThreadMatches,
} from "./uvm-sequence-thread-recording";
import { uvmSequenceTrackKey, type UvmSequenceTrack } from "./shared/uvm-sequence-track";
import { validDecoderInstances, type DecoderInstance } from "./decoder-runtime/types";
import type { WaveState } from "./shared/protocol";
import { cursorRange, parseWaveTick, type WaveTick } from "./shared/wave-tick";
import type { createWaveDecoders } from "./wave-decoders";
import { basename, dirname, resolve } from "node:path";
import { resolveBoundSource } from "./rtl-project-binding";
import { readSimulationFilelist } from "./vide-project-config";
import { readAdjacentTraceBuildManifest, readTraceBuildManifest } from "./rtl-build-verification";
import { assertFsdbRecordingIdentity, inspectFsdbRecording, isVirtualFsdb } from "./fsdb-recording";

import type { GetViewer, ReportError } from "./wave-extension-types";
import type { Viewer } from "./viewer";
import type { createWaveFiles } from "./wave-files";
import type { createWaveClipExport } from "./wave-clip-export";
import type { createWaveSourceNavigation } from "./wave-source-navigation";
import type { createWaveTcl } from "./wave-tcl";
import type { createWaveTraceView } from "./wave-trace-view";
import type { createWaveSchematics } from "./wave-schematics";

type VSCodeApi = typeof vscode;

function waveformTickAtTime(viewer: Parameters<typeof editWaveView>[0], time: bigint) {
  const scale = femtosecondsPerTick(viewer.meta.scale);
  const tick = time / scale;
  if (time % scale === 0n && Number.isSafeInteger(Number(tick)) &&
      tick >= BigInt(viewer.meta.start) && tick <= BigInt(viewer.meta.end))
    return String(tick);
}

async function revealAssertionAttempt(
  viewer: Parameters<typeof editWaveView>[0],
  event: VerificationEvent,
) {
  const { nativeTime } = event;
  if (!nativeTime?.end) return;
  const toTick = (value: string) => waveformTickAtTime(viewer, BigInt(value) * BigInt(nativeTime.scaleFs));
  const start = toTick(nativeTime.start);
  const end = toTick(nativeTime.end);
  const operation = AbortSignal.timeout(30000);
  if (start !== undefined && end !== undefined && start !== end)
    await editWaveView(viewer, { action: "marker", tick: start, name: "Assertion start" }, operation);
  if (end !== undefined)
    await editWaveView(viewer, { action: "cursor", tick: end, reveal: true }, operation);
}
export function registerWaveCommands(
  vscode: VSCodeApi,
  {
    context,
    getCurrent,
    getRecordingViewer,
    report,
    projectChanges,
    showCache,
    applyDebugLayout,
    openWaveform,
    openRecent,
    openProject,
    saveActiveProject,
    chooseClipExport,
    executeTcl,
    runScript,
    showSignalTrace,
    traceUnknownSummary,
    traceUnknownFanin,
    traceXCauses,
    traceContentionRange,
    showContentionSchematic,
    traceContext,
    traceVhdlSources,
    traceFsmRtl,
    clockDomains,
    decodeWindow,
    openVcsFailure,
    openKdbSource,
  }: {
    context: vscode.ExtensionContext;
    getCurrent: GetViewer;
    getRecordingViewer: (filename: string) => Viewer | undefined;
    report: ReportError;
    projectChanges: vscode.EventEmitter<vscode.CustomDocumentContentChangeEvent<Viewer["document"]>>;
    showCache: () => void;
    applyDebugLayout: ReturnType<
      typeof createWaveSourceNavigation
    >["applyDebugLayout"];
    openWaveform: ReturnType<typeof createWaveFiles>["openWaveform"];
    openRecent: ReturnType<typeof createWaveFiles>["openRecent"];
    openProject: ReturnType<typeof createWaveFiles>["openProject"];
    saveActiveProject: ReturnType<typeof createWaveFiles>["saveActiveProject"];
    chooseClipExport: ReturnType<
      typeof createWaveClipExport
    >["chooseClipExport"];
    executeTcl: ReturnType<typeof createWaveTcl>["executeTcl"];
    runScript: ReturnType<typeof createWaveTcl>["runScript"];
    showSignalTrace: ReturnType<typeof createWaveTraceView>["showSignalTrace"];
    traceUnknownSummary: (
      viewer: Viewer,
      args: { signals: string[]; tick: string; maxOnsetsPerSignal?: number; resumeFrom?: UnknownContinuation[] },
      operation: AbortSignal,
    ) => Promise<UnknownTraceSummary>;
    traceUnknownFanin: (
      viewer: Viewer,
      args: { signal: string; tick: string; changeOrder?: number; mode: "active" | "all";
        faninDepth?: "direct" | "transitive"; executionLog?: string },
      operation: AbortSignal,
    ) => Promise<UnknownFanin>;
    traceXCauses: (viewer: Viewer, args: Record<string, unknown>, operation: AbortSignal) => Promise<XCausePage>;
    traceContentionRange: (viewer: Viewer, args: Record<string, unknown>, operation: AbortSignal) =>
      ReturnType<typeof contentionByTimeRange>;
    showContentionSchematic: ReturnType<typeof createWaveSchematics>["showContentionSchematic"];
    traceContext: (
      viewer: Viewer,
      args: Record<string, unknown>,
      operation: AbortSignal,
    ) => Promise<unknown>;
    traceVhdlSources?: import("./wave-divergence").VhdlSourceTrace<Viewer>;
    traceFsmRtl: (viewer: Viewer, signal: string, operation: AbortSignal, direction: Parameters<FsmRtlQuery>[1]) => ReturnType<FsmRtlQuery>;
    clockDomains: (
      viewer: Viewer,
      operation: AbortSignal,
      sdc?: string,
    ) => Promise<ReturnType<typeof applyClockSdc>>;
    decodeWindow: ReturnType<typeof createWaveDecoders>["decodeWindow"];
    openVcsFailure: (path: string, run: string, record: number, operation: AbortSignal) => Promise<unknown>;
    openKdbSource: ReturnType<typeof createWaveSourceNavigation>["openKdbSource"];
  },
) {
  const transactionSelections = new vscode.EventEmitter<TransactionSelection>();
  context.subscriptions.push(transactionSelections);
  const createVerificationBackend = (file: string) => backendPlan(
    context, vscode.workspace.getConfiguration("waveWorkbench", vscode.Uri.file(file)),
    file, (message) => console.debug(message), "verdi",
  ).createWave();
  const createIndependentVerificationBackend = (file: string) => backendPlan(
    context, vscode.workspace.getConfiguration("waveWorkbench", vscode.Uri.file(file)),
    file, (message) => console.debug(message), "independent",
  ).createWave();

  async function browseAssertionExpressions(
    filename: string, identity: string, event: VerificationEvent, viewer: Viewer,
  ) {
    const attempt = event.nativeTime;
    const window = attempt?.end === undefined ? undefined : {
      startFs: String(BigInt(attempt.start) * BigInt(attempt.scaleFs)),
      endFs: String(BigInt(attempt.end) * BigInt(attempt.scaleFs)),
    };
    let currentWindow = window;
    for (;;) {
      const result = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: "Reading recorded assertion expressions", cancellable: true,
      }, async (_, token) => {
        const controller = new AbortController();
        const cancel = token.onCancellationRequested(() => controller.abort());
        try {
          return await readRecordedExpressions(createIndependentVerificationBackend, filename, event.path,
            controller.signal, { window: currentWindow, recordingIdentity: identity });
        } finally {
          cancel.dispose();
        }
      });
      if (viewer.disposed) return;
      const notes = [
        currentWindow && currentWindow.startFs + "–" + currentWindow.endFs + " fs",
        !result.finalized && "Recording is still being written",
        result.truncated && "Record limit reached",
        result.unreadable && result.unreadable + " unreadable records",
      ].filter(Boolean).join(" · ");
      const option = await vscode.window.showQuickPick([
        ...(window ? [{ label: currentWindow ? "Show entire recording" : "Show attempt time window",
          action: "window", expression: undefined }] : []),
        ...(vscode.workspace.isTrusted && window ? [{ label: "Open Verdi Analyzer for selected attempt…",
          action: "analyzer", expression: undefined }] : []),
        ...result.expressions.map(expression => ({
          label: expression.path, description: expression.attempts.length + " recorded runs",
          detail: expression.dependencies.join(" · "), action: "expression", expression,
        })),
        { label: "Property dependencies", description: result.dependencies.join(" · "), action: "dependencies",
          expression: undefined },
      ], { title: "Recorded assertion expressions · " + event.path, matchOnDescription: true, matchOnDetail: true,
        placeHolder: [!result.expressions.length && "No recorded subexpressions", notes].filter(Boolean).join(" · ") });
      if (!option || viewer.disposed) return;
      if (option.action === "window") {
        currentWindow = currentWindow ? undefined : window;
        continue;
      }
      if (option.action === "analyzer")
        return openRecordedAssertionAnalyzer(vscode.Uri.file(filename), event, viewer, identity);
      const expression = option.expression;
      if (!expression) {
        await vscode.window.showQuickPick(result.dependencies.map(label => ({ label })), {
          title: "Recorded dependencies · " + event.path, placeHolder: result.dependencies.length
            ? undefined : "No recorded property dependencies",
        });
        continue;
      }
      const rows = expression.attempts.map(row => {
        const candidates = row.rootTimeCandidates;
        const timingEvidence = candidates?.examples.length ?
          (candidates.examples.length === 1 ? "One containing attempt" : "Multiple containing attempts") +
            " · " + candidates.examples.map(attempt => attempt.start + "–" + attempt.end +
              (attempt.status ? " " + attempt.status : "")).join(", ") +
            (candidates.more ? ", …" : "") :
          result.rootTimingComplete ? "No containing attempt in the recording" : undefined;
        return {
          label: row.status + " · " + row.start + "–" + row.end + " ticks",
          description: timingEvidence,
          detail: [result.scale + " per tick", !result.rootTimingComplete && "Containing attempts may be incomplete"]
            .filter(Boolean).join(" · "),
          row,
        };
      });
      const selected = await vscode.window.showQuickPick<(typeof rows)[number]>(rows, {
        title: expression.path, matchOnDescription: true,
        placeHolder: ["Waveform cursor moves to the end tick", notes].filter(Boolean).join(" · "),
      });
      if (!selected || viewer.disposed) return;
      await assertFsdbRecordingIdentity(filename, identity);
      const target = resolve(viewer.uri.fsPath) === resolve(filename) ? viewer : await openWaveform(filename);
      await assertFsdbRecordingIdentity(filename, identity);
      if (!target || target.disposed) return;
      const physical = BigInt(selected.row.end) * femtosecondsPerTick(result.scale);
      const tick = waveformTickAtTime(target, physical);
      if (tick === undefined) throw Error("The recorded expression end cannot be located in the waveform.");
      target.panel.reveal(target.panel.viewColumn, true);
      await editWaveView(target, { action: "cursor", tick, reveal: true }, AbortSignal.timeout(30000));
      return;
    }
  }
  type ProtocolBinding = { signature: string; dispose(): void };
  const protocolBindings = new WeakMap<Viewer, Map<string, ProtocolBinding>>();
  function syncProtocolBindings(viewer: Viewer, view: WaveState) {
    if (!viewer.meta || viewer.disposed) return;
    const instances = validDecoderInstances(view.decoderInstances) ? view.decoderInstances : [];
    const configured = instances.filter(instance => instance.verificationLink);
    let active = protocolBindings.get(viewer);
    if (!active) {
      if (!configured.length) return;
      const bindings = new Map<string, ProtocolBinding>();
      active = bindings;
      protocolBindings.set(viewer, bindings);
      viewer.panel.onDidDispose(() => {
        for (const binding of bindings.values()) binding.dispose();
        bindings.clear();
      });
    }
    for (const [id, entry] of active) {
      if (configured.some(instance => instance.instanceId === id)) continue;
      entry.dispose();
      active.delete(id);
    }
    for (const instance of configured) {
      const id = instance.instanceId!;
      const { verificationLink, decoderId, engine, bindings, signalRule, options } = instance;
      const signature = JSON.stringify([verificationLink, decoderId, engine, bindings, signalRule, options, viewer.meta.scale]);
      const previous = active.get(id);
      if (previous?.signature === signature) continue;
      previous?.dispose();
      active.set(id, startProtocolBinding(viewer, instance, signature));
    }
  }

  function startProtocolBinding(viewer: Viewer, instance: DecoderInstance, signature: string): ProtocolBinding {
    const link = instance.verificationLink!;
    const id = instance.instanceId!;
    const controller = new AbortController();
    const origin = Symbol();
    const recording = transactionRecording(link.path);
    const listeners = viewer.protocolSelections ??= new Map();
    let active: AbortController | undefined;
    const lookup = (selection: ProtocolSelection | { id: string }) => {
      if (viewer.disposed || controller.signal.aborted) return;
      active?.abort();
      const request = active = new AbortController();
      const operation = AbortSignal.any([controller.signal, request.signal, AbortSignal.timeout(30000)]);
      void (async () => {
        const meta = viewer.meta;
        const time = BigInt(link.tolerance) * femtosecondsPerTick(link.scale);
        const scale = femtosecondsPerTick(meta.scale);
        if (time % scale !== 0n) throw Error("Verification link is not aligned with the waveform scale.");
        if (transactionRecording(link.path) !== recording) throw Error("The linked FSDB changed. Reopen the waveform project.");
        const pair = await resolveProtocolSelection(
          selection,
          { start: BigInt(meta.start), end: BigInt(meta.end) + 1n },
          link.fields,
          time / scale,
          (start, end) => decodeWindow(viewer, instance, start, end, operation),
          transactionQuery => readVerificationEvents(link.path, {
            scale: meta.scale, kind: "transaction", backend: createVerificationBackend, transactionQuery,
          }, operation),
          operation,
        );
        operation.throwIfAborted();
        if (viewer.disposed || viewer.meta !== meta) return;
        if (transactionRecording(link.path) !== recording) throw Error("The linked FSDB changed while it was being read.");
        if (!pair) return;
        if ("key" in selection) {
          selectTransaction(transactionSelections, recording, pair.id, origin);
          return;
        }
        viewer.panel.reveal(viewer.panel.viewColumn, true);
        await viewer.ui("selectProtocolTransaction", { instanceId: id, key: pair.key,
          start: pair.transaction.start, end: pair.transaction.end });
      })().catch(error => {
        if (!controller.signal.aborted && !request.signal.aborted && !viewer.disposed)
          report(error instanceof Error ? error : Error(String(error)));
      });
    };
    const incoming = onTransactionSelected(transactionSelections.event, recording, origin, id => lookup({ id }));
    listeners.set(id, lookup);
    return { signature, dispose() {
      controller.abort();
      incoming.dispose();
      if (listeners.get(id) === lookup) listeners.delete(id);
    } };
  }
  const comparison = createComparisonRunner(
    context,
    (file) => vscode.workspace.getConfiguration("waveWorkbench", vscode.Uri.file(file)),
    (message) => console.debug(message),
  );
  const traceComparison = createComparisonTracer(
    (file) => /\.waveproj$/i.test(file) ? openProject(file) : openWaveform(file),
    traceContext,
    scanDutPorts,
    traceVhdlSources,
  );

  function verificationSource(viewer: Viewer, recording: string, source: string) {
    const configuration = vscode.workspace.getConfiguration("waveWorkbench", viewer.uri);
    return resolveBoundSource(
      source,
      dirname(recording),
      viewer.document.rtlBinding,
      configuration.get("sourcePathMappings"),
    );
  }

  async function pickUvmHistoryEvent(
    viewer: Viewer,
    events: readonly VerificationEvent[],
    title: string,
    coverage: string,
    allowActiveObjections: boolean,
    recordingFile: string,
    streams?: readonly string[],
    sequenceView?: {
      relations: Parameters<typeof recordedUvmSequenceRows>[1];
      threads?: UvmSequenceThreadMatches;
      addToWaveform?: (rows: VerificationEvent[]) => Promise<void>;
    },
  ): Promise<VerificationEvent | undefined> {
    type Attribute = NonNullable<VerificationEvent["attributes"]>[string];
    const bodyThreads = new Map<VerificationEvent, number>();
    for (const [event, history] of sequenceView?.threads ?? []) {
      const body = history.find(row => row.phase === "body");
      if (body) bodyThreads.set(event, body.thread);
    }
    const factoryOrigins = new Map<string, "library" | "user">();
    let factoryArchive: Awaited<ReturnType<typeof readUvmFactoryCreations>> | undefined;
    if (title.toLowerCase().includes("factory")) {
      const archive = resolve(dirname(recordingFile), "creations.uvm-factory.json");
      factoryArchive = await readUvmFactoryCreations(archive, AbortSignal.timeout(30000)).catch(() => undefined);
      for (const event of factoryArchive?.events ?? []) {
        const source = event.callSite?.file ?? event.source.file;
        const origin = recordedUvmFactorySourceOrigin(source);
        const previous = factoryOrigins.get(event.type);
        factoryOrigins.set(event.type, previous === "user" || origin === "user" ? "user" : "library");
      }
    }
    const factoryArchiveBindings: [number, { path: string; sha256: string }][] = [];
    if (factoryArchive?.waveform) factoryArchiveBindings.push([1, factoryArchive.waveform]);
    for (const binding of factoryArchive?.waveforms ?? []) factoryArchiveBindings.push(binding);
    const factoryArchiveHash = factoryArchiveBindings.length > 0 && isFsdb(recordingFile)
      ? await waveformHash(recordingFile).catch(() => undefined) : undefined;
    const matchingFactoryPasses = factoryArchiveBindings
      .filter(([, binding]) => binding.sha256 === factoryArchiveHash)
      .map(([pass]) => pass);
    const factoryArchivePasses = matchingFactoryPasses.length === 1
      ? new Set(matchingFactoryPasses) : new Set<number>();
    const archivedFactoryCreation = (event: VerificationEvent) => {
      const factory = event.uvmFactory;
      const nativeTime = event.nativeTime;
      const passValue = event.attributes?.["Execution Pass"];
      const requestedPass = typeof passValue === "number" && Number.isSafeInteger(passValue) ? passValue : undefined;
      const passes = requestedPass === undefined ? factoryArchivePasses : new Set([requestedPass]);
      if (!factory || factory.action !== "create" || !nativeTime || !factory.instance || !passes.size)
        return [] as const;
      const physical = BigInt(nativeTime.start) * BigInt(nativeTime.scaleFs);
      const types = new Set([factory.originalType, factory.overrideType]);
      return factoryArchive.events.filter(candidate => {
        if (!passes.has(candidate.pass) || candidate.instancePath !== factory.instance ||
            BigInt(candidate.tick) * femtosecondsPerTick(candidate.scale) !== physical) return false;
        return types.has(candidate.type ?? "") || types.has(candidate.requestedType ?? "") ||
          types.has(candidate.resolvedType ?? "");
      });
    };
    const factoryTypeOrigin = (type: string) => factoryOrigins.get(type) ?? recordedUvmFactoryTypeOrigin(type);
    let order: ReturnType<typeof compareUvmSequences> | undefined;
    let sortedBy = "";
    const factoryView = title.toLowerCase().includes("factory");
    const displayEvents = factoryView ? events.flatMap(event => {
      const snapshot = event.uvmFactorySnapshot;
      if (!snapshot) return [event];
      const { uvmFactorySnapshot: _, ...base } = event;
      const synthetic = (message: string, index: number, attributes: Record<string, string>,
        factory?: NonNullable<VerificationEvent["uvmFactory"]>): VerificationEvent => ({
        ...base,
        message,
        record: event.record * 100000 + index,
        attributes: { ...(event.attributes ?? {}), ...attributes } as NonNullable<VerificationEvent["attributes"]>,
        ...(factory ? { uvmFactory: factory } : {}),
      });
      const registered = snapshot.namedTypes.map((type, index) => synthetic(type, index + 1, {
        Action: "REGISTERED", "Original Type": type, "Override Type": "", Instance: "",
        "Type Origin": factoryTypeOrigin(type),
      }));
      const overrides = snapshot.overrides.map((override, index) => synthetic(override.overrideType, index + 1 + registered.length, {
        Action: "REGISTERED OVERRIDE", "Original Type": override.originalType,
        "Override Type": override.overrideType, Instance: override.instance || "<global>",
        "Override Instance": override.instance || "<global>", "Type Origin": "user",
      }, { action: "set", originalType: override.originalType, overrideType: override.overrideType,
        instance: override.instance ?? "" }));
      return [event, ...registered, ...overrides];
    }) : events;
    const makeRows = () => (sequenceView ? recordedUvmSequenceRows(displayEvents, sequenceView.relations, order) :
      displayEvents.map(event => ({ event, depth: 0, parentUnavailable: false }))).map(({ event, depth, parentUnavailable }) => {
      const attributes = new Map(Object.entries(event.attributes ?? {}));
      const sequence = event.uvmSequence;
      const nativeTime = event.nativeTime;
      if (event.uvmFactory) {
        const resolution = recordedUvmFactoryResolution(event, events);
        attributes.set("Action", event.uvmFactory.action === "set" ? "SET" : "CREATE");
        attributes.set("Original Type", event.uvmFactory.originalType);
        attributes.set("Override Type", event.uvmFactory.overrideType);
        attributes.set("Instance", event.uvmFactory.instance || "<global>");
        attributes.set("Override Instance", event.uvmFactory.instance || "<global>");
        attributes.set("Type Origin", "user");
        if (nativeTime) {
          const physicalTime = (tick: string) => String(BigInt(tick) * BigInt(nativeTime.scaleFs)) + " fs";
          attributes.set(event.uvmFactory.action === "create" ? "Time" : "Setup Time", physicalTime(nativeTime.start));
        }
        const archived = archivedFactoryCreation(event);
        if (archived.length === 1) {
          const creation = archived[0];
          attributes.set("Creation Outcome", creation.outcome === "null" ? "null" : "created");
          if (creation.type ?? creation.resolvedType)
            attributes.set("Created Type", creation.type ?? creation.resolvedType!);
          if (creation.requestedType)
            attributes.set("Requested Type", creation.requestedType);
          if (creation.id)
            attributes.set("Object ID", creation.id);
        } else if (archived.length > 1) {
          attributes.set("Archive Matches", archived.length);
        }
        if (resolution) {
          attributes.set("Related Records", resolution.related);
          attributes.set("Override Scope", resolution.scopes.join(", ") || "none");
          attributes.set("Ordering", resolution.orders.join(", ") || "none");
          attributes.set("Priority", resolution.preferred ? "preferred" : "candidate");
          if (resolution.unsupported)
            attributes.set("Unsupported Patterns", resolution.unsupported);
        }
      } else if (event.uvmFactorySnapshot) {
        const snapshot = event.uvmFactorySnapshot;
        attributes.set("Action", "FACTORY SNAPSHOT");
        attributes.set("Registered Types", snapshot.registeredTypeCount ?? snapshot.namedTypes.length);
        attributes.set("Instance Overrides", snapshot.overrides.filter(override => override.instance !== undefined).length);
        attributes.set("Type Overrides", snapshot.overrides.filter(override => override.instance === undefined).length);
        attributes.set("Type Origin", "snapshot");
      }
      if (sequence) {
        if (event.message) attributes.set("Name", event.message);
        attributes.set("Kind", sequence.kind);
        attributes.set("Class", sequence.className);
        attributes.set("Object ID", sequence.className + " @" + sequence.objectId);
        attributes.set("Sequencer", sequence.sequencer);
        attributes.set("Sequencer ID", sequence.sequencerId);
        if (sequence.phase) attributes.set("Phase", sequence.phase);
        const thread = bodyThreads.get(event);
        if (thread !== undefined) attributes.set("Thread", thread);
      }
      if (event.uvmHistory?.kind === "phase") {
        const state = /^([A-Z_]+):/.exec(event.message ?? "")?.[1];
        if (state) attributes.set("State", state === "STRT" ? "STARTED" : state);
      }
      const subject = event.uvmHistory?.subject;
      const source = event.attributes?.source;
      if (nativeTime) {
        const physicalTime = (tick: string) => String(BigInt(tick) * BigInt(nativeTime.scaleFs)) + " fs";
        attributes.set(event.uvmHistory?.kind === "phase" ? "Time" : "Begin Time", physicalTime(nativeTime.start));
        if (event.uvmHistory?.kind !== "phase")
          attributes.set("End Time", nativeTime.end === undefined ? "Open" : physicalTime(nativeTime.end));
      }
      const nativeSpan = nativeTime && nativeTime.start + " → " +
        (nativeTime.end ?? "Open") + " × " + nativeTime.scaleFs + " fs";
      const executionPass = event.attributes?.["Execution Pass"];
      const executionLabel = typeof executionPass === "number" ? "Pass " + executionPass + " · " : "";
      return {
        label: (depth ? "│ ".repeat(Math.min(depth - 1, 12)) + "↳ " : "") +
          executionLabel + (event.tick ?? "Untimed") + " · " + (event.message || subject || event.kind),
        description: sequence ? [
          sequence.kind, sequence.className + " @" + sequence.objectId,
          sequence.sequencer, "Transaction " + event.nativeTransaction?.id,
          parentUnavailable && "Parent unavailable",
        ].filter(Boolean).join(" · ") : typeof source === "string" ? source : subject,
        detail: (sequence ? [
          nativeSpan,
          "Sequencer ID " + sequence.sequencerId,
          sequence.phase,
          attributes.has("Thread") && "Thread " + attributes.get("Thread"),
        ] : [
          [...attributes].map(([key, value]) => key + "=" + value).join(", "),
          nativeSpan,
          "Record " + event.record,
        ]).filter(Boolean).join(" · "),
        attributes,
        event,
      };
    });
    let rows = makeRows();
    const sortFactoryRows = (column: "Action" | "Original Type" | "Override Type" | "Override Instance" | "Execution Pass" | "Priority" | "Related Records" | "Time", descending: boolean) => {
      const value = (event: VerificationEvent): string | bigint | undefined => {
        const factory = event.uvmFactory;
        if (column === "Time")
          return event.nativeTime ? BigInt(event.nativeTime.start) * BigInt(event.nativeTime.scaleFs) : undefined;
        if (column === "Execution Pass") {
          const pass = event.attributes?.["Execution Pass"];
          return typeof pass === "number" ? BigInt(pass) : undefined;
        }
        if (!factory) {
          const key = column === "Action" ? "Action" : column === "Original Type" ? "Original Type" :
            column === "Override Type" ? "Override Type" : column === "Override Instance" ? "Override Instance" : undefined;
          const attribute = key ? event.attributes?.[key] : undefined;
          return column === "Related Records" ? 0n : typeof attribute === "string" ? attribute : undefined;
        }
        if (column === "Action") return factory.action;
        if (column === "Original Type") return factory.originalType;
        if (column === "Override Type") return factory.overrideType;
        if (column === "Priority") return recordedUvmFactoryResolution(event, events)?.preferred ? "preferred" : "candidate";
        if (column === "Related Records") return BigInt(recordedUvmFactoryResolution(event, events)?.related ?? 0);
        return factory.instance;
      };
      rows.sort((left, right) => {
        const a = value(left.event);
        const b = value(right.event);
        const pass = (event: VerificationEvent) => {
          const value = event.attributes?.["Execution Pass"];
          return typeof value === "number" ? value : undefined;
        };
        const result = a === undefined ? b === undefined ? 0 : 1
          : b === undefined ? -1
          : typeof a === "bigint" && typeof b === "bigint"
            ? a < b ? -1 : a > b ? 1 : 0
            : String(a).localeCompare(String(b));
        const leftPass = pass(left.event);
        const rightPass = pass(right.event);
        const passResult = leftPass === undefined ? rightPass === undefined ? 0 : 1
          : rightPass === undefined ? -1 : leftPass - rightPass;
        return (descending ? -result : result) || (descending ? -passResult : passResult) ||
          left.event.record - right.event.record;
      });
      sortedBy = column + " · " + (descending ? "descending" : "ascending");
    };
    const filters = new Map<string, Attribute>();
    let factoryAction: "set" | "create" | undefined;
    let factoryType: "all" | "user" | "override" = factoryView ? "user" : "all";
    const filter = { label: "Filter history by attribute" };
    const clear = { label: "Clear history filters" };
    const allFactory = { label: "Show all factory records" };
    const setupFactory = { label: "Show override setup records" };
    const creationFactory = { label: "Show override instance creations" };
    const allFactoryTypes = { label: "All Types" };
    const userFactoryTypes = { label: "User Types Only" };
    const overrideFactoryTypes = { label: "Override Types Only" };
    const sortFactory = { label: "Sort factory records" };
    const enableActive = { label: "Active objections at waveform cursor" };
    const enableVerdi = { label: "Verdi active objection rows at waveform cursor" };
    const disableActive = { label: "Show all objection records" };
    const enableSequences = { label: "Recorded sequences and items at waveform cursor" };
    const disableSequences = { label: "Show all sequence executions" };
    const sort = { label: "Sort sequence executions by attribute" };
    const addToWaveform = { label: "Add listed executions to waveform" };
    const canShowActive = allowActiveObjections && viewer.meta.axis !== "frequency" &&
      viewer.meta.axis !== "sweep" && rows.some(row => row.event.uvmHistory?.phaseId !== undefined);
    const orderedLifecycle = canShowActive && hasOrderedUvmObjectionLifecycle(events);
    const ownerStream = canShowActive && !orderedLifecycle ? streams?.find(stream => {
      const info = uvmHistoryStream(stream);
      return info?.kind === "phase" && info.subject === events[0]?.attributes?.domain;
    }) : undefined;
    let active: ReturnType<typeof activeUvmObjections> | undefined;
    let verdiRows: Set<VerificationEvent> | undefined;
    let phases: VerificationEvent[] | undefined;
    let activeAt: string | undefined;
    let sequenceCursorFs: bigint | undefined;
    while (!viewer.disposed) {
      const conditions = [...filters];
      const visible = active ?? verdiRows;
      const matching = rows.filter(row => {
        const time = row.event.nativeTime;
        if (sequenceCursorFs !== undefined && time) {
          const start = BigInt(time.start) * BigInt(time.scaleFs);
          const end = time.end === undefined ? undefined : BigInt(time.end) * BigInt(time.scaleFs);
          if (sequenceCursorFs < start || (end !== undefined &&
              sequenceCursorFs >= end && sequenceCursorFs !== start)) return false;
        }
        const action = row.attributes.get("Action");
        const originalType = row.attributes.get("Original Type");
        const overrideType = row.attributes.get("Override Type");
        const overrideRecord = action === "REGISTERED OVERRIDE" || action === "SET" ||
          action === "CREATE" && originalType !== overrideType;
        const typeVisible = factoryType === "all" || factoryType === "user"
          ? row.attributes.get("Type Origin") === "user"
          : overrideRecord;
        return (!visible || visible.has(row.event)) &&
          (!factoryView || typeVisible) &&
          (!factoryAction || row.event.uvmFactory?.action === factoryAction) &&
          conditions.every(([key, value]) => row.attributes.get(key) === value);
      });
      const attributes = new Map<string, Set<Attribute>>();
      for (const row of matching) {
        for (const [key, value] of row.attributes) {
          if (filters.has(key)) continue;
          const values = attributes.get(key) ?? new Set<Attribute>();
          values.add(value);
          attributes.set(key, values);
        }
      }
      const choice = await vscode.window.showQuickPick<vscode.QuickPickItem & { event?: VerificationEvent }>([
        ...(canShowActive && !active ? [enableActive] : []),
        ...((ownerStream || orderedLifecycle) && !verdiRows ? [enableVerdi] : []),
        ...(visible ? [disableActive] : []),
        ...(sequenceView && viewer.meta.axis !== "frequency" && viewer.meta.axis !== "sweep"
          ? [sequenceCursorFs === undefined ? enableSequences : disableSequences] : []),
        ...(sequenceView ? [sort] : []),
        ...(factoryView ? [
          ...(factoryType !== "all" ? [allFactoryTypes] : []),
          ...(factoryType !== "user" ? [userFactoryTypes] : []),
          ...(factoryType !== "override" ? [overrideFactoryTypes] : []),
          sortFactory,
          ...(factoryAction ? [allFactory] : []),
          ...(factoryAction !== "set" ? [setupFactory] : []),
          ...(factoryAction !== "create" ? [creationFactory] : []),
        ] : []),
        ...(sequenceView?.addToWaveform && matching.length ? [addToWaveform] : []),
        ...(attributes.size ? [filter] : []),
        ...(filters.size ? [clear] : []),
        ...matching.map(row => active ? {
          ...row,
          description: [row.description, "Remaining " + active.get(row.event)].filter(Boolean).join(" · "),
        } : row),
      ], {
        title,
        matchOnDescription: true,
        matchOnDetail: true,
        placeHolder: [activeAt, sortedBy, matching.length + " of " + events.length + " events",
          ...conditions.map(([key, value]) => key + "=" + JSON.stringify(value)), coverage]
          .filter(Boolean).join(" · "),
      });
      if (!choice || viewer.disposed) return;
      if (choice.event) return choice.event;
      if (choice === addToWaveform && sequenceView?.addToWaveform) {
        await sequenceView.addToWaveform(matching.map(row => row.event));
        return;
      }
      if (choice === sort) {
        const selectedColumn = await vscode.window.showQuickPick(uvmSequenceSortColumns.map(column => ({ label: column, column })),
          { title: "Sort sequence executions" });
        if (!selectedColumn || viewer.disposed) continue;
        const { column } = selectedColumn;
        const direction = await vscode.window.showQuickPick(["Ascending", "Descending"], { title: "Sort by " + column });
        if (direction === undefined || viewer.disposed) continue;
        order = compareUvmSequences(column, direction === "Descending", bodyThreads);
        sortedBy = column + " · " + direction.toLowerCase();
        rows = makeRows();
        continue;
      }
      if (choice === allFactory || choice === setupFactory || choice === creationFactory) {
        factoryAction = choice === allFactory ? undefined : choice === setupFactory ? "set" : "create";
        continue;
      }
      if (choice === allFactoryTypes || choice === userFactoryTypes || choice === overrideFactoryTypes) {
        factoryType = choice === allFactoryTypes ? "all" : choice === userFactoryTypes ? "user" : "override";
        continue;
      }
      if (choice === sortFactory) {
        const selectedColumn = await vscode.window.showQuickPick([
          "Action", "Original Type", "Override Type", "Override Instance", "Execution Pass", "Priority", "Related Records", "Time",
        ], { title: "Sort factory records" });
        if (!selectedColumn || viewer.disposed) continue;
        const direction = await vscode.window.showQuickPick(["Ascending", "Descending"], {
          title: "Sort by " + selectedColumn,
        });
        if (direction === undefined || viewer.disposed) continue;
        sortFactoryRows(selectedColumn as "Action" | "Original Type" | "Override Type" | "Override Instance" | "Execution Pass" | "Priority" | "Related Records" | "Time",
          direction === "Descending");
        continue;
      }
      if (choice === enableActive || choice === enableVerdi || choice === enableSequences) {
        const view: WaveState = await viewer.ui("snapshot");
        const cursor = parseWaveTick(view.cursorA);
        if (cursor === undefined) {
          void vscode.window.showInformationMessage("Place waveform cursor A at a time tick first.");
          continue;
        }
        const cursorFs = cursor * femtosecondsPerTick(viewer.meta.scale);
        if (choice === enableSequences) {
          sequenceCursorFs = cursorFs;
          activeAt = "At " + cursor + " × " + viewer.meta.scale;
        } else if (choice === enableVerdi) {
          if (!phases && ownerStream) {
            const history = await readVerificationEvents(recordingFile, {
              backend: createVerificationBackend, kind: "transaction", transactionQuery: { stream: ownerStream },
            }, AbortSignal.timeout(30000));
            if (history.truncated || history.invalid) {
              void vscode.window.showInformationMessage("The recorded phase history is incomplete.");
              continue;
            }
            phases = history.events;
          }
          active = undefined;
          verdiRows = verdiActiveUvmObjectionRows(events, cursorFs, phases ?? []);
          activeAt = "Verdi rows at " + cursor + " × " + viewer.meta.scale;
        } else {
          verdiRows = undefined;
          active = activeUvmObjections(events, cursorFs);
          activeAt = "Active at " + cursor + " × " + viewer.meta.scale;
        }
        continue;
      }
      if (choice === disableSequences) {
        sequenceCursorFs = undefined;
        activeAt = undefined;
        continue;
      }
      if (choice === disableActive) {
        active = undefined;
        verdiRows = undefined;
        activeAt = undefined;
        continue;
      }
      if (choice === clear) {
        filters.clear();
        continue;
      }
      const key = await vscode.window.showQuickPick([...attributes.keys()].sort(), {
        title: "Recorded history attribute",
      });
      if (key === undefined || viewer.disposed) continue;
      const values = [...(attributes.get(key) ?? [])].map(value => ({ label: JSON.stringify(value), value }));
      const selected = await vscode.window.showQuickPick(values, { title: "Filter by " + key });
      if (selected) filters.set(key, selected.value);
    }
  }

  async function browseNativeTransaction(
    viewer: Viewer,
    recording: Awaited<ReturnType<typeof readVerificationEvents>>,
    selected: VerificationEvent,
    uvmStreams?: readonly string[],
    scope?: TransactionScope,
    sequenceThreads?: UvmSequenceThreadMatches,
    addToWaveform?: (rows: VerificationEvent[]) => Promise<void>,
  ) {
    const recordingIdentity = recording.coverage && "recordingIdentity" in recording.coverage
      ? recording.coverage.recordingIdentity : undefined;
    await assertFsdbRecordingIdentity(recording.filename, recordingIdentity);
    const byId = new Map(recording.events.flatMap((event) =>
      event.nativeTransaction ? [[event.nativeTransaction.id, event] as const] : [],
    ));
    let details = recording;
    let current = selected;
    const syncRecording = transactionRecording(recording.filename, recordingIdentity);
    while (current.nativeTransaction && !viewer.disposed) {
      const { id, stream, label: title, attributes, callStacks } = current.nativeTransaction;
      selectTransaction(transactionSelections, syncRecording, id);
      const active = vscode.debug.activeDebugSession;
      const phaseRoutine = active?.type === liveDebugType && active.configuration.backend === "vcs-ucli" &&
        current.uvmHistory?.kind === "phase"
        ? uvmPhaseBreakpoint(current.attributes)
        : undefined;
      const phaseIdentity = current.uvmHistory?.kind === "phase"
        ? uvmPhaseIdentity(current.attributes)
        : undefined;
      const objectionStreams = phaseIdentity && uvmStreams
        ? uvmObjectionStreams(uvmStreams, current.attributes) : [];
      const phaseName = String(current.attributes?.phase ?? "");
      const recordedObjection = current.uvmHistory?.phaseId;
      const ownerIdentity = recordedObjection === String(current.attributes?.phase_id)
        ? uvmPhaseIdentity(current.attributes) : undefined;
      const ownerStream = ownerIdentity
        ? uvmStreams?.find(candidate => {
          const history = uvmHistoryStream(candidate);
          return history?.kind === "phase" && history.subject === current.attributes?.domain;
        }) : undefined;
      const items: (vscode.QuickPickItem & {
        tick?: string;
        related?: VerificationEvent;
        transactionId?: string;
        details?: true;
        navigator?: true;
        segmentTimeFs?: bigint;
        timeline?: true;
        addSequence?: true;
        addSequenceMembers?: true;
        frame?: { file: string; line: number };
        phaseBreakpoint?: true;
        liveSequence?: true;
        liveSource?: "members" | "class";
        recordedClass?: { component: string } | { className: string };
        uvmRelated?: { stream: string; matches?: (event: VerificationEvent) => boolean; title: string };
      })[] = [];
      const segment = uvmSequenceSegment(details, current);
      const openSegment = segment && resolve(viewer.uri.fsPath) !== resolve(segment);
      for (const [boundary, tick, nativeTick] of [
        ["start", current.tick, current.nativeTime?.start], ["end", current.endTick, current.nativeTime?.end],
      ]) {
        if (openSegment && current.nativeTime && nativeTick !== undefined)
          items.push({ label: "Go to " + boundary + " · " + (tick ?? nativeTick), description: basename(segment),
            segmentTimeFs: BigInt(nativeTick) * BigInt(current.nativeTime.scaleFs) });
        else if (tick !== undefined &&
            BigInt(tick) >= BigInt(viewer.meta.start) && BigInt(tick) <= BigInt(viewer.meta.end))
          items.push({ label: "Go to " + boundary + " · " + tick, tick });
      }
      let threadNote: string | undefined;
      if (current.uvmSequence?.kind === "sequence" &&
          (openSegment || (viewer.meta.axis !== "frequency" && viewer.meta.axis !== "sweep"))) {
        let execution = sequenceThreads?.get(current);
        if (!sequenceThreads || !recording.events.includes(current)) {
          try {
            const history = await readRecordedUvmSequenceExecution(details, current, createVerificationBackend, AbortSignal.timeout(30000));
            execution = history.execution;
            threadNote = history.note;
          } catch (error) {
            threadNote = error instanceof Error ? error.message : String(error);
          }
          if (viewer.disposed) return;
          await assertFsdbRecordingIdentity(recording.filename, recordingIdentity);
        }
        const scale = openSegment ? undefined : femtosecondsPerTick(viewer.meta.scale);
        for (const event of execution ?? []) {
          const time = BigInt(event.tick) * femtosecondsPerTick(event.scale);
          const tick = scale && time % scale === 0n ? time / scale : undefined;
          const aligned = tick !== undefined && tick >= BigInt(viewer.meta.start) && tick <= BigInt(viewer.meta.end);
          items.push({
            label: (openSegment || aligned ? "Go to " : "") + event.phase + " · Thread " + event.thread,
            description: event.tick + " × " + event.scale + (openSegment ? " · " + basename(segment) : ""),
            ...(openSegment ? { segmentTimeFs: time } : aligned ? { tick: String(tick) } : {}),
          });
        }
      }
      items.push({ label: "Recorded attributes", description: String(attributes.length), details: true });
      items.push({ label: "Open transaction relations", navigator: true });
      items.push({ label: "Open FSDB transaction timeline", timeline: true });
      if (openSegment && current.nativeTime) items.push({
        label: "Open recorded segment at transaction start",
        description: basename(segment),
        segmentTimeFs: BigInt(current.nativeTime.start) * BigInt(current.nativeTime.scaleFs),
      });
      if (current.uvmSequence) items.push({
        label: "Go to recorded " + current.uvmSequence.kind + " class declaration",
        description: current.uvmSequence.className,
        recordedClass: { className: current.uvmSequence.className },
      });
      const className = transactionClassName(current);
      if (className && className !== current.uvmSequence?.className) items.push({
        label: "Go to recorded class declaration",
        description: className,
        recordedClass: { className },
      });
      if (current.uvmSequence && addToWaveform)
        items.push({ label: "Add sequence execution to waveform", addSequence: true });
      if (current.uvmSequence && current.nativeTime)
        items.push({ label: "Add recorded sequence members to waveform", addSequenceMembers: true });
      if (current.uvmSequence?.kind === "sequence" && active?.type === liveDebugType &&
          active.configuration.backend === "vcs-ucli")
        items.push({ label: "Inspect matching live sequence…", liveSequence: true });
      if (phaseRoutine) items.push({
        label: "Set one-shot breakpoint at phase entry",
        description: [current.attributes?.domain, current.attributes?.schedule, current.attributes?.phase]
          .filter(Boolean).join("."),
        phaseBreakpoint: true,
      });
      if (phaseIdentity) {
        for (const event of details.events) {
          if (event === current || event.path !== stream || uvmPhaseIdentity(event.attributes) !== phaseIdentity)
            continue;
          items.push({
            label: "Phase transition · " + event.message,
            description: event.tick ?? "Untimed",
            related: event,
          });
        }
      }
      if (current.uvmFactory) {
        const selectedFactoryEvent = current;
        const title = current.uvmFactory.action === "set" ? "Override instance creations" : "Matching override setup records";
        items.push(
          { label: "Show Original Type declaration", description: current.uvmFactory.originalType,
            recordedClass: { className: current.uvmFactory.originalType } },
          { label: "Show Override Type declaration", description: current.uvmFactory.overrideType,
            recordedClass: { className: current.uvmFactory.overrideType } },
        );
        const reference = callStacks?.begin?.[0];
        if (reference) items.push({
          label: current.uvmFactory.action === "set"
            ? "Show Reference of Override Setup" : "Show Reference of Instance Creation",
          description: reference.file + ":" + reference.line,
          frame: reference,
        });
        const preferred = current.uvmFactory.action === "create"
          ? preferredRecordedUvmFactoryOverride(current, details.events)?.candidate : undefined;
        for (const event of details.events) {
          const relation = recordedUvmFactoryRelation(current, event);
          if (!relation || relation.scope === "unsupported") continue;
          const inferred = event === preferred;
          items.push({
            label: (inferred ? "Likely selected override" : event.uvmFactory?.action === "create" ? "Matching creation" : "Matching override setup") +
              " · " + (event.uvmFactory?.instance || event.message),
            description: [event.tick ?? "Untimed", relation.scope + " scope", "ordered by " + relation.order,
              ...(inferred ? ["UVM priority inference"] : [])].join(" · "),
            related: event,
          });
        }
        items.push({ label: "Browse " + title.toLowerCase(), uvmRelated: {
          stream, matches: event => relatedRecordedUvmFactory(selectedFactoryEvent, event), title,
        } });
      }
      for (const { stream: objectionStream, exact } of objectionStreams.sort((a, b) => Number(b.exact) - Number(a.exact)))
        items.push({
          label: exact ? "Browse objections for this phase instance" : "Browse shared objection stream by phase name",
          description: uvmHistoryStream(objectionStream)?.subject,
          uvmRelated: { stream: objectionStream,
            matches: exact ? event => uvmPhaseIdentity(event.attributes) === phaseIdentity : undefined,
            title: (exact ? "Phase instance objections" : "Shared objection stream") + " · " + phaseName },
        });
      if (ownerStream && ownerIdentity) items.push({
        label: "Browse the owning phase instance",
        uvmRelated: { stream: ownerStream,
          matches: event => uvmPhaseIdentity(event.attributes) === ownerIdentity,
          title: "Owning phase transitions · " + phaseName },
      });
      const source = current.attributes?.source;
      if (current.uvmHistory?.kind === "objection" && typeof source === "string" && source) {
        if (active?.type === liveDebugType && active.configuration.backend === "vcs-ucli") {
          items.push(
            { label: "Inspect live source component", description: source, liveSource: "members" },
            { label: "Go to live source class declaration", description: source, liveSource: "class" },
          );
        }
        if (uvmStreams?.includes(uvmComponentCreationStream)) items.push({
          label: "Browse recorded source component",
          description: source,
          uvmRelated: { stream: uvmComponentCreationStream, matches: event => event.attributes?.full_name === source,
            title: "Recorded component · " + source },
        });
        if (uvmStreams?.includes(uvmComponentObjectIdStream)) items.push({
          label: "Browse recorded source class and object ID",
          description: source,
          uvmRelated: { stream: uvmComponentObjectIdStream, matches: event => event.message === source,
            title: "Recorded class and object ID · " + source },
        });
        if (uvmStreams?.includes(uvmComponentObjectIdStream)) items.push({
          label: "Go to recorded source class declaration",
          description: source,
          recordedClass: { component: source },
        });
      }
      if (stream === uvmComponentObjectIdStream && current.message && current.attributes?.component_class)
        items.push({ label: "Go to recorded class declaration", recordedClass: { component: current.message } });
      for (const relation of "relations" in details ? details.relations ?? [] : []) {
        const master = relation.master === id;
        if (!master && relation.slave !== id) continue;
        const target = master ? relation.slave : relation.master;
        const related = byId.get(target);
        const name = relation.name.replaceAll("_", "-");
        const role = name === "parent-child" ? (master ? "Child" : "Parent")
          : name === "succ-predecessor" ? (master ? "Successor" : "Predecessor")
          : relation.name + (master ? " · Slave" : " · Master");
        items.push({
          label: role + " · " + (related?.nativeTransaction?.label || target),
          description: related?.nativeTransaction?.stream ?? "Load transaction from FSDB",
          related,
          transactionId: target,
        });
      }
      for (const boundary of ["begin", "end"] as const) {
        for (const frame of callStacks?.[boundary] ?? []) {
          items.push({
            label: (boundary === "begin" ? "Begin frame " : "End frame ") + frame.index,
            description: frame.file + ":" + frame.line,
            frame,
          });
        }
      }
      const choice = await vscode.window.showQuickPick(items, {
        title: (title || stream) + " · " + id,
        matchOnDescription: true,
        placeHolder: threadNote,
      });
      if (!choice || viewer.disposed) return;
      await assertFsdbRecordingIdentity(recording.filename, recordingIdentity);
      if (choice.recordedClass) {
        await openRecordedClass(viewer, recording.filename, current, choice.recordedClass, uvmStreams);
        return;
      }
      if (choice.liveSequence && active === vscode.debug.activeDebugSession) {
        await vscode.commands.executeCommand("waveWorkbench.vcsUvmSequence", {
          sequence: current.uvmSequence, name: current.message,
        });
        return;
      }
      if (choice.liveSource && active && source && vscode.debug.activeDebugSession === active) {
        await inspectUvmSourceComponent(active, String(source), choice.liveSource === "class");
        return;
      } else if (choice.related) {
        current = choice.related;
        if (!details.events.includes(current)) details = recording;
      } else if (choice.transactionId !== undefined) {
        details = await readVerificationEvents(recording.filename, {
          backend: createVerificationBackend,
          kind: "transaction",
          scale: viewer.meta.scale,
          recordingIdentity,
          transactionQuery: { id: choice.transactionId },
        }, AbortSignal.timeout(30000));
        current = details.events[0];
      } else if (choice.phaseBreakpoint && phaseRoutine && active && vscode.debug.activeDebugSession === active) {
        await active.customRequest("waveSetVcsRoutineBreakpoint", phaseRoutine);
        void vscode.window.showInformationMessage("Set a VCS breakpoint at phase entry.");
        return;
      } else if (choice.uvmRelated) {
        const { stream: relatedStream, matches, title: relatedTitle } = choice.uvmRelated;
        const history = await readVerificationEvents(recording.filename, {
          backend: createVerificationBackend,
          kind: "transaction",
          scale: viewer.meta.scale,
          recordingIdentity,
          transactionQuery: { stream: relatedStream },
        }, AbortSignal.timeout(30000));
        if (viewer.disposed) return;
        const related = matches ? history.events.filter(matches) : history.events;
        if (!related.length) {
          void vscode.window.showInformationMessage(history.truncated
            ? "No linked records in the loaded portion of this stream."
            : "No linked records in this recording.");
          continue;
        }
        const event = await pickUvmHistoryEvent(viewer, related, relatedTitle,
          history.truncated ? "Recording truncated" : "", !history.truncated && !history.invalid,
          recording.filename, uvmStreams);
        if (viewer.disposed) return;
        if (event) {
          current = event;
          details = history;
          scope = { stream: relatedStream };
          for (const row of history.events)
            if (row.nativeTransaction) byId.set(row.nativeTransaction.id, row);
        }
      } else if (choice.navigator) {
        await openTransactionRelations(viewer, recording.filename, id, recordingIdentity);
        return;
      } else if (choice.segmentTimeFs !== undefined && segment) {
        const target = await openWaveform(segment);
        if (!target) return;
        await assertFsdbRecordingIdentity(recording.filename, recordingIdentity);
        const scale = femtosecondsPerTick(target.meta.scale);
        if (choice.segmentTimeFs % scale) throw Error("The recorded time does not align with the segment time axis.");
        await editWaveView(target, { action: "cursor", tick: String(choice.segmentTimeFs / scale), reveal: true }, AbortSignal.timeout(30000));
        return;
      } else if (choice.addSequence && addToWaveform) {
        await addToWaveform([current]);
        return;
      } else if (choice.addSequenceMembers) {
        const filename = segment ?? recording.filename;
        const snapshot = (await inspectFsdbRecording(filename))?.identity;
        const target = await openWaveform(filename);
        if (!target || target.disposed) return;
        const operation = AbortSignal.timeout(30000);
        const members = await recordedUvmObjectMembers(target.backend, target.meta, current, operation);
        await assertFsdbRecordingIdentity(recording.filename, recordingIdentity);
        await assertFsdbRecordingIdentity(filename, snapshot);
        if (transactionRecording(recording.filename, recordingIdentity) !== syncRecording)
          throw Error("The FSDB recording changed. Reopen the sequence browser.");
        if (target.disposed) return;
        if (!members) {
          void vscode.window.showInformationMessage("No recorded member history can be verified for this sequence object.");
          continue;
        }
        await target.ui("batchAdd", { signals: members.signals });
        await editWaveView(target, { action: "cursor", tick: members.start, reveal: true }, operation);
        return;
      } else if (choice.timeline) {
        // A linked endpoint can live outside the stream or window that opened the browser.
        if (selected.uvmSequence && !recording.events.some(event => event.nativeTransaction?.id === id)) {
          openNativeTimeline(viewer, { ...details, events: [current] }, id, { stream }, undefined, true);
        } else openNativeTimeline(viewer, recording, id, scope, undefined, current.uvmSequence !== undefined);
        return;
      } else if (choice.details) {
        const document = await vscode.workspace.openTextDocument({
          language: "json",
          content: JSON.stringify(current, null, 2),
        });
        await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside });
        return;
      } else if (choice.frame) {
        const { file, line } = choice.frame;
        const document = await vscode.workspace.openTextDocument(
          verificationSource(viewer, recording.filename, file),
        );
        const position = new vscode.Position(line - 1, 0);
        await vscode.window.showTextDocument(document, {
          selection: new vscode.Range(position, position),
        });
        return;
      } else if (choice.tick !== undefined) {
        viewer.panel.reveal(viewer.panel.viewColumn, true);
        await editWaveView(viewer, { action: "cursor", tick: choice.tick, reveal: true }, AbortSignal.timeout(30000));
        return;
      }
    }
  }

  async function addUvmSequenceTracks(viewer: Viewer, filename: string, version: string,
    events: VerificationEvent[], identity?: string,
  ) {
    const sha256 = await fsdbContentHash(filename);
    if (viewer.disposed) return;
    await assertFsdbRecordingIdentity(filename, identity);
    if (transactionRecording(filename) !== version) throw Error("The FSDB recording changed. Reopen the sequence browser.");
    const tracks = new Map<string, UvmSequenceTrack>();
    for (const event of events) {
      const transaction = event.nativeTransaction;
      const time = event.nativeTime;
      if (!event.uvmSequence || !transaction || !time) continue;
      const scale = BigInt(time.scaleFs);
      let track = tracks.get(transaction.stream);
      if (!track) {
        track = { recording: filename, sha256, stream: transaction.stream, executions: [] };
        tracks.set(transaction.stream, track);
      }
      track.executions.push({
        id: transaction.id,
        name: event.message || transaction.stream,
        startFs: String(BigInt(time.start) * scale),
        ...(time.end !== undefined && { endFs: String(BigInt(time.end) * scale) }),
      });
    }
    viewer.panel.reveal(viewer.panel.viewColumn, true);
    await viewer.ui("addUvmSequenceTracks", { tracks: [...tracks.values()] });
  }

  async function selectUvmSequenceTrack(viewer: Viewer, key: unknown, id: unknown, open: boolean) {
    if (typeof key !== "string" || typeof id !== "string") return;
    const track = viewer.document.view?.uvmSequenceTracks?.find(item => uvmSequenceTrackKey(item) === key);
    if (!track?.executions.some(event => event.id === id)) return;
    const snapshot = await inspectFsdbRecording(track.recording);
    const identity = snapshot?.segmented ? snapshot.identity : undefined;
    const version = transactionRecording(track.recording);
    if (await fsdbContentHash(track.recording) !== track.sha256 || transactionRecording(track.recording) !== version)
      throw Error("The UVM track recording changed. Add the executions from the current FSDB.");
    await assertFsdbRecordingIdentity(track.recording, identity);
    if (viewer.disposed) return;
    if (!await viewer.ui("selectUvmSequenceExecution", { track: key, id, position: !open })) return;
    if (!open) {
      selectTransaction(transactionSelections, transactionRecording(track.recording, identity), id);
      return;
    }
    const recording = await readVerificationEvents(track.recording, {
      kind: "transaction", scale: viewer.meta.scale, backend: createVerificationBackend, transactionQuery: { id },
      recordingIdentity: identity,
    }, AbortSignal.timeout(30000));
    if (!viewer.disposed && transactionRecording(track.recording) === version && recording.events[0]?.uvmSequence)
      await browseNativeTransaction(viewer, recording, recording.events[0]);
  }

  async function openRecordedClass(
    viewer: Viewer,
    filename: string,
    current: VerificationEvent,
    target: { component: string } | { className: string },
    streams?: readonly string[],
  ) {
    const operation = AbortSignal.timeout(30000);
    const load = async (stream: string) => {
      const history = await readVerificationEvents(filename, {
        backend: createVerificationBackend, kind: "transaction", transactionQuery: { stream },
      }, operation);
      if (history.truncated) throw Error("The recorded UVM component history exceeds the read limit.");
      return history.events;
    };
    const component = "component" in target ? target.component : undefined;
    const [objects, creations] = component === undefined ? [[], []] : await Promise.all([
      current.path === uvmComponentObjectIdStream ? [current] : load(uvmComponentObjectIdStream),
      streams?.includes(uvmComponentCreationStream) ? load(uvmComponentCreationStream) : [],
    ]);
    if (viewer.disposed) return;
    const matching = objects.filter(event => event.message === component);
    const classes = "className" in target ? [target.className] : [...new Set(matching.flatMap(event =>
      typeof event.attributes?.component_class === "string" ? [event.attributes.component_class] : []))];
    if (classes.length !== 1)
      throw Error(classes.length ? "The recording has multiple dynamic classes for " + component + "." :
        "No dynamic class was recorded for " + component + ".");
    const [className] = classes;
    const files = new Set<string>();
    for (const event of [current, ...matching, ...creations.filter(row => row.attributes?.full_name === component)]) {
      const stacks = event.nativeTransaction?.callStacks;
      for (const frame of [...(stacks?.begin ?? []), ...(stacks?.end ?? [])]) {
        if (/\.(?:svh?|vh?)$/i.test(frame.file)) files.add(verificationSource(viewer, filename, frame.file));
      }
    }
    const documents = new Map<string, Promise<vscode.TextDocument | undefined>>();
    const documentFor = (file: string) => {
      let document = documents.get(file);
      if (!document) {
        document = Promise.resolve(vscode.workspace.openTextDocument(vscode.Uri.file(file)))
          .catch(() => undefined);
        documents.set(file, document);
      }
      return document;
    };
    const project = viewer.document.traceProject;
    const selectedManifest = project && "videManifest" in project
      ? await readTraceBuildManifest(project.videManifest).catch(() => undefined) : undefined;
    const matchingSelected = selectedManifest &&
      selectedManifest.waveformSha256 === await waveformHash(filename);
    const recordingManifest = matchingSelected ? selectedManifest :
      await readAdjacentTraceBuildManifest(filename).catch(() => undefined);
    const sourceHashes = new Map<string, Set<string>>();
    for (const { path, sha256 } of recordingManifest?.files ?? []) {
      for (const candidate of [path, verificationSource(viewer, filename, path)]) {
        const hashes = sourceHashes.get(candidate) ?? new Set<string>();
        hashes.add(sha256);
        sourceHashes.set(candidate, hashes);
      }
    }
    const includeDirectories: string[] = [];
    const projectSources: string[] = [];
    const defines: string[] = [];
    let units: RecordedUvmCompilationUnit[] = [];
    const bindUnits = (groups?: string[][], options?: { defines?: string[]; include_dirs?: string[] }[]) =>
      (groups ?? []).map((files, index) => ({
        files, defines: options?.[index]?.defines, includeDirectories: options?.[index]?.include_dirs,
      }));
    if (project && "filelist" in project) {
      const manifest = await readSimulationFilelist(project.filelist, project.workingDirectory).catch(() => undefined);
      includeDirectories.push(...(manifest?.includeDirectories ?? []), project.workingDirectory);
      if (manifest) {
        projectSources.push(...manifest.sources.map(source => source.path));
        defines.push(...manifest.defines);
        units = bindUnits(manifest.compilationUnits, manifest.compilationUnitOptions);
      }
    } else {
      const manifest = recordingManifest ?? selectedManifest;
      if (manifest) {
        includeDirectories.push(...manifest.include_dirs);
        projectSources.push(...manifest.roots);
        defines.push(...manifest.defines);
        units = bindUnits(manifest.compilation_units, manifest.compilation_unit_options);
      }
    }
    const locate = async (roots: readonly string[]) => {
      const positions = await recordedUvmClassSourceLocations(
        roots, className, async file => (await documentFor(file))?.getText(),
        async (include, parent, unitDirectories) => {
          const binding = viewer.document.rtlBinding;
          const paths = [resolve(dirname(parent), include),
            ...unitDirectories.map(directory => resolve(directory, include)),
            ...includeDirectories.map(directory => resolve(directory, include)),
            ...(binding ? [resolve(binding.testbenchRoot, include)] : [])];
          for (const candidate of new Set(paths))
            if (await documentFor(candidate)) return candidate;
        }, operation, defines, units,
      );
      return (await Promise.all(positions.map(async ({ file, offset, sourceFiles, unresolvedIncludes }) => {
        const document = await documentFor(file);
        return document && { document, position: document.positionAt(offset), sourceFiles, unresolvedIncludes };
      }))).filter(location => location !== undefined);
    };
    const archivedRoots = recordingManifest?.roots ?? [];
    let locations = await locate([...new Set([...files, ...archivedRoots])]);
    if (!locations.length && projectSources.length) locations = await locate(projectSources);
    if (viewer.disposed) return;
    if (!locations.length) {
      const selected = await vscode.window.showOpenDialog({
        title: "Choose source for " + className, canSelectMany: false, filters: { SystemVerilog: ["sv", "svh", "v", "vh"] },
      });
      if (!selected?.length || viewer.disposed) return;
      locations = await locate([selected[0].fsPath]);
      if (!locations.length) throw Error("No declaration matching " + className + " in the selected source.");
    }
    const checks = new Map<string, Promise<"matches" | "differs" | "unknown">>();
    const checkFile = (file: string) => {
      let check = checks.get(file);
      if (!check) {
        check = (async () => {
          const expected = sourceHashes.get(file);
          if (!expected) return "unknown";
          const document = await documentFor(file);
          if (!document) return "unknown";
          if (document.isDirty) return "differs";
          const hash = await waveformHash(file).catch(() => undefined);
          return hash === undefined ? "unknown" : expected.has(hash) ? "matches" : "differs";
        })();
        checks.set(file, check);
      }
      return check;
    };
    const candidates = await Promise.all(locations.map(async location => {
      const path = location.document.uri.fsPath;
      const results = await Promise.all(location.sourceFiles.map(file => checkFile(file)));
      const differences = location.sourceFiles.filter((_, index) => results[index] === "differs");
      const matchesRecording = !location.unresolvedIncludes?.length && results.every(result => result === "matches");
      const detail = matchesRecording ? "Source chain matches the recording build" : differences.length
        ? "Source differs from the recording build · " + differences.map(file => basename(file)).join(", ")
        : recordingManifest && location.unresolvedIncludes?.length
          ? "Unresolved includes · " + location.unresolvedIncludes.join(", ")
          : recordingManifest ? "Source chain hashes unavailable" : undefined;
      const rank = matchesRecording ? 2 : differences.length ? 0 : 1;
      return { label: className, description: path + ":" + (location.position.line + 1), detail, location, matchesRecording, rank };
    }));
    const unique = new Map<string, (typeof candidates)[number]>();
    for (const candidate of candidates) {
      const key = JSON.stringify([candidate.location.document.uri.fsPath, candidate.location.position]);
      if ((unique.get(key)?.rank ?? -1) < candidate.rank) unique.set(key, candidate);
    }
    const verified = [...unique.values()].filter(candidate => candidate.matchesRecording);
    const preferred = verified.length ? verified : [...unique.values()];
    const chosen = preferred.length === 1 && (verified.length || !recordingManifest)
      ? preferred[0].location
      : (await vscode.window.showQuickPick(preferred, {
          title: "Recorded class declaration", matchOnDetail: true,
        }))?.location;
    if (!chosen || viewer.disposed) return;
    await vscode.window.showTextDocument(chosen.document, { selection: new vscode.Range(chosen.position, chosen.position) });
  }

  async function inspectUvmSourceComponent(session: vscode.DebugSession, name: string, classOnly: boolean) {
    const component: { instanceId: string; identity?: string; variablesReference: number; tick: string; scale: string } =
      await session.customRequest("waveVcsUvmComponent", { name });
    const goToDeclaration = (variable: { evaluateName?: string; variablesReference: number }, classDeclaration = false) =>
      vscode.commands.executeCommand("waveWorkbench.vcsGoToDeclaration", {
        sessionId: session.id, container: {}, variable, classDeclaration,
      });
    if (classOnly) {
      await goToDeclaration(component, true);
      return;
    }
    type Member = { name: string; value: string; evaluateName?: string; variablesReference: number };
    const stack = [{ label: name, variablesReference: component.variablesReference }];
    const classItem = { label: "Go to Class Declaration" };
    const back = { label: "$(arrow-left) Back" };
    while (stack.length && vscode.debug.activeDebugSession === session) {
      const { label, variablesReference } = stack[stack.length - 1];
      const { variables } = await session.customRequest("variables", { variablesReference }) as { variables: Member[] };
      const choice = await vscode.window.showQuickPick<vscode.QuickPickItem & { member?: Member }>([
        ...(stack.length === 1 && component.identity ? [classItem] : []),
        ...variables.map(member => ({ label: member.name, description: member.value, member })),
        ...(stack.length > 1 ? [back] : []),
      ], {
        title: "VCS UVM Object · " + label,
        placeHolder: [component.identity, "UVM instance " + component.instanceId,
          component.tick + " × " + component.scale].filter(Boolean).join(" · "),
        matchOnDescription: true,
      });
      if (!choice || vscode.debug.activeDebugSession !== session) return;
      if (choice === classItem) {
        await goToDeclaration(component, true);
        return;
      }
      if (choice === back) {
        stack.pop();
        continue;
      }
      const member = choice.member;
      if (member?.variablesReference) stack.push({ label: label + "." + member.name, variablesReference: member.variablesReference });
      else if (member?.evaluateName) {
        await goToDeclaration(member);
        return;
      }
    }
  }

  async function openTransactionRelations(viewer: Viewer, file: string, id: string, identity?: string) {
    await showTransactionRelations(vscode, file, id, viewer.meta.scale, createVerificationBackend,
      async (event, boundary) => {
        const tick = boundary === "start" ? event.tick : event.endTick;
        if (viewer.disposed || tick === undefined || BigInt(tick) < BigInt(viewer.meta.start) ||
            BigInt(tick) > BigInt(viewer.meta.end))
          throw Error("This transaction boundary is outside the open waveform.");
        viewer.panel.reveal(viewer.panel.viewColumn, true);
        await editWaveView(viewer, { action: "cursor", tick, reveal: true }, AbortSignal.timeout(30000));
      }, error => report(error instanceof Error ? error : Error(String(error))), transactionSelections,
      (event, className) => openRecordedClass(viewer, file, event, { className }), identity);
  }

  const transactionMarkOwners = new WeakMap<Viewer, symbol>();
  const transactionTabs = new WeakMap<Viewer, Set<TransactionTimelineTab>>();
  const transactionRestorations = new WeakMap<Viewer, AbortController>();

  function openNativeTimeline(
    viewer: Viewer,
    recording: Awaited<ReturnType<typeof readVerificationEvents>>,
    id?: string,
    scope?: TransactionScope,
    column?: vscode.ViewColumn,
    markInitialSelection = false,
  ) {
    const partial = recording.truncated || recording.invalid > 0 ||
      recording.coverage?.finalized === false || (recording.coverage?.unaligned ?? 0) > 0;
    const filename = recording.filename;
    const identity = recording.coverage && "recordingIdentity" in recording.coverage
      ? recording.coverage.recordingIdentity : undefined;
    const saved = !scope && trackLayout(viewer, filename);
    const existing = saved && [...(transactionTabs.get(viewer) ?? [])].find(tab =>
      tab.restoreTracks && resolve(tab.filename) === resolve(filename) &&
      tab.recording === transactionRecording(filename, identity));
    if (existing && id === undefined) {
      existing.reveal();
      return;
    }
    const tab = transactionTimeline(viewer, filename, scope, partial, identity)
      .show(recording.events, column, id, undefined, markInitialSelection);
    if (saved && tab.restoreTracks) {
      void tab.restoreTracks(saved, new AbortController().signal).catch(error => {
        if (!viewer.disposed) report(error);
      });
    }
  }

  function transactionTimeline(viewer: Viewer, filename: string, scope?: TransactionScope, partial = false,
    recordingIdentity?: string,
  ) {
    const { scale, axis, start, end } = viewer.meta;
    const open = transactionTabs.get(viewer) ?? new Set<TransactionTimelineTab>();
    transactionTabs.set(viewer, open);
    const statVersion = transactionRecording(filename);
    const version = transactionRecording(filename, recordingIdentity);
    const readTimelineEvents = (options: Parameters<typeof readVerificationEvents>[1], signal: AbortSignal) =>
      readVerificationEvents(filename, { ...options, recordingIdentity }, signal);
    const scopeKey = (item?: TransactionScope) =>
      JSON.stringify([item?.stream, item?.start, item?.end, scale]);
    let clock: TransactionTimelineClock | undefined;
    if (axis !== "frequency" && axis !== "sweep" && BigInt(start) < BigInt(end)) {
      const listeners = viewer.transactionTimeListeners ??= new Set();
      clock = {
        bounds: { start: String(start), end: String(end) },
        scale,
        current() {
          const view = viewer.document.view;
          const first = view?.start ?? start;
          const last = view?.end ?? end;
          return {
            start: String(first),
            end: String(last),
            cursor: String(viewer.rtlCursor?.tick ?? view?.cursorA ?? first),
          };
        },
        subscribe(change) {
          listeners.add(change);
          return { dispose() { listeners.delete(change); } };
        },
        async apply(change) {
          await assertFsdbRecordingIdentity(filename, recordingIdentity);
          if (viewer.disposed || viewer.meta.scale !== scale)
            return Promise.reject(Error("The synchronized waveform is unavailable."));
          const args = "cursor" in change ? { action: "cursor", tick: change.cursor }
            : { action: "window", ...change };
          return editWaveView(viewer, args, AbortSignal.timeout(30000));
        },
        ...(partial || scope?.start !== undefined ? {
          async readWindow(range, signal, overviewMode: TransactionOverviewMode = "transaction-start") {
            const operation = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
            const result = await readTimelineEvents({
              backend: createVerificationBackend,
              kind: "transaction",
              scale,
              transactionQuery: { ...range, stream: scope?.stream },
            }, operation);
            let overview;
            if (result.truncated) {
              const density = await readTimelineEvents({
                backend: createVerificationBackend,
                kind: "transaction",
                scale,
                transactionQuery: { ...range, stream: scope?.stream, overviewBins: 128, overviewMode },
              }, operation);
              if ("transactionOverview" in density && density.transactionOverview?.length)
                overview = {
                  counts: density.transactionOverview,
                  partial: density.truncated || density.invalid > 0 || density.coverage?.finalized === false,
                  semantics: density.transactionOverviewSemantics,
                };
            }
            return {
              events: result.events,
              overview,
              partial: result.truncated || result.invalid > 0 ||
                result.coverage?.finalized === false || (result.coverage?.unaligned ?? 0) > 0,
            };
          },
          async readPage(range, offset, limit, signal) {
            const result = await readTimelineEvents({
              backend: createVerificationBackend,
              kind: "transaction",
              scale,
              limit,
              transactionQuery: { ...range, stream: scope?.stream, offset },
            }, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
            if (!("transactionOffset" in result) || result.transactionOffset !== offset)
              throw Error("The FSDB reader does not support paging transaction windows.");
            return { events: result.events, more: result.truncated };
          },
        } : {}),
      };
    }
    function newMark() {
      const owner = Symbol();
      return (event?: VerificationEvent) => {
        if (viewer.disposed) return;
        const start = parseWaveTick(event?.tick);
        const timed = scale === viewer.meta.scale && start !== undefined &&
          viewer.meta.axis !== "frequency" && viewer.meta.axis !== "sweep";
        if (timed) transactionMarkOwners.set(viewer, owner);
        else {
          if (transactionMarkOwners.get(viewer) !== owner) return;
          transactionMarkOwners.delete(viewer);
        }
        void viewer.ui("markTransactionBoundaries", timed ? { start: String(start), end: event?.endTick } : {})
          .catch(error => { if (!viewer.disposed) report(error); });
      };
    }
    async function keys(orderKey: string, signal: AbortSignal, query?: TransactionScope) {
      const result = await readTimelineEvents({
        backend: createVerificationBackend, kind: "transaction", scale,
        transactionQuery: { ...query, orderKey },
      }, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
      if (!("transactionOrderKeys" in result) || !result.transactionOrderKeys)
        throw Error("The FSDB reader does not support querying transaction keys.");
      return {
        keys: result.transactionOrderKeys,
        partial: result.truncated || result.invalid > 0 || result.coverage?.finalized === false,
        scaleFs: result.coverage?.scaleFs,
      };
    }
    function assertCurrent() {
      if (viewer.disposed || viewer.meta.scale !== scale)
        throw Error("The synchronized waveform is unavailable.");
      if (transactionRecording(filename) !== statVersion)
        throw Error("The FSDB recording changed. Reopen the timeline.");
    }
    async function readTransactionCatalog(signal?: AbortSignal) {
      assertCurrent();
      const timeout = AbortSignal.timeout(30000);
      const catalog = await readTimelineEvents({
        backend: createVerificationBackend, kind: "transaction",
        transactionQuery: { streamsOnly: true },
      }, signal ? AbortSignal.any([signal, timeout]) : timeout);
      assertCurrent();
      signal?.throwIfAborted();
      return catalog;
    }
    async function listStreams(signal?: AbortSignal) {
      const catalog = await readTransactionCatalog(signal);
      return "transactionStreams" in catalog ? catalog.transactionStreams ?? [] : [];
    }
    async function pickStreams(title: string, signal?: AbortSignal) {
      const streams = await listStreams(signal);
      const cancellation = new vscode.CancellationTokenSource();
      const cancel = () => cancellation.cancel();
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const picked = await vscode.window.showQuickPick(streams, {
          canPickMany: true, title,
        }, cancellation.token);
        signal?.throwIfAborted();
        assertCurrent();
        return picked;
      } finally {
        signal?.removeEventListener("abort", cancel);
        cancellation.dispose();
      }
    }
    const ordering: TransactionTimelineOrdering = {
      keys: (orderKey, signal) => keys(orderKey, signal, scope),
      async details(ids, signal) {
        const result = await readTimelineEvents({
          backend: createVerificationBackend, kind: "transaction", scale,
          limit: ids.length, transactionQuery: { ids },
        }, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
        return result.events;
      },
    };
    async function prepare(definition: VirtualStreamDefinition, signal: AbortSignal, preview = true, rowIds?: Set<string>) {
      assertCurrent();
      return prepareVirtualStream(filename, definition, {
        ...ordering, keys: (key, signal) => keys(key, signal, definition.scope),
      }, clock, assertCurrent, signal, preview, rowIds);
    }
    function virtualDefinitions() {
      return (viewer.document.virtualStreams ?? []).filter(definition =>
        resolve(definition.recording ?? viewer.uri.fsPath) === resolve(filename));
    }
    function displayDefinition(ref: TransactionTrackRef) {
      const [kind, name] = ref;
      return kind === "virtual" ? virtualDefinitions().find(definition => definition.name === name) :
        { name, scope: { stream: name }, expressions: ["1"] };
    }
    async function messageTransactions(definition: VirtualStreamDefinition, signal: AbortSignal, included?: ReadonlySet<string>) {
      const types = await keys("type", signal, definition.scope);
      signal.throwIfAborted();
      assertCurrent();
      if (types.partial) throw Error("Cannot separate messages with incomplete transaction type coverage.");
      const ids = new Set<string>();
      let other = false;
      for (const [id, type] of types.keys) {
        if (included && !included.has(id)) continue;
        if (type?.[1] === "Message" || type?.[1] === "Action") ids.add(id);
        else other = true;
      }
      return { ids, mixed: ids.size > 0 && other };
    }
    async function readParentKeys(definition: VirtualStreamDefinition, signal: AbortSignal) {
      const result = await keys("parents", signal, definition.scope);
      signal.throwIfAborted();
      assertCurrent();
      if (result.partial) throw Error("Cannot assign hierarchy rows with incomplete parent transaction IDs.");
      return result;
    }
    const nativeRows = new Map<string, VerdiTransactionRows>();
    async function assignDisplayRows(ref: TransactionTrackRef, definition: VirtualStreamDefinition, signal: AbortSignal,
      parentKeys?: Awaited<ReturnType<typeof readParentKeys>>) {
      const nativeLayout = isVerdiHierarchyMode(ref[3]);
      const members = ref[0] === "virtual" ? await prepare(definition, signal, false) : undefined;
      const [starts, ends, parents] = await Promise.all([
        keys("start", signal, definition.scope), keys("end", signal, definition.scope),
        isHierarchyRowMode(ref[3]) && !nativeLayout ? parentKeys ?? readParentKeys(definition, signal) : undefined,
      ]);
      signal.throwIfAborted();
      assertCurrent();
      if (starts.partial || ends.partial || members?.partial || starts.scaleFs !== ends.scaleFs ||
          !parseWaveTick(starts.scaleFs))
        throw Error("Cannot assign display rows with incomplete transaction timing.");
      const included = members && new Set(members.stream.ids);
      const messageIds = separatesTransactionMessages(ref[3]) && !nativeLayout ?
        (await messageTransactions(definition, signal, included)).ids : undefined;
      const startKeys = included ? starts.keys.filter(([id]) => included.has(id)) : starts.keys;
      if (nativeLayout) {
        const mode = ref[3];
        if (!isVerdiHierarchyMode(mode)) throw Error("Expected a Verdi row layout.");
        const sha256 = await fsdbContentHash(filename);
        signal.throwIfAborted();
        assertCurrent();
        const home = vscode.workspace.getConfiguration("waveWorkbench", vscode.Uri.file(filename)).get<string>("verdiHome") ||
          process.env.VERDI_HOME || process.env.NOVAS_HOME;
        const ids = new Set(startKeys.map(([id]) => id));
        const previous = trackLayout(viewer, filename)?.verdiRows?.find(row =>
          row.stream === ref[1] && row.mode === mode && row.waveformSha256 === sha256);
        const rows = previous ? verifyVerdiTransactionRows(previous.rows, ids) :
          await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: "Reading Verdi transaction rows · " + ref[1], cancellable: true,
          }, async (progress, token) => {
            const cancellation = new AbortController();
            const listener = token.onCancellationRequested(() => cancellation.abort());
            if (token.isCancellationRequested) cancellation.abort();
            try {
              const operation = AbortSignal.any([signal, cancellation.signal]);
              return await readNativeVerdiTransactionRows(filename, ref[1], ids, separatesTransactionMessages(mode),
                home, operation, count => progress.report({ message: count + " / " + ids.size + " transactions" }));
            } finally {
              listener.dispose();
            }
          });
        signal.throwIfAborted();
        assertCurrent();
        if (rows.length) nativeRows.set(JSON.stringify([ref[1], mode]), {
          stream: ref[1], mode, waveformSha256: sha256, rows: rows.map(row => [...row]),
        });
        return { rows, verdiRowCount: rows.length, scaleFs: starts.scaleFs,
          starts: new Map(starts.keys), ends: new Map(ends.keys) };
      }
      const hierarchy = parents && transactionHierarchyRows(startKeys, ends.keys, parents.keys, messageIds);
      const rows = hierarchy?.rows ?? transactionDisplayRows(startKeys, ends.keys, messageIds);
      return { rows, verdiRowCount: hierarchy?.verdiRowCount, scaleFs: starts.scaleFs,
        starts: new Map(starts.keys), ends: new Map(ends.keys) };
    }
    const displayRowCache = new Map<string, Awaited<ReturnType<typeof assignDisplayRows>>>();
    async function displayRows(ref: TransactionTrackRef, definition: VirtualStreamDefinition, signal: AbortSignal,
      parentKeys?: Awaited<ReturnType<typeof readParentKeys>>) {
      assertCurrent();
      signal.throwIfAborted();
      const key = JSON.stringify([ref[0], ref[3], definition]);
      const cached = displayRowCache.get(key);
      if (cached) return cached;
      const assigned = await assignDisplayRows(ref, definition, signal, parentKeys);
      displayRowCache.set(key, assigned);
      return assigned;
    }
    function displayRowLabel(ref: TransactionTrackRef) {
      if (ref[2] === undefined) return ref[1];
      const description = ref[3] === "messages" ? "Separate messages · Row " :
        ref[3] === "verdi-hierarchy-messages" ? "Verdi hierarchy with separate messages · Row " :
        ref[3] === "verdi-hierarchy" ? "Verdi hierarchy row " :
        ref[3] === "hierarchy-messages" ? "Hierarchy with separate messages · Row " :
        ref[3] === "hierarchy" ? "Hierarchy row " : "Display row ";
      return ref[1] + " · " + description + (ref[2] + 1);
    }
    function show(events: VerificationEvent[], column?: vscode.ViewColumn, id?: string,
      virtual?: Awaited<ReturnType<typeof prepareVirtualStream>>,
      markInitialSelection = false,
    ) {
      return showTransactionTimeline(vscode, filename, events, transactionSelections,
        id => openTransactionRelations(viewer, filename, id, recordingIdentity),
        async (id, signal) => {
          const result = await readTimelineEvents({
            backend: createVerificationBackend, kind: "transaction", scale,
            transactionQuery: { id },
          }, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
          return result.events[0];
        },
        error => report(error instanceof Error ? error : Error(String(error))),
        newMark(), id, virtual?.partial ?? partial, virtual?.clock ?? clock,
        virtual ? { ...ordering, keys: (key, signal) => keys(key, signal) } : ordering, {
        open,
        recordingIdentity,
        scope: virtual ? virtualStreamScope(virtual.stream.definition.name) : scopeKey(scope),
        stream: virtual ? undefined : scope?.stream,
        nativeScope: scope,
        column,
        markInitialSelection,
        pickStreams,
        async pickTracks(selected, signal) {
          const streams = await listStreams(signal);
          const refs: TransactionTrackRef[] = [
            ...streams.map((stream): TransactionTrackRef => ["native", stream]),
            ...virtualDefinitions().map((definition): TransactionTrackRef => ["virtual", definition.name]),
          ];
          const available = new Map(refs.map(ref => [JSON.stringify(ref), ref]));
          const current = new Set(selected.map(ref => JSON.stringify(ref)));
          for (const ref of selected) {
            const key = JSON.stringify(ref);
            if (!available.has(key)) available.set(key, ref);
          }
          const items = [...available].map(([key, ref]) => ({
            ref, key, label: displayRowLabel(ref),
            description: ref[0] === "virtual" ? "Virtual stream" : "Native stream",
            picked: current.has(key),
          }));
          const picked = await vscode.window.showQuickPick(items, {
            canPickMany: true, title: "Choose tracks for the transaction timeline",
          });
          if (!picked || signal.aborted) return;
          const keys = new Set(picked.map(item => item.key));
          return [...selected.filter(ref => keys.has(JSON.stringify(ref))),
            ...picked.filter(item => !current.has(item.key)).map(item => item.ref)];
        },
        async countDisplayRows(ref, signal, mode) {
          const definition = displayDefinition(ref);
          if (!definition) throw Error("Stream is unavailable in this recording.");
          const sample: TransactionTrackRef = mode ? [ref[0], ref[1], 0, mode] : ref;
          return (await displayRows(sample, definition, signal)).rows.length;
        },
        async hierarchyLayout(ref, signal, mode = "hierarchy") {
          const definition = displayDefinition(ref);
          if (!definition) return;
          if (isVerdiHierarchyMode(mode)) {
            const row: TransactionTrackRef = [ref[0], ref[1], 0, mode];
            const { rows } = await displayRows(row, definition, signal);
            return { rowCount: rows.length, verdiRowCount: rows.length };
          }
          const parents = await readParentKeys(definition, signal);
          const ids = new Set(parents.keys.map(([id]) => id));
          if (!parents.keys.some(([, entry]) => entry?.[1].split(",").some(id => ids.has(id)))) return;
          const row: TransactionTrackRef = [ref[0], ref[1], 0, mode];
          const layout = await displayRows(row, definition, signal, parents);
          return { rowCount: layout.rows.length, verdiRowCount: layout.verdiRowCount ?? 0 };
        },
        async hasMixedMessageRows(ref, signal) {
          const definition = displayDefinition(ref);
          if (!definition) return false;
          const members = ref[0] === "virtual" ? await prepare(definition, signal, false) : undefined;
          if (members?.partial) throw Error("Cannot check message rows with incomplete transaction coverage.");
          return (await messageTransactions(definition, signal, members && new Set(members.stream.ids))).mixed;
        },
        async readRelationNames(signal) {
          const catalog = await readTransactionCatalog(signal);
          return "transactionRelationNames" in catalog ? catalog.transactionRelationNames ?? [] : [];
        },
        async readRelatedTracks(id, roles, signal) {
          assertCurrent();
          const operation = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
          const records = new Map<string, VerificationEvent>();
          const links: ReturnType<typeof transactionLinkIndex> = new Map();
          const attempted = new Set<string>();
          let incomplete = false;
          const read = (ids: string[]) => readTimelineEvents({
            backend: createVerificationBackend, kind: "transaction", scale,
            limit: ids.length, transactionQuery: ids.length === 1 ? { id: ids[0] } : { ids },
          }, operation);
          const collect = (result: Awaited<ReturnType<typeof read>>, requested: string[]) => {
            incomplete ||= Boolean(result.truncated || result.invalid || result.coverage?.finalized === false);
            const expected = new Set(requested);
            const batchLinks = transactionLinkIndex("relations" in result ? result.relations ?? [] : []);
            for (const event of result.events) {
              const native = event.nativeTransaction;
              if (!native?.stream || !expected.delete(native.id)) continue;
              records.set(native.id, event);
              links.set(native.id, batchLinks.get(native.id) ?? []);
            }
            incomplete ||= expected.size > 0;
          };
          async function readOne(target: string) {
            try {
              collect(await read([target]), [target]);
            } catch (error) {
              operation.throwIfAborted();
              if (!(error instanceof Error) || !error.message.startsWith("FSDB transaction ID not found or unreadable:"))
                throw error;
              incomplete = true;
            }
          }
          async function load(ids: Iterable<string>) {
            const pending = [...new Set(ids)].filter(target => !attempted.has(target));
            for (const target of pending) attempted.add(target);
            for (let offset = 0; offset < pending.length; offset += 512) {
              const batch = pending.slice(offset, offset + 512);
              if (batch.length === 1) {
                await readOne(batch[0]);
                continue;
              }
              const result = await read(batch);
              if ("idBatchApplied" in result && result.idBatchApplied) collect(result, batch);
              else for (const target of batch) await readOne(target);
            }
          }
          const adjacent = (target: string, role: string) =>
            (links.get(target) ?? []).filter(link => link.role === role).map(link => link.id);
          await load([id]);
          if (!records.has(id)) throw Error("The selected transaction could not be read.");
          const targets = new Set<string>();
          for (const role of roles) {
            if (role === "All ancestors" || role === "All descendants") {
              const incoming = role === "All ancestors";
              const directions = incoming ? ["Parent", "Predecessor"] : ["Child", "Successor"];
              // A Verdi ancestor or descendant path follows one relation family throughout.
              for (const direction of directions) {
                const seen = new Set([id]);
                let frontier = [id];
                while (frontier.length) {
                  const next = new Set(frontier.flatMap(target => adjacent(target, direction))
                    .filter(target => !seen.has(target)));
                  for (const target of next) {
                    seen.add(target);
                    targets.add(target);
                  }
                  await load(next);
                  frontier = [...next];
                }
              }
            } else if (role === "Siblings") {
              const parents = adjacent(id, "Parent");
              await load(parents);
              for (const parent of parents)
                for (const sibling of adjacent(parent, "Child")) targets.add(sibling);
            } else if (role.startsWith("From ") || role.startsWith("To ")) {
              const from = role.startsWith("From ");
              const name = role.slice(from ? 5 : 3);
              const endpoint = from ? "Master" : "Slave";
              for (const link of links.get(id) ?? [])
                if (link.role === endpoint && link.name === name) targets.add(link.id);
            } else {
              for (const target of adjacent(id, role)) targets.add(target);
            }
          }
          targets.delete(id);
          await load(targets);
          operation.throwIfAborted();
          assertCurrent();
          return {
            endpoints: [...targets].flatMap(target => {
              const event = records.get(target);
              return event ? [event] : [];
            }),
            incomplete,
          };
        },
        async readTracks(refs, signal) {
          const sources: TransactionTrackSource[] = [];
          const nativeNames = refs.some(([kind]) => kind === "native") ? new Set(await listStreams(signal)) : new Set();
          for (const ref of refs) {
            signal.throwIfAborted();
            const [kind, name, row] = ref;
            let label = displayRowLabel(ref);
            const definition = kind === "virtual" || nativeNames.has(name) ? displayDefinition(ref) : undefined;
            try {
              if (!definition) throw Error("Stream is unavailable in this recording.");
              let rowIds: Set<string> | undefined;
              let reader: TransactionTimelineClock | undefined;
              if (row !== undefined) {
                const assigned = await displayRows(ref, definition, signal);
                rowIds = assigned.rows[row] ?? new Set<string>();
                const ids = [...rowIds];
                if (clock) reader = virtualStreamClock(clock, ids, {
                  keys: ids.map(id => [id, assigned.starts.get(id) ?? null]),
                  partial: false, scaleFs: assigned.scaleFs,
                }, {
                  keys: ids.map(id => [id, assigned.ends.get(id) ?? null]),
                  partial: false, scaleFs: assigned.scaleFs,
                }, ordering.details, false);
                if (ref[3] === undefined && assigned.rows.length === 1 && row === 0 && !refs.some(ref =>
                  ref[0] === kind && ref[1] === name && ref[2] === undefined)) label = name;
              } else {
                reader = kind === "virtual" ? (await prepare(definition, signal, false)).clock :
                  transactionTimeline(viewer, filename, { stream: name }, true, recordingIdentity).clock;
              }
              if (!reader?.readWindow) throw Error("Stream is unavailable in this recording.");
              sources.push({
                ref, label, transactionIds: rowIds, readWindow: reader.readWindow, readPage: reader.readPage,
                async filter(expressions, signal) {
                  const input = { ...definition, expressions: kind === "virtual" ?
                    [...definition.expressions, ...expressions] : expressions };
                  const filtered = await prepare(input, signal, false, rowIds);
                  if (!filtered.clock?.readWindow) throw Error("Stream timing is unavailable.");
                  return filtered.clock;
                },
              });
            } catch (error) {
              signal.throwIfAborted();
              sources.push({ ref, label, async readWindow() { throw error; } });
            }
          }
          assertCurrent();
          return sources;
        },
        saveTracks(refs, conditions, collapsed, text, overviewMode) {
          saveTrackLayout(viewer, filename, refs, conditions, collapsed, text, [...nativeRows.values()], overviewMode);
        },
        async createVirtualStream(definition, column, signal) {
          const baseline = transactionRestorations.get(viewer);
          const saved = () => viewer.document.virtualStreams ?? [];
          const exists = () => saved().some(item => item.name === definition.name);
          if (exists()) throw Error("A virtual stream with this name already exists.");
          const entry = { ...definition, recording: filename === viewer.uri.fsPath ? undefined : filename };
          const result = await prepare(entry, signal);
          signal.throwIfAborted();
          if (baseline !== transactionRestorations.get(viewer))
            throw Error("The waveform project changed. Create the virtual stream again.");
          if (exists()) throw Error("A virtual stream with this name already exists.");
          if (!result.stream.ids.length)
            throw Error(result.partial ? "No matching transactions in the available data." : "No matching transactions.");
          changeVirtualStreams(viewer, [...saved(), entry]);
          show(result.events, column, undefined, result);
        },
        async reopenVirtualStreams(column, signal) {
          const definitions = viewer.document.virtualStreams;
          if (!definitions?.length) {
            void vscode.window.showInformationMessage("No FSDB virtual streams in this project.");
            return;
          }
          const selected = await vscode.window.showQuickPick(definitions.map(definition => ({
            label: definition.name, description: definition.recording, definition,
          })), { title: "Open FSDB virtual stream" });
          if (selected && !signal.aborted && viewer.document.virtualStreams?.includes(selected.definition))
            await reopenVirtualStream(viewer, selected.definition, column, signal);
        },
        removeVirtualStream(name) {
          const definitions = viewer.document.virtualStreams;
          if (definitions?.some(definition => definition.name === name)) {
            const remaining = definitions.filter(definition => definition.name !== name);
            changeVirtualStreams(viewer, remaining.length ? remaining : undefined);
          }
          for (const tab of [...open]) if (tab.virtual === name) tab.dispose();
        },
        async openStreams(column) {
          const picked = await pickStreams("Open FSDB transaction streams in tabs");
          for (const stream of picked ?? []) {
            assertCurrent();
            const next = { ...scope, stream };
            const existing = [...open].find(tab => tab.recording === version && tab.scope === scopeKey(next));
            if (existing) {
              existing.reveal();
              continue;
            }
            const result = await readTimelineEvents({
              backend: createVerificationBackend, kind: "transaction", scale, transactionQuery: next,
            }, AbortSignal.timeout(30000));
            assertCurrent();
            const alreadyOpen = [...open].find(tab => tab.recording === version && tab.scope === scopeKey(next));
            if (alreadyOpen) alreadyOpen.reveal();
            else openNativeTimeline(viewer, result, undefined, next, column);
          }
        },
      }, virtual?.stream, async signal => {
        if (virtual) {
          const result = await prepare(virtual.stream.definition, signal);
          return { events: result.events, partial: result.partial };
        }
        const result = await readTimelineEvents({
          backend: createVerificationBackend, kind: "transaction", scale, recordingIdentity,
        }, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
        return {
          events: result.events,
          partial: result.truncated || result.invalid > 0 ||
            result.coverage?.finalized === false || (result.coverage?.unaligned ?? 0) > 0,
        };
      });
    }
    return { clock, prepare, show };
  }

  function trackLayout(viewer: Viewer, filename: string) {
    const path = resolve(filename);
    return viewer.document.transactionTrackLayouts?.find(layout =>
      resolve(layout.recording ?? viewer.uri.fsPath) === path);
  }

  function saveTrackLayout(
    viewer: Viewer, filename: string, tracks: TransactionTrackRef[], conditions?: TransactionTrackConditions[],
    collapsed?: TransactionTrackRef[], text?: TransactionTrackText | null, nativeRows: VerdiTransactionRows[] = [],
    overviewMode?: import("./wave-virtual-stream-project").TransactionOverviewMode,
  ) {
    const document = viewer.document;
    const previous = trackLayout(viewer, filename);
    const keys = new Set(tracks.map(track => JSON.stringify(track)));
    const savedConditions = conditions ?? previous?.conditions?.filter(item =>
      !item.track || keys.has(JSON.stringify(item.track)));
    const savedCollapsed = collapsed ?? previous?.collapsed?.filter(ref => keys.has(JSON.stringify(ref)));
    const streams = new Set(tracks.map(([kind, name]) => JSON.stringify([kind, name])));
    const chosenText = text === undefined ? previous?.text : text;
    const savedText = chosenText && {
      ...chosenText, streams: chosenText.streams.filter(entry => streams.has(JSON.stringify(entry.stream))),
    };
    const nativeByStream = new Map([...(previous?.verdiRows ?? []), ...nativeRows].map(entry =>
      [JSON.stringify([entry.stream, entry.mode]), entry]));
    const savedNativeRows = [...nativeByStream.values()].filter(entry =>
      tracks.some(ref => ref[0] === "native" && ref[1] === entry.stream && ref[3] === entry.mode));
    if (JSON.stringify(previous?.tracks ?? []) === JSON.stringify(tracks) &&
        JSON.stringify(previous?.conditions ?? []) === JSON.stringify(savedConditions ?? []) &&
        JSON.stringify(previous?.collapsed ?? []) === JSON.stringify(savedCollapsed ?? []) &&
        JSON.stringify(previous?.text ?? null) === JSON.stringify(savedText ?? null) &&
        previous?.overviewMode === overviewMode &&
        JSON.stringify(previous?.verdiRows ?? []) === JSON.stringify(savedNativeRows)) return;
    const remaining = (document.transactionTrackLayouts ?? []).filter(layout => layout !== previous);
    if (tracks.length || savedConditions?.length || savedText) remaining.push({
      recording: resolve(filename) === resolve(viewer.uri.fsPath) ? undefined : filename,
      tracks,
      ...(overviewMode && { overviewMode }),
      ...(savedConditions?.length && { conditions: savedConditions }),
      ...(savedCollapsed?.length && { collapsed: savedCollapsed }),
      ...(savedText && { text: savedText }),
      ...(savedNativeRows.length && { verdiRows: savedNativeRows }),
    });
    document.transactionTrackLayouts = remaining.length ? remaining : undefined;
    document.dirty = true;
    projectChanges.fire({ document });
  }

  async function restoreTrackLayouts(viewer: Viewer, signal: AbortSignal) {
    const layoutFiles = new Set<string>();
    for (const layout of viewer.document.transactionTrackLayouts ?? []) {
      if (signal.aborted || viewer.disposed) return;
      const filename = layout.recording ?? viewer.uri.fsPath;
      layoutFiles.add(resolve(filename));
      try {
        const snapshot = await inspectFsdbRecording(filename);
        const identity = snapshot?.segmented ? snapshot.identity : undefined;
        const statVersion = transactionRecording(filename);
        const version = transactionRecording(filename, identity);
        let tab = [...(transactionTabs.get(viewer) ?? [])].find(item => item.restoreTracks &&
          resolve(item.filename) === resolve(filename) && item.recording === version);
        if (!tab) {
          const result = await readVerificationEvents(filename, {
            backend: createVerificationBackend, kind: "transaction", scale: viewer.meta.scale, recordingIdentity: identity,
          }, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
          if (viewer.disposed || signal.aborted) return;
          if (transactionRecording(filename) !== statVersion) throw Error("The FSDB recording changed.");
          const partial = result.truncated || result.invalid > 0 || result.coverage?.finalized === false ||
            (result.coverage?.unaligned ?? 0) > 0;
          tab = transactionTimeline(viewer, filename, undefined, partial, identity)
            .show(result.events, viewer.panel.viewColumn === vscode.ViewColumn.One ?
              vscode.ViewColumn.Two : undefined);
        }
        await tab.restoreTracks?.(layout, signal);
      } catch (error) {
        if (!signal.aborted && !viewer.disposed)
          report(Error("Cannot restore FSDB track layout: " + (error instanceof Error ? error.message : String(error))));
      }
    }
    if (signal.aborted || viewer.disposed) return;
    for (const tab of transactionTabs.get(viewer) ?? []) {
      if (tab.restoreTracks && !layoutFiles.has(resolve(tab.filename)))
        await tab.restoreTracks({ tracks: [] }, signal);
    }
  }

  function changeVirtualStreams(viewer: Viewer, definitions: VirtualStreamDefinition[] | undefined) {
    const document = viewer.document;
    document.virtualStreams = definitions;
    document.dirty = true;
    projectChanges.fire({ document });
  }

  async function reopenVirtualStream(
    viewer: Viewer, definition: VirtualStreamDefinition, column: vscode.ViewColumn | undefined,
    signal: AbortSignal,
  ) {
    const filename = definition.recording ?? viewer.uri.fsPath;
    if (!isFsdb(filename)) throw Error("Select an FSDB transaction recording.");
    const snapshot = await inspectFsdbRecording(filename);
    const identity = snapshot?.segmented ? snapshot.identity : undefined;
    const version = transactionRecording(filename, identity);
    const existing = () => [...(transactionTabs.get(viewer) ?? [])].find(tab =>
      tab.recording === version && tab.virtual === definition.name);
    const open = existing();
    if (open) {
      open.reveal();
      return;
    }
    const timeline = transactionTimeline(viewer, filename, undefined, false, identity);
    const result = await timeline.prepare(definition, signal);
    if (signal.aborted || viewer.disposed || !viewer.document.virtualStreams?.includes(definition)) return;
    const alreadyOpen = existing();
    if (alreadyOpen) alreadyOpen.reveal();
    else timeline.show(result.events, column, undefined, result);
  }

  async function restoreVirtualStreams(viewer: Viewer) {
    transactionRestorations.get(viewer)?.abort();
    const operation = new AbortController();
    transactionRestorations.set(viewer, operation);
    for (const tab of [...(transactionTabs.get(viewer) ?? [])]) if (tab.virtual) tab.dispose();
    for (const definition of viewer.document.virtualStreams ?? []) {
      if (viewer.disposed || operation.signal.aborted) return;
      try {
        await reopenVirtualStream(viewer, definition, viewer.panel.viewColumn === vscode.ViewColumn.One ?
          vscode.ViewColumn.Two : undefined, operation.signal);
      } catch (error) {
        if (!operation.signal.aborted && !viewer.disposed)
          report(Error("Cannot restore FSDB virtual stream " + definition.name + ": " +
            (error instanceof Error ? error.message : String(error))));
      }
    }
    await restoreTrackLayouts(viewer, operation.signal);
  }

  function closeVirtualStreamTabs(viewer: Viewer) {
    transactionRestorations.get(viewer)?.abort();
    for (const tab of [...(transactionTabs.get(viewer) ?? [])]) if (tab.virtual) tab.dispose();
  }

  function traceFaninButton() {
    return { iconPath: new vscode.ThemeIcon("list-tree"), tooltip: "Add fan-in signals to waveform" };
  }

  function pickTraceResult<Item extends vscode.QuickPickItem>(
    items: Item[], title: string, placeholder?: string,
  ) {
    return new Promise<{ item: Item; addFanin?: true } | undefined>(resolve => {
      const menu = vscode.window.createQuickPick<Item>();
      menu.title = title;
      menu.placeholder = placeholder;
      menu.matchOnDescription = true;
      menu.matchOnDetail = true;
      menu.items = items;
      menu.onDidAccept(() => {
        const item = menu.selectedItems[0];
        if (item) resolve({ item });
        menu.hide();
      });
      menu.onDidTriggerItemButton(({ item }) => {
        resolve({ item, addFanin: true });
        menu.hide();
      });
      menu.onDidHide(() => {
        resolve(undefined);
        menu.dispose();
      });
      menu.show();
    });
  }

  async function addTraceResultFanin(
    viewer: Viewer, title: string, signal: string,
    { tick, changeOrder }: { tick: string; changeOrder?: number },
    executionLog?: string,
  ) {
    const action = await vscode.window.showQuickPick([
      { label: "Add direct active fan-in", mode: "active", faninDepth: "direct" },
      { label: "Add all direct fan-in", mode: "all", faninDepth: "direct" },
      { label: "Add active fan-in signals", mode: "active", faninDepth: "transitive" },
      { label: "Add all fan-in signals", mode: "all", faninDepth: "transitive" },
    ] as const, { title });
    if (!action || viewer.disposed) return;
    const operation = AbortSignal.timeout(30000);
    const fanin = await traceUnknownFanin(viewer, {
      signal, tick, changeOrder, mode: action.mode, faninDepth: action.faninDepth, executionLog,
    }, operation);
    if (viewer.disposed) return;
    if (fanin.signals.length) {
      if (action.faninDepth === "direct" && fanin.marks?.length) {
        const occurrence = changeOrder && changeOrder > 1 ? " #" + changeOrder : "";
        const mode = action.mode === "active" ? "Active" : "All";
        await addDirectFanin(viewer, `${mode} fan-in · ${signal} @ ${tick}${occurrence}`, fanin.marks, operation);
      } else {
        await editWaveView(viewer, { action: "add", signals: fanin.signals }, operation);
      }
      await editWaveView(viewer, { action: "cursor", tick, reveal: true }, operation);
      viewer.panel.reveal(viewer.panel.viewColumn, true);
    }
    if (!fanin.signals.length || !fanin.complete)
      void vscode.window.showInformationMessage([
        `${fanin.signals.length} fan-in signals in waveform`,
        ...(fanin.possible.length ? [`${fanin.possible.length} possible`] : []),
        ...(fanin.unmapped.length ? [`${fanin.unmapped.length} unmapped`] : []),
        ...(!fanin.complete ? ["partial trace evidence"] : []),
      ].join(" · "));
  }

  async function openRecordedAssertionAnalyzer(
    file: vscode.Uri, attempt: VerificationEvent, viewer?: Viewer, identity?: string,
  ) {
    await assertFsdbRecordingIdentity(file.fsPath, identity);
    const evaluation = await readAssertionEvaluation(file.fsPath);
    if (evaluation) {
      file = vscode.Uri.file(evaluation.original);
      identity = evaluation.originalIdentity;
    }
    const sourceView = file.fsPath === viewer?.uri.fsPath ? viewer : getRecordingViewer(file.fsPath);
    const kdb = sourceView?.kdb?.kind === "kdb" ? sourceView.kdb.path : sourceView?.document.savedKdb;
    const simulation = kdb?.endsWith(".daidir") ? kdb.slice(0, -".daidir".length) :
      (await vscode.window.showOpenDialog({
        title: "Select the VCS executable for this FSDB", canSelectMany: false,
        defaultUri: vscode.Uri.file(dirname(file.fsPath)),
      }))?.[0]?.fsPath;
    if (!simulation) return;
    const verdiHome = vscode.workspace.getConfiguration("waveWorkbench", file).get<string>("verdiHome");
    const analysis = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title: "Collecting Verdi assertion analysis", cancellable: true,
    }, async (_, token) => {
      const controller = new AbortController();
      const cancel = token.onCancellationRequested(() => controller.abort());
      try {
        return await collectRecordedVerdiAssertion(file.fsPath, simulation, attempt,
          createVerificationBackend, controller.signal, verdiHome || undefined, identity);
      } finally {
        cancel.dispose();
      }
    });
    if (evaluation) await assertFsdbRecordingIdentity(evaluation.evaluated, evaluation.evaluatedIdentity);
    const document = await vscode.workspace.openTextDocument(analysis.report);
    await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside });
    const native = analysis.verdiAssertionAnalysis;
    if (native.status === "collected")
      await vscode.commands.executeCommand("waveWorkbench.assertionOperations", document.uri);
    else void vscode.window.showWarningMessage(("error" in native ? native.error : native.exit?.error) ??
      "Verdi did not return assertion annotations. Open the run log from the report.");
  }

  for (const [id, handler] of Object.entries({
    debugLayout: () => applyDebugLayout(getCurrent(), true),
    configureLayout: async () => {
      const config = vscode.workspace.getConfiguration(
        "waveWorkbench",
        getCurrent()?.uri,
      );
      const autoSplit = config.get<boolean>("autoSplit") === true;
      const choice = await vscode.window.showQuickPick(
        [
          { label: localize("保持当前布局"), value: false, picked: !autoSplit },
          {
            label: localize("自动分屏"),
            description: localize(
              "打开波形或从波形跳转源码时，上方代码、下方波形",
            ),
            value: true,
            picked: autoSplit,
          },
        ],
        { title: localize("波形编辑器布局") },
      );
      if (!choice) return;
      await config.update(
        "autoSplit",
        choice.value,
        vscode.workspace.workspaceFolders?.length
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global,
      );
    },
    open: (uri) => openWaveform(uri),
    openPicker: () => openWaveform(undefined, { picker: true }),
    openRecent,
    selectBackend: async () => {
      const viewer = getCurrent();
      const cfg = vscode.workspace.getConfiguration(
        "waveWorkbench",
        viewer?.uri,
      );
      const filename = viewer?.uri.fsPath ?? "";
      const shm = isShm(filename);
      const setting = backendSetting(filename);
      const choices = shm ? shmBackendChoices : backendChoices;
      const preference = cfg.get<WaveBackend>(setting, "auto");
      const selection = await vscode.window.showQuickPick(
        choices.map((choice) => ({
          ...choice,
          label: localize(choice.label),
          description: localize(choice.description),
          picked: choice.value === preference,
          detail:
            viewer?.backendKind === choice.value
              ? localize("当前波形正在使用")
              : undefined,
        })),
        {
          title: localize(
            shm ? "选择 SHM / PSFXL 后端" : "选择 FSDB / KDB 后端",
          ),
        },
      );
      if (!selection) return;
      const label =
        viewer && (shm || isFsdb(filename))
          ? await viewer.switchBackend(selection.value)
          : selection.label;
      await cfg.update(
        setting,
        selection.value,
        vscode.workspace.workspaceFolders?.length
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global,
      );
      await vscode.window.showInformationMessage(`Wave Workbench · ${label}`);
    },
    openLast: () =>
      openWaveform(context.workspaceState.get<string>("lastWaveform")),
    runScript: (uri) => runScript(uri),
    exportClip: () => chooseClipExport(getCurrent()),
    saveProject: () => saveActiveProject(getCurrent()),
    openProject: (uri) => openProject(uri?.fsPath),
    runTcl: async () => {
      if (!getCurrent()) await openWaveform();
      if (!getCurrent()) return;
      const script = await vscode.window.showInputBox({
        title: "nWave Tcl",
        prompt: localize("输入 wv* 命令；waveHelp 查看支持列表"),
        placeHolder: "wvZoomAll; wvSetCursor 20",
      });
      if (script) await executeTcl(getCurrent(), script);
    },
    fit: () => executeTcl(getCurrent(), "wvZoomAll"),
    zoomIn: () => executeTcl(getCurrent(), "wvZoomIn"),
    zoomOut: () => executeTcl(getCurrent(), "wvZoomOut"),
    nextEdge: () => executeTcl(getCurrent(), "wvSearchNext"),
    previousEdge: () => executeTcl(getCurrent(), "wvSearchPrev"),
    traceFirstUnknown: async () => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const { cursorA, selected } = (await viewer.ui("clipContext")) as {
        cursorA: number;
        selected: Signal[];
      };
      const signals = selected
        .filter((signal) => signal.supported && !signal.real)
        .map((signal) =>
          [signal.scope, label({ ...signal, displayName: undefined })]
            .filter(Boolean)
            .join("."),
        );
      const signal =
        signals.length === 1
          ? signals[0]
          : await vscode.window.showQuickPick(signals, {
              title: "Find first observed X through cursor A",
            });
      if (!signal) return;
      const operation = AbortSignal.timeout(30000);
      const event = await firstUnknown(
        viewer,
        signal,
        undefined,
        String(cursorA),
        operation,
      );
      if (!event) {
        void vscode.window.showInformationMessage(
          "No entrance into X was observed through cursor A.",
        );
        return;
      }
      await editWaveView(
        viewer,
        { action: "cursor", tick: event.tick, reveal: true },
        operation,
      );
      if (!viewer.disposed && (viewer.kdb || (await viewer.attachKdb())))
        await showSignalTrace(
          viewer,
          signal,
          "context",
          event.tick,
          undefined,
          event.changeOrder,
        );
    },
    traceXCausesByDeclarationAtCursor: () =>
      vscode.commands.executeCommand("waveWorkbench.traceXCausesAtCursor", "declaration"),
    traceEndOfTickXCausesAtCursor: () =>
      vscode.commands.executeCommand("waveWorkbench.traceXCausesAtCursor", "declaration", undefined, "endOfTick"),
    traceContentionByTimeRange: async (options?: { from: string; to: string; executionLog?: string }) => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const { cursorA, cursorB, start, end, selected } = (await viewer.ui("clipContext")) as {
        cursorA: WaveTick; cursorB: WaveTick | null; start: WaveTick; end: WaveTick; selected: Signal[];
      };
      const signals = selected.filter(signal => signal.supported && !signal.real)
        .map(signal => [signal.scope, label({ ...signal, displayName: undefined })].filter(Boolean).join("."));
      if (!signals.length) throw Error("Select a dumped digital signal.");
      const signal = signals.length === 1 ? signals[0] : await vscode.window.showQuickPick(signals, {
        title: "Select a net for contention analysis",
      });
      if (!signal || viewer.disposed) return;

      if (!options) {
        const bounds = cursorB === null ? [start, end] : cursorRange(cursorA, cursorB);
        const from = await vscode.window.showInputBox({
          title: "Contention by time range", prompt: "First tick", value: String(bounds[0]),
          validateInput: value => validateTick(value, BigInt(viewer.meta.start), BigInt(viewer.meta.end)),
        });
        if (from === undefined) return;
        const to = await vscode.window.showInputBox({
          title: "Contention by time range", prompt: "Last tick", value: String(bounds[1]),
          validateInput: value => validateTick(value, BigInt(from), BigInt(viewer.meta.end)),
        });
        if (to === undefined) return;
        const evidence = await vscode.window.showQuickPick([
          { label: "Use execution recording…", recorded: true },
          { label: "Use waveform and RTL", recorded: false },
        ], { title: "Contention evidence" });
        if (!evidence) return;
        const executionLog = evidence.recorded ? (await vscode.window.showOpenDialog({
          openLabel: "Use Execution Recording", filters: { "Execution recordings": ["jsonl"] },
          canSelectMany: false,
        }))?.[0]?.fsPath : undefined;
        if (evidence.recorded && !executionLog) return;
        options = { from, to, executionLog };
      }
      if (viewer.disposed) return;
      const query = { signal, ...options };
      const scan = (resumeFrom?: { tick: string; changeOrder?: number; driverSample?: true }) => vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: "Scanning contention", cancellable: true,
      }, async (_progress, token) => {
        const controller = new AbortController();
        const subscription = token.onCancellationRequested(() => controller.abort());
        try {
          return await traceContentionRange(viewer, { ...query, resumeFrom },
            AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]));
        } catch (error) {
          if (!controller.signal.aborted) throw error;
        } finally {
          subscription.dispose();
        }
      });
      type Report = NonNullable<Awaited<ReturnType<typeof scan>>>;
      type Item = vscode.QuickPickItem & { cause?: Report["incidents"][number]; more?: true };
      const schematicButton = { iconPath: new vscode.ThemeIcon("type-hierarchy"), tooltip: "Open contention schematic" };
      let page = await scan();
      const items: Item[] = [];
      while (page && !viewer.disposed) {
        const confirmed = [...page.incidents, ...(page.driverChanges ?? []), ...(page.indeterminateSwitches ?? [])];
        items.push(...confirmed.map(cause => ({
          label: cause.signal,
          description: [
            `tick ${cause.tick}`, cause.changeOrder && `change ${cause.changeOrder}`,
            cause.driverSampleOrder && `driver observation ${cause.driverSampleOrder}`,
            cause.afterChangeOrder === 0 && "Before the first value change",
            ("carriedIntoRangeAt" in cause && cause.carriedIntoRangeAt) &&
              `X still present at range start ${cause.carriedIntoRangeAt}`,
            page?.driverChanges?.includes(cause) && "Drivers changed while X",
            (cause.reason === "indeterminateSwitch" || cause.reason === "mixedContention") &&
              xCauseReasonLabel(cause.reason),
            cause.binaryBlockedDrivers?.length && "Conflicting binary switch controls",
            cause.binaryBlockedDriverPairs?.length && "Opposite drivers cannot conduct together",
          ].filter(Boolean).join(" · "),
          detail: cause.continuousDrivers?.map(driver =>
            [driver.port ?? driver.primitive ?? driver.net, `${basename(driver.file)}:${driver.line} = ${driver.value}`].filter(Boolean).join(" · ")).join(" · "),
          buttons: cause.continuousDrivers?.length ? [schematicButton] : undefined,
          cause,
        })), ...page.unresolved.map(({ tick, changeOrder, signals, gaps }) => ({
          label: `Unresolved X at tick ${tick}${changeOrder ? ` · change ${changeOrder}` : ""}`,
          detail: [...signals, ...gaps].join(" · "),
        })));
        if (page.driverHistoryGap) items.push({ label: "Driver evidence gap", detail: page.driverHistoryGap });
        items.sort(({ cause: left }, { cause: right }) => {
          if (!left || !right) return Number(!left) - Number(!right);
          return BigInt(left.tick) < BigInt(right.tick) ? -1 : BigInt(left.tick) > BigInt(right.tick) ? 1 :
            (left.changeOrder ?? left.afterChangeOrder ?? Number.MAX_SAFE_INTEGER) -
              (right.changeOrder ?? right.afterChangeOrder ?? Number.MAX_SAFE_INTEGER) ||
            Number(left.changeOrder === undefined) - Number(right.changeOrder === undefined);
        });
        const { choice, schematic } = await pick([
          ...items,
          ...(page.nextOnset ? [{ label: "$(arrow-down) Load more occurrences", more: true } as const] : []),
          ...(!items.length && !page.nextOnset ? [{ label: "No contention found in the time range" }] : []),
        ], `${signal} · Contention from ${options.from} to ${options.to}`);
        if (!choice || viewer.disposed) return;
        if (choice.cause) {
          const { signal, tick, changeOrder } = choice.cause;
          await editWaveView(viewer, { action: "cursor", tick, reveal: true }, AbortSignal.timeout(10000));
          if ((schematic || choice.cause.driverSampleOrder) && choice.cause.continuousDrivers)
            showContentionSchematic(viewer, { ...choice.cause, continuousDrivers: choice.cause.continuousDrivers });
          else if (!viewer.disposed && (viewer.kdb || (await viewer.attachKdb())))
            await showSignalTrace(viewer, signal, "context", tick, undefined, changeOrder);
          return;
        }
        if (!choice.more || !page.nextOnset) return;
        page = await scan(page.nextOnset);
      }

      function pick(entries: Item[], title: string) {
        return new Promise<{ choice?: Item; schematic?: true }>(resolve => {
          const menu = vscode.window.createQuickPick<Item>();
          menu.title = title;
          menu.matchOnDetail = true;
          menu.items = entries;
          menu.onDidAccept(() => {
            resolve({ choice: menu.selectedItems[0] });
            menu.hide();
          });
          menu.onDidTriggerItemButton(({ item }) => {
            resolve({ choice: item, schematic: true });
            menu.hide();
          });
          menu.onDidHide(() => {
            resolve({});
            menu.dispose();
          });
          menu.show();
        });
      }

      function validateTick(value: string, lower: bigint, upper: bigint) {
        const tick = parseWaveTick(value);
        return tick !== undefined && tick >= lower && tick <= upper
          ? undefined : `Enter an integer tick from ${lower} to ${upper}.`;
      }
    },
    traceXCausesWithExecutionAtCursor: async (executionLog?: string) => {
      const recording = executionLog ?? (await vscode.window.showOpenDialog({
        openLabel: "Use Execution Recording",
        filters: { "Execution recordings": ["jsonl"] },
        canSelectMany: false,
      }))?.[0]?.fsPath;
      if (recording)
        await vscode.commands.executeCommand("waveWorkbench.traceXCausesAtCursor", "declaration", recording);
    },
    traceXCausesAtCursor: async (presentation?: "declaration", executionLog?: string, sampling?: XCausePage["sampling"]) => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const { cursorA, selected } = (await viewer.ui("clipContext")) as {
        cursorA: number | string;
        selected: Signal[];
      };
      const signals = selected.filter(signal => signal.supported && !signal.real)
        .map(signal => [signal.scope, label({ ...signal, displayName: undefined })].filter(Boolean).join("."));
      const signal = signals.length === 1 ? signals[0] : await vscode.window.showQuickPick(signals, {
        title: "Select an X signal at cursor A",
      });
      if (!signal || viewer.disposed) return;
      const tick = String(cursorA);
      const events = sampling === "endOfTick" ? undefined
        : await orderedWaveEvents(viewer, signal, tick, AbortSignal.timeout(30000));
      let changeOrder: number | undefined;
      if (events?.ordered && !events.truncated && events.changes.length > 1) {
        const event = await vscode.window.showQuickPick<vscode.QuickPickItem & {
          order?: number; sampling?: XCausePage["sampling"];
        }>([
          { label: "X entry for final value · " + (events.stable ?? "unavailable") },
          { label: "End-of-tick value · " + (events.stable ?? "unavailable"), sampling: "endOfTick" },
          ...events.changes.map(change => ({
            label: "Change " + change.order + " · " + (change.value ?? "unavailable"),
            order: change.order,
          })),
        ], { title: signal + " @ " + tick + " ticks" });
        if (!event || viewer.disposed) return;
        changeOrder = event.order;
        sampling = event.sampling;
      }
      let page = await traceXCauses(viewer, { signal, tick, changeOrder, maxCauses: 1, presentation, executionLog, sampling },
        AbortSignal.timeout(60000));
      const title = `${signal} · X causes at ${tick}${changeOrder === undefined
        ? sampling === "endOfTick" ? " · end of tick" : "" : " · change " + changeOrder}`;
      const rows = [...page.causes];
      const faninButton = traceFaninButton();
      const strengthNames: Record<number, string> = { 1: "high-Z", 2: "small", 4: "medium",
        8: "weak", 16: "large", 32: "pull", 64: "strong", 128: "supply" };
      const driverDetail = ({ continuousDrivers }: XCausePage["causes"][number]) =>
        continuousDrivers?.slice(0, 4).map(driver =>
          [driver.port ?? driver.primitive ?? driver.net, `${basename(driver.file)}:${driver.line} = ${driver.value}`,
            driver.sourceStrength && `${strengthNames[driver.sourceStrength]} → ${strengthNames[driver.strength]}`]
            .filter(Boolean).join(" · ")).join(" · ");
      while (!viewer.disposed) {
        const selection = await pickTraceResult<vscode.QuickPickItem & {
          cause?: XCausePage["causes"][number];
        }>([
          ...rows.map(cause => {
            const site = cause.sameValueForce ?? cause.sameValueAssignment;
            return {
              label: cause.signal,
              description: [cause.members || cause.evidence === "declarationRange" ? `declaration change at ${cause.tick}` : cause.tick, cause.value,
                cause.outputBits?.length ? `output bits ${cause.outputBits.join(", ")}` : undefined,
                xCauseReasonLabel(cause.reason),
                cause.binaryBlockedDrivers?.length && "Conflicting binary switch controls",
                cause.binaryBlockedDriverPairs?.length && "Opposite drivers cannot conduct together",
                cause.recordedOverride &&
                  `Recorded ${cause.recordedOverride.kind} at ${cause.recordedOverride.tick}`,
                cause.sameValueAssignment &&
                  `Same-value assignment entered at ${cause.sameValueAssignment.tick}`,
                cause.sameValueForce && `Same-value force at ${cause.sameValueForce.tick}`,
                cause.evidence === "temporalCandidate" ? "possible" : undefined,
                cause.evidence === "declarationRange" ? "Declaration range only" : undefined]
                .filter(Boolean).join(" · "),
              detail: site ? `${site.file}:${site.line}` : driverDetail(cause),
              buttons: cause.members?.length || cause.evidence !== "declarationRange" ? [faninButton] : undefined,
              cause,
            };
          }),
          ...(page.continuationCursor ? [{ label: "Trace next X cause" }] : []),
          ...page.gaps.map(gap => ({ label: gap, description: "Evidence gap" })),
        ], title);
        if (!selection || viewer.disposed) return;
        const { item: choice, addFanin } = selection;
        if (choice.cause) {
          const { members } = choice.cause;
          const cause = members && members.length > 1
            ? (await vscode.window.showQuickPick(members.map(member => ({
              label: member.signal,
              description: [member.tick, member.value, member.sameValueForce &&
                `Same-value force at ${member.sameValueForce.tick}`].filter(Boolean).join(" · "),
              detail: member.sameValueForce ? `${member.sameValueForce.file}:${member.sameValueForce.line}` : driverDetail(member),
              member,
            })), { title: `${choice.cause.signal} · Select source bit transition` }))?.member
            : members?.[0] ?? choice.cause;
          if (!cause || viewer.disposed) return;
          const target = cause.waveformSelection ?? cause.waveformCoordinate ?? cause.signal;
          if (addFanin) {
            if (cause.evidence !== "declarationRange")
              await addTraceResultFanin(viewer, cause.signal, target, cause, executionLog);
            return;
          }
          await editWaveView(viewer, { action: "cursor", tick: cause.tick, reveal: true }, AbortSignal.timeout(10000));
          if ((cause.reason === "indeterminateSwitch" || cause.reason === "mixedContention") && cause.continuousDrivers)
            showContentionSchematic(viewer, { ...cause, continuousDrivers: cause.continuousDrivers });
          else if (cause.evidence !== "declarationRange" && (viewer.kdb || (await viewer.attachKdb())))
            await showSignalTrace(viewer, target, "context", cause.tick, undefined, cause.changeOrder);
          return;
        }
        if (choice.label === "Trace next X cause" && page.continuationCursor) {
          page = await traceXCauses(viewer, { continuationCursor: page.continuationCursor, maxCauses: 1 },
            AbortSignal.timeout(60000));
          rows.push(...page.causes);
        }
      }
    },
    traceRecurringUnknownSources: () =>
      vscode.commands.executeCommand("waveWorkbench.traceSharedUnknownSources", true),
    traceSharedUnknownSources: async (recurring?: boolean) => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const { cursorA, selected } = (await viewer.ui("clipContext")) as {
        cursorA: number;
        selected: Signal[];
      };
      const signals = selected
        .filter((signal) => signal.supported && !signal.real)
        .map((signal) =>
          [signal.scope, label({ ...signal, displayName: undefined })]
            .filter(Boolean)
            .join("."),
        );
      if (signals.length < 2 || signals.length > 32)
        throw Error("Select 2–32 dumped digital signals.");
      const query = { signals, tick: String(cursorA), ...(recurring === true && { maxOnsetsPerSignal: 8, onsetMode: "bits" }) };
      let summary = await traceUnknownSummary(viewer, query, AbortSignal.timeout(60000));
      type Cause = UnknownTraceSummary["possibleCauses"][number];
      type Item = vscode.QuickPickItem & {
        transition?: { tick: string; changeOrder?: number } | null;
        waveformSelection?: string;
        children?: Item[];
        loadMore?: true;
        save?: true;
      };
      const faninButton = traceFaninButton();
      const causeEntry = (cause: Cause): Item => ({
          label: [cause.instance, cause.signal].filter(Boolean).join("."),
          description: [
            cause.tick,
            cause.changeOrder === undefined ? undefined : `change ${cause.changeOrder}`,
            cause.value,
            cause.kinds.join(", "),
          ].filter(Boolean).join(" · "),
          detail: cause.symptoms.join(", "),
          transition: cause,
          waveformSelection: cause.waveformSelection ?? cause.waveformCoordinate,
          buttons: [faninButton],
      });
      const transitionDescription = ({ tick, changeOrder }: NonNullable<Item["transition"]>, value?: string) =>
        [tick, changeOrder === undefined ? undefined : `change ${changeOrder}`, value].filter(Boolean).join(" · ");
      const onsetEntry = (signal: string, onset: NonNullable<UnknownTraceSummary["symptoms"][number]["onsets"]>[number],
        fragmented: boolean): Item => {
        const { observed, error, bitTraces } = onset;
        return {
          label: signal,
          description: transitionDescription(observed, observed.value),
          detail: error ?? [fragmented && !observed.ordered ? "Cross-fragment order unavailable" : undefined,
            bitTraces?.map(row => row.signal).join(", ")].filter(Boolean).join(" · "),
          transition: observed,
          buttons: fragmented ? undefined : [faninButton],
          children: bitTraces?.map(bit => {
            const transition = { tick: observed.tick, changeOrder: bit.changeOrder };
            const sources = bit.sources?.causes.map(cause => `${cause.signal} at ${cause.tick}`).join(", ");
            return {
              label: bit.signal,
              description: transitionDescription(transition, "X"),
              detail: bit.error ?? ([sources, ...(bit.sources?.gaps ?? []), ...(bit.coverage?.reasons ?? [])]
                .filter(Boolean).join(" · ") || undefined),
              transition,
              buttons: [faninButton],
            };
          }),
        };
      };
      const entries = (): Item[] => [
        ...(summary.causeGroups?.map(group => group.occurrences.length === 1
        ? causeEntry(group.occurrences[0])
        : {
          label: [group.instance, group.signal].filter(Boolean).join("."),
          description: `${group.occurrences.length} occurrences · ${group.kinds.join(", ")}`,
          detail: [...new Set(group.occurrences.flatMap(cause => cause.symptoms))].join(", "),
          children: group.occurrences.map(causeEntry),
        } satisfies Item) ?? summary.possibleCauses.map(causeEntry)),
        ...summary.symptoms.map(({ signal, firstUnknown, coverage, error, pessimism, onsets, truncated, aggregate,
          packedConflicts, packedCoverage }) => ({
          label: signal,
          description: onsets?.length
            ? `${onsets.length} X onsets${truncated ? " · more available" : ""}` : firstUnknown?.tick ?? "",
          detail: error ?? (packedConflicts?.length ? `Overlapping records disagree at ${packedConflicts[0].tick}` :
            packedCoverage?.missingOffsets.length ? `${packedCoverage.coveredBits}/${packedCoverage.totalBits} bits recorded` : undefined) ?? (pessimism
            ? `Possible X pessimism · ${pessimism.observed.toUpperCase()} → ${pessimism.binaryCompletions.toUpperCase()} across binary completions`
            : firstUnknown === null ? "No X transition observed" : coverage?.reasons.join(", ") || "Observed X"),
          transition: firstUnknown,
          children: onsets?.length === 1 && !aggregate ? onsetEntry(signal, onsets[0], false).children :
            onsets?.map(onset => onsetEntry(signal, onset, !!aggregate)),
          buttons: firstUnknown && !aggregate && !(onsets && onsets.length > 1) ? [faninButton] : undefined,
        })),
        ...(summary.nextOnsets?.length ? [{ label: "$(arrow-down) Load more X onsets", loadMore: true } as const] : []),
        { label: "$(save) Save X trace results…", save: true },
      ];
      const pickSummary = () => pickTraceResult(entries(),
        summary.complete ? "Observed X sources" : "Observed X sources · partial evidence");
      let selectedEvent = await pickSummary();
      while (selectedEvent?.item.loadMore && summary.nextOnsets?.length && !viewer.disposed) {
        const resumeFrom = summary.nextOnsets;
        const page = await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification, title: "Tracing more X onsets", cancellable: true,
        }, async (_progress, token) => {
          const controller = new AbortController();
          const cancellation = token.onCancellationRequested(() => controller.abort());
          try {
            return await traceUnknownSummary(viewer, { ...query, resumeFrom },
              AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]));
          } catch (error) {
            if (!controller.signal.aborted) report(error);
          } finally {
            cancellation.dispose();
          }
        });
        if (viewer.disposed) return;
        if (page) summary = appendUnknownTraceSummary(summary, page);
        selectedEvent = await pickSummary();
      }
      if (!selectedEvent || viewer.disposed) return;
      if (selectedEvent.item.save) {
        const destination = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(resolve(dirname(viewer.uri.fsPath), "x-trace-results.json")),
          filters: { "JSON report": ["json"] },
          saveLabel: "Save X trace results",
        });
        if (destination) {
          const data = { waveform: viewer.uri.fsPath, scale: viewer.meta.scale, throughTick: String(cursorA), ...summary };
          await vscode.workspace.fs.writeFile(destination, Buffer.from(JSON.stringify(data, null, 2) + "\n"));
        }
        return;
      }
      while (selectedEvent?.item.children?.length && !selectedEvent.addFanin && !viewer.disposed) {
        selectedEvent = await pickTraceResult(selectedEvent.item.children, selectedEvent.item.label,
          "Select an occurrence to trace");
      }
      if (!selectedEvent?.item.transition || viewer.disposed) return;
      const { item, addFanin } = selectedEvent;
      const target = item.waveformSelection ?? item.label;
      const { tick, changeOrder } = selectedEvent.item.transition;
      if (addFanin) {
        await addTraceResultFanin(viewer, item.label, target, { tick, changeOrder });
        return;
      }
      await editWaveView(
        viewer,
        { action: "cursor", tick, reveal: true },
        AbortSignal.timeout(10000),
      );
      if (viewer.kdb || (await viewer.attachKdb()))
        await showSignalTrace(viewer, target, "context", tick, undefined, changeOrder);
    },
    inspectClockDomainsWithSdc: async () => {
      const sdc = (await vscode.window.showOpenDialog({
        filters: { "Synopsys Design Constraints": ["sdc"] },
        canSelectMany: false,
      }))?.[0];
      if (sdc) await vscode.commands.executeCommand("waveWorkbench.inspectClockDomains", sdc);
    },
    inspectClockCrossingWithExecutionAtCursor: async (executionLog?: string) => {
      const recording = executionLog ?? (await vscode.window.showOpenDialog({
        openLabel: "Use Execution Recording",
        filters: { "Execution recordings": ["jsonl"] },
        canSelectMany: false,
      }))?.[0]?.fsPath;
      if (recording) await vscode.commands.executeCommand("waveWorkbench.inspectClockCrossingAtCursor", recording);
    },
    inspectClockCrossingAtCursor: async (executionLog?: string) => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const { cursorA } = await viewer.ui("clipContext") as { cursorA: WaveTick };
      if (getCurrent() !== viewer || viewer.disposed) return;
      await vscode.commands.executeCommand("waveWorkbench.inspectClockDomains", undefined, String(cursorA), executionLog);
    },
    inspectClockDomains: async (sdc?: vscode.Uri, observationTick?: string, executionLog?: string) => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Extracting clock domains", cancellable: true },
        async (_progress, token) => {
          const controller = new AbortController();
          const subscription = token.onCancellationRequested(() => controller.abort());
          try {
            return await clockDomains(viewer, controller.signal, sdc?.fsPath);
          } finally {
            subscription.dispose();
          }
        },
      );
      if (viewer.disposed) return;
      const domainsById = new Map(result.domains.map((domain) => [domain.id, domain]));
      const sdcClocks = new Map<string, (NonNullable<typeof result.constraints>["clocks"])[number]>();
      for (const clock of result.constraints?.clocks ?? []) sdcClocks.set(clock.name, clock);
      const sdcUncertainties = result.constraints?.clockUncertainties ?? [];
      const sdcUncertaintyResolution = result.constraints?.clockUncertaintyResolution ?? [];
      const uncertaintyMatches = (selection: (typeof sdcUncertainties)[number]["from"], names: string[]) =>
        !selection || selection.kind !== "clocks" || selection.values.some((value) => names.includes(value));
      const sdcIoDelays = result.constraints?.ioDelays ?? [];
      const sdcIoDelayResolution = result.constraints?.ioDelayResolution ?? [];
      const sdcLatencies = result.constraints?.clockLatencies ?? [];
      const sdcLatencyResolution = result.constraints?.clockLatencyResolution ?? [];
      const sdcTransitions = result.constraints?.clockTransitions ?? [];
      const sdcTransitionResolution = result.constraints?.clockTransitionResolution ?? [];
      const sdcCaseAnalyses = result.constraints?.caseAnalyses ?? [];
      const sdcCaseAnalysisResolution = result.constraints?.caseAnalysisResolution ?? [];
      const sdcLoads = result.constraints?.loadConstraints ?? [];
      const sdcLoadResolution = result.constraints?.loadResolution ?? [];
      const sdcDrivingCells = result.constraints?.drivingCellConstraints ?? [];
      const sdcDrivingCellResolution = result.constraints?.drivingCellResolution ?? [];
      const sdcSizeOnly = result.constraints?.sizeOnlyConstraints ?? [];
      const sdcSizeOnlyResolution = result.constraints?.sizeOnlyResolution ?? [];
      const sdcCriticalRanges = result.constraints?.criticalRangeConstraints ?? [];
      const groups = result.sourceGroups.map((group) => ({
          label: group.source + " · " + group.edge,
          description:
            (group.storageCountComplete ? "" : "known ") + group.flipFlopCount + " flip-flops" +
            (group.latchBitCount ? " · " + group.latchBitCount + " latch bits" : ""),
          detail: [group.resolveType, ...(group.sdcClockNames ?? []).map((name) => {
            const clock = sdcClocks.get(name);
            if (!clock?.generated || clock.period === undefined || !clock.waveform) return name;
            return name + " (SDC period " + clock.period + ", edges " + clock.waveform.join(" ") +
              (clock.generated.pllOutput ? ", PLL output " + clock.generated.pllOutput : "") +
              (clock.generated.pllFeedback ? ", PLL feedback " + clock.generated.pllFeedback : "") +
              (clock.generated.smsScenarios ? ", SMS " + clock.generated.smsScenarios.join(", ") : "") +
              (clock.generated.comment ? ", " + clock.generated.comment : "") + ")";
          }), ...group.parentClockGroups,
            ...sdcUncertainties
              .filter(({ from, to }) => uncertaintyMatches(from, group.sdcClockNames ?? []) ||
                uncertaintyMatches(to, group.sdcClockNames ?? []))
              .map(({ value, objects, from, to, check, transition, smsScenarios }) => "SDC uncertainty " + value +
                (objects ? " @ " + objects.join(",") : "") +
                (from || to ? " " + [from?.values.join(","), to?.values.join(",")].filter(Boolean).join(" → ") : "") +
                (check ? " " + check : "") + (transition ? " " + transition : "") +
                (smsScenarios?.length ? " SMS " + smsScenarios.join(",") : "")),
          ].join(" · "),
          group,
        }));
      const importIssues = result.constraints?.issues ?? [];
      const networkRules = result.constraints?.networkRules ?? [];
      const option = await vscode.window.showQuickPick(
        [
          ...groups,
          ...(networkRules.length ? [{
            label: "SDC network constraints",
            description: String(networkRules.length),
            detail: networkRules.map(({ kind }) => kind === "propagatedClock" ? "propagated clock" : "ideal network").join(" · "),
            networkRules,
          }] : []),
          ...(sdcUncertaintyResolution.length ? [{
            label: "SDC clock uncertainty",
            description: String(sdcUncertaintyResolution.length),
            detail: sdcUncertaintyResolution.map(({ value, targetClock, object, priority }) => [targetClock ?? object ?? "interclock", value, priority].join(" ")).join(" · "),
            clockUncertaintyResolution: sdcUncertaintyResolution,
          }] : []),
          ...(sdcIoDelays.length ? [{
            label: "SDC I/O delays",
            description: String(sdcIoDelayResolution.length),
            detail: sdcIoDelayResolution.map(({ kind, clock, totalDelay }) => kind + " delay " + totalDelay + (clock ? " @ " + clock : "")).join(" · "),
            ioDelays: sdcIoDelays,
            ioDelayResolution: sdcIoDelayResolution,
          }] : []),
          ...(sdcLatencies.length ? [{
            label: "SDC clock latencies",
            description: String(sdcLatencies.length),
            detail: sdcLatencies.map(({ delay, source }, index) => {
              const selected = sdcLatencyResolution.some((row) => row.appliedRules.includes(index + 1));
              return (source ? "source " : "clock ") + delay + (selected ? " · selected" : "");
            }).join(" · "),
            clockLatencies: sdcLatencies,
            clockLatencyResolution: sdcLatencyResolution,
          }] : []),
          ...(sdcTransitions.length ? [{
            label: "SDC clock transitions",
            description: String(sdcTransitions.length),
            detail: sdcTransitionResolution.map(({ clock, check, transition, value }) => clock + " " + check + " " + transition + "=" + value).join(" · "),
            clockTransitions: sdcTransitions,
            clockTransitionResolution: sdcTransitionResolution,
          }] : []),
          ...(sdcCaseAnalyses.length ? [{
            label: "SDC case analysis",
            description: String(sdcCaseAnalyses.length),
            detail: sdcCaseAnalysisResolution.map(({ object, value }) => object + "=" + value).join(" · "),
            caseAnalyses: sdcCaseAnalyses,
            caseAnalysisResolution: sdcCaseAnalysisResolution,
          }] : []),
          ...(sdcLoads.length ? [{
            label: "SDC load constraints",
            description: String(sdcLoadResolution.length),
            detail: sdcLoadResolution.map(({ object, check, transition, value }) => object + " " + check + " " + transition + "=" + value).join(" · "),
            loadConstraints: sdcLoads,
            loadResolution: sdcLoadResolution,
          }] : []),
          ...(sdcDrivingCells.length ? [{
            label: "SDC driving cells",
            description: String(sdcDrivingCellResolution.length),
            detail: sdcDrivingCellResolution.map(({ object, libCell, pin, check, transition }) => [object, libCell, pin, check, transition].filter(Boolean).join(" ")).join(" · "),
            drivingCellConstraints: sdcDrivingCells,
            drivingCellResolution: sdcDrivingCellResolution,
          }] : []),
          ...(sdcSizeOnly.length ? [{
            label: "SDC size-only constraints",
            description: String(sdcSizeOnly.length),
            detail: sdcSizeOnlyResolution.map(({ object, value }) => object + "=" + value).join(" · "),
            sizeOnlyConstraints: sdcSizeOnly,
            sizeOnlyResolution: sdcSizeOnlyResolution,
          }] : []),
          ...(sdcCriticalRanges.length ? [{
            label: "SDC critical ranges",
            description: String(sdcCriticalRanges.length),
            detail: sdcCriticalRanges.map(({ value }) => String(value)).join(" · "),
            criticalRangeConstraints: sdcCriticalRanges,
          }] : []),
          ...(importIssues.length ? [{
            label: "SDC import issues",
            description: String(importIssues.length),
            detail: result.constraints?.filename,
          }] : []),
        ],
        {
          title: result.complete ? "Clock domains" : "Clock domains · partial coverage",
          placeHolder: result.domains.length ? "Choose a clock domain" :
            result.issues[0]?.message ?? "No register clocks found",
          matchOnDetail: true,
        },
      );
      if (!option) return;
      if ("networkRules" in option) {
        await vscode.window.showQuickPick(option.networkRules.map(({ kind, selector }) => ({
          label: kind === "propagatedClock" ? "Propagated clock" : "Ideal network",
          detail: selector.values.join(" · "),
        })), { title: "SDC network constraints", matchOnDetail: true });
        return;
      }
      if ("clockUncertaintyResolution" in option) {
        await vscode.window.showQuickPick(option.clockUncertaintyResolution.map(({ value, targetClock, from, to, object, priority, appliedRule, rules, check, transition }) => ({
          label: "Uncertainty " + value,
          detail: [targetClock ? "clock " + targetClock : object ? "object " + object : [from, to].filter(Boolean).join(" → "), priority, check, transition, "rule " + appliedRule, "history " + rules.join(",")].filter(Boolean).join(" · "),
        })), { title: "SDC clock uncertainty", matchOnDetail: true });
        return;
      }
      if ("ioDelays" in option) {
        await vscode.window.showQuickPick(option.ioDelayResolution.map(({ kind, port, clock, referencePin, levelSensitive, smsScenarios, totalDelay, appliedRules, selectedRule, sourceLatencyIncluded, networkLatencyIncluded }) => ({
          label: kind + " delay " + totalDelay,
          detail: [
            port,
            clock ? "clock " + clock : undefined,
            referencePin ? "reference " + referencePin : undefined,
            levelSensitive ? "level sensitive" : undefined,
            smsScenarios?.join(","),
            "rules " + appliedRules.join(","),
            selectedRule ? "selected " + selectedRule : undefined,
            sourceLatencyIncluded ? "source latency included" : undefined,
            networkLatencyIncluded ? "network latency included" : undefined,
          ].filter(Boolean).join(" · "),
        })), { title: "SDC I/O delays", matchOnDetail: true });
        return;
      }
      if ("clockLatencies" in option) {
        await vscode.window.showQuickPick(option.clockLatencies.map(({ delay, clocks, source, check, transition, earlyLate }, index) => ({
          label: (source ? "Source" : "Clock") + " latency " + delay,
          detail: [clocks.join(" · "), check, transition, earlyLate,
            option.clockLatencyResolution.some((row) => row.appliedRules.includes(index + 1)) ? "applied" : undefined,
          ].filter(Boolean).join(" · "),
        })), { title: "SDC clock latencies", matchOnDetail: true });
        return;
      }
      if ("clockTransitions" in option) {
        await vscode.window.showQuickPick(option.clockTransitionResolution.map(({ clock, check, transition, value, appliedRule, rules }) => ({
          label: "Clock transition " + value,
          detail: [clock, check, transition, "rule " + appliedRule, "history " + rules.join(",")].filter(Boolean).join(" · "),
        })), { title: "SDC clock transitions", matchOnDetail: true });
        return;
      }
      if ("caseAnalyses" in option) {
        await vscode.window.showQuickPick(option.caseAnalysisResolution.map(({ value, object, appliedRule, rules, comment }) => ({
          label: "Case analysis = " + value,
          detail: [object, comment, "rule " + appliedRule, "history " + rules.join(",")].filter(Boolean).join(" · "),
        })), { title: "SDC case analysis", matchOnDetail: true });
        return;
      }
      if ("loadConstraints" in option) {
        await vscode.window.showQuickPick(option.loadResolution.map(({ object, check, transition, value, appliedRule, rules, pinLoad, wireLoad, subtractPinLoad, allowNegativeCap }) => ({
          label: "Load " + value,
          detail: [object, check, transition, wireLoad ? "wire load" : "pin load", "rule " + appliedRule, "history " + rules.join(","), subtractPinLoad ? "subtract pin load" : undefined, allowNegativeCap ? "allow negative cap" : undefined].filter(Boolean).join(" · "),
        })), { title: "SDC load constraints", matchOnDetail: true });
        return;
      }
      if ("drivingCellConstraints" in option) {
        await vscode.window.showQuickPick(option.drivingCellResolution.map(({ object, libCell, pin, fromPin, library, clock, clockFall, smsScenarios, check, transition, inputTransitionRise, inputTransitionFall, noDesignRule, appliedRule, rules }) => ({
          label: "Driving cell " + [libCell, pin].filter(Boolean).join("/"),
          detail: [object, library, fromPin ? "from " + fromPin : undefined, clock ? "clock " + clock : undefined, clockFall ? "clock fall" : undefined, smsScenarios?.join(","), check, transition, inputTransitionRise, inputTransitionFall, noDesignRule ? "no design rule" : undefined, "rule " + appliedRule, "history " + rules.join(",")].filter(Boolean).join(" · "),
        })), { title: "SDC driving cells", matchOnDetail: true });
        return;
      }
      if ("sizeOnlyConstraints" in option) {
        await vscode.window.showQuickPick(option.sizeOnlyResolution.map(({ object, value, appliedRule, rules }) => ({
          label: "Size-only " + value,
          detail: [object, "rule " + appliedRule, "history " + rules.join(",")].join(" · "),
        })), { title: "SDC size-only constraints", matchOnDetail: true });
        return;
      }
      if ("criticalRangeConstraints" in option) {
        await vscode.window.showQuickPick(option.criticalRangeConstraints.map(({ value, objects }) => ({
          label: "Critical range " + value,
          detail: objects.join(" · "),
        })), { title: "SDC critical ranges", matchOnDetail: true });
        return;
      }
      if (!("group" in option)) {
        await vscode.window.showQuickPick(importIssues.map(({ command, reason }) => ({
          label: command,
          detail: reason,
        })), { title: "SDC import issues", matchOnDetail: true });
        return;
      }
      const domain = option;
      const domainIds = new Set(domain.group.clocks);
      type ClockMember = (typeof result.domains)[number]["members"][number];
      const members = new Map<string, ClockMember>();
      for (const id of domain.group.clocks)
        for (const member of domainsById.get(id)?.members ?? [])
          members.set(member.signal, member);
      const crossingLabel = (name: string) => {
        const selection = comparisonSelection(name);
        const point = selection.coordinates?.points[0];
        return point ? selection.name + point.map(index => "[" + index + "]").join("") : name;
      };
      const target = await vscode.window.showQuickPick(
        [
          ...result.crossings.filter(({ from, to }) => domainIds.has(from) || domainIds.has(to))
            .map(({ source, destination, from, to, path, synchronizer, sdc }) => ({
              label: crossingLabel(source) + " → " + crossingLabel(destination),
              description: (synchronizer
                ? synchronizer.stages.length + "-stage synchronizer candidate"
                : "Crossing candidate") +
                " · " + domainsById.get(from)?.edge + " → " + domainsById.get(to)?.edge,
              detail: [
                ...(sdc?.falsePathRules.length ? ["SDC false path"] : []),
                ...(sdc?.conditionalFalsePathRules?.length ? ["SDC conditional false path"] : []),
                ...(sdc?.exceptionPrecedence ?? []).map(({ check, transition, outcomes, unresolved }) => {
                  const labels = outcomes.map(({ kind, rule }) => {
                    if (kind === "default") return "default";
                    const label = { falsePath: "false path", maxDelay: "max delay", minDelay: "min delay", multicycle: "multicycle" }[kind];
                    return label + " " + rule;
                  });
                  return "SDC " + check + " " + transition + " " + (unresolved ? "unresolved" : labels.join(" / "));
                }),
                ...(sdc?.timingExceptions ?? []).map(({ exception, timing, conditional }) => {
                  const checks = [...new Set(timing.map(({ check }) => check))];
                  const value = exception.kind === "multicycle"
                    ? "Multicycle " + checks.map((check) =>
                        check === "hold" ? exception.defaultHoldCycles ?? exception.cycles : exception.cycles,
                      ).join("/") + (exception.relativeTo ? " " + exception.relativeTo : "")
                    : (exception.kind === "maxDelay" ? "Max delay " : "Min delay ") + exception.delay;
                  return "SDC " + value + " (" + checks.join("/") + (conditional ? ", conditional" : "") + ")";
                }),
                ...(sdc?.falsePathPaths ?? []).flatMap(({ rule, matching, unmatched, complete }) => [
                  ...(matching ? ["Rule " + rule + " matches " + matching.join(" → ")] : []),
                  ...(unmatched ? ["Rule " + rule + " misses " + unmatched.join(" → ")] : []),
                  ...(!complete ? ["Rule " + rule + " path search limit reached"] : []),
                ]),
                ...(sdc?.relations ?? []),
                [...path, ...(synchronizer?.stages.slice(1) ?? [])].map(crossingLabel).join(" → "),
              ].join(" · "),
              member: domainsById.get(to)?.members.find(member => member.signal === destination) ??
                domainsById.get(to)?.members.find(member => member.signal === comparisonSelection(destination).name),
              crossing: { source, destination, from, to },
            })),
          ...[...members.values()].map((member) => {
            const packed = member.latchPackedRanges;
            const coordinates = (offset: number) =>
              packedCoordinatesAtOffset(packed!.dimensions, offset).map(index => "[" + index + "]").join("");
            const lanes = packed?.offsets.map(([start, end]) =>
              end === start + 1 ? coordinates(start) : coordinates(end - 1) + "–" + coordinates(start));
            const bits = member.latchBitRanges?.map(([low, high]) =>
              low === high ? "[" + low + "]" : "[" + high + ":" + low + "]");
            const ranges = lanes ?? bits;
            return {
              label: member.signal,
              description: ranges?.length ? "Latch bits " + ranges.join(", ") : "Register signal",
              detail: member.location.uri,
              member,
              crossing: undefined,
            };
          }),
        ],
        { title: domain.label, matchOnDetail: true, matchOnDescription: true },
      );
      let observedWrite: ClockTrace["assignments"][number]["location"] | undefined;
      if (observationTick !== undefined && target?.crossing) {
        const { destination, source } = target.crossing;
        let signal = await findSignal(viewer.backend, destination, ".").catch(error => {
          if (!String(error).includes("Dumped signal not found:")) throw error;
          return undefined;
        });
        let bit: number | undefined;
        let bitOffset: number | undefined;
        let coordinates: number[] | undefined;
        const destinationSelection = comparisonSelection(destination);
        const destinationPoint = destinationSelection.coordinates?.points[0];
        const lane = destinationSelection.range?.[0] === destinationSelection.range?.[1]
          ? destinationSelection.range?.[0] : undefined;
        const dimensions = destinationSelection.coordinates?.dimensions ??
          (viewer.kdb && (await viewer.kdb.resolve(destinationSelection.name).catch(() => undefined))?.packedDimensions);
        const selectCoordinate = (point: number[]) =>
          findComparisonSignal(viewer.backend, coordinateEndpoint(destinationSelection.name, dimensions, [point]));
        const useProjection = ({ sourceWidth, slice, bitOffset: offset, ...raw }: Awaited<ReturnType<typeof findComparisonSignal>>) => {
          bitOffset = offset ?? (slice && "offset" in slice ? slice.offset : undefined);
          signal = { ...raw, width: sourceWidth ?? slice?.width ?? raw.width };
        };
        if (destinationPoint && dimensions || lane !== undefined) {
          useProjection(destinationPoint && dimensions ? await selectCoordinate(destinationPoint)
            : await findComparisonSignal(viewer.backend, clockObservationSignal(destinationSelection.name, lane)));
        } else if (dimensions && dimensions.length > 1 && !destinationPoint) {
          const layout = dimensions.map(([left, right]) => "[" + left + ":" + right + "]").join("");
          const parse = (value: string) => value.trim().split(/\s*,\s*/).map(Number);
          const input = await vscode.window.showInputBox({
            title: "Clock crossing destination coordinates",
            prompt: destination + layout + " · Separate indices with commas or leave empty for the entire register",
            validateInput: value => {
              if (value.trim() && (!/^-?\d+(?:\s*,\s*-?\d+)+$/.test(value.trim()) ||
                  !packedCoordinateLayouts(dimensions, parse(value))))
                return "Enter one HDL index within each declared dimension.";
            },
          });
          if (input === undefined || viewer.disposed) return;
          if (input.trim()) {
            coordinates = parse(input);
            useProjection(await selectCoordinate(coordinates));
          }
        } else if (signal?.supported && !signal.real && !signal.text && signal.width > 1) {
          const [left, right] = tracePackedSelection(signal).range ?? [signal.width - 1, 0];
          const input = await vscode.window.showInputBox({
            title: "Clock crossing destination bit",
            prompt: destination + "[" + left + ":" + right + "] · Leave empty to inspect the entire register",
            validateInput: value => {
              const index = Number(value);
              if (value.trim() && (!/^-?\d+$/.test(value.trim()) || !Number.isSafeInteger(index) ||
                  index < Math.min(left, right) || index > Math.max(left, right)))
                return "Enter an HDL bit index within the declared range.";
            },
          });
          if (input === undefined || viewer.disposed) return;
          if (input.trim()) {
            bit = Number(input);
            bitOffset = Math.abs(bit - right);
          }
        }
        let changeOrder: number | undefined;
        const changes: { label: string; order: number }[] = [];
        if (signal?.supported && !signal.real && !signal.text && viewer.meta.supportsOrderedHistory &&
            BigInt(observationTick) > BigInt(viewer.meta.start)) {
          const events = await orderedWaveEvents(viewer, signal, observationTick, AbortSignal.timeout(30000));
          if (viewer.disposed) return;
          if (events.ordered && !events.truncated && events.changes.length > 1) {
            const selectBit = (value?: string) => bitOffset === undefined ? value : value?.at(-1 - bitOffset);
            const prior = await readSignalAt(viewer.backend, signal, String(BigInt(observationTick) - 1n));
            if (viewer.disposed) return;
            let previous = selectBit(digitalValue(prior, { ...signal, bitOffset: undefined }));
            const values = events.changes.map(event => selectBit(event.value));
            if (previous !== undefined && values.every(value => value !== undefined)) {
              for (const value of values) {
                if (value === previous) continue;
                const order = changes.length + 1;
                changes.push({ label: "Change " + order + " · " + value.toUpperCase(), order });
                previous = value;
              }
            }
          }
        }
        const pickChange = () => vscode.window.showQuickPick<vscode.QuickPickItem & { order?: number }>([
          { label: "Automatic sample" },
          ...changes,
        ], { title: "Clock crossing destination change" });
        if (!executionLog && changes.length) {
          const choice = await pickChange();
          if (!choice || viewer.disposed) return;
          changeOrder = choice.order;
        }
        const readTrace = () => vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: "Tracing clock crossing", cancellable: true },
          async (_progress, token) => {
            const controller = new AbortController();
            const subscription = token.onCancellationRequested(() => controller.abort());
            try {
              return await traceContext(viewer, {
                signal: clockObservationSignal(destination, bit, coordinates), tick: observationTick, changeOrder,
                historyStart: "auto", output: "trace", executionLog,
                clockSample: destinationClockEdges(result, destination),
              }, controller.signal) as ClockTrace;
            } finally {
              subscription.dispose();
            }
          },
        );
        let trace = await readTrace();
        if (viewer.disposed) return;
        let commitOrdinal: number | undefined;
        const observe = (through?: readonly string[]) => observeClockCrossings(result, destination,
          commitOrdinal === undefined ? source : undefined, trace, AbortSignal.timeout(30000),
          commitOrdinal === undefined ? target.crossing : undefined, commitOrdinal, through);
        let observation = observe();
        type RecordedWrite = NonNullable<Extract<typeof observation, { coverage: unknown }>["recordedWrite"]>;
        const describeTriggers = (write: RecordedWrite) => {
          const processEntry = write.processEntryOrdinal === undefined ? "" : " · Process entry #" + write.processEntryOrdinal +
            (write.processEntryTick !== undefined && write.processEntryTick !== write.evaluationTick ? " @" + write.processEntryTick : "");
          const waitResumes = (write.waitResumes ?? []).map(({ signal, tick, callbackOrdinal }) =>
            " · Wait resumed on " + signal + " @" + tick + (callbackOrdinal === undefined ? "" : " · Callback #" + callbackOrdinal)).join("");
          const qualifiers = (write.qualifierWaveform ?? []).map(({ signal, waveformSequence, enabled }) =>
            " · " + signal + " " + (enabled ? "enabled" : "masked") + " by iff at FSDB sequence #" + waveformSequence).join("");
          if (write.selectedTrigger) {
            const { signal, edge, callbackOrdinal } = write.selectedTrigger;
            return signal + " " + edge + " · Trigger callback #" + callbackOrdinal + processEntry + waitResumes + qualifiers;
          }
          if (write.triggerCandidates?.length)
            return "Possible triggers · " + write.triggerCandidates.map(({ signal, edge }) => signal + " " + edge).join(", ") + processEntry + waitResumes + qualifiers;
          return (write.captureClock ? write.captureClock.clock + " " + write.captureClock.edge : "") + waitResumes + qualifiers;
        };
        if ("recordedWrites" in observation && observation.recordedWrites) {
          const write = await vscode.window.showQuickPick(observation.recordedWrites.map(recorded => ({
            label: "Execution commit #" + recorded.commitOrdinal,
            description: vscode.workspace.asRelativePath(vscode.Uri.parse(recorded.location.uri)) +
              ":" + (recorded.location.range.start.line + 1),
            detail: [
              ("sameValueWrite" in recorded ? "Same-value write" : "Waveform change #" + recorded.changeOrder) +
                " · " + recorded.value?.toUpperCase(),
              describeTriggers(recorded),
            ].filter(Boolean).join(" · "),
            commitOrdinal: recorded.commitOrdinal,
          })), { title: "Clock crossing destination write", matchOnDescription: true, matchOnDetail: true });
          if (!write || viewer.disposed) return;
          commitOrdinal = write.commitOrdinal;
          observation = observe();
        } else if (executionLog && changes.length) {
          const choice = await pickChange();
          if (!choice || viewer.disposed) return;
          changeOrder = choice.order;
          if (changeOrder !== undefined) {
            trace = await readTrace();
            if (viewer.disposed) return;
            observation = observe();
          }
        }
        const status = {
          consistentWithObservations: "Consistent with waveform observations",
          possible: "Possible path with incomplete evidence",
          unobserved: "No path in the observed trace",
        };
        const triStateStatus = {
          released: "Tri-state net released",
          singleDriver: "One active driver",
          multipleDrivers: "Multiple active drivers",
          opposedDrivers: "Opposing driver values",
          strengthResolved: "Stronger drivers determine the value",
          unknownDrive: "Unknown drive value",
          ambiguousSameTick: "Multiple drive states fit the sample",
          waveformMismatch: "Recording differs from inferred four-state resolution",
        };
        const strengthNames = ["highz", "weak", "pull", "strong", "supply"];
        const showObservation = (current: typeof observation) => {
          const triState = "triState" in current ? current.triState : undefined;
          const capture = "captureWrite" in current ? current.captureWrite : undefined;
          const packedSample = "packedSampleSequence" in current ? current.packedSampleSequence : undefined;
          const recorded = "recordedWrite" in current ? current.recordedWrite : undefined;
          const recordedTriggers = recorded && describeTriggers(recorded);
          const observedCrossings = current.crossings.filter(crossing => crossing.status !== "unobserved");
          const paths = (current.through || recorded && observedCrossings.length ? observedCrossings : current.crossings)
            .flatMap(crossing => "witnesses" in crossing && crossing.witnesses
              ? crossing.witnesses.map(({ status, points }) => ({ ...crossing, status, witness: points }))
              : [crossing]);
          const items: (vscode.QuickPickItem & { filter?: true; location?: typeof observedWrite })[] = paths.map(crossing => ({
            location: recorded?.location ?? capture?.location,
            label: current.heldAtClockEdge ? "Destination held at this clock edge" : status[crossing.status],
            description: crossingLabel(crossing.source) + " → " + crossingLabel(destination) +
              (coordinates ?? (bit === undefined ? [] : [bit])).map(index => "[" + index + "]").join(""),
            detail: "Cursor " + observationTick +
              (changeOrder === undefined ? "" : " · Change " + changeOrder) +
              (current.destinationPoint
                ? (current.destinationPoint.sampling === "inferredClockEdge"
                  ? " · Same-value sample inferred at "
                  : current.destinationPoint.sampling === "recordedSameValueWrite"
                    ? " · Same-value write recorded at " : " · Destination observed at ") + current.destinationPoint.tick
                : "") +
              ("witnessesTruncated" in crossing && crossing.witnessesTruncated ? " · Additional paths omitted" : "") +
              (capture ? " · " + capture.clock + " " + capture.edge + " edge #" + capture.order +
                (capture.waveformSequence ? " · FSDB sequence " + capture.waveformSequence.clock +
                  " → " + capture.waveformSequence.destination : "") +
                (capture.qualifierWaveform ?? []).map(({ clock, sequence, enabled }) =>
                  " · " + clock + " " + (enabled ? "enabled" : "masked") + " by iff at FSDB sequence #" + sequence).join("") : "") +
              (packedSample && !capture?.waveformSequence ? " · FSDB capture sequence " + packedSample.clock +
                (packedSample.destination === undefined ? " (clock edge)" : " → " + packedSample.destination) : "") +
              (recorded ? " · Execution commit #" + recorded.commitOrdinal +
                (recordedTriggers ? " · " + recordedTriggers : "") +
                (recorded.evaluationOrdinal === undefined ? "" : " · Evaluated @" + recorded.evaluationTick +
                  " #" + recorded.evaluationOrdinal) : "") +
              (triState ? " · " + triStateStatus[triState.state] + " @" + triState.tick + " · " +
                triState.signal + " = " + triState.value + " · " + triState.drivers.map(driver =>
                  driver.signal + (driver.possibleDrives
                    ? " may drive " + driver.possibleDrives.join(" or ") : " drives " + driver.drive) +
                  (driver.strength ? " [" + driver.strength.map((rank, bit) => strengthNames[rank] + bit).join("/") + "]" : "") +
                  (driver.masked ? " (masked)" : "") +
                  (driver.observedPulse ? " · Pulse matched recorded net changes" : "") +
                  (driver.delay?.length
                    ? (driver.delay[0].seeded ? " · Settled by " : " · Effective @") + driver.delay[0].effectiveTick +
                      (driver.delay[0].observedDelay ? " (matched recorded net change)" : "") +
                      (driver.delay[0].collision ? " · Due drive " + driver.delay[0].collision.outcome +
                        " @" + driver.delay[0].collision.tick : "") +
                      (driver.delay[0].highImpedanceRecordedAsZero ? " · VCD records high impedance as 0" : "") +
                      (driver.delay[0].unknownDelayAsZero ? " · VCS applied zero delay for an unknown delay value" : "") +
                      ("requestedTick" in driver.delay[0]
                        ? " · Release recorded outside modeled delay after request @" + driver.delay[0].requestedTick : "") +
                      (driver.delayModel === "verilatorRiseFall" ? " · Verilator rise/fall delays" :
                        driver.delayModel === "verilatorSingleDelay" ? " · Verilator single delay" : "") +
                      (driver.delay[0].pending
                        ? ", pending " + driver.delay.map(lane => lane.pending?.value).join("") +
                          " @" + ("possibleTicks" in driver.delay[0].pending
                            ? driver.delay[0].pending.possibleTicks.join(" or ") : driver.delay[0].pending.tick) : "")
                    : "")).join(", ") +
                (triState.strengthModelOnly ? " · Drive strengths inferred from RTL" : "") +
                (triState.matchedOrderedDrivers ? " · Drive order matched recorded net changes" : "") +
                (triState.matchedWholeSample ? " · Matched the recorded destination vector" : "") +
                (triState.matchedOrderedCaptures ? " · Capture order matched recorded net changes" : "") +
                (triState.timing && triState.state !== "ambiguousSameTick"
                  ? " · Same-tick state inferred from sampled value" : "") : "") +
              ("witness" in crossing && crossing.witness
                ? " · " + crossing.witness.map(point =>
                  point.signal + ("coordinates" in point && point.coordinates
                    ? point.coordinates.map(index => "[" + index + "]").join("")
                    : point.bit === undefined ? "" : "[" + point.bit + "]") + " @" + point.tick +
                  (point.changeOrder === undefined ? "" : " #" + point.changeOrder)).join(" → ")
                : ""),
          }));
          const truncated = current.crossings.some(crossing => "witnessesTruncated" in crossing && crossing.witnessesTruncated);
          items.push({
            label: current.through ? "Edit intermediate signals…" : "Filter by intermediate signals…",
            description: current.through?.map(crossingLabel).join(" → "),
            detail: current.through && !paths.length
              ? truncated ? "Path search limit reached" : "No observed path matches the filter"
              : undefined,
            alwaysShow: true,
            filter: true,
          });
          return vscode.window.showQuickPick(items, {
            title: "Clock crossing observation", matchOnDetail: true, matchOnDescription: true,
          });
        };
        const parseThrough = (input: string) => input.trim().split(/\s*(?:→|->)\s*/);
        while (!viewer.disposed) {
          const selected = await showObservation(observation);
          if (!selected || viewer.disposed) return;
          if (!selected.filter) {
            observedWrite = selected.location;
            break;
          }
          const input = await vscode.window.showInputBox({
            title: "Clock crossing intermediate signals",
            value: observation.through?.join(" → "),
            prompt: "Enter full signal paths in source-to-destination order, separated by → or ->. Clear to reset.",
            validateInput: value => {
              if (!value.trim()) return undefined;
              const paths = parseThrough(value);
              if (paths.length > 16 || paths.some(path => !path))
                return "Enter 1–16 nonempty intermediate signal paths.";
            },
          });
          if (input !== undefined && !viewer.disposed)
            observation = observe(input.trim() ? parseThrough(input) : undefined);
        }
        if (viewer.disposed) return;
      }
      const location = observedWrite ?? target?.member?.location;
      if (!location) return;
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(location.uri));
      const start = new vscode.Position(location.range.start.line, location.range.start.character);
      await vscode.window.showTextDocument(document, { selection: new vscode.Range(start, start) });
    },
    importDvsimRegression: async (directory?: vscode.Uri, destination?: vscode.Uri, rerunWaves?: "fsdb") => {
      const input = directory ?? (await vscode.window.showOpenDialog({
        title: "Select a DVsim configuration directory", canSelectFolders: true, canSelectFiles: false,
      }))?.[0];
      if (!input) return;
      const output = destination ?? (await vscode.window.showOpenDialog({
        title: "Select a directory for the regression manifest", canSelectFolders: true, canSelectFiles: false,
      }))?.[0];
      if (!output) return;
      let referenceDirectory: string | undefined;
      let comparison: ComparisonOptions | undefined;
      let filelist: string | undefined;
      let referenceFilelist: string | undefined;
      let rebuildVcs = false;
      if (!directory) {
        const build = await vscode.window.showQuickPick(["Use existing VCS build", "Rebuild from DVsim compile log"], {
          title: "DVsim rerun build",
        });
        if (!build) return;
        rebuildVcs = build === "Rebuild from DVsim compile log";
        const mode = await vscode.window.showQuickPick(["Use recorded DVsim settings", "Capture FSDB on reruns"], {
          title: "DVsim rerun waveform",
        });
        if (!mode) return;
        rerunWaves = mode === "Capture FSDB on reruns" ? "fsdb" : undefined;
        const pairing = await vscode.window.showQuickPick(["Import one configuration", "Pair with a DVsim reference"], {
          title: "DVsim reference runs",
        });
        if (!pairing) return;
        if (pairing === "Pair with a DVsim reference") {
          referenceDirectory = (await vscode.window.showOpenDialog({
            title: "Select the reference DVsim configuration directory",
            canSelectFolders: true, canSelectFiles: false,
          }))?.[0]?.fsPath;
          if (!referenceDirectory) return;
          const input = await vscode.window.showInputBox({
            title: "Signals to compare in both runs",
            prompt: "Separate full signal paths with spaces, or leave this blank to pair the runs for browsing.",
          });
          if (input === undefined) return;
          const signals = input.trim().split(/\s+/).filter(Boolean);
          if (signals.length)
            comparison = parseComparisonOptions({ pairs: signals.map(signal => ({ reference: signal, candidate: signal })) });
        }
        const sources = await vscode.window.showQuickPick(["Use current trace settings", "Select simulator filelists"], {
          title: "DVsim RTL sources",
        });
        if (!sources) return;
        if (sources === "Select simulator filelists") {
          const selectFilelist = async (side: string) => (await vscode.window.showOpenDialog({
            title: "Select the " + side + " simulator filelist", canSelectMany: false,
          }))?.[0]?.fsPath;
          filelist = await selectFilelist("candidate");
          if (!filelist) return;
          if (referenceDirectory) {
            referenceFilelist = await selectFilelist("reference");
            if (!referenceFilelist) return;
          }
        }
      }
      const result = await importDvsimRegression(input.fsPath, output.fsPath,
        { rerunWaves, rebuildVcs, referenceDirectory, comparison, filelist, referenceFilelist },
        AbortSignal.timeout(60000), createVerificationBackend);
      await vscode.commands.executeCommand("waveWorkbench.regressionTriage", vscode.Uri.file(result.manifest));
    },
    trackVerificationLog: async () => {
      const editor = vscode.window.activeTextEditor;
      if (editor?.document.uri.scheme === "file" && /\.(?:log|txt|jsonl)(?:\.\d+)?$/i.test(editor.document.fileName)) {
        const selection = editor.document.getText(editor.selection);
        await showLogTrack(vscode, editor.document.fileName, editor.selection.active.line + 1,
          selection && !/[\r\n]/.test(selection) ? selection : undefined);
        return;
      }
      const file = (await vscode.window.showOpenDialog({ title: "Choose a simulator text log" }))?.[0];
      if (file) await showLogTrack(vscode, file.fsPath);
    },
    regressionTriage: async (manifest?: vscode.Uri) => {
      const uri = manifest ?? (
        await vscode.window.showOpenDialog({
          title: "Open a regression evidence manifest",
          filters: { "Regression manifest": ["json"] },
        })
      )?.[0];
      if (!uri) return;
      const openLine = async (file: string, line: number) => {
        const document = await vscode.workspace.openTextDocument(file);
        const position = new vscode.Position(line - 1, 0);
        await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position) });
      };
      const openFailureRecords = async (file: string, event: VerificationEvent) => {
        if (!isFsdb(file)) return openLine(file, event.record);
        const viewer = await openWaveform(file);
        const time = failureTime(event);
        if (viewer && event.kind === "assertion") await revealAssertionAttempt(viewer, event);
        else if (viewer && time !== undefined) {
          const tick = waveformTickAtTime(viewer, time);
          if (tick !== undefined)
            await editWaveView(viewer, { action: "cursor", tick, reveal: true }, AbortSignal.timeout(30000));
        }
        const document = await vscode.workspace.openTextDocument({
          language: "json", content: JSON.stringify(event, null, 2),
        });
        await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside });
      };
      const openFailureWaveform = async (project: string, event: VerificationEvent, time?: string) => {
        const viewer = await openProject(project);
        if (!viewer) return;
        if (event.kind === "assertion" && event.nativeTime?.end) {
          await revealAssertionAttempt(viewer, event);
          return;
        }
        const tick = time === undefined ? undefined : waveformTickAtTime(viewer, BigInt(time));
        if (tick !== undefined)
          await editWaveView(viewer, { action: "cursor", tick, reveal: true }, AbortSignal.timeout(30000));
      };
      const grouped = await summarizeVerificationRegression(
        uri.fsPath,
        AbortSignal.timeout(60000),
        createVerificationBackend,
      );
      const groupItems = grouped.groups.map((group) => ({
        label: group.label,
        description: group.failureCount + " failures" + (group.category ? " · " + group.category : ""),
        detail: group.editedSource && group.editedSource.run + " · " +
          group.editedSource.file + ":" + group.editedSource.line,
        group,
      }));
      const bulkRerun = { label: "Rerun representatives of failure groups…", checkpoints: false };
      const bulkCheckpoint = { label: "Rerun representatives and save VCS checkpoints…", checkpoints: true };
      const bulkActions = groupItems.length > 1 && vscode.workspace.isTrusted && grouped.runs.some(run => run.rerun)
        ? [bulkRerun] : [];
      if (bulkActions.length && grouped.runs.some(({ rerun }) =>
        typeof rerun === "object" && rerun !== null && "vcsCheckpointLeadFs" in rerun))
        bulkActions.push(bulkCheckpoint);
      const selection = await vscode.window.showQuickPick(
        [...groupItems, ...bulkActions],
        {
          title: "Regression failures",
          matchOnDetail: true,
          placeHolder: grouped.gaps.length
            ? grouped.gaps.length + " evidence gaps"
            : "Select a failure group",
        },
      );
      if (!selection) return;
      if ("checkpoints" in selection) {
        const groups = await vscode.window.showQuickPick(groupItems, {
          title: "Choose failure groups to rerun", canPickMany: true,
          matchOnDetail: true, matchOnDescription: true,
        });
        if (!groups?.length) return;
        const report = await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: "Rerunning regression representatives",
          cancellable: true,
        }, async (_progress, token) => {
          const controller = new AbortController();
          const listener = token.onCancellationRequested(() => controller.abort());
          try {
            if (token.isCancellationRequested) return;
            return await regressionRerunTool(dirname(uri.fsPath), {
              path: uri.fsPath, groups: groups.map(({ group }) => group.key), checkpoints: selection.checkpoints,
            }, controller.signal, createVerificationBackend);
          } catch (error) {
            if (!controller.signal.aborted) throw error;
          } finally {
            listener.dispose();
          }
        });
        if (!report || !("groups" in report)) return;
        const document = await vscode.workspace.openTextDocument(report.statusFile);
        await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside });
        if (!report.cancelled) {
          const open = "Open collected regression";
          const inspect = "Inspect rerun results";
          const restore = "Restore a VCS checkpoint";
          const checkpoints = report.runs.flatMap(({ run, seed, checkpoint }) => checkpoint?.debugConfiguration ? [{
            label: run,
            description: "Seed " + seed + " · Record " + checkpoint.record,
            detail: checkpoint.timeFs + " fs · Failure at " + checkpoint.failureFs + " fs",
            configuration: checkpoint.debugConfiguration,
          }] : []);
          const action = await vscode.window.showInformationMessage("Regression reruns finished.", inspect,
            ...(report.manifest ? [open] : []),
            ...(checkpoints.length ? [restore] : []));
          if (action === open && report.manifest)
            await vscode.commands.executeCommand("waveWorkbench.regressionTriage", vscode.Uri.file(report.manifest));
          if (action === inspect) {
            const selected = await vscode.window.showQuickPick(report.groups.map(group => ({
              label: group.label,
              description: group.status === "reproduced" ? "Reproduced"
                : group.status === "notObserved" ? "Failure absent from rerun"
                : group.status === "missingRecipe" ? "No rerun recipe" : group.status,
              detail: group.run && [group.run, group.representativeTimeFs && "Original " + group.representativeTimeFs + " fs",
                group.rerunFirstTimeFs && "Rerun " + group.rerunFirstTimeFs + " fs"].filter(Boolean).join(" · "),
              group,
            })), { title: "Regression rerun results", matchOnDescription: true, matchOnDetail: true });
            if (!selected) return;
            const { group } = selected;
            const choices = [
              { label: "Original", evidence: group.original, time: group.representativeTimeFs },
              { label: "Rerun", evidence: group.rerun, time: group.rerunFirstTimeFs },
            ].flatMap(({ label, evidence, time }) => {
              if (!evidence) return [];
              const { file, event, source, project } = evidence;
              return [
                { label: label + " failure record", description: file + ":" + event.record,
                  open: () => openFailureRecords(file, event) },
                ...(!isFsdb(file) ? [{ label: "Track " + label.toLowerCase() + " log…",
                  description: "From line " + event.record,
                  open: () => showLogTrack(vscode, file, event.record) }] : []),
                ...(source ? [{ label: label + " failure source", description: source.file + ":" + source.line,
                  open: () => openLine(source.file, source.line) }] : []),
                ...(project ? [{ label: label + " waveform", description: project,
                  open: () => openFailureWaveform(project, event, time) }] : []),
              ];
            });
            const run = report.runs.find(run => run.run === group.run);
            if (run?.statusFile) {
              const file = run.statusFile;
              choices.push({ label: "Run report", description: file, open: () => openLine(file, 1) });
            }
            if (choices.length) {
              const choice = await vscode.window.showQuickPick(choices, {
                title: group.label, matchOnDescription: true,
              });
              await choice?.open();
            }
          }
          if (action === restore) {
            const checkpoint = await vscode.window.showQuickPick(checkpoints, { title: "Restore a VCS checkpoint" });
            if (checkpoint && !await vscode.debug.startDebugging(undefined, checkpoint.configuration))
              throw Error("VS Code could not restore the VCS checkpoint.");
          }
        }
        return;
      }
      const selectedGroup = selection.group;
      const result = await indexVerificationRegressionGroup(
        uri.fsPath, selectedGroup.key, AbortSignal.timeout(60000), createVerificationBackend,
      );
      if (!result)
        throw Error("The selected failure group is no longer present.");
      const runs = new Map(result.runs.map(run => [run.name, run]));
      const failureItem = (failure: Group["failures"][number]) => {
        const run = runs.get(failure.run)!;
        return {
          label: failure.run,
          description: "Seed " + run.seed + (run.referenceRun ? " · Reference " + run.referenceRun : ""),
          detail: "Record " + failure.event.record + " · " + failure.file,
          run,
          failure,
        };
      };
      const summary = { label: "Summarize shared RTL changes" };
      const rerunGroup = { label: "Rerun a representative of this group", groupRerun: true as const };
      const pageSize = 100;
      const canRerunGroup = vscode.workspace.isTrusted && result.groupRuns.some(run => runs.get(run)?.rerun);
      const jump = { label: "Find failure by record number…", jump: true as const };
      type SelectedFailure = ReturnType<typeof failureItem> | typeof summary | typeof rerunGroup;
      let failure: SelectedFailure | undefined;
      let pageStart = 0;
      while (!failure) {
        const pageEnd = Math.min(pageStart + pageSize, result.total);
        const lastPageStart = Math.floor((result.total - 1) / pageSize) * pageSize;
        const navigation = [
          ...(pageStart > 0 ? [{ label: "Previous page", page: pageStart - pageSize }] : []),
          ...(pageEnd < result.total ? [{ label: "Next page", page: pageEnd }] : []),
          ...(pageEnd < lastPageStart ? [{ label: "Last page", page: lastPageStart }] : []),
        ];
        const page = await result.page(pageStart, pageSize, AbortSignal.timeout(60000));
        const selected = await vscode.window.showQuickPick<SelectedFailure | typeof jump | (typeof navigation)[number]>(
          [
            ...page.map(failureItem),
            ...navigation,
            ...(result.total > pageSize ? [jump] : []),
            summary,
            ...(canRerunGroup ? [rerunGroup] : []),
          ],
          {
            title: result.label + " · " + (pageStart + 1) + "–" + pageEnd + " / " + result.total,
            matchOnDetail: true, matchOnDescription: true,
          },
        );
        if (!selected) return;
        if ("page" in selected) {
          pageStart = selected.page;
        } else if ("jump" in selected) {
          const findRecord = (value: string) => {
            const match = /^(?:(.+):)?(\d+)$/.exec(value.trim());
            if (!match) return;
            const [, run, record] = match;
            return result.find(Number(record), run);
          };
          const input = await vscode.window.showInputBox({
            prompt: "Enter a record number or run:record if the number appears in multiple runs",
            validateInput: value => findRecord(value) ? undefined : "Enter a unique failure record in this group.",
          });
          if (input !== undefined) {
            const found = findRecord(input);
            if (found) failure = failureItem(await found(AbortSignal.timeout(60000)));
          }
        } else {
          failure = selected;
        }
      }
      if (!failure) return;
      if (!("run" in failure)) {
        const report = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: failure.label, cancellable: true },
          async (_progress, token) => {
            const controller = new AbortController();
            const listener = token.onCancellationRequested(() => controller.abort());
            try {
              if (token.isCancellationRequested) return;
              const triage = await triageVerificationRegression(
                uri.fsPath, controller.signal, createVerificationBackend, selectedGroup.key,
              );
              const group = triage.groups[0];
              if (!group) throw Error("The selected failure group is no longer present.");
              if ("groupRerun" in failure)
                return await rerunRegressionGroups(triage, [group], controller.signal, createVerificationBackend);
              return await diagnoseRegressionGroup(triage, group, comparison, traceComparison, controller.signal);
            } catch (error) {
              if (!controller.signal.aborted) throw error;
            } finally {
              listener.dispose();
            }
          },
        );
        if (report) {
          const document = "statusFile" in report
            ? await vscode.workspace.openTextDocument(report.statusFile)
            : await vscode.workspace.openTextDocument({
                language: "json",
                content: JSON.stringify(report, null, 2),
              });
          await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside });
        }
        return;
      }
      const source = failure.failure.physicalSource ?? failure.failure.event.source;
      const choices: {
        label: string; file?: string; line?: number; diff?: true; rerun?: true; checkpoint?: true;
        vcs?: true; assertionRerun?: true; waveAtFailure?: true; evidence?: true; trackLog?: true;
      }[] = [
        ...(failure.run.project ? [{ label: "Open candidate", file: failure.run.project }] : []),
        ...(failure.run.project ? [{ label: "Open candidate waveform at failure", waveAtFailure: true as const }] : []),
        ...((failure.run.reference ?? result.reference)
          ? [{ label: "Open reference", file: failure.run.reference ?? result.reference }] : []),
        ...(failure.run.comparison
          ? [
              {
                label: "Open waveform comparison",
                file: failure.run.comparison,
              },
            ]
          : []),
        {
          label: "Open failure evidence",
          evidence: true,
        },
        ...(!isFsdb(failure.failure.file) ? [{ label: "Track log from failure…", trackLog: true as const }] : []),
      ];
      const diagnostic = failure.failure.event.diagnostic;
      const assertion = failure.failure.event.kind === "assertion";
      if ((diagnostic || assertion) && failure.run.vcsDebug && vscode.workspace.isTrusted)
        choices.unshift({
          label: assertion ? "Debug VCS assertion failure"
            : diagnostic?.type === "constraint" ? "Open VCS constraint solver" : "Debug VCS null object access",
          vcs: true,
        });
      if (source)
        choices.push({
          label: "Open failure source",
          file: failure.failure.physicalSource?.file ??
            resolveRegressionSource(failure.run, source.file, dirname(failure.run.project ?? failure.failure.file)),
          line: source.line,
        });
      const diagnostics: typeof choices = [
        { label: "Trace failure across both runs" },
        { label: "Open traced RTL changes", diff: true },
      ];
      if (failure.run.rerun && vscode.workspace.isTrusted) {
        choices.push({ label: "Rerun and collect evidence", rerun: true });
        const recipe = failure.run.rerun as {
          vcsCheckpointLeadFs?: unknown; vcsSvaScope?: unknown; waveform?: unknown; rda?: unknown;
        };
        if (assertion && (recipe.vcsSvaScope || recipe.rda || /\.fsdb$/i.test(String(recipe.waveform ?? ""))))
          choices.unshift({ label: "Rerun and analyze assertion attempt", rerun: true, assertionRerun: true });
        if (recipe.vcsCheckpointLeadFs !== undefined)
          choices.push({ label: "Rerun and save a VCS checkpoint", rerun: true, checkpoint: true });
      }
      const choice = await vscode.window.showQuickPick<(typeof choices)[number]>(
        failure.run.comparison ? [...diagnostics, ...choices] : choices,
        {
          title: failure.run.name + " · seed " + failure.run.seed,
        },
      );
      if (!choice) return;
      if (choice.evidence) return openFailureRecords(failure.failure.file, failure.failure.event);
      if (choice.trackLog) return showLogTrack(vscode, failure.failure.file, failure.failure.event.record);
      if (choice.waveAtFailure && failure.run.project) {
        const { scale } = failure.run;
        const time = failureTime(failure.failure.event, scale ? femtosecondsPerTick(scale) : undefined);
        return openFailureWaveform(failure.run.project, failure.failure.event, time?.toString());
      }
      if (choice.vcs) {
        const details = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: choice.label, cancellable: true },
          async (_progress, token) => {
            const controller = new AbortController();
            const listener = token.onCancellationRequested(() => controller.abort());
            try {
              if (!token.isCancellationRequested)
                return await openVcsFailure(uri.fsPath, failure.run.name, failure.failure.event.record, controller.signal);
            } finally {
              listener.dispose();
            }
          },
        );
        if (details) {
          const document = await vscode.workspace.openTextDocument({ language: "json", content: JSON.stringify(details, null, 2) });
          await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside });
        }
        return;
      }
      if (choice.rerun) {
        const rerun = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: choice.label, cancellable: true },
          async (_progress, token) => {
            const controller = new AbortController();
            const listener = token.onCancellationRequested(() => controller.abort());
            try {
              return await rerunVerificationRegression(
                uri.fsPath, failure.run.name, controller.signal,
                choice.checkpoint ? {
                  record: failure.failure.event.record, backend: createVerificationBackend,
                } : undefined,
                createVerificationBackend,
                choice.assertionRerun ? failure.failure.event.record : undefined,
              );
            } finally {
              listener.dispose();
            }
          },
        );
        if (choice.assertionRerun && rerun.status === "collected" && rerun.waveProject) {
          const viewer = await openProject(rerun.waveProject);
          const evidence = rerun.assertionEvidence;
          if (viewer && evidence?.status === "matched" && "candidates" in evidence) {
            const signals = rerun.expressionEvidence?.signals;
            if (signals?.length)
              await editWaveView(viewer, { action: "add", signals }, AbortSignal.timeout(30000));
            const [attempt] = evidence.candidates;
            if (attempt) await revealAssertionAttempt(viewer, attempt);
          }
        }
        const document = await vscode.workspace.openTextDocument(rerun.statusFile);
        await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside });
        return;
      }
      if (choice.file === undefined) {
        const report = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: choice.label },
          () => diagnoseRegressionFailure(
            result, failure.failure, comparison, traceComparison, AbortSignal.timeout(60000),
          ),
        );
        if (choice.diff && "designChanges" in report && report.designChanges.matches.length) {
          const match = await vscode.window.showQuickPick(
            report.designChanges.matches.map((change) => ({
              label: change.file,
              description: change.fileChange === "added" ? "Added source"
                : change.fileChange === "deleted" ? "Removed source"
                : change.rename ? "Moved from " + change.rename.reference
                : "Line " + Math.max(1, change.hunk.candidate.start),
              detail: change.evidence.every(({ support }) => support === "unobservedOperand")
                ? "Static driver of an unsampled operand"
                : "Driver or guard in the temporal trace",
              change,
            })),
            { title: "Traced RTL changes", matchOnDescription: true },
          );
          if (match) {
            const { paths, hunk, file, fileChange, evidence } = match.change;
            if (fileChange) {
              const side = fileChange === "added" ? "candidate" : "reference";
              const point = evidence.find(site => site.side === side)?.location.range.start;
              const document = await vscode.workspace.openTextDocument(paths[side]);
              const selection = point && new vscode.Range(point.line, point.character, point.line, point.character);
              await vscode.window.showTextDocument(document, { selection });
              return;
            }
            const line = Math.max(0, hunk.candidate.start - 1);
            await vscode.commands.executeCommand("vscode.diff",
              vscode.Uri.file(paths.reference), vscode.Uri.file(paths.candidate),
              file + " (reference ↔ candidate)",
              { selection: new vscode.Range(line, 0, line, 0) },
            );
          }
          return;
        }
        const document = await vscode.workspace.openTextDocument({
          language: "json",
          content: JSON.stringify(report, null, 2),
        });
        await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside });
        return;
      }
      if (choice.line === undefined) await openProject(choice.file);
      else await openLine(choice.file, choice.line);
    },
    protocolTransactionTable: async (withVerification?: boolean) => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const view: WaveState = await viewer.ui("snapshot");
      const decoders = view.decoderInstances ?? [];
      if (!decoders.length)
        throw Error("Add a protocol decoder to the waveform first.");
      const selected = await vscode.window.showQuickPick(
        decoders.map((instance) => ({
          label: instance.instanceId ?? instance.decoderId,
          description: instance.decoderId,
          instance,
        })),
        { title: "Protocol transaction table in the current time window" },
      );
      if (!selected || viewer.disposed) return;
      const correlation: Record<string, unknown> = {};
      if (withVerification === true) {
        const uri = (
          await vscode.window.showOpenDialog({
            title: "Select verification records for this waveform",
          filters: { "Verification records": ["fsdb", "vf", "jsonl", "log", "txt"] },
          })
        )?.[0];
        if (!uri) return;
        const fields = await vscode.window.showInputBox({
          title: "Map verification attributes to protocol fields",
          placeHolder: '{"source_id":"source","address":"address"}',
          prompt: 'Use "$start":"$start" to match the start tick, "$start":"$accept" for the TL-UL A handshake, or "$label":"$kind" to match the FSDB label and decoder kind.',
        });
        if (!fields) return;
        const tolerance = await vscode.window.showInputBox({
          title: "Allowed time distance in waveform ticks",
          value: "0",
          validateInput: (input) =>
            /^\d{1,20}$/.test(input)
              ? undefined
              : "Enter a nonnegative decimal tick count.",
        });
        if (tolerance === undefined) return;
        Object.assign(correlation, {
          verificationPath: uri.fsPath,
          verificationFields: JSON.parse(fields),
          verificationToleranceTicks: tolerance,
        });
      }
      const operation = AbortSignal.timeout(30000);
      const decoded = await decodeWindow(
        viewer,
        selected.instance,
        String(view.start),
        String(view.end),
        operation,
      );
      const result = await decoderVerificationResult(
        decoded,
        dirname(viewer.uri.fsPath),
        viewer.meta.scale,
        correlation,
        operation,
        createVerificationBackend,
      );
      const panel = vscode.window.createWebviewPanel(
        "waveWorkbench.transactionTable",
        selected.label,
        vscode.ViewColumn.Beside,
        { enableScripts: true },
      );
      panel.webview.html = transactionTable(selected.label, result);
      const verification = result.verification;
      const instanceId = selected.instance.instanceId;
      if (instanceId && verification && isFsdb(verification.filename)) {
        const updated: WaveState = await viewer.ui("setProtocolVerificationLink", {
          instanceId,
          link: {
            path: verification.filename,
            fields: correlation.verificationFields,
            tolerance: correlation.verificationToleranceTicks,
            start: String(view.start),
            end: String(view.end),
            scale: viewer.meta.scale,
          },
        });
        syncProtocolBindings(viewer, updated);
      }
      const subscription = panel.webview.onDidReceiveMessage(
        async ({ row, record, point, channels }) => {
          if (Number.isSafeInteger(channels) && channels >= 0 && channels < 4000) {
            const points = result.transactions[channels]?.points;
            if (points?.length)
              await panel.webview.postMessage({ row: channels, points });
            return;
          }
          if (
            Number.isSafeInteger(record) &&
            result.verification?.links.some((link) => link.record === record)
          ) {
            try {
              const native = result.verification.events.find((event) => event.record === record && event.nativeTransaction);
              if (native) {
                await browseNativeTransaction(viewer, result.verification, native);
                return;
              }
              const document = await vscode.workspace.openTextDocument(
                result.verification.filename,
              );
              const position = new vscode.Position(record - 1, 0);
              await vscode.window.showTextDocument(document, {
                selection: new vscode.Range(position, position),
              });
            } catch (error) {
              report(error);
            }
            return;
          }
          if (
            !Number.isSafeInteger(row) ||
            row < 0 ||
            row >= 4000 ||
            viewer.disposed
          )
            return;
          const transaction = result.transactions[row];
          if (!transaction) return;
          try {
            viewer.panel.reveal(viewer.panel.viewColumn, true);
            const operation = AbortSignal.timeout(30000);
            const tick =
              Number.isSafeInteger(point) && point >= 0
                ? transaction.points?.[point]?.tick
                : transaction.start;
            if (tick === undefined) return;
            await editWaveView(
              viewer,
              { action: "cursor", tick, reveal: true },
              operation,
            );
            await editWaveView(
              viewer,
              {
                action: "add",
                signals: [
                  ...new Set(Object.values(selected.instance.bindings)),
                ],
              },
              operation,
            );
          } catch (error) {
            report(error);
          }
        },
      );
      panel.onDidDispose(() => {
        subscription.dispose();
      });
    },
    compareProtocolTransactions: async (referenceFile?: vscode.Uri) => {
      const candidate = getCurrent();
      if (!candidate) throw Error("Open the candidate waveform first.");
      const pickDecoder = async (viewer: typeof candidate, description: string) => {
        const view: WaveState = await viewer.ui("snapshot");
        const options = view.decoderInstances ?? [];
        if (!options.length) throw Error("Add a protocol decoder to the " + description + " waveform.");
        const instance = options.length === 1 ? options[0] : (await vscode.window.showQuickPick(
          options.map((instance) => ({
            label: instance.instanceId ?? instance.decoderId,
            description: instance.decoderId,
            instance,
          })),
          { title: "Select the " + description + " protocol decoder" },
        ))?.instance;
        if (!instance) return;
        return {
          ...instance,
          waveform: viewer.uri.fsPath,
          start: String(view.start),
          end: String(view.end),
        };
      };
      const right = await pickDecoder(candidate, "candidate");
      if (!right) return;
      const file = referenceFile ?? (await vscode.window.showOpenDialog({
        title: "Open the reference waveform project",
        filters: { "Waveform projects": ["waveproj"] },
      }))?.[0];
      if (!file || candidate.disposed) return;
      const reference = await openProject(file.fsPath);
      if (!reference || reference === candidate || candidate.disposed)
        throw Error("Choose a project with a different reference waveform.");
      const left = await pickDecoder(reference, "reference");
      if (!left) return;
      const fields = await vscode.window.showInputBox({
        title: "Transaction identity fields",
        prompt: "Enter comma-separated protocol field names.",
        placeHolder: "id,address",
        validateInput: (value) => value.split(",").some((entry) => entry.trim())
          ? undefined : "Enter at least one identity field.",
      });
      if (fields === undefined) return;
      const identity = fields.split(",").map((field) => field.trim()).filter(Boolean);
      const result = await compareTransactions(
        { reference: left, candidate: right, identity },
        async (selection, signal) => {
          const viewer = selection === left ? reference : candidate;
          return {
            result: await decodeWindow(viewer, selection, selection.start, selection.end, signal),
            scale: viewer.meta.scale,
          };
        },
        AbortSignal.timeout(30000),
      );
      const panel = vscode.window.createWebviewPanel(
        "waveWorkbench.transactionComparison", "Protocol comparison",
        vscode.ViewColumn.Beside, { enableScripts: true },
      );
      panel.webview.html = transactionComparisonTable(result);
      const subscription = panel.webview.onDidReceiveMessage(async ({ row, side }) => {
        if (!Number.isSafeInteger(row) || row < 0 ||
            (side !== "reference" && side !== "candidate")) return;
        const transaction = result.rows[row]?.[side];
        if (!transaction) return;
        const viewer = side === "reference" ? reference : candidate;
        if (viewer.disposed) return;
        const bindings = side === "reference" ? left.bindings : right.bindings;
        try {
          const operation = AbortSignal.timeout(30000);
          viewer.panel.reveal(viewer.panel.viewColumn, true);
          await editWaveView(viewer, { action: "cursor", tick: transaction.start, reveal: true }, operation);
          await editWaveView(viewer, { action: "add", signals: [...new Set(Object.values(bindings))] }, operation);
        } catch (error) {
          report(error);
        }
      });
      panel.onDidDispose(() => subscription.dispose());
    },
    compareFsdbTransactions: async (configuration?: Record<string, unknown>) => {
      const interactive = configuration === undefined;
      let scales = { reference: "", candidate: "" };
      const pickStream = async (side: string) => {
        const file = (await vscode.window.showOpenDialog({
          title: "Open the " + side + " FSDB recording",
          filters: { FSDB: ["fsdb", "vf"] },
        }))?.[0];
        if (!file) return;
        const catalog = await readVerificationEvents(file.fsPath, {
          backend: createVerificationBackend, kind: "transaction",
          transactionQuery: { streamsOnly: true },
        }, AbortSignal.timeout(30000));
        const streams = "transactionStreams" in catalog ? catalog.transactionStreams ?? [] : [];
        if (!streams.length) throw Error("No transaction streams in " + file.fsPath);
        const stream = await vscode.window.showQuickPick(streams, {
          title: "Select the " + side + " transaction stream",
        });
        if (stream) return { path: file.fsPath, stream, streams,
          scale: (catalog.coverage?.scaleFs ?? "1") + "fs" };
      };
      if (!configuration) {
        const reference = await pickStream("reference");
        if (!reference) return;
        const candidate = await pickStream("candidate");
        if (!candidate) return;
        const mode = await vscode.window.showQuickPick(
          ["Recorded attributes", "Recorded attributes and a related record", "Recording order and begin time"],
          { title: "Match transactions by" },
        );
        if (!mode) return;
        const fieldNames = (value: string) => value.split(",").map(name => name.trim()).filter(Boolean);
        const recordedOrder = mode === "Recording order and begin time";
        const identity = recordedOrder ? "" : await vscode.window.showInputBox({
          title: "Transaction identity attributes",
          placeHolder: "source_id, address",
          validateInput: value => mode === "Recorded attributes" && !fieldNames(value).length
            ? "Enter at least one identity attribute." : undefined,
        });
        if (identity === undefined) return;
        scales = { reference: reference.scale, candidate: candidate.scale };
        configuration = {
          reference: { path: reference.path, stream: reference.stream },
          candidate: { path: candidate.path, stream: candidate.stream },
          identity: fieldNames(identity),
          associationMode: recordedOrder ? "recordingOrder" : "identity",
          caseSensitive: false,
          maxDifferences: 500,
        };
        if (mode === "Recorded attributes and a related record") {
          const relation = await vscode.window.showInputBox({
            title: "Recorded relation name", placeHolder: "parent-child",
            validateInput: value => value.trim() ? undefined : "Enter the recorded relation name.",
          });
          if (!relation) return;
          const direction = await vscode.window.showQuickPick(["master", "slave"], {
            title: "Role of the selected transaction in the relation",
          });
          if (!direction) return;
          const referenceStream = await vscode.window.showQuickPick(reference.streams, {
            title: "Reference stream of the other endpoint",
          });
          if (!referenceStream) return;
          const candidateStream = await vscode.window.showQuickPick(candidate.streams, {
            title: "Candidate stream of the other endpoint",
          });
          if (!candidateStream) return;
          const attributes = await vscode.window.showInputBox({
            title: "Identity attributes on the related record", placeHolder: "sequence_id",
            validateInput: value => fieldNames(value).length ? undefined : "Enter an identity attribute.",
          });
          if (attributes === undefined) return;
          configuration.relationIdentity = {
            name: relation.trim(), direction, referenceStream, candidateStream,
            attributes: fieldNames(attributes),
          };
        }
      }
      const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
      let options: Record<string, unknown> = { stopMode: "verdi", timingMode: "verdi", ...configuration };
      const run = (options: Record<string, unknown>, signal: AbortSignal) =>
        compareFsdbTransactions(workspace, options, signal, createVerificationBackend);
      let result = interactive ? undefined : await run(options, AbortSignal.timeout(60000));
      if (result) scales = { reference: result.referenceScale, candidate: result.candidateScale };
      const panel = vscode.window.createWebviewPanel(
        "waveWorkbench.fsdbTransactionComparison", "FSDB transaction comparison",
        vscode.ViewColumn.Beside, { enableScripts: true },
      );
      let selected = 0;
      let editing = interactive;
      let reading: AbortController | undefined;
      const origin = Symbol();
      let synchronize = true;
      let selectedCells: Array<"reference" | "candidate"> = [];
      let matchingRow: number | undefined;
      let uncomparedPage: number | undefined;
      const recordingKeys = (comparison: NonNullable<typeof result>) => ({
        reference: transactionRecording(comparison.reference.path, comparison.recordingIdentities?.reference),
        candidate: transactionRecording(comparison.candidate.path, comparison.recordingIdentities?.candidate),
      });
      let recordings = result && recordingKeys(result);
      const render = () => {
        panel.webview.html = editing || !result
          ? transactionComparisonOptions(options, scales, Boolean(result))
          : transactionComparisonTable(result, selected, { synchronize, selectedCells, matchingRow, uncomparedPage });
      };
      const sync = transactionSelections.event(({ recording, id, origin: sender }) => {
        if (sender === origin || !synchronize || editing || !result || !recordings ||
            (recordings.reference !== recording && recordings.candidate !== recording)) return;
        const sides = (["reference", "candidate"] as const).filter(side => recordings?.[side] === recording);
        const index = result.rows.findIndex(row => sides.some(side => row[side]?.native.id === id));
        matchingRow = undefined;
        selectedCells = [];
        if (index >= 0) {
          const entry = result.rows[index];
          selectedCells = sides.filter(side => entry[side]?.native.id === id);
          if (entry.differences.length)
            selected = result.rows.slice(0, index).filter(row => row.differences.length).length;
          else matchingRow = index;
        }
        render();
      });
      render();
      const subscription = panel.webview.onDidReceiveMessage(async ({ action, values, index, row, side }) => {
        try {
          if (editing) {
            if (action === "back") {
              reading?.abort();
              reading = undefined;
              if (!result) panel.dispose();
              else {
                editing = false;
                render();
              }
            }
            if (action !== "compare" || reading || !values || typeof values !== "object") return;
            const controller = new AbortController();
            reading = controller;
            const timer = setTimeout(() => controller.abort(), 60000);
            try {
              const next = readTransactionComparisonOptions(options, values, scales.reference);
              const compared = await run(next, controller.signal);
              if (reading !== controller) return;
              recordings = recordingKeys(compared);
              result = compared;
              options = { ...next, reference: result.reference, candidate: result.candidate };
              scales = { reference: result.referenceScale, candidate: result.candidateScale };
              selected = 0;
              selectedCells = [];
              matchingRow = undefined;
              uncomparedPage = undefined;
              editing = false;
              render();
            } catch (error) {
              if (reading === controller) await panel.webview.postMessage({
                action: "comparisonError",
                message: controller.signal.aborted ? "Comparison timed out." :
                  error instanceof Error ? error.message : String(error),
              });
            } finally {
              clearTimeout(timer);
              if (reading === controller) reading = undefined;
            }
            return;
          }
          if (!result) return;
          if (action === "uncomparedPage") {
            if (result.uncompared && Number.isSafeInteger(index) && index >= 0 &&
                index * fsdbComparisonPageSize < Math.max(result.uncompared.reference.length, result.uncompared.candidate.length)) {
              uncomparedPage = index;
              render();
            }
            return;
          }
          if (action === "synchronize") {
            synchronize = values === true;
            selectedCells = [];
            matchingRow = undefined;
            render();
            return;
          }
          if ((action === "options" || action === "navigate") && Number.isSafeInteger(index) &&
              index >= 0 && (index === 0 || index < result.rows.filter(row => row.differences.length).length)) {
            selected = index;
            selectedCells = [];
            matchingRow = undefined;
            editing = action === "options";
            render();
            return;
          }
          if (action === "export") {
            const snapshot = result;
            const settings = options;
            const destination = await vscode.window.showSaveDialog({
              defaultUri: vscode.Uri.file(resolve(dirname(snapshot.reference.path), "transaction-comparison.txt")),
              filters: { "Text report": ["txt"], "JSON report": ["json"] },
              saveLabel: "Save transaction comparison",
            });
            if (destination) {
              const format = /\.json$/i.test(destination.path) ? "json" : "text";
              await vscode.workspace.fs.writeFile(
                destination, Buffer.from(formatFsdbTransactionComparison(snapshot, settings, format), "utf8"),
              );
            }
            return;
          }
          if (!Number.isSafeInteger(row) || row < 0 ||
              (side !== "reference" && side !== "candidate")) return;
          const unprocessed = action === "openUncompared";
          const transaction = unprocessed ? result.uncompared?.[side][row] : result.rows[row]?.[side];
          if (!transaction) return;
          const identity = result.recordingIdentities?.[side];
          await assertFsdbRecordingIdentity(result[side].path, identity);
          if (!unprocessed) {
            if (result.rows[row].differences.length) {
              selected = result.rows.slice(0, row).filter(entry => entry.differences.length).length;
              matchingRow = undefined;
            } else matchingRow = row;
            selectedCells = [side];
            if (synchronize && recordings)
              selectTransaction(transactionSelections, recordings[side], transaction.native.id, origin);
            render();
          }
          if (action === "select") return;
          const viewer = await openWaveform(transaction.native.segment?.path ?? result[side].path);
          if (!viewer) return;
          await assertFsdbRecordingIdentity(result[side].path, identity);
          if (action === "relations") {
            await openTransactionRelations(viewer, result[side].path, transaction.native.id, identity);
            return;
          }
          const scale = femtosecondsPerTick(viewer.meta.scale);
          const time = BigInt(transaction.start) * femtosecondsPerTick(
            side === "reference" ? result.referenceScale : result.candidateScale,
          );
          if (time % scale !== 0n) throw Error("The transaction start does not align with the waveform time axis.");
          await editWaveView(viewer, {
            action: "cursor", tick: String(time / scale), reveal: true,
          }, AbortSignal.timeout(30000));
        } catch (error) {
          report(error);
        }
      });
      panel.onDidDispose(() => {
        reading?.abort();
        reading = undefined;
        subscription.dispose();
        sync.dispose();
      });
    },
    linkedTransactionTable: () =>
      vscode.commands.executeCommand(
        "waveWorkbench.protocolTransactionTable",
        true,
      ),
    openSavedPartialFsm: async () => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform project first.");
      const items = (viewer.document.fsmViews ?? []).flatMap(fsm =>
        (fsm.partialViews ?? []).map(saved => ({label: saved.name, description: fsm.signal, fsm, saved})));
      if (!items.length) {
        void vscode.window.showInformationMessage("This waveform project has no saved Partial FSMs.");
        return;
      }
      const picked = await vscode.window.showQuickPick(items, {title: "Open a saved Partial FSM", matchOnDescription: true});
      if (!picked || viewer.disposed) return;
      const {fsm, saved} = picked;
      const query: FsmRtlQuery = (operation, direction, signal = fsm.signal) => traceFsmRtl(viewer, signal, operation, direction);
      const args = {...fsm, tick: String(viewer.rtlCursor?.tick ?? viewer.meta.start)};
      let rtlError: unknown;
      const operation = AbortSignal.timeout(30000);
      const result = await inspectStateMachine(viewer, args, operation, saved.rtl ? query : undefined).catch(async error => {
        if (!saved.rtl) throw error;
        rtlError = error;
        try {
          return await inspectStateMachine(viewer, args, operation);
        } catch {
          throw error;
        }
      });
      if (viewer.disposed) return;
      const count = showSavedPartialFsm(vscode, viewer, result, saved, report, query);
      if (rtlError) report(rtlError instanceof Error ? rtlError : Error(String(rtlError)));
      if (count !== saved.states.length)
        void vscode.window.showWarningMessage("Available states in " + saved.name + " · " + count + " of " + saved.states.length);
    },
    inspectFsm: async () => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const { cursorA, selected } = (await viewer.ui("clipContext")) as {
        cursorA: number;
        selected: Signal[];
      };
      const signals = selected.filter(
        (signal) => signal.supported && !signal.real,
      );
      const signal =
        signals.length === 1
          ? signals[0]
          : (
              await vscode.window.showQuickPick(
                signals.map((signal) => ({
                  label: label(signal),
                  description: signal.scope,
                  signal,
                })),
                { title: "Choose a state signal" },
              )
            )?.signal;
      if (!signal) return;
      const stateSignal = [signal.scope, label({ ...signal, displayName: undefined })]
        .filter(Boolean)
        .join(".");
      const saved = viewer.document.fsmViews?.find(
        (entry) => entry.signal === stateSignal,
      );
      let editStateTable = true;
      if (saved) {
        const action = await vscode.window.showQuickPick(
          [
            { label: "Open nState", action: "open" as const },
            { label: "Edit saved state table", action: "edit" as const },
            { label: "Clear saved state table", action: "clear" as const },
          ],
          {
            title: "Saved nState configuration",
            placeHolder: "Choose how to use the saved state table",
          },
        );
        if (!action) return;
        editStateTable = action.action === "edit";
        if (action.action === "clear") {
          viewer.document.fsmViews = viewer.document.fsmViews?.filter(
            (entry) => entry.signal !== stateSignal,
          );
          viewer.document.dirty = true;
          void vscode.window.showInformationMessage(
            "Cleared the saved nState configuration for " + stateSignal + ".",
          );
          return;
        }
      }
      const decoderStates = Object.fromEntries(
        signal.decoder?.width === signal.width
          ? decoderStateLabels(signal.width, signal.decoder.rules)
          : [],
      );
      const savedStates = saved?.states ?? decoderStates;
      const mapping = !editStateTable ? "" : await vscode.window.showInputBox({
        title: "State encodings",
        prompt:
          "Enter a JSON object, or leave it empty to use four-state values.",
        placeHolder: '{"00":"RESET","01":"IDLE","10":"BUSY"}',
        ...(Object.keys(savedStates).length
          ? { value: JSON.stringify(savedStates) }
          : {}),
      });
      if (mapping === undefined) return;
      const sequence = !editStateTable ? saved!.sequence.join(", ") : await vscode.window.showInputBox({
        title: "State sequence",
        prompt: "Separate state names or bit patterns with commas. Use :N or :* for loop counts.",
        ...(saved?.sequence.length ? { value: saved.sequence.join(", ") } : {}),
      });
      if (sequence === undefined) return;
      const stateMapping = mapping.trim() ? JSON.parse(mapping) : undefined;
      const stateSequence = sequence
        .split(",")
        .map((field) => field.trim())
        .filter(Boolean);
      const result = await inspectStateMachine(
        viewer,
        {
          signal: stateSignal,
          tick: String(cursorA),
          states: stateMapping ?? (saved ? saved.states : undefined),
          sequence: stateSequence,
          clock: saved?.clock,
          sequences: saved?.sequences,
          transitionLabels: saved?.transitionLabels,
          transitionConditions: saved?.transitionConditions,
          transitionActions: saved?.transitionActions,
          stateActions: saved?.stateActions,
        },
        AbortSignal.timeout(30000),
      );
      if (editStateTable && (stateMapping || stateSequence.length || saved)) {
        const views = viewer.document.fsmViews ?? [];
        viewer.document.fsmViews = [
          ...views.filter((entry) => entry.signal !== stateSignal),
          {
            ...saved,
            signal: stateSignal,
            states: stateMapping ?? saved?.states ?? result.states,
            sequence: stateSequence,
          },
        ];
        viewer.document.dirty = true;
      }
      if (!viewer.disposed) showStateGraph(vscode, viewer, result, report,
        (operation, direction, signal = stateSignal) => traceFsmRtl(viewer, signal, operation, direction));
    },
    browseTransactionWindow: (recordingUri?: vscode.Uri) =>
      vscode.commands.executeCommand("waveWorkbench.verificationTimeline", recordingUri, true),
    showFsdbTransactionTimeline: (recordingUri?: vscode.Uri) =>
      vscode.commands.executeCommand("waveWorkbench.verificationTimeline", recordingUri, "native-table"),
    browseUvmHistory: (recordingUri?: vscode.Uri) =>
      vscode.commands.executeCommand("waveWorkbench.verificationTimeline", recordingUri, "uvm-history"),
    browseUvmFactory: (recordingUri?: vscode.Uri) =>
      vscode.commands.executeCommand("waveWorkbench.verificationTimeline", recordingUri, "uvm-factory"),
    browseUvmSequences: (recordingUri?: vscode.Uri) =>
      vscode.commands.executeCommand("waveWorkbench.verificationTimeline", recordingUri, "uvm-sequences"),
    browseAssertions: (recordingUri?: vscode.Uri) =>
      vscode.commands.executeCommand("waveWorkbench.verificationTimeline", recordingUri, "assertions"),
    importAssertionEvaluation: async (recordingUri?: vscode.Uri, logUri?: vscode.Uri, consoleUri?: vscode.Uri) => {
      const current = getCurrent()?.uri;
      const recording = recordingUri ?? (current && isFsdb(current.fsPath) && !isVirtualFsdb(current.fsPath) ? current :
        (await vscode.window.showOpenDialog({ title: "Select the Verdi evaluation FSDB", filters: { FSDB: ["fsdb"] } }))?.[0]);
      if (!recording) return;
      const log = logUri ?? (await vscode.window.showOpenDialog({
        title: "Select the assertEval log directory",
        canSelectFolders: true, canSelectFiles: false,
        defaultUri: vscode.Uri.file(dirname(recording.fsPath)),
      }))?.[0];
      if (!log) return;
      let consoleFile = consoleUri?.fsPath;
      const outputReaderLog = vscode.Uri.file(resolve(log.fsPath, "fsdb.00001.log"));
      if (!consoleFile && !await Promise.resolve(vscode.workspace.fs.stat(outputReaderLog)).catch(() => undefined)) {
        consoleFile = (await vscode.window.showOpenDialog({
          title: "Select the console log containing the completed assertEval output",
          filters: { "Verdi console log": ["log", "txt"] }, defaultUri: vscode.Uri.file(dirname(log.fsPath)),
        }))?.[0]?.fsPath;
        if (!consoleFile) return;
      }
      const pair = await importAssertionEvaluation(recording.fsPath, log.fsPath, AbortSignal.timeout(30000), consoleFile);
      void vscode.window.showInformationMessage("Linked the Verdi evaluation to " + pair.original);
      return pair;
    },
    evaluateAssertions: async (recordingUri?: vscode.Uri, sourceUri?: vscode.Uri) => {
      if (!vscode.workspace.isTrusted) throw Error("Verdi assertion evaluation requires a trusted workspace.");
      const current = getCurrent()?.uri;
      const recording = recordingUri ?? (current && isFsdb(current.fsPath) && !isVirtualFsdb(current.fsPath) ? current :
        (await vscode.window.showOpenDialog({ title: "Select the original VCS FSDB", filters: { FSDB: ["fsdb"] } }))?.[0]);
      if (!recording) return;
      const source = sourceUri ?? (await vscode.window.showOpenDialog({
        title: "Select the Verdi file list or SystemVerilog source",
        filters: { "Verdi design input": ["f", "sv", "v"] },
      }))?.[0];
      if (!source) return;
      const verdiHome = vscode.workspace.getConfiguration("waveWorkbench", recording).get<string>("verdiHome");
      const result = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: "Evaluating recorded assertions in Verdi", cancellable: true,
      }, async (_, token) => {
        const controller = new AbortController();
        const cancel = token.onCancellationRequested(() => controller.abort());
        try {
          return await evaluateRecordedVerdiAssertions(recording.fsPath, source.fsPath, controller.signal, verdiHome);
        } finally {
          cancel.dispose();
        }
      });
      const target = await openWaveform(result.evaluated);
      if (target && !target.disposed)
        await vscode.commands.executeCommand("waveWorkbench.browseAssertions", vscode.Uri.file(result.evaluated));
    },
    openAssertionComparison: async (uri?: vscode.Uri) => {
      const project = uri ?? (await vscode.window.showOpenDialog({
        title: "Open an assertion comparison project", filters: { "Assertion comparison project": ["json"] },
      }))?.[0];
      if (project) return vscode.commands.executeCommand("waveWorkbench.compareAssertions", undefined, undefined, project);
    },
    compareAssertions: async (referenceUri?: vscode.Uri, candidateUri?: vscode.Uri, project?: vscode.Uri) => {
      const selectFsdb = async (title: string) => (await vscode.window.showOpenDialog({
        title, canSelectMany: false, filters: { FSDB: ["fsdb", "vf"] },
      }))?.[0];
      let args: Record<string, string>;
      if (project) args = { project: project.fsPath };
      else {
        const reference = referenceUri ?? await selectFsdb("Select the reference assertion FSDB");
        if (!reference) return;
        const candidate = candidateUri ?? await selectFsdb("Select the candidate assertion FSDB");
        if (!candidate) return;
        args = { reference: reference.fsPath, candidate: candidate.fsPath };
      }
      const controller = new AbortController();
      const result = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: "Comparing FSDB assertion attempts", cancellable: true,
      }, async (_, token) => {
        const cancel = token.onCancellationRequested(() => controller.abort());
        try {
          return await compareAssertionRecordings(
            dirname(args.project ?? args.reference), args, controller.signal, createVerificationBackend,
            createIndependentVerificationBackend,
          );
        } finally {
          cancel.dispose();
        }
      });
      if (!result.differences.length) {
        void vscode.window.showInformationMessage(result.complete
          ? result.matched + " matching assertion attempts."
          : "No verified assertion differences in the available records.");
        return;
      }
      const categories = {
        changed: "Changed", referenceOnly: "Reference only", candidateOnly: "Candidate only",
        ambiguous: "Ambiguous", unverified: "Unverified",
      };
      const choice = await vscode.window.showQuickPick(result.differences.map(difference => ({
        label: categories[difference.kind] + " · " + difference.path,
        description: difference.startFs + " fs" +
          (difference.startDeltaFs === undefined ? "" : " · start delta " + difference.startDeltaFs + " fs"),
        detail: (["reference", "candidate"] as const).map(side => side + " " +
          (difference[side].map(attempt => attempt.nativeStatus ?? attempt.result ?? "unknown").join(", ") || "—")).join(" · "),
        difference,
      })), { title: "FSDB assertion differences", matchOnDescription: true, matchOnDetail: true });
      if (!choice) return;
      const attempts = (["reference", "candidate"] as const).flatMap(side => choice.difference[side].map(attempt => ({
        label: (side === "reference" ? "Reference" : "Candidate") + " · " + (attempt.nativeStatus ?? attempt.result ?? "unknown"),
        description: (attempt.endFs ?? attempt.startFs) + " fs · record " + attempt.record,
        detail: attempt.path,
        filename: result[side].filename,
        coverage: result[side].coverage,
        attempt,
        analyze: false,
      })));
      const analyze = vscode.workspace.isTrusted ? attempts.filter(item => item.attempt.nativeTime?.end !== undefined)
        .map(item => ({ ...item, label: "Analyze " + item.label, analyze: true })) : [];
      const selected = await vscode.window.showQuickPick([...attempts, ...analyze], {
        title: choice.difference.path, matchOnDescription: true, matchOnDetail: true,
      });
      if (!selected) return;
      const { coverage } = selected;
      const identity = coverage && "recordingIdentity" in coverage ? coverage.recordingIdentity : undefined;
      await assertFsdbRecordingIdentity(selected.filename, identity);
      if (selected.analyze) return openRecordedAssertionAnalyzer(vscode.Uri.file(selected.filename),
        { ...selected.attempt, kind: "assertion" }, getCurrent());
      const viewer = await openWaveform(selected.filename);
      if (!viewer) return;
      await assertFsdbRecordingIdentity(selected.filename, identity);
      const physical = BigInt(selected.attempt.endFs ?? selected.attempt.startFs);
      const scale = femtosecondsPerTick(viewer.meta.scale);
      const tick = physical / scale;
      if (physical % scale || tick < BigInt(viewer.meta.start) || tick > BigInt(viewer.meta.end))
        throw Error("The assertion time is outside the available waveform ticks.");
      await editWaveView(viewer, { action: "cursor", tick: String(tick), reveal: true }, controller.signal);
    },
    verificationTimeline: async (recordingUri?: vscode.Uri, mode?: true | "assertions" | "uvm-history" | "uvm-factory" | "uvm-sequences" | "native-table") => {
      let viewer = getCurrent();
      if (!viewer) throw Error("Open the matching waveform first.");
      const windowed = mode === true;
      const assertions = mode === "assertions";
      const uvm = mode === "uvm-history";
      const factory = mode === "uvm-factory";
      const sequences = mode === "uvm-sequences";
      const nativeTable = mode === "native-table";
      let verifiedFactoryPasses: { pass: number; path: string }[] | undefined;
      let readAllFactoryPasses = false;
      let file = recordingUri ?? (
        await vscode.window.showOpenDialog({
            title: factory ? "Open a UVM factory recording or log" :
              uvm || sequences ? "Open an FSDB UVM recording" :
            windowed ? "Open an FSDB transaction recording" : "Open the verification timeline recording",
          filters: factory ? { "UVM factory records": ["fsdb", "vf", "log", "txt", "jsonl"] } :
            windowed || uvm || sequences || nativeTable ? { "FSDB": ["fsdb", "vf"] } : { "Verification records": ["fsdb", "vf", "jsonl", "log", "txt"] },
        })
      )?.[0];
      if (!file) return;
      if (factory && isFsdb(file.fsPath)) {
        const archive = await readUvmFactoryCreations(
          resolve(dirname(file.fsPath), "creations.uvm-factory.json"), AbortSignal.timeout(30000),
        ).catch(() => undefined);
        const bindings: [number, { path: string; sha256: string }][] = [];
        if (archive?.waveform) bindings.push([1, archive.waveform]);
        for (const binding of archive?.waveforms ?? []) bindings.push(binding);
        const verified = (await Promise.all(bindings.map(async ([pass, binding]) => {
          const hash = await waveformHash(binding.path).catch(() => undefined);
          return hash === binding.sha256 ? { pass, path: binding.path } : undefined;
        }))).filter((item): item is { pass: number; path: string } => item !== undefined);
        verifiedFactoryPasses = verified;
        if (verified.length > 1) {
          const selectedPass = await vscode.window.showQuickPick([
            ...verified.map(item => ({
              label: "Pass " + item.pass + " · " + basename(item.path),
              description: item.path,
              item,
            })),
            { label: "All verified passes", description: verified.length + " FSDB recordings", all: true as const },
          ], { title: "Select UVM factory execution pass", matchOnDescription: true });
          if (!selectedPass) return;
          if ("all" in selectedPass) {
            readAllFactoryPasses = true;
            file = vscode.Uri.file(verified[0].path);
          } else {
            file = vscode.Uri.file(selectedPass.item.path);
          }
          if (resolve(file.fsPath) !== resolve(viewer.uri.fsPath)) {
            const next = await openWaveform(file.fsPath);
            if (!next) return;
            viewer = next;
          }
        }
      }
      const assertionSnapshot = assertions && isFsdb(file.fsPath) ? await inspectFsdbRecording(file.fsPath) : undefined;
      const sequenceVersion = sequences ? transactionRecording(file.fsPath) : undefined;
      if (nativeTable && !isFsdb(file.fsPath)) throw Error("Select an FSDB transaction recording.");
      let transactionQuery: TransactionScope | undefined;
      let uvmStreams: string[] | undefined;
      if (sequences) {
        if (!isFsdb(file.fsPath)) throw Error("Select an FSDB UVM recording.");
        const view: WaveState = await viewer.ui("snapshot");
        const start = parseWaveTick(view.start);
        const end = parseWaveTick(view.end);
        const temporal = viewer.meta.axis !== "frequency" && viewer.meta.axis !== "sweep";
        const choices = [{ label: "Entire recording", scope: {} as TransactionScope }];
        if (temporal && start !== undefined && end !== undefined && start < end)
          choices.push({ label: "Waveform window", scope: { start: String(start), end: String(end) } });
        const selected = await vscode.window.showQuickPick(choices, { title: "Read recorded UVM sequences" });
        if (!selected || viewer.disposed) return;
        transactionQuery = selected.scope;
      }
      if (uvm || factory) {
        if (!isFsdb(file.fsPath)) {
          if (!factory) throw Error("Select an FSDB UVM recording.");
        } else {
          const catalogFiles = factory && readAllFactoryPasses && verifiedFactoryPasses?.length
            ? verifiedFactoryPasses : [{ pass: undefined, path: file.fsPath }];
          const streamPasses = new Map<string, Set<number>>();
          const catalogs = await Promise.all(catalogFiles.map(async ({ pass, path: input }) => {
            const catalog = await readVerificationEvents(input, {
              backend: createVerificationBackend, transactionQuery: { streamsOnly: true },
            }, AbortSignal.timeout(30000));
            const streams = "transactionStreams" in catalog ? catalog.transactionStreams ?? [] : [];
            if (pass !== undefined) {
              for (const stream of streams) {
                const passes = streamPasses.get(stream) ?? new Set<number>();
                passes.add(pass);
                streamPasses.set(stream, passes);
              }
            }
            return streams;
          }));
          if (viewer.disposed) return;
          const streams = [...new Set(catalogs.flat())];
          uvmStreams = streams;
          const items = streams.flatMap(stream => {
            const history = uvmHistoryStream(stream);
            return history && (!factory || history.kind === "factory") ? [{
              label: history.kind + " · " + history.subject +
                (streamPasses.has(stream) ? " · passes " + [...streamPasses.get(stream)!].join(",") : ""),
              description: stream,
              stream,
            }] : [];
          });
          if (!items.length) {
            void vscode.window.showInformationMessage("No recorded UVM history streams in this FSDB.");
            return;
          }
          const selected = await vscode.window.showQuickPick(items, {
            title: factory ? "Recorded UVM factory streams" : "Recorded UVM history streams",
          });
          if (!selected || viewer.disposed) return;
          transactionQuery = { stream: selected.stream };
        }
      }
      if (windowed) {
        if (!isFsdb(file.fsPath)) throw Error("Select an FSDB transaction recording.");
        if (viewer.meta.axis === "frequency" || viewer.meta.axis === "sweep")
          throw Error("Open a time-domain waveform first.");
        const view: WaveState = await viewer.ui("snapshot");
        const start = parseWaveTick(view.start);
        const end = parseWaveTick(view.end);
        if (start === undefined || end === undefined || start >= end)
          throw Error("Choose a nonempty waveform window with exact integer ticks.");
        const catalog = await readVerificationEvents(file.fsPath, {
          backend: createVerificationBackend,
          transactionQuery: { streamsOnly: true },
        }, AbortSignal.timeout(30000));
        if (viewer.disposed) return;
        const streams = "transactionStreams" in catalog ? catalog.transactionStreams ?? [] : [];
        if (!streams.length) {
          void vscode.window.showInformationMessage("No transaction streams in the selected FSDB.");
          return;
        }
        const selected = await vscode.window.showQuickPick([
          { label: "All transaction streams", stream: undefined },
          ...streams.map((stream) => ({ label: stream, stream })),
        ], { title: "Transactions in waveform ticks " + view.start + " – " + view.end });
        if (!selected || viewer.disposed) return;
        transactionQuery = { stream: selected.stream, start: String(view.start), end: String(view.end) };
      }
      const eventRecordings = new WeakMap<VerificationEvent, Awaited<ReturnType<typeof readVerificationEvents>>>();
      const passRecordings = new Map<number, Awaited<ReturnType<typeof readVerificationEvents>>>();
      const factoryFiles = readAllFactoryPasses && verifiedFactoryPasses?.length
        ? verifiedFactoryPasses : [{ pass: undefined, path: file.fsPath }];
      const controller = new AbortController();
      const recording = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Reading verification events",
          cancellable: true,
        },
        async (_, token) => {
          const dispose = token.onCancellationRequested(() =>
            controller.abort(),
          );
          try {
            const recordings = await Promise.all(factoryFiles.map(async ({ path: input }) => readVerificationEvents(
              input,
              { scale: viewer.meta.scale, backend: createVerificationBackend, transactionQuery,
                ...(nativeTable && { kind: "transaction" as const }),
                ...(assertions && { kind: "assertion" as const, recordingIdentity: assertionSnapshot?.identity }) },
              controller.signal,
            )));
            if (recordings.length === 1) return recordings[0];
            const events = recordings.flatMap((source, index) => source.events.map(event => {
              const pass = factoryFiles[index].pass;
              if (pass !== undefined) passRecordings.set(pass, source);
              const copy = pass === undefined ? event : {
                ...event,
                attributes: { ...(event.attributes ?? {}), "Execution Pass": pass },
              };
              eventRecordings.set(copy, source);
              return copy;
            }));
            return { ...recordings[0], events,
              truncated: recordings.some(source => source.truncated),
              invalid: recordings.reduce((total, source) => total + source.invalid, 0),
            };
          } finally {
            dispose.dispose();
          }
        },
      );
      const { events, truncated, invalid, coverage } = recording;
      const recordingForEvent = (candidate: VerificationEvent) => {
        const mapped = eventRecordings.get(candidate);
        if (mapped) return mapped;
        const pass = candidate.attributes?.["Execution Pass"];
        return typeof pass === "number" ? passRecordings.get(pass) ?? recording : recording;
      };
      if (viewer.disposed) return;
      if (nativeTable) {
        openNativeTimeline(viewer, recording);
        return;
      }
      if (!events.length) {
        void vscode.window.showInformationMessage(
          coverage && !coverage.complete
            ? "No matching verification events. The recording has incomplete coverage."
            : "No verification events in the selected file.",
        );
        return;
      }
      const coverageNotes = [
        truncated && "truncated", invalid && invalid + " invalid records",
        coverage && !coverage.complete && "partial recording coverage",
      ].filter(Boolean).join(" · ");
      const factoryEvents = factory
        ? events.filter(event => event.uvmFactory || event.uvmFactorySnapshot)
        : events;
      if (factory && !factoryEvents.length) {
        void vscode.window.showInformationMessage("No UVM factory records in the selected log or FSDB.");
        return;
      }
      if (sequences) {
        const sequenceEvents = events.filter(event => event.uvmSequence && event.nativeTransaction && event.nativeTime);
        if (!sequenceEvents.length) {
          void vscode.window.showInformationMessage(coverageNotes
            ? "No UVM sequence records in the loaded portion of the recording."
            : "No UVM sequence records in the selected recording range.");
          return;
        }
        const { matches: sequenceThreads, notes: threadNotes } =
          await matchRecordedUvmSequenceThreads(recording, controller.signal);
        if (viewer.disposed) return;
        const addToWaveform = sequenceVersion !== undefined && coverage?.finalized &&
          viewer.meta.axis !== "frequency" && viewer.meta.axis !== "sweep"
          ? (selected: VerificationEvent[]) => addUvmSequenceTracks(viewer, recording.filename, sequenceVersion, selected,
            "recordingIdentity" in coverage ? coverage.recordingIdentity : undefined)
          : undefined;
        const event = await pickUvmHistoryEvent(viewer, sequenceEvents, "Recorded UVM sequences",
          [coverageNotes, ...threadNotes].filter(Boolean).join(" · "), false, recording.filename, undefined, {
            relations: "relations" in recording ? recording.relations ?? [] : [],
            threads: sequenceThreads, addToWaveform,
          });
        if (event && !viewer.disposed)
          await browseNativeTransaction(viewer, recording, event, undefined, transactionQuery, sequenceThreads, addToWaveform);
        return;
      }
      let event: VerificationEvent | undefined;
      if (assertions) {
        const assertionEvents = events.filter(candidate => candidate.kind === "assertion");
        const results = [...new Set(assertionEvents.map(candidate => candidate.result).filter(value => value !== undefined))];
        const nativeStatuses = [...new Set(assertionEvents.map(candidate => candidate.nativeStatus).filter(value => value !== undefined))];
        type AssertionFilter = {
          label: string;
          result?: VerificationEvent["result"];
          nativeStatus?: string;
        };
        const filters: AssertionFilter[] = [
          { label: "All assertion attempts" },
          ...results.map(result => ({ label: "Result · " + result, result })),
          ...nativeStatuses.map(nativeStatus => ({ label: "Native status · " + nativeStatus, nativeStatus })),
          ...assertionEvents
            .filter(candidate => candidate.result !== undefined && candidate.nativeStatus !== undefined)
            .map(candidate => ({
              label: "Result · " + candidate.result + " · Native · " + candidate.nativeStatus,
              result: candidate.result,
              nativeStatus: candidate.nativeStatus,
            }))
            .filter((entry, index, all) => all.findIndex(other =>
              other.result === entry.result && other.nativeStatus === entry.nativeStatus) === index),
        ];
        const filter = await vscode.window.showQuickPick(filters, {
          title: "Filter assertion attempts",
          matchOnDescription: true,
        });
        if (!filter || viewer.disposed) return;
        const filteredEvents = assertionEvents.filter(candidate =>
          (filter.result === undefined || candidate.result === filter.result) &&
          (filter.nativeStatus === undefined || candidate.nativeStatus === filter.nativeStatus));
        const summaries = summarizeAssertionAttempts(filteredEvents);
        if (!summaries.length) {
          void vscode.window.showInformationMessage("No assertion attempts in the selected recording.");
          return;
        }
        const selected = await vscode.window.showQuickPick(summaries.map(summary => ({
          label: summary.path,
          description: summary.attempts + " attempts · " +
            Object.entries(summary.results).map(([result, count]) => count + " " + result).join(", "),
          detail: [summary.firstTimeFs && "First " + summary.firstTimeFs + " fs",
            summary.lastTimeFs && "Last " + summary.lastTimeFs + " fs",
            Object.keys(summary.nativeStatuses).length &&
              "Native " + Object.entries(summary.nativeStatuses).map(([status, count]) => count + " " + status).join(", "),
            "Records " + summary.records.join(", ")].filter(Boolean).join(" · "),
          summary,
        })), { title: "Assertion attempts", matchOnDescription: true, matchOnDetail: true });
        if (!selected || viewer.disposed) return;
        let stageEvidence: Awaited<ReturnType<typeof assertionStagesForAttempts>> | undefined;
        const choices = filteredEvents.filter(candidate => candidate.path === selected.summary.path);
        for (;;) {
          const items: (vscode.QuickPickItem & { event?: VerificationEvent })[] = choices.map(candidate => {
            const stages = stageEvidence?.evidence.get(candidate.record);
            return {
              label: (candidate.result ?? candidate.nativeStatus ?? "unknown") + " · " +
                (candidate.endTick ?? candidate.tick ?? "Untimed"),
              description: candidate.attempt && "Attempt " + candidate.attempt,
              detail: [
                "Record " + candidate.record,
                candidate.offendingExpressions?.join(" | "),
                candidate.subsequences?.length && "Subsequences " + candidate.subsequences.join(", "),
                candidate.localVariables &&
                  "Locals " + Object.entries(candidate.localVariables)
                    .map(([name, value]) => name + "=" + String(value))
                    .join(", "),
                stages && (stages.status === "associated" ? stages.stages.length + " recorded stages" :
                  "Stage evidence · " + stages.status),
              ].filter(Boolean).join(" · "),
              event: candidate,
            };
          });
          if (isFsdb(file.fsPath)) items.unshift({
            label: stageEvidence ? "Change simulator stage log…" : "Load simulator stage log…",
            description: stageEvidence?.filename, detail: "", event: undefined,
          });
          const choice = await vscode.window.showQuickPick(items, {
            title: selected.summary.path + " · Assertion attempts", matchOnDetail: true,
          });
          if (!choice || viewer.disposed) return;
          if (choice.event) {
            event = choice.event;
            break;
          }
          const [stageLog] = await vscode.window.showOpenDialog({
            title: "Select the simulator log for this FSDB",
            defaultUri: vscode.Uri.file(dirname(file.fsPath)),
            filters: { "Simulator logs": ["log", "txt", "jsonl"] },
          }) ?? [];
          if (stageLog) stageEvidence = await assertionStagesForAttempts(stageLog.fsPath,
            assertionEvents.filter(candidate => candidate.path === selected.summary.path),
            !truncated && !invalid && coverage?.complete === true, controller.signal);
        }
        const stages = stageEvidence?.evidence.get(event.record)?.stages;
        const canAnalyze = vscode.workspace.isTrusted && isFsdb(file.fsPath) && event.nativeTime?.end !== undefined;
        const expressionIdentity = assertionSnapshot && !assertionSnapshot.segmented && !isVirtualFsdb(file.fsPath) &&
          viewer.meta.axis !== "frequency" && viewer.meta.axis !== "sweep" ? assertionSnapshot.identity : undefined;
        if (canAnalyze || expressionIdentity || stages?.length) {
          const selectedStage = await vscode.window.showQuickPick([
            { label: "Attempt end", description: "", stage: undefined, action: "end" },
            ...(canAnalyze ? [{ label: "Open Verdi Assertion Analyzer…", description: "", stage: undefined, action: "analyzer" }] : []),
            ...(isFsdb(file.fsPath) ? [{ label: "Open collected Analyzer report…", description: "", stage: undefined, action: "report" }] : []),
            ...(expressionIdentity ? [{ label: "Browse recorded expressions…", description: "", stage: undefined, action: "expressions" }] : []),
            ...(stages ?? []).map(stage => ({
              label: stage.sequence + " · " + stage.stage,
              description: stage.tickFs + " fs · log line " + stage.record,
              detail: Object.entries(stage.localVariables ?? {}).map(([name, value]) => name + "=" + value).join(" · "),
              stage,
              action: "stage",
            })),
          ], { title: "Inspect assertion attempt", matchOnDescription: true, matchOnDetail: true });
          if (!selectedStage || viewer.disposed) return;
          await assertFsdbRecordingIdentity(recording.filename,
            assertionSnapshot?.identity ?? (coverage && "recordingIdentity" in coverage ? coverage.recordingIdentity : undefined));
          if (selectedStage.action === "analyzer")
            return openRecordedAssertionAnalyzer(file, event, viewer, assertionSnapshot?.identity);
          if (selectedStage.action === "report") {
            const [report] = await vscode.window.showOpenDialog({
              title: "Select the collected Verdi Analyzer report",
              defaultUri: vscode.Uri.file(dirname(recording.filename)),
              filters: { "Analyzer report": ["json"] }, canSelectMany: false,
            }) ?? [];
            if (!report || viewer.disposed) return;
            const native = await readVerdiAssertionReport(report.fsPath, controller.signal);
            if (resolve(native.analysis.waveform) !== resolve(recording.filename) ||
                native.analysis.path !== event.path || event.nativeTime?.end === undefined)
              throw Error("The collected Analyzer report does not identify this assertion attempt.");
            const physical = (tick: string) => BigInt(tick) * BigInt(native.analysis.scaleFs);
            if (physical(native.analysis.start) !== BigInt(event.nativeTime.start) * BigInt(event.nativeTime.scaleFs) ||
                physical(native.analysis.end) !== BigInt(event.nativeTime.end) * BigInt(event.nativeTime.scaleFs))
              throw Error("The collected Analyzer report does not identify this assertion interval.");
            const operation = await vscode.window.showQuickPick(native.operations.map(item => ({
              label: item.expression + " = " + item.value,
              description: [item.section, "line " + item.line,
                item.tick === undefined ? undefined : physical(item.tick) + " fs"].filter(Boolean).join(" · "),
              detail: [item.local && "local " + item.local, item.declaration && item.declaration,
                item.reference && "reference " + item.reference,
                item.bitIndex === undefined ? undefined : "bit " + item.bitIndex].filter(Boolean).join(" · "),
              item,
            })), { title: "Verdi Analyzer operations", matchOnDescription: true, matchOnDetail: true });
            if (!operation || viewer.disposed) return;
            const tickFs = operation.item.tick === undefined ?
              BigInt(event.nativeTime.end) * BigInt(event.nativeTime.scaleFs) : physical(operation.item.tick);
            const scale = femtosecondsPerTick(viewer.meta.scale);
            const tick = tickFs / scale;
            if (viewer.meta.axis !== "frequency" && viewer.meta.axis !== "sweep" && tickFs % scale === 0n &&
                tick >= BigInt(viewer.meta.start) && tick <= BigInt(viewer.meta.end)) {
              viewer.panel.reveal(viewer.panel.viewColumn, true);
              await editWaveView(viewer, { action: "cursor", tick: String(tick), reveal: true }, controller.signal);
            }
            const document = await vscode.workspace.openTextDocument(vscode.Uri.file(native.analysis.annotations));
            const position = new vscode.Position(operation.item.line - 1, 0);
            await vscode.window.showTextDocument(document, {
              viewColumn: vscode.ViewColumn.Beside, selection: new vscode.Range(position, position),
            });
            return;
          }
          if (selectedStage.action === "expressions" && expressionIdentity)
            return browseAssertionExpressions(recording.filename, expressionIdentity, event, viewer);
          if (selectedStage.stage && stageEvidence) {
            const stage = selectedStage.stage;
            const physical = BigInt(stage.tickFs);
            const scale = femtosecondsPerTick(viewer.meta.scale);
            const tick = physical / scale;
            if (viewer.meta.axis !== "frequency" && viewer.meta.axis !== "sweep" &&
                physical % scale === 0n && tick >= BigInt(viewer.meta.start) && tick <= BigInt(viewer.meta.end)) {
              viewer.panel.reveal(viewer.panel.viewColumn, true);
              await editWaveView(viewer, { action: "cursor", tick: String(tick), reveal: true }, controller.signal);
            }
            const document = await vscode.workspace.openTextDocument(stageEvidence.filename);
            const position = new vscode.Position(stage.record - 1, 0);
            await vscode.window.showTextDocument(document, {
              viewColumn: vscode.ViewColumn.Beside, selection: new vscode.Range(position, position),
            });
            return;
          }
        }
      } else event = uvm || factory ? await pickUvmHistoryEvent(viewer, factory ? factoryEvents : events,
        factory ? "Recorded UVM factory history" : "Recorded UVM history", coverageNotes,
        !truncated && !invalid, recording.filename, uvmStreams)
        : (await vscode.window.showQuickPick(
        events.map((event) => ({
          label:
            ((event.nativeTransaction ? event.tick : event.endTick ?? event.tick) ?? "Untimed") +
            " · " +
            [
              event.result ?? event.severity ?? event.kind,
              event.path,
              event.attempt,
            ]
              .filter(Boolean)
              .join(" · "),
          description: event.message,
          detail: [
            event.sequence,
            Object.entries(event.attributes ?? {})
              .map(([key, value]) => key + "=" + value)
              .join(", "),
            event.nativeTime && event.nativeTime.start + " → " +
              (event.nativeTime.end ?? "Open") + " × " + event.nativeTime.scaleFs + " fs",
            event.kind === "assertion" && event.subsequences?.length &&
              "Subsequences " + event.subsequences.join(", "),
            event.kind === "assertion" && event.localVariables &&
              "Locals " + Object.entries(event.localVariables)
                .map(([name, value]) => name + "=" + String(value))
                .join(", "),
            "Record " + event.record,
          ]
            .filter(Boolean)
            .join(" · "),
          event,
        })),
        {
          title: "Verification timeline",
          matchOnDescription: true,
          matchOnDetail: true,
          placeHolder: events.length + " events" + (coverageNotes ? " · " + coverageNotes : ""),
        },
      ))?.event;
      if (!event || viewer.disposed) return;
      const selectedRecording = recordingForEvent(event);
      const selectedCoverage = selectedRecording.coverage;
      await assertFsdbRecordingIdentity(selectedRecording.filename,
        assertionSnapshot?.identity ?? (selectedCoverage && "recordingIdentity" in selectedCoverage
          ? selectedCoverage.recordingIdentity : undefined));
      const registryAction = event.attributes?.Action;
      if (factory && (registryAction === "REGISTERED" || registryAction === "REGISTERED OVERRIDE")) {
        const originalType = event.attributes?.["Original Type"];
        const overrideType = event.attributes?.["Override Type"];
        const candidates = events.filter(candidate => {
          const factoryEvent = candidate.uvmFactory;
          if (!factoryEvent || factoryEvent.action !== "create") return false;
          if (registryAction === "REGISTERED") return factoryEvent.overrideType === originalType;
          if (factoryEvent.originalType !== originalType || factoryEvent.overrideType !== overrideType) return false;
          const set = {
            ...candidate,
            path: candidate.path,
            record: event.record,
            uvmFactory: {
              action: "set" as const, originalType: String(originalType),
              overrideType: String(overrideType), instance: String(event.attributes?.Instance ?? ""),
            },
          };
          return recordedUvmFactoryRelation(set, candidate)?.scope !== "unsupported";
        });
        const classChoices = [
          { label: "Show Original Type declaration", description: String(originalType), className: String(originalType) },
          ...(registryAction === "REGISTERED OVERRIDE" && overrideType ?
            [{ label: "Show Override Type declaration", description: String(overrideType), className: String(overrideType) }] : []),
        ];
        const selected = await vscode.window.showQuickPick([
          ...classChoices,
          { label: "Override Instance Creation", description: candidates.length + " matching recorded creations", creation: true },
        ], { title: "Factory type actions", matchOnDescription: true });
        if (!selected || viewer.disposed) return;
        if ("className" in selected) {
          await openRecordedClass(viewer, selectedRecording.filename, event, { className: selected.className }, uvmStreams);
          return;
        }
        if (!candidates.length) {
          void vscode.window.showInformationMessage("No recorded factory creations match this registry entry.");
          return;
        }
        const selectedCreation = await vscode.window.showQuickPick(candidates.map(candidate => ({
          label: (candidate.tick ?? "Untimed") + " · " + candidate.uvmFactory!.overrideType,
          description: candidate.uvmFactory!.instance || "<global>",
          detail: ["Original " + candidate.uvmFactory!.originalType,
            candidate.nativeTime && candidate.nativeTime.start + " → " + (candidate.nativeTime.end ?? "Open"),
            "Record " + candidate.record].filter(Boolean).join(" · "),
          candidate,
        })), { title: "Override Instance Creation", matchOnDescription: true, matchOnDetail: true });
        if (!selectedCreation || viewer.disposed) return;
        if (selectedCreation.candidate.nativeTransaction)
          await browseNativeTransaction(viewer, recordingForEvent(selectedCreation.candidate),
            selectedCreation.candidate, uvmStreams, transactionQuery);
        return;
      }
      if (event.nativeTransaction) {
        await browseNativeTransaction(viewer, selectedRecording, event, uvmStreams, transactionQuery);
        return;
      }
      if (event.uvmFactorySnapshot) {
        const snapshot = event.uvmFactorySnapshot;
        const instanceOverrides = snapshot.overrides.filter(override => override.instance !== undefined);
        const typeOverrides = snapshot.overrides.filter(override => override.instance === undefined);
        const lines = [
          "UVM Factory Configuration",
          "",
          "Registered Types (" + (snapshot.registeredTypeCount ?? snapshot.namedTypes.length) + ")",
          ...snapshot.namedTypes.map(type => "  " + type),
          "",
          "Instance Overrides (" + instanceOverrides.length + ")",
          ...instanceOverrides.map(override => "  " + override.originalType + "  " + override.instance + "  " + override.overrideType),
          "",
          "Type Overrides (" + typeOverrides.length + ")",
          ...typeOverrides.map(override => "  " + override.originalType + "  " + override.overrideType),
          "",
        ];
        const document = await vscode.workspace.openTextDocument({
          language: "text",
          content: lines.join("\n"),
        });
        await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside });
        return;
      }
      const tick = event.endTick ?? event.tick;
      const inWaveform =
        tick !== undefined &&
        BigInt(tick) >= BigInt(viewer.meta.start) &&
        BigInt(tick) <= BigInt(viewer.meta.end) &&
        Number.isSafeInteger(Number(tick));
      if (inWaveform) {
        viewer.panel.reveal(viewer.panel.viewColumn, true);
        await editWaveView(
          viewer,
          { action: "cursor", tick, reveal: true },
          controller.signal,
        );
        for (const signal of event.signals ?? [])
          await editWaveView(
            viewer,
            { action: "add", signals: [signal] },
            controller.signal,
          ).catch(report);
      }
      if (event.source) {
        const document = await vscode.workspace.openTextDocument(
          verificationSource(viewer, file.fsPath, event.source.file),
        );
        const position = new vscode.Position(event.source.line - 1, (event.source.column ?? 1) - 1);
        await vscode.window.showTextDocument(document, {
          selection: new vscode.Range(position, position),
        });
      } else if (event.kind === "assertion" && viewer.kdb) {
        try {
          await openKdbSource(viewer, event.path, "declaration");
        } catch {
          // A native FSDB may omit a source location and the attached KDB may not index assertions.
        }
      }
      if (event.result === "fail" && inWaveform && event.signals?.length) {
        const signal = await vscode.window.showQuickPick(event.signals, {
          title: "Trace a failed assertion signal",
        });
        if (
          signal &&
          !viewer.disposed &&
          (viewer.kdb || (await viewer.attachKdb()))
        )
          await showSignalTrace(viewer, signal, "context", tick);
      }
    },
    findDigitalEvent: async () => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const { cursorA, selected } = (await viewer.ui("clipContext")) as {
        cursorA: number;
        selected: Signal[];
      };
      const inputs = selected.filter(
        (signal) => signal.supported && !signal.real,
      );
      const candidates = inputs.map((signal) => ({
        label: [signal.scope, label({ ...signal, displayName: undefined })]
          .filter(Boolean)
          .join("."),
        signal,
      }));
      const picked =
        candidates.length <= 1
          ? candidates
          : await vscode.window.showQuickPick(candidates, {
              title: "Find a digital event",
              placeHolder: "Select up to 16 signals",
              canPickMany: true,
            });
      if (!picked?.length) return;
      if (picked.length > 16) throw Error("Select up to 16 signals.");
      const conditions = [];
      for (const item of picked) {
        const width = item.signal.width;
        const entry = await vscode.window.showInputBox({
          title: item.label,
          prompt:
            "A " + width + "-bit value or transition using 0, 1, X, Z and ?",
          placeHolder: "Value or FROM -> TO",
          validateInput(input) {
            const values = input.trim().split(/\s*->\s*/);
            return values.length <= 2 &&
              values.every(
                (value) => value.length === width && /^[01xz?]+$/i.test(value),
              )
              ? undefined
              : "Enter a value or transition that matches the signal width.";
          },
        });
        if (entry === undefined) return;
        const values = entry.trim().split(/\s*->\s*/);
        conditions.push({
          signal: item.label,
          value: values.at(-1),
          from: values.length === 2 ? values[0] : undefined,
        });
      }
      const direction = await vscode.window.showQuickPick(
        ["Next", "Previous"],
        { title: "Search from cursor A" },
      );
      if (!direction) return;
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Searching waveform",
          cancellable: true,
        },
        async (_, token) => {
          const controller = new AbortController();
          const cancellation = token.onCancellationRequested(() =>
            controller.abort(),
          );
          try {
            const event = await findWaveEvent(
              viewer,
              {
                conditions,
                direction: direction.toLowerCase(),
                tick: String(cursorA),
              },
              controller.signal,
            );
            if (event && !viewer.disposed) {
              const time = Number(event.tick);
              if (!Number.isSafeInteger(time))
                throw Error(
                  "The event tick exceeds the viewer's exact cursor range: " +
                    event.tick,
                );
              await viewer.ui("cursor", { time, reveal: true });
            } else if (!controller.signal.aborted)
              void vscode.window.showInformationMessage(
                "No matching waveform event.",
              );
          } catch (error) {
            if (!controller.signal.aborted) throw error;
          } finally {
            cancellation.dispose();
          }
        },
      );
    },
    showOrderedEvents: async () => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const { cursorA, selected } = (await viewer.ui("clipContext")) as {
        cursorA: number;
        selected: Signal[];
      };
      const signals = selected
        .filter((signal) => signal.supported)
        .map((signal) => ({
          label: [signal.scope, label({ ...signal, displayName: undefined })]
            .filter(Boolean)
            .join("."),
          real: signal.real,
        }));
      const selectedSignal =
        signals.length === 1
          ? signals[0]
          : await vscode.window.showQuickPick(signals, {
              title: "Select a signal at cursor A",
            });
      if (!selectedSignal) return;
      const signal = selectedSignal.label;
      const events = await orderedWaveEvents(
        viewer,
        signal,
        String(cursorA),
        AbortSignal.timeout(30000),
      );
      const rows = events.changes.map((change) => ({
        label:
          (change.order === undefined ? "Sample" : "Change " + change.order) +
          " · " +
          (change.value ?? "unavailable"),
        order: change.order,
      }));
      const choice = await vscode.window.showQuickPick(
        [
          {
            label: "End-of-tick value · " + (events.stable ?? "unavailable"),
            order: undefined,
          },
          ...(events.ordered ? rows : []),
        ],
        {
          title: signal + " @ " + events.tick + " ticks",
          placeHolder: events.truncated
            ? "Same-tick history exceeds the query limit."
            : events.ordered
              ? selectedSignal.real ? undefined : "Select a change to trace its observed order."
              : "Only the final sample is available for this reader.",
        },
      );
      if (
        choice &&
        !selectedSignal.real &&
        !viewer.disposed &&
        (viewer.kdb || (await viewer.attachKdb()))
      )
        await showSignalTrace(
          viewer,
          signal,
          "context",
          events.tick,
          undefined,
          choice.order,
        );
    },
    addSimulationBreakpoint: async () => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      await addWaveBreakpoint(vscode, viewer);
    },
    manageSimulationBreakpoints: async () => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      await manageWaveBreakpoints(vscode, viewer);
    },
    runProjectBreakpoints: async () => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      await launchWaveBreakpoints(vscode, viewer, saveActiveProject);
    },
    setCursor: async () => {
      const value = await vscode.window.showInputBox({
        title: "nWave Set Cursor",
        prompt: localize("时间（当前窗口单位）"),
      });
      if (value) await executeTcl(getCurrent(), `wvSetCursor ${quote(value)}`);
    },
    setMarker: async () => {
      const value = await vscode.window.showInputBox({
        title: "nWave Set Marker",
        prompt: localize("时间（当前窗口单位）"),
      });
      if (value) await executeTcl(getCurrent(), `wvSetMarker ${quote(value)}`);
    },
    cacheStats: showCache,
    saveSignals: async () => {
      if (!getCurrent()) throw new Error("Open a waveform first");
      const uri = await vscode.window.showSaveDialog({
        filters: { "Replayable nWave Tcl": ["tcl"] },
      });
      if (uri)
        await executeTcl(getCurrent(), `wvSaveSignal ${quote(uri.fsPath)}`);
    },
    restoreSignals: async () => {
      const uri = (
        await vscode.window.showOpenDialog({
          filters: { "nWave Tcl": ["tcl", "rc"] },
          canSelectMany: false,
        })
      )?.[0];
      if (uri)
        await executeTcl(getCurrent(), `wvRestoreSignal ${quote(uri.fsPath)}`);
    },
  }))
    context.subscriptions.push(
      vscode.commands.registerCommand(
        "waveWorkbench." + id,
        async (...args) => {
          try {
            return await (handler as (...args: any[]) => unknown)(...args);
          } catch (e) {
            report(e);
          }
        },
      ),
    );
  if (vscode.window.createStatusBarItem) {
    const item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      80,
    );
    item.text = "$(pulse) 波形";
    item.tooltip = "Wave Workbench：一键打开默认或上次波形（Ctrl+Alt+W）";
    item.command = "waveWorkbench.open";
    item.show();
    context.subscriptions.push(item);
  }
  context.subscriptions.push(
    vscode.commands.registerCommand("waveWorkbench.attachKdb", async () => {
      try {
        if (getCurrent()) await getCurrent().attachKdb();
        else
          vscode.window.showInformationMessage(
            "Open a waveform before attaching its KDB.",
          );
      } catch (e) {
        report(e);
      }
    }),
  );
  return { syncProtocolBindings, restoreVirtualStreams, closeVirtualStreamTabs, selectUvmSequenceTrack };
}
