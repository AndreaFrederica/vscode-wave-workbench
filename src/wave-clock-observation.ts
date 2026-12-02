// SPDX-License-Identifier: MPL-2.0

import { declaredSignalName, traceSignalScope, type VideTrace } from "./rtl-trace";
import { matchesObservedClockTrigger, observeTrigger, stableOperand } from "./rtl-trace-candidates";
import type { ObservedContext } from "./wave-analysis-observations";
import type { applyClockSdc } from "./wave-clock-sdc";
import { clockCaptureWrite, sampleClockTriState } from "./wave-clock-tristate";
import { comparisonSelection, coordinateEndpoint, packedCoordinateLayouts } from "./wave-compare-project";

type ClockReport = ReturnType<typeof applyClockSdc>;
export type ClockTrace = VideTrace & Pick<ObservedContext, "context">;
type ClockEdge = ReturnType<typeof destinationClockEdges>[number];
type ClockNode = NonNullable<NonNullable<ClockTrace["context"]>["temporalTrace"]>["nodes"][number];
type ObservedTrigger = { signal: string; edge: ClockEdge["edge"]; callbackOrdinal?: number };
type RecordedTriggerEvidence = {
  captureClock?: ClockEdge;
  selectedTrigger?: ObservedTrigger;
  triggerEvidence?: "orderedCallbacks" | "waveformCandidates";
  triggerCandidates?: ObservedTrigger[];
  processEntryOrdinal?: number;
  processEntryTick?: string;
  qualifierWaveform?: { signal: string; waveformSequence: number; enabled: boolean }[];
};

export function clockObservationSignal(destination: string, bit?: number, coordinates?: number[]) {
  if (coordinates) return coordinateEndpoint(destination, undefined, [coordinates]);
  return bit === undefined ? destination : destination + "[" + bit + ":" + bit + "]";
}

export function destinationClockEdges(report: ClockReport, destination: string) {
  const selection = comparisonSelection(destination);
  return report.domains.flatMap(({ clock, edge, members }) =>
    (edge === "rising" || edge === "falling" || edge === "either") &&
      members.some(member => member.signal === destination ||
        (selection.coordinates?.points.length === 1 || selection.range && selection.range[0] === selection.range[1]) &&
          member.signal === selection.name)
      ? [{ clock, edge }] : []);
}

function recordedCaptureTriggers(
  trace: ClockTrace,
  assignment: VideTrace["assignments"][number],
  node: ClockNode,
  clocks: ClockEdge[],
): RecordedTriggerEvidence {
  const inputs = assignment.inputs.filter(input => input.kind === "trigger");
  const endpoint = (id: number, edge: typeof inputs[number]["edge"]) => {
    if (edge !== "rising" && edge !== "falling" && edge !== "either") return;
    const declaration = trace.signals.find(signal => signal.id === id);
    if (!declaration) return;
    const scope = traceSignalScope(declaration);
    const name = declaredSignalName(declaration.name);
    return { signal: scope ? scope + "." + name : name, edge };
  };
  const clockOf = (edge: ReturnType<typeof endpoint>) =>
    edge && clocks.find(clock => clock.clock === edge.signal &&
      (clock.edge === edge.edge || clock.edge === "either"));
  const ordered = node.recordedTriggerCallbacks;
  if (ordered) {
    const triggerCandidates = ordered.flatMap(({ signal, edge, ordinal }) => {
      const event = endpoint(signal, edge);
      return event ? [{ ...event, callbackOrdinal: ordinal }] : [];
    });
    const selectedTrigger = triggerCandidates.length === 1 ? triggerCandidates[0] : undefined;
    const qualifierWaveform = node.recordedTriggerQualifications?.flatMap(({ signal, waveformSequence, enabled }) => {
      const event = endpoint(signal, "either");
      return event ? [{ signal: event.signal, waveformSequence, enabled }] : [];
    });
    return { triggerEvidence: "orderedCallbacks" as const, triggerCandidates, selectedTrigger,
      processEntryOrdinal: node.recordedProcessEntry,
      processEntryTick: node.recordedProcessEntryTick,
      ...(qualifierWaveform?.length && { qualifierWaveform }),
      captureClock: clockOf(selectedTrigger) };
  }
  if (inputs.length === 1)
    return { captureClock: clockOf(endpoint(inputs[0].signal, inputs[0].edge)) };

  const evaluationTick = node.recordedWriter?.evaluation?.tick;
  if (!evaluationTick || inputs.length < 2 || assignment.triggerResolved === false ||
      assignment.waitEntries?.length || assignment.standaloneWaitEntries?.length) return {};
  const triggerCandidates = inputs.flatMap(input => {
    const sample = trace.context?.observations.find(row => row.signal === input.signal);
    const event = endpoint(input.signal, input.edge);
    if (!event || !observeTrigger({ ...input, triggerQualifier: undefined }, sample, evaluationTick).match) return [];
    const qualifies = observeTrigger(input, sample, evaluationTick, id =>
      stableOperand(trace.context?.observations.find(row => row.signal === id), evaluationTick)).match;
    return qualifies === false ? [] : [event];
  });
  return triggerCandidates.length ? { triggerEvidence: "waveformCandidates" as const, triggerCandidates } : {};
}

export function observeClockCrossings(
  report: ClockReport,
  destination: string,
  source: string | undefined,
  trace: ClockTrace,
  operation: AbortSignal,
  domains?: { from: string; to: string },
  commitOrdinal?: number,
) {
  const crossings = report.crossings.filter(crossing =>
    crossing.destination === destination && (source === undefined || crossing.source === source) &&
    (!domains || crossing.from === domains.from && crossing.to === domains.to));
  const context = trace.context;
  const graph = context?.temporalTrace;
  const selection = context?.selectedTransition;
  const clocks = destinationClockEdges(report, destination);
  const defaultAnchor = graph?.nodes.findIndex(node => node.signal === trace.root &&
    (!selection || node.tick === selection.tick && (node.orderAtTick ?? 1) === selection.orderAtTick)) ?? -1;
  const defaultSample = graph?.nodes[defaultAnchor];
  const slot = graph && defaultSample && (graph.rootNodes ?? [defaultAnchor]).filter(index =>
    graph.nodes[index].tick === defaultSample.tick);
  const hasExecutionEvidence = slot && graph && slot.some(index => {
    const node = graph.nodes[index];
    return node.sameValueWrite || node.recordedProcessEntry !== undefined || node.recordedWaitResumes?.length;
  });
  const writes = slot && graph && (hasExecutionEvidence || selection)
    ? slot.flatMap(index => {
      const node = graph.nodes[index];
      const recorded = node.recordedWriter;
      if (node.sampleOnly || node.initialSample || !recorded) return [];
      const assignment = trace.assignments[recorded.assignment];
      if (assignment?.kind !== "nonblocking" && assignment?.kind !== "blocking") return [];
      const { evaluation } = recorded;
      return [{ index, assignment: recorded.assignment, details: {
        commitOrdinal: recorded.commitOrdinal,
        location: assignment.location,
        value: node.value,
        ...(node.sameValueWrite ? { sameValueWrite: true as const } : { changeOrder: node.orderAtTick ?? 1 }),
        ...recordedCaptureTriggers(trace, assignment, node, clocks),
        ...(node.recordedWaitResumes?.length && { waitResumes: node.recordedWaitResumes.flatMap(resume => {
          const declaration = trace.signals.find(signal => signal.id === resume.signal);
          if (!declaration) return [];
          const scope = traceSignalScope(declaration);
          const name = declaredSignalName(declaration.name);
          return [{ ...resume, signal: scope ? scope + "." + name : name }];
        }) }),
        ...(evaluation && { evaluationTick: evaluation.tick, evaluationOrdinal: evaluation.ordinal }),
      } }];
    }).sort((a, b) => a.details.commitOrdinal - b.details.commitOrdinal)
    : [];
  const selectedWrite = commitOrdinal === undefined
    ? selection ? writes.find(write => write.index === defaultAnchor) : writes.at(-1)
    : writes.find(write => write.details.commitOrdinal === commitOrdinal);
  if (commitOrdinal !== undefined && !selectedWrite)
    throw Error("No recorded destination write with commit ordinal " + commitOrdinal +
      " was found for this observation.");
  const anchor = selectedWrite?.index ?? defaultAnchor;
  const cursorWriters = context?.cursorWriters;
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
    const key = node.signal + ":" + (node.bit ?? "");
    const binding = context?.waveformBindings?.[key];
    const packed = context?.waveformCoordinates?.[key];
    const coordinates = packed && comparisonSelection(packed).coordinates?.points[0];
    const scope = declaration && traceSignalScope(declaration);
    const name = declaration && declaredSignalName(declaration.name);
    const signal = scope && name ? scope + "." + name : binding ?? name;
    return { signal, binding, bit: node.bit, ...(coordinates && { coordinates }),
      tick: node.tick, value: node.value, changeOrder: node.orderAtTick };
  });
  const storage = new Set(report.domains.flatMap(domain => domain.members.map(member => member.signal)));
  const packedStorage = new Map<string, NonNullable<ClockReport["domains"][number]["members"][number]["latchPackedRanges"]>[]>();
  for (const domain of report.domains)
    for (const { signal, latchPackedRanges } of domain.members) {
      if (!latchPackedRanges) continue;
      const ranges = packedStorage.get(signal) ?? [];
      ranges.push(latchPackedRanges);
      packedStorage.set(signal, ranges);
    }
  const observed = graph.nodes[anchor];
  const capture = context && clockCaptureWrite(trace, context, observed);
  const writer = selectedWrite?.assignment ?? capture?.assignment;
  const incoming = new Map<number, typeof graph.edges>();
  for (const edge of graph.edges) {
    if (edge.kind === "trigger" || writer !== undefined && edge.target === anchor &&
        edge.assignment !== writer && !edge.alsoAssignments?.includes(writer)) continue;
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
      const { signal, binding, coordinates } = points[node];
      const name = signal ?? binding;
      const lane = coordinates && name && coordinateEndpoint(name, undefined, [coordinates]);
      const ranges = name && packedStorage.get(name);
      const isStorage = ranges && coordinates
        ? ranges.some(({ dimensions, offsets }) => {
            const bit = packedCoordinateLayouts(dimensions, coordinates)?.[0]?.offset;
            return bit !== undefined && offsets.some(([start, end]) => start <= bit && bit < end);
          })
        : signal && storage.has(signal) || binding && storage.has(binding);
      if (node !== anchor && isStorage) {
        for (const name of [signal, binding, lane]) {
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
  const triState = context && sampleClockTriState(trace, context, graph, anchor, operation, capture);
  const captureEdge = selectedWrite?.details.captureClock ?? capture?.captureEdge;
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
    ...(capture && { captureWrite: { ...capture.captureEdge, location: capture.location } }),
    ...(selectedWrite && { recordedWrite: selectedWrite.details }),
    ...(writes.length > 1 && { recordedWrites: writes.map(write => write.details) }),
    ...(triState && { triState: triState.evidence }),
    crossings: crossings.map(crossing => {
      const domain = captureEdge && report.domains.find(domain => domain.id === crossing.to);
      if ((selectedWrite?.details.selectedTrigger && !selectedWrite.details.captureClock) ||
          (domain && captureEdge && (domain.clock !== captureEdge.clock ||
            (domain.edge !== captureEdge.edge && domain.edge !== "either"))))
        return { ...crossing, status: "unobserved" as const };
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
