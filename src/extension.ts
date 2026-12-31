// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { configureLanguage } from "./shared/localization";
import * as vscode from "vscode";
import type { Viewer, WaveDocument } from "./viewer";
import type { UnknownFanin, UnknownTraceSummary } from "./wave-analysis-tools";
import type { XCausePage } from "./wave-x-causes";
import { dirname } from "node:path";
import type { applyClockSdc } from "./wave-clock-sdc";
import type { VideAnalysisApi } from "./rtl-trace";
import type { ReportError } from "./wave-extension-types";
import { createLiveDebugSession } from "./live-debug-session";
import { createWaveCachePanel } from "./wave-cache";
import { registerWaveDock } from "./wave-dock";
import { registerWaveTclConsole } from "./wave-tcl-console";
import { createWaveAnalysis, type TraceHost } from "./wave-analysis";
import { createWaveClipExport } from "./wave-clip-export";
import { registerWaveCommands } from "./wave-commands";
import { registerWaveAssertionOperations } from "./wave-assertion-operations";
import { createWaveDecoders } from "./wave-decoders";
import { registerWaveEditor } from "./wave-editor";
import { createWaveFiles } from "./wave-files";
import { registerWaveComparison } from "./wave-compare-editor";
import { registerWaveForegroundTools } from "./wave-foreground-tools";
import { createWaveSchematics } from "./wave-schematics";
import { createWaveSidebar } from "./wave-sidebar";
import { createWaveSourceNavigation } from "./wave-source-navigation";
import { createWaveTaskStatus } from "./wave-task-status";
import { createWaveTcl } from "./wave-tcl";
import { createWaveTraceView } from "./wave-trace-view";
import type { WaveToolHandler } from "./wave-tools";
import {
  createTraceProjectSelection,
  registerWaveVideProject,
} from "./wave-vide-project";

export function activate(context: vscode.ExtensionContext) {
  configureLanguage(vscode.env?.language);
  const trackTask = createWaveTaskStatus(vscode, context);
  const output = vscode.window.createOutputChannel("Wave Workbench");
  const projectChanges = new vscode.EventEmitter<
    vscode.CustomDocumentContentChangeEvent<WaveDocument>
  >();
  const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const viewers = new Set<Viewer>();
  let current: Viewer | undefined;
  let sidebar: ReturnType<typeof createWaveSidebar> | undefined;
  let tclConsole: ReturnType<typeof registerWaveTclConsole> | undefined;
  let live: ReturnType<typeof createLiveDebugSession> | undefined;
  let automation: WaveToolHandler | undefined;
  let refreshRtlTarget: (() => void) | undefined;
  let comparison: ReturnType<typeof registerWaveComparison>;
  const getCurrent = () => current;
  const getLive = () => live?.getLatest();
  const setCurrent = (viewer: Viewer) => {
    current = viewer;
    refreshRtlTarget?.();
  };
  const refreshSidebar = () => {
    refreshRtlTarget?.();
    tclConsole?.refresh();
    return sidebar?.refresh();
  };
  const report: ReportError = (error) => {
    output.appendLine(error.stack || String(error));
    if (!error.sidebarLogged)
      sidebar?.log("ERROR: " + (error.message || String(error)));
    vscode.window.showErrorMessage(
      "Wave Workbench: " + (error.message || error),
    );
  };
  context.subscriptions.push(output, projectChanges);

  const traceProjectSelection = createTraceProjectSelection(context);
  const traceHost: TraceHost = {
    file: vscode.Uri.file,
    position: (line, character) => new vscode.Position(line, character),
    cancellation: () => new vscode.CancellationTokenSource(),
    getVide: async () =>
      vscode.extensions
        .getExtension<VideAnalysisApi>("pascal-lab.vide-code-extension")
        ?.activate(),
    workspace: vscode.workspace,
  };
  const analyses = createWaveAnalysis<Viewer>(
    traceHost,
    traceProjectSelection,
    getLive,
    trackTask,
  );
  context.subscriptions.push(analyses);

  const decoders = createWaveDecoders(vscode, { context, output, viewers });
  const source = createWaveSourceNavigation(vscode, {
    context,
    output,
    getCurrent,
    refreshSidebar,
    logSidebar: (message, waveform) => sidebar?.log(message, waveform),
    report,
    sourceLocation: analyses.sourceLocation,
    dumpScope: analyses.dumpScope,
  });
  const files = createWaveFiles(vscode, {
    context,
    output,
    viewers,
    setCurrent,
    traceProjectSelection,
    dropTraceProject: analyses.dropTraceProject,
    invalidateEditorSync: source.invalidateEditorSync,
    showComparison: (filename, project) => comparison.show(filename, project),
    async projectRestored(viewer) {
      comparison.rebindViewer(viewer);
      await waveCommands.restoreVirtualStreams(viewer);
    },
  });
  const clips = createWaveClipExport(vscode, {
    trackTask,
    decodeWindow: decoders.decodeWindow,
  });
  registerWaveAssertionOperations(vscode, context, {
    openProject: files.openProject,
    projectViewer: (project) => [...viewers].find(viewer => !viewer.disposed && viewer.document.projectPath === project),
    openKdbSource: source.openKdbSource,
    report,
  });
  const tcl = createWaveTcl(vscode, {
    getCurrent,
    getAutomation: () => automation,
    output,
    trackTask,
    logTcl: (viewer, text) => sidebar?.logTcl(viewer, text),
    rememberScript: (script) => sidebar?.rememberScript(script),
    refreshSidebar,
    decodeWindow: decoders.decodeWindow,
    decoderConfigPath: decoders.decoderConfigPath,
    openWaveform: files.openWaveform,
    resolvePath: files.resolvePath,
  });
  sidebar = createWaveSidebar(vscode, {
    context,
    viewers,
    getCurrent,
    setCurrent,
    dumpScope: analyses.dumpScope,
    executeTcl: tcl.executeTcl,
    openKdbSource: source.openKdbSource,
    revealScope: source.revealScope,
  });
  const trace = createWaveTraceView(vscode, {
    context,
    getCurrent,
    getAutomation: () => automation,
    analyses,
    output,
    report,
    traceProjectSelection,
    getLive,
    restoreWaveformViewer: files.restoreWaveformViewer,
    revealScope: source.revealScope,
  });
  comparison = registerWaveComparison(
    vscode,
    context,
    files,
    source,
    trace,
    (viewer, args, operation, attachedDesignOnly) =>
      analyses.tools(
        vscode.workspace.getWorkspaceFolder(viewer.uri)?.uri.fsPath ?? dirname(viewer.uri.fsPath),
        () => viewer,
        attachedDesignOnly ? undefined : (view) => view.kdb ? Promise.resolve(view.kdb) : view.attachKdb(),
      )("wave_trace_context", args, operation),
    (message) => output.append(message),
    report,
    (viewer, signals, operation, positions) => analyses.vhdlSourceTrace(viewer, signals, "drivers", operation, positions),
  );
  const schematics = createWaveSchematics(vscode, {
    context,
    getCurrent,
    output,
    report,
    trackTask,
    traceProjectSelection,
    restoreWaveformViewer: files.restoreWaveformViewer,
    getTraceSnapshot: trace.getTraceSnapshot,
    getReportPaths: trace.getReportPaths,
    traceSubject: trace.traceSubject,
    bindTraceObservations: analyses.bindTraceObservations,
    queryWaveSchematic: analyses.queryWaveSchematic,
    moduleSchematicReader: analyses.moduleSchematicReader,
    dumpScope: analyses.dumpScope,
  });
  live = createLiveDebugSession(vscode, {
    context,
    getCurrent,
    workspace,
    output,
    report,
    trackTask,
    clearTraceContinuation: trace.clearTraceContinuation,
    showSignalTrace: trace.showSignalTrace,
    openSimulationTrace: analyses.openSimulationTrace,
  });

  automation = registerWaveForegroundTools(vscode, {
    context,
    getCurrent,
    workspace,
    output,
    trackTask,
    viewers,
    openWaveform: files.openWaveform,
    openProject: files.openProject,
    saveProject: files.saveProject,
    saveActiveProject: files.saveActiveProject,
    exportClipArtifact: clips.exportClipArtifact,
    includeClipDecoder: clips.includeClipDecoder,
    createAnalysisTools: (workspace, findView, ensureDesign) =>
      analyses.tools(workspace, findView, ensureDesign, trace.presentSignalTrace),
    presentationContext: analyses.presentationContext,
    traceHost,
    handleLiveTool: live.handleTool,
    openKdbSource: source.openKdbSource,
    showWaveSchematic: schematics.showWaveSchematic,
    showTracePresentation: schematics.showTracePresentation,
    showModuleSchematic: schematics.showModuleSchematic,
    decodeWindow: decoders.decodeWindow,
    decoderConfigPath: decoders.decoderConfigPath,
    listWaveDecoders: decoders.listWaveDecoders,
    executeTclWithLogs: tcl.executeTclWithLogs,
  });

  const dock = registerWaveDock(vscode, context, getCurrent);
  tclConsole = registerWaveTclConsole(
    vscode,
    context,
    getCurrent,
    viewers,
    tcl.executeInteractive,
  );
  registerWaveEditor(vscode, context, {
    syncProtocolBindings: (viewer, view) => waveCommands.syncProtocolBindings(viewer, view),
    liveCaptureFor: (filename) => live?.captureFor(filename),
    getLive,
    trackTask,
    viewers,
    projectChanges,
    output,
    refreshSidebar,
    setCurrent,
    dockWave: dock.show,
    undockWave: dock.remove,
    showTclConsole: tclConsole.show,
    removeCurrent(viewer) {
      dock.remove(viewer);
      trace.clearViewerTrace(viewer);
      waveCommands.closeVirtualStreamTabs(viewer);
      analyses.dropTraceProject(viewer);
      if (current === viewer) current = [...viewers].at(-1);
    },
    dropTraceProject: analyses.dropTraceProject,
    scheduleEditorSync: source.scheduleEditorSync,
    refreshTraceCursor: trace.refreshTraceCursor,
    syncComparisonCursor: comparison.syncCursor,
    syncComparisonWindow: comparison.syncWindow,
    rememberFile: files.rememberFile,
    applyDebugLayout: source.applyDebugLayout,
    executeTcl: tcl.executeTcl,
    openWaveform: files.openWaveform,
    openRecent: files.openRecent,
    selectDecoder: decoders.selectDecoder,
    editDecoderConfig: decoders.editDecoderConfig,
    decoderConfigPath: decoders.decoderConfigPath,
    configureWaveDecoder: decoders.configureWaveDecoder,
    manageWaveDecoders: decoders.manageWaveDecoders,
    materializeDecoderSignal: decoders.materializeDecoderSignal,
    decodeWindow: decoders.decodeWindow,
    updateSidebarTags: sidebar.updateSidebarTags,
    saveActiveProject: files.saveActiveProject,
    saveProject: files.saveProject,
    restoreVirtualStreams: (viewer) => waveCommands.restoreVirtualStreams(viewer),
    selectUvmSequenceTrack: (viewer, track, id, open) => waveCommands.selectUvmSequenceTrack(viewer, track, id, open),
    openProject: files.openProject,
    chooseClipExport: clips.chooseClipExport,
    runScript: tcl.runScript,
    openKdbSource: source.openKdbSource,
    showSignalTrace: trace.showSignalTrace,
    showWaveSchematic: schematics.showWaveSchematic,
    showWaveModuleSchematic: schematics.showWaveModuleSchematic,
    showCurrentTraceSchematic: schematics.showCurrentTraceSchematic,
    showReportPath: schematics.showReportPath,
    sidebarTree: sidebar.sidebarTree,
  });
  const waveCommands = registerWaveCommands(vscode, {
    context,
    projectChanges,
    getCurrent,
    getLive,
    getRecordingViewer: filename => [...viewers].find(viewer => !viewer.disposed && viewer.uri.fsPath === filename),
    report,
    showCache: createWaveCachePanel(vscode, context, getCurrent, viewers),
    openWaveform: files.openWaveform,
    openRecent: files.openRecent,
    openProject: files.openProject,
    openKdbSource: source.openKdbSource,
    saveActiveProject: files.saveActiveProject,
    applyDebugLayout: source.applyDebugLayout,
    chooseClipExport: clips.chooseClipExport,
    executeTcl: tcl.executeTcl,
    runScript: tcl.runScript,
    showSignalTrace: trace.showSignalTrace,
    showContentionSchematic: schematics.showContentionSchematic,
    traceUnknownSummary: (viewer, args, operation) =>
      analyses.tools(
        vscode.workspace.getWorkspaceFolder(viewer.uri)?.uri.fsPath ?? dirname(viewer.uri.fsPath),
        () => viewer,
      )("wave_trace_x_summary", args, operation) as Promise<UnknownTraceSummary>,
    traceUnknownFanin: (viewer, args, operation) =>
      analyses.tools(
        vscode.workspace.getWorkspaceFolder(viewer.uri)?.uri.fsPath ?? dirname(viewer.uri.fsPath),
        () => viewer,
      )("wave_trace_x_fanin", args, operation) as Promise<UnknownFanin>,
    traceXCauses: (viewer, args, operation) =>
      analyses.tools(
        vscode.workspace.getWorkspaceFolder(viewer.uri)?.uri.fsPath ?? dirname(viewer.uri.fsPath),
        () => viewer,
      )("wave_trace_x_causes", args, operation) as Promise<XCausePage>,
    traceContentionRange: (viewer, args, operation) =>
      analyses.tools(
        vscode.workspace.getWorkspaceFolder(viewer.uri)?.uri.fsPath ?? dirname(viewer.uri.fsPath),
        () => viewer,
      )("wave_trace_contention_range", args, operation) as
        ReturnType<typeof import("./wave-x-causes").contentionByTimeRange>,
    traceContext: (viewer, args, operation) =>
      analyses.tools(
        vscode.workspace.getWorkspaceFolder(viewer.uri)?.uri.fsPath ?? dirname(viewer.uri.fsPath),
        () => viewer,
      )("wave_trace_context", args, operation),
    traceVhdlSources: (viewer, signals, operation, positions) => analyses.vhdlSourceTrace(viewer, signals, "drivers", operation, positions),
    traceFsmRtl: (viewer, signal, operation, direction) =>
      analyses.tools(
        vscode.workspace.getWorkspaceFolder(viewer.uri)?.uri.fsPath ?? dirname(viewer.uri.fsPath),
        () => viewer,
      )(direction === "loads" ? "wave_trace_loads" : "wave_trace_drivers", { signal, maxDepth: 12, allowUndumped: true }, operation) as
        ReturnType<import("./wave-fsm-rtl").FsmRtlQuery>,
    clockDomains: (viewer, operation, sdc) =>
      analyses.tools(
        vscode.workspace.getWorkspaceFolder(viewer.uri)?.uri.fsPath ?? dirname(viewer.uri.fsPath),
        () => viewer,
        (view) => view.kdb ? Promise.resolve(view.kdb) : view.attachKdb(),
      )("wave_clock_domains", { sdc }, operation) as Promise<ReturnType<typeof applyClockSdc>>,
    decodeWindow: decoders.decodeWindow,
    openVcsFailure: (path, run, record, operation) =>
      live!.handleTool("wave_vcs_ucli", { action: "openFailure", path, run, record }, operation),
  });
  refreshRtlTarget = registerWaveVideProject(vscode, {
    context,
    getCurrent,
    workspace,
    report,
    projectChanges,
    readSimulationTrace: analyses.readSimulationTrace,
    dropTraceProject: analyses.dropTraceProject,
    clearViewerTrace: trace.clearViewerTrace,
    openRtlTarget: source.openRtlTarget,
  });
  context.subscriptions.push({
    dispose() {
      for (const v of viewers) {
        v.backend.dispose();
        v.kdb?.dispose();
        v.tcl?.dispose();
      }
    },
  });
}
