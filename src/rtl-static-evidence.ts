// SPDX-License-Identifier: MPL-2.0

import type { staticBitPaths } from "./rtl-static-bit-path";
import { signalIdentity } from "./rtl-static-continuations";
import { staticSignalPath, type StaticPathGraph } from "./rtl-static-path";

// IDs are local to the two static graphs of the same wave_trace_signal call.
export type StaticSignals = {
  upstream?: number;
  downstream?: number;
  arrayDeclaration?: { element: number; upstream?: true; downstream?: true };
};
export type StaticSignalLookup = (entry: object) => StaticSignals | undefined;

type BitEdges = ReturnType<typeof staticBitPaths>["edges"];
type Assignment = StaticPathGraph["assignments"][number];
type Span = { end: number; offset: number; index: number };

// One waveform observation can be shared by several segments. Link it to a
// static declaration only when all segments agree on the elaborated identity.
// Never infer a connection by stripping a bit, field, or instance name.
export function createSignalLinks() {
  type Signal = StaticPathGraph["signals"][number];
  const links = new Map<string, StaticSignals>();
  const cached = new WeakMap<Signal, StaticSignals | null>();
  const words = new Map<
    StaticSignals,
    { array: StaticSignals; element: number }
  >();
  // A resumed timing trace has no sibling static snapshots. Keep links out
  // of canonical timing records so either traversal produces the same JSON.
  const records = new WeakMap<object, StaticSignals | null>();

  function reference(signal: Signal): StaticSignals | null {
    const known = cached.get(signal);
    if (known !== undefined) return known;
    const key = signalIdentity(signal);
    const ref = key ? (links.get(key) ?? {}) : null;
    if (key && ref) {
      links.set(key, ref);
      if (signal.selectedElement !== undefined && !words.has(ref)) {
        const array = reference({ ...signal, selectedElement: undefined });
        if (array) words.set(ref, { array, element: signal.selectedElement });
      }
    }
    cached.set(signal, ref);
    return ref;
  }

  function index(
    graph: StaticPathGraph | undefined,
    direction: "upstream" | "downstream",
  ) {
    for (const signal of graph?.signals ?? []) {
      const key = signalIdentity(signal);
      const ref = key && links.get(key);
      if (ref) ref[direction] = signal.id;
    }
  }

  return {
    observe(entry: object, signal?: Signal) {
      const known = records.get(entry);
      if (known === null) return;
      const ref = signal ? reference(signal) : null;
      if (known !== ref) records.set(entry, known === undefined ? ref : null);
    },
    connect(upstream?: StaticPathGraph, downstream?: StaticPathGraph) {
      index(upstream, "upstream");
      index(downstream, "downstream");
      // A static traversal often retained the array declaration, whereas
      // the sampled read selected one word. Prefer the exact word in each
      // direction and mark links whose scope is the whole declaration.
      for (const [word, { array, element }] of words) {
        for (const direction of ["upstream", "downstream"] as const) {
          if (word[direction] !== undefined || array[direction] === undefined)
            continue;
          word[direction] = array[direction];
          (word.arrayDeclaration ??= { element })[direction] = true;
        }
      }
      words.clear();
      links.clear();
    },
    get(entry: object) {
      const ref = records.get(entry);
      if (ref && (ref.upstream !== undefined || ref.downstream !== undefined))
        return ref;
    },
  };
}

// An assignment can read and write several signals. Store one span per
// operand on each side, expanding only the pairs requested by this page.
function addSpan(
  index: Map<number, Span[]>,
  id: number,
  offset: number,
  position: number,
  count: number,
) {
  const spans = index.get(id) ?? [];
  const end = (spans.at(-1)?.end ?? 0) + Math.max(count, 1);
  spans.push({ end, offset, index: position });
  index.set(id, spans);
}

function site(location: Assignment["location"]) {
  const { line, character } = location.range.start;
  return { uri: location.uri, line: line + 1, column: character + 1 };
}

export function staticEvidencePages(
  graph: StaticPathGraph,
  bitEdges: BitEdges | undefined,
  operation: AbortSignal,
) {
  operation.throwIfAborted();
  const names = new Map(graph.signals.map((s) => [s.id, staticSignalPath(s)]));
  const inputs = new Map<number, Span[]>();
  const consumers = new Map<number, Span[]>();
  const gaps = new Map<number, StaticPathGraph["gaps"]>();
  const feedback = new Set(
    graph.feedbackEdges.map((e) => `${e.assignment}/${e.side}/${e.signal}`),
  );
  for (const gap of graph.gaps) {
    const list = gaps.get(gap.signal);
    if (list) list.push(gap);
    else gaps.set(gap.signal, [gap]);
  }

  if (bitEdges) {
    // Focused bit graphs keep the original assignments for source lookup.
    // Only the selected bit edges belong to this subgraph.
    const offsets = new Map(graph.assignments.map((a, i) => [a.id, i]));
    for (const [index, edge] of bitEdges.entries()) {
      if (index % 256 === 0) operation.throwIfAborted();
      const offset = offsets.get(edge.assignment)!;
      addSpan(inputs, edge.output.signal, offset, index, 1);
      addSpan(consumers, edge.input.signal, offset, index, 1);
    }
  } else {
    for (const [offset, a] of graph.assignments.entries()) {
      if (offset % 128 === 0) operation.throwIfAborted();
      for (const [i, target] of a.targets.entries())
        addSpan(inputs, target, offset, i, a.inputs.length);
      for (const [i, input] of a.inputs.entries())
        addSpan(consumers, input.signal, offset, i, a.targets.length);
    }
  }

  function inFeedback(
    assignment: number,
    side: "input" | "target",
    signal: number,
  ) {
    return feedback.has(`${assignment}/${side}/${signal}`);
  }

  function connection(span: Span, other: number, readingInputs: boolean) {
    const { offset, index } = span;
    const assignment = graph.assignments[offset];
    const bit = bitEdges?.[index];
    const inputIndex = readingInputs ? other : index;
    const targetIndex = readingInputs ? index : other;
    const input = bit ? undefined : assignment.inputs[inputIndex];
    const source = bit ? bit.input.signal : input?.signal;
    const target = bit ? bit.output.signal : assignment.targets[targetIndex];
    const { id, kind, location, port } = assignment;
    const inputFeedback =
      source !== undefined && inFeedback(id, "input", source);
    const targetFeedback = inFeedback(id, "target", target);
    return {
      record: { section: "assignments", offset },
      assignment: id,
      kind,
      sites: [{ assignment: id, kind, ...site(location) }],
      source,
      sourceSignal: source === undefined ? undefined : names.get(source),
      target,
      targetSignal: names.get(target),
      role: bit ? "data" : input?.kind,
      ...(bit
        ? {
            bitEdge: index,
            sourceBit: bit.input.bit,
            targetBit: bit.output.bit,
            fromPort: bit.fromPort,
            fromExpression: bit.fromExpression,
          }
        : {
            ...(input && {
              inputIndex,
              inputSite: input.location && site(input.location),
              edge: input.edge,
              loopIndex: input.loopIndex,
              readBits: input.readBits,
              readRange: input.interfaceRange ?? port?.fromRange,
              sourceBit: port?.fromBit,
            }),
            ...(target !== undefined && {
              targetIndex,
              writtenBits: assignment.writtenBits,
              targetRange: port?.toRange ?? assignment.targetRange,
              targetBit: port?.toBit,
            }),
            literal: assignment.value,
          }),
      ...(inputFeedback && { inputFeedback }),
      ...(targetFeedback && { targetFeedback }),
      ...(assignment.hasUnresolvedOperands && { hasUnresolvedOperands: true }),
    };
  }

  return {
    names,
    gaps,
    inFeedback,
    assignments(node: number, side: "inputs" | "consumers") {
      const spans = (side === "inputs" ? inputs : consumers).get(node) ?? [];
      return new Set(spans.map(({ offset }) => graph.assignments[offset]));
    },
    adjacent(
      node: number,
      section: "inputs" | "consumers" | "gaps",
      signal: AbortSignal,
    ) {
      signal.throwIfAborted();
      if (!Number.isSafeInteger(node) || !names.has(node))
        throw Error(
          "Select a valid signal nodeId in the static graph snapshot.",
        );
      if (section === "gaps") return gaps.get(node) ?? [];
      const readingInputs = section === "inputs";
      const spans = (readingInputs ? inputs : consumers).get(node) ?? [];
      return {
        length: spans.at(-1)?.end ?? 0,
        at(offset: number) {
          let start = 0;
          let end = spans.length;
          while (start < end) {
            const mid = Math.floor((start + end) / 2);
            if (spans[mid].end <= offset) start = mid + 1;
            else end = mid;
          }
          if (!spans[start] || offset < 0) return;
          return connection(
            spans[start],
            offset - (spans[start - 1]?.end ?? 0),
            readingInputs,
          );
        },
      };
    },
  };
}
