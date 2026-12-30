// SPDX-License-Identifier: MPL-2.0

import { staticEvidencePages } from "./rtl-static-evidence";
import {
  readSelection,
  writtenSelection,
  type StaticPathGraph,
} from "./rtl-static-path";
import { selectionText, traceAssignmentLabel } from "./rtl-trace";
import { inline, reportSourceLinks } from "./trace-markdown";

function node(id: number) {
  return `[Node ${id}](#node-${id})`;
}

function assignment(id: number) {
  return `[Assignment ${id}](#assignment-${id})`;
}

// Sections can span several pages for clocks, resets or a large mux.
function* section(
  heading: string,
  description: string,
  reference: string,
  rows: Iterable<string>,
) {
  let title = `### ${heading}\n\n${description}`;
  let lines: string[] = [];
  for (const row of rows) {
    if (lines.length === 16) {
      yield `${title}\n\n${lines.join("\n")}\n\n`;
      title = `More connections for ${reference}`;
      lines = [];
    }
    lines.push(`- ${row}`);
  }
  yield `${title}\n\n${lines.length ? lines.join("\n") + "\n\n" : ""}`;
}

export function* staticConnectionReport(
  graph: StaticPathGraph,
  title: string,
  directory: string,
  signal: AbortSignal,
) {
  const { names, assignments, inFeedback, gaps } = staticEvidencePages(
    graph,
    undefined,
    signal,
  );
  const name = (id: number) => names.get(id) ?? `Signal ${id}`;
  const position = reportSourceLinks(directory, true);
  const siteLink = (a: StaticPathGraph["assignments"][number]) =>
    `${assignment(a.id)} · ${inline(traceAssignmentLabel(a))} · ${position(a.location)}`;
  const bits = selectionText(
    graph.bitSelection?.range,
    graph.bitSelection?.bit,
  );
  yield `# ${title}\n\nStart at ${node(graph.root)} ${inline(name(graph.root) + bits)} · ${graph.status}.\n\n` +
    "Follow Written by to find drivers and Used by to find loads within this snapshot. " +
    "Each assignment links back to its input and output declarations. Bit labels describe individual operands and writes.\n\n";

  function* connections(id: number) {
    for (const writer of assignments(id, "inputs"))
      yield `Written by ${siteLink(writer)}`;
    for (const use of assignments(id, "consumers"))
      yield `Used by ${siteLink(use)}`;
    for (const gap of gaps.get(id) ?? []) {
      const unavailable = gap.unavailableBits?.length
        ? ` · bits ${gap.unavailableBits.join(", ")}`
        : "";
      yield `Gap · ${inline(gap.reason)}${unavailable}`;
      for (const location of gap.locations ?? [])
        yield `${inline(gap.reason)} · ${position(location)}`;
    }
  }

  for (const { id, declaration } of graph.signals) {
    signal.throwIfAborted();
    const description = [
      inline(name(id)),
      id === graph.root && "**Trace root**",
      declaration && position(declaration),
    ]
      .filter(Boolean)
      .join(" · ");
    yield* section(`Node ${id}`, description, node(id), connections(id));
  }

  function* operands(a: StaticPathGraph["assignments"][number]) {
    const written = writtenSelection(a);
    for (const id of a.targets) {
      const feedback = inFeedback(a.id, "target", id) ? " · feedback" : "";
      yield `Writes ${node(id)} ${inline(name(id) + written)}${feedback}`;
    }
    for (const input of a.inputs) {
      const id = input.signal;
      yield [
        `Reads ${node(id)} ${inline(name(id) + readSelection(a, input))}`,
        input.kind,
        input.edge,
        inFeedback(a.id, "input", id) && "feedback",
        input.location && position(input.location),
      ]
        .filter(Boolean)
        .join(" · ");
    }
  }

  for (const a of graph.assignments) {
    signal.throwIfAborted();
    const description = [
      inline(traceAssignmentLabel(a)),
      position(a.location),
      a.value && `literal ${inline(a.value.args[0])}`,
      a.hasUnresolvedOperands && "**Unresolved operands**",
    ]
      .filter(Boolean)
      .join(" · ");
    yield* section(
      `Assignment ${a.id}`,
      description,
      assignment(a.id),
      operands(a),
    );
  }
}
