// SPDX-License-Identifier: MPL-2.0

import {
  mergeTemporalContinuationGraph,
  temporalTraceReferences,
  temporalWaveformSignals,
  type TraceDirection,
  type VideTrace,
} from "./rtl-trace";
import { contentionTitle, traceBitSchematic, traceSchematic, traceTimeSchematic } from "./rtl-schematic";
import type { staticBitPaths } from "./rtl-static-bit-path";
import type { staticTracePaths } from "./rtl-static-path";
import type { traceGraphPaths } from "./rtl-trace-path";
import type { OpenGap } from "./rtl-trace-open-gaps";
import { findSignal } from "./signal-lookup";
import { key } from "./shared/signals";
import { parseWaveTick, waveTick } from "./shared/wave-tick";
import type { Signal, WaveState } from "./shared/protocol";
import type { SchematicGraph } from "./shared/schematic";
import type { ObservedContext } from "./wave-analysis-observations";
import type { editWaveView } from "./wave-view-tools";
import { isVhdlTrace, vhdlDiagram } from "./wave-vhdl-evidence";

type TraceContext = ObservedContext["context"];
type TraceReply = VideTrace & {
  context?: TraceContext;
  staticCoverage?: { status: string };
};
type TraceDiagram = ReturnType<typeof traceSchematic>;

export interface TracePresentationOptions {
  waveform: string;
  signal: string;
  tick: string;
  markerName?: string;
  maxNodes?: number;
  maxSignals?: number;
  apply?: boolean;
  verifySource?: () => void;
  contention?: { diagram: TraceDiagram; callbackOrdinal: number; gaps: string[] };
}

export interface TracePresentationSchematic {
  graph: SchematicGraph;
  locations: Array<[string, VideTrace["signals"][number]["declaration"]]>;
  title: string;
  waveform?: string;
  tick?: string;
  direction?: TraceDirection;
  kind: "temporal" | "static" | "signal" | "contention";
}

type PathSelection =
  | { kind: "temporal"; result: ReturnType<typeof traceGraphPaths> }
  | { kind: "static"; result: ReturnType<typeof staticTracePaths>; direction: TraceDirection }
  | { kind: "bits"; result: ReturnType<typeof staticBitPaths>; direction: TraceDirection };

// A focused graph must keep the entire route. Never cut off its upstream end
// to fit the Webview, or turn an unrelated gap into another input on the route.
export function presentTracePath(selection: PathSelection, waveform?: string, selectedGap?: OpenGap) {
  const limit = 512;
  const oversized = {
    schematicOmitted: `Path exceeds the ${limit}-node or ${2 * limit}-edge diagram budget. Use fewer endpoints or shortest mode.`,
  };
  if (!selection.result.paths.some((path) => path.status === "found"))
    return { schematicOmitted: "No selected path reaches a trace root." };

  let diagram: Pick<TraceDiagram, "graph" | "locations">;
  let tick: string | undefined;
  if (selection.kind === "temporal") {
    const time = selection.result.graph;
    if (time.nodes.length > limit || time.edges.length > 2 * limit) return oversized;
    // A continuation can join its own anchor thousands of times. The
    // report keeps every reference, but those joins draw no connection.
    const gaps = time.gaps.filter((gap) => {
      if (gap.status === "joined")
        return gap.target !== undefined || (gap.anchor !== undefined && gap.anchor !== gap.source);
      // Segment-local gap IDs survive path selection even when node IDs change.
      return selectedGap && "segment" in selectedGap &&
        gap.segment === selectedGap.segment && gap.gap === selectedGap.gap;
    });
    if (time.edges.length + gaps.length > 2 * limit) return oversized;
    diagram = traceTimeSchematic(undefined, { ...time, gaps });
    diagram.graph.partial ||= time.gaps.some((gap) => gap.status !== "joined");
    tick = time.nodes[time.roots[0]].point.tick;
  } else {
    const trace = selection.result.graph;
    if (trace.signals.length + trace.assignments.length > limit) return oversized;
    if (selection.kind === "bits") {
      if (selection.result.chosen.length > limit || selection.result.edges.length > 2 * limit)
        return oversized;
      diagram = traceBitSchematic(selection.result);
    } else {
      diagram = traceSchematic(trace, selectedGap && {
        gap: selectedGap, direction: selection.direction,
      });
    }
    for (const node of diagram.graph.nodes) {
      if (node.kind === "signal" && node.wave === undefined)
        node.wave = !!(waveform && node.instance);
    }
  }
  const { graph, locations } = diagram;
  if (graph.nodes.length > limit || graph.edges.length > 2 * limit) return oversized;
  if (selectedGap) graph.initialSelection = graph.nodes.find((node) => node.kind === "gap")?.id;
  graph.partial ||= selection.result.paths.some((path) => path.status !== "found");
  const root = graph.nodes.find((node) => node.id === graph.root)!;
  const direction = selection.kind === "temporal" ? "drivers" : selection.direction;
  const subject = selection.kind === "bits"
    ? `${root.signal}[${selection.result.roots.values().next().value!.bit}]`
    : root.signal ?? root.label;
  const title = tick === undefined
    ? `${direction === "loads" ? "Load" : "Driver"} path · ${subject}`
    : `Trace path · ${subject} @ ${tick}`;
  const schematic: TracePresentationSchematic = {
    graph, locations: [...locations], title, waveform, tick, direction,
    kind: selection.kind === "temporal" ? "temporal" : "static",
  };
  return { schematic };
}

function traceReply(value: unknown): TraceReply | undefined {
  const trace = value as TraceReply | undefined;
  return Number.isInteger(trace?.root) &&
    Array.isArray(trace?.signals) &&
    Array.isArray(trace.assignments)
    ? trace
    : undefined;
}

function numberLimit(
  value: number | undefined,
  fallback: number,
  maximum: number,
) {
  const limit = value ?? fallback;
  if (!Number.isInteger(limit) || limit < 1 || limit > maximum)
    throw Error(
      `Trace presentation limit must be an integer between 1 and ${maximum}.`,
    );
  return limit;
}

function createDiagram(
  trace: TraceReply | undefined,
  options: TracePresentationOptions,
): {
  diagram: TraceDiagram;
  kind: TracePresentationSchematic["kind"];
} {
  if (options.contention)
    return { diagram: options.contention.diagram, kind: "contention" };
  if (!trace) {
    return {
      kind: "signal",
      diagram: {
        graph: {
          root: "signal",
          partial: true,
          edges: [],
          nodes: [
            {
              id: "signal",
              kind: "signal",
              label: options.signal,
              detail: `tick ${options.tick}`,
              waveformSignal: options.signal,
            },
          ],
        },
        locations: new Map(),
        signalNodes: new Map(),
      },
    };
  }
  const context = trace.context;
  if (context?.temporalTrace?.nodes.length) {
    const temporal = mergeTemporalContinuationGraph(
      {
        ...temporalTraceReferences(trace, context.temporalTrace),
        context,
        waveformSignals: temporalWaveformSignals(context),
      },
      { segments: [], links: [], remaining: [], stopReasons: [] },
    );
    if (temporal.roots.length) {
      const diagram = traceTimeSchematic(trace, temporal);
      for (const node of diagram.graph.nodes) {
        if (node.wave === undefined && node.kind === "signal")
          node.waveformSignal ??= node.signal;
      }
      return { diagram, kind: "temporal" };
    }
  }
  const diagram = traceSchematic(trace);
  diagram.graph.partial ||= trace.staticCoverage?.status === "partial";
  for (const node of diagram.graph.nodes) {
    const id = diagram.signalNodes.get(node.id);
    if (id === undefined) continue;
    node.waveformSignal = context?.waveformBindings?.[`${id}:`] ?? node.signal;
  }
  return { diagram, kind: "static" };
}

/** Retain nodes nearest to the queried signal, keeping paths to the roots. */
function compact(graph: SchematicGraph, nodeLimit: number) {
  const edgesByNode = new Map<string, number[]>();
  for (const [index, edge] of graph.edges.entries()) {
    for (const id of [edge.from, edge.to]) {
      const indices = edgesByNode.get(id) ?? [];
      indices.push(index);
      edgesByNode.set(id, indices);
    }
  }
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const roots = [...new Set([graph.root, ...(graph.roots ?? [])])]
    .filter((id) => nodesById.has(id))
    .slice(0, nodeLimit);
  const keep = new Set(roots);
  for (const id of keep) {
    if (keep.size >= nodeLimit) break;
    for (const index of edgesByNode.get(id) ?? []) {
      const { from, to } = graph.edges[index];
      keep.add(id === from ? to : from);
      if (keep.size >= nodeLimit) break;
    }
  }
  const nodes = [...keep].map((id) => nodesById.get(id)!);
  const retainedEdges = graph.edges.filter(
    ({ from, to }) => keep.has(from) && keep.has(to),
  );
  const edges = retainedEdges.slice(0, nodeLimit * 4);
  const truncated =
    nodes.length < graph.nodes.length || edges.length < graph.edges.length;
  return {
    graph: {
      ...graph,
      nodes,
      edges,
      partial: graph.partial || truncated,
      ...(graph.roots && { roots }),
    },
    truncated,
  };
}

function pickMarker(markers: WaveState["markers"], name: string, tick: bigint) {
  const byName = new Map(markers.map((marker) => [marker.name, marker.time]));
  // B has special cursor semantics. Give the named marker its own slot.
  const base = name === "B" ? "B (Trace)" : name;
  for (let index = 1; index <= markers.length + 1; index++) {
    const suffix = index === 1 ? "" : ` (${index})`;
    const candidate = base.slice(0, 120 - suffix.length).trimEnd() + suffix;
    const assigned = byName.get(candidate);
    if (assigned === undefined || parseWaveTick(assigned) === tick)
      return { name: candidate, reuse: assigned !== undefined };
  }
  throw Error("Could not choose a trace marker name.");
}

export async function presentTraceResult(
  value: unknown,
  view: Parameters<typeof editWaveView>[0],
  options: TracePresentationOptions,
  operation: AbortSignal,
) {
  operation.throwIfAborted();
  const { backend, meta } = view;
  const tick = parseWaveTick(options.tick);
  if (
    tick === undefined ||
    tick < BigInt(meta.start) ||
    tick > BigInt(meta.end)
  )
    throw Error("Specify a presentation tick within the open waveform.");
  const nodeLimit = numberLimit(options.maxNodes, 128, 512);
  const signalLimit = numberLimit(options.maxSignals, 24, 64);
  const markerName = options.markerName?.trim() ?? "First divergence";
  if (!markerName || markerName.length > 120)
    throw Error("Choose a trace marker name of 1–120 characters.");

  const trace = traceReply(value);
  const vhdl = isVhdlTrace(value) ? value : undefined;
  const { diagram, kind } = vhdl
    ? { diagram: vhdlDiagram(options.signal, vhdl.staticTrace, vhdl.activeTrace), kind: "static" as const }
    : createDiagram(trace, options);
  const { graph, truncated } = compact(diagram.graph, nodeLimit);
  const title = options.contention
    ? contentionTitle(options.signal, String(tick), options.contention.callbackOrdinal)
    : `Trace · ${options.signal} @ ${tick}`;
  const schematic: TracePresentationSchematic = {
    graph,
    title,
    kind,
    waveform: options.waveform,
    tick: String(tick),
    locations: graph.nodes.flatMap(({ id }) => {
      const location = diagram.locations.get(id);
      return location ? [[id, location]] : [];
    }),
  };

  const names = [
    ...new Set([
      options.signal,
      ...graph.nodes.flatMap((node) =>
        node.wave === false
          ? []
          : node.waveformSignal
            ? [node.waveformSignal]
            : [],
      ),
    ]),
  ];
  const resolved = new Map<string, Signal>();
  const missing: string[] = [];
  for (const name of names) {
    operation.throwIfAborted();
    try {
      const signal = await findSignal(backend, name, ".");
      if (signal.supported) resolved.set(name, signal);
      else missing.push(name);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !error.message.startsWith("Dumped signal not found:")
      )
        throw error;
      missing.push(name);
    }
  }
  for (const node of graph.nodes) {
    if (node.waveformSignal) node.wave = resolved.has(node.waveformSignal);
  }
  const diagnostics: string[] = [];
  if (options.contention)
    diagnostics.push(...options.contention.gaps);
  else if (vhdl)
    diagnostics.push(vhdl.reason ?? "Verdi source sites provide partial trace coverage.");
  else if (!trace)
    diagnostics.push("RTL trace unavailable for the displayed signal.");
  else if (diagram.graph.partial)
    diagnostics.push("The RTL trace has unresolved or unobserved paths.");
  if (truncated)
    diagnostics.push("Schematic limited to nodes nearest the traced signal.");
  if (missing.length)
    diagnostics.push(
      "Some trace signals could not be displayed in this waveform.",
    );

  function verifyView() {
    operation.throwIfAborted();
    options.verifySource?.();
    if (view.backend !== backend || view.meta !== meta)
      throw Error("The waveform changed during trace presentation.");
  }
  verifyView();
  const applied = options.apply === true;
  const snapshot = applied
    ? ((await view.ui("snapshot")) as WaveState)
    : undefined;
  const visible = new Set(snapshot?.chosen.map(key) ?? []);
  const unique = new Map<string, { name: string; signal: Signal }>();
  for (const [name, signal] of resolved) {
    const identity = key(signal);
    if (!unique.has(identity)) unique.set(identity, { name, signal });
  }
  const alreadyVisible: string[] = [];
  const pending: { name: string; signal: Signal }[] = [];
  for (const [identity, row] of unique) {
    if (visible.has(identity)) alreadyVisible.push(row.name);
    else pending.push(row);
  }
  const rows = pending.slice(0, signalLimit);
  const selectedMarker = pickMarker(snapshot?.markers ?? [], markerName, tick);
  let marked = false;
  if (applied) {
    if (rows.length) {
      verifyView();
      await view.ui("addSignals", { signals: rows.map((row) => row.signal) });
    }
    verifyView();
    await view.ui("cursor", { time: waveTick(tick), reveal: true });
    verifyView();
    const current = (await view.ui("snapshot")) as WaveState;
    const marker = pickMarker(current.markers, markerName, tick);
    Object.assign(selectedMarker, marker);
    if (marker.reuse) marked = true;
    else if (current.markers.length < 2000) {
      verifyView();
      await view.ui("marker", {
        ...marker,
        time: waveTick(tick),
        keepView: true,
        independent: true,
      });
      marked = true;
    } else diagnostics.push("The waveform already has 2000 time markers.");
  }
  return {
    schematic,
    ...(vhdl && { vhdl }),
    waveform: options.waveform,
    signal: options.signal,
    tick: String(tick),
    title,
    signals: {
      available: [...unique.values()].map((row) => row.name),
      added: applied ? rows.map((row) => row.name) : [],
      alreadyVisible,
      missing,
      omitted: pending.slice(signalLimit).map((row) => row.name),
    },
    cursor: { tick: String(tick), applied },
    marker: { name: selectedMarker.name, tick: String(tick), applied: marked },
    diagnostics,
    truncated,
  };
}
