// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { reportSourceLinks } from "./trace-markdown";
import {
  selectTracePathNodes,
  temporalEvidencePages,
  traceGraphPaths,
  tracePathReport,
} from "./rtl-trace-path";
import {
  isBitPathSelector,
  staticBitMermaid,
  staticBitPaths,
  staticBitReport,
} from "./rtl-static-bit-path";
import {
  staticTracePaths,
  staticPathReport,
  type StaticPathGraph,
} from "./rtl-static-path";
import { createSignalLinks, staticEvidencePages, type StaticSignalLookup } from "./rtl-static-evidence";
import { gapNote, openGapAt, openGapCounts, openGapPage, type OpenGapIndex } from "./rtl-trace-open-gaps";
import {
  appendContinuationReport,
  automaticTraceContinuationLimit,
  continuationLink,
  continuationMermaidPages,
  continuationReport,
  continuationReportParts,
  combinedTemporalMermaid,
  combinedTemporalMermaidPages,
  mergeTemporalContinuationGraph,
  followTemporalFrontier,
  TraceContextChanged,
  traceCallbackOrdinal,
  traceContinuationTimeout,
  traceReport,
  traceSignalPath,
  type TraceSourceLink,
  type TraceDirection,
  type VideTrace,
  type ContinuationTrace,
  type ContinuationWalk,
  type TemporalContinuation,
} from "./rtl-trace";
import {
  mergeStaticContinuationGraph,
  mergedStaticMermaid,
  staticContinuationMermaid,
  staticContinuationReport,
  staticContinuationReportParts,
  summarizeStaticWalk,
  type StaticWalk,
} from "./rtl-static-continuations";
import {
  compactSegmentSources,
  compactTemporalSources,
  staticGraphSnapshot,
  temporalGraphSnapshot,
  traceGraphPage,
} from "./rtl-trace-graph-page";
import { mermaidOutput } from "./trace-mermaid";
import { presentTracePath } from "./wave-trace-presentation";

import type { AnalysisView } from "./wave-analysis-types";
import type { TraceRequestProject } from "./wave-analysis-projects";
import type { AnalysisBindings } from "./wave-analysis-bindings";
import type { XEvidence } from "./wave-x-causes";

type SignalTimingTrace = ContinuationTrace & { xEvidence?: XEvidence };

type TraceContinuationState = {
  root: TemporalContinuation;
  initial: SignalTimingTrace;
  rootReport: (link?: TraceSourceLink) => string;
  walk: ContinuationWalk;
  assertCurrent: () => Promise<void>;
  defaultHistoryStart?: string;
  query: (
    point: TemporalContinuation,
    abort: AbortSignal,
    requestProject: TraceRequestProject,
  ) => Promise<ContinuationTrace>;
};
type StaticContinuationState = Pick<
  Awaited<ReturnType<AnalysisBindings<AnalysisView>["createStaticWalk"]>>,
  "run" | "assertCurrent"
> & {
  kind: "static";
  root: string;
  initial: VideTrace;
  direction: TraceDirection;
  walk: StaticWalk;
  sessionId?: string;
};

// A single request can visit many shallow frontiers while preserving the existing resume protocol.
export function continuationLimit(
  args: Record<string, unknown>,
  fallback?: number,
  automaticLimit = automaticTraceContinuationLimit,
) {
  const requested = args.followContinuations as number | undefined;
  const minimum = fallback === undefined ? 0 : 1;
  if (
    requested !== undefined &&
    (!Number.isInteger(requested) || requested < minimum || requested > 8)
  )
    throw Error(`followContinuations must be an integer from ${minimum} to 8.`);
  if (args.followAllContinuations === true) {
    if (requested !== undefined)
      throw Error(
        "Choose either followAllContinuations or followContinuations.",
      );
    return automaticLimit;
  }
  return requested ?? fallback;
}

function continuationSections(walk: StaticWalk | ContinuationWalk) {
  return {
    frontier: walk.remaining,
    queryFailures: walk.segments.filter((entry) => "error" in entry),
  };
}

type RetainedContinuation = (
  | (TraceContinuationState & { kind: "temporal" })
  | (StaticContinuationState & { instance: string })
) & {
  waveform?: string;
  busy?: boolean;
};

// Preserve the graph-page protocol's Unicode character limit without first
// joining hundreds of megabytes of continuation prose into a single string.
function* reportChunks(parts: Iterable<string>) {
  let pending = "";
  for (const part of parts) {
    pending += part;
    if (pending.length <= 32768) continue;
    const batch = pending.match(/[\s\S]{1,32768}/gu)!;
    pending = batch.pop()!;
    yield* batch;
  }
  if (pending) yield pending;
}

// The MCP page count must be exact, even for a random first offset. Keep
// small reports as strings and inflate only the requested pages of long ones.
// Markdown is chunked by character count. Each diagram occupies its own page.
class TextPages implements Iterable<string> {
  private readonly pages: (string | Buffer)[] = [];
  private chunks?: Iterator<string>;
  private failure?: Error;

  constructor(parts: Iterable<string>) {
    this.chunks = parts[Symbol.iterator]();
  }

  get length() {
    return this.pages.length;
  }

  at(index: number) {
    const item = this.pages[index];
    return typeof item === "string"
      ? item
      : inflateRawSync(item).toString("utf16le");
  }

  private append() {
    if (this.failure) throw this.failure;
    if (!this.chunks) return;
    try {
      const next = this.chunks.next();
      if (next.done) {
        this.chunks = undefined;
        return;
      }
      const text = next.value;
      if (this.pages.length < 32) this.pages.push(text);
      else {
        const data = deflateRawSync(Buffer.from(text, "utf16le"), { level: 1 });
        // Detach from zlib's much larger scratch buffer.
        this.pages.push(Buffer.from(data));
      }
      return text;
    } catch (error) {
      // A throwing generator is closed. Its partial output is never a report.
      this.pages.length = 0;
      this.failure = error instanceof Error ? error : new Error(String(error));
      throw this.failure;
    }
  }

  // Callers can share an in-progress index. Cancelling one reader leaves
  // already indexed pages available to another reader of this snapshot.
  advance(until = Infinity) {
    do {
      if (this.append() === undefined) return true;
    } while (performance.now() < until);
    return false;
  }

  async index(operation: AbortSignal) {
    operation.throwIfAborted();
    while (!this.advance(performance.now() + 10)) {
      await setImmediate();
      operation.throwIfAborted();
    }
    operation.throwIfAborted();
  }

  *[Symbol.iterator]() {
    for (let index = 0; ; index++) {
      const text = index < this.length ? this.at(index) : this.append();
      if (text === undefined) return;
      yield text;
    }
  }
}

type GraphSections = Record<string, readonly unknown[] | TextPages> & {
  report?: TextPages;
  mermaid?: TextPages;
};

type StaticSnapshot = {
  graph: StaticPathGraph;
  direction: TraceDirection;
  bitExpressions?: Parameters<typeof staticBitPaths>[5];
  bitEdges?: ReturnType<typeof staticBitPaths>["edges"];
  evidence?: ReturnType<typeof staticEvidencePages>;
};

// Keep a signal report's three snapshots together while its asynchronous
// walks and exports are running. Only publish successful batches.
export function createTraceStorage(options?: { linkSignals: boolean }) {
  const retained = new Map<string, RetainedContinuation>();
  const graphs = new Map<
    string,
    {
      sections: GraphSections;
      reportCursors?: readonly string[];
      openGaps?: OpenGapIndex;
      waveform?: string;
      temporal?: Parameters<typeof traceGraphPaths>[0];
      evidence?: ReturnType<typeof temporalEvidencePages>;
      staticLinks?: StaticSignalLookup;
      staticTrace?: StaticSnapshot;
      mermaid: () => TextPages;
      reportParts: () => Iterable<string>;
    }
  >();
  const links = options?.linkSignals ? createSignalLinks() : undefined;
  return { retained, graphs, links };
}

export function createTraceGraphs(storage = createTraceStorage(), directory?: string) {
  const { retained, graphs } = storage;
  const link = directory ? reportSourceLinks(directory) : undefined;
  function trim() {
    // A three-direction report is one entry, so inspecting it twice still
    // leaves both focused paths available. Bound the total graph count too.
    if (graphs.size > 4) {
      const entries = new Set([...graphs].map(([cursor, graph]) => graph.reportCursors ?? [cursor]));
      for (const cursors of entries) {
        if (entries.size <= 4 && graphs.size <= 6) break;
        for (const key of cursors) graphs.delete(key);
        entries.delete(cursors);
      }
    }
    if (retained.size <= 4) return;
    const idle = [...retained].filter(([, entry]) => !entry.busy);
    for (const [cursor] of idle.slice(0, -4)) retained.delete(cursor);
  }
  function releaseIndexes() {
    // Readers in flight hold their own index. New reads can rebuild it from
    // the immutable graph without replaying any signal or changing its IDs.
    for (const graph of graphs.values()) {
      graph.evidence = undefined;
      graph.openGaps = undefined;
      if (graph.staticTrace) graph.staticTrace.evidence = undefined;
    }
  }
  function publish(batch: ReturnType<typeof createTraceStorage>) {
    const reportCursors = [...batch.graphs.keys()];
    for (const [cursor, graph] of batch.graphs) {
      if (reportCursors.length > 1) graph.reportCursors = reportCursors;
      graphs.set(cursor, graph);
    }
    for (const [cursor, state] of batch.retained) retained.set(cursor, state);
    trim();
  }
  function saveGraph(
    snapshot:
      | ReturnType<typeof staticGraphSnapshot>
      | ReturnType<typeof temporalGraphSnapshot>,
    options: {
      format: unknown;
      fullReport: boolean;
      waveform?: string;
      xEvidence?: XEvidence;
      temporal?: Parameters<typeof traceGraphPaths>[0];
      staticTrace?: StaticSnapshot;
      mermaid: () => Iterable<string>;
      report: (pages: () => Iterable<string>) => Iterable<string>;
    },
    walk?: StaticWalk | ContinuationWalk,
  ) {
    const sections: GraphSections = {
      ...snapshot.sections,
      ...(options.xEvidence && {
        xCauses: options.xEvidence.causes,
        xGaps: options.xEvidence.gaps,
        ...(options.xEvidence.driverChanges && { xDriverChanges: options.xEvidence.driverChanges }),
      }),
      ...(walk ? continuationSections(walk) : {}),
    };
    let pages: TextPages | undefined;
    const mermaid = () => (pages ??= new TextPages(options.mermaid()));
    const reportParts = () => {
      const report = options.report(mermaid);
      return typeof report === "string" ? [report] : report;
    };
    if (options.format === "mermaid") {
      sections.mermaid = mermaid();
      sections.mermaid.advance();
    }
    if (options.fullReport) {
      sections.report = new TextPages(reportChunks(reportParts()));
      sections.report.advance();
    }
    const graphCursor = process.pid + "." + randomUUID();
    graphs.set(graphCursor, {
      sections,
      waveform: options.waveform,
      mermaid,
      reportParts,
      temporal: options.temporal,
      staticLinks: options.temporal && storage.links?.get,
      staticTrace: options.staticTrace,
    });
    trim();
    return {
      graphCursor,
      kind: snapshot.kind,
      metadata: snapshot.metadata,
      openGapCounts: openGapCounts(snapshot),
      sections: Object.fromEntries(
        Object.entries(sections).map(([name, items]) => [name, items.length]),
      ),
      deferredSections: ["mermaid", "report"].filter(
        (section) => !Object.hasOwn(sections, section),
      ),
    };
  }
  const retain = (state: RetainedContinuation) => {
    if (
      !state.walk.remaining.length ||
      state.walk.stopReasons.includes("contextChanged")
    )
      return undefined;
    const cursor = process.pid + "." + randomUUID();
    retained.set(cursor, state);
    trim();
    return cursor;
  };
  const continuationOutput = (
    root: TemporalContinuation,
    initial: ContinuationTrace,
    walk: ContinuationWalk,
    mermaid: boolean,
    report: boolean,
  ) => {
    const diagrams =
      report || mermaid ? continuationMermaidPages(root, walk) : [];
    const combined = mergeTemporalContinuationGraph(initial, walk);
    const combinedPages =
      report || mermaid ? combinedTemporalMermaid(combined) : [];
    return {
      continuationWalk: walk,
      temporalContinuationGraph: combined,
      ...(mermaid
        ? {
            ...mermaidOutput("continuationMermaid", diagrams),
            ...mermaidOutput("temporalContinuationMermaid", combinedPages),
          }
        : {}),
      walkReport: report
        ? continuationReport(walk, diagrams, combined, undefined, combinedPages)
        : undefined,
    };
  };
  function pagedStatic(
    initial: VideTrace,
    direction: TraceDirection,
    signal: string,
    rootReport: (link?: TraceSourceLink) => string,
    args: Record<string, unknown>,
    walk?: StaticWalk,
    waveform?: string,
  ) {
    const bitExpressions = new Map();
    const graph = mergeStaticContinuationGraph(initial, walk, bitExpressions);
    compactSegmentSources(graph.assignments);
    return saveGraph(
      staticGraphSnapshot(graph),
      {
        format: args.format,
        fullReport: args.detail === "full",
        waveform,
        staticTrace: { graph, direction, bitExpressions },
        mermaid: () => mergedStaticMermaid(graph),
        *report(pages) {
          const root = rootReport(link);
          yield walk ? continuationLink(root, "Static trace continuations") : root;
          if (walk)
            yield* staticContinuationReportParts(
              direction,
              walk,
              staticContinuationMermaid(signal, walk),
              pages(),
              link,
            );
        },
      },
      walk,
    );
  }
  function pagedTemporal(
    initial: SignalTimingTrace,
    format: unknown,
    fullReport: boolean,
    rootReport: (link?: TraceSourceLink) => string,
    continuation?: { root: TemporalContinuation; walk: ContinuationWalk },
    waveform?: string,
  ) {
    const walk = continuation?.walk ?? {
      segments: [],
      links: [],
      remaining: [],
      stopReasons: [],
    };
    const graph = mergeTemporalContinuationGraph(initial, walk, storage.links?.observe);
    compactTemporalSources(graph);
    return saveGraph(
      temporalGraphSnapshot(graph),
      {
        format,
        fullReport,
        waveform,
        xEvidence: initial.xEvidence,
        temporal: graph,
        mermaid: () => combinedTemporalMermaidPages(graph),
        *report(pages) {
          const root = rootReport(link);
          yield continuation ? continuationLink(root, "Trace continuations") : root;
          if (continuation)
            yield* continuationReportParts(
              walk,
              continuationMermaidPages(continuation.root, walk),
              graph,
              undefined,
              pages(),
              link,
            );
        },
      },
      continuation?.walk,
    );
  }

  function getGraph(graphCursor: string) {
    const graph = graphs.get(graphCursor);
    if (!graph)
      throw Error("This trace graph cursor is unavailable. Start a new trace.");
    for (const cursor of graph.reportCursors ?? [graphCursor]) {
      const sibling = graphs.get(cursor)!;
      graphs.delete(cursor);
      graphs.set(cursor, sibling);
    }
    return graph;
  }

  function sectionPages(graph: ReturnType<typeof getGraph>, section: "report" | "mermaid") {
    return (graph.sections[section] ??= section === "mermaid"
      ? graph.mermaid()
      : new TextPages(reportChunks(graph.reportParts())));
  }

  // Background exports need both documents. Finish each direction before
  // starting the next and drop the generators that capture all local traces.
  // The merged graph and any separately retained resume state stay available.
  async function prepareExport(graphCursor: string, operation: AbortSignal) {
    const graph = getGraph(graphCursor);
    const diagrams = sectionPages(graph, "mermaid");
    const report = sectionPages(graph, "report");
    await diagrams.index(operation);
    await report.index(operation);
    graph.mermaid = () => diagrams;
    graph.reportParts = () => report;
  }

  async function readGraph(
    name: string,
    args: Record<string, unknown>,
    operation: AbortSignal,
  ) {
    const { section } = args;
    if (args.stepOffset !== undefined && section !== "evidencePaths")
      throw Error("stepOffset applies only to the evidencePaths section.");
    if (args.nodeId !== undefined && section !== "inputs" && section !== "consumers" && section !== "gaps")
      throw Error("nodeId applies only to the inputs, consumers and gaps sections.");
    if (name === "wave_trace_graph_page") {
      if (args.gapReason !== undefined && section !== "openGaps")
        throw Error("gapReason applies only to openGaps.");
      if (args.endpointsOnly !== undefined && section !== "pathCandidates")
        throw Error("endpointsOnly applies only to pathCandidates.");
      if (section === "pathCandidates" || section === "openGaps")
        return pathCandidates(String(args.graphCursor), args, operation);
      if (args.signalFilter !== undefined || args.tick !== undefined)
        throw Error("signalFilter and tick apply only to pathCandidates and openGaps.");
    }
    if (name !== "wave_trace_graph_page" || (section !== "report" && section !== "mermaid"))
      return queryGraph(name, args, operation);
    operation.throwIfAborted();
    const graphCursor = String(args.graphCursor);
    const graph = getGraph(graphCursor);
    const pages = sectionPages(graph, section);
    await pages.index(operation);
    return graphPage(graphCursor, section, pages, args);
  }

  function graphPage(
    graphCursor: string,
    section: string,
    data: Parameters<typeof traceGraphPage>[0],
    args: Record<string, unknown>,
  ) {
    const page = traceGraphPage(data, Number(args.offset ?? 0), Number(args.limit ?? 64));
    return { graphCursor, section, ...page };
  }

  function timingEvidence(graphCursor: string, operation: AbortSignal) {
    const graph = getGraph(graphCursor);
    if (!graph.temporal) throw Error("Select a time graph snapshot.");
    return graph.evidence ??= temporalEvidencePages(graph.temporal, operation, graph.staticLinks);
  }

  // Keep IDs relative to the source graph, even on a filtered page. A large
  // report can have more than 100k events. Materialize only the requested rows.
  async function pathCandidates(graphCursor: string, args: Record<string, unknown>, operation: AbortSignal) {
    operation.throwIfAborted();
    const graph = getGraph(graphCursor);
    if (graph.staticTrace?.bitEdges)
      throw Error("Use the parent static graph to select another bit path.");
    const signals = graph.staticTrace?.graph.signals;
    const events = graph.temporal?.nodes;
    if (!signals && !events) throw Error("Select a paged RTL trace graph snapshot.");
    if (!events && (args.tick !== undefined || args.endpointsOnly === true))
      throw Error("tick and endpointsOnly require a timing graph.");
    if (args.tick !== undefined && (typeof args.tick !== "string" || !/^\d{1,20}$/.test(args.tick)))
      throw Error("Use a decimal tick for the path search.");
    const tick = typeof args.tick === "string" ? BigInt(args.tick).toString() : undefined;
    const filter = String(args.signalFilter ?? "").trim().toLowerCase();
    if (args.section === "openGaps") {
      const page = await openGapPage(graph, args, filter, tick, operation);
      return { graphCursor, section: "openGaps" as const, ...page };
    }
    const endpoints = args.endpointsOnly === true ? timingEvidence(graphCursor, operation).endpoints : undefined;
    const count = endpoints?.length ?? events?.length ?? signals!.length;
    const matches: number[] = [];
    const filtered = !!filter || tick !== undefined;
    if (filtered) {
      for (let i = 0; i < count; i++) {
        if (i && i % 8192 === 0) await setImmediate(undefined, { signal: operation });
        const event = events?.[endpoints?.[i].nodeId ?? i];
        if (tick !== undefined && tick !== event?.point.tick) continue;
        const name = event?.signal ?? traceSignalPath(signals![i]);
        if (filter && !name.toLowerCase().includes(filter) &&
            !event?.waveformSignal?.toLowerCase().includes(filter)) continue;
        matches.push(i);
      }
    }
    const page = traceGraphPage({
      length: filtered ? matches.length : count,
      at(offset) {
        const index = filtered ? matches[offset] : offset;
        if (signals) {
          const signal = signals[index];
          return { nodeId: signal.id, signal: traceSignalPath(signal) };
        }
        const endpoint = endpoints?.[index];
        const nodeId = endpoint?.nodeId ?? index;
        const { signal, waveformSignal, point } = events![nodeId];
        return {
          nodeId, signal, waveformSignal, tick: point.tick, value: point.value,
          bit: point.bit, changeOrder: point.orderAtTick, callbackOrdinal: traceCallbackOrdinal(point),
          ...(endpoint && { evidenceOffset: index, hops: endpoint.hops }),
        };
      },
    }, Number(args.offset ?? 0), Number(args.limit ?? 64));
    return { graphCursor, section: "pathCandidates" as const, ...page };
  }

  // Interactive inspection must not evict the other directions of the report
  // by inserting a new snapshot on every click.
  function previewPath(graphCursor: string, nodeId: number, operation: AbortSignal, gapOffset?: number) {
    operation.throwIfAborted();
    const graph = getGraph(graphCursor);
    const { staticTrace, temporal, waveform, evidence } = graph;
    const gap = gapOffset === undefined ? undefined : openGapAt(graph, gapOffset);
    if (gap && gap.nodeId !== nodeId) throw Error("The selected gap does not belong to this node.");
    if (temporal) {
      const result = evidence?.selectPaths([nodeId], operation) ??
        traceGraphPaths(temporal, [nodeId], operation);
      return presentTracePath({ kind: "temporal", result }, waveform, gap);
    }
    if (!staticTrace || staticTrace.bitEdges) throw Error("Select a static or timing report graph.");
    const { direction } = staticTrace;
    const result = staticTracePaths(staticTrace.graph, direction, [nodeId], [], "shortest", operation);
    return presentTracePath({ kind: "static", direction, result }, waveform, gap);
  }

  function queryGraph(
    name: string,
    args: Record<string, unknown>,
    operation: AbortSignal,
  ) {
    operation.throwIfAborted();
    const graphCursor = String(args.graphCursor);
    const graph = getGraph(graphCursor);
    if (name === "wave_trace_graph_path") {
      const mode = args.mode === "all" ? "all" : "shortest";
      const { waveform } = graph;
      const schematic = args.schematic === true || args.show === true;
      let ids = (args.nodeIds as number[] | undefined) ?? [];
      const selectors = (args.nodeSelectors as unknown[] | undefined) ?? [];
      const gap = args.gapOffset === undefined ? undefined : openGapAt(graph, args.gapOffset as number);
      const note = gap && gapNote(gap, directory);
      if (gap) {
        if (ids.length || selectors.length) throw Error("Use gapOffset alone to select a gap path.");
        if (gap.nodeId === undefined) throw Error("This gap has no trace node to follow.");
        ids = [gap.nodeId];
      }
      if (graph.staticTrace) {
        if (graph.staticTrace.bitEdges)
          throw Error("Use the parent static graph to select another bit path.");
        const { graph: parent, direction, bitExpressions } = graph.staticTrace;
        if (selectors.some(isBitPathSelector)) {
          if (ids.length)
            throw Error("Use bit selectors alone for a static bit path.");
          const result = staticBitPaths(
            parent,
            direction,
            selectors,
            mode,
            operation,
            bitExpressions,
          );
          const snapshot = staticGraphSnapshot(result.graph);
          const bitSnapshot = {
            ...snapshot,
            sections: { ...snapshot.sections, bitEdges: result.edges },
          };
          const graphSnapshot = saveGraph(bitSnapshot, {
            format: args.format,
            fullReport: args.detail === "full",
            waveform,
            staticTrace: { graph: result.graph, direction, bitEdges: result.edges },
            mermaid: () => staticBitMermaid(result),
            report: (pages) => staticBitReport(result, pages(), directory),
          });
          return {
            graphSnapshot,
            paths: result.paths,
            pathScope: "recordedBits",
            assignmentsWithoutBitMappings: result.assignmentsWithoutBitMappings,
            mode,
            direction,
            ...(schematic && presentTracePath({ kind: "bits", result, direction }, waveform)),
          };
        }
        const selection = staticTracePaths(
          parent,
          direction,
          ids,
          selectors,
          mode,
          operation,
        );
        const focused = selection.graph;
        const graphSnapshot = saveGraph(staticGraphSnapshot(focused), {
          format: args.format,
          fullReport: args.detail === "full",
          waveform,
          staticTrace: { graph: focused, direction, bitExpressions },
          mermaid: () => mergedStaticMermaid(focused),
          report: (pages) => staticPathReport(selection, direction, pages(), directory, note),
        });
        return {
          graphSnapshot,
          paths: selection.paths,
          mode,
          direction,
          pathScope: "declaration",
          ...(gap && { selectedGap: gap }),
          ...(schematic && presentTracePath({ kind: "static", result: selection, direction }, waveform, gap)),
          ...(selection.matches.length ? { matches: selection.matches } : {}),
        };
      }
      if (!graph.temporal)
        throw Error("Select a paged RTL trace graph snapshot.");
      if (selectors.some(isBitPathSelector))
        throw Error(
          "Use the full waveform signal path, including any bit index, for a time graph selector.",
        );
      const { nodeIds, matches } = selectTracePathNodes(
        graph.temporal,
        ids,
        selectors,
        operation,
      );
      const selection = graph.evidence?.selectPaths(nodeIds, operation, mode) ??
        traceGraphPaths(graph.temporal, nodeIds, operation, mode);
      const { paths, graph: focused } = selection;
      const graphSnapshot = saveGraph(temporalGraphSnapshot(focused), {
        format: args.format,
        fullReport: args.detail === "full",
        waveform,
        temporal: focused,
        mermaid: () => combinedTemporalMermaidPages(focused),
        report: (pages) => tracePathReport(selection, pages(), directory, note),
      });
      return {
        graphSnapshot,
        paths,
        mode: selection.mode,
        ...(gap && { selectedGap: gap }),
        ...(schematic && presentTracePath({ kind: "temporal", result: selection }, waveform, gap)),
        ...(matches.length ? { matches } : {}),
      };
    }
    const section = String(args.section);
    const { sections } = graph;
    if (section === "inputs" || section === "consumers" || (section === "gaps" && args.nodeId !== undefined)) {
      if (typeof args.nodeId !== "number")
        throw Error("Select a nodeId to read its connections.");
      const snapshot = graph.staticTrace;
      const evidence = snapshot
        ? (snapshot.evidence ??= staticEvidencePages(snapshot.graph, snapshot.bitEdges, operation))
        : timingEvidence(graphCursor, operation);
      const records = evidence.adjacent(args.nodeId, section, operation);
      const page = graphPage(graphCursor, section, records, args);
      const staticSignals = graph.temporal && graph.staticLinks?.(graph.temporal.nodes[args.nodeId]);
      return {
        ...page,
        nodeId: args.nodeId,
        ...(staticSignals && { staticSignals }),
        ...("references" in records && records.references && {
          references: records.references(page.offset, page.items.length),
        }),
      };
    }
    if ((section === "endpoints" || section === "evidencePaths") && graph.temporal) {
      const offset = args.stepOffset ?? 0;
      if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
        throw Error("Invalid path step offset.");
      const evidence = timingEvidence(graphCursor, operation);
      const records = section === "endpoints" ? evidence.endpoints : evidence.evidencePaths(offset, operation);
      return graphPage(graphCursor, section, records, args);
    }
    if (section === "mermaid" || section === "report") {
      const pages = sectionPages(graph, section);
      if (pages instanceof TextPages) pages.advance();
    }
    if (!Object.hasOwn(sections, section))
      throw Error("This section is unavailable in the graph snapshot.");
    return graphPage(graphCursor, section, sections[section], args);
  }

  function available(cursor: string) {
    const state = retained.get(cursor);
    if (!state)
      throw Error(
        "This trace continuation cursor is unavailable. Start a new trace.",
      );
    if (state.busy) throw Error("This trace continuation is already running.");
    return state;
  }

  // A failed export must leave the caller's cursor usable. Run the ordinary
  // continuation in private storage until all files and source links are ready.
  async function stageResume<T>(
    cursor: string,
    collect: (
      draft: ReturnType<typeof createTraceStorage>,
      verify: () => Promise<void>,
    ) => Promise<T>,
  ) {
    const state = available(cursor);
    const draft = createTraceStorage();
    draft.retained.set(cursor, { ...state });
    state.busy = true;
    try {
      const reply = await collect(draft, state.assertCurrent);
      retained.delete(cursor);
      publish(draft);
      return reply;
    } catch (error) {
      if (error instanceof TraceContextChanged) retained.delete(cursor);
      throw error;
    } finally {
      state.busy = false;
      trim();
    }
  }

  async function resume(
    args: Record<string, unknown>,
    operation: AbortSignal,
    requestProject: TraceRequestProject,
    pagedGraph: boolean,
  ) {
    const cursor = String(args.continuationCursor);
    const state = available(cursor);
    const indices = args.frontierIndices as number[] | undefined;
    if (indices !== undefined) {
      if (
        args.followContinuations !== undefined ||
        args.followAllContinuations === true
      )
        throw Error(
          "Choose either frontierIndices or an automatic continuation budget.",
        );
      const { remaining } = state.walk;
      if (
        !Array.isArray(indices) ||
        indices.length < 1 ||
        indices.length > 8 ||
        new Set(indices).size !== indices.length ||
        indices.some(
          (index) =>
            !Number.isSafeInteger(index) ||
            index < 0 ||
            index >= remaining.length,
        )
      )
        throw Error(
          "Choose one to eight distinct indices from the current frontier.",
        );
    }
    const limit = indices?.length ?? continuationLimit(args, 4)!;
    if (
      (state.kind === "static" && args.output === "temporal") ||
      (state.kind === "temporal" && args.output === "graph")
    )
      throw Error(
        "Use the output mode matching the original trace or select report.",
      );
    state.busy = true;
    try {
      await state.assertCurrent();
      operation.throwIfAborted();
      const deadline = AbortSignal.timeout(traceContinuationTimeout);
      const reportOnly = args.output === "report";
      if (state.kind === "static") {
        const walk = await state.run(
          limit,
          operation,
          deadline,
          state.walk.segments,
          requestProject,
          indices?.map((index) => state.walk.remaining[index]),
        );
        await state.assertCurrent();
        operation.throwIfAborted();
        const rootReport = (source?: TraceSourceLink) =>
          traceReport(state.initial, state.direction, state.root, undefined, undefined, source);
        if (pagedGraph) {
          const graphSnapshot = pagedStatic(
            state.initial,
            state.direction,
            state.root,
            rootReport,
            args,
            walk,
            state.waveform,
          );
          retained.delete(cursor);
          return {
            output: "paged",
            waveform: state.waveform,
            sessionId: state.sessionId,
            signal: state.root,
            instance: state.instance,
            direction: state.direction,
            graphSnapshot,
            continuationCursor: retain({
              ...state,
              walk,
              busy: false,
            }),
            continuation: {
              queried: walk.segments.length,
              remaining: walk.remaining.length,
              stopReasons: walk.stopReasons,
            },
          };
        }
        const graph = mergeStaticContinuationGraph(state.initial, walk);
        const fullReport = reportOnly || args.detail === "full";
        const graphMermaid =
          fullReport || args.format === "mermaid"
            ? mergedStaticMermaid(graph)
            : [];
        const report = fullReport
          ? appendContinuationReport(
              rootReport(),
              staticContinuationReport(
                state.direction,
                walk,
                staticContinuationMermaid(state.root, walk),
                graphMermaid,
              ),
            )
          : undefined;
        const diagrams =
          args.format === "mermaid"
            ? mermaidOutput("staticContinuationGraphMermaid", graphMermaid)
            : undefined;
        retained.delete(cursor);
        return {
          output: reportOnly ? "report" : "graph",
          waveform: state.waveform,
          sessionId: state.sessionId,
          signal: state.root,
          instance: state.instance,
          direction: state.direction,
          continuationCursor: retain({
            ...state,
            walk,
            busy: false,
          }),
          ...(reportOnly
            ? {
                staticContinuationCoverage: {
                  status: walk.status,
                  stopReasons: walk.stopReasons,
                  remaining: walk.remaining.length,
                },
              }
            : {
                staticContinuationGraph: graph,
                staticContinuationWalk: summarizeStaticWalk(walk),
              }),
          ...diagrams,
          report,
        };
      }
      const walk = await followTemporalFrontier(
        state.root,
        state.initial.context.temporalTrace,
        limit,
        operation,
        deadline,
        (point, abort) => state.query(point, abort, requestProject),
        {
          assertCurrent: state.assertCurrent,
          previous: state.walk.segments,
          defaultHistoryStart: state.defaultHistoryStart,
          selected: indices?.map((index) => state.walk.remaining[index]),
        },
      );
      await state.assertCurrent();
      operation.throwIfAborted();
      if (pagedGraph) {
        const graphSnapshot = pagedTemporal(
          state.initial,
          args.format,
          args.detail === "full",
          state.rootReport,
          { root: state.root, walk },
          state.waveform,
        );
        retained.delete(cursor);
        return {
          output: "paged",
          waveform: state.waveform,
          signal: state.root.signal,
          tick: state.root.tick,
          liveSessionId: state.root.liveSessionId,
          graphSnapshot,
          continuationCursor: retain({
            ...state,
            walk,
            busy: false,
          }),
          continuation: {
            queried: walk.segments.length,
            remaining: walk.remaining.length,
            stopReasons: walk.stopReasons,
          },
        };
      }
      const { walkReport, ...output } = continuationOutput(
        state.root,
        state.initial,
        walk,
        args.format === "mermaid",
        reportOnly || args.detail === "full",
      );
      retained.delete(cursor);
      const continuationCursor = retain({
        ...state,
        walk,
        busy: false,
      });
      return {
        output: reportOnly ? "report" : "temporal",
        waveform: state.waveform,
        signal: state.root.signal,
        tick: state.root.tick,
        liveSessionId: state.root.liveSessionId,
        continuationCursor,
        ...(reportOnly
          ? {
              temporalCoverage: output.temporalContinuationGraph.coverage,
              continuationStopReasons: walk.stopReasons,
            }
          : output),
        ...(walkReport
          ? {
              report: appendContinuationReport(state.rootReport(), walkReport),
            }
          : {}),
        ...(reportOnly && args.format === "mermaid"
          ? {
              continuationMermaid: output.continuationMermaid,
              continuationMermaidPages: output.continuationMermaidPages,
              temporalContinuationMermaid: output.temporalContinuationMermaid,
              temporalContinuationMermaidPages:
                output.temporalContinuationMermaidPages,
            }
          : {}),
      };
    } catch (error) {
      if (error instanceof TraceContextChanged) retained.delete(cursor);
      throw error;
    } finally {
      state.busy = false;
      trim();
    }
  }

  return {
    saveGraph,
    prepareExport,
    connectSignals(upstream?: string, downstream?: string) {
      storage.links?.connect(
        upstream ? getGraph(upstream).staticTrace?.graph : undefined,
        downstream ? getGraph(downstream).staticTrace?.graph : undefined,
      );
    },
    timingEvidence,
    releaseIndexes,
    publish,
    diagramPages: (graphCursor: string) => getGraph(graphCursor).mermaid(),
    reportParts: (graphCursor: string) => getGraph(graphCursor).reportParts(),
    combined(graphCursor: string) {
      const graph = graphs.get(graphCursor);
      return {
        combined: graph?.temporal,
        combinedStatic: graph?.staticTrace?.graph,
      };
    },
    retain,
    continuationOutput,
    pagedStatic,
    pagedTemporal,
    pathCandidates,
    previewPath,
    queryGraph,
    readGraph,
    resume,
    stageResume,
  };
}

export type TraceGraphs = ReturnType<typeof createTraceGraphs>;
