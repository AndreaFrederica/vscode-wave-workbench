// SPDX-License-Identifier: MPL-2.0

import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { inline } from "./trace-markdown";
import { mermaidMarkdownParts } from "./trace-mermaid";
import { createTraceGraphs, type TraceGraphs } from "./wave-analysis-graphs";
import { evidencePathReport, pathIndexLinks } from "./wave-signal-paths";
import { staticConnectionReport } from "./wave-static-paths";
import type { StaticSignals } from "./rtl-static-evidence";
import type { TraceRequestProject } from "./wave-analysis-projects";
import type { traceSignalReport } from "./wave-signal-report";
import { xDiagramPages, xExplanationParts, type SignalXPreview } from "./wave-x-report";

type SignalReport = Awaited<ReturnType<typeof traceSignalReport>>;
type GraphSnapshot = ReturnType<TraceGraphs["saveGraph"]>;
type PathIndex = {
  title: string;
  anchors?: Map<string, string>;
  shortcuts: (anchors: ReadonlyMap<string, string>) => string;
};

function pathPageLabel(text: string) {
  const ranges = [];
  for (const type of ["Node", "Assignment"]) {
    const headings = [...text.matchAll(new RegExp(`^### ${type} (\\d+)$`, "gm"))];
    if (headings.length)
      ranges.push(`${type}s ${headings[0][1]}–${headings.at(-1)![1]}`);
  }
  return ranges.join(" · ") || "More connections";
}

// Keep source links and Mermaid fences intact even if the producer yields in
// the middle of a line. A single indivisible block may exceed the byte target.
function* markdownBlocks(parts: Iterable<string>, signal: AbortSignal) {
  let tail = "";
  let fence = "";
  for (const part of parts) {
    signal.throwIfAborted();
    const text = tail + part;
    let start = 0;
    for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n", start)) {
      const line = text.slice(start, end + 1);
      start = end + 1;
      if (fence) {
        fence += line;
        if (line.trimEnd() !== "```") continue;
        yield fence;
        fence = "";
      } else if (line.startsWith("```")) {
        fence = line;
      } else {
        yield line;
      }
    }
    tail = text.slice(start);
  }
  if (fence || tail) yield fence + tail;
}

function* markdownPages(parts: Iterable<string>, signal: AbortSignal, pathIndex: boolean) {
  const blocks: string[] = [];
  let bytes = 0;
  let charts = 0;
  let heading = "Root query";
  let title = heading;
  // The path index already yields whole nodes. Keep the heading together
  // with the observation and the link to the next hop.
  for (const block of pathIndex ? parts : markdownBlocks(parts, signal)) {
    signal.throwIfAborted();
    // Reserve space for the page navigation and for cross-page links that
    // will gain a filename once the continuation headings have been indexed.
    const links = block.match(/\]\(#/g)?.length ?? 0;
    const size = Buffer.byteLength(block) + links * 32;
    const chart = block.startsWith("```mermaid");
    const section = /^#{2,4} ([\w ]+)\s*$/.exec(block)?.[1];
    // Keep small reports with many short segments inline. A page with dense
    // diagrams reaches its render budget much sooner than a page of tiny ones.
    const chartLimit = bytes < 64 * 1024 ? 32 : 12;
    const chartBreak = charts >= chartLimit && (chart || section);
    if (bytes && (bytes + size > 512 * 1024 - 512 || chartBreak || (pathIndex && blocks.length >= 256))) {
      yield { text: blocks.join(""), title };
      blocks.length = 0;
      bytes = 0;
      charts = 0;
    }
    if (section) heading = section;
    if (!bytes) title = heading;
    blocks.push(block);
    bytes += size;
    if (chart) charts++;
  }
  if (blocks.length) yield { text: blocks.join(""), title };
}

export async function exportSignalReport<T extends Partial<SignalReport>>(
  workspace: string,
  parent: unknown,
  collect: (directory: string) => Promise<T>,
  graphs: TraceGraphs,
  signal: AbortSignal,
  verify: () => Promise<void> | undefined,
  fullXReport?: () => SignalXPreview | undefined,
) {
  if (typeof parent !== "string" || !parent.trim()) {
    throw Error("Choose an existing directory for the trace report.");
  }
  signal.throwIfAborted();
  const root = await realpath(resolve(workspace, parent));
  const directory = await mkdtemp(join(root, "wave-trace-"));
  const save = (file: string, data: string | AsyncIterable<string>) =>
    writeFile(join(directory, file), data, { flag: "wx", mode: 0o600, signal });

  function* pages(snapshot: GraphSnapshot, section: string) {
    let offset = 0;
    for (;;) {
      const page = graphs.queryGraph(
        "wave_trace_graph_page",
        { graphCursor: snapshot.graphCursor, section, offset, limit: 128 },
        signal,
      );
      if (!("items" in page)) throw Error("Expected a trace graph page.");
      yield page.items;
      if (page.nextOffset === undefined) return;
      offset = page.nextOffset;
    }
  }

  // Stream the sections in graph order. Node IDs, assignment indices and
  // continuation links still refer to the original, unsliced graph.
  async function* graphData(snapshot: GraphSnapshot) {
    const { kind, metadata } = snapshot;
    yield `{"schemaVersion":1,"kind":"${kind}","metadata":${JSON.stringify(metadata)},"sections":{`;
    const sections = new Set(Object.keys(snapshot.sections));
    if (kind === "temporal") sections.add("endpoints");
    let separator = "";
    for (const name of sections) {
      if (name === "report" || name === "mermaid") continue;
      yield `${separator}${JSON.stringify(name)}:[`;
      let comma = "";
      for (const items of pages(snapshot, name)) {
        yield comma + items.map((item) => JSON.stringify(item)).join(",");
        comma = ",";
      }
      yield "]";
      separator = ",";
    }
    yield "}}\n";
  }

  async function diagrams(stem: string, sources: Iterable<string>) {
    const files: string[] = [];
    for (const source of sources) {
      signal.throwIfAborted();
      const file = `${stem}-${files.length + 1}.mmd`;
      await save(file, source);
      files.push(file);
    }
    return files;
  }

  async function saveMarkdown(
    name: string,
    parts: Iterable<string>,
    data = name + ".json",
    pathIndex?: PathIndex,
  ) {
    const markdown = name + ".md";
    const links = `[Signal overview](index.md) · [Graph data](${data})`;
    const pages = markdownPages(parts, signal, !!pathIndex);
    const files: string[] = [];
    const index: string[] = [];
    const anchors = pathIndex?.anchors ?? new Map<string, string>();
    const deferred: string[] = [];
    const filename = (page: number) => `${name}-page-${page}.md`;
    let current = pages.next().value;
    while (current) {
      const { text, title } = current;
      const next = pages.next().value;
      if (!files.length && !next) {
        await save(markdown, links + "\n\n" + text);
        return { markdown };
      }
      const number = files.length + 1;
      const file = filename(number);
      files.push(file);
      const label = pathIndex ? pathPageLabel(text) : title;
      index.push(`- [${number} · ${label}](${file})`);
      const nav = [
        links,
        `[All pages](${markdown})`,
        number > 1 && `[Previous](${filename(number - 1)})`,
        next && `[Next](${filename(number + 1)})`,
      ].filter(Boolean).join(" · ");
      for (const [, heading] of text.matchAll(/^#{2,3} (Static trace continuations|Trace continuations|Root query|(?:Continuation|Pending|Node|Assignment) \d+)$/gm))
        anchors.set(heading.toLowerCase().replaceAll(" ", "-"), file);
      // Some gap links point forward to a continuation thousands of pages
      // later. Spool only the pages with links until their targets are known.
      const pending = text.includes("](#");
      if (pending) deferred.push(file);
      await save(pending ? file + ".pending" : file, nav + "\n\n" + text);
      current = next;
    }
    for (const file of deferred) {
      const pending = join(directory, file + ".pending");
      const content = await readFile(pending, { encoding: "utf8", signal });
      await save(file, content.replace(
        /\]\(#((?:static-)?trace-continuations|root-query|(?:continuation|pending|node|assignment)-\d+)\)/g,
        (link, anchor) => {
          const target = anchors.get(anchor);
          return target && target !== file ? `](${target}#${anchor})` : link;
        },
      ));
      await rm(pending);
    }
    const title = pathIndex?.title ?? name;
    const shortcuts = pathIndex ? pathIndex.shortcuts(anchors) + "\n" : "";
    await save(markdown, `${links}\n\n# ${title} · ${files.length} pages\n\n${shortcuts}${index.join("\n")}\n`);
    return { markdown, markdownPages: files };
  }

  const staticPages = {
    drivers: new Map<string, string>(),
    loads: new Map<string, string>(),
  };
  function staticLinks({ upstream, downstream, arrayDeclaration }: StaticSignals) {
    const link = (name: keyof typeof staticPages, id: number) => {
      const anchor = `node-${id}`;
      const file = staticPages[name].get(anchor) ?? `${name}-paths.md`;
      const label = name === "drivers" ? "Driver" : "Load";
      const whole = name === "drivers" ? arrayDeclaration?.upstream : arrayDeclaration?.downstream;
      const scope = whole && arrayDeclaration ? ` (array declaration for word ${arrayDeclaration.element})` : "";
      return `[${label} node ${id}](${file}#${anchor})${scope}`;
    };
    return [
      upstream !== undefined && link("drivers", upstream),
      downstream !== undefined && link("loads", downstream),
    ].filter(Boolean).join(" · ");
  }

  async function exportPart(
    name: "timing" | "drivers" | "loads",
    part: SignalReport["timing"] | SignalReport["downstream"],
  ) {
    if (!part) return;
    const { graphSnapshot, continuationCursor, ...summary } = part;
    if (!graphSnapshot) return { ...summary, paths: undefined };
    const data = name + ".json";
    await save(data, graphData(graphSnapshot));
    let paths;
    if (graphSnapshot.kind === "temporal") {
      const evidence = graphs.timingEvidence(graphSnapshot.graphCursor, signal);
      paths = await saveMarkdown("paths", evidencePathReport(evidence, directory, signal, staticLinks), data, {
        title: "Upstream paths",
        shortcuts: (anchors) => pathIndexLinks(evidence, anchors),
      });
    } else {
      const { combinedStatic } = graphs.combined(graphSnapshot.graphCursor);
      if (combinedStatic && name !== "timing") {
        const title = name === "drivers" ? "Static driver paths" : "Static load paths";
        const parts = staticConnectionReport(combinedStatic, title, directory, signal);
        paths = await saveMarkdown(`${name}-paths`, parts, data, {
          title,
          anchors: staticPages[name],
          shortcuts(anchors) {
            const { root } = combinedStatic;
            const anchor = `node-${root}`;
            const page = anchors.get(anchor);
            if (!page) throw Error(`Missing static root page for signal ${root}.`);
            return `Trace root · [Node ${root}](${page}#${anchor})\n`;
          },
        });
      }
    }
    const sources = await diagrams(name, graphs.diagramPages(graphSnapshot.graphCursor));
    function* reportText(snapshot: GraphSnapshot) {
      yield* graphs.reportParts(snapshot.graphCursor);
      if (sources.length) {
        yield "\n\n## Mermaid sources\n\n";
        for (const file of sources) yield `- [${file}](${file})\n`;
      } else {
        yield "\n";
      }
    }
    const report = await saveMarkdown(name, reportText(graphSnapshot));
    return { ...summary, openGapCounts: graphSnapshot.openGapCounts, data, ...report, diagrams: sources, ...(paths && { paths }) };
  }

  function* xReport(name: string, evidence: SignalXPreview, sources: string[]) {
    yield `# ${inline(name)}\n\n`;
    yield* xExplanationParts(evidence, directory);
    if (sources.length) {
      yield "\n## X diagrams\n\n";
      yield* mermaidMarkdownParts(xDiagramPages(name, evidence));
      yield "\n\n## Mermaid sources\n\n";
      for (const file of sources) yield `- [${file}](${file})\n`;
    }
  }

  try {
    const result = await collect(directory);
    if (!result.report) throw Error("No signal report was generated.");
    const {
      report,
      deferredReports,
      upstream,
      downstream,
      timing,
      ...summary
    } = result;
    // Only the inline preview is bounded. Stream the complete X history
    // from the same trace, including driver changes beyond the preview.
    const extended = fullXReport?.();
    const name = result.signal ?? "";
    const xSources = result.xMermaid
      ? await diagrams("x", extended ? xDiagramPages(name, extended) : result.xMermaidPages ?? [result.xMermaid])
      : [];
    const files = {
      schemaVersion: 1,
      ...summary,
      ...(extended && { xReport: await saveMarkdown("x", xReport(name, extended, xSources), "timing.json") }),
      diagrams: {
        overview: await diagrams(
          "overview",
          result.mermaidPages ?? (result.mermaid ? [result.mermaid] : []),
        ),
        causes: await diagrams(
          "causes",
          result.causalMermaidPages ??
            (result.causalMermaid ? [result.causalMermaid] : []),
        ),
        writes: await diagrams(
          "writes",
          result.writeMermaidPages ??
            (result.writeMermaid ? [result.writeMermaid] : []),
        ),
        ...(xSources.length && { x: xSources }),
      },
      upstream: await exportPart("drivers", upstream),
      downstream: await exportPart("loads", downstream),
      timing: await exportPart("timing", timing),
    };
    const watches = result.vcsWatchPlan?.signals;
    if (watches?.length) await save("vcs-signals.json", JSON.stringify(watches, null, 2) + "\n");
    await save("summary.json", JSON.stringify(files, null, 2) + "\n");
    await verify();
    signal.throwIfAborted();
    await save("index.md", report + "\n");
    return {
      result,
      reportFiles: {
        directory,
        index: join(directory, "index.md"),
        summary: join(directory, "summary.json"),
        ...(watches?.length && { vcsSignals: join(directory, "vcs-signals.json") }),
        ...(timing?.graphSnapshot && { paths: join(directory, "paths.md") }),
        ...(files.upstream?.paths && { driverPaths: join(directory, files.upstream.paths.markdown) }),
        ...(files.downstream?.paths && { loadPaths: join(directory, files.downstream.paths.markdown) }),
        ...(extended && { x: join(directory, "x.md") }),
      },
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function exportResumedTrace(
  workspace: string,
  args: Record<string, unknown>,
  graphs: TraceGraphs,
  operation: AbortSignal,
  requestProject: TraceRequestProject,
) {
  if (args.output !== undefined && args.output !== "paged")
    throw Error("Use paged output when exporting a trace continuation.");
  return graphs.stageResume(String(args.continuationCursor), async (draft, verify) => {
    const { result, reportFiles } = await exportSignalReport(
      workspace,
      args.reportDirectory,
      async (directory) => {
        const part = await createTraceGraphs(draft, directory).resume(
          args, operation, requestProject, true,
        );
        if (!part.graphSnapshot) throw Error("Expected a paged trace continuation.");
        const direction = part.direction ?? "timing";
        const { queried, remaining, stopReasons } = part.continuation;
        const report = [
          `# Continued ${direction} trace for ${inline(part.signal)}`,
          part.waveform && `Waveform ${inline(part.waveform)}`,
          part.tick !== undefined && `Target tick ${inline(part.tick)}`,
          `${queried} segments queried, ${remaining} awaiting continuation.`,
          stopReasons.length && `Stopped at ${stopReasons.map(inline).join(", ")}.`,
          direction === "timing"
            ? "[Browse upstream paths](paths.md)"
            : `[Browse static paths](${direction}-paths.md)`,
          `[Detailed report](${direction}.md) · [Graph data](${direction}.json) · [Summary](summary.json)`,
        ].filter(Boolean).join("\n\n");
        return {
          signal: part.signal,
          mode: part.direction ? "static" : part.liveSessionId ? "live" : "waveform",
          waveform: part.waveform,
          sessionId: part.sessionId,
          upstream: direction === "drivers" ? part : undefined,
          downstream: direction === "loads" ? part : undefined,
          timing: direction === "timing" ? part : undefined,
          report,
        };
      },
      createTraceGraphs(draft),
      operation,
      verify,
    );
    return {
      ...(result.timing ?? result.upstream ?? result.downstream),
      reportFiles,
    };
  });
}
