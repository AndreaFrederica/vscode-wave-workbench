// SPDX-License-Identifier: MPL-2.0

import type { LiveWaveSample, LiveWaveUpdate } from "./shared/live-wave";

export class VcsSequenceFieldWave {
  constructor(readonly pass = 1) {}

  private values: Record<string, string> = {};
  private samples: LiveWaveSample[] = [];
  private listeners = new Set<() => void>();
  private state: LiveWaveUpdate["state"] = "paused";
  private tick = "0";
  private scale = "1fs";
  private bytes = 0;
  private textPaths = new Set<string>();

  isText(path: string) { return this.textPaths.has(path); }

  get closed() { return this.state === "exited" || this.state === "error"; }

  status() {
    return { state: this.state, snapshot: { tick: this.tick, scale: this.scale, values: this.values } };
  }

  get sampleCount() { return this.samples.length; }

  finish() { this.position(this.tick, this.scale, "exited"); }

  onWaveUpdate(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  position(tick: string, scale: string, state: LiveWaveUpdate["state"]) {
    if (this.closed) return;
    if (BigInt(tick) > BigInt(Number.MAX_SAFE_INTEGER)) {
      this.finishWithError();
      return;
    }
    this.state = state;
    this.scale = scale;
    this.tick = tick;
    if (this.samples.length && this.samples.at(-1)?.tick !== tick)
      this.samples.push({ tick, values: {} });
    for (const listener of this.listeners) listener();
  }

  record(tick: string, scale: string, path: string, value: string, text = false) {
    if (this.closed || (this.samples.length && (scale !== this.scale || BigInt(tick) < BigInt(this.tick)))) return;
    if (this.values[path] === value) return;
    const size = 32 + path.length + Buffer.byteLength(value);
    if (this.samples.length >= 250000 || this.bytes + size > 24 * 1024 * 1024 ||
        BigInt(tick) > BigInt(Number.MAX_SAFE_INTEGER)) {
      this.finishWithError();
      return;
    }
    this.bytes += size;
    if (text) this.textPaths.add(path);
    this.values = { ...this.values, [path]: value };
    this.samples.push({ tick, values: { [path]: value } });
    this.position(tick, scale, this.state);
  }

  readAfter(index: number, limit: number) {
    return this.samples.slice(index, index + limit);
  }

  private finishWithError() {
    this.state = "error";
    for (const listener of this.listeners) listener();
  }
}
