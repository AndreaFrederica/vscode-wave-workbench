// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { SchematicGraph } from "./shared/schematic";
import type { TracePresentationSchematic } from "./wave-trace-presentation";
import type { Viewer } from "./viewer";
import type * as vscode from "vscode";
import * as path from "node:path";
import * as fs from "node:fs";
import { randomUUID } from "node:crypto";

import { backendPlan, isWaveform, type WaveBackend } from "./backend-selection";
import { loadDecoderProfiles } from "./decoder-config";
import { type DecoderInstance } from "./decoder-runtime/types";
import { serveWaveMcp } from "./mcp";
import { isAnalysisTool, type TraceHost } from "./wave-analysis";
import { createWaveMcp, isWaveMcpTool } from "./wave-mcp";
import { editWaveView } from "./wave-view-tools";
import { createComparisonRunner } from "./wave-compare-run";
import { createComparisonTracer } from "./wave-divergence";
import { scanDutPorts } from "./wave-dut-boundary";
import { findWaveEvent } from "./wave-find-event";
import { isDigitalQuery, runDigitalQuery } from "./wave-query-tools";
import { runWaveDiff } from "./wave-run-diff";
import { convertToFst } from "./wave-convert-fst";
import { presentWaveTrace, traceFirstDifference } from "./wave-diff-trace";
import { waveToolTask } from "./wave-tasks";
import {
  decoderVerificationResult,
  verificationEventsTool,
} from "./verification-events";
import { compareTransactions } from "./wave-transaction-compare";
import { compareFsdbTransactions } from "./wave-fsdb-transaction-compare";
import type { FsmRtlQuery } from "./wave-fsm-rtl";
import { inspectStateMachine } from "./wave-fsm";
import { searchWaveSignals } from "./wave-search";
import { regressionTriageTool } from "./verification-regression";
import { importDvsimRegressionTool } from "./regression-dvsim";
import { regressionRerunTool } from "./regression-rerun";
import { verificationLogTrackTool } from "./verification-log-track";
import { assertionSummaryTool } from "./verification-assertion-summary";
import { uvmFactoryHistoryTool } from "./uvm-factory-creation-recording";
import { uvmSequenceThreadHistoryTool } from "./uvm-sequence-thread-recording";
import { compareAssertionRecordings } from "./verification-assertion-compare";
import {
  runWaveMath,
  type Operation,
  type MathOptions,
} from "./wave-math-runtime";
import { tclWaveTool, type WaveToolHandler } from "./wave-tools";
import { VerilatorDesign } from "./verilator";
import {
  clipFormats,
  collectClip,
  type ClipFormat,
  type ClipOptions,
} from "./wave-clip";
import { KdbSession } from "./kdb";
import { WaveCommands } from "./commands";
import { TclRunner } from "./tcl";

import type {
  WaveAnalysis,
  GetViewer,
  TrackTask,
} from "./wave-extension-types";
import type { createWaveFiles } from "./wave-files";
import type { createWaveDecoders } from "./wave-decoders";
import type { createWaveClipExport } from "./wave-clip-export";
import type { createWaveSchematics } from "./wave-schematics";
import type { createWaveSourceNavigation } from "./wave-source-navigation";
import type { createWaveTcl } from "./wave-tcl";
import type { createLiveDebugSession } from "./live-debug-session";

function isLiveTool(name: string) {
  if (name === "wave_vcs_ucli") return true;
  return (
    name === "wave_live_start" ||
    name === "wave_debug_request" ||
    name === "wave_live_debug" ||
    name === "wave_live_status" ||
    name === "wave_live_control" ||
    name === "wave_live_history" ||
    name === "wave_live_stop"
  );
}

type VSCodeApi = typeof vscode;

async function closeManagedPane(api: VSCodeApi, viewer: Viewer) {
  if (viewer.disposed || viewer.document.dirty) return;
  // Let VS Code finish the editor-group layout before closing the next pane.
  const tab = api.window.tabGroups?.all.flatMap(group => group.tabs).find(({ input }) =>
    input instanceof api.TabInputCustom &&
    input.viewType === "waveWorkbench.viewer" &&
    input.uri.fsPath === viewer.uri.fsPath,
  );
  if (tab) {
    if (!tab.isDirty) await api.window.tabGroups.close(tab, true);
  } else {
    viewer.panel.dispose();
  }
}

export function registerWaveForegroundTools(
  vscode: VSCodeApi,
  {
    context,
    getCurrent,
    workspace,
    output,
    trackTask,
    viewers,
    createAnalysisTools,
    presentationContext,
    traceHost,
    handleLiveTool,
    openKdbSource,
    showWaveSchematic,
    showTracePresentation,
    showModuleSchematic,
    openWaveform,
    openProject,
    saveProject,
    saveActiveProject,
    decodeWindow,
    decoderConfigPath,
    listWaveDecoders,
    executeTclWithLogs,
    exportClipArtifact,
    includeClipDecoder,
  }: {
    context: vscode.ExtensionContext;
    getCurrent: GetViewer;
    workspace: string | undefined;
    output: vscode.OutputChannel;
    trackTask: TrackTask;
    viewers: Set<Viewer>;
    createAnalysisTools: WaveAnalysis["tools"];
    presentationContext: WaveAnalysis["presentationContext"];
    traceHost: TraceHost;
    handleLiveTool: ReturnType<typeof createLiveDebugSession>["handleTool"];
    openKdbSource: ReturnType<
      typeof createWaveSourceNavigation
    >["openKdbSource"];
    showWaveSchematic: ReturnType<
      typeof createWaveSchematics
    >["showWaveSchematic"];
    showTracePresentation: ReturnType<typeof createWaveSchematics>["showTracePresentation"];
    showModuleSchematic: ReturnType<
      typeof createWaveSchematics
    >["showModuleSchematic"];
    openWaveform: ReturnType<typeof createWaveFiles>["openWaveform"];
    openProject: ReturnType<typeof createWaveFiles>["openProject"];
    saveProject: ReturnType<typeof createWaveFiles>["saveProject"];
    saveActiveProject: ReturnType<typeof createWaveFiles>["saveActiveProject"];
    decodeWindow: ReturnType<typeof createWaveDecoders>["decodeWindow"];
    decoderConfigPath: ReturnType<
      typeof createWaveDecoders
    >["decoderConfigPath"];
    listWaveDecoders: ReturnType<typeof createWaveDecoders>["listWaveDecoders"];
    executeTclWithLogs: ReturnType<typeof createWaveTcl>["executeTclWithLogs"];
    exportClipArtifact: ReturnType<
      typeof createWaveClipExport
    >["exportClipArtifact"];
    includeClipDecoder: ReturnType<
      typeof createWaveClipExport
    >["includeClipDecoder"];
  },
) {
  let automation: WaveToolHandler | undefined;
  if (workspace) {
    try {
      const createVerificationBackend = (file: string) => backendPlan(
        context, vscode.workspace.getConfiguration("waveWorkbench", vscode.Uri.file(file)),
        file, (message) => output.append(message), "verdi",
      ).createWave();
      const createIndependentBackend = (file: string) => backendPlan(
        context, vscode.workspace.getConfiguration("waveWorkbench", vscode.Uri.file(file)),
        file, (message) => output.append(message), "independent",
      ).createWave();
      const analysisTools = createAnalysisTools(workspace, (filename) =>
        filename
          ? [...viewers].find((viewer) => viewer.uri.fsPath === filename)
          : getCurrent(),
      );
      const configFor = (filename: string) =>
        vscode.workspace.getConfiguration("waveWorkbench", vscode.Uri.file(filename));
      const log = (message: string) => output.append(message);
      const waveMcp = createWaveMcp({
        workspace, traceHost, createBackend: createIndependentBackend,
        verdiHome: file => configFor(file).get<string>("verdiHome"),
        waveMcpPython: () => configFor(workspace).get<string>("waveMcpPython"),
        runDiff: (args, signal) => runWaveDiff("wave_diff", args, workspace, context, configFor, log, signal, true),
        views: {
          async open(filename, index, signal) {
            if (!isWaveform(filename) || !fs.existsSync(filename))
              throw Error("Waveform not found: " + filename);
            let close: (() => Promise<void>) | undefined;
            try {
              const viewer = await openWaveform(filename, {
                column: index === 1 ? vscode.ViewColumn.Beside : undefined,
                preserveFocus: true,
                keepExistingColumn: true,
                signal,
                onOpened(viewer, created) {
                  if (!created && !viewer.closeAfterTcl) return;
                  viewer.closeAfterTcl = undefined;
                  const release = () => closeManagedPane(vscode, viewer);
                  close = async () => {
                    // A Tcl close command needs its owning interpreter until
                    // it can return the result to its caller.
                    if (viewer.running) viewer.closeAfterTcl = release;
                    else await release();
                  };
                  if (signal.aborted) {
                    void close().catch(error => log(String(error)));
                    close = undefined;
                  }
                },
              });
              signal.throwIfAborted();
              if (!viewer || viewer.disposed || !viewer.meta)
                throw Error(viewer?.openError ?? "Unable to read waveform: " + filename);
              return {
                waveform: viewer.uri.fsPath, backend: viewer.backend, meta: viewer.meta,
                snapshot: () => viewer.document.view ?? viewer.document.savedView,
                ui: async (action, args) => {
                  if (!viewer.panel.visible) viewer.panel.reveal(undefined, true);
                  return viewer.ui(action, args);
                },
                isOpen: () => !viewer.disposed && !viewer.backend.closed,
                canClose: () => !viewer.document.dirty, close,
              };
            } catch (error) {
              await close?.();
              throw error;
            }
          },
          annotate(id, title, annotations) {
            output.appendLine(`[${title || id}]`);
            for (const note of annotations) {
              output.appendLine(`${note.timestamp} ${note.confidence ?? ""} ${note.markdown}`);
              for (const item of note.evidence ?? []) output.appendLine(item);
            }
            output.show(true);
          },
        },
      });
      context.subscriptions.push(waveMcp);
      const comparison = createComparisonRunner(context, configFor, log);
      const traceComparison = createComparisonTracer<Viewer>(
        (file) => /\.waveproj$/i.test(file) ? openProject(file) : openWaveform(file),
        (source, args, operation) => analysisTools(
          "wave_trace_context", { ...args, waveform: source.uri.fsPath }, operation,
        ),
        scanDutPorts,
      );
      const withTask =
        (
          handler: (
            name: string,
            args: Record<string, unknown>,
            operation: AbortSignal,
          ) => Promise<unknown>,
        ) =>
        async (
          name: string,
          args: Record<string, unknown>,
          operation: AbortSignal,
        ) => {
          if (name === "wave_list" || name === "wave_trace_job") return handler(name, args, operation);
          const task = waveToolTask(workspace, name, args, getCurrent()?.uri.fsPath);
          return trackTask(task.label, task.filename, () => handler(name, args, operation));
        };
      const createAutomation = () =>
        withTask(
          async function request(name, args, operation): Promise<unknown> {
            if (isWaveMcpTool(name)) return waveMcp.call(name, args, operation);
            if (name === "wave_trace_divergence") {
              const { project, result } = await comparison.traceInput(path.resolve(workspace, String(args.project)), args, operation);
              return traceComparison(project, result, operation, args);
            }
            if (isAnalysisTool(name)) {
              const result = await analysisTools(name, args, operation);
              if (args.show === true) {
                if (name === "wave_trace_graph_path") {
                  const { schematic } = result as { schematic?: TracePresentationSchematic };
                  if (schematic) {
                    operation.throwIfAborted();
                    const owner = [...viewers].find((v) => v.uri.fsPath === schematic.waveform);
                    showTracePresentation(owner, schematic);
                  }
                  return result;
                }
                const viewer = args.waveform
                  ? [...viewers].find((v) => v.uri.fsPath === args.waveform)
                  : getCurrent();
                if (name === "wave_source" && viewer)
                  await openKdbSource(
                    viewer,
                    String(args.signal),
                    String(args.target ?? "declaration"),
                  );
                if (
                  name === "wave_module_schematic" &&
                  viewer &&
                  (viewer.kdb instanceof KdbSession ||
                    viewer.kdb instanceof VerilatorDesign)
                )
                  await showModuleSchematic(
                    viewer.kdb,
                    viewer,
                    (result as SchematicGraph).module?.instance,
                  );
                if (name === "wave_schematic" && viewer)
                  await showWaveSchematic(viewer, String(args.signal), {
                    tick: typeof args.tick === "string" ? args.tick : undefined,
                    direction: args.direction === "loads" ? "loads" : "drivers",
                  });
              }
              return result;
            }

            if (isLiveTool(name)) return handleLiveTool(name, args, operation);
            if (name === "wave_events")
              return verificationEventsTool(workspace, args, operation, createVerificationBackend, createIndependentBackend);
            if (name === "wave_fsdb_transaction_compare")
              return compareFsdbTransactions(workspace, args, operation, createVerificationBackend);
            if (name === "wave_regression_triage")
              return regressionTriageTool(
                workspace, args, operation, createVerificationBackend,
                comparison, traceComparison,
              );
            if (name === "wave_regression_import_dvsim")
              return importDvsimRegressionTool(workspace, args, operation, createVerificationBackend);
            if (name === "wave_regression_rerun") {
              if (!vscode.workspace.isTrusted) throw Error("Regression reruns require a trusted workspace.");
              return regressionRerunTool(workspace, args, operation, createVerificationBackend);
            }
            if (name === "wave_log_track")
              return verificationLogTrackTool(workspace, args, operation);
            if (name === "wave_uvm_factory_history") return uvmFactoryHistoryTool(workspace, args, operation);
            if (name === "wave_uvm_sequence_thread_history") return uvmSequenceThreadHistoryTool(workspace, args, operation);
            if (name === "wave_assertion_summary")
              return assertionSummaryTool(workspace, args, operation, createVerificationBackend, createIndependentBackend);
            if (name === "wave_compare_assertions")
              return compareAssertionRecordings(workspace, args, operation, createVerificationBackend, createIndependentBackend);
            if (name === "wave_decoder_compare")
              return compareTransactions(
                args,
                async (selection, signal) => {
                  const filename = path.resolve(workspace, selection.waveform);
                  const owner = [...viewers].find(
                    (view) => !view.disposed && view.uri.fsPath === filename,
                  );
                  if (!owner)
                    throw Error("Open the transaction waveform: " + filename);
                  await owner.ready;
                  return {
                    result: await decodeWindow(
                      owner,
                      selection,
                      selection.start,
                      selection.end,
                      signal,
                    ),
                    scale: owner.meta.scale,
                  };
                },
                operation,
              );
            if (name === "wave_convert_to_fst")
              return convertToFst(workspace, args, operation, createIndependentBackend,
                configFor(path.resolve(workspace, String(args.path))).get<string>("verdiHome"));
            if (name === "wave_diff_trace") return traceFirstDifference(args, request, operation);
            if (name === "wave_diff" || name === "wave_diff_clusters")
              return runWaveDiff(name, args, workspace, context, configFor, log, operation);
            if (name === "wave_compare")
              return comparison.fromTool(workspace, args, operation);
            if (name === "wave_list")
              return {
                selected: getCurrent()?.uri.fsPath ?? null,
                views: [...viewers].map((v) => v.uri.fsPath),
              };
            if (name === "wave_open") {
              const filename = path.resolve(workspace, String(args.path));
              if (
                (!isWaveform(filename) && !/\.waveproj$/i.test(filename)) ||
                !fs.existsSync(filename)
              )
                throw Error("Waveform or project not found: " + filename);
              const viewer = /\.waveproj$/i.test(filename)
                ? await openProject(filename)
                : await openWaveform(filename);
              if (!viewer?.meta)
                throw Error(viewer?.openError ?? "Unable to open waveform");
              if (args.backend !== undefined)
                await viewer.switchBackend(args.backend as WaveBackend);
              const { start, end, scale, total, backend } = viewer.meta;
              return {
                waveform: viewer.uri.fsPath,
                start,
                end,
                scale,
                total,
                backend,
              };
            }
            const viewer = args.waveform
              ? [...viewers].find((v) => v.uri.fsPath === args.waveform)
              : getCurrent();
            if (name === "wave_tcl" && !viewer && !args.waveform) {
              let target: Viewer | undefined;
              const logs: string[] = [];
              const engine = new WaveCommands({
                getViewer: () => target,
                open: async (file) => {
                  target = await openWaveform(path.resolve(workspace, file));
                },
                decodeTransactions: decodeWindow,
                decoderProfiles: (waveform) =>
                  loadDecoderProfiles(decoderConfigPath(waveform)),
              });
              const runner = new TclRunner(
                (command, nodes, directory) => {
                  if (target) target.scriptDirectory = directory;
                  if (command === "waveTool")
                    return Promise.resolve(
                      tclWaveTool(
                        automation!,
                        nodes,
                        undefined,
                        target?.uri.fsPath,
                        operation,
                      ),
                    ).then((result) => {
                      if (nodes[0]?.value === "wave_open")
                        target = getCurrent();
                      return result;
                    });
                  return engine.execute(command, nodes);
                },
                {
                  executable:
                    vscode.workspace
                      .getConfiguration("waveWorkbench")
                      .get<string>("tclshPath") || undefined,
                  log: (text) => {
                    if (logs.length < 500) logs.push(text.slice(0, 4096));
                  },
                },
              );
              const abort = () => runner.dispose();
              operation.addEventListener("abort", abort, { once: true });
              try {
                operation.throwIfAborted();
                return {
                  result: await runner.run(String(args.script), workspace),
                  logs,
                };
              } finally {
                operation.removeEventListener("abort", abort);
                runner.dispose();
              }
            }
            if (!viewer) throw Error("Open a waveform first");
            if (name === "wave_present_trace") {
              await viewer.ready;
              if (args.apply === true && !viewer.panel.visible) viewer.panel.reveal(undefined, true);
              const result = await presentWaveTrace(viewer, viewer.uri.fsPath, args, analysisTools, operation,
                presentationContext(viewer, workspace, args));
              operation.throwIfAborted();
              if (args.show === true) showTracePresentation(viewer, result.schematic);
              return result;
            }
            if (isDigitalQuery(name)) {
              await viewer.ready;
              return runDigitalQuery(viewer, name, args, operation);
            }
            if (name === "wave_find_event") {
              await viewer.ready;
              return findWaveEvent(viewer, args, operation);
            }
            if (name === "wave_fsm") {
              await viewer.ready;
              const saved = viewer.document.fsmViews?.find(
                (entry) => entry.signal === String(args.signal),
              );
              return inspectStateMachine(
                viewer,
                saved
                  ? {
                      ...args,
                      states: args.states ?? saved.states,
                      sequence: args.sequence ?? saved.sequence,
                      clock: args.clock ?? saved.clock,
                      sequences: args.sequences ?? saved.sequences,
                      transitionLabels: args.transitionLabels ?? saved.transitionLabels,
                      transitionConditions: args.transitionConditions ?? saved.transitionConditions,
                      transitionActions: args.transitionActions ?? saved.transitionActions,
                      stateActions: args.stateActions ?? saved.stateActions,
                    }
                  : args,
                operation,
                args.rtl === true ? ((request, direction) => analysisTools(direction === "loads" ? "wave_trace_loads" : "wave_trace_drivers", {
                  waveform: viewer.uri.fsPath, signal: args.signal, filelist: args.filelist,
                  simulationDirectory: args.simulationDirectory, videManifest: args.videManifest,
                  maxDepth: 12, allowUndumped: true,
                }, request)) as FsmRtlQuery : undefined,
              );
            }
            if (name === "wave_close") {
              if (viewer.running)
                throw Error("A Tcl script is running in this view.");
              viewer.panel.dispose();
              return { waveform: viewer.uri.fsPath, closed: true };
            }
            if (name === "wave_design_attach") {
              operation.throwIfAborted();
              await viewer.ready;
              const design = path.resolve(workspace, String(args.path));
              if (!(await viewer.attachKdb(design, true)))
                throw Error("Could not attach design: " + design);
              return { path: viewer.kdb.path, kind: viewer.kdb.kind };
            }
            if (name === "wave_view") {
              await viewer.ready;
              if (!viewer.panel.visible) viewer.panel.reveal(undefined, true);
              return editWaveView(viewer, args, operation);
            }
            if (name === "wave_search") {
              await viewer.ready;
              const query = String(args.query ?? "");
              const offset = Number(args.offset ?? 0);
              const limit = Number(args.limit ?? 100);
              if (args.wildcard === true)
                return searchWaveSignals(viewer.backend, query, offset, limit);
              return viewer.backend.request("search", { query, offset, limit });
            }
            if (name === "wave_math") {
              await viewer.ready;
              const result = await runWaveMath(
                {
                  backend: viewer.backend,
                  meta: viewer.meta,
                  filename: viewer.uri.fsPath,
                },
                args.operation as Operation,
                args.signals as string[],
                String(args.start ?? viewer.meta.start),
                String(args.end ?? viewer.meta.end),
                (args.options ?? {}) as MathOptions,
                workspace,
                vscode.workspace.isTrusted,
                operation,
              );
              if ("signal" in result && !viewer.disposed)
                await viewer.panel.webview.postMessage({
                  type: "virtualCreated",
                  ...result,
                });
              if ("path" in result && result.path && args.open === true)
                await openWaveform(result.path);
              return result;
            }
            if (name === "wave_decoder_list") {
              const { definitions, warnings } = await listWaveDecoders(viewer);
              return {
                decoders: [...definitions.values()].map(
                  ({ manifest }) => manifest,
                ),
                warnings,
              };
            }
            if (name === "wave_decoder_query") {
              const result = await decodeWindow(
                viewer,
                {
                  decoderId: String(args.decoderId),
                  bindings: args.bindings as DecoderInstance["bindings"],
                  options: args.options as DecoderInstance["options"],
                },
                String(args.start),
                String(args.end),
                operation,
              );
              return decoderVerificationResult(
                result,
                workspace,
                viewer.meta.scale,
                args,
                operation,
                createVerificationBackend,
              );
            }
            if (name === "wave_decoder_attach") {
              const { definitions } = await listWaveDecoders(viewer);
              const definition = definitions.get(String(args.decoderId));
              if (!definition)
                throw Error("Decoder not found or disabled: " + args.decoderId);
              const instance = {
                instanceId: randomUUID(),
                decoderId: definition.manifest.id,
                engine: definition.manifest.engine,
                bindings: args.bindings as DecoderInstance["bindings"],
                options: args.options as DecoderInstance["options"],
              };
              await viewer.ui("decoderAttach", instance);
              return instance;
            }
            if (
              name === "wave_decoder_detach" ||
              name === "wave_decoder_reload" ||
              name === "wave_decoder_status"
            ) {
              await viewer.ready;
              return await viewer.ui(
                name === "wave_decoder_detach"
                  ? "decoderDetach"
                  : name === "wave_decoder_reload"
                    ? "decoderReload"
                    : "decoderStatus",
                { instanceId: args.instanceId },
              );
            }
            if (name === "wave_clip" || name === "wave_export") {
              await viewer.ready;
              if (!viewer.meta) throw Error("Waveform did not load");
              if (!viewer.panel.visible) viewer.panel.reveal(undefined, true);
              const clip = await collectClip(
                viewer,
                { eventMode: args.format === "vcd" ? "ordered" : "stable", ...args } as ClipOptions,
                name === "wave_clip",
              );
              if (name === "wave_clip") {
                await includeClipDecoder(viewer, clip, "json", operation);
                return clip;
              }
              const format = args.format as ClipFormat;
              if (!clipFormats.includes(format))
                throw Error("Unsupported clip format");
              await includeClipDecoder(viewer, clip, format, operation);
              return exportClipArtifact(
                viewer,
                clip,
                format,
                typeof args.path === "string"
                  ? path.resolve(workspace, args.path)
                  : undefined,
              );
            }
            if (name === "wave_save_project") {
              const destination =
                typeof args.path === "string"
                  ? path.resolve(workspace, args.path)
                  : viewer.document.projectPath ||
                    viewer.uri.fsPath.replace(/\.[^.]+$/, "") + ".waveproj";
              const filename = await saveProject(viewer, destination);
              if (filename && viewer.document.dirty)
                await saveActiveProject(viewer);
              return { path: filename };
            }
            if (name !== "wave_tcl")
              throw Error("Unknown Wave Workbench tool: " + name);
            return executeTclWithLogs(viewer, String(args.script));
          },
        );
      automation = createAutomation();
      if (
        vscode.workspace
          .getConfiguration("waveWorkbench")
          .get<boolean>("mcpEnabled")
      )
        context.subscriptions.push(
          serveWaveMcp(workspace, automation, (message) =>
            output.appendLine(String(message)),
          ),
        );
    } catch (error) {
      output.appendLine(String(error));
    }
  }

  return automation;
}
