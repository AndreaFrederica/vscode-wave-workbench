// SPDX-License-Identifier: MPL-2.0

import type { mergeStaticContinuationGraph } from "./rtl-static-continuations";
import type { mergeTemporalContinuationGraph } from "./rtl-trace";

type TimeGraph = ReturnType<typeof mergeTemporalContinuationGraph>;
type Relation = TimeGraph["edges"][number] | TimeGraph["gaps"][number];
type Origins = NonNullable<Relation["additionalSources"]>;
type SegmentSource = TimeGraph["nodes"][number]["sources"][number]
  | ReturnType<typeof mergeStaticContinuationGraph>["assignments"][number]["sources"][number];
const packedSourceThreshold = 32;

// A time node or a static assignment can be reached from many segments.
// Only the segment number and the local ID vary within one source list.
function packSourcePairs(sources: SegmentSource[]) {
  const nodes = "node" in sources[0];
  const ids = new Uint32Array(2 * sources.length);
  for (const [index, source] of sources.entries()) {
    const local = "node" in source ? source.node : source.assignment;
    ids[2 * index] = source.segment;
    ids[2 * index + 1] = local;
    if (ids[2 * index] !== source.segment || ids[2 * index + 1] !== local) return;
  }
  return () => {
    const result = [];
    for (let offset = 0; offset < ids.length; offset += 2) {
      const segment = ids[offset];
      const local = ids[offset + 1];
      result.push(nodes ? { segment, node: local } : { segment, assignment: local });
    }
    return result;
  };
}

export function compactSegmentSources(rows: { sources: SegmentSource[] }[]) {
  for (const row of rows) {
    // Trim spare capacity from the many short arrays grown with push().
    if (row.sources.length < packedSourceThreshold) {
      row.sources = row.sources.slice();
      continue;
    }
    const get = packSourcePairs(row.sources);
    if (get) Object.defineProperty(row, "sources", { get });
  }
}

// Overlapping cones can contribute millions of segment-local references to
// a single snapshot. Store triples densely and expand only the relations a
// page or selected path actually reads. Keep the original list for wide IDs.
function packOrigins(sources: Origins) {
  const edges = "edge" in sources[0];
  const ids = new Uint32Array(3 * sources.length);
  let others: number[][] | undefined;
  for (const [index, source] of sources.entries()) {
    const local = "edge" in source ? source.edge : source.gap;
    const additional = "edge" in source ? source.alsoAssignments : source.staticDriverAssignments;
    const offset = 3 * index;
    ids[offset] = source.segment;
    ids[offset + 1] = local;
    ids[offset + 2] = source.assignment;
    if (ids[offset] !== source.segment || ids[offset + 1] !== local || ids[offset + 2] !== source.assignment)
      return;
    if (additional) (others ??= [])[index] = additional;
  }

  return () => {
    const result = [];
    for (let offset = 0; offset < ids.length; offset += 3) {
      const segment = ids[offset];
      const local = ids[offset + 1];
      const assignment = ids[offset + 2];
      const additional = others?.[offset / 3];
      result.push(edges
        ? { segment, edge: local, assignment, alsoAssignments: additional }
        : { segment, gap: local, assignment, ...(additional && { staticDriverAssignments: additional }) });
    }
    return result;
  };
}

// The merge has finished writing these lists. Preserve the enumerable array
// property used by JSON export, graph pages and focused-path copies.
export function compactTemporalSources(graph: TimeGraph) {
  compactSegmentSources(graph.nodes);
  for (const rows of [graph.edges, graph.gaps]) {
    for (const row of rows) {
      const sources = row.additionalSources;
      if (!sources) continue;
      if (sources.length < packedSourceThreshold) {
        row.additionalSources = sources.slice();
        continue;
      }
      const get = packOrigins(sources);
      if (get) Object.defineProperty(row, "additionalSources", { get });
    }
  }
}

export function staticGraphSnapshot(
  graph: ReturnType<typeof mergeStaticContinuationGraph>,
) {
  const {
    signals,
    assignments,
    gaps,
    feedbackEdges,
    bitSelection,
    ...metadata
  } = graph;
  return {
    kind: "static" as const,
    metadata: {
      ...metadata,
      bitSelection: bitSelection && {
        bit: bitSelection.bit,
        range: bitSelection.range,
      },
    },
    sections: { signals, assignments, gaps, feedbackEdges },
  };
}

export function temporalGraphSnapshot(graph: TimeGraph) {
  const { nodes, edges, gaps, feedbackEdges, assignmentSources, ...metadata } =
    graph;
  return {
    kind: "temporal" as const,
    metadata: {
      ...metadata,
      sourceSegmentCount: assignmentSources.length,
      missingSourceSegments: assignmentSources.flatMap((sources, segment) =>
        sources === null ? [segment] : [],
      ),
    },
    sections: {
      nodes,
      edges,
      gaps,
      feedbackEdges: feedbackEdges ?? [],
      assignmentSources: assignmentSources.flatMap((sources, segment) =>
        Object.entries(sources ?? {}).map(([assignment, source]) => ({
          segment,
          assignment: Number(assignment),
          source,
        })),
      ),
    },
  };
}

export function traceGraphPage<T>(
  section: Pick<readonly T[], "length" | "at">,
  offset: number,
  limit: number,
) {
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > section.length ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 128
  )
    throw Error("Invalid graph page bounds.");

  const items: T[] = [];
  let bytes = 2;
  const maximumBytes = 2 * 1024 * 1024;
  for (
    let index = offset;
    index < Math.min(offset + limit, section.length);
    index++
  ) {
    const item = section.at(index)!;
    const itemBytes = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (items.length && bytes + itemBytes > maximumBytes) break;
    items.push(item);
    bytes += itemBytes;
  }
  const end = offset + items.length;
  return {
    offset,
    total: section.length,
    items,
    nextOffset: end < section.length ? end : undefined,
  };
}
