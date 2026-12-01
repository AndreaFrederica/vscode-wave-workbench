// SPDX-License-Identifier: MPL-2.0

import { mkdtempSync, writeFileSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LiveTraceSession } from "./rtl-live-trace";
import type { Viewer } from "./viewer";
import type { VcsSequenceFieldWave } from "./vcs-sequence-field-wave";
import type { LiveSignalLayout } from "./shared/live-wave";
import type { WaveState } from "./shared/protocol";
import { rowKey } from "./shared/signals";

type LiveWaveSource = LiveTraceSession | VcsSequenceFieldWave;

function signalRange(session: LiveWaveSource, path: string) {
  return "readAfter" in session
    ? session.packedRange(path)
    : session.sampledDeclarationShapes().get(path)?.range;
}

export function liveWaveSignalPath(session: LiveWaveSource, path: string, separator = "") {
  const range = signalRange(session, path);
  if (!range) return path;
  const suffix = "[" + range.join(":") + "]";
  const base = path.endsWith(suffix) ? path.slice(0, -suffix.length) : path;
  return base + separator + suffix;
}

function vcdHeader(
  snapshot: { scale: string; values: Record<string, string> },
  session: LiveWaveSource,
) {
  const ordered = "readAfter" in session;
  const channels = Object.entries(snapshot.values).map(([path, value], index) => {
    const kind = ordered ? session.kind(path) : "digital";
    return { id: String(index), path, width: kind === "digital" ? value.length : 1, kind };
  });
  const scale = snapshot.scale.replace(/\s+/g, "").toLowerCase();
  if (!channels.length || channels.length > 512)
    throw Error("The live editor requires 1–512 sampled signals.");
  if (
    !/^[1-9]\d*(s|ms|us|ns|ps|fs)$/.test(scale) ||
    channels.some(
      ({ path, width }) =>
        width > 65536 ||
        !path
          .split(".")
          .every((part) => part !== "$end" && /^[^\s\0]+$/.test(part)),
    )
  )
    throw Error(
      "The sampled signal names, widths or timescale cannot be written to VCD.",
    );
  const header = [
    `$timescale ${scale} $end`,
    ordered ? "$comment wave-workbench-vcs-ordered-changes $end" : "$comment wave-workbench-live-slot-samples $end",
  ];
  if (channels.some(channel => channel.kind === "text")) header.push("$comment wave-workbench-utf8-hex-strings $end");
  for (const [index, { path, width, kind }] of channels.entries()) {
    const parts = liveWaveSignalPath(session, path, " ").split(".");
    const name = parts.pop()!;
    for (const scope of parts) header.push(`$scope module ${scope} $end`);
    const type = kind === "text" ? "string" : kind === "real" ? "real" : "wire";
    header.push(`$var ${type} ${width} ${index} ${name} $end`);
    for (const _ of parts) header.push("$upscope $end");
  }
  header.push("$enddefinitions $end", "");
  return { channels, scale, header: header.join("\n") };
}

export function createLiveCapture(
  session: LiveTraceSession | VcsSequenceFieldWave,
  dockOnOpen = false,
  title = "Live Simulation.vcd",
) {
  const snapshot = session.status().snapshot;
  if (!snapshot) throw Error("The simulation has no waveform samples.");
  const { channels, header } = vcdHeader(snapshot, session);
  const filename = join(
    mkdtempSync(join(tmpdir(), "wave-live-editor-")),
    title,
  );
  writeFileSync(filename, header + "#0\n", { flag: "wx", mode: 0o600 });
  const capture = { filename, channels, session, dockOnOpen };
  return capture as typeof capture & { readSignalListView?: () => Promise<WaveState | undefined> };
}

export function prepareSequenceFieldCapture(capture: LiveCapture) {
  if (!("readAfter" in capture.session)) return false;
  const { channels, header } = vcdHeader(capture.session.status().snapshot, capture.session);
  writeFileSync(capture.filename, header + "#0\n", { mode: 0o600 });
  capture.channels = channels;
  return true;
}

export async function exportLiveCapture(
  session: LiveTraceSession | VcsSequenceFieldWave,
  filename: string,
  operation: AbortSignal,
) {
  if ("readAfter" in session) return exportVcsCapture(session, filename, operation);
  const status = session.status();
  const { sampleStarts } = status;
  const snapshot = status.timeSlotPaused || status.signalChangePaused
    ? session.committedSnapshot() : status.snapshot;
  const { firstTick } = session.waveUpdate();
  if (
    !snapshot ||
    firstTick === undefined ||
    !["paused", "exited"].includes(status.state)
  )
    throw Error("Pause or finish the simulation before saving its evidence.");
  const { channels, header, scale } = vcdHeader(snapshot, session);
  const file = await open(filename, "wx", 0o600);
  let complete = false;
  try {
    await file.writeFile(header);
    let start: string | undefined = firstTick;
    while (start !== undefined) {
      operation.throwIfAborted();
      const page = await session.readWavePage(
        BigInt(start),
        BigInt(snapshot.tick),
        128,
        operation,
      );
      let text = "";
      for (const { tick, values } of page.samples) {
        text += "#" + tick + "\n";
        for (const [index, channel] of channels.entries()) {
          const bits = values[channel.path];
          if (bits !== undefined) text += "b" + bits + " " + index + "\n";
        }
      }
      await file.writeFile(text);
      start = page.nextStart;
    }
    complete = true;
  } finally {
    await file.close();
    if (!complete) await rm(filename, { force: true });
  }
  const capturedStarts = Object.fromEntries(channels.flatMap(({ path }) =>
    sampleStarts[path] === undefined ? [] : [[path, sampleStarts[path]]]));
  return { scale, start: firstTick, end: snapshot.tick, sampleStarts: capturedStarts, timing: undefined };
}

async function exportVcsCapture(session: VcsSequenceFieldWave, filename: string, operation: AbortSignal) {
  operation.throwIfAborted();
  const { state, snapshot } = session.status();
  const [first] = session.readAfter(0, 1);
  const sampleCount = session.sampleCount;
  if (!first || state === "running" || state === "stepping")
    throw Error("Pause VCS or finish the run before saving its captured changes.");
  if (snapshot.tick === "0")
    throw Error("Advance VCS beyond tick zero before saving a waveform project.");
  const { channels, scale, header } = vcdHeader(snapshot, session);
  const signalIds = new Map(channels.map((channel, id) => [channel.path, { id, kind: channel.kind }]));
  const sampleStarts: Record<string, string> = Object.create(null);
  const file = await open(filename, "wx", 0o600);
  let complete = false;
  try {
    await file.writeFile(header + "#0\n");
    let tick = "0";
    for (let cursor = 0; cursor < sampleCount; cursor += 128) {
      operation.throwIfAborted();
      let text = "";
      for (const sample of session.readAfter(cursor, Math.min(128, sampleCount - cursor))) {
        if (sample.tick !== tick) {
          tick = sample.tick;
          text += "#" + tick + "\n";
        }
        for (const [path, value] of Object.entries(sample.values)) {
          const channel = signalIds.get(path);
          if (!channel) throw Error("A captured VCS signal has no waveform declaration.");
          sampleStarts[path] ??= tick;
          const encoded = channel.kind === "text" ? "s" + Buffer.from(value).toString("hex") :
            (channel.kind === "real" ? "r" : "b") + value;
          text += encoded + " " + channel.id + "\n";
        }
      }
      await file.writeFile(text);
    }
    operation.throwIfAborted();
    complete = true;
  } finally {
    await file.close();
    if (!complete) await rm(filename, { force: true });
  }
  const sourceObservations = session.sourceObservations();
  const statementObservations = session.statementObservations();
  return { scale, start: first.tick, end: snapshot.tick, sampleStarts,
    timing: "ordered-vcs-changes" as const, pass: session.pass,
    ...(Object.keys(sourceObservations).length && { sourceObservations }),
    ...(Object.keys(statementObservations).length && { statementObservations }),
    ...(state === "error" && { partial: true }) };
}

export type LiveCapture = ReturnType<typeof createLiveCapture>;

export function liveSignalListFromView(
  capture: LiveCapture,
  view: WaveState,
  paths: readonly string[],
): { signals: string[]; layout: LiveSignalLayout; omitted: number; hidden: string[] } {
  const allowed = new Set(paths);
  const channels = new Map(capture.channels.map(channel => [channel.id, channel.path]));
  const importedNames = new Map(("readAfter" in capture.session ? capture.session.signalLayout?.groups ?? [] : [])
    .map(({ id, name }) => [id, name]));
  const groups = new Set([...view.groupOrder, ...view.chosen.flatMap(row => row.group ? [row.group] : [])]);
  const parents = new Map(view.groupParents);
  const collapsed = new Set(view.collapsedGroups);
  const expanded = new Set(view.expandedBuses);
  const expandedChannels = new Set(view.chosen.filter(row => expanded.has(rowKey(row))).map(row => row.id));
  const children = new Map<string, NonNullable<LiveSignalLayout["rows"][number]["bits"]>>();
  for (const row of view.chosen) {
    if (!row.parentBus || row.bitOffset === undefined) continue;
    const bits = children.get(row.parentBus) ?? [];
    bits.push({ offset: row.bitOffset, ...(row.displayRadix && row.displayRadix !== "bin" && { radix: row.displayRadix }) });
    children.set(row.parentBus, bits);
  }
  const signals = new Set<string>();
  const displayedChannels = new Set<string>();
  let omitted = 0;
  const rows: LiveSignalLayout["rows"] = [];
  for (const row of view.chosen) {
    if (row.parentBus) continue;
    const capturedPath = channels.get(row.id);
    if (!capturedPath || !allowed.has(capturedPath) || row.definition) {
      omitted++;
      continue;
    }
    const range = signalRange(capture.session, capturedPath);
    let path = range && expandedChannels.has(row.id) ? liveWaveSignalPath(capture.session, capturedPath) : capturedPath;
    if (row.bitOffset !== undefined) {
      if (!range || row.bitOffset < 0 || row.bitOffset > Math.abs(range[0] - range[1])) {
        omitted++;
        continue;
      }
      const bit = range[1] + (range[0] >= range[1] ? 1 : -1) * row.bitOffset;
      path = liveWaveSignalPath(capture.session, capturedPath).replace(/\[-?\d+:-?\d+\]$/, "[" + bit + "]");
    } else {
      displayedChannels.add(capturedPath);
    }
    const childBits = children.get(rowKey(row));
    const open = range && expanded.has(rowKey(row)) && childBits?.length;
    const bits = open && (childBits.length !== Math.abs(range[0] - range[1]) + 1 || childBits.some(bit => bit.radix))
      ? [...childBits].sort((a, b) => b.offset - a.offset) : undefined;
    signals.add(path);
    rows.push({
      path,
      group: row.group,
      radix: row.displayRadix ?? (view.radix !== "hex" && !row.text && !row.real ? view.radix : undefined),
      ...(open && { expanded: true }),
      ...(bits && { bits }),
    });
  }
  return {
    signals: [...signals],
    layout: { rows, groups: [...groups].map(id => {
      const parent = parents.get(id);
      return { id, name: importedNames.get(id) ?? id, parent: parent && groups.has(parent) ? parent : undefined, collapsed: collapsed.has(id) };
    }) },
    omitted,
    hidden: capture.channels.flatMap(({ path }) => allowed.has(path) && !displayedChannels.has(path) ? [path] : []),
  };
}

export function bindLiveCapture(
  viewer: Viewer,
  capture: LiveCapture,
  log: (text: string) => void,
) {
  const { session, channels } = capture;
  const channelIds = new Map(channels.map(({ path, id }) => [path, id]));
  const { document } = viewer;
  capture.readSignalListView = async () => viewer.panel.visible
    ? await viewer.ui("snapshot") as WaveState
    : document.view;
  let sentLayout: LiveSignalLayout | undefined;
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let pending = false;
  let sampleIndex = 0;

  function schedule() {
    if (abort.signal.aborted) return;
    if (reading) pending = true;
    else
      timer ??= setTimeout(() => {
        timer = undefined;
        void update();
      }, 100);
  }

  async function update() {
    reading = true;
    try {
      const status = session.status();
      const sequenceEnd = "readAfter" in session ? session.sampleCount : undefined;
      const tick = status.snapshot?.tick;
      if (!tick || viewer.disposed) return;
      const names = new Set(channels.map(({ path }) => path));
      const added = [];
      for (const [path, value] of Object.entries(status.snapshot.values)) {
        if (names.has(path)) continue;
        const kind = "readAfter" in session ? session.kind(path) : "digital";
        const width = kind === "digital" ? value.length : 1;
        const { signal, total } = await viewer.backend.request(
          "addLiveSignal",
          { path: liveWaveSignalPath(session, path), live_width: width, ...(kind === "text" && { live_text: true }),
            ...(kind === "real" && { live_real: true }) },
        );
        channels.push({ id: signal.id, path, width, kind });
        channelIds.set(path, signal.id);
        viewer.meta = { ...viewer.meta, total };
        added.push(signal);
      }
      let start = BigInt(viewer.meta.end);
      let changed = false;
      let next: string | undefined;
      do {
        const page = "readAfter" in session
          ? { samples: session.readAfter(sampleIndex, Math.min(128, sequenceEnd! - sampleIndex)), nextStart: undefined }
          : await session.readWavePage(start, BigInt(tick), 128, abort.signal);
        abort.signal.throwIfAborted();
        if (!page.samples.length) break;
        const result = await viewer.backend.request("appendLiveSamples", {
          samples: page.samples.map((sample) => ({
            tick: sample.tick,
            values: channels.map(({ path, width, kind }) => {
              const value = sample.values[path];
              if (kind !== "digital") return value ?? null;
              return value?.length === width ? value.toLowerCase() : null;
            }),
          })),
        });
        changed ||= result.changed;
        if (viewer.meta.end !== result.end)
          viewer.meta = { ...viewer.meta, end: result.end };
        next = page.nextStart;
        sampleIndex += page.samples.length;
        if (sequenceEnd !== undefined && sampleIndex < sequenceEnd) next = result.end;
        if (next !== undefined) start = BigInt(next);
      } while (next !== undefined);
      if (!viewer.disposed) {
        const layout = "readAfter" in session ? session.signalLayout : undefined;
        const layoutChanged = layout && layout !== sentLayout;
        const posted = await viewer.panel.webview.postMessage({
          type: "liveSamples",
          end: viewer.meta.end,
          state: status.state,
          ...("timeSlotPaused" in status && status.timeSlotPaused ? { timeSlotEntry: tick } : {}),
          ...("signalChangePaused" in status && status.signalChangePaused ? { signalChangeTick: tick } : {}),
          changed,
          ...(added.length ? { added, total: viewer.meta.total } : {}),
          ...(layoutChanged && { liveLayout: {
            groups: layout.groups,
            hidden: layout.hidden?.flatMap(path => {
              const id = channelIds.get(path);
              return id === undefined ? [] : [id];
            }),
            rows: layout.rows.flatMap(({ path, ...row }) => {
              const id = channelIds.get(path);
              return id === undefined ? [] : [{ id, ...row }];
            }),
          } }),
        });
        if (posted && layoutChanged) sentLayout = layout;
      }
    } catch (error) {
      if (!abort.signal.aborted && !viewer.disposed) {
        log(String(error) + "\n");
        await viewer.panel.webview.postMessage({
          type: "liveSamples",
          end: viewer.meta.end,
          state: "error",
          changed: false,
        });
      }
    } finally {
      reading = false;
      if (pending) {
        pending = false;
        schedule();
      }
    }
  }
  const unsubscribe = session.onWaveUpdate(schedule);
  schedule();
  return () => {
    capture.readSignalListView = async () => document.view;
    abort.abort();
    clearTimeout(timer);
    unsubscribe();
  };
}
