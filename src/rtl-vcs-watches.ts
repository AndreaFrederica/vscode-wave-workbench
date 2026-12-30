// SPDX-License-Identifier: MPL-2.0

import { isVcsLiveSignal } from "./rtl-live-trace";
import { traceSignalPath } from "./rtl-trace";
import type { StaticPathGraph } from "./rtl-static-path";
import type { buildTemporalTrace, ObservedTraceWord } from "./rtl-trace-candidates";
import type { TimeGraphGap } from "./rtl-trace-gaps";
import { maxVcsWatches } from "./shared/live-wave";

type Watches = { signals: readonly string[]; limit: number };

export function annotateVcsWordWatches(
  graph: ReturnType<typeof buildTemporalTrace>,
  unsampled: readonly ObservedTraceWord[],
) {
  if (!unsampled.length || !graph.wordReads) return;
  const paths = new Map(unsampled.map(word => [
    `${word.array}:${word.index}`, `${word.instance}.${word.name}`,
  ]));
  const byRead = new Map<string, string[]>();
  for (const { signal, index, target, assignment, tick } of graph.wordReads) {
    const path = paths.get(`${signal}:${index}`);
    if (!path || !isVcsLiveSignal(path)) continue;
    const key = `${signal}:${target}:${assignment}:${tick}`;
    const candidates = byRead.get(key) ?? [];
    candidates.push(path);
    byRead.set(key, candidates);
  }
  for (const gap of graph.gaps) {
    const { signal, tick, use } = gap;
    if (gap.reason !== "unmapped" || use?.kind !== "data") continue;
    const paths = byRead.get(`${signal}:${use.target}:${use.assignment}:${tick}`);
    if (!paths) continue;
    gap.bindingIssue = "liveSignalUnavailable";
    if (paths.length === 1) gap.watchSignal = paths[0];
    else gap.watchSignals = paths;
  }
}

export function vcsWatchRequest(input: unknown, current?: Watches) {
  if (input === undefined) return current && { ...current, includeUpstream: false };
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => key !== "signals" && key !== "limit"))
    throw Error("vcsWatch accepts an object with optional signals and limit.");
  const requested = "signals" in input ? input.signals : [];
  const capacity = current?.limit ?? maxVcsWatches;
  const limit = "limit" in input ? input.limit : capacity;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > capacity)
    throw Error(`vcsWatch.limit must be an integer from 1 to ${capacity}.`);
  if (!Array.isArray(requested) || requested.length > limit ||
      requested.some(name => typeof name !== "string" || !isVcsLiveSignal(name)))
    throw Error(`vcsWatch.signals accepts up to ${limit} fully qualified VCS signal paths.`);
  const signals = [...new Set<string>([...(current?.signals ?? []), ...requested])];
  if (signals.length > limit) throw Error("vcsWatch.limit cannot drop existing or requested watches.");
  return { signals, limit, includeUpstream: true };
}

export function planVcsWatches(
  request: NonNullable<ReturnType<typeof vcsWatchRequest>>,
  gaps: readonly TimeGraphGap[],
  drivers?: StaticPathGraph,
) {
  const { limit, includeUpstream } = request;
  const signals = [...request.signals];
  const seen = new Set(signals);
  const pending: string[] = [];
  let omitted = 0;
  function add(name: string) {
    if (seen.has(name)) return;
    seen.add(name);
    if (signals.length < limit) signals.push(name);
    else {
      omitted++;
      if (pending.length < 64) pending.push(name);
    }
  }

  // Keep launch order (including clocks and breakpoints), then prefer
  // evidence missing from this run to speculative upstream dependencies.
  for (const { evidence, status } of gaps) {
    if (status !== "unresolved") continue;
    if (evidence.watchSignal) add(evidence.watchSignal);
    for (const path of evidence.watchSignals ?? []) add(path);
  }
  const beforeUpstream = signals.length;
  const excluded = { constants: 0, localOrDeclarationOnly: 0, unsupported: 0 };
  if (includeUpstream) {
    if (!drivers) throw Error("Planning upstream VCS watches requires a SystemVerilog driver graph.");
    for (const node of drivers.signals) {
      if (node.parameterValue || node.instanceParameter || node.instanceParameterValue ||
          node.enumValue || node.enumValueUnavailable ||
          node.packageParameterValue || node.packageParameterValueUnavailable) {
        excluded.constants++;
        continue;
      }
      if (node.proceduralLoopVariable || node.declarationOnly) {
        excluded.localOrDeclarationOnly++;
        continue;
      }
      const path = traceSignalPath(node);
      const range = node.packedRange;
      const width = node.vcsVariable?.width ?? (range && Math.abs(range[0] - range[1]) + 1);
      if (!width || width > 4096 || !node.instance || !isVcsLiveSignal(path)) {
        excluded.unsupported++;
        continue;
      }
      add(path);
    }
  }
  const added = signals.length - request.signals.length;
  if (!includeUpstream && !added && !omitted) return;
  return {
    signals, added, omitted, limit,
    ...(pending.length && { pending }),
    ...(includeUpstream && { upstream: { added: signals.length - beforeUpstream, excluded } }),
  };
}
