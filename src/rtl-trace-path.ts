// SPDX-License-Identifier: MPL-2.0

import { memorySourceLabel } from "./rtl-runtime-inputs";
import type { StaticSignalLookup } from "./rtl-static-evidence";

import {
  assignmentReference,
  declaredSignalName,
  guardEntryLabels,
  recordedTaskReport,
  staticDriverLabel,
  temporalEdgeLabel,
  temporalFeedbackReport,
  temporalGapLabel,
  loopIndexLabel,
  temporalGapUseLabel,
  traceCallbackOrdinal,
  wordWriteLabel,
  type mergeTemporalContinuationGraph,
} from "./rtl-trace";
import type { RecordedWordWriter, RecordedWriter } from "./rtl-trace-candidates";
import { temporalFeedback } from "./rtl-trace-feedback";
import { summarizeTemporalGaps, timeZeroGapNotes } from "./rtl-trace-gaps";
import { mermaidMarkdown } from "./trace-mermaid";
import { sourcePosition } from "./trace-markdown";

type TimeGraph = ReturnType<typeof mergeTemporalContinuationGraph>;
export const evidenceDiagramNodeLimit = 32;
export type TracePathMode = "shortest" | "all";
type TracePathSelector = {
  signal: string;
  tick: string;
  changeOrder?: number;
  callbackOrdinal?: number;
};

export function selectTracePathNodes(
  graph: TimeGraph,
  nodeIds: readonly number[],
  selectors: readonly unknown[],
  operation?: AbortSignal,
) {
  if (!nodeIds.length && !selectors.length)
    throw Error("Provide nodeIds or nodeSelectors for the time graph.");
  const selected = new Set(nodeIds);
  const matches = selectors.map((entry) => {
    const selector = entry as TracePathSelector | undefined;
    if (
      !selector ||
      typeof selector.signal !== "string" ||
      !selector.signal.trim() ||
      typeof selector.tick !== "string" ||
      !/^\d{1,20}$/.test(selector.tick) ||
      (selector.changeOrder !== undefined &&
        (!Number.isSafeInteger(selector.changeOrder) ||
          selector.changeOrder < 1)) ||
      (selector.callbackOrdinal !== undefined &&
        (!Number.isSafeInteger(selector.callbackOrdinal) ||
          selector.callbackOrdinal < 0))
    )
      throw Error(
        "Use a signal path and decimal tick, with an optional positive changeOrder or non-negative callbackOrdinal.",
      );
    const { signal, changeOrder, callbackOrdinal } = selector;
    const tick = BigInt(selector.tick).toString();
    const candidates: number[] = [];
    for (const [id, node] of graph.nodes.entries()) {
      if (id % 128 === 0) operation?.throwIfAborted();
      const point = node.point;
      if (
        point.tick !== tick ||
        (node.signal !== signal &&
          declaredSignalName(node.signal) !== signal &&
          (!node.waveformSignal ||
            (node.waveformSignal !== signal &&
              declaredSignalName(node.waveformSignal) !== signal))) ||
        (changeOrder !== undefined &&
          (point.sampleOnly ||
            point.initialSample ||
            point.unorderedMembers ||
            point.executionOnly ||
            (point.orderAtTick ?? 1) !== changeOrder)) ||
        (callbackOrdinal !== undefined &&
          traceCallbackOrdinal(point) !== callbackOrdinal)
      )
        continue;
      candidates.push(id);
      selected.add(id);
      if (selected.size > 16)
        throw Error(
          "Path selection exceeds 16 nodes. Refine the signal, tick or change order.",
        );
    }
    return {
      signal,
      tick,
      changeOrder,
      ...(callbackOrdinal === undefined ? {} : { callbackOrdinal }),
      nodeIds: candidates,
    };
  });
  if (!selected.size) throw Error("No time graph nodes match the selectors.");
  return { nodeIds: [...selected], matches };
}

type PathLink = {
  source: number;
  target: number;
  offset: number;
  feedback: boolean;
} & ({ edge: TimeGraph["edges"][number] } | { gap: TimeGraph["gaps"][number] });

type Route<Link> = {
  root: number;
  input: number;
  hops: number;
  conflicts: number;
  link?: Link;
};

// Map iteration visits nodes breadth first. Replacing a parent at the same
// depth preserves insertion order, so every tie is settled before the next
// layer inherits that route. Keep the original fan-in for "all" and feedback.
function shortestRoutes<Link extends { source: number }>(
  roots: readonly number[],
  incoming: ReadonlyMap<number, readonly Link[]>,
  operation?: AbortSignal,
  conflictsWithSample?: (link: Link) => boolean,
  requested?: readonly number[],
) {
  operation?.throwIfAborted();
  const routes = new Map<number, Route<Link>>();
  const searching = requested && new Set(requested);
  for (const root of roots) {
    routes.set(root, { root, input: root, hops: 0, conflicts: 0 });
    searching?.delete(root);
  }
  let depthLimit = searching?.size === 0 ? 0 : Infinity;
  for (const [node, route] of routes) {
    if (route.hops >= depthLimit) break;
    operation?.throwIfAborted();
    const hops = route.hops + 1;
    for (const link of incoming.get(node) ?? []) {
      const { source } = link;
      const previous = routes.get(source);
      if (previous && (previous.hops < hops || !previous.conflicts)) continue;
      const conflicts = route.conflicts + (conflictsWithSample?.(link) ? 1 : 0);
      if (previous && previous.conflicts <= conflicts) continue;
      routes.set(source, {
        root: route.root, input: route.hops ? route.input : source, hops, conflicts, link,
      });
      if (searching?.delete(source) && !searching.size) depthLimit = hops;
    }
  }
  return routes;
}

export function dependencyPaths<
  Link extends { source: number; target: number },
>(
  rootNodes: readonly number[],
  requested: readonly number[],
  incoming: ReadonlyMap<number, readonly Link[]>,
  mode: TracePathMode,
  operation?: AbortSignal,
  conflictsWithSample?: (link: Link) => boolean,
  indexedRoutes?: ReadonlyMap<number, Route<Link>>,
) {
  operation?.throwIfAborted();
  const routes = indexedRoutes ?? shortestRoutes(
    rootNodes, incoming, operation, conflictsWithSample, mode === "shortest" ? requested : undefined,
  );
  const selected = new Set(requested);
  const links = new Set<Link>();
  const roots = new Set<number>();
  const paths = requested.map((node) => {
    const route = routes.get(node);
    if (!route) return { node, status: "unreachable" as const };
    for (let link = route.link; link; link = routes.get(link.target)?.link) {
      links.add(link);
      selected.add(link.target);
    }
    const { root, hops } = route;
    roots.add(root);
    return { node, status: "found" as const, root, hops };
  });
  if (mode === "all") {
    const outgoing = new Map<number, Link[]>();
    // Only links that can reach a root can belong to the focused graph.
    for (const target of routes.keys())
      for (const link of incoming.get(target) ?? []) {
        const list = outgoing.get(link.source);
        if (list) list.push(link);
        else outgoing.set(link.source, [link]);
      }
    const rootIds = new Set(rootNodes);
    const reachable = [...requested];
    const visited = new Set(reachable);
    for (let index = 0; index < reachable.length; index++) {
      if (index % 128 === 0) operation?.throwIfAborted();
      const node = reachable[index];
      if (rootIds.has(node)) {
        roots.add(node);
        continue;
      }
      for (const link of outgoing.get(node) ?? []) {
        links.add(link);
        selected.add(link.target);
        if (!visited.has(link.target)) {
          visited.add(link.target);
          reachable.push(link.target);
        }
      }
    }
  }
  return { paths, selected, links, roots };
}

function incomingDependencies(graph: TimeGraph, operation?: AbortSignal) {
  const incoming = new Map<number, PathLink[]>();
  const feedback = new Set<number>();
  const joins = new Map<number, Set<number>>();
  for (const item of graph.feedbackEdges ?? []) {
    if (item.edge !== undefined) feedback.add(item.edge);
    else {
      const targets = joins.get(item.gap) ?? new Set<number>();
      targets.add(item.target);
      joins.set(item.gap, targets);
    }
  }
  function add(link: PathLink) {
    const links = incoming.get(link.target);
    if (links) links.push(link);
    else incoming.set(link.target, [link]);
  }
  for (const [index, edge] of graph.edges.entries()) {
    if (index % 1024 === 0) operation?.throwIfAborted();
    add({ source: edge.source, target: edge.target, offset: index, feedback: feedback.has(index), edge });
  }
  for (const [index, gap] of graph.gaps.entries()) {
    if (index % 1024 === 0) operation?.throwIfAborted();
    if (gap.status !== "joined" || gap.source === undefined) continue;
    for (const target of new Set([gap.target, gap.anchor])) {
      if (target !== undefined && target !== gap.source)
        add({ source: gap.source, target, offset: index, feedback: joins.get(index)?.has(target) ?? false, gap });
    }
  }
  return incoming;
}

function conflictsWithSample(link: PathLink) {
  const evidence = linkEvidence(link);
  return evidence?.rhsSample === "differs" || evidence?.callbackOrder === "sourceAfterTarget";
}

function temporalRoutes(graph: TimeGraph, operation?: AbortSignal) {
  operation?.throwIfAborted();
  const incoming = incomingDependencies(graph, operation);
  const routes = shortestRoutes(graph.roots, incoming, operation, conflictsWithSample);
  const orderedInputs = new Set<number>();
  for (const root of graph.roots)
    for (const link of incoming.get(root) ?? [])
      if (linkEvidence(link)?.continuousCause) orderedInputs.add(link.source);
  return { routes, orderedInputs, incoming };
}

// A terminal sample describes the limit of the available evidence. Even a
// non-terminal can have a missing input, so retain those boundaries as well.
export function temporalEndpoints(
  graph: TimeGraph,
  operation?: AbortSignal,
  { routes, orderedInputs, incoming } = temporalRoutes(graph, operation),
) {
  const gaps = new Map<number, Set<string>>();
  for (const gap of graph.gaps) {
    if (gap.status === "joined") continue;
    for (const node of [gap.target, gap.anchor]) {
      if (node === undefined) continue;
      const reasons = gaps.get(node) ?? new Set<string>();
      reasons.add(gap.evidence.reason);
      gaps.set(node, reasons);
    }
  }
  const endpoints = [];
  for (const [nodeId, { hops }] of routes) {
    if (nodeId % 128 === 0) operation?.throwIfAborted();
    const terminal = !incoming.has(nodeId);
    const reasons = gaps.get(nodeId);
    if (!terminal && !reasons) continue;
    const { signal, waveformSignal, point } = graph.nodes[nodeId];
    endpoints.push({
      nodeId,
      signal,
      waveformSignal,
      hops,
      tick: point.tick,
      value: point.value,
      bit: point.bit,
      changeOrder: point.orderAtTick,
      ...(point.unorderedMembers && { unorderedMembers: true }),
      beforeTick: point.beforeTick,
      elaboratedParameter: point.elaboratedParameter,
      loopIndex: point.loopIndex,
      memorySources: point.memorySources,
      packageParameter: point.packageParameter,
      enumConstant: point.enumConstant,
      observation: point.loopIndex ? "loopIndexCandidate" : point.executionOnly
        ? "execution"
        : point.initialSample
          ? "initial"
          : point.sampleOnly
            ? "sample"
            : "transition",
      terminal,
      gaps: [...(reasons ?? [])],
    });
  }
  // A single control input can have thousands of nearer boundaries. Give
  // each observed branch a place before the remaining breadth-first entries.
  // This changes display order only, never edge confidence.
  type Endpoint = (typeof endpoints)[number];
  const representatives = new Map<number, Endpoint>();
  const observed = new Set<Endpoint>();
  const samples: Endpoint[] = [];
  const constants: Endpoint[] = [];
  function rank(endpoint: Endpoint) {
    if (endpoint.hops >= evidenceDiagramNodeLimit) return 4;
    if (routes.get(endpoint.nodeId)!.conflicts) return 3;
    if (endpoint.memorySources?.some(({ word }) => word.comparison === "match"))
      return 0;
    return endpoint.tick === "0" ? 2 : 1;
  }
  // Image words often all change at tick zero. For otherwise equal matches
  // use the latest observed consumer of the word, not the image load time.
  function consumerTick(endpoint: Endpoint) {
    const link = routes.get(endpoint.nodeId)!.link;
    return BigInt(link ? graph.nodes[link.target].point.tick : endpoint.tick);
  }
  function prefer(endpoint: Endpoint, current: Endpoint) {
    const priority = rank(endpoint);
    const previous = rank(current);
    if (priority !== previous) return priority < previous;
    return priority === 0 && endpoint.hops === current.hops &&
      consumerTick(endpoint) > consumerTick(current);
  }
  for (const endpoint of endpoints) {
    if (
      endpoint.elaboratedParameter ||
      endpoint.loopIndex ||
      endpoint.enumConstant ||
      endpoint.packageParameter
    ) {
      constants.push(endpoint);
    } else if (
      endpoint.observation === "transition" ||
      endpoint.observation === "execution"
    ) {
      observed.add(endpoint);
      const { input } = routes.get(endpoint.nodeId)!;
      const current = representatives.get(input);
      if (!current || prefer(endpoint, current))
        representatives.set(input, endpoint);
    } else {
      samples.push(endpoint);
    }
  }
  const ordered: Endpoint[] = [];
  const other: Endpoint[] = [];
  for (const [input, endpoint] of representatives) {
    observed.delete(endpoint);
    if (orderedInputs.has(input)) ordered.push(endpoint);
    else other.push(endpoint);
  }
  return ordered.concat(other, [...observed], samples, constants);
}

// A continued sample can be connected both to the consuming assignment
// and to a local history anchor. Only the former inherits the use evidence.
function linkEvidence(link: PathLink) {
  if ("edge" in link) return link.edge;
  return link.gap.target === link.target ? link.gap.evidence?.use?.evidence : undefined;
}

function assignmentSites(graph: TimeGraph, segment: number, ids: number[]) {
  return ids.flatMap(id => {
    const site = graph.assignmentSources?.[segment]?.[id];
    if (!site?.location) return [];
    const { uri, range } = site.location;
    return [{ assignment: id, kind: site.kind, uri, line: range.start.line + 1 }];
  });
}

function gapReference(graph: TimeGraph, offset: number, node: number, lookup?: StaticSignalLookup) {
  const { segment, target, evidence } = graph.gaps[offset];
  const staticSignals = lookup?.(graph.gaps[offset]);
  const use = target === node ? evidence.use : undefined;
  const drivers = evidence.staticDrivers;
  return {
    record: { section: "gaps", offset },
    ...(staticSignals && { staticSignals }),
    segment,
    ...(target !== node && { historyAnchor: true }),
    ...(use && { sites: assignmentSites(graph, segment, [use.assignment]) }),
    ...(drivers && { staticSites: assignmentSites(graph, segment, drivers.assignments) }),
  };
}

function temporalEvidenceStep(graph: TimeGraph, node: number, link: PathLink) {
  // One value change can cross many parallel assignments. Keep the overview
  // bounded even when a wide bus is driven by a separate gate on each bit.
  const additionalSiteLimit = 7;
  const edge = "edge" in link ? link.edge : undefined;
  const gap = "gap" in link ? link.gap : undefined;
  const evidence = linkEvidence(link);
  const use = gap?.target === link.target ? gap.evidence?.use : undefined;
  const segment = edge?.segment ?? gap?.segment;
  const assignment = edge?.assignment ?? use?.assignment;
  const alsoAssignments = edge?.alsoAssignments?.slice(0, additionalSiteLimit);
  const sites = segment === undefined || assignment === undefined ? [] :
    assignmentSites(graph, segment, [assignment, ...(alsoAssignments ?? [])]);
  const source = graph.nodes?.[node];
  const target = graph.nodes?.[link.target];
  return {
    source: node,
    target: link.target,
    record: { section: edge ? "edges" : "gaps", offset: link.offset },
    ...(link.feedback && { feedback: true }),
    sourceSignal: source?.signal,
    sourceTick: source?.point.tick,
    sourceCallbackOrdinal: source && traceCallbackOrdinal(source.point),
    ...(source?.point.initialCallbackOrdinal !== undefined && { sourceInitialSample: true }),
    targetSignal: target?.signal,
    targetTick: target?.point.tick,
    targetCallbackOrdinal: target && traceCallbackOrdinal(target.point),
    ...(target?.point.initialCallbackOrdinal !== undefined && { targetInitialSample: true }),
    kind: evidence?.kind ?? use?.kind,
    role: edge ? (edge.role ?? edge.kind) : "continuation",
    segment,
    assignment,
    ...(gap && { continuation: {
      gap: gap.gap,
      reason: gap.evidence?.reason,
      role: use?.evidence?.role ?? use?.kind,
      ...(gap.target !== link.target && { anchor: true }),
      ...(use?.edge && { edge: use.edge }),
      ...(gap.evidence?.historyCutoff !== undefined && { historyCutoff: gap.evidence.historyCutoff }),
    } }),
    ...(sites.length && { sites }),
    ...(edge?.alsoAssignments?.length && {
      alsoAssignments,
      ...(edge.alsoAssignments.length > additionalSiteLimit && {
        omittedAssignments: edge.alsoAssignments.length - additionalSiteLimit,
      }),
    }),
    confidence: evidence?.confidence,
    timing: evidence?.timing,
    callbackOrder: evidence?.callbackOrder,
    continuousCause: evidence?.continuousCause,
    portTransfer: evidence?.portTransfer,
    driveDelay: evidence?.driveDelay,
    rhsSample: evidence?.rhsSample,
    rhsSampleEvidence: evidence?.rhsSampleEvidence,
    sourceWriteEvidence: evidence?.sourceWriteEvidence,
    controlSampleEvidence: evidence?.controlSampleEvidence,
    branchEntry: evidence?.branchEntry,
    waitResumeCause: evidence?.waitResumeCause,
    waitResumeCallbackOrdinal: evidence?.waitResumeCallbackOrdinal,
    recordedCommitOrdinal: evidence?.recordedCommitOrdinal,
    arrayIndexEvidence: evidence?.arrayIndexEvidence,
    packedIndexEvidence: evidence?.packedIndexEvidence,
  };
}

function* writerGroups({
  point, sources, recordedWordEvidence,
}: TimeGraph["nodes"][number]): Iterable<{ segment: number; writers?: RecordedWordWriter[] }> {
  if (point.recordedWordWriters?.length)
    yield { segment: sources[0].segment, writers: point.recordedWordWriters };
  else if (point.recordedWriter)
    yield { segment: sources[0].segment, writers: [point.recordedWriter] };
  if (recordedWordEvidence) yield* recordedWordEvidence;
}

// A commit belongs to an observed node, even when the incoming relation is
// only a candidate. Keep its local assignment in the writer's own segment.
function recordedPathWrites(graph: TimeGraph, ids: number[]) {
  const recordedWrites = [];
  for (const nodeId of ids) {
    const node = graph.nodes?.[nodeId];
    if (!node) continue;
    const { point } = node;
    if (!point.recordedWriter && !node.recordedWordEvidence && !point.recordedWordWriters) continue;
    const commits = new Set<number>();
    for (const { segment, writers } of writerGroups(node)) {
      for (const writer of writers ?? []) {
        if (commits.has(writer.commitOrdinal)) continue;
        // The full per-segment records remain available in the nodes section.
        if (recordedWrites.length === 32) return { recordedWrites, recordedWritesTruncated: true };
        commits.add(writer.commitOrdinal);
        const { assignment, commitOrdinal, evaluation, targetRange, contributingRanges } = writer;
        const [site] = assignmentSites(graph, segment, [assignment]);
        recordedWrites.push({
          nodeId, signal: node.signal, tick: point.tick,
          callbackOrdinal: point.valueChangeOrdinal,
          segment, assignment, site, commitOrdinal,
          evaluationOrdinal: evaluation?.ordinal,
          evaluationTick: evaluation?.tick,
          evaluationValue: evaluation?.value,
          guardEntryValues: evaluation?.guardEntryValues,
          guardEntryTicks: evaluation?.guardEntryTicks,
          guardEntryNextOrdinals: evaluation?.guardEntryNextOrdinals,
          targetRange, contributingRanges,
        });
      }
    }
  }
  return recordedWrites.length ? { recordedWrites } : undefined;
}

// Return one shortest dependency chain per boundary in the original snapshot's
// numbering. Only the overview is bounded. The graph cursor retains every link.
export function temporalEvidencePaths(
  graph: TimeGraph,
  nodeIds: readonly number[],
  operation?: AbortSignal,
  { routes } = temporalRoutes(graph, operation),
  stepOffset = 0,
) {
  operation?.throwIfAborted();
  return nodeIds.flatMap((nodeId) => {
    const path = routes.get(nodeId);
    if (!path) return [];
    const steps = [];
    let node = nodeId;
    const start = Math.min(stepOffset, path.hops);
    for (let i = 0; i < start; i++) {
      if (i % 128 === 0) operation?.throwIfAborted();
      node = routes.get(node)!.link!.target;
    }
    while (node !== path.root && steps.length < 32) {
      const link = routes.get(node)!.link!;
      steps.push(temporalEvidenceStep(graph, node, link));
      node = link.target;
    }
    // The boundary node is the first source on the next page. Include the
    // root only on the final page, including a zero-hop path.
    const ids = steps.map((step) => step.source);
    if (node === path.root && (steps.length || !stepOffset)) ids.push(node);
    return [
      {
        nodeId,
        root: path.root,
        hops: path.hops,
        steps,
        ...recordedPathWrites(graph, ids),
        ...(stepOffset && { stepOffset: start }),
        ...(start + steps.length < path.hops && { nextStepOffset: start + steps.length }),
        omitted: path.hops - start - steps.length,
      },
    ];
  });
}

export function temporalEvidencePages(graph: TimeGraph, operation?: AbortSignal, lookup?: StaticSignalLookup) {
  const tree = temporalRoutes(graph, operation);
  const endpoints = temporalEndpoints(graph, operation, tree);
  let consumers: Map<number, PathLink[]> | undefined;
  let gaps: Map<number, number[]> | undefined;

  function consumerIndex(signal: AbortSignal) {
    const result = new Map<number, PathLink[]>();
    for (const inputs of tree.incoming.values()) {
      signal.throwIfAborted();
      for (const link of inputs) {
        const list = result.get(link.source);
        if (list) list.push(link);
        else result.set(link.source, [link]);
      }
    }
    return result;
  }

  function gapIndex(signal: AbortSignal) {
    const result = new Map<number, number[]>();
    for (const [offset, gap] of graph.gaps.entries()) {
      signal.throwIfAborted();
      for (const id of new Set([gap.target, gap.anchor])) {
        if (id === undefined) continue;
        const list = result.get(id);
        if (list) list.push(offset);
        else result.set(id, [offset]);
      }
    }
    return result;
  }

  return {
    roots: graph.roots,
    endpoints,
    selectPaths(nodeIds: readonly number[], signal: AbortSignal, mode: TracePathMode = "shortest") {
      return traceGraphPaths(graph, nodeIds, signal, mode, tree);
    },
    adjacent(node: number, section: "inputs" | "consumers" | "gaps", signal: AbortSignal) {
      signal.throwIfAborted();
      if (!Number.isSafeInteger(node) || !graph.nodes[node])
        throw Error("Select a valid nodeId in the time graph snapshot.");
      if (section === "gaps") {
        const offsets = (gaps ??= gapIndex(signal)).get(node) ?? [];
        return {
          length: offsets.length,
          at: (i: number) => graph.gaps[offsets[i]],
          references: (start: number, count: number) =>
            offsets.slice(start, start + count).map(offset => gapReference(graph, offset, node, lookup)),
        };
      }
      const index = section === "inputs" ? tree.incoming : (consumers ??= consumerIndex(signal));
      const links = index.get(node) ?? [];
      return {
        length: links.length,
        at(offset: number) {
          const link = links.at(offset);
          if (!link) return;
          return {
            ...temporalEvidenceStep(graph, link.source, link),
            sourceValue: graph.nodes[link.source].point.value,
            targetValue: graph.nodes[link.target].point.value,
          };
        },
      };
    },
    // Export each shared suffix once. Every upstream and downstream link
    // refers to the same stable node IDs as timing.json and the MCP pages.
    *pathNodes(signal: AbortSignal) {
      const offsets = new Map<number, number>();
      for (const [offset, endpoint] of endpoints.entries()) offsets.set(endpoint.nodeId, offset);
      for (const [id, node] of graph.nodes.entries()) {
        if (id % 128 === 0) signal.throwIfAborted();
        const route = tree.routes.get(id);
        if (!route) continue;
        const { link, hops } = route;
        const offset = offsets.get(id);
        const inputs = tree.incoming.get(id) ?? [];
        const endpoint = offset === undefined ? undefined : endpoints[offset];
        const records = endpoint?.gaps.length ? (gaps ??= gapIndex(signal)).get(id) : undefined;
        yield {
          id, node, hops, offset,
          ...recordedPathWrites(graph, [id]),
          staticSignals: lookup?.(node),
          endpoint,
          gaps: (records ?? []).flatMap(index => {
            const gap = graph.gaps[index];
            return gap.status === "joined" ? [] : [{ gap, ...gapReference(graph, index, id, lookup) }];
          }),
          inputs: inputs.map(input => {
            const source = graph.nodes[input.source];
            return {
              id: input.source, signal: source.signal, tick: source.point.tick,
              // A tree link already has its evidence on the source node's
              // return arrow. Other uses need the site at this end instead.
              other: tree.routes.get(input.source)?.link !== input
                ? () => temporalEvidenceStep(graph, input.source, input) : undefined,
            };
          }),
          step: link && temporalEvidenceStep(graph, id, link),
        };
      }
    },
    evidencePaths(stepOffset: number, signal: AbortSignal) {
      return {
        length: endpoints.length,
        at(index: number) {
          const endpoint = endpoints.at(index);
          if (endpoint) return temporalEvidencePaths(graph, [endpoint.nodeId], signal, tree, stepOffset)[0];
        },
      };
    },
  };
}

export function traceGraphPaths(
  graph: TimeGraph & {
    nodes: (TimeGraph["nodes"][number] & { sourceNode?: number })[];
  },
  nodeIds: readonly number[],
  operation?: AbortSignal,
  mode: TracePathMode = "shortest",
  tree?: ReturnType<typeof temporalRoutes>,
) {
  const requested = [...new Set(nodeIds)];
  if (requested.some((id) => !Number.isSafeInteger(id) || !graph.nodes[id]))
    throw Error("A requested node is outside the trace graph snapshot.");

  const { paths, selected, links, roots } = dependencyPaths(
    graph.roots,
    requested,
    tree?.incoming ?? incomingDependencies(graph, operation),
    mode,
    operation,
    conflictsWithSample,
    tree?.routes,
  );
  const originalNodes = [...selected].sort((a, b) => a - b);
  const local = new Map(originalNodes.map((id, index) => [id, index]));
  const nodes = originalNodes.map((id) => ({
    ...graph.nodes[id],
    sourceNode: graph.nodes[id].sourceNode ?? id,
  }));
  const edges: TimeGraph["edges"] = [];
  const joinedGaps = new Map<
    TimeGraph["gaps"][number],
    TimeGraph["gaps"][number]
  >();
  const assignmentSources: TimeGraph["assignmentSources"] =
    graph.assignmentSources.map((sources) => sources && {});
  function retainAssignment(segment: number, assignment: number) {
    const source = graph.assignmentSources[segment]?.[assignment];
    if (source) assignmentSources[segment]![assignment] = source;
  }
  for (const link of links) {
    const source = local.get(link.source)!;
    const target = local.get(link.target)!;
    if ("edge" in link) {
      const { edge } = link;
      edges.push({ ...edge, source, target });
      retainAssignment(edge.segment, edge.assignment);
      for (const assignment of edge.alsoAssignments ?? [])
        retainAssignment(edge.segment, assignment);
      for (const origin of edge.additionalSources ?? []) {
        retainAssignment(origin.segment, origin.assignment);
        for (const assignment of origin.alsoAssignments ?? [])
          retainAssignment(origin.segment, assignment);
      }
    } else {
      const { gap } = link;
      const selectedGap = joinedGaps.get(gap) ?? {
        ...gap,
        source,
        target: undefined,
        anchor: undefined,
      };
      if (link.target === gap.target) selectedGap.target = target;
      if (link.target === gap.anchor) selectedGap.anchor = target;
      joinedGaps.set(gap, selectedGap);
    }
  }
  for (const node of nodes) {
    for (const assignment of node.point.initializationAssignments ?? [])
      retainAssignment(node.sources[0].segment, assignment);
    for (const evidence of node.recordedWordEvidence ?? []) {
      for (const writer of evidence.writers ?? [])
        retainAssignment(evidence.segment, writer.assignment);
    }
    if (node.point.recordedWriter)
      retainAssignment(
        node.sources[0].segment,
        node.point.recordedWriter.assignment,
      );
  }
  const otherGaps: TimeGraph["gaps"] = [];
  for (const gap of graph.gaps) {
    const source = gap.source === undefined ? undefined : local.get(gap.source);
    if (gap.status === "joined") {
      if (source === undefined) continue;
      // A continuation can merge into an existing node without adding a hop.
      const linked = joinedGaps.get(gap);
      const target = gap.target === gap.source ? source : linked?.target;
      const anchor = gap.anchor === gap.source ? source : linked?.anchor;
      if (target === undefined && anchor === undefined) continue;
      joinedGaps.set(gap, { ...gap, target, anchor, source });
    } else {
      const target =
        gap.target === undefined ? undefined : local.get(gap.target);
      const anchor =
        gap.anchor === undefined ? undefined : local.get(gap.anchor);
      if (target === undefined && anchor === undefined) continue;
      otherGaps.push({ ...gap, target, anchor, source });
    }
    if (gap.evidence.use)
      retainAssignment(gap.segment, gap.evidence.use.assignment);
    for (const id of gap.evidence.staticDrivers?.assignments ?? [])
      retainAssignment(gap.segment, id);
    for (const origin of gap.additionalSources ?? []) {
      retainAssignment(origin.segment, origin.assignment);
      for (const id of origin.staticDriverAssignments ?? [])
        retainAssignment(origin.segment, id);
    }
  }
  const gaps = [...joinedGaps.values(), ...otherGaps];
  return {
    mode,
    paths,
    graph: {
      ...graph,
      roots: [...roots].map((root) => local.get(root)!),
      nodes,
      edges,
      gaps,
      feedbackEdges: temporalFeedback(nodes.length, edges, gaps),
      assignmentSources,
      gapSummary: summarizeTemporalGaps(gaps, nodes),
    },
  };
}

export function tracePathReport(
  { graph, mode, paths }: ReturnType<typeof traceGraphPaths>,
  pages: Iterable<string>,
  workspace?: string,
  selectedGap?: string,
) {
  const code = (value: string) => "`" + value.replace(/[`\r\n]/g, " ") + "`";
  function writerLines(writer: RecordedWriter, segment?: number) {
    const evaluation = writer.evaluation;
    return [
      "  - " +
        (segment === undefined ? "" : "S" + segment + " · ") +
        wordWriteLabel(writer),
      ...Object.entries(evaluation?.operandValues ?? {}).map(
        ([operand, value]) =>
          "    - Recorded operand " + code(operand) + " = " + code(value),
      ),
      ...guardEntryLabels(
        evaluation?.guardEntryValues,
        evaluation?.guardEntryTicks,
        evaluation?.guardEntryNextOrdinals,
      ).map((label) => "    - " + code(label)),
      ...(evaluation?.externalSteps ?? []).map(
        ({ operation, source, value }, index) =>
          "    - External step " +
          (index + 1) +
          " · " +
          code(operation) +
          (value === undefined ? "" : " = " + code(value)) +
          " · " +
          code(source.file) +
          " L" +
          source.line +
          ":" +
          source.column +
          " · Source " +
          source.identity,
      ),
    ];
  }
  const endpoints = (gap: TimeGraph["gaps"][number]) =>
    [...new Set([gap.anchor, gap.target])]
      .filter((id) => id !== undefined)
      .map((id) => "t" + id)
      .join(", ");
  const sources = graph.assignmentSources.flatMap((assignments, segment) =>
    Object.entries(assignments ?? {}).map(
      ([id, { kind, instance, location }]) =>
        "- S" +
        segment +
        "/A" +
        (Number(id) + 1) +
        " · " +
        kind +
        (instance ? " · " + code(instance) : "") +
        " · " +
        sourcePosition(location, workspace),
    ),
  );
  return [
    "# Selected time graph paths",
    "",
    ...(selectedGap ? [selectedGap, ""] : []),
    ...(mode === "all"
      ? [
          "Every recorded branch from the selected nodes to a traced root is included. The hop counts describe the shortest routes.",
          "",
        ]
      : []),
    ...paths.map((path) =>
      path.status === "found"
        ? "- Node " +
          path.node +
          " reaches root " +
          path.root +
          " in " +
          path.hops +
          " hops."
        : "- Node " + path.node + " has no path to a root in this snapshot.",
    ),
    "",
    "Parent trace coverage · " +
      [graph.coverage.status, ...graph.coverage.reasons].join(", "),
    "",
    mermaidMarkdown(pages),
    ...temporalFeedbackReport(graph.feedbackEdges, "##"),
    "",
    "## Observed values and recorded writes",
    "",
    ...graph.nodes.flatMap((node, index) => [
      "- t" +
        index +
        " · Original node " +
        node.sourceNode +
        " · " +
        code(node.signal) +
        " @ " +
        node.point.tick +
        " " +
        graph.scale +
        "/tick" +
        (node.point.value === undefined ? "" : " · " + code(node.point.value)) +
        (node.point.unorderedMembers ? " · settled value, member order unknown" : "") +
        (node.point.orderAtTick === undefined
          ? ""
          : " · Change " + node.point.orderAtTick) +
        (node.point.valueChangeOrdinal === undefined
          ? ""
          : " · Value-change callback " + node.point.valueChangeOrdinal) +
        (node.point.initialCallbackOrdinal === undefined
          ? ""
          : " · Initial sample callback " + node.point.initialCallbackOrdinal),
      ...(node.point.loopIndex ? ["  - " + loopIndexLabel(node.point.loopIndex)] : []),
      ...(node.point.memorySources ?? []).map(load =>
        "  - " + code(memorySourceLabel(load)) + " · " + code(load.path) +
        " · SHA-256 " + code(load.sha256) +
        (load.word.bits ? " · file " + code(load.word.bits) : "") +
        (load.word.observedBits ? " · tick 0 " + code(load.word.observedBits) : ""),
      ),
      ...(node.point.recordedWriter
        ? writerLines(node.point.recordedWriter)
        : []),
      ...(node.recordedWordEvidence ?? []).flatMap(
        ({ segment, writers, unresolved }) => [
          ...(writers ?? []).flatMap((writer) => writerLines(writer, segment)),
          ...(unresolved?.length
            ? [
                "  - Unresolved bit ranges · " +
                  unresolved
                    .map((range) => "[" + range.join(":") + "]")
                    .join(", "),
              ]
            : []),
        ],
      ),
    ]),
    ...recordedTaskReport(
      graph.nodes.map(({ point }) => point),
      (point, index) =>
        "t" + index + " · " + graph.nodes[index].signal + " @ " + point.tick,
      "##",
    ),
    "",
    "## Path edges",
    "",
    ...graph.edges.map(
      (edge) =>
        "- t" +
        edge.source +
        " → t" +
        edge.target +
        " · " +
        temporalEdgeLabel(edge) +
        " · " +
        [edge.assignment, ...(edge.alsoAssignments ?? [])]
          .map(assignment => assignmentReference(edge.segment, assignment)).join(" "),
    ),
    ...graph.gaps
      .filter(({ status }) => status === "joined")
      .map((gap) => {
        const from = "t" + gap.source;
        const to = endpoints(gap);
        const segment =
          "S" +
          gap.segment +
          (gap.nextSegment === undefined ? "" : " → S" + gap.nextSegment);
        return (
          "- " +
          (to === from ? from : from + " → " + to) +
          " · Joined continuation " +
          segment +
          " · " +
          temporalGapLabel(gap.evidence) +
          (gap.evidence.use?.evidence
            ? " · " + temporalGapUseLabel(gap.evidence.use)
            : "")
        );
      }),
    ...(graph.gaps.some(({ status }) => status !== "joined")
      ? [
          "",
          "## Evidence gaps on these paths",
          "",
          ...timeZeroGapNotes(graph.gapSummary),
          ...graph.gaps.flatMap((gap) => {
            if (gap.status === "joined") return [];
            const { evidence } = gap;
            const reference =
              evidence.use &&
              "S" + gap.segment + "/A" + (evidence.use.assignment + 1);
            const lines = [
              "- " +
                code(gap.signal) +
                " @ " +
                evidence.tick +
                " → " +
                endpoints(gap) +
                " · " +
                gap.status +
                " · " +
                temporalGapLabel(evidence) +
                (reference ? " · " + reference : "") +
                staticDriverLabel(evidence, id => assignmentReference(gap.segment, id)),
            ];
            if (evidence.continuation) {
              const { signal, tick, changeOrder, historyStart } =
                evidence.continuation;
              lines.push(
                "  - Continue from " +
                  code(signal) +
                  " @ " +
                  tick +
                  (changeOrder === undefined
                    ? ""
                    : " · Change " + changeOrder) +
                  (historyStart === undefined
                    ? ""
                    : " · History start " + historyStart),
              );
            }
            return lines;
          }),
        ]
      : []),
    "",
    "## RTL assignment sources",
    "",
    ...sources,
    "",
  ].join("\n");
}
