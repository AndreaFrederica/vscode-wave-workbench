// SPDX-License-Identifier: MPL-2.0

import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { inline, sourceLink } from "./trace-markdown";
import { callbackLabel, evidenceDiagram, observationLabel, observationNode } from "./wave-signal-paths";
import { timeZeroGapNotes } from "./rtl-trace-gaps";
import type { LiveTraceSession } from "./rtl-live-trace";
import { maxVcsWatches } from "./shared/live-wave";
import { planVcsWatches, vcsWatchRequest } from "./rtl-vcs-watches";
import { delayedDriveLabel, formatFemtoseconds } from "./wave-time";
import {
  isVhdlTrace,
  vhdlDiagram,
  vhdlExplanation,
  vhdlMermaid,
} from "./wave-vhdl-evidence";
import type { VhdlActiveTrace, VhdlTraceReport } from "./wave-vhdl-trace";
import {
  cursorWriterExplanation,
  declaredSignalName,
  recordedBranchEdgeLabel,
  temporalSignalName,
  traceAssignmentLabel,
  traceSignalPath,
  type VideTrace,
} from "./rtl-trace";
import {
  observedNbaTags,
  unobservedWriteMayAffect,
  type ExecutionEvent,
  type ResolvedExternalStep,
} from "./rtl-execution";
import type { temporalEvidencePaths, temporalEndpoints } from "./rtl-trace-path";
import {
  compactSignalLabels,
  createMermaidFlowchart,
  mermaidMarkdown,
  mermaidOutput,
} from "./trace-mermaid";
import { summarizeDrivers, type DriverTrace } from "./wave-active-drivers";
import { xDiagrams, xExplanation, type SignalXPreview } from "./wave-x-report";
import { splitHdlPath } from "./hdl-path";
import type { AnalysisView } from "./wave-analysis-types";
import type { LiveContext } from "./wave-analysis-context";
import type { ObservedContext } from "./wave-analysis-observations";
import type { TraceGraphs } from "./wave-analysis-graphs";
import type { WaveTraceResult } from "./wave-analysis-projects";

export type SignalTracePreview = {
  result: WaveTraceResult;
  context?: DriverTrace["context"];
};

export type TraceReportPaths = {
  signal: string;
  tick?: string;
  timing?: string;
  upstream?: string;
  downstream?: string;
  openGapCounts?: {
    timing?: Record<string, number>;
    upstream?: Record<string, number>;
    downstream?: Record<string, number>;
  };
  graphs: Pick<TraceGraphs, "pathCandidates" | "previewPath">;
};

export type PresentSignalTrace<V extends AnalysisView> = (
  viewer: V | undefined,
  report: Awaited<ReturnType<typeof traceSignalReport>>,
  preview: SignalTracePreview | undefined,
  graph: ReturnType<TraceGraphs["combined"]> | undefined,
  executionFile: string | undefined,
  previewMarkdown: boolean,
  indexFile: string | undefined,
  paths: TraceReportPaths,
) => Promise<void>;

const overviewLimit = 16;
// A joined graph also goes through VS Code's workspace state serializer
// when shown in the tree. Large walks stay in the paged graph store.
const previewRecordLimit = 8192;
type SignalEvidence = ObservedContext | LiveContext;
type ReportEvent = ExecutionEvent & {
  resolvedExternalSteps?: ResolvedExternalStep[];
};

function captureTruncated(trace: DriverTrace, live?: LiveContext) {
  const coverage = live?.executionCoverage;
  return coverage
    ? !!(
        coverage.responseOmitted ||
        coverage.olderEventsDiscarded ||
        coverage.missingOrdinals
      )
    : !!trace.execution?.truncated;
}

// The execution stream is filtered by the queried physical signal. A
// statement entry or a VPI operation is evidence of access, not a commit.
function runtimeAccesses(
  trace: DriverTrace,
  live: LiveContext | undefined,
  tick: string | undefined,
  callback: number | undefined,
) {
  const events: readonly ReportEvent[] | undefined =
    live?.execution ?? trace.execution?.events;
  if (!tick || !events?.length) return;
  const at = BigInt(tick);
  const root = trace.signals.find(({ id }) => id === trace.root);
  if (!root) return;
  const path = declaredSignalName(traceSignalPath(root));
  const matches = (member: { instance: string; signal: string }) =>
    member.instance + "." + member.signal === path;
  const entries: (Pick<
    ExecutionEvent,
    | "tick"
    | "ordinal"
    | "kind"
    | "statementId"
    | "interfaceAccesses"
    | "interfaceAccessesIncomplete"
    | "externalWrite"
    | "externalSteps"
  > & {
    relation:
      | "readsTarget"
      | "externalWrite"
      | "externalStep"
      | "assignmentEntry";
    beforeCallback?: boolean;
    site?: ExecutionEvent["statementSite"];
    resolvedExternalSteps?: ResolvedExternalStep[];
  })[] = [];
  const bindings: {
    tick: string;
    ordinal: number;
    scope: string;
    handle: string;
    instance: string;
  }[] = [];
  let omitted = 0;
  for (const event of events) {
    if (BigInt(event.tick) > at) break;
    for (const binding of event.interfaceBindings ?? []) {
      bindings.push({
        tick: event.tick,
        ordinal: event.ordinal,
        scope: event.instance,
        ...binding,
      });
    }
    if (
      event.tick !== tick ||
      !(
        event.externalWrite ||
        event.externalSteps ||
        event.interfaceAccesses ||
        event.interfaceAccessesIncomplete
      )
    )
      continue;
    const readsRoot = event.interfaceAccesses?.some(
      (access) => access.direction === "read" && matches(access),
    );
    const writesRoot = event.interfaceAccesses?.some(
      (access) => access.direction === "write" && matches(access),
    );
    const consumer =
      readsRoot &&
      !writesRoot &&
      (!event.signal ||
        !matches({ instance: event.instance, signal: event.signal }));
    if (entries.length === overviewLimit) {
      omitted++;
      continue;
    }
    entries.push({
      tick,
      ordinal: event.ordinal,
      kind: event.kind,
      statementId: event.statementId,
      site: event.statementSite,
      relation: consumer
        ? "readsTarget"
        : event.externalWrite
          ? "externalWrite"
          : event.externalSteps
            ? "externalStep"
            : "assignmentEntry",
      ...(callback !== undefined && {
        beforeCallback: event.ordinal < callback,
      }),
      interfaceAccesses: event.interfaceAccesses,
      interfaceAccessesIncomplete: event.interfaceAccessesIncomplete,
      externalWrite: event.externalWrite,
      externalSteps: event.externalSteps,
      resolvedExternalSteps: event.resolvedExternalSteps,
    });
  }
  if (!entries.length) return;
  return {
    tick,
    callback,
    origin: live ? "live" : "recording",
    waveformMatch: trace.execution?.waveformMatch,
    truncated: captureTruncated(trace, live),
    entries,
    omitted,
    bindings: bindings.slice(-overviewLimit),
    omittedBindings: Math.max(0, bindings.length - overviewLimit),
  };
}

// Keep evaluations with their outcomes. A coalesced write may have a
// recorded RHS and no visible update, even when a later write committed.
function writeEvidence(
  trace: DriverTrace,
  evidence: SignalEvidence | undefined,
  summary: ReturnType<typeof summarizeDrivers>,
  multiple: boolean,
  changeTick?: string,
) {
  if (!evidence) return;
  const live = "executionCoverage" in evidence ? evidence : undefined;
  const events: readonly (ExecutionEvent & {
    source?: ExecutionEvent["statementSite"];
  })[] = live?.execution ?? trace.execution?.events ?? [];
  if (!events.length) return;
  const root = trace.context?.observations.find(
    (item) => item.signal === trace.root,
  );
  const bit = root?.projected ? root.bit : undefined;
  const selected = new Set(
    multiple
      ? []
      : summary.drivers.flatMap((driver) => driver.commitOrdinals ?? []),
  );
  const evaluations = new Map(
    events
      .filter((event) => event.kind === "assignment-evaluated")
      .map((event) => [event.ordinal, event]),
  );
  const tags = observedNbaTags(events);
  const ticks = new Set([changeTick, summary.requestedTick]);
  const outcomes = events.filter(
    (event) =>
      ticks.has(event.tick) &&
      event.evaluationOrdinal !== undefined &&
      unobservedWriteMayAffect(event.targetRange, bit),
  );
  const comparisons = evidence.executionTransitions
    ?.filter((item) => ticks.has(item.tick))
    .map((item) => ({
      tick: item.tick,
      status: item.status,
      restoredFromCallbacks: item.restoredFromCallbacks,
      callbackOrdinals: item.callbackOrdinals?.slice(0, overviewLimit),
      unverifiedCommitCallbacks: item.unverifiedCommitCallbacks?.slice(
        0,
        overviewLimit,
      ),
      omittedCallbacks: Math.max(
        0,
        (item.callbackOrdinals?.length ?? 0) - overviewLimit,
      ),
      omittedUnverified: Math.max(
        0,
        (item.unverifiedCommitCallbacks?.length ?? 0) - overviewLimit,
      ),
    }));
  if (!outcomes.length && !comparisons?.length) return;
  const ordered =
    outcomes.length > overviewLimit
      ? [
          ...outcomes.filter((event) => selected.has(event.ordinal)),
          ...outcomes.filter((event) => !selected.has(event.ordinal)),
        ]
      : outcomes;
  return {
    origin: live ? "live" : "recording",
    truncated: captureTruncated(trace, live),
    comparisons,
    unobserved: outcomes.filter(
      (event) =>
        event.tick === changeTick && event.kind === "assignment-unobserved",
    ).length,
    outcomes: ordered.slice(0, overviewLimit).map((event) => {
      const evaluation = evaluations.get(event.evaluationOrdinal);
      const tag = tags.get(event.evaluationOrdinal);
      return {
        tick: event.tick,
        ordinal: event.ordinal,
        kind: event.kind,
        valueChangeOrdinal: event.valueChangeOrdinal,
        value: event.value,
        targetRange: event.targetRange,
        timing: event.timing,
        selected: selected.has(event.ordinal),
        ...(tag?.value && {
          scheduleTag: {
            ordinal: tag.ordinal,
            readback: tag.value,
            matchesRhs:
              evaluation?.value?.toLowerCase() === tag.value.toLowerCase(),
          },
        }),
        statementId: event.statementId,
        site:
          event.source ??
          event.statementSite ??
          live?.liveWriteSites?.get(event.ordinal),
        evaluation: {
          tick: evaluation?.tick,
          ordinal: event.evaluationOrdinal,
          value: evaluation?.value,
        },
      };
    }),
    omitted: Math.max(0, outcomes.length - overviewLimit),
  };
}

// Keep the first response bounded. Every site and operand is still available
// from the graph, including candidates beyond the overview's display limit.
export function signalDrivers(trace: DriverTrace, evidence?: SignalEvidence, x?: SignalXPreview) {
  const { context } = trace;
  const summary = summarizeDrivers(trace, undefined, {
    maxDrivers: overviewLimit,
    prioritizeEvidence: true,
  });
  const samples = context?.assignmentCandidates;
  const root = context?.observations.find(point => point.signal === trace.root);
  const incompleteHistory = root?.historyTruncated || root?.status === "truncated" || context?.automaticSearchLimited;
  const selected = context?.selectedTransition;
  const transition =
    selected ??
    (samples?.status === "observedChange" ? samples.change : undefined);
  const multiple =
    !summary.sameValueWrite &&
    (samples?.multipleChangesAtTick ||
      summary.diagnostics.includes("multipleChangesAtTick")) &&
    !selected;
  const order = selected?.orderAtTick ?? (multiple || summary.sameValueWrite ? undefined : summary.changeOrder);
  const live =
    evidence && "executionCoverage" in evidence ? evidence : undefined;
  const runtime = runtimeAccesses(
    trace,
    live,
    summary.tick ?? transition?.tick ?? summary.requestedTick,
    multiple ? undefined : summary.callbackOrdinal,
  );
  const writes = writeEvidence(
    trace,
    evidence,
    summary,
    multiple,
    transition?.tick,
  );
  const attribution = () => {
    if (context.sourceMatch === "mismatched") return "sourceMismatch";
    if (
      summary.sameValueWrite &&
      summary.drivers.some((driver) => driver.commitOrdinals?.length)
    )
      return "recordedSameValueWrite";
    if (multiple) return "multipleChanges";
    if (summary.unorderedMembers) return "unprovenMemberOrder";
    if (!transition) return incompleteHistory ? "unresolved" : "noObservedChange";
    if (summary.drivers.some((driver) => driver.commitOrdinals?.length))
      return "recordedCommit";
    if (
      writes?.unobserved ||
      writes?.comparisons?.some(
        (item) =>
          item.tick === transition.tick &&
          (item.status === "incomplete" ||
            item.unverifiedCommitCallbacks?.length),
      )
    )
      return "incompleteExecution";
    if (summary.drivers.some((driver) => driver.evidence === "orderedContinuousCause"))
      return "orderedContinuousCause";
    // An X on a different bit can predate the selected vector transition.
    // Keep its history in the X diagram without blaming it for this change.
    const root = x && context.observations?.find(point => point.signal === trace.root);
    const name = root?.waveformSignal && declaredSignalName(root.waveformSignal);
    const relevant = x?.causes.filter(cause => {
      if (!name || !cause.signal.startsWith(name + "[")) return true;
      if (cause.tick !== transition.tick) return false;
      if (cause.rootChangeOrder !== undefined && order !== undefined && cause.rootChangeOrder !== order) return false;
      return cause.callbackOrdinal === undefined || summary.callbackOrdinal === undefined ||
        cause.callbackOrdinal === summary.callbackOrdinal;
    });
    if (relevant?.some(cause => cause.continuousDrivers?.length &&
      (cause.reason === "busContention" || cause.reason === "mixedContention")))
      return "recordedContention";
    if (relevant?.some(cause => cause.reason === "forcedX" &&
      (cause.recordedOverride?.kind === "force" || cause.forceEntry && cause.callbackOrdinal !== undefined)))
      return "recordedForce";
    if (runtime) return "observedAccess";
    if (x?.causeCount && !x.gapCount && x.causeCount === x.causes.length && !relevant?.length)
      return "retainedX";
    if (x?.causeCount && !x.gapCount && x.causeCount === x.causes.length &&
        x.causes.every(cause => cause.evidence === "settledExpression" && cause.reason))
      return "observedXSource";
    if (summary.counts.active) return "consistentWithObservations";
    return "unresolved";
  };
  return {
    ...(trace.signals.some(signal => signal.id === trace.root && signal.declarationOnly)
      && { declarationOnly: true }),
    ...(trace.compilation && {
      compilation: {
        roots: trace.compilation.roots.length,
        files: trace.compilation.files.length,
        complete: trace.compilation.complete,
        inputIssueCount: trace.compilation.inputIssueCount,
        inputIssues: trace.compilation.inputIssues?.slice(0, overviewLimit),
        limitationCount: trace.simulationProject?.limitations.length,
        limitations: trace.simulationProject?.limitations.slice(
          0,
          overviewLimit,
        ),
      },
    }),
    ...(context && {
      requestedTick: summary.requestedTick,
      ...(evidence && "executionCoverage" in evidence && { heldSample: evidence.context.heldSample }),
      cursorValue: summary.cursorValue,
      timescale: summary.timescale,
      sourceMatch: context.sourceMatch,
      ...(context.sourceVerification?.mismatches.length && {
        buildDifferences: context.sourceVerification.mismatches.slice(0, overviewLimit),
      }),
      ...(context.runtimeMismatches?.length && {
        runDifferences: context.runtimeMismatches.slice(0, overviewLimit),
      }),
      cursorWriters: context.cursorWriters?.candidateStatus,
      cursorExecution: summary.cursorExecution,
      callbackOrdinal: multiple ? undefined : summary.callbackOrdinal,
      initialCallbackOrdinal: multiple ? undefined : summary.initialCallbackOrdinal,
      sameValueWrite: summary.sameValueWrite
        ? { tick: summary.tick, value: summary.value }
        : undefined,
      attribution: attribution(),
      ...(context.focusedHistory && { focusedHistory: context.focusedHistory }),
      runtime,
      writes,
      ...(x && { x }),
      observation: selected
        ? "selectedChange"
        : incompleteHistory && !transition ? "incompleteHistory" : (samples?.status ?? "unavailable"),
      ...(transition && {
        change: {
          tick: transition.tick,
          value: transition.value,
          order,
        },
      }),
      ...(multiple && {
        changesAtTick: samples.changesAtTick?.slice(0, overviewLimit),
        changeCount: samples.changesAtTick?.length,
      }),
    }),
    counts: summary.counts,
    omitted: summary.coverage.omitted,
    drivers: summary.drivers.map((driver) => ({
      assignment: driver.assignment,
      driverId: driver.driverId,
      kind: driver.kind,
      ...(driver.primitive && { primitive: driver.primitive }),
      location: driver.location,
      status: driver.status,
      evidence: driver.evidence,
      commitOrdinals: driver.commitOrdinals,
      initialOffsetFs: driver.initialOffsetFs,
      initialSchedule: driver.initialSchedule,
      beforeChange: driver.beforeChange,
      cursorGuard: driver.atCursor?.guardState,
      cursorDrive: driver.atCursor?.driveComparison,
      contributors: driver.contributors
        .slice(0, overviewLimit)
        .map(({ signalId, rtlSignal, location, kind, ...input }) => input),
      omitted: Math.max(0, driver.contributors.length - overviewLimit),
    })),
    diagnostics: context ? summary.diagnostics : [],
  };
}

export function signalLoads(trace: VideTrace) {
  const names = new Map(
    trace.signals.map((signal) => [
      signal.id,
      traceSignalPath(signal),
    ]),
  );
  const loads = [];
  let total = 0;
  for (const [assignment, site] of trace.assignments.entries()) {
    const roles = new Set(
      site.inputs
        .filter((input) => input.signal === trace.root)
        .map((input) => input.kind),
    );
    if (!roles.size) continue;
    for (const target of site.targets) {
      total++;
      if (loads.length >= overviewLimit) continue;
      loads.push({
        assignment,
        signal: names.get(target),
        roles: [...roles],
        kind: site.kind,
        ...(site.primitive && { primitive: site.primitive }),
        location: {
          uri: site.location.uri,
          line: site.location.range.start.line + 1,
        },
      });
    }
  }
  return { loads, total, omitted: total - loads.length };
}

type DriverSummary = ReturnType<typeof signalDrivers>;
type LoadSummary = ReturnType<typeof signalLoads>;
type Endpoint = ReturnType<typeof temporalEndpoints>[number];
type Snapshot = ReturnType<TraceGraphs["saveGraph"]>;
type TracePart<T> = {
  recordedSignals?: string[];
  summary?: T;
  graphSnapshot?: Snapshot;
  continuation?: { queried: number; remaining: number; stopReasons: string[] };
  continuationCursor?: string;
  tick?: string;
  liveSessionId?: string;
  reason?: string;
  staticTrace?: VhdlTraceReport;
  activeTrace?: VhdlActiveTrace;
};

type Contributor = DriverSummary["drivers"][number]["contributors"][number];

function overviewDiagram(
  signal: string,
  root?: DriverSummary,
  downstream?: LoadSummary,
) {
  const inputs = root?.drivers.flatMap((driver) => driver.contributors) ?? [];
  const names = compactSignalLabels([
    signal,
    ...inputs.map((input) => temporalSignalName(input.signal, input.bit)),
    ...(downstream?.loads.map((load) => load.signal) ?? []),
  ]);
  // A writer → input → assignment → signal → load chain gets scaled down
  // to tiny text in a split editor. Stack narrow chains vertically.
  const stack =
    inputs.length <= 3 &&
    inputs.some((input) => input.sourceWrite) &&
    (downstream?.loads.length ?? 0) <= 3 &&
    !root?.runtime?.entries.length;
  const flow = createMermaidFlowchart({
    selected: "stroke:#2489c5,stroke-width:3px",
    recorded: "stroke:#17915a,stroke-width:2px",
    ...(root?.drivers.some((driver) => driver.cursorDrive?.status === "differs") && {
      differs: "stroke:#d9822b,stroke-width:3px",
    }),
  }, stack ? "TB" : "LR");
  const anchor = root?.sameValueWrite ?? root?.change;
  const rootName =
    names(signal) + (root?.sameValueWrite ? " (same-value write)" : "");
  flow.node("root", observationNode(rootName, anchor?.tick, anchor?.value, { callbackOrdinal: root?.callbackOrdinal }), {
    style: "selected",
  });
  for (const driver of root?.drivers ?? []) {
    const id = `d${driver.assignment}`;
    const schedule = driver.initialSchedule
      ? ` · scheduled @${driver.initialSchedule.tick}`
      : driver.initialOffsetFs ? ` · initial +${formatFemtoseconds(driver.initialOffsetFs)}` : "";
    const label = `${traceAssignmentLabel(driver)} L${driver.location.line}${schedule}`;
    const drive = driver.cursorDrive;
    if (drive?.status === "differs") {
      flow.node(id, [
        label,
        `@${root.requestedTick} drive ${drive.driven}, observed ${drive.observed}`,
      ], { style: "differs" });
    } else if (driver.beforeChange?.guardMatched && driver.beforeChange.rhsMatched) {
      const { tick, previous, observed } = driver.beforeChange;
      flow.node(id, [label, `@${tick} pre-state ${previous} to ${observed}`], {
        style: driver.commitOrdinals?.length ? "recorded" : undefined,
      });
    } else {
      flow.node(id, label, {
        style: driver.commitOrdinals?.length ? "recorded" : undefined,
      });
    }
    const relation = driver.commitOrdinals?.length
      ? `commit #${driver.commitOrdinals.join(", #")}`
      : driver.evidence === "orderedContinuousCause"
        ? "RHS changed"
        : driver.evidence === "consistentWithObservations"
          ? "consistent"
          : driver.status;
    flow.edge(
      id,
      "root",
      relation,
      driver.status === "suppressed" || driver.status === "possible",
    );
    for (const [index, input] of driver.contributors.entries()) {
      const source = `${id}i${index}`;
      const name = names(temporalSignalName(input.signal, input.bit));
      flow.node(
        source,
        observationNode(name, input.tick, input.value ?? input.constant, input),
      );
      const write = input.sourceWrite;
      if (write) {
        const writer = `${source}w`;
        const site = `${write.kind} L${write.location.line}`;
        flow.node(
          writer,
          write.evaluationOrdinal === undefined
            ? site
            : [site, `RHS #${write.evaluationOrdinal} @${write.evaluationTick}`],
          { style: "recorded" },
        );
        flow.edge(writer, source, `commit #${write.commitOrdinal}`);
      }
      flow.edge(
        source,
        id,
        [input.role, input.edge, callbackLabel(input)].filter(Boolean).join(" "),
        input.status === "suppressed" || input.status === "possible",
      );
    }
  }
  for (const entry of root?.runtime?.entries ?? []) {
    const id = `access${entry.ordinal}`;
    const label = entry.externalWrite
      ? `${entry.externalWrite.api} = ${entry.externalWrite.value}`
      : entry.site
        ? `${entry.kind} L${entry.site.line}`
        : entry.kind;
    flow.node(id, `${label} @${entry.tick} #${entry.ordinal}`);
    if (entry.relation === "readsTarget") {
      flow.edge("root", id, "observed read", true);
      continue;
    }
    flow.edge(
      id,
      "root",
      entry.beforeCallback === false ? "after callback" : "observed access",
      true,
    );
    for (const [index, step] of (entry.externalSteps ?? []).entries()) {
      const source = `${id}s${index}`;
      flow.node(
        source,
        observationLabel(step.operation, step.captured?.tick, step.value),
      );
      flow.edge(source, id, "external step");
    }
    for (const [index, access] of (entry.interfaceAccesses ?? []).entries()) {
      if (access.direction !== "read") continue;
      const member = `${id}m${index}`;
      flow.node(member, `${access.instance}.${access.signal}`);
      flow.edge(member, id, "interface read");
    }
  }
  for (const [index, load] of (downstream?.loads ?? []).entries()) {
    const id = `l${index}`;
    flow.node(id, names(load.signal));
    flow.edge(
      "root",
      id,
      `load ${load.roles.join("/")} L${load.location.line}`,
    );
  }
  return flow.pages();
}

function writeDiagrams(root: DriverSummary) {
  const outcomes = root.writes?.outcomes ?? [];
  if (outcomes.length < 2 && !outcomes[0]?.scheduleTag) return [];
  const pages: string[] = [];
  for (const tick of new Set(outcomes.map((item) => item.tick))) {
    const flow = createMermaidFlowchart({
      selected: "stroke:#17915a,stroke-width:3px",
      missing: "stroke:#b27b24,stroke-dasharray:4 3",
    });
    const atTick = outcomes.filter((item) => item.tick === tick);
    const tags: number[] = [];
    for (const item of atTick) {
      const { evaluation, scheduleTag, site } = item;
      const input = `eval${evaluation.ordinal}`;
      const result = `outcome${item.ordinal}`;
      const location = site ? `L${site.line} · ` : "";
      const range = item.targetRange ? ` [${item.targetRange.join(":")}]` : "";
      flow.node(input, [
        `${location}RHS #${evaluation.ordinal} @ ${evaluation.tick ?? "?"}`,
        evaluation.value ?? "Value unavailable",
      ]);
      flow.node(
        result,
        [
          `${item.kind.replace(/^assignment-/, "")} #${item.ordinal} @ ${tick}`,
          `Target${range}${item.value ? ` = ${item.value}` : ""}`,
        ],
        {
          style: item.selected
            ? "selected"
            : item.kind === "assignment-unobserved"
              ? "missing"
              : undefined,
        },
      );
      flow.edge(input, result, item.selected ? "selected" : "");
      if (!scheduleTag) continue;
      const tag = `tag${scheduleTag.ordinal}`;
      tags.push(scheduleTag.ordinal);
      flow.node(tag, [
        `Site tag #${scheduleTag.ordinal}`,
        `Readback ${scheduleTag.readback}`,
      ]);
      flow.edge(input, tag, "sample", true);
    }
    tags.sort((a, b) => a - b);
    for (let i = 1; i < tags.length; i++)
      flow.edge(`tag${tags[i - 1]}`, `tag${tags[i]}`, "later tag", true);
    pages.push(...flow.pages());
  }
  return pages;
}

function scopeReport(
  parts: [string, TracePart<unknown>][],
  compilation?: DriverSummary["compilation"],
) {
  const lines = [
    "## Trace coverage",
    "",
    "| Graph | Signals or samples | Assignments or edges | Open gaps | Queries followed | Pending |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  const notes = [];
  for (const [name, part] of parts) {
    if (!part.graphSnapshot) continue;
    const { sections, metadata } = part.graphSnapshot;
    const {
      queried = 0,
      remaining = 0,
      stopReasons = [],
    } = part.continuation ?? {};
    const timing = "coverage" in metadata;
    const gaps = sections.gaps - (timing ? metadata.gapSummary.joined : 0);
    lines.push(
      `| ${name} | ${sections.signals ?? sections.nodes} | ${sections.assignments ?? sections.edges} | ${gaps} | ${queried} | ${remaining} |`,
    );
    const reasons = new Set([
      ...stopReasons,
      ...(timing ? metadata.coverage.reasons : []),
    ]);
    if (reasons.size)
      notes.push(`- ${name} · ${[...reasons].map(inline).join(", ")}`);
    if (part.graphSnapshot.openGapCounts) {
      const counts = Object.entries(part.graphSnapshot.openGapCounts);
      notes.push(`- ${name} · ${counts.map(([reason, count]) => `${count} × ${inline(reason)}`).join(", ")}`);
    }
    if (timing)
      for (const note of timeZeroGapNotes(metadata.gapSummary))
        notes.push(`- ${name} · ${note}`);
    if (part.continuationCursor)
      notes.push(
        `- Continue ${name} with ${inline("wave_trace_resume")} and ${inline(part.continuationCursor)}.`,
      );
  }
  if (notes.length) lines.push("", ...notes);
  if (compilation) {
    lines.push(
      "",
      `VIDE indexed ${compilation.files} ${compilation.files === 1 ? "file" : "files"} from ${compilation.roots} ${compilation.roots === 1 ? "root" : "roots"}. Input coverage ${compilation.complete ? "complete" : "partial"}.`,
    );
    const issues = compilation.inputIssues ?? [];
    const limitations = compilation.limitations ?? [];
    for (const issue of [...issues, ...limitations])
      lines.push(`- ${inline(issue)}`);
    if (compilation.inputIssueCount > issues.length)
      lines.push(
        `- ${compilation.inputIssueCount - issues.length} further input issues.`,
      );
    if (compilation.limitationCount > limitations.length)
      lines.push(
        `- ${compilation.limitationCount - limitations.length} more simulation limitations in the driver report.`,
      );
  }
  return lines.join("\n");
}

const attributionExplanation = {
  sourceMismatch:
    "The selected sources differ from the recorded build. Review the build inputs before using the listed sites.",
  recordedSameValueWrite:
    "The execution record links a write to the value already on the signal.",
  multipleChanges:
    "Several transitions share this tick. Select one with changeOrder to identify its inputs.",
  unprovenMemberOrder:
    "Several waveform members changed together. The trace uses the settled value. Select a member to inspect its recorded changes.",
  noObservedChange:
    "The selected history contains no observed transition for attribution.",
  recordedCommit:
    "The execution record links the selected transition to the listed commit.",
  orderedContinuousCause:
    "The input callbacks and RTL evaluation identify the input change that produced the observed output value.",
  recordedContention:
    "The driver recording shows conflicting drives at an X source. The X diagram shows the effective strengths at the event.",
  recordedForce:
    "The simulator recorded a force at an X source.",
  retainedX:
    "The X bits shown below were already present. Their earlier causes do not identify the writer of this transition.",
  observedXSource:
    "RTL expressions and waveform samples indicate the X sources below. Matching assignments are inferred from their values.",
  incompleteExecution:
    "Some writes or callback links are missing. The recorded outcomes leave the writer uncertain.",
  observedAccess:
    "The recording shows access to this signal. Its connection to the transition remains unverified.",
  consistentWithObservations:
    "The active candidates agree with the sampled values. A simulator commit would establish the executing writer.",
  unresolved: "The samples leave the executing writer unresolved.",
};

function inputEvidence(input: Contributor) {
  const reasons: string[] = [input.status];
  if (input.driveDelay) reasons.push(delayedDriveLabel(input.driveDelay));
  if (input.portTransfer) reasons.push(`matching ${input.portTransfer} port transition`);
  if (input.continuousCause) {
    reasons.push(
      `input callback #${input.continuousCause.sourceOrdinal} changed the RHS before output callback #${input.continuousCause.targetOrdinal}`,
    );
  } else if (input.callbackOrder) {
    reasons.push(
      input.callbackOrder === "sourceBeforeTarget"
        ? "callback before target"
        : "callback after target",
    );
  } else if (input.timing === "sameTickUnordered")
    reasons.push("same tick, order unknown");
  if (input.rhsSample === "differs") reasons.push("RHS differs");
  else if (input.rhsSampleEvidence === "recordedEvaluation")
    reasons.push("matches the recorded RHS");
  else if (input.rhsSampleEvidence === "waveformCombination")
    reasons.push("compatible waveform samples");
  if (input.controlSampleEvidence)
    reasons.push(
      {
        recordedEvaluation: "matches a recorded guard",
        recordedBranchEntry: recordedBranchEdgeLabel(input),
        recordedWaitResume: "matches a recorded wait resume",
      }[input.controlSampleEvidence],
    );
  return reasons.join(", ");
}

export function signalExplanation(
  signal: string,
  root: DriverSummary,
  workspace?: string,
  unknowns: string[] = [],
  exporting = false,
) {
  const scope = splitHdlPath(signal, ".").slice(0, -1).join(".");
  const lines = [];
  if (root.requestedTick !== undefined) {
    lines.push(
      `**Cursor** ${root.requestedTick} (${root.timescale} per tick), value ${inline(root.cursorValue ?? "unknown")}.`,
    );
    if (root.heldSample)
      lines.push(`Live value held from snapshot ${root.heldSample.fromTick} through tick ${root.requestedTick}. ` +
        `Ordered callbacks cover the interval. Next snapshot at ${root.heldSample.nextSnapshotTick}.`);
    if (root.cursorWriters && root.cursorExecution?.status !== "committed")
      lines.push(
        `The value held through tick ${root.requestedTick}. ${cursorWriterExplanation[root.cursorWriters]}`,
      );
    if (root.cursorExecution) {
      const commit = root.cursorExecution;
      lines.push(
        `Cursor recording ${inline(commit.status)}, commit ${commit.ordinal} at tick ${commit.tick}.`,
      );
    }
    lines.push("");
    if (root.change) {
      const order =
        root.change.order === undefined ? "" : `, order ${root.change.order}`;
      lines.push(
        `Observed change at tick ${root.change.tick}${order}, value ${inline(root.change.value)}.`,
      );
    } else lines.push(`Observation ${inline(root.observation)}.`);
    if (root.changeCount)
      lines.push(`${root.changeCount} changes at this tick.`);
    if (root.sameValueWrite)
      lines.push(
        `Recorded same-value write at tick ${root.sameValueWrite.tick}.`,
      );
    if (root.callbackOrdinal !== undefined)
      lines.push(`Selected value-change callback #${root.callbackOrdinal}.`);
    if (root.initialCallbackOrdinal !== undefined)
      lines.push(`Initial sample matches callback #${root.initialCallbackOrdinal}.`);
    if (root.sourceMatch)
      lines.push(`Source match ${inline(root.sourceMatch)}.`);
    if (root.buildDifferences)
      lines.push(`Build differences include ${root.buildDifferences.map(inline).join(", ")}.`);
    if (root.runDifferences)
      lines.push(`Run differences include ${root.runDifferences.map(inline).join(", ")}.`);
    const attributionTick = root.sameValueWrite?.tick ?? root.change?.tick;
    lines.push(
      "",
      `**Attribution${attributionTick ? ` at tick ${attributionTick}` : ""}** ${attributionExplanation[root.attribution]}`,
      "",
    );
  }
  if (root.x) {
    lines.push(xExplanation(root.x, workspace, exporting), "");
    if (unknowns.length) lines.push(mermaidMarkdown(unknowns), "");
  }
  lines.push("## Direct drivers", "");
  for (const driver of root.drivers) {
    const commits = driver.commitOrdinals?.length
      ? `, commits ${driver.commitOrdinals.join(", ")}`
      : "";
    const evidence =
      driver.evidence && driver.evidence !== driver.status
        ? ` (${driver.evidence})`
        : "";
    lines.push(
      `- ${sourceLink(driver.location, workspace)} · ${driver.primitive ? inline(traceAssignmentLabel(driver)) : driver.kind}, ${driver.status}${evidence}${commits}`,
    );
    if (driver.initialOffsetFs) {
      const schedule = driver.initialSchedule;
      const comparison = schedule
        ? ` (tick ${schedule.tick}, ${schedule.match ? "matches" : "differs from"} the observed change)`
        : "";
      lines.push(`  - Initial block schedule +${formatFemtoseconds(driver.initialOffsetFs)}${comparison}.`);
    }
    if (driver.cursorDrive) {
      const { driven, observed, range, status } = driver.cursorDrive;
      const slice = range ? ` [${range.join(":")}]` : "";
      lines.push(
        `  - At cursor ${root.requestedTick}${slice}, the RTL expression evaluates to ${inline(driven)}. The waveform reads ${inline(observed)} (${status}).`,
      );
    }
    if (driver.beforeChange) {
      const { tick, previous, guardMatched, expected, observed } = driver.beforeChange;
      const guard = guardMatched ? "matches" : "excludes this branch";
      const value = expected === undefined || !guardMatched
        ? ""
        : ` The expression yields ${inline(expected)}, and the waveform changes to ${inline(observed)}.`;
      lines.push(
        `  - With the state ${inline(previous)} before tick ${tick}, the guard ${guard}.${value}`,
        `  - At cursor ${root.requestedTick}, the guard is ${inline(driver.cursorGuard ?? "unknown")}.`,
      );
    }
    for (const input of driver.contributors) {
      const name = temporalSignalName(input.signal, input.bit);
      const relative =
        scope && name.startsWith(scope + ".")
          ? name.slice(scope.length + 1)
          : name;
      const label = observationLabel(
        relative,
        input.tick,
        input.value ?? input.constant,
        input,
      );
      const atCursor = input.cursorValue !== undefined && input.value !== undefined && input.cursorValue !== input.value
        ? `, cursor value ${inline(input.cursorValue)}` : "";
      lines.push(
        `  - ${[input.role, input.edge].filter(Boolean).join(" ")} ${inline(label)}, ${inputEvidence(input)}${atCursor}`,
      );
      const write = input.sourceWrite;
      if (write) {
        const evaluation = write.evaluationOrdinal === undefined
          ? ""
          : `evaluated #${write.evaluationOrdinal} at tick ${write.evaluationTick}, `;
        const change = write.callbackOrdinal === undefined
          ? ""
          : `, value-change callback #${write.callbackOrdinal}`;
        lines.push(
          `    - Input writer ${sourceLink(write.location, workspace)} · ${write.kind}, ${evaluation}commit #${write.commitOrdinal}${change}.`,
        );
      }
    }
    if (driver.omitted)
      lines.push(`  - ${driver.omitted} more inputs in the graph.`);
  }
  if (!root.drivers.length) lines.push("No direct assignment resolved.");
  if (root.omitted) lines.push(`- ${root.omitted} more drivers in the graph.`);
  if (root.writes) {
    lines.push("", "### Recorded write outcomes", "");
    for (const item of root.writes.comparisons ?? []) {
      lines.push(
        `- Tick ${item.tick}, waveform comparison ${inline(item.status)}`,
      );
      if (item.restoredFromCallbacks)
        lines.push("  - Restored ordered changes from verified callbacks.");
      if (item.unverifiedCommitCallbacks?.length)
        lines.push(
          `  - Unverified callback links for commits ${item.unverifiedCommitCallbacks.join(", ")}.`,
        );
    }
    if (root.writes.unobserved)
      lines.push(
        `- ${root.writes.unobserved} write outcomes affecting the selection were unobserved at the change tick.`,
      );
    for (const item of root.writes.outcomes) {
      const evaluation = item.evaluation;
      const rhs =
        evaluation.value === undefined ? "" : ` = ${inline(evaluation.value)}`;
      const site = item.site
        ? ` ${sourceLink(
            {
              uri: path.isAbsolute(item.site.file)
                ? pathToFileURL(item.site.file).href
                : item.site.file,
              line: item.site.line,
            },
            workspace,
          )}`
        : "";
      const range = item.targetRange ? ` [${item.targetRange.join(":")}]` : "";
      const evaluatedAt =
        evaluation.tick === undefined ? "" : ` at tick ${evaluation.tick}`;
      lines.push(
        `- Evaluation #${evaluation.ordinal}${rhs}${evaluatedAt} → ${item.kind} #${item.ordinal} at tick ${item.tick}${range}${site}${item.selected ? " (selected)" : ""}`,
      );
      if (item.scheduleTag) {
        const { ordinal, readback, matchesRhs } = item.scheduleTag;
        lines.push(
          `  - NBA site tag #${ordinal} · Target readback ${inline(readback)} · ${matchesRhs ? "Matches" : "Differs from"} the evaluated RHS`,
        );
      }
    }
    if (root.writes.omitted)
      lines.push(
        `- ${root.writes.omitted} more outcomes in the execution report.`,
      );
    if (root.writes.truncated) lines.push("- Execution window truncated.");
  }
  if (root.runtime) {
    const { tick, entries, bindings, omitted, omittedBindings } = root.runtime;
    lines.push("", `### Recorded accesses at tick ${tick}`, "");
    for (const binding of bindings)
      lines.push(
        `- Binding @${binding.tick} #${binding.ordinal} ${inline(binding.scope + "." + binding.handle)} → ${inline(binding.instance)}`,
      );
    if (omittedBindings)
      lines.push(`- ${omittedBindings} earlier binding events omitted.`);
    for (const entry of entries) {
      const site = entry.site
        ? ` ${inline(entry.site.file)} L${entry.site.line}`
        : "";
      const order =
        entry.beforeCallback === undefined
          ? ""
          : entry.beforeCallback
            ? ", before callback"
            : ", after callback";
      lines.push(`- #${entry.ordinal} ${entry.relation}${site}${order}`);
      for (const member of entry.interfaceAccesses ?? [])
        lines.push(
          `  - Interface ${member.direction} ${inline(member.instance + "." + member.signal)}`,
        );
      if (entry.interfaceAccessesIncomplete)
        lines.push("  - Interface access capture incomplete.");
      if (entry.externalWrite)
        lines.push(
          `  - ${inline(entry.externalWrite.api)} = ${inline(entry.externalWrite.value)}`,
        );
      for (const [index, step] of (entry.externalSteps ?? []).entries()) {
        const source = entry.resolvedExternalSteps?.[index]?.source;
        const at = step.captured
          ? ` @${step.captured.tick} #${step.captured.ordinal}`
          : "";
        const location = source
          ? ` ${inline(source.file)} L${source.line} (${source.identity})`
          : "";
        lines.push(
          `  - ${inline(step.operation)}${step.value === undefined ? "" : " = " + inline(step.value)}${at}${location}`,
        );
      }
    }
    if (omitted)
      lines.push(`- ${omitted} more events in the detailed execution report.`);
    if (root.runtime.truncated) lines.push("- Recording window truncated.");
  }
  if (root.diagnostics.length)
    lines.push(
      "",
      `Direct trace diagnostics ${root.diagnostics.map(inline).join(", ")}.`,
    );
  return lines.join("\n");
}

export async function traceSignalReport(
  args: Record<string, unknown>,
  viewer: AnalysisView | undefined,
  graphs: TraceGraphs,
  operation: AbortSignal,
  workspace: string,
  query: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  live?: LiveTraceSession,
) {
  const signal = String(args.signal);
  const mode =
    args.mode ??
    (args.sessionId !== undefined
      ? "static"
      : args.liveSessionId !== undefined
        ? "live"
        : "waveform");
  if (!signal.trim()) throw Error("Specify a signal path.");
  if (
    args.sessionId !== undefined &&
    (mode !== "static" ||
      args.waveform !== undefined ||
      args.filelist !== undefined ||
      args.videManifest !== undefined ||
      args.buildManifest !== undefined)
  )
    throw Error("Use sessionId alone for an elaborated static RTL session.");
  if (
    mode === "static" &&
    [args.tick, args.changeOrder, args.historyStart, args.executionLog].some(
      (value) => value !== undefined,
    )
  )
    throw Error(
      "Choose waveform or live mode to trace time-specific evidence.",
    );
  if (mode !== "live" && args.liveSessionId !== undefined)
    throw Error("Use liveSessionId with live mode.");
  if (mode !== "waveform" && args.observationSource !== undefined)
    throw Error("Choose observationSource with waveform mode.");
  const recordedSlots = args.observationSource === "recording";
  if (recordedSlots && !args.executionLog)
    throw Error("Recorded observations require a VCS executionLog.");
  if (
    mode === "waveform" &&
    args.changeOrder !== undefined &&
    args.tick === undefined
  )
    throw Error("Specify tick with changeOrder.");
  if (mode !== "static" && args.allowUndumped === true)
    throw Error("Use static mode for undumped signals.");
  if (args.sessionId === undefined && !viewer)
    throw Error("Open a waveform first.");
  if (args.vcsWatch !== undefined && mode === "live" && live?.backend !== "vcs")
    throw Error("Planning live VCS watches requires the VCS provider.");
  let watches = vcsWatchRequest(args.vcsWatch, live?.vcsWatches(args.vcsWatch !== undefined));
  operation.throwIfAborted();
  const common = {
    ...args,
    // Start with a local cone. The continuation queues traverse its frontier
    // and keep the rest resumable on large designs.
    maxDepth: args.maxDepth ?? (args.expandReachable ? undefined : 3),
    // A high fan-out assignment can exhaust the normal edge-sized gap list
    // even when all of its distinct continuation requests fit.
    maxTemporalGaps: args.maxTemporalGaps ?? (args.background ? 16384 : undefined),
    waveform: args.sessionId === undefined ? viewer.uri.fsPath : undefined,
    output: "paged",
    // The overview is cheap. Full diagrams and long reports stay lazy.
    format: "json",
    detail: "summary",
    followAllContinuations:
      args.followAllContinuations ?? args.followContinuations === undefined,
  };
  const parts: [string, TracePart<unknown>][] = [];
  const timing =
    mode === "static"
      ? undefined
      : ((await query(
          mode === "live" ? "wave_live_trace" : "wave_trace_context",
          {
            ...common,
            ...(mode === "waveform" && {
              tick: args.tick ?? viewer.meta.end,
              historyStart: args.historyStart ?? (recordedSlots ? "0" : "auto"),
            }),
            ...(mode === "live" &&
              args.historyStart === "auto" && { historyStart: undefined }),
          },
        )) as TracePart<DriverSummary>);
  if (timing?.recordedSignals) {
    watches = vcsWatchRequest(args.vcsWatch, { signals: timing.recordedSignals, limit: maxVcsWatches });
    delete timing.recordedSignals;
  }
  if (timing) parts.push(["Timing", timing]);
  // A wide mux can exhaust a small signal budget on the root assignment.
  // Repeating that same root as a continuation cannot expose more inputs.
  // Keep the local depth and any explicit per-query limits.
  const staticArgs = args.background || watches?.includeUpstream
    ? { ...common, maxSignals: args.maxSignals ?? 4096, maxAssignments: args.maxAssignments ?? 4096 }
    : common;
  // Verdi's active query already includes the corresponding driver sites.
  const upstream: TracePart<DriverSummary> = isVhdlTrace(timing)
    ? { staticTrace: timing.staticTrace }
    : await query("wave_trace_drivers", staticArgs) as TracePart<DriverSummary>;
  parts.push(["Drivers", upstream]);
  const downstream =
    args.includeLoads === false
      ? undefined
      : ((await query("wave_trace_loads", staticArgs)) as TracePart<LoadSummary>);
  if (downstream) parts.push(["Loads", downstream]);
  operation.throwIfAborted();
  if (timing?.graphSnapshot)
    graphs.connectSignals(upstream.graphSnapshot?.graphCursor, downstream?.graphSnapshot?.graphCursor);
  const root = timing?.summary ?? upstream.summary;
  const previewGraph = (timing ?? upstream).graphSnapshot;
  const localPreview =
    (args.show === true || args.preview === true) &&
    args.sessionId === undefined &&
    previewGraph &&
    Object.values(previewGraph.sections).reduce((sum, count) => sum + count, 0) >
      previewRecordLimit;
  const coverageComplete = parts.every(([, part]) => {
    const meta = part.graphSnapshot?.metadata;
    if (
      !meta ||
      part.continuation?.remaining ||
      part.continuation?.stopReasons.length
    )
      return false;
    return "coverage" in meta
      ? meta.coverage.status === "resolvedWithinWindow"
      : meta.status === "resolvedWithinScope";
  });
  const complete =
    coverageComplete &&
    (!timing ||
      (!!root &&
        (root.attribution === "recordedCommit" ||
          root.attribution === "recordedSameValueWrite" ||
          root.attribution === "orderedContinuousCause" ||
          root.attribution === "consistentWithObservations") &&
        !root.x?.gapCount &&
        !root.writes?.truncated &&
        !root.runtime?.truncated &&
        !root.runtime?.entries.some(
          (entry) => entry.interfaceAccessesIncomplete,
        )));
  const page = (snapshot: Snapshot, section: string, limit: number) => {
    const result = graphs.queryGraph(
      "wave_trace_graph_page",
      { graphCursor: snapshot.graphCursor, section, limit },
      operation,
    );
    if (!("items" in result)) throw Error("Expected a graph page.");
    return result;
  };
  const boundary =
    timing?.graphSnapshot &&
    page(timing.graphSnapshot, "endpoints", overviewLimit);
  const evidencePaths = args.detail === "full" && boundary?.items.length
    ? page(timing.graphSnapshot, "evidencePaths", boundary.items.length).items as ReturnType<typeof temporalEvidencePaths>
    : undefined;
  // The byte limit can stop a page of detailed paths before the shorter
  // endpoint list. Keep the two previews and the next offset in lockstep.
  const endpoints = boundary?.items.slice(0, evidencePaths?.length) as Endpoint[] | undefined;
  const vhdl = upstream.staticTrace;
  const timeline = timing?.graphSnapshot && graphs.combined(timing.graphSnapshot.graphCursor).combined;
  const vcsWatchPlan = watches && (!live || timing?.liveSessionId === live.id)
    ? planVcsWatches(watches, timeline?.gaps ?? [], watches.includeUpstream && upstream.graphSnapshot
      ? graphs.combined(upstream.graphSnapshot.graphCursor).combinedStatic : undefined)
    : undefined;
  const diagrams =
    args.format === "json"
      ? []
      : vhdl
        ? vhdlMermaid(vhdlDiagram(signal, vhdl, timing?.activeTrace, downstream?.staticTrace).graph)
        : overviewDiagram(signal, root, downstream?.summary);
  const causal =
    evidencePaths && diagrams.length
      ? evidenceDiagram(timeline, evidencePaths, workspace)
      : undefined;
  const writes =
    args.detail === "full" && diagrams.length && root
      ? writeDiagrams(root)
      : [];
  const unknowns = root?.x?.causes.length && diagrams.length
    ? xDiagrams(signal, root.x) : [];
  const deferredReports: {
    name: string;
    graphCursor: string;
    section: string;
  }[] = [];
  const markdown = [];
  if (args.detail === "full") {
    const exporting = args.reportDirectory !== undefined;
    const shortName = splitHdlPath(signal, ".").at(-1) ?? signal;
    markdown.push(`# Signal trace for ${inline(shortName)}`);
    if (shortName !== signal) markdown.push(inline(signal));
    if (recordedSlots)
      markdown.push("Timing uses VCS watch startup values and end-of-slot samples from the execution recording. Unwatched inputs appear as gaps.");
    if (root?.declarationOnly)
      markdown.push("The root is an RTL declaration without a recorded waveform value.");
    markdown.push(
      `Graph coverage ${coverageComplete ? "resolved within the requested scope" : "partial"}.`,
    );
    if (localPreview)
      markdown.push(
        "RTL Trace shows the selected signal and its local connections. " +
          (exporting
            ? "Open the detailed reports below to browse all collected branches."
            : `Use ${inline("wave_trace_graph_page")} with graphCursor ${inline(previewGraph.graphCursor)} to browse all collected branches.`),
      );
    if (exporting) {
      if (args.sessionId === undefined) markdown.push(`Waveform ${inline(viewer.uri.fsPath)}`);
      markdown.push([
        timing?.graphSnapshot && "[Browse upstream paths](paths.md)",
        upstream.graphSnapshot && "[Static driver paths](drivers-paths.md)",
        downstream?.graphSnapshot && "[Static load paths](loads-paths.md)",
        "[Trace summary and file list](summary.json)",
      ].filter(Boolean).join(" · "));
    }
    if (root) markdown.push(signalExplanation(signal, root, workspace, unknowns, exporting));
    if (diagrams.length) markdown.push(mermaidMarkdown(diagrams));
    if (vhdl) {
      markdown.push(vhdlExplanation(workspace, vhdl, timing?.activeTrace, downstream?.staticTrace));
    }
    if (writes.length) {
      markdown.push("## Write evidence by tick");
      if (root?.writes?.outcomes.some((item) => item.scheduleTag))
        markdown.push(
          "Dotted links show NBA site callbacks. Each readback samples the destination when the tag callback ran. The shared destination probe verifies the write outcome.",
        );
      markdown.push(mermaidMarkdown(writes));
    }
    if (downstream?.summary?.loads.length) {
      const { loads, omitted } = downstream.summary;
      markdown.push(
        "## Direct loads",
        loads
          .map(
            (load) =>
              `- ${inline(load.signal)} · ${load.roles.join("/")} · ${sourceLink(load.location, workspace)}`,
          )
          .join("\n"),
      );
      if (omitted)
        markdown.push(`${omitted} more loads in the downstream graph.`);
    }
    if (!vhdl) markdown.push(scopeReport(parts, upstream.summary?.compilation));
    if (vcsWatchPlan) {
      const { added, omitted, signals, limit, pending } = vcsWatchPlan;
      markdown.push("## VCS inputs for the next run");
      if (vcsWatchPlan.upstream) {
        const { excluded } = vcsWatchPlan.upstream;
        markdown.push(
          `The collected driver graph contributed ${vcsWatchPlan.upstream.added} candidate watches. ` +
          `Skipped ${excluded.constants} constants, ${excluded.localOrDeclarationOnly} loop variables or declaration-only nodes, ` +
          `and ${excluded.unsupported} unsupported paths or widths. VCS checks availability at launch.`,
        );
      }
      if (exporting && signals.length)
        markdown.push("[VCS signal list](vcs-signals.json)");
      if (added) markdown.push(
        `Use ${inline("vcsWatchPlan.signals")} as the signal list for ${inline("wave_live_start")}. ` +
          `The list keeps ${signals.length - added} original watches and adds ${added}.` +
          (added > 64 ? " Showing the first 64 additions." : ""),
        signals.slice(-added).slice(0, 64).map(name => `- ${inline(name)}`).join("\n"),
      );
      if (pending) markdown.push(
        `${omitted} additional inputs exceed the ${limit}-signal limit. ` +
          `Showing ${pending.length} candidates for a separate capture.`,
        pending.map(name => `- ${inline(name)}`).join("\n"),
      );
    }
    if (causal) {
      markdown.push(
        "## Paths to the selected change",
        `Showing ${causal.displayed} shortest paths. Dotted edges mark candidates and continuation links. Numbers identify nodes in the timing graph.`,
        ...(causal.writeTable ? [causal.writeTable] : []),
        mermaidMarkdown(causal.pages),
      );
      if (causal.sourceLines.length)
        markdown.push("### Source locations along the paths", causal.sourceLines.join("\n"));
    }
    if (endpoints?.length) {
      markdown.push(
        "## Upstream evidence boundaries",
        `Showing ${endpoints.length} of ${boundary.total}. ` +
          (exporting
            ? "The [timing graph](timing.json) includes all collected endpoints and connecting edges."
            : `Use ${inline("wave_trace_graph_path")} with graphCursor ${inline(boundary.graphCursor)}, nodeIds and mode ${inline("all")} for every connecting edge.`),
        endpoints
          .map((node, index) => {
            const path = evidencePaths?.[index];
            const trail =
              path?.steps.map((step) => ` → ${step.target}`).join("") ?? "";
            const omitted = path?.omitted
              ? ` … ${path.omitted} more hops to ${path.root}`
              : "";
            const label = observationLabel(
              node.signal,
              node.tick,
              node.value,
              node,
            );
            return `- Node ${node.nodeId}${trail}${omitted} · ${inline(label)}, ${node.observation}${node.gaps.length ? ", " + node.gaps.join(", ") : ""}`;
          })
          .join("\n"),
      );
    }
    let budget = 192 * 1024;
    for (const [name, part] of parts) {
      const snapshot = part.graphSnapshot;
      if (!snapshot) {
        if (part.reason) markdown.push(inline(part.reason));
        continue;
      }
      if (exporting) {
        const file = name.toLowerCase();
        markdown.push(
          `## ${name}`,
          `[Detailed report](${file}.md) · [Graph data](${file}.json)`,
        );
        continue;
      }
      const size = Object.values(snapshot.sections).reduce(
        (sum, count) => sum + count,
        0,
      );
      if (size <= 1024 && budget > 0) {
        const result = page(snapshot, "report", 6);
        const text = result.items.join("");
        const bytes = Buffer.byteLength(text);
        if (result.nextOffset === undefined && bytes <= budget) {
          markdown.push(`## ${name}`, text);
          budget -= bytes;
          continue;
        }
      }
      deferredReports.push({
        name,
        graphCursor: snapshot.graphCursor,
        section: "report",
      });
      markdown.push(
        `## ${name}`,
        `Read the full report with ${inline("wave_trace_graph_page")} using graphCursor ${inline(snapshot.graphCursor)} and section ${inline("report")}.`,
      );
    }
  }
  return {
    signal,
    mode,
    ...(recordedSlots && { observationSource: "recording" as const }),
    ...(args.sessionId !== undefined
      ? { sessionId: args.sessionId }
      : { waveform: viewer.uri.fsPath }),
    complete,
    coverageComplete,
    ...(localPreview && { localPreview: true }),
    upstream,
    downstream,
    timing,
    ...(vcsWatchPlan && { vcsWatchPlan }),
    ...(boundary && {
      endpoints,
      endpointCount: boundary.total,
      nextEndpointOffset: endpoints.length < boundary.total ? endpoints.length : undefined,
    }),
    ...(evidencePaths && { evidencePaths }),
    ...(causal && {
      ...mermaidOutput("causalMermaid", causal.pages),
      diagramPathCount: causal.displayed,
    }),
    ...(diagrams.length && mermaidOutput("mermaid", diagrams)),
    ...(writes.length && mermaidOutput("writeMermaid", writes)),
    ...(unknowns.length && mermaidOutput("xMermaid", unknowns)),
    ...(markdown.length && { report: markdown.join("\n\n"), deferredReports }),
  };
}
