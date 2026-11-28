// SPDX-License-Identifier: MPL-2.0

import { mkdtempSync, writeFileSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LiveTraceSession } from "./rtl-live-trace";
import type { Viewer } from "./viewer";

function vcdHeader(
  snapshot: NonNullable<ReturnType<LiveTraceSession["status"]>["snapshot"]>,
) {
  const channels = Object.entries(snapshot.values).map(([path, bits]) => ({
    path,
    width: bits.length,
  }));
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
    "$comment wave-workbench-live-slot-samples $end",
  ];
  for (const [index, { path, width }] of channels.entries()) {
    const parts = path.split(".");
    const name = parts.pop()!;
    for (const scope of parts) header.push(`$scope module ${scope} $end`);
    header.push(`$var wire ${width} ${index} ${name} $end`);
    for (const _ of parts) header.push("$upscope $end");
  }
  header.push("$enddefinitions $end", "");
  return { channels, scale, header: header.join("\n") };
}

export function createLiveCapture(
  session: LiveTraceSession,
  dockOnOpen = false,
) {
  const snapshot = session.status().snapshot;
  if (!snapshot) throw Error("The simulation has no waveform samples.");
  const { channels, header } = vcdHeader(snapshot);
  const filename = join(
    mkdtempSync(join(tmpdir(), "wave-live-editor-")),
    "Live Simulation.vcd",
  );
  writeFileSync(filename, header + "#0\n", { flag: "wx", mode: 0o600 });
  return { filename, channels, session, dockOnOpen };
}

export async function exportLiveCapture(
  session: LiveTraceSession,
  filename: string,
  operation: AbortSignal,
) {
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
  const { channels, header, scale } = vcdHeader(snapshot);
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
  return { scale, start: firstTick, end: snapshot.tick, sampleStarts: capturedStarts };
}

export type LiveCapture = ReturnType<typeof createLiveCapture>;

export function bindLiveCapture(
  viewer: Viewer,
  capture: LiveCapture,
  log: (text: string) => void,
) {
  const { session, channels } = capture;
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let pending = false;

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
      const tick = status.snapshot?.tick;
      if (!tick || viewer.disposed) return;
      const names = new Set(channels.map(({ path }) => path));
      const added = [];
      for (const [path, bits] of Object.entries(status.snapshot.values)) {
        if (names.has(path)) continue;
        const { signal, total } = await viewer.backend.request(
          "addLiveSignal",
          { path, live_width: bits.length },
        );
        channels.push({ path, width: bits.length });
        viewer.meta = { ...viewer.meta, total };
        added.push(signal);
      }
      let start = BigInt(viewer.meta.end);
      let changed = false;
      let next: string | undefined;
      do {
        const page = await session.readWavePage(
          start,
          BigInt(tick),
          128,
          abort.signal,
        );
        abort.signal.throwIfAborted();
        if (!page.samples.length) break;
        const result = await viewer.backend.request("appendLiveSamples", {
          samples: page.samples.map((sample) => ({
            tick: sample.tick,
            values: channels.map(({ path, width }) => {
              const bits = sample.values[path];
              return bits?.length === width ? bits.toLowerCase() : null;
            }),
          })),
        });
        changed ||= result.changed;
        if (viewer.meta.end !== result.end)
          viewer.meta = { ...viewer.meta, end: result.end };
        next = page.nextStart;
        if (next !== undefined) start = BigInt(next);
      } while (next !== undefined);
      if (!viewer.disposed)
        await viewer.panel.webview.postMessage({
          type: "liveSamples",
          end: viewer.meta.end,
          state: status.state,
          ...(status.timeSlotPaused ? { timeSlotEntry: tick } : {}),
          ...(status.signalChangePaused ? { signalChangeTick: tick } : {}),
          changed,
          ...(added.length ? { added, total: viewer.meta.total } : {}),
        });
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
    abort.abort();
    clearTimeout(timer);
    unsubscribe();
  };
}
