// SPDX-License-Identifier: MPL-2.0

import {
  createTraceRecordPool,
  isStaticBudgetStop,
  staticAssignmentPage,
  staticTraceCoverage,
  TraceContextChanged,
  traceFeedback,
  traceMermaidPages,
  traceReport,
  type TraceSourceLink,
  traceSignalScope,
  traceUriKey,
  type StaticTraceDiagram,
  type AssignmentValue,
  type TraceDirection,
  type TraceWalkProgress,
  type VideTrace,
} from "./rtl-trace";
import { remapGuard, remapLoopIndex, remapValue } from "./rtl-trace-instances";
import { loopBitDependencies } from "./rtl-trace-bits";
import { createMermaidFlowchart, mermaidMarkdownParts } from "./trace-mermaid";

type Coverage = ReturnType<typeof staticTraceCoverage>;
type Segment =
  | { signal: string; trace: VideTrace; coverage: Coverage }
  | { signal: string; error: string };

// A waveform path can resolve to a different RTL definition in another
// segment. Use the same identity for joining frontiers and merging nodes.
export function signalIdentity(signal: VideTrace["signals"][number]) {
  const { name, declaration, selectedElement, modportAlias } = signal;
  const scope = traceSignalScope(signal);
  if (!scope || !declaration) return undefined;
  const { line, character } = declaration.range.start;
  return JSON.stringify([
    scope, name, traceUriKey(declaration.uri), line, character, selectedElement, modportAlias,
    signal.proceduralLoopVariable,
  ]);
}

function rootIdentity(trace: VideTrace) {
  const root = trace.signals.find(({ id }) => id === trace.root);
  return root && signalIdentity(root);
}

// Overlapping cones can return the same case expressions and source ranges
// thousands of times. Share immutable records within one walk, after binding
// local signal IDs. Keep the original per-request trace available to callers.
function createTraceCompactor() {
  const share = createTraceRecordPool();
  // Separate the small, frequently repeated source records from large
  // case guards that can rotate through a generation in a single query.
  const source = createTraceRecordPool(2 * 1024 * 1024);
  const operand = createTraceRecordPool(4 * 1024 * 1024);
  return (trace: VideTrace): VideTrace => ({
    ...trace,
    ...(trace.compilation && { compilation: source(trace.compilation) }),
    ...(trace.simulationProject && { simulationProject: source(trace.simulationProject) }),
    signals: trace.signals.map(operand),
    assignments: trace.assignments.map((site) => ({
      ...site,
      ...(site.location && { location: source(site.location) }),
      targets: source(site.targets),
      inputs: site.inputs.map(operand),
      ...(site.process && { process: source(site.process) }),
      ...(site.port && { port: source(site.port) }),
      ...(site.generateBranches && { generateBranches: source(site.generateBranches) }),
      ...(site.value && { value: operand(site.value) }),
      ...(site.bitDependencies && { bitDependencies: operand(site.bitDependencies) }),
      ...(site.guards && { guards: site.guards.map(share) }),
      ...(site.caseEntries && { caseEntries: share(site.caseEntries) }),
    })),
  });
}

export async function followStaticFrontier(
  root: string,
  initial: VideTrace,
  limit: number,
  operation: AbortSignal,
  deadline: AbortSignal,
  query: (signal: string, abort: AbortSignal) => Promise<VideTrace>,
  assertCurrent: () => Promise<void>,
  previous: readonly Segment[] = [],
  selected?: readonly string[],
  progress?: TraceWalkProgress,
) {
  const indices = new Map([[root, 0]]);
  const pending = new Set<string>();
  type Link = { segment: number; stop: number; signal: string; identity?: string };
  const discoveredLinks: Link[] = [];
  const segments = [...previous];
  const compact = progress ? createTraceCompactor() : undefined;
  const stopReasons = new Set<string>();
  const incoming = new Map<string, Link[]>();
  const roots = new Map([[0, rootIdentity(initial)]]);
  const expanded = new Set([0]);
  const ready: number[] = [];
  const localStops: { segment: number; stop: number; identity: string; reason: string }[] = [];
  const loopDrivers = new Map<string, { nextSegment: number; loopSignal: number }>();

  function mismatched(link: Link, target: number) {
    const identity = roots.get(target);
    return !!identity && !!link.identity && identity !== link.identity;
  }
  function connect(link: Link, target: number) {
    if (mismatched(link, target)) stopReasons.add("continuationIdentityMismatch");
    else if (roots.has(target) && !expanded.has(target)) {
      expanded.add(target);
      ready.push(target);
    }
  }
  function enqueue(segment: number, trace: VideTrace, coverage: Coverage) {
    if (
      coverage.unresolvedAssignments.length ||
      coverage.compilationGaps.length ||
      coverage.incompleteCompilation
    )
      stopReasons.add("unresolvedRelations");
    const nodes = new Map(trace.signals.map((signal) => [signal.id, signal]));
    // A counter has no addressable waveform path. A different, connected
    // cone may already contain all its local drivers. Only trust the same
    // lexical declaration with both the initializer and the update visible.
    if (!trace.bitSelection && !coverage.incompleteCompilation && trace.scope === "elaborated") {
      for (const item of coverage.stops) {
        if (item.reason !== "unresolvedUpdateEvaluation") continue;
        const node = nodes.get(item.signal);
        if (!node?.proceduralLoopVariable) continue;
        const identity = signalIdentity(node);
        if (!identity || loopDrivers.has(identity) ||
            coverage.stops.some(stop => stop.signal === node.id && isStaticBudgetStop(stop.reason))) continue;
        const writes = trace.assignments.filter(site => site.targets.includes(node.id));
        if (writes.some(site => site.kind === "initialization") &&
            writes.some(site => site.kind === "blocking" && site.inputs.some(input =>
              input.kind === "data" && input.signal === node.id))) {
          loopDrivers.set(identity, { nextSegment: segment, loopSignal: node.id });
        }
      }
    }
    for (const [stop, item] of coverage.stops.entries()) {
      const node = nodes.get(item.signal);
      const requests = item.continuationSignals ?? (item.waveformSignal ? [item.waveformSignal] : []);
      if (!item.canRetrace || !requests.length) {
        const reason = item.waveformUnavailable ? "waveformUnavailable" : "unresolvedRelations";
        const identity = node?.proceduralLoopVariable && isStaticBudgetStop(item.reason)
          ? signalIdentity(node) : undefined;
        if (identity) localStops.push({ segment, stop, identity, reason });
        else stopReasons.add(reason);
        continue;
      }
      const identity = node && signalIdentity(node);
      for (const signal of requests) {
        const link = { segment, stop, signal, identity };
        discoveredLinks.push(link);
        const nextSegment = indices.get(signal);
        if (nextSegment === undefined) {
          pending.add(signal);
          const links = incoming.get(signal) ?? [];
          links.push(link);
          incoming.set(signal, links);
        } else {
          if (nextSegment === segment) stopReasons.add("noProgress");
          connect(link, nextSegment);
        }
      }
    }
  }
  function recordSegment(segment: Segment, index: number) {
    pending.delete(segment.signal);
    indices.set(segment.signal, index);
    if ("trace" in segment) {
      roots.set(index, rootIdentity(segment.trace));
      for (const link of incoming.get(segment.signal) ?? []) connect(link, index);
    } else stopReasons.add("queryFailed");
    incoming.delete(segment.signal);
    // A later stop may be the first valid connection to an earlier query.
    // Expand it once, without recursing through a long chain of aliases.
    for (const target of ready) {
      const next = segments[target - 1];
      if ("trace" in next) enqueue(target, next.trace, next.coverage);
    }
    ready.length = 0;
  }
  enqueue(0, initial, staticTraceCoverage(initial));
  previous.forEach((segment, index) => {
    recordSegment(segment, index + 1);
  });
  if (selected?.some((signal) => !pending.has(signal)))
    throw Error("A selected continuation is no longer pending.");
  const abort = AbortSignal.any([operation, deadline]);
  let budgetStop: string | undefined;
  while (
    pending.size &&
    segments.length - previous.length < limit &&
    !abort.aborted
  ) {
    budgetStop = progress?.update(segments.length, pending.size);
    if (budgetStop) break;
    const signal = selected
      ? selected[segments.length - previous.length]
      : pending.values().next().value;
    if (signal === undefined) break;
    try {
      await assertCurrent();
      abort.throwIfAborted();
      const trace = await query(signal, abort);
      await assertCurrent();
      abort.throwIfAborted();
      const coverage = staticTraceCoverage(trace);
      const segment = { signal, trace: compact ? compact(trace) : trace, coverage };
      recordSegment(segment, segments.push(segment));
    } catch (error) {
      if (abort.aborted) break;
      if (error instanceof TraceContextChanged) {
        stopReasons.add("contextChanged");
        break;
      }
      const segment = {
        signal,
        error: error instanceof Error ? error.message : String(error),
      };
      recordSegment(segment, segments.push(segment));
    }
  }
  const remaining = [...pending];
  remaining.forEach((signal, index) =>
    indices.set(signal, segments.length + index + 1),
  );
  const links: {
    segment: number; stop: number; nextSegment: number;
    identityMismatch?: true; loopSignal?: number;
  }[] = discoveredLinks.map((link) => {
    const nextSegment = indices.get(link.signal)!;
    return {
      segment: link.segment,
      stop: link.stop,
      nextSegment,
      ...(mismatched(link, nextSegment) && { identityMismatch: true as const }),
    };
  });
  for (const { segment, stop, identity, reason } of localStops) {
    const drivers = loopDrivers.get(identity);
    if (drivers && drivers.nextSegment !== segment) links.push({ segment, stop, ...drivers });
    else stopReasons.add(reason);
  }
  if (operation.aborted) stopReasons.add("cancelled");
  else if (remaining.length && !stopReasons.has("contextChanged"))
    stopReasons.add(budgetStop ?? (deadline.aborted ? "timeBudget" : "requestBudget"));

  return {
    status: stopReasons.size
      ? ("partial" as const)
      : ("resolvedWithinScope" as const),
    segments,
    links,
    remaining,
    stopReasons: [...stopReasons],
  };
}

export type StaticWalk = Awaited<ReturnType<typeof followStaticFrontier>>;

export function summarizeStaticWalk(walk: StaticWalk) {
  return {
    ...walk,
    segments: walk.segments.map((segment) =>
      "error" in segment
        ? segment
        : {
            signal: segment.signal,
            status: segment.coverage.status,
            scope: segment.coverage.scope,
            assignmentCount: segment.trace.assignments.length,
          },
    ),
  };
}

function projectedFeedback(
  assignments: readonly Pick<
    VideTrace["assignments"][number],
    "targets" | "bitDependencies"
  >[],
) {
  const stateIds = new Map<string, number>();
  const signals: { id: number; signal: number }[] = [];
  const relations: {
    assignment: number;
    targets: number[];
    inputs: { signal: number }[];
  }[] = [];
  function state(signal: number, bit: number) {
    const key = signal + ":" + bit;
    const known = stateIds.get(key);
    if (known !== undefined) return known;
    const id = signals.length;
    signals.push({ id, signal });
    stateIds.set(key, id);
    return id;
  }
  for (const [
    assignment,
    { targets, bitDependencies },
  ] of assignments.entries()) {
    if (targets.length !== 1 || !bitDependencies) continue;
    for (const { targetBit, reads } of bitDependencies) {
      const inputs = reads.flatMap(({ signal, bits }) =>
        bits.map((bit) => ({ signal: state(signal, bit) })),
      );
      if (inputs.length)
        relations.push({
          assignment,
          inputs,
          targets: [state(targets[0], targetBit)],
        });
    }
  }
  return traceFeedback({ signals, assignments: relations }).map(
    ({ assignment, signal, side }) => ({
      assignment: relations[assignment].assignment,
      signal: signals[signal].signal,
      side,
    }),
  );
}

// The same source site can have different bounds, selectors or guards in
// another binding. Include constants referenced only by expressions too.
function loopBinding(
  relation: VideTrace["assignments"][number],
  localSignals: ReadonlyMap<number, number>,
  descriptors: ReadonlyMap<number, VideTrace["signals"][number]>,
) {
  const operands = new Set([...relation.targets, ...relation.inputs.map(input => input.signal)]);
  const ids = {
    get(id: number) {
      operands.add(id);
      return localSignals.get(id);
    },
  };
  const value = relation.value && remapValue(relation.value, ids);
  const index = relation.targetIndex && remapValue(relation.targetIndex, ids);
  const guards = relation.guards?.map(({ expression, takenWhenTrue }) =>
    [expression && remapGuard(expression, ids), takenWhenTrue]);
  const bindings = [...operands].map(id => {
    const signal = descriptors.get(id);
    return [
      signal?.packedRange, signal?.signed, signal?.proceduralLoopVariable,
      signal?.parameterValue ?? signal?.instanceParameterValue ?? signal?.packageParameterValue,
      signal?.enumValue,
    ];
  });
  return [value, index, guards, relation.unresolvedControlOnly, relation.targetIndexedPart, bindings];
}

export function mergeStaticContinuationGraph(
  initial: VideTrace,
  walk?: StaticWalk,
  bitExpressions?: Map<number, AssignmentValue | undefined>,
) {
  type Signal = VideTrace["signals"][number];
  type Assignment = VideTrace["assignments"][number];
  type Relation = Omit<StaticTraceDiagram["assignments"][number], "inputs"> &
    Pick<
      Assignment,
      | "process"
      | "generateIndices"
      | "hasUnresolvedOperands"
      | "bitDependencies"
      | "fieldRead"
      | "targetField"
    > & {
      id: number;
      inputs: Pick<
        Assignment["inputs"][number],
        "signal" | "kind" | "edge" | "readBits" | "location" | "interfaceRange" | "loopIndex"
      >[];
      sources: { segment: number; assignment: number }[];
    };
  const signals: Signal[] = [];
  const assignments: Relation[] = [];
  const signalIds = new Map<string, number>();
  const relationIds = new Map<string, number>();
  const feedback: ReturnType<typeof traceFeedback> = [];
  const gaps = new Map<
    string,
    {
      signal: number;
      reason: string;
      waveformUnavailable?: true;
      declarationOnly?: true;
      unavailableBits?: number[];
      locations: Assignment["location"][];
      continuationSignals: string[];
      continuationBits?: Record<string, number>;
      stops: { segment: number; stop: number; nextSegments: number[] }[];
    }
  >();
  const links = new Map<string, StaticWalk["links"]>();
  const mismatched = new Set<number>();
  const connected = new Set([0]);
  for (const link of walk?.links ?? []) {
    const { segment, stop, nextSegment, identityMismatch } = link;
    if (identityMismatch) mismatched.add(nextSegment);
    else connected.add(nextSegment);
    const key = segment + ":" + stop;
    const targets = links.get(key) ?? [];
    targets.push(link);
    links.set(key, targets);
  }

  let root = 0;
  let hasProjection = false;
  let loopBitBudget = 16_384;
  const loopTables = new Map<string, Assignment["bitDependencies"]>();
  const traces = [
    initial,
    ...(walk?.segments ?? []).map((segment) =>
      "trace" in segment ? segment.trace : undefined,
    ),
  ];
  for (const [segment, trace] of traces.entries()) {
    if (!trace || (mismatched.has(segment) && !connected.has(segment))) continue;
    hasProjection ||= !!trace.bitSelection;
    const localSignals = new Map<number, number>();
    const localAssignments = new Map<number, number>();
    for (const signal of trace.signals) {
      const { id } = signal;
      const key = signalIdentity(signal) ?? JSON.stringify([segment, id]);
      let combined = signalIds.get(key);
      if (combined === undefined) {
        combined = signals.length;
        signals.push({ ...signal, id: combined });
        signalIds.set(key, combined);
      } else if (!signals[combined].packedRange && signal.packedRange) {
        signals[combined].packedRange = signal.packedRange;
      }
      if (signal.declarationOnly) signals[combined].declarationOnly = true;
      localSignals.set(id, combined);
    }
    if (segment === 0) root = localSignals.get(trace.root)!;
    let descriptors: Map<number, Signal> | undefined;
    const remapBits = (mappings: Assignment["bitDependencies"]) =>
      mappings?.map(({ targetBit, reads }) => ({
        targetBit,
        reads: reads.flatMap(({ signal, bits }) => {
          const combined = localSignals.get(signal);
          return combined === undefined ? [] : [{ signal: combined, bits }];
        }),
      }));
    for (const [assignment, relation] of trace.assignments.entries()) {
      const {
        kind,
        instance,
        location,
        process,
        generateIndices,
        hasUnresolvedOperands,
        hierarchicalTargets,
        targetRange,
        writtenBits,
        port,
        value,
      } = relation;
      hasProjection ||= !!(
        targetRange ||
        writtenBits ||
        port?.fromRange ||
        port?.toRange ||
        port?.fromField ||
        port?.toField ||
        port?.indexedPart ||
        port?.fromBit !== undefined ||
        port?.toBit !== undefined ||
        relation.targetField ||
        relation.fieldRead ||
        relation.targetIndex ||
        relation.targetElementIndex ||
        relation.wordRead ||
        relation.inputs.some((input) => input.readBits || input.interfaceRange)
      );
      const dependencies = {
        kind,
        primitive: relation.primitive,
        instance,
        location,
        process,
        initialOffsetFs: relation.initialOffsetFs,
        generateIndices,
        hasUnresolvedOperands,
        targetRange,
        writtenBits,
        value: value?.op === "literal" ? value : undefined,
        hierarchicalTargets: hierarchicalTargets?.map(
          ({ signal, location }) => ({
            signal: localSignals.get(signal),
            location,
          }),
        ),
        port: port && {
          ...port,
          indexSignal:
            port.indexSignal === undefined
              ? undefined
              : localSignals.get(port.indexSignal),
          indexSignals: port.indexSignals
            ?.map((signal) => localSignals.get(signal))
            .filter((signal) => signal !== undefined),
        },
        inputs: relation.inputs.map(
          ({ signal, kind, edge, readBits, location, interfaceRange, loopIndex }) => ({
            signal: localSignals.get(signal)!,
            kind,
            edge,
            ...(loopIndex && { loopIndex: remapLoopIndex(loopIndex, localSignals) }),
            readBits,
            location,
            interfaceRange,
          }),
        ),
        targets: relation.targets.map((signal) => localSignals.get(signal)!),
        fieldRead: relation.fieldRead && {
          ...relation.fieldRead,
          signal: localSignals.get(relation.fieldRead.signal)!,
        },
        targetField: relation.targetField && {
          ...relation.targetField,
          signal: localSignals.get(relation.targetField.signal)!,
        },
        bitDependencies: remapBits(relation.bitDependencies),
      };
      // Different frontier paths can reach the same loop with new local ids.
      // Cache in merged ids, including the bounds and guards that decide
      // which lanes execute. A duplicate must still hit after budget exhaustion.
      if (!relation.bitDependencies && !relation.targetElementIndex && !targetRange &&
          relation.inputs.some(input => input.loopIndex)) {
        descriptors ??= new Map(trace.signals.map(signal => [signal.id, signal]));
        const loopKey = JSON.stringify([dependencies, loopBinding(relation, localSignals, descriptors)]);
        if (loopTables.has(loopKey)) {
          dependencies.bitDependencies = loopTables.get(loopKey);
        } else if (loopBitBudget) {
          const result = loopBitDependencies(relation, descriptors, loopBitBudget);
          if (result) {
            loopBitBudget -= result.work;
            dependencies.bitDependencies = remapBits(result.mappings);
            loopTables.set(loopKey, dependencies.bitDependencies);
          }
        }
      }
      const key = JSON.stringify(dependencies);
      let combined = relationIds.get(key);
      const bitExpression =
        bitExpressions &&
        !relation.targetIndex &&
        !relation.targetElementIndex &&
        !relation.targetField &&
        !relation.fieldRead &&
        !relation.wordRead &&
        !relation.inputs.some(({ interfaceRange }) => interfaceRange) &&
        !relation.port &&
        value
          ? remapValue(value, localSignals)
          : undefined;
      if (combined === undefined) {
        combined = assignments.length;
        assignments.push({ ...dependencies, id: combined, sources: [] });
        relationIds.set(key, combined);
        if (bitExpression) bitExpressions?.set(combined, bitExpression);
      } else if (
        bitExpressions?.has(combined) &&
        JSON.stringify(bitExpressions.get(combined)) !==
          JSON.stringify(bitExpression)
      ) {
        bitExpressions.set(combined, undefined);
      }
      assignments[combined].sources.push({ segment, assignment });
      localAssignments.set(assignment, combined);
    }
    for (const { assignment, signal, side } of traceFeedback(trace)) {
      const combinedAssignment = localAssignments.get(assignment);
      const combinedSignal = localSignals.get(signal);
      if (combinedAssignment !== undefined && combinedSignal !== undefined)
        feedback.push({
          assignment: combinedAssignment,
          signal: combinedSignal,
          side,
        });
    }
    const entry = walk?.segments[segment - 1];
    const coverage =
      entry && "coverage" in entry
        ? entry.coverage
        : staticTraceCoverage(trace);
    for (const [stop, item] of coverage.stops.entries()) {
      const signal = localSignals.get(item.signal);
      if (signal === undefined) continue;
      const outgoing = links.get(segment + ":" + stop) ?? [];
      const unresolved = ({ nextSegment, identityMismatch }: StaticWalk["links"][number]) =>
        identityMismatch || nextSegment === segment || !traces[nextSegment];
      if (
        outgoing.length &&
        !outgoing.some(unresolved)
      )
        continue;
      const { waveformUnavailable, unavailableBits } = item;
      const reason = outgoing.some((link) => link.identityMismatch)
        ? "continuationIdentityMismatch"
        : item.reason;
      const key = JSON.stringify([signal, reason, waveformUnavailable]);
      let gap = gaps.get(key);
      if (!gap) {
        gap = {
          signal,
          reason,
          waveformUnavailable,
          ...(item.declarationOnly && { declarationOnly: true }),
          ...(unavailableBits ? { unavailableBits } : {}),
          stops: [],
          locations: [],
          continuationSignals: [],
        };
        gaps.set(key, gap);
      } else if (gap.unavailableBits) {
        gap.unavailableBits = unavailableBits
          ? [...new Set([...gap.unavailableBits, ...unavailableBits])]
          : undefined;
      }
      gap.stops.push({ segment, stop, nextSegments: outgoing.map((link) => link.nextSegment) });
      if (item.continuationBits)
        gap.continuationBits = { ...gap.continuationBits, ...item.continuationBits };
      for (const location of item.locations ?? [])
        if (
          !gap.locations.some(
            (known) => JSON.stringify(known) === JSON.stringify(location),
          )
        )
          gap.locations.push(location);
      const requests =
        item.continuationSignals ??
        (item.waveformSignal ? [item.waveformSignal] : []);
      if (!outgoing.length)
        for (const request of requests)
          if (!gap.continuationSignals.includes(request))
            gap.continuationSignals.push(request);
      for (const [index, link] of outgoing.entries()) {
        const request = requests[index];
        if (
          request &&
          unresolved(link) &&
          !gap.continuationSignals.includes(request)
        )
          gap.continuationSignals.push(request);
      }
    }
  }
  const bitSelection = initial.bitSelection && {
    bit: initial.bitSelection.bit,
    range: initial.bitSelection.range,
    feedbackEdges: [],
  };
  const diagram = { root, bitSelection, signals, assignments };
  // A signal-level cycle can pass through disjoint bits of one vector.
  const feedbackEdges = hasProjection
    ? [
        ...new Map(
          [...feedback, ...projectedFeedback(assignments)].map((edge) => [
            JSON.stringify(edge),
            edge,
          ]),
        ).values(),
      ]
    : traceFeedback(diagram);
  return {
    schemaVersion: 1 as const,
    ...diagram,
    bitSelection: bitSelection && { ...bitSelection, feedbackEdges },
    status: walk?.status ?? staticTraceCoverage(initial).status,
    feedbackScope: hasProjection
      ? ("segmentsAndKnownBits" as const)
      : ("merged" as const),
    feedbackEdges,
    gaps: [...gaps.values()],
  };
}

export function pageStaticContinuationGraph(
  graph: ReturnType<typeof mergeStaticContinuationGraph>,
  direction: TraceDirection,
  signal: string,
  size?: number,
  cursor?: string,
) {
  const { assignments, signals, page } = staticAssignmentPage(
    graph,
    direction,
    signal,
    ["graph", graph],
    graph.gaps,
    size,
    cursor,
  );
  const ids = new Set(assignments.map(({ id }) => id));
  const feedbackEdges = graph.feedbackEdges.filter(({ assignment }) =>
    ids.has(assignment),
  );
  const bitSelection = graph.bitSelection && {
    ...graph.bitSelection,
    feedbackEdges,
  };
  return {
    graph: { ...graph, assignments, signals, feedbackEdges, bitSelection },
    page,
  };
}

export function mergedStaticMermaid(
  graph: ReturnType<typeof mergeStaticContinuationGraph>,
) {
  const gaps = graph.gaps.map(
    ({ signal, reason, waveformUnavailable, unavailableBits }) => ({
      signal,
      reason: waveformUnavailable
        ? "Waveform signal unavailable" +
          (unavailableBits?.length
            ? " · bits " + unavailableBits.join(", ")
            : "")
        : isStaticBudgetStop(reason)
          ? "Frontier · " + reason
          : reason,
    }),
  );
  const localAssignments = new Map(
    graph.assignments.map(({ id }, index) => [id, index]),
  );
  const feedback = graph.feedbackEdges.flatMap((edge) => {
    const assignment = localAssignments.get(edge.assignment);
    return assignment === undefined ? [] : [{ ...edge, assignment }];
  });
  return traceMermaidPages(graph, feedback, gaps);
}

export function staticContinuationMermaid(root: string, walk: StaticWalk) {
  const graph = createMermaidFlowchart({
    pending: "stroke-dasharray:4 3",
    failed: "fill:#fff0f0,color:#722,stroke:#b55",
  });
  graph.node("static0", root);
  for (const [index, segment] of walk.segments.entries()) {
    const failed = "error" in segment;
    graph.node(
      "static" + (index + 1),
      segment.signal + (failed ? " · Query failed" : ""),
      { style: failed ? "failed" : undefined },
    );
  }
  for (const [index, signal] of walk.remaining.entries())
    graph.node(
      "static" + (walk.segments.length + index + 1),
      signal + " · Pending",
      { style: "pending" },
    );
  const links = new Set(
    walk.links.map(({ segment, nextSegment, identityMismatch, loopSignal }) =>
      segment + "/" + nextSegment + "/" + (identityMismatch ? "identity mismatch"
        : loopSignal !== undefined ? "shared loop drivers" : "continue")),
  );
  for (const link of links) {
    const [from, to, label] = link.split("/");
    graph.edge("static" + from, "static" + to, label, true);
  }
  return graph.pages();
}

export function* staticContinuationReportParts(
  direction: TraceDirection,
  walk: StaticWalk,
  diagrams: readonly string[],
  merged: Iterable<string>,
  link?: TraceSourceLink,
) {
  const code = (value: string) => "`" + value.replace(/[`\r\n]/g, " ") + "`";
  yield [
    "## Static trace continuations",
    "",
    walk.segments.length + " queried · " + walk.remaining.length + " pending",
    ...(walk.stopReasons.length
      ? ["", "Stop reasons · " + walk.stopReasons.join(", ")]
      : []),
    "",
    "### Combined static dependencies",
    "",
    "",
  ].join("\n");
  yield* mermaidMarkdownParts(merged);
  yield "\n\n### Continuation overview\n\n";
  yield* mermaidMarkdownParts(diagrams);
  yield "\n";
  for (const [index, segment] of walk.segments.entries()) {
    const report = "error" in segment
      ? code(segment.signal) + " · " + code(segment.error)
      : traceReport(segment.trace, direction, segment.signal, undefined, undefined, link);
    yield `\n### Static continuation ${index + 1}\n\n${report}\n`;
  }
  if (walk.remaining.length) {
    yield "\n### Pending static queries\n\n";
    for (const signal of walk.remaining) yield "- " + code(signal) + "\n";
  }
}

export function staticContinuationReport(
  ...args: Parameters<typeof staticContinuationReportParts>
) {
  return Array.from(staticContinuationReportParts(...args)).join("");
}
