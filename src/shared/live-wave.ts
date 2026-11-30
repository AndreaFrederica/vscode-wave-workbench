// SPDX-License-Identifier: MPL-2.0

export const unavailableTextSample = "<unavailable>";

export const liveScopeMime = "application/x-wave-live-scope";
export const liveScopeSignalsMime = "application/x-wave-live-scope-signals";
export const waveSignalMime = "application/x-wave-signals";
export const vcsDesignScope = /^[A-Za-z_$][\w$]*(?:\[-?\d+\]|\.[A-Za-z_$][\w$]*)*$/u;
export const vcsDesignSignal = /^[A-Za-z_$][\w$]*(?:\[-?\d+\])*(?:\.[A-Za-z_$][\w$]*(?:\[-?\d+\])*)+$/u;

export const liveCaptureCategories = ["packedmda", "mda", "struct"] as const;
export type LiveCaptureCategory = typeof liveCaptureCategories[number];

export interface LiveDesignScope {
  scopes: { path: string; kind: string }[];
  signals: { path: string; port?: boolean }[];
  collections?: { path: string; kind: "ARRAY_DYNAMIC" | "ARRAY_QUEUE" | "ARRAY_ASSOC" }[];
  objects?: string[];
  truncated: boolean;
}

export type LiveWaveSelection = { signals: string[] } | { portsOf: string } |
  { signalsOf: string; depth?: number; categories?: LiveCaptureCategory[] } |
  { browseCollection: string } | { browseObject: string };

export interface LiveWaveSample {
  tick: string;
  values: Record<string, string>;
}

export interface LiveWaveWindow {
  samples: LiveWaveSample[];
  approximate: boolean;
  cursor?: LiveWaveSample;
}

export interface LiveWaveUpdate extends LiveWaveWindow {
  sessionId: string;
  state: "paused" | "running" | "stepping" | "exited" | "error";
  scale?: string;
  failure?: string;
  historyFailure?: string;
  canAddSignals?: boolean;
  canBrowseDesign?: boolean;
  revision: number;
  firstTick?: string;
  lastTick?: string;
}
