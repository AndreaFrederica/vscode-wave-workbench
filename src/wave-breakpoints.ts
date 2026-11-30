// SPDX-License-Identifier: MPL-2.0

import { parseWaveTick, type WaveTick } from "./shared/wave-tick";
import type * as vscode from "vscode";
import type { Signal, WaveState } from "./shared/protocol";
import {
  readSimulationBreakpoints,
  type SimulationBreakpoint,
} from "./shared/simulation-breakpoints";
import { femtosecondsPerTick } from "./wave-compare";
import type { Viewer } from "./viewer";
import { findExactSignal, kdbGenerateScope } from "./signal-lookup";
import { mapPrefix } from "./kdb";
import { boundHierarchyMappings } from "./rtl-project-binding";
import { breakpointTimeText as timeText, readVerdiBreakpoints, writeVerdiBreakpoints } from "./wave-verdi-breakpoints";
import { liveDebugType } from "./live-debug";
import { readWaveProject } from "./project";

type BreakpointPoint = { tick: WaveTick; signal?: Signal };

export async function launchWaveBreakpoints(
  code: typeof vscode,
  viewer: Viewer,
  save: (viewer: Viewer) => Promise<void>,
) {
  await viewer.ready;
  if (viewer.disposed) return;
  if (!code.workspace.isTrusted)
    throw Error("Trust the workspace before launching a simulation.");
  if (viewer.meta.axis === "frequency" || viewer.meta.axis === "sweep")
    throw Error("Open a time-domain waveform to run project breakpoints.");
  const snapshot: WaveState = await viewer.ui("snapshot");
  const points = readSimulationBreakpoints(snapshot.simulationBreakpoints);
  if (!points.some(point => point.enabled))
    throw Error("Enable a simulation breakpoint in this waveform first.");

  const folders = code.workspace.workspaceFolders ?? [];
  const waveFolder = code.workspace.getWorkspaceFolder(viewer.uri);
  const choices: (vscode.QuickPickItem & {
    folder?: vscode.WorkspaceFolder;
    config: vscode.DebugConfiguration;
  })[] = [];
  for (const folder of folders) {
    const launch = code.workspace.getConfiguration("launch", folder.uri);
    const configs = launch.inspect<vscode.DebugConfiguration[]>("configurations")?.workspaceFolderValue ?? [];
    for (const config of configs)
      if (config.type === liveDebugType && config.request === "launch")
        choices.push({ label: config.name, description: folder.name, config, folder });
  }
  if (code.workspace.workspaceFile || !choices.length) {
    // In a folder window VS Code exposes the folder's launch.json at both scopes.
    const workspaceLaunch = code.workspace.getConfiguration("launch")
      .inspect<vscode.DebugConfiguration[]>("configurations");
    for (const config of workspaceLaunch?.workspaceValue ?? [])
      if (config.type === liveDebugType && config.request === "launch")
        choices.push({ label: config.name, description: "Workspace", config, folder: waveFolder ?? folders[0] });
  }
  if (!choices.length)
    throw Error("Add a Wave Workbench simulation launch configuration to this workspace.");
  const choice = await code.window.showQuickPick(choices, {
    title: "Run with this waveform's simulation breakpoints",
  });
  if (!choice || viewer.disposed) return;

  await save(viewer);
  const projectPath = viewer.document.projectPath;
  if (!projectPath || viewer.disposed || viewer.document.dirty) return;
  const project = await readWaveProject(projectPath);
  const current: WaveState = await viewer.ui("snapshot");
  const breakpoints = readSimulationBreakpoints(current.simulationBreakpoints);
  if (JSON.stringify(project.view.simulationBreakpoints) !== JSON.stringify(breakpoints))
    throw Error("The waveform breakpoints changed during save. Run the command again.");
  if (!breakpoints.some(point => point.enabled)) return;
  await code.debug.startDebugging(choice.folder, {
    ...choice.config,
    breakpointProject: projectPath,
    stopOnEntry: false,
  });
}

function timeValue(input: string) {
  return /^0+(?:\.0+)?\s*(fs|ps|ns|us|ms|s)$/i.test(input.trim())
    ? 0n
    : femtosecondsPerTick(input);
}

const edges = [
  { label: "Any value change", edge: "change" },
  { label: "Rising edge", edge: "rising" },
  { label: "Falling edge", edge: "falling" },
] as const;

export async function addWaveBreakpoint(
  code: typeof vscode,
  viewer: Viewer,
  point?: BreakpointPoint,
) {
  const view: WaveState = await viewer.ui("snapshot");
  if (viewer.meta.axis === "frequency" || viewer.meta.axis === "sweep")
    throw Error("Open a time-domain waveform to set a simulation breakpoint.");
  const tick = parseWaveTick(point?.tick ?? view.cursorA);
  if (
    tick === undefined ||
    BigInt(tick) < BigInt(viewer.meta.start) ||
    BigInt(tick) > BigInt(viewer.meta.end)
  )
    throw Error("Choose a time within the waveform's exact cursor range.");
  const choices = [
    {
      label:
        "At waveform time " +
        timeText(String(BigInt(tick) * femtosecondsPerTick(viewer.meta.scale))),
      trigger: "absolute",
    },
    {
      label: "After a delay from simulation launch or attach",
      trigger: "relative",
    },
    { label: "At regular intervals from simulation launch or attach", trigger: "periodic" },
    { label: "On signal value change", trigger: "signal" },
  ] as const;
  const choice = await code.window.showQuickPick([...choices], {
    title: "Set simulation breakpoint",
  });
  if (!choice || viewer.disposed) return;
  let entry: SimulationBreakpoint;
  if (choice.trigger === "signal") {
    const waveSignals = (view.chosen as Signal[]).filter(
      (signal) =>
        signal.supported && !signal.real && !signal.id.startsWith("@"),
    );
    const clicked =
      point?.signal &&
      waveSignals.find(
        (signal) =>
          signal.id === point.signal!.id &&
          signal.scope === point.signal!.scope &&
          signal.name === point.signal!.name &&
          signal.bitOffset === point.signal!.bitOffset,
      );
    if (!clicked && !waveSignals.length)
      throw Error("Add a dumped digital signal first.");
    const signal =
      clicked ??
      (
        await code.window.showQuickPick(
          waveSignals.map((signal) => ({
            label: [signal.scope, signal.name].join("."),
            description: signal.displayName,
            signal,
          })),
          { title: "Choose the breakpoint signal" },
        )
      )?.signal;
    if (!signal) return;
    const edge = await code.window.showQuickPick(
      edges.map(option => ({
        ...option,
        ...(signal.width > 1 && option.edge !== "change" ? { description: "Least significant bit" } : {}),
      })),
      { title: "Choose which signal changes pause simulation" },
    );
    if (!edge) return;
    const name = signal.name.replace(/\s*\[-?\d+\s*:\s*-?\d+\]$/, "");
    entry = {
      kind: "signal",
      enabled: true,
      edge: edge.edge,
      signal: [signal.scope, name].filter(Boolean).join("."),
      bitOffset: signal.bitOffset,
    };
  } else {
    const physicalTime = BigInt(tick) * femtosecondsPerTick(viewer.meta.scale);
    const input = await code.window.showInputBox({
      title:
        choice.trigger === "absolute"
          ? "Absolute simulation time"
          : choice.trigger === "periodic"
            ? "Periodic simulation breakpoint interval"
            : "Delay from launch or attach",
      value:
        choice.trigger === "absolute"
          ? timeText(String(physicalTime))
          : undefined,
      placeHolder: "10 ns",
      validateInput: (value) => {
        try {
          const physical = timeValue(value);
          if (choice.trigger === "periodic" && physical === 0n)
            return "Enter a positive interval.";
        } catch {
          return "Enter a duration in fs, ps, ns, us, ms or s.";
        }
      },
    });
    if (input === undefined) return;
    const timeFs = String(timeValue(input));
    entry = choice.trigger === "periodic"
      ? { enabled: true, kind: "relative", timeFs, repeat: true }
      : { enabled: true, kind: choice.trigger, timeFs };
  }
  if (viewer.disposed) return;
  const current: WaveState = await viewer.ui("snapshot");
  const items = readSimulationBreakpoints(current.simulationBreakpoints);
  if (items.some((item) => JSON.stringify(item) === JSON.stringify(entry)))
    return;
  await viewer.ui("simulationBreakpoints", { items: [...items, entry] });
}

export async function manageWaveBreakpoints(
  code: typeof vscode,
  viewer: Viewer,
) {
  const view: WaveState = await viewer.ui("snapshot");
  const entries = readSimulationBreakpoints(view.simulationBreakpoints);
  const choice = await code.window.showQuickPick(
    [
      { label: "$(add) Add simulation breakpoint", index: -1 },
      { label: "$(folder-opened) Import Verdi breakpoints…", index: -2 },
      ...(entries.length ? [{ label: "$(save) Export Verdi breakpoints…", index: -3 }] : []),
      ...entries.map((entry, index) => ({
        index,
        label: (
          entry.kind === "signal"
            ? entry.signal +
              " · " +
              edges.find(({ edge }) => edge === entry.edge)!.label
            : entry.kind === "source"
              ? entry.file + ":" + entry.line +
                (entry.columns?.[0] ? ":" + entry.columns[0] + "–" + entry.columns[1] : "") +
                (entry.macro ? " · Macro " + entry.macro.index + " offset " + entry.macro.offset : "") +
                (entry.instance ? " · " + entry.instance : "") +
                (entry.objectPath ? " · " + entry.objectPath : "") +
                (entry.objectId ? " · " + entry.objectId : "")
              : (entry.kind === "relative" ? (entry.repeat ? "Every " : "After ") : "At ") +
                timeText(entry.timeFs)
        ) + (entry.skip ? " · Skip " + entry.skip : "") + (entry.once ? " · Once" : ""),
        description: [entry.enabled ? "Enabled" : "Disabled", entry.condition].filter(Boolean).join(" · "),
      })),
    ],
    { title: "Simulation breakpoints in this wave project" },
  );
  if (!choice || viewer.disposed) return;
  if (choice.index === -1) return addWaveBreakpoint(code, viewer);
  if (choice.index === -2 || choice.index === -3)
    return exchangeVerdiBreakpoints(code, viewer, choice.index === -2);
  const entry = entries[choice.index];
  const toggle = entry.enabled ? "Disable" : "Enable";
  const editCondition = "Edit condition…";
  const action = await code.window.showQuickPick([toggle, editCondition, "Remove"], {
    title: choice.label,
  });
  if (!action || viewer.disposed) return;
  if (action === toggle) entry.enabled = !entry.enabled;
  else if (action === editCondition) {
    const value = await code.window.showInputBox({
      title: "SystemVerilog breakpoint condition",
      prompt: "Leave blank to stop without a condition.",
      value: entry.condition,
      validateInput: text => text.length > 4096 || /[\x00-\x1f]/.test(text)
        ? "Enter a single-line expression of at most 4096 characters."
        : undefined,
    });
    if (value === undefined || viewer.disposed) return;
    entry.condition = value.trim() || undefined;
  } else entries.splice(choice.index, 1);
  await viewer.ui("simulationBreakpoints", { items: entries });
}

async function exchangeVerdiBreakpoints(code: typeof vscode, viewer: Viewer, importing: boolean) {
  if (viewer.meta.axis === "frequency" || viewer.meta.axis === "sweep")
    throw Error("Open a time-domain waveform to exchange simulation breakpoints.");
  const filters = { "Verdi breakpoints": ["bp"] };
  const signals = new Map<string, Promise<Signal | undefined>>();
  const findSignal = (name: string) => {
    let lookup = signals.get(name);
    if (!lookup) {
      lookup = findExactSignal(viewer.backend, name);
      signals.set(name, lookup);
    }
    return lookup;
  };
  const design = viewer.kdb;
  const configuration = code.workspace.getConfiguration("waveWorkbench", viewer.uri);
  const hierarchy = boundHierarchyMappings(viewer.document.rtlBinding, configuration.get("hierarchyMappings"));
  const dimensions = new Map<string, Promise<[number, number][] | undefined>>();
  const findDimensions = design && ((name: string) => {
    let lookup = dimensions.get(name);
    if (!lookup) {
      const split = name.lastIndexOf(".");
      const scope = mapPrefix(name.slice(0, split), hierarchy);
      const parent = design.kind === "kdb" ? kdbGenerateScope(scope) : scope;
      lookup = design.resolve(parent + name.slice(split)).then(location => location?.packedDimensions);
      dimensions.set(name, lookup);
    }
    return lookup;
  });
  if (!importing) {
    const destination = await code.window.showSaveDialog({ filters, title: "Export Verdi breakpoints" });
    if (!destination || viewer.disposed) return;
    const view: WaveState = await viewer.ui("snapshot");
    const entries = readSimulationBreakpoints(view.simulationBreakpoints);
    const source = await writeVerdiBreakpoints(entries, findSignal, findDimensions);
    if (viewer.disposed) return;
    await code.workspace.fs.writeFile(destination, Buffer.from(source, "utf8"));
    void code.window.showInformationMessage(`Exported ${entries.length} Verdi breakpoints.`);
    return;
  }
  const file = (await code.window.showOpenDialog({ filters, canSelectMany: false, openLabel: "Import Verdi breakpoints" }))?.[0];
  if (!file || viewer.disposed) return;
  const maxBytes = 4 * 1024 * 1024;
  if ((await code.workspace.fs.stat(file)).size > maxBytes)
    throw Error("The Verdi breakpoint file exceeds 4 MiB.");
  const data = await code.workspace.fs.readFile(file);
  if (data.length > maxBytes) throw Error("The Verdi breakpoint file exceeds 4 MiB.");
  const { items, skipped } = await readVerdiBreakpoints(
    new TextDecoder("utf-8", { fatal: true }).decode(data), findSignal, findDimensions,
  );
  if (viewer.disposed) return;
  const view: WaveState = await viewer.ui("snapshot");
  const existing = readSimulationBreakpoints(view.simulationBreakpoints);
  const seen = new Set(existing.map(item => JSON.stringify(item)));
  const additions = items.filter(item => {
    const key = JSON.stringify(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (additions.length)
    await viewer.ui("simulationBreakpoints", { items: readSimulationBreakpoints([...existing, ...additions]) });
  const message = `Imported ${additions.length} Verdi breakpoints.`;
  if (skipped.length) {
    const showLines = "Show skipped lines";
    const choice = await code.window.showWarningMessage(`${message} Skipped ${skipped.length}.`, showLines);
    if (choice === showLines)
      await code.window.showQuickPick(skipped.slice(0, 100).map(({ line, reason }) => ({
        label: `Line ${line}`,
        description: reason,
      })), { title: skipped.length > 100 ? "First 100 skipped Verdi breakpoints" : "Skipped Verdi breakpoints" });
  } else {
    void code.window.showInformationMessage(message);
  }
}
