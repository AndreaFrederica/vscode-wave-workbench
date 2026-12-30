// SPDX-License-Identifier: MPL-2.0

import type { Radix } from "./protocol";

// MAX_WATCHES in native/vpi_execution.c. Older probes use a single 64-bit mask.
export const maxVcsWatches = 4096;

export interface LiveSignalBit {
  offset: number;
  radix?: Radix;
}

export interface LiveSignalLayout {
  groups: { id: string; name: string; parent?: string; collapsed?: boolean }[];
  rows: { path: string; group?: string; radix?: Radix; expanded?: true; bits?: LiveSignalBit[] }[];
  hidden?: string[];
}

export const unavailableTextSample = "<unavailable>";

export const liveScopeMime = "application/x-wave-live-scope";
export const liveScopeSignalsMime = "application/x-wave-live-scope-signals";
export const waveSignalMime = "application/x-wave-signals";
export const vcsLiveDragMime = "application/x-wave-workbench-vcs-live";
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

export function readVcsLiveDrag(raw: unknown): { sessionId: string; selection: LiveWaveSelection } | undefined {
  if (typeof raw !== "string" || raw.length > 4096) return;
  try {
    const { sessionId, kind, path } = JSON.parse(raw);
    if (typeof sessionId !== "string" || typeof path !== "string") return;
    switch (kind) {
      case "signal": if (vcsDesignSignal.test(path)) return { sessionId, selection: { signals: [path] } }; break;
      case "object": if (vcsDesignSignal.test(path)) return { sessionId, selection: { browseObject: path } }; break;
      case "collection": if (vcsDesignSignal.test(path)) return { sessionId, selection: { browseCollection: path } }; break;
      case "ports": if (vcsDesignScope.test(path)) return { sessionId, selection: { portsOf: path } }; break;
      case "hierarchy": if (vcsDesignScope.test(path)) return { sessionId, selection: { signalsOf: path } }; break;
    }
  } catch {
    // A drag can originate from a different extension or an external window.
  }
}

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
  revealedSignals?: string[];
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
