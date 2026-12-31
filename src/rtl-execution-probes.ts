// SPDX-License-Identifier: MPL-2.0

import type { ExecutionEvent, ExecutionHeader, ExecutionSignal, ObservedExecutionSignal } from "./rtl-execution";

type ProbeRow = { line: string; offset: number; tick: bigint };

// An automatic trace asks for many different targets in the same recording.
// Share a complete, ordered prefix of validated probe rows. Keep the raw JSON
// so each query checks its own writer pairs and annotates fresh event objects.
const maxPrefixBytes = 8 * 1024 * 1024;
const maxEvents = 65_536;
const probePrefixes = new Map<string, {
  fingerprint: string;
  checkedThrough: bigint;
  prefix: ProbePrefix;
}>();

export function executionSignalKey({ instance, signal }: { instance: string; signal?: string }) {
  return JSON.stringify([instance, signal]);
}

export class ProbePrefix {
  private readonly bySignal = new Map<string, ProbeRow[]>();
  private readonly ticks: bigint[] = [];

  constructor(
    readonly header: ExecutionHeader,
    readonly observedSignals: Map<string, ObservedExecutionSignal>,
  ) {}

  append(event: ExecutionEvent, tick: bigint, line: string, offset: number) {
    // Match indexExecutionTargets: an ordinary event belongs to its signal
    // or its entire instance. Interface events can reach other instances.
    if (offset > maxPrefixBytes || event.ordinal >= maxEvents ||
        event.interfaceAccesses?.length || event.interfaceBindings?.length) return false;
    if (this.ticks.at(-1) !== tick) this.ticks.push(tick);
    const key = executionSignalKey(event);
    const rows = this.bySignal.get(key) ?? [];
    rows.push({ tick, line, offset });
    this.bySignal.set(key, rows);
    return true;
  }

  window(targets: readonly ExecutionSignal[], upper: bigint, checkedThrough: bigint) {
    const keys = new Set<string>();
    for (const target of targets) {
      keys.add(executionSignalKey(target));
      // A statement with an unresolved LHS is matched by site in its scope.
      keys.add(executionSignalKey({ instance: target.instance }));
    }
    const rows: ProbeRow[] = [];
    for (const key of keys) {
      for (const row of this.bySignal.get(key) ?? []) {
        if (row.tick > upper) break;
        rows.push(row);
      }
    }
    rows.sort((a, b) => a.offset - b.offset);
    // The streaming reader checks through the first later tick, even when
    // that tick belongs to a signal outside this projection.
    const next = this.ticks.find(tick => tick > upper);
    return {
      rows,
      header: this.header,
      observedSignals: this.observedSignals,
      checkedThrough: next === undefined ? checkedThrough : next - 1n,
    };
  }

  remember(source: string, fingerprint: string, checkedThrough: bigint) {
    const prior = probePrefixes.get(source);
    if (prior?.fingerprint === fingerprint && prior.checkedThrough >= checkedThrough) return;
    probePrefixes.delete(source);
    probePrefixes.set(source, { prefix: this, fingerprint, checkedThrough });
    if (probePrefixes.size > 2) probePrefixes.delete(probePrefixes.keys().next().value!);
  }
}

export function probeReplayWindow(
  source: string,
  fingerprint: string,
  targets: readonly ExecutionSignal[],
  upper: bigint,
) {
  const entry = probePrefixes.get(source);
  if (entry?.fingerprint === fingerprint && upper <= entry.checkedThrough)
    return entry.prefix.window(targets, upper, entry.checkedThrough);
}

export function recordedWithoutTaskProbes(source: string, fingerprint: string) {
  const entry = probePrefixes.get(source);
  return entry?.fingerprint === fingerprint && !entry.prefix.header.taskTransferProbes;
}
