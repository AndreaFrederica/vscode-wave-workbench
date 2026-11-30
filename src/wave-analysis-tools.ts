// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type {
  AnalysisView,
  GetLiveTrace,
  TraceHost,
} from "./wave-analysis-types";
import type {
  AnalysisProjects,
  TraceRequestProject,
} from "./wave-analysis-projects";
import type { AnalysisBindings } from "./wave-analysis-bindings";
import type { AnalysisContext } from "./wave-analysis-context";
import type { AnalysisDesign } from "./wave-analysis-design";
import { createTraceGraphs } from "./wave-analysis-graphs";
import { createTraceTool } from "./wave-analysis-trace-tool";
import { firstUnknown, unknownOnsets, unknownPessimism, unknownTraceCandidates, type UnknownOnsetPosition } from "./wave-trace-unknown";
import { declaredSignalName, traceSignalScope, type staticTraceCoverage, type VideTrace } from "./rtl-trace";
import { tracePackedSelection } from "./rtl-trace-observations";
import { findSignal } from "./signal-lookup";
import { mappedChangeOrders } from "./wave-ordered-projection";
import type { ObservedContext } from "./wave-analysis-observations";
import { contentionByTimeRange, type createXCausePages } from "./wave-x-causes";
import { readExecutionEvidence } from "./rtl-execution";
import { resolve } from "node:path";

type UnknownTrace = Parameters<typeof unknownPessimism>[0] & {
  context?: {
    temporalTrace?: Parameters<typeof unknownTraceCandidates>[1];
  };
};

type UnknownCause = {
  signal: string;
  instance?: string;
  tick: string;
  value: string;
  changeOrder?: number;
  symptoms: string[];
};

type UnknownOnset = NonNullable<Awaited<ReturnType<typeof firstUnknown>>>;
type UnknownTraceEvidence = {
  coverage?: NonNullable<NonNullable<UnknownTrace["context"]>["temporalTrace"]>["coverage"];
  error?: string;
  pessimism?: NonNullable<ReturnType<typeof unknownPessimism>>;
};
type ReportedUnknownCause = UnknownCause & { kinds: string[] };
export type UnknownContinuation = UnknownOnsetPosition & { signal: string };

export type UnknownTraceSummary = {
  symptoms: (UnknownTraceEvidence & {
    signal: string;
    firstUnknown?: UnknownOnset | null;
    onsets?: (UnknownTraceEvidence & { observed: UnknownOnset;
      bitTraces?: (UnknownTraceEvidence & { signal: string; changeOrder?: number })[] })[];
    truncated?: boolean;
  })[];
  possibleCauses: ReportedUnknownCause[];
  nextOnsets?: UnknownContinuation[];
  causeGroups?: {
    instance?: string;
    signal: string;
    kinds: string[];
    occurrences: ReportedUnknownCause[];
  }[];
  complete: boolean;
};

function recurringUnknownSummary(
  symptoms: UnknownTraceSummary["symptoms"],
  possibleCauses: ReportedUnknownCause[],
  nextOnsets: UnknownContinuation[],
): UnknownTraceSummary {
  const groups = new Map<string, NonNullable<UnknownTraceSummary["causeGroups"]>[number]>();
  for (const cause of possibleCauses) {
    const { instance, signal } = cause;
    const kinds = [...cause.kinds].sort();
    const key = JSON.stringify([instance, signal, kinds]);
    const group = groups.get(key) ?? { instance, signal, kinds, occurrences: [] };
    group.occurrences.push(cause);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.occurrences.sort((a, b) => a.tick === b.tick
      ? (a.changeOrder ?? 0) - (b.changeOrder ?? 0)
      : BigInt(a.tick) < BigInt(b.tick) ? -1 : 1);
  }
  return {
    symptoms, possibleCauses, nextOnsets, causeGroups: [...groups.values()],
    complete: symptoms.every(item => !item.error && !item.truncated &&
      item.onsets?.every(onset => !onset.error && onset.coverage?.status === "resolvedWithinWindow")),
  };
}

function unknownCauseKey(cause: UnknownCause) {
  return JSON.stringify([cause.instance, cause.signal, cause.tick, cause.value, cause.changeOrder]);
}

export function appendUnknownTraceSummary(previous: UnknownTraceSummary, page: UnknownTraceSummary) {
  const updates = new Map(page.symptoms.map(symptom => [symptom.signal, symptom]));
  const symptoms = previous.symptoms.map(symptom => {
    const next = updates.get(symptom.signal);
    if (!next) return symptom;
    return {
      ...symptom,
      error: symptom.error ?? next.error,
      truncated: next.truncated,
      onsets: [...(symptom.onsets ?? []), ...(next.onsets ?? [])],
    };
  });
  const causes = new Map<string, ReportedUnknownCause>();
  for (const cause of [...previous.possibleCauses, ...page.possibleCauses]) {
    const key = unknownCauseKey(cause);
    const prior = causes.get(key);
    causes.set(key, prior ? {
      ...prior,
      symptoms: [...new Set([...prior.symptoms, ...cause.symptoms])],
      kinds: [...new Set([...prior.kinds, ...cause.kinds])],
    } : cause);
  }
  return recurringUnknownSummary(symptoms,
    [...causes.values()].sort((a, b) => b.symptoms.length - a.symptoms.length),
    page.nextOnsets ?? []);
}

export type UnknownFanin = {
  signals: string[];
  unmapped: string[];
  possible: string[];
  complete: boolean;
};

function unknownFanin(
  trace: Pick<VideTrace, "root" | "signals" | "assignments"> & {
    context?: ObservedContext["context"];
    staticCoverage: ReturnType<typeof staticTraceCoverage>;
  },
  active: boolean,
): UnknownFanin {
  const { root, context } = trace;
  const declarations = new Map(trace.signals.map(signal => [signal.id, signal]));
  const bindings = new Map(context?.observations.map(({ signal, waveformSignal }) => [signal, waveformSignal]));
  const mapped = new Set<string>();
  const unmapped = new Set<string>();
  const possible = new Set<string>();
  let anchorFound = false;
  const add = (id: number, path = bindings.get(id), uncertain = false) => {
    if (id === root) return;
    if (!path) {
      const signal = declarations.get(id);
      if (signal && !signal.parameterValue && !signal.instanceParameter && !signal.enumValue &&
          !signal.enumValueUnavailable && !signal.packageParameterValue && !signal.packageParameterValueUnavailable)
        unmapped.add([traceSignalScope(signal), signal.name].filter(Boolean).join("."));
      return;
    }
    mapped.add(path);
    if (uncertain) possible.add(path);
  };
  const graph = context?.temporalTrace;
  if (active && graph) {
    const incoming = new Map<number, typeof graph.edges>();
    for (const edge of graph.edges) {
      const edges = incoming.get(edge.target) ?? [];
      edges.push(edge);
      incoming.set(edge.target, edges);
    }
    const anchor = graph.nodes.findIndex(node => node.signal === root &&
      (!context.selectedTransition || (node.tick === context.selectedTransition.tick &&
        (node.orderAtTick ?? 1) === context.selectedTransition.orderAtTick)));
    anchorFound = anchor >= 0;
    const pending = new Set(anchor < 0 ? [] : [anchor]);
    for (const target of pending) {
      for (const edge of incoming.get(target) ?? []) {
        const point = graph.nodes[edge.source];
        const path = context.waveformBindings?.[point.signal + ":" + (point.bit ?? "")];
        add(point.signal, path, edge.confidence === "possible");
        pending.add(edge.source);
      }
    }
    for (const gap of graph.gaps) {
      if (gap.use && pending.has(gap.use.target) && gap.reason === "unmapped")
        add(gap.signal);
    }
  } else if (!active) {
    const incoming = new Map<number, number[]>();
    for (const assignment of trace.assignments) {
      for (const target of assignment.targets) {
        const sources = incoming.get(target) ?? [];
        for (const input of assignment.inputs) sources.push(input.signal);
        incoming.set(target, sources);
      }
    }
    const pending = new Set([root]);
    for (const target of pending) {
      for (const source of incoming.get(target) ?? []) {
        add(source);
        pending.add(source);
      }
    }
  }
  return {
    signals: [...mapped],
    unmapped: [...unmapped],
    possible: [...possible],
    complete: !unmapped.size && !possible.size && (active
      ? anchorFound && graph?.coverage.status === "resolvedWithinWindow"
      : trace.staticCoverage.status === "resolvedWithinScope"),
  };
}

export function createAnalysisTools<V extends AnalysisView>(
  host: TraceHost,
  getLive: GetLiveTrace,
  projects: AnalysisProjects<V>,
  bindings: AnalysisBindings<V>,
  evidence: AnalysisContext<V>,
  design: AnalysisDesign<V>,
  workspace: string,
  findView: (waveform?: unknown) => V | undefined,
  xCausePages: ReturnType<typeof createXCausePages>,
  ensureDesign: (viewer: V) => Promise<unknown> = async () => {},
) {
  const graphs = createTraceGraphs();
  const queryTraceTool = createTraceTool(
    host,
    getLive,
    projects,
    bindings,
    evidence,
    graphs,
    workspace,
  );
  async function request(
    name: string,
    args: Record<string, unknown>,
    operation: AbortSignal,
    requestProject: TraceRequestProject,
  ): Promise<unknown> {
    const viewer = findView(args.waveform);
    const pagedGraph =
      args.output === "paged" ||
      (args.output === undefined && args.followAllContinuations === true);
    if (
      pagedGraph &&
      (args.pageSize !== undefined || args.pageCursor !== undefined)
    )
      throw Error(
        "Paged graph output uses wave_trace_graph_page for page bounds.",
      );
    if (name === "wave_trace_graph_page" || name === "wave_trace_graph_path")
      return graphs.queryGraph(name, args, operation);
    if (name === "wave_trace_resume")
      return graphs.resume(args, operation, requestProject, pagedGraph);
    if (name === "wave_execution_trace")
      return design.readExecutionTrace(workspace, viewer, args, operation);
    if (!viewer) throw Error("Open a waveform first");
    if (name === "wave_trace_contention_range") {
      const { from, to, resumeFrom, maxOnsets, ...traceArgs } = args;
      return contentionByTimeRange(viewer, args, async (signal, position) =>
        await request("wave_trace_context", {
          ...traceArgs, signal, ...position, output: "trace",
          ...(typeof traceArgs.executionLog === "string" && traceArgs.historyStart === undefined &&
            { historyStart: String(viewer.meta.start) }),
        }, operation, requestProject) as VideTrace & { context?: ObservedContext["context"] }, operation,
        typeof traceArgs.executionLog === "string" ? (position, start, end) => {
          const split = position.lastIndexOf(".");
          return readExecutionEvidence(resolve(workspace, traceArgs.executionLog as string),
            viewer.uri.fsPath, viewer.meta.scale, position.slice(0, split), position.slice(split + 1),
            start, end, 4096, operation);
        } : undefined);
    }
    if (name === "wave_trace_x_causes") {
      const { maxCauses, continuationCursor, presentation, ...traceArgs } = args;
      return xCausePages(viewer, args, async () => await request(
        "wave_trace_context",
        { ...traceArgs, output: "trace", ...(typeof traceArgs.executionLog === "string" &&
          traceArgs.historyStart === undefined ? { historyStart: String(viewer.meta.start) } : {}) },
        operation,
        requestProject,
      ) as VideTrace & {
        context?: ObservedContext["context"];
      }, operation);
    }
    if (name === "wave_trace_x_fanin") {
      const { mode, ...traceArgs } = args;
      if (mode !== "all" && mode !== "active")
        throw Error("Choose all or active X fan-in.");
      const trace = await request("wave_trace_context", {
        ...traceArgs, output: "trace",
      }, operation, requestProject) as Parameters<typeof unknownFanin>[0];
      return unknownFanin(trace, mode === "active");
    }
    if (name === "wave_trace_x_summary") {
      const { signals, maxOnsetsPerSignal, resumeFrom, onsetMode = "signal", ...traceArgs } = args;
      if (onsetMode !== "signal" && onsetMode !== "bits") throw Error("Choose signal or bit X onsets.");
      if (
        !Array.isArray(signals) ||
        !signals.length ||
        signals.length > 32 ||
        signals.some((signal) => typeof signal !== "string" || !signal.trim())
      )
        throw Error("Specify 1–32 dumped digital signal paths.");
      if (maxOnsetsPerSignal !== undefined &&
          (typeof maxOnsetsPerSignal !== "number" || !Number.isInteger(maxOnsetsPerSignal) ||
           maxOnsetsPerSignal < 1 || maxOnsetsPerSignal > 32))
        throw Error("Specify 1–32 X onsets per signal.");
      const limit = maxOnsetsPerSignal ?? 1;
      const positions = new Map<string, UnknownContinuation>();
      if (resumeFrom !== undefined) {
        if (maxOnsetsPerSignal === undefined || !Array.isArray(resumeFrom) ||
            !resumeFrom.length || resumeFrom.length > 32)
          throw Error("Provide 1–32 continuation positions and a per-signal onset limit.");
        for (const position of resumeFrom) {
          if (!position || typeof position.signal !== "string" || !signals.includes(position.signal) ||
              positions.has(position.signal) || typeof position.tick !== "string" ||
              (position.changeOrder !== undefined &&
                (!Number.isSafeInteger(position.changeOrder) || position.changeOrder < 1)))
            throw Error("Invalid X continuation position.");
          positions.set(position.signal, position);
        }
      }
      const symptoms: UnknownTraceSummary["symptoms"] = [];
      const nextOnsets: UnknownContinuation[] = [];
      const causes = new Map<string, UnknownCause & { kinds: Set<string> }>();
      for (const signal of new Set<string>(signals)) {
        if (resumeFrom !== undefined && !positions.has(signal)) continue;
        operation.throwIfAborted();
        try {
          const descriptor = onsetMode === "bits" ? await findSignal(viewer.backend, signal, ".") : undefined;
          const vector = descriptor && descriptor.width > 1;
          const range = vector ? tracePackedSelection(descriptor).range : undefined;
          if (vector && (!range || Math.abs(range[0] - range[1]) + 1 !== descriptor.width))
            throw Error("Bit onset tracing requires a known packed range.");
          const onsets: NonNullable<UnknownTraceSummary["symptoms"][number]["onsets"]> = [];
          let truncated = false;
          for await (const observed of unknownOnsets(viewer, descriptor ?? signal, traceArgs.from as string | undefined,
            String(traceArgs.tick), operation, positions.get(signal), "x", onsetMode === "bits")) {
            if (onsets.length === limit) {
              truncated = true;
              nextOnsets.push({ signal, tick: observed.tick, changeOrder: observed.changeOrder });
              break;
            }
            try {
              const bitSignals = range ? Array.from(observed.value).flatMap((value, offset) =>
                value === "x" && observed.previous?.[offset] !== "x" ?
                  [`${declaredSignalName(signal)}[${range[0] + offset * Math.sign(range[1] - range[0])}]`] : []) : undefined;
              const orders = bitSignals && observed.changeOrder !== undefined
                ? await mappedChangeOrders(viewer, signal, bitSignals, observed.tick, observed.changeOrder, operation) : undefined;
              const traces: (UnknownTraceEvidence & { signal: string; changeOrder?: number })[] = [];
              const candidates = [];
              for (const [index, target] of (bitSignals ?? [signal]).entries()) {
                const changeOrder = bitSignals ? orders?.[index] : observed.changeOrder;
                try {
                  const found = await traceUnknownAt({ ...traceArgs, signal: target }, { ...observed, changeOrder });
                  traces.push({ signal: target, changeOrder, coverage: found.trace.context?.temporalTrace?.coverage,
                    pessimism: found.pessimism });
                  candidates.push(...found.candidates);
                } catch (error) {
                  operation.throwIfAborted();
                  if (!bitSignals) throw error;
                  traces.push({ signal: target, changeOrder, error: error instanceof Error ? error.message : String(error) });
                }
              }
              const weakest = traces.find(row => row.coverage?.status !== "resolvedWithinWindow") ?? traces[0];
              onsets.push({ observed, coverage: weakest?.coverage, error: traces.find(row => row.error)?.error,
                ...(bitSignals ? { bitTraces: traces } : { pessimism: traces[0]?.pessimism }) });
              for (const cause of candidates) {
                if (!cause.signal) continue;
                const { instance, tick, value, changeOrder, kind } = cause;
                const key = JSON.stringify([instance, cause.signal, tick, value, changeOrder]);
                const group = causes.get(key) ?? {
                  signal: cause.signal, instance, tick, value, changeOrder,
                  symptoms: [], kinds: new Set<string>(),
                };
                if (group.symptoms.at(-1) !== signal) group.symptoms.push(signal);
                group.kinds.add(kind);
                causes.set(key, group);
              }
            } catch (error) {
              operation.throwIfAborted();
              if (maxOnsetsPerSignal === undefined) throw error;
              onsets.push({ observed, error: error instanceof Error ? error.message : String(error) });
            }
            if (maxOnsetsPerSignal === undefined) break;
          }
          const first = onsets[0];
          symptoms.push({
            signal, firstUnknown: first?.observed ?? null,
            coverage: first?.coverage, pessimism: first?.pessimism, error: first?.error,
            ...(maxOnsetsPerSignal !== undefined || onsetMode === "bits" ? { onsets, truncated } : {}),
          });
        } catch (error) {
          operation.throwIfAborted();
          symptoms.push({
            signal,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const possibleCauses = [...causes.values()]
        .sort((a, b) => b.symptoms.length - a.symptoms.length)
        .map(({ kinds, ...cause }) => ({ ...cause, kinds: [...kinds] }));
      if (maxOnsetsPerSignal !== undefined)
        return recurringUnknownSummary(symptoms, possibleCauses, nextOnsets);
      return {
        symptoms, possibleCauses,
        complete: symptoms.every(
          (item) => !item.error &&
            (item.firstUnknown === null || item.coverage?.status === "resolvedWithinWindow"),
        ),
      } satisfies UnknownTraceSummary;
    }
    if (name === "wave_trace_x") {
      const observed = await firstUnknown(
        viewer,
        String(args.signal),
        args.from as string | undefined,
        String(args.tick),
        operation,
      );
      if (!observed) return { signal: args.signal, firstUnknown: null };
      const { trace, candidates, pessimism } = await traceUnknownAt(args, observed);
      return { ...trace, firstUnknown: observed, unknownCandidates: candidates, pessimism };
    }
    async function traceUnknownAt(unknownArgs: Record<string, unknown>, observed: UnknownOnset) {
      const result = (await request(
        "wave_trace_context",
        {
          ...unknownArgs,
          tick: observed.tick,
          changeOrder: observed.changeOrder,
          output: "trace",
        },
        operation,
        requestProject,
      )) as UnknownTrace;
      return {
        trace: result,
        pessimism: unknownPessimism(result, result.context?.temporalTrace),
        candidates: unknownTraceCandidates(
          result,
          result.context?.temporalTrace,
        ),
      };
    }
    await ensureDesign(viewer);
    if (
      name === "wave_source" ||
      name === "wave_clock_domains" ||
      name === "wave_module_schematic" ||
      name === "wave_schematic" ||
      name === "wave_execution_map"
    )
      return design.queryDesign(workspace, viewer, name, args, operation);
    if (
      name === "wave_trace_drivers" ||
      name === "wave_trace_loads" ||
      name === "wave_trace_context" ||
      name === "wave_live_trace"
    )
      return queryTraceTool(
        name,
        args,
        viewer,
        operation,
        requestProject,
        pagedGraph,
        request,
      );
    throw Error("Unknown RTL analysis tool: " + name);
  }
  return async (
    name: string,
    args: Record<string, unknown>,
    operation: AbortSignal,
  ) => {
    const requestProject: TraceRequestProject = {};
    try {
      return await request(name, args, operation, requestProject);
    } finally {
      await Promise.all(
        [requestProject.pending, requestProject.build?.pending].map((pending) =>
          pending?.then(
            ({ session }) => session.dispose(),
            () => undefined,
          ),
        ),
      );
    }
  };
}

export function isAnalysisTool(name: string) {
  return (
    name.startsWith("wave_trace_") ||
    [
      "wave_schematic",
      "wave_module_schematic",
      "wave_clock_domains",
      "wave_source",
      "wave_execution_map",
      "wave_execution_trace",
      "wave_live_trace",
    ].includes(name)
  );
}
