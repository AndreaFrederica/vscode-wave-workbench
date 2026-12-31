// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import {
  isPortIndex,
  staticTraceCoverage,
  traceSignalPath,
  type VideTrace,
} from "./rtl-trace";
import { evaluateGuard } from "./rtl-trace-candidates";
import {
  caseEntryOperandIds,
  evaluateTraceValue,
  normalizeBits,
  sliceTraceBits,
  type TraceOperand,
} from "./rtl-trace-values";
import type { ObservedContext } from "./wave-analysis-observations";
import type { LiveContext } from "./wave-analysis-context";
import { recordedSelectionCommit } from "./rtl-execution";

export type DriverTrace = VideTrace & {
  signal?: string;
  context?: ObservedContext["context"] | LiveContext["context"];
  execution?: ObservedContext["execution"];
  staticCoverage?: ReturnType<typeof staticTraceCoverage>;
};

type DriverStatus =
  | "active"
  | "suppressed"
  | "possible"
  | "structural"
  | "unknown";
type Assignment = VideTrace["assignments"][number];
type Input = Assignment["inputs"][number];
type TemporalGraph = NonNullable<ObservedContext["context"]["temporalTrace"]>;
type TemporalEdge = TemporalGraph["edges"][number];
type TemporalPoint = TemporalGraph["nodes"][number];
type Candidate = NonNullable<
  ObservedContext["context"]["assignmentCandidates"]
>["candidates"][number];
type Observation = ObservedContext["context"]["observations"][number];

function sourceLocation(value: Assignment["location"] | undefined) {
  if (value)
    return {
      uri: value.uri,
      line: value.range.start.line + 1,
      character: value.range.start.character + 1,
    };
}

function pathOf(
  declaration: VideTrace["signals"][number] | undefined,
  id: number,
) {
  if (!declaration) return `Signal ${id}`;
  return traceSignalPath(declaration);
}

export function traceDriverTarget(driverId: string) {
  const match = /^v1\.([A-Za-z0-9_-]{1,8192})\.[A-Za-z0-9_-]{43}$/.exec(
    driverId,
  );
  if (!match) throw Error("Invalid trace driver ID.");
  const path = Buffer.from(match[1], "base64url").toString("utf8");
  if (!path || Buffer.from(path).toString("base64url") !== match[1])
    throw Error("Invalid trace driver ID.");
  return path;
}

function traceDriverId(target: string, assignment: Assignment) {
  const site = assignment.location;
  const identity = [
    assignment.instance ?? "",
    assignment.kind,
    site.uri,
    site.range.start.line,
    site.range.start.character,
    site.range.end?.line,
    site.range.end?.character,
    assignment.targetRange,
    assignment.targetField?.field,
    assignment.targetCoordinates,
  ];
  const digest = createHash("sha256")
    .update(JSON.stringify(identity))
    .digest("base64url");
  return `v1.${Buffer.from(target).toString("base64url")}.${digest}`;
}

function getAnchor(
  graph: TemporalGraph,
  root: number,
  selected: ObservedContext["context"]["selectedTransition"],
) {
  // Upstream dependencies can reference an earlier observation of the root itself.
  // The graph's root indices distinguish those samples from the requested event.
  return (graph.rootNodes ?? [0]).find((index) => {
    const point = graph.nodes[index];
    return (
      point?.signal === root &&
      (!selected ||
        (point.signal === selected.signal &&
          point.tick === selected.tick &&
          (point.orderAtTick ?? 1) === selected.orderAtTick))
    );
  });
}

function driverStatus(
  context: DriverTrace["context"],
  anchor: TemporalPoint | undefined,
  recorded: boolean,
  edges: TemporalEdge[],
  candidate: Candidate | undefined,
  targetUnchanged: boolean,
): { status: DriverStatus; evidence?: string } {
  if (recorded) return { status: "active", evidence: "recordedCommit" };
  if (!context) return { status: "structural" };
  if (!anchor) return { status: "unknown" };
  if (targetUnchanged && !edges.length)
    return { status: "suppressed", evidence: "targetUnchanged" };
  if (edges.some((edge) => edge.continuousCause))
    return { status: "active", evidence: "orderedContinuousCause" };
  if (
    edges.some(
      (edge) =>
        edge.confidence === "consistentWithObservations" &&
        edge.rhsSample !== "differs",
    )
  )
    return { status: "active", evidence: "consistentWithObservations" };
  if (candidate?.status === "contradictedByObservations" && !edges.length)
    return { status: "suppressed", evidence: candidate.status };
  if (candidate?.status === "consistentWithObservations" && !edges.length)
    return { status: "active", evidence: candidate.status };
  return candidate || edges.length
    ? { status: "possible", evidence: "possible" }
    : { status: "unknown" };
}

function declaredConstant(signal: VideTrace["signals"][number] | undefined) {
  return (
    signal?.enumValue ??
    signal?.packageParameterValue ??
    signal?.instanceParameterValue ??
    signal?.parameterValue
  );
}

function cursorOperand(
  observation: Observation | undefined,
  declaration: VideTrace["signals"][number] | undefined,
): TraceOperand | undefined {
  if (!observation) {
    const constant = declaredConstant(declaration);
    return (
      constant && {
        ...constant,
        width: constant.bits.length,
        range: declaration?.packedRange,
      }
    );
  }
  if (observation.real || observation.projected) return;
  const { width, value, signed, range } = observation;
  const bits =
    observation.status === "observed" ? normalizeBits(value, width) : undefined;
  const declaredRange = declaration?.packedRange;
  if (
    declaredRange &&
    range &&
    (declaredRange[0] !== range[0] || declaredRange[1] !== range[1])
  )
    return {
      width: Math.abs(declaredRange[0] - declaredRange[1]) + 1,
      bits,
      signed,
      range: declaredRange,
      sampledRange: range,
    };
  if (
    declaredRange &&
    Math.abs(declaredRange[0] - declaredRange[1]) + 1 !== width
  )
    return;
  return {
    width,
    bits,
    signed: signed ?? declaration?.signed,
    range: range ?? declaredRange,
  };
}

function cursorGuardState(
  assignment: Assignment,
  read: (signal: number) => TraceOperand | undefined,
) {
  const guards = (assignment.guards ?? []).map((guard) => {
    const value = guard.expression && evaluateGuard(guard.expression, read);
    return {
      location: sourceLocation(guard.location),
      ...(guard.caseSelector && {
        caseSelector: sourceLocation(guard.caseSelector),
      }),
      expected: guard.takenWhenTrue,
      value: value ?? null,
      match:
        value == null || value === "x"
          ? null
          : (value === 1) === guard.takenWhenTrue,
    };
  });
  const state = guards.some((guard) => guard.match === false)
    ? "excluded"
    : assignment.hasUnresolvedOperands ||
        assignment.unresolvedControlOnly ||
        guards.some((guard) => guard.match === null)
      ? "unknown"
      : guards.length
        ? "matched"
        : "unguarded";
  return {
    guardState: state,
    guardActive: state === "unknown" ? null : state !== "excluded",
    guards,
  };
}

function cursorContinuousDrive(
  assignment: Assignment,
  target: VideTrace["signals"][number] | undefined,
  observation: Observation | undefined,
  read: (signal: number) => TraceOperand | undefined,
) {
  if (
    (assignment.kind !== "continuous" && assignment.kind !== "primitive") ||
    !assignment.delayFreeContinuous ||
    !assignment.value ||
    assignment.hasUnresolvedOperands ||
    assignment.targets.length !== 1 ||
    assignment.targetIndex ||
    assignment.targetElementIndex ||
    assignment.targetField ||
    assignment.targetCoordinates?.length
  )
    return;
  const range =
    assignment.targetRange ?? target?.packedRange ?? observation?.range;
  const width = range
    ? Math.abs(range[0] - range[1]) + 1
    : observation?.projected
      ? undefined
      : observation?.width;
  if (width === undefined) return;
  const bits = evaluateTraceValue(assignment.value, width, read)?.bits;
  if (bits === undefined) return { state: "unavailable" };
  return {
    bits,
    range,
    state: /^z+$/.test(bits)
      ? "highImpedance"
      : bits.includes("z")
        ? "partiallyHighImpedance"
        : "nonZ",
  };
}

// A driver and the resolved waveform can have different values at the cursor.
// Compare only aligned bits. This observation is independent of the writer
// selected for an earlier transition, even when both occur in the same tick.
function compareCursorDrive(
  drive: ReturnType<typeof cursorContinuousDrive>,
  target: VideTrace["signals"][number],
  observation: Observation | undefined,
) {
  if (!drive?.bits || observation?.status !== "observed" || observation.real)
    return;
  let driven = drive.bits;
  let observed = normalizeBits(
    observation.value,
    observation.projected ? 1 : observation.width,
  );
  if (!observed) return;
  let sample = observation.range ?? target.packedRange;
  if (observation.projected) {
    if (observation.bit === undefined) return;
    sample = [observation.bit, observation.bit];
  }
  let range = drive.range;
  if (range && sample) {
    if (observed.length < driven.length) {
      const slice = sliceTraceBits(driven, range, sample[0], sample[1]);
      if (!slice || slice.length !== observed.length) return;
      driven = slice;
      range = sample;
    } else {
      observed = sliceTraceBits(observed, sample, range[0], range[1]);
      if (!observed || driven.length !== observed.length) return;
    }
  } else if (range || sample || driven.length !== observed.length) {
    return;
  }
  return {
    driven,
    observed,
    range,
    status: driven === observed ? "matches" : "differs",
  };
}

export function summarizeDrivers(
  trace: DriverTrace,
  rootSignal?: string | number,
  {
    maxDrivers = 256,
    prioritizeEvidence = false,
    assignment: onlyAssignment,
    driverId,
  }: {
    maxDrivers?: number;
    prioritizeEvidence?: boolean;
    assignment?: number;
    driverId?: string;
  } = {},
) {
  const { context } = trace;
  const graph =
    context?.sourceMatch !== "mismatched" ? context?.temporalTrace : undefined;
  const declarations = new Map(
    trace.signals.map((signal) => [signal.id, signal]),
  );
  const root =
    rootSignal === undefined
      ? trace.root
      : typeof rootSignal === "number"
        ? rootSignal
        : trace.signals.find(
            (signal) => pathOf(signal, signal.id) === rootSignal,
          )?.id;
  if (root === undefined || !declarations.has(root))
    throw Error("Trace target signal is unavailable.");
  const rtlTarget = pathOf(declarations.get(root), root);
  const target = graph && getAnchor(graph, root, context?.selectedTransition);
  const point = target === undefined ? undefined : graph?.nodes[target];
  const anchor = point && !point.sampleOnly ? point : undefined;
  const observations = new Map(
    context?.observations.map((observation) => [
      observation.signal,
      observation,
    ]),
  );
  const cursorInputs = new Map<number, TraceOperand | undefined>();
  const readCursor = (id: number) => {
    if (!cursorInputs.has(id))
      cursorInputs.set(
        id,
        cursorOperand(observations.get(id), declarations.get(id)),
      );
    return cursorInputs.get(id);
  };
  const valueAtCursor = (id: number, bit?: number) => {
    if (!context) return;
    const declaration = declarations.get(id);
    const observation = observations.get(id);
    if (observation?.projected && bit !== undefined && observation.bit !== bit)
      return;
    const bits = observation
      ? observation.value
      : declaredConstant(declaration)?.bits;
    if (bit === undefined || observation?.projected || bits === undefined)
      return bits;
    return sliceTraceBits(
      bits,
      observation?.range ?? declaration?.packedRange,
      bit,
      bit,
    );
  };
  const matchingEdges = new Map<number, TemporalEdge[]>();
  if (anchor) {
    for (const edge of graph.edges) {
      if (edge.target !== target || !graph.nodes[edge.source]) continue;
      for (const assignment of [
        edge.assignment,
        ...(edge.alsoAssignments ?? []),
      ]) {
        const edges = matchingEdges.get(assignment) ?? [];
        edges.push(edge);
        matchingEdges.set(assignment, edges);
      }
    }
  }
  const recordedWriters = new Map<number, number[]>();
  for (const writer of [
    anchor?.recordedWriter,
    ...(anchor?.recordedWordWriters ?? []),
  ]) {
    if (writer) {
      const ordinals = recordedWriters.get(writer.assignment) ?? [];
      if (!ordinals.includes(writer.commitOrdinal))
        ordinals.push(writer.commitOrdinal);
      recordedWriters.set(writer.assignment, ordinals);
    }
  }
  const samples = context?.assignmentCandidates;
  // These candidates are evaluated at the last recorded change. They apply to
  // the selected graph node only if it represents the same unambiguous change.
  const candidates = new Map<number, Candidate>();
  const aligned =
    root === trace.root &&
    anchor &&
    samples?.status === "observedChange" &&
    !samples.multipleChangesAtTick &&
    anchor.tick === samples.change.tick &&
    anchor.value === samples.change.value;
  if (aligned)
    for (const candidate of samples.candidates)
      candidates.set(candidate.assignment, candidate);

  const limit = Math.max(1, Math.min(4096, maxDrivers));
  const diagnostics: string[] = [];
  const staticCoverage = trace.staticCoverage ?? staticTraceCoverage(trace);
  const temporalCoverage = graph?.coverage;
  if (staticCoverage.status === "partial") diagnostics.push("staticCoverage");
  if (
    graph &&
    (temporalCoverage?.status === "partial" ||
      graph.gaps.length ||
      graph.gapsTruncated)
  )
    diagnostics.push("temporalCoverage");
  if (context?.sourceMatch === "mismatched") diagnostics.push("sourceMismatch");
  if (!anchor) diagnostics.push("missingTargetObservation");
  const anchorOrdinal = anchor?.unorderedMembers ? undefined : anchor?.orderAtTick ?? 1;
  if (anchor?.unorderedMembers) diagnostics.push("unprovenMemberOrder");
  if (
    anchor &&
    !context?.selectedTransition &&
    graph?.rootNodes?.some((index) => {
      const other = graph.nodes[index];
      return (
        other?.signal === root &&
        other.tick === anchor.tick &&
        !other.unorderedMembers && (other.orderAtTick ?? 1) !== anchorOrdinal
      );
    })
  )
    diagnostics.push("multipleChangesAtTick");

  function contributor(
    input: Input | undefined,
    node: TemporalPoint | undefined,
    edge: TemporalEdge | undefined,
    status: DriverStatus,
    sourceRole?: "index" | "control",
  ) {
    const id = node?.signal ?? input.signal;
    const observation = observations.get(id);
    const waveformSignal =
      context?.waveformBindings?.[id + ":" + (node?.bit ?? "")] ??
      observation?.waveformSignal;
    const kind = edge?.kind ?? input.kind;
    const role =
      edge?.role === "condition"
        ? "control"
        : (edge?.role ?? sourceRole ?? kind);
    // An observed four-state X/Z is a value. Absence of a sampled value is reported independently.
    const confidence = edge?.confidence;
    const cursorValue = valueAtCursor(id, node?.bit);
    const constant = declaredConstant(declarations.get(id))?.bits;
    // Keep the input's writer separate from the driver of the requested
    // signal. A composite word can have a different writer per slice.
    const writer = node?.recordedWordWriters?.length
      ? undefined
      : node?.recordedWriter;
    const site = writer && trace.assignments[writer.assignment];
    return {
      signal: waveformSignal ?? pathOf(declarations.get(id), id),
      rtlSignal: pathOf(declarations.get(id), id),
      signalId: id,
      kind,
      role,
      status: edge
        ? !node || node.value === undefined
          ? "unknown"
          : edge.continuousCause ||
              (confidence === "consistentWithObservations" &&
                edge.rhsSample !== "differs")
            ? "active"
            : "possible"
        : status === "active"
          ? "unknown"
          : status,
      ...(input && {
        location: sourceLocation(input.location),
        edge: input.edge ?? undefined,
        ...(input.readBits && { readBits: input.readBits }),
      }),
      ...(node && {
        tick: node.tick,
        value: node.value,
        changeOrder: node.orderAtTick,
        ...(node.valueChangeOrdinal !== undefined && { callbackOrdinal: node.valueChangeOrdinal }),
        ...(node.initialCallbackOrdinal !== undefined && { initialCallbackOrdinal: node.initialCallbackOrdinal }),
        bit: node.bit,
        beforeTick: node.beforeTick,
        sampleOnly: node.sampleOnly,
        initialSample: node.initialSample,
        ...(node.unorderedMembers && { unorderedMembers: true }),
        executionOnly: node.executionOnly,
        evaluationOrdinal: node.operandEvaluationOrdinal,
        elaboratedParameter: node.elaboratedParameter,
        loopIndex: node.loopIndex,
        enumConstant: node.enumConstant,
        packageParameter: node.packageParameter,
      }),
      ...(site && {
        sourceWrite: {
          assignment: writer.assignment,
          kind: site.kind,
          location: sourceLocation(site.location),
          targetRange: writer.targetRange,
          evaluationOrdinal: writer.evaluation?.ordinal,
          evaluationTick: writer.evaluation?.tick,
          commitOrdinal: writer.commitOrdinal,
          callbackOrdinal: node.valueChangeOrdinal,
        },
      }),
      ...(confidence && {
        confidence,
        timing: edge.timing,
        callbackOrder: edge.callbackOrder,
        portTransfer: edge.portTransfer,
        continuousCause: edge.continuousCause,
        driveDelay: edge.driveDelay,
        rhsSample: edge.rhsSample,
        rhsSampleEvidence: edge.rhsSampleEvidence,
        controlSampleEvidence: edge.controlSampleEvidence,
        branchEntry: edge.branchEntry,
      }),
      ...(cursorValue !== undefined && { cursorValue }),
      ...(constant !== undefined && { constant }),
    };
  }

  const counts: Record<DriverStatus, number> = {
    active: 0,
    suppressed: 0,
    possible: 0,
    structural: 0,
    unknown: 0,
  };
  const matches: (ReturnType<typeof driverStatus> & {
    assignment: number;
    source: Assignment;
    edges: TemporalEdge[];
    commits?: number[];
    id: string;
    candidate?: Candidate;
  })[] = [];
  const unchangedTargets = new Set(
    diagnostics.includes("multipleChangesAtTick") ? [] : anchor?.unchangedTargets,
  );
  for (const [assignment, source] of trace.assignments.entries()) {
    if (onlyAssignment !== undefined && onlyAssignment !== assignment) continue;
    const edges = matchingEdges.get(assignment) ?? [];
    const commits = recordedWriters.get(assignment);
    if (!source.targets.includes(root) && !edges.length && !commits) continue;
    const id = traceDriverId(rtlTarget, source);
    if (driverId !== undefined && driverId !== id) continue;
    const candidate = candidates.get(assignment);
    const { status, evidence } = driverStatus(
      context,
      anchor,
      !!commits,
      edges,
      candidate,
      unchangedTargets.has(assignment),
    );
    counts[status]++;
    matches.push({
      assignment,
      source,
      edges,
      commits,
      id,
      candidate,
      status,
      evidence,
    });
  }
  if (prioritizeEvidence && context) {
    const priority: Record<DriverStatus, number> = {
      active: 1,
      possible: 2,
      unknown: 3,
      structural: 4,
      suppressed: 5,
    };
    const rank = (match: (typeof matches)[number]) =>
      match.commits?.length ? 0 : priority[match.status];
    matches.sort((left, right) => rank(left) - rank(right));
  }
  const drivers = [];
  for (const {
    assignment,
    source,
    edges,
    commits,
    id,
    candidate,
    status,
    evidence,
  } of matches.slice(0, limit)) {
    const inputs = new Map(
      source.inputs.map((input) => [input.signal + ":" + input.kind, input]),
    );
    const indexSignals = new Set(
      [
        source.targetIndex,
        source.targetElementIndex,
        source.wordRead?.index,
      ].flatMap((expression) =>
        expression ? (caseEntryOperandIds(expression) ?? []) : [],
      ),
    );
    const conditional =
      source.value?.op === "conditional" ? source.value.args : undefined;
    const conditionSignals = new Set(
      conditional && caseEntryOperandIds(conditional[0], true),
    );
    const branchSignals = new Set(
      conditional
        ?.slice(1)
        .flatMap((branch) => caseEntryOperandIds(branch, true) ?? []),
    );
    const staticRole = (
      id: number,
      kind: Input["kind"],
    ): "index" | "control" | undefined => {
      if (
        isPortIndex(source.port, id) ||
        (kind === "control" && indexSignals.has(id))
      )
        return "index";
      if (kind === "data" && conditionSignals.has(id)) return "control";
    };
    const observed = new Set<string>();
    const contributors = edges.map((edge) => {
      const node = graph.nodes[edge.source];
      const key = node.signal + ":" + edge.kind;
      observed.add(key);
      return contributor(
        inputs.get(key),
        node,
        edge,
        status,
        staticRole(node.signal, edge.kind),
      );
    });
    if (prioritizeEvidence && evidence === "orderedContinuousCause")
      contributors.sort(
        (a, b) => Number(!!b.continuousCause) - Number(!!a.continuousCause),
      );
    for (const [key, input] of inputs) {
      if (!observed.has(key))
        contributors.push(
          contributor(
            input,
            undefined,
            undefined,
            status,
            staticRole(input.signal, input.kind),
          ),
        );
      if (
        input.kind === "data" &&
        branchSignals.has(input.signal) &&
        conditionSignals.has(input.signal)
      )
        contributors.push(contributor(input, undefined, undefined, status));
    }
    const atCursor = context && context.sourceMatch !== "mismatched";
    const declaration = declarations.get(root)!;
    const observation = observations.get(root);
    const continuousDrive = atCursor
      ? cursorContinuousDrive(source, declaration, observation, readCursor)
      : undefined;
    drivers.push({
      assignment,
      driverId: id,
      kind: source.kind,
      ...(source.primitive && { primitive: source.primitive }),
      status,
      evidence,
      location: sourceLocation(source.location),
      site: source.location,
      process: sourceLocation(source.process),
      instance: source.instance,
      ...(source.initialOffsetFs && { initialOffsetFs: source.initialOffsetFs }),
      ...(candidate?.initialSchedule && { initialSchedule: candidate.initialSchedule }),
      guardExpressions: source.guards?.map(
        ({ location, caseSelector, takenWhenTrue, expression }) => ({
          location,
          caseSelector,
          takenWhenTrue,
          expression,
        }),
      ),
      ...(candidate?.guards.length && { guards: candidate.guards }),
      ...(candidate?.triggers.length && { triggers: candidate.triggers }),
      ...(candidate?.beforeChange && { beforeChange: candidate.beforeChange }),
      ...(commits?.length && { commitOrdinals: commits }),
      ...(atCursor && {
        atCursor: {
          ...cursorGuardState(source, readCursor),
          continuousDrive,
          driveComparison: compareCursorDrive(
            continuousDrive,
            declaration,
            observation,
          ),
        },
      }),
      contributors,
    });
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (onlyAssignment !== undefined && total === 0)
    throw Error(
      `Assignment ${onlyAssignment} does not drive the requested trace signal.`,
    );
  if (driverId !== undefined && total !== 1)
    throw Error(
      total > 1
        ? "Driver ID matches multiple assignments. Select an assignment index from the current trace."
        : "Driver ID does not match an assignment in this trace.",
    );
  const omitted = total - drivers.length;
  if (omitted) diagnostics.push("maxDrivers");
  if (!total) diagnostics.push("missingDriver");
  if (counts.possible || counts.unknown || counts.structural)
    diagnostics.push("unresolvedDrivers");
  if (
    drivers.some(
      (driver) =>
        driver.status === "active" &&
        driver.contributors.some((input) => input.status !== "active"),
    )
  )
    diagnostics.push("unresolvedContributors");
  if (
    observations.get(root)?.historyTruncated ||
    drivers.some((driver) =>
      driver.contributors.some(
        (input) => observations.get(input.signalId)?.historyTruncated,
      ),
    )
  )
    diagnostics.push("truncatedHistory");
  // A same-value write has a commit but no waveform edge. Keep the cursor
  // evidence distinct from the assignment that produced the last transition.
  const cursor =
    root === trace.root && trace.execution
      ? recordedSelectionCommit(trace.execution, observations.get(root))
      : undefined;
  return {
    signal:
      (root === trace.root && trace.signal) ||
      pathOf(declarations.get(root), root),
    signalId: root,
    revision: trace.revision,
    requestedTick: context?.tick,
    timescale: context?.scale,
    ...(context && { cursorSampling: "settled" }),
    ...(context?.provider?.kind === "recording" && { observationSource: "recording" as const }),
    ...(cursor && {
      cursorExecution: {
        status: cursor.tick === context?.tick ? "committed" : "held",
        waveformMatch: trace.execution.waveformMatch,
        tick: cursor.tick,
        ordinal: cursor.ordinal,
        statementId: cursor.statementId,
        value: cursor.value,
        source: cursor.source,
        targetRange: cursor.targetRange,
      },
    }),
    ...(anchor && {
      tick: anchor.tick,
      changeOrder: anchorOrdinal,
      ...(anchor.unorderedMembers && { unorderedMembers: true }),
      callbackOrdinal: anchor.valueChangeOrdinal,
      initialCallbackOrdinal: anchor.initialCallbackOrdinal,
      sameValueWrite: anchor.sameValueWrite,
      value: anchor.value,
    }),
    ...(observations.get(root)?.value !== undefined && {
      cursorValue: observations.get(root).value,
    }),
    drivers,
    counts,
    coverage: {
      total,
      returned: drivers.length,
      omitted,
      static: staticCoverage.status,
      temporal: temporalCoverage?.status,
      temporalReasons: temporalCoverage?.reasons,
      gaps: graph?.gaps.length ?? 0,
    },
    complete: diagnostics.length === 0,
    diagnostics,
  };
}

export function summarizeDriverContributors(
  trace: DriverTrace,
  selector: number | string,
) {
  const {
    drivers: [driver],
    diagnostics,
    coverage,
    counts: _counts,
    complete,
    ...target
  } = summarizeDrivers(trace, undefined, {
    ...(typeof selector === "number"
      ? { assignment: selector }
      : { driverId: selector }),
    maxDrivers: 1,
  });
  const signalsFor = (role: (typeof driver.contributors)[number]["role"]) => [
    ...new Set(
      driver.contributors
        .filter((row) => row.role === role)
        .map((row) => row.rtlSignal),
    ),
  ];
  const roles = {
    data: signalsFor("data"),
    control: signalsFor("control"),
    trigger: signalsFor("trigger"),
    index: signalsFor("index"),
  };
  if (trace.context)
    return { ...target, driver, roles, complete, coverage, diagnostics };
  return {
    ...target,
    driver,
    roles,
    coverage,
    complete: coverage.static === "resolvedWithinScope",
    diagnostics: diagnostics.filter(
      (issue) =>
        issue !== "missingTargetObservation" && issue !== "unresolvedDrivers",
    ),
  };
}
