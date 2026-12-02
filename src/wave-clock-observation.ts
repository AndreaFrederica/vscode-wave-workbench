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
  through?: readonly string[],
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
    ...(through && { through }),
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
  const waypoints = [...(through ?? [])].reverse().map(name => {
    const selection = comparisonSelection(name);
    const selected = selection.coordinates?.points;
    if (selected?.length === 1) return coordinateEndpoint(selection.name, undefined, selected);
    const range = selection.range;
    return range && range[0] === range[1] ? selection.name + "[" + range[0] + "]" : name;
  });
  const matchesWaypoint = (node: number, waypoint: string | undefined) => {
    if (!waypoint) return false;
    const { signal, binding, bit, coordinates } = points[node];
    if (!signal) return waypoint === binding;
    if (waypoint === signal || waypoint === binding) return true;
    if (coordinates) return waypoint === coordinateEndpoint(signal, undefined, [coordinates]) ||
      waypoint === signal + coordinates.map(index => "[" + index + "]").join("");
    return bit !== undefined && waypoint === signal + "[" + bit + "]";
  };
  type StorageMember = ClockReport["domains"][number]["members"][number];
  const storage = new Map<string, StorageMember[]>();
  for (const domain of report.domains)
    for (const member of domain.members) {
      const members = storage.get(member.signal) ?? [];
      members.push(member);
      storage.set(member.signal, members);
    }
  const observed = graph.nodes[anchor];
  const capture = context && clockCaptureWrite(trace, context, observed);
  const packedWriter = observed.sequencedPackedWriter;
  const packedClock = packedWriter && declarations.get(packedWriter.signal);
  const packedScope = packedClock && traceSignalScope(packedClock);
  const packedName = packedClock && declaredSignalName(packedClock.name);
  const packedCapture: (NonNullable<typeof capture>["captureEdge"] & {
    location: VideTrace["assignments"][number]["location"];
  }) | undefined = packedWriter && packedName ? {
    clock: packedScope ? packedScope + "." + packedName : packedName,
    edge: packedWriter.edge,
    order: observed.orderAtTick ?? 1,
    waveformSequence: { clock: packedWriter.clock, destination: packedWriter.destination },
    location: trace.assignments[packedWriter.assignment].location,
  } : undefined;
  const writer = selectedWrite?.assignment ?? packedWriter?.assignment ?? capture?.assignment;
  const incoming = new Map<number, typeof graph.edges>();
  for (const edge of graph.edges) {
    if (edge.kind === "trigger" || writer !== undefined && edge.target === anchor &&
        edge.assignment !== writer && !edge.alsoAssignments?.includes(writer)) continue;
    const edges = incoming.get(edge.target) ?? [];
    edges.push(edge);
    incoming.set(edge.target, edges);
  }
  const storageNames = points.map(({ signal, binding, bit, coordinates }, node) => {
    const name = signal ?? binding;
    if (!name || node === anchor) return undefined;
    const lane = coordinates ? coordinateEndpoint(name, undefined, [coordinates])
      : bit === undefined ? undefined : name + "[" + bit + "]";
    const isStorage = (storage.get(name) ?? (binding ? storage.get(binding) : undefined))
        ?.some(({ latchPackedRanges, latchBitRanges }) => {
          if (latchPackedRanges) {
            if (!coordinates) return false;
            const { dimensions, offsets } = latchPackedRanges;
            const offset = packedCoordinateLayouts(dimensions, coordinates)?.at(-1)?.offset;
            return offset !== undefined && offsets.some(([start, end]) => start <= offset && offset < end);
          }
          return !latchBitRanges || bit !== undefined && latchBitRanges.some(([low, high]) => low <= bit && bit <= high);
      });
    if (isStorage) return [signal, binding, lane];
  });
  const walk = (allowPossible: boolean) => {
    const parents = new Map<number, number | null>([[anchor, null]]);
    const endpoints = new Map<string, number>();
    const stack = [anchor];
    for (const node of stack) {
      operation.throwIfAborted();
      const names = storageNames[node];
      if (names) {
        for (const name of names)
          if (name && !endpoints.has(name)) endpoints.set(name, node);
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
  const pathToRoot = (node: number, parents: typeof possible.parents) => {
    const path = [node];
    for (let parent = parents.get(node); parent != null; parent = parents.get(parent))
      path.push(parent);
    return path;
  };
  const packedPathKey = (path: number[]) => JSON.stringify(path.flatMap(node => {
    const { signal, bit, coordinates } = points[node];
    return coordinates ? [[signal, ...coordinates]] : waypoints.length ? [[signal, bit]] : [];
  }));
  const requestedSources = new Set(crossings.map(crossing => crossing.source));
  const witnessLimit = 64;
  type PackedWitness = { path: number[]; status: "consistentWithObservations" | "possible" };
  const packedPaths = new Map<string, Map<string, PackedWitness>>();
  const packedPathsTruncated = new Set<string>();
  if (!observed.initialSample && !observed.sampleOnly &&
      (waypoints.length || observed.bit === undefined &&
        [...possible.parents.keys()].some(node => points[node].coordinates))) {
    // Prune branches that cannot reach a requested storage node. Edges into a
    // storage endpoint are omitted because a witness stops there.
    const outgoing = new Map<number, number[]>();
    for (const [target, edges] of incoming) {
      if (!possible.parents.has(target) || storageNames[target]) continue;
      for (const { source } of edges) {
        const targets = outgoing.get(source) ?? [];
        targets.push(target);
        outgoing.set(source, targets);
      }
    }
    const endpointNames = storageNames.map(names => names?.filter(
      (name): name is string => name !== undefined && requestedSources.has(name)));
    const reachesStorage = new Set<number>();
    const reachesPacked = new Set<number>();
    const endpoints = endpointNames.flatMap((names, node) => names?.length ? [node] : []);
    for (const node of endpoints) reachesStorage.add(node);
    for (const node of reachesStorage)
      for (const target of outgoing.get(node) ?? []) reachesStorage.add(target);
    for (const node of reachesStorage)
      if (points[node].coordinates) reachesPacked.add(node);
    for (const node of reachesPacked)
      for (const target of outgoing.get(node) ?? []) reachesPacked.add(target);

    // An intermediate node can belong to several branches. Track visited
    // nodes per path so all feasible coordinate combinations can reach it.
    const onPath = new Set<number>();
    const reversed: number[] = [];
    let budget = Math.max(4096, graph.edges.length * witnessLimit);
    function collect(node: number, packed: boolean, allowPossible: boolean, waypoint: number) {
      if (!(packed || waypoints.length ? reachesStorage : reachesPacked).has(node) ||
          onPath.has(node) || budget <= 0) return;
      operation.throwIfAborted();
      budget--;
      onPath.add(node);
      reversed.push(node);
      const hasCoordinates = packed || !!points[node].coordinates;
      const endpoint = storageNames[node];
      if (node !== anchor && !endpoint && matchesWaypoint(node, waypoints[waypoint])) waypoint++;
      if (endpoint && (hasCoordinates || waypoints.length) && waypoint === waypoints.length && endpointNames[node]?.length) {
        const path = reversed.slice().reverse();
        const key = packedPathKey(path);
        for (const source of endpointNames[node]) {
          const witnesses = packedPaths.get(source) ?? new Map<string, PackedWitness>();
          if (witnesses.has(key)) continue;
          if (witnesses.size >= witnessLimit) {
            packedPathsTruncated.add(source);
            continue;
          }
          witnesses.set(key, { path, status: allowPossible || observed.inferredClockSample
            ? "possible" : "consistentWithObservations" });
          packedPaths.set(source, witnesses);
        }
      } else if (!endpoint) {
        for (const edge of incoming.get(node) ?? []) {
          if (!allowPossible && edge.confidence === "possible") continue;
          collect(edge.source, hasCoordinates, allowPossible, waypoint);
          if (budget <= 0) break;
        }
      }
      reversed.pop();
      onPath.delete(node);
    }
    collect(anchor, false, false, 0);
    collect(anchor, false, true, 0);
    if (budget <= 0)
      for (const source of requestedSources)
        if (possible.endpoints.has(source)) packedPathsTruncated.add(source);
  }
  const triState = context && sampleClockTriState(trace, context, graph, anchor, operation, capture);
  const captureEdge = selectedWrite?.details.captureClock ?? packedCapture ?? capture?.captureEdge;
  return {
    destination,
    ...(through && { through }),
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
    ...(packedCapture ? { captureWrite: packedCapture }
      : capture && { captureWrite: { ...capture.captureEdge, location: capture.location } }),
    ...(observed.packedSampleSequence && { packedSampleSequence: observed.packedSampleSequence }),
    ...(selectedWrite && { recordedWrite: selectedWrite.details }),
    ...(writes.length > 1 && { recordedWrites: writes.map(write => write.details) }),
    ...(triState && { triState: triState.evidence }),
    crossings: crossings.map(crossing => {
      const domain = captureEdge && report.domains.find(domain => domain.id === crossing.to);
      if ((selectedWrite?.details.selectedTrigger && !selectedWrite.details.captureClock) ||
          (domain && captureEdge && (domain.clock !== captureEdge.clock ||
            (domain.edge !== captureEdge.edge && domain.edge !== "either"))))
        return { ...crossing, status: "unobserved" as const };
      const alternate = packedPaths.get(crossing.source);
      if (waypoints.length) {
        const truncated = packedPathsTruncated.has(crossing.source);
        const witnesses = [...(alternate?.values() ?? [])].flatMap(({ path, status }) => {
          const witness = path.map(node => points[node]);
          const measured = triState?.route(witness.map(point => point.signal ?? point.binding ?? ""));
          if (measured?.status === "unobserved") return [];
          return [{ points: witness, status: measured?.status === "possible" ? "possible" as const : status }];
        });
        const first = witnesses.find(witness => witness.status === "consistentWithObservations") ?? witnesses[0];
        if (!first) return {
          ...crossing, status: "unobserved" as const,
          ...(truncated && { witnessesTruncated: true as const }),
        };
        return {
          ...crossing, status: first.status, witness: first.points,
          ...(witnesses.length > 1 && { witnesses }),
          ...(truncated && { witnessesTruncated: true as const }),
        };
      }
      const sampledRoute = triState?.route(crossing.path);
      if (sampledRoute) return {
        ...crossing,
        ...sampledRoute,
        ...(sampledRoute.witness && { witness: [...sampledRoute.witness, points[anchor]] }),
      };
      const found = consistent.endpoints.has(crossing.source) ? consistent : possible;
      const node = observed.initialSample || observed.sampleOnly ? undefined : found.endpoints.get(crossing.source);
      if (node === undefined) return { ...crossing, status: "unobserved" as const };
      const path = pathToRoot(node, found.parents);
      const status = found === consistent && !observed.inferredClockSample
        ? "consistentWithObservations" as const : "possible" as const;
      const key = packedPathKey(path);
      const witnesses = alternate && [
        { path, status },
        ...[...alternate].flatMap(([candidate, item]) => candidate === key ? [] : [item]),
      ];
      return {
        ...crossing, witness: path.map(node => points[node]), status,
        ...(witnesses && witnesses.length > 1 && { witnesses: witnesses.map(({ path, status }) => ({
          points: path.map(node => points[node]), status,
        })) }),
        ...(packedPathsTruncated.has(crossing.source) && { witnessesTruncated: true as const }),
      };
    }),
  };
}
