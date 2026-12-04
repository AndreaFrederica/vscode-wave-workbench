// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type * as vscode from "vscode";
import * as path from "node:path";
import type { Backend } from "./backend";
import {
  backendFallback,
  backendSetting,
  isShm,
  type backendPlan,
  type WaveBackend,
} from "./backend-selection";
import type { DesignSession } from "./kdb";
import type { Metadata, WaveState } from "./shared/protocol";
import { restoreRecordingView, restoreView } from "./view-state";
import { inspectFsdbRecording, isFsdb } from "./fsdb-recording";
import type { Viewer, WaveDocument } from "./viewer";
import { cacheBudgets } from "./wave-cache";
import { configureWaveDesign } from "./wave-design";
import type { TrackTask } from "./wave-extension-types";

type WaveBackendPlan = ReturnType<typeof backendPlan>;

interface BackendActions {
  context: vscode.ExtensionContext;
  cfg: vscode.WorkspaceConfiguration;
  log(message: string): void;
  trackTask: TrackTask;
  refreshSidebar(): void;
  scheduleEditorSync(editor?: vscode.TextEditor): void;
  projectChanges: vscode.EventEmitter<
    vscode.CustomDocumentContentChangeEvent<WaveDocument>
  >;
  rememberFile(filename: string): Thenable<void>;
  applyDebugLayout(viewer: Viewer): Promise<void>;
  live?: boolean;
  orderedLive?: boolean;
}

export function configureWaveEditorBackend(
  vscode: typeof import("vscode"),
  viewer: Viewer,
  choosePlan: (choice?: WaveBackend) => WaveBackendPlan,
  initialPlan: WaveBackendPlan,
  actions: BackendActions,
) {
  const {
    context,
    cfg,
    log,
    trackTask,
    refreshSidebar,
    scheduleEditorSync,
    projectChanges,
    rememberFile,
    applyDebugLayout,
  } = actions;
  const { document } = viewer;
  let plan = initialPlan;
  const filename = document.uri.fsPath;
  let preference = cfg.get<WaveBackend>(backendSetting(filename)) ?? "auto";
  let initialOpen: ReturnType<typeof readWithFallback> | undefined;
  let recordingIdentity: string | undefined;

  const { openKdb, restoreInitialDesign } = configureWaveDesign(
    vscode,
    viewer,
    {
      context,
      cfg,
      choosePlan,
      getBackendSelection: () => ({ plan, preference }),
      log,
      trackTask,
      refreshSidebar,
      scheduleEditorSync,
      projectChanges,
    },
  );
  const readMetadata = async (backend: Backend, launch: WaveBackendPlan) => {
    const recording = isFsdb(filename) ? await inspectFsdbRecording(filename) : undefined;
    const meta = await backend.request("open", {
      path: filename,
      cadenceShm: launch.cadenceShm || undefined,
      liveVcd: actions.live || undefined,
    });
    for (const warning of meta.warnings ?? []) log(warning + "\n");
    await backend.request(
      "cacheConfigure",
      cacheBudgets(
        vscode.workspace.getConfiguration("waveWorkbench", document.uri),
      ),
    );
    if (recording?.segmented && recording.identity !== (await inspectFsdbRecording(filename))?.identity)
      throw Error("The virtual FSDB changed while opening the waveform.");
    return {
      meta: actions.orderedLive ? { ...meta, supportsOrderedHistory: true } : meta,
      identity: recording?.segmented ? recording.identity : undefined,
    };
  };
  const readWithFallback = async (
    preferred: ReturnType<typeof choosePlan>,
    backend: Backend,
    choice: WaveBackend,
  ) => {
    try {
      return {
        plan: preferred,
        backend,
        ...await readMetadata(backend, preferred),
      };
    } catch (error) {
      const fallbackChoice = backendFallback(filename, preferred.kind, choice);
      if (!fallbackChoice || viewer.disposed) throw error;
      const fallback = choosePlan(fallbackChoice);
      log(`${preferred.label} · ${error}\n`);
      backend.dispose();
      const reader = fallback.createWave();
      try {
        return {
          plan: fallback,
          backend: reader,
          ...await readMetadata(reader, fallback),
        };
      } catch (readerError) {
        reader.dispose();
        throw Error(
          `${preferred.label}: ${error}\n${fallback.label}: ${readerError}`,
        );
      }
    }
  };
  const metadataMessage = (meta: Metadata) => ({
    ...meta,
    backendLabel: plan.label,
    live: actions.live,
    liveSignalList: actions.orderedLive,
    canSelectBackend:
      !actions.live && ["cadence", "verdi", "independent"].includes(plan.kind),
    title: path.basename(document.uri.fsPath),
    vide:
      vscode.extensions.getExtension("pascal-lab.vide-code-extension")
        ?.packageJSON.version || null,
  });
  const initialize = async (backend: Backend, meta: Metadata) => {
    if (viewer.disposed || backend !== viewer.backend) return;
    viewer.meta = meta;
    refreshSidebar();
    if (!actions.live) {
      await context.workspaceState.update("lastWaveform", document.uri.fsPath);
      await rememberFile(document.uri.fsPath);
    }
    await applyDebugLayout(viewer);
    await viewer.panel.webview.postMessage({
      type: "metadata",
      ...metadataMessage(meta),
    });
    try {
      await restoreInitialDesign();
      const backup = document.backup;
      if (backup) {
        await viewer.restoreDesignView(backup.designView);
        const restored = await restoreView(backend, backup.view, meta);
        await viewer.ui("restoreView", {
          ...restored,
          projectBaseline: true,
        });
        document.backup = undefined;
      }
    } finally {
      viewer.resolveReady(viewer);
    }
  };
  let switching = false;
  const replaceBackend = async (choice: WaveBackend, refresh: boolean) => {
    if (actions.live) throw Error("The live editor uses the VCD backend.");
    let next = choosePlan(choice);
    if (
      viewer.meta &&
      !viewer.backend.closed &&
      next.kind === viewer.backendKind && !refresh
    ) {
      preference = choice;
      return next.label;
    }
    if (switching || viewer.running || viewer.attaching)
      throw Error("当前波形正在切换后端、执行 Tcl 或接入 KDB，请稍后再试");
    switching = true;
    let candidate: Backend | undefined;
    let candidateKdb: DesignSession | undefined;
    try {
      await viewer.ready;
      if (viewer.disposed) throw Error("波形窗口已关闭");
      candidate = next.createWave();
      const opened = await readWithFallback(next, candidate, choice);
      candidate = opened.backend;
      next = opened.plan;
      const { meta } = opened;
      const previousMeta = viewer.meta;
      if (
        previousMeta &&
        ((!refresh && !isShm(filename) &&
          (meta.start !== previousMeta.start ||
            meta.end !== previousMeta.end)) ||
          meta.scale !== previousMeta.scale)
      )
        throw Error("两个后端返回的时间范围或单位不同，请重新打开波形");
      const attached = viewer.kdb;
      const roots = new Map<
        string,
        Awaited<ReturnType<DesignSession["children"]>>
      >();
      if (attached && !refresh && !(isShm(filename) && attached.path === filename)) {
        candidateKdb = await openKdb(
          attached.path,
          next,
          choice,
          candidate,
          meta,
        );
        const scopes = new Set(["", ...viewer.treeExpanded]);
        for (const scope of scopes) {
          roots.set(
            scope,
            await candidateKdb.children(scope, viewer.includeOther),
          );
        }
      }
      const view: WaveState | undefined = previousMeta
        ? await viewer.ui("snapshot")
        : undefined;
      const documentView = document.view;
      const restored = !view ? undefined : refresh && previousMeta
        ? await restoreRecordingView(candidate, view, previousMeta, meta)
        : await restoreView(candidate, view, meta, isShm(filename));
      if (
        viewer.disposed ||
        viewer.kdb !== attached ||
        viewer.attaching ||
        viewer.running ||
        document.view !== documentView
      )
        throw Error("波形或 KDB 会话在切换期间发生了变化，请重试");

      const previousBackend = viewer.backend;
      viewer.backend = candidate;
      viewer.backendKind = next.kind;
      plan = next;
      preference = choice;
      recordingIdentity = opened.identity;
      candidate = undefined;
      previousBackend.dispose();
      if (candidateKdb) {
        viewer.kdb = candidateKdb;
        viewer.treeCache = roots;
        candidateKdb = undefined;
        attached?.dispose();
      }
      if (!previousMeta) {
        await initialize(viewer.backend, meta);
      } else {
        viewer.meta = meta;
        await viewer.panel.webview.postMessage({
          type: "backendChanged",
          ...metadataMessage(meta),
          view: restored,
        });
        if (viewer.kdb) await viewer.showHierarchy();
        scheduleEditorSync(vscode.window.activeTextEditor);
        refreshSidebar();
      }
      return next.label;
    } finally {
      candidate?.dispose();
      candidateKdb?.dispose();
      switching = false;
    }
  };
  viewer.switchBackend = choice => replaceBackend(choice, false);

  if (!actions.live && isFsdb(filename)) {
    let refreshing: Promise<void> | undefined;
    let reportedError: string | undefined;
    viewer.refreshRecording = () => {
      if (!recordingIdentity || viewer.disposed || !viewer.meta || switching || viewer.running || viewer.attaching)
        return Promise.resolve();
      return refreshing ??= (async () => {
        try {
          const latest = await inspectFsdbRecording(filename);
          if (latest?.segmented && latest.identity !== recordingIdentity && !viewer.disposed &&
              !switching && !viewer.running && !viewer.attaching)
            await replaceBackend(preference, true);
          reportedError = undefined;
        } catch (error) {
          const message = String(error);
          if (!viewer.disposed && message !== reportedError) log(message + "\n");
          reportedError = message;
        } finally {
          refreshing = undefined;
        }
      })();
    };
    const timer = setInterval(() => {
      if (viewer.panel.visible) void viewer.refreshRecording?.();
    }, 1500);
    viewer.panel.onDidDispose(() => clearInterval(timer));
  }

  async function openInitial(backend: Backend) {
    const opened = await (initialOpen ??= readWithFallback(
      plan,
      backend,
      preference,
    ));
    if (viewer.disposed) {
      opened.backend.dispose();
      return;
    }
    plan = opened.plan;
    viewer.backend = opened.backend;
    viewer.backendKind = plan.kind;
    recordingIdentity = opened.identity;
    return opened;
  }
  return { openInitial, initialize, metadataMessage };
}
