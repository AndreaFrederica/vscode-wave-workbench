// SPDX-License-Identifier: MPL-2.0

import { setImmediate } from "node:timers/promises";
import {
  staticGapLabels,
  temporalGapLabel,
  traceSignalPath,
} from "./rtl-trace";
import type { StaticPathGraph } from "./rtl-static-path";
import type { traceGraphPaths } from "./rtl-trace-path";
import { inline, sourcePosition } from "./trace-markdown";
import {
  traceGraphPage,
  type staticGraphSnapshot,
  type temporalGraphSnapshot,
} from "./rtl-trace-graph-page";

type TimeGraph = Parameters<typeof traceGraphPaths>[0];
export type OpenGapIndex = {
  all: number[];
  byReason: Map<string, number[]>;
};
type GapSource = {
  temporal?: TimeGraph;
  staticTrace?: { graph: StaticPathGraph };
  openGaps?: OpenGapIndex;
};

export function openGapCounts(
  snapshot: ReturnType<
    typeof staticGraphSnapshot | typeof temporalGraphSnapshot
  >,
) {
  const counts = new Map<string, number>();
  if (snapshot.kind === "temporal") {
    for (const [reason, values] of Object.entries(
      snapshot.metadata.gapSummary?.byReason ?? {},
    )) {
      const open = values.pending + values.unmatched + values.unresolved;
      if (open) counts.set(reason, open);
    }
  } else {
    for (const gap of snapshot.sections.gaps ?? [])
      counts.set(gap.reason, (counts.get(gap.reason) ?? 0) + 1);
  }
  if (counts.size)
    return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]));
}

// The missing input can have no sample of its own. Use the node already
// present on the trace side of the boundary, preserving the raw gap offset.
export function openGapAt(graph: GapSource, gapOffset: number) {
  if (!Number.isSafeInteger(gapOffset) || gapOffset < 0)
    throw Error("Invalid gapOffset.");
  if (graph.temporal) {
    const gap = graph.temporal.gaps[gapOffset];
    if (!gap || gap.status === "joined")
      throw Error("Select an open gap from the timing graph.");
    const { evidence } = gap;
    const nodeId = gap.target ?? gap.anchor;
    const node =
      nodeId === undefined ? undefined : graph.temporal.nodes[nodeId];
    return {
      gapOffset,
      nodeId,
      signal: gap.signal,
      status: gap.status,
      reason: evidence.reason,
      segment: gap.segment,
      gap: gap.gap,
      tick: evidence.tick,
      value: evidence.value,
      role: evidence.use?.kind,
      edge: evidence.use?.edge,
      bindingIssue: evidence.bindingIssue,
      location: evidence.declaration,
      locationKind: evidence.declaration && "declaration",
      detail: temporalGapLabel(evidence),
      ...(node && {
        attachment: gap.target === undefined ? "anchor" : "target",
        attachedSignal: node.signal,
        attachedTick: node.point.tick,
      }),
    };
  }
  const trace = graph.staticTrace?.graph;
  const gap = trace?.gaps[gapOffset];
  const indexed = gap && trace?.signals[gap.signal];
  const signal =
    indexed && indexed.id === gap.signal
      ? indexed
      : trace?.signals.find((s) => s.id === gap?.signal);
  if (!gap || !signal) throw Error("Select an open gap from the static graph.");
  return {
    gapOffset,
    nodeId: gap.signal,
    signal: traceSignalPath(signal),
    reason: gap.reason,
    location: gap.locations?.[0] ?? signal.declaration,
    locationKind: gap.locations?.length
      ? "site"
      : signal.declaration && "declaration",
    siteCount: gap.locations?.length ?? 0,
    detail: staticGapLabels[gap.reason] ?? gap.reason,
    status: "open" as const,
  };
}

export type OpenGap = ReturnType<typeof openGapAt>;

export function gapNote(gap: OpenGap, workspace?: string) {
  const parts = [
    `**Selected gap ${gap.gapOffset} in the parent graph**`,
    inline(gap.signal + ("tick" in gap ? ` @${gap.tick}` : "")),
    inline(gap.reason),
    inline(gap.detail),
  ];
  if ("attachedSignal" in gap && gap.attachedSignal)
    parts.push(
      `${gap.attachment} ${inline(`${gap.attachedSignal} @${gap.attachedTick}`)}`,
    );
  if (gap.location)
    parts.push(
      `${gap.locationKind} ${sourcePosition(gap.location, workspace)}`,
    );
  return parts.join(" · ");
}

// Page through large reports without scanning the joined relations on each
// request. Publish only complete indexes, keeping the order of the raw gaps.
async function indexOpenGaps(
  gaps: TimeGraph["gaps"] | StaticPathGraph["gaps"],
  operation: AbortSignal,
) {
  const index: OpenGapIndex = { all: [], byReason: new Map() };
  for (let offset = 0; offset < gaps.length; offset++) {
    if (offset && offset % 8192 === 0)
      await setImmediate(undefined, { signal: operation });
    const gap = gaps[offset];
    if ("status" in gap && gap.status === "joined") continue;
    const reason = "evidence" in gap ? gap.evidence.reason : gap.reason;
    index.all.push(offset);
    const rows = index.byReason.get(reason);
    if (rows) rows.push(offset);
    else index.byReason.set(reason, [offset]);
  }
  return index;
}

export async function openGapPage(
  graph: GapSource,
  args: Record<string, unknown>,
  filter: string,
  tick: string | undefined,
  operation: AbortSignal,
) {
  const gaps = graph.temporal?.gaps ?? graph.staticTrace!.graph.gaps;
  const index = (graph.openGaps ??= await indexOpenGaps(gaps, operation));
  let matches =
    args.gapReason === undefined
      ? index.all
      : (index.byReason.get(String(args.gapReason)) ?? []);
  if (filter || tick !== undefined) {
    const names =
      graph.staticTrace &&
      new Map(
        graph.staticTrace.graph.signals.map((s) => [s.id, traceSignalPath(s)]),
      );
    const filtered: number[] = [];
    for (let i = 0; i < matches.length; i++) {
      if (i && i % 8192 === 0)
        await setImmediate(undefined, { signal: operation });
      const gap = gaps[matches[i]];
      if (tick !== undefined && "evidence" in gap && gap.evidence.tick !== tick)
        continue;
      const name =
        typeof gap.signal === "string" ? gap.signal : names?.get(gap.signal);
      if (!filter || name?.toLowerCase().includes(filter))
        filtered.push(matches[i]);
    }
    matches = filtered;
  }
  return traceGraphPage(
    {
      length: matches.length,
      at: (index) => openGapAt(graph, matches[index]),
    },
    Number(args.offset ?? 0),
    Number(args.limit ?? 64),
  );
}
