// SPDX-License-Identifier: MPL-2.0

import { declaredSignalName, traceSignalScope, type VideTrace } from "./rtl-trace";
import { matchesObservedClockTrigger } from "./rtl-trace-candidates";
import type { ObservedContext } from "./wave-analysis-observations";
import type { applyClockSdc } from "./wave-clock-sdc";
import { sampleClockTriState } from "./wave-clock-tristate";

type ClockReport = ReturnType<typeof applyClockSdc>;
export type ClockTrace = VideTrace & Pick<ObservedContext, "context">;

export function clockObservationSignal(destination: string, bit?: number) {
  return bit === undefined ? destination : destination + "[" + bit + ":" + bit + "]";
}

export function destinationClockEdges(report: ClockReport, destination: string) {
  return report.domains.flatMap(({ clock, edge, members }) =>
    (edge === "rising" || edge === "falling") && members.some(member => member.signal === destination)
      ? [{ clock, edge }] : []);
}

export function observeClockCrossings(
  report: ClockReport,
  destination: string,
  source: string | undefined,
  trace: ClockTrace,
  operation: AbortSignal,
) {
  const crossings = report.crossings.filter(crossing =>
    crossing.destination === destination && (source === undefined || crossing.source === source));
  const context = trace.context;
  const graph = context?.temporalTrace;
  const selection = context?.selectedTransition;
  const anchor = graph?.nodes.findIndex(node => node.signal === trace.root &&
    (!selection || node.tick === selection.tick && (node.orderAtTick ?? 1) === selection.orderAtTick)) ?? -1;
  const cursorWriters = context?.cursorWriters;
  const clocks = destinationClockEdges(report, destination);
  const heldAtClockEdge = !selection && graph?.nodes[anchor]?.tick !== context?.tick &&
    cursorWriters?.candidateStatus === "writersExcluded" && cursorWriters.candidates.some(candidate =>
      matchesObservedClockTrigger(trace.signals, candidate.triggers, clocks));
  if (!graph || anchor < 0) return {
    destination,
    observationTick: context?.tick,
    destinationPoint: undefined,
    ...(heldAtClockEdge && { heldAtClockEdge: true as const }),
    crossings: crossings.map(crossing => ({ ...crossing, status: "unobserved" as const })),
  };

  const declarations = new Map(trace.signals.map(signal => [signal.id, signal]));
  const points = graph.nodes.map(node => {
    const declaration = declarations.get(node.signal);
    const binding = context?.waveformBindings?.[node.signal + ":" + (node.bit ?? "")];
    const scope = declaration && traceSignalScope(declaration);
    const name = declaration && declaredSignalName(declaration.name);
    const signal = scope && name ? scope + "." + name : binding ?? name;
    return { signal, binding, bit: node.bit, tick: node.tick, value: node.value, changeOrder: node.orderAtTick };
  });
  const storage = new Set(report.domains.flatMap(domain => domain.members.map(member => member.signal)));
  const incoming = new Map<number, typeof graph.edges>();
  for (const edge of graph.edges) {
    if (edge.kind === "trigger") continue;
    const edges = incoming.get(edge.target) ?? [];
    edges.push(edge);
    incoming.set(edge.target, edges);
  }
  const walk = (allowPossible: boolean) => {
    const parents = new Map<number, number | null>([[anchor, null]]);
    const endpoints = new Map<string, number>();
    const stack = [anchor];
    for (const node of stack) {
      operation.throwIfAborted();
      const { signal, binding } = points[node];
      if (node !== anchor && (signal && storage.has(signal) || binding && storage.has(binding))) {
        for (const name of [signal, binding]) {
          if (name && !endpoints.has(name)) endpoints.set(name, node);
        }
        continue;
      }
      for (const edge of incoming.get(node) ?? []) {
        if (parents.has(edge.source) || !allowPossible && edge.confidence === "possible") continue;
        parents.set(edge.source, node);
        stack.push(edge.source);
      }
    }
    return { parents, endpoints };
  };
  const consistent = walk(false);
  const possible = walk(true);
  const observed = graph.nodes[anchor];
  const triState = context && sampleClockTriState(trace, context, graph, anchor, operation);
  return {
    destination,
    observationTick: context?.tick,
    ...(heldAtClockEdge && { heldAtClockEdge: true as const }),
    destinationPoint: {
      ...points[anchor],
      initialSample: observed.initialSample,
      sampleOnly: observed.sampleOnly,
      sampling: observed.inferredClockSample ? "inferredClockEdge" as const
        : observed.executionOnly && observed.sameValueWrite ? "recordedSameValueWrite" as const
        : "waveformChange" as const,
      ...(observed.recordedWriter && { commitOrdinal: observed.recordedWriter.commitOrdinal }),
    },
    coverage: graph.coverage,
    ...(triState && { triState: triState.evidence }),
    crossings: crossings.map(crossing => {
      const sampledRoute = triState?.route(crossing.path);
      if (sampledRoute) return {
        ...crossing,
        ...sampledRoute,
        ...(sampledRoute.witness && { witness: [...sampledRoute.witness, points[anchor]] }),
      };
      const found = consistent.endpoints.has(crossing.source) ? consistent : possible;
      let node = observed.initialSample || observed.sampleOnly ? undefined : found.endpoints.get(crossing.source);
      if (node === undefined) return { ...crossing, status: "unobserved" as const };
      const witness = [];
      while (node !== undefined) {
        witness.push(points[node]);
        node = found.parents.get(node) ?? undefined;
      }
      return { ...crossing, witness, status: found === consistent && !observed.inferredClockSample
        ? "consistentWithObservations" as const : "possible" as const };
    }),
  };
}
