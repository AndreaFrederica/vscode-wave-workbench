// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { parseWaveTick, type WaveTick } from "./shared/wave-tick";
import { AutomationDebugger } from "./wave-debug-tools";
import { LiveDebugAdapter, liveDebugType } from "./live-debug";
import { LiveWaveView, liveWaveViewId } from "./live-wave-view";
import {
  createLiveCapture,
  exportLiveCapture,
  liveSignalListFromView,
  liveWaveSignalPath,
  type LiveCapture,
} from "./live-wave-editor";
import { readWaveProject, saveWaveProject, type TraceProjectSelection } from "./project";
import { discoverVcsRebuild } from "./vide-project-config";
import type { VideTraceProject } from "./rtl-trace";
import { vcsDebugReal, vcsDebugString, vcsForceValue, VcsUcliSession } from "./vcs-ucli";
import type { ThreadBreakpoint, VcsActiveForce, VcsWaveRestartState } from "./vcs-debug";
import type { VcsSequenceFieldWave } from "./vcs-sequence-field-wave";
import { vcsWaveSignalPath, writeVcsWaveSignalList } from "./vcs-wave-signal-list";
import { timeFs as parseTimeFs } from "./wave-time";
import { showSolverDistribution, showSolverObjectComparison } from "./vcs-solver-distribution-view";
import type { VcsSolverObjectComparison } from "./vcs-ucli";
import type { SolverPackedLayout } from "./vcs-solver-distribution";
import { openRegressionVcsFailure } from "./regression-vcs-debug";
import { resolveBoundSource } from "./rtl-project-binding";
import { codeOnly } from "./rtl-selection";
import { femtosecondsPerTick } from "./wave-compare";
import { editWaveView } from "./wave-view-tools";
import { uvmFactoryCreationMethods, uvmPhaseBreakpoint, uvmSequenceMethods, vcsSequenceClass,
  type RecordedUvmSequence, type UvmFactoryCreationEvent, type UvmFactorySourceLocation, type UvmLiveFactoryHistory, type UvmLiveFactorySnapshot, type UvmLivePhase, type UvmLiveSequence, type UvmLiveSequenceCatalog,
  type UvmSequenceThreadEvent } from "./verification-uvm-history";
import type { Signal, WaveState } from "./shared/protocol";
import { maxVcsWatches, vcsDesignScope, vcsDesignSignal, type LiveCaptureCategory, type LiveDesignScope, type LiveWaveSelection } from "./shared/live-wave";
import {
  executionRecordingSummary,
  simulatorWaveSummary,
} from "./live-evidence-summary";
import { realpath, rm } from "node:fs/promises";
import { readUvmFactoryCreations, resolveUvmFactorySource, uvmFactorySourceMappings, verifyFactoryWaveform } from "./uvm-factory-creation-recording";
import type { Viewer } from "./viewer";
import { readUvmSequenceThreadHistory } from "./uvm-sequence-thread-recording";
import type * as vscode from "vscode";
import * as path from "node:path";

import {
  controlSimulation,
  launchSimulation,
  simulationHistory,
  simulationIsActive,
} from "./wave-live-tools";

import {
  isVcsLiveSignal,
  liveSignalEditArrays,
  resolveLiveSignalEditTarget,
  LiveTraceSession,
  parseLiveLaunch,
  type LiveLaunchOptions,
  type PendingLiveSignalPlan,
} from "./rtl-live-trace";

import type { GetViewer, ReportError, TrackTask } from "./wave-extension-types";
import type { createWaveTraceView } from "./wave-trace-view";

type VSCodeApi = typeof vscode;
type CallStackThread = { sessionId?: string; threadId?: string };
const threadBreakpointEvents = { enter: "entry", end: "exit", both: "entry and exit" } as const;

function threadBreakpointDetail(point: ThreadBreakpoint) {
  return [
    point.condition,
    point.once ? "Stop once" : undefined,
    point.skip ? "Skip " + point.skip : undefined,
  ].filter(Boolean).join(" · ");
}

function callStackThreadId(session: vscode.DebugSession, target?: number | CallStackThread, selection?: CallStackThread) {
  const context = typeof target === "object" ? target : selection;
  if (context?.sessionId && context.sessionId !== session.id) return undefined;
  // Call Stack supplies a DAP number or a VS Code thread key with its session ID.
  const threadKey = "thread:" + session.id + ":";
  const thread = typeof target === "number" ? target
    : context?.threadId?.startsWith(threadKey) ? Number(context.threadId.slice(threadKey.length)) : NaN;
  return Number.isSafeInteger(thread) && thread > 0 ? thread : undefined;
}

export function createLiveDebugSession(
  vscode: VSCodeApi,
  {
    context,
    getCurrent,
    workspace,
    output,
    report,
    trackTask,
    clearTraceContinuation,
    showSignalTrace,
    openSimulationTrace,
  }: {
    context: vscode.ExtensionContext;
    getCurrent: GetViewer;
    workspace: string | undefined;
    output: vscode.OutputChannel;
    report: ReportError;
    trackTask: TrackTask;
    clearTraceContinuation: ReturnType<
      typeof createWaveTraceView
    >["clearTraceContinuation"];
    showSignalTrace: ReturnType<typeof createWaveTraceView>["showSignalTrace"];
    openSimulationTrace: (selection: TraceProjectSelection) => Promise<{ session: VideTraceProject }>;
  },
) {
  const vcsUcli = new VcsUcliSession(workspace ?? process.cwd());
  context.subscriptions.push(vcsUcli);
  let liveTrace: LiveTraceSession | undefined;
  let liveCapture: LiveCapture | undefined;
  const vcsWavePasses = new Map<VcsSequenceFieldWave, { session: string; capture?: LiveCapture }>();
  let vcsRestart: { sessionId: string; state: VcsWaveRestartState } | undefined;
  let liveDebugger: LiveDebugAdapter | undefined;
  const liveWave = new LiveWaveView(vscode, context);
  const updateVcsSessionContext = (session: vscode.DebugSession | undefined) =>
    vscode.commands.executeCommand("setContext", "waveWorkbench.vcsSession",
      session?.type === liveDebugType && session.configuration.backend === "vcs-ucli");
  type LiveSignalSelection = { sessionId?: string; variable?: { evaluateName?: string } };
  const editVerilatorSignal = async (kind: "deposit" | "force", selection?: LiveSignalSelection) => {
    try {
      const debug = vscode.debug.activeDebugSession;
      const session = liveTrace;
      const status = session?.status();
      if (debug?.type !== liveDebugType || !status?.snapshot || status.state !== "paused" ||
          !status.signalEditPaused)
        throw Error("Pause at an editable Verilator signal.");
      if (selection && selection.sessionId !== debug.id) return;
      const { depositSignals, depositRanges, forceSignals, forcedSignals, forceRanges, forceMasks,
        signalEditCount, timedSignalEdits } = status.capabilities;
      const signals = kind === "deposit" ? depositSignals : forceSignals;
      if (!signals.length) throw Error("The live harness does not advertise any signals for this operation.");
      const title = kind === "deposit" ? "Deposit Verilator Signal" : "Force or Release Verilator Signal";
      const snapshot = status.snapshot;
      const arrays = liveSignalEditArrays(snapshot, signals);
      const items = [
        ...[...arrays].filter(([label]) => !signals.includes(label)).map(([label, array]) => ({
          label, description: array.bounds ? "Unpacked array" : "Associative array",
        })),
        ...signals.map(label => ({ label, description: forcedSignals.includes(label) ? "Forced" : undefined })),
      ];
      const chosen = selection?.variable?.evaluateName ?? (await vscode.window.showQuickPick(items, { title }))?.label;
      if (!chosen) return;
      const array = signals.includes(chosen) ? undefined : arrays.get(chosen);
      if (!array && !signals.includes(chosen)) return;
      const range = (kind === "deposit" ? depositRanges : forceRanges)[chosen];
      const dimensions = array?.bounds ?? (range && (typeof range[0] === "number" ? [range] : range));
      const bounds = dimensions?.map(dimension => "[" + (dimension as number[]).join(":") + "]").join("");
      const queue = snapshot.queueCollections?.includes(chosen);
      const resolve = (text: string) => resolveLiveSignalEditTarget(snapshot, kind, chosen, text.trim() || undefined, status.frameLocals);
      const select = array || dimensions ? await vscode.window.showInputBox({
        title: array ? "Select Verilator Array Element · " + chosen
          : (kind === "deposit" ? "Select Verilator Deposit Bits" : "Select Verilator Force Bits") + " · " + chosen,
        prompt: queue ? "Use [$] for the last element, [$-1] for its predecessor, or enter an index. Append a packed select if needed."
          : array ? array.bounds
          ? "Enter one index per unpacked dimension " + bounds + ". Append a packed bit or slice if needed."
          : "Enter a bracketed integer or quoted string key. Append a packed bit or slice if needed."
          : "Enter a bit, slice, or sampled index within " + bounds + ". Leave blank for the entire signal.",
        placeHolder: array?.example,
        validateInput: text => {
          try {
            resolve(text);
          } catch (error) { return (error as Error).message; }
        },
      }) : "";
      if (select === undefined) return;
      const { signal, selection: slice } = resolve(select);
      const target = signal + (slice?.suffix ?? "");
      const dynamicSelection = select && chosen + select !== target ? "Resolved " + select + " to " + target + ". " : "";
      const mask = forceMasks[signal];
      const active = slice && mask ? mask.slice(slice.start, slice.end).includes("1") : forcedSignals.includes(signal);
      const actions: { label: string; mode: "deposit" | "force" | "release" | "clock" | "waveform" }[] = [
        { label: kind === "deposit" ? "Deposit" : active ? "Change Forced Value" : "Force", mode: kind },
      ];
      if (kind === "force" && active) actions.push({ label: "Release", mode: "release" });
      if (timedSignalEdits) {
        actions.push({ label: "Schedule Waveform", mode: "waveform" });
        if (kind === "force") actions.push({ label: "Schedule Clock", mode: "clock" });
      }
      const action = actions.length > 1
        ? await vscode.window.showQuickPick(actions, { title: title + " · " + target }) : actions[0];
      if (!action) return;
      const args = { signal, select: slice?.suffix, tick: status.snapshot.tick,
        editCount: signalEditCount, sessionId: status.liveSessionId,
        statementOrdinal: status.statementPaused ? status.breakEvent?.ordinal : undefined };
      const submitSchedule = async (settings: {
        mode: string; timeFs?: string; releaseFs?: string; value?: string;
        clock?: unknown; points?: unknown; repeatFs?: string;
      }) => {
        if (vscode.debug.activeDebugSession !== debug || liveTrace !== session) return;
        const result = await debug.customRequest("waveScheduleLiveSignalEdit", { ...args, ...settings }) as {
          edits: { tick: string; mode: string }[];
        };
        const release = result.edits.find(edit => edit.mode === "release" && edit !== result.edits[0]);
        void vscode.window.showInformationMessage(target + " edit scheduled at tick " + result.edits[0].tick +
          (release ? ", release at tick " + release.tick + "." : "."));
      };
      if (action.mode === "clock") {
        const clock = await forceClockSettings("Verilator");
        if (clock) await submitSchedule({ mode: "force", clock: clock.clock,
          timeFs: clock.timeFs ?? String(BigInt(status.snapshot.nextEditableTick!) * femtosecondsPerTick(status.snapshot.scale)),
          releaseFs: clock.cancelFs });
        return;
      }
      if (action.mode === "waveform") {
        const waveform = await forceWaveformSettings("Verilator", kind);
        if (waveform) await submitSchedule({ ...waveform, mode: kind, releaseFs: waveform.cancelFs });
        return;
      }
      const sample = status.snapshot.values[signal];
      const previous = slice ? sample.slice(slice.start, slice.end) : sample;
      const value = action.mode === "release" ? undefined : await vscode.window.showInputBox({
        title: (action.mode === "force" ? "Force Verilator Signal" : title) + " · " + target,
        prompt: dynamicSelection + "Enter exactly " + previous.length + " binary digits.", value: previous,
        validateInput: text => text.length === previous.length && /^[01]+$/.test(text) ? undefined : "Enter a binary value of the displayed width.",
      });
      if (value === undefined && action.mode !== "release") return;
      const timing = timedSignalEdits ? await vscode.window.showInputBox({
        title: "Set Verilator Edit Time · " + target,
        prompt: action.mode === "force"
          ? "Leave blank for now. Enter a future time or delay, optionally followed by a comma and release time."
          : "Leave blank for now, or enter a future time or delay.",
        placeHolder: action.mode === "force" ? "+4 ns, +6 ns" : "+4 ns",
        validateInput: text => {
          const times = text.split(",").map(time => time.trim());
          if (times.length > (action.mode === "force" ? 2 : 1) || (times.length > 1 && times.some(time => !time)))
            return "Enter a start time and, for Force, an optional release time.";
          try {
            for (const time of times) if (time) parseForceTime(time);
          } catch (error) { return (error as Error).message; }
          return undefined;
        },
      }) : "";
      if (timing === undefined || vscode.debug.activeDebugSession !== debug || liveTrace !== session) return;
      const [at, release] = timing.split(",").map(time => time.trim());
      if (at) {
        await submitSchedule({ mode: action.mode, value, timeFs: parseForceTime(at),
          releaseFs: release ? parseForceTime(release) : undefined });
      } else {
        await debug.customRequest("waveEditLiveSignal", { ...args, mode: action.mode, value });
      }
    } catch (error) { report(error); }
  };
  const manageVerilatorSignalPlans = async () => {
    try {
      const debug = vscode.debug.activeDebugSession;
      const session = liveTrace;
      if (debug?.type !== liveDebugType || !session?.status().signalEditPaused)
        throw Error("Pause the live Verilator simulation at the end of a time slot.");
      const { plans, ...pause } = await debug.customRequest("waveListLiveSignalPlans") as {
        plans: PendingLiveSignalPlan[]; sessionId: string; tick: string; editCount: number;
      };
      if (!plans.length) {
        void vscode.window.showInformationMessage("No scheduled Verilator signal edits.");
        return;
      }
      const selected = await vscode.window.showQuickPick(plans.map(plan => {
        const count = plan.edits.length;
        const first = plan.edits[0];
        const modes = Array.from(new Set(plan.edits.map(edit => ({
          force: "Force", deposit: "Deposit", release: "Release",
        })[edit.mode]))).join(", ");
        return {
          label: plan.signal + (plan.select ?? ""),
          description: modes + " · next tick " + first.tick,
          detail: count + (count === 1 ? " pending point" : " pending points") +
            (first.repeatTicks ? " · every " + first.repeatTicks + " ticks" : ""),
          plan,
        };
      }), { title: "Scheduled Verilator Signal Edits", matchOnDescription: true, matchOnDetail: true });
      if (!selected) return;
      const { plan } = selected;
      const details = plan.edits.map(edit => {
        const label = ({ force: "Force", deposit: "Deposit", release: "Release" })[edit.mode] +
          ("value" in edit ? " " + edit.value : "");
        return { label, description: "Tick " + edit.tick,
          detail: edit.repeatTicks ? "Repeats every " + edit.repeatTicks + " ticks" +
            (edit.untilTick ? " until tick " + edit.untilTick : "") : undefined };
      });
      const cancel = { label: "Cancel Future Edits", release: false };
      const release = { label: "Cancel and Release Selected Bits", release: true };
      const actions = plan.canRelease ? [cancel, release] : [cancel];
      const choice = await vscode.window.showQuickPick([
        ...actions, { label: "Pending Points", kind: vscode.QuickPickItemKind.Separator }, ...details,
      ], { title: selected.label + " · Scheduled Edits" });
      if (!choice || !("release" in choice) || vscode.debug.activeDebugSession !== debug || liveTrace !== session) return;
      await debug.customRequest("waveCancelLiveSignalPlan", { ...pause, id: plan.id, release: choice.release });
    } catch (error) { report(error); }
  };
  void updateVcsSessionContext(vscode.debug.activeDebugSession);
  context.subscriptions.push(
    vscode.debug.onDidChangeActiveDebugSession(updateVcsSessionContext),
    vscode.commands.registerCommand("waveWorkbench.depositLiveSignal",
      (selection?: LiveSignalSelection) => editVerilatorSignal("deposit", selection)),
    vscode.commands.registerCommand("waveWorkbench.depositLiveLocal", async (selection?: LiveSignalSelection) => {
      try {
        const debug = vscode.debug.activeDebugSession;
        const session = liveTrace;
        const status = session?.status();
        const locals = status?.frameLocals;
        if (debug?.type !== liveDebugType || !status?.snapshot || status.state !== "paused" ||
            !status.statementPaused || !status.breakEvent || !locals?.editable?.length)
          throw Error("Pause at a Verilator statement that exposes editable locals.");
        if (selection && selection.sessionId !== debug.id) return;
        const name = selection?.variable?.evaluateName ?? await vscode.window.showQuickPick(locals.editable, {
          title: "Deposit Verilator Local · " + locals.routine,
        });
        if (!name || !locals.editable.includes(name)) return;
        const previous = locals.values[name];
        const value = await vscode.window.showInputBox({
          title: "Deposit Verilator Local · " + name,
          prompt: "Enter exactly " + previous.length + " binary digits.",
          value: previous,
          validateInput: text => text.length === previous.length && /^[01]+$/.test(text)
            ? undefined : "Enter a binary value of the displayed width.",
        });
        if (value === undefined || vscode.debug.activeDebugSession !== debug || liveTrace !== session) return;
        await debug.customRequest("waveDepositLiveLocal", { name, value, routine: locals.routine,
          statementOrdinal: status.breakEvent.ordinal, tick: status.snapshot.tick,
          editCount: status.capabilities.signalEditCount, sessionId: status.liveSessionId });
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.forceLiveSignal",
      (selection?: LiveSignalSelection) => editVerilatorSignal("force", selection)),
    vscode.commands.registerCommand("waveWorkbench.manageLiveSignalPlans", manageVerilatorSignalPlans),
    vscode.commands.registerCommand("waveWorkbench.vcsStepIntoThread", async (
      target?: number | CallStackThread,
      selection?: CallStackThread,
    ) => {
      try {
        const session = reverseSession();
        const thread = callStackThreadId(session, target, selection);
        if (thread !== undefined)
          await session.customRequest("stepIn", { threadId: thread });
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsThreadBreakpoints", async (
      target?: number | CallStackThread,
      selection?: CallStackThread,
    ) => {
      try {
        const session = reverseSession();
        const threadId = callStackThreadId(session, target, selection);
        if (threadId === undefined && target !== undefined) return;
        const { breakpoints } = await session.customRequest("waveVcsThreadBreakpoints") as {
          breakpoints: ThreadBreakpoint[];
        };
        if (threadId === undefined && !breakpoints.length) {
          void vscode.window.showInformationMessage("No VCS thread breakpoints in this session.");
          return;
        }
        type Choice = vscode.QuickPickItem & { id?: number; event?: ThreadBreakpoint["event"] };
        const choices: Choice[] = breakpoints.filter(row => threadId === undefined || row.threadId === threadId).map(row => ({
          label: "Remove thread " + row.threadId + " " + threadBreakpointEvents[row.event] + " breakpoint",
          description: threadBreakpointDetail(row),
          id: row.id,
        }));
        if (threadId !== undefined) {
          const events = Object.keys(threadBreakpointEvents) as ThreadBreakpoint["event"][];
          for (const event of events) {
            if (breakpoints.some(row => row.threadId === threadId && row.event === event && !threadBreakpointDetail(row))) continue;
            choices.push({ label: "Set thread " + threadBreakpointEvents[event] + " breakpoint", event });
          }
          choices.push({ label: "Configure a thread breakpoint…" });
        }
        const choice = await vscode.window.showQuickPick(choices, {
          title: threadId === undefined ? "VCS thread breakpoints" : "VCS thread " + threadId,
          placeHolder: "Select a breakpoint action",
        });
        if (!choice || session !== vscode.debug.activeDebugSession) return;
        if (choice.id !== undefined) {
          await session.customRequest("waveRemoveVcsThreadBreakpoint", { id: choice.id });
        } else if (choice.event) {
          await session.customRequest("waveSetVcsThreadBreakpoint", { threadId, event: choice.event });
        } else {
          const trigger = await vscode.window.showQuickPick([
            { label: "Entry", event: "enter" },
            { label: "Exit", event: "end" },
            { label: "Both", event: "both" },
          ], { title: "Stop when the thread enters or exits" });
          if (!trigger) return;
          const condition = await vscode.window.showInputBox({
            title: "VCS thread breakpoint condition", prompt: "Leave empty to stop without a condition",
            validateInput: value => value.length > 4096 || /[\0\r\n]/.test(value) ? "Enter a single-line expression up to 4096 characters." : undefined,
          });
          if (condition === undefined) return;
          const frequency = await vscode.window.showQuickPick([
            { label: "Repeat", once: false }, { label: "Once", once: true },
          ], { title: "VCS thread breakpoint stop frequency" });
          if (!frequency) return;
          const skip = await vscode.window.showInputBox({
            title: "Matching events to skip before stopping", value: "0",
            validateInput: value => /^\d{1,10}$/.test(value) && Number(value) <= 2147483646
              ? undefined : "Enter an integer from 0 to 2147483646.",
          });
          if (skip === undefined || session !== vscode.debug.activeDebugSession) return;
          await session.customRequest("waveSetVcsThreadBreakpoint", {
            threadId, event: trigger.event, condition, once: frequency.once, skip: Number(skip),
          });
        }
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsUvmFactoryHistory", async () => {
      try {
        const session = reverseSession();
        const history = await session.customRequest("waveVcsUvmFactoryHistory") as UvmLiveFactoryHistory;
        if (vscode.debug.activeDebugSession !== session) return;
        const toggle = { label: history.enabled ? "Stop recording" : "Record factory creations", entry: undefined };
        const save = { label: "Save creation history…", entry: undefined };
        const selected = await vscode.window.showQuickPick([toggle,
          ...(history.events.length || history.missed || history.dropped ? [save] : []), ...factoryHistoryItems(history.events)], {
          title: "Live UVM factory creation history",
          placeHolder: [history.enabled ? "Recording" : "Recording stopped", history.missed && history.missed + " unreadable",
            history.dropped && history.dropped + " omitted"].filter(Boolean).join(" · "),
          matchOnDescription: true, matchOnDetail: true,
        });
        if (!selected || vscode.debug.activeDebugSession !== session) return;
        if (selected === toggle) {
          await session.customRequest("waveVcsRecordUvmFactoryCreations", { enabled: !history.enabled });
          return;
        }
        if (selected === save) {
          const target = await vscode.window.showSaveDialog({
            title: "Save UVM factory creation history",
            defaultUri: vscode.Uri.file(path.join(workspace ?? process.cwd(), "creation.uvm-factory.json")),
            filters: { "UVM factory history": ["json"] },
          });
          if (target && vscode.debug.activeDebugSession === session)
            await session.customRequest("waveVcsExportUvmFactoryHistory", { path: target.fsPath });
          return;
        }
        if (!selected.entry) return;
        const { source, callSite } = selected.entry;
        const location = callSite ? (await vscode.window.showQuickPick(factorySourceActions(selected.entry), {
          title: selected.label,
        }))?.location : source;
        if (location && vscode.debug.activeDebugSession === session) await openFactoryCreationSource(location);
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.openUvmFactoryHistory", async (uri?: vscode.Uri) => {
      try {
        const target = uri ?? (await vscode.window.showOpenDialog({
          title: "Open saved UVM factory creation history", filters: { "UVM factory history": ["json"] },
        }))?.[0];
        if (!target) return;
        const operation = AbortSignal.timeout(30000);
        const history = await readUvmFactoryCreations(target.fsPath, operation);
        const choice = await vscode.window.showQuickPick(factoryHistoryItems(history.events), {
          title: path.basename(target.fsPath),
          placeHolder: [history.events.length + " records", history.missed && history.missed + " unreadable",
            history.dropped && history.dropped + " omitted"].filter(Boolean).join(" · "),
          matchOnDescription: true, matchOnDetail: true,
        });
        if (!choice) return;
        const binding = history.waveforms.get(choice.entry.pass) ?? history.waveform;
        let location = choice.entry.source;
        if (binding || choice.entry.callSite) {
          const action = await vscode.window.showQuickPick([
            ...(binding ? [{ label: "Go to creation in FSDB", location: undefined }] : []),
            ...factorySourceActions(choice.entry),
          ], { title: choice.label });
          if (!action) return;
          if (!action.location && binding) {
            let checked = await verifyFactoryWaveform(binding, AbortSignal.timeout(30000));
            if (checked.status !== "verified") {
              const replacement = (await vscode.window.showOpenDialog({
                title: checked.status === "changed" ? "Locate the original FSDB (contents differ)" : "Locate the original FSDB",
                filters: { FSDB: ["fsdb"] },
              }))?.[0];
              if (!replacement) return;
              checked = await verifyFactoryWaveform(binding, AbortSignal.timeout(30000), replacement.fsPath);
            }
            if (checked.status !== "verified") throw Error("The selected FSDB could not be verified against the factory history.");
            const viewer = await vscode.commands.executeCommand<Viewer | undefined>("waveWorkbench.open", vscode.Uri.file(checked.path));
            if (!viewer || viewer.disposed || path.resolve(viewer.uri.fsPath) !== path.resolve(checked.path))
              throw Error("Could not open the verified factory FSDB.");
            const unit = femtosecondsPerTick(viewer.meta.scale);
            const stamp = BigInt(choice.entry.tick) * femtosecondsPerTick(choice.entry.scale);
            if (viewer.meta.axis === "frequency" || viewer.meta.axis === "sweep" || stamp % unit !== 0n)
              throw Error("The waveform time axis cannot represent this creation time.");
            await editWaveView(viewer, { action: "cursor", tick: String(stamp / unit), reveal: true }, AbortSignal.timeout(30000));
            return;
          }
          if (action.location) location = action.location;
        }
        const file = location.file;
        const mappings = uvmFactorySourceMappings(
          vscode.workspace.getConfiguration("waveWorkbench", target).get("sourcePathMappings"),
          vscode.workspace.getWorkspaceFolder(target)?.uri.fsPath ?? workspace ?? path.dirname(target.fsPath),
        );
        const local = await resolveUvmFactorySource(file, history.sources.get(file), mappings, AbortSignal.timeout(30000));
        if (local.status === "changed") {
          const reference = history.compiledSources.has(file) ? "compiled source" : "exported source";
          throw Error("The local UVM source differs from the " + reference + ": " + local.file);
        }
        if (local.status === "unavailable") throw Error("The mapped UVM source is unavailable: " + local.file);
        if (local.status === "missingFingerprint") throw Error("Remapping this UVM source requires a saved file fingerprint.");
        await openFactoryCreationSource(location, local.file);
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsUvmFactorySnapshot", async () => {
      try {
        const session = reverseSession();
        const result = await Promise.resolve(session.customRequest("waveVcsUvmFactorySnapshot") as Thenable<UvmLiveFactorySnapshot>)
          .catch(error => {
            if (/Stop in a uvm_default_factory method/.test(String(error))) return undefined;
            throw error;
          });
        if (vscode.debug.activeDebugSession !== session) return;
        if (!result) {
          await chooseUvmFactoryCreationBreakpoint(session);
          return;
        }
        const next = { label: "Set one-shot factory creation breakpoint…" };
        const returned = result.creation?.result;
        const returnedItem = returned && {
          label: returned.type, description: "Returned object #" + returned.id,
          detail: path.basename(returned.source.file) + ":" + returned.source.line,
        };
        const chosen = await vscode.window.showQuickPick([
          next,
          ...(result.creation ? [{
            label: result.creation.instancePath ?? uvmFactoryCreationMethods[result.creation.method],
            description: result.creation.resolvedType ? "Resolved wrapper · " + result.creation.resolvedType :
              result.creation.requestedType,
            detail: "Active request · " + uvmFactoryCreationMethods[result.creation.method],
          }] : []),
          ...(returnedItem ? [returnedItem] : []),
          ...(result.registeredTypeCount === undefined ? [] : [
            { label: "Overrides", kind: vscode.QuickPickItemKind.Separator },
            ...result.overrides.map(row => ({ label: row.originalType, description: row.overrideType, detail: row.instance })),
            { label: "Named registrations", kind: vscode.QuickPickItemKind.Separator },
            ...result.namedTypes.map(label => ({ label })),
          ]),
        ], {
          title: "UVM factory at " + result.tick + " × " + result.scale,
          placeHolder: result.registeredTypeCount === undefined ? undefined :
            result.namedTypes.length + " named registrations · " + result.registeredTypeCount + " total",
          matchOnDescription: true, matchOnDetail: true,
        });
        if (chosen === next && vscode.debug.activeDebugSession === session)
          await chooseUvmFactoryCreationBreakpoint(session);
        if (chosen && chosen === returnedItem && returned) {
          const document = await vscode.workspace.openTextDocument(returned.source.file);
          const position = new vscode.Position(returned.source.line - 1, 0);
          await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position) });
        }
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsUvmPhaseStates", async () => {
      try {
        const session = reverseSession();
        const result = await session.customRequest("waveVcsUvmPhaseStates") as {
          tick: string;
          scale: string;
          phases: UvmLivePhase[];
          current?: UvmLivePhase;
          catalog?: { truncated: boolean };
        };
        if (vscode.debug.activeDebugSession !== session) return;
        if (!result.phases.length && !result.current) {
          void vscode.window.showInformationMessage("VCS returned no UVM phase states at this stop.");
          return;
        }
        const phaseItem = (row: UvmLivePhase, current = false) => {
          const { phase, domain, schedule, state, id, objection } = row;
          return {
            label: [domain, schedule, phase].filter(Boolean).join("."),
            description: state,
            detail: [current && "Current phase", id && "Phase instance " + id,
              objection && objection.name + " #" + objection.id,
              objection?.total !== undefined && "Objection total " + objection.total].filter(Boolean).join(" · "),
            row,
          };
        };
        const items = result.phases.filter(row => row.id !== result.current?.id || !row.id)
          .map(row => phaseItem(row));
        if (result.current) items.unshift(phaseItem(result.current, true));
        const title = "UVM phases at " + result.tick + " × " + result.scale +
          (result.catalog?.truncated ? " (partial catalog)" : "");
        const executing = items.filter(item => item.row.state === "Executing");
        const filterItem = { label: "Show executing phases only", row: undefined };
        let choice = await vscode.window.showQuickPick(executing.length && executing.length < items.length
          ? [filterItem, ...items] : items, {
          title,
          matchOnDescription: true,
        });
        if (choice === filterItem && vscode.debug.activeDebugSession === session) {
          choice = await vscode.window.showQuickPick(executing, { title, matchOnDescription: true });
        }
        if (!choice?.row || vscode.debug.activeDebugSession !== session) return;
        const breakpoint = uvmPhaseBreakpoint({ ...choice.row }, choice.row.id);
        if (!breakpoint) return;
        if (await vscode.window.showQuickPick(["Set one-shot breakpoint at phase entry"], { title: choice.label }) &&
            vscode.debug.activeDebugSession === session) {
          await session.customRequest("waveSetVcsRoutineBreakpoint", breakpoint);
          void vscode.window.showInformationMessage("Set a VCS breakpoint at phase entry.");
        }
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsUvmSequence", async (recorded?: {
      sequence: RecordedUvmSequence; name?: string;
    }) => {
      try {
        const session = reverseSession();
        const active = () => vscode.debug.activeDebugSession === session;
        const matches = (row: UvmLiveSequence) => !recorded ||
          (vcsSequenceClass(row.identity) === recorded.sequence.className && (!recorded.name || recorded.name === row.name));
        const catalog = await vscode.window.withProgress({
          location: vscode.ProgressLocation.Window,
          title: "Reading live UVM sequences",
        }, async () => session.customRequest("waveVcsUvmSequenceCatalog")) as UvmLiveSequenceCatalog;
        if (!active()) return;
        const rows = catalog.sequences.filter(matches).sort((a, b) => {
          const prefer = (row: UvmLiveSequence) => Number(!!recorded && row.sequencer === recorded.sequence.sequencer);
          return prefer(b) - prefer(a) || a.name.localeCompare(b.name) || a.path.localeCompare(b.path);
        });
        const manual = { label: "Enter a sequence handle…", row: undefined };
        const liveRows = rows.map(row => ({
          label: row.name,
          description: [row.sequencer, row.state, row.thread && "Thread " + row.thread].filter(Boolean).join(" · "),
          detail: row.path + " · " + row.identity,
          row,
        }));
        const filter = { label: "Show active sequences only", row: undefined };
        const executing = liveRows.filter(item => !["Created", "Ended", "Stopped", "Finished"].includes(item.row.state));
        const title = (recorded ? "Matching live UVM sequences" : "Live UVM sequences") +
          " at " + catalog.tick + " × " + catalog.scale;
        const coverage = [catalog.inspected + " scopes and objects inspected",
          catalog.arrayElements > 0 && catalog.arrayElements + " array elements inspected",
          catalog.truncated && "scan limit reached", catalog.unavailable && catalog.unavailable + " unavailable"]
          .filter(Boolean).join(" · ");
        const options = { title, matchOnDescription: true, matchOnDetail: true, placeHolder: coverage };
        let selected = await vscode.window.showQuickPick([...liveRows,
          ...(!recorded && executing.length > 0 && executing.length < liveRows.length ? [filter] : []), manual], options);
        if (selected === filter && active()) selected = await vscode.window.showQuickPick([...executing, manual], options);
        if (!selected || !active()) return;
        let result = selected.row;
        if (!result) {
          const input = await vscode.window.showInputBox({
            title: "Live UVM sequence handle",
            prompt: recorded ? "Enter a live handle for " + (recorded.name ?? recorded.sequence.className)
              : "Enter a qualified handle path or use this in a paused sequence method.",
            value: recorded ? undefined : "this",
          });
          if (!input?.trim() || !active()) return;
          result = await session.customRequest("waveVcsUvmSequence", { path: input.trim() }) as UvmLiveSequence;
          if (!active()) return;
          if (!matches(result)) throw Error("The live handle has a different sequence class or name.");
        }
        const detail = [result.identity, result.path, result.parent && "Parent " + result.parent,
          result.sequencer && "Sequencer " + result.sequencer,
          result.thread && "VCS thread " + result.thread].filter(Boolean).join(" · ");
        const choice = await vscode.window.showQuickPick([
          ...(result.path.includes(".") || result.path.includes("[") ? [
            { label: "Set one-shot sequence method breakpoint", action: "stop" },
            { label: "Add sequence to Watch", action: "watchSequence" },
            { label: "Add sequence fields to live waveform", action: "waveform" },
            ...(result.sequencer ? [{ label: "Add sequencer to Watch", action: "watchSequencer" }] : []),
          ] : []),
          { label: "Go to live class declaration", action: "class" },
          { label: "Find live sequence references", action: "references" },
          ...(result.runtimeId ? [{ label: "Browse sequence thread history", action: "threads" }] : []),
        ], { title: result.name + " · " + result.state, placeHolder: detail });
        if (!choice || !active()) return;
        if (choice.action === "threads") {
          await vscode.commands.executeCommand("waveWorkbench.vcsUvmSequenceThreadHistory", result.runtimeId);
          return;
        }
        const object = { variablesReference: result.variablesReference, identity: result.identity, pause: result.pause };
        if (choice.action === "waveform") {
          const fields = await vscode.window.showInputBox({
            title: "Sequence fields to capture",
            value: "m_sequence_state, m_inst_id",
            prompt: "Enter comma-separated paths for digital fields, strings, or UVM object references.",
          });
          if (!fields?.trim() || !active()) return;
          await session.customRequest("waveVcsCaptureSequenceFields", {
            ...object, fields: fields.split(",").map(field => field.trim()),
          });
          if (!active()) return;
          await openVcsCaptureEditor();
          return;
        }
        if (choice.action === "watchSequence" || choice.action === "watchSequencer") {
          const { expression } = await session.customRequest("waveVcsUvmSequenceWatch", {
            ...object, sequencer: choice.action === "watchSequencer",
          }) as { expression: string };
          if (!active()) return;
          // Use the same command as the VS Code Variables context menu.
          await vscode.commands.executeCommand("debug.addToWatchExpressions", { variable: { evaluateName: expression } });
          await vscode.commands.executeCommand("workbench.debug.action.focusWatchView");
          return;
        }
        if (choice.action === "stop") {
          const method = await vscode.window.showQuickPick([...uvmSequenceMethods], { title: "UVM sequence method" });
          if (!method || !active()) return;
          await session.customRequest("waveSetVcsUvmSequenceBreakpoint", {
            ...object, method,
          });
          void vscode.window.showInformationMessage("Set a VCS breakpoint on " + result.name + "." + method + ".");
          return;
        }
        let variable = { evaluateName: result.path, variablesReference: result.variablesReference };
        if (choice.action === "references") {
          const references = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Window, title: "Finding UVM sequence references",
          }, async () => session.customRequest("waveVcsObjectReferences", {
            variablesReference: result.variablesReference,
          })) as {
            inspected: number; truncated: boolean; unavailable: number;
            references: { path: string; reference: number; thread?: number }[];
          };
          if (!active()) return;
          const selected = await vscode.window.showQuickPick(references.references.map(row => ({
            label: row.path, description: row.thread === undefined ? undefined : "VCS thread " + row.thread, row,
          })), {
            title: "References to " + result.identity,
            placeHolder: [references.inspected + " scopes and objects inspected", references.truncated && "limit reached",
              references.unavailable && references.unavailable + " unavailable"].filter(Boolean).join(" · "),
          });
          if (!selected || !active()) return;
          variable = { evaluateName: selected.row.path, variablesReference: selected.row.reference };
        }
        await vscode.commands.executeCommand("waveWorkbench.vcsGoToDeclaration", {
          sessionId: session.id, container: {}, variable, classDeclaration: choice.action === "class",
        });
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsUvmSequenceThreadHistory", async (object?: string) => {
      try {
        const session = reverseSession();
        const history = await session.customRequest("waveVcsUvmSequenceThreadHistory", { object }) as {
          enabled: boolean; dropped: number; events: UvmSequenceThreadEvent[];
        };
        if (vscode.debug.activeDebugSession !== session) return;
        if (!history.enabled || !history.events.length) {
          void vscode.window.showInformationMessage(history.enabled ? "No sequence thread events recorded yet."
            : "Enable vcsRecordUvmSequenceThreads in the VCS launch configuration.");
          return;
        }
        const choice = await vscode.window.showQuickPick(sequenceThreadItems(history.events), {
          title: "Live UVM sequence thread history", matchOnDescription: true, matchOnDetail: true,
          placeHolder: history.events.length + " events" + (history.dropped ? " · " + history.dropped + " earlier events discarded" : ""),
        });
        const viewer = getCurrent();
        if (!choice || !viewer || viewer.disposed || vscode.debug.activeDebugSession !== session) return;
        const stamp = BigInt(choice.row.tick) * femtosecondsPerTick(choice.row.scale);
        const unit = femtosecondsPerTick(viewer.meta.scale);
        if (viewer.meta.axis === "frequency" || viewer.meta.axis === "sweep" || stamp % unit !== 0n ||
            stamp / unit < BigInt(viewer.meta.start) || stamp / unit > BigInt(viewer.meta.end))
          throw Error("This event is outside the current waveform time axis.");
        await editWaveView(viewer, { action: "cursor", tick: String(stamp / unit), reveal: true }, AbortSignal.timeout(30000));
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.openUvmSequenceThreadHistory", async (uri?: vscode.Uri) => {
      try {
        const target = uri ?? (await vscode.window.showOpenDialog({
          title: "Open saved UVM sequence thread history", filters: { "Sequence thread history": ["json"] },
        }))?.[0];
        if (!target) return;
        const history = await readUvmSequenceThreadHistory(target.fsPath, AbortSignal.timeout(30000));
        const choice = await vscode.window.showQuickPick(sequenceThreadItems(history.events), {
          title: path.basename(target.fsPath), matchOnDescription: true, matchOnDetail: true,
          placeHolder: history.events.length + " events" + (history.dropped ? " · " + history.dropped + " earlier events discarded" : ""),
        });
        if (choice) void vscode.window.showInformationMessage([choice.label, choice.description, choice.detail].join(" · "));
      } catch (error) { report(error); }
    }),
    liveWave,
    vscode.window.registerWebviewViewProvider(liveWaveViewId, liveWave, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("waveWorkbench.showLiveWave", () =>
      liveWave.show(),
    ),
    vscode.commands.registerCommand("waveWorkbench.openLiveWaveEditor", () =>
      openLiveWaveEditor().catch(report),
    ),
  );

  let latestSimulation: LiveTraceSession | undefined;
  let launchingSimulation = false;
  const debugAutomation = new AutomationDebugger({
    root: workspace ?? process.cwd(),
    canLaunchNative: () => vscode.workspace.isTrusted &&
      !launchingSimulation && !simulationIsActive(liveTrace),
    active: () => liveTrace,
    start: async (...args) => {
      if (!vscode.workspace.isTrusted)
        throw Error("Launching a simulation requires a trusted workspace.");
      if (launchingSimulation || simulationIsActive(liveTrace))
        throw Error("Stop the active simulation before starting another.");
      launchingSimulation = true;
      try {
        return useLiveTrace(
          await trackTask("启动 RTL 调试", args[0], () =>
            LiveTraceSession.start(...args),
          ),
        );
      } finally {
        launchingSimulation = false;
      }
    },
    stop: stopLiveTrace,
    replace: replaceLiveTrace,
    showWave: showLiveWave,
  });
  context.subscriptions.push(debugAutomation, {
    dispose: () => liveTrace?.dispose(),
  });

  function useLiveTrace(session: LiveTraceSession, showPanel = true) {
    liveTrace?.dispose();
    liveTrace = latestSimulation = session;
    clearTraceContinuation("live");
    bindSamplingWave(session);
    if (showPanel) showLiveWave();
    return session;
  }

  function showLiveWave() {
    void liveWave.show().catch((error) => output.appendLine(String(error)));
  }

  function bindSamplingWave(session: LiveTraceSession) {
    liveWave.setSession(session, session.status().capabilities.dynamicSampling
      ? () => vscode.commands.executeCommand<string[] | undefined>("waveWorkbench.addLiveSampleSignal")
      : undefined);
  }

  async function openCaptureEditor(capture: LiveCapture, preserveFocus: boolean) {
    const groups = vscode.window.tabGroups.all;
    const waveFiles = (group: vscode.TabGroup) => group.tabs.flatMap(({ input }) =>
      input instanceof vscode.TabInputCustom && input.viewType === "waveWorkbench.viewer" ? [input.uri.fsPath] : []);
    const group = groups.find(group => waveFiles(group).includes(capture.filename)) ??
      groups.find(group => waveFiles(group).some(captureFor));
    // A debug stop can reveal the HDL source after the waveform opens.
    await vscode.commands.executeCommand(
      "vscode.openWith", vscode.Uri.file(capture.filename), "waveWorkbench.viewer",
      { viewColumn: group?.viewColumn ?? vscode.ViewColumn.Beside, preserveFocus, preview: false },
    );
  }

  async function openLiveWaveEditor(location?: "editor" | "docked") {
    const source = liveWave.source;
    if (source && "readAfter" in source) return openVcsCaptureEditor(source, location);
    const session = latestSimulation;
    if (!session) throw Error("Start a Wave Workbench simulation first.");
    if (liveCapture?.session !== session)
      liveCapture = createLiveCapture(session, location === "docked");
    await openCaptureEditor(liveCapture, location !== undefined);
  }

  const captureFor = (filename: string) =>
    liveCapture?.filename === filename ? liveCapture :
      [...vcsWavePasses.values()].find(pass => pass.capture?.filename === filename)?.capture;

  async function openVcsCaptureEditor(
    source = liveDebugger?.sequenceFieldWave,
    location?: "editor" | "docked",
  ) {
    if (!source) throw Error("The live VCS waveform is unavailable.");
    const entry = vcsWavePasses.get(source);
    if (!entry) throw Error("The VCS waveform pass is unavailable.");
    entry.capture ??= createLiveCapture(source, location === "docked", "Live VCS Signals and Fields - Pass " + source.pass + ".vcd");
    await openCaptureEditor(entry.capture, location !== undefined);
  }

  function stopLiveTrace(session: LiveTraceSession) {
    session.dispose();
    if (liveTrace === session) liveTrace = undefined;
  }

  function replaceLiveTrace(previous: LiveTraceSession, next: LiveTraceSession) {
    if (liveTrace !== previous) throw Error("The live simulation changed during replay.");
    liveTrace = latestSimulation = next;
    clearTraceContinuation("live");
    bindSamplingWave(next);
  }

  function reverseSession(allowReplay = false) {
    const session = vscode.debug.activeDebugSession;
    if (allowReplay && session?.type === liveDebugType && session.configuration.reverseReplay === true)
      return session;
    if (session?.type !== liveDebugType || session.configuration.backend !== "vcs-ucli")
      throw Error("Launch a Wave Workbench session with the vcs-ucli backend first.");
    return session;
  }

  function sequenceThreadItems(events: readonly UvmSequenceThreadEvent[]) {
    return events.map(row => ({
      label: row.tick + " × " + row.scale + " · " + row.name + " · " + row.phase,
      description: "Thread " + row.thread,
      detail: "Object " + row.object + " · Pass " + row.pass,
      row,
    }));
  }

  function factoryHistoryItems(events: readonly UvmFactoryCreationEvent[]) {
    return events.slice().reverse().map(entry => ({
      label: entry.instancePath || entry.type || entry.requestedType || entry.resolvedType || "(unnamed)",
      description: entry.outcome === "null" ? "Returned null · " + (entry.requestedType || entry.resolvedType || "(type unavailable)")
        : entry.type + " #" + entry.id,
      detail: [entry.tick + " × " + entry.scale, uvmFactoryCreationMethods[entry.method],
        entry.factory, "Pass " + entry.pass].filter(Boolean).join(" · "),
      entry,
    }));
  }

  function factorySourceActions(entry: UvmFactoryCreationEvent) {
    return [
      ...(entry.callSite ? [{ label: "Open creation call", location: entry.callSite }] : []),
      { label: "Open return statement", location: entry.source },
    ];
  }

  async function openFactoryCreationSource(location: UvmFactorySourceLocation, file = location.file) {
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const position = new vscode.Position(location.line - 1, 0);
    await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position) });
  }

  async function chooseUvmFactoryCreationBreakpoint(session: vscode.DebugSession) {
    const target = await vscode.window.showQuickPick(Object.entries(uvmFactoryCreationMethods).map(([method, label]) => ({
      label, method,
    })), { title: "Set one-shot UVM factory breakpoint" });
    if (!target || vscode.debug.activeDebugSession !== session) return;
    const name = await vscode.window.showInputBox({
      title: target.label, placeHolder: "Leave empty to stop on the next matching creation",
      prompt: "Exact factory instance name",
      validateInput: value => !value || /^[\w$.\[\]-]{1,256}$/.test(value) ? undefined : "Enter an exact instance name.",
    });
    if (name === undefined || vscode.debug.activeDebugSession !== session) return;
    const { id } = await session.customRequest("waveSetVcsUvmFactoryCreationBreakpoint", {
      method: target.method, ...(name && { name }),
    });
    void vscode.window.showInformationMessage("Factory breakpoint #" + id + " set. Continue the simulation to hit it.");
  }

  async function captureVcsObjectTracks(
    session: vscode.DebugSession,
    selection: { path?: string; variablesReference?: number; parentReference?: number;
      memberPath?: string; watchExpression?: string },
    isCurrent: () => boolean,
  ) {
    const { path, member, tracks, pause, truncated, identity, fixedOnly } =
      await session.customRequest("waveVcsDiscoverObjectTracks", selection) as {
        path: string; member?: string; tracks: { path: string; kind: string; range?: [number, number] }[];
        pause: number; truncated: boolean; identity?: string; fixedOnly: boolean;
      };
    if (!isCurrent()) return;
    const picked = member ? [{ path: member, trackType: tracks[0]?.range ? "packed" : "snapshot" }] : await vscode.window.showQuickPick(
      tracks.flatMap(track => [
        { label: track.path, path: track.path, description: track.range ? "[" + track.range.join(":") + "]" :
          track.path === path ? "Object snapshot" : track.kind, trackType: track.range ? "packed" : "snapshot" },
        ...(track.kind === "CLASS" ? [{ label: track.path + " · Object reference", path: track.path,
          description: "VCS pointer value", trackType: "reference" }] : []),
      ]),
      { canPickMany: true, ignoreFocusOut: true, title: "VCS object waveform tracks",
        placeHolder: truncated ? "Partial list. Select the tracks to sample." : "Select object snapshots, references, or members." },
    );
    if (!picked?.length || !isCurrent()) return;
    let binding = fixedOnly ? identity : undefined;
    if (!fixedOnly && identity) {
      const mode = await vscode.window.showQuickPick([
        { label: "Follow handle" },
        { label: "Keep selected object", description: identity, identity },
      ], { title: "Object waveform binding" });
      if (!mode || !isCurrent()) return;
      binding = mode.identity;
    }
    const result = await session.customRequest("waveVcsCaptureObjectTracks", {
      ...selection, pause, identity: binding,
      elements: picked.filter(item => item.trackType === "snapshot").map(item => item.path),
      references: picked.filter(item => item.trackType === "reference").map(item => item.path),
      packed: picked.filter(item => item.trackType === "packed").map(item => item.path),
    }) as { signals: string[] };
    return result.signals;
  }

  async function captureVcsWaveSignals(
    panelSource?: VcsSequenceFieldWave, debugSession?: vscode.DebugSession, selection?: LiveWaveSelection,
  ) {
    try {
      const session = debugSession ?? reverseSession();
      const sameSession = () => vscode.debug.activeDebugSession === session &&
        (!panelSource || (liveWave.source === panelSource && !panelSource.closed));
      if (!sameSession()) return;
      if (selection) {
        if ("browseObject" in selection)
          return await captureVcsObjectTracks(session, { path: selection.browseObject }, sameSession);
        if ("browseCollection" in selection) {
          const picked = await pickVcsCollectionElements(session, selection.browseCollection, sameSession);
          if (!picked?.length || !sameSession()) return;
          const result = await session.customRequest("waveVcsCaptureCollectionElements", {
            elements: picked, observation: "statements",
          }) as { signals: string[] };
          return result.signals;
        }
        if ("signalsOf" in selection && selection.depth === undefined) {
          const depth = await vscode.window.showInputBox({
            title: "VCS hierarchy capture depth",
            prompt: "Enter 1 for the selected instance, 2 to include its children, or 0 for all levels.",
            value: "1",
            validateInput: value => /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
              ? undefined : "Enter a nonnegative integer.",
          });
          if (depth === undefined || !sameSession()) return;
          const options: { label: string; category: LiveCaptureCategory }[] = [
            { label: "Packed multidimensional arrays", category: "packedmda" },
            { label: "Memories and unpacked arrays", category: "mda" },
            { label: "Structure and union members", category: "struct" },
          ];
          const extra = await vscode.window.showQuickPick(options, {
            title: "Additional VCS waveform data categories", canPickMany: true,
            placeHolder: "Press Enter for ordinary signals, or select additional categories",
          });
          if (!extra || !sameSession()) return;
          selection = { signalsOf: selection.signalsOf, depth: Number(depth), categories: extra.map(item => item.category) };
        }
        const reply = await session.customRequest("waveVcsCaptureWaveSignals", selection) as { signals: string[] };
        return reply.signals;
      }
      const viewer = panelSource ? undefined : getCurrent();
      const view = viewer && await viewer.ui("clipContext") as { selected: Signal[] } | undefined;
      const suggested = view?.selected.filter(signal => signal.supported && signal.scope &&
        !signal.scope.startsWith("uvm_sequences.") && !signal.definition)
        .slice(0, 16).map(signal => signal.scope + "." + signal.name.replace(/\s*\[-?\d+\s*:\s*-?\d+\]$/, ""));
      const input = await vscode.window.showInputBox({
        title: "VCS design signals to capture",
        prompt: "Enter comma-separated, fully qualified VCS signal or member paths.",
        value: suggested?.join(", "),
      });
      if (!input?.trim() || !sameSession()) return;
      const { signals } = await session.customRequest("waveVcsCaptureWaveSignals", {
        signals: input.split(",").map(name => name.trim()),
      }) as { signals: string[] };
      if (!panelSource && sameSession()) await openVcsCaptureEditor();
      return signals;
    } catch (error) { report(error); }
  }

  async function pickVcsCollectionElements(session: vscode.DebugSession, path: string, isCurrent: () => boolean) {
    const { tracks, keysUnavailable, truncated } = await session.customRequest(
      "waveVcsDiscoverCollectionElements", { path },
    ) as { tracks: { path: string; kind: string }[]; keysUnavailable: boolean; truncated: boolean };
    if (!isCurrent()) return;
    if (!tracks.length) {
      void vscode.window.showInformationMessage(keysUnavailable
        ? "This VCS build requires the Workbench VPI library to list associative keys. You can enter a known key in the source-line sampling command."
        : "This collection has no visible elements at the current pause.");
      return;
    }
    const picked = await vscode.window.showQuickPick(
      tracks.map(track => ({ label: track.path, description: track.kind })),
      { canPickMany: true, ignoreFocusOut: true, title: "VCS collection elements and members",
        placeHolder: truncated ? "Partial list. Enter an element path to browse additional members." :
          "Select collection elements or members." },
    );
    return picked?.map(track => track.label);
  }

  async function vcsWaveSignalList(action: "load" | "save", sourceId?: string) {
    try {
      const session = reverseSession();
      const source = liveDebugger?.sequenceFieldWave;
      if (sourceId !== undefined && sourceId !== source?.id)
        throw Error("Open the current VCS waveform pass before saving its signal list.");
      const isCurrent = () => vscode.debug.activeDebugSession === session &&
        source === liveDebugger?.sequenceFieldWave && !source?.closed;
      const filters = { "nWave signal list": ["rc"] };
      if (action === "save") {
        const { signals, omitted } = await session.customRequest("waveVcsWaveSignalList") as {
          signals: string[]; omitted: number;
        };
        const capture = source && vcsWavePasses.get(source)?.capture;
        const view = await capture?.readSignalListView?.();
        const saved = capture && view
          ? liveSignalListFromView(capture, view, signals)
          : { signals, omitted, layout: source?.signalLayout };
        const data = writeVcsWaveSignalList(saved.signals, saved.layout);
        if (!isCurrent()) return;
        const uri = await vscode.window.showSaveDialog({
          filters, saveLabel: "Save signal list",
          defaultUri: session.workspaceFolder && vscode.Uri.joinPath(session.workspaceFolder.uri, "signals.rc"),
        });
        if (!uri || !isCurrent()) return;
        await vscode.workspace.fs.writeFile(uri, Buffer.from(data));
        if (saved.omitted)
          void vscode.window.showInformationMessage(
            `Saved ${saved.signals.length} design signal paths. ${saved.omitted} rows or channels require separate selection.`,
          );
        return;
      }
      const [uri] = (await vscode.window.showOpenDialog({
        filters, openLabel: "Load signal list", canSelectMany: false,
      })) ?? [];
      if (!uri || !isCurrent()) return;
      const data = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
      if (!isCurrent()) return;
      const { signals, skipped, unmatched } = await session.customRequest("waveVcsLoadWaveSignalList", {
        source: data,
      }) as { signals: string[]; skipped: number[]; unmatched: string[] };
      const wave = liveDebugger?.sequenceFieldWave;
      if (vscode.debug.activeDebugSession === session && wave && !wave.closed) {
        await liveWave.revealSignals(wave, signals);
        showLiveWave();
      }
      if (skipped.length)
        void vscode.window.showWarningMessage(
          `Loaded ${signals.length} signals. Unsupported signal rows at lines ${skipped.slice(0, 12).join(", ")}${skipped.length > 12 ? ", …" : ""}.`,
        );
      if (unmatched.length)
        void vscode.window.showWarningMessage("No VCS signals match " + unmatched.slice(0, 8).join(", ") +
          (unmatched.length > 8 ? ", …" : "") + ".");
    } catch (error) { report(error); }
  }

  async function captureVcsSourceSignal() {
    try {
      const session = reverseSession();
      const wave = liveWave.source;
      const editor = vscode.window.activeTextEditor;
      if (!editor || !wave || !("readAfter" in wave) || wave.closed) return;
      const range = editor.selection.isEmpty
        ? editor.document.getWordRangeAtPosition(editor.selection.active, /[A-Za-z_$][\w$]*/)
        : editor.selection;
      const selector = range && editor.document.getText(range).trim();
      if (!selector || !vcsDesignScope.test(selector))
        throw Error("Select an HDL signal name or fully qualified signal path.");
      let signal = selector;
      if (!vcsDesignSignal.test(selector)) {
        let scope: string | undefined;
        for (;;) {
          if (vscode.debug.activeDebugSession !== session || liveWave.source !== wave || wave.closed) return;
          const design = await session.customRequest("waveVcsBrowseDesign", { scope }) as LiveDesignScope;
          const local = scope ? scope + "." + selector : undefined;
          const present = design.signals.some(({ path }) => path === local || path === local?.replace(/\[-?\d+\]$/, ""));
          const choice = await vscode.window.showQuickPick([
            ...(local && present ? [{ label: local, signal: local, scope }] : []),
            ...design.scopes.map(({ path, kind }) => ({ label: path, description: kind, scope: path, signal: undefined })),
            ...(scope ? [{ label: "Go to parent instance", scope: scope.includes(".") ? scope.slice(0, scope.lastIndexOf(".")) : undefined,
              signal: undefined }] : []),
          ], { title: "Select the live instance of " + selector });
          if (!choice) return;
          if (choice.signal) {
            signal = choice.signal;
            break;
          }
          scope = choice.scope;
        }
      }
      const signals = await captureVcsWaveSignals(wave, session, { signals: [signal] });
      if (signals) await liveWave.revealSignals(wave, signals);
    } catch (error) { report(error); }
  }

  async function openSolverMacroProject(session: vscode.DebugSession) {
    const root = session.workspaceFolder?.uri.fsPath ?? workspace ?? process.cwd();
    const { breakpointProject, program } = session.configuration;
    if (typeof breakpointProject === "string") {
      const waveProject = await readWaveProject(path.resolve(root, breakpointProject));
      if (waveProject?.traceProject === null) return;
      if (waveProject?.traceProject)
        return (await openSimulationTrace(waveProject.traceProject)).session;
    }
    if (typeof program !== "string") return;
    const executable = await realpath(path.resolve(root, program));
    const rebuild = await discoverVcsRebuild(executable + ".daidir");
    if (rebuild) return (await openSimulationTrace(rebuild)).session;
  }

  async function changeVcsHdlValue(useSource = false, selection?: {
    sessionId?: string;
    container?: { variablesReference?: number };
    variable?: { evaluateName?: string; name?: string; memoryReference?: string };
    expression?: string;
  }) {
    try {
      const session = reverseSession();
      const wave = liveWave.source;
      const editor = vscode.window.activeTextEditor;
      let suggested: string | undefined;
      if (!selection && useSource && editor) {
        const range = editor.selection.isEmpty ? editor.document.getWordRangeAtPosition(editor.selection.active) : editor.selection;
        if (range) suggested = editor.document.getText(range).trim();
        if (suggested && !vcsWaveSignalPath(suggested)) {
          const scope = await session.customRequest("waveVcsActiveHdlScope");
          if (scope?.path) suggested = scope.path + "." + suggested;
        }
      } else if (!selection && wave && "readAfter" in wave && !wave.closed) {
        const viewer = getCurrent();
        const view = viewer && await viewer.ui("clipContext") as { selected: Signal[] } | undefined;
        const selected = view?.selected[0];
        if (selected && !selected.definition) {
          const name = selected.scope + "." + selected.name.replace(/\s+(?=\[-?\d+:)/, "");
          suggested = vcsWaveSignalPath(name) ? name : undefined;
        }
      }
      const target = selection && selection.sessionId === session.id
        ? await session.customRequest("waveVcsHdlForceTarget", {
            path: selection.variable?.evaluateName ?? selection.expression ?? selection.variable?.name,
            parentReference: selection.container?.variablesReference,
            memoryReference: selection.variable?.memoryReference,
          }) as { path: string; pause: number; kind: string; value: string; names: string[] }
        : undefined;
      if (selection && !target) return;
      const input = target?.path ?? await vscode.window.showInputBox({
        title: "Change VCS HDL Signal Value",
        prompt: "Enter a fully qualified signal path.",
        value: suggested,
        ignoreFocusOut: true,
        validateInput: text => vcsWaveSignalPath(text.trim()) ? undefined : "Enter a fully qualified HDL signal path.",
      });
      if (input === undefined) return;
      const choices = [
        { label: "Freeze", mode: "freeze", detail: "Hold the signal at this value until released." },
        { label: "Deposit", mode: "deposit", detail: "Set the signal until its next driver update." },
        { label: "Release", mode: "release", detail: "Return control of the signal to its HDL drivers." },
        { label: "Clock", mode: "clock", detail: "Generate a repeating signal with a chosen period and duty cycle." },
        { label: "Timed Waveform", mode: "waveform", detail: "Apply a sequence of values at specific simulation times." },
      ] as const;
      const available = target && target.kind !== "integral" && target.kind !== "packed" ? choices.slice(0, 3) : choices;
      const choice = await vscode.window.showQuickPick(available, { title: "Change " + input.trim(), ignoreFocusOut: true });
      if (!choice) return;
      if (choice.mode === "clock" || choice.mode === "waveform") {
        const settings = choice.mode === "clock" ? await forceClockSettings() : await forceWaveformSettings();
        if (settings && vscode.debug.activeDebugSession === session)
          await session.customRequest("waveVcsForceHdlValue", { path: input.trim(), pause: target?.pause, ...settings });
        return;
      }
      const real = target?.kind === "real";
      const literalPrompt = real ? "Enter a finite real value." : target?.kind === "enum"
        ? "Enter a Verilog integral literal or a declared enum name." : "Enter a Verilog integral literal.";
      const value = choice.mode === "release" ? undefined : await vscode.window.showInputBox({
        title: choice.label + " Value",
        prompt: literalPrompt, value: target?.value,
        placeHolder: real ? "0.25" : "8'h2a",
        ignoreFocusOut: true,
        validateInput: text => {
          const literal = text.trim();
          const valid = real ? vcsDebugReal.test(literal) && Number.isFinite(Number(literal))
            : vcsForceValue.test(literal) || target?.names.includes(literal);
          if (!valid) return literalPrompt;
        },
      });
      if (choice.mode !== "release" && value === undefined) return;
      const timing = await vscode.window.showInputBox({
        title: choice.label + " Time",
        prompt: choice.mode === "release" ? "Enter a time with units. Prefix with + for a delay from this pause. Leave empty for now."
          : "Enter a start time and optional release time separated by a comma. Prefix a time with + for a delay from this pause.",
        placeHolder: choice.mode === "release" ? "+4 ns" : "+2 ns, +8 ns",
        ignoreFocusOut: true,
        validateInput: text => {
          const times = text.trim().split(",").map(time => time.trim());
          if (times.length > (choice.mode === "release" ? 1 : 2)) return "Enter one start time and at most one release time.";
          try {
            for (const time of times) if (time) parseForceTime(time);
          } catch (error) { return (error as Error).message; }
        },
      });
      if (timing === undefined || vscode.debug.activeDebugSession !== session) return;
      const [start, cancel] = timing.split(",").map(time => time.trim());
      await session.customRequest("waveVcsForceHdlValue", {
        path: input.trim(), mode: choice.mode, value: value?.trim(), pause: target?.pause,
        timeFs: start ? parseForceTime(start) : undefined, cancelFs: cancel ? parseForceTime(cancel) : undefined,
      });
    } catch (error) { report(error); }
  }

  function parseForceTime(text: string, delayAllowed = true) {
    if (!/^\+?\d{1,24}(?:\.\d{1,12})?\s*(?:fs|ps|ns|us|ms|s)$/i.test(text) ||
        (!delayAllowed && text.startsWith("+"))) throw Error("Use a nonnegative time with units, such as 8 ns.");
    const fs = parseTimeFs(text);
    return text.startsWith("+") ? "+" + fs : fs;
  }

  async function forceClockSettings(provider = "VCS") {
    const read = (text: string) => {
      const [cycle, dutyText, startValue, start, cancel, ...extra] = text.split(",").map(part => part.trim());
      const duty = /^(\d{1,3})(?:\.(\d{1,6}))?%$/.exec(dutyText ?? "");
      if (!cycle || !duty || (startValue !== "0" && startValue !== "1") || extra.length)
        throw Error("Enter a period or frequency, duty cycle, initial level 0 or 1, and optional start and release times.");
      const frequency = /^(\d{1,15})(?:\.(\d{1,9}))?\s*([kmg]?hz)$/i.exec(cycle);
      let periodFs = frequency ? 0n : BigInt(parseForceTime(cycle, false));
      if (frequency) {
        const [, integer, fraction = "", unit] = frequency;
        const scale = { hz: 1n, khz: 1000n, mhz: 1000000n, ghz: 1000000000n };
        const numerator = 10n ** BigInt(15 + fraction.length);
        const denominator = BigInt(integer + fraction) * scale[unit.toLowerCase() as keyof typeof scale];
        if (!denominator || numerator % denominator) throw Error("The frequency must give an integral femtosecond period.");
        periodFs = numerator / denominator;
      }
      const fraction = duty[2] ?? "";
      const denominator = 100n * 10n ** BigInt(fraction.length);
      const percent = BigInt(duty[1] + fraction);
      const high = periodFs * percent;
      if (periodFs <= 0n || percent <= 0n || percent >= denominator || high % denominator)
        throw Error("Choose a duty cycle between 0% and 100% that gives an integral femtosecond high time.");
      return { mode: "freeze", clock: { periodFs: String(periodFs), highFs: String(high / denominator), startValue },
        timeFs: start ? parseForceTime(start) : undefined, cancelFs: cancel ? parseForceTime(cancel) : undefined };
    };
    const input = await vscode.window.showInputBox({
      title: provider + " Clock Force", prompt: "Enter period or frequency, duty cycle, initial level, and optional start and release times. Prefix times with + for delays.",
      placeHolder: "250 MHz, 25%, 0, +2 ns, +18 ns", ignoreFocusOut: true,
      validateInput: value => {
        try { read(value); } catch (error) { return (error as Error).message; }
      },
    });
    if (input !== undefined) return read(input);
  }

  async function forceWaveformSettings(provider = "VCS", modeOverride?: "deposit" | "force") {
    const read = (text: string) => text.split(",").map(entry => {
      const match = /^\s*(\S+)\s*@\s*(.+?)\s*$/.exec(entry);
      if (!match || !(modeOverride ? /^[01]+$/ : vcsForceValue).test(match[1]))
        throw Error("Enter each value followed by @ and a time, such as 1 @ +2 ns.");
      return { value: match[1], timeFs: parseForceTime(match[2]) };
    });
    const input = await vscode.window.showInputBox({
      title: provider + " Force Waveform Values", prompt: "Enter comma-separated values and times. Prefix a time with + for a delay from this pause.",
      placeHolder: modeOverride ? "1010 @ +2 ns, 0011 @ +4 ns" : "4'b1010 @ +2 ns, 4'b0011 @ +4 ns",
      ignoreFocusOut: true,
      validateInput: value => {
        try { read(value); } catch (error) { return (error as Error).message; }
      },
    });
    if (input === undefined) return;
    const [first, ...points] = read(input);
    const mode = modeOverride ?? await vscode.window.showQuickPick(["Freeze", "Deposit"],
      { title: "VCS Force Waveform Mode", ignoreFocusOut: true });
    if (!mode) return;
    const timing = await vscode.window.showInputBox({
      title: provider + " Force Waveform Repeat and Release",
      prompt: modeOverride === "deposit" ? "Enter an optional repeat period and stop time separated by a comma."
        : "Enter an optional repeat period and release time separated by a comma. Prefix the release time with + for a delay.",
      placeHolder: "6 ns, +13 ns", ignoreFocusOut: true,
      validateInput: value => {
        const times = value.split(",").map(part => part.trim());
        if (times.length > 2) return "Enter at most one repeat period and one release time.";
        try {
          if (times[0]) parseForceTime(times[0], false);
          if (times[1]) parseForceTime(times[1]);
        } catch (error) { return (error as Error).message; }
      },
    });
    if (timing === undefined) return;
    const [repeat, cancel] = timing.split(",").map(part => part.trim());
    return { mode: mode.toLowerCase(), ...first, points,
      repeatFs: repeat ? parseForceTime(repeat, false) : undefined, cancelFs: cancel ? parseForceTime(cancel) : undefined };
  }

  async function findVcsHdlForces(useSource = false) {
    try {
      const session = reverseSession();
      const active = useSource ? await session.customRequest("waveVcsActiveHdlScope") : undefined;
      const input = await vscode.window.showInputBox({
        title: "Find Active VCS Forces", prompt: "Enter a scope and optional hierarchy depth. Leave empty to search all scopes.",
        placeHolder: "tb.dut, 1", value: active?.path, ignoreFocusOut: true,
        validateInput: value => {
          if (value.trim() && !/^[^,\s]+(?:\s*,\s*\d+)?$/.test(value.trim()))
            return "Enter a scope and an optional nonnegative hierarchy depth.";
        },
      });
      if (input === undefined || vscode.debug.activeDebugSession !== session) return;
      const [scope, depth] = input.split(",").map(part => part.trim());
      const adapter = liveDebugger;
      const query = () => session.customRequest("waveVcsFindHdlForces", {
        scope: scope || undefined, level: depth ? Number(depth) : undefined,
      }) as Thenable<{ output: string; timeFs: string; forces: VcsActiveForce[]; other: string[] }>;
      let result = await query();
      if (vscode.debug.activeDebugSession !== session) return;
      const title = "Active VCS Forces · " + (scope || "All scopes");
      const picker = vscode.window.createQuickPick<vscode.QuickPickItem & { report?: string }>();
      picker.title = title;
      picker.ignoreFocusOut = true;
      let matchCase = false;
      let running = false;
      let closed = false;
      let revision = 0;
      const save = { iconPath: new vscode.ThemeIcon("save"), tooltip: "Save visible forces" };
      const caseButton = { iconPath: new vscode.ThemeIcon("case-sensitive"), tooltip: "Match case" };
      picker.buttons = [caseButton, save];
      const render = () => {
        const filter = matchCase ? picker.value.trim() : picker.value.trim().toLowerCase();
        picker.items = [
          ...result.forces.map(force => ({ label: force.path, description: force.value + " · " + force.mode,
            detail: force.origin === "Design" ? "HDL design" : "External", report: force.report, alwaysShow: true })),
          ...result.other.map(report => ({ label: report, report, alwaysShow: true })),
        ].filter(item => (matchCase ? item.report : item.report.toLowerCase()).includes(filter));
        picker.title = title + " · " + result.timeFs + " fs";
        if (!picker.items.length) picker.items = [{ label: filter ? "No matching forces" : "No active forces", alwaysShow: true }];
        picker.placeholder = matchCase ? "Filter active forces (case sensitive)" : "Filter active forces";
      };
      const refresh = async () => {
        const current = ++revision;
        picker.busy = true;
        try {
          const snapshot = await query();
          if (closed || current !== revision) return;
          result = snapshot;
          render();
        } catch (error) {
          if (!closed && current === revision) report(error);
        } finally {
          if (!closed && current === revision) picker.busy = false;
        }
      };
      const subscription = adapter?.onDidSendMessage(message => {
        if (!("event" in message)) return;
        if (message.event === "continued") {
          running = true;
          revision++;
          picker.busy = true;
        } else if (message.event === "stopped") {
          running = false;
          void refresh();
        } else if (message.event === "terminated") picker.hide();
      });
      picker.onDidChangeValue(render);
      picker.onDidTriggerButton(async button => {
        if (button === caseButton) {
          matchCase = !matchCase;
          render();
        } else if (!running && !picker.busy) {
          try {
            const lines = picker.items.flatMap(item => item.report ? [item.report] : []);
            const uri = await vscode.window.showSaveDialog({ saveLabel: "Save active forces", filters: { Text: ["txt"] } });
            if (uri) await vscode.workspace.fs.writeFile(uri, Buffer.from(lines.length ? lines.join("\n") + "\n" : ""));
          } catch (error) { report(error); }
        }
      });
      picker.onDidHide(() => {
        closed = true;
        subscription?.dispose();
        picker.dispose();
      });
      render();
      picker.show();
    } catch (error) { report(error); }
  }

  context.subscriptions.push(
    ...[
      ["waveWorkbench.undoSimulation", "waveUndoSimulation"],
      ["waveWorkbench.redoSimulation", "waveRedoSimulation"],
      ["waveWorkbench.vcsStepIntoSolver", "waveVcsStepIntoSolver"],
    ].map(([command, request]) => vscode.commands.registerCommand(command, async () => {
      try {
        await reverseSession().customRequest(request);
      } catch (error) { report(error); }
    })),
    vscode.commands.registerCommand("waveWorkbench.vcsSolverExperiment", async () => {
      try {
        const session = reverseSession();
        const choice = await vscode.window.showQuickPick([
          { label: "Re-randomize", mode: "sample" },
          { label: "Disable constraint expression", mode: "disable" },
          { label: "Enable constraint expression", mode: "enable" },
          { label: "Add temporary constraint", mode: "add" },
          { label: "Remove temporary constraint", mode: "remove" },
          { label: "Re-randomize once", mode: "once" },
          { label: "Re-randomize with packed members", mode: "samplePacked" },
        ], { title: "VCS Constraint Solver" });
        if (!choice) return;
        if (choice.mode === "sample" || choice.mode === "samplePacked") {
          const samples = await vscode.window.showInputBox({ prompt: "Number of solver samples (2–1000)", value: "8",
            validateInput: value => /^(?:[2-9]|[1-9]\d{1,2}|1000)$/.test(value) ? undefined : "Enter 2–1000." });
          if (!samples) return;
          const object = choice.mode === "samplePacked" ? await vscode.window.showInputBox({
            prompt: "Hierarchical path of the class object being randomized",
            validateInput: value => /^[\w$.[\]-]+$/.test(value) ? undefined : "Enter a hierarchical object path.",
          }) : undefined;
          if (choice.mode === "samplePacked" && !object) return;
          if (vscode.debug.activeDebugSession === session) {
            const { distribution, original, revision, packedLayouts } =
              await session.customRequest("waveSolverRerandomize", { samples, object }) as
                { distribution: string; original: string; revision: number; packedLayouts?: SolverPackedLayout[] };
            if (vscode.debug.activeDebugSession === session)
              showSolverDistribution(vscode, distribution, original, samples, variable =>
                session.customRequest("waveSolverRelations", { revision, variable }),
                () => openSolverMacroProject(session), packedLayouts);
          }
          return;
        }
        if (choice.mode === "remove") {
          const { constraints } = await session.customRequest("waveSolverTemporaryConstraints") as
            { constraints: { block: string; object: string; expression: string }[] };
          if (!constraints.length) {
            void vscode.window.showInformationMessage("This session has no temporary constraints.");
            return;
          }
          const selected = await vscode.window.showQuickPick(constraints.map(({ block, object, expression }) => ({
            label: expression, description: object, block,
          })), { title: "Remove temporary VCS constraint" });
          if (selected && vscode.debug.activeDebugSession === session)
            await session.customRequest("waveSolverRemoveConstraint", { block: selected.block });
          return;
        }
        const object = await vscode.window.showInputBox({ prompt: choice.mode === "once"
          ? "Hierarchical path of the class object being randomized" : "Hierarchical class object path" });
        if (!object) return;
        if (choice.mode === "once") {
          if (vscode.debug.activeDebugSession === session) {
            const comparison: VcsSolverObjectComparison & { revision: number } =
              await session.customRequest("waveSolverRerandomizeOnce", { object });
            if (vscode.debug.activeDebugSession === session)
              showSolverObjectComparison(vscode, comparison, variable =>
                session.customRequest("waveSolverRelations", { revision: comparison.revision, variable }),
                () => openSolverMacroProject(session));
          }
          return;
        }
        if (choice.mode === "add") {
          const expression = await vscode.window.showInputBox({ prompt: "SystemVerilog constraint expression" });
          if (expression?.trim() && vscode.debug.activeDebugSession === session)
            await session.customRequest("waveSolverAddConstraint", { object, expression });
          return;
        }
        const block = await vscode.window.showInputBox({ prompt: "Constraint block name" });
        if (!block) return;
        const id = await vscode.window.showInputBox({ prompt: "VCS constraint expression ID" });
        if (id && vscode.debug.activeDebugSession === session)
          await session.customRequest("waveSolverConstraint", { mode: choice.mode, object, block, id });
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand(
      "waveWorkbench.reverseFromWaveform",
      async (point?: { tick?: WaveTick; signal?: Signal }) => {
        try {
          const session = reverseSession(true);
          const viewer = getCurrent();
          if (!viewer?.meta || ["frequency", "sweep"].includes(viewer.meta.axis ?? ""))
            throw Error("Open a time-domain waveform first.");
          const tick = parseWaveTick(point?.tick ?? (await viewer.ui("snapshot") as WaveState).cursorA);
          if (tick === undefined || tick < BigInt(viewer.meta.start) || tick > BigInt(viewer.meta.end))
            throw Error("Choose a time within the waveform's exact cursor range.");
          const scale = femtosecondsPerTick(viewer.meta.scale);
          const choices = [{ label: "Reverse to this time", request: "waveReverseToTime",
            args: { timeFs: String(BigInt(tick) * scale) } as Record<string, unknown> }];
          const signal = point?.signal;
          if (signal?.supported && !signal.real && !signal.id.startsWith("@") &&
              (signal.bitOffset === undefined || signal.packedRange)) {
            const name = signal.name.replace(/\s*\[-?\d+\s*:\s*-?\d+\]$/, "");
            const range = signal.packedRange;
            const index = range && signal.bitOffset !== undefined
              ? range[1] + Math.sign(range[0] - range[1]) * signal.bitOffset
              : undefined;
            const signalPath = [signal.scope, name].filter(Boolean).join(".") +
              (index === undefined ? "" : "[" + index + "]");
            const edges = [{ label: "Previous change of ", edge: "change" }];
            if (signal.width === 1)
              edges.push({ label: "Previous rising edge of ", edge: "rising" },
                { label: "Previous falling edge of ", edge: "falling" });
            for (const edge of edges)
              choices.push({ label: edge.label + signalPath, request: "waveReverseToSignal",
                args: session.configuration.reverseReplay
                  ? { signal: [signal.scope, name].filter(Boolean).join("."), edge: edge.edge, bitOffset: signal.bitOffset }
                  : { signal: signalPath, edge: edge.edge } });
          }
          const choice = await vscode.window.showQuickPick(choices, { title: "Reverse simulation from waveform" });
          if (!choice || vscode.debug.activeDebugSession !== session || viewer.disposed) return;
          const result = await session.customRequest(choice.request, choice.args) as { timeFs: string };
          const physical = BigInt(result.timeFs);
          const target = physical / scale;
          if (!viewer.disposed && physical % scale === 0n &&
              target >= BigInt(viewer.meta.start) && target <= BigInt(viewer.meta.end))
            await editWaveView(viewer, { action: "cursor", tick: String(target), reveal: true }, new AbortController().signal);
        } catch (error) {
          report(error);
        }
      },
    ),
    vscode.commands.registerCommand("waveWorkbench.reverseToSource", async () => {
      try {
        const session = reverseSession(true);
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.uri.scheme !== "file")
          throw Error("Choose an RTL or testbench source line.");
        await session.customRequest("waveReverseToSource", {
          path: editor.document.uri.fsPath, line: editor.selection.active.line + 1,
        });
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.reverseToObjectCreation", async () => {
      try {
        const session = reverseSession();
        const object = (await vscode.window.showInputBox({
          title: "VCS class variable path or object ID",
          prompt: "For an object ID, include the qualified class name and @number.",
        }))?.trim();
        if (!object || vscode.debug.activeDebugSession !== session) return;
        const path = await vscode.window.showInputBox({
          title: "VCS constructor name",
          prompt: "Leave blank to resolve the constructor from the selected object.",
        });
        if (path !== undefined && vscode.debug.activeDebugSession === session)
          await session.customRequest("waveReverseToObjectCreation", {
            path: path.trim() ? path : undefined,
            ...(/ @\d+$/.test(object) ? { objectId: object } : { objectPath: object }),
          });
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.reverseToSelectedObjectCreation", async (selection?: {
      sessionId?: string;
      container?: unknown;
      variable?: { evaluateName?: string; type?: string; variablesReference?: number };
    }) => {
      try {
        const session = reverseSession();
        const objectPath = selection?.variable?.evaluateName;
        if (!objectPath || selection?.sessionId !== session.id) return;
        const variablesReference = selection.variable?.variablesReference || undefined;
        await session.customRequest("waveReverseToObjectCreation", !selection.container && selection.variable?.type === "VCS object"
          ? { watchExpression: objectPath }
          : { objectPath, variablesReference });
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsDepositSelectedValue", async (selection?: {
      sessionId?: string;
      container?: { variablesReference?: number; expression?: string };
      variable?: { evaluateName?: string; name?: string };
      expression?: string;
    }) => {
      try {
        const session = reverseSession();
        if (selection && selection.sessionId !== session.id) return;
        const memberPath = selection?.variable?.evaluateName ?? selection?.variable?.name;
        const parentReference = selection?.container?.variablesReference;
        const watchParent = selection?.container?.expression;
        let watchExpression = selection?.expression ?? memberPath;
        if (!selection) {
          watchExpression = (await vscode.window.showInputBox({
            title: "Deposit VCS Value",
            prompt: "Enter the full HDL path of a scalar signal or variable.",
            ignoreFocusOut: true,
            validateInput: text => isVcsLiveSignal(text.trim()) ? undefined : "Enter a full HDL signal or array element path.",
          }))?.trim();
          if (!watchExpression || vscode.debug.activeDebugSession !== session) return;
          const result = await session.customRequest("evaluate", { expression: watchExpression, context: "watch" });
          if (!/^VCS (?:integral|enum|real|string|packed) value$/.test(result.type))
            throw Error("VCS could not read an editable scalar value at " + watchExpression + ".");
        }
        const target = parentReference || watchParent ? { parentReference, memberPath, watchParent }
          : { watchExpression };
        const info = await session.customRequest("waveVcsDepositDebugValue", target) as {
          path: string; value: string; pause: number; binding: string; kind: string; names: string[];
        };
        const value = await vscode.window.showInputBox({
          title: "Deposit VCS Value · " + info.path, value: info.value,
          prompt: "Enter the value to assign until the testbench writes it again.", ignoreFocusOut: true,
          validateInput: text => {
            const literal = text.trim();
            if (info.kind === "real") return vcsDebugReal.test(literal) && Number.isFinite(Number(literal))
              ? undefined : "Enter a finite real value.";
            if (info.kind === "string") return vcsDebugString.test(literal) ? undefined : "Enter a double-quoted string literal.";
            return vcsForceValue.test(literal) || info.names.includes(literal) ? undefined
              : "Enter a Verilog integral literal or a declared enum name.";
          },
        });
        if (value !== undefined && vscode.debug.activeDebugSession === session)
          await session.customRequest("waveVcsDepositDebugValue", {
            ...target, value: value.trim(), pause: info.pause, binding: info.binding,
          });
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsCaptureSelectedObject", async (selection?: {
      sessionId?: string;
      container?: { variablesReference?: number };
      variable?: { evaluateName?: string; variablesReference?: number };
    }) => {
      try {
        const session = reverseSession();
        const variable = selection?.variable;
        if (!variable || selection?.sessionId !== session.id) return;
        const current = () => vscode.debug.activeDebugSession === session;
        const selector = selection.container ? {
          variablesReference: variable.variablesReference,
          parentReference: selection.container.variablesReference,
          memberPath: variable.evaluateName,
        } : { watchExpression: variable.evaluateName };
        const signals = await captureVcsObjectTracks(session, selector, current);
        const wave = liveDebugger?.sequenceFieldWave;
        if (signals?.length && wave && current()) await liveWave.revealSignals(wave, signals);
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsGoToDeclaration", async (selection?: {
      sessionId?: string;
      classDeclaration?: boolean;
      container?: { variablesReference?: number; expression?: string };
      variable?: { evaluateName?: string; variablesReference?: number };
    }) => {
      try {
        const session = reverseSession();
        const memberPath = selection?.variable?.evaluateName;
        const reference = selection?.variable?.variablesReference;
        if ((!memberPath && !reference) || selection?.sessionId !== session.id) return;
        const result = await session.customRequest("waveVcsDeclaration", selection.container ? {
          memberPath,
          classDeclaration: selection.classDeclaration,
          variablesReference: reference || selection.container.variablesReference,
          watchExpression: selection.container.expression,
        } : { watchExpression: memberPath?.trim() }) as { file: string; line: number; className?: string };
        const root = session.workspaceFolder?.uri.fsPath ?? workspace ?? process.cwd();
        const projectPath = session.configuration.breakpointProject;
        const project = typeof projectPath === "string" ? await readWaveProject(path.resolve(root, projectPath)) : undefined;
        const settings = vscode.workspace.getConfiguration("waveWorkbench", session.workspaceFolder?.uri);
        const file = resolveBoundSource(result.file, root, project?.rtlBinding, settings.get("sourcePathMappings"));
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        let position = new vscode.Position(result.line - 1, 0);
        if (result.className) {
          const constructorStart = document.offsetAt(new vscode.Position(result.line - 1, 0));
          const source = codeOnly(document.getText()).slice(0, constructorStart);
          const declaration = [...source.matchAll(/\b(?:(typedef)\s+class\b|class\s+(?:(?:automatic|static)\s+)?([\w$]+)|endclass\b)/g)];
          const classes: { name: string; offset: number }[] = [];
          for (const match of declaration) {
            if (match[2]) classes.push({ name: match[2], offset: match.index! });
            else if (!match[1]) classes.pop();
          }
          const declared = classes.at(-1);
          if (declared?.name !== result.className.split("#")[0])
            throw Error("The base class definition could not be located in " + file + ".");
          position = document.positionAt(declared.offset);
        }
        if (session !== vscode.debug.activeDebugSession) return;
        await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position) });
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsToggleInheritedMembers", async () => {
      try {
        await reverseSession().customRequest("waveVcsToggleInheritedMembers");
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsBrowseObjects", async () => {
      try {
        const session = reverseSession();
        type Handle = { path: string; type: string; state: string; identity?: string; reference: number };
        type View = { scope?: string; reference?: number; label: string };
        const views: View[] = [{ label: "Design root" }];
        const known = new Map<string, Handle>();
        const openedScopes = new Set<string>();
        let pause: number | undefined;
        while (views.length && vscode.debug.activeDebugSession === session) {
          const view = views.at(-1)!;
          const result = await session.customRequest("waveVcsBrowseObjects", {
            scope: view.scope, variablesReference: view.reference,
          }) as {
            scopes: { path: string; type: string }[]; objects: Handle[];
            tick: string; scale: string; pause: number; canReverse: boolean; truncated: boolean; unavailable: number;
          };
          if (pause !== result.pause) known.clear();
          pause = result.pause;
          for (const handle of result.objects) known.set(handle.path, handle);
          const selected = await vscode.window.showQuickPick([
            ...result.scopes.map(scope => ({ label: scope.path, description: scope.type, scope: scope.path })),
            ...result.objects.map(handle => ({
              label: handle.path,
              description: handle.identity ?? (handle.state === "null" ? handle.type + " · null" : handle.type + " · identity unavailable"),
              handle,
            })),
            { label: "Open Scope…", openScope: true },
            ...(views.length > 1 ? [{ label: "$(arrow-left) Back", back: true }] : []),
          ], {
            title: "VCS Objects · " + view.label + " · " + result.tick + " × " + result.scale,
            matchOnDescription: true,
            placeHolder: [
              result.truncated && "VCS limited the results. Open a smaller scope to inspect it.",
              result.unavailable > 0 && result.unavailable + " collection lookups unavailable",
            ].filter(Boolean).join(" · ") || undefined,
          });
          if (!selected || vscode.debug.activeDebugSession !== session) return;
          if ("back" in selected) views.pop();
          if ("scope" in selected) views.push({ label: selected.scope, scope: selected.scope });
          if ("openScope" in selected) {
            const scope = (await vscode.window.showInputBox({ title: "VCS scope or package name" }))?.trim();
            if (scope) {
              views.push({ label: scope, scope });
              openedScopes.add(scope);
            }
          }
          if (!("handle" in selected)) continue;
          const handle = selected.handle;
          const aliases = handle.identity ? [...known.values()].filter(row =>
            row.identity === handle.identity && row.path !== handle.path,
          ) : [];
          const next = await vscode.window.showQuickPick([
            ...(handle.state === "live" ? [{ label: "Browse Member Handles", members: true }] : []),
            ...(handle.state === "live" ? [{ label: "Add to Live Waveform…", capture: true }] : []),
            { label: "Go to Declaration", declaration: handle },
            ...aliases.map(alias => ({ label: alias.path, description: "Reference to the same object", declaration: alias })),
            ...(handle.identity ? [{ label: "Find Object References", scan: true }] : []),
            ...(handle.state === "live" && result.canReverse ? [{ label: "Go to Object Creation", reverse: true }] : []),
            { label: "$(arrow-left) Back" },
          ], { title: handle.path, placeHolder: handle.identity ?? handle.type });
          if (!next || vscode.debug.activeDebugSession !== session) return;
          if ("members" in next) views.push({ label: handle.path, reference: handle.reference });
          if ("capture" in next) {
            const current = () => vscode.debug.activeDebugSession === session;
            const signals = await captureVcsObjectTracks(session, { variablesReference: handle.reference }, current);
            const wave = liveDebugger?.sequenceFieldWave;
            if (signals?.length && wave && current()) await liveWave.revealSignals(wave, signals);
            return;
          }
          let declaration = "declaration" in next ? next.declaration : undefined;
          if ("scan" in next) {
            const scan = await vscode.window.withProgress({
              location: vscode.ProgressLocation.Window, title: "Finding VCS object references",
            }, async () => session.customRequest("waveVcsObjectReferences", {
              variablesReference: handle.reference, scopes: [...openedScopes],
            })) as {
              identity: string; inspected: number; truncated: boolean; unavailable: number;
              references: { path: string; reference: number; thread?: number }[];
            };
            if (vscode.debug.activeDebugSession !== session) return;
            const coverage = [
              scan.inspected + " scopes and objects inspected",
              scan.truncated ? "limit reached" : "",
              scan.unavailable ? scan.unavailable + " unavailable" : "",
            ].filter(Boolean).join(" · ");
            const reference = await vscode.window.showQuickPick(
              scan.references.map(row => ({
                label: row.path,
                description: row.thread === undefined ? undefined : "VCS thread " + row.thread,
                reference: row,
              })),
              { title: "VCS Object References · " + scan.identity, placeHolder: coverage },
            );
            if (reference) {
              declaration = { ...handle, ...reference.reference };
            }
          }
          if (declaration) {
            await vscode.commands.executeCommand("waveWorkbench.vcsGoToDeclaration", {
              sessionId: session.id, container: {},
              variable: { evaluateName: declaration.path, variablesReference: declaration.reference },
            });
            return;
          }
          if ("reverse" in next) {
            await session.customRequest("waveReverseToObjectCreation", {
              objectPath: handle.path, variablesReference: handle.reference,
            });
            return;
          }
        }
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.exportLiveOutput", async () => {
      try {
        const session = vscode.debug.activeDebugSession;
        if (session?.type !== liveDebugType || !liveTrace?.status().capabilities.bufferedOutput)
          throw Error("Launch or attach to a Verilator harness with buffered output.");
        const output = await vscode.window.showSaveDialog({
          title: "Export Buffered Simulation Output",
          defaultUri: vscode.Uri.file(path.join(workspace ?? process.cwd(), "simulation.out")),
        });
        if (!output || vscode.debug.activeDebugSession !== session) return;
        await session.customRequest("waveExportLiveOutput", { path: output.fsPath });
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.saveLiveCheckpoint", async () => {
      try {
        const session = vscode.debug.activeDebugSession;
        const useVcs = session?.configuration.backend === "vcs-ucli";
        if (session?.type !== liveDebugType || (!useVcs && !liveTrace?.status().capabilities.persistentCheckpoints))
          throw Error("Launch or attach to a checkpoint-capable simulation.");
        const directory = await vscode.window.showSaveDialog({
          title: useVcs ? "Save VCS checkpoint to a new directory" : "Save Verilator checkpoint to a new directory",
          saveLabel: "Save Checkpoint",
          defaultUri: vscode.Uri.file(path.join(workspace ?? process.cwd(),
            useVcs ? "simulation.wwvcscheckpoint" : "simulation.wwcheckpoint")),
        });
        if (!directory || vscode.debug.activeDebugSession !== session) return;
        const saved = await session.customRequest("waveSaveCheckpoint", { path: directory.fsPath }) as
          { path: string; tick: string; scale: string };
        void vscode.window.showInformationMessage(`Saved checkpoint at ${saved.tick} × ${saved.scale}`);
      } catch (error) { report(error); }
    }),
    vscode.commands.registerCommand("waveWorkbench.vcsDebugCheckpoints", async () => {
      try {
        const session = reverseSession();
        const rows: { label: string; id?: string }[] = [{ label: "Create checkpoint…" }];
        const { output } = await session.customRequest("waveCheckpoints") as { output: string };
        for (const match of output.matchAll(/^\s*(\d+):\s*(Time\s*:.*)$/gm))
          rows.push({ label: match[2], id: match[1] });
        const choice = await vscode.window.showQuickPick(rows, { title: "VCS simulation checkpoints" });
        if (!choice || vscode.debug.activeDebugSession !== session) return;
        if (choice.id) await session.customRequest("waveRestoreCheckpoint", { checkpoint: choice.id });
        else {
          const label = await vscode.window.showInputBox({ title: "Checkpoint description", value: "Wave Workbench" });
          if (label !== undefined && vscode.debug.activeDebugSession === session)
            await session.customRequest("waveCheckpoint", { label });
        }
      } catch (error) { report(error); }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      "waveWorkbench.vcsNativeDebug",
      async () => {
        try {
          if (!vscode.workspace.isTrusted)
            throw Error("Launching a simulation requires a trusted workspace.");
          if (!vcsUcli.status().active) {
            const program = (
              await vscode.window.showOpenDialog({
                title: "Select a VCS simv executable",
              })
            )?.[0]?.fsPath;
            if (!program) return;
            const mode = await vscode.window.showQuickPick(
              ["Statement debug", "Statement debug with reverse execution"],
              { title: "VCS native debug mode" },
            );
            if (!mode) return;
            await vcsUcli.invoke(
              { action: "open", program, reverse: mode.includes("reverse") },
              AbortSignal.timeout(30000),
            );
          }
          const capabilities = vcsUcli.status();
          const items = [
            {
              label: "Run for time",
              action: "run",
              field: "duration",
              prompt: "Duration such as 10ns",
            },
            {
              label: "Break at task",
              action: "atTask",
              field: "path",
              prompt: "Task or function in the design",
              supported: capabilities.breakpoints,
            },
            { label: "Step statement", action: "step", supported: capabilities.statementStep },
            { label: "List simulator threads", action: "threads", supported: capabilities.threads },
            {
              label: "Select thread",
              action: "thread",
              field: "thread",
              prompt: "Simulator thread ID",
              supported: capabilities.threads,
            },
            { label: "Show call stack", action: "stack", supported: capabilities.stack },
            {
              label: "Show frame variables",
              action: "variables",
              field: "frame",
              prompt: "Frame ID. Leave empty for current frame.",
              supported: capabilities.variables,
            },
            {
              label: "Read signal or variable",
              action: "get",
              field: "path",
              prompt: "Fully qualified object path",
              supported: capabilities.objects,
            },
            {
              label: "Inspect a SystemVerilog object",
              action: "object",
              field: "path",
              prompt: "Fully qualified class variable path",
              supported: capabilities.objects,
            },
            {
              label: "Step into constraint solver",
              action: "stepSolver",
              supported: capabilities.solver,
            },
            {
              label: "Show solver call site",
              action: "solverLocation",
              supported: capabilities.solverActive,
            },
            {
              label: "Show solver problem statistics",
              action: "solverStats",
              supported: capabilities.solverActive,
            },
            { label: "Show inconsistent constraints", action: "solverInconsistent", supported: capabilities.solverActive },
            { label: "Show inconsistent variables", action: "solverVariables", supported: capabilities.solverActive },
            ...(capabilities.reverseStep
              ? [{ label: "Reverse statement step", action: "reverseStep" }]
              : []),
            ...(capabilities.checkpoint
              ? [
                  {
                    label: "Create checkpoint",
                    action: "checkpoint",
                    field: "label",
                    prompt: "Checkpoint description",
                  },
                  { label: "List checkpoints", action: "checkpoints" },
                  {
                    label: "Restore checkpoint",
                    action: "rewind",
                    field: "checkpoint",
                    prompt: "Checkpoint ID",
                  },
                ]
              : []),
            { label: "Close VCS native debug", action: "close" },
          ];
          const choice = await vscode.window.showQuickPick(items.filter(
            ({ supported }) => supported !== false,
          ), {
            title: "VCS native debug",
          });
          if (!choice) return;
          const input = choice.field
            ? await vscode.window.showInputBox({ prompt: choice.prompt })
            : undefined;
          if (choice.field && input === undefined) return;
          const result = await vcsUcli.invoke(
            {
              action: choice.action,
              ...(choice.field && input ? { [choice.field]: input } : {}),
            },
            AbortSignal.timeout(30000),
          );
          if ("output" in result) {
            output.appendLine("VCS UCLI · " + choice.label);
            if (result.output) output.appendLine(result.output);
            if ("location" in result && result.location)
              output.appendLine(result.location);
            output.show(true);
          }
        } catch (error) {
          report(error);
        }
      },
    ),
    vscode.commands.registerCommand("waveWorkbench.captureVcsWaveSignals", () => captureVcsWaveSignals()),
    vscode.commands.registerCommand("waveWorkbench.loadVcsWaveSignalList", () => vcsWaveSignalList("load")),
    vscode.commands.registerCommand("waveWorkbench.saveVcsWaveSignalList",
      (sourceId?: string) => vcsWaveSignalList("save", sourceId)),
    vscode.commands.registerCommand("waveWorkbench.captureVcsSourceSignal", captureVcsSourceSignal),
    vscode.commands.registerCommand("waveWorkbench.changeVcsHdlValue", () => changeVcsHdlValue()),
    vscode.commands.registerCommand("waveWorkbench.changeVcsSourceValue", () => changeVcsHdlValue(true)),
    vscode.commands.registerCommand("waveWorkbench.changeVcsSelectedHdlValue",
      selection => { if (selection) return changeVcsHdlValue(false, selection); }),
    vscode.commands.registerCommand("waveWorkbench.findVcsHdlForces", () => findVcsHdlForces()),
    vscode.commands.registerCommand("waveWorkbench.findVcsSourceForces", () => findVcsHdlForces(true)),
    ...(["captureVcsCollectionElements", "browseVcsCollectionElements"] as const).map(command =>
      vscode.commands.registerCommand("waveWorkbench." + command, async () => {
      try {
        const session = reverseSession();
        const editor = vscode.window.activeTextEditor;
        const browse = command === "browseVcsCollectionElements";
        const elements = await vscode.window.showInputBox({
          title: browse ? "VCS collection to browse" : "VCS collection element paths",
          prompt: browse ? "Enter a qualified collection or element path." :
            "Enter a qualified element or member path, or a JSON array of paths.",
          ignoreFocusOut: true,
        });
        if (!elements?.trim()) return;
        const paths = elements.trim();
        let selected: string[];
        if (browse) {
          const picked = await pickVcsCollectionElements(session, paths, () => vscode.debug.activeDebugSession === session);
          if (!picked?.length) return;
          selected = picked;
          const mode = await vscode.window.showQuickPick(
            ["Automatic statement sampling", "Sample at specified source lines"],
            { title: "VCS collection sampling", ignoreFocusOut: true },
          );
          if (!mode || vscode.debug.activeDebugSession !== session) return;
          if (mode === "Automatic statement sampling") {
            await session.customRequest("waveVcsCaptureCollectionElements", {
              elements: selected, observation: "statements",
            });
            if (vscode.debug.activeDebugSession === session) await openVcsCaptureEditor();
            return;
          }
        } else {
          selected = paths.startsWith("[") ? JSON.parse(paths) : [paths];
        }
        const file = editor?.document.uri.scheme === "file" ? editor.document.uri :
          (await vscode.window.showOpenDialog({ title: "Select the compiled SystemVerilog source" }))?.[0];
        if (!file) return;
        const lines = await vscode.window.showInputBox({
          title: "VCS collection observation lines",
          prompt: "Enter comma-separated executable lines reached after the writes to observe.",
          ignoreFocusOut: true,
          value: editor ? String(editor.selection.active.line + 1) : "",
          validateInput: value => /^\s*[1-9]\d*(?:\s*,\s*[1-9]\d*)*\s*$/.test(value)
            ? undefined : "Enter positive line numbers.",
        });
        if (!lines || vscode.debug.activeDebugSession !== session) return;
        await session.customRequest("waveVcsCaptureCollectionElements", {
          elements: selected,
          sampleAt: lines.split(",").map(line => ({ file: file.fsPath, line: Number(line) })),
        });
        if (vscode.debug.activeDebugSession === session) await openVcsCaptureEditor();
      } catch (error) {
        report(error);
      }
    })),
    vscode.commands.registerCommand(
      "waveWorkbench.showVcsWavePasses",
      async () => {
        try {
          const passes = [...vcsWavePasses].filter(([wave]) => wave.sampleCount).reverse().map(([wave, entry]) => {
            const { state, snapshot } = wave.status();
            return {
              label: entry.session + " · Pass " + wave.pass,
              description: state,
              detail: wave.readAfter(0, 1)[0]?.tick + "–" + snapshot.tick + " × " + snapshot.scale,
              wave,
            };
          });
          if (!passes.length) throw Error("Start a VCS waveform capture first.");
          const item = await vscode.window.showQuickPick(passes, { title: "VCS waveform passes" });
          if (item) await openVcsCaptureEditor(item.wave);
        } catch (error) {
          report(error);
        }
      },
    ),
    vscode.commands.registerCommand(
      "waveWorkbench.saveLiveEvidence",
      async (specified?: {
        project: vscode.Uri;
        waveform?: vscode.Uri;
        execution?: vscode.Uri;
      }) => {
        try {
          const filenameInView = getCurrent()?.uri.fsPath;
          const currentCapture = filenameInView && captureFor(filenameInView);
          const session = (currentCapture ? currentCapture.session : undefined) ?? liveWave.source;
          if (!session) throw Error("Start a simulation first.");
          const filename =
            specified?.project?.fsPath ??
            (
              await vscode.window.showSaveDialog({
                filters: { "Wave project": ["waveproj"] },
              })
            )?.fsPath;
          if (!filename) return;
          const projectFile = /\.waveproj$/i.test(filename)
            ? filename
            : filename + ".waveproj";
          const simulatorWaveform = specified
            ? specified.waveform?.fsPath
            : (
                await vscode.window.showOpenDialog({
                  title: "Select the simulator dump from this run, or skip",
                  filters: { Waveform: ["vcd", "fst", "fsdb"] },
                })
              )?.[0]?.fsPath;
          const executionRecording = specified
            ? specified.execution?.fsPath
            : (
                await vscode.window.showOpenDialog({
                  title: "Select this run's execution recording, or skip",
                  filters: { Recording: ["jsonl"] },
                })
              )?.[0]?.fsPath;
          const samples = projectFile.replace(/\.waveproj$/i, ".samples.vcd");
          const evidence = await exportLiveCapture(
            session,
            samples,
            AbortSignal.timeout(300000),
          );
          try {
            const chosen = Object.keys(evidence.sampleStarts).map(
              (path, index) => {
                const full = liveWaveSignalPath(session, path);
                const boundary = full.lastIndexOf(".");
                return {
                  id: String(index),
                  scope: full.substring(0, boundary),
                  name: full.substring(boundary + 1),
                };
              },
            );
            const start = Number(evidence.start),
              end = Number(evidence.end);
            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end))
              throw Error(
                "This capture exceeds the waveform viewer's exact cursor range.",
              );
            await saveWaveProject(
              projectFile,
              samples,
              {
                chosen,
                start: start === end && evidence.timing === "ordered-vcs-changes" ? 0 : start,
                end,
                cursorA: end,
                cursorB: null,
                markers: [],
                radix: "hex",
                displayScale: null,
                displayFactor: 1,
                groupOrder: [],
                activeGroup: "",
                collapsedGroups: [],
                expandedBuses: [],
                signalFilter: "",
                virtualDefinitions: [],
              },
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              {
                ...evidence,
                simulatorWaveform,
                executionRecording,
              },
            );
          } catch (error) {
            await rm(samples, { force: true });
            throw error;
          }
          await vscode.commands.executeCommand(
            "waveWorkbench.openProject",
            vscode.Uri.file(projectFile),
          );
        } catch (error) {
          report(error);
        }
      },
    ),
    vscode.commands.registerCommand(
      "waveWorkbench.showLiveEvidence",
      async () => {
        const evidence = getCurrent()?.document.liveEvidence;
        if (!evidence)
          return void vscode.window.showInformationMessage(
            "Open a saved live evidence project.",
          );
        const [waveformSummary, recordingSummary] =
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: "Reading simulation evidence",
              cancellable: true,
            },
            async (_, token) => {
              const controller = new AbortController();
              const cancel = token.onCancellationRequested(() =>
                controller.abort(),
              );
              try {
                const operation = AbortSignal.any([
                  controller.signal,
                  AbortSignal.timeout(30000),
                ]);
                return await Promise.all([
                  evidence.simulatorWaveform &&
                    simulatorWaveSummary(
                      context,
                      vscode.workspace.getConfiguration(
                        "waveWorkbench",
                        vscode.Uri.file(evidence.simulatorWaveform),
                      ),
                      evidence.simulatorWaveform,
                      operation,
                      (line) => output.append(line),
                    ).catch(
                      (error) =>
                        "Waveform metadata unavailable · " + String(error),
                    ),
                  evidence.executionRecording &&
                    executionRecordingSummary(
                      evidence.executionRecording,
                      operation,
                    ).catch(
                      (error) =>
                        "Execution metadata unavailable · " + String(error),
                    ),
                ]);
              } finally {
                cancel.dispose();
              }
            },
          );
        const entries = [
          {
            label: evidence.timing === "ordered-vcs-changes"
              ? "Ordered VCS value changes" : "Live samples at end of time slot",
            detail:
              evidence.start + "–" + evidence.end + " × " + evidence.scale +
              (evidence.partial ? " · Partial capture" : ""),
          },
          ...Object.entries(evidence.sourceObservations ?? {}).map(([path, points]) => ({
            label: path,
            description: "Sampled at source lines",
            detail: points.map(({ file, line }) => file + ":" + line).join(", "),
          })),
          ...Object.entries(evidence.statementObservations ?? {}).map(([path, scope]) => ({
            label: path,
            description: "Sampled at VCS statements and time-slot ends",
            detail: scope,
          })),
          ...(evidence.simulatorWaveform
            ? [
                {
                  label: "Simulator waveform",
                  description: waveformSummary,
                  detail: evidence.simulatorWaveform,
                  action: () =>
                    vscode.commands.executeCommand(
                      "waveWorkbench.open",
                      vscode.Uri.file(evidence.simulatorWaveform!),
                    ),
                },
              ]
            : []),
          ...(evidence.executionRecording
            ? [
                {
                  label: "Execution recording",
                  description: recordingSummary,
                  detail: evidence.executionRecording,
                  action: async () =>
                    vscode.window.showTextDocument(
                      await vscode.workspace.openTextDocument(
                        evidence.executionRecording!,
                      ),
                    ),
                },
              ]
            : []),
          ...Object.entries(evidence.sampleStarts).map(([name, tick]) => ({
            label: name,
            detail: "Sampled from tick " + tick,
          })),
        ];
        const chosen = await vscode.window.showQuickPick(entries, {
          title: "Simulation evidence",
        });
        if (chosen && "action" in chosen) await chosen.action();
      },
    ),
    vscode.debug.registerDebugConfigurationProvider(liveDebugType, {
      resolveDebugConfiguration(_folder, configuration) {
        return {
          ...configuration,
          ...(configuration.backend === "vcs-ucli" && {
            waveformView: configuration.waveformView ?? "panel",
          }),
          internalConsoleOptions:
            configuration.internalConsoleOptions ?? "neverOpen",
        };
      },
    }),
    vscode.debug.registerDebugAdapterDescriptorFactory(liveDebugType, {
      createDebugAdapterDescriptor(debugSession) {
        if (liveDebugger || debugAutomation.attached)
          throw Error("A Wave Workbench RTL debugger is already active.");
        const view = debugSession.configuration.waveformView;
        const fullEditor = view === "editor" || view === "docked";
        const adapter = new LiveDebugAdapter(vscode, {
          root:
            debugSession.workspaceFolder?.uri.fsPath ??
            workspace ??
            process.cwd(),
          active: () => liveTrace,
          canLaunchNative: () => vscode.workspace.isTrusted &&
            !launchingSimulation && !simulationIsActive(liveTrace),
          takeVcsRestartState: () => {
            const pending = vcsRestart;
            vcsRestart = undefined;
            if (pending?.sessionId === debugSession.id) return pending.state;
          },
          captureVcsRestartLayout: async state => {
            const wave = adapter.sequenceFieldWave;
            const capture = wave && vcsWavePasses.get(wave)?.capture;
            if (!capture) return state;
            try {
              const view = await capture.readSignalListView?.();
              if (!view) return state;
              const { signals, layout, hidden } = liveSignalListFromView(capture, view, state.paths);
              return { ...state, paths: [...new Set([...state.paths, ...signals])],
                layout: { ...layout, hidden }, layoutFromViewer: true };
            } catch (error) {
              output.appendLine("VCS restart waveform layout: " + String(error));
              return state;
            }
          },
          saveVcsRestartState: state => {
            vcsRestart = state && { sessionId: debugSession.id, state };
          },
          vcsWaveCaptureChanged: (wave, reveal) => {
            vcsWavePasses.set(wave, { session: debugSession.name });
            liveWave.setSession(wave, selection => captureVcsWaveSignals(wave, debugSession, selection),
              scope => debugSession.customRequest("waveVcsBrowseDesign", { scope }) as Thenable<LiveDesignScope>);
            if (reveal) {
              if (fullEditor && wave.sampleCount) void openVcsCaptureEditor(wave, view).catch(report);
              else if (wave.signalLayout)
                void liveWave.revealSignals(wave, Object.keys(wave.status().snapshot.values)).catch(report);
              else showLiveWave();
            }
          },
          start: async (...args) => {
            if (
              liveTrace &&
              ["running", "stepping", "paused"].includes(
                liveTrace.status().state,
              )
            )
              throw Error(
                "Attach to the active simulation or stop it before launching another.",
              );
            const session = await trackTask("启动 RTL 调试", args[0], () =>
              LiveTraceSession.start(...args),
            );
            if (
              liveDebugger !== adapter ||
              (liveTrace &&
                ["running", "stepping", "paused"].includes(
                  liveTrace.status().state,
                ))
            ) {
              session.dispose();
              throw Error(
                "The live simulation or debugger changed during launch.",
              );
            }
            return useLiveTrace(session, !fullEditor);
          },
          stop: stopLiveTrace,
          replace: (previous, next) => {
            if (liveDebugger !== adapter) throw Error("The debugger changed during replay.");
            replaceLiveTrace(previous, next);
            if (fullEditor) void openLiveWaveEditor(view).catch(report);
          },
          showWave: fullEditor
            ? () => void openLiveWaveEditor(view).catch(report)
            : showLiveWave,
          release: () => {
            if (liveDebugger === adapter) liveDebugger = undefined;
          },
        });
        liveDebugger = adapter;
        return new vscode.DebugAdapterInlineImplementation(adapter);
      },
    }),
    vscode.commands.registerCommand(
      "waveWorkbench.debugLiveTrace",
      async () => {
        if (!liveTrace)
          return report(
            Error("Start a Wave Workbench live simulation before attaching."),
          );
        await vscode.debug.startDebugging(
          vscode.workspace.workspaceFolders?.[0],
          {
            type: liveDebugType,
            request: "attach",
            name: "Wave Workbench RTL",
          },
        );
      },
    ),
  );

  async function startLiveTrace(
    selected?: vscode.Uri,
    vcs?: {
      signals?: readonly string[];
      recording?: vscode.Uri;
      statementScopes?: readonly string[];
    },
    launch?: LiveLaunchOptions,
  ) {
    try {
      const executable =
        selected ??
        (
          await vscode.window.showOpenDialog({
            title: vcs
              ? "Select a VCS simv executable"
              : "Select a live simulation harness",
            canSelectMany: false,
          })
        )?.[0];
      if (!executable) return;
      if (
        executable.scheme !== "file" ||
        (vcs?.recording && vcs.recording.scheme !== "file")
      )
        throw Error("Select a local simulation executable and recording path.");
      let options: Parameters<typeof LiveTraceSession.start>[3];
      if (vcs) {
        const paths = (input: string) =>
          input
            .trim()
            .split(/[\s,]+/)
            .filter(Boolean);
        const signals =
          vcs.signals ??
          (await vscode.window.showInputBox({
            prompt:
              `Enter up to ${maxVcsWatches} fully qualified VCS signal paths, including the clock for clock stepping`,
            placeHolder: "tb.clk, tb.dut.q",
            validateInput: (input) => {
              const signals = paths(input);
              if (
                !signals.length ||
                signals.length > maxVcsWatches ||
                !signals.every(isVcsLiveSignal)
              )
                return `Enter 1–${maxVcsWatches} fully qualified signal paths.`;
            },
          }));
        if (signals === undefined) return;
        let statementScopes = vcs.statementScopes;
        if (!vcs.signals && !statementScopes) {
          const input = await vscode.window.showInputBox({
            prompt:
              "Module instance paths for assignment entry events. Leave blank for value changes only.",
            placeHolder: "tb.dut",
            validateInput: (value) => {
              const scopes = paths(value);
              if (
                scopes.length > 16 ||
                scopes.some((scope) => !isVcsLiveSignal(scope + ".x"))
              )
                return "Enter up to 16 module instance paths.";
            },
          });
          if (input === undefined) return;
          statementScopes = paths(input);
        }
        options = {
          signals: typeof signals === "string" ? paths(signals) : signals,
          recording: vcs.recording?.fsPath,
          statementScopes,
        };
      }
      if (launch === undefined && selected === undefined) {
        const input = await vscode.window.showInputBox({
          prompt:
            "Simulation launch options in JSON. Leave blank for the default working directory and no arguments.",
          placeHolder:
            '{"workingDirectory":".","plusargs":["+ENABLE"],"stimulusFiles":["stimulus.hex"]}',
          validateInput: (value) => {
            if (!value.trim()) return;
            try {
              parseLiveLaunch(JSON.parse(value));
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          },
        });
        if (input === undefined) return;
        if (input.trim()) launch = parseLiveLaunch(JSON.parse(input));
      }
      const session = await LiveTraceSession.start(
        executable.fsPath,
        path.dirname(executable.fsPath),
        (message) => output.appendLine(message),
        options,
        launch,
      );
      useLiveTrace(session);
      const { state, snapshot } = session.status();
      vscode.window.showInformationMessage(
        "Live trace " + state + " at tick " + snapshot?.tick,
      );
    } catch (error) {
      report(error);
    }
  }
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "waveWorkbench.startLiveTrace",
      (selected?: vscode.Uri, launch?: LiveLaunchOptions) =>
        startLiveTrace(selected, undefined, launch),
    ),
    vscode.commands.registerCommand(
      "waveWorkbench.startVcsLiveTrace",
      (
        selected?: vscode.Uri,
        signals?: readonly string[],
        recording?: vscode.Uri,
        statementScopes?: readonly string[],
        launch?: LiveLaunchOptions,
      ) =>
        startLiveTrace(
          selected,
          { signals, recording, statementScopes },
          launch,
        ),
    ),
    vscode.commands.registerCommand(
      "waveWorkbench.traceLiveSignal",
      async (
        selected?: string,
        recording?: vscode.Uri,
        action: boolean | "report" = false,
      ) => {
        const session = latestSimulation;
        const viewer = getCurrent();
        try {
          if (!session) throw Error("Start a live simulation harness first.");
          if (!viewer) throw Error("Open the reference waveform first.");
          const signal =
            selected ??
            (await vscode.window.showQuickPick(
              Object.keys(session.status().snapshot?.values ?? {}),
              { placeHolder: "Choose a sampled live signal" },
            ));
          if (!signal || latestSimulation !== session || viewer.disposed)
            return;
          const { capabilities } = session.status();
          if (
            !selected &&
            (capabilities.statementBreakpoints ||
              capabilities.valueChangeEvents)
          ) {
            const choice = await vscode.window.showQuickPick([
              "Use live samples",
              "Use live samples and an execution recording",
            ]);
            if (!choice) return;
            if (choice === "Use live samples and an execution recording") {
              recording = (
                await vscode.window.showOpenDialog({
                  title: "Choose the corresponding execution recording",
                  filters: { "Execution recording": ["jsonl"] },
                  defaultUri: vscode.Uri.file(path.dirname(viewer.uri.fsPath)),
                })
              )?.[0];
              if (!recording) return;
            }
          }
          if (latestSimulation === session && !viewer.disposed)
            await showSignalTrace(
              viewer,
              signal,
              action === "report" ? "liveReport" : "live",
              undefined,
              recording?.fsPath,
              undefined,
              action === true,
            );
        } catch (error) {
          report(error);
        }
      },
    ),
    vscode.commands.registerCommand(
      "waveWorkbench.traceLiveReport",
      (selected?: string, recording?: vscode.Uri) =>
        vscode.commands.executeCommand(
          "waveWorkbench.traceLiveSignal",
          selected,
          recording,
          "report",
        ),
    ),
    vscode.commands.registerCommand(
      "waveWorkbench.traceLiveContinuations",
      (selected?: string, recording?: vscode.Uri) =>
        vscode.commands.executeCommand(
          "waveWorkbench.traceLiveSignal",
          selected,
          recording,
          true,
        ),
    ),
    vscode.commands.registerCommand(
      "waveWorkbench.addLiveSampleSignal",
      async (selected?: string) => {
        try {
          const session = liveTrace;
          if (!session) throw Error("Start a live simulation first.");
          if (!session.status().capabilities.dynamicSampling)
            throw Error("This simulation provider cannot add sampled signals.");
          if (session.status().state !== "paused")
            throw Error("Pause the simulation before adding a sampled signal.");
          const viewer = getCurrent();
          let signal = selected;
          const scope = viewer?.selectedScope;
          if (
            !signal &&
            scope &&
            session.status().capabilities.sampleCatalogue
          ) {
            const candidates = await session.availableSampleSignals(scope);
            if (candidates.length) {
              const pick = await vscode.window.showQuickPick(
                [
                  { label: "Enter a signal path…", signal: undefined },
                  ...candidates.map((name) => ({ label: name, signal: name })),
                ],
                { title: "Add a sampled signal in " + scope },
              );
              if (!pick) return;
              signal = pick.signal;
            }
          }
          signal ??= await vscode.window.showInputBox({
            title: "Add live sampled signal",
            prompt: "Fully qualified VCS signal path",
            placeHolder: "tb.dut.signal",
          });
          if (!signal?.trim() || liveTrace !== session) return;
          signal = signal.trim();
          const status = await session.addSampleSignal(signal);
          void vscode.window.showInformationMessage(
            signal +
              " is sampled from tick " +
              status.sampleStarts[signal] +
              ".",
          );
          return [signal];
        } catch (error) {
          report(error);
        }
      },
    ),
    vscode.commands.registerCommand(
      "waveWorkbench.controlLiveTrace",
      async () => {
        const session = liveTrace;
        if (!session)
          return report(Error("Start a live simulation harness first."));
        try {
          const choice = await vscode.window.showQuickPick([
            "Status",
            "Pause",
            "Resume",
            "Step Clock",
            ...(session.status().capabilities.dynamicSampling &&
            session.status().state === "paused"
              ? ["Add Sampled Signal"]
              : []),
            "Set Breakpoint",
            ...(session.status().capabilities.statementBreakpoints
              ? ["Set Statement Breakpoint"]
              : []),
            "Stop",
          ]);
          if (!choice) return;
          if (choice === "Pause") await session.pause();
          if (choice === "Resume") session.resume();
          if (choice === "Add Sampled Signal")
            await vscode.commands.executeCommand(
              "waveWorkbench.addLiveSampleSignal",
            );
          if (choice === "Step Clock") {
            const clock = await vscode.window.showQuickPick(
              Object.keys(session.status().snapshot?.values ?? {}),
            );
            if (clock) await session.stepClock(clock, 1);
          }
          if (choice === "Set Breakpoint") {
            const signal = await vscode.window.showQuickPick(
              Object.keys(session.status().snapshot?.values ?? {}),
            );
            const value =
              signal &&
              (await vscode.window.showInputBox({
                prompt: "Breakpoint value in binary",
              }));
            if (signal && value) session.setBreakpoint({ signal, value });
          }
          if (choice === "Set Statement Breakpoint") {
            const instance = await vscode.window.showInputBox({
              prompt: "Recorded RTL instance path",
            });
            const statementId =
              instance?.trim() &&
              (await vscode.window.showInputBox({
                prompt: "Recorded statement ID",
              }));
            if (instance?.trim() && statementId?.trim()) {
              const {
                statementEventKinds: supported,
                nbaCommitEvents,
                modportCommitEvents,
                blockingCommitEvents,
              } = session.status().capabilities;
              const selected = await vscode.window.showQuickPick(
                (
                  [
                    {
                      label: "Assignment entry",
                      eventKind: "assignment-entered",
                    },
                    {
                      label: "Assignment evaluation",
                      eventKind: "assignment-evaluated",
                    },
                    {
                      label: "Assignment commit",
                      eventKind: "assignment-committed",
                    },
                    {
                      label: "Simulator commit",
                      eventKind: "assignment-committed",
                      timing: "simulator-commit",
                    },
                    {
                      label: "NBA superseded",
                      eventKind: "assignment-superseded",
                    },
                    { label: "Branch taken", eventKind: "branch-taken" },
                  ] as const
                ).filter(
                  (option) =>
                    supported.includes(option.eventKind) &&
                    (!("timing" in option) ||
                      nbaCommitEvents ||
                      modportCommitEvents ||
                      blockingCommitEvents),
                ),
              );
              if (!selected) return;
              session.setBreakpoint({
                instance: instance.trim(),
                statementId: statementId.trim(),
                eventKind: selected.eventKind,
                ...("timing" in selected ? { timing: selected.timing } : {}),
              });
            }
          }
          if (choice === "Stop") {
            stopLiveTrace(session);
            return;
          }
          const document = await vscode.workspace.openTextDocument({
            language: "json",
            content: JSON.stringify(session.status(), null, 2),
          });
          await vscode.window.showTextDocument(document);
        } catch (error) {
          report(error);
        }
      },
    ),
    {
      dispose() {
        liveTrace?.dispose();
      },
    },
  );

  async function handleTool(
    name: string,
    args: Record<string, unknown>,
    operation: AbortSignal,
  ) {
    if (name === "wave_vcs_ucli") {
      if ((args.action === "open" || args.action === "openFailure") && !vscode.workspace.isTrusted)
        throw Error("Launching a simulation requires a trusted workspace.");
      if (args.action === "openFailure")
        return openRegressionVcsFailure(vcsUcli, workspace ?? process.cwd(), args, operation);
      return vcsUcli.invoke(args, operation);
    }
    if (name === "wave_live_start") {
      if (!vscode.workspace.isTrusted)
        throw Error("Launching a simulation requires a trusted workspace.");
      if (launchingSimulation || simulationIsActive(liveTrace))
        throw Error("Stop the active simulation before starting another.");
      launchingSimulation = true;
      try {
        const session = await launchSimulation(
          workspace,
          args,
          (message) => output.appendLine(message),
          operation,
        );
        if (simulationIsActive(liveTrace)) {
          session.dispose();
          session.disposeWaveHistory();
          throw Error("The active simulation changed during launch.");
        }
        return useLiveTrace(session).status();
      } finally {
        launchingSimulation = false;
      }
    }
    if (name === "wave_debug_request") {
      if (liveDebugger)
        throw Error(
          "Detach the VS Code debugger before opening an automation debug session.",
        );
      return debugAutomation.request(args, operation);
    }
    if (name === "wave_live_debug") {
      if (args.show !== true) {
        if (liveDebugger)
          throw Error(
            "Detach the VS Code debugger before opening an automation debug session.",
          );
        return debugAutomation.attachOrDetach(args, operation);
      }
      if (args.action === "attach") {
        if (!simulationIsActive(liveTrace))
          throw Error("Start a live simulation harness first.");
        return {
          attached: await vscode.debug.startDebugging(
            vscode.workspace.workspaceFolders?.[0],
            {
              ...(args.configuration as Record<string, unknown>),
              type: liveDebugType,
              request: "attach",
              name: "Wave Workbench RTL",
              program: undefined,
            },
          ),
        };
      }
      if (vscode.debug.activeDebugSession?.type === liveDebugType) {
        await vscode.debug.stopDebugging(vscode.debug.activeDebugSession);
        return { attached: false };
      }
      throw Error("No active VS Code Wave Workbench debugger to detach.");
    }
    if (
      name === "wave_live_status" ||
      name === "wave_live_control" ||
      name === "wave_live_history" ||
      name === "wave_live_stop"
    ) {
      operation.throwIfAborted();
      const session = latestSimulation;
      if (!session) throw Error("Start a live simulation harness first.");
      if (name === "wave_live_status") return session.status();
      if (name === "wave_live_history")
        return simulationHistory(session, args, operation);
      if (name === "wave_live_stop") {
        stopLiveTrace(session);
        return session.status();
      }
      return controlSimulation(session, args, operation);
    }
  }

  return {
    captureFor,
    getLatest: () => liveTrace ?? latestSimulation,
    handleTool,
  };
}
