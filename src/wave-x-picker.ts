// SPDX-License-Identifier: MPL-2.0

import { basename, dirname } from "node:path";
import type * as vscode from "vscode";
import { resolveCallbackSource } from "./rtl-project-binding";
import { label } from "./shared/signals";
import type { Signal } from "./shared/protocol";
import { cursorRange, parseWaveTick, type WaveTick } from "./shared/wave-tick";
import type { Viewer } from "./viewer";
import type { GetLiveTrace } from "./wave-analysis-types";
import type { GetViewer } from "./wave-extension-types";
import { orderedWaveEvents } from "./wave-find-event";
import { traceableLiveSnapshot } from "./wave-live-tools";
import { liveSlotChanges } from "./wave-live-x";
import type { createWaveSchematics } from "./wave-schematics";
import type { createWaveTraceView } from "./wave-trace-view";
import { editWaveView } from "./wave-view-tools";
import { xCauseOrderLabel, xCauseReasonLabel, type contentionByTimeRange, type XCausePage } from "./wave-x-causes";
import { driveLabel, inputDelayLabel } from "./trace-driver-changes";

type VSCodeApi = typeof vscode;
type Row = XCausePage["causes"][number];
type Occurrence = { signal: string; tick: string; changeOrder?: number };
type Item = vscode.QuickPickItem & { cause?: Row; action?: "more" | "recording" };
type Sampling = XCausePage["sampling"];

export function traceFaninButton(vscode: VSCodeApi) {
  return { iconPath: new vscode.ThemeIcon("list-tree"), tooltip: "Add fan-in signals to waveform" };
}

export function pickTraceResult<T extends vscode.QuickPickItem>(
  vscode: VSCodeApi, items: T[], title: string, placeholder?: string,
) {
  return new Promise<{ item: T; button?: vscode.QuickInputButton } | undefined>(resolve => {
    const menu = vscode.window.createQuickPick<T>();
    menu.title = title;
    menu.placeholder = placeholder;
    // The waveform webview can reclaim focus just as a recording dialog or
    // progress notification closes. Keep the scan results until accepted or Esc.
    menu.ignoreFocusOut = true;
    menu.matchOnDescription = true;
    menu.matchOnDetail = true;
    menu.items = items;
    menu.onDidAccept(() => {
      const item = menu.selectedItems[0];
      if (item) resolve({ item });
      menu.hide();
    });
    menu.onDidTriggerItemButton(({ item, button }) => {
      resolve({ item, button });
      menu.hide();
    });
    menu.onDidHide(() => {
      resolve(undefined);
      menu.dispose();
    });
    menu.show();
  });
}

function driverDetail({ continuousDrivers, driverDelta, driverInputs, switchInputs }: Row, limit = 4) {
  if (!continuousDrivers) return;
  const items = driverDelta?.changes ?? continuousDrivers.map((_, index) => ({ index, before: undefined }));
  const details = items.slice(0, limit).map(({ index, before }) => {
    const driver = continuousDrivers[index];
    const input = driverInputs?.find(item => item.driverIndex === index);
    return [
      driver.port ?? driver.primitive ?? driver.net,
      `${basename(driver.file)}:${driver.line} = ${driveLabel(driver, before)}`,
      input && `${input.signal} ${input.before} → ${input.value} @${input.tick}`,
      input && inputDelayLabel(input),
    ].filter(Boolean).join(" · ");
  });
  for (const input of switchInputs?.slice(0, limit) ?? [])
    details.push(`${input.signal} ${input.before} → ${input.value} @${input.tick} · ${inputDelayLabel(input)}`);
  return details.join(" · ");
}

function sourceSites(cause: Row) {
  const sites = new Map<string, { file: string; line: number; change?: string }>();
  if (cause.releaseEntry) {
    const { file, line, ordinal } = cause.releaseEntry;
    sites.set(`${file}:${line}`, { file, line, change: `release #${ordinal}` });
  }
  if (cause.precedingForce) {
    const { file, line, ordinal, tick } = cause.precedingForce;
    sites.set(`${file}:${line}`, { file, line, change: `force #${ordinal} @${tick}` });
  }
  for (const { index, before } of cause.driverDelta?.changes ?? []) {
    const driver = cause.continuousDrivers![index];
    const { file, line } = driver;
    sites.set(`${file}:${line}`, { file, line, change: driveLabel(driver, before) });
  }
  for (const site of [
    cause.sameValueForce, cause.sameValueAssignment, cause.forceEntry,
    ...cause.continuousDrivers ?? [], ...cause.switchRoutes ?? [],
  ]) {
    if (site?.file && site.line && !sites.has(`${site.file}:${site.line}`))
      sites.set(`${site.file}:${site.line}`, { file: site.file, line: site.line });
  }
  return [...sites.values()];
}

function hasSource(cause: Row) {
  return !!sourceSites(cause).length || !!cause.possibleAssignment?.uri.startsWith("file:");
}

async function openSource(vscode: VSCodeApi, viewer: Viewer, cause: Row, recording?: string) {
  const mappings = vscode.workspace.getConfiguration("waveWorkbench", viewer.uri)
    .get<Record<string, string>>("sourcePathMappings");
  const project = viewer.document.traceProject;
  const directory = project && "workingDirectory" in project ? project.workingDirectory : dirname(recording ?? viewer.uri.fsPath);
  const sources = sourceSites(cause).map(({ file, line, change }) => {
    const path = resolveCallbackSource(file, directory, viewer.kdb?.path, viewer.document.rtlBinding, mappings);
    const label = [`${basename(file)}:${line}`, change].filter(Boolean).join(" · ");
    return { label, detail: path ?? file, line, uri: path && vscode.Uri.file(path) };
  });
  for (const { signal, matchingWrite } of [...cause.driverInputs ?? [], ...cause.switchInputs ?? []]) {
    if (!matchingWrite?.uri.startsWith("file:")) continue;
    const { line } = matchingWrite;
    const uri = vscode.Uri.parse(matchingWrite.uri);
    const match = "initialOffsetFs" in matchingWrite ? "Matching initial write" :
      `Statement #${matchingWrite.entryOrdinal} · input callback #${matchingWrite.valueChangeOrdinal}`;
    sources.push({ label: `${basename(uri.fsPath)}:${line} · ${signal} · ${match}`, detail: uri.fsPath, line, uri });
  }
  if (cause.possibleAssignment?.uri.startsWith("file:")) {
    const { uri, line } = cause.possibleAssignment;
    const file = vscode.Uri.parse(uri);
    sources.push({ label: `${basename(file.fsPath)}:${line} · Matching RTL assignment`, detail: file.fsPath, line, uri: file });
  }
  const site = sources.length === 1 ? sources[0] : await vscode.window.showQuickPick(sources, {
    title: `${cause.signal} @ ${cause.tick} · Select RTL source`,
  });
  if (!site || viewer.disposed) return;
  if (!site.uri) throw Error(`No local source path for ${site.detail}.`);
  const position = new vscode.Position(site.line - 1, 0);
  await vscode.window.showTextDocument(site.uri, { selection: new vscode.Range(position, position) });
}

export function createXTraceCommands(vscode: VSCodeApi, {
  getCurrent, getLive, traceXCauses, traceContentionRange, addTraceResultFanin, showSignalTrace, showContentionSchematic,
}: {
  getCurrent: GetViewer;
  getLive: GetLiveTrace;
  traceXCauses: (viewer: Viewer, args: Record<string, unknown>, operation: AbortSignal) => Promise<XCausePage>;
  traceContentionRange: (viewer: Viewer, args: Record<string, unknown>, operation: AbortSignal) =>
    ReturnType<typeof contentionByTimeRange>;
  addTraceResultFanin: (viewer: Viewer, title: string, target: string, position: Pick<Occurrence, "tick" | "changeOrder">,
    executionLog?: string, liveSessionId?: string) => Promise<void>;
  showSignalTrace: ReturnType<typeof createWaveTraceView>["showSignalTrace"];
  showContentionSchematic: ReturnType<typeof createWaveSchematics>["showContentionSchematic"];
}) {
  function traceButtons() {
    return {
      fanin: traceFaninButton(vscode),
      source: { iconPath: new vscode.ThemeIcon("go-to-file"), tooltip: "Go to RTL source" },
    };
  }

  function selectedSignals(selected: Signal[]) {
    return selected.filter(signal => signal.supported && !signal.real)
      .map(signal => [signal.scope, label({ ...signal, displayName: undefined })].filter(Boolean).join("."));
  }

  async function selectRecording(viewer: Viewer) {
    return (await vscode.window.showOpenDialog({
      openLabel: "Use Execution Recording", filters: { "Execution recordings": ["jsonl"] }, canSelectMany: false,
      defaultUri: vscode.Uri.file(dirname(viewer.uri.fsPath)),
    }))?.[0]?.fsPath;
  }

  function chooseContentionEvidence(live?: ReturnType<GetLiveTrace>) {
    const snapshot = live && traceableLiveSnapshot(live);
    const description = snapshot && `${live?.retainedTraceStart()}–${snapshot.tick} ticks`;
    return vscode.window.showQuickPick([
      ...(snapshot ? [
        { label: "Use retained live simulation", description, recorded: false, live: true },
        { label: "Verify live simulation against recording…", description, recorded: true, live: true },
      ] : []),
      { label: "Use execution recording…", recorded: true, live: false },
      { label: "Use waveform and RTL", recorded: false, live: false },
    ], { title: "Contention evidence" });
  }

  async function revealCause(viewer: Viewer, tick: string, live?: ReturnType<GetLiveTrace>) {
    if (!live || (live.committedSnapshot()?.scale === viewer.meta.scale &&
        BigInt(tick) >= BigInt(viewer.meta.start) && BigInt(tick) <= BigInt(viewer.meta.end)))
      await editWaveView(viewer, { action: "cursor", tick, reveal: true }, AbortSignal.timeout(10000));
  }

  function item(cause: Row, held = false): Item {
    const site = cause.sameValueForce ?? cause.sameValueAssignment ?? cause.forceEntry;
    const declaration = cause.members || cause.evidence === "declarationRange";
    return {
      label: cause.signal,
      description: [
        held && (cause.releaseEntry ? "Contention resumed after release" : "Drivers changed while X"),
        declaration ? `declaration change at ${cause.tick}` : `@${cause.tick}`,
        xCauseOrderLabel(cause),
        cause.callbackOrdinal !== undefined && `callback #${cause.callbackOrdinal}`,
        cause.value, cause.outputBits?.length && `output bits ${cause.outputBits.join(", ")}`,
        xCauseReasonLabel(cause.reason),
        cause.binaryBlockedDrivers?.length && "Conflicting binary switch controls",
        cause.binaryBlockedDriverPairs?.length && "Opposite drivers cannot conduct together",
        cause.recordedOverride && `Recorded ${cause.recordedOverride.kind} at ${cause.recordedOverride.tick}`,
        cause.sameValueAssignment && `Same-value assignment entered at ${cause.sameValueAssignment.tick}`,
        cause.sameValueForce && `Same-value force at ${cause.sameValueForce.tick}`,
        cause.evidence === "temporalCandidate" && "possible",
        cause.evidence === "declarationRange" && "Declaration range only",
      ].filter(Boolean).join(" · "),
      detail: site ? `${site.file}:${site.line}` : driverDetail(cause),
      cause,
    };
  }

  async function show(viewer: Viewer, { signal, tick, changeOrder }: Occurrence,
    presentation?: "declaration", executionLog?: string, sampling?: Sampling, live?: ReturnType<GetLiveTrace>) {
    const backend = viewer.backend;
    const active = () => !viewer.disposed && viewer.backend === backend && (!live || getLive() === live);
    const events = sampling === "endOfTick" || changeOrder !== undefined ? undefined
      : live ? await liveSlotChanges(live, signal, tick, AbortSignal.timeout(30000))
      : await orderedWaveEvents(viewer, signal, tick, AbortSignal.timeout(30000));
    if (!active()) return;
    if (events?.ordered && !events.truncated && events.changes.length > 1) {
      const event = await vscode.window.showQuickPick<vscode.QuickPickItem & { order?: number; sampling?: Sampling }>([
        { label: "X entry for final value · " + (events.stable ?? "unavailable"), sampling: "transition" },
        { label: "End-of-tick value · " + (events.stable ?? "unavailable"), sampling: "endOfTick" },
        ...events.changes.map(change => ({
          label: `Change ${change.order} · ${change.value ?? "unavailable"}`, order: change.order,
        })),
      ], { title: signal + " @ " + tick + " ticks" });
      if (!event || !active()) return;
      changeOrder = event.order;
      sampling = event.sampling;
    }
    if (!active()) return;
    if (!viewer.kdb) await viewer.attachKdb();
    if (!active() || !viewer.kdb) return;
    const read = (args: Record<string, unknown>) => traceXCauses(viewer,
      { ...args, liveSessionId: live?.id, maxCauses: 16 }, AbortSignal.timeout(60000));
    let page = await read({ signal, tick, changeOrder, presentation, executionLog, sampling });
    const title = `${signal} · ${live ? "Live " : ""}X causes at ${tick}` +
      (changeOrder ? ` · change ${changeOrder}` : sampling === "endOfTick" ? " · end of tick" : "");
    const rows = [...page.causes];
    const changes = [...page.driverChanges ?? []];
    const { source, fanin } = traceButtons();
    const withActions = (cause: Row, held = false): Item => {
      const buttons = [];
      if ((cause.members ?? [cause]).some(hasSource)) buttons.push(source);
      if (cause.members?.length || cause.evidence !== "declarationRange") buttons.push(fanin);
      return { ...item(cause, held), buttons };
    };
    while (active()) {
      const picked = await pickTraceResult<Item>(vscode, [
        ...rows.map(row => withActions(row)),
        ...changes.map(row => withActions(row, true)),
        ...(page.continuationCursor ? [{ label: "$(arrow-down) More X causes and driver changes", action: "more" } as const] : []),
        ...page.gaps.map(label => ({ label, description: "Evidence gap" })),
        ...(!executionLog ? [{ label: "$(file-code) Use execution recording…", action: "recording" } as const] : []),
      ], title, "Select a source to trace or a conflict to open its schematic");
      if (!picked || !active()) return;
      if (picked.item.action === "recording") {
        const recording = await selectRecording(viewer);
        if (!recording) continue;
        if (!active()) return;
        executionLog = recording;
        page = await read({ signal, tick, changeOrder, presentation, executionLog, sampling });
        rows.length = changes.length = 0;
      } else if (picked.item.action === "more" && page.continuationCursor) {
        page = await read({ continuationCursor: page.continuationCursor });
      }
      if (picked.item.action) {
        rows.push(...page.causes);
        changes.push(...page.driverChanges ?? []);
        continue;
      }
      const row = picked.item.cause;
      if (!row) return;
      const members = picked.button === source ? row.members?.filter(hasSource) : row.members;
      const cause = members && members.length > 1
        ? (await vscode.window.showQuickPick(members.map(member => item(member)), {
            title: `${row.signal} · Select source bit transition`,
          }))?.cause
        : members?.[0] ?? row;
      if (!cause || !active()) return;
      if (picked.button === source) return openSource(vscode, viewer, cause, executionLog);
      const target = cause.waveformSelection ?? cause.waveformCoordinate ?? cause.signal;
      const targetOrder = cause.waveformChangeOrder ?? cause.changeOrder;
      if (picked.button === fanin)
        return addTraceResultFanin(viewer, cause.signal, target,
          { tick: cause.tick, changeOrder: targetOrder }, executionLog, live?.id);
      await revealCause(viewer, cause.tick, live);
      if (!active()) return;
      if (cause.continuousDrivers?.length)
        showContentionSchematic(viewer, { ...cause, continuousDrivers: cause.continuousDrivers }, executionLog);
      else if (cause.evidence !== "declarationRange")
        await showSignalTrace(viewer, target, live ? "live" : executionLog ? "recordedContext" : "context",
          cause.tick, executionLog, targetOrder);
      return;
    }
  }

  async function atCursor(presentation?: "declaration", executionLog?: string, sampling?: Sampling, position?: Occurrence) {
    const viewer = getCurrent();
    if (!viewer) throw Error("Open a waveform first.");
    if (position) return show(viewer, position, presentation, executionLog, sampling);
    const { cursorA, selected } = await viewer.ui("clipContext") as { cursorA: number | string; selected: Signal[] };
    const signals = selectedSignals(selected);
    if (!signals.length) throw Error("Select a dumped digital signal.");
    const signal = signals.length === 1 ? signals[0] : await vscode.window.showQuickPick(signals, {
      title: "Select an X signal at cursor A",
    });
    if (signal && !viewer.disposed)
      await show(viewer, { signal, tick: String(cursorA) }, presentation, executionLog, sampling);
  }

  return {
    traceContentionByTimeRange: async (options?: {
      from: string; to: string; executionLog?: string; liveSessionId?: string;
    }, target?: string) => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const backend = viewer.backend;
      const session = getLive();
      const snapshot = session && traceableLiveSnapshot(session);
      const { cursorA, cursorB, start, end, selected } = (await viewer.ui("clipContext")) as {
        cursorA: WaveTick; cursorB: WaveTick | null; start: WaveTick; end: WaveTick; selected: Signal[];
      };
      const signals = target ? [target] : selectedSignals(selected);
      if (!signals.length) throw Error("Select a dumped digital signal.");
      const signal = signals.length === 1 ? signals[0] : await vscode.window.showQuickPick(signals, {
        title: "Select a net for contention analysis",
      });
      if (!signal || viewer.disposed) return;

      if (!options) {
        let evidence = snapshot && await chooseContentionEvidence(session);
        if (snapshot && !evidence) return;
        const liveStart = evidence?.live && session?.retainedTraceStart();
        const lower = BigInt(liveStart || viewer.meta.start);
        const upper = BigInt(evidence?.live && snapshot ? snapshot.tick : viewer.meta.end);
        const selection = cursorB === null ? [start, end] : cursorRange(cursorA, cursorB);
        const bounds = evidence?.live && (snapshot?.scale !== viewer.meta.scale ||
          BigInt(selection[0]) < lower || BigInt(selection[1]) > upper) ? [lower, upper] : selection;
        const title = evidence?.live ? "Live contention by time range" : "Contention by time range";
        const from = await vscode.window.showInputBox({
          title, prompt: "First tick", value: String(bounds[0]),
          validateInput: value => validateTick(value, lower, upper),
        });
        if (from === undefined) return;
        const to = await vscode.window.showInputBox({
          title, prompt: "Last tick", value: String(bounds[1]),
          validateInput: value => validateTick(value, BigInt(from), upper),
        });
        if (to === undefined) return;
        evidence ??= await chooseContentionEvidence();
        if (!evidence) return;
        const executionLog = evidence.recorded ? await selectRecording(viewer) : undefined;
        if (evidence.recorded && !executionLog) return;
        options = { from, to, executionLog, liveSessionId: evidence.live ? session?.id : undefined };
      }
      const query = { signal, ...options };
      const live = query.liveSessionId !== undefined ? session : undefined;
      const active = () => !viewer.disposed && viewer.backend === backend && (!live ||
        getLive() === live && traceableLiveSnapshot(live) === snapshot);
      if (!active()) return;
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
      type RangeItem = vscode.QuickPickItem & { cause?: Row; held?: boolean; more?: true };
      const { source, fanin } = traceButtons();
      const schematicButton = { iconPath: new vscode.ThemeIcon("type-hierarchy"), tooltip: "Open contention schematic" };
      let page = await scan();
      const items: RangeItem[] = [];
      while (page && active()) {
        const changes = new Set(page.driverChanges);
        const confirmed = [...page.incidents, ...changes, ...(page.indeterminateSwitches ?? [])];
        items.push(...confirmed.map(cause => ({
          label: cause.signal,
          description: [
            `tick ${cause.tick}`, cause.changeOrder && `change ${cause.changeOrder}`,
            cause.callbackOrdinal !== undefined && `callback #${cause.callbackOrdinal}`,
            cause.driverSampleOrder && `driver observation ${cause.driverSampleOrder}`,
            cause.afterChangeOrder === 0 && "Before the first value change",
            ("carriedIntoRangeAt" in cause && cause.carriedIntoRangeAt) &&
              `X still present at range start ${cause.carriedIntoRangeAt}`,
            changes.has(cause) && (cause.releaseEntry ? "Contention resumed after release" : "Drivers changed while X"),
            (cause.reason === "indeterminateSwitch" || cause.reason === "mixedContention") &&
              xCauseReasonLabel(cause.reason),
            cause.binaryBlockedDrivers?.length && "Conflicting binary switch controls",
            cause.binaryBlockedDriverPairs?.length && "Opposite drivers cannot conduct together",
          ].filter(Boolean).join(" · "),
          detail: driverDetail(cause, Infinity),
          buttons: [
            ...(hasSource(cause) ? [source] : []), fanin,
            ...(cause.continuousDrivers?.length ? [schematicButton] : []),
          ],
          cause, held: changes.has(cause),
        })), ...page.unresolved.map(({ tick, changeOrder, signals, gaps }) => ({
          label: `Unresolved X at tick ${tick}${changeOrder ? ` · change ${changeOrder}` : ""}`,
          detail: [...signals, ...gaps].join(" · "),
        })));
        if (page.driverHistoryGap) items.push({ label: "Driver evidence gap", detail: page.driverHistoryGap });
        if (page.driverInputGap) items.push({ label: "Driver input evidence gap", detail: page.driverInputGap });
        items.sort(({ cause: left }, { cause: right }) => {
          if (!left || !right) return Number(!left) - Number(!right);
          return BigInt(left.tick) < BigInt(right.tick) ? -1 : BigInt(left.tick) > BigInt(right.tick) ? 1 :
            (left.changeOrder ?? left.afterChangeOrder ?? Number.MAX_SAFE_INTEGER) -
              (right.changeOrder ?? right.afterChangeOrder ?? Number.MAX_SAFE_INTEGER) ||
            Number(left.changeOrder === undefined) - Number(right.changeOrder === undefined);
        });
        const picked = await pickTraceResult<RangeItem>(vscode, [
          ...items,
          ...(page.nextOnset ? [{ label: "$(arrow-down) Load more occurrences", more: true } as const] : []),
          ...(!items.length && !page.nextOnset ? [{ label: "No contention found in the time range" }] : []),
        ], `${signal} · ${live ? "Live contention" : "Contention"} from ${options.from} to ${options.to}`);
        if (!picked || !active()) return;
        const { item: choice, button } = picked;
        if (choice.cause) {
          const cause = choice.cause;
          if (button === source) return openSource(vscode, viewer, cause, query.executionLog);
          const { tick, continuousDrivers } = cause;
          const target = cause.waveformSelection ?? cause.waveformCoordinate ?? cause.signal;
          const changeOrder = cause.waveformChangeOrder ?? cause.changeOrder;
          if (button === fanin)
            return addTraceResultFanin(viewer, cause.signal, target, { tick, changeOrder }, query.executionLog, live?.id);
          await revealCause(viewer, tick, live);
          if (!active()) return;
          if ((button === schematicButton || choice.held || cause.driverSampleOrder) && continuousDrivers)
            showContentionSchematic(viewer, { ...cause, continuousDrivers }, query.executionLog);
          else if (viewer.kdb || (await viewer.attachKdb()))
            await showSignalTrace(viewer, target, live ? "live" : query.executionLog ? "recordedContext" : "context",
              tick, query.executionLog, changeOrder);
          return;
        }
        if (!choice.more || !page.nextOnset) return;
        page = await scan(page.nextOnset);
      }

      function validateTick(value: string, lower: bigint, upper: bigint) {
        const tick = parseWaveTick(value);
        return tick !== undefined && tick >= lower && tick <= upper
          ? undefined : `Enter an integer tick from ${lower} to ${upper}.`;
      }
    },
    traceXCausesAtCursor: atCursor,
    traceXCausesByDeclarationAtCursor: () => atCursor("declaration"),
    traceEndOfTickXCausesAtCursor: () => atCursor("declaration", undefined, "endOfTick"),
    traceXCausesWithExecutionAtCursor: async (executionLog?: string) => {
      const viewer = getCurrent();
      if (!viewer) throw Error("Open a waveform first.");
      const recording = executionLog ?? await selectRecording(viewer);
      if (recording && !viewer.disposed && getCurrent() === viewer) await atCursor("declaration", recording);
    },
    traceLiveXCauses: async (selected?: string, recording?: vscode.Uri, changeOrder?: number) => {
      const live = getLive();
      const viewer = getCurrent();
      if (!live) throw Error("Start a live simulation harness first.");
      if (!viewer) throw Error("Open the reference waveform first.");
      const snapshot = traceableLiveSnapshot(live);
      if (!snapshot)
        throw Error("Pause at the end of a simulation time slot to trace X causes.");
      const signal = selected ?? (await vscode.window.showQuickPick(
        Object.entries(snapshot.values).map(([label, description]) => ({ label, description })),
        { title: `Select a live signal at tick ${snapshot.tick}`, matchOnDescription: true },
      ))?.label;
      if (signal && getLive() === live && !viewer.disposed)
        await show(viewer, { signal, tick: snapshot.tick, changeOrder }, undefined, recording?.fsPath, undefined, live);
    },
  };
}
