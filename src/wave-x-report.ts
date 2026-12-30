// SPDX-License-Identifier: MPL-2.0

import { pathToFileURL } from "node:url";
import { resolveCallbackSource } from "./rtl-project-binding";
import { contentionSchematic } from "./rtl-schematic";
import { inline, sourceLink } from "./trace-markdown";
import { compactSignalLabels, createMermaidFlowchart } from "./trace-mermaid";
import type { AnalysisView, TraceHost } from "./wave-analysis-types";
import { xCauseOrderLabel, xCauseReasonLabel, type XEvidence } from "./wave-x-causes";
import { driveLabel, inputDelayLabel } from "./trace-driver-changes";

type Cause = XEvidence["causes"][number];

// Keep the overview small even for a wide unknown bus. The timing graph
// carries every cause and diagnostic, including those outside this preview.
export function previewXCauses(
  evidence: XEvidence,
  limit: number,
  host: Pick<TraceHost, "workspace">,
  viewer: AnalysisView,
  workingDirectory: string,
) {
  const causes = evidence.causes.slice(0, limit);
  const driverChanges = evidence.driverChanges?.slice(0, limit);
  const files = new Set<string>();
  for (const cause of [...causes, ...driverChanges ?? []]) {
    for (const site of [
      ...(cause.continuousDrivers ?? []),
      ...(cause.switchRoutes ?? []),
      ...(cause.definiteContention?.drivers ?? []),
      ...(cause.definiteContention?.switchRoutes ?? []),
      cause.sameValueAssignment,
      cause.sameValueForce,
      cause.forceEntry,
      cause.releaseEntry,
      cause.precedingForce,
    ]) {
      if (site?.file) files.add(site.file);
    }
  }
  const mappings = host.workspace.getConfiguration("waveWorkbench", viewer.uri)
    .get<Record<string, string>>("sourcePathMappings");
  const locations: { file: string; path: string }[] = [];
  for (const file of files) {
    try {
      const path = resolveCallbackSource(file, workingDirectory, viewer.kdb?.path, viewer.document?.rtlBinding, mappings);
      if (path) locations.push({ file, path });
    } catch {
      // A simulator may refer to inaccessible paths on another machine.
      // Keep the original file and line as text in that case.
    }
  }
  return {
    causes,
    causeCount: evidence.causes.length,
    gaps: evidence.gaps.slice(0, limit),
    gapCount: evidence.gaps.length,
    ...(driverChanges && { driverChanges, driverChangeCount: evidence.driverChanges!.length }),
    locations,
  };
}

export type SignalXPreview = ReturnType<typeof previewXCauses>;

export function xPreviewClipped(x: SignalXPreview) {
  return x.causeCount > x.causes.length || x.gapCount > x.gaps.length ||
    (x.driverChangeCount ?? 0) > (x.driverChanges?.length ?? 0);
}

function reason(cause: Cause) {
  if (cause.candidateKind) return `Possible ${cause.candidateKind} input (${cause.value})`;
  return xCauseReasonLabel(cause.reason) ?? "Possible X source";
}

function occurrence(cause: Cause) {
  const order = xCauseOrderLabel(cause);
  return `@${cause.tick}` + (order ? ` ${order}` : "") +
    (cause.callbackOrdinal === undefined ? "" : ` callback #${cause.callbackOrdinal}`);
}

export function* xExplanationParts(x: SignalXPreview, workspace?: string, exporting = false) {
  yield "## X sources and contention\n\n";
  const paths = new Map(x.locations.map(item => [item.file, item.path]));
  function inputSource(write: NonNullable<Cause["driverInputs"]>[number]["matchingWrite"]) {
    if (!write) return "";
    const source = sourceLink(write, workspace);
    return "initialOffsetFs" in write
      ? ` · matching initial write ${source}`
      : ` · matching statement entry #${write.entryOrdinal} ${source} · input callback #${write.valueChangeOrdinal}`;
  }
  function site(file: string, line: number) {
    const path = paths.get(file);
    return path
      ? sourceLink({ uri: pathToFileURL(path).href, line }, workspace)
      : `${inline(file)} L${line}`;
  }
  for (const cause of [...x.causes, ...x.driverChanges ?? []]) {
    if (cause === x.driverChanges?.[0])
      yield "\n### Driver changes while the signal held X\n\n";
    const bits = cause.outputBits?.length ? ` · output bits ${cause.outputBits.join(", ")}` : "";
    const lines = [`- ${inline(cause.signal)} ${occurrence(cause)} · ${reason(cause)} · ${cause.evidence}${bits}`];
    if (cause.possibleAssignment)
      lines.push(`  - Matching RTL assignment · ${sourceLink(cause.possibleAssignment, workspace)}`);
    if (cause.forceEntry)
      lines.push(`  - Force entry #${cause.forceEntry.ordinal} · ${site(cause.forceEntry.file, cause.forceEntry.line)}`);
    if (cause.precedingForce) {
      const { file, line, ordinal, tick } = cause.precedingForce;
      lines.push(`  - Preceding force #${ordinal} @${tick} · ${site(file, line)}`);
    }
    if (cause.releaseEntry)
      lines.push(`  - Resolution resumed after release entry #${cause.releaseEntry.ordinal} · ` +
        site(cause.releaseEntry.file, cause.releaseEntry.line));
    const delta = cause.driverDelta;
    if (delta) {
      const changed = delta.changes.map(({ index, before }) => {
        const current = cause.continuousDrivers![index];
        return `${site(current.file, current.line)} · ${driveLabel(current, before)}`;
      });
      lines.push(`  - Changed since tick ${delta.fromTick} (callback #${delta.fromCallbackOrdinal}) · ${changed.join(", ")}`);
    }
    for (const input of cause.driverInputs ?? []) {
      const driver = cause.continuousDrivers![input.driverIndex];
      const location = inputSource(input.matchingWrite);
      const delay = inputDelayLabel(input);
      lines.push(`  - ${inline(input.signal)} @${input.tick} · ${input.before} → ${input.value}${location}` +
        (delay ? ` · ${delay}` : "") +
        ` · matches the drive at ${site(driver.file, driver.line)} (${input.evidence})`);
    }
    for (const driver of cause.continuousDrivers ?? []) {
      const name = driver.port ?? driver.primitive ?? driver.net;
      const strength = driver.sourceStrength === undefined
        ? String(driver.strength) : `${driver.sourceStrength} → ${driver.strength}`;
      lines.push(
        `  - ${site(driver.file, driver.line)} · recorded ${name ? inline(name) + " " : ""}` +
        `drive ${inline(driver.value)}, strength ${strength}`,
      );
    }
    for (const hop of cause.switchRoutes ?? []) {
      const location = hop.file && hop.line ? `${site(hop.file, hop.line)} · ` : "";
      const control = hop.control ? `, ${inline(hop.control)} = ${inline(hop.controlValue ?? "unknown")}` : "";
      lines.push(`  - ${location}${hop.kind} ${inline(hop.from)} → ${inline(hop.to)}${control}`);
      const input = cause.switchInputs?.find(change => change.switchName === hop.name);
      if (input) {
        lines.push(`    - Control ${inline(input.signal)} @${input.tick} · ${input.before} → ${input.value}` +
          inputSource(input.matchingWrite) +
          ` · ${inputDelayLabel(input)} (${input.evidence})`);
      }
    }
    for (const [action, event] of [
      ["force", cause.sameValueForce],
      ["assignment", cause.sameValueAssignment],
    ] as const) {
      if (event)
        lines.push(`  - Same-value ${action} #${event.ordinal} @${event.tick} · ${site(event.file, event.line)}`);
    }
    const override = cause.recordedOverride;
    if (override) lines.push(`  - Recorded ${override.kind} #${override.ordinal} @${override.tick}`);
    yield lines.join("\n") + "\n";
  }
  for (const gap of x.gaps) yield `- Evidence gap · ${inline(gap)}\n`;
  if (xPreviewClipped(x)) {
    yield `\nShowing ${x.causes.length} of ${x.causeCount} sources, ` +
      `${x.driverChanges?.length ?? 0} of ${x.driverChangeCount ?? 0} driver changes and ` +
      `${x.gaps.length} of ${x.gapCount} gaps. ` +
      (exporting ? "[Full X report and diagrams](x.md)\n" :
        "Use `wave_trace_x_causes` to read all sources, driver changes and gaps.\n");
  }
}

export function xExplanation(x: SignalXPreview, workspace?: string, exporting = false) {
  return Array.from(xExplanationParts(x, workspace, exporting)).join("").trimEnd();
}

export function xDiagrams(signal: string, x: SignalXPreview) {
  return Array.from(xDiagramPages(signal, x));
}

export function* xDiagramPages(signal: string, x: XEvidence) {
  const events = [...x.causes, ...x.driverChanges ?? []];
  if (!events.length) return;
  const names = compactSignalLabels([signal, ...events.map(cause => cause.signal)]);
  const flow = createMermaidFlowchart({
    observed: "stroke:#2489c5,stroke-width:3px",
    conflict: "stroke:#d9822b,stroke-width:2px",
  });
  let sharedRoot = false;
  const previous = new Map<string, string>();
  // Mermaid's text limits still allow extremely wide chains. Keep each
  // driver group together and carry the previous occurrence across pages.
  const eventsPerPage = x.driverChanges?.length ? 4 : 12;
  for (const [index, cause] of events.entries()) {
    const id = `x${index}`;
    const drivers = cause.continuousDrivers;
    if (drivers?.length) {
      // Use the same switch routes, effective strengths and participation
      // rules as the interactive contention schematic.
      const { graph } = contentionSchematic({ ...cause, continuousDrivers: drivers }, () => undefined);
      const nodeId = (key: string) => key === graph.root ? id : `${id}_${key.replaceAll("-", "_")}`;
      for (const node of graph.nodes) {
        const label = node.id === graph.root ? `${names(cause.signal)} ${occurrence(cause)}` : node.label;
        flow.node(nodeId(node.id), [label, node.detail], {
          style: node.id === graph.root ? "observed" : node.contention ? "conflict" : undefined,
        });
      }
      for (const edge of graph.edges)
        flow.edge(nodeId(edge.from), nodeId(edge.to), edge.label, !!edge.control);
      for (const node of graph.nodes)
        if (node.id !== graph.root) flow.releaseNode(nodeId(node.id));
    } else {
      flow.node(id, [names(cause.signal) + " " + occurrence(cause), reason(cause)], { style: "observed" });
    }
    const earlier = previous.get(cause.signal);
    previous.set(cause.signal, id);
    if (earlier && index >= x.causes.length) {
      flow.edge(earlier, id, "held X", true);
      flow.releaseNode(earlier);
    } else if (cause.signal !== signal) {
      if (!sharedRoot) {
        flow.node("selectedX", [names(signal), "Observed X"], { style: "observed" });
        sharedRoot = true;
      }
      const bits = cause.outputBits?.length ? `bits ${cause.outputBits.join(", ")}` : "X source";
      flow.edge(id, "selectedX", bits, true);
    }
    const more = index + 1 < events.length;
    yield* flow.takeCompletedPages(more && (index + 1) % eventsPerPage === 0);
  }
  yield* flow.pages();
}
