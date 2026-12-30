// SPDX-License-Identifier: MPL-2.0

import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import type { traceSchematic } from "./rtl-schematic";
import type { SchematicGraph } from "./shared/schematic";
import { inline, sourceLink } from "./trace-markdown";
import { compactSignalLabels, createMermaidFlowchart } from "./trace-mermaid";
import type { VhdlActiveTrace, VhdlTraceReport } from "./wave-vhdl-trace";

export type VhdlTraceReply = {
  staticTrace: VhdlTraceReport;
  activeTrace?: VhdlActiveTrace;
  reason?: string;
};

export function isVhdlTrace(value: unknown): value is VhdlTraceReply {
  return (
    (value as VhdlTraceReply | undefined)?.staticTrace?.provider === "verdiKdb"
  );
}

type Site = NonNullable<VhdlActiveTrace["source"]>;

function siteLink(site: Site, workspace: string) {
  const uri = site.file ? pathToFileURL(site.file).href : site.reportedFile;
  return sourceLink({ uri, line: site.line }, workspace);
}

// Verdi reports membership in behavior groups, without an ordering or a
// source-to-destination relation between members. Keep that boundary visible.
export function vhdlDiagram(
  signal: string,
  drivers: VhdlTraceReport,
  active?: VhdlActiveTrace,
  loads?: VhdlTraceReport,
): ReturnType<typeof traceSchematic> {
  const graph: SchematicGraph = {
    root: "root",
    nodes: [],
    edges: [],
    partial: true,
  };
  const locations: ReturnType<typeof traceSchematic>["locations"] = new Map();
  function locate(id: string, site?: Site) {
    if (!site?.file) return false;
    locations.set(id, {
      uri: pathToFileURL(site.file).href,
      range: { start: { line: site.line - 1, character: 0 } },
    });
    return true;
  }
  const members = new Map<
    string,
    { signal?: string; sample?: string; groups: string[] }
  >();
  for (const [group, entries] of Object.entries(
    active?.behavior?.groups ?? {},
  )) {
    for (const row of entries) {
      const name = row.signal ?? row.reportedPath;
      if (name === signal) continue;
      let member = members.get(name);
      if (!member) {
        member = {
          signal: row.signal,
          sample:
            row.cursorValue === undefined
              ? undefined
              : `${row.cursorValue} @ ${row.recordedTick}`,
          groups: [],
        };
        members.set(name, member);
      }
      if (!member.groups.includes(group)) member.groups.push(group);
    }
  }
  const label = compactSignalLabels([signal, ...members.keys()]);
  const source = active?.source;
  const matches = source?.file
    ? drivers.sites.filter(
        (site) =>
          source.file === site.file &&
          source.line === site.line &&
          (source.instance === site.instance ||
            source.instance.startsWith(site.instance + ".")),
      )
    : [];
  graph.nodes.push({
    id: graph.root,
    label: label(signal),
    kind: "signal",
    signal,
    waveformSignal: signal,
    source: locate(graph.root, active?.source),
    detail:
      active?.value === undefined
        ? signal
        : `${active.value} @ ${active.waveformTick}`,
  });
  for (const trace of [drivers, loads]) {
    if (!trace) continue;
    for (const [index, site] of trace.sites.entries()) {
      const id = `${trace.direction}${index}`;
      const driver = trace.direction === "drivers";
      const selected = matches.length === 1 && matches[0] === site;
      graph.nodes.push({
        id,
        kind: "logic",
        instance: site.instance,
        source: locate(id, site),
        label: `${basename(site.reportedFile)} L${site.line}`,
        detail: site.statement,
      });
      graph.edges.push({
        from: driver ? id : graph.root,
        to: driver ? graph.root : id,
        label: selected
          ? "active source"
          : site.passThrough
            ? "pass-through"
            : driver
              ? "driver"
              : "load",
      });
    }
  }
  if (members.size) {
    graph.nodes.push({
      id: "behavior",
      label: "Behavior Trace",
      kind: "logic",
      detail: "Verdi groups",
    });
    graph.edges.push({
      from: "behavior",
      to: graph.root,
      label: "group evidence",
      control: true,
    });
    for (const [name, member] of members) {
      const id = "member" + graph.nodes.length;
      graph.nodes.push({
        id,
        kind: "signal",
        label: label(name),
        detail: member.sample ?? name,
        signal: member.signal,
        waveformSignal: member.signal,
        wave: !!member.signal,
      });
      graph.edges.push({
        from: id,
        to: "behavior",
        label: member.groups.join(", "),
        control: true,
      });
    }
  }
  return { graph, locations, signalNodes: new Map() };
}

export function vhdlMermaid(graph: SchematicGraph) {
  const flow = createMermaidFlowchart({
    selected: "stroke:#2489c5,stroke-width:3px",
  });
  for (const node of graph.nodes) {
    flow.node(node.id, [node.label, node.detail], {
      style: node.id === graph.root ? "selected" : undefined,
    });
  }
  for (const edge of graph.edges)
    flow.edge(edge.from, edge.to, edge.label, edge.control);
  return flow.pages();
}

export function vhdlExplanation(
  workspace: string,
  drivers: VhdlTraceReport,
  active?: VhdlActiveTrace,
  loads?: VhdlTraceReport,
) {
  const text = ["## VHDL source evidence"];
  if (active) {
    const sample =
      active.value === undefined
        ? ""
        : ` · sample ${inline(active.value)} at ${active.waveformTick}`;
    const order =
      active.changeOrder === undefined
        ? ""
        : ` · change #${active.changeOrder}`;
    text.push(`**Cursor** ${active.cursorTick}${sample}${order}`);
    if (active.source) {
      text.push(
        `**Active source** ${siteLink(active.source, workspace)} · ${inline(active.source.instance)}`,
      );
    }
  }
  for (const trace of [drivers, loads]) {
    if (!trace) continue;
    text.push(
      trace.direction === "drivers" ? "## Direct drivers" : "## Direct loads",
    );
    const lines = trace.sites.map(
      (site) =>
        `- ${siteLink(site, workspace)} · ${inline(site.instance)} · ${inline(site.statement)}` +
        (site.passThrough ? " · pass-through" : ""),
    );
    text.push(lines.join("\n") || "Verdi reported no source sites.");
  }
  const behavior = active?.behavior;
  if (behavior) {
    text.push(
      "## Behavior Trace",
      "Dotted edges show group membership. Samples use waveform ticks.",
    );
    if (behavior.markerScale)
      text.push(`Marker time unit ${inline(behavior.markerScale)}`);
    if (behavior.markerIssue) text.push(inline(behavior.markerIssue));
    for (const [group, entries] of Object.entries(behavior.groups)) {
      const lines = entries.map((row) => {
        const sample =
          row.cursorValue === undefined
            ? ""
            : ` · ${inline(row.cursorValue)} at ${row.recordedTick}`;
        const markers = (row.markers ?? []).map(
          (marker) =>
            ` · marker ${marker.tick} ${marker.status ?? "unchecked"}` +
            (marker.value === undefined ? "" : ` ${inline(marker.value)}`),
        );
        return `- ${inline(row.signal ?? row.reportedPath)}${sample}${markers.join("")}`;
      });
      text.push(
        `### ${group}`,
        lines.join("\n") ||
          (behavior.unavailable.some((name) => name === group)
            ? "Group unavailable."
            : "No members."),
      );
    }
  }
  return text.join("\n\n");
}
