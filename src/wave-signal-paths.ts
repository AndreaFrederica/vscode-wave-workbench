// SPDX-License-Identifier: MPL-2.0

import { inline, sourceLink, sourcePosition } from "./trace-markdown";
import { splitHdlPath } from "./hdl-path";
import { compactSignalLabels, createMermaidFlowchart } from "./trace-mermaid";
import { inputDelayLabel } from "./wave-time";
import { memorySourceLabel, memoryWordLocation } from "./rtl-runtime-inputs";
import {
  assignmentReference,
  guardEntryLabels,
  loopIndexLabel,
  staticDriverLabel,
  temporalEdgeLabel,
  temporalGapLabel,
  temporalGapUseLabel,
  traceCallbackOrdinal,
} from "./rtl-trace";
import type { StaticSignals } from "./rtl-static-evidence";
import { evidenceDiagramNodeLimit, type temporalEvidencePages, type temporalEvidencePaths } from "./rtl-trace-path";

type EvidencePath = ReturnType<typeof temporalEvidencePaths>[number];
type EvidenceStep = EvidencePath["steps"][number];
type PathWrite = NonNullable<EvidencePath["recordedWrites"]>[number];

function writeSite(write: PathWrite, directory: string) {
  const { site, segment, assignment, targetRange, contributingRanges } = write;
  const location = site ? sourceLink(site, directory) : assignmentReference(segment, assignment);
  const target = targetRange ? ` [${targetRange.join(":")}]` : "";
  const bits = contributingRanges?.map(range => `[${range.join(":")}]`).join(", ");
  return location + target + (bits ? ` · contributes ${bits}` : "");
}

function writeEvaluation({ evaluationOrdinal, evaluationTick, evaluationValue }: PathWrite) {
  if (evaluationOrdinal === undefined) return;
  const event = `#${evaluationOrdinal} @${evaluationTick}`;
  if (!evaluationValue || evaluationValue.length > 64) return event;
  return `${event} = ${inline(displayBits(evaluationValue))}`;
}

function displayBits(bits: string) {
  return /^[01]{8,64}$/.test(bits) && bits.length % 4 === 0
    ? "0x" + BigInt("0b" + bits).toString(16).padStart(bits.length / 4, "0")
    : bits;
}

function branchSamples(write: PathWrite) {
  if (!write.guardEntryValues) return [];
  const values = Object.fromEntries(
    Object.entries<string>(write.guardEntryValues).map(([key, bits]) => [key, displayBits(bits)]),
  );
  return guardEntryLabels(values, write.guardEntryTicks, write.guardEntryNextOrdinals);
}

type Sample = {
  callbackOrdinal?: number;
  beforeTick?: boolean;
  initialSample?: boolean;
  unorderedMembers?: boolean;
  sampleOnly?: boolean;
  executionOnly?: boolean;
  changeOrder?: number;
  evaluationOrdinal?: number;
  elaboratedParameter?: boolean;
  loopIndex?: Parameters<typeof loopIndexLabel>[0];
  enumConstant?: boolean;
  packageParameter?: boolean;
};

function sampleLabel(sample: Sample) {
  if (sample.loopIndex) return loopIndexLabel(sample.loopIndex);
  if (sample.beforeTick) return "before tick";
  if (sample.elaboratedParameter || sample.packageParameter) return "parameter";
  if (sample.enumConstant) return "constant";
  if (sample.evaluationOrdinal !== undefined)
    return `evaluation #${sample.evaluationOrdinal}`;
  if (sample.initialSample) return "initial sample";
  if (sample.unorderedMembers) return "settled value, member order unknown";
  if (sample.executionOnly) return "execution";
  if (sample.sampleOnly) return "sample";
  if (sample.changeOrder !== undefined) return `change #${sample.changeOrder}`;
}

export function observationLabel(
  signal: string,
  tick?: string,
  value?: string,
  sample?: Sample,
) {
  const kind = sample && sampleLabel(sample);
  return (
    signal +
    (tick === undefined ? "" : ` @${tick}`) +
    (value === undefined ? "" : ` = ${value}`) +
    (kind ? ` (${kind})` : "")
  );
}

export function observationNode(
  signal: string,
  tick?: string,
  value?: string,
  sample?: Sample,
): string | [string, string] | [string, string, string] {
  const details = observationLabel("", tick, value, sample).trim();
  if (sample?.callbackOrdinal !== undefined)
    return [signal, details, `callback #${sample.callbackOrdinal}`];
  return details ? [signal, details] : signal;
}

export function callbackLabel(
  input: Partial<Pick<EvidenceStep, "callbackOrder" | "continuousCause" | "driveDelay" | "portTransfer" | "timing">>,
) {
  if (input.driveDelay) return inputDelayLabel(input.driveDelay);
  if (input.continuousCause)
    return `callback #${input.continuousCause.sourceOrdinal} → #${input.continuousCause.targetOrdinal}`;
  const port = input.portTransfer && `${input.portTransfer} port`;
  const order = input.callbackOrder
    ? input.callbackOrder === "sourceBeforeTarget" ? "callback before target" : "callback after target"
    : input.timing === "sameTickUnordered" ? "order unknown" : undefined;
  return [port, order].filter(Boolean).join(" · ") || undefined;
}

function stepEvidence(step: EvidenceStep, directory: string) {
  const use = step.continuation;
  const role = use?.role ?? step.role;
  const evidence = step.kind && step.confidence
    ? temporalEdgeLabel({
        ...step,
        kind: step.kind,
        confidence: step.confidence,
        role: role === "condition" || role === "index" ? role : undefined,
      })
    : role;
  return [
    use?.anchor ? "history anchor" : evidence,
    step.feedback && "feedback",
    use?.edge,
    use?.reason && `continuation (${use.reason})`,
    use?.historyCutoff !== undefined && `history through tick ${use.historyCutoff}`,
    step.recordedCommitOrdinal !== undefined && `commit #${step.recordedCommitOrdinal}`,
    ...(step.sites ?? []).map(site => sourceLink(site, directory)),
    step.omittedAssignments && `+${step.omittedAssignments} more`,
  ].filter(Boolean).join(" · ");
}

type EvidenceIndex = ReturnType<typeof temporalEvidencePages>;

export function pathIndexLinks(index: EvidenceIndex, anchors: ReadonlyMap<string, string>) {
  const link = (id: number) => {
    const anchor = `node-${id}`;
    const page = anchors.get(anchor);
    if (!page) throw Error(`Missing evidence page for node ${id}.`);
    return `[Node ${id}](${page}#${anchor})`;
  };
  return [
    `Trace roots · ${index.roots.map(link).join(", ")}`,
    "",
    `## Upstream endpoints · ${index.endpoints.length}`,
    "",
    ...index.endpoints.slice(0, 16).map(({ nodeId, signal, tick, hops }) =>
      `- ${link(nodeId)} · ${inline(`${signal} @${tick}`)} · ${hops} ${hops === 1 ? "hop" : "hops"}`),
    "",
    "## All nodes",
    "",
  ].join("\n");
}

// Keep one block per node, independent of how many endpoints share its
// downstream path. Page boundaries are resolved by the Markdown exporter.
export function* evidencePathReport(
  index: EvidenceIndex,
  directory: string,
  operation: AbortSignal,
  staticLinks: (signals: StaticSignals) => string,
) {
  const link = (id: number) => `[Node ${id}](#node-${id})`;
  yield "# Upstream paths\n\n" +
    "Start at a trace root and follow Inputs upstream. Follow the arrow at any node to return toward the selected signal. " +
    "Each arrow follows a shortest path. Other inputs list parallel branches and feedback with their own [timing graph](timing.json) evidence.\n\n";
  for (const entry of index.pathNodes(operation)) {
    const { id, node, hops, endpoint, offset, step, inputs, gaps, staticSignals } = entry;
    const { signal, point } = node;
    const observation = observationLabel(signal, point.tick, point.value, {
      ...point,
      changeOrder: point.orderAtTick,
      evaluationOrdinal: point.operandEvaluationOrdinal,
    });
    const description = [
      inline(observation),
      point.valueChangeOrdinal !== undefined && `callback #${point.valueChangeOrdinal}`,
      point.initialCallbackOrdinal !== undefined && `initial callback #${point.initialCallbackOrdinal}`,
      step ? `${hops} ${hops === 1 ? "hop" : "hops"} to root` : "**Trace root**",
      endpoint && `endpoint offset ${offset}`,
      endpoint?.gaps.length && `gaps ${endpoint.gaps.map(inline).join(", ")}`,
      staticSignals && staticLinks(staticSignals),
    ].filter(Boolean).join(" · ");
    const lines = [`### Node ${id}`, "", description, ""];
    for (const write of entry.recordedWrites ?? []) {
      const rhs = writeEvaluation(write);
      const evaluation = rhs ? `evaluated ${rhs} · ` : "";
      lines.push(`${writeSite(write, directory)} · ${evaluation}commit #${write.commitOrdinal}`, "");
      for (const sample of branchSamples(write)) lines.push(inline(sample), "");
    }
    if (entry.recordedWritesTruncated)
      lines.push("More writes in the [timing graph](timing.json) at this node.", "");
    for (const source of point.memorySources ?? []) {
      const loc = memoryWordLocation(source.path, source.word);
      const label = inline(memorySourceLabel(source));
      lines.push(loc ? `${sourceLink({ uri: loc.uri, line: loc.range.start.line + 1 }, directory)} · ${label}` : label, "");
    }
    if (step) {
      const name = splitHdlPath(step.targetSignal, ".").at(-1) ?? step.targetSignal;
      lines.push(`→ ${link(step.target)} ${inline(`${name} @${step.targetTick}`)} · ${stepEvidence(step, directory)}`, "");
    }
    // A single high-fan-in node can have more inputs than a page can hold.
    let header = lines.join("\n") + "\n";
    for (let start = 0; start < gaps.length; start += 4) {
      const notes = gaps.slice(start, start + 4).map(item => {
        const { gap, historyAnchor, record, sites, staticSites } = item;
        const { evidence, segment } = gap;
        const use = historyAnchor ? undefined : evidence.use;
        const drivers = staticDriverLabel(evidence, assignment => {
          const site = staticSites?.find(site => site.assignment === assignment);
          return site ? sourceLink(site, directory) : assignmentReference(segment, assignment);
        });
        const details = [
          `Gap ${record.offset} · ${inline(`${gap.signal} @${evidence.tick}`)}`,
          gap.status,
          historyAnchor && "history anchor",
          use && temporalGapUseLabel(use),
          sites?.map(site => sourceLink(site, directory)).join(", "),
          inline(temporalGapLabel(evidence)) + drivers,
          evidence.declaration && "Declaration " + sourcePosition(evidence.declaration, directory),
          item.staticSignals && staticLinks(item.staticSignals),
        ];
        return `- ${details.filter(Boolean).join(" · ")}`;
      });
      const heading = header ? header + "Evidence gaps" : `More evidence gaps at ${link(id)}`;
      yield `${heading}\n\n${notes.join("\n")}\n\n`;
      header = "";
    }
    if (!inputs.length) {
      if (header) yield header;
      continue;
    }
    const name = compactSignalLabels(inputs.map(input => input.signal));
    const label = (input: typeof inputs[number]) =>
      `${link(input.id)} ${inline(`${name(input.signal)} @${input.tick}`)}`;
    const primary = inputs.filter(input => !input.other);
    for (let start = 0; start < primary.length; start += 16) {
      const labels = primary.slice(start, start + 16).map(label).join(", ");
      const heading = start ? `More inputs to ${link(id)}` : `${header}Inputs`;
      yield `${heading} · ${labels}\n\n`;
      header = "";
    }
    const others = inputs.filter(input => input.other);
    for (let start = 0; start < others.length; start += 8) {
      const notes = others.slice(start, start + 8)
        .map(input => `- ${label(input)} · ${stepEvidence(input.other!(), directory)}`);
      yield `${header}Other inputs to ${link(id)}\n\n${notes.join("\n")}\n\n`;
      header = "";
    }
  }
}

function pathWriteTable(path: EvidencePath, workspace: string) {
  if (!path.recordedWrites?.length) return;
  const names = compactSignalLabels(path.recordedWrites.map(write => write.signal));
  const rows = [
    `### Recorded writes on the path from node ${path.nodeId}`,
    "",
    "| Node · signal | Sample tick | RTL writer | RHS evaluation | Commit probe | Sample callback |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const write of path.recordedWrites) {
    const cells = [
      `${write.nodeId} · ${inline(names(write.signal))}`,
      write.tick,
      writeSite(write, workspace),
      writeEvaluation(write) ?? "—",
      `#${write.commitOrdinal}`,
      write.callbackOrdinal === undefined ? "—" : `#${write.callbackOrdinal}`,
    ];
    rows.push("| " + cells.map(cell => cell.replaceAll("|", "\\|")).join(" | ") + " |");
  }
  if (path.recordedWritesTruncated)
    rows.push("", "Showing the first 32 writes. See the timing graph nodes for the remaining writers.");
  for (const write of path.recordedWrites) {
    const samples = branchSamples(write);
    if (samples.length)
      rows.push("", `Branch samples for commit #${write.commitOrdinal}`, "",
        ...samples.map(sample => `- ${inline(sample)}`));
  }
  return rows.join("\n");
}

export function evidenceDiagram(
  graph: Parameters<typeof temporalEvidencePaths>[0],
  paths: ReturnType<typeof temporalEvidencePaths>,
  workspace: string,
) {
  // Include complete paths only. A clipped chain would imply a false endpoint.
  const nodes = new Set<number>();
  const links = new Map<number, (typeof paths)[number]["steps"][number]>();
  let displayed = 0;
  let depth = 0;
  let writeTable: string | undefined;
  for (const path of paths) {
    if (path.omitted || !path.steps.length) continue;
    const ids = [path.root, ...path.steps.map((step) => step.source)];
    if (nodes.size + ids.filter((id) => !nodes.has(id)).length > evidenceDiagramNodeLimit)
      continue;
    for (const id of ids) nodes.add(id);
    for (const step of path.steps) links.set(step.source, step);
    writeTable ??= pathWriteTable(path, workspace);
    depth = Math.max(depth, path.hops);
    displayed++;
  }
  if (!links.size) return;
  const names = compactSignalLabels(
    [...nodes].map((id) => graph.nodes[id].signal),
  );
  const flow = createMermaidFlowchart({
    selected: "stroke:#2489c5,stroke-width:3px",
  }, depth >= 9 && depth > displayed ? "TB" : "LR");
  const sourceLines: string[] = [];
  function endpoint(id: number) {
    const { signal, point } = graph.nodes[id];
    return inline(`${id} · ${names(signal)} @${point.tick}`);
  }
  for (const id of nodes) {
    const { signal, point, sources } = graph.nodes[id];
    const writer = point.recordedWordWriters?.length ? undefined : point.recordedWriter;
    const site = writer && graph.assignmentSources[sources[0].segment]?.[writer.assignment];
    const write = site ? ` · L${site.location.range.start.line + 1} commit #${writer.commitOrdinal}` : "";
    const label = observationNode(
      `${id} · ${names(signal)}${write}`,
      point.tick,
      point.value,
      {
        ...point,
        changeOrder: point.orderAtTick,
        callbackOrdinal: traceCallbackOrdinal(point),
        evaluationOrdinal: point.operandEvaluationOrdinal,
      },
    );
    flow.node(`n${id}`, label, {
      style: graph.roots.includes(id) ? "selected" : undefined,
    });
    for (const [index, source] of (point.memorySources ?? []).entries()) {
      const image = `image${id}_${index}`;
      flow.node(image, memorySourceLabel(source));
      flow.edge(image, `n${id}`, "image comparison", true);
      const loc = memoryWordLocation(source.path, source.word);
      if (loc) {
        const file = sourceLink({ uri: loc.uri, line: loc.range.start.line + 1 }, workspace);
        sourceLines.push(`- ${file} → ${endpoint(id)} · ${inline(memorySourceLabel(source))}`);
      }
    }
  }
  for (const step of links.values()) {
    const sites = [];
    if (step.segment !== undefined && step.assignment !== undefined) {
      for (const id of [step.assignment, ...(step.alsoAssignments ?? [])]) {
        const site = graph.assignmentSources[step.segment]?.[id];
        sites.push(site ? "L" + (site.location.range.start.line + 1) : assignmentReference(step.segment, id));
      }
      if (step.omittedAssignments) sites.push(`+${step.omittedAssignments} more`);
    }
    const label = [
      step.continuation?.role ? `${step.continuation.role} continuation` : step.role,
      ...sites,
      callbackLabel(step),
      step.rhsSample === "differs" && "RHS differs",
      step.rhsSample === "matches" && !step.continuousCause && "RHS compatible",
    ]
      .filter(Boolean)
      .join(" ");
    flow.edge(
      `n${step.source}`,
      `n${step.target}`,
      label,
      !step.continuousCause && step.confidence !== "consistentWithObservations",
    );
    if (step.sites?.length)
      sourceLines.push(`- ${endpoint(step.source)} → ${endpoint(step.target)} · ${stepEvidence(step, workspace)}`);
  }
  return { displayed, pages: flow.pages(), sourceLines, writeTable };
}
