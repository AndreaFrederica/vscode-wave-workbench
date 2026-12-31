// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

async function run(workspace) {
  const wave = vscode.extensions.getExtension("andreafrederica.wave-workbench");
  const vide = vscode.extensions.getExtension("pascal-lab.vide-code-extension");
  assert(wave && vide, "Both VSIX packages must be installed.");
  await vide.activate();
  await wave.activate();
  const bridge = join(wave.extensionPath, "dist", "mcp.js");
  const source = vscode.Uri.file(join(workspace, "trace_tb.sv"));
  const filelist = join(workspace, "sources.f");
  const signal = "TOP.trace_tb.dut.owner_q";

  function call(name, args) {
    return new Promise((resolve, reject) => {
      const child = execFile(
        process.env.WAVE_SMOKE_NODE,
        [bridge, workspace],
        { encoding: "utf8", timeout: 30_000 },
        (error, stdout) => {
          if (error) return reject(error);
          try {
            const { result } = JSON.parse(stdout);
            assert(
              result && !result.isError,
              result?.content?.[0]?.text ?? stdout,
            );
            resolve(JSON.parse(result.content[0].text));
          } catch (error) {
            reject(error);
          }
        },
      );
      child.stdin.on("error", reject);
      child.stdin.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }) + "\n",
      );
    });
  }

  let reference;
  const formats = {};
  for (const extension of ["vcd", "fst"]) {
    const waveform = join(workspace, "trace." + extension);
    await vscode.commands.executeCommand(
      "waveWorkbench.open",
      vscode.Uri.file(waveform),
    );
    await call("wave_design_attach", {
      waveform,
      path: join(workspace, "obj_dir", "Vtrace_tb.tree.json"),
    });
    await vscode.commands.executeCommand(
      "waveWorkbench.useVideProject",
      vscode.Uri.file(filelist),
      workspace,
    );
    const args = { waveform, signal, detail: "full", format: "mermaid" };
    const drivers = await call("wave_trace_drivers", args);
    assert.equal(drivers.simulationProject.filelist, filelist);
    assert(drivers.compilation.defines.includes("TRACE_PREFER_HART_1"));
    const assignment = drivers.assignments.find((entry) =>
      entry.targets.includes(drivers.root),
    );
    assert(assignment, "The root must have a source assignment.");
    await vscode.commands.executeCommand(
      "waveWorkbench.traceOpenSource",
      assignment.location,
    );
    const editor = vscode.window.activeTextEditor;
    assert.equal(editor.document.uri.toString(), source.toString());
    assert.equal(
      editor.selection.active.line,
      assignment.location.range.start.line,
    );

    const loads = await call("wave_trace_loads", {
      ...args,
      signal: "TOP.trace_tb.request",
    });
    assert(loads.signals.some(({ name }) => name === "grant"));
    const offline = await call("wave_trace_context", {
      ...args,
      tick: "5",
      historyStart: "0",
    });
    assert.equal(
      offline.context.observations.find(({ signal }) => signal === offline.root)
        .value,
      "1",
    );
    assert.equal(offline.context.assignmentCandidates.change.tick, "3");
    assert(offline.context.cursorWriters);
    assert.match(offline.report, /flowchart/);
    const { nodes, edges } = offline.context.temporalTrace;
    assert(edges.length > 0);
    if (reference) assert.deepEqual({ nodes, edges }, reference);
    reference = { nodes, edges };
    const compact = await call("wave_trace_context", {
      waveform,
      signal,
      tick: "5",
      historyStart: "0",
      output: "temporal",
      format: "mermaid",
    });
    assert.equal(compact.output, "temporal");
    assert.equal(compact.context.observations.length, 1);
    assert.deepEqual(
      compact.context.temporalTrace,
      offline.context.temporalTrace,
    );
    for (const edge of edges) {
      for (const id of [edge.assignment, ...(edge.alsoAssignments ?? [])]) {
        assert.deepEqual(
          compact.assignmentSources[id].location,
          offline.assignments[id].location,
        );
      }
    }
    assert.equal(compact.temporalMermaid, offline.temporalMermaid);
    const automatic = await call("wave_trace_context", {
      ...args,
      tick: "5",
      historyStart: "0",
      maxDepth: 1,
      followAllContinuations: true,
    });
    assert.equal(automatic.output, "paged");
    const continuation = automatic.continuation;
    const sections = automatic.graphSnapshot.sections;
    assert.equal(sections.frontier, continuation.remaining);
    assert.equal(sections.queryFailures, 0);
    assert(sections.nodes > 0 && sections.edges > 0);
    assert(sections.mermaid > 0 && sections.report > 0);
    const pageArgs = {
      graphCursor: automatic.graphSnapshot.graphCursor,
      section: "report",
      limit: 1,
    };
    const page = await call("wave_trace_graph_page", pageArgs);
    assert.match(page.items[0].replaceAll("\\_", "_"), /RTL trace of `?TOP\.trace_tb\.dut\.owner_q/);
    const tclPage = await call("wave_tcl", {
      waveform,
      script: `waveTool wave_trace_graph_page {${JSON.stringify(pageArgs)}}`,
    });
    assert.deepEqual(JSON.parse(tclPage.result), page);
    const edgePage = await call("wave_trace_graph_page", {
      graphCursor: pageArgs.graphCursor,
      section: "edges",
      limit: 128,
    });
    const rootEdge = edgePage.items.find(({ source, target }) =>
      source !== target && automatic.graphSnapshot.metadata.roots.includes(target),
    );
    assert(rootEdge, "The time graph must have an upstream dependency.");
    const path = await call("wave_trace_graph_path", {
      graphCursor: pageArgs.graphCursor,
      nodeIds: [rootEdge.source],
      schematic: true,
    });
    assert.equal(path.schematic.kind, "temporal");
    assert.equal(path.schematic.waveform, waveform);
    assert(path.schematic.locations.length > 0);
    const readPathNodes = (graphCursor) => call("wave_trace_graph_page", {
      graphCursor,
      section: "nodes",
    });
    const parent = await readPathNodes(path.graphSnapshot.graphCursor);
    const pathReport = await call("wave_trace_graph_page", {
      graphCursor: path.graphSnapshot.graphCursor, section: "report",
    });
    assert.match(pathReport.items.join(""), /trace_tb\.sv#L\d+/);
    const localId = parent.items.findIndex(({ sourceNode }) => sourceNode === rootEdge.source);
    assert(localId >= 0);
    const focused = await call("wave_trace_graph_path", {
      graphCursor: path.graphSnapshot.graphCursor,
      nodeIds: [localId],
      schematic: true,
    });
    assert.equal(focused.paths[0].hops, 1);
    assert.deepEqual(focused.schematic, path.schematic);
    const child = await readPathNodes(focused.graphSnapshot.graphCursor);
    assert.deepEqual(child.items, parent.items);
    const vcsWatch = { signals: ["trace_tb.clk"] };
    const overview = await call("wave_trace_signal", {
      ...args, tick: "5", historyStart: "0", show: true, vcsWatch,
      ...(extension === "fst" && { reportDirectory: workspace }),
    });
    assert.equal(overview.timing.summary.requestedTick, "5");
    assert.equal(overview.timing.summary.change.tick, "3");
    assert.equal(overview.vcsWatchPlan.signals[0], "trace_tb.clk");
    assert(overview.vcsWatchPlan.signals.some(name => name.endsWith("trace_tb.dut.owner_q")));
    assert(overview.vcsWatchPlan.upstream.added > 1);
    assert(overview.upstream.graphSnapshot.sections.assignments > 1);
    assert(overview.downstream.summary.loads.some(load => load.signal === "TOP.trace_tb.owner_q"));
    assert.match(overview.report, /Observed change at tick 3/);
    assert.match(overview.report, /The value held through tick 5/);
    assert.match(overview.report, /Attribution at tick 3/);
    assert.match(overview.report, /\[`trace_tb\.sv` L(\d+)\]\(<[^>]*trace_tb\.sv#L\1>\)/);
    assert.match(overview.causalMermaid, /^flowchart LR/);
    assert(overview.diagramPathCount > 0);
    assert.equal(overview.evidencePaths.length, overview.endpoints.length);
    assert(overview.evidencePaths.every(path =>
      path.omitted === 0 && (path.steps.at(-1)?.target ?? path.nodeId) === path.root));
    const document = vscode.window.activeTextEditor.document;
    assert.equal(document.getText().trimEnd(), overview.report.trimEnd());
    if (extension === "fst") {
      const { directory, index, summary } = overview.reportFiles;
      assert.equal(document.uri.toString(), vscode.Uri.file(index).toString());
      const saved = JSON.parse(readFileSync(summary, "utf8"));
      assert.deepEqual(saved.vcsWatchPlan, overview.vcsWatchPlan);
      assert.deepEqual(JSON.parse(readFileSync(overview.reportFiles.vcsSignals, "utf8")), saved.vcsWatchPlan.signals);
      const graph = JSON.parse(readFileSync(join(directory, saved.timing.data), "utf8"));
      assert.equal(graph.sections.endpoints.length, overview.endpointCount);
      assert.deepEqual(saved.timing.summary, overview.timing.summary);
      const paths = readFileSync(overview.reportFiles.paths, "utf8");
      assert.match(paths, /trace_tb\.sv#L\d+/);
      assert.match(paths, /Other inputs to \[Node \d+\]/);
      assert.match(paths, /\[Driver node 0\]\(drivers-paths\.md#node-0\)/);
      assert.match(paths, /\[Load node 0\]\(loads-paths\.md#node-0\)/);
      assert.equal((paths.match(/endpoint offset /g) ?? []).length, overview.endpointCount);
      assert.ok(overview.report.includes(`](${saved.timing.paths.markdown})`));
      for (const [section, file] of [[saved.upstream, "driverPaths"], [saved.downstream, "loadPaths"]]) {
        assert.equal(overview.reportFiles[file], join(directory, section.paths.markdown));
        assert.ok(overview.report.includes(`](${section.paths.markdown})`));
        const text = readFileSync(overview.reportFiles[file], "utf8");
        assert.match(text, /Written by \[Assignment \d+\]/);
        assert.match(text, /Used by \[Assignment \d+\]/);
        assert.match(text, /Writes \[Node \d+\]/);
        assert.match(text, /Reads \[Node \d+\]/);
        assert.match(text, /trace_tb\.sv#L\d+/);
      }
    }
    const graphCursor = overview.timing.graphSnapshot.graphCursor;
    const endpoints = await call("wave_trace_graph_page", {
      graphCursor, section: "endpoints", limit: 16,
    });
    assert.deepEqual(endpoints.items, overview.endpoints);
    assert(endpoints.total > 0);
    const evidenceArgs = { graphCursor, section: "evidencePaths", limit: 16, stepOffset: 0 };
    const evidence = await call("wave_trace_graph_page", evidenceArgs);
    assert.equal(evidence.total, endpoints.total);
    assert.deepEqual(evidence.items, overview.evidencePaths);
    const root = evidence.items[0].root;
    const near = async (nodeId, section, cursor = graphCursor) => {
      const query = { graphCursor: cursor, nodeId, section, limit: 128 };
      const page = await call("wave_trace_graph_page", query);
      const tcl = await call("wave_tcl", {
        waveform, script: `waveTool wave_trace_graph_page {${JSON.stringify(query)}}`,
      });
      assert.deepEqual(JSON.parse(tcl.result), page);
      assert.equal(page.nodeId, nodeId);
      if (cursor === graphCursor && nodeId === root) {
        assert.equal(page.staticSignals.upstream, overview.upstream.graphSnapshot.metadata.root);
        assert.equal(page.staticSignals.downstream, overview.downstream.graphSnapshot.metadata.root);
      }
      if (cursor === graphCursor && section === "gaps") {
        assert.equal(page.references.length, page.items.length);
        assert(page.references.every(ref => ref.record.section === "gaps"));
      }
      return page.items;
    };
    const inputs = await near(root, "inputs");
    const grant = inputs.find(step => step.sourceSignal.endsWith(".grant[1]"));
    assert.equal(grant.target, root);
    assert.equal(grant.targetValue, "1");
    assert.equal(grant.targetTick, "3");
    assert(grant.sites.some(site => site.line === 47));
    assert((await near(grant.source, "consumers")).some(step =>
      step.target === root && step.record.offset === grant.record.offset));
    const gaps = await near(root, "gaps");
    assert(gaps.every(gap => gap.target === root || gap.anchor === root));
    const upstream = overview.upstream.graphSnapshot;
    const downstream = overview.downstream.graphSnapshot;
    for (const snapshot of [overview.timing.graphSnapshot, upstream, downstream]) {
      const query = { graphCursor: snapshot.graphCursor, section: "openGaps", limit: 16 };
      const page = await call("wave_trace_graph_page", query);
      const tcl = await call("wave_tcl", {
        waveform, script: `waveTool wave_trace_graph_page {${JSON.stringify(query)}}`,
      });
      assert.deepEqual(JSON.parse(tcl.result), page);
      assert.equal(page.total, snapshot.sections.gaps - (snapshot.metadata.gapSummary?.joined ?? 0));
      assert.equal(page.total, Object.values(snapshot.openGapCounts ?? {}).reduce((sum, n) => sum + n, 0));
      assert(page.items.every(item => item.status !== "joined" && snapshot.openGapCounts[item.reason] > 0));
    }
    const staticInputs = await near(upstream.metadata.root, "inputs", upstream.graphCursor);
    const grantRead = staticInputs.find(step => step.sourceSignal?.endsWith(".grant"));
    assert(grantRead?.sites.some(site => site.line === 47));
    assert((await near(grantRead.source, "consumers", upstream.graphCursor))
      .some(step => step.record.offset === grantRead.record.offset && step.target === upstream.metadata.root));
    const staticLoads = await near(downstream.metadata.root, "consumers", downstream.graphCursor);
    assert(staticLoads.some(step => step.targetSignal?.endsWith(".owner_q")));
    assert((await near(upstream.metadata.root, "gaps", upstream.graphCursor))
      .every(gap => gap.signal === upstream.metadata.root));
    for (const [cursor, filter, nodeId, tick] of [
      [graphCursor, "GRANT[1]", grant.source, grant.sourceTick],
      [upstream.graphCursor, "GRANT", grantRead.source],
      [downstream.graphCursor, "OWNER_Q", downstream.metadata.root],
    ]) {
      const query = { graphCursor: cursor, section: "pathCandidates", signalFilter: filter, tick };
      const matches = await call("wave_trace_graph_page", query);
      const tcl = await call("wave_tcl", {
        waveform, script: `waveTool wave_trace_graph_page {${JSON.stringify(query)}}`,
      });
      assert.deepEqual(JSON.parse(tcl.result), matches);
      assert(matches.items.some(item => item.nodeId === nodeId && item.tick === tick));
    }
    const candidates = await call("wave_trace_graph_page", {
      graphCursor, section: "pathCandidates", endpointsOnly: true, limit: 16,
    });
    assert.equal(candidates.total, endpoints.total);
    assert(candidates.items.every((item, i) =>
      item.nodeId === endpoints.items[i].nodeId && item.evidenceOffset === i));
    const tclEvidence = await call("wave_tcl", {
      waveform, script: `waveTool wave_trace_graph_page {${JSON.stringify(evidenceArgs)}}`,
    });
    assert.deepEqual(JSON.parse(tclEvidence.result), evidence);
    if (endpoints.total > 16) {
      const tail = await call("wave_trace_graph_page", { ...evidenceArgs, offset: 16 });
      const boundaries = await call("wave_trace_graph_page", {
        graphCursor, section: "endpoints", offset: 16, limit: 16,
      });
      assert.deepEqual(tail.items.map(path => path.nodeId), boundaries.items.map(node => node.nodeId));
    }
    const paths = await call("wave_trace_graph_path", {
      graphCursor, nodeIds: overview.endpoints.map(node => node.nodeId), mode: "all", schematic: true,
    });
    assert(paths.paths.every(path => path.status === "found"));
    assert(paths.schematic.graph.nodes.some(node => node.signal === grant.sourceSignal));
    // End the first report on Load, then reopen all three original cursors.
    assert.deepEqual(await near(downstream.metadata.root, "consumers", downstream.graphCursor), staticLoads);
    const tclOverview = await call("wave_tcl", {
      waveform,
      script: `waveTool wave_trace_signal {${JSON.stringify({ signal, tick: "5", historyStart: "0", vcsWatch })}}`,
    });
    assert.deepEqual(JSON.parse(tclOverview.result).timing.summary, overview.timing.summary);
    assert.deepEqual(JSON.parse(tclOverview.result).vcsWatchPlan, overview.vcsWatchPlan);
    assert.deepEqual(await call("wave_trace_graph_page", evidenceArgs), evidence);
    assert.deepEqual(await near(upstream.metadata.root, "inputs", upstream.graphCursor), staticInputs);
    assert.deepEqual(await near(downstream.metadata.root, "consumers", downstream.graphCursor), staticLoads);
    const first = await call("wave_trace_signal", {
      waveform, signal, tick: "5", historyStart: "0",
      maxDepth: 1, followContinuations: 0,
    });
    const direction = extension === "fst" ? "timing" : "upstream";
    assert(first[direction].continuation.remaining > 0);
    const gapCursor = first[direction].graphSnapshot.graphCursor;
    const pending = await call("wave_trace_graph_page", { graphCursor: gapCursor, section: "openGaps" });
    const gap = pending.items.find(row => row.nodeId !== undefined);
    assert(gap);
    const selected = await call("wave_trace_graph_path", {
      graphCursor: gapCursor, gapOffset: gap.gapOffset, schematic: true,
    });
    assert.deepEqual(selected.selectedGap, gap);
    assert.equal(selected.schematic.graph.partial, true);
    assert(selected.schematic.graph.nodes.some(node => node.kind === "gap"));
    assert.match(first[direction].continuationCursor, /^\d+\.[a-f0-9-]{36}$/);
    const continued = await call("wave_trace_resume", {
      continuationCursor: first[direction].continuationCursor,
      followAllContinuations: true,
      reportDirectory: workspace,
    });
    assert(continued.continuation.queried > 0);
    assert.equal(continued.continuation.remaining, 0);
    const files = continued.reportFiles;
    const part = JSON.parse(readFileSync(files.summary, "utf8"))[direction];
    assert.deepEqual(part.continuation, continued.continuation);
    const detail = readFileSync(join(files.directory, part.markdown), "utf8");
    assert.match(detail, /trace_tb\.sv#L\d+/);
    const data = JSON.parse(readFileSync(join(files.directory, part.data), "utf8"));
    for (const [name, count] of Object.entries(continued.graphSnapshot.sections)) {
      assert.equal(data.sections[name].length, count, name);
    }
    const job = await call("wave_trace_signal", {
      waveform, signal, tick: "5", historyStart: "0", maxDepth: 1,
      background: true, reportDirectory: workspace,
    });
    let finished = job;
    while (finished.status === "running") {
      await new Promise(resolve => setTimeout(resolve, 200));
      finished = await call("wave_trace_job", { jobId: job.jobId, action: "result" });
    }
    assert.equal(finished.status, "completed", finished.error);
    assert.equal(finished.progress[direction].remaining, 0);
    assert.equal(finished.progress[direction].queryFailures, 0);
    assert.deepEqual(finished.result[direction].continuation, continued.continuation);
    const exported = JSON.parse(readFileSync(finished.reportFiles.summary, "utf8"))[direction];
    assert.deepEqual(
      JSON.parse(readFileSync(join(finished.reportFiles.directory, exported.data), "utf8")),
      data,
    );
    const saves = {
      "static.mmd": drivers.mermaid,
      "temporal.mmd": offline.temporalMermaid,
      "report.md": offline.report,
      "overview.md": overview.report,
      "overview.mmd": overview.mermaid,
      "causes.mmd": overview.causalMermaid,
    };
    for (const [name, contents] of Object.entries(saves))
      writeFileSync(join(workspace, extension + "-" + name), contents);
    formats[extension] = {
      assignments: drivers.assignments.length,
      nodes: nodes.length,
      edges: edges.length,
      endpoints: endpoints.total,
      pathNodes: paths.schematic.graph.nodes.length,
      pathEdges: paths.schematic.graph.edges.length,
    };
  }
  return {
    platform: process.platform,
    arch: process.arch,
    vscode: vscode.version,
    wave: wave.packageJSON.version,
    vide: vide.packageJSON.version,
    signal,
    formats,
  };
}

module.exports.run = async () => {
  const workspace = vscode.workspace.workspaceFolders[0].uri.fsPath;
  try {
    const result = await run(workspace);
    writeFileSync(
      join(workspace, "verified.json"),
      JSON.stringify(result, null, 2) + "\n",
    );
  } catch (error) {
    writeFileSync(join(workspace, "failure.log"), error.stack ?? String(error));
    throw error;
  }
};
