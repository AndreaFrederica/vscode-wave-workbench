// SPDX-License-Identifier: MPL-2.0

import { randomUUID } from "node:crypto";
import { LiveWaveHistory } from "./live-wave-history";
import type { LiveSignalLayout, LiveWaveSample, LiveWaveUpdate } from "./shared/live-wave";

export type WaveChannelKind = "digital" | "text" | "real";
export type WavePackedRange = readonly [number, number];

export class VcsSequenceFieldWave {
  readonly id = randomUUID();

  constructor(readonly pass = 1, private layout?: LiveSignalLayout) {}

  get signalLayout() { return this.layout; }

  setSignalLayout(layout: LiveSignalLayout) {
    this.layout = layout;
    for (const listener of this.listeners) listener();
  }

  private values: Record<string, string> = {};
  private samples: LiveWaveSample[] = [];
  private panelHistory?: LiveWaveHistory;
  private listeners = new Set<() => void>();
  private state: LiveWaveUpdate["state"] = "paused";
  private tick = "0";
  private scale = "1fs";
  private bytes = 0;
  private kinds = new Map<string, WaveChannelKind>();
  private ranges = new Map<string, WavePackedRange>();
  private sourceSamples = new Map<string, { file: string; line: number }[]>();
  private statementSamples = new Map<string, string>();

  kind(path: string) { return this.kinds.get(path) ?? "digital"; }
  packedRange(path: string) { return this.ranges.get(path); }
  registerSourceSamples(path: string, points: { file: string; line: number }[]) {
    this.sourceSamples.set(path, points);
  }
  sourceObservations() { return Object.fromEntries(this.sourceSamples); }
  registerStatementSamples(path: string, scope: string) { this.statementSamples.set(path, scope); }
  statementObservations() { return Object.fromEntries(this.statementSamples); }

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

  waveUpdate(): LiveWaveUpdate {
    return {
      sessionId: this.id,
      state: this.state,
      scale: this.scale,
      ...this.getPanelHistory().overviewFrame(),
    };
  }

  readWaveWindow(start: bigint, end: bigint, cursor: bigint) {
    return this.getPanelHistory().read(start, end, cursor);
  }

  disposeWaveHistory() {
    this.panelHistory?.dispose();
    this.panelHistory = undefined;
  }

  private getPanelHistory() {
    if (this.panelHistory) return this.panelHistory;
    const history = new LiveWaveHistory();
    let values: Record<string, string> = {};
    for (const sample of this.samples) {
      values = { ...values, ...sample.values };
      history.push({ tick: sample.tick, values });
    }
    this.panelHistory = history;
    return history;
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
    if (this.samples.length && this.panelHistory)
      this.panelHistory.push({ tick, values: this.values });
    for (const listener of this.listeners) listener();
  }

  record(tick: string, scale: string, path: string, value: string, kind?: WaveChannelKind, range?: WavePackedRange) {
    if (this.closed || (this.samples.length && (scale !== this.scale || BigInt(tick) < BigInt(this.tick)))) return;
    if (this.values[path] === value) return;
    const size = 32 + path.length + Buffer.byteLength(value);
    if (this.samples.length >= 250000 || this.bytes + size > 24 * 1024 * 1024 ||
        BigInt(tick) > BigInt(Number.MAX_SAFE_INTEGER)) {
      this.finishWithError();
      return;
    }
    this.bytes += size;
    if (kind) this.kinds.set(path, kind);
    if (range) this.ranges.set(path, range);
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
