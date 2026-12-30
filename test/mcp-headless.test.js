// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("headless wave_fsm reuses the project state table when states are omitted", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-fsm-project-mcp-"));
  const waveform = path.resolve(__dirname, "../examples/demo.vcd");
  const project = path.join(directory, "state.waveproj");
  fs.writeFileSync(project, JSON.stringify({
    format: "wave-workbench-project",
    version: 1,
    waveform,
    fsmViews: [{
      signal: "tb.dut.clk",
      states: { "0": "PROJECT_LOW", "1": "PROJECT_HIGH" },
      sequence: ["PROJECT_LOW", "PROJECT_HIGH"],
      sequences: [{ name: "Named rising", states: ["PROJECT_LOW", "PROJECT_HIGH"] }],
    }],
    view: {
      chosen: [], start: 0, end: 50, cursorA: 0, cursorB: null, markers: [],
      radix: "hex", displayScale: null, displayFactor: 1, groupOrder: [],
      activeGroup: "", collapsedGroups: [], expandedBuses: [], signalFilter: "",
      virtualDefinitions: [],
    },
  }));
  const [, result, sampled] = callTraceMcp(directory, [
    ["wave_open", { path: project }],
    ["wave_fsm", { signal: "tb.dut.clk", sequenceName: "Named rising", analysisReport: true }],
    ["wave_fsm", { signal: "tb.dut.clk", clock: { signal: "tb.dut.clk", edge: "rising" },
      start: "10", end: "30", analysisReport: true }],
  ]);
  assert.equal(result.current.label, "PROJECT_LOW");
  assert.deepEqual(result.states, { "0": "PROJECT_LOW", "1": "PROJECT_HIGH" });
  assert.equal(result.matches.length, 5);
  assert.equal(result.sequenceName, "Named rising");
  assert.equal(result.analysisReport.mode, "changes");
  assert.deepEqual(result.analysisReport.states, [
    { bits: "0", label: "PROJECT_LOW", count: "6", tick: "0" },
    { bits: "1", label: "PROJECT_HIGH", count: "5", tick: "5" },
  ]);
  assert.equal(sampled.analysisReport.mode, "clock");
  assert.deepEqual(sampled.analysisReport.states, [
    { bits: "0", label: "PROJECT_LOW", count: "0" },
    { bits: "1", label: "PROJECT_HIGH", count: "2", tick: "15" },
  ]);
  assert.deepEqual(sampled.analysisReport.transitions, [
    { from: "1", to: "1", count: "1", tick: "25", rtlCandidates: [] },
  ]);
  const native = [
    "Finite State Machine (sample) Report", "Clock Signal:clk", "Clock Polarity:Rising",
    "State Signal:clk[0:0]", "State Table:", "Low=1'b0", "High=1'b1", "Others=Others", "====",
    "State Report", "(Trap State): 1", "Low: 3", "High: 4",
    "Others: 5", "====", "= Warning !!! Untested States Detected =", "====",
    "Transition Report", "(Low ->High): 3", "(Others ->Low): 2",
  ].join("\n");
  const options = { signal: "tb.dut.clk", clock: { signal: "tb.dut.clk", edge: "rising" }, start: "10", end: "30" };
  const [, imported] = callTraceMcp(directory, [
    ["wave_open", { path: project }],
    ["wave_fsm", { ...options, priorReports: [native, JSON.stringify(sampled.analysisReport)] }],
  ]);
  assert.deepEqual(imported.analysisReport.transitions, sampled.analysisReport.transitions);
  assert.deepEqual(imported.analysisReport.accumulated, {
    states: [{ bits: "0", label: "PROJECT_LOW", count: "3" }, { bits: "1", label: "PROJECT_HIGH", count: "8" }],
    transitions: [{ from: "1", to: "1", count: "2" }, { from: "0", to: "1", count: "3" }],
    runs: "3", verdiReports: "1", trapCount: "1",
    verdiOther: { count: "5", transitions: [{ from: "Others", to: "0", count: "2" }] },
  });
  const [, reloaded] = callTraceMcp(directory, [
    ["wave_open", { path: project }],
    ["wave_fsm", { ...options, priorReports: [JSON.stringify(imported.analysisReport)] }],
  ]);
  assert.equal(reloaded.analysisReport.accumulated.runs, "4");
  assert.equal(reloaded.analysisReport.accumulated.states[1].count, "10");
  assert.equal(reloaded.analysisReport.accumulated.transitions[1].count, "3");
  assert.deepEqual(reloaded.analysisReport.accumulated.verdiOther, imported.analysisReport.accumulated.verdiOther);
  assert.deepEqual(reloaded.analysisReport.beforeFirstClock, { bits: "0", tick: "10" });
  fs.rmSync(directory, { recursive: true, force: true });
});

const sparseCaseFixture = process.env.WAVE_TEST_GENERATE_WITHOUT_DEFAULT;
const hierarchicalReadFixture = process.env.WAVE_TEST_VCS_XMR;
test("a held X follows the entry transition through a generated instance in MCP and Tcl", {
  skip: !process.env.WAVE_TEST_RTL_TRACE || !process.env.WAVE_WORKBENCH_VIDE_PATH,
}, (t) => {
  const fixture = path.join(process.env.WAVE_TEST_RTL_TRACE, "hart1");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "trace-held-x-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const waveform = path.join(directory, "held.vcd");
  fs.writeFileSync(waveform, `$timescale 1ps $end
$scope module TOP $end
$scope module trace_tb $end
$var wire 2 r request [1:0] $end
$scope module dut $end
$var wire 2 s request [1:0] $end
$var wire 2 a active [1:0] $end
$scope module requesters[1].u_request $end
$var wire 1 i request $end
$var wire 1 e enabled $end
$var wire 1 o active $end
$upscope $end
$upscope $end
$upscope $end
$upscope $end
$enddefinitions $end
#0
b00 r
b00 s
b00 a
0i
1e
0o
#3
bx0 r
bx0 s
xi
xo
bx0 a
#5
0e
0o
b00 a
`);
  const query = {
    waveform, filelist: path.join(fixture, "sources.f"),
    signal: "TOP.trace_tb.dut.active[1]", tick: "4", maxDepth: 10,
  };
  const [, , report, direct, tcl, fanin, explicit] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "Vtrace_tb.tree.json") }],
    ["wave_trace_signal", { ...query, detail: "full" }],
    ["wave_trace_x_causes", query],
    ["wave_tcl", { waveform, script: `waveTool wave_trace_x_causes {${JSON.stringify(query)}}` }],
    ["wave_trace_x_fanin", { ...query, mode: "active" }],
    ["wave_trace_x_fanin", { ...query, mode: "active", historyStart: "0" }],
  ]);
  assert.equal(report.timing.summary.change.tick, "3");
  assert.ok(direct.causes.some(cause => cause.signal === "TOP.trace_tb.request" && cause.tick === "3"));
  assert.deepEqual(direct.causes, report.timing.summary.x.causes);
  assert.deepEqual(direct.gaps, report.timing.summary.x.gaps);
  assert.deepEqual(JSON.parse(tcl.result), direct);
  assert.deepEqual(fanin, explicit);
  assert.ok(fanin.signals.includes("TOP.trace_tb.dut.requesters[1].u_request.active"));
});

test("exported signal reports keep every endpoint and relative source links after the MCP server exits", {
  skip: !process.env.WAVE_TEST_RTL_TRACE || !process.env.WAVE_WORKBENCH_VIDE_PATH,
}, (t) => {
  const fixture = path.join(process.env.WAVE_TEST_RTL_TRACE, "hart1");
  const waveform = path.join(fixture, "trace.fst");
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "RTL report "));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const options = {
    waveform,
    signal: "TOP.trace_tb.dut.owner_q",
    filelist: path.join(fixture, "sources.f"),
    reportDirectory: parent,
  };
  const staticOptions = { ...options, mode: "static", includeLoads: false };
  const [, , trace, tcl] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "Vtrace_tb.tree.json") }],
    ["wave_trace_signal", { ...options, tick: "5", historyStart: "0" }],
    ["wave_tcl", { waveform, script: `waveTool wave_trace_signal {${JSON.stringify(staticOptions)}}` }],
  ]);
  const read = (file) => fs.readFileSync(file, "utf8");
  const { directory, index, summary } = trace.reportFiles;
  assert.equal(path.dirname(directory), parent);
  const overview = read(index);
  assert.match(overview, /Observed change at tick 3/);
  assert.doesNotMatch(overview + read(summary), /graphCursor|continuationCursor|wave_trace_graph_page/);
  const source = overview.match(/\]\(<([^>]*trace_tb\.sv)#L\d+>\)/);
  assert(source);
  assert.equal(fs.realpathSync(path.resolve(directory, decodeURIComponent(source[1]))),
    fs.realpathSync(path.join(fixture, "trace_tb.sv")));
  const saved = JSON.parse(read(summary));
  assert.deepEqual(saved.timing.summary, trace.timing.summary);
  for (const part of ["timing", "upstream", "downstream"]) {
    const { data, markdown, diagrams } = saved[part];
    assert(overview.includes(`](${markdown})`));
    const detail = read(path.join(directory, markdown));
    assert.match(detail, /# RTL trace/);
    const links = [...detail.matchAll(/\]\(<([^>]*trace_tb\.sv)#L(\d+)>\)/g)];
    assert(links.length > 0, `${markdown} has no navigable source locations`);
    for (const [, target] of links)
      assert.equal(fs.realpathSync(path.resolve(directory, decodeURIComponent(target))),
        fs.realpathSync(path.join(fixture, "trace_tb.sv")));
    const graph = JSON.parse(read(path.join(directory, data)));
    for (const [key, count] of Object.entries(trace[part].graphSnapshot.sections))
      assert.equal(graph.sections[key].length, count, `${part} ${key}`);
    if (part === "timing") {
      assert(trace.endpointCount > trace.endpoints.length);
      assert.equal(graph.sections.endpoints.length, trace.endpointCount);
      assert.deepEqual(graph.sections.endpoints.slice(0, trace.endpoints.length), trace.endpoints);
      assert.ok(overview.includes(`](${saved.timing.paths.markdown})`));
      const paths = read(trace.reportFiles.paths);
      assert.match(paths, /trace_tb\.sv#L\d+/);
      for (const [offset, endpoint] of graph.sections.endpoints.entries()) {
        assert.ok(paths.includes(`### Node ${endpoint.nodeId}\n`));
        assert.ok(paths.includes(`endpoint offset ${offset}`));
      }
    }
    assert(diagrams.length);
    for (const file of diagrams) assert.match(read(path.join(directory, file)), /^flowchart/);
  }
  const other = JSON.parse(tcl.result).reportFiles;
  assert.notEqual(directory, other.directory);
  assert.deepEqual(fs.readdirSync(parent).sort(), [path.basename(directory), path.basename(other.directory)].sort());
  const onlyDrivers = JSON.parse(read(other.summary));
  assert.equal(other.paths, undefined);
  assert(onlyDrivers.upstream);
  assert.equal(onlyDrivers.downstream, undefined);
  assert.equal(onlyDrivers.timing, undefined);
});

test("Tcl can retry a failed continuation export and read the accumulated graph offline", {
  skip: !process.env.WAVE_TEST_RTL_TRACE || !process.env.WAVE_WORKBENCH_VIDE_PATH,
}, (t) => {
  const fixture = path.join(process.env.WAVE_TEST_RTL_TRACE, "hart1");
  const waveform = path.join(fixture, "trace.fst");
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "RTL continuation "));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const base = {
    waveform, filelist: path.join(fixture, "sources.f"),
    signal: "TOP.trace_tb.dut.owner_q", maxDepth: 1,
    followContinuations: 0, output: "paged",
  };
  const options = {
    continuationCursor: "TRACE_CURSOR",
    reportDirectory: parent,
    followAllContinuations: true,
  };
  const missing = { ...options, reportDirectory: path.join(parent, "missing") };
  const resume = (tool, args) => ["wave_tcl", { waveform, script: [
    `set first [waveTool ${tool} {${JSON.stringify(args)}}]`,
    'if {![regexp {"continuationCursor"\\s*:\\s*"([^"]+)"} $first -> cursor]} {error "missing cursor"}',
    `set bad [string map [list TRACE_CURSOR $cursor] {${JSON.stringify(missing)}}]`,
    'if {![catch {waveTool wave_trace_resume $bad}]} {error "unexpected export"}',
    `waveTool wave_trace_resume [string map [list TRACE_CURSOR $cursor] {${JSON.stringify(options)}}]`,
  ].join("\n") }];
  const [, , upstream, timing] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "Vtrace_tb.tree.json") }],
    resume("wave_trace_drivers", base),
    resume("wave_trace_context", { ...base, tick: "5", historyStart: "0" }),
  ]);
  assert.equal(fs.readdirSync(parent).length, 2);
  for (const [key, result] of Object.entries({ upstream, timing })) {
    const { reportFiles, continuation, graphSnapshot } = JSON.parse(result.result);
    const saved = JSON.parse(fs.readFileSync(reportFiles.summary, "utf8"));
    const part = saved[key];
    assert(continuation.queried > 0);
    assert.equal(continuation.remaining, 0);
    assert.deepEqual(part.continuation, continuation);
    assert.doesNotMatch(JSON.stringify(saved), /"(?:graph|continuation)Cursor":/);
    const read = name => fs.readFileSync(path.join(reportFiles.directory, name), "utf8");
    assert.match(read(part.markdown), /trace_tb\.sv#L\d+/);
    assert(read("index.md").includes(`](${part.markdown})`));
    assert(part.diagrams.length);
    const data = JSON.parse(read(part.data));
    for (const [name, count] of Object.entries(graphSnapshot.sections))
      assert.equal(data.sections[name].length, count, name);
    if (key === "timing") assert(data.sections.endpoints.length);
  }
});

test("Tcl starts one extended trace, reads each direction and can resume a limited job", {
  skip: !process.env.WAVE_TEST_RTL_TRACE || !process.env.WAVE_WORKBENCH_VIDE_PATH,
}, (t) => {
  const fixture = path.join(process.env.WAVE_TEST_RTL_TRACE, "hart1");
  const waveform = path.join(fixture, "trace.fst");
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "extended trace "));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const args = {
    waveform, filelist: path.join(fixture, "sources.f"),
    signal: "TOP.trace_tb.dut.owner_q", maxDepth: 1, tick: "5", historyStart: "0",
  };
  const traverse = (extra) => ["wave_tcl", { waveform, script: [
    `set call [waveTool wave_trace_signal {${JSON.stringify({ ...args, background: true, ...extra })}}]`,
    'regexp {"jobId"\\s*:\\s*"([^"]+)"} $call -> job',
    'set query [string map [list JOB $job] {{"jobId":"JOB","action":"result"}}]',
    "for {set i 0} {$i < 400} {incr i} {",
    "  set r [waveTool wave_trace_job $query]",
    '  if {![string match {*"status":"running"*} $r]} break',
    "  after 20",
    "}",
    "set r",
  ].join("\n") }];
  const resume = ["wave_tcl", { waveform, script: [
    'regexp {"continuationCursor"\\s*:\\s*"([^"]+)"} $r -> cursor',
    'waveTool wave_trace_resume [string map [list CURSOR $cursor] {{"continuationCursor":"CURSOR","followAllContinuations":true}}]',
  ].join("\n") }];
  const [, , reference, saved, limited, resumed, local, drivers] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "Vtrace_tb.tree.json") }],
    ["wave_trace_signal", args],
    traverse({ reportDirectory: parent, continuationBudgetMs: 7_200_000 }),
    traverse({ maxContinuations: 1 }),
    resume,
    traverse({ maxStaticContinuations: 0 }),
    resume,
  ], 40000);
  const completed = JSON.parse(saved.result);
  assert.equal(completed.status, "completed", completed.error);
  assert.equal(completed.continuationBudgetMs, 7_200_000);
  assert.deepEqual(completed.reportFiles, completed.result.reportFiles);
  assert(fs.existsSync(completed.reportFiles.index));
  for (const direction of ["timing", "upstream", "downstream"]) {
    const { queried, remaining, queryFailures } = completed.progress[direction];
    assert.equal(queried, reference[direction].continuation.queried);
    assert.equal(remaining, 0);
    assert.equal(queryFailures, 0);
    assert.deepEqual(completed.result[direction].graphSnapshot.sections, reference[direction].graphSnapshot.sections);
  }
  const partial = JSON.parse(limited.result);
  assert.equal(partial.status, "completed");
  assert.equal(partial.maxContinuations, 1);
  assert.equal(partial.progress.timing.queried, 1);
  assert(partial.progress.timing.remaining > 0);
  assert(partial.progress.timing.stopReasons.includes("requestBudget"));
  assert.equal(JSON.parse(resumed.result).continuation.remaining, 0);
  const quick = JSON.parse(local.result);
  assert.equal(quick.maxStaticContinuations, 0);
  assert.deepEqual(quick.progress.timing, completed.progress.timing);
  assert.deepEqual(quick.result.timing.graphSnapshot.sections, reference.timing.graphSnapshot.sections);
  assert.equal(quick.progress.upstream.queried, 0);
  assert(quick.progress.upstream.remaining > 0);
  assert(quick.progress.upstream.stopReasons.includes("requestBudget"));
  assert(quick.result.upstream.continuationCursor);
  assert.deepEqual(JSON.parse(drivers.result).graphSnapshot.sections, reference.upstream.graphSnapshot.sections);
  // All the loads of this fixture's root are within the initial cone.
  assert.deepEqual(quick.progress.downstream, completed.progress.downstream);
});

test("one signal trace explains the cursor and both directions across VCD, FST and Tcl", {
  skip: !process.env.WAVE_TEST_RTL_TRACE || !process.env.WAVE_WORKBENCH_VIDE_PATH,
}, () => {
  for (const hart of ["hart0", "hart1"]) {
    const fixture = path.join(process.env.WAVE_TEST_RTL_TRACE, hart);
    const signal = "TOP.trace_tb.dut.owner_q";
    const filelist = path.join(fixture, "sources.f");
    const options = { signal, tick: "5", historyStart: "0", ...(fs.existsSync(filelist) && { filelist }) };
    for (const extension of ["vcd", "fst"]) {
      const waveform = path.join(fixture, "trace." + extension);
      const [, , report, viaTcl, last, limited, timed] = callTraceMcp(fixture, [
        ["wave_open", { path: waveform }],
        ["wave_design_attach", { waveform, path: path.join(fixture, "Vtrace_tb.tree.json") }],
        ["wave_trace_signal", { ...options, waveform, detail: "full" }],
        ["wave_tcl", { waveform, script: `waveTool wave_trace_signal {${JSON.stringify(options)}}` }],
        ["wave_trace_signal", { ...options, tick: undefined, format: "json", includeLoads: false }],
        ["wave_trace_signal", { ...options, maxDepth: 1, followContinuations: 0 }],
        ["wave_trace_signal", { ...options, maxDepth: 1, continuationBudgetMs: 1 }],
      ]);
      const { summary } = report.timing;
      assert.equal(summary.requestedTick, "5");
      assert.equal(summary.cursorValue, hart === "hart0" ? "0" : "1");
      if (hart === "hart1") {
        assert.equal(summary.change.tick, "3");
        assert(summary.drivers.some(driver => driver.evidence === "consistentWithObservations" &&
          driver.contributors.some(input => input.role === "data" && input.tick === "2")));
        assert.match(report.report, /Observed change at tick 3/);
        assert.match(report.report, /The value held through tick 5/);
        assert.match(report.report, /Attribution at tick 3/);
        assert.match(report.report, /## Paths to the selected change/);
        assert.match(report.report, /### Source locations along the paths\n[\s\S]*trace_tb\.sv#L\d+/);
        assert.match(report.causalMermaid, /^flowchart LR/);
        assert(report.endpoints.length > 0);
        assert.equal(report.evidencePaths.length, report.endpoints.length);
        assert(report.evidencePaths.some(path => path.steps.some(step =>
          step.sites?.some(site => site.uri.endsWith("trace_tb.sv") && site.line > 0))));
        for (const path of report.evidencePaths) {
          assert.equal(path.omitted, 0);
          assert.equal(path.steps.at(-1)?.target ?? path.nodeId, path.root);
        }
      } else {
        assert.equal(summary.change, undefined);
        assert.doesNotMatch(report.report, /Observed change at tick 5/);
      }
      assert.deepEqual(JSON.parse(viaTcl.result).timing.summary, summary);
      assert.equal(last.timing.tick, "8");
      assert.equal(last.downstream, undefined);
      assert.equal(last.mermaid, undefined);
      assert.equal(last.report, undefined);
      assert.match(report.mermaid, /^flowchart LR/);
      assert.match(report.report, /## Direct drivers/);
      assert.match(report.report, /## Direct loads/);
      assert.match(report.report, /\[`trace_tb\.sv` L(\d+)\]\(<trace_tb\.sv#L\1>\)/);
      assert.match(report.report, /## Trace coverage/);
      assert.equal(summary.compilation.complete, true);
      assert(report.downstream.summary.loads.some(load => load.signal === "TOP.trace_tb.owner_q"));
      assert(report.upstream.graphSnapshot.sections.assignments > 1);
      assert.equal(limited.complete, false);
      assert(limited.upstream.continuationCursor);
      assert(limited.upstream.continuation.remaining > 0);
      assert.equal(timed.complete, false);
      assert.equal(timed.timing.summary.requestedTick, "5");
      assert(timed.upstream.continuation.stopReasons.includes("timeBudget"));
      assert(timed.upstream.continuationCursor);
      assert(timed.downstream.summary.loads.some(load => load.signal === "TOP.trace_tb.owner_q"));
    }
  }
});

const timedGenerateFixture = process.env.WAVE_TEST_GENERATE_WITHOUT_ELSE;
test("Verilator VCD and FST resolve the same initial writes through the hold intervals", {
  skip: !timedGenerateFixture || !process.env.WAVE_WORKBENCH_VIDE_PATH,
}, () => {
  const workspace = path.resolve(timedGenerateFixture);
  const filelist = path.join(workspace, "sources.f");
  const design = path.join(workspace, "Vgenerate_without_else_tb.tree.json");
  const signal = "generate_without_else_tb.data";
  for (const ext of ["vcd", "fst"]) {
    const waveform = path.join(workspace, `generate_without_else.${ext}`);
    const [, , high, low] = callTraceMcp(workspace, [
      ["wave_open", { path: waveform }],
      ["wave_design_attach", { waveform, path: design }],
      ...["7", "11"].map(tick => ["wave_trace_signal", { waveform, filelist, signal, tick, detail: "full" }]),
    ]);
    for (const [report, tick, line] of [[high, "5", 17], [low, "10", 18]]) {
      const summary = report.timing.summary;
      assert.equal(summary.change.tick, tick);
      assert.equal(summary.attribution, "consistentWithObservations");
      const active = summary.drivers.filter(driver => driver.status === "active");
      assert.deepEqual(active.map(driver => driver.location.line), [line]);
      assert.deepEqual(active[0].initialSchedule, { tick, match: true });
      assert(report.report.includes(`Initial block schedule +${tick} ps`));
    }
  }
});
const wildcardKdbFixture = process.env.WAVE_TEST_WILDCARD_KDB;
test("standalone MCP traces a wildcard modport bit to its packed source", {
  skip: !wildcardKdbFixture,
}, () => {
  const kdb = path.resolve(wildcardKdbFixture);
  const workspace = path.dirname(kdb);
  const waveform = path.join(workspace, "wildcard.vcd");
  const [, , result] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ["wave_design_attach", { waveform, path: kdb }],
    ["wave_trace_context", {
      waveform,
      signal: "wildcard_tb.result[0]",
      tick: "2",
      historyStart: "0",
    }],
  ]);
  assert.equal(result.context.waveformBindings["2:4"], "wildcard_tb.link.data[4]");
  assert(result.context.temporalTrace.nodes.some(node =>
    result.context.waveformBindings[`${node.signal}:${node.bit ?? ""}`] === "wildcard_tb.link.data[4]"));
  assert.equal(result.staticCoverage.status, "resolvedWithinScope");
  assert.deepEqual(result.staticCoverage.stops, []);
  const writes = result.assignments.filter(site => site.targets.includes(2));
  assert.deepEqual(writes.map(site => site.location.range.start.line + 1), [18, 19]);
  assert.deepEqual(writes.map(site => site.value.args[0]), ["0000", "1011"]);
  assert.deepEqual(writes.map(site => site.initialOffsetFs), ["0", "2000000"]);
  assert.deepEqual(result.staticCoverage.unresolvedAssignments, []);
});
const wildcardFsdbFixture = process.env.WAVE_TEST_WILDCARD_FSDB;
test("standalone MCP traces wildcard modport bits through Verdi FSDB", {
  skip: !wildcardFsdbFixture,
}, () => {
  const workspace = path.resolve(wildcardFsdbFixture);
  const waveform = path.join(workspace, "wildcard.fsdb");
  const [opened, , , result] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform, backend: "verdi" }],
    ["wave_design_attach", { waveform, path: path.join(workspace, "simv.daidir") }],
    ["wave_search", { waveform, query: "wildcard_tb.link.data" }],
    ["wave_trace_context", {
      waveform,
      signal: "wildcard_tb.result[0]",
      tick: "2",
      historyStart: "0",
    }],
  ]);
  assert.equal(opened.backend, "native-fsdb");
  assert.equal(result.context.waveformBindings["2:4"], "wildcard_tb.link.data[4]");
  assert.equal(result.context.vcsFsdb, true);
  assert.equal(result.staticCoverage.status, "partial");
  assert.deepEqual(result.staticCoverage.unresolvedAssignments, []);
  assert(result.staticCoverage.compilationGaps.some(reason => reason.includes("External VCS PLI")));
  assert.equal(result.assignments.find(site => site.location.range.start.line === 18).initialOffsetFs, "2000000");
});
const genericArrayTraceFixture = process.env.WAVE_TEST_GENERIC_ARRAY_TRACE;
test("parameterized modport traces use each instance's physical ranges and direction", {
  skip: !process.env.WAVE_TEST_MODPORT_PARAMETER || !process.env.WAVE_WORKBENCH_VIDE_PATH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_MODPORT_PARAMETER);
  const backend = process.env.WAVE_TEST_INDEPENDENT === "1" ? "independent" : "verdi";
  const describe = trace => trace.context.temporalTrace.nodes.map(node => {
    const { instance, name } = trace.signals.find(signal => signal.id === node.signal);
    return `${instance}.${name}[${node.bit}]@${node.tick}=${node.value}`;
  });
  for (const format of ["vcd", "fsdb"]) {
    const waveform = path.join(fixture, "param." + format);
    const options = { waveform, filelist: path.join(fixture, "sources.f"), maxDepth: 10 };
    const targets = ["p[0]", "q[1]", "q_up[1]", "q_pair[1]"];
    if (format === "fsdb") targets.push("high.receiver.rx[6]", "high.sender.up[5]");
    const [, , loads, excluded, low, high, ascending, pair, ...aliases] = callTraceMcp(fixture, [
      ["wave_open", { path: waveform, backend }],
      ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
      ["wave_trace_loads", { ...options, signal: "param_tb.b[1]" }],
      ["wave_trace_drivers", { ...options, signal: "param_tb.high.data[2]" }],
      ...targets.map(signal => ["wave_trace_context", {
        ...options, signal: "param_tb." + signal, tick: "3", historyStart: "0",
      }]),
    ]);
    assert.deepEqual(loads.signals.filter(node => node.instance === "param_tb")
      .map(node => node.name).sort(), ["b", "q", "q_pair", "q_up"]);
    assert.equal(excluded.assignments.length, 0);
    assert.deepEqual(describe(low).slice(2), [
      "param_tb.low.data[1]@1=1", "param_tb.wa.payload[0]@1=1", "param_tb.a[0]@1=1",
    ]);
    const source = ["param_tb.wb.payload[1]@3=0", "param_tb.b[1]@3=0"];
    assert.deepEqual(describe(high).slice(2), ["param_tb.high.data[6]@3=0", ...source]);
    assert.deepEqual(describe(ascending).slice(2), ["param_tb.high.ascending[5]@3=0", ...source]);
    const pairPath = describe(pair);
    assert(pairPath.includes("param_tb.high.split[5]@3=0"));
    assert(pairPath.includes(source[1]));
    assert(!pairPath.some(node => node.startsWith("param_tb.high.split[6]")));
    if (format === "fsdb") {
      assert.deepEqual(describe(aliases[0]), describe(high).slice(2));
      assert.deepEqual(describe(aliases[1]), describe(ascending).slice(2));
    }
  }
});

test("standalone MCP traces a generic interface array element", {
  skip: !genericArrayTraceFixture,
}, () => {
  const workspace = path.resolve(genericArrayTraceFixture);
  const waveform = path.join(workspace, "generic.vcd");
  const [, , result] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ["wave_design_attach", { waveform, path: path.join(workspace, "simv.daidir") }],
    ["wave_trace_context", {
      waveform,
      signal: "generic_tb.p",
      tick: "1",
      historyStart: "0",
    }],
  ]);
  assert.equal(result.context.waveformBindings["2:"], "generic_tb.x[4].data");
  assert.equal(result.context.temporalTrace.nodes.some(node =>
    result.context.waveformBindings[`${node.signal}:${node.bit ?? ""}`] === "generic_tb.x[4].data"), true);
  assert.deepEqual(result.context.compilationGaps ?? [], []);
});
for (const [suffix, intermediateXmrFixture] of [
  ["", process.env.WAVE_TEST_VCS_XMR_INTERMEDIATE],
  [" via an included macro", process.env.WAVE_TEST_VCS_XMR_INTERMEDIATE_MACRO],
  [" via nested token-pasting macros", process.env.WAVE_TEST_VCS_XMR_NESTED_MACRO],
  [" via a short sibling reference", process.env.WAVE_TEST_VCS_XMR_SHORT],
]) test("standalone MCP expands a cross-file Load from an intermediate signal" + suffix, {
  skip: !intermediateXmrFixture,
}, () => {
  const fixture = path.resolve(intermediateXmrFixture);
  const waveform = path.join(fixture, "trace.vcd");
  const options = { waveform, filelist: path.join(fixture, "sources.f"), maxDepth: 4 };
  const [, , loads, other, context, continued] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
    ["wave_trace_loads", { ...options, signal: "mid_tb.u_leaf.stimulus" }],
    ["wave_trace_loads", { ...options, signal: "mid_tb.u_other.stimulus" }],
    ["wave_trace_context", {
      ...options, signal: "mid_tb.u_observer.observed", tick: "2", historyStart: "0",
    }],
    ["wave_trace_context", {
      ...options, signal: "mid_tb.u_observer.observed", tick: "2", historyStart: "0",
      output: "paged", continueFrom: { signal: "mid_tb.u_leaf.middle", tick: "2", historyStart: "0" },
    }],
  ]);
  const name = (trace, id) => {
    const signal = trace.signals.find(signal => signal.id === id);
    return signal.instance + "." + signal.name;
  };
  assert(loads.assignments.some(assignment =>
    assignment.targets.some(id => name(loads, id) === "mid_tb.u_observer.observed") &&
    assignment.inputs.some(({signal}) => name(loads, signal) === "mid_tb.u_leaf.middle")));
  assert(!other.signals.some(({instance}) => instance === "mid_tb.u_observer"));
  const {nodes, edges} = context.context.temporalTrace;
  assert(edges.some(({source, target}) =>
    name(context, nodes[source].signal) === "mid_tb.u_leaf.middle" &&
    nodes[source].tick === "2" && nodes[source].value === "1" &&
    nodes[target].signal === context.root));
  assert.equal(continued.graphSnapshot.metadata.gapSummary.byReason.selectedContinuation.joined, 1);
});

const macroMapFixture = process.env.WAVE_TEST_VERILATOR_MACRO_MAP;
test("standalone MCP maps both Verilator assignment macro sites in each instance", {
  skip: !macroMapFixture,
}, () => {
  const fixture = path.resolve(macroMapFixture);
  const waveform = path.join(fixture, "macro.vcd");
  const source = path.join(fixture, "macro_map_tb.sv");
  const instances = ["macro_map_tb.left", "macro_map_tb.right"];
  const [, , ...maps] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "obj_dir/Vmacro_map_tb.tree.json") }],
    ...instances.map(instance => ["wave_execution_map", { waveform, instance, signal: "q" }]),
  ]);
  for (const [index, map] of maps.entries()) {
    assert.equal(map.instance, instances[index]);
    assert.deepEqual(map.statements.map(statement => [
      statement.source.file, statement.source.line, statement.source.column,
      statement.process.line, statement.diagnostic, statement.macro.name,
      statement.macro.definition.line, statement.macro.definition.column,
    ]), [
      [source, 5, 5, 4, undefined, "WRITE_Q", 2, 1],
      [source, 6, 14, 4, undefined, "WRITE_Q", 2, 1],
    ]);
  }
  const statements = maps.flatMap(map => map.statements);
  assert.equal(new Set(statements.map(({statementId}) => statementId)).size, 4);
  assert(statements.every(({statementId}) => /^[a-f0-9]{64}$/.test(statementId)));
});

test("Verilator replay pairs macro evaluations and commits with the correct instance and call site", {
  skip: !process.env.WAVE_TEST_VERILATOR_MACRO_REPLAY,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VERILATOR_MACRO_REPLAY);
  const waveform = path.join(fixture, "macro.vcd");
  const options = { waveform, executionLog: path.join(fixture, "replay.jsonl"), tick: "3", historyStart: "0" };
  const instances = ["macro_map_tb.left", "macro_map_tb.right"];
  const [, , ...results] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "obj_dir/Vmacro_map_tb.tree.json") }],
    ...instances.flatMap(instance => [
      ["wave_execution_map", { waveform, instance, signal: "q" }],
      ["wave_execution_trace", { ...options, instance, signal: "q" }],
      ["wave_trace_signal", { ...options, signal: instance + ".q", buildManifest: path.join(fixture, "build.json") }],
    ]),
  ]);
  for (const [index, instance] of instances.entries()) {
    const [map, replay, report] = results.slice(index * 3);
    assert.equal(replay.coverage.status, "complete");
    assert.equal(replay.waveformMatch, "verified");
    const commits = replay.events.filter(event => event.kind === "assignment-committed");
    const sites = [map.statements[0], ...map.statements];
    assert.equal(commits.length, 3);
    assert.deepEqual(commits.map(event => event.value), index === 0 ? ["1", "1", "0"] : ["0", "0", "1"]);
    for (const [step, commit] of commits.entries()) {
      const evaluation = replay.events.find(event => event.ordinal === commit.evaluationOrdinal);
      assert.equal(evaluation.kind, "assignment-evaluated");
      for (const event of [evaluation, commit]) {
        assert.equal(event.instance, instance);
        assert.equal(event.statementId, sites[step].statementId);
        assert.equal(event.processId, sites[step].processId);
        assert.equal(event.source.identity, "matched");
        assert.equal(event.source.line, sites[step].source.line);
        assert.equal(event.source.macro.definition.line, 2);
      }
    }
    const summary = report.timing.summary;
    assert.equal(summary.attribution, "recordedCommit");
    assert.equal(summary.drivers[0].location.line, 6);
    assert.deepEqual(summary.drivers[0].commitOrdinals, [commits.at(-1).ordinal]);
  }
});

const callMapFixture = process.env.WAVE_TEST_VERILATOR_CALL_MAP;
test("standalone MCP maps nested synchronous task and function calls at their lexical sites", {
  skip: !callMapFixture,
}, () => {
  const fixture = path.resolve(callMapFixture);
  const waveform = path.join(fixture, "trace.vcd");
  const options = { waveform, instance: "TOP", signal: "value" };
  const [, , map, plain] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "tree/Vcalls_tb.tree.json") }],
    ["wave_execution_map", { ...options, captureCalls: true }],
    ["wave_execution_map", options],
  ]);
  assert.deepEqual(map.statements, plain.statements);
  assert.equal(plain.callSites, undefined);
  assert.deepEqual(map.callSites
    .map(({ caller, callee, line, column, assignment }) => ({ caller, callee, line, column, assignment }))
    .sort((a, b) => a.line - b.line), [
    { caller: "outer", callee: "leaf", line: 8, column: 14, assignment: true },
    { caller: "posedge clk", callee: "outer", line: 17, column: 7, assignment: false },
    { caller: "posedge clk", callee: "outer", line: 19, column: 7, assignment: false },
  ]);
});

const driverLoadFixture = process.env.WAVE_TEST_VCS_DRIVER_LOAD;
test("standalone MCP traces VCS case data, NBA overrides, holds and async reset", {
  skip: !driverLoadFixture,
}, () => {
  const fixture = path.resolve(driverLoadFixture);
  const waveform = path.join(fixture, "trace.vcd");
  const options = { waveform, filelist: path.join(fixture, "sources.f") };
  const scope = "driver_load_tb.dut.";
  const expected = [
    ["1", "1", "0000", 18],
    ["3", "3", "0101", 24],
    ["5", "3", "0101", 24],
    ["7", "7", "0010", 21],
    ["9", "9", "0011", 21],
    ["10", "10", "0000", 18],
  ];
  const loads = {
    "a[1]": [["continuous", "data"], ["blocking", "data"]],
    b: [["blocking", "data"]],
    c: [["blocking", "data"]],
    d: [["nonblocking", "data"]],
    e: [["nonblocking", "data"]],
    rst_n: [["nonblocking", "control"], ["nonblocking", "trigger", "falling"]],
    clk: [["nonblocking", "trigger", "rising"]],
    en: [["nonblocking", "control"], ["blocking", "control"]],
    replace: [["nonblocking", "control"]],
    mode: [["nonblocking", "control"]],
    sel: [["blocking", "control"]],
    acc: [["blocking", "data"]],
  };
  const [, , ...traces] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
    ...expected.map(([tick]) => ["wave_trace_context", {
      ...options, signal: scope + "q", tick, historyStart: "0",
    }]),
    ...Object.keys(loads).map(signal => ["wave_trace_loads", {
      ...options, signal: scope + signal,
    }]),
  ]);
  for (const [index, [, tick, value, line]] of expected.entries()) {
    const { context: { temporalTrace, assignmentCandidates } } = traces[index];
    assert.deepEqual([temporalTrace.nodes[0].tick, temporalTrace.nodes[0].value], [tick, value]);
    const candidate = assignmentCandidates.candidates
      .find(({ location }) => location.range.start.line + 1 === line);
    assert.equal(candidate.status, value === "0000" ? "possible" : "consistentWithObservations");
  }
  for (const [index, [signal, relations]] of Object.entries(loads).entries()) {
    const { assignments, root } = traces[expected.length + index];
    for (const [kind, inputKind, edge] of relations) {
      assert(assignments.some(assignment =>
        assignment.kind === kind && assignment.inputs.some(input =>
          input.signal === root && input.kind === inputKind && (input.edge ?? undefined) === edge
        )), signal + " " + [kind, inputKind, edge].join(" "));
    }
  }
});

const virtualInterfaceFixture = process.env.WAVE_TEST_VCS_VIRTUAL_INTERFACE;
test("standalone MCP preserves the VCS virtual-interface access gaps and observed values", {
  skip: !virtualInterfaceFixture,
}, () => {
  const fixture = path.resolve(virtualInterfaceFixture);
  const waveform = path.join(fixture, "trace.vcd");
  const options = { waveform, filelist: path.join(fixture, "sources.f") };
  const cases = [
    ["result", "2", "0011"],
    ["result", "5", "1001"],
    ["left.data", "1", "0011"],
    ["right.data", "4", "1001"],
  ];
  const [, , loads, ...reads] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
    ["wave_trace_loads", { ...options, signal: "virtual_if_tb.stimulus" }],
    ...cases.map(([signal, tick]) => ["wave_trace_context", {
      ...options, signal: "virtual_if_tb." + signal, tick, historyStart: "0",
    }]),
  ]);
  const accessLines = trace => trace.frontier
    .filter(({ reason }) => reason === "unresolvedVirtualInterfaceBinding")
    .map(({ location }) => location.range.start.line + 1);
  assert.deepEqual(accessLines(loads), [20, 25]);
  // A virtual handle selects a destination at runtime. An unresolved
  // assignment must not become a write to the handle or to both interfaces.
  assert.deepEqual(loads.assignments.map(({ location }) => location.range.start.line + 1), [20, 25]);
  assert(loads.assignments.every(({ targets, inputs, hasUnresolvedOperands }) =>
    !targets.length && hasUnresolvedOperands && inputs.some(input => input.signal === loads.root)));
  assert(loads.frontier.some(({ reason }) => reason === "unresolvedVirtualInterfaceBinding"));
  for (const [index, trace] of reads.entries()) {
    const [, tick, value] = cases[index];
    assert.deepEqual(accessLines(trace), index < 2 ? [21, 26] : []);
    const root = trace.context.temporalTrace.nodes[0];
    assert.deepEqual([root.tick, root.value], [tick, value]);
  }
});

const virtualInterfaceExecution = process.env.WAVE_TEST_VCS_VIRTUAL_INTERFACE_EXECUTION;
test("standalone MCP replays the physical interface accesses on both sides of rebinding", {
  skip: !virtualInterfaceExecution,
}, () => {
  const fixture = path.resolve(virtualInterfaceExecution);
  const waveform = path.join(fixture, "trace.vcd");
  const executionLog = path.join(fixture, "execution-v2.jsonl");
  const top = "virtual_if_tb";
  const [, ...readings] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ...[[top + ".left", "data"], [top + ".right", "data"], [top, "result"]]
      .map(([instance, signal]) => ["wave_execution_trace", {
        waveform, executionLog, instance, signal, historyStart: "0", tick: "5",
      }]),
  ]);
  const accesses = ({ events }) => events.flatMap(({ tick, statementSite, interfaceAccesses }) =>
    (interfaceAccesses ?? []).map(({ direction, instance, signal }) =>
      [tick, statementSite.line, direction, instance, signal]));
  const bindings = ({ events }) => events.flatMap(({ tick, statementSite, interfaceBindings }) =>
    (interfaceBindings ?? []).map(({ handle, instance }) =>
      [tick, statementSite.line, handle, instance]));
  const left = [
    ["1", 20, "write", top + ".left", "data"],
    ["2", 21, "read", top + ".left", "data"],
  ];
  const right = [
    ["4", 25, "write", top + ".right", "data"],
    ["5", 26, "read", top + ".right", "data"],
  ];
  assert.deepEqual(readings.map(accesses), [left, right, [left[1], right[1]]]);
  assert.deepEqual(readings.map(bindings), [
    [["0", 18, "write_port", top + ".left"], ["0", 19, "read_port", top + ".left"]],
    [["3", 22, "write_port", top + ".right"], ["3", 23, "read_port", top + ".right"]],
    [["0", 18, "write_port", top + ".left"], ["0", 19, "read_port", top + ".left"],
      ["3", 22, "write_port", top + ".right"], ["3", 23, "read_port", top + ".right"]],
  ]);
  assert.deepEqual(readings.map(({ events }) => events
    .filter(({ kind }) => kind === "signal-value-changed")
    .map(({ value }) => value)), [["0011"], ["1001"], ["0011", "1001"]]);
});

const virtualInterfaceExpr = process.env.WAVE_TEST_VCS_VIRTUAL_INTERFACE_EXPR;
test("standalone MCP replays selected virtual-interface branches, slices and composite writes", {
  skip: !virtualInterfaceExpr,
}, () => {
  const fixture = path.resolve(virtualInterfaceExpr);
  const waveform = path.join(fixture, "trace.vcd");
  const executionLog = path.join(fixture, "execution-v2.jsonl");
  const top = "virtual_if_expr_tb";
  const [, result, rightData, leftMask] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ...[[top, "result"], [top + ".right", "data"], [top + ".left", "mask"]]
      .map(([instance, signal]) => ["wave_execution_trace", {
        waveform, executionLog, instance, signal, historyStart: "0", tick: "13",
      }]),
  ]);
  const members = ({ events }) => events.filter(event => event.interfaceAccesses)
    .map(({ tick, interfaceAccesses }) => [tick, ...interfaceAccesses.map(({ direction, instance, signal }) =>
      `${direction} ${instance.slice(top.length + 1)}.${signal}`)]);
  assert.deepEqual(members(result), [
    ["3", "read left.data", "read right.data", "read left.mask"],
    ["4", "read left.data", "read right.data"],
    ["5", "read left.data"],
    ["9", "read right.data"],
    ["10", "read right.mask"],
    ["13", "read right.data"],
  ]);
  assert.deepEqual(result.events.filter(event => event.interfaceAccessesIncomplete)
    .map(event => event.tick), ["12"]);
  const composite = ["7", "read left.data", "read left.mask", "write right.mask", "write right.data"];
  assert.deepEqual(members(rightData).filter(([tick]) => tick === "6" || tick === "7"), [
    ["6", "read left.data", "write right.data"], composite,
  ]);
  assert.deepEqual(members(leftMask), [["1", "write left.mask"], members(result)[0], composite]);
});

test("a signal report keeps runtime interface evidence separate from physical commits", {
  skip: !virtualInterfaceExpr || !process.env.WAVE_WORKBENCH_VIDE_PATH,
}, () => {
  const fixture = path.resolve(virtualInterfaceExpr);
  const waveform = path.join(fixture, "trace.vcd");
  const executionLog = path.join(fixture, "execution-v2.jsonl");
  const [, , read, write, missing] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
    ...[["result", "3"], ["right.data", "7"], ["result", "12"]].map(([signal, tick]) =>
      ["wave_trace_signal", {
        waveform, executionLog, signal: "virtual_if_expr_tb." + signal, tick,
        historyStart: "0", detail: "full", followContinuations: 0,
      }]),
  ]);
  for (const report of [read, write, missing]) {
    assert.equal(report.complete, false);
    assert.equal(report.timing.summary.attribution, "observedAccess");
    const { runtime } = report.timing.summary;
    assert.equal(runtime.origin, "recording");
    assert.equal(runtime.waveformMatch, "verified");
    assert.equal(runtime.entries[0].beforeCallback, true);
    assert.match(report.report, /Recorded accesses at tick/);
  }
  const members = report => report.timing.summary.runtime.entries[0].interfaceAccesses
    .map(access => `${access.direction} ${access.instance}.${access.signal}`);
  assert.deepEqual(members(read), [
    "read virtual_if_expr_tb.left.data", "read virtual_if_expr_tb.right.data", "read virtual_if_expr_tb.left.mask",
  ]);
  assert.deepEqual(members(write).slice(2), [
    "write virtual_if_expr_tb.right.mask", "write virtual_if_expr_tb.right.data",
  ]);
  assert.equal(missing.timing.summary.runtime.entries[0].interfaceAccessesIncomplete, true);
  assert.match(missing.report, /Interface access capture incomplete/);
});

const virtualInterfaceSameTick = process.env.WAVE_TEST_VCS_VIRTUAL_INTERFACE_SAME_TICK;
test("standalone MCP preserves every same-tick virtual-interface rebinding", {
  skip: !virtualInterfaceSameTick,
}, () => {
  const fixture = path.resolve(virtualInterfaceSameTick);
  const waveform = path.join(fixture, "trace.vcd");
  const executionLog = path.join(fixture, "execution-v2.jsonl");
  const top = "virtual_if_same_tick_tb";
  const [, ...readings] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ...[[top + ".left", "data"], [top + ".right", "data"], [top, "result"]]
      .map(([instance, signal]) => ["wave_execution_trace", {
        waveform, executionLog, instance, signal, historyStart: "0", tick: "1",
      }]),
  ]);
  const bindings = ({ events }) => events.flatMap(({ tick, ordinal, interfaceBindings }) =>
    (interfaceBindings ?? []).map(({ handle, instance }) =>
      [tick, ordinal, handle, instance]));
  const left = [
    ["0", 0, "write_port", top + ".left"],
    ["0", 2, "write_port", top + ".left"],
    ["0", 4, "read_port", top + ".left"],
  ];
  const right = [
    ["0", 1, "write_port", top + ".right"],
    ["0", 3, "read_port", top + ".right"],
  ];
  assert.deepEqual(readings.map(bindings), [left, right, [
    ...left,
    ...right,
  ].sort((a, b) => a[1] - b[1])]);
});

const dynamicOutputFixture = process.env.WAVE_TEST_VERILATOR_DYNAMIC_OUTPUT;
test("standalone MCP tracks the index and data of a Verilator output part-select", {
  skip: !dynamicOutputFixture,
}, () => {
  const fixture = path.resolve(dynamicOutputFixture);
  const waveform = path.join(fixture, "dynamic.vcd");
  const filelist = path.join(fixture, "sources.f");
  const options = { waveform, filelist, tick: "2", historyStart: "0" };
  const [, , changed, held, loads] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "obj_dir/Vdynamic_output_tb.tree.json") }],
    ["wave_trace_context", { ...options, signal: "dynamic_output_tb.bus[3]" }],
    ["wave_trace_context", { ...options, signal: "dynamic_output_tb.bus[0]" }],
    ["wave_trace_loads", { waveform, filelist, signal: "dynamic_output_tb.idx" }],
  ]);
  const driver = changed.assignments.find(a => a.kind === "port" && a.targets.includes(changed.root));
  assert.deepEqual(driver.targetIndexedPart, { width: 2, ascendingIndices: true });
  const index = changed.signals.find(({ id }) => id === driver.targetIndex.args);
  assert.equal(index.name, "idx");
  const { nodes, edges } = changed.context.temporalTrace;
  assert.deepEqual([nodes[0].tick, nodes[0].bit, nodes[0].value], ["2", 3, "1"]);
  assert(edges.some(({ source, target }) => target === 0 && nodes[source].signal === index.id));
  assert(edges.some(({ source, target }) => target === 0 &&
    changed.signals.some(({ id, instance, name }) => id === nodes[source].signal &&
      instance === "dynamic_output_tb.dut" && name === "result")));
  assert.deepEqual([held.context.temporalTrace.nodes[0].tick, held.context.temporalTrace.nodes[0].value], ["0", "1"]);
  assert(loads.assignments.some(({ targets, targetIndex }) => targetIndex?.args === loads.root &&
    loads.signals.some(({ id, name }) => targets.includes(id) && name === "bus")));
});

const outputMatrix = process.env.WAVE_TEST_VERILATOR_OUTPUT_MATRIX;
test("standalone MCP maps physical Verilator output offsets to declared packed indices", {
  skip: !outputMatrix,
}, () => {
  const fixture = path.resolve(outputMatrix);
  const waveform = path.join(fixture, "ports.vcd");
  const options = { waveform, filelist: path.join(fixture, "sources.f") };
  const cases = [
    ["plain", 3, "a", true],
    ["expr", 4, "b", true],
    ["minus", 3, "c", true],
    ["asc", 2, "d", false],
    ["offset", 7, "e", true],
  ];
  const [, , loads, ...traces] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "obj_dir/Vports.tree.json") }],
    ["wave_trace_loads", { ...options, signal: "ports.idx" }],
    ...cases.map(([signal, bit]) => ["wave_trace_context", {
      ...options, signal: `ports.${signal}[${bit}]`, tick: "2", historyStart: "0",
    }]),
  ]);
  const loaded = loads.assignments.flatMap(({ targetIndex, targets }) =>
    targetIndex ? targets.map(id => loads.signals.find(signal => signal.id === id)?.name) : []);
  assert.deepEqual(loaded.sort(), cases.map(([signal]) => signal).sort());
  for (const [index, [signal, bit, scope, ascendingIndices]] of cases.entries()) {
    const trace = traces[index];
    const driver = trace.assignments.find(a => a.kind === "port" && a.targets.includes(trace.root));
    assert.deepEqual(driver.targetIndexedPart, { width: 2, ascendingIndices });
    const names = new Map(trace.signals.map(({ id, name, instance }) => [id, `${instance}.${name}`]));
    const { nodes, edges } = trace.context.temporalTrace;
    assert.deepEqual([names.get(nodes[0].signal), nodes[0].bit, nodes[0].tick, nodes[0].value],
      [`ports.${signal}`, bit, "2", "1"]);
    const inputs = edges.filter(({ target }) => target === 0).map(({ source }) => names.get(nodes[source].signal));
    assert(inputs.includes(`ports.${scope}.result`));
    assert(inputs.includes("ports.idx"));
  }
});

const concurrentTaskFixture = process.env.WAVE_TEST_VCS_CONCURRENT_TASK;
test("standalone MCP matches concurrent VCS task calls to reverse-order writes", {
  skip: !concurrentTaskFixture,
}, () => {
  const fixture = path.resolve(concurrentTaskFixture);
  const waveform = path.join(fixture, "task.vcd");
  const [, , trace] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
    ["wave_trace_context", {
      waveform, filelist: path.join(fixture, "sources.f"),
      executionLog: path.join(fixture, "sealed.jsonl"),
      signal: "concurrent_task_tb.result", tick: "3", historyStart: "0", maxDepth: 8,
    }],
  ]);
  const transfers = trace.context.temporalTrace.nodes
    .filter(({ recordedTaskTransfer }) => recordedTaskTransfer)
    .sort((left, right) => left.orderAtTick - right.orderAtTick)
    .map(({ value, recordedTaskTransfer: { index, input, write, reads } }) =>
      [index, value, input.tick, input.ordinal, write.tick, write.ordinal, reads[0].operation]);
  assert.deepEqual(transfers, [
    [2, "00001011", "1", 11, "3", 17, "$fgetc at byte 1"],
    [1, "00001010", "1", 7, "3", 23, "$fgetc at byte 0"],
  ]);
});

const equalDriversFixture = process.env.WAVE_TEST_VCS_EQUAL_DRIVERS;
test("standalone MCP preserves both equal VCS drivers and same-tick changes", {
  skip: !equalDriversFixture,
}, () => {
  const fixture = path.resolve(equalDriversFixture);
  const waveform = path.join(fixture, "equal_drivers.vcd");
  const [, , trace] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
    ["wave_trace_context", {
      waveform,
      filelist: path.join(fixture, "sources.f"),
      signal: "equal_drivers_tb.q",
      tick: "2",
      historyStart: "0",
    }],
  ]);
  const { candidates, changesAtTick } = trace.context.assignmentCandidates;
  assert.deepEqual(candidates.map(({ status }) => status), ["possible", "possible"]);
  assert.deepEqual(candidates.map(({ location }) => location.range.start.line).sort(), [5, 6]);
  assert.deepEqual(changesAtTick.map(({ value, orderAtTick }) => [value, orderAtTick]), [
    ["x", 1],
    ["1", 2],
  ]);
});

const upwardReferenceFixture = process.env.WAVE_TEST_VCS_XMR_UPWARD;
const parameterReferenceFixture = process.env.WAVE_TEST_VCS_XMR_PARAMETER;
test("standalone MCP binds an XMR generate index using the actual VCS parameter", {
  skip: !parameterReferenceFixture,
}, () => {
  const fixture = path.resolve(parameterReferenceFixture);
  const waveform = path.join(fixture, "parameter.vcd");
  const options = { waveform, filelist: path.join(fixture, "sources.f") };
  const cases = [["u_left", 0, "2"], ["u_right", 1, "4"]];
  const [, , ...traces] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
    ...cases.map(([instance, , tick]) => ["wave_trace_context", {
      ...options, signal: `xmr_parameter_tb.${instance}.result`, tick, historyStart: "0",
    }]),
    ...cases.flatMap(([instance, lane]) => [lane, 1 - lane].map(index => ["wave_trace_loads", {
      ...options, signal: `xmr_parameter_tb.${instance}.lane[${index}].u_indexed.local_value`,
    }])),
    ...cases.map(([instance, lane]) => ["wave_trace_context", {
      ...options, signal: `xmr_parameter_tb.${instance}.result_expr`,
      tick: lane ? "2" : "4", historyStart: "0",
    }]),
  ]);
  for (const [index, [instance, lane, tick]] of cases.entries()) {
    const scope = `xmr_parameter_tb.${instance}`;
    const trace = traces[index];
    assert.deepEqual(trace.signals.filter(({ name }) => name === "local_value")
      .map(({ instance }) => instance), [`${scope}.lane[${lane}].u_indexed`]);
    const { nodes, edges } = trace.context.temporalTrace;
    assert(edges.some(({ source, target }) =>
      nodes[target].signal === trace.root &&
      nodes[source].tick === tick &&
      trace.signals.some(({ id, name }) => id === nodes[source].signal && name === "local_value")));
    const [loads, unused] = traces.slice(cases.length + 2 * index, cases.length + 2 * index + 2);
    assert(loads.signals.some(({ instance, name }) => instance === scope && name === "result"));
    assert(!unused.signals.some(({ instance, name }) => instance === scope && name === "result"));
    assert(!loads.signals.some(({ instance, name }) => instance === scope && name === "result_expr"));
    assert(unused.signals.some(({ instance, name }) => instance === scope && name === "result_expr"));
    const expression = traces[cases.length * 3 + index];
    assert.deepEqual(expression.signals.filter(({ name }) => name === "local_value")
      .map(({ instance }) => instance), [`${scope}.lane[${1 - lane}].u_indexed`]);
    const continued = expression.context.temporalTrace;
    assert(continued.edges.some(({ source, target }) =>
      continued.nodes[target].signal === expression.root &&
      continued.nodes[source].tick === (lane ? "2" : "4") &&
      expression.signals.some(({ id, name }) => id === continued.nodes[source].signal &&
        name === "local_value")));
  }
});

test("standalone MCP binds VCS upward references to each nearest ancestor", {
  skip: !upwardReferenceFixture,
}, () => {
  const fixture = path.resolve(upwardReferenceFixture);
  const waveform = path.join(fixture, "upward.vcd");
  const options = { waveform, filelist: path.join(fixture, "sources.f") };
  const cases = [["u_left", "2"], ["u_right", "4"]];
  const [, , ...traces] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
    ...cases.map(([parent, tick]) => ["wave_trace_context", {
      ...options, signal: `xmr_up_tb.${parent}.u_leaf.result`, tick, historyStart: "0",
    }]),
    ...cases.map(([parent]) => ["wave_trace_loads", {
      ...options, signal: `xmr_up_tb.${parent}.u_leaf.write_value`,
    }]),
    ...cases.map(([parent]) => ["wave_trace_loads", {
      ...options, signal: `xmr_up_tb.${parent}.shared_value`,
    }]),
    ...cases.map(([parent]) => ["wave_trace_drivers", {
      ...options, signal: `xmr_up_tb.${parent}.external_value`,
    }]),
  ]);
  for (const [index, [parent, tick]] of cases.entries()) {
    const trace = traces[index];
    const instance = `xmr_up_tb.${parent}`;
    const [source] = trace.signals.filter(({ name }) => name === "shared_value");
    assert.equal(source.instance, instance);
    const drivers = trace.assignments.filter(({ targets }) => targets.includes(trace.root));
    assert.equal(drivers.length, 1);
    assert.deepEqual(drivers[0].inputs.map(({ signal }) => signal), [source.id]);
    assert(!trace.staticCoverage.stops.some(({ reason }) =>
      reason === "unresolvedHierarchicalRead"));
    const { nodes, edges } = trace.context.temporalTrace;
    assert(edges.some(({ source: from, target }) =>
      nodes[from].signal === source.id &&
      nodes[from].tick === tick &&
      nodes[target].signal === trace.root));
    const loads = traces[cases.length + index];
    const [write] = loads.signals.filter(({ name }) => name === "external_value");
    assert.equal(write.instance, instance);
    assert(loads.assignments.some(({ targets, inputs }) =>
      targets.includes(write.id) && inputs.some(({ signal }) => signal === loads.root)));
    const consumers = traces[2 * cases.length + index];
    const reads = consumers.signals.filter(({ name, instance: scope }) =>
      name === "result" && scope.endsWith(".u_leaf"));
    assert.deepEqual(reads.map(({ instance: scope }) => scope), [instance + ".u_leaf"]);
    assert(consumers.assignments.some(({ targets, inputs }) =>
      targets.includes(reads[0].id) && inputs.some(({ signal }) => signal === consumers.root)));
    const writers = traces[3 * cases.length + index];
    const sources = writers.signals.filter(({ name }) => name === "write_value");
    assert.deepEqual(sources.map(({ instance: scope }) => scope), [instance + ".u_leaf"]);
    assert(writers.assignments.some(({ targets, inputs }) =>
      targets.includes(writers.root) && inputs.some(({ signal }) => signal === sources[0].id)));
  }
});

for (const [layout, fixturePath] of [
  ["split source files", hierarchicalReadFixture],
  ["one source file", process.env.WAVE_TEST_VCS_XMR_SINGLE],
])
test(`standalone MCP binds VCS hierarchical reads to distinct elaborated instances in ${layout}`, {
  skip: !fixturePath,
}, () => {
  const fixture = path.resolve(fixturePath);
  const waveform = path.join(fixture, "xmr.vcd");
  const options = { waveform, filelist: path.join(fixture, "sources.f") };
  const cases = [
    ["q_port", [["xmr_tb.u_leaf", "p"]]],
    ["q_local", [["xmr_tb.u_leaf", "local_value"]]],
    ["q_pair", [["xmr_tb.u_leaf", "local_value"], ["xmr_tb.u_other", "local_value"]]],
    ["q_indexed", [["xmr_tb.lane[1].u_indexed", "local_value"]]],
  ];
  const [, , ...results] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "independent" }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
    ...cases.map(([signal]) => ["wave_trace_drivers", { ...options, signal: "xmr_tb." + signal }]),
    ["wave_trace_context", { ...options, signal: "xmr_tb.q_pair", tick: "4", historyStart: "0" }],
    ["wave_trace_loads", { ...options, signal: "xmr_tb.stimulus" }],
    ["wave_trace_loads", { ...options, signal: "xmr_tb.u_leaf.local_value" }],
    ["wave_trace_loads", { ...options, signal: "xmr_tb.u_other.local_value" }],
    ["wave_trace_drivers", { ...options, signal: "xmr_tb.u_leaf.external_value" }],
    ["wave_trace_loads", { ...options, signal: "xmr_tb.lane[1].u_indexed.local_value" }],
    ["wave_trace_loads", { ...options, signal: "xmr_tb.lane[0].u_indexed.local_value" }],
    ["wave_trace_loads", { ...options, signal: "xmr_tb.u_leaf.local_value", maxDepth: 0 }],
  ]);
  for (const [index, [, expected]] of cases.entries()) {
    const graph = results[index];
    const signals = new Map(graph.signals.map(signal => [signal.id, signal]));
    const [assignment] = graph.assignments.filter(candidate => candidate.targets.includes(graph.root));
    assert.equal(assignment.hasUnresolvedOperands, false);
    assert.deepEqual(assignment.inputs.map(({ signal }) => {
      const operand = signals.get(signal);
      return [operand.instance, operand.name];
    }), expected);
    assert(!graph.staticCoverage.stops.some(({ reason }) => reason === "unresolvedHierarchicalRead"));
  }
  const [trace, loads, leafLoads, otherLoads, written, indexedLoads, unusedLoads, limitedLoads] =
    results.slice(cases.length);
  const { nodes, edges } = trace.context.temporalTrace;
  assert(edges.some(({ source, target }) => {
    const input = nodes[source];
    return nodes[target].signal === trace.root &&
      input.tick === "4" &&
      trace.signals.some(({ id, instance, name }) =>
        id === input.signal && instance === "xmr_tb.u_other" && name === "local_value");
  }));
  const target = loads.signals.find(({ instance, name }) =>
    instance === "xmr_tb.u_leaf" && name === "external_value");
  assert(target);
  assert(loads.assignments.some(assignment =>
    assignment.targets.includes(target.id) &&
    assignment.inputs.some(({ signal }) => signal === loads.root)));
  function destinations(graph) {
    const targets = new Set(graph.assignments.flatMap(({ targets }) => targets));
    return graph.signals
      .filter(({ id, instance }) => targets.has(id) && instance === "xmr_tb")
      .map(({ name }) => name)
      .sort();
  }
  assert.deepEqual(destinations(leafLoads), ["q_follow", "q_local", "q_pair"]);
  assert.deepEqual(destinations(otherLoads), ["q_pair"]);
  assert.deepEqual(destinations(indexedLoads), ["q_indexed"]);
  assert.deepEqual(destinations(unusedLoads), []);
  for (const graph of [leafLoads, otherLoads, indexedLoads, unusedLoads])
    assert(!graph.staticCoverage.stops.some(({ reason }) => reason === "unresolvedHierarchicalLoad"));
  assert.deepEqual(destinations(limitedLoads), []);
  assert(limitedLoads.staticCoverage.stops.some(({ reason }) => reason === "depth"));
  const stimulus = written.signals.find(({ instance, name }) =>
    instance === "xmr_tb" && name === "stimulus");
  assert(stimulus);
  assert(written.assignments.some(({ targets, inputs }) =>
    targets.includes(written.root) && inputs.some(({ signal }) => signal === stimulus.id)));
});

test("standalone MCP keeps only elaborated writers in a generate case without default", {
  skip: !sparseCaseFixture,
  timeout: 45000,
}, () => {
  const top = "generate_without_default_tb";
  const bits = [[0, "edge_data", "5"], [1, "center_data", "6"], [2, "edge_data", "5"], [3, null, "6"]];
  const loads = [["edge_data", [0, 2]], ["center_data", [1]]];
  for (const [provider, design] of [
    ["vcs", "simv.daidir"],
    ["verilator", "generate_without_default.tree.json"],
  ]) {
    const fixture = path.resolve(sparseCaseFixture, provider);
    const waveform = path.join(fixture, "generate_without_default.vcd");
    const options = { waveform, filelist: path.join(fixture, "sources.f"), detail: "full", format: "mermaid" };
    const [, , ...results] = callTraceMcp(fixture, [
      ["wave_open", { path: waveform, backend: "independent" }],
      ["wave_design_attach", { waveform, path: path.join(fixture, design) }],
      ...bits.map(([bit, , tick]) => ["wave_trace_context", {
        ...options, signal: `${top}.result_bus[${bit}]`, tick, historyStart: "0",
      }]),
      ...loads.map(([name]) => ["wave_trace_loads", { ...options, signal: top + "." + name }]),
    ]);
    for (const [bit, input, tick] of bits) {
      const result = results[bit];
      const writers = result.assignments.filter(({ targets }) => targets.includes(result.root));
      assert.deepEqual(writers.map(({ generateIndices }) => generateIndices?.lane), input ? [bit - 1] : []);
      assert(!result.staticCoverage.stops.some(({ reason }) => reason === "unresolvedGenerateBranch"));
      const { nodes, edges } = result.context.temporalTrace;
      assert.equal(edges.length, input ? 1 : 0);
      if (input) assert(nodes.some(({ signal, tick: sourceTick }) =>
        sourceTick === tick && result.signals.some(({ id, name }) => id === signal && name === input),
      ));
      assert.match(result.temporalMermaid, /flowchart/);
    }
    for (const [index, [, expected]] of loads.entries()) {
      const { assignments } = results[bits.length + index];
      assert.deepEqual(assignments.flatMap(({ targetRange }) => targetRange ? [targetRange[0]] : []).sort(), expected);
    }
  }
});

const undumpedPackedFixture = process.env.WAVE_TEST_VCS_UNDUMPED_PACKED;
const portTypesFixture = process.env.WAVE_TEST_VCS_PORT_TYPES;
const packedQueriesFixture = process.env.WAVE_TEST_VCS_PACKED_QUERIES;
const packedPortsFixture = process.env.WAVE_TEST_VCS_PACKED_PORTS;
const packedLanesFixture = process.env.WAVE_TEST_VCS_PACKED_LANES;
const namedElementsFixture = process.env.WAVE_TEST_VCS_NAMED_ELEMENTS;
const packedCountersFixture = process.env.WAVE_TEST_VCS_PACKED_COUNTERS;
const typedStructsFixture = process.env.WAVE_TEST_VCS_TYPED_STRUCTS;
const generatedTreeFixture = process.env.WAVE_TEST_VCS_GENERATED_TREE;
const matrixFieldsFixture = process.env.WAVE_TEST_VCS_MATRIX_FIELDS;
const loopReductionsFixture = process.env.WAVE_TEST_VCS_LOOP_REDUCTIONS;
const generatedLoopsFixture = process.env.WAVE_TEST_VCS_GENERATED_LOOPS;
const generatedLocalsFixture = process.env.WAVE_TEST_VCS_GENERATE_LOCALS;
const enumLookupFixture = process.env.WAVE_TEST_VCS_ENUM_LOOKUP;
const portBackend = process.env.WAVE_TEST_INDEPENDENT === "1" ? "independent" : "verdi";

for (const format of ["vcd", "fsdb"]) {
  test(`Driver and Load cross an undumped ascending bus without inventing samples (${format})`, {
    skip: !undumpedPackedFixture ||
      (format === "fsdb" && !fs.existsSync(path.join(undumpedPackedFixture, "live.fsdb"))),
  }, () => checkUndumpedBus(format));

  test(`non-ANSI ports, enum casts and comparison inputs preserve paths and X/Z (${format})`, {
    skip: !portTypesFixture,
  }, () => checkPortTypes(format));

  test(`packed dimension queries use overridden widths and preserve HDL indices (${format})`, {
    skip: !packedQueriesFixture,
  }, () => checkPackedQueries(format));

  test(`multidimensional packed ports keep row, column and output selections (${format})`, {
    skip: !packedPortsFixture,
  }, () => checkPackedPorts(format));

  test(`packed struct lanes keep elaborated field offsets across split and flat buses (${format})`, {
    skip: !packedLanesFixture,
  }, () => checkPackedLanes(format));

  test(`type parameter arrays use the selected instance's scalar or vector shape (${format})`, {
    skip: !namedElementsFixture,
  }, () => checkNamedElements(format));

  test(`packed counter feedback stays within a lane and ring feedback crosses rows (${format})`, {
    skip: !packedCountersFixture,
  }, () => checkPackedCounters(format));

  test(`typed arbiter feedback follows each instance's fields and reports simultaneous changes (${format})`, {
    skip: !typedStructsFixture,
  }, () => checkTypedStructs(format));

  test(`generated mux tree traces the selected data and control bits across continuations (${format})`, {
    skip: !generatedTreeFixture,
  }, () => checkGeneratedTree(format));

  test(`packed matrix fields follow coordinates, field writers and independent loop outputs (${format})`, {
    skip: !matrixFieldsFixture,
  }, () => checkMatrixFields(format));

  test(`bitwise loop reductions show undumped local inputs with slot boundary values (${format})`, {
    skip: !loopReductionsFixture,
  }, () => checkLoopReductions(format));

  test(`generated procedural loops isolate counters and propagate the selected lane (${format})`, {
    skip: !generatedLoopsFixture,
  }, () => checkGeneratedLoops(format));

  test(`generated block locals retain lane identity and VPI-selected enum branches (${format})`, {
    skip: !generatedLocalsFixture,
  }, () => checkGeneratedLocals(format));

  test(`enum lookup functions select the correct ready bit even for an X/Z opcode (${format})`, {
    skip: !enumLookupFixture,
  }, () => checkEnumLookup(format));
}

function checkLoopReductions(format) {
  const dir = path.resolve(loopReductionsFixture);
  const waveform = path.join(dir, `live.${format}`);
  const args = name => ({ waveform, signal: `loop_reductions_tb.${name}`, maxDepth: 8 });
  const point = (name, tick) => ({ ...args(`${name}_out[2]`), tick, historyStart: "0" });
  const [, , drivers, loads, or, and, xor, unknown, drawing, guarded, selected] = callTraceMcp(dir, [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
    ["wave_trace_drivers", { ...args("or_out[2]"), detail: "full" }],
    ["wave_trace_loads", { ...args("lanes[0][2]"), detail: "full" }],
    ...[point("or", "2"), point("and", "4"), point("xor", "8"), point("or", "6")].map(query =>
      ["wave_trace_context", { ...query, detail: "full" }]),
    ["wave_present_trace", point("or", "2")],
    ["wave_trace_context", { ...point("guarded", "5"), detail: "full" }],
    ["wave_present_trace", point("guarded", "2")],
  ]);
  const reductions = trace => trace.assignments.filter(a => a.inputs.some(input => input.loopIndex));
  const [write] = reductions(drivers);
  const names = new Map(drivers.signals.map(s => [s.id, s.name]));
  assert.deepEqual(write.writtenBits, [2]);
  assert.deepEqual(write.inputs.find(input => names.get(input.signal) === "lanes").readBits, [2, 7, 12]);
  assert.deepEqual(write.inputs.find(input => names.get(input.signal) === "mask").readBits, [0, 1, 2]);
  assert.deepEqual(reductions(loads).map(a => a.writtenBits), [[2], [2]]);
  function evidence(trace, operator, start, tick) {
    const graph = trace.context.temporalTrace;
    assert.equal(graph.edges.length, 0);
    const gap = graph.gaps.find(item => item.loopReductions);
    assert.equal(gap.reason, "unmapped");
    assert.equal(gap.tick, tick);
    const [loop] = gap.loopReductions;
    assert.deepEqual([loop.operator, loop.start, loop.endExclusive], [operator, start, 3]);
    const driver = trace.assignments[gap.staticDrivers.assignments[loop.driverIndex]];
    assert.equal(driver.value.args[0], operator);
    return loop.inputs;
  }
  const inputs = evidence(or, "bitOr", 0, "2");
  assert.deepEqual(inputs.map(i => [i.name, i.bit, i.priorValue, i.endValue]), [
    ["lanes", 2, "0", "0"], ["lanes", 7, "1", "1"], ["lanes", 12, "0", "0"],
    ["mask", 0, "1", "1"], ["mask", 1, "0", "1"], ["mask", 2, "0", "0"],
  ]);
  assert.deepEqual(inputs[1].coordinates, [1, 2]);
  assert.deepEqual(evidence(and, "bitAnd", 0, "4").map(i => i.endValue), ["1", "1", "1"]);
  assert.deepEqual(evidence(xor, "bitXor", 1, "8").map(i => [i.bit, i.endValue]), [[7, "0"], [12, "z"]]);
  assert.equal(evidence(unknown, "bitOr", 0, "6")[1].endValue, "x");
  const changed = drawing.schematic.graph.nodes.find(node => node.label === "mask[1] = 0 → 1");
  assert.ok(changed.source && changed.wave);
  assert.equal(changed.waveformSignal, inputs[4].waveformSignal);
  const local = guarded.context.temporalTrace;
  const missing = local.gaps.find(gap => gap.driverInputs);
  assert.equal(missing.reason, "unmapped");
  assert.equal(missing.bit, 2);
  assert.deepEqual(local.edges, []);
  assert.deepEqual(missing.driverInputs.map(({ driverIndex, inputs }) => [
    driverIndex, inputs.map(input => [input.kind, input.name, input.bit, input.endValue]),
  ]), [
    [0, [["data", "lanes", 2, "1"]]],
    [1, [["data", "lanes", 7, "x"], ["control", "mask", 1, "1"], ["control", "mask", 2, "0"]]],
  ]);
  const control = selected.schematic.graph.nodes.find(node => node.label === "control mask[1] = 0 → 1");
  assert.ok(control.source && control.wave);
  assert.equal(control.waveformSignal, inputs[4].waveformSignal);
}

function checkMatrixFields(format) {
  const dir = path.resolve(matrixFieldsFixture);
  const waveform = path.join(dir, `live.${format}`);
  const query = (name, tick = "3") => ({
    waveform, signal: "matrix_fields_tb." + name, tick, historyStart: "0", maxDepth: 8, detail: "full",
  });
  const cases = [
    query("lanes[3][5].magnitude[0]", "4"), query("adjusted.bits[2]"), query("adjusted.sign"),
    query("selected.magnitude[0]", "4"), query("selected.magnitude[0]", "5"),
    query("flags[2]"), query("low[2][1]"),
  ];
  const [, , continued, flag, low, fromFlag, fromLow, other, ...traces] = callTraceMcp(dir, [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
    ["wave_trace_context", { ...cases[1], maxDepth: 1, output: "paged", followAllContinuations: true }],
    ...["flags[2]", format === "vcd" ? "low[5:4]" : "low[2]"].map(name => ["wave_trace_drivers", {
      waveform, signal: "matrix_fields_tb." + name, detail: "full",
    }]),
    ...[10, 9, 7].map(bit => ["wave_trace_loads", {
      waveform, signal: `matrix_fields_tb.raw[${bit}]`, detail: "full",
    }]),
    ...cases.map(args => ["wave_trace_context", args]),
  ]);
  function loopWrites({ signals, assignments }) {
    const names = new Map(signals.map(signal => [signal.id, signal.name]));
    return assignments.filter(site => site.targetIndex).map(site => {
      const words = site.inputs.find(input => names.get(input.signal) === "words");
      return [names.get(site.targets[0]), site.writtenBits, words.readBits];
    });
  }
  assert.deepEqual(loopWrites(flag), [["flags", [2], [10]]]);
  assert.deepEqual(loopWrites(low), [["low", [4, 5], [8, 9]]]);
  assert.deepEqual(loopWrites(fromFlag), loopWrites(flag));
  assert.deepEqual(loopWrites(fromLow), [["low", [5], [9]]]);
  assert.deepEqual(loopWrites(other), []);
  function pathAt(index) {
    const { signals, context } = traces[index];
    const names = new Map(signals.map(signal => [signal.id, signal.name]));
    return context.temporalTrace.nodes.filter(node => node.tick === cases[index].tick)
      .map(node => [names.get(node.signal), node.bit, node.value]);
  }
  assert.deepEqual(pathAt(0), [["lanes", 6, "z"], ["raw", 6, "z"]]);
  assert.deepEqual(pathAt(1), [
    ["adjusted", 2, "x"], ["magnitude", 0, "x"], ["picked", 2, "x"],
    ["lanes", 10, "x"], ["raw", 10, "x"],
  ]);
  const { temporalTrace: graph, waveformBindings } = traces[1].context;
  const lanes = traces[1].signals.find(signal => signal.name === "lanes");
  assert.equal(waveformBindings[lanes.id + ":10"],
    format === "vcd" ? "matrix_fields_tb.lanes[10]" : "matrix_fields_tb.lanes[2][4].magnitude[0]");
  assert.equal(continued.graphSnapshot.sections.nodes, graph.nodes.length);
  assert.equal(continued.graphSnapshot.sections.edges, graph.edges.length);
  assert.deepEqual(pathAt(2), [["adjusted", 3, "1"], ["negative", undefined, "1"]]);
  const changes = traces[3].context.temporalTrace.gaps.filter(gap => gap.reason === "unprovenPackedIndexOrder");
  assert.deepEqual(changes.map(gap => traces[3].signals.find(s => s.id === gap.signal).name).sort(),
    ["column", "row"]);
  assert.deepEqual(pathAt(4), [["selected", 2, "x"], ["lanes", 6, "x"], ["raw", 6, "x"]]);
  for (const [index, sourceBit, value] of [[5, 10, "x"], [6, 9, "1"]]) {
    const counter = traces[index].context.temporalTrace.nodes.find(node => node.loopIndex);
    assert.equal(counter.loopIndex.index, 2);
    assert.equal(counter.sampleOnly, true);
    assert.deepEqual(pathAt(index).filter(([name]) => name === "raw"), [["raw", sourceBit, value]]);
  }
}

function checkGeneratedTree(format) {
  const dir = path.resolve(generatedTreeFixture);
  const waveform = path.join(dir, `live.${format}`);
  const cases = [
    ["1", "1", [2, 6, 14, 30], 2],
    ["3", "x", [2, 10, 26, 58], 30],
    ["4", "z", [2, 10, 26, 54], 26],
  ];
  const [, , ...traces] = callTraceMcp(dir, [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
    ...cases.flatMap(([tick]) => {
      const query = { waveform, signal: "generated_tree_tb.q[2]", tick, historyStart: "0", detail: "full" };
      return [
        ["wave_trace_context", { ...query, maxDepth: 8 }],
        ["wave_trace_context", { ...query, maxDepth: 1, output: "paged", followAllContinuations: true }],
      ];
    }),
  ]);
  for (const [index, [tick, value, offsets, input]] of cases.entries()) {
    const { context, signals } = traces[2 * index];
    const { graphSnapshot } = traces[2 * index + 1];
    const { nodes, edges, gaps } = context.temporalTrace;
    const names = new Map(signals.map(signal => [signal.id, signal.name]));
    const atTick = nodes.filter(node => node.tick === tick);
    const selected = name => atTick.filter(node => names.get(node.signal) === name)
      .map(node => [node.bit, node.value]);
    assert.deepEqual(selected("q"), [[2, value]]);
    assert.deepEqual(selected("result"), [[2, value]]);
    assert.deepEqual(selected("nodes"), offsets.map(bit => [bit, value]));
    assert.deepEqual(selected("words"), [[input, value]]);
    assert.deepEqual(selected("data"), [[input, value]]);
    // Only a change on the selected path can switch the output branch.
    for (const name of ["choose", "select_bus"])
      assert.deepEqual(selected(name), tick === "4" ? [[6, "0"]] : []);
    assert.ok(nodes.filter(node => names.get(node.signal) === "nodes").every(node => node.bit % 4 === 2));
    assert.ok(gaps.every(gap => gap.reason === "unprovenInitialOrder"));
    assert.equal(graphSnapshot.sections.nodes, nodes.length);
    assert.equal(graphSnapshot.sections.edges, edges.length);
  }
}

function checkTypedStructs(format) {
  const dir = path.resolve(typedStructsFixture);
  const waveform = path.join(dir, `live.${format}`);
  const ready = [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
  ];
  const query = name => ({
    waveform, signal: `typed_structs_tb.${name}`, tick: "3", historyStart: "0", detail: "full",
  });
  const cases = [
    ["u_result", "result[3]", 6, "x", "data"],
    ["u_result", "status.invalid", 2, "1", "data"],
    ["u_packet", "payload[0]", 6, "z", "packets"],
    ["u_packet", "payload[3]", 3, "x", "packets"],
  ];
  const [, , aggregate, continued, ...traces] = callTraceMcp(dir, [
    ...ready,
    ["wave_trace_signal", { ...query("u_result.data_o"), maxDepth: 1 }],
    ["wave_trace_signal", { ...query("u_result.data_o.result[3]"), maxDepth: 1 }],
    ...cases.map(([instance, member]) =>
      ["wave_trace_context", { ...query(`${instance}.data_o.${member}`), maxDepth: 8 }]),
    ...cases.map(([instance, , bit]) =>
      ["wave_trace_context", { ...query(`${instance}.data_o[${bit}]`), maxDepth: 8 }]),
  ]);
  const { summary, graphSnapshot } = aggregate.timing;
  assert.equal(summary.change.tick, "3");
  assert.equal(summary.change.value, "x10z101");
  if (format === "fsdb") {
    assert.equal(summary.attribution, "unprovenMemberOrder");
    assert.equal(summary.change.order, undefined);
    assert.equal(graphSnapshot.metadata.gapSummary.byReason.unprovenMemberOrder.unresolved, 1);
    assert.match(aggregate.report, /settled value/i);
    assert.throws(() => callTraceMcp(dir, [...ready,
      ["wave_trace_context", { ...query("u_result.data_o"), changeOrder: 1 }],
    ]), /selected signal change is unavailable/);
  } else {
    assert.equal(summary.change.order, 1);
    assert.equal(graphSnapshot.metadata.gapSummary.byReason.unprovenMemberOrder, undefined);
  }
  const direct = traces[0].context.temporalTrace;
  assert.equal(continued.timing.graphSnapshot.sections.nodes, direct.nodes.length);
  assert.equal(continued.timing.graphSnapshot.sections.edges, direct.edges.length);
  for (const [index, [instance, member, bit, value, input]] of cases.entries()) {
    const { context, signals } = traces[index];
    const names = new Map(signals.map(signal => [signal.id, signal.name]));
    const { nodes, gaps } = context.temporalTrace;
    const byBit = traces[index + cases.length].context.temporalTrace;
    const sample = node => [node.signal, node.bit, node.tick, node.value];
    assert.deepEqual(byBit.nodes.map(sample), nodes.map(sample));
    assert.deepEqual(byBit.edges, context.temporalTrace.edges);
    const atTick = nodes.filter(node => node.tick === "3");
    assert.deepEqual(atTick.map(node => [names.get(node.signal), node.bit, node.value]), [
      ["data_o", bit, value], ["data_nodes", bit, value], ["data_nodes", bit + 14, value],
      ["data_i", bit + 7, value], [input, bit + 7, value],
    ]);
    const selected = format === "vcd" ? `[${bit + 14}]` : `[2].${member}`;
    assert.equal(context.waveformBindings[`${atTick[2].signal}:${bit + 14}`],
      `typed_structs_tb.${instance}.gen_arbiter.data_nodes${selected}`);
    assert.ok(nodes.filter(node => names.get(node.signal) === "data_nodes")
      .every(node => node.bit % 7 === bit));
    assert.ok(gaps.every(gap => gap.reason === "unprovenInitialOrder"));
  }
  for (const wrongType of ["u_result.data_o.valid", "u_packet.data_o.result[1]"])
    assert.throws(() => callTraceMcp(dir, [...ready, ["wave_trace_context", query(wrongType)]]),
      /Dumped signal not found/);
  if (format === "fsdb")
    assert.throws(() => callTraceMcp(dir, [...ready, ["wave_trace_context", query("u_result.data_o[7]")]]),
      /Packed trace coordinate is unavailable/);
}

function checkPackedCounters(format) {
  const dir = path.resolve(packedCountersFixture);
  const waveform = path.join(dir, `live.${format}`);
  const query = name => ({
    waveform, signal: `packed_counters_tb.${name}`, tick: "7", historyStart: "0", detail: "full",
  });
  const [, , ring, continued, ...counters] = callTraceMcp(dir, [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
    ["wave_trace_context", { ...query("ring[3][1]"), maxDepth: 8 }],
    ["wave_trace_signal", { ...query("ring[3][1]"), maxDepth: 1 }],
    ["wave_trace_context", { ...query("count[3][1]"), maxDepth: 8 }],
    ["wave_trace_context", { ...query("increment[3][1]"), maxDepth: 8 }],
    ...(format === "fsdb" ? [["wave_trace_context", { ...query("count[3]"), maxDepth: 8 }]] : []),
  ]);
  const { nodes, gaps } = ring.context.temporalTrace;
  assert.deepEqual(gaps, []);
  const shifts = nodes.filter(node => node.signal === ring.root);
  assert.deepEqual(shifts.map(node => [node.bit, node.tick, node.value]), [
    [13, "7", "1"], [9, "7", "0"], [9, "5", "1"], [5, "5", "0"],
    [5, "3", "1"], [1, "3", "0"], [1, "1", "1"], [13, "1", "0"],
  ]);
  for (const { bit } of shifts) {
    const selection = format === "vcd" ? `[${bit}]` : `[${Math.floor(bit / 4)}][1]`;
    assert.equal(ring.context.waveformBindings[`${ring.root}:${bit}`], "packed_counters_tb.ring" + selection);
  }
  const snapshot = continued.timing.graphSnapshot;
  assert.equal(snapshot.sections.nodes, nodes.length);
  assert.equal(snapshot.metadata.gapSummary.byReason.staticBudget.joined, 6);
  assert.equal(snapshot.metadata.gapSummary.unresolved, 0);
  for (const { signals, context } of counters) {
    const graph = context.temporalTrace;
    assert(!graph.gaps.some(gap => gap.reason === "waveformBitsUnavailable"));
    for (const name of ["increment", "count"]) {
      const id = signals.find(signal => signal.name === name).id;
      const bits = graph.nodes.filter(node => node.signal === id && node.bit !== undefined).map(node => node.bit);
      assert.deepEqual([...new Set(bits)].sort((a, b) => a - b), [12, 13, 14, 15]);
    }
  }
}

function checkNamedElements(format) {
  const dir = path.resolve(namedElementsFixture);
  const waveform = path.join(dir, `live.${format}`);
  const cases = [
    ["vector_pipe.q[4]", "2", "x", 3, 4],
    ["vector_pipe.q[7]", "2", "z", 0, 7],
    ["scalar_pipe.q", "1", "1", 2, 4],
    ["scalar_pipe.q", "3", "z", 2, 4],
  ];
  const [, , ...results] = callTraceMcp(dir, [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
    ...cases.flatMap(([signal, tick]) => {
      const query = { waveform, signal: "named_elements_tb." + signal, tick, historyStart: "0", detail: "full" };
      return [
        ["wave_trace_context", { ...query, maxDepth: 10 }],
        ["wave_trace_signal", { ...query, maxDepth: 1 }],
      ];
    }),
  ]);
  for (const [index, [name, tick, value, bit, sourceBit]] of cases.entries()) {
    const { signals, context } = results[index * 2];
    const vector = name.startsWith("vector_pipe");
    const lanes = signals.find(signal => signal.name === "lanes");
    assert(lanes.namedPackedArray);
    assert.deepEqual(lanes.packedDimensions, vector ? [[2, 3], [4, 7]] : undefined);
    assert.deepEqual(lanes.packedRange, vector ? [7, 0] : [2, 3]);
    const { nodes } = context.temporalTrace;
    assert(nodes.some(node => node.signal === lanes.id && node.bit === bit && node.tick === tick && node.value === value));
    const sources = nodes.filter(node => signals[node.signal].instance === "named_elements_tb" && node.tick === tick);
    assert.deepEqual(sources.map(node => [signals[node.signal].name, node.bit, node.value]),
      [[vector ? "b" : "a", sourceBit, value]]);
    const { gapSummary } = results[index * 2 + 1].timing.graphSnapshot.metadata;
    assert(gapSummary.byReason.staticBudget.joined > 0);
    assert.equal(gapSummary.unmatched + gapSummary.pending + gapSummary.byReason.staticBudget.unresolved, 0);
  }
}

function checkGeneratedLoops(format) {
  const dir = path.resolve(generatedLoopsFixture);
  const waveform = path.join(dir, `live.${format}`);
  const args = name => ({ waveform, signal: `generated_loops_tb.${name}`, detail: "full", maxDepth: 12 });
  const samples = [
    [0, 3, "2", "1", 11],
    [1, 3, "3", "x", 15],
    [1, 0, "3", "z", 12],
  ];
  const enumSamples = [
    [0, 4, "2", "1", 3, 7],
    [1, 4, "3", "x", 7, 3],
    [1, 7, "3", "z", 4, 0],
  ];
  const loopSamples = [
    ["by_lane[1][3]", "3", "x", 1, [3, 0], 15],
    ["by_lane[1][0]", "3", "z", 1, [3, 0], 12],
    ["by_lane[0][3]", "2", "1", 0, [7, 4], 11],
    ["mirrored[0]", "3", "x", 0, [0, 0], 15],
    ["mirrored[3]", "3", "z", 3, [3, 3], 12],
    ["mirrored[1]", "3", "1", 1, [1, 1], 14],
    ["middle[1][2]", "3", "1", 1, [6, 5], 14],
    ["middle[0][1]", "2", "0", 0, [2, 1], 9],
  ];
  const continued = { ...args("by_lane[1][3]"), tick: "3", historyStart: "0", maxDepth: 1 };
  const selected = format === "fsdb" ? "payload[0][1][3]" : "payload[15]";
  const [, , unrelated, loads, row, bitGraph, busGraph, manual, first, second, unwritten, fanout, ...results] = callTraceMcp(dir, [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
    ["wave_trace_loads", args("lanes[0].b")],
    ["wave_trace_loads", args("payload[0][1]")],
    ["wave_trace_context", { ...args("payload[0][1]"), tick: "3", historyStart: "0" }],
    ["wave_trace_signal", { ...continued, followAllContinuations: true }],
    ["wave_trace_signal", { ...continued, signal: args("by_lane").signal, followAllContinuations: true }],
    ["wave_trace_context", {
      ...continued, output: "paged", continueFrom: { signal: args(selected).signal, tick: "3" },
    }],
    ["wave_trace_drivers", args("by_lane[0][0]")],
    ["wave_trace_drivers", args("by_lane[1][3]")],
    ["wave_trace_drivers", args("middle[1][0]")],
    ["wave_trace_loads", args(selected)],
    ...samples.map(([lane, bit, tick]) => ["wave_trace_context", {
      ...args(`result[${lane}][${bit}]`), tick, historyStart: "0",
    }]),
    ...enumSamples.map(([lane, bit, tick]) => ["wave_trace_context", {
      ...args(`codes_out[${lane}][${bit}]`), tick, historyStart: "0",
    }]),
    ...loopSamples.map(([name, tick]) => ["wave_trace_context", {
      ...args(name), tick, historyStart: "0",
    }]),
  ]);
  assert.equal(unrelated.assignments.length, 0);
  for (const [trace, source, bit] of [[first, "low_nibble", 8], [second, "payload", 15]]) {
    const names = new Map(trace.signals.map(signal => [signal.id, signal.name]));
    const writers = trace.assignments.filter(site => site.targets.includes(trace.root));
    assert.equal(writers.length, 1);
    assert.deepEqual(writers[0].inputs.filter(input => input.readBits)
      .map(input => names.get(input.signal)), [source]);
    const payload = trace.assignments.flatMap(site => site.inputs)
      .find(input => names.get(input.signal) === "payload");
    assert.deepEqual(payload.readBits, [bit]);
  }
  assert.equal(unwritten.assignments.length, 0);
  const written = new Map(fanout.assignments.map(site => [
    fanout.signals.find(signal => signal.id === site.targets[0]).name, site.writtenBits,
  ]));
  assert.deepEqual(written.get("result"), [7]);
  assert.deepEqual(written.get("by_lane"), [3]);
  assert.deepEqual(written.get("mirrored"), [0]);
  assert(!written.has("middle"));
  assert(!written.has("low_nibble"));
  assert.deepEqual(loads.signals.filter(s => s.name === "data_i").map(s => s.instance),
    ["generated_loops_tb.lanes[1].u_copy"]);
  assert.equal(row.context.temporalTrace.nodes[0].value, "x10z");
  for (const graph of [bitGraph, busGraph]) {
    const { gapSummary } = graph.timing.graphSnapshot.metadata;
    assert(gapSummary.byReason.staticBudget.joined >= 2);
    assert.equal(gapSummary.unmatched + gapSummary.pending + gapSummary.byReason.staticBudget.unresolved, 0);
    assert.deepEqual(graph.timing.continuation.stopReasons, []);
  }
  assert.equal(manual.graphSnapshot.metadata.gapSummary.byReason.selectedContinuation.joined, 1);
  for (const [i, [lane, bit, , value, sourceBit]] of samples.entries()) {
    const { signals, context, frontier } = results[i];
    const { nodes, coverage } = context.temporalTrace;
    assert.equal(nodes[0].value, value);
    assert.equal(nodes[0].bit, lane * 4 + bit);
    assert(!frontier.some(item => /GenerateBranch|Port/.test(item.reason)));
    assert(frontier.some(item => item.reason === "unresolvedProceduralLoop"));
    assert.equal(coverage.status, "partial");
    const ids = new Map(signals.map(signal => [signal.name, signal.id]));
    const counter = signals.find(signal => signal.proceduralLoopVariable);
    assert.equal(counter.name, "b");
    assert.equal(counter.instance, `generated_loops_tb.lanes[${lane}]`);
    assert(!context.observations.some(item => item.signal === counter.id));
    const iterations = nodes.filter(node => node.signal === counter.id);
    assert(iterations.length && iterations.every(node => node.sampleOnly &&
      node.loopIndex.index === bit && node.loopIndex.endExclusive === 4));
    for (const name of ["folded", "data", "data_o", "data_i", "payload"]) {
      const bits = nodes.filter(node => node.signal === ids.get(name)).map(node => node.bit);
      assert.deepEqual([...new Set(bits)], [name === "payload" ? sourceBit : bit], name);
    }
  }
  for (const [i, [, bit, , value, outBit, inBit]] of enumSamples.entries()) {
    const { signals, context, frontier } = results[samples.length + i];
    const { nodes } = context.temporalTrace;
    assert.equal(nodes[0].bit, outBit);
    assert.equal(nodes[0].value, value);
    assert(!frontier.some(item => item.reason.includes("Port")));
    for (const name of ["code_o", "code_i", "codes_in"]) {
      const { id } = signals.find(signal => signal.name === name);
      const bits = nodes.filter(node => node.signal === id).map(node => node.bit);
      assert.deepEqual([...new Set(bits)], [name === "codes_in" ? inBit : bit], name);
    }
  }
  for (const [i, [name, , value, index, targetRange, sourceBit]] of loopSamples.entries()) {
    const { signals, context, frontier } = results[samples.length + enumSamples.length + i];
    const { nodes, coverage } = context.temporalTrace;
    assert.equal(nodes[0].value, value, name);
    const payload = signals.find(signal => signal.name === "payload");
    const sourceBits = nodes.filter(node => node.signal === payload.id).map(node => node.bit);
    assert.deepEqual([...new Set(sourceBits)], [sourceBit], name);
    const counter = signals.find(signal => signal.proceduralLoopVariable);
    const iterations = nodes.filter(node => node.signal === counter.id);
    assert(iterations.length && iterations.every(node => node.sampleOnly && node.loopIndex.index === index));
    for (const node of iterations) assert.deepEqual(node.loopIndex.targetRange, targetRange);
    if (name.startsWith("by_lane")) {
      const candidates = context.assignmentCandidates.candidates;
      assert.equal(candidates.length, 2);
      assert(candidates.every(item => item.guards[0].iteration.index === index));
      assert.equal(candidates.filter(item => item.status === "contradictedByObservations").length, 1);
      assert.equal(nodes.some(node => signals[node.signal].name === "low_nibble"), index === 0);
    }
    assert(frontier.some(item => item.reason === "unresolvedProceduralLoop"));
    assert.equal(coverage.status, "partial");
  }
}

function checkPackedLanes(format) {
  const dir = path.resolve(packedLanesFixture);
  const waveform = path.join(dir, `live.${format}`);
  const args = name => ({ waveform, signal: "packed_lanes_tb." + name, detail: "full", maxDepth: 12 });
  const samples = [
    ["outputs", "3", "010111010011000", undefined, [8, 9, 10, 11]],
    ["outputs[0].result", "1", "0101", undefined, [0, 1, 2, 3]],
    ["outputs[1].result[3]", "2", "1", 9, [7]],
    ["outputs[2].tag", "3", "0", 0, [8]],
    ["outputs[1][1]", "4", "z", 6, [4]],
    ["selected", "2", "10101xxxxxxxxxx", undefined, [4, 5, 6, 7]],
    ["selected[2].result[3]", "4", "x", 14, [7]],
    ["selected[2][4]", "4", "x", 14, [7]],
    ["selected[2][1]", "4", "z", 11, [4]],
    ["selected[2].tag", "1", "1", 10, [0]],
  ];
  const [open, , loads, ...results] = callTraceMcp(dir, [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
    ["wave_trace_loads", args("data")],
    ...samples.map(([name, tick]) => [
      "wave_trace_context", { ...args(name), tick, historyStart: "0" },
    ]),
  ]);
  if (format === "fsdb")
    assert.equal(open.backend, portBackend === "verdi" ? "native-fsdb" : "rust-independent-fsdb");
  for (const name of ["outputs", "selected"])
    assert(loads.signals.some(signal => signal.name === name), name);
  assert(!loads.frontier.some(item => item.reason.includes("Port")));
  for (const [i, [name, , value, bit, expected]] of samples.entries()) {
    const { signals, context, frontier } = results[i];
    assert(!frontier.some(item => item.reason.includes("Port")), name);
    const input = signals.find(signal => signal.name === "data");
    const { nodes, wordReads } = context.temporalTrace;
    assert.equal(nodes[0].value, value, name);
    assert.equal(nodes[0].bit, bit, name);
    assert.equal(wordReads?.length ?? 0, 0, name);
    const bits = nodes.filter(node => node.signal === input.id).map(node => node.bit);
    assert.deepEqual([...new Set(bits)].sort((a, b) => a - b), expected, name);
  }
}

function checkEnumLookup(format) {
  const dir = path.resolve(enumLookupFixture);
  const waveform = path.join(dir, `live.${format}`);
  const args = name => ({ waveform, signal: `enum_lookup_tb.${name}`, detail: "full", maxDepth: 12 });
  const lookups = [
    ["width", "1", 64], ["width", "2", 16], ["width", "3", 8],
    ["bias", "1", 1023], ["limit", "2", 31],
    ["width", "4"], ["bias", "7"],
    ["integer_width", "1", 16, "fmt"], ["integer_width", "2", 32, "fmt"],
    ["integer_width", "3", 64, "fmt"], ["integer_width", "4", 0, "fmt"],
    ["integer_width", "6", 8, "fmt"], ["integer_width", "7", 0, "fmt"],
  ];
  const [, , unsafe, loads, q, ...results] = callTraceMcp(dir, [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
    ["wave_trace_drivers", args("unsafe_q")],
    ["wave_trace_loads", args("op")],
    ["wave_trace_context", { ...args("q"), tick: "5", historyStart: "0" }],
    ...["1", "2", "3", "5", "6"].map(tick => [
      "wave_trace_context", { ...args("selected"), tick, historyStart: "0" },
    ]),
    ...lookups.map(([name, tick]) => [
      "wave_trace_context", { ...args(name), tick, historyStart: "0" },
    ]),
  ]);
  const effects = trace => trace.frontier.some(({ reason }) => reason === "unresolvedSubroutineEffects");
  assert(effects(unsafe));
  assert(!effects(q) && !results.some(effects));
  assert(loads.signals.some(signal => signal.name === "q"));
  assert.deepEqual(results.slice(0, 5).map(trace => trace.context.temporalTrace.nodes[0].value),
    ["00", "01", "10", "10", "00"]);
  for (const [i, [name, tick, expected, input = "op"]] of lookups.entries()) {
    const trace = results[5 + i];
    const { nodes, edges } = trace.context.temporalTrace;
    const edge = edges.find(item => item.target === 0);
    assert(edge, `${name} at ${tick}`);
    assert.equal(nodes[edge.source].signal, trace.signals.find(s => s.name === input).id);
    if (expected === undefined) {
      assert.equal(edge.rhsSample, undefined);
    } else {
      assert.equal(nodes[0].value, expected.toString(2).padStart(32, "0"));
      assert.equal(edge.rhsSample, "matches");
    }
  }
  const { nodes } = q.context.temporalTrace;
  const signal = name => q.signals.find(s => s.name === name).id;
  assert.equal(nodes[0].value, "0");
  assert(nodes.some(node => node.signal === signal("op") && node.value === "xxz"));
  assert(nodes.some(node => node.signal === signal("ready") && node.bit === 2 && node.value === "0"));
}

function checkGeneratedLocals(format) {
  const dir = path.resolve(generatedLocalsFixture);
  const waveform = path.join(dir, `live.${format}`);
  const root = "generate_locals_tb.dut";
  const inventory = JSON.parse(fs.readFileSync(waveform + ".wave-build.json", "utf8"));
  const lane = `${root}.rows[2]`;
  const recordedPorts = name => inventory.runtime.vcsParameters.variables
    .find(([path]) => path === `${lane}.${name}`)[7]?.map(([target, direction]) => [target, direction]);
  assert.deepEqual(recordedPorts("direct"), [[`${lane}.u_direct.d`, "input"]]);
  assert.deepEqual(recordedPorts("returned"), [[`${lane}.u_direct.q`, "output"]]);
  assert.deepEqual(recordedPorts("internal_only"), []);
  assert.equal(recordedPorts("expression"), undefined);
  const args = name => ({ waveform, signal: `${root}.${name}`, detail: "full", maxDepth: 12 });
  const [, , gated, local, loads, inverted, unknown, group, monitor, consumers] = callTraceMcp(dir, [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
    ["wave_trace_drivers", args("gated")],
    ["wave_trace_drivers", args("rows[2].compute.sample")],
    ["wave_trace_loads", args("data")],
    ["wave_trace_context", { ...args("gated[2]"), tick: "2", historyStart: "0" }],
    ["wave_trace_context", { ...args("gated[0]"), tick: "6", historyStart: "0" }],
    ["wave_trace_context", { ...args("inverted"), tick: "2", historyStart: "0" }],
    ["wave_trace_context", { ...args("monitored[2]"), tick: "2", historyStart: "0" }],
    ["wave_trace_loads", args("rows[2].direct")],
  ]);
  for (const trace of [gated, local, loads, inverted, unknown, group]) {
    assert(!trace.frontier.some(({ reason }) => /GenerateBranch|Hierarchical/.test(reason)));
  }
  const sites = (trace, name) => {
    const targets = new Set(trace.signals.filter(s => s.name === name).map(s => s.id));
    return trace.assignments.filter(a => a.kind !== "port" && a.targets.some(id => targets.has(id)))
      .map(a => [a.instance, a.targetRange]).sort();
  };
  for (const trace of [gated, loads]) {
    assert.deepEqual(sites(trace, "gated"), [
      [`${root}.rows[0].forward`, [0, 0]],
      [`${root}.rows[2].invert`, [2, 2]],
    ]);
    assert.deepEqual(sites(trace, "sample"), [0, 1, 2, 3].map(i => [`${root}.rows[${i}]`, undefined]));
  }
  assert.equal(group.context.temporalTrace.nodes[0].value, "0");
  const names = new Map(monitor.signals.map(s => [s.id, s.name]));
  assert.deepEqual(monitor.context.temporalTrace.nodes.map(n => [names.get(n.signal), n.value]), [
    ["monitored", "0"], ["internal_only", "0"], ["returned", "0"], ["q", "0"],
    ["d", "1"], ["direct", "1"], ["data", "1"], ["data", "1"],
  ]);
  for (const trace of [monitor, consumers]) {
    assert(!trace.frontier.some(({ reason }) => reason.startsWith("unresolvedPort")));
    assert(trace.signals.some(s => s.name === "d" && s.instance === `${lane}.u_direct`));
    assert(trace.signals.some(s => s.name === "monitored"));
    assert(!trace.signals.some(s => s.instance?.includes("rows[") && !s.instance.startsWith(lane)));
  }
  for (const trace of [group, loads]) {
    assert.deepEqual(sites(trace, "inverted"), [[`${root}.active_group`, undefined]]);
    assert.deepEqual(sites(trace, "silent"), []);
  }
  assert.deepEqual(sites(local, "sample"), [[`${root}.rows[2]`, undefined]]);
  for (const [trace, lane, value, source] of [[inverted, 2, "0", "0100"], [unknown, 0, "x", "10xz"]]) {
    const { nodes } = trace.context.temporalTrace;
    const byId = new Map(trace.signals.map(s => [s.id, s]));
    assert.equal(nodes[0].value, value);
    assert(nodes.some(n => byId.get(n.signal)?.name === "data" && n.value === source));
    const samples = nodes.map(n => byId.get(n.signal)).filter(s => s?.name === "sample");
    assert.deepEqual([...new Set(samples.map(s => s.instance))], [`${root}.rows[${lane}].compute`]);
  }
}

function checkPackedPorts(format) {
  const dir = path.resolve(packedPortsFixture);
  const waveform = path.join(dir, `live.${format}`);
  const args = (name) => ({ waveform, signal: "packed_ports_tb." + name, detail: "full", maxDepth: 12 });
  const samples = [
    ["low", "1", "data", [0, 1, 2, 3], "1010"],
    ["high", "2", "data", [4, 5, 6, 7], "0101"],
    ["whole", "2", "data", [4, 5, 6, 7], "0101"],
    ["middle", "3", "ascending", [5, 6], "10"],
    ["part", "4", "cube", [8, 9, 10, 11], "1011"],
    ["low", "5", "data", [0, 1, 2, 3], "x10z"],
    ["copy[1][2]", "5", "data", [2], "1"],
    ["copy@{(1,2)}", "5", "data", [2], "1"],
  ];
  const [open, , loads, ...results] = callTraceMcp(dir, [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
    ["wave_trace_loads", args("data")],
    ...samples.map(([name, tick]) => [
      "wave_trace_context", { ...args(name), tick, historyStart: "0" },
    ]),
  ]);
  if (format === "fsdb")
    assert.equal(open.backend, portBackend === "verdi" ? "native-fsdb" : "rust-independent-fsdb");
  for (const name of ["low", "high", "whole", "copy"])
    assert(loads.signals.some(signal => signal.name === name));
  for (const [i, [name, , source, bits, value]] of samples.entries()) {
    const trace = results[i];
    assert(!trace.frontier.some(({ reason }) => reason.includes("Port")), name);
    const input = trace.signals.find(({ name }) => name === source);
    const nodes = trace.context.temporalTrace.nodes;
    assert.equal(nodes[0].value, value, name);
    assert.deepEqual([...new Set(nodes.filter(n => n.signal === input.id).map(n => n.bit))]
      .sort((a, b) => a - b), bits, name);
    if (name.startsWith("copy")) assert.equal(nodes[0].bit, 6);
  }
}

function checkPackedQueries(format) {
  const dir = path.resolve(packedQueriesFixture);
  const waveform = path.join(dir, `live.${format}`);
  const args = (name) => ({ waveform, signal: "packed_queries_tb." + name, detail: "full" });
  const samples = [
    ["hi", "2", "data", 3, "1"],
    ["lo", "4", "data", 0, "1"],
    ["first", "3", "ascending", 4, "1"],
    ["last", "5", "ascending", 7, "1"],
    ["upper[2]", "2", "data", 3, "1"],
    ["hi", "6", "data", 3, "x"],
    ["lo", "6", "data", 0, "z"],
  ];
  const [open, , data, ascending, info, repeated, ...results] = callTraceMcp(dir, [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
    ["wave_trace_loads", args("data")],
    ["wave_trace_loads", args("ascending")],
    ["wave_trace_context", { ...args("info"), tick: "1", historyStart: "0" }],
    ["wave_trace_context", { ...args("repeated"), tick: "6", historyStart: "0" }],
    ...samples.map(([name, tick]) => [
      "wave_trace_context", { ...args(name), tick, historyStart: "0" },
    ]),
  ]);
  if (format === "fsdb")
    assert.equal(open.backend, portBackend === "verdi" ? "native-fsdb" : "rust-independent-fsdb");
  // $bits(d) and $size(a) depend on their declarations only.
  for (const trace of [data, ascending])
    assert(!trace.signals.some(({ name }) => name === "info"));
  assert.deepEqual(info.signals.map(({ name }) => name), ["info", "info", "W"]);
  assert.equal(info.context.temporalTrace.nodes[0].value, (22).toString(2).padStart(32, "0"));
  assert(!repeated.frontier.some(({ reason }) => reason === "unresolvedSubroutineEffects"));
  const levels = repeated.signals.find(({ name }) => name === "LEVELS");
  assert.equal(parseInt(levels.instanceParameterValue.bits, 2), 2);
  const value = repeated.assignments.find(a => a.kind === "continuous").value;
  assert.equal(value.args[1].op, "repeat");
  assert.equal(value.args[1].args[0], 2);
  assert.equal(repeated.context.temporalTrace.nodes[0].value, "0000xzxz");
  for (const [i, [, tick, source, bit, value]] of samples.entries()) {
    const trace = results[i];
    assert(!trace.frontier.some(({ reason }) => reason === "unresolvedSubroutineEffects"));
    const input = trace.signals.find(({ name }) => name === source);
    const nodes = trace.context.temporalTrace.nodes;
    assert.equal(nodes[0].value, value);
    assert.deepEqual(nodes.filter(n => n.signal === input.id && n.tick === tick)
      .map(n => [n.bit, n.value]), [[bit, value]]);
  }
}

function checkUndumpedBus(format) {
  const dir = path.resolve(undumpedPackedFixture);
  const top = "undumped_packed_tb.";
  const waveform = path.join(dir, `live.${format}`);
  const ready = [
    ["wave_open", { path: waveform, backend: portBackend }],
    ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
  ];
  const query = { waveform, maxDepth: 1, followContinuations: 6 };
  const q = { ...query, signal: top + "q[4]", allowUndumped: true };
  const report = { ...q, mode: "static", detail: "full" };
  const [, , high, low, loads, direct, tcl, ...timing] = callTraceMcp(dir, [
    ...ready,
    ["wave_trace_drivers", { ...query, signal: top + "result[4]" }],
    ["wave_trace_drivers", { ...query, signal: top + "result[6]" }],
    ["wave_trace_loads", q],
    ["wave_trace_signal", report],
    ["wave_tcl", { waveform, script: `waveTool wave_trace_signal {${JSON.stringify(report)}}` }],
    ...[[4, "3"], [6, "5"]].map(([bit, tick]) => ["wave_trace_context", {
      waveform, signal: `${top}result[${bit}]`, tick, historyStart: "0", maxDepth: 3, detail: "full",
    }]),
  ]);
  for (const [trace, bit, input, excluded] of [[high, 4, "hi", "lo"], [low, 6, "lo", "hi"]]) {
    const stop = trace.staticCoverage.stops.find(item => item.declarationOnly);
    assert.deepEqual(stop.continuationSignals, [`${top}q[${bit}]`]);
    assert.equal(stop.waveformSignal, undefined);
    const { signals, gaps } = trace.staticContinuationGraph;
    assert(signals.find(signal => signal.name === "q").declarationOnly);
    assert(signals.some(signal => signal.name === input));
    assert(!signals.some(signal => signal.name === excluded));
    assert(!gaps.some(gap => gap.reason === "depth"));
  }
  assert.equal(loads.bitSelection.bit, 4);
  assert(loads.staticContinuationGraph.signals.some(signal => signal.name === "result"));
  assert.equal(direct.upstream.summary.declarationOnly, true);
  assert.equal(direct.timing, undefined);
  assert.match(direct.report, /RTL declaration without a recorded waveform value/);
  assert.deepEqual(JSON.parse(tcl.result).upstream.summary, direct.upstream.summary);
  for (const [trace, bit, line] of [[timing[0], 4, 14], [timing[1], 6, 15]]) {
    const graph = trace.context.temporalTrace;
    const gap = graph.gaps.find(gap => gap.reason === "unmapped");
    assert.equal(gap.bit, bit);
    assert.equal(gap.declaration.range.start.line + 1, 5);
    assert.deepEqual(gap.staticDrivers.assignments.map(id => trace.assignments[id].location.range.start.line + 1),
      [5, line]);
    assert(!graph.nodes.some(node => node.signal === gap.signal));
    assert.equal(graph.coverage.status, "partial");
    assert.match(trace.report, /Static RTL drivers/);
  }
  for (const signal of ["q[1]", "q[7:4]"])
    assert.throws(() => callTraceMcp(dir, [...ready, ["wave_trace_drivers", { ...q, signal: top + signal }]]),
      /Packed selection does not match/);
  assert.throws(() => callTraceMcp(dir, [...ready, ["wave_trace_context", {
    waveform, signal: top + "q[4]", tick: "1",
  }]]), /Dumped signal not found/);
}

function checkPortTypes(format) {
  const dir = path.resolve(portTypesFixture);
  const waveform = path.join(dir, `live.${format}`);
  const base = { waveform, maxDepth: 12, detail: "full" };
  const at = (name, tick) => ["wave_trace_context", {
    ...base, signal: "port_types_tb." + name, tick, historyStart: "0",
  }];
  const [open, , loads, drivers, initial, changed, unknown, same, twoState, fourState, equal, different] =
    callTraceMcp(dir, [
      ["wave_open", { path: waveform, backend: portBackend }],
      ["wave_design_attach", { waveform, path: path.join(dir, "simv.daidir") }],
      ["wave_trace_loads", { ...base, signal: "port_types_tb.data" }],
      ["wave_trace_drivers", { ...base, signal: "port_types_tb.result" }],
      at("legacy.q", "1"), at("result", "2"), at("result", "6"),
      at("dut.identical_i", "8"), at("dut.enables_i", "6"),
      at("dut.signed_i", "6"), at("dut.is_equal_i", "8"), at("dut.changed_i", "8"),
    ]);
  if (format === "fsdb")
    assert.equal(open.backend, portBackend === "verdi" ? "native-fsdb" : "rust-independent-fsdb");
  assert.deepEqual(drivers.signals.map(signal => signal.name),
    ["result", "op_o", "op_i", "middle", "q", "d", "data"]);
  for (const trace of [drivers, loads]) {
    assert(!trace.frontier.some(item => /Port|DesignSignal/.test(item.reason)));
    for (const name of ["d", "q"]) {
      const signal = trace.signals.find(signal => signal.name === name);
      assert.equal(signal.portRedeclarations.length, 1);
      assert.notEqual(signal.portRedeclarations[0].range.start.line, signal.declaration.range.start.line);
    }
  }
  const values = new Map(loads.assignments.filter(a => a.kind === "port" && a.value)
    .map(a => [loads.signals.find(s => s.id === a.targets[0]).name, a.value]));
  for (const [port, op] of Object.entries({
    is_zero_i: "equal", is_equal_i: "equal", different_i: "notEqual", identical_i: "caseEqual",
    changed_i: "caseNotEqual", less_i: "less", more_i: "greater", le_i: "lessEqual",
    ge_i: "greaterEqual", both_i: "and", either_i: "or",
  })) {
    assert.equal(values.get(port).op, "binary");
    assert.equal(values.get(port).args[0], op);
  }
  assert.deepEqual(values.get("slice_i").args.slice(1), [1, 0]);
  assert.deepEqual(values.get("op_i").args.slice(0, 3), [4, false, false]);
  assert.deepEqual(values.get("signed_i").args.slice(0, 3), [2, true, false]);
  assert.deepEqual(values.get("enables_i").args.slice(0, 3), [2, false, true]);
  assert.deepEqual(loads.signals.find(s => s.name === "enables_i").packedRange, [4, 5]);
  const nodes = trace => trace.context.temporalTrace.nodes;
  assert.deepEqual([initial, changed, unknown, same, twoState, fourState, equal, different].map(trace => nodes(trace)[0].value),
    ["0000", "0001", "00xz", "1", "00", "xz", "x", "0"]);
  for (const trace of [changed, unknown]) {
    const target = nodes(trace)[0];
    const ids = new Set(nodes(trace).filter(n => n.tick === target.tick && n.value === target.value).map(n => n.signal));
    assert(trace.signals.every(signal => ids.has(signal.id)));
  }
}

const generateParamsFixture = process.env.WAVE_TEST_VCS_GENERATE_PARAMS;
test("standalone MCP traces shared generated nets and split FSDB struct members through VCS KDB", {
  skip: !generateParamsFixture || process.env.WAVE_TEST_INDEPENDENT === "1",
  timeout: 60000,
}, () => {
  const fixture = path.resolve(generateParamsFixture);
  const waveform = path.join(fixture, "trace.fsdb");
  const top = "vcs_generate_params_tb";
  const options = { waveform, detail: "full", format: "mermaid", maxDepth: 16, maxSignals: 128, maxAssignments: 256 };
  const context = (name, tick) => ["wave_trace_context", {
    ...options, signal: top + "." + name, tick, historyStart: "0",
  }];
  const [, , full, shortened, loads, state, mode, bit, enable, inhibit, active, split, parameters] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform, backend: "verdi" }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
    context("full_valid", "3"),
    context("short_valid", "5"),
    ["wave_trace_loads", { ...options, signal: top + ".requests[3]" }],
    context("state", "2"),
    context("state.mode", "2"),
    context("state.mode[2]", "2"),
    context("state.enable", "1"),
    context("state.inhibit", "7"),
    context("active", "2"),
    ...["active", "full_valid"].map(name => ["wave_trace_drivers", {
      waveform, signal: top + "." + name, maxDepth: 1, followContinuations: 6,
    }]),
  ], 45000);
  assert.equal(split.staticCoverage.stops[0].waveformSignal, top + ".state");
  assert.equal(split.staticContinuationWalk.segments[0].signal, top + ".state");
  assert.equal(split.staticContinuationWalk.segments[0].trace.assignments.length, 4);
  const child = parameters.staticContinuationGraph.signals.find(s => s.name === "Child");
  assert(child.declarationOnly);
  assert.equal(parseInt(child.instanceParameterValue.bits, 2), 1);
  for (const [result, lastBranch] of [[full, "pair"], [shortened, "single"]]) {
    const writers = result.assignments.filter(a => a.generateIndices).sort((a, b) => a.targetRange[0] - b.targetRange[0]);
    assert.deepEqual(writers.map(a => a.targetRange), [[0, 0], [1, 1], [2, 2]]);
    assert.deepEqual(writers.map(a => a.instance.split(".").at(-1)), ["root", "pair", lastBranch]);
    const nodes = result.signals.filter(s => s.name === "nodes");
    assert.equal(nodes.length, 1);
    assert(writers.every(a => a.targets.includes(nodes[0].id)));
    assert(!result.staticCoverage.stops.some(({ reason }) => reason === "unresolvedGenerateBranch"));
    assert.equal(result.context.temporalTrace.nodes[0].value, "1");
    assert.match(result.temporalMermaid, /flowchart/);
  }
  const readers = loads.assignments.filter(a => a.generateIndices);
  assert.deepEqual(readers.map(a => a.targetRange).sort(), [[0, 0], [2, 2]]);
  assert(readers.every(a => a.instance.startsWith(top + ".full.tree.")));
  assert.equal(state.context.temporalTrace.nodes[0].value, "11000");
  assert.equal(state.context.waveformBindings[state.root + ":"], top + ".state");
  assert.deepEqual(mode.bitSelection.range, [3, 1]);
  assert.equal(mode.context.temporalTrace.nodes[0].value, "100");
  for (const [result, offset, member] of [[bit, 3, "mode[2]"], [enable, 4, "enable"], [inhibit, 0, "inhibit"]]) {
    assert.equal(result.bitSelection.bit, offset);
    assert.equal(result.context.temporalTrace.nodes[0].value, "1");
    assert.equal(result.context.waveformBindings[result.root + ":" + offset], top + ".state." + member);
  }
  const graph = active.context.temporalTrace;
  assert.deepEqual(graph.gaps, []);
  assert.equal(graph.nodes[0].value, "1");
  assert(graph.nodes.some(node => node.enumConstant && node.value === "100"));
  assert(graph.nodes.some(node => node.value === "11000" &&
    active.context.waveformBindings[node.signal + ":"] === top + ".state"));
});

const recordedSelectors = process.env.WAVE_TEST_VCS_RECORDED_SELECTORS;
test("standalone MCP replays recorded VCS shift and mux operands at a live commit", {
  skip: !recordedSelectors,
  timeout: 30000,
}, (t) => {
  const fixture = path.resolve(recordedSelectors);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-live-selectors-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const probe = path.join(fixture, "probe");
  const waveform = path.join(probe, "reference.vcd");
  const executionLog = path.join(probe, "sealed.jsonl");
  const recording = path.join(directory, "live.jsonl");
  const { sites } = JSON.parse(fs.readFileSync(path.join(probe, "generated/execution-probes.json")));
  const statement = sites.find(({ signal }) => signal === "q");
  assert.ok(statement);
  const events = fs.readFileSync(executionLog, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const evaluation = events.find(({ kind, signal }) => kind === "assignment-evaluated" && signal === "q");
  assert.equal(evaluation.operandValues.amount, "010");
  evaluation.operandValues.amount = "011";
  const changedLog = path.join(directory, "changed.jsonl");
  fs.writeFileSync(changedLog, events.map((event) => JSON.stringify(event)).join("\n") + "\n");

  const options = { waveform, executionLog, tick: "3", historyStart: "0", detail: "full", format: "mermaid" };
  const step = ["wave_live_control", { action: "stepClock", signal: "tb.clk", cycles: 2 }];
  const calls = [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_live_start", {
      backend: "vcs",
      program: path.join(probe, "simv"),
      cwd: directory,
      signals: ["clk", "a", "b", "amount", "choose", "q", "r"].map((name) => "tb." + name),
      recording,
    }],
    ["wave_live_control", {
      action: "setStatementBreakpoint", instance: "tb", statementId: statement.statementId,
      eventKind: "assignment-committed", timing: "simulator-commit",
    }],
    step,
    ["wave_live_trace", { ...options, signal: "tb.q[5]" }],
    ["wave_live_trace", { ...options, signal: "tb.r[3]" }],
    ["wave_live_trace", { ...options, signal: "tb.q[5]", executionLog: changedLog }],
    ["wave_live_status", {}],
    ["wave_live_control", { action: "clearBreakpoint" }],
    step,
  ];
  const child = spawnSync(process.execPath, [path.resolve(__dirname, "../dist/mcp-headless.js"), directory], {
    input: calls.map(([name, args], id) =>
      JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })
    ).join("\n") + "\n",
    encoding: "utf8",
    timeout: 25000,
  });
  assert.equal(child.status, 0, child.stderr || child.error);
  const responses = child.stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(responses.length, calls.length);
  const values = responses.map(({ id, result }, index) => {
    assert.equal(id, index);
    assert.equal(result.isError, undefined, result.content[0].text);
    return JSON.parse(result.content[0].text);
  });
  const [, , , , stopped, shift, mux, mismatch, afterQueries, , finished] = values;
  assert.equal(stopped.snapshot.tick, "3");
  assert.equal(stopped.breakEvent.ordinal, 5);
  assert.equal(stopped.breakEvent.timing, "simulator-commit");
  for (const [result, commit, ordinal, name, bits] of [
    [shift, 5, 2, "amount", "010"],
    [mux, 7, 3, "choose", "01"],
  ]) {
    assert.equal(result.executionReplayMatch.status, "matched");
    const root = result.context.temporalTrace.nodes[0];
    assert.equal(root.recordedWriter.commitOrdinal, commit);
    assert.equal(root.recordedWriter.evaluation.ordinal, ordinal);
    assert.equal(root.recordedWriter.evaluation.operandValues[name], bits);
    const range = name === "amount" ? "[2:0]" : "[1:0]";
    assert.ok(result.context.observations.some(({ waveformSignal }) => waveformSignal === "tb." + name + range));
    assert.ok(result.context.temporalTrace.nodes.some(({ signal, bit, tick }) =>
      result.signals.find(({ id }) => id === signal)?.name === "a" && bit === 4 && tick === "1"));
    assert.match(result.report, /matches recorded RHS/);
  }
  assert.equal(mismatch.executionReplayMatch.status, "eventSequenceDiffers");
  assert.equal(mismatch.context.temporalTrace.nodes[0].recordedWriter, undefined);
  assert.equal(afterQueries.snapshot.tick, "3");
  assert.equal(finished.state, "exited");
  assert.equal(fs.readFileSync(recording, "utf8"), fs.readFileSync(path.join(probe, "raw.jsonl"), "utf8"));
});

const fixedGuardFixture = process.env.WAVE_TEST_VCS_FIXED_GUARD;
test("standalone MCP traces a fixed-target NBA to the recorded branch entry", {
  skip: !fixedGuardFixture,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(fixedGuardFixture);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const request = {
    waveform,
    executionLog: path.join(fixture, "probe/sealed.jsonl"),
    signal: "fixed_guard_tb.q",
    historyStart: "0",
    detail: "full",
    format: "mermaid",
  };
  const [, , yes, no] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_trace_context", { ...request, tick: "5" }],
    ["wave_trace_context", { ...request, tick: "9" }],
  ]);
  for (const [result, commit, expected] of [[yes, 6, "1"], [no, 12, "0"]]) {
    const { nodes, edges } = result.context.temporalTrace;
    const target = nodes.findIndex(({ recordedWriter }) => recordedWriter?.commitOrdinal === commit);
    assert(target >= 0);
    const evaluation = nodes[target].recordedWriter.evaluation;
    assert.equal(evaluation.operandValues.select_a, "0");
    assert.deepEqual(Object.values(evaluation.guardEntryValues), [expected]);
    const sources = edges.filter(edge => edge.target === target && edge.controlSampleEvidence === "recordedBranchEntry");
    assert.deepEqual(sources.map(edge => nodes[edge.source].value), [expected]);
    assert.match(result.temporalMermaid, /matches recorded branch entry/);
    assert.match(result.report, /Recorded branch entry/);
  }
});

for (const { fixture: directory, top, commit, innerValue, innerCallback, innerEntry } of [
  {
    fixture: process.env.WAVE_TEST_VCS_NESTED_PACKED_GUARD,
    top: "nested_packed_guard_tb",
    commit: 7,
    innerValue: "1",
    innerCallback: 1,
    innerEntry: 3,
  },
  {
    fixture: process.env.WAVE_TEST_VCS_NESTED_PACKED_NBA_GUARD,
    top: "nested_packed_nba_guard_tb",
    commit: 9,
    innerValue: "x",
    innerCallback: 3,
    innerEntry: 5,
  },
]) test(`standalone MCP projects each nested packed guard in ${top} using its recorded entry`, {
  skip: !directory,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(directory);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const executionLog = path.join(fixture, "probe/covered.jsonl");
  const [, , result] = callTraceMcp(path.join(fixture, "workspace"), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_trace_context", {
      waveform, executionLog, signal: top + ".q", tick: "7",
      historyStart: "0", detail: "full", format: "mermaid",
    }],
  ]);
  const { nodes, edges } = result.context.temporalTrace;
  assert.equal(nodes[0].recordedWriter.commitOrdinal, commit);
  assert.deepEqual(nodes[0].recordedWriter.evaluation.operandValues, {
    req: "100", idx: "10",
  });
  const reads = edges.filter(edge => edge.target === 0 &&
    result.signals.find(({ id }) => id === nodes[edge.source].signal)?.name === "req");
  assert.deepEqual(reads.map(edge => {
    const source = nodes[edge.source];
    return [source.bit, source.tick, source.value, source.valueChangeOrdinal, edge.branchEntry];
  }).sort((left, right) => left[0] - right[0]), [
    [0, "2", "1", 0, { line: 12, column: 9, tick: "3", nextOrdinal: 1 }],
    [1, "4", innerValue, innerCallback, { line: 14, column: 11, tick: "5", nextOrdinal: innerEntry }],
  ]);
  assert.match(result.report, /matches recorded branch entry at L12:9#44; tick 3/);
  assert.match(result.report, /matches recorded branch entry at L14:11#44; tick 5/);
});

for (const { fixture: directory, top, commit, range, noTarget } of [
  {
    fixture: process.env.WAVE_TEST_VCS_GUARDED_INDEXED_NBA,
    top: "guarded_indexed_nba_tb",
    commit: 9,
    range: [2, 3],
  },
  {
    fixture: process.env.WAVE_TEST_VCS_GUARDED_INDEXED_BLOCKING,
    top: "guarded_indexed_blocking_tb",
    commit: 8,
    range: [2, 2],
    noTarget: true,
  },
]) test(`standalone MCP retains the recorded guards and target in ${top}`, {
  skip: !directory,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(directory);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const executionLog = path.join(fixture, "probe/covered.jsonl");
  const [, , result, execution] = callTraceMcp(path.join(fixture, "workspace"), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_trace_context", {
      waveform, executionLog, signal: top + ".q[2]",
      tick: "7", historyStart: "0", detail: "full", format: "mermaid",
    }],
    ...(noTarget ? [["wave_execution_trace", {
      waveform, executionLog, instance: top, signal: "q", tick: "8",
    }]] : []),
  ]);
  const { nodes, edges } = result.context.temporalTrace;
  assert.equal(nodes[0].recordedWriter.commitOrdinal, commit);
  assert.deepEqual(nodes[0].recordedWriter.targetRange, range);
  const reads = name => edges.filter(edge => edge.target === 0 &&
    result.signals.find(({ id }) => id === nodes[edge.source].signal)?.name === name);
  assert.deepEqual(reads("dest").map(edge => [
    edge.role, edge.packedIndexEvidence, nodes[edge.source].tick, nodes[edge.source].value,
  ]), [["index", "recordedTarget", "6", "10"]]);
  assert.deepEqual(reads("req").map(edge => [
    nodes[edge.source].bit, nodes[edge.source].tick, edge.branchEntry.tick,
  ]).sort((a, b) => a[0] - b[0]), [[0, "2", "3"], [1, "4", "5"]]);
  assert.match(result.temporalMermaid, /matches recorded packed target index/);
  if (noTarget) {
    const outcome = execution.events.find(event => event.kind === "assignment-no-target");
    assert.equal(outcome?.evaluationOrdinal, 10);
    const evaluation = execution.events.find(event => event.ordinal === outcome.evaluationOrdinal);
    assert.deepEqual(evaluation.guardEntryTicks, {
      g13_9_idx: "3", g13_9_req: "3", g15_11f_idx: "5", g15_11f_req: "5",
    });
    assert(!execution.events.some(event => event.kind === "assignment-committed"));
  }
});

const blockingPartFixture = process.env.WAVE_TEST_VCS_BLOCKING_PART;
test("standalone MCP traces clipped blocking part selects to the corresponding RHS bit", {
  skip: !blockingPartFixture,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(blockingPartFixture);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const executionLog = path.join(fixture, "probe/covered.jsonl");
  const instance = "blocking_part_select_tb";
  const options = { waveform, executionLog, historyStart: "0", detail: "full", format: "mermaid" };
  const [, , a, b, aWrites, bWrites] = callTraceMcp(path.join(fixture, "workspace"), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_trace_context", { ...options, signal: instance + ".a[3]", tick: "4" }],
    ["wave_trace_context", { ...options, signal: instance + ".b[0]", tick: "6" }],
    ["wave_execution_trace", { ...options, instance, signal: "a", tick: "12" }],
    ["wave_execution_trace", { ...options, instance, signal: "b", tick: "12" }],
  ]);
  for (const [result, commit, attempted, bit, base] of [
    [a, 9, [3, 4], 3, "0011"],
    [b, 13, [0, -1], 0, "0000"],
  ]) {
    const { nodes, edges } = result.context.temporalTrace;
    assert.equal(nodes[0].recordedWriter.commitOrdinal, commit);
    assert.deepEqual(nodes[0].recordedWriter.targetRange, [bit, bit]);
    assert.deepEqual(nodes[0].recordedWriter.attemptedTargetRange, attempted);
    const reads = name => edges.filter(edge => edge.target === 0 &&
      result.signals.find(({ id }) => id === nodes[edge.source].signal)?.name === name);
    assert.deepEqual(reads("d").map(({ source }) => nodes[source].bit), [1]);
    assert.deepEqual(reads("base").map(edge => [
      edge.packedIndexEvidence, nodes[edge.source].value,
    ]), [["recordedTarget", base]]);
  }
  for (const [result, noTarget, clipped, attempted] of [
    [aWrites, 22, 16, [-1, 0]], [bWrites, 24, 19, [4, 3]],
  ]) {
    assert.equal(result.events.find(event => event.ordinal === noTarget)?.kind, "assignment-no-target");
    const commit = result.events.find(event => event.ordinal === clipped);
    assert.equal(commit?.kind, "assignment-committed");
    assert.equal(commit.value, "0");
    assert.deepEqual(commit.attemptedTargetRange, attempted);
  }
});

const sameRangeFixture = process.env.WAVE_TEST_NBA_SAME_RANGE;
test("signal reports distinguish missing VCS outcomes and ordered Xcelium callbacks", {
  skip: !sameRangeFixture,
}, () => {
  const fixture = path.resolve(sameRangeFixture);
  const vcs = path.join(fixture, "probe/reference.vcd");
  const xcelium = path.join(fixture, "xcelium/live.vcd");
  const common = { signal: "same_range_tb.q[2]", tick: "4", historyStart: "0", detail: "full" };
  const [, , report, , , first, second] = callTraceMcp(path.join(fixture, "workspace"), [
    ["wave_open", { path: vcs }],
    ["wave_design_attach", { waveform: vcs, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_trace_signal", { ...common, waveform: vcs, executionLog: path.join(fixture, "probe/covered.jsonl") }],
    ["wave_open", { path: xcelium }],
    ["wave_design_attach", { waveform: xcelium, path: path.join(fixture, "original/same_range.tree.json") }],
    ...[1, 2].map(changeOrder => ["wave_trace_signal", {
      ...common, waveform: xcelium, executionLog: path.join(fixture, "xcelium/sealed.jsonl"),
      filelist: path.join(fixture, "original/sources.f"), changeOrder,
    }]),
  ]);
  const { summary } = report.timing;
  assert.equal(report.complete, false);
  assert.equal(summary.attribution, "incompleteExecution");
  assert.deepEqual(summary.writes.outcomes.map(entry => [
    entry.evaluation.ordinal, entry.evaluation.value, entry.ordinal, entry.kind, entry.selected,
  ]), [
    [6, "01", 9, "assignment-unobserved", false],
    [7, "11", 10, "assignment-unobserved", false],
    [8, "10", 11, "assignment-committed", false],
    [15, "00", 18, "assignment-unobserved", false],
    [16, "01", 19, "assignment-unobserved", false],
    [17, "10", 20, "assignment-committed", false],
  ]);
  assert.match(report.report, /Evaluation #15 .*assignment-unobserved #18/);
  for (const [response, ordinal] of [[first, 9], [second, 11]]) {
    const result = response.timing.summary;
    assert.equal(result.callbackOrdinal, ordinal);
    assert.equal(result.writes.comparisons[0].status, "valueChangesMatch");
    assert.deepEqual(result.writes.outcomes, []);
    assert(result.drivers.every(driver => !driver.commitOrdinals));
  }
});

const scheduledNbaFixture = process.env.WAVE_TEST_VCS_NBA_SCHEDULE;
test("VCS site tag readbacks survive live and offline trace without inventing intermediate commits", {
  skip: !scheduledNbaFixture,
}, () => {
  const base = path.resolve(scheduledNbaFixture);
  const instance = "same_range_tb";
  const cwd = path.join(base, "vcs-schedule");
  const waveform = path.join(cwd, "reference.vcd");
  const executionLog = path.join(cwd, "verified.jsonl");
  const query = { waveform, tick: "4", signal: `${instance}.q`, historyStart: "0", detail: "full" };
  const [, , map, execution, offline, , step, live, replay] = callTraceMcp(path.join(base, "workspace"), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(base, "original/simv.daidir") }],
    ["wave_execution_map", { waveform, instance, signal: "q", captureOperands: true, captureNbaSchedule: true }],
    ["wave_execution_trace", { waveform, instance, signal: "q", tick: "4", historyStart: "0", executionLog, format: "mermaid" }],
    ["wave_trace_signal", { ...query, executionLog }],
    ["wave_live_start", { backend: "vcs", program: path.join(cwd, "simv"), cwd,
      signals: ["q", "a", "b", "c", "done"].map(name => `${instance}.${name}`) }],
    ["wave_live_control", { action: "stepClock", signal: `${instance}.done`, cycles: 1 }],
    ["wave_trace_signal", { ...query, mode: "live" }],
    ["wave_trace_signal", { ...query, mode: "live", executionLog }],
    ["wave_live_stop", {}],
  ], 45000);
  assert.equal(map.captureNbaSchedule, true);
  assert.equal(step.snapshot.tick, "4");
  assert.equal(replay.timing.executionReplayMatch.status, "matched");
  assert.equal(execution.waveformMatch, "verified");
  assert.deepEqual(execution.coverage.gaps, ["unobservedCommit"]);
  assert.equal(execution.events.filter(event => event.kind === "nba-tag-observed").length, 6);
  assert.match(execution.mermaid, /e6 .*NBA site tag.* e9/);
  assert.match(execution.mermaid, /e9 .*next tag callback.* e13/);
  for (const response of [offline, live, replay]) {
    const summary = response.timing.summary;
    assert.equal(summary.attribution, "incompleteExecution");
    assert.equal(summary.change.tick, "2");
    assert.equal(response.complete, false);
    assert.deepEqual(summary.writes.outcomes.map(item => [
      item.site.line, item.evaluation.ordinal, item.scheduleTag.ordinal, item.scheduleTag.readback,
      item.scheduleTag.matchesRhs, item.ordinal, item.kind,
    ]), [
      [13, 6, 9, "10", false, 10, "assignment-unobserved"],
      [14, 7, 13, "10", false, 11, "assignment-unobserved"],
      [15, 8, 14, "10", true, 12, "assignment-committed"],
      [20, 19, 22, "10", false, 23, "assignment-unobserved"],
      [21, 20, 26, "10", false, 24, "assignment-unobserved"],
      [22, 21, 27, "10", true, 25, "assignment-committed"],
    ]);
    assert.match(response.report, /NBA site tag #13 .*Target readback `10`/);
    assert.equal(response.writeMermaidPages.length, 2);
    assert.deepEqual(response.writeMermaidPages, offline.writeMermaidPages);
    assert.match(response.writeMermaid, /tag9 .*later tag.* tag13/);
  }
});

const xceliumNbaFixture = process.env.WAVE_TEST_XCELIUM_NBA;
test("Xcelium NBA tags identify every same-slot bus and selected bit transition through MCP", {
  skip: !xceliumNbaFixture,
}, () => {
  const folder = path.resolve(xceliumNbaFixture);
  const waveform = path.join(folder, "live.vcd");
  const executionLog = path.join(folder, "verified.jsonl");
  // Each row identifies the signal, tick, change order, value, callback and original RTL line.
  const rows = [
    ["q", 2, 1, "1011", 9, 13], ["q", 2, 2, "1111", 11, 14], ["q", 2, 3, "1101", 13, 15],
    ["q", 4, 1, "1001", 20, 20], ["q", 4, 2, "1011", 22, 21], ["q", 4, 3, "1101", 24, 22],
    ["q[2]", 2, 1, "1", 11, 14], ["q[2]", 4, 1, "0", 20, 20], ["q[2]", 4, 2, "1", 24, 22],
    ["q[1]", 2, 1, "1", 9, 13], ["q[1]", 2, 2, "0", 13, 15],
    ["q[1]", 4, 1, "1", 22, 21], ["q[1]", 4, 2, "0", 24, 22],
  ];
  const [, , map, ...reports] = callTraceMcp(path.resolve(folder, "../workspace"), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.resolve(folder, "../original/same_range.tree.json") }],
    ["wave_execution_map", {
      waveform, signal: "q", instance: "same_range_tb", taggedNba: true,
      captureOperands: true, filelist: "../original/sources.f",
    }],
    ...rows.map(([signal, tick, changeOrder]) => ["wave_trace_signal", {
      waveform, executionLog, signal: `same_range_tb.${signal}`, tick: String(tick),
      changeOrder, historyStart: "0", detail: "full",
    }]),
  ]);
  assert.deepEqual(map.statements.map(site => site.source.line), [8, 13, 14, 15, 20, 21, 22]);
  reports.forEach(({ timing: { summary } }, index) => {
    const [, , , value, callback, line] = rows[index];
    assert.equal(summary.sourceMatch, "matched");
    assert.equal(summary.attribution, "recordedCommit");
    assert.equal(summary.change.value, value);
    assert.equal(summary.callbackOrdinal, callback);
    assert.equal(summary.writes.comparisons[0].status, "matched");
    assert.deepEqual(summary.drivers.filter(driver => driver.commitOrdinals?.length)
      .map(driver => [driver.location.line, ...driver.commitOrdinals]), [[line, callback + 1]]);
  });
});

const packedConcatFixture = process.env.WAVE_TEST_PACKED_CONCAT;
test("VCS and Xcelium preserve nested packed assignment sites and independent per-bit causes", {
  skip: !packedConcatFixture,
}, () => {
  const base = path.resolve(packedConcatFixture);
  const workspace = path.join(base, "workspace");
  const instance = "packed_concat_tb";
  const maps = [];
  for (const simulator of ["vcs", "xcelium"]) {
    const vcs = simulator === "vcs";
    const folder = fs.realpathSync(path.join(base, simulator));
    const waveform = path.join(folder, "live.vcd");
    const executionLog = path.join(folder, "verified.jsonl");
    const design = path.join(base, "original", vcs ? "simv.daidir" : "design.tree.json");
    // VCS notifies one bus change. Xcelium notifies the rightmost member first.
    const rows = [
      ["q", 2, "0100", 14, [17]],
      ["q[2]", 2, "1", 14, [17]],
      ["p", 2, "11", vcs ? 13 : 15, [vcs ? 16 : 18]],
      ["r", 2, "1", vcs ? 15 : 13, [vcs ? 18 : 16]],
      ...(vcs ? [["q", 4, "1110", 23, [25, 27]]] : [
        ["q", 4, "0110", 23, [26], 1], ["q", 4, "1110", 25, [28], 2],
      ]),
      ["q[3]", 4, "1", vcs ? 23 : 25, [vcs ? 25 : 28]],
      ["q[1]", 4, "1", 23, [vcs ? 27 : 26]],
      ["q", 5, "1110", undefined, vcs ? [31, 33] : [32, 34]],
      ["q[3]", 5, "1", undefined, [vcs ? 31 : 34]],
      ["q[1]", 5, "1", undefined, [vcs ? 33 : 32]],
      ...(vcs ? [["p", 7, "00", 38, [40, 42]]] : [
        ["p", 7, "10", 39, [42], 1], ["p", 7, "00", 41, [44], 2],
      ]),
      ["p[0]", 7, "0", vcs ? 38 : 41, [vcs ? 40 : 44]],
      ["p[1]", 7, "0", vcs ? 38 : 39, [42]],
      ["q", 7, "0xz0", vcs ? 39 : 40, [vcs ? 41 : 43]],
      ["q[1]", 7, "z", vcs ? 39 : 40, [vcs ? 41 : 43]],
      ["q[2]", 7, "x", vcs ? 39 : 40, [vcs ? 41 : 43]],
    ];
    const [, , q, p, r, loads, ...reports] = callTraceMcp(workspace, [
      ["wave_open", { path: waveform }],
      ["wave_design_attach", { waveform, path: design }],
      ...["q", "p", "r"].map(signal => ["wave_execution_map", {
        waveform, signal, instance, captureOperands: true, taggedNba: true,
        ...(!vcs && { filelist: "../original/sources.f" }),
      }]),
      ["wave_trace_loads", { waveform, signal: `${instance}.d` }],
      ...rows.map(([signal, tick, , , , changeOrder]) => ["wave_trace_signal", {
        waveform, executionLog, signal: `${instance}.${signal}`, tick: String(tick),
        historyStart: "0", detail: "full", changeOrder,
      }]),
    ], 60000);
    assert.deepEqual([q, p, r].map(map => map.statements.length), [7, 4, 4]);
    maps.push([q, p, r].map(map => map.statements));
    assert.equal(loads.assignments.length, 12);
    reports.forEach(({ timing: { summary } }, index) => {
      const [signal, tick, value, callback, commits] = rows[index];
      assert.equal(summary.sourceMatch, "matched");
      assert.equal(summary.attribution, tick === 5 ? "recordedSameValueWrite" : "recordedCommit");
      assert.equal(summary.callbackOrdinal, callback);
      assert.equal(summary.change.tick, String(tick === 5 ? 4 : tick));
      assert.equal(summary.change.value, value);
      const active = summary.drivers.filter(driver => driver.commitOrdinals?.length);
      assert.deepEqual(active.flatMap(driver => driver.commitOrdinals).sort(), commits);
      assert.deepEqual(summary.writes.outcomes.filter(write => write.selected).map(write => write.ordinal), commits);
      assert.ok(active.every(driver => driver.location.line === ({ 2: 15, 4: 18, 5: 20, 7: 23 })[tick]));
      if (vcs && tick === 4 && signal === "q") {
        assert.equal(summary.writes.comparisons[0].status, "packedChangesMatched");
        assert.deepEqual(active.map(driver => driver.contributors.map(source => source.signal)),
          [[`${instance}.d[4]`], [`${instance}.d[1]`]]);
      }
    });
  }
  assert.deepEqual(maps[0], maps[1]);
});

test("modport signal reports preserve a proven later bit after an ambiguous write in the same slot", {
  skip: !process.env.WAVE_TEST_VCS_MODPORT_MIXED || !process.env.WAVE_WORKBENCH_VIDE_PATH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_MODPORT_MIXED);
  const signal = "nested_tb.overlap.data";
  for (const format of ["vcd", "fsdb"]) {
    const waveform = path.join(fixture, "nested." + format);
    const options = {
      waveform, signal, tick: "4", historyStart: "0", followContinuations: 0,
      executionLog: path.join(fixture, `execution-${format}.jsonl`),
    };
    const [, , combined, first, second, bit2, bit3] = callTraceMcp(path.join(fixture, "workspace"), [
      ["wave_open", { path: waveform, backend: "independent" }],
      ["wave_design_attach", { waveform, path: path.join(fixture, "reference/simv.daidir") }],
      ...[{}, { changeOrder: 1 }, { changeOrder: 2 }, { signal: signal + "[2]" }, { signal: signal + "[3]" }]
        .map(selection => ["wave_trace_signal", { ...options, ...selection }]),
    ]);
    const overview = combined.timing.summary;
    assert.equal(overview.attribution, "multipleChanges");
    assert.equal(overview.changeCount, 2);
    assert(!overview.writes.outcomes.some(item => item.selected));
    const comparison = overview.writes.comparisons[0];
    assert.deepEqual(comparison.callbackOrdinals, [35, 43]);
    if (format === "fsdb") assert.equal(comparison.restoredFromCallbacks, true);
    for (const report of [first, bit2]) {
      const { summary } = report.timing;
      assert.equal(summary.attribution, "incompleteExecution");
      assert.equal(summary.callbackOrdinal, 35);
      assert(summary.writes.unobserved >= 2);
      assert(!summary.writes.outcomes.some(item => item.selected));
      assert.equal(report.complete, false);
    }
    for (const report of [second, bit3]) {
      const { summary } = report.timing;
      assert.equal(summary.attribution, "recordedCommit");
      assert.equal(summary.callbackOrdinal, 43);
      assert.deepEqual(summary.writes.outcomes.filter(item => item.selected)
        .map(item => [item.ordinal, item.evaluation.ordinal, item.valueChangeOrdinal, item.targetRange]),
      [[44, 40, 43, [3, 1]]]);
      assert(summary.drivers[0].contributors.some(input => input.signal === "nested_tb.writer2.d[6]"));
    }
  }
});

test("a projected signal report uses the last commit to the selected bit for the settled cursor", {
  skip: !process.env.WAVE_TEST_VCS_OVERLAP_REPORT,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_OVERLAP_REPORT);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const [, , first, second] = callTraceMcp(path.join(fixture, "workspace"), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ...[1, 2].map(changeOrder => ["wave_trace_signal", {
      waveform, signal: "overlap_write_tb.q[1]", tick: "2", historyStart: "0", changeOrder,
      executionLog: path.join(fixture, "probe/covered.jsonl"),
    }]),
  ]);
  for (const [response, committed, value] of [[first, 8, "1"], [second, 10, "0"]]) {
    const { summary } = response.timing;
    assert.equal(summary.attribution, "recordedCommit");
    assert.equal(summary.change.value, value);
    assert.equal(summary.cursorValue, "0");
    assert.equal(summary.cursorExecution.value, "0");
    assert.equal(summary.cursorExecution.ordinal, 10);
    assert.deepEqual(summary.writes.outcomes.map(event => event.ordinal), [8, 10]);
    assert.deepEqual(summary.writes.outcomes.filter(event => event.selected).map(event => event.ordinal), [committed]);
  }
});

test("standalone MCP preserves simulator evidence for same-range NBA writes", {
  skip: !sameRangeFixture,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(sameRangeFixture);
  const instance = "same_range_tb";
  const signal = instance + ".q[2]";
  const vcs = path.join(fixture, "probe/reference.vcd");
  const xcelium = path.join(fixture, "xcelium/live.vcd");
  const filelist = path.join(fixture, "original/sources.f");
  const vcsOptions = {
    waveform: vcs,
    executionLog: path.join(fixture, "probe/covered.jsonl"),
    historyStart: "0",
  };
  const xceliumOptions = {
    waveform: xcelium,
    executionLog: path.join(fixture, "xcelium/sealed.jsonl"),
    filelist,
    historyStart: "0",
  };
  const [, , execution, changed, held, , , first, second] = callTraceMcp(
    path.join(fixture, "workspace"),
    [
      ["wave_open", { path: vcs }],
      ["wave_design_attach", { waveform: vcs, path: path.join(fixture, "original/simv.daidir") }],
      ["wave_execution_trace", { ...vcsOptions, instance, signal: "q", tick: "4" }],
      ["wave_trace_context", { ...vcsOptions, signal, tick: "2" }],
      ["wave_trace_context", { ...vcsOptions, signal, tick: "4" }],
      ["wave_open", { path: xcelium }],
      ["wave_design_attach", {
        waveform: xcelium, path: path.join(fixture, "original/same_range.tree.json"),
      }],
      ["wave_trace_context", { ...xceliumOptions, signal, tick: "4", changeOrder: 1 }],
      ["wave_trace_context", { ...xceliumOptions, signal, tick: "4", changeOrder: 2 }],
    ],
  );
  assert.equal(execution.waveformMatch, "verified");
  assert.deepEqual(execution.coverage.gaps, ["unobservedCommit"]);
  for (const [result, tick, evaluationBase, values, waveformValues] of [
    [changed, "2", 6, ["01", "11", "10"], ["1"]],
    [held, "4", 15, ["00", "01", "10"], []],
  ]) {
    const events = execution.events.filter(event => event.tick === tick);
    const evaluations = events.filter(event => event.kind === "assignment-evaluated");
    assert.deepEqual(evaluations.map(event => [event.ordinal, event.value, event.targetRange]),
      values.map((value, offset) => [evaluationBase + offset, value, [2, 1]]));
    assert.deepEqual(events.filter(event => event.kind === "assignment-unobserved")
      .map(event => event.evaluationOrdinal), [evaluationBase, evaluationBase + 1]);
    const commits = events.filter(event => event.kind === "assignment-committed");
    assert.deepEqual(commits.map(event => [event.ordinal, event.evaluationOrdinal, event.value]),
      [[evaluationBase + 5, evaluationBase + 2, "10"]]);
    assert.deepEqual(events.filter(event => event.kind === "signal-value-changed")
      .map(event => event.value), tick === "2" ? ["1101"] : []);
    const transition = result.executionTransitions.find(event => event.tick === tick);
    assert.deepEqual(transition?.waveformValues, waveformValues);
    assert.deepEqual(transition?.commitOrdinals, [evaluationBase + 5]);
    assert.equal(transition?.status, "incomplete");
    assert(!result.context.temporalTrace.nodes.some(node => node.recordedWriter));
  }
  for (const [result, changeOrder, value, ordinal] of [[first, 1, "0", 9], [second, 2, "1", 11]]) {
    const { nodes, edges } = result.context.temporalTrace;
    const node = nodes[0];
    assert.deepEqual([node.tick, node.orderAtTick, node.value, node.valueChangeOrdinal],
      ["4", changeOrder, value, ordinal]);
    assert.equal(node.recordedWriter, undefined);
    const transition = result.executionTransitions.find(event => event.tick === "4");
    assert.equal(transition?.status, "valueChangesMatch");
    assert.deepEqual(transition?.recordedChangeValues, ["0", "1"]);
    assert.deepEqual(transition?.commitOrdinals, []);
    const inputs = edges.filter(edge => edge.target === 0);
    assert.equal(inputs.length, 3);
    assert(inputs.every(edge => edge.confidence === "possible"));
  }
});

const timedCaseFixture = process.env.WAVE_TEST_VCS_TIMED_CASE;
test("standalone MCP traces a delayed NBA through its earlier case entry", {
  skip: !timedCaseFixture,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(timedCaseFixture);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const request = {
    waveform,
    executionLog: path.join(fixture, "probe/sealed.jsonl"),
    signal: "timed_case_tb.q",
    tick: "8",
    detail: "full",
    format: "mermaid",
  };
  const [, , full, windowed] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_trace_context", { ...request, historyStart: "0" }],
    ["wave_trace_context", { ...request, historyStart: "7" }],
  ]);
  for (const [result, sourceTick, captured] of [[full, "2", false], [windowed, "5", true]]) {
    const { nodes, edges } = result.context.temporalTrace;
    const target = nodes.findIndex(({ recordedWriter }) => recordedWriter?.commitOrdinal === 8);
    assert(target >= 0);
    const { evaluation } = nodes[target].recordedWriter;
    assert.equal(evaluation.tick, "8");
    assert.deepEqual(Object.values(evaluation.guardEntryTicks), ["5"]);
    const branch = edges.find(edge => edge.target === target && edge.controlSampleEvidence === "recordedBranchEntry");
    assert(branch);
    assert.equal(nodes[branch.source].tick, sourceTick);
    assert.equal(!!nodes[branch.source].branchEntrySample, captured);
    assert.match(result.report, /Case L9:15 · sel = 1 @ 5/);
  }
});

const waitResumeFixture = process.env.WAVE_TEST_VCS_WAIT_RESUME;
test("standalone MCP distinguishes a case entry from a wait resume", {
  skip: !waitResumeFixture,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(waitResumeFixture);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const [, , result] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_trace_context", {
      waveform,
      executionLog: path.join(fixture, "probe/sealed.jsonl"),
      signal: "wait_resume_tb.q",
      tick: "9",
      historyStart: "0",
      detail: "full",
      format: "mermaid",
    }],
  ]);
  const { nodes, edges } = result.context.temporalTrace;
  const target = nodes.findIndex(({ recordedWriter }) => recordedWriter?.commitOrdinal === 8);
  assert(target >= 0);
  const sources = edges.filter(edge => edge.target === target);
  assert.equal(nodes[sources.find(edge => edge.controlSampleEvidence === "recordedBranchEntry").source].tick, "2");
  assert.equal(nodes[sources.find(edge => edge.controlSampleEvidence === "recordedWaitResume").source].tick, "9");
  assert.equal(nodes[sources.find(edge => edge.kind === "data").source].tick, "8");
  assert.match(result.report, /Case L10:15 · sel = 1 @ 5/);
  assert.match(result.report, /Wait resume L12:23 · ready = 1 @ 9/);
});

const standaloneWaitFixture = process.env.WAVE_TEST_VCS_STANDALONE_WAIT;
test("standalone MCP keeps the timestamp of an independent wait before an NBA", {
  skip: !standaloneWaitFixture,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(standaloneWaitFixture);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const [, , result] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_trace_context", {
      waveform,
      executionLog: path.join(fixture, "probe/sealed.jsonl"),
      signal: "standalone_wait_tb.q",
      tick: "10",
      historyStart: "0",
      detail: "full",
      format: "mermaid",
    }],
  ]);
  const { nodes, edges } = result.context.temporalTrace;
  const target = nodes.findIndex(({ recordedWriter }) => recordedWriter?.commitOrdinal === 8);
  assert(target >= 0);
  const sources = edges.filter(edge => edge.target === target);
  assert.equal(nodes[sources.find(edge => edge.controlSampleEvidence === "recordedWaitResume").source].tick, "7");
  assert.equal(nodes[sources.find(edge => edge.kind === "data").source].tick, "9");
  assert.match(result.report, /Wait resume L9:15 · ready = 1 @ 7/);
});

const compoundWaitFixture = process.env.WAVE_TEST_VCS_COMPOUND_WAIT;
test("standalone MCP traces recorded VCS compound wait operands at resume", {
  skip: !compoundWaitFixture,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(compoundWaitFixture);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const common = { waveform, executionLog: path.join(fixture, "probe/sealed.jsonl"), detail: "full", format: "mermaid" };
  const delayed = { ...common, signal: "compound_wait_tb.q", tick: "10" };
  const direct = { ...common, signal: "compound_wait_tb.q_direct", tick: "7" };
  const [, , ...results] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_trace_context", { ...delayed, historyStart: "0" }],
    ["wave_trace_context", { ...direct, historyStart: "0" }],
    ["wave_trace_context", { ...delayed, historyStart: "9" }],
  ]);
  for (const [index, result] of results.entries()) {
    const direct = index === 1;
    const short = index === 2;
    const { nodes, edges } = result.context.temporalTrace;
    const target = nodes.findIndex(({ recordedWriter }) => recordedWriter?.commitOrdinal === (direct ? 8 : 14));
    assert(target >= 0);
    const waits = edges.filter(edge => edge.target === target && edge.controlSampleEvidence === "recordedWaitResume");
    assert.deepEqual(waits.map(({ source }) => {
      const node = nodes[source];
      return [result.signals.find(({ id }) => id === node.signal).name, node.tick, node.value];
    }).sort(), [
      ["inhibit", "7", "0"], ["ready", short ? "7" : "6", "1"], ["rescue", short ? "7" : "0", "0"],
    ]);
    if (short) assert(waits.every(({ source }) => nodes[source].waitResumeSample));
    const causes = waits.filter(({ waitResumeCause }) => waitResumeCause === "uniqueObservedTransition");
    assert.deepEqual(causes.map(({ source }) => nodes[source].signal),
      short ? [] : [result.signals.find(({ name }) => name === "inhibit").id]);
    if (!short) {
      assert.match(result.temporalMermaid, /observed transition enabled wait/);
      assert.match(result.report, /inhibit\x60 became \x600\x60 at tick 7 and enabled the wait/);
    } else {
      assert.doesNotMatch(result.report, /## Observed changes that enabled a wait/);
    }
    const data = edges.find(edge => edge.target === target && edge.kind === "data");
    assert.equal(nodes[data.source].tick, direct ? "4" : "9");
    assert.match(result.report, new RegExp("Wait resume L" + (direct ? "17:23" : "9:15") + " · inhibit = 0 @ 7"));
    if (direct) assert.match(result.report, /Case L15:15 · select_path = 1 @ 5/);
  }
});

const compareWaitFixture = process.env.WAVE_TEST_VCS_COMPARE_WAIT;
test("standalone MCP traces a masked four-state comparison and signed threshold in a VCS wait", {
  skip: !compareWaitFixture,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(compareWaitFixture);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const executionLog = path.join(fixture, "probe/sealed.jsonl");
  const samples = [["q", "10", 15, "11:15", "9"], ["q_direct", "7", 9, "19:23", "4"]];
  const [, , ...results] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ...samples.map(([signal, tick]) => ["wave_trace_context", {
      waveform, executionLog, signal: "compare_wait_tb." + signal, tick,
      historyStart: "0", detail: "full", format: "mermaid",
    }]),
  ]);
  for (const [index, result] of results.entries()) {
    const [, , commit, location, dataTick] = samples[index];
    const { nodes, edges } = result.context.temporalTrace;
    const target = nodes.findIndex(({ recordedWriter }) => recordedWriter?.commitOrdinal === commit);
    assert(target >= 0);
    const uses = edges.filter(edge => edge.target === target);
    const causes = uses.filter(({ waitResumeCause }) => waitResumeCause === "uniqueObservedTransition");
    assert.equal(causes.length, 1);
    const source = nodes[causes[0].source];
    assert.equal(result.signals.find(({ id }) => id === source.signal).name, "status");
    assert.deepEqual([source.tick, source.value], ["7", "11x1"]);
    assert.equal(nodes[uses.find(edge => edge.kind === "data").source].tick, dataTick);
    assert(result.report.includes("Wait resume L" + location + " · balance = 1111 @ 7"));
    if (index === 1) assert.match(result.report, /Case L17:15 · select_path = 1 @ 5/);
  }
});

const lateContinuousFixture = process.env.WAVE_TEST_VCS_LATE_CONTINUOUS_CALLBACK;
test("standalone MCP excludes a VCS input callback after a continuous output change", {
  skip: !lateContinuousFixture,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(lateContinuousFixture);
  const waveform = path.join(fixture, "original/trace.vcd");
  const executionLog = path.join(fixture, "original/sealed.jsonl");
  const options = { waveform, signal: "late_continuous_callback_tb.q", tick: "5", historyStart: "0", detail: "full", format: "mermaid" };
  const [, , waveformOnly, recorded, summary] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_trace_context", options],
    ["wave_trace_context", { ...options, executionLog }],
    ["wave_trace_signal", { ...options, executionLog }],
  ]);
  const sources = result => {
    const { nodes, edges } = result.context.temporalTrace;
    return edges.filter(edge => edge.target === 0).map(edge => {
      const node = nodes[edge.source];
      return [result.signals.find(signal => signal.id === node.signal).name,
        node.bit, node.value, node.valueChangeOrdinal, edge.callbackOrder];
    });
  };
  assert(sources(waveformOnly).some(([name, bit, value]) => name === "b" && bit === 1 && value === "1"));
  assert.deepEqual(sources(recorded), [
    ["a", 1, "1", 0, "sourceBeforeTarget"],
    ["b", 1, "0", undefined, undefined],
  ]);
  assert.equal(recorded.context.temporalTrace.nodes[0].valueChangeOrdinal, 1);
  assert(waveformOnly.context.temporalTrace.edges.every(edge => !edge.continuousCause));
  const cause = recorded.context.temporalTrace.edges.filter(edge => edge.continuousCause);
  assert.equal(cause.length, 1);
  assert.equal(recorded.context.temporalTrace.nodes[cause[0].source].valueChangeOrdinal, 0);
  assert.deepEqual(cause[0].continuousCause, { sourceOrdinal: 0, targetOrdinal: 1 });
  assert.match(recorded.temporalMermaid, /callback 0 changed RHS before output callback 1/);
  assert.match(recorded.report, /callback 0 changed RHS before output callback 1/);
  assert.equal(summary.timing.summary.attribution, "orderedContinuousCause");
  assert.equal(summary.timing.summary.callbackOrdinal, 1);
  assert.match(summary.report, /input callback #0 changed the RHS before output callback #1/);
  assert.match(summary.mermaid, /callback #35;0 #8594; #35;1/);
  assert.match(summary.causalMermaid, /callback #35;0 #8594; #35;1/);
  assert(summary.evidencePaths.some(path => path.steps.some(step =>
    step.continuousCause?.sourceOrdinal === 0 && step.continuousCause.targetOrdinal === 1)));
});

for (const { fixture, captureWriter, stateOrdinal, commits, branchCommits } of [
  {
    fixture: process.env.WAVE_TEST_VCS_RV32A_READY,
    captureWriter: false,
    stateOrdinal: 135,
    commits: [[136, 131, 132], [174, 168, 169]],
  },
  {
    fixture: process.env.WAVE_TEST_VCS_RV32A_READY_WRITER,
    captureWriter: true,
    stateOrdinal: 167,
    commits: [[168, 163, 164, 162], [226, 220, 221, 219]],
  },
  {
    fixture: process.env.WAVE_TEST_VCS_RV32A_BRANCH,
    captureWriter: true,
    stateOrdinal: 199,
    commits: [[200, 195, 196, 194], [274, 260, 269, 259]],
    branchCommits: [187, 213],
  },
]) test("standalone MCP traces both RV32A commits to their observed ready callbacks" +
  (branchCommits ? " and arbiter branch entries" : captureWriter ? " and guarded bit writes" : ""), {
  skip: !fixture,
  timeout: branchCommits ? 45000 : 25000,
}, () => {
  const root = path.resolve(fixture);
  const build = path.join(root, "rebuild");
  const waveform = path.join(build, "rv32a_atomic_adapter.vcd");
  const executionLog = path.join(build, "covered.jsonl");
  const instance = "rv32a_atomic_adapter_tb.dut";
  const options = {
    waveform, executionLog, signal: instance + ".hart_q", historyStart: "365000",
    maxDepth: 5, detail: "full", format: "mermaid",
  };
  const [, , hart1, hart0, state, ...held] = callTraceMcp(path.join(root, "workspace"), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(build, "simv.daidir") }],
    ["wave_trace_context", { ...options, tick: "375000" }],
    ["wave_trace_context", { ...options, tick: "465000" }],
    ["wave_execution_trace", { waveform, executionLog, instance, signal: "state_q", tick: "375000" }],
    ...(branchCommits
      ? ["380000", "470000"].map(tick => ["wave_trace_context", { ...options, tick }])
      : []),
  ], branchCommits ? 40000 : undefined);
  for (const [index, result] of held.entries()) {
    const winner = 1 - index;
    const node = result.context.temporalTrace.nodes[0];
    assert.equal(node.tick, ["375000", "465000"][index]);
    assert.equal(node.value, String(winner));
    assert.equal(node.recordedWriter.commitOrdinal, commits[index][0]);
  }
  for (const [hart, result] of [[1, hart1], [0, hart0]]) {
    const [commit, readyOrdinal, captureOrdinal, readyCommit] = commits[1 - hart];
    const { nodes, edges } = result.context.temporalTrace;
    const name = node => result.signals.find(({ id }) => id === node.signal)?.name;
    assert.equal(nodes[0].recordedWriter.commitOrdinal, commit);
    const capture = edges.find(edge => edge.target === 0 && name(nodes[edge.source]) === "capture_atomic");
    assert.ok(capture);
    const causes = edges.filter(edge => edge.target === capture.source && edge.continuousCause);
    assert.equal(causes.length, 1);
    const [cause] = causes;
    assert.equal(name(nodes[cause.source]), "atomic_req_ready_o");
    assert.equal(nodes[cause.source].bit, hart);
    assert.deepEqual(cause.continuousCause, { sourceOrdinal: readyOrdinal, targetOrdinal: captureOrdinal });
    if (captureWriter) {
      const writer = nodes[cause.source].recordedWriter;
      assert.equal(writer.commitOrdinal, readyCommit);
      assert.deepEqual(writer.targetRange, [hart, hart]);
      assert.deepEqual(writer.evaluation.operandValues, {
        state_q: "0000", StIdle: "0000", init_busy_i: "0", selected_valid: "1",
      });
      assert.ok(edges.some(edge => edge.target === cause.source &&
        edge.controlSampleEvidence === "recordedEvaluation" &&
        name(nodes[edge.source]) === "state_q"));
    }
    if (branchCommits) {
      const data = edges.find(edge => edge.target === 0 && name(nodes[edge.source]) === "selected_hart");
      const selected = nodes[data.source];
      assert.equal(selected.tick, hart ? "370000" : "455000");
      assert.equal(selected.recordedWriter.commitOrdinal, hart ? 189 : 268);
      assert.equal(selected.value, String(hart));
      const branchEdge = edges.find(edge => edge.target === cause.source &&
        name(nodes[edge.source]) === "selected_valid");
      assert.ok(branchEdge);
      const branch = nodes[branchEdge.source];
      assert.equal(branch.recordedWriter.commitOrdinal, branchCommits[1 - hart]);
      assert.equal(branch.tick, hart ? "370000" : "380000");
      const controls = edges.filter(edge => edge.target === branchEdge.source &&
        edge.controlSampleEvidence === "recordedBranchEntry");
      const request = controls.filter(edge => name(nodes[edge.source]) === "atomic_req_valid_i");
      assert.deepEqual(request.map(({ source }) => [nodes[source].bit, nodes[source].tick]),
        [[hart, "370000"]]);
      const index = controls.find(edge => edge.role === "index" && name(nodes[edge.source]) === "idx");
      assert.ok(index);
      assert.equal(BigInt("0b" + nodes[index.source].value), BigInt(hart));
    }
  }
  assert(state.events.some(event =>
    event.kind === "signal-value-changed" && event.ordinal === stateOrdinal && event.value === "0001"));
});

const orderedWaitFixture = process.env.WAVE_TEST_VCS_ORDERED_WAIT;
const repeatedWaitFixture = process.env.WAVE_TEST_VCS_REPEATED_WAIT;
test("standalone MCP resolves a VCS wait from ordered callbacks in the same tick", {
  skip: !orderedWaitFixture,
  timeout: 25000,
}, () => checkOrderedWait(orderedWaitFixture, "ordered_wait_tb", [14, 8]));
test("standalone MCP locates the exact VCS wait callback after repeated same-value changes", {
  skip: !repeatedWaitFixture,
  timeout: 25000,
}, () => checkOrderedWait(repeatedWaitFixture, "repeated_wait_tb", [16, 10]));

const pulsedWaitFixture = process.env.WAVE_TEST_VCS_PULSED_WAIT;
test("standalone MCP uses the VCS wait resume ordinal when the condition is true twice", {
  skip: !pulsedWaitFixture,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(pulsedWaitFixture);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const executionLog = path.join(fixture, "probe/sealed.jsonl");
  const [, , ...results] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ...[["q", "10"], ["q_direct", "7"]].map(([signal, tick]) => ["wave_trace_context", {
      waveform, executionLog, signal: "pulsed_wait_tb." + signal, tick,
      historyStart: "0", detail: "full", format: "mermaid",
    }]),
  ]);
  for (const [index, result] of results.entries()) {
    const { nodes, edges } = result.context.temporalTrace;
    const target = nodes.findIndex(({ recordedWriter }) => recordedWriter?.commitOrdinal === (index ? 10 : 16));
    assert(target >= 0);
    const recorded = nodes[target].recordedWriter.evaluation.guardEntryNextOrdinals;
    assert.equal(recorded[index ? "p17_23_inhibit" : "p9_15_inhibit"], 6);
    const causes = edges.filter(edge => edge.target === target && edge.waitResumeCause);
    assert.equal(causes.length, 1);
    assert.equal(causes[0].waitResumeCallbackOrdinal, 5);
    const { signal, tick, value, orderAtTick } = nodes[causes[0].source];
    assert.equal(result.signals.find(({ id }) => id === signal).name, "inhibit");
    assert.deepEqual([tick, value, orderAtTick], ["7", "0", 1]);
    assert.match(result.report, /at tick 7 \(recorded callback 5\) and enabled the wait/);
  }
});

const waitDriverFixture = process.env.WAVE_TEST_VCS_WAIT_DRIVER;
test("standalone MCP follows the exact VCS wait cause through its blocking writer", {
  skip: !waitDriverFixture,
  timeout: 25000,
}, () => {
  const fixture = path.resolve(waitDriverFixture);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const executionLog = path.join(fixture, "probe/sealed.jsonl");
  const [, , result] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ["wave_trace_context", { waveform, executionLog, signal: "wait_driver_tb.q", tick: "10", historyStart: "0", detail: "full" }],
  ]);
  const { nodes, edges } = result.context.temporalTrace;
  const target = nodes.findIndex(({ recordedWriter }) => recordedWriter?.commitOrdinal === 21);
  assert(target >= 0);
  const cause = edges.find(edge => edge.target === target && edge.waitResumeCallbackOrdinal === 7);
  assert(cause);
  const driver = nodes[cause.source];
  assert.equal(driver.valueChangeOrdinal, 7);
  assert.equal(driver.recordedWriter.commitOrdinal, 8);
  assert.equal(result.assignments[driver.recordedWriter.assignment].location.range.start.line + 1, 33);
  const data = edges.find(edge => edge.target === cause.source && edge.kind === "data");
  assert.equal(nodes[data.source].tick, "3");
  assert.equal(result.signals.find(({ id }) => id === nodes[data.source].signal).name, "trigger_value");
});

function checkOrderedWait(directory, top, commits) {
  const repeated = top === "repeated_wait_tb";
  const fixture = path.resolve(directory);
  const waveform = path.join(fixture, "probe/reference.vcd");
  const executionLog = path.join(fixture, "probe/sealed.jsonl");
  const [, , ...results] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "original/simv.daidir") }],
    ...[["q", "10"], ["q_direct", "7"]].map(([signal, tick]) => ["wave_trace_context", {
      waveform, executionLog, signal: top + "." + signal, tick,
      historyStart: "0", detail: "full", format: "mermaid",
    }]),
  ]);
  for (const [index, result] of results.entries()) {
    const { nodes, edges } = result.context.temporalTrace;
    const target = nodes.findIndex(({ recordedWriter }) => recordedWriter?.commitOrdinal === commits[index]);
    assert(target >= 0);
    const cause = edges.filter(edge => edge.target === target && edge.waitResumeCause);
    assert.equal(cause.length, 1);
    assert.equal(cause[0].waitResumeCause, "orderedCallbacks");
    const ordinal = repeated ? 7 : 5;
    assert.equal(cause[0].waitResumeCallbackOrdinal, ordinal);
    const { signal, tick, value, orderAtTick } = nodes[cause[0].source];
    assert.equal(result.signals.find(({ id }) => id === signal).name, repeated ? "ready" : "inhibit");
    assert.deepEqual([tick, value, orderAtTick], repeated ? ["7", "1", 3] : ["7", "0", undefined]);
    if (repeated) assert(edges.some(edge => {
      const source = nodes[edge.source];
      return edge.target === target && !edge.waitResumeCause && source.signal === signal &&
        source.tick === tick && source.value === value && source.orderAtTick === 1;
    }));
    assert(result.report.includes("at tick 7 (recorded callback " + ordinal + ") and enabled the wait"));
  }
}

for (const format of ["vcd", "fst"]) {
  test(`Verilator ${format} traces an HDL memory word through the image and a subsequent byte write`, {
    skip: process.env.WAVE_TEST_VERILATOR_MEMORY_IMAGE !== "1",
    timeout: 180000,
  }, t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "wave-memory-image-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const top = "x_memory_image_tb";
    const source = `${top}.sv`;
    const waveform = path.join(cwd, "trace." + format);
    const tree = `V${top}.tree.json`;
    const meta = `V${top}.tree.meta.json`;
    const program = `obj_dir/V${top}`;
    const image = path.join(cwd, "boot.hex");
    const fixture = fs.readFileSync(path.join(__dirname, "fixtures/trace", source), "utf8");
    fs.writeFileSync(path.join(cwd, source), fixture
      .replace('$fsdbDumpfile("trace.fsdb")', `$dumpfile("trace.${format}")`)
      .replace('$fsdbDumpvars(0, x_memory_image_tb, "+all")', "$dumpvars(0, x_memory_image_tb)"));
    fs.writeFileSync(image, "00000013\n00000013\n00000013\n00000293\n00000124\n");
    const verilator = process.env.WAVE_WORKBENCH_VERILATOR_PATH || "verilator";
    const flags = ["--timing", "--top-module", top, "--trace-max-array", "256",
      "--trace-structs", "--trace-" + format, source];
    const options = { cwd, timeout: 90000, maxBuffer: 16 * 1024 * 1024 };
    execFileSync(verilator, ["--json-only", "--json-only-output", tree,
      "--json-only-meta-output", meta, ...flags], options);
    execFileSync(verilator, ["--binary", "-j", "4", "-CFLAGS", "-std=c++20",
      "-LDFLAGS", "-pthread", ...flags], options);
    const hash = file => createHash("sha256").update(fs.readFileSync(path.join(cwd, file))).digest("hex");
    fs.writeFileSync(path.join(cwd, "template.json"), JSON.stringify({
      schemaVersion: 1, format: "wave-workbench-build", roots: [source],
      top_modules: [top], include_dirs: [], defines: [], files_complete: true,
      files: [{ path: source, sha256: hash(source) }], harnessSha256: hash(program),
      verilatorArtifacts: { treeSha256: hash(tree), metadataSha256: hash(meta) },
    }));
    execFileSync(process.execPath, [path.resolve(__dirname, "../scripts/record-trace-run.mjs"),
      "--manifest", "template.json", "--waveform", waveform, "--input", image,
      "--", program, "+image=" + image], options);
    const request = (name, tick) => ({
      signal: top + "." + name, tick, waveform, historyStart: "0", maxDepth: 8, maxSignals: 96,
    });
    const bit = request("mem[35][9]", "0");
    const auto = { ...bit, detail: "full", format: "mermaid" };
    const [, , , view, shown, report, tcl, whole, read, written, reread] = callTraceMcp(cwd, [
      ["wave_open", { path: waveform }],
      ["wave_design_attach", { waveform, path: path.join(cwd, tree) }],
      ["wave_view", { waveform, action: "add", signals: [bit.signal] }],
      ["wave_view", { waveform, action: "snapshot" }],
      ["wave_present_trace", { ...bit, apply: true }],
      ["wave_trace_signal", auto],
      ["wave_tcl", { waveform, script: `waveTool wave_trace_signal {${JSON.stringify(auto)}}` }],
      ...[["mem[35]", "0"], ["idata[9]", "1"], ["mem[35][9]", "5"], ["idata[15]", "7"]]
        .map(([name, tick]) => ["wave_trace_context", { ...request(name, tick), detail: "full" }]),
    ]);
    const scope = format === "fst" ? `${top}.mem` : top;
    assert.equal(view.chosen[0].scope, scope);
    assert.equal(view.chosen[0].bitOffset, 9);
    const { graph, locations } = shown.schematic;
    const root = graph.nodes.find(node => node.id === graph.root);
    assert.deepEqual([root.instance, root.signal, root.waveformSignal],
      [top, bit.signal, `${scope}.mem[35][9]`]);
    const origin = graph.nodes.find(node => node.label === "boot.hex L4");
    assert.equal(new Map(locations).get(origin.id).range.start.line, 3);
    assert.match(report.causalMermaid, /boot.hex/);
    assert.equal(JSON.parse(tcl.result).causalMermaid, report.causalMermaid);
    const sources = reply => reply.context.temporalTrace.nodes.flatMap(node => node.memorySources ?? []);
    for (const result of [whole, read]) {
      assert.equal(result.context.sourceMatch, "matched");
      assert.deepEqual(sources(result).map(({ word }) => [word.index, word.line, word.comparison]),
        [[35, 4, "match"]]);
    }
    for (const result of [written, reread]) assert.deepEqual(sources(result), []);
    assert.equal(written.context.temporalTrace.nodes[0].value, "0");
    assert.equal(reread.context.temporalTrace.nodes[0].value, "1");
  });
}

const anonymousLoop = process.env.WAVE_TEST_VCS_ANONYMOUS_LOOP;
const verilatorLoop = process.env.WAVE_TEST_VERILATOR_ANONYMOUS_LOOP;
const verilatorInlineLoop = process.env.WAVE_TEST_VERILATOR_INLINE_LOOP;
test("standalone MCP specializes anonymous generate iterations in VCS FSDB and VCD", {
  skip: !anonymousLoop,
  timeout: 45000,
}, () => checkAnonymousLoop(path.resolve(anonymousLoop), false));
test("standalone MCP specializes anonymous generate iterations in Verilator VCD and FST", {
  skip: !verilatorLoop,
  timeout: 45000,
}, () => checkAnonymousLoop(path.resolve(verilatorLoop), true));
test("standalone MCP specializes single-statement Verilator generate branches inside a loop", {
  skip: !verilatorInlineLoop,
  timeout: 45000,
}, () => checkAnonymousLoop(path.resolve(verilatorInlineLoop), true));

function checkAnonymousLoop(fixture, verilator) {
  const top = "anonymous_generate_loop_tb";
  for (const extension of verilator ? ["vcd", "fst"] : ["fsdb", "vcd"]) {
    const directory = verilator && extension === "fst" ? path.join(fixture, "fst") : fixture;
    const waveform = path.join(directory, "anonymous_generate_loop." + extension);
    const options = {
      waveform,
      filelist: path.join(directory, "sources.f"),
      detail: "full",
      format: "mermaid",
    };
    const backend = verilator || process.env.WAVE_TEST_INDEPENDENT ? "independent" : "verdi";
    const design = verilator ? "anonymous_generate_loop.tree.json" : "simv.daidir";
    const calls = [
      ["wave_open", { path: waveform, backend }],
      ["wave_design_attach", { waveform, path: path.join(directory, design) }],
      ...[[0, "5"], [1, "6"], [2, "5"]].map(([bit, tick]) => [
        "wave_trace_context",
        { ...options, signal: top + `.result_bus[${bit}]`, tick, historyStart: "0" },
      ]),
      ["wave_trace_context", {
        ...options, signal: top + ".genblk1[-1].result_value", tick: "5", historyStart: "0",
      }],
      ...["src_a", "src_b"].map((name) => [
        "wave_trace_loads", { ...options, signal: top + "." + name },
      ]),
    ];
    const values = callTraceMcp(fixture, calls);
    const traces = values.slice(2, 5);
    for (const [bit, trace] of traces.entries()) {
      const iteration = bit - 1;
      const inputName = iteration === 0 ? "src_b" : "src_a";
      const scope = top + `.genblk1[${iteration}]`;
      assert.deepEqual(
        trace.assignments.filter((assignment) => assignment.targets.includes(trace.root))
          .map(({ instance, generateIndices, targetRange }) => ({ instance, generateIndices, targetRange })),
        [{ instance: scope, generateIndices: { index: iteration }, targetRange: [bit, bit] }],
      );
      const actual = trace.context.temporalTrace.nodes.map(({ signal }) =>
        trace.signals.find(({ id }) => id === signal));
      assert.ok(actual.some(({ instance, name }) => instance === top && name === inputName));
      assert.ok(actual.some(({ instance, name }) => instance === scope && name === "result_value"));
      assert.ok(actual.some(({ instance, name }) => instance === scope && name === "intermediate"));
      assert.ok(!trace.staticCoverage.stops.some(({ reason }) => reason === "unresolvedGenerateBranch"));
      assert.match(trace.temporalMermaid, /flowchart/);
    }
    const local = values[5];
    const root = local.signals.find(({ id }) => id === local.root);
    assert.equal(root.instance, top + ".genblk1[-1]");
    assert.equal(root.name, "result_value");
    for (const [trace, expectedBits] of [[values[6], [0, 2]], [values[7], [1]]]) {
      assert.deepEqual(trace.assignments.flatMap(({ targetRange }) => targetRange ? [targetRange[0]] : []), expectedBits);
      assert.ok(!trace.staticCoverage.stops.some(({ reason }) => reason === "unresolvedGenerateBranch"));
    }
  }
}

const uvmTransactions = process.env.WAVE_TEST_VCS_UVM_TRANSACTIONS;
const tlulComparisons = process.env.WAVE_TEST_VCS_TLUL_COMPARE;
const traceXFixture = process.env.WAVE_TEST_VCS_TRACE_X_BATCH;
const xPessimismFixture = process.env.WAVE_TEST_VCS_X_PESSIMISM;
const xRecordedFixture = process.env.WAVE_TEST_VCS_X_RECORDED;
const xGuardedFixture = process.env.WAVE_TEST_VCS_X_GUARDED;
const xWaitFixture = process.env.WAVE_TEST_VCS_X_WAIT;
const xCaseFixture = process.env.WAVE_TEST_VCS_X_CASE;
const xCasezFixture = process.env.WAVE_TEST_VCS_X_CASEZ;
const xCaseInsideFixture = process.env.WAVE_TEST_VCS_X_CASE_INSIDE;
const xCaseDynamicFixture = process.env.WAVE_TEST_VCS_X_CASE_DYNAMIC;
const xCaseCrossTickFixture = process.env.WAVE_TEST_VCS_X_CASE_CROSS_TICK;
const xPartialWriteFixture = process.env.WAVE_TEST_VCS_X_PARTIAL_WRITE;
const xIndexedWriteFixture = process.env.WAVE_TEST_VCS_X_INDEXED_WRITE;
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_OBSERVATION],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_OBSERVATION],
]) {
  test(simulator + " clock crossing observations follow the sampled branch and retain the destination tick", {
    skip: !fixture,
  }, () => {
    const destination = "clock_observation_tb.capture_q";
    const query = tick => ["wave_clock_domains", { observation: { destination, tick } }];
    const [, reset, left, held, right, sameValue, afterSample] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], query("5"), query("15"), query("16"), query("25"), query("45"), query("46"),
    ]);
    const statuses = report => Object.fromEntries(report.observation.crossings.map(crossing =>
      [crossing.source.split(".").at(-1), crossing.status]));
    assert.deepEqual(statuses(reset), { left_q: "unobserved", right_q: "unobserved" });
    assert.deepEqual(statuses(left), { left_q: "consistentWithObservations", right_q: "unobserved" });
    assert.deepEqual(held.observation.destinationPoint, left.observation.destinationPoint);
    assert.equal(held.observation.observationTick, "16");
    const witness = left.observation.crossings.find(crossing => crossing.source.endsWith(".left_q")).witness;
    assert.deepEqual(witness.map(({ tick, value }) => [tick, value]), [["6", "1"], ["15", "1"]]);
    assert.deepEqual(statuses(right), { left_q: "unobserved", right_q: "consistentWithObservations" });
    assert.deepEqual(statuses(sameValue), { left_q: "possible", right_q: "unobserved" });
    assert.deepEqual(
      [sameValue.observation.destinationPoint.tick, sameValue.observation.destinationPoint.value,
        sameValue.observation.destinationPoint.sampling],
      ["45", "1", "inferredClockEdge"],
    );
    assert.equal(sameValue.observation.destinationPoint.commitOrdinal, undefined);
    assert.equal(afterSample.observation.destinationPoint.tick, "35");
    assert.equal(afterSample.observation.destinationPoint.sampling, "waveformChange");
    assert.deepEqual(new Set(left.crossings.map(({ source }) => source)), new Set([
      "clock_observation_tb.left_q", "clock_observation_tb.right_q",
    ]));
  });
}
const clockObservationRecording = process.env.WAVE_TEST_VCS_CLOCK_OBSERVATION_RECORDING;
test("VCS clock crossing observations distinguish a recorded same-value commit from a clock inference", {
  skip: !clockObservationRecording,
}, () => {
  const destination = "clock_observation_tb.capture_q";
  const query = tick => ["wave_clock_domains", { observation: { destination, tick, executionLog: "sealed.jsonl" } }];
  const [, atEdge, afterEdge] = callTraceMcp(path.resolve(clockObservationRecording), [
    ["wave_open", { path: "run.waveproj" }], query("45"), query("46"),
  ]);
  assert.equal(atEdge.observation.destinationPoint.tick, "45");
  assert.equal(atEdge.observation.destinationPoint.sampling, "recordedSameValueWrite");
  assert.ok(Number.isSafeInteger(atEdge.observation.destinationPoint.commitOrdinal));
  assert.equal(atEdge.observation.recordedWrite.commitOrdinal, atEdge.observation.destinationPoint.commitOrdinal);
  assert.equal(atEdge.observation.recordedWrite.evaluationTick, "45");
  assert.equal(atEdge.observation.recordedWrite.location.range.start.line + 1, 20);
  assert.deepEqual(afterEdge.observation.destinationPoint, atEdge.observation.destinationPoint);
  assert.deepEqual(afterEdge.observation.recordedWrite, atEdge.observation.recordedWrite);
  assert.equal(atEdge.observation.crossings.find(crossing =>
    crossing.source === "clock_observation_tb.left_q").witness[0].value, "1");
});

const recordedClockWrites = process.env.WAVE_TEST_VCS_CLOCK_RECORDED_WRITES;
test("VCS clock crossing observations select individual same-tick same-value commits", {
  skip: !recordedClockWrites,
}, () => {
  const scope = "clock_recorded_writes_tb.";
  const destination = scope + "capture_q";
  const query = options => ["wave_clock_domains", {
    observation: { destination, tick: "14", executionLog: "sealed.jsonl", ...options },
  }];
  const [, automatic, left, right, after, waveformOnly, otherSource] = callTraceMcp(path.resolve(recordedClockWrites), [
    ["wave_open", { path: "run.waveproj" }],
    query(), query({ commitOrdinal: 6 }), query({ commitOrdinal: 8 }),
    query({ tick: "15", commitOrdinal: 6 }), query({ executionLog: undefined }),
    query({ source: scope + "left_q", commitOrdinal: 8 }),
  ]).map(result => result.observation);
  const writes = automatic.recordedWrites.map(write => [
    write.commitOrdinal, write.evaluationOrdinal, write.location.range.start.line + 1,
    write.captureClock.clock, write.captureClock.edge,
  ]);
  assert.deepEqual(writes, [[6, 5, 12, scope + "capture_a", "rising"], [8, 7, 13, scope + "capture_b", "rising"]]);
  assert.deepEqual(automatic.recordedWrite, right.recordedWrite);
  assert.deepEqual(after.destinationPoint, left.destinationPoint);
  for (const [observation, ordinal, source, clock] of [
    [left, 6, "left_q", "capture_a"], [right, 8, "right_q", "capture_b"],
  ]) {
    const point = observation.destinationPoint;
    assert.deepEqual([point.tick, point.value, point.sampling, point.commitOrdinal],
      ["14", "1", "recordedSameValueWrite", ordinal]);
    assert.equal(observation.recordedWrite.commitOrdinal, ordinal);
    const observed = observation.crossings.filter(crossing => crossing.status !== "unobserved");
    assert.equal(observed.length, 1);
    assert.equal(observed[0].source, scope + source);
    assert.equal(observed[0].to, scope + clock + ":rising");
    assert.deepEqual(observed[0].witness.map(node => [node.signal, node.tick, node.value]),
      [[scope + source, "1", "1"], [destination, "14", "1"]]);
  }
  assert.equal(waveformOnly.recordedWrites, undefined);
  assert.equal(waveformOnly.destinationPoint.tick, "4");
  assert.ok(otherSource.crossings.every(crossing => crossing.status === "unobserved"));
});

const recordedPackedReads = process.env.WAVE_TEST_VCS_CLOCK_RECORDED_PACKED_READS;
test("VCS records dynamic packed operands for individual same-value commits", {
  skip: !recordedPackedReads,
}, () => {
  const instance = "clock_recorded_packed_reads_tb";
  const destination = instance + ".capture_q";
  const query = commitOrdinal => ["wave_clock_domains", {
    observation: { destination, tick: "14", executionLog: "sealed-covered.jsonl", commitOrdinal },
  }];
  const [, mapping, automatic, first, second] = callTraceMcp(path.resolve(recordedPackedReads), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_execution_map", { instance, signal: "capture_q", captureOperands: true }],
    query(), query(11), query(13),
  ]);
  assert.deepEqual(mapping.statements.map(({ sampleOperands }) => sampleOperands),
    [["grid", "row"], ["grid", "row"]]);
  const writes = automatic.observation.recordedWrites;
  assert.deepEqual(writes.map(({ commitOrdinal, evaluationOrdinal }) => [commitOrdinal, evaluationOrdinal]),
    [[11, 8], [13, 12]]);
  assert.equal(automatic.observation.recordedWrite.commitOrdinal, 13);
  for (const [result, clock, source, coordinates] of [
    [first, "capture_a", "right_q", [0, 2]],
    [second, "capture_b", "left_q", [1, 1]],
  ]) {
    const { destinationPoint, recordedWrite, crossings } = result.observation;
    assert.equal(destinationPoint.sampling, "recordedSameValueWrite");
    assert.equal(destinationPoint.value, "1");
    assert.equal(recordedWrite.captureClock.clock, instance + "." + clock);
    const selected = crossings.filter(crossing => crossing.status !== "unobserved");
    assert.deepEqual(selected.map(({ source }) => source), [instance + "." + source]);
    assert.deepEqual(selected[0].witness.find(point => point.signal === instance + ".grid").coordinates, coordinates);
  }
});

const recordedPackedParts = process.env.WAVE_TEST_VCS_CLOCK_RECORDED_PACKED_PARTS;
test("VCS records both directions of a dynamic packed part read per commit and HDL bit", {
  skip: !recordedPackedParts,
}, () => {
  const scope = "clock_recorded_packed_parts_tb.";
  const cases = [
    { commit: 12, clock: "capture_a", source: "right_q", coordinates: [[0, 1], [0, 0]] },
    { commit: 14, clock: "capture_b", source: "left_q", coordinates: [[1, 3], [1, 2]] },
  ];
  const [, mapping, ...traces] = callTraceMcp(path.resolve(recordedPackedParts), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_execution_map", { instance: scope.slice(0, -1), signal: "capture_q", captureOperands: true }],
    ...cases.flatMap(({ commit }) => [0, 1].map(bit => ["wave_clock_domains", {
      observation: { destination: scope + "capture_q", tick: "14",
        executionLog: "sealed-covered.jsonl", commitOrdinal: commit, bit },
    }])),
    ...cases.map(({ commit }) => ["wave_clock_domains", {
      observation: { destination: scope + "capture_q", tick: "14",
        executionLog: "sealed-covered.jsonl", commitOrdinal: commit },
    }]),
  ]);
  assert.deepEqual(mapping.statements.map(({ sampleOperands }) => sampleOperands),
    [["grid", "row", "offset"], ["grid", "row", "offset"]]);
  for (const [index, { observation }] of traces.slice(0, 4).entries()) {
    const expected = cases[Math.floor(index / 2)];
    const bit = index % 2;
    assert.equal(observation.destinationPoint.sampling, "recordedSameValueWrite");
    assert.equal(observation.destinationPoint.value, String(bit));
    assert.equal(observation.recordedWrite.commitOrdinal, expected.commit);
    assert.equal(observation.recordedWrite.captureClock.clock, scope + expected.clock);
    const selected = observation.crossings.filter(crossing => crossing.status !== "unobserved");
    assert.deepEqual(selected.map(({ source }) => source), [scope + expected.source]);
    assert.deepEqual(selected[0].witness.find(point => point.signal === scope + "grid").coordinates,
      expected.coordinates[bit]);
  }
  for (const [index, { observation }] of traces.slice(4).entries()) {
    const expected = cases[index];
    assert.equal(observation.destinationPoint.value, "10");
    assert.equal(observation.recordedWrite.commitOrdinal, expected.commit);
    const selected = observation.crossings.filter(crossing => crossing.status !== "unobserved");
    assert.deepEqual(selected.map(({ source }) => source), [scope + expected.source]);
    assert.deepEqual(selected[0].witnesses[0].points, selected[0].witness);
    assert.deepEqual(selected[0].witnesses.map(({ points }) => {
      const source = points[0];
      const grid = points.find(point => point.signal === scope + "grid");
      return { bit: source.bit, coordinates: grid.coordinates };
    }).sort((left, right) => left.bit - right.bit), expected.coordinates.map((coordinates, bit) => ({ bit, coordinates })));
  }
});

test("VCS filters a packed CDC observation by the requested intermediate lane", {
  skip: !recordedPackedParts,
}, () => {
  const scope = "clock_recorded_packed_parts_tb.";
  const query = (commitOrdinal, intermediate) => ["wave_clock_domains", {
    observation: { destination: scope + "capture_q", tick: "14",
      executionLog: "sealed-covered.jsonl", commitOrdinal, through: [scope + intermediate] },
  }];
  const [, right, left, wrongRow, wrongCommit] = callTraceMcp(path.resolve(recordedPackedParts), [
    ["wave_open", { path: "run.waveproj" }],
    query(12, "grid[0][0]"), query(14, "grid@{(1,3)}"),
    query(12, "grid[1][2]"), query(14, "grid[0][1]"),
  ]).map(result => result.observation ?? result);
  for (const [observation, signal, coordinates] of [
    [right, "right_q", [0, 0]], [left, "left_q", [1, 3]],
  ]) {
    const matched = observation.crossings.filter(crossing => crossing.witness);
    assert.deepEqual(matched.map(({ source }) => source), [scope + signal]);
    assert.deepEqual(matched[0].witness.find(point => point.signal === scope + "grid").coordinates, coordinates);
    assert.equal(matched[0].witnesses, undefined);
  }
  assert.deepEqual(right.through, [scope + "grid[0][0]"]);
  for (const observation of [wrongRow, wrongCommit])
    assert.ok(observation.crossings.every(crossing => crossing.status === "unobserved"));
});

test("a shared storage bit preserves both sides of reconverging packed coordinates", () => {
  const { observeClockCrossings } = require("../dist/wave-clock-observation");
  const report = {
    domains: [
      { id: "launch", clock: "clk_a", edge: "rising", members: [{ signal: "tb.q" }] },
      { id: "capture", clock: "clk_b", edge: "rising", members: [{ signal: "tb.sampled" }] },
    ],
    crossings: [{
      source: "tb.q", destination: "tb.sampled", from: "launch", to: "capture",
      path: ["tb.q", "tb.launchGrid", "tb.relay", "tb.grid", "tb.sampled"],
    }],
  };
  const nodes = [
    { signal: 0, tick: "2", value: "11" },
    { signal: 1, bit: 0, tick: "1", value: "1" },
    { signal: 1, bit: 1, tick: "1", value: "1" },
    { signal: 2, tick: "1", value: "1" },
    { signal: 3, bit: 0, tick: "1", value: "1" },
    { signal: 3, bit: 1, tick: "1", value: "1" },
    { signal: 4, bit: 0, tick: "1", value: "1" },
  ];
  const edges = [[1, 0], [2, 0], [3, 1], [3, 2], [4, 3], [5, 3], [6, 4], [6, 5], [1, 3]]
    .map(([source, target]) => ({
    source, target, kind: "data", assignment: 0,
    confidence: source === 2 ? "possible" : "consistentWithObservations",
  }));
  const trace = {
    root: 0, scope: "source", assignments: [],
    signals: ["sampled", "grid", "relay", "launchGrid", "q"].map((name, id) => ({ name, id, instance: "tb" })),
    context: {
      tick: "2", temporalTrace: { nodes, edges, coverage: { status: "resolvedWithinWindow", reasons: [] } },
      waveformCoordinates: {
        "1:0": "tb.grid@{(0,0)}", "1:1": "tb.grid@{(0,1)}",
        "3:0": "tb.launchGrid@{(1,0)}", "3:1": "tb.launchGrid@{(1,1)}",
      },
    },
  };
  const [{ witness, witnesses }] = observeClockCrossings(report, "tb.sampled",
    undefined, trace, new AbortController().signal).crossings;
  assert.deepEqual(witnesses[0].points, witness);
  assert.equal(witnesses.length, 4);
  assert.deepEqual(witnesses.map(({ points, status }) => [
    points[0].bit, points[1].coordinates, points[3].coordinates, status,
  ]).sort(), [
    [0, [1, 0], [0, 0], "consistentWithObservations"],
    [0, [1, 0], [0, 1], "possible"],
    [0, [1, 1], [0, 0], "consistentWithObservations"],
    [0, [1, 1], [0, 1], "possible"],
  ]);
  const observeThrough = (...through) => observeClockCrossings(report, "tb.sampled", undefined,
    trace, new AbortController().signal, undefined, undefined, through).crossings[0];
  const matched = observeThrough("tb.launchGrid@{(1,1)}", "tb.relay", "tb.grid[0][1]");
  assert.equal(matched.status, "possible");
  assert.deepEqual(matched.witness.filter(point => point.coordinates).map(point => point.coordinates),
    [[1, 1], [0, 1]]);
  assert.equal(observeThrough("tb.grid[0][1]", "tb.relay", "tb.launchGrid[1][1]").status, "unobserved");
  assert.equal(observeThrough("tb.q[0]").status, "unobserved");
});

const mixedRecordedClockWrites = process.env.WAVE_TEST_VCS_CLOCK_MIXED_RECORDED_WRITES;
test("VCS clock crossing observations select visible and same-value commits in the same tick", {
  skip: !mixedRecordedClockWrites,
}, () => {
  const scope = "clock_mixed_recorded_writes_tb.";
  const destination = scope + "capture_q";
  const query = (tick, selection = {}) => ["wave_clock_domains", {
    observation: { destination, tick, executionLog: "sealed.jsonl", ...selection },
  }];
  const [, first, firstChange, firstHeld, firstAfter, explicit, second, secondHeld, secondChange, waveformOnly] =
    callTraceMcp(path.resolve(mixedRecordedClockWrites), [
      ["wave_open", { path: "run.waveproj" }],
      query("14"), query("14", { commitOrdinal: 9 }), query("14", { commitOrdinal: 11 }),
      query("15", { commitOrdinal: 9 }), query("14", { changeOrder: 1 }),
      query("24"), query("24", { commitOrdinal: 14 }), query("24", { commitOrdinal: 17 }),
      query("14", { executionLog: undefined }),
    ]).map(result => result.observation);
  const choices = observation => observation.recordedWrites.map(write =>
    [write.commitOrdinal, write.changeOrder, write.sameValueWrite, write.value]);
  assert.deepEqual(choices(first), [[9, 1, undefined, "0"], [11, undefined, true, "0"]]);
  assert.deepEqual(choices(second), [[14, undefined, true, "0"], [17, 1, undefined, "1"]]);
  assert.deepEqual(first.destinationPoint, firstHeld.destinationPoint);
  assert.deepEqual(second.destinationPoint, secondChange.destinationPoint);
  assert.deepEqual(firstAfter.destinationPoint, firstChange.destinationPoint);
  assert.deepEqual(explicit.destinationPoint, firstChange.destinationPoint);
  for (const [observation, ordinal, tick, value, sampling, source, clock, line] of [
    [firstChange, 9, "14", "0", "waveformChange", "left_q", "capture_a", 13],
    [firstHeld, 11, "14", "0", "recordedSameValueWrite", "right_q", "capture_b", 14],
    [secondHeld, 14, "24", "0", "recordedSameValueWrite", "left_q", "capture_a", 13],
    [secondChange, 17, "24", "1", "waveformChange", "right_q", "capture_b", 14],
  ]) {
    const point = observation.destinationPoint;
    assert.deepEqual([point.commitOrdinal, point.tick, point.value, point.sampling], [ordinal, tick, value, sampling]);
    assert.equal(observation.recordedWrite.location.range.start.line + 1, line);
    assert.deepEqual(observation.crossings.filter(crossing => crossing.witness)
      .map(crossing => [crossing.source, crossing.to]), [[scope + source, scope + clock + ":rising"]]);
  }
  assert.equal(waveformOnly.destinationPoint.sampling, "waveformChange");
  assert.equal(waveformOnly.recordedWrites, undefined);
});

const recordedClockTriggers = process.env.WAVE_TEST_VCS_CLOCK_RECORDED_TRIGGERS;
test("VCS clock crossing observations distinguish clock and reset callbacks within one tick", {
  skip: !recordedClockTriggers,
}, () => {
  const scope = "clock_recorded_triggers_tb.";
  const query = (tick, commitOrdinal) => ["wave_clock_domains", { observation: {
    destination: scope + "capture_q", tick, commitOrdinal, executionLog: "sealed.jsonl",
  } }];
  const open = ["wave_open", { path: "run.waveproj" }];
  const [, clockOnly, clockBeforeReset, competingReset, resetWithoutClock] = callTraceMcp(
    path.join(recordedClockTriggers, "recording"), [
      open, query("14", 10), query("24", 18), query("34", 27), query("44", 36),
    ],
  ).map(result => result.observation);
  const edge = (signal, direction, callbackOrdinal) => ({
    signal: scope + signal, edge: direction, ...(callbackOrdinal !== undefined && { callbackOrdinal }),
  });
  for (const [report, ordinal] of [[clockOnly, 7], [clockBeforeReset, 15]]) {
    assert.equal(report.recordedWrite.triggerEvidence, "orderedCallbacks");
    assert.deepEqual(report.recordedWrite.selectedTrigger, edge("capture_a", "rising", ordinal));
    assert.deepEqual(report.recordedWrite.captureClock, { clock: scope + "capture_a", edge: "rising" });
    assert.deepEqual(report.crossings.filter(crossing => crossing.witness).map(crossing => crossing.to),
      [scope + "capture_a:rising"]);
  }
  assert.deepEqual(competingReset.recordedWrite.triggerCandidates,
    [edge("capture_a", "rising", 23), edge("reset_n", "falling", 24)]);
  assert.equal(competingReset.recordedWrite.selectedTrigger, undefined);
  assert.deepEqual(resetWithoutClock.recordedWrite.selectedTrigger, edge("reset_n", "falling", 33));
  assert.equal(resetWithoutClock.recordedWrite.captureClock, undefined);
  assert.ok(resetWithoutClock.crossings.every(crossing => crossing.status === "unobserved"));

  const [, noCallbacks] = callTraceMcp(path.join(recordedClockTriggers, "no-trigger-log"),
    [open, query("24", 10)]).map(result => result.observation);
  assert.equal(noCallbacks.recordedWrite.triggerEvidence, "waveformCandidates");
  assert.deepEqual(noCallbacks.recordedWrite.triggerCandidates,
    [edge("capture_a", "rising"), edge("reset_n", "falling")]);
  assert.equal(noCallbacks.recordedWrite.selectedTrigger, undefined);
});

const recordedClockProcesses = process.env.WAVE_TEST_VCS_CLOCK_RECORDED_PROCESSES;
test("VCS clock crossing observations bound callbacks to each same-tick process entry", {
  skip: !recordedClockProcesses,
}, () => {
  const instance = "clock_recorded_process_tb";
  const query = (tick, commitOrdinal) => ["wave_clock_domains", { observation: {
    destination: instance + ".capture_q", tick, commitOrdinal, executionLog: "sealed.jsonl",
  } }];
  const open = ["wave_open", { path: "run.waveproj" }];
  const [, map] = callTraceMcp(path.join(recordedClockProcesses, "base"), [
    open, ["wave_execution_map", { instance, signal: "capture_q", captureProcessEntries: true }],
  ]);
  assert.deepEqual(map.statements.map(statement => [
    statement.source.line, statement.processBody.begin.line, statement.processBody.first.line,
  ]), [[14, 13, 14], [15, 13, 14], [18, 17, 18]]);
  const [, clockA, clockB, first, second, after, simultaneous] = callTraceMcp(
    path.join(recordedClockProcesses, "recording"),
    [open, query("14", 12), query("14", 15), query("24", 22), query("24", 25), query("25", 25), query("34", 33)],
  ).map(result => result.observation);
  const candidate = (signal, edge, callbackOrdinal) => ({
    signal: instance + "." + signal, edge, callbackOrdinal,
  });
  for (const [report, processEntry, expected] of [
    [clockA, 9, candidate("capture_a", "rising", 8)],
    [clockB, 13, candidate("capture_b", "rising", 11)],
    [first, 19, candidate("capture_a", "rising", 18)],
    [second, 23, candidate("reset_n", "falling", 21)],
  ]) {
    assert.equal(report.recordedWrite.processEntryOrdinal, processEntry);
    assert.deepEqual(report.recordedWrite.selectedTrigger, expected);
    assert.deepEqual(report.recordedWrite.triggerCandidates, [expected]);
  }
  assert.equal(second.recordedWrite.captureClock, undefined);
  assert.deepEqual(after.recordedWrite, second.recordedWrite);
  assert.equal(simultaneous.recordedWrite.processEntryOrdinal, 30);
  assert.equal(simultaneous.recordedWrite.selectedTrigger, undefined);
  assert.deepEqual(simultaneous.recordedWrite.triggerCandidates,
    [candidate("capture_a", "rising", 28), candidate("reset_n", "falling", 29)]);
});

const recordedClockWait = process.env.WAVE_TEST_VCS_CLOCK_RECORDED_WAIT;
test("VCS clock crossing observations separate a suspended process entry from its wait resume", {
  skip: !recordedClockWait,
}, () => {
  const scope = "clock_recorded_wait_tb.";
  const query = (tick, commitOrdinal) => ["wave_clock_domains", { observation: {
    destination: scope + "capture_q", tick, commitOrdinal, executionLog: "sealed.jsonl",
  } }];
  const [, visible, resumed, independent, after] = callTraceMcp(path.resolve(recordedClockWait), [
    ["wave_open", { path: "run.waveproj" }],
    query("4"), query("20", 17), query("20", 20), query("21", 17),
  ]).map(result => result.observation);
  assert.equal(visible.destinationPoint.sampling, "waveformChange");
  assert.equal(visible.recordedWrite.processEntryOrdinal, 3);
  assert.equal(visible.recordedWrite.waitResumes, undefined);
  const evidence = resumed.recordedWrite;
  assert.deepEqual([evidence.processEntryTick, evidence.processEntryOrdinal, evidence.evaluationTick,
    evidence.evaluationOrdinal, evidence.location.range.start.line + 1], ["12", 10, "20", 15, 17]);
  assert.deepEqual(evidence.triggerCandidates, [{ signal: scope + "capture_a", edge: "rising", callbackOrdinal: 9 }]);
  assert.deepEqual(evidence.selectedTrigger, evidence.triggerCandidates[0]);
  assert.deepEqual(evidence.waitResumes, [{ signal: scope + "ready", tick: "20", callbackOrdinal: 14 }]);
  assert.deepEqual(resumed.crossings.filter(crossing => crossing.witness).map(crossing => [crossing.source, crossing.to]),
    [[scope + "left_q", scope + "capture_a:rising"]]);
  assert.equal(independent.recordedWrite.processEntryTick, "20");
  assert.equal(independent.recordedWrite.waitResumes, undefined);
  assert.deepEqual(after.recordedWrite, evidence);
});

const singleClockProcess = process.env.WAVE_TEST_VCS_SINGLE_CLOCK_PROCESS;
test("VCS clock crossing observations record unwrapped assignment and if-else process entries", {
  skip: !singleClockProcess,
}, () => {
  const instance = "clock_recorded_triggers_tb";
  const open = ["wave_open", { path: "run.waveproj" }];
  const [, map] = callTraceMcp(path.join(singleClockProcess, "base"), [
    open, ["wave_execution_map", { instance, signal: "capture_q", captureProcessEntries: true }],
  ]);
  assert.deepEqual(map.statements.map(statement => [
    statement.source.line, statement.processBody.first.line, statement.processBody.wrapEnd.line,
  ]), [[14, 14, 15], [15, 14, 15], [16, 16, 16]]);
  const query = (tick, commitOrdinal) => ["wave_clock_domains", { observation: {
    destination: instance + ".capture_q", tick, commitOrdinal, executionLog: "sealed.jsonl",
  } }];
  const [, direct, clock, reset, shared] = callTraceMcp(path.join(singleClockProcess, "recording"), [
    open, query("14", 15), query("24", 22), query("24", 25), query("34", 33),
  ]).map(result => result.observation?.recordedWrite);
  const details = write => [write.processEntryOrdinal, write.selectedTrigger.signal, write.selectedTrigger.callbackOrdinal];
  assert.deepEqual(details(direct), [13, instance + ".capture_b", 11]);
  assert.deepEqual(details(clock), [19, instance + ".capture_a", 18]);
  assert.deepEqual(details(reset), [23, instance + ".reset_n", 21]);
  assert.equal(shared.selectedTrigger, undefined);
  assert.deepEqual(shared.triggerCandidates.map(trigger => trigger.callbackOrdinal), [28, 29]);
});

const declaredClockProcess = process.env.WAVE_TEST_VCS_DECLARED_CLOCK_PROCESS;
test("VCS clock crossing observations handle local declarations, indexed writes and both clock edges", {
  skip: !declaredClockProcess,
}, () => {
  const instance = "clock_declared_process_tb";
  const open = ["wave_open", { path: "run.waveproj" }];
  const [, map] = callTraceMcp(path.join(declaredClockProcess, "base"), [
    open, ["wave_execution_map", { instance, signal: "capture_q", captureProcessEntries: true }],
  ]);
  assert.deepEqual(map.statements.map(({ source, processBody }) =>
    [source.line, processBody.first.line, processBody.wrapEnd?.line]),
    [[20, 18, undefined], [21, 18, undefined], [23, 23, 23]]);
  const query = (tick, commitOrdinal) => ["wave_clock_domains", { observation: {
    destination: instance + ".capture_q", tick, bit: 0, commitOrdinal, executionLog: "sealed.jsonl",
  } }];
  const [, rising, falling, clock, reset, shared] = callTraceMcp(path.join(declaredClockProcess, "recording"), [
    open, query("14", 15), query("15", 20), query("24", 25), query("24", 28), query("34", 36),
  ]).map(result => result.observation);
  for (const [observation, entry, name, edge, ordinal] of [
    [rising, 13, "capture_b", "rising", 11], [falling, 18, "capture_b", "falling", 17],
    [clock, 22, "capture_a", "rising", 21], [reset, 26, "reset_n", "falling", 24],
  ]) {
    assert.equal(observation.destinationPoint.bit, 0);
    assert.equal(observation.recordedWrite.processEntryOrdinal, entry);
    assert.deepEqual(observation.recordedWrite.selectedTrigger,
      { signal: instance + "." + name, edge, callbackOrdinal: ordinal });
  }
  for (const observation of [rising, falling])
    assert.deepEqual(observation.crossings.filter(crossing => crossing.witness).map(crossing => crossing.to),
      [instance + ".capture_b:either"]);
  assert.equal(shared.recordedWrite.selectedTrigger, undefined);
  assert.deepEqual(shared.recordedWrite.triggerCandidates.map(trigger => trigger.callbackOrdinal), [31, 32]);
});

const qualifiedClockProcess = process.env.WAVE_TEST_VCS_QUALIFIED_CLOCK_PROCESS;
test("VCS clock crossing observations apply iff at the recorded edge", {
  skip: !qualifiedClockProcess,
}, () => {
  const instance = "clock_iff_process_tb";
  const open = ["wave_open", { path: "run.waveproj" }];
  const [, trace] = callTraceMcp(path.join(qualifiedClockProcess, "base"),
    [open, ["wave_trace_drivers", { signal: instance + ".capture_q" }]]);
  const writer = trace.assignments.find(assignment => assignment.targets.includes(trace.root) &&
    assignment.inputs.some(input => input.triggerQualifier));
  assert.equal(writer.triggerResolved, true);
  const qualifier = writer.inputs.find(input => input.triggerQualifier).triggerQualifier;
  const signal = name => ({ op: "signal", args: trace.signals.find(item => item.name === name).id });
  assert.deepEqual(qualifier, { op: "and", args: [signal("enable"), { op: "not", args: signal("hold") }] });
  const query = (tick, commitOrdinal) => ["wave_clock_domains", { observation: {
    destination: instance + ".capture_q", tick, commitOrdinal, executionLog: "sealed.jsonl",
  } }];
  const [, enabled, reset, masked] = callTraceMcp(path.join(qualifiedClockProcess, "recording"),
    [open, query("24", 22), query("24", 25), query("34", 34)]).map(result => result.observation);
  for (const [report, name, edge, callbackOrdinal] of [
    [enabled, "capture_a", "rising", 18], [reset, "reset_n", "falling", 21], [masked, "reset_n", "falling", 30],
  ]) {
    const expected = { signal: instance + "." + name, edge, callbackOrdinal };
    assert.deepEqual(report.recordedWrite.selectedTrigger, expected);
    assert.deepEqual(report.recordedWrite.triggerCandidates, [expected]);
  }
  assert.deepEqual(enabled.crossings.filter(crossing => crossing.witness).map(crossing => crossing.to),
    [instance + ".capture_a:rising"]);
  assert.ok(masked.crossings.every(crossing => crossing.status === "unobserved"));
});

const qualifiedClockWaveform = process.env.WAVE_TEST_VCS_QUALIFIED_CLOCK_WAVEFORM;
test("VCS clock crossing observations use FSDB sequence when iff callbacks are absent", {
  skip: !qualifiedClockWaveform,
}, () => {
  const instance = "clock_iff_process_tb";
  const open = ["wave_open", { path: "run.waveproj" }];
  const query = (tick, commitOrdinal) => ["wave_clock_domains", { observation: {
    destination: instance + ".capture_q", tick, commitOrdinal, executionLog: "sealed.jsonl",
  } }];
  const read = mode => callTraceMcp(path.join(qualifiedClockWaveform, mode),
    [open, query("24", 22), query("34", 33)]).slice(1).map(result => result.observation.recordedWrite);
  const [enabled, masked] = read("sequence");
  assert.deepEqual(enabled.qualifierWaveform,
    [{ signal: instance + ".capture_a", waveformSequence: 2, enabled: true }]);
  assert.deepEqual(masked.qualifierWaveform,
    [{ signal: instance + ".capture_a", waveformSequence: 3, enabled: false }]);
  assert.equal(enabled.selectedTrigger.signal, instance + ".capture_a");
  assert.equal(masked.selectedTrigger.signal, instance + ".reset_n");
  const [, ambiguous] = read("no-sequence");
  assert.equal(ambiguous.selectedTrigger, undefined);
  assert.equal(ambiguous.qualifierWaveform, undefined);
  assert.equal(ambiguous.triggerEvidence, "waveformCandidates");
  assert.deepEqual(ambiguous.triggerCandidates.map(trigger => trigger.signal),
    [instance + ".capture_a", instance + ".reset_n"]);
});

const qualifiedWaveOnly = process.env.WAVE_TEST_VCS_CLOCK_QUALIFIED_WAVE_ONLY;
test("VCS clock crossing observations use iff to match two visible writes without execution probes", {
  skip: !qualifiedWaveOnly,
}, () => {
  const scope = "clock_iff_waveform_tb.";
  const read = mode => callTraceMcp(path.join(qualifiedWaveOnly, mode), [
    ["wave_open", { path: "run.waveproj" }],
    ...[1, 2].map(changeOrder => ["wave_clock_domains", {
      observation: { destination: scope + "sampled_q", tick: "14", changeOrder },
    }]),
  ]).slice(1).map(result => result.observation);
  const sequenced = read("sequence");
  const unsequenced = read("no-sequence");
  assert.deepEqual(sequenced.map(result => result.destinationPoint.value), ["11", "10"]);
  assert.deepEqual(unsequenced.map(result => result.destinationPoint.value), ["11", "10"]);
  for (const [result, clock, source, waveformSequence, line] of [
    [sequenced[0], "capture_a", "left_q", { clock: 5, destination: 7 }, 14],
    [sequenced[1], "capture_b", "right_q", { clock: 9, destination: 11 }, 15],
  ]) {
    assert.equal(result.recordedWrite, undefined);
    assert.equal(result.captureWrite.clock, scope + clock);
    assert.equal(result.captureWrite.location.range.start.line + 1, line);
    assert.deepEqual(result.captureWrite.waveformSequence, waveformSequence);
    assert.deepEqual(result.captureWrite.qualifierWaveform, [{ clock: scope + "capture_skip", sequence: 3, enabled: false }]);
    assert.deepEqual(result.crossings.filter(crossing => crossing.witness).map(crossing => [crossing.source, crossing.to]),
      [[scope + source, scope + clock + ":rising"]]);
  }
  assert.ok(unsequenced.every(result => !result.captureWrite));
});

const asyncWaveOnly = process.env.WAVE_TEST_VCS_CLOCK_ASYNC_WAVE_ONLY;
test("VCS clock crossing observations distinguish visible data and asynchronous reset writes", {
  skip: !asyncWaveOnly,
}, () => {
  const scope = "clock_async_waveform_tb.";
  const read = mode => callTraceMcp(path.join(asyncWaveOnly, mode), [
    ["wave_open", { path: "run.waveproj" }],
    ...[["14", 1], ["14", 2], ["14", 3], ["24", 1]].map(([tick, changeOrder]) => [
      "wave_clock_domains", { observation: { destination: scope + "sampled_q", tick, changeOrder } },
    ]),
  ]).slice(1).map(result => result.observation);
  const sequenced = read("sequence");
  const unsequenced = read("no-sequence");
  for (const reports of [sequenced, unsequenced])
    assert.deepEqual(reports.map(result => result.destinationPoint.value), ["11", "01", "10", "01"]);
  for (const [result, signal, edge, clock, destination, line, sources] of [
    [sequenced[0], "capture_a", "rising", 2, 4, 14, [scope + "left_q"]],
    [sequenced[1], "reset_n", "falling", 6, 8, 13, []],
    [sequenced[2], "capture_b", "rising", 10, 12, 15, [scope + "right_q"]],
  ]) {
    assert.equal(result.captureWrite.clock, scope + signal);
    assert.equal(result.captureWrite.edge, edge);
    assert.deepEqual(result.captureWrite.waveformSequence, { clock, destination });
    assert.equal(result.captureWrite.location.range.start.line + 1, line);
    assert.deepEqual(result.crossings.filter(crossing => crossing.witness).map(crossing => crossing.source), sources);
  }
  assert.equal(sequenced[3].captureWrite, undefined);
  assert.ok(unsequenced.every(result => result.captureWrite === undefined));
});

const sharedCaptureMatching = process.env.WAVE_TEST_VCS_CLOCK_CAPTURE_MATCHING;
test("VCS clock crossing observations isolate a write after an ambiguous capture", {
  skip: !sharedCaptureMatching,
}, () => {
  const scope = "clock_capture_matching_tb.";
  const observe = (changeOrder, bit) => ["wave_clock_domains", {
    observation: { destination: scope + "sampled_q", tick: "14", changeOrder, bit },
  }];
  const read = mode => callTraceMcp(path.join(sharedCaptureMatching, mode), [
    ["wave_open", { path: "run.waveproj" }],
    observe(1), observe(2), observe(3), observe(1, 0), observe(2, 0),
  ]).slice(1).map(result => result.observation);
  const sequenced = read("sequence");
  const unsequenced = read("no-sequence");
  for (const reports of [sequenced, unsequenced])
    assert.deepEqual(reports.map(result => result.destinationPoint.value), ["01", "10", "11", "1", "0"]);
  for (const i of [0, 2, 3]) assert.equal(sequenced[i].captureWrite, undefined);
  for (const i of [1, 4]) {
    const result = sequenced[i];
    assert.equal(result.captureWrite.clock, scope + "capture_b");
    assert.equal(result.captureWrite.edge, "rising");
    assert.deepEqual(result.captureWrite.waveformSequence, { clock: 7, destination: 9 });
    assert.equal(result.captureWrite.location.range.start.line + 1, 15);
    assert.deepEqual(result.crossings.filter(crossing => crossing.witness).map(crossing => crossing.source),
      [scope + "right_q"]);
  }
  assert.ok(unsequenced.every(result => result.captureWrite === undefined));
});

const fourStateClockWave = process.env.WAVE_TEST_VCS_CLOCK_FOUR_STATE_WAVE;
test("VCS clock crossing observations attribute four-state clock and reset transitions", {
  skip: !fourStateClockWave,
}, () => {
  const scope = "clock_four_state_waveform_tb.";
  const observe = (destination, count) => Array.from({ length: count }, (_, i) => [
    "wave_clock_domains", { observation: { destination: scope + destination, tick: "14", changeOrder: i + 1 } },
  ]);
  const read = mode => callTraceMcp(path.join(fourStateClockWave, mode), [
    ["wave_open", { path: "run.waveproj" }],
    ...observe("sampled_q", 5),
    ...observe("dual_edge_q", 3),
  ]).slice(1);
  const sequenced = read("sequence");
  const unsequenced = read("no-sequence");
  assert.ok(sequenced[0].crossings.some(crossing => crossing.source === scope + "left_q" &&
    crossing.to === scope + "capture_a:rising"));
  for (const reports of [sequenced, unsequenced]) {
    assert.deepEqual(reports.map(({ observation }) => observation.destinationPoint.value),
      ["011", "110", "100", "001", "111", "011", "110", "100"]);
  }
  const expected = [
    ["capture_a", "rising", 2, 4, 16],
    ["capture_a", "rising", 14, 16, 16],
    ["reset_n", "falling", 25, 27, 16],
    ["reset_n", "falling", 29, 31, 15],
    ["capture_b", "rising", 33, 35, 17],
    ["capture_a", "rising", 2, 5, 18],
    ["capture_a", "rising", 14, 17, 18],
    ["capture_a", "falling", 37, 39, 18],
  ];
  for (const [i, [signal, edge, clock, destination, line]] of expected.entries()) {
    const attribution = sequenced[i].observation.captureWrite;
    assert.equal(attribution.clock, scope + signal);
    assert.equal(attribution.edge, edge);
    assert.deepEqual(attribution.waveformSequence, { clock, destination });
    assert.equal(attribution.location.range.start.line + 1, line);
    const unsequencedAttribution = unsequenced[i].observation.captureWrite;
    if (i < 5) assert.equal(unsequencedAttribution, undefined);
    else {
      assert.equal(unsequencedAttribution.clock, attribution.clock);
      assert.equal(unsequencedAttribution.edge, edge);
      assert.equal(unsequencedAttribution.waveformSequence, undefined);
    }
  }
});

for (const [simulator, fixture, fourState] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_TRISTATE_OBSERVATION, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_TRISTATE_OBSERVATION, false],
]) {
  test(simulator + " clock crossing observations sample the drivers of a resolved inout net", {
    skip: !fixture,
  }, () => {
    const scope = "clock_tristate_observation_tb.";
    const query = (tick, register = "capture_q", bit) => ["wave_clock_domains", {
      observation: { destination: scope + register, tick, bit },
    }];
    const [, left, right, released, conflict, both, held, concurrent, vectorBit, releasedBit] =
      callTraceMcp(path.resolve(fixture), [
        ["wave_open", { path: "run.waveproj" }],
        query("5"), query("15"), query("25"), query("35"), query("45"), query("55"), query("65"),
        query("55", "vector_q", 7), query("55", "vector_q", 6),
      ]).map(result => result.observation ?? result);
    const statuses = report => report.crossings.map(crossing => crossing.status);
    const drivers = report => report.triState.drivers.map(({ drive }) => drive);
    assert.deepEqual(statuses(left), ["consistentWithObservations", "unobserved"]);
    assert.deepEqual(statuses(right), ["unobserved", "consistentWithObservations"]);
    assert.deepEqual(drivers(right), ["z", "0"]);
    assert.deepEqual(statuses(released), ["unobserved", "unobserved"]);
    assert.deepEqual(drivers(released), ["z", "z"]);
    assert.deepEqual([released.triState.state, released.triState.value, released.triState.expected],
      [fourState ? "released" : "waveformMismatch", fourState ? "z" : "0", "z"]);
    assert.deepEqual([conflict.triState.state, conflict.triState.value, conflict.triState.expected],
      [fourState ? "opposedDrivers" : "waveformMismatch", fourState ? "x" : "1", "x"]);
    assert.deepEqual(drivers(conflict), ["1", "0"]);
    assert.deepEqual(statuses(conflict), ["possible", "possible"]);
    assert.equal(both.triState.state, "multipleDrivers");
    assert.deepEqual(drivers(both), ["1", "1"]);
    assert.deepEqual(statuses(held), ["possible", "unobserved"]);
    assert.equal(held.destinationPoint.sampling, "inferredClockEdge");
    assert.deepEqual(drivers(held), ["1", "z"]);
    assert.deepEqual(held.crossings[0].witness.map(({ signal, tick }) => [signal.slice(scope.length), tick]), [
      ["left_driver.data_q", "2"], ["left_driver.bus", "55"], ["bridge", "55"], ["capture_q", "55"],
    ]);
    assert.notEqual(concurrent.triState?.tick, "65");
    assert.deepEqual(vectorBit.crossings[0].witness.map(({ signal, bit, value }) =>
      [signal.slice(scope.length), bit, value]), [
      ["vector_left.data_q", 0, "1"], ["vector_left.bus", 1, "1"],
      ["vector_bridge", 2, "1"], ["vector_q", 7, "1"],
    ]);
    if (fourState) {
      assert.equal(releasedBit.triState.state, "released");
      assert.deepEqual(statuses(releasedBit), ["unobserved", "unobserved"]);
    }
  });
}
const clockDelayFixture = process.env.WAVE_TEST_VCS_CLOCK_DELAY_OBSERVATION;
test("VCS clock crossing observations preserve pending releases and cancel short drive pulses", {
  skip: !clockDelayFixture,
}, () => {
  const destination = "clock_delay_observation_tb.result";
  const ticks = ["5", "15", "25", "35", "45"];
  const [, first, left, change, right, released] = callTraceMcp(path.resolve(clockDelayFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...ticks.map(tick => ["wave_clock_domains", { observation: { destination, tick } }]),
  ]).map(result => result.observation ?? result);
  const status = report => report.crossings.map(crossing => crossing.status);
  assert.equal(first.triState.drivers[0].delay[0].effectiveTick, "4");
  assert.deepEqual(status(left), ["possible", "unobserved"]);
  assert.equal(left.destinationPoint.sampling, "inferredClockEdge");
  assert.deepEqual(left.triState.drivers[0].delay, [
    { offset: 0, value: "1", evaluatedTick: "2", effectiveTick: "4", pending: { value: "z", tick: "17" } },
  ]);
  assert.equal(change.triState.drivers[1].delay[0].effectiveTick, "23");
  assert.deepEqual(status(right), ["unobserved", "possible"]);
  assert.deepEqual(right.triState.drivers[1].delay[0].pending, { value: "z", tick: "37" });
  assert.equal(released.triState.state, "released");
  assert.equal(released.triState.drivers[0].delay[0].effectiveTick, "17");
  assert.equal(released.triState.drivers[0].delay[0].pending, undefined);
  assert.deepEqual(status(released), ["unobserved", "unobserved"]);
});
for (const [fixture, ordered, vcs] of [
  [process.env.WAVE_TEST_VCS_CLOCK_ORDERED_DRIVERS, true, true],
  [process.env.WAVE_TEST_VCS_CLOCK_ORDERED_DRIVERS_NO_DELTA, false, true],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_ORDERED_DRIVERS, false, false],
]) {
  test((ordered ? "VCS delta" : vcs ? "VCS without delta" : "Verilator") +
    " clock crossing observations distinguish ordered driver changes from slot-end values", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_ordered_drivers_tb.";
    const sample = (name, tick) => ["wave_clock_domains", { observation: { destination: prefix + name, tick } }];
    const [, early, late, settled] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample("early_q", "14"), sample("late_q", "14"), sample("late_q", "19"),
    ]).map(result => result.observation ?? result);
    const statuses = report => report.crossings.map(crossing => crossing.status);
    assert.equal(early.destinationPoint.value, "0");
    assert.equal(late.destinationPoint.value, vcs ? "1" : "0");
    assert.equal(settled.destinationPoint.value, vcs ? "x" : "1");
    if (ordered) {
      assert.equal(early.triState.matchedOrderedDrivers, true);
      assert.equal(late.triState.matchedOrderedDrivers, true);
      assert.deepEqual(statuses(early), ["possible", "unobserved", "unobserved"]);
      assert.deepEqual(statuses(late), ["unobserved", "possible", "unobserved"]);
    } else {
      assert.equal(early.triState?.matchedOrderedDrivers, undefined);
      assert.equal(late.triState?.matchedOrderedDrivers, undefined);
      assert.equal(statuses(early)[2], "possible");
    }
  });
}
for (const [fixture, ordered, vcs] of [
  [process.env.WAVE_TEST_VCS_CLOCK_MASKED_DRIVER_ORDER, true, true],
  [process.env.WAVE_TEST_VCS_CLOCK_MASKED_DRIVER_ORDER_NO_DELTA, false, true],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_MASKED_DRIVER_ORDER, false, false],
]) {
  test((ordered ? "VCS delta" : vcs ? "VCS without delta" : "Verilator") +
    " clock crossing observations account for drive changes masked by a stronger driver", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_masked_driver_order_tb.";
    const sample = (name, tick) => ["wave_clock_domains", { observation: { destination: prefix + name, tick } }];
    const [, early, late, settled] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample("early_q", "14"), sample("late_q", "14"), sample("late_q", "19"),
    ]).map(result => result.observation ?? result);
    const statuses = report => report.crossings.map(crossing => crossing.status);
    assert.equal(early.destinationPoint.value, "0");
    assert.equal(late.destinationPoint.value, vcs ? "1" : "0");
    assert.equal(settled.destinationPoint.value, vcs ? "x" : "1");
    if (ordered) {
      assert.equal(early.triState.matchedOrderedDrivers, true);
      assert.equal(late.triState.matchedOrderedDrivers, true);
      assert.deepEqual(statuses(early), ["possible", "unobserved", "unobserved", "unobserved"]);
      assert.deepEqual(statuses(late), ["unobserved", "possible", "unobserved", "unobserved"]);
      const weak = late.triState.drivers.find(driver => driver.dataSignal === prefix + "weak_q");
      assert.deepEqual(weak.possibleDrives, ["z", "0"]);
      assert.deepEqual(weak.strength, [1, 1]);
    } else {
      assert.equal(early.triState?.matchedOrderedDrivers, undefined);
      assert.equal(late.triState?.matchedOrderedDrivers, undefined);
      assert.equal(statuses(early)[3], "possible");
    }
  });
}
for (const [fixture, ordered, vcs] of [
  [process.env.WAVE_TEST_VCS_CLOCK_PACKED_DRIVER_ORDER, true, true],
  [process.env.WAVE_TEST_VCS_CLOCK_PACKED_DRIVER_ORDER_NO_DELTA, false, true],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_PACKED_DRIVER_ORDER, false, false],
]) {
  test((ordered ? "VCS delta" : vcs ? "VCS without delta" : "Verilator") +
    " clock crossing observations use packed net ordering for vector and bit queries", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_packed_driver_order_tb.";
    const observe = (name, bit) => ["wave_clock_domains", {
      observation: { destination: prefix + name, tick: "14", bit },
    }];
    const [, early, earlyHigh, late, lateLow] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      observe("early_q"), observe("early_q", 1), observe("late_q"), observe("late_q", 0),
    ]).map(result => result.observation ?? result);
    const statuses = report => report.crossings.map(crossing => crossing.status);
    assert.equal(early.destinationPoint.value, "00");
    assert.equal(earlyHigh.destinationPoint.value, "0");
    assert.equal(late.destinationPoint.value, vcs ? "11" : "00");
    if (ordered) {
      for (const report of [early, earlyHigh, late, lateLow]) assert.equal(report.triState.matchedOrderedDrivers, true);
      assert.deepEqual(statuses(earlyHigh), ["possible", "unobserved", "unobserved", "unobserved"]);
      assert.deepEqual(earlyHigh.crossings[0].witness.slice(0, 1).map(({ bit, value }) => [bit, value]), [[1, "0"]]);
      assert.deepEqual(statuses(late), ["unobserved", "possible", "unobserved", "unobserved"]);
      assert.equal(lateLow.triState.matchedWholeSample, true);
      assert.deepEqual(statuses(lateLow), ["unobserved", "possible", "unobserved", "unobserved"]);
      assert.deepEqual(lateLow.crossings[1].witness.slice(0, 1).map(({ bit, value }) => [bit, value]), [[0, "1"]]);
    } else {
      assert.equal(earlyHigh.triState?.matchedOrderedDrivers, undefined);
      assert.equal(lateLow.triState?.matchedOrderedDrivers, undefined);
      assert.equal(lateLow.triState?.matchedWholeSample, undefined);
      assert.equal(statuses(earlyHigh)[3], "possible");
    }
  });
}
for (const [fixture, ordered, vcs] of [
  [process.env.WAVE_TEST_VCS_CLOCK_PACKED_CAPTURE_ORDER, true, true],
  [process.env.WAVE_TEST_VCS_CLOCK_PACKED_CAPTURE_ORDER_NO_DELTA, false, true],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_PACKED_CAPTURE_ORDER, false, false],
]) {
  test((ordered ? "VCS delta" : vcs ? "VCS without delta" : "Verilator") +
    " clock crossing observations map projected same-tick changes to their destination vector", {
    skip: !fixture,
  }, () => {
    const destination = "clock_packed_capture_order_tb.sampled_q";
    const sample = (bit, changeOrder) => ["wave_clock_domains", {
      observation: { destination, tick: "14", bit, changeOrder },
    }];
    const [, whole, automatic, low, highFirst, highSecond] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample(), sample(0),
      ...(ordered ? [sample(0, 1), sample(1, 1), sample(1, 2)] : vcs ? [sample(0, 1)] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(whole.destinationPoint.value, vcs ? "x1" : "00");
    assert.equal(automatic.destinationPoint.value, vcs ? "1" : "0");
    assert.equal(automatic.triState?.matchedWholeSample, undefined);
    if (ordered) {
      const statuses = report => report.crossings.map(crossing => crossing.status);
      assert.deepEqual(statuses(automatic), ["unobserved", "possible", "possible"]);
      for (const first of [low, highFirst]) {
        assert.equal(first.destinationPoint.value, "1");
        assert.equal(first.triState.matchedWholeSample, true);
        assert.equal(first.triState.state, "singleDriver");
        assert.deepEqual(statuses(first), ["unobserved", "possible", "unobserved"]);
      }
      assert.equal(highSecond.destinationPoint.changeOrder, 2);
      assert.equal(highSecond.destinationPoint.value, "x");
      assert.equal(highSecond.triState.matchedWholeSample, true);
      assert.equal(highSecond.triState.state, "opposedDrivers");
      assert.deepEqual(statuses(highSecond), ["unobserved", "possible", "possible"]);
    } else if (vcs) {
      assert.equal(low.destinationPoint.value, "1");
      assert.equal(low.triState?.matchedOrderedDrivers, undefined);
      assert.equal(low.triState?.matchedWholeSample, undefined);
    } else {
      assert.equal(automatic.destinationPoint.sampling, "inferredClockEdge");
    }
  });
}
for (const [fixture, ordered, engine] of [
  [process.env.WAVE_TEST_VCS_CLOCK_REPEATED_CAPTURE, true, "VCS delta"],
  [process.env.WAVE_TEST_VCS_CLOCK_REPEATED_CAPTURE_NO_DELTA, false, "VCS without delta"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_REPEATED_CAPTURE, false, "Verilator"],
]) {
  test(engine + " clock crossing observations replay repeated commits from one driver", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_repeated_capture_tb.";
    const sample = (tick, bit, changeOrder) => ["wave_clock_domains", {
      observation: { destination: prefix + "sampled_q", tick, bit, changeOrder },
    }];
    const [, automatic, later, low, first, second, third, lowFirst, lowLast] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample("14"), sample("19"), sample("14", 0),
      ...(ordered ? [sample("14", undefined, 1), sample("14", undefined, 2), sample("14", undefined, 3),
        sample("14", 0, 1), sample("14", 0, 3)] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(automatic.destinationPoint.value, "01");
    assert.equal(later.destinationPoint.value, "01");
    assert.equal(low.destinationPoint.value, "1");
    if (!ordered) {
      assert.equal(automatic.triState?.matchedOrderedDrivers, undefined);
      assert.equal(low.triState?.drivers[0]?.observedPulse, undefined);
      return;
    }
    assert.equal(later.triState.matchedOrderedDrivers, true);
    assert.equal(low.triState.state, "ambiguousSameTick");
    assert.equal(low.crossings[0].witness[0].changeOrder, undefined);
    for (const [point, value, changeOrder] of [[first, "11", 1], [second, "10", 2], [third, "01", 3],
      [lowFirst, "1", 1], [lowLast, "1", 3]]) {
      assert.equal(point.destinationPoint.value, value);
      assert.equal(point.triState.state, "singleDriver");
      assert.equal(point.triState.matchedOrderedDrivers, true);
      assert.equal(point.triState.drivers[0].observedPulse, true);
      const source = point.crossings[0].witness[0];
      assert.equal(source.signal, prefix + "source_q");
      assert.equal(source.value, value);
      assert.equal(source.changeOrder, changeOrder);
    }
    assert.equal(lowFirst.triState.matchedWholeSample, true);
    assert.equal(lowLast.triState.matchedWholeSample, true);
  });
}
for (const [fixture, engine, first, last] of [
  [process.env.WAVE_TEST_VCS_CLOCK_REPEATED_COMPETING, "VCS delta", "11", "01"],
  [process.env.WAVE_TEST_VCS_CLOCK_REPEATED_COMPETING_NO_DELTA, "VCS without delta", "01", "01"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_REPEATED_COMPETING, "Verilator", "11", "11"],
]) {
  test(engine + " clock crossing observations distinguish repeated and masked competing drives", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_repeated_competing_tb.";
    const sample = (bit, changeOrder) => ["wave_clock_domains", {
      observation: { destination: prefix + "sampled_q", tick: "14", bit, changeOrder },
    }];
    const ordered = engine === "VCS delta";
    const [, automatic, early, firstConflict, secondConflict, late, lowFirst, lowLast] = callTraceMcp(
      path.resolve(fixture), [
        ["wave_open", { path: "run.waveproj" }], sample(),
        ...(ordered ? [sample(undefined, 1), sample(undefined, 2), sample(undefined, 3), sample(undefined, 4),
          sample(0, 1), sample(0, 3)] : []),
      ],
    ).map(result => result.observation ?? result);
    assert.equal(automatic.destinationPoint.value, last);
    if (!ordered) {
      assert.equal(automatic.triState?.matchedOrderedDrivers, undefined);
      return;
    }
    for (const [report, value, order, bActive] of [
      [early, first, 1, false], [firstConflict, "x1", 1, true], [secondConflict, "xx", 2, true],
      [late, last, 3, true], [lowFirst, "1", 1, false], [lowLast, "1", 3, true],
    ]) {
      assert.equal(report.destinationPoint.value, value);
      assert.equal(report.triState.matchedOrderedDrivers, true);
      const [a, b, weak] = report.crossings;
      assert.equal(a.witness[0].changeOrder, order);
      assert.equal(b.status, bActive ? "possible" : "unobserved");
      assert.equal(weak.status, "unobserved");
      const hidden = report.triState.drivers.find(driver => driver.dataSignal === prefix + "weak_q");
      assert.deepEqual(hidden.possibleDrives, report.destinationPoint.bit === undefined ? ["zz", "00"] : ["z", "0"]);
    }
    assert.equal(lowFirst.triState.matchedWholeSample, true);
    assert.equal(lowLast.triState.matchedWholeSample, true);
  });
}
for (const [fixture, engine, tick] of [
  [process.env.WAVE_TEST_VCS_CLOCK_REPEATED_VECTOR, "VCS delta", "14"],
  [process.env.WAVE_TEST_VCS_CLOCK_REPEATED_VECTOR_NO_DELTA, "VCS without delta", "14"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_REPEATED_VECTOR, "Verilator", "0"],
]) {
  test(engine + " clock crossing observations disambiguate repeated full-vector values by capture order", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_repeated_vector_tb.";
    const sample = (changeOrder, bit, name = "sampled_q") => ["wave_clock_domains", {
      observation: { destination: prefix + name, tick: "14", bit, changeOrder },
    }];
    const ordered = engine === "VCS delta";
    const [, automatic, low, first, third, lowFirst, lowThird, trailing] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample(), sample(undefined, 0),
      ...(ordered ? [sample(1), sample(3), sample(1, 0), sample(3, 0), sample(2, undefined, "final_q")] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(automatic.destinationPoint.tick, tick);
    assert.equal(automatic.destinationPoint.value, "00");
    assert.equal(low.triState?.matchedOrderedCaptures, undefined);
    if (!ordered) {
      assert.equal(automatic.triState?.matchedOrderedDrivers, undefined);
      return;
    }
    assert.equal(low.crossings[0].witness[0].changeOrder, undefined);
    for (const [report, value, order] of [
      [first, "11", 1], [third, "11", 3], [lowFirst, "1", 1], [lowThird, "1", 3], [trailing, "11", 3],
    ]) {
      assert.equal(report.destinationPoint.value, value);
      assert.equal(report.triState.matchedOrderedCaptures, true);
      assert.equal(report.crossings[0].witness[0].changeOrder, order);
      assert.equal(report.crossings[1].status, "unobserved");
    }
  });
}
for (const [fixture, engine, tick] of [
  [process.env.WAVE_TEST_VCS_CLOCK_MULTIPLE_CAPTURE_WRITERS, "VCS delta", "14"],
  [process.env.WAVE_TEST_VCS_CLOCK_MULTIPLE_CAPTURE_WRITERS_NO_DELTA, "VCS without delta", "14"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_MULTIPLE_CAPTURE_WRITERS, "Verilator", "0"],
]) {
  test(engine + " clock crossing observations match repeated samples with equivalent writers on both edges", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_multiple_capture_writers_tb.";
    const sample = (changeOrder, bit, name = "sampled_q") => ["wave_clock_domains", {
      observation: { destination: prefix + name, tick: "14", bit, changeOrder },
    }];
    const ordered = engine === "VCS delta";
    const [, automatic, low, first, second, third, lowThird, mixed] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample(), sample(undefined, 0),
      ...(ordered ? [sample(1), sample(2), sample(3), sample(3, 0), sample(3, undefined, "mixed_q")] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(automatic.destinationPoint.tick, tick);
    assert.equal(automatic.destinationPoint.value, "00");
    assert.equal(low.triState?.captureEdge, undefined);
    if (!ordered) {
      assert.equal(automatic.triState?.matchedOrderedCaptures, undefined);
      return;
    }
    for (const [report, value, edge, order] of [
      [first, "11", "rising", 1], [second, "10", "falling", 2], [third, "11", "rising", 3],
      [lowThird, "1", "rising", 3], [automatic, "00", "falling", 4],
    ]) {
      assert.equal(report.destinationPoint.value, value);
      assert.equal(report.triState.matchedOrderedCaptures, true);
      const { clock, edge: capturedEdge, order: capturedOrder } = report.triState.captureEdge;
      assert.deepEqual([clock, capturedEdge, capturedOrder], [prefix + "capture_clk", edge, order]);
      const routes = report.crossings.filter(crossing => crossing.source === prefix + "a_q");
      assert.equal(routes.length, 2);
      assert.equal(routes.find(crossing => crossing.to.endsWith(":" + edge)).witness[0].changeOrder, order);
      assert.equal(routes.find(crossing => !crossing.to.endsWith(":" + edge)).status, "unobserved");
    }
    assert.equal(mixed.destinationPoint.value, "11");
    assert.equal(mixed.triState?.matchedOrderedCaptures, undefined);
    assert.equal(mixed.captureWrite.edge, "rising");
    assert.equal(mixed.captureWrite.order, 3);
  });
}
for (const [fixture, mode, lastTick] of [
  [process.env.WAVE_TEST_VCS_CLOCK_SAME_VALUE_EDGES, "VCS FSDB with sequence", "14"],
  [process.env.WAVE_TEST_VCS_CLOCK_SAME_VALUE_EDGES_NO_SEQUENCE, "VCS FSDB without sequence", "14"],
  [process.env.WAVE_TEST_VCS_CLOCK_SAME_VALUE_EDGES_NO_DELTA, "VCS settled FSDB", "4"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_SAME_VALUE_EDGES, "Verilator", "0"],
]) {
  test(mode + " clock crossing observations associate visible writes when some edges write the same value", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_same_value_edges_tb.";
    const sample = (changeOrder, bit) => ["wave_clock_domains", {
      observation: { destination: prefix + "sampled_q", tick: "14", bit, changeOrder },
    }];
    const [, automatic, first, second, third, secondBit] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample(),
      ...(lastTick === "14" ? [sample(1), sample(2), sample(3), sample(2, 0)] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(automatic.destinationPoint.tick, lastTick);
    assert.equal(automatic.destinationPoint.value, "00");
    assert.equal(automatic.triState?.captureEdge, undefined);
    if (lastTick !== "14") return;
    assert.equal(first.destinationPoint.value, "11");
    assert.equal(second.destinationPoint.value, "10");
    assert.equal(secondBit.destinationPoint.value, "0");
    assert.equal(third.destinationPoint.value, "11");
    assert.equal(third.triState.matchedOrderedCaptures, true);
    assert.equal(third.triState.captureEdge, undefined);
    if (mode === "VCS FSDB without sequence") {
      for (const report of [first, second, secondBit]) assert.equal(report.triState.captureEdge, undefined);
      return;
    }
    for (const [report, edge, order] of [[first, "rising", 1], [second, "falling", 2], [secondBit, "falling", 2]]) {
      const capture = report.triState.captureEdge;
      assert.deepEqual([capture.clock, capture.edge, capture.order], [prefix + "capture_clk", edge, order]);
      assert.ok(capture.waveformSequence.clock < capture.waveformSequence.destination);
      const opposite = report.crossings.find(crossing => crossing.source === prefix + "a_q" &&
        !crossing.to.endsWith(":" + edge));
      assert.equal(opposite.status, "unobserved");
    }
  });
}
for (const [fixture, mode, lastTick] of [
  [process.env.WAVE_TEST_VCS_CLOCK_INTERLEAVED_CAPTURE, "VCS FSDB with sequence", "14"],
  [process.env.WAVE_TEST_VCS_CLOCK_INTERLEAVED_CAPTURE_NO_SEQUENCE, "VCS FSDB without sequence", "14"],
  [process.env.WAVE_TEST_VCS_CLOCK_INTERLEAVED_CAPTURE_NO_DELTA, "VCS settled FSDB", "4"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_INTERLEAVED_CAPTURE, "Verilator", "0"],
]) {
  test(mode + " clock crossing observations distinguish interleaved capture clocks", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_interleaved_capture_tb.";
    const sample = (changeOrder, bit) => ["wave_clock_domains", {
      observation: { destination: prefix + "sampled_q", tick: "14", bit, changeOrder },
    }];
    const [, automatic, first, second, third, secondBit] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample(),
      ...(lastTick === "14" ? [sample(1), sample(2), sample(3), sample(2, 0)] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(automatic.destinationPoint.tick, lastTick);
    assert.equal(automatic.destinationPoint.value, "00");
    assert.equal(automatic.triState?.captureEdge, undefined);
    if (lastTick !== "14") return;
    assert.equal(first.destinationPoint.value, "11");
    assert.equal(second.destinationPoint.value, "10");
    assert.equal(third.destinationPoint.value, "11");
    assert.equal(secondBit.destinationPoint.value, "0");
    assert.equal(third.triState.captureEdge, undefined);
    if (mode === "VCS FSDB without sequence") {
      for (const report of [first, second, secondBit]) assert.equal(report.triState.captureEdge, undefined);
      return;
    }
    for (const [report, name, order] of [[first, "capture_a", 1], [second, "capture_b", 2], [secondBit, "capture_b", 2]]) {
      const capture = report.triState.captureEdge;
      assert.deepEqual([capture.clock, capture.edge, capture.order], [prefix + name, "rising", order]);
      assert.ok(capture.waveformSequence.clock < capture.waveformSequence.destination);
      const routes = report.crossings.filter(crossing => crossing.source === prefix + "a_q");
      assert.equal(routes.find(crossing => crossing.to === prefix + name + ":rising").witness[0].changeOrder, order);
      assert.equal(routes.find(crossing => crossing.to !== prefix + name + ":rising").status, "unobserved");
    }
  });
}
for (const [fixture, mode, lastTick] of [
  [process.env.WAVE_TEST_VCS_CLOCK_GUARDED_WRITERS, "VCS FSDB with sequence", "14"],
  [process.env.WAVE_TEST_VCS_CLOCK_GUARDED_WRITERS_NO_SEQUENCE, "VCS FSDB without sequence", "14"],
  [process.env.WAVE_TEST_VCS_CLOCK_GUARDED_WRITERS_NO_DELTA, "VCS settled FSDB", "4"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_GUARDED_WRITERS, "Verilator", "0"],
]) {
  test(mode + " clock crossing observations exclude writers with stable false guards", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_guarded_capture_writers_tb.";
    const sample = (changeOrder, bit, name = "sampled_q") => ["wave_clock_domains", {
      observation: { destination: prefix + name, tick: "14", bit, changeOrder },
    }];
    const [, automatic, first, secondBit, changing] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample(),
      ...(lastTick === "14" ? [sample(1), sample(2, 0), sample(1, undefined, "changing_q")] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(automatic.destinationPoint.tick, lastTick);
    assert.equal(automatic.destinationPoint.value, "00");
    assert.equal(automatic.triState?.captureEdge, undefined);
    if (lastTick !== "14") return;
    assert.equal(first.destinationPoint.value, "11");
    assert.equal(secondBit.destinationPoint.value, "0");
    assert.equal(first.triState.matchedOrderedCaptures, true);
    assert.equal(secondBit.triState.matchedWholeSample, true);
    assert.equal(changing.triState.matchedOrderedCaptures, true);
    if (mode === "VCS FSDB without sequence") {
      assert.equal(changing.triState.captureEdge, undefined);
      assert.equal(first.triState.captureEdge, undefined);
      assert.equal(secondBit.triState.captureEdge, undefined);
      return;
    }
    assert.equal(changing.triState.captureEdge.clock, prefix + "capture_a");
    for (const [report, name, order] of [[first, "capture_a", 1], [secondBit, "capture_b", 2]]) {
      const capture = report.triState.captureEdge;
      assert.deepEqual([capture.clock, capture.edge, capture.order], [prefix + name, "rising", order]);
      const routes = report.crossings.filter(crossing => crossing.source === prefix + "a_q");
      assert.equal(routes.find(crossing => crossing.to === prefix + name + ":rising").witness[0].changeOrder, order);
      for (const route of routes.filter(crossing => crossing.to !== prefix + name + ":rising"))
        assert.equal(route.status, "unobserved");
    }
  });
}
for (const [fixture, mode, lastTick] of [
  [process.env.WAVE_TEST_VCS_CLOCK_CHANGING_GUARDS, "VCS FSDB with sequence", "14"],
  [process.env.WAVE_TEST_VCS_CLOCK_CHANGING_GUARDS_NO_SEQUENCE, "VCS FSDB without sequence", "14"],
  [process.env.WAVE_TEST_VCS_CLOCK_CHANGING_GUARDS_NO_DELTA, "VCS settled FSDB", "4"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_CHANGING_GUARDS, "Verilator", "0"],
]) {
  test(mode + " clock crossing observations constrain guards that change inside a tick", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_changing_capture_guards_tb.";
    const sample = (changeOrder, bit, name = "sampled_q") => ["wave_clock_domains", {
      observation: { destination: prefix + name, tick: "14", bit, changeOrder },
    }];
    const [, automatic, first, second, third, uncertain] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample(),
      ...(lastTick === "14" ? [sample(1), sample(2, 0), sample(3), sample(3, undefined, "changing_q")] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(automatic.destinationPoint.tick, lastTick);
    assert.equal(automatic.destinationPoint.value, "00");
    assert.equal(automatic.triState?.captureEdge, undefined);
    if (lastTick !== "14") return;
    assert.equal(first.destinationPoint.value, "11");
    assert.equal(second.destinationPoint.value, "0");
    assert.equal(third.triState.captureEdge, undefined);
    assert.equal(uncertain.triState.captureEdge, undefined);
    if (mode === "VCS FSDB without sequence") {
      assert.equal(first.triState.captureEdge, undefined);
      assert.equal(second.triState.captureEdge, undefined);
      return;
    }
    assert.equal(first.triState.captureEdge.clock, prefix + "capture_a");
    assert.equal(second.triState.captureEdge.clock, prefix + "capture_b");
    assert.equal(first.triState.captureEdge.order, 1);
    assert.equal(second.triState.captureEdge.order, 2);
    const skipped = first.crossings.filter(crossing => crossing.to === prefix + "capture_skip:rising");
    assert.ok(skipped.length);
    assert.ok(skipped.every(crossing => crossing.status === "unobserved"));
  });
}
for (const [fixture, mode] of [
  [process.env.WAVE_TEST_VCS_CLOCK_DISTINCT_RHS, "VCS FSDB with sequence"],
  [process.env.WAVE_TEST_VCS_CLOCK_DISTINCT_RHS_NO_SEQUENCE, "VCS FSDB without sequence"],
  [process.env.WAVE_TEST_VCS_CLOCK_DISTINCT_RHS_NO_DELTA, "VCS settled FSDB"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_DISTINCT_RHS, "Verilator"],
]) {
  test(mode + " clock crossing observations isolate writes with distinct right-hand sides", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_distinct_capture_rhs_tb.";
    const sample = (changeOrder, bit) => ["wave_clock_domains", {
      observation: { destination: prefix + "sampled_q", tick: "14", bit, changeOrder },
    }];
    const ordered = mode === "VCS FSDB with sequence";
    const [, automatic, first, second, constant, lowSecond, lowConstant] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample(),
      ...(ordered || mode === "VCS FSDB without sequence"
        ? [sample(1), sample(2), sample(3), sample(2, 0), sample(3, 0)] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(automatic.destinationPoint.value, "01");
    if (!ordered) {
      assert.equal(automatic.captureWrite, undefined);
      if (first) assert.ok(first.crossings.filter(crossing => crossing.status === "possible").length > 1);
      return;
    }
    for (const [report, value, clock, source, line] of [
      [first, "11", "capture_a", "a", 14],
      [second, "10", "capture_b", "b", 15],
      [lowSecond, "0", "capture_b", "b", 15],
      [constant, "01", "capture_constant", undefined, 16],
      [lowConstant, "1", "capture_constant", undefined, 16],
    ]) {
      assert.equal(report.destinationPoint.value, value);
      assert.equal(report.captureWrite.clock, prefix + clock);
      assert.ok(report.captureWrite.waveformSequence.clock < report.captureWrite.waveformSequence.destination);
      assert.equal(report.captureWrite.location.range.start.line + 1, line);
      const contributing = report.crossings.filter(crossing => crossing.status !== "unobserved");
      if (source) {
        assert.equal(report.triState.signal, prefix + "bridge_" + source);
        assert.deepEqual(contributing.map(({ source, to }) => [source, to]),
          [[prefix + source + "_q", prefix + clock + ":rising"]]);
      } else {
        assert.equal(report.triState, undefined);
        assert.deepEqual(contributing, []);
      }
    }
  });
}
for (const [fixture, mode] of [
  [process.env.WAVE_TEST_VCS_CLOCK_PARTIAL_WRITES, "VCS FSDB with sequence"],
  [process.env.WAVE_TEST_VCS_CLOCK_PARTIAL_WRITES_NO_SEQUENCE, "VCS FSDB without sequence"],
  [process.env.WAVE_TEST_VCS_CLOCK_PARTIAL_WRITES_NO_DELTA, "VCS settled FSDB"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_PARTIAL_WRITES, "Verilator"],
]) {
  test(mode + " clock crossing observations attribute fixed partial writes per HDL bit", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_partial_capture_writes_tb.";
    const sample = (bit, changeOrder) => ["wave_clock_domains", {
      observation: { destination: prefix + "sampled_q", tick: "14", bit, changeOrder },
    }];
    const ordered = mode === "VCS FSDB with sequence";
    const [, whole, first, second, third, neighbor] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample(),
      ...(ordered || mode === "VCS FSDB without sequence" ? [sample(0, 1), sample(0, 2), sample(0, 3), sample(2, 1)] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(whole.destinationPoint.value, "1111");
    assert.equal(whole.captureWrite, undefined);
    if (!ordered) {
      if (first) {
        assert.equal(first.captureWrite, undefined);
        assert.equal(neighbor.captureWrite, undefined);
      }
      return;
    }
    for (const [report, value, clock, source, line] of [
      [first, "1", "capture_a", "a_q", 13], [second, "0", "capture_b", "b_q", 14],
      [third, "1", "capture_constant", undefined, 16], [neighbor, "1", "capture_neighbor", "neighbor_q", 15],
    ]) {
      assert.equal(report.destinationPoint.value, value);
      assert.equal(report.captureWrite.clock, prefix + clock);
      assert.equal(report.captureWrite.location.range.start.line + 1, line);
      assert.ok(report.captureWrite.waveformSequence.clock < report.captureWrite.waveformSequence.destination);
      const contributing = report.crossings.filter(crossing => crossing.status !== "unobserved");
      assert.deepEqual(contributing.map(crossing => crossing.source), source ? [prefix + source] : []);
    }
    assert.equal(second.captureWrite.order, 2);
    assert.equal(neighbor.captureWrite.order, 1);
  });
}
for (const [fixture, mode] of [
  [process.env.WAVE_TEST_VCS_CLOCK_DYNAMIC_WRITES, "VCS FSDB with sequence"],
  [process.env.WAVE_TEST_VCS_CLOCK_DYNAMIC_WRITES_NO_SEQUENCE, "VCS FSDB without sequence"],
  [process.env.WAVE_TEST_VCS_CLOCK_DYNAMIC_WRITES_NO_DELTA, "VCS settled FSDB"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_DYNAMIC_WRITES, "Verilator"],
]) {
  test(mode + " clock crossing observations resolve stable dynamic write selectors", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_dynamic_capture_writes_tb.";
    const sample = (bit, changeOrder, tick = "14") => ["wave_clock_domains", {
      observation: { destination: prefix + "sampled_q", tick, bit, changeOrder },
    }];
    const ordered = mode === "VCS FSDB with sequence";
    const [, whole, bitWrite, partWrite, changing] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample(),
      ...(ordered || mode === "VCS FSDB without sequence" ? [sample(0, 2), sample(2, 1), sample(0, 1, "20")] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(whole.destinationPoint.value, "1111");
    assert.equal(whole.captureWrite, undefined);
    if (!bitWrite) return;
    assert.equal(bitWrite.destinationPoint.value, "0");
    assert.equal(partWrite.destinationPoint.value, "1");
    assert.equal(changing.destinationPoint.tick, "20");
    assert.equal(changing.destinationPoint.value, "0");
    if (!ordered) {
      assert.equal(changing.captureWrite, undefined);
      assert.equal(bitWrite.captureWrite, undefined);
      assert.equal(partWrite.captureWrite, undefined);
      return;
    }
    assert.equal(changing.captureWrite.clock, prefix + "capture_b");
    for (const [report, clock, source, line] of [
      [bitWrite, "capture_b", "b_q", 15], [partWrite, "capture_neighbor", "neighbor_q", 16],
    ]) {
      assert.equal(report.captureWrite.clock, prefix + clock);
      assert.equal(report.captureWrite.location.range.start.line + 1, line);
      assert.ok(report.captureWrite.waveformSequence.clock < report.captureWrite.waveformSequence.destination);
      const contributing = report.crossings.filter(crossing => crossing.status !== "unobserved");
      assert.deepEqual(contributing.map(crossing => crossing.source), [prefix + source]);
    }
  });
}
for (const [fixture, mode] of [
  [process.env.WAVE_TEST_VCS_CLOCK_ORDERED_TARGETS, "VCS FSDB with sequence"],
  [process.env.WAVE_TEST_VCS_CLOCK_ORDERED_TARGETS_NO_SEQUENCE, "VCS FSDB without sequence"],
  [process.env.WAVE_TEST_VCS_CLOCK_ORDERED_TARGETS_NO_DELTA, "VCS settled FSDB"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_ORDERED_TARGETS, "Verilator"],
]) {
  test(mode + " clock crossing observations distinguish dynamic target changes around an edge", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_ordered_capture_targets_tb.";
    const sample = (tick, changeOrder) => ["wave_clock_domains", {
      observation: { destination: prefix + "sampled_q", tick, bit: 0, changeOrder },
    }];
    const ordered = mode === "VCS FSDB with sequence";
    const [, automatic, explicit, later] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample("20"),
      ...(ordered || mode === "VCS FSDB without sequence" ? [sample("20", 1), sample("24", 1)] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(automatic.destinationPoint.value, "0");
    if (!ordered) {
      assert.equal(automatic.captureWrite, undefined);
      if (explicit) assert.equal(explicit.captureWrite, undefined);
      return;
    }
    for (const report of [automatic, explicit]) {
      assert.equal(report.captureWrite.clock, prefix + "capture_b");
      assert.equal(report.captureWrite.order, 1);
      assert.ok(report.captureWrite.waveformSequence.clock < report.captureWrite.waveformSequence.destination);
    }
    assert.equal(later.destinationPoint.value, "1");
    assert.equal(later.captureWrite, undefined);
  });
}
for (const [fixture, mode] of [
  [process.env.WAVE_TEST_VCS_CLOCK_PACKED_ROWS, "VCS FSDB with sequence"],
  [process.env.WAVE_TEST_VCS_CLOCK_PACKED_ROWS_NO_SEQUENCE, "VCS FSDB without sequence"],
  [process.env.WAVE_TEST_VCS_CLOCK_PACKED_ROWS_NO_DELTA, "VCS settled FSDB"],
  [process.env.WAVE_TEST_VERILATOR_CLOCK_PACKED_ROWS, "Verilator"],
]) {
  test(mode + " clock crossing observations trace multidimensional packed writes by coordinate", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_packed_capture_rows_tb.";
    const sample = (coordinates, changeOrder) => ["wave_clock_domains", {
      observation: { destination: prefix + "sampled_q", tick: "14", coordinates, changeOrder },
    }];
    const ordered = mode === "VCS FSDB with sequence";
    const [, automatic, first, second, third, otherRow] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }], sample([0, 3]),
      ...(ordered || mode === "VCS FSDB without sequence"
        ? [sample([0, 3], 1), sample([0, 3], 2), sample([0, 3], 3), sample([1, 3], 1)] : []),
    ]).map(result => result.observation ?? result);
    assert.equal(automatic.destinationPoint.value, "1");
    assert.equal(automatic.captureWrite, undefined);
    assert.deepEqual(automatic.destinationPoint.coordinates, [0, 3]);
    if (!ordered) {
      if (second) assert.equal(second.captureWrite, undefined);
      return;
    }
    for (const [report, value, bit, clock, source] of [
      [first, "1", 3, "capture_a", "a_q"], [second, "0", 3, "capture_b", "b_q"],
      [third, "1", 3, "capture_constant", undefined], [otherRow, "1", 1, "capture_neighbor", "neighbor_q"],
    ]) {
      assert.equal(report.destinationPoint.value, value);
      assert.equal(report.destinationPoint.bit, bit);
      assert.deepEqual(report.destinationPoint.coordinates, [bit === 3 ? 0 : 1, 3]);
      assert.equal(report.captureWrite.clock, prefix + clock);
      assert.ok(report.captureWrite.waveformSequence.clock < report.captureWrite.waveformSequence.destination);
      const contributing = report.crossings.filter(crossing => crossing.status !== "unobserved");
      assert.deepEqual(contributing.map(crossing => crossing.source), source ? [prefix + source] : []);
    }
  });
}
const clockZeroDelayFixture = process.env.WAVE_TEST_VCS_CLOCK_ZERO_OBSERVATION;
test("VCS clock crossing observations constrain zero-delay and release events at the sample tick", {
  skip: !clockZeroDelayFixture,
}, () => {
  const destination = "clock_zero_observation_tb.result";
  const [, initial, release, right, conflict, left, activate, ambiguous] = callTraceMcp(path.resolve(clockZeroDelayFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...["5", "15", "25", "33", "38", "49", "59"].map(tick =>
      ["wave_clock_domains", { observation: { destination, tick } }]),
  ]).map(result => result.observation ?? result);
  const statuses = report => report.crossings.map(crossing => crossing.status);
  assert.equal(initial.triState.drivers[0].delay[0].effectiveTick, "2");
  assert.equal(release.triState.state, "released");
  assert.equal(release.triState.timing, "compatibleWithSampledValue");
  assert.equal(release.triState.drivers[0].delay[0].effectiveTick, "15");
  assert.deepEqual(statuses(release), ["unobserved", "unobserved"]);
  assert.equal(right.triState.drivers[1].delay[0].effectiveTick, "20");
  assert.equal(conflict.triState.state, "opposedDrivers");
  assert.deepEqual(conflict.triState.drivers[1].delay[0].pending, { value: "z", tick: "35" });
  assert.deepEqual(statuses(left), ["consistentWithObservations", "unobserved"]);
  assert.equal(activate.triState.timing, "compatibleWithSampledValue");
  assert.equal(activate.triState.drivers[0].delay[0].effectiveTick, "49");
  assert.deepEqual(statuses(activate), ["possible", "unobserved"]);
  assert.equal(ambiguous.triState.state, "ambiguousSameTick");
  assert.equal(ambiguous.triState.drivers[1].drive, undefined);
  assert.deepEqual(ambiguous.triState.drivers[1].possibleDrives, ["z", "1"]);
  assert.deepEqual(statuses(ambiguous), ["possible", "possible"]);
});
const clockOperandSlotFixture = process.env.WAVE_TEST_VCS_CLOCK_OPERAND_SLOT;
test("VCS clock crossing observations replay same-tick operands when the drive order is immaterial", {
  skip: !clockOperandSlotFixture,
}, () => {
  const query = (name, tick) => ["wave_clock_domains", {
    observation: { destination: "clock_slot_observation_tb." + name, tick },
  }];
  const [, enabled, pending, guardedBefore, guarded, guardedAfter] = callTraceMcp(
    path.resolve(clockOperandSlotFixture), [
      ["wave_open", { path: "run.waveproj" }],
      query("result", "11"), query("result", "17"),
      query("guarded_result", "5"), query("guarded_result", "11"), query("guarded_result", "14"),
    ],
  ).map(result => result.observation ?? result);
  assert.equal(enabled.crossings[0].status, "consistentWithObservations");
  assert.equal(enabled.triState.drivers[0].delay[0].effectiveTick, "10");
  assert.deepEqual(pending.triState.drivers[0].delay[0].pending, { value: "z", tick: "19" });
  assert.equal(pending.destinationPoint.sampling, "inferredClockEdge");
  assert.equal(guardedBefore.triState.value, "0");
  assert.equal(guarded.destinationPoint.value, "0");
  assert.equal(guarded.triState, undefined);
  assert.equal(guarded.crossings[0].status, "possible");
  assert.equal(guardedAfter.destinationPoint.value, "z");
});
const clockRepeatedOperandFixture = process.env.WAVE_TEST_VCS_CLOCK_REPEATED_OPERAND;
test("VCS clock crossing observations retain settled delayed drives across repeated operand changes", {
  skip: !clockRepeatedOperandFixture,
}, () => {
  const scope = "clock_repeat_observation_tb.";
  const query = (destination, tick = "11") =>
    ["wave_clock_domains", { observation: { destination: scope + destination, tick } }];
  const [, filtered, visible, held, visibleReleased] = callTraceMcp(path.resolve(clockRepeatedOperandFixture), [
    ["wave_open", { path: "run.waveproj" }],
    query("filtered_q"), query("visible_q"), query("held_q"), query("visible_q", "17"),
  ]).map(report => report.observation ?? report);
  const dataRoute = report => report.crossings.find(crossing => crossing.source === scope + "high_q");
  assert.equal(filtered.destinationPoint.sampling, "inferredClockEdge");
  assert.equal(filtered.triState.state, "released");
  assert.deepEqual(filtered.triState.drivers[0].delay, [
    { offset: 0, value: "z", evaluatedTick: "1", effectiveTick: "5" },
  ]);
  assert.equal(dataRoute(filtered).status, "unobserved");
  assert.equal(visible.destinationPoint.value, "1");
  assert.equal(visible.triState.drivers[0].observedPulse, true);
  assert.deepEqual(visible.triState.drivers[0].delay, [
    { offset: 0, value: "1", evaluatedTick: "10", effectiveTick: "10", pending: { value: "z", tick: "14" } },
  ]);
  assert.equal(dataRoute(visible).status, "possible");
  assert.equal(dataRoute(visible).witness[0].tick, "1");
  assert.equal(visibleReleased.triState.state, "released");
  assert.deepEqual(visibleReleased.triState.drivers[0].delay, [
    { offset: 0, value: "z", evaluatedTick: "10", effectiveTick: "14" },
  ]);
  assert.equal(dataRoute(visibleReleased).status, "unobserved");
  assert.equal(held.triState.state, "singleDriver");
  assert.deepEqual(held.triState.drivers[0].delay, [
    { offset: 0, value: "1", evaluatedTick: "1", effectiveTick: "1" },
  ]);
  assert.equal(dataRoute(held).status, "possible");
  assert.equal(dataRoute(held).witness[0].tick, "1");
});
const clockRepeatedOperandWithoutDelta = process.env.WAVE_TEST_VCS_CLOCK_REPEATED_WITHOUT_DELTA;
test("VCS clock crossing observations keep pulse candidates when the recording omitted operand changes", {
  skip: !clockRepeatedOperandWithoutDelta,
}, () => {
  const scope = "clock_repeat_observation_tb.";
  const [, report] = callTraceMcp(path.resolve(clockRepeatedOperandWithoutDelta), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_clock_domains", { observation: { destination: scope + "visible_q", tick: "11" } }],
  ]);
  const { destinationPoint, triState, crossings } = report.observation;
  assert.equal(destinationPoint.value, "1");
  assert.equal(triState.state, "waveformMismatch");
  assert.equal(triState.drivers[0].observedPulse, undefined);
  assert.equal(crossings.find(crossing => crossing.source === scope + "high_q").status, "possible");
});
const clockVariableDelayFixture = process.env.WAVE_TEST_VCS_CLOCK_VARIABLE_DELAY;
test("VCS clock crossing observations retain the variable delay sampled when each drive was scheduled", {
  skip: !clockVariableDelayFixture,
}, () => {
  const destination = "clock_dynamic_observation_tb.sampled_q";
  const [, awaitDrive, driving, awaitRelease, released] = callTraceMcp(path.resolve(clockVariableDelayFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...["12", "15", "24", "29"].map(tick => ["wave_clock_domains", { observation: { destination, tick } }]),
  ]).map(report => report.observation ?? report);
  const lane = report => report.triState.drivers[0].delay[0];
  assert.equal(awaitDrive.triState.value, "z");
  assert.deepEqual(lane(awaitDrive).pending, { value: "1", tick: "14" });
  assert.deepEqual(lane(driving), { offset: 0, value: "1", evaluatedTick: "10", effectiveTick: "14" });
  assert.equal(driving.crossings[0].status, "consistentWithObservations");
  assert.equal(awaitRelease.destinationPoint.sampling, "inferredClockEdge");
  assert.deepEqual(lane(awaitRelease).pending, { value: "z", tick: "27" });
  assert.deepEqual(lane(released), { offset: 0, value: "z", evaluatedTick: "19", effectiveTick: "27" });
  assert.equal(released.crossings[0].status, "unobserved");
});
for (const [simulator, fixture, vcs] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_DELAY_EXPRESSION, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_DELAY_EXPRESSION, false],
]) {
  test(simulator + " clock crossing observations evaluate both delay operands at an RHS update", {
    skip: !fixture,
  }, () => {
    const destination = "clock_delay_expression_tb.sampled_q";
    const [, awaitingDrive, driving, awaitingRelease, released] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ...["12", "15", "24", "29"].map(tick =>
        ["wave_clock_domains", { observation: { destination, tick } }]),
    ]).map(report => report.observation ?? report);
    const lane = report => report.triState.drivers[0].delay[0];
    assert.deepEqual(lane(awaitingDrive).pending, { value: "1", tick: "14" });
    assert.deepEqual(lane(driving), { offset: 0, value: "1", evaluatedTick: "10", effectiveTick: "14" });
    if (vcs) {
      assert.deepEqual(lane(awaitingRelease).pending, { value: "z", possibleTicks: ["26", "27"] });
      assert.deepEqual(lane(released), {
        offset: 0, value: "z", evaluatedTick: "20", effectiveTick: "27", observedDelay: true,
      });
    } else {
      assert.equal(awaitingRelease.destinationPoint.value, "0");
      assert.equal(released.destinationPoint.value, "0");
      for (const sample of [awaitingRelease, released]) {
        assert.equal(sample.triState.state, "waveformMismatch");
        assert.equal(sample.triState.expected, "z");
        assert.deepEqual(lane(sample), {
          offset: 0, value: "z", requestedTick: "20", effectiveTick: "24",
          observedDelay: true, highImpedanceRecordedAsZero: true, outsideModeledDelay: true,
        });
        assert.equal(sample.crossings[0].status, "possible");
      }
      assert.equal(awaitingRelease.triState.timing, "compatibleWithSampledValue");
      assert.ok(released.crossings[0].path.includes("clock_delay_expression_tb.bridge"));
    }
  });
}
for (const [simulator, fixture, vcs] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_DELAY_TUPLE, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_DELAY_TUPLE, false],
]) {
  test(simulator + " clock crossing observations use distinct dynamic rise, fall and release expressions", {
    skip: !fixture,
  }, () => {
    const observe = (tick, name = "sampled_q") => ["wave_clock_domains", {
      observation: { destination: "clock_delay_tuple_tb." + name, tick },
    }];
    const [, firstRise, awaitingFall, falling, secondRise, awaitingRelease, released, pair] = callTraceMcp(
      path.resolve(fixture), [
        ["wave_open", { path: "run.waveproj" }], ...["13", "20", "22", "29", "34", "41"].map(tick => observe(tick)),
        observe("37", "sampled_pair_q"),
      ],
    ).map(report => report.observation ?? report);
    const lane = report => report.triState.drivers[0].delay[0];
    assert.equal(firstRise.triState.drivers[0].delayModel, vcs ? undefined : "verilatorRiseFall");
    assert.equal(lane(firstRise).effectiveTick, "12");
    assert.deepEqual(lane(awaitingFall).pending, { value: "0", tick: "21" });
    assert.equal(lane(falling).effectiveTick, "21");
    assert.equal(lane(secondRise).effectiveTick, "28");
    assert.deepEqual(lane(awaitingRelease).pending, { value: "z", tick: vcs ? "40" : "35" });
    assert.equal(released.destinationPoint.value, vcs ? "z" : "0");
    assert.equal(lane(released).effectiveTick, vcs ? "40" : "35");
    assert.equal(pair.destinationPoint.value, vcs ? "z" : "0");
    assert.equal(lane(pair).effectiveTick, vcs ? "34" : "35");
  });
}
for (const [simulator, fixture, vcs] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_DELAY_X, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_DELAY_X, false],
]) {
  test(simulator + " clock crossing observations distinguish an unknown drive from an unknown dynamic delay", {
    skip: !fixture,
  }, () => {
    const destination = "clock_delay_x_tb.sampled_q";
    const [, first, second, third, earlyRise, lateRise] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ...["19", "37", "56", "72", "85"].map(tick =>
        ["wave_clock_domains", { observation: { destination, tick } }]),
    ]).map(report => report.observation ?? report);
    const lane = report => report.triState.drivers[0].delay[0];
    if (vcs) {
      assert.deepEqual([first, second, third].map(report => report.triState.state),
        ["unknownDrive", "unknownDrive", "unknownDrive"]);
      assert.deepEqual([first, second, third].map(report => lane(report).effectiveTick), ["18", "37", "56"]);
      assert.equal(earlyRise.destinationPoint.value, "1");
      assert.deepEqual(lane(earlyRise), {
        offset: 0, value: "1", evaluatedTick: "70", effectiveTick: "70", unknownDelayAsZero: true,
      });
    } else {
      assert.deepEqual([first, second, third].map(report => report.destinationPoint.value), ["1", "0", "0"]);
      assert.equal(earlyRise.destinationPoint.value, "0");
      assert.deepEqual(lane(earlyRise).pending, { value: "1", tick: "79" });
      assert.equal(lane(lateRise).effectiveTick, "79");
      assert.equal(lane(lateRise).unknownDelayAsZero, undefined);
    }
  });
}
for (const [simulator, fixture, vcs] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_PACKED_DELAY_X, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_PACKED_DELAY_X, false],
]) {
  test(simulator + " clock crossing observations select the delay for a packed unknown drive", {
    skip: !fixture,
  }, () => {
    const destination = "clock_packed_delay_x_tb.sampled_q";
    const observe = (tick, bit) => ["wave_clock_domains", { observation: { destination, tick, bit } }];
    const [, waiting, lowUnknown, lowBit, highBit, nextUnknown, highUnknown, rise, later] = callTraceMcp(
      path.resolve(fixture), [
        ["wave_open", { path: "run.waveproj" }],
        observe("23"), observe("31"), observe("31", 0), observe("31", 1),
        observe("50"), observe("65"), observe("72"), observe("80"),
      ],
    ).map(result => result.observation ?? result);
    const lanes = report => report.triState.drivers[0].delay;
    if (vcs) {
      assert.deepEqual(lanes(waiting)[1].pending, { value: "x", tick: "29" });
      assert.equal(lowUnknown.destinationPoint.value, "1x");
      assert.ok(lanes(lowUnknown).every(lane => lane.effectiveTick === "29"));
      assert.equal(lowBit.triState.state, "unknownDrive");
      assert.equal(highBit.triState.state, "singleDriver");
      assert.ok(lanes(nextUnknown).every(lane => lane.effectiveTick === "48"));
      assert.equal(highUnknown.destinationPoint.value, "x0");
      assert.ok(lanes(highUnknown).every(lane => lane.effectiveTick === "64"));
      assert.equal(rise.destinationPoint.value, "01");
      assert.ok(lanes(rise).every(lane => lane.effectiveTick === "69" && lane.unknownDelayAsZero));
    } else {
      assert.equal(lowUnknown.destinationPoint.value, "10");
      assert.ok(lanes(lowUnknown).every(lane => lane.effectiveTick === "22"));
      assert.equal(rise.destinationPoint.value, "00");
      assert.deepEqual(lanes(rise)[1].pending, { value: "1", tick: "78" });
      assert.equal(later.destinationPoint.value, "01");
      assert.ok(lanes(later).every(lane => lane.effectiveTick === "78"));
    }
  });
}
const clockVariableDelaySlotFixture = process.env.WAVE_TEST_VCS_CLOCK_VARIABLE_DELAY_SLOT;
test("VCS clock crossing observations resolve same-tick delay choices from recorded net events", {
  skip: !clockVariableDelaySlotFixture,
}, () => {
  const destination = "clock_dynamic_slot_tb.sampled_q";
  const [, waiting, driving, holding, released] = callTraceMcp(path.resolve(clockVariableDelaySlotFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...["12", "15", "21", "24"].map(tick => ["wave_clock_domains", { observation: { destination, tick } }]),
  ]).map(report => report.observation ?? report);
  const lane = report => report.triState.drivers[0].delay[0];
  assert.equal(waiting.triState.state, "released");
  assert.deepEqual(lane(waiting).pending, { value: "1", possibleTicks: ["14", "18"] });
  assert.deepEqual(lane(driving), {
    offset: 0, value: "1", evaluatedTick: "10", effectiveTick: "14", observedDelay: true,
  });
  assert.equal(driving.crossings[0].status, "consistentWithObservations");
  assert.equal(holding.triState.value, "1");
  assert.deepEqual(lane(holding).pending, { value: "z", possibleTicks: ["22", "28"] });
  assert.equal(released.triState.state, "released");
  assert.deepEqual(lane(released), {
    offset: 0, value: "z", evaluatedTick: "20", effectiveTick: "22", observedDelay: true,
  });
});
const clockVariableDelayVerilator = process.env.WAVE_TEST_VERILATOR_CLOCK_VARIABLE_DELAY;
test("Verilator clock crossing observations keep recorded values alongside inferred four-state drives", {
  skip: !clockVariableDelayVerilator,
}, () => {
  const destination = "clock_dynamic_observation_tb.sampled_q";
  const [, waiting, driving, holding, released] = callTraceMcp(path.resolve(clockVariableDelayVerilator), [
    ["wave_open", { path: "run.waveproj" }],
    ...["12", "15", "24", "29"].map(tick => ["wave_clock_domains", { observation: { destination, tick } }]),
  ]).map(report => report.observation ?? report);
  const lane = report => report.triState.drivers[0].delay[0];
  assert.deepEqual(lane(waiting).pending, { value: "1", tick: "14" });
  assert.equal(waiting.destinationPoint.value, "0");
  assert.deepEqual(lane(driving), { offset: 0, value: "1", evaluatedTick: "10", effectiveTick: "14" });
  assert.equal(driving.crossings[0].status, "consistentWithObservations");
  assert.deepEqual(lane(holding).pending, { value: "z", tick: "27" });
  assert.deepEqual(lane(released), { offset: 0, value: "z", evaluatedTick: "19", effectiveTick: "27" });
  assert.equal(released.triState.state, "waveformMismatch");
  assert.equal(released.triState.value, "0");
  assert.equal(released.triState.expected, "z");
  assert.equal(released.crossings[0].status, "possible");
});
const clockVariableDelayVerilatorSlot = process.env.WAVE_TEST_VERILATOR_CLOCK_VARIABLE_DELAY_SLOT;
test("Verilator clock crossing observations confirm delay choices through distinguishable VCD changes", {
  skip: !clockVariableDelayVerilatorSlot,
}, () => {
  const destination = "clock_dynamic_slot_tb.sampled_q";
  const [, waiting, driving, holding, released] = callTraceMcp(path.resolve(clockVariableDelayVerilatorSlot), [
    ["wave_open", { path: "run.waveproj" }],
    ...["12", "15", "21", "24"].map(tick => ["wave_clock_domains", { observation: { destination, tick } }]),
  ]).map(report => report.observation ?? report);
  const lane = report => report.triState.drivers[0].delay[0];
  assert.deepEqual(lane(waiting).pending, { value: "1", possibleTicks: ["14", "18"] });
  assert.deepEqual(lane(driving), {
    offset: 0, value: "1", evaluatedTick: "10", effectiveTick: "14", observedDelay: true,
    highImpedanceRecordedAsZero: true,
  });
  assert.deepEqual(lane(holding).pending, { value: "z", possibleTicks: ["22", "28"] });
  assert.deepEqual(lane(released), {
    offset: 0, value: "z", evaluatedTick: "20", effectiveTick: "22", observedDelay: true,
    highImpedanceRecordedAsZero: true,
  });
  assert.equal(released.triState.value, "0");
  assert.equal(released.triState.state, "waveformMismatch");
});
for (const [simulator, fixture, vcs] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_VARIABLE_ZERO_SLOT, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_VARIABLE_ZERO_SLOT, false],
]) {
  test(simulator + " clock crossing observations distinguish visible zero-delay events from unrecorded releases", {
    skip: !fixture,
  }, () => {
    const query = (target, tick) => ["wave_clock_domains", {
      observation: { destination: "clock_dynamic_zero_slot_tb." + target, tick },
    }];
    const [, waiting, driving, released, lowWaiting, lowReleased] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      query("sampled_q", "12"), query("sampled_q", "15"), query("sampled_q", "22"),
      query("sampled_low_q", "22"), query("sampled_low_q", "26"),
    ]).map(report => report.observation ?? report);
    const lane = report => report.triState.drivers[0].delay[0];
    assert.equal(waiting.destinationPoint.value, vcs ? "z" : "0");
    if (vcs) assert.deepEqual(lane(waiting).pending, { value: "1", tick: "13" });
    for (const [report, value, evaluatedTick, effectiveTick] of [
      [driving, "1", "10", "13"], [released, "z", "20", "20"],
    ]) {
      assert.deepEqual(lane(report), {
        offset: 0, value, evaluatedTick, effectiveTick, observedDelay: true,
        ...(!vcs && { highImpedanceRecordedAsZero: true }),
      });
    }
    assert.equal(released.destinationPoint.value, vcs ? "z" : "0");
    assert.deepEqual(lane(lowWaiting).pending, { value: "z", possibleTicks: ["24", "28"] });
    if (vcs) {
      assert.equal(lowReleased.destinationPoint.value, "z");
      assert.equal(lane(lowReleased).effectiveTick, "24");
    } else {
      assert.equal(lowReleased.destinationPoint.value, "0");
      assert.equal(lowReleased.triState, undefined);
      assert.equal(lowReleased.crossings[0].status, "possible");
    }
  });
}
for (const [simulator, fixture, vcs] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_VARIABLE_DELAY_EDGE, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_VARIABLE_DELAY_EDGE, false],
]) {
  test(simulator + " clock crossing observations use captured values when variable delays settle at the edge", {
    skip: !fixture,
  }, () => {
    const query = (target, tick) => ["wave_clock_domains", {
      observation: { destination: "clock_dynamic_edge_tb." + target, tick },
    }];
    const [, driving, released, beforeZero, afterZero] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      query("late_q", "14"), query("late_q", "22"),
      query("zero_early_q", "16"), query("zero_late_q", "16"),
    ]).map(report => report.observation ?? report);
    const lane = report => report.triState.drivers[0].delay[0];
    for (const [report, value, evaluatedTick, effectiveTick] of [
      [driving, "1", "10", "14"], [released, "z", "20", "22"],
    ]) {
      assert.equal(report.triState.timing, "compatibleWithSampledValue");
      assert.deepEqual(lane(report), {
        offset: 0, value, evaluatedTick, effectiveTick, observedDelay: true,
        ...(!vcs && { highImpedanceRecordedAsZero: true }),
      });
    }
    assert.equal(driving.crossings[0].status, "possible");
    assert.equal(released.triState.value, vcs ? "z" : "0");
    assert.equal(released.triState.state, vcs ? "released" : "waveformMismatch");
    if (vcs) {
      assert.equal(beforeZero.triState.timing, "compatibleWithSampledValue");
      assert.equal(beforeZero.triState.state, "released");
      assert.equal(beforeZero.crossings[0].status, "unobserved");
      assert.equal(afterZero.triState.timing, "compatibleWithSampledValue");
      assert.deepEqual(lane(afterZero), {
        offset: 0, value: "1", evaluatedTick: "16", effectiveTick: "16", observedDelay: true,
      });
    } else {
      for (const report of [beforeZero, afterZero]) {
        assert.equal(report.destinationPoint.value, "0");
        assert.equal(report.triState, undefined);
        assert.equal(report.crossings[0].status, "possible");
      }
    }
  });
}
const verilatorDelayCollision = process.env.WAVE_TEST_VERILATOR_CLOCK_DELAY_COLLISION;
for (const [simulator, fixture, vcs] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_DELAY_COLLISION, true],
  ["Verilator", verilatorDelayCollision, false],
]) {
  test(simulator + " clock crossing observations retain a committed drive when its replacement arrives at expiry", {
    skip: !fixture,
  }, () => {
    const queries = ["commit_q", "cancel_q"].flatMap(target => ["14", "16", "20"].map(tick =>
      ["wave_clock_domains", { observation: { destination: "clock_delay_collision_tb." + target, tick } }]));
    const [, ...results] = callTraceMcp(path.resolve(fixture), [["wave_open", { path: "run.waveproj" }], ...queries]);
    for (const index of [0, 3]) {
      const [atCollision, holding, released] = results.slice(index, index + 3).map(result => result.observation);
      assert.equal(atCollision.triState.timing, "compatibleWithSampledValue");
      for (const observation of [atCollision, holding]) {
        assert.equal(observation.destinationPoint.value, "1");
        assert.deepEqual(observation.triState.drivers[0].delay[0], {
          offset: 0, value: "1", evaluatedTick: "10", effectiveTick: "14",
          collision: { tick: "14", outcome: "committed" },
          pending: { value: "z", tick: "18" },
          ...(!vcs && { highImpedanceRecordedAsZero: true }),
        });
      }
      assert.equal(released.destinationPoint.value, vcs ? "z" : "0");
      assert.equal(released.triState.drivers[0].delay[0].effectiveTick, "18");
    }
  });
}
test("clock crossing observations distinguish a canceled drive in a controlled VCD replay", {
  skip: !verilatorDelayCollision,
}, t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-delay-collision-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const fixture = path.resolve(verilatorDelayCollision);
  const config = JSON.parse(fs.readFileSync(path.join(fixture, "run.waveproj"), "utf8"));
  const lines = fs.readFileSync(path.join(fixture, config.waveform), "utf8").split(/\r?\n/);
  const ids = new Set(["cancel_bridge", "cancel_q"].map(name =>
    lines.find(line => line.includes(" " + name + " $end")).trim().split(/\s+/)[3]));
  let tick = 0;
  const changed = lines.filter(line => {
    if (line.startsWith("#")) tick = Number(line.slice(1));
    return tick === 0 || !/^[01]/.test(line) || !ids.has(line.slice(1));
  });
  assert.equal(lines.length - changed.length, 4);
  fs.writeFileSync(path.join(directory, "trace.vcd"), changed.join("\n"));
  config.waveform = "trace.vcd";
  config.verilator = path.resolve(fixture, config.verilator);
  config.traceProject = { filelist: path.resolve(fixture, config.traceProject.filelist), workingDirectory: fixture };
  fs.writeFileSync(path.join(directory, "run.waveproj"), JSON.stringify(config));
  const [, atCollision, later] = callTraceMcp(directory, [
    ["wave_open", { path: "run.waveproj" }],
    ...["14", "16"].map(tick =>
      ["wave_clock_domains", { observation: { destination: "clock_delay_collision_tb.cancel_q", tick } }]),
  ]);
  for (const { observation } of [atCollision, later]) {
    assert.equal(observation.destinationPoint.value, "0");
    assert.deepEqual(observation.triState.drivers[0].delay[0], {
      offset: 0, value: "z", evaluatedTick: "0", effectiveTick: "4",
      collision: { tick: "14", outcome: "canceled" }, highImpedanceRecordedAsZero: true,
    });
  }
});
for (const [simulator, fixture, vcs] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_DELAY_COLLISION_PULSE, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_DELAY_COLLISION_PULSE, false],
]) {
  test(simulator + " clock crossing observations inspect a drive committed and released in one tick", {
    skip: !fixture,
  }, () => {
    const sample = (target, tick) => ["wave_clock_domains", {
      observation: { destination: "clock_delay_collision_pulse_tb." + target, tick },
    }];
    const [, pulse, sameTick, later] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      sample("pulse_q", "14"), sample("settled_q", "14"), sample("settled_q", "17"),
    ]).map(result => result.observation ?? result);
    assert.equal(pulse.destinationPoint.value, "1");
    assert.equal(sameTick.destinationPoint.value, vcs ? "z" : "1");
    assert.equal(pulse.crossings[0].status, "possible");
    if (!vcs) {
      assert.equal(pulse.triState.drivers[0].delayModel, "verilatorRiseFall");
      assert.deepEqual(pulse.triState.drivers[0].delay[0].pending, { value: "z", tick: "18" });
      assert.equal(later.destinationPoint.value, "1");
      return;
    }
    assert.equal(pulse.triState.timing, "compatibleWithSampledValue");
    assert.equal(pulse.triState.drivers[0].observedPulse, true);
    assert.deepEqual(pulse.triState.drivers[0].delay[0], {
      offset: 0, value: "1", evaluatedTick: "10", effectiveTick: "14",
      collision: { tick: "14", outcome: "committed" },
    });
    assert.deepEqual(pulse.crossings[0].witness[0].tick, "1");
    assert.equal(sameTick.triState.state, "ambiguousSameTick");
    assert.deepEqual(sameTick.triState.drivers[0].possibleDrives, ["z"]);
    assert.equal(sameTick.crossings[0].status, "unobserved");
    assert.equal(later.triState.state, "released");
    assert.equal(later.triState.drivers[0].delay[0].effectiveTick, "14");
  });
}
for (const [simulator, fixture, vcs] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_RISE_FALL_RELEASE, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_RISE_FALL_RELEASE, false],
]) {
  test(simulator + " clock crossing observations report the simulator's effective release delay", {
    skip: !fixture,
  }, () => {
    const destination = "clock_verilator_delay_tb.sampled_q";
    const [, rise, pendingFall, fall, pendingRelease, at37, released] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ...["13", "20", "22", "33", "37", "40"].map(tick =>
        ["wave_clock_domains", { observation: { destination, tick } }]),
    ]).map(result => result.observation ?? result);
    const lane = report => report.triState.drivers[0].delay[0];
    assert.equal(rise.triState.drivers[0].delayModel, vcs ? undefined : "verilatorRiseFall");
    assert.equal(lane(rise).effectiveTick, "12");
    assert.deepEqual(lane(pendingFall).pending, { value: "0", tick: "21" });
    assert.equal(lane(fall).effectiveTick, "21");
    assert.deepEqual(lane(pendingRelease).pending, { value: "z", tick: vcs ? "39" : "35" });
    assert.equal(at37.destinationPoint.value, vcs ? "1" : "0");
    assert.equal(lane(at37).value, vcs ? "1" : "z");
    assert.equal(lane(released).effectiveTick, vcs ? "39" : "35");
    assert.equal(released.triState.state, vcs ? "released" : "waveformMismatch");
  });
}
for (const [simulator, fixture, vcs] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_GENERATED_DELAY, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_GENERATED_DELAY, false],
]) {
  test(simulator + " clock crossing observations retain packed delay and bit evidence in each generate instance", {
    skip: !fixture,
  }, () => {
    const observation = (lane, target, tick, bit) => ["wave_clock_domains", {
      observation: { destination: `clock_generated_delay_tb.lane[${lane}].${target}`, tick, bit },
    }];
    const [, edge0, edge1, heldBit, fall, release, unchangedBit, releasedBit] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      observation(0, "edge_q", "18"), observation(1, "edge_q", "18"),
      observation(1, "edge_q", "18", 0), observation(0, "sampled_q", "32"),
      observation(0, "edge_q", "45"), observation(0, "edge_q", "18", 0),
      observation(0, "edge_q", "45", 0),
    ]).map(result => result.observation ?? result);
    const driver = report => report.triState.drivers[0];
    assert.equal(edge0.destinationPoint.value, vcs ? "11" : "10");
    assert.equal(edge1.destinationPoint.value, "01");
    assert.equal(edge1.triState.timing, "compatibleWithSampledValue");
    assert.equal(driver(edge1).delayModel, vcs ? "vcsVector" : "verilatorRiseFall");
    assert.ok(driver(edge1).delay.every(lane => lane.effectiveTick === "18"));
    assert.equal(heldBit.destinationPoint.value, "1");
    assert.equal(heldBit.triState.value, "1");
    assert.equal(driver(heldBit).delay[0].offset, 1);
    assert.ok(driver(fall).delay.every(lane => lane.effectiveTick === "30"));
    assert.equal(release.destinationPoint.value, vcs ? "11" : "00");
    assert.equal(unchangedBit.destinationPoint.tick, "18");
    assert.equal(unchangedBit.destinationPoint.value, vcs ? "1" : "0");
    assert.equal(releasedBit.destinationPoint.tick, "45");
    assert.equal(releasedBit.destinationPoint.sampling, "inferredClockEdge");
    assert.equal(releasedBit.destinationPoint.value, vcs ? "1" : "0");
    if (vcs) {
      assert.ok(driver(release).delay.every(lane => lane.pending.tick === "49"));
      assert.equal(driver(releasedBit).delay[0].pending.tick, "49");
    } else {
      assert.equal(unchangedBit.destinationPoint.sampling, "inferredClockEdge");
      assert.equal(unchangedBit.crossings[0].status, "possible");
      assert.equal(driver(unchangedBit).delay[0].effectiveTick, "18");
      assert.equal(release.triState.timing, "compatibleWithSampledValue");
      assert.equal(release.triState.expected, "zz");
      assert.ok(driver(release).delay.every(lane => lane.effectiveTick === "45"));
      assert.equal(releasedBit.triState.expected, "z");
      assert.equal(driver(releasedBit).delay[0].effectiveTick, "45");
    }
  });
}
const clockVectorDelayFixture = process.env.WAVE_TEST_VCS_CLOCK_VECTOR_DELAY;
test("VCS clock crossing observations replay packed assignments as one delayed event", {
  skip: !clockVectorDelayFixture,
}, () => {
  const destination = "clock_vector_delay_tb.result";
  const query = (tick, bit) => ["wave_clock_domains", { observation: { destination, tick, bit } }];
  const [, held, high, low, switched, released, releasedLow] = callTraceMcp(
    path.resolve(clockVectorDelayFixture), [
      ["wave_open", { path: "run.waveproj" }],
      query("15"), query("15", 1), query("15", 0), query("17"), query("26"), query("26", 0),
    ],
  ).map(result => result.observation ?? result);
  assert.equal(held.destinationPoint.tick, "15");
  assert.equal(held.destinationPoint.sampling, "inferredClockEdge");
  assert.equal(held.triState.drivers[0].delayModel, "vcsVector");
  assert.deepEqual(held.triState.drivers[0].delay, [
    { offset: 0, value: "0", evaluatedTick: "1", effectiveTick: "3", pending: { value: "1", tick: "16" } },
    { offset: 1, value: "1", evaluatedTick: "1", effectiveTick: "3", pending: { value: "0", tick: "16" } },
  ]);
  assert.deepEqual(held.crossings[0].witness.slice(0, 1).map(({ value, tick }) => [value, tick]), [["01", "1"]]);
  assert.deepEqual(high.triState.drivers[0].delay, held.triState.drivers[0].delay.slice(0, 1));
  assert.deepEqual(low.triState.drivers[0].delay, held.triState.drivers[0].delay.slice(1));
  assert.equal(switched.triState.drivers[0].drive, "10");
  assert.deepEqual(switched.triState.drivers[0].delay.map(lane => lane.effectiveTick), ["16", "16"]);
  assert.deepEqual(switched.crossings[0].witness.slice(0, 1).map(({ value, tick }) => [value, tick]), [["10", "13"]]);
  assert.equal(released.triState.state, "released");
  assert.equal(released.triState.timing, "compatibleWithSampledValue");
  assert.deepEqual(released.triState.drivers[0].delay.map(lane => lane.effectiveTick), ["26", "26"]);
  assert.deepEqual(releasedLow.triState.drivers[0].delay, released.triState.drivers[0].delay.slice(1));
});
for (const [simulator, fixture, supportsStrength] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_STRENGTH_OBSERVATION, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_STRENGTH_OBSERVATION, false],
]) {
  test(simulator + " clock crossing observations resolve explicit drive strengths per lane", {
    skip: !fixture,
  }, () => {
    const destination = "clock_strength_observation_tb.capture_q";
    const query = (tick, bit) => ["wave_clock_domains", { observation: { destination, tick, bit } }];
    const [, first, high, low, left, unknown, released] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      query("5"), query("15", 1), query("15", 0), query("25"), query("35"), query("45"),
    ]).map(result => result.observation ?? result);
    const states = report => report.crossings.map(crossing => crossing.status);
    assert.deepEqual(first.triState.drivers.map(({ strength }) => strength), [[3, 1], [2, 4]]);
    assert.equal(first.triState.expected, "10");
    assert.equal(high.triState.expected, "0");
    assert.equal(low.triState.expected, "0");
    assert.equal(released.triState.expected, "zz");
    assert.deepEqual(states(released), ["unobserved", "unobserved"]);
    if (supportsStrength) {
      assert.equal(first.triState.state, "strengthResolved");
      assert.deepEqual(states(first), ["unobserved", "consistentWithObservations"]);
      assert.deepEqual(first.triState.drivers.map(({ masked }) => masked), [true, undefined]);
      assert.deepEqual(high.triState.drivers.map(({ masked }) => masked), [undefined, true]);
      assert.deepEqual(low.triState.drivers.map(({ masked }) => masked), [true, undefined]);
      assert.deepEqual(states(left), ["consistentWithObservations", "unobserved"]);
      assert.equal(unknown.triState.drivers[0].drive, "x0");
      assert.equal(unknown.triState.drivers[0].masked, true);
      assert.deepEqual(states(unknown), ["unobserved", "consistentWithObservations"]);
      assert.equal(released.triState.state, "released");
    } else {
      assert.equal(first.triState.strengthModelOnly, true);
      assert.equal(first.triState.value, "11");
      assert.equal(first.triState.state, "waveformMismatch");
      assert.deepEqual(states(first), ["possible", "possible"]);
      assert.equal(unknown.triState.value, unknown.triState.expected);
      assert.deepEqual(states(unknown), ["possible", "possible"]);
      assert.ok(unknown.triState.drivers.every(driver => !driver.masked));
      assert.equal(released.triState.state, "waveformMismatch");
    }
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_VECTOR_OBSERVATION],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_VECTOR_OBSERVATION],
]) {
  test(simulator + " clock crossing observations preserve HDL bit indices through partial writes", {
    skip: !fixture,
  }, () => {
    const scope = "clock_vector_observation_tb.";
    const query = (register, tick, bit) => ["wave_clock_domains", {
      observation: { destination: scope + register, tick, bit },
    }];
    const [, changed, low, middle, held, right, whole] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      query("capture_q", "45", 7), query("capture_q", "45", 4), query("capture_q", "45", 5),
      query("capture_q", "55", 7), query("capture_q", "35", 5), query("full_q", "45"),
    ]).map(result => result.observation ?? result);
    const paths = report => report.crossings.filter(crossing => crossing.witness).map(crossing =>
      crossing.witness.map(({ signal, bit, value }) => [signal.slice(scope.length), bit, value]));
    assert.deepEqual(paths(changed), [[["upper_q", undefined, "1"], ["capture_q", 7, "1"]]]);
    assert.equal(changed.destinationPoint.sampling, "waveformChange");
    assert.deepEqual(paths(low), [[["left_q", 0, "1"], ["capture_q", 4, "1"]]]);
    assert.deepEqual(paths(middle), [[["left_q", 1, "0"], ["capture_q", 5, "0"]]]);
    assert.equal(middle.destinationPoint.sampling, "inferredClockEdge");
    assert.equal(middle.destinationPoint.tick, "45");
    assert.equal(held.heldAtClockEdge, true);
    assert.equal(held.destinationPoint.tick, "45");
    assert.equal(held.observationTick, "55");
    assert.deepEqual(paths(right), [[["right_q", 2, "0"], ["capture_q", 5, "0"]]]);
    assert.deepEqual(paths(whole), [[["left_q", undefined, "1101"], ["full_q", undefined, "1101"]]]);
    assert.equal(whole.destinationPoint.sampling, "inferredClockEdge");
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_DOMAINS],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_DOMAINS],
]) {
  test(simulator + " clock domains preserve inversion, aliases and generated clocks", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_domains_tb";
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { clockSources: [prefix + ".clk_a", prefix + ".clk_b"] }],
    ]);
    assert.equal(result.moduleCount, 6);
    assert.deepEqual(Object.fromEntries(result.sourceGroups.map((group) => [
      group.id, group.registerCount,
    ])), {
      [prefix + ".clk_a:rising"]: 3,
      [prefix + ".clk_a:falling"]: 1,
      [prefix + ".clk_b:rising"]: 1,
      [prefix + ".dut.divided_clk:rising"]: 1,
    });
    const divided = result.sourceGroups.find((group) => group.source.endsWith(".divided_clk"));
    assert.deepEqual(divided.parentClockGroups, [prefix + ".clk_a:rising"]);
    assert.deepEqual(result.crossings.map(({ destination }) => destination).sort(), [
      ".dut.divided_domain.sample_o", ".dut.inverted_domain.sample_o", ".dut.other_domain.sample_o",
    ].map((suffix) => prefix + suffix));
    assert.ok(result.crossings.every(({ path }) =>
      path[0] === prefix + ".dut.launch" && path[1] === prefix + ".dut.bridge_data"));
  });
  test(simulator + " SDC clock constraints annotate crossings and retain structural evidence", {
    skip: !fixture,
  }, () => {
    const prefix = "clock_domains_tb";
    const sdc = path.join(__dirname, "fixtures/trace/clock_domains.sdc");
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { sdc }],
    ]);
    assert.deepEqual(result.constraints.issues, []);
    const first = result.constraints.clocks.find(({ name }) => name === "sys_a");
    assert.deepEqual(first, { name: "sys_a", targets: [prefix + ".clk_a"], period: 4, waveform: [0, 2] });
    const divided = result.sourceGroups.find((group) => group.sdcClockNames.includes("sys_div"));
    assert.deepEqual(divided.parentClockGroups, [prefix + ".clk_a:rising"]);
    assert.equal(result.crossings.length, 3);
    const crossing = result.crossings.find(({ destination }) => destination.endsWith("other_domain.sample_o"));
    assert.deepEqual(crossing.sdc, {
      from: ["sys_a"], to: ["sys_b"], relations: ["asynchronous"], falsePathRules: [1],
    });
    assert.ok(result.crossings.filter((row) => row !== crossing)
      .every(({ sdc }) => !sdc.relations.length && !sdc.falsePathRules.length));
  });
  test(simulator + " SDC object patterns bind scoped ports, nets and hierarchical pins", {
    skip: !fixture,
  }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-clock-sdc-patterns-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const sdc = path.join(dir, "patterns.sdc");
    fs.writeFileSync(sdc, [
      "create_clock -name sys_a -period 4 [get_ports clk?a]",
      "create_clock -name sys_b -period 6 [get_ports clk_b*]",
      "create_generated_clock -name sys_div -source [get_ports clk_a*] -divide_by 2 [get_nets divided_cl?]",
      "set_false_path -from [get_clocks sys_a] -through [get_nets bridge_*] -through [get_pins other_*/data_?] -to [get_clocks sys_b]",
      "set_false_path -through [get_pins other_*/unknown*]",
      "create_clock -name internal -period 4 [get_ports divided_cl*]",
    ].join("\n") + "\n");
    const scope = "clock_domains_tb.dut";
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, sdc }],
    ]);
    assert.deepEqual(result.constraints.issues, [
      { command: "set_false_path", reason: "Unbound design object pattern: other_*/unknown*" },
      { command: "create_clock", reason: "Unbound design object pattern: divided_cl*" },
    ]);
    assert.deepEqual(result.constraints.clocks.map(({ name, targets }) => [name, targets]), [
      ["sys_a", [scope + ".clk_a"]],
      ["sys_b", [scope + ".clk_b"]],
      ["sys_div", [scope + ".divided_clk"]],
    ]);
    assert.deepEqual(result.constraints.falsePaths[0].through.map(({ values }) => values), [
      [scope + ".bridge_data"], [scope + ".other_domain.data_i"],
    ]);
    assert.deepEqual(result.crossings.filter(({ sdc }) => sdc.falsePathRules.length)
      .map(({ destination, sdc }) => [destination, sdc.falsePathRules]), [
      [scope + ".other_domain.sample_o", [1]],
    ]);
  });
  test(simulator + " SDC generated waveforms preserve shifted and repeated master edges", {
    skip: !fixture,
  }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-sdc-clock-edges-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const sdc = path.join(dir, "generated.sdc");
    fs.writeFileSync(sdc, [
      "create_clock -name sys_a -period 4 -waveform {0 1.25} [get_ports clk_a]",
      "create_generated_clock -name derived -source [get_ports clk_a] -edges {2 4 6} -edge_shift {0.25 -0.5 0.25} [get_nets divided_clk]",
      "create_generated_clock -name duty -source [get_ports clk_a] -multiply_by 2 -duty_cycle 25 -add [get_nets divided_clk]",
      "create_generated_clock -name preinv -source [get_ports clk_a] -divide_by 2 -preinvert -add [get_nets divided_clk]",
      "create_generated_clock -name negative -source [get_ports clk_a] -edges {1 2 3} -edge_shift {-0.5 -0.25 -0.5} -add [get_nets divided_clk]",
      "create_generated_clock -name repeated -source [get_ports clk_a] -edges {1 1 2 2 3} -edge_shift {0 0.5 0 0.5 0} -add [get_nets divided_clk]",
      "create_generated_clock -name chained -source [get_nets divided_clk] -master_clock [get_clocks repeated] -edges {2 4 6} [get_nets inverted_clk]",
      "create_generated_clock -name bad_count -source [get_ports clk_a] -edges {1 2 3 4} -add [get_nets divided_clk]",
      "create_generated_clock -name collapsed -source [get_ports clk_a] -edges {1 1 3} -add [get_nets divided_clk]",
      "create_generated_clock -name ambiguous -source [get_nets divided_clk] -edges {1 2 3} -add [get_nets inverted_clk]",
    ].join("\n") + "\n");
    const scope = "clock_domains_tb.dut";
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, sdc }],
    ]);
    assert.deepEqual(result.constraints.issues.map(({ reason }) => reason), [
      "Expected an odd list of at least three nondecreasing positive edge indices",
      "collapsed: Derived edges must have finite, increasing times",
      "ambiguous: Ambiguous source clocks",
    ]);
    const clocks = new Map(result.constraints.clocks.map(clock => [clock.name, clock]));
    for (const [name, period, waveform, master] of [
      ["derived", 8, [1.5, 4.75], "sys_a"],
      ["duty", 2, [0, 0.5], "sys_a"],
      ["preinv", 8, [1.25, 5.25], "sys_a"],
      ["negative", 4, [-0.5, 1], "sys_a"],
      ["repeated", 4, [0, 0.5, 1.25, 1.75], "sys_a"],
      ["chained", 4, [0.5, 1.75], "repeated"],
    ]) {
      const clock = clocks.get(name);
      assert.deepEqual([clock.period, clock.waveform, clock.generated.resolvedMaster], [period, waveform, master]);
    }
    assert.equal(clocks.get("collapsed").waveform, undefined);
    assert.equal(clocks.get("ambiguous").waveform, undefined);
    const divided = result.sourceGroups.find(group => group.source === scope + ".divided_clk");
    assert.ok(divided.parentClockGroups.includes(scope + ".clk_a:falling"));
    assert.equal(result.complete, false);
  });
  test(simulator + " SDC false paths respect clock source edges and preserve data qualifiers", {
    skip: !fixture,
  }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-sdc-path-edges-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const sdc = path.join(dir, "edges.sdc");
    fs.writeFileSync(sdc, [
      "create_clock -name sys_a -period 4 [get_ports clk_a]",
      "create_clock -name sys_b -period 6 [get_ports clk_b]",
      "create_generated_clock -name sys_div -source [get_ports clk_a] -divide_by 2 [get_nets divided_clk]",
      "set_false_path -rise_from [get_clocks sys_a] -fall_to [get_clocks sys_a]",
      "set_false_path -rise_from [get_clocks sys_a] -rise_to [get_clocks sys_a]",
      "set_false_path -fall_from [get_clocks sys_a] -fall_to [get_clocks sys_a]",
      "set_false_path -setup -rise_from [get_clocks sys_a] -rise_to [get_clocks sys_b] -comment {only max}",
      "set_false_path -from [get_clocks sys_a] -rise_through [get_nets launch] -through [get_nets bridge_data] -to [get_clocks sys_b]",
      "set_false_path -from [get_clocks sys_a] -through [get_nets bridge_data] -rise_through [get_nets launch] -to [get_clocks sys_b]",
      "set_false_path -rise -from [get_clocks sys_a] -to [get_clocks sys_b]",
      "set_false_path -hold -fall_through [get_nets bridge_data] -rise_to [get_clocks sys_div]",
      "set_false_path -rise_from [get_nets launch] -fall_to [get_clocks sys_a]",
      "set_false_path -from [get_clocks sys_a] -rise_from [get_clocks sys_a]",
    ].join("\n") + "\n");
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: "clock_domains_tb.dut", sdc }],
    ]);
    assert.deepEqual(result.constraints.issues, [
      { command: "set_false_path", reason: "Use only one start and one end option per false path" },
    ]);
    const crossings = new Map(result.crossings.map(crossing => [
      crossing.destination.split(".").at(-2), crossing.sdc,
    ]));
    assert.deepEqual(crossings.get("inverted_domain").falsePathRules, [1]);
    assert.deepEqual(crossings.get("inverted_domain").conditionalFalsePathRules, [9]);
    assert.deepEqual(crossings.get("other_domain").falsePathRules, []);
    assert.deepEqual(crossings.get("other_domain").conditionalFalsePathRules, [4, 5, 7]);
    assert.deepEqual(crossings.get("divided_domain").falsePathRules, []);
    assert.deepEqual(crossings.get("divided_domain").conditionalFalsePathRules, [8]);
    assert.equal(result.constraints.falsePaths[3].check, "setup");
    assert.equal(result.constraints.falsePaths[3].comment, "only max");
    assert.equal(result.constraints.falsePaths[6].endpointTransition, "rising");
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_PARALLEL_CLOCK_PATHS],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_PARALLEL_CLOCK_PATHS],
]) {
  test(simulator + " SDC through rules distinguish parallel routes between the same registers", {
    skip: !fixture,
  }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-sdc-parallel-paths-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const sdc = path.join(dir, "parallel.sdc");
    fs.writeFileSync(sdc, [
      "create_clock -name sys_a -period 4 [get_ports clk_a]",
      "create_clock -name sys_b -period 6 [get_ports clk_b]",
      "set_false_path -through [get_nets slow] -through [get_nets slow_end]",
      "set_false_path -through [get_nets merged]",
      "set_false_path -through [get_nets slow_end] -through [get_nets slow]",
      "set_false_path -through [get_nets fast]",
      "set_false_path -through [get_nets {fast slow_end}]",
    ].join("\n") + "\n");
    const scope = "parallel_tb.dut";
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, sdc }],
    ]);
    assert.deepEqual(result.constraints.issues, []);
    assert.equal(result.crossings.length, 1);
    const { path: representative, sdc: annotations } = result.crossings[0];
    const fast = ["launch", "fast", "merged", "captured"].map(name => scope + "." + name);
    const slow = ["launch", "slow", "slow_end", "merged", "captured"].map(name => scope + "." + name);
    assert.deepEqual(representative, fast);
    assert.deepEqual(annotations.falsePathRules, [2, 5]);
    assert.deepEqual(annotations.conditionalFalsePathRules, [1, 4]);
    assert.deepEqual(annotations.falsePathPaths, [
      { rule: 1, complete: true, matching: slow, unmatched: fast },
      { rule: 4, complete: true, matching: fast, unmatched: slow },
    ]);
  });
  test(simulator + " SDC path resets subtract only matching exception selectors and check types", {
    skip: !fixture,
  }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-sdc-reset-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const scope = "parallel_tb.dut";
    const statements = [
      ["subset", [
        "set_false_path -through [get_nets {slow fast}]",
        "reset_path -through [get_nets slow]",
      ]],
      ["different qualifier", [
        "set_false_path -from [get_clocks sys_a] -to [get_clocks sys_b]",
        "reset_path -from [get_clocks sys_a] -through [get_nets slow] -to [get_clocks sys_b]",
        "reset_path -rise_from [get_clocks sys_a]",
      ]],
      ["ordered", [
        "set_false_path -through [get_nets slow] -through [get_nets merged] -through [get_nets captured]",
        "reset_path -through [get_nets captured] -through [get_nets slow]",
      ]],
      ["subsequence", [
        "set_false_path -through [get_nets slow] -through [get_nets merged] -through [get_nets captured]",
        "reset_path -through [get_nets slow] -through [get_nets captured]",
      ]],
      ["timing", [
        "set_false_path -through [get_nets merged]",
        "reset_path -setup -rise -through [get_nets merged]",
      ]],
      ["modifier", [
        "set_false_path -through [get_nets merged]",
        "set_false_path -setup -rise -reset_path -through [get_nets merged]",
      ]],
      ["readded", [
        "set_false_path -through [get_nets slow]",
        "reset_path -through [get_nets slow]",
        "set_false_path -through [get_nets slow]",
      ]],
    ];
    const reports = statements.map(([name, constraints]) => {
      const sdc = path.join(dir, name + ".sdc");
      fs.writeFileSync(sdc, [
        "create_clock -name sys_a -period 4 [get_ports clk_a]",
        "create_clock -name sys_b -period 6 [get_ports clk_b]",
        ...constraints,
      ].join("\n") + "\n");
      return ["wave_clock_domains", { instance: scope, sdc }];
    });
    const [, subset, qualifier, ordered, subsequence, timing, modifier, readded] =
      callTraceMcp(path.resolve(fixture), [["wave_open", { path: "run.waveproj" }], ...reports]);
    for (const report of [subset, qualifier, ordered, subsequence, timing, modifier, readded])
      assert.deepEqual(report.constraints.issues, []);
    const kept = report => report.constraints.effectiveFalsePaths;
    const rules = report => report.crossings[0].sdc;
    assert.deepEqual(kept(subset)[0].through[0].values, [scope + ".fast"]);
    assert.deepEqual(rules(subset).conditionalFalsePathRules, [1]);
    assert.deepEqual(rules(qualifier).falsePathRules, [1]);
    assert.deepEqual(rules(ordered).conditionalFalsePathRules, [1]);
    assert.deepEqual(kept(subsequence), []);
    assert.deepEqual(rules(subsequence).falsePathRules, []);
    assert.deepEqual(kept(timing)[0].timing, [
      { check: "setup", transition: "falling" },
      { check: "hold", transition: "rising" },
      { check: "hold", transition: "falling" },
    ]);
    assert.deepEqual(rules(timing).conditionalFalsePathRules, [1]);
    assert.deepEqual(kept(modifier).map(({ rule, timing }) => [rule, timing.length]), [[1, 3], [2, 1]]);
    assert.deepEqual(rules(readded).conditionalFalsePathRules, [2]);
  });
  test(simulator + " SDC timing exceptions retain path checks and route coverage after resets", {
    skip: !fixture,
  }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-sdc-timing-exceptions-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const sdc = path.join(dir, "timing.sdc");
    fs.writeFileSync(sdc, [
      "create_clock -name sys_a -period 4 [get_ports clk_a]",
      "create_clock -name sys_b -period 6 [get_ports clk_b]",
      "set_multicycle_path 3 -setup -end -through [get_nets {slow fast}]",
      "set_min_delay 1.75 -through [get_nets {slow fast}]",
      "reset_path -setup -through [get_nets slow]",
      "reset_path -hold -through [get_nets fast]",
      "set_max_delay -ignore_clock_latency 9.5 -through [get_nets slow]",
      "set_false_path -hold -reset_path -through [get_nets slow]",
      "set_multicycle_path -hold 1 -start -from [get_clocks sys_a] -to [get_clocks sys_b]",
      "set_min_delay -fall -0.25 -through [get_nets merged]",
      "set_multicycle_path 2 -through [get_nets captured]",
      "reset_path -setup -fall -through [get_nets captured]",
    ].join("\n") + "\n");
    const scope = "parallel_tb.dut";
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, sdc }],
    ]);
    assert.deepEqual(result.constraints.issues, []);
    assert.deepEqual(result.constraints.effectiveTimingPaths.map(({ rule }) => rule), [1, 3, 4, 5, 6]);
    assert.deepEqual(result.crossings[0].sdc.conditionalFalsePathRules, [1]);
    const annotations = result.crossings[0].sdc.timingExceptions;
    assert.deepEqual(annotations.map(({ exception, conditional }) => [exception, conditional]), [
      [{ kind: "multicycle", cycles: 3, relativeTo: "end" }, true],
      [{ kind: "maxDelay", delay: 9.5, ignoreClockLatency: true }, true],
      [{ kind: "multicycle", cycles: 1, relativeTo: "start" }, false],
      [{ kind: "minDelay", delay: -0.25 }, false],
      [{ kind: "multicycle", cycles: 2, defaultHoldCycles: 0 }, false],
    ]);
    assert.deepEqual(annotations.map(({ timing }) => timing.map(({ check, transition }) => [check, transition])), [
      [["setup", "rising"], ["setup", "falling"]],
      [["setup", "rising"], ["setup", "falling"]],
      [["hold", "rising"], ["hold", "falling"]],
      [["hold", "falling"]],
      [["setup", "rising"], ["hold", "rising"], ["hold", "falling"]],
    ]);
    assert.ok(annotations[0].paths.matching.includes(scope + ".fast"));
    assert.ok(annotations[1].paths.matching.includes(scope + ".slow_end"));
  });
  test(simulator + " SDC precedence selects exceptions separately for each route and timing check", {
    skip: !fixture,
  }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-sdc-precedence-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const scope = "parallel_tb.dut";
    const paths = [
      ["branch", [
        "set_multicycle_path -setup 3 -from [get_clocks sys_a] -to [get_clocks sys_b]",
        "set_max_delay 9.5 -through [get_nets slow]",
        "set_false_path -setup -through [get_nets fast]",
      ]],
      ["identical", [
        "set_max_delay 5 -from [get_clocks sys_a] -to [get_clocks sys_b]",
        "set_max_delay 9 -from [get_clocks sys_a] -to [get_clocks sys_b]",
        "set_min_delay 5 -from [get_clocks sys_a] -to [get_clocks sys_b]",
        "set_min_delay 2 -from [get_clocks sys_a] -to [get_clocks sys_b]",
      ]],
      ["latency", [
        "set_max_delay 9 -from [get_clocks sys_a] -to [get_clocks sys_b]",
        "set_max_delay -ignore_clock_latency 5 -from [get_clocks sys_a] -to [get_clocks sys_b]",
      ]],
      ["specific", [
        "set_max_delay 5 -from [get_clocks sys_a] -to [get_clocks sys_b]",
        "set_max_delay 9 -through [get_nets slow]",
      ]],
      ["edges", [
        "set_max_delay -rise 9 -from [get_clocks sys_a] -to [get_clocks sys_b]",
        "set_max_delay 5 -from [get_clocks sys_a] -to [get_clocks sys_b]",
      ]],
      ["cycles", [
        "set_multicycle_path 2 -setup -start -from [get_clocks sys_a] -to [get_clocks sys_b]",
        "set_multicycle_path 3 -setup -end -from [get_clocks sys_a] -to [get_clocks sys_b]",
      ]],
      ["uncertain", [
        "set_max_delay 9 -through [get_nets slow]",
        "set_false_path -setup -rise_through [get_nets slow]",
      ]],
    ];
    const calls = paths.map(([name, declarations]) => {
      const sdc = path.join(dir, name + ".sdc");
      fs.writeFileSync(sdc, [
        "create_clock -name sys_a -period 4 [get_ports clk_a]",
        "create_clock -name sys_b -period 6 [get_ports clk_b]",
        ...declarations,
      ].join("\n") + "\n");
      return ["wave_clock_domains", { instance: scope, sdc }];
    });
    const [, branch, identical, latency, specific, edges, cycles, uncertain] =
      callTraceMcp(path.resolve(fixture), [["wave_open", { path: "run.waveproj" }], ...calls]);
    const winners = (report, check = "setup", transition = "rising") => {
      assert.deepEqual(report.constraints.issues, []);
      const row = report.crossings[0].sdc.exceptionPrecedence.find(item =>
        item.check === check && item.transition === transition);
      assert.equal(row.unresolved, undefined);
      return row.outcomes;
    };
    assert.deepEqual(winners(branch).map(({ kind, rule }) => [kind, rule]).sort(), [
      ["falsePath", 1], ["maxDelay", 2],
    ]);
    assert.deepEqual(winners(identical).map(({ rule }) => rule), [2]);
    assert.deepEqual(winners(identical, "hold").map(({ rule }) => rule), [4]);
    assert.deepEqual(winners(latency).map(({ rule }) => rule), [1]);
    assert.deepEqual(winners(specific).map(({ rule, path }) => [
      rule, path.some(signal => signal === scope + ".slow"),
    ]).sort(), [[1, false], [2, true]]);
    assert.deepEqual(winners(edges).map(({ rule }) => rule), [2]);
    assert.deepEqual(winners(cycles).map(({ rule }) => rule), [2]);
    const row = uncertain.crossings[0].sdc.exceptionPrecedence[0];
    assert.equal(row.unresolved, true);
    assert.deepEqual(row.outcomes.map(({ kind }) => kind).sort(), ["default", "falsePath", "maxDelay"]);
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_GATE_PINS],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_GATE_PINS],
]) {
  test(simulator + " SDC timing pin and cell selectors bind to the corresponding gate routes", {
    skip: !fixture,
  }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-sdc-gate-pins-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const sdc = path.join(dir, "gate.sdc");
    fs.writeFileSync(sdc, [
      "create_clock -name sys_a -period 4 [get_ports clk_a]",
      "create_clock -name sys_b -period 6 [get_ports clk_b]",
      "set_false_path -setup -from [get_pins launch/CP] -through [get_cells br?nch] -to [get_pins capture/D]",
      "set_false_path -from [get_cells launch] -to [get_cells capt*]",
      "set_false_path -rise_from [get_pins launch/CP] -to [get_pins capture/D]",
      "set_false_path -fall_from [get_pins launch/CP] -to [get_pins capture/D]",
      "set_false_path -from [get_pins launch/D] -to [get_pins capture/D]",
      "set_false_path -from [get_pins launch/CP] -to [get_pins capture/CP]",
      "set_false_path -from [get_cells launch] -through [get_cells delayed] -to [get_cells capture]",
    ].join("\n") + "\n");
    const scope = "gate_pin_tb.dut";
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, sdc }],
    ]);
    assert.deepEqual(result.constraints.issues, []);
    assert.equal(result.crossings.length, 1);
    const [crossing] = result.crossings;
    assert.equal(crossing.source, scope + ".launch.Q");
    assert.equal(crossing.destination, scope + ".capture.Q");
    assert.deepEqual(crossing.sdc.falsePathRules, [2, 3]);
    assert.deepEqual(crossing.sdc.conditionalFalsePathRules, [1, 7]);
    const first = crossing.sdc.falsePathPaths.find(({ rule }) => rule === 1);
    assert.ok(first.matching.includes(scope + ".branch.Z"));
    assert.ok(first.unmatched.includes(scope + ".join_branches.A"));
    assert.equal(first.matching.at(-2), scope + ".capture.D");
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_LIBERTY_CELLS],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LIBERTY_CELLS],
]) {
  const library = process.env.WAVE_TEST_CLOCK_LIBERTY;
  test(simulator + " Liberty resolves clock domains and SDC routes for empty cell modules", {
    skip: !fixture || !library,
  }, () => {
    const scope = "gate_pin_tb.dut";
    const options = { instance: scope, sdc: "gate.sdc" };
    const [, without, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", options],
      ["wave_clock_domains", { ...options, liberty: [path.resolve(library)] }],
    ]);
    assert.deepEqual(without.sourceGroups, []);
    assert.deepEqual(without.crossings, []);
    assert.deepEqual(result.constraints.issues, []);
    assert.deepEqual(result.issues.filter(({ reason }) => reason.startsWith("liberty")), []);
    assert.deepEqual(result.libertyCells.map(({ instance, cell }) =>
      [instance.slice(scope.length + 1), cell]).sort(), [
      ["branch", "AN2"], ["capture", "FD1"], ["delayed", "IV"],
      ["join_branches", "EO"], ["launch", "FD1"],
    ]);
    assert.deepEqual(result.sourceGroups.map(({ registerCount }) => registerCount), [1, 1]);
    const [crossing] = result.crossings;
    assert.equal(result.crossings.length, 1);
    assert.equal(crossing.source, scope + ".launch.Q");
    assert.equal(crossing.destination, scope + ".capture.Q");
    assert.deepEqual(crossing.sdc.conditionalFalsePathRules, [1]);
    assert.ok(crossing.sdc.falsePathPaths[0].matching.includes(scope + ".branch.Z"));
    assert.ok(crossing.sdc.falsePathPaths[0].unmatched.includes(scope + ".join_branches.A"));
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_LIBERTY_BANK],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LIBERTY_BANK],
]) {
  const library = process.env.WAVE_TEST_CLOCK_LIBERTY;
  test(simulator + " Liberty banks and independent states preserve the lane and clock identity", {
    skip: !fixture || !library,
  }, () => {
    const scope = "bank_tb.dut";
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", {
        instance: scope,
        clockSources: ["clk_a", "clk_b", "clk_c"].map(name => scope + "." + name),
        liberty: [path.resolve(library), path.join(__dirname, "fixtures/trace/clock_liberty_pair.lib")],
      }],
    ]);
    assert.deepEqual(result.issues.filter(({ reason }) => reason.startsWith("liberty")), []);
    assert.deepEqual(result.sourceGroups.map(({ id, registerCount, latchCount }) =>
      [id.slice(scope.length + 1), registerCount, latchCount]).sort(), [
      ["clk_a:rising", 3, 0], ["clk_b:rising", 4, 4], ["clk_c:falling", 1, 0],
    ]);
    assert.deepEqual(result.crossings.map(({ source, destination }) =>
      [source.slice(scope.length + 1), destination.slice(scope.length + 1)]).sort(), [
      ["launch0.Q", "capture.Q0"], ["launch1.Q", "capture.Q1"],
      ["pair.Q0", "capture.Q2"], ["pair.Q1", "capture.Q3"],
    ]);
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_LIBERTY_BUS],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LIBERTY_BUS],
]) {
  test(simulator + " Liberty FF bank connects opposite packed port directions by position", {
    skip: !fixture,
  }, (t) => {
    const scope = "clock_liberty_bus_tb.dut";
    const library = path.join(__dirname, "fixtures/trace/clock_liberty_bus.lib");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-liberty-bus-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const mismatchedLibrary = path.join(dir, "mismatched.lib");
    fs.writeFileSync(mismatchedLibrary, fs.readFileSync(library, "utf8")
      .replace("bit_from : 0", "bit_from : 4")
      .replace("bit_to : 2", "bit_to : 6"));
    const clockSources = ["clk_a", "clk_b"].map(name => scope + "." + name);
    const [, result, mismatch] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, clockSources, liberty: [library] }],
      ["wave_clock_domains", { instance: scope, clockSources, liberty: [mismatchedLibrary] }],
    ]);
    assert.deepEqual(result.issues.filter(({ reason }) => reason.startsWith("liberty")), []);
    assert.deepEqual(result.sourceGroups.map(({ registerCount }) => registerCount), [3, 3]);
    const expected = [5, 4, 3].map((output, lane) => [
      scope + ".launch.Q[" + output + "]",
      scope + ".launch.QN[" + output + "]",
      scope + ".transfer[" + (9 - lane) + "]",
      scope + ".capture.D[" + lane + "]",
      scope + ".capture.Q[" + output + "]",
    ]).sort();
    assert.deepEqual(result.crossings.map(({ path }) => path).sort(), expected);
    assert.deepEqual(mismatch.sourceGroups, []);
    assert.deepEqual(mismatch.crossings, []);
    assert.deepEqual(mismatch.issues.filter(({ reason, message }) =>
      reason === "libertyPinBinding" && message === "D"
    ).map(({ scope }) => scope).sort(), [scope + ".capture", scope + ".launch"]);
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_LIBERTY_RTL],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LIBERTY_RTL],
]) {
  test(simulator + " Liberty bank crossing keeps RTL data lanes and mux control", {
    skip: !fixture,
  }, () => {
    const scope = "clock_liberty_rtl_tb.dut";
    const liberty = [path.join(__dirname, "fixtures/trace/clock_liberty_bus.lib")];
    const clockSources = ["clk_a", "clk_b"].map(name => scope + "." + name);
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, clockSources, liberty }],
    ]);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.sourceGroups.map(({ id, registerCount }) =>
      [id.slice(scope.length + 1), registerCount]).sort(), [
      ["clk_a:rising", 4], ["clk_b:rising", 3],
    ]);
    const dataPaths = [[3, 0, 0], [5, 1, 1], [4, 2, 1], [4, 2, 2], [5, 1, 2]]
      .map(([source, intermediate, lane]) => [
        "launch.Q[" + source + "]", "launch.QN[" + source + "]",
        "launch_data[" + (source + 4) + "]", "reordered[" + intermediate + "]",
        "route[" + lane + "]", "capture.D[" + lane + "]",
        "capture.Q[" + (5 - lane) + "]",
      ]);
    const controlPaths = [0, 1, 2].map(lane => [
      "choose_q", "route[" + lane + "]", "capture.D[" + lane + "]",
      "capture.Q[" + (5 - lane) + "]",
    ]);
    assert.deepEqual(result.crossings.map(({ path }) =>
      path.map(signal => signal.slice(scope.length + 1))).sort(),
      [...dataPaths, ...controlPaths].sort());
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_LIBERTY_DYNAMIC],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LIBERTY_DYNAMIC],
]) {
  test(simulator + " Liberty bank resolves possible lanes of dynamic selections and shifts", {
    skip: !fixture,
  }, () => {
    const scope = "clock_liberty_dynamic_tb.dut";
    const liberty = [path.join(__dirname, "fixtures/trace/clock_liberty_bus.lib")];
    const clockSources = ["clk_a", "clk_b"].map(name => scope + "." + name);
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, clockSources, liberty }],
    ]);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.sourceGroups.map(({ id, registerCount }) =>
      [id.slice(scope.length + 1), registerCount]).sort(), [
      ["clk_a:rising", 4], ["clk_b:rising", 12],
    ]);
    const expectedLanes = {
      select: [[3, 4], [4, 5], [3, 4]],
      shift: [[4, 5], [3, 4], [3]],
      arithmetic: [[5], [4, 5], [3, 4]],
      descending: [[], [3, 4], [3]],
    };
    const expected = Object.entries(expectedLanes).flatMap(([capture, lanes]) =>
      lanes.flatMap((data, index) => {
        const destination = "capture_" + capture + ".Q[" + (5 - index) + "]";
        return data.length ? [
          ["select_q", destination],
          ...data.map(bit => ["launch.Q[" + bit + "]", destination]),
        ] : [];
      }));
    const relative = signal => signal.slice(scope.length + 1);
    assert.deepEqual(result.crossings.map(({ source, destination }) =>
      [relative(source), relative(destination)]).sort(), expected.sort());
    const ascending = result.crossings.find(({ source, destination }) =>
      relative(source) === "launch.Q[5]" &&
      relative(destination) === "capture_select.Q[4]");
    assert.deepEqual(ascending.path.map(relative), [
      "launch.Q[5]", "launch_data[2]", "ascending_data[0]", "selected[1]",
      "capture_select.D[1]", "capture_select.Q[4]",
    ]);
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_LIBERTY_WRITE],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LIBERTY_WRITE],
]) {
  test(simulator + " Liberty bank retains only reachable lanes of dynamic writes", {
    skip: !fixture,
  }, () => {
    const scope = "clock_liberty_write_tb.dut";
    const liberty = [path.join(__dirname, "fixtures/trace/clock_liberty_bus.lib")];
    const clockSources = ["clk_a", "clk_b"].map(name => scope + "." + name);
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, clockSources, liberty }],
    ]);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.sourceGroups.map(({ registerCount }) => registerCount).sort((a, b) => a - b), [4, 9]);
    const expectedLanes = {
      single: [[], [5], [5]],
      ascending: [[5], [4, 5], [4]],
      descending: [[], [4], [3, 4]],
    };
    const expected = Object.entries(expectedLanes).flatMap(([capture, lanes]) =>
      lanes.flatMap((sources, offset) => {
        const destination = "capture_" + capture + ".Q[" + (5 - offset) + "]";
        return sources.length ? [
          ["choose_q", destination],
          ...sources.map(bit => ["launch.Q[" + bit + "]", destination]),
        ] : [];
      }));
    const relative = signal => signal.slice(scope.length + 1);
    assert.deepEqual(result.crossings.map(({ source, destination }) =>
      [relative(source), relative(destination)]).sort(), expected.sort());
    const clipped = result.crossings.find(({ source, destination }) =>
      relative(source) === "launch.Q[4]" &&
      relative(destination) === "capture_descending.Q[3]");
    assert.deepEqual(clipped.path.map(relative), [
      "launch.Q[4]", "launch_data[1]", "descending_write[0]",
      "capture_descending.D[2]", "capture_descending.Q[3]",
    ]);
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_LIBERTY_PORT_WIDTH],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LIBERTY_PORT_WIDTH],
]) {
  test(simulator + " Liberty bank preserves truncation and sign extension across ports", {
    skip: !fixture,
  }, () => {
    const scope = "clock_liberty_port_width_tb.dut";
    const liberty = [path.join(__dirname, "fixtures/trace/clock_liberty_bus.lib")];
    const clockSources = ["clk_a", "clk_b"].map(name => scope + "." + name);
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, clockSources, liberty }],
    ]);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(
      result.sourceGroups.map(({ registerCount }) => registerCount).sort((a, b) => a - b),
      [6, 15],
    );
    const expected = [
      ["zero", "launch", [null, 4, 3]],
      ["sign", "launch", [4, 4, 3]],
      ["slice", "launch", [null, 4, 3]],
      ["truncate", "launch_wide", [5, 4, 3]],
      ["wide", "launch_wide", [5, 5, 5]],
    ].flatMap(([capture, launch, bits]) => bits.flatMap((bit, offset) =>
      bit === null ? [] : [
        [launch + ".Q[" + bit + "]", "capture_" + capture + ".Q[" + (5 - offset) + "]"],
      ],
    ));
    const relative = signal => signal.slice(scope.length + 1);
    assert.deepEqual(result.crossings.map(({ source, destination }) =>
      [relative(source), relative(destination)]).sort(), expected.sort());
    const extension = result.crossings.find(({ destination }) =>
      relative(destination) === "capture_sign.Q[5]");
    assert.deepEqual(extension.path.map(relative), [
      "launch.Q[4]", "narrow[1]", "signed_narrow[1]", "capture_sign.D[0]", "capture_sign.Q[5]",
    ]);
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_LIBERTY_PORT_SELECT],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LIBERTY_PORT_SELECT],
]) {
  test(simulator + " Liberty bank follows dynamic input-port data and selector bits", {
    skip: !fixture,
  }, () => {
    const scope = "clock_liberty_port_select_tb.dut";
    const liberty = [path.join(__dirname, "fixtures/trace/clock_liberty_bus.lib")];
    const clockSources = ["clk_a", "clk_b"].map(name => scope + "." + name);
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, clockSources, liberty }],
    ]);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.sourceGroups.map(({ registerCount }) => registerCount).sort((a,b) => a - b), [4, 6]);
    const expected = [
      ["capture_bit.Q[3]", [3, 4]],
      ["capture_pair.Q[3]", [3, 4]],
      ["capture_pair.Q[4]", [4, 5]],
    ].flatMap(([destination, bits]) => [
      ["choose_q", destination],
      ...bits.map(bit => ["launch.Q[" + bit + "]", destination]),
    ]);
    const relative = signal => signal.slice(scope.length + 1);
    assert.deepEqual(result.crossings.map(({ source, destination }) =>
      [relative(source), relative(destination)]).sort(), expected.sort());
    const control = result.crossings.find(({ source, destination }) =>
      relative(source) === "choose_q" && relative(destination) === "capture_pair.Q[4]");
    assert.deepEqual(control.path.map(relative), ["choose_q", "capture_pair.D[1]", "capture_pair.Q[4]"]);
  });
}
for (const [simulator, fixture] of [
  ["VCS KDB", process.env.WAVE_TEST_VCS_LIBERTY_PORT_OUTPUT],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LIBERTY_PORT_OUTPUT],
]) {
  test(simulator + " Liberty bank follows dynamic output-port data and selector bits", {
    skip: !fixture,
  }, () => {
    const scope = "clock_liberty_port_select_tb.dut";
    const liberty = [path.join(__dirname, "fixtures/trace/clock_liberty_bus.lib")];
    const clockSources = ["clk_a", "clk_b"].map(name => scope + "." + name);
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { instance: scope, clockSources, liberty }],
    ]);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.sourceGroups.map(({ registerCount }) => registerCount)
      .sort((a, b) => a - b), [4, 6]);
    const expected = [
      ["capture_bit.Q[3]", [3]],
      ["capture_pair.Q[3]", [3]],
      ["capture_pair.Q[4]", [3, 4]],
      ["capture_pair.Q[5]", [4, 5]],
    ].flatMap(([destination, bits]) => [
      ["choose_q", destination],
      ...bits.map(bit => ["launch.Q[" + bit + "]", destination]),
    ]);
    const relative = signal => signal.slice(scope.length + 1);
    assert.deepEqual(result.crossings.map(({ source, destination }) =>
      [relative(source), relative(destination)]).sort(), expected.sort());
    const crossing = result.crossings.find(({ source, destination }) =>
      relative(source) === "launch.Q[3]" && relative(destination) === "capture_pair.Q[4]");
    assert.deepEqual(crossing.path.map(relative), [
      "launch.Q[3]", "launch_data[1]", "capture_pair.D[1]", "capture_pair.Q[4]",
    ]);
  });
}
for (const [simulator, fixture, wide] of [
  ["VCS KDB", process.env.WAVE_TEST_VCS_LIBERTY_PORT_OFFSET, false],
  ["Verdi NPI", process.env.WAVE_TEST_NPI_LIBERTY_PORT_OFFSET, false],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LIBERTY_PORT_OFFSET, false],
  ["VCS KDB", process.env.WAVE_TEST_VCS_LIBERTY_PORT_WIDE_OFFSET, true],
  ["Verdi NPI", process.env.WAVE_TEST_NPI_LIBERTY_PORT_WIDE_OFFSET, true],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LIBERTY_PORT_WIDE_OFFSET, true],
]) {
  test(simulator + " Liberty bank excludes unreachable lanes of " +
    (wide ? "a wide" : "an") + " offset output part", {
    skip: !fixture,
  }, () => {
    const scope = "clock_liberty_port_select_tb.dut";
    const liberty = [path.join(__dirname, "fixtures/trace/clock_liberty_bus.lib")];
    const clockSources = ["clk_a", "clk_b"].map(name => scope + "." + name);
    const open = simulator === "Verdi NPI"
      ? { path: "sdk.waveproj", backend: "verdi" }
      : { path: "run.waveproj" };
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", open],
      ["wave_clock_domains", { instance: scope, clockSources, liberty }],
    ]);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.sourceGroups.map(({ registerCount }) => registerCount)
      .sort((a, b) => a - b), [4, 6]);
    const expected = [
      ["capture_bit.Q[4]", [3]],
      ["capture_pair.Q[3]", [3]],
      ["capture_pair.Q[4]", [3, 4]],
      ["capture_pair.Q[5]", wide ? [3, 4, 5] : [4, 5]],
    ].flatMap(([destination, bits]) => [
      ["choose_q", destination],
      ...bits.map(bit => ["launch.Q[" + bit + "]", destination]),
    ]);
    const relative = signal => signal.slice(scope.length + 1);
    assert.deepEqual(result.crossings.map(({ source, destination }) =>
      [relative(source), relative(destination)]).sort(), expected.sort());
    const crossing = result.crossings.find(({ source, destination }) =>
      relative(source) === "launch.Q[3]" && relative(destination) === "capture_bit.Q[4]");
    assert.deepEqual(crossing.path.map(relative), [
      "launch.Q[3]", "launch_data[1]", "capture_bit.D[1]", "capture_bit.Q[4]",
    ]);
    if (wide) {
      assert.deepEqual(result.sourceGroups.map(group => [
        group.source.slice(scope.length + 1), group.flipFlopCount,
        group.latchBitCount, group.storageCountComplete,
      ]).sort(), [["clk_a", 8, 0, true], ["clk_b", 6, 0, true]]);
      const selector = result.crossings.find(({ source, destination }) =>
        relative(source) === "choose_q" && relative(destination) === "capture_bit.Q[4]");
      assert.deepEqual(selector.path.map(relative), [
        "choose_q", "choose_q[0]", "launch_data[1]", "capture_bit.D[1]", "capture_bit.Q[4]",
      ]);
    }
  });
}
for (const [simulator, fixture, mode] of [
  ["VCS KDB", process.env.WAVE_TEST_VCS_CLOCK_STORAGE, "fixed"],
  ["Verdi NPI", process.env.WAVE_TEST_NPI_CLOCK_STORAGE, "fixed"],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_STORAGE, "fixed"],
  ["VCS KDB", process.env.WAVE_TEST_VCS_DYNAMIC_CLOCK_STORAGE, "dynamic"],
  ["Verdi NPI", process.env.WAVE_TEST_NPI_DYNAMIC_CLOCK_STORAGE, "dynamic"],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_DYNAMIC_CLOCK_STORAGE, "dynamic"],
  ["VCS KDB", process.env.WAVE_TEST_VCS_SIGNED_CLOCK_STORAGE, "signed"],
  ["Verdi NPI", process.env.WAVE_TEST_NPI_SIGNED_CLOCK_STORAGE, "signed"],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_SIGNED_CLOCK_STORAGE, "signed"],
  ["VCS KDB", process.env.WAVE_TEST_VCS_MATRIX_CLOCK_STORAGE, "matrix"],
  ["Verdi NPI", process.env.WAVE_TEST_NPI_MATRIX_CLOCK_STORAGE, "matrix"],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_MATRIX_CLOCK_STORAGE, "matrix"],
  ["VCS KDB", process.env.WAVE_TEST_VCS_MATRIX_PART_STORAGE, "matrix-part"],
  ["Verdi NPI", process.env.WAVE_TEST_NPI_MATRIX_PART_STORAGE, "matrix-part"],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_MATRIX_PART_STORAGE, "matrix-part"],
]) {
  test(simulator + " clock storage counts " + mode + " lanes once per source group", {
    skip: !fixture,
  }, () => {
    const scope = "clock_storage_tb.dut";
    const clockSources = ["clk_a", "clk_b"].map(name => scope + "." + name);
    const open = simulator === "Verdi NPI"
      ? { path: "sdk.waveproj", backend: "verdi" }
      : { path: "run.waveproj" };
    const [, result] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", open],
      ["wave_clock_domains", { instance: scope, clockSources }],
    ]);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.sourceGroups.map(group => [
      group.source.slice(scope.length + 1), group.flipFlopCount,
      group.latchBitCount, group.storageCountComplete,
    ]).sort(), {
      fixed: [["clk_a", 8, 3, true], ["clk_b", 2, 0, true]],
      dynamic: [["clk_a", 8, 12, true], ["clk_b", 7, 0, true]],
      signed: [["clk_a", 8, 7, true], ["clk_b", 7, 0, true]],
      matrix: [["clk_a", 8, 3, true], ["clk_b", 10, 0, true]],
      "matrix-part": [["clk_a", 8, 3, true], ["clk_b", 10, 0, true]],
    }[mode]);
  });
}
for (const [simulator, fixture] of [
  ["VCS KDB", process.env.WAVE_TEST_VCS_MATRIX_SPILL],
  ["Verdi NPI", process.env.WAVE_TEST_NPI_MATRIX_SPILL],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_MATRIX_SPILL],
]) {
  test(simulator + " temporal trace observes a packed part write crossing a row boundary", {
    skip: !fixture,
  }, () => {
    const open = simulator === "Verdi NPI"
      ? { path: "sdk.waveproj", backend: "verdi" }
      : { path: "run.waveproj" };
    const [, trace] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", open],
      ["wave_trace_context", {
        signal: "clock_storage_tb.dut.matrix_q", filelist: "sources.f",
        tick: "3", historyStart: "0",
      }],
    ]);
    const [candidate] = trace.context.assignmentCandidates.candidates;
    assert.equal(candidate.status, "consistentWithObservations");
    assert.equal(candidate.targetIndex.layout, "flattenedObserved");
    assert.deepEqual(candidate.targetIndex.targetRange, [4, 3]);
    assert.deepEqual(
      [candidate.value.expected, candidate.value.observed, candidate.value.match],
      ["10", "10", true],
    );
  });
}
test("VCS packed indexed part writes retain recorded ranges and same-value commits", {
  skip: !process.env.WAVE_TEST_VCS_MATRIX_PART_COMMIT,
}, () => {
  const workspace = path.resolve(process.env.WAVE_TEST_VCS_MATRIX_PART_COMMIT);
  const waveform = path.join(workspace, "probed-linked/trace.vcd");
  const buildManifest = path.join(workspace, "build.json");
  const executionLog = path.join(workspace, "sealed.jsonl");
  const design = process.env.WAVE_TEST_VCS_MATRIX_SPILL;
  assert.ok(design);
  const [, , spill, sameValue] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(design, "simv.daidir") }],
    ...[["matrix_q[4]", "3"], ["matrix_q[2]", "15"]].map(([leaf, tick]) =>
      ["wave_trace_context", {
        waveform, buildManifest, executionLog, tick, historyStart: "0", detail: "full",
        signal: "clock_storage_tb.dut." + leaf,
      }]),
  ]);
  const changed = spill.context.temporalTrace.nodes[0];
  assert.deepEqual(changed.recordedWriter.targetRange, [4, 3]);
  assert.equal(changed.recordedWriter.evaluation.operandValues.d, "00000110");
  assert.equal(changed.valueChangeOrdinal, 5);
  const stable = sameValue.context.temporalTrace.nodes[0];
  assert.equal(stable.executionOnly, true);
  assert.equal(stable.sameValueWrite, true);
  assert.equal(stable.recordedWriter.commitOrdinal, 16);
  assert.deepEqual(stable.recordedWriter.targetRange, [2, 1]);
});
test("VCS native callback selections resolve direction and signedness against verified RTL", {
  skip: !process.env.WAVE_TEST_VCS_NATIVE_RANGE,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_NATIVE_RANGE);
  const waveform = path.join(fixture, "native/trace.vcd");
  const cases = [
    ["up", [1, -1], [1, 0], [2, 0], [2, 0]],
    ["down", [-1, -3], undefined, [0, -2], [0, 0]],
    ["asc", [6, 8], [6, 7], [7, 9], [7, 7]],
    ["fixed_q", [7, 5], [7, 5], [7, 5], [7, 5]],
    ["bit_q", [-1, -1], undefined, [0, 0], [0, 0]],
  ];
  const query = (name, verified = true) => ["wave_trace_context", {
    waveform, signal: "range_tb.dut." + name, tick: "5", historyStart: "0",
    executionLog: "native/sealed.jsonl", detail: "full",
    ...(verified ? { buildManifest: "native/build.json" } : {}),
  }];
  const [, , unverified, ...results] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "native/simv.daidir" }],
    query("up", false),
    ...cases.map(([name]) => query(name)),
  ]);
  assert.equal(unverified.context.sourceMatch, "unverified");
  assert(!unverified.execution.events.some(event => event.statementTarget));
  for (const [index, [name, attempt1, range1, attempt3, range3]] of cases.entries()) {
    const trace = results[index];
    assert.equal(trace.context.sourceMatch, "matched");
    assert(!trace.execution.events.some(event => event.kind === "assignment-committed"));
    const entries = trace.execution.events.filter(event => event.kind === "assignment-entered");
    assert.deepEqual(entries.map(event => event.tick), ["1", "3", "5"]);
    for (const [event, attemptedRange, writableRange] of [
      [entries[0], attempt1, range1], [entries[1], attempt3, range3],
    ]) {
      const target = event.statementTarget;
      assert.equal(target.status, writableRange ? "selected" : "outOfRange");
      assert.deepEqual(target.attemptedRange, attemptedRange);
      assert.deepEqual(target.writableRange, writableRange);
      assert.ok(trace.assignments[target.assignment].targets.includes(trace.root));
    }
    if (name !== "fixed_q") {
      assert.match(entries[2].statementSelection.indexBits, /[xz]/);
      assert.equal(entries[2].statementTarget.status, "unknownIndex");
    }
  }
  assert.match(results[0].report, /Selection at entry \[1:-1\] · In-range bits \[1:0\]/);
});

test("VCS native replay pairs ordered changes without claiming ambiguous or same-value writes", {
  skip: !process.env.WAVE_TEST_VCS_NATIVE_WRITES,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_NATIVE_WRITES, "fixed");
  const waveform = path.join(fixture, "trace.vcd");
  const cases = [
    ["q", "2"], ["q", "4"], ["q[0]", "6"], ["q[0]", "8"],
  ];
  const [, , first, held, changed, ambiguous] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ...cases.map(([name, tick]) => ["wave_trace_context", {
      waveform, signal: "mixed_store_tb.dut." + name, tick,
      executionLog: "sealed.jsonl", buildManifest: "build.json", historyStart: "0", detail: "full",
    }]),
  ]);
  const at = (trace, tick) => trace.context.temporalTrace.nodes.filter(node =>
    node.signal === trace.root && node.tick === tick);
  const links = (trace, tick) => at(trace, tick).map(node => [
    node.valueChangeOrdinal, node.nativeStatementWrite?.entryOrdinal,
    node.nativeStatementWrite?.range, node.nativeStatementWrite?.rhsSample,
  ]);
  assert.deepEqual(links(first, "2"), [
    [5, 3, [7, 7], "0"], [4, 0, [1, 0], "001"], [2, 1, [0, 0], "100"],
  ]);
  assert.equal(first.execution.statementScope, true);
  assert.deepEqual(at(held, "4"), []);
  assert.deepEqual(links(changed, "6"), [[9, 8, [0, 0], "000"]]);
  assert.deepEqual(links(ambiguous, "8"), [[12, undefined, undefined, undefined]]);
  for (const trace of [first, held, changed, ambiguous]) {
    assert(!trace.execution.events.some(event => event.kind === "assignment-committed"));
    assert(!trace.context.temporalTrace.nodes.some(node => node.recordedWriter));
  }
});

test("VCS native whole writes distinguish observed changes from same-value entries", {
  skip: !process.env.WAVE_TEST_VCS_NATIVE_HOLD,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_NATIVE_HOLD, "final");
  const waveform = path.join(fixture, "trace.vcd");
  const scope = "native_hold_tb.dut";
  const cases = [["q", "3"], ["q", "6"], ["q", "8"], ["pair", "6"], ["packed_q", "6"], ["forced_q", "6"]];
  const opener = [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
  ];
  const query = (name, tick) => ({
    waveform, signal: scope + "." + name, tick, historyStart: "0",
    detail: "full", buildManifest: "build.json",
  });
  const [, , held, ambiguous, disabled, invalid, packed, forced] = callTraceMcp(fixture, [
    ...opener,
    ...cases.map(([name, tick]) => ["wave_trace_context", {
      ...query(name, tick), executionLog: "sealed.jsonl",
    }]),
  ]);
  const at = (trace, tick) => trace.execution.events.filter(event => event.tick === tick);
  const nodeAt = (trace, tick) =>
    trace.context.temporalTrace.nodes.find(node => node.signal === trace.root && node.tick === tick);
  for (const trace of [held, ambiguous, disabled, invalid, packed])
    assert.equal(trace.buildVerification.status, "matched");
  assert.deepEqual(at(held, "3").map(event => [
    event.kind, event.writeKind, event.statementTarget?.writableRange, event.rhsSample,
  ]), [
    ["assignment-entered", "blocking", [0, 0], "0"],
    ["assignment-entered", "nonblocking", [0, 0], "0"],
  ]);
  assert.equal(nodeAt(held, "3"), undefined);
  assert.deepEqual(at(disabled, "8"), []);
  assert.equal(at(invalid, "6").length, 1);
  assert.equal(at(invalid, "6")[0].statementTarget.status, "outOfRange");
  assert.equal(at(forced, "6").length, 1);
  assert.equal(at(forced, "6")[0].kind, "assignment-entered");
  assert.equal(at(forced, "6")[0].rhsSample, "1");
  assert.equal(nodeAt(forced, "6"), undefined);

  const verifyAmbiguous = (events, node) => {
    const [blocking, nba, change] = events;
    assert.deepEqual(events.map(event => event.kind),
      ["assignment-entered", "assignment-entered", "signal-value-changed"]);
    assert.equal(blocking.writeKind, "blocking");
    assert.equal(nba.writeKind, "nonblocking");
    assert.ok(blocking.ordinal < nba.ordinal && nba.ordinal < change.ordinal);
    assert.equal(node.valueChangeOrdinal, change.ordinal);
    assert.equal(node.nativeStatementWrite, undefined);
  };
  verifyAmbiguous(at(ambiguous, "6"), nodeAt(ambiguous, "6"));
  const packedEntry = at(packed, "6").find(event => event.kind === "assignment-entered");
  assert.deepEqual(packedEntry.statementSelection, { wholeWidth: 3 });
  assert.deepEqual(nodeAt(packed, "6").nativeStatementWrite, {
    assignment: packedEntry.statementTarget.assignment, entryOrdinal: packedEntry.ordinal,
    range: [0, 2], rhsSample: "101",
  });

  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const clock = scope + ".clk";
  const [, , , paused, liveQ, livePacked] = callTraceMcp(fixture, [
    ...opener,
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: [scope], signals: [scope + ".q", scope + ".packed_q", clock],
    }],
    ["wave_live_control", { action: "stepClock", signal: clock, cycles: 3 }],
    ["wave_live_trace", query("q", "6")],
    ["wave_live_trace", query("packed_q", "6")],
  ]);
  assert.equal(paused.snapshot.tick, "6");
  assert.equal(liveQ.buildVerification.status, "matched");
  verifyAmbiguous(liveQ.execution.filter(event => event.tick === "6"), nodeAt(liveQ, "6"));
  assert.equal(livePacked.buildVerification.status, "matched");
  assert.deepEqual(nodeAt(livePacked, "6").nativeStatementWrite.range, [0, 2]);
});

test("VCS native entry samples constrain delayed callback attribution without creating commits", {
  skip: !process.env.WAVE_TEST_VCS_NATIVE_ENTRY,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_NATIVE_ENTRY, "final");
  const waveform = path.join(fixture, "trace.vcd");
  const scope = "native_hold_tb.dut";
  const query = (signal, tick) => ({
    waveform, signal: scope + "." + signal, tick, historyStart: "0",
    detail: "full", buildManifest: "build.json",
  });
  const opener = [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
  ];
  const [, , held, mixed, forced, pair] = callTraceMcp(fixture, [
    ...opener,
    ...[["q", "3"], ["q", "6"], ["forced_q", "6"], ["pair", "3"]].map(([name, tick]) => [
      "wave_trace_context", { ...query(name, tick), executionLog: "sealed.jsonl" },
    ]),
  ]);
  const at = (events, tick) => events.filter(event => event.tick === tick && event.kind === "assignment-entered")
    .map(event => [event.writeKind, event.targetValueAtEntry, event.rhsSample]);
  const checkBlockingWriter = (trace, events) => {
    const [blocking, nba, change] = events.filter(event => event.tick === "6");
    assert.ok(blocking.ordinal < nba.ordinal && nba.ordinal < change.ordinal);
    const node = trace.context.temporalTrace.nodes.find(node => node.signal === trace.root && node.tick === "6");
    assert.equal(node.valueChangeOrdinal, change.ordinal);
    assert.equal(node.nativeStatementWrite.entryOrdinal, blocking.ordinal);
    assert.deepEqual(node.nativeStatementWrite.range, [0, 0]);
  };
  assert.deepEqual(at(held.execution.events, "3"), [["blocking", "0", "0"], ["nonblocking", "0", "0"]]);
  assert.match(held.report, /Target at entry 0 · RHS matches target at entry/);
  assert.deepEqual(at(mixed.execution.events, "6"), [["blocking", "0", "1"], ["nonblocking", "1", "1"]]);
  checkBlockingWriter(mixed, mixed.execution.events);
  assert.deepEqual(at(forced.execution.events, "6"), [["blocking", "0", "1"]]);
  assert.match(forced.report, /Target at entry 0 · RHS differs from target at entry/);
  assert.deepEqual(at(pair.execution.events, "3"), [["nonblocking", "x0", "0"]]);
  assert.ok([held, mixed, forced, pair].every(trace =>
    trace.execution.events.every(event => event.kind !== "assignment-committed")));

  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const inconsistentLog = path.join(run, "inconsistent.jsonl");
  const records = fs.readFileSync(path.join(fixture, "sealed.jsonl"), "utf8").trimEnd().split("\n").map(JSON.parse);
  const nbaEntry = records.find(event => event.tick === "6" && event.signal === "q" && event.writeKind === "nonblocking");
  nbaEntry.targetValueAtEntry = "x";
  fs.writeFileSync(inconsistentLog, records.map(event => JSON.stringify(event)).join("\n") + "\n");
  const [, , inconsistent] = callTraceMcp(fixture, [
    ...opener,
    ["wave_trace_context", { ...query("q", "6"), executionLog: inconsistentLog }],
  ]);
  assert.equal(at(inconsistent.execution.events, "6")[1][1], "x");
  const inconsistentNode = inconsistent.context.temporalTrace.nodes.find(node =>
    node.signal === inconsistent.root && node.tick === "6");
  const observedChange = mixed.execution.events.find(event => event.tick === "6" && event.kind === "signal-value-changed");
  assert.equal(inconsistentNode.valueChangeOrdinal, observedChange.ordinal);
  assert.equal(inconsistentNode.nativeStatementWrite, undefined);

  const clock = scope + ".clk";
  const [, , , paused, live] = callTraceMcp(fixture, [
    ...opener,
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: [scope], signals: [scope + ".q", clock],
    }],
    ["wave_live_control", { action: "stepClock", signal: clock, cycles: 3 }],
    ["wave_live_trace", query("q", "6")],
  ]);
  assert.equal(paused.snapshot.tick, "6");
  assert.deepEqual(at(live.execution, "6"), at(mixed.execution.events, "6"));
  checkBlockingWriter(live, live.execution);
  assert.ok(live.execution.every(event => event.kind !== "assignment-committed"));
});

test("VCS native packed part changes resolve sampled coordinates against the verified waveform", {
  skip: !process.env.WAVE_TEST_VCS_NATIVE_PACKED,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_NATIVE_PACKED, "native");
  const waveform = path.join(fixture, "trace.vcd");
  const cases = [
    { name: "up_q", tick: "3", prefix: "1", attempt: [9, 7], range: [7, 7], value: "1xxxxxxx" },
    { name: "down_q", tick: "3", prefix: "1", attempt: [7, 5], range: [7, 5], value: "001xxxxx" },
    { name: "down_q", tick: "7", prefix: "0", value: "101xxxxx" },
    { name: "down_q", tick: "11", prefix: "0", attempt: [0, -2], range: [0, 0], value: "101xxxx1" },
    { name: "blocking_q", tick: "11", prefix: "0", attempt: [0, -2], range: [0, 0], value: "101xxxx0" },
    { name: "down_q", tick: "17", prefix: "0", value: "001xxxx1" },
    { name: "down_q", tick: "19", prefix: "0", unknown: true },
  ];
  const [, , ...traces] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ...cases.map(({ name, tick }) => ["wave_trace_context", {
      waveform, signal: "packed_edge_tb.dut." + name, tick, historyStart: "0", detail: "full",
      executionLog: "packed-sealed.jsonl", buildManifest: "build.json",
    }]),
  ]);
  for (const [index, expected] of cases.entries()) {
    const { tick, prefix, attempt, range, value, unknown } = expected;
    const trace = traces[index];
    assert.equal(trace.context.sourceMatch, "matched");
    const events = trace.execution.events.filter(event => event.tick === tick);
    const entry = events.find(event => event.kind === "assignment-entered");
    assert.deepEqual(entry.statementSelection.packedPrefix, [{ indexBits: prefix, signed: false }]);
    const callback = events.find(event => event.kind === "signal-value-changed");
    assert.equal(callback?.value, value);
    const node = trace.context.temporalTrace.nodes.find(node => node.signal === trace.root && node.tick === tick);
    if (range) {
      assert.deepEqual(entry.statementTarget.attemptedRange, attempt);
      assert.deepEqual(entry.statementTarget.writableRange, range);
      const { assignment } = entry.statementTarget;
      assert.equal(node.valueChangeOrdinal, callback.ordinal);
      assert.deepEqual(node.nativeStatementWrite, {
        assignment, entryOrdinal: entry.ordinal, range, rhsSample: "001",
      });
    } else {
      assert.equal(entry.statementTarget?.status, unknown ? "unknownIndex" : undefined);
      assert.equal(node?.nativeStatementWrite, undefined);
    }
    assert(!events.some(event => event.kind === "assignment-committed"));
  }
  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const scope = "packed_edge_tb.dut";
  const signal = scope + ".down_q";
  const [, , , paused, live] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: [scope], signals: [signal, scope + ".clk"],
    }],
    ["wave_live_control", { action: "stepClock", signal: scope + ".clk", cycles: 4 }],
    ["wave_live_trace", {
      waveform, signal, tick: "7", historyStart: "0", detail: "full", buildManifest: "build.json",
    }],
  ]);
  assert.equal(paused.snapshot.tick, "7");
  assert.equal(live.buildVerification.status, "matched");
  const change = live.execution.find(event => event.tick === "7" && event.kind === "signal-value-changed");
  const node = live.context.temporalTrace.nodes.find(node => node.signal === live.root && node.tick === "7");
  assert.equal(node.valueChangeOrdinal, change.ordinal);
  assert.equal(node.nativeStatementWrite, undefined);
});

test("VCS native packed bits, rows and fixed slices retain their flat write ranges", {
  skip: !process.env.WAVE_TEST_VCS_NATIVE_PACKED_SELECT,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_NATIVE_PACKED_SELECT, "native");
  const waveform = path.join(fixture, "trace.vcd");
  const scope = "packed_select_tb.dut";
  const cases = [
    ["dyn_q", "3", [6, 6], "1", "x1xxxxxx"],
    ["dyn_q", "7", [1, 1], "1", "x1xxxx1x"],
    ["slice_q", "3", [6, 5], "11", "x11xxxxx"],
    ["slice_q", "7", [2, 1], "01", "x11xx01x"],
    ["row_q", "3", [7, 4], "0011", "0011xxxx"],
    ["row_q", "7", [3, 0], "0101", "00110101"],
    ["fixed_q", "3", [2, 1], "11", "xxxxx11x"],
    ["bit_q", "3", [2, 2], "1", "xxxxx1xx"],
  ];
  const opener = [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
  ];
  const query = (name, tick) => ({
    waveform, signal: scope + "." + name, tick, historyStart: "0", detail: "full",
    buildManifest: "build.json",
  });
  const replay = (name, tick) => ["wave_trace_context", {
    ...query(name, tick), executionLog: "sealed.jsonl",
  }];
  const [, , ...traces] = callTraceMcp(fixture, [
    ...opener,
    ...cases.map(([name, tick]) => replay(name, tick)),
    ...["9", "11", "13", "15"].map(tick => replay("dyn_q", tick)),
  ]);
  const nodeAt = (trace, tick) =>
    trace.context.temporalTrace.nodes.find(node => node.signal === trace.root && node.tick === tick);
  for (const [index, [, tick, range, rhsSample, value]] of cases.entries()) {
    const trace = traces[index];
    assert.equal(trace.buildVerification.status, "matched");
    const entry = trace.execution.events.find(event => event.tick === tick && event.kind === "assignment-entered");
    const node = nodeAt(trace, tick);
    assert.deepEqual(entry.statementTarget.writableRange, range);
    assert.equal(node.value, value);
    assert.deepEqual(node.nativeStatementWrite, {
      assignment: entry.statementTarget.assignment, entryOrdinal: entry.ordinal, range, rhsSample,
    });
  }
  for (const [index, tick] of ["9", "11", "13", "15"].entries()) {
    const trace = traces[cases.length + index];
    const entry = trace.execution.events.find(event => event.tick === tick && event.kind === "assignment-entered");
    assert.equal(entry.statementTarget?.status, index < 2 ? undefined : "unknownIndex");
    assert.equal(nodeAt(trace, tick), undefined);
  }

  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const watched = [...new Set(cases.map(([name]) => scope + "." + name)), scope + ".clk"];
  const [, , , paused, dyn, slice, row, fixed] = callTraceMcp(fixture, [
    ...opener,
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: [scope], signals: watched,
    }],
    ["wave_live_control", { action: "stepClock", signal: scope + ".clk", cycles: 2 }],
    ...["dyn_q", "slice_q", "row_q", "fixed_q"].map(name => ["wave_live_trace", query(name, "3")]),
  ]);
  assert.equal(paused.snapshot.tick, "3");
  for (const [trace, range] of [[dyn, [6, 6]], [slice, [6, 5]], [row, [7, 4]], [fixed, [2, 1]]]) {
    assert.equal(trace.buildVerification.status, "matched");
    assert.deepEqual(nodeAt(trace, "3").nativeStatementWrite.range, range);
  }
});

test("VCS native fixed packed slices resolve parameter bounds per instance", {
  skip: !process.env.WAVE_TEST_VCS_NATIVE_PACKED_BOUNDS,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_NATIVE_PACKED_BOUNDS, "native");
  const waveform = path.join(fixture, "trace.vcd");
  const cases = [
    ["dut.q", "3", [10, 8], "x101xxxxxxxx"],
    ["dut.q", "7", [4, 2], "x101xxx001xx"],
    ["dut.asc", "3", [9, 7], "xx101xxxxxxx"],
    ["dut.asc", "7", [3, 1], "xx101xxx001x"],
    ["other.q", "3", [8, 7], "xxx01xxxxxxx"],
    ["other.q", "7", [2, 1], "xxx01xxxx01x"],
    ["other.asc", "3", [7, 6], "xxxx01xxxxxx"],
    ["other.asc", "7", [1, 0], "xxxx01xxxx01"],
  ];
  const query = (name, tick) => ({
    waveform, signal: "packed_bounds_tb." + name, tick, historyStart: "0",
    detail: "full", buildManifest: "build.json",
  });
  const opener = [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
  ];
  const [, , ...traces] = callTraceMcp(fixture, [
    ...opener,
    ...cases.map(([name, tick]) => ["wave_trace_context", {
      ...query(name, tick), executionLog: "sealed.jsonl",
    }]),
    ...["dut.read_q", "other.read_q"].map(name => ["wave_trace_context", query(name, "3")]),
  ]);
  const nodeAt = (trace, tick) =>
    trace.context.temporalTrace.nodes.find(node => node.signal === trace.root && node.tick === tick);
  for (const [index, [, tick, range, value]] of cases.entries()) {
    const trace = traces[index];
    assert.equal(trace.buildVerification.status, "matched");
    const entry = trace.execution.events.find(event => event.tick === tick && event.kind === "assignment-entered");
    assert.equal(entry.statementSelection.spanWidth, range[0] - range[1] + 1);
    assert.deepEqual(entry.statementTarget.writableRange, range);
    const node = nodeAt(trace, tick);
    assert.equal(node.value, value);
    assert.deepEqual(node.nativeStatementWrite, {
      assignment: entry.statementTarget.assignment, entryOrdinal: entry.ordinal,
      range, rhsSample: tick === "3" ? "101" : "001",
    });
  }
  for (const [index, [width, value]] of [[3, "101"], [2, "001"]].entries()) {
    const trace = traces[cases.length + index];
    const assignment = trace.assignments.find(assignment => assignment.targets.includes(trace.root));
    assert.equal(assignment.value.op, "packedPartSelect");
    assert.deepEqual(assignment.value.args[4], { width, ascendingIndices: true, fixedBounds: true });
    assert.equal(nodeAt(trace, "3").value, value);
  }
  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const clock = "packed_bounds_tb.dut.clk";
  const names = ["dut.q", "other.asc"];
  const [, , , paused, ...live] = callTraceMcp(fixture, [
    ...opener,
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: ["packed_bounds_tb.dut", "packed_bounds_tb.other"],
      signals: [clock, ...names.map(name => "packed_bounds_tb." + name)],
    }],
    ["wave_live_control", { action: "stepClock", signal: clock, cycles: 2 }],
    ...names.map(name => ["wave_live_trace", query(name, "3")]),
  ]);
  assert.equal(paused.snapshot.tick, "3");
  for (const [index, range] of [[10, 8], [7, 6]].entries()) {
    assert.equal(live[index].buildVerification.status, "matched");
    assert.deepEqual(nodeAt(live[index], "3").nativeStatementWrite.range, range);
  }
});

test("VCS outer packed slices recover missing left values from verified RTL", {
  skip: !process.env.WAVE_TEST_VCS_NATIVE_OUTER_SLICE,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_NATIVE_OUTER_SLICE, "final");
  const waveform = path.join(fixture, "trace.vcd");
  const scope = "outer_slice_tb.dut";
  const names = ["all_q", "partial_q", "nested_q", "competition_q", "ambiguous_a"];
  const opener = [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
  ];
  const query = (name, tick) => ({
    waveform, signal: scope + "." + name, tick, historyStart: "0",
    detail: "full", buildManifest: "build.json",
  });
  const replay = (name, tick) => ["wave_trace_context", {
    ...query(name, tick), executionLog: "sealed.jsonl",
  }];
  const unverified = replay("all_q", "3");
  delete unverified[1].buildManifest;
  const [, , all, partial, nested, split, competing, sameLine, untrusted] = callTraceMcp(fixture, [
    ...opener, ...names.slice(0, 3).map(name => replay(name, "3")),
    replay("competition_q", "5"), replay("competition_q", "7"),
    replay("ambiguous_a", "3"), unverified,
  ]);
  const changes = (trace, tick) =>
    trace.context.temporalTrace.nodes.filter(node => node.signal === trace.root && node.tick === tick);
  for (const [trace, range] of [[all, [7, 0]], [partial, [11, 4]], [nested, [11, 4]]]) {
    assert.equal(trace.buildVerification.status, "matched");
    const entry = trace.execution.events.find(event => event.tick === "3" && event.kind === "assignment-entered");
    assert.equal(entry.lhsUnavailable, true);
    assert.equal(entry.signal, undefined);
    assert.deepEqual(changes(trace, "3")[0].nativeStatementWrite, {
      assignment: entry.statementTarget.assignment, entryOrdinal: entry.ordinal,
      range, rhsSample: "10100111", rangeSource: "rtl",
    });
    assert.match(trace.report, /Range from RTL/);
  }
  const writes = changes(split, "5").map(node => node.nativeStatementWrite);
  assert.deepEqual(writes.map(write => [write.rhsSample, write.rangeSource]),
    [["11001001", undefined], ["00000110", "rtl"]]);
  for (const [trace, tick] of [[competing, "7"], [sameLine, "3"], [untrusted, "3"]]) {
    assert.equal(changes(trace, tick)[0].nativeStatementWrite, undefined);
    assert.ok(Number.isInteger(changes(trace, tick)[0].valueChangeOrdinal));
  }
  const sameLineEntries = sameLine.execution.events.filter(event =>
    event.tick === "3" && event.kind === "assignment-entered");
  assert.equal(sameLineEntries.length, 2);
  assert.ok(sameLineEntries.every(event => event.statementSite.ambiguous && !event.statementTarget));
  assert.ok(!untrusted.execution.events.some(event => event.lhsUnavailable));

  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const clock = scope + ".clk";
  const [, , , paused, ...live] = callTraceMcp(fixture, [
    ...opener,
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: [scope], signals: [clock, ...names.map(name => scope + "." + name)],
    }],
    ["wave_live_control", { action: "stepClock", signal: clock, cycles: 2 }],
    ...names.slice(0, 3).map(name => ["wave_live_trace", query(name, "3")]),
  ]);
  assert.equal(paused.snapshot.tick, "3");
  for (const [index, range] of [[7, 0], [11, 4], [11, 4]].entries()) {
    assert.equal(live[index].buildVerification.status, "matched");
    assert.ok(live[index].execution.some(event => event.lhsUnavailable && event.tick === "3"));
    const write = changes(live[index], "3")[0].nativeStatementWrite;
    assert.deepEqual(write.range, range);
    assert.equal(write.rangeSource, "rtl");
  }
});

test("VCS trace specializes nested fixed selections in expressions and guards per instance", {
  skip: !process.env.WAVE_TEST_VCS_NESTED_BOUNDS,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_NESTED_BOUNDS, "final");
  const waveform = path.join(fixture, "trace.vcd");
  const cases = [
    { instance: "dut", width: 3, maskRange: [2, 0], values: ["10110", "11110", "10000"] },
    { instance: "other", width: 2, maskRange: [3, 2], values: ["01000", "01110", "01000"] },
  ];
  const query = (instance, signal, tick) => ["wave_trace_context", {
    waveform, signal: "nested_bounds_tb." + instance + "." + signal, tick, historyStart: "0",
    detail: "full", buildManifest: "build.json",
  }];
  const [, , ...traces] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ...cases.flatMap(({ instance }) => [
      query(instance, "combo", "2"),
      ...["3", "5", "9"].map(tick => query(instance, "sampled_q", tick)),
      query(instance, "checked_q", "2"),
    ]),
  ]);
  for (const [index, { width, maskRange, values }] of cases.entries()) {
    const [combo, ...rows] = traces.slice(index * 5, index * 5 + 5);
    const checked = rows.pop();
    for (const trace of [combo, ...rows]) {
      assert.equal(trace.buildVerification.status, "matched");
      const assignment = trace.assignments.find(assignment => assignment.targets.includes(trace.root));
      const [, xor] = assignment.value.args;
      const [, conditional, mask] = xor.args;
      assert.equal(xor.op, "binary");
      assert.equal(conditional.op, "conditional");
      for (const branch of conditional.args.slice(1)) {
        assert.equal(branch.op, "packedPartSelect");
        assert.equal(branch.args[4].width, width);
        assert.equal(branch.args[4].fixedBounds, true);
      }
      assert.equal(mask.op, "select");
      assert.deepEqual(mask.args.slice(1), maskRange);
    }
    for (const [i, trace] of rows.entries()) {
      const [candidate] = trace.context.assignmentCandidates.candidates;
      assert.equal(candidate.status, "consistentWithObservations");
      assert.deepEqual([candidate.value.expected, candidate.value.observed, candidate.value.match],
        [values[i], values[i], true]);
    }
    assert.equal(checked.buildVerification.status, "matched");
    const guards = checked.context.assignmentCandidates.candidates.flatMap(candidate => candidate.guards);
    assert.deepEqual(guards.map(({ value, match }) => [value, match]), [[1, true], [1, false]]);
  }
});

test("VCS native outer projections retain coordinates when the index changes within the slot", {
  skip: !process.env.WAVE_TEST_VCS_DYNAMIC_OUTER,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_DYNAMIC_OUTER, "native");
  const waveform = path.join(fixture, "trace.vcd");
  const scope = "dynamic_outer_tb.dut";
  const cases = [
    ["q", "3", [11, 4], [11, 4], "10101111"],
    ["q", "5", [15, 8], [15, 8], "11001001"],
    ["q", "7", [15, 8], [15, 8], "00011011"],
    ["q", "11", [19, 12], [15, 12], "01010110"],
    ["nested_q", "3", [27, 20], [27, 20], "10101111"],
    ["nested_q", "5", [15, 8], [15, 8], "11001001"],
    ["nested_q", "7", [15, 8], [15, 8], "00011011"],
    ["nested_q", "11", [19, 12], [19, 12], "01010110"],
  ];
  const query = (name, tick) => ({
    waveform, signal: scope + "." + name, tick, historyStart: "0",
    detail: "full", buildManifest: "build.json",
  });
  const opener = [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
  ];
  const [, , ...traces] = callTraceMcp(fixture, [
    ...opener,
    ...[...cases, ["q", "9"], ["nested_q", "9"]].map(([name, tick]) => ["wave_trace_context", {
      ...query(name, tick), executionLog: "sealed.jsonl",
    }]),
  ]);
  const nodeAt = (trace, tick) => trace.context.temporalTrace.nodes.find(node =>
    node.signal === trace.root && node.tick === tick);
  const entryAt = (trace, tick) => trace.execution.events.find(event =>
    event.tick === tick && event.kind === "assignment-entered");
  for (const [index, [name, tick, attemptedRange, range, rhsSample]] of cases.entries()) {
    const trace = traces[index];
    assert.equal(trace.buildVerification.status, "matched");
    const entry = entryAt(trace, tick);
    assert.deepEqual(entry.statementTarget.attemptedRange, attemptedRange);
    assert.deepEqual(entry.statementTarget.writableRange, range);
    assert.deepEqual(nodeAt(trace, tick).nativeStatementWrite, {
      assignment: entry.statementTarget.assignment, entryOrdinal: entry.ordinal, range, rhsSample,
    });
    if (name === "q" && (tick === "5" || tick === "7")) {
      assert.equal(entry.statementSelection.projectedWidth, 4);
      assert.equal(entry.statementSelection.indexBits, "0010");
    }
  }
  for (const trace of traces.slice(cases.length)) {
    assert.equal(entryAt(trace, "9").statementTarget.status, "unknownIndex");
    assert.equal(nodeAt(trace, "9"), undefined);
  }

  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const clock = scope + ".clk";
  const [, , , paused, direct, nested] = callTraceMcp(fixture, [
    ...opener,
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: [scope], signals: [clock, scope + ".q", scope + ".nested_q", scope + ".slot"],
    }],
    ["wave_live_control", { action: "stepClock", signal: clock, cycles: 4 }],
    ...["q", "nested_q"].map(name => ["wave_live_trace", query(name, "7")]),
  ]);
  assert.equal(paused.snapshot.tick, "7");
  for (const trace of [direct, nested]) {
    assert.equal(trace.buildVerification.status, "matched");
    assert.deepEqual(nodeAt(trace, "7").nativeStatementWrite.range, [15, 8]);
  }
});

test("VCS native zero-width packed handles retain fixed and indexed part operands", {
  skip: !process.env.WAVE_TEST_VCS_ZERO_WIDTH_PART,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_ZERO_WIDTH_PART, "native");
  const waveform = path.join(fixture, "trace.vcd");
  const scope = "zero_width_tb.dut";
  const cases = [
    ["fixed_q", [2, 1]], ["indexed_q", [1, 2]],
    ["reverse_q", [2, 2]], ["ascending_q", [1, 2]],
  ];
  const ticks = ["3", "5", "7", "9", "11"];
  const query = (name, tick) => ({
    waveform, signal: scope + "." + name, tick, historyStart: "0",
    detail: "full", buildManifest: "build.json",
  });
  const opener = [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
  ];
  const [, , ...traces] = callTraceMcp(fixture, [
    ...opener,
    ...cases.flatMap(([name]) => ticks.map(tick => ["wave_trace_context", {
      ...query(name, tick), executionLog: "sealed.jsonl",
    }])),
  ]);
  const nodeAt = (trace, tick) => trace.context.temporalTrace.nodes.find(node =>
    node.signal === trace.root && node.tick === tick);
  for (const [i, [, partOperands]] of cases.entries()) {
    for (const [j, tick] of ticks.entries()) {
      const trace = traces[i * ticks.length + j];
      assert.equal(trace.buildVerification.status, "matched");
      const entry = trace.execution.events.find(event =>
        event.tick === tick && event.kind === "assignment-entered");
      assert.deepEqual(entry.statementSelection, {
        partOperands,
        packedPrefix: [{ indexBits: ["00", "01", "01", "xx", "10"][j], signed: false }],
      });
      if (j < 3) {
        const range = j === 0 ? [27, 20] : [11, 4];
        assert.deepEqual(entry.statementTarget.writableRange, range);
        assert.deepEqual(nodeAt(trace, tick).nativeStatementWrite, {
          assignment: entry.statementTarget.assignment, entryOrdinal: entry.ordinal,
          range, rhsSample: ["10101111", "11001001", "00011011"][j],
        });
      } else {
        assert.equal(entry.statementTarget?.status, tick === "9" ? "unknownIndex" : undefined);
        assert.equal(nodeAt(trace, tick), undefined);
      }
    }
  }

  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const clock = scope + ".clk";
  const [, , , paused, ...live] = callTraceMcp(fixture, [
    ...opener,
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: [scope], signals: [clock, ...cases.map(([name]) => scope + "." + name)],
    }],
    ["wave_live_control", { action: "stepClock", signal: clock, cycles: 4 }],
    ...cases.map(([name]) => ["wave_live_trace", query(name, "7")]),
  ]);
  assert.equal(paused.snapshot.tick, "7");
  for (const trace of live) {
    assert.equal(trace.buildVerification.status, "matched");
    assert.deepEqual(nodeAt(trace, "7").nativeStatementWrite.range, [11, 4]);
  }
});

test("VCS native expression coordinates preserve sign without invoking index functions", {
  skip: !process.env.WAVE_TEST_VCS_EXPR_COORDINATE,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_EXPR_COORDINATE, "final");
  const waveform = path.join(fixture, "trace.vcd");
  const scope = "expression_index_tb.dut";
  const query = (name, tick) => ({
    waveform, signal: scope + "." + name, tick, historyStart: "0",
    detail: "full", buildManifest: "build.json",
  });
  const opener = [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
  ];
  const cases = [["matrix_q", "3"], ["matrix_q", "5"], ["scalar_q", "5"], ["scalar_q", "9"], ["side_q", "9"], ["calls", "9"]];
  const [, , high, low, clipped, unknown, functionIndex, count] = callTraceMcp(fixture, [
    ...opener,
    ...cases.map(([name, tick]) => ["wave_trace_context", {
      ...query(name, tick), executionLog: "sealed.jsonl",
    }]),
  ]);
  const nodeAt = (trace, tick) => trace.context.temporalTrace.nodes.find(node =>
    node.signal === trace.root && node.tick === tick);
  const entriesAt = (trace, tick) => trace.execution.events.filter(event =>
    event.tick === tick && event.kind === "assignment-entered");
  for (const trace of [high, low, clipped, unknown, functionIndex, count])
    assert.equal(trace.buildVerification.status, "matched");
  for (const [trace, tick, indexBits, range] of [[high, "3", "1", [6, 5]], [low, "5", "0", [2, 1]]]) {
    const [entry] = entriesAt(trace, tick);
    assert.deepEqual(entry.statementSelection.packedPrefix, [{ indexBits, signed: false }]);
    assert.deepEqual(nodeAt(trace, tick).nativeStatementWrite.range, range);
  }
  const [signed] = entriesAt(clipped, "5");
  assert.deepEqual(signed.statementSelection, { indexBits: "1111", signed: true, width: 2 });
  assert.deepEqual(signed.statementTarget.attemptedRange, [0, -1]);
  assert.deepEqual(nodeAt(clipped, "5").nativeStatementWrite.range, [0, 0]);
  assert.equal(entriesAt(unknown, "9")[0].statementTarget.status, "unknownIndex");
  assert.equal(nodeAt(unknown, "9"), undefined);
  assert.ok(entriesAt(functionIndex, "9").length > 0);
  assert.ok(entriesAt(functionIndex, "9").every(event => !event.statementSelection));
  assert.equal(nodeAt(functionIndex, "9").nativeStatementWrite, undefined);
  assert.equal(Number.parseInt(nodeAt(count, "9").value, 2), 5);

  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const clock = scope + ".clk";
  const [, , , paused, matrix, scalar, side] = callTraceMcp(fixture, [
    ...opener,
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: [scope], signals: [clock, ...["matrix_q", "scalar_q", "side_q", "calls"].map(name => scope + "." + name)],
    }],
    ["wave_live_control", { action: "stepClock", signal: clock, cycles: 3 }],
    ...["matrix_q", "scalar_q", "side_q"].map(name => ["wave_live_trace", query(name, "5")]),
  ]);
  assert.equal(paused.snapshot.tick, "5");
  assert.equal(Number.parseInt(paused.snapshot.values[scope + ".calls"], 2), 3);
  assert.deepEqual(nodeAt(matrix, "5").nativeStatementWrite.range, [2, 1]);
  assert.deepEqual(nodeAt(scalar, "5").nativeStatementWrite.range, [0, 0]);
  assert.equal(nodeAt(side, "5").nativeStatementWrite, undefined);
});

test("VCS native trace resolves missing coordinates from watched operand history", {
  skip: !process.env.WAVE_TEST_VCS_STABLE_INDEX,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_STABLE_INDEX, "native");
  const waveform = path.join(fixture, "trace.vcd");
  const scope = "stable_index_tb.dut";
  const signal = scope + ".q";
  const query = tick => ({
    waveform, signal, tick, historyStart: "0",
    detail: "full", buildManifest: "build.json",
  });
  const opener = [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
  ];
  const cases = [["3", [6, 5]], ["5", [2, 1]], ["7", [2, 1]], ["9", [2, 1]]];
  const [, , ...traces] = callTraceMcp(fixture, [
    ...opener,
    ...cases.map(([tick]) => ["wave_trace_context", {
      ...query(tick), executionLog: "sealed.jsonl",
    }]),
    ["wave_trace_context", { ...query("3"), executionLog: "unwatched.jsonl" }],
  ]);
  const nodeAt = (trace, tick) => trace.context.temporalTrace.nodes.find(node =>
    node.signal === trace.root && node.tick === tick);
  for (const [index, [tick, range]] of [...cases, ["3", undefined]].entries()) {
    const trace = traces[index];
    assert.equal(trace.buildVerification.status, "matched");
    const entry = trace.execution.events.find(event => event.tick === tick && event.kind === "assignment-entered");
    assert.equal(entry.statementSelection, undefined);
    const changed = tick === "5" || tick === "7";
    if (changed) {
      const candidates = tick === "5" ? [[6, 5], [2, 1]] : [[2, 1], [6, 5]];
      assert.deepEqual(entry.statementTarget.candidateRanges, candidates);
    } else {
      assert.deepEqual(entry.statementTarget?.writableRange, range);
    }
    const node = nodeAt(trace, tick);
    assert.ok(Number.isInteger(node.valueChangeOrdinal));
    assert.deepEqual(node.nativeStatementWrite?.range, range);
    assert.equal(node.nativeStatementWrite?.rangeSource,
      changed ? "waveform-candidates" : range ? "waveform" : undefined);
  }

  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const clock = scope + ".clk";
  const [, , , ...steps] = callTraceMcp(fixture, [
    ...opener,
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: [scope], signals: [clock, signal, scope + ".address", scope + ".shift"],
    }],
    ...cases.flatMap(([tick], index) => [
      ["wave_live_control", { action: "stepClock", signal: clock, cycles: index === 0 ? 2 : 1 }],
      ["wave_live_trace", query(tick)],
    ]),
  ]);
  for (const [index, [tick, range]] of cases.entries()) {
    const [paused, trace] = steps.slice(index * 2, index * 2 + 2);
    assert.equal(paused.snapshot.tick, tick);
    assert.equal(trace.buildVerification.status, "matched");
    const node = nodeAt(trace, tick);
    assert.ok(Number.isInteger(node.valueChangeOrdinal));
    assert.deepEqual(node.nativeStatementWrite?.range, range);
  }
});

test("VCS native trace recovers a dynamic packed target when the whole LHS handle is withheld", {
  skip: !process.env.WAVE_TEST_VCS_WITHHELD_LHS,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_WITHHELD_LHS, "withheld");
  const waveform = path.join(fixture, "trace.vcd");
  const scope = "stable_index_tb.dut";
  const signal = scope + ".q";
  const query = tick => ({
    waveform, signal, tick, historyStart: "0",
    detail: "full", buildManifest: "build.json",
  });
  const opener = [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
  ];
  const cases = [["3", [6, 5]], ["5", [2, 1]], ["7", [2, 1]], ["9", [2, 1]]];
  const [, , ...replayed] = callTraceMcp(fixture, [
    ...opener,
    ...cases.map(([tick]) => ["wave_trace_context", { ...query(tick), executionLog: "sealed.jsonl" }]),
  ]);
  function check(trace, tick, range, events) {
    assert.equal(trace.buildVerification.status, "matched");
    const entry = events.find(event => event.tick === tick && event.kind === "assignment-entered");
    assert.equal(entry.lhsUnavailable, true);
    assert.equal(entry.signal, undefined);
    const node = trace.context.temporalTrace.nodes.find(node =>
      node.signal === trace.root && node.tick === tick);
    assert.ok(Number.isInteger(node.valueChangeOrdinal));
    assert.deepEqual(node.nativeStatementWrite?.range, range);
    assert.equal(node.nativeStatementWrite?.rangeSource,
      tick === "5" || tick === "7" ? "waveform-candidates" : "waveform");
  }
  for (const [index, [tick, range]] of cases.entries()) {
    const trace = replayed[index];
    check(trace, tick, range, trace.execution.events);
  }

  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const clock = scope + ".clk";
  const [, , , ...live] = callTraceMcp(fixture, [
    ...opener,
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: [scope], signals: [clock, signal, scope + ".address", scope + ".shift"],
    }],
    ...cases.flatMap(([tick], index) => [
      ["wave_live_control", { action: "stepClock", signal: clock, cycles: index === 0 ? 2 : 1 }],
      ["wave_live_trace", query(tick)],
    ]),
  ]);
  for (const [index, [tick, range]] of cases.entries()) {
    const [paused, trace] = live.slice(index * 2, index * 2 + 2);
    assert.equal(paused.snapshot.tick, tick);
    check(trace, tick, range, trace.execution);
  }
});

test("VCS native trace retains ambiguity when overlapping ranges can explain the same change", {
  skip: !process.env.WAVE_TEST_VCS_OVERLAPPING_INDEX,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_OVERLAPPING_INDEX, "native");
  const waveform = path.join(fixture, "trace.vcd");
  const scope = "overlapping_index_tb.dut";
  const signal = scope + ".q";
  const query = { waveform, signal, tick: "5", historyStart: "0", detail: "full", buildManifest: "build.json" };
  const run = fs.mkdtempSync(path.join(path.dirname(fixture), "live-test-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const clock = scope + ".clk";
  const [, , replay, , paused, live] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_context", { ...query, executionLog: "sealed.jsonl" }],
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run,
      statementScopes: [scope], signals: [clock, signal, ...["address", "shift", "row"].map(name => scope + "." + name)],
    }],
    ["wave_live_control", { action: "stepClock", signal: clock, cycles: 2 }],
    ["wave_live_trace", query],
  ]);
  assert.equal(paused.snapshot.tick, "5");
  const entry = replay.execution.events.find(event => event.tick === "5" && event.kind === "assignment-entered");
  assert.deepEqual(entry.statementTarget.candidateRanges, [[1, 0], [2, 1]]);
  for (const trace of [replay, live]) {
    assert.equal(trace.buildVerification.status, "matched");
    const node = trace.context.temporalTrace.nodes.find(node => node.signal === trace.root && node.tick === "5");
    assert.equal(node.value, "00000111");
    assert.ok(Number.isInteger(node.valueChangeOrdinal));
    assert.equal(node.nativeStatementWrite, undefined);
  }
});

test("VCS native live trace matches writes at slot pauses without a replay log", {
  skip: !process.env.WAVE_TEST_VCS_LIVE_NATIVE_WRITES,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_LIVE_NATIVE_WRITES, "reference");
  const run = fs.mkdtempSync(path.join(os.tmpdir(), "wave-live-native-"));
  t.after(() => fs.rmSync(run, { recursive: true, force: true }));
  const scope = "mixed_store_tb.dut";
  const waveform = path.join(fixture, "trace.vcd");
  const manifest = path.join(fixture, "build.json");
  const cases = [["q", "2"], ["q", "4"], ["q[0]", "6"], ["q[0]", "8"]];
  const query = (name, tick, buildManifest) => ["wave_live_trace", {
    waveform, signal: scope + "." + name, tick, historyStart: "0", buildManifest, detail: "full",
  }];
  const [, , started, ...steps] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_live_start", {
      backend: "vcs", program: path.join(fixture, "simv"), cwd: run, statementScopes: [scope],
      signals: ["a", "b", "c", "first", "second", "av", "bv", "high_bit", "q"]
        .map(leaf => scope + "." + leaf),
    }],
    ...cases.flatMap(([name, tick]) => [
      ["wave_live_control", { action: "stepClock", signal: scope + ".a", cycles: 1 }],
      query(name, tick, manifest),
    ]),
    query("q[0]", "6"),
  ], 30000);
  assert.equal(started.snapshot.statementEntryEvents, true);
  for (const [index, [, tick]] of cases.entries()) {
    assert.equal(steps[index * 2].snapshot.tick, tick);
    const result = steps[index * 2 + 1];
    assert.equal(result.buildVerification.status, "matched");
    assert.equal(result.executionCoverage.statementScope, true);
    assert.equal(result.executionCoverage.missingOrdinals, 0);
  }
  const [first, held, changed, ambiguous] = [steps[1], steps[3], steps[5], steps[7]];
  const nodes = (trace, tick) => trace.context.temporalTrace.nodes.filter(node =>
    node.signal === trace.root && node.tick === tick);
  const matches = (trace, tick) => nodes(trace, tick).map(node => [
    node.value, node.valueChangeOrdinal, node.nativeStatementWrite?.entryOrdinal,
    node.nativeStatementWrite?.range, node.nativeStatementWrite?.rhsSample,
  ]);
  assert.deepEqual(matches(first, "2"), [
    ["0xxxxx01", 12, 10, [7, 7], "0"],
    ["xxxxxx01", 11, 5, [1, 0], "001"],
    ["xxxxxxx1", 8, 7, [0, 0], "100"],
  ]);
  assert.deepEqual(nodes(held, "4"), []);
  assert.equal(held.execution.filter(event =>
    event.tick === "4" && event.kind === "assignment-entered").length, 2);
  assert.deepEqual(matches(changed, "6"), [["0", 26, 25, [0, 0], "000"]]);
  assert.deepEqual(matches(ambiguous, "8"), [["1", 35, undefined, undefined, undefined]]);
  assert.equal(steps[8].buildVerification.status, "unverified");
  assert.ok(!steps[8].context.temporalTrace.nodes.some(node => node.nativeStatementWrite));
});

test("VCS native callbacks report indexed assignment entry and RHS without changing the waveform", {
  skip: !process.env.WAVE_TEST_VCS_NATIVE_MIXED_STORE,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_NATIVE_MIXED_STORE, "final");
  const waveform = path.join(fixture, "trace.vcd");
  const [, , trace] = callTraceMcp(fixture, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_context", {
      waveform, signal: "mixed_store_tb.dut.q[0]", tick: "8",
      executionLog: "sealed.jsonl", buildManifest: "build.json", historyStart: "0", detail: "full",
    }],
  ]);
  const { events, waveformMatch, observationCoverage } = trace.execution;
  assert.equal(waveformMatch, "verified");
  assert.equal(observationCoverage.status, "complete");
  const entries = (tick) => events.filter(event => event.tick === tick && event.kind === "assignment-entered")
    .map(({ signal, writeKind, rhsSample }) => [signal, writeKind, rhsSample]);
  assert.deepEqual(entries("2"), [
    ["q", "nonblocking", "001"], ["q", "blocking", "100"], ["q", "nonblocking", "0"],
  ]);
  assert.deepEqual(entries("4"), [["q", "blocking", "100"], ["q", "nonblocking", "001"]]);
  assert.deepEqual(entries("6"), [["q", "blocking", "000"]]);
  assert.deepEqual(events.filter(event => event.tick === "6" && event.kind === "signal-value-changed")
    .map(event => event.value), ["0xxxxx00"]);
  assert.ok(!events.some(event => event.kind === "assignment-committed"));
  assert.match(trace.report, /RHS at entry 001/);
});

test("VCS mixed stores retain both writers across unrelated bit changes and check reference parity", {
  skip: !process.env.WAVE_TEST_VCS_MIXED_STORE,
}, (t) => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_MIXED_STORE);
  const workspace = path.join(fixture, "positive");
  const output = fs.mkdtempSync(path.join(os.tmpdir(), "wave-vcs-reference-"));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  const sealed = path.join(output, "accepted.jsonl");
  const rejected = path.join(output, "rejected.jsonl");
  const seal = (cwd, target) => spawnSync(process.execPath, [
    path.resolve(__dirname, "../scripts/verilator-execution.mjs"),
    "seal-vpi", "probe/trace.vcd", "probe/raw.jsonl", target,
    "probe-src/execution-probes.json", "coverage.json", "--reference-wave", "base/trace.vcd",
  ], { cwd, encoding: "utf8", timeout: 20000 });
  const good = seal(workspace, sealed);
  assert.equal(good.status, 0, good.error || good.stderr);
  const bad = seal(fixture, rejected);
  assert.equal(bad.status, 1, bad.error || bad.stderr);
  assert.match(bad.stderr, /Reference waveform differs for mixed_store_tb\.dut\.q/);
  assert.equal(fs.existsSync(rejected), false);

  const waveform = path.join(workspace, "probe/trace.vcd");
  const cases = [
    { cursor: "4", tick: "4", commits: [13, 11], held: true },
    { cursor: "6", tick: "6", commits: [20, 17], held: false },
    { cursor: "8", tick: "8", commits: [27, 25], held: true },
    { cursor: "10", tick: "8", commits: [27, 25], held: true },
  ];
  const [, , ...results] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "base/simv.daidir" }],
    ...cases.map(({ cursor }) => ["wave_trace_context", {
      waveform, signal: "mixed_store_tb.dut.q[0]", tick: cursor,
      executionLog: sealed, buildManifest: "probe/build.json", historyStart: "0", detail: "full",
    }]),
  ]);
  for (const [index, { tick, commits, held }] of cases.entries()) {
    const { context, root, signals } = results[index];
    const { nodes, edges } = context.temporalTrace;
    const roots = nodes.filter((node) => node.signal === root && node.tick === tick);
    assert.deepEqual(roots.map((node) => node.recordedWriter?.commitOrdinal), commits);
    assert.deepEqual(roots.map((node) => node.value), held ? ["1", "1"] : ["1", "0"]);
    for (const [slot, node] of roots.entries()) {
      const name = slot === 0 ? "av" : "bv";
      const bit = slot === 0 ? 0 : 2;
      assert.equal(node.sameValueWrite === true, held);
      assert.ok(edges.some(({ source, target }) => target === nodes.indexOf(node) &&
        nodes[source].bit === bit && signals.some(({ id, name: input }) =>
          id === nodes[source].signal && input === name)));
    }
  }
});

test("VCS trace keeps same-tick clipped writers with and without a value change", {
  skip: !process.env.WAVE_TEST_VCS_CLIPPED_RACE,
}, () => {
  const workspace = path.resolve(process.env.WAVE_TEST_VCS_CLIPPED_RACE);
  const waveform = path.join(workspace, "before/trace.vcd");
  const replay = {
    waveform,
    executionLog: "before/sealed.jsonl",
    buildManifest: "before/build.json",
    historyStart: "0",
    detail: "full",
  };
  const cases = [
    { signal: "q[1]", tick: "2", values: ["0", "1"], commits: [11, 7], callbacks: [10, 6] },
    { signal: "q[0]", tick: "4", values: ["1", "0"], commits: [31, 27], callbacks: [30, 26] },
    { signal: "two[0]", tick: "4", values: ["1", "0"], commits: [33, 29], callbacks: [32, 28] },
    { signal: "q[0]", tick: "6", values: ["1", "1"], commits: [44, 42] },
    { signal: "two[0]", tick: "6", values: ["1", "1"], commits: [45, 43] },
  ];
  const [, , ...results] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "base/simv.daidir" }],
    ...cases.map(({ signal, tick }) => ["wave_trace_context", {
      ...replay, tick, signal: "clipped_race_tb.dut." + signal,
    }]),
  ]);
  for (const [index, { tick, values, commits, callbacks }] of cases.entries()) {
    const { root, signals, context } = results[index];
    const { nodes, edges } = context.temporalTrace;
    const atTick = nodes.filter(node => node.signal === root && node.tick === tick);
    assert.deepEqual(atTick.map(node => node.value), values);
    assert.deepEqual(atTick.map(node => node.recordedWriter?.commitOrdinal), commits);
    if (callbacks) {
      assert.deepEqual(atTick.map(node => node.valueChangeOrdinal), callbacks);
      continue;
    }
    for (const [node, input] of atTick.map((node, index) => [node, ["bv", "av"][index]])) {
      assert.equal(node.executionOnly, true);
      assert.equal(node.sameValueWrite, true);
      assert.equal(node.valueChangeOrdinal, undefined);
      assert.ok(edges.some(edge =>
        edge.target === nodes.indexOf(node) &&
        signals.find(signal => signal.id === nodes[edge.source].signal)?.name === input,
      ));
    }
  }
});

test("VCS packed part execution distinguishes clipped commits from unresolved destinations", {
  skip: !process.env.WAVE_TEST_VCS_PACKED_EDGE,
}, () => {
  const workspace = path.resolve(process.env.WAVE_TEST_VCS_PACKED_EDGE);
  const waveform = path.join(workspace, "fixed-probe/trace.vcd");
  const executionLog = path.join(workspace, "sealed.jsonl");
  const buildManifest = path.join(workspace, "build.json");
  const cases = [
    { leaf: "up_q[7]", tick: "3", attempted: [9, 7], range: [7, 7], rhs: "001", rhsBit: 0 },
    { leaf: "down_q[0]", tick: "11", attempted: [0, -2], range: [0, 0], rhs: "001", rhsBit: 0 },
    { leaf: "blocking_q[0]", tick: "11", attempted: [0, -2], range: [0, 0], rhs: "001", rhsBit: 2 },
    { leaf: "scalar_q[0]", tick: "7", attempted: [1, -1], range: [1, 0], rhs: "011", rhsBit: 0 },
  ];
  const trace = (leaf, tick) => ["wave_trace_context", {
    waveform, executionLog, buildManifest, tick, historyStart: "0", detail: "full",
    signal: "packed_edge_tb.dut." + leaf,
  }];
  const [, , ...results] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(workspace, "base/simv.daidir") }],
    ...cases.map(({ leaf, tick }) => trace(leaf, tick)),
    trace("down_q[7]", "7"),
  ]);
  for (const [index, { leaf, attempted, range, rhs, rhsBit }] of cases.entries()) {
    const { context, signals } = results[index];
    const { nodes, edges } = context.temporalTrace;
    assert.deepEqual(nodes[0].recordedWriter.attemptedTargetRange, attempted);
    assert.deepEqual(nodes[0].recordedWriter.targetRange, range);
    assert.equal(nodes[0].recordedWriter.evaluation.operandValues.d, rhs);
    const dependencies = edges.filter(edge => edge.target === 0).map(edge => ({
      name: signals.find(signal => signal.id === nodes[edge.source].signal).name,
      role: edge.role,
      bit: nodes[edge.source].bit,
    }));
    assert.ok(dependencies.some(input => input.name === "d" && input.bit === rhsBit));
    assert.ok(dependencies.some(input => input.name === "idx" && input.role === "index"));
    if (!leaf.startsWith("scalar_q"))
      assert.ok(dependencies.some(input => input.name === "row" && input.role === "index"));
  }
  const uncertain = results.at(-1).context.temporalTrace.nodes[0];
  assert.equal(uncertain.value, "1");
  assert.equal(uncertain.recordedWriter, undefined);
  const events = fs.readFileSync(executionLog, "utf8").trim().split("\n").map(JSON.parse);
  for (const signal of ["up_q", "down_q", "blocking_q"]) {
    const invalid = events.filter(event => event.signal === signal &&
      ["7", "13", "19"].includes(event.tick) && event.evaluationOrdinal !== undefined);
    assert.deepEqual(invalid.map(({ kind, targetRange }) => [kind, targetRange]),
      Array(3).fill(["assignment-unobserved", undefined]));
  }
});
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_DIVERGENCE],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_DIVERGENCE],
]) {
  test(simulator + " comparison traces a pipeline difference to earlier sampled inputs", {
    skip: !fixture,
  }, () => {
    const project = "dual.waveproj";
    const [full, bounded, limited, cycles, boundary] = callTraceMcp(path.resolve(fixture), [
      ["wave_trace_divergence", { project }],
      ["wave_trace_divergence", { project, startFs: "3000000" }],
      ["wave_trace_divergence", { project, maxSignals: 1 }],
      ["wave_trace_divergence", { project: "cycles.waveproj" }],
      ["wave_trace_divergence", { project, dutScope: "dual_run_divergence_tb.dut" }],
    ]);
    const name = signal => "dual_run_divergence_tb.dut." + signal;
    assert.equal(full.seed.difference.startFs, "6000000");
    assert.equal(full.earliestUpstream.pair.reference, name("data_i"));
    assert.equal(full.earliestUpstream.difference.startFs, "1000000");
    assert.deepEqual(full.earliestUpstream.evidence[0].path, [
      name("data_i"), name("stage"), name("q"),
    ]);
    assert.equal(bounded.earliestUpstream.pair.reference, name("stage"));
    assert.equal(bounded.earliestUpstream.difference.startFs, "3000000");
    assert.equal(limited.examinedSignals, 1);
    assert.ok(limited.issues.some(({ reason }) => reason === "faninSignalLimit"));
    assert.equal(limited.complete, false);
    assert.equal(cycles.seed.difference.cycle, 1);
    assert.equal(cycles.earliestUpstream.pair.reference, name("stage"));
    assert.equal(cycles.earliestUpstream.difference.cycle, 0);
    assert.equal(boundary.dutBoundary.inputCoverage, true);
    assert.equal(boundary.dutBoundary.assessment, "tracedInputDifference");
    const input = boundary.dutBoundary.changes.find(({ direction }) => direction === "input");
    assert.equal(input.reference, name("data_i"));
    assert.equal(input.difference.startFs, "1000000");
    assert.equal(input.linked, true);
  });
  test(simulator + " regression failure follows candidate time and reports upstream evidence", {
    skip: !fixture,
  }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-regression-diagnosis-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const name = signal => "dual_run_divergence_tb.dut." + signal;
    const events = [
      { kind: "log", path: name("q"), severity: "ERROR", tick: "5" },
      { kind: "assertion", path: name("Match_A"), result: "fail", attempt: "1",
        tick: "5", endTick: "6", signals: [name("q")] },
      { kind: "log", path: name("untimed"), severity: "ERROR" },
    ];
    fs.writeFileSync(path.join(dir, "events.jsonl"), events.map(event => JSON.stringify(event)).join("\n") + "\n");
    const candidate = path.resolve(fixture, "candidate/run.waveproj");
    fs.writeFileSync(path.join(dir, "regression.json"), JSON.stringify({
      version: 1,
      reference: path.resolve(fixture, "reference/run.waveproj"),
      runs: ["dual", "cycles", "mismatch", "noCompare"].map(comparison => ({
        name: comparison, seed: "1", scale: "1ns", events: "events.jsonl",
        project: comparison === "mismatch" ? path.resolve(fixture, "reference/run.waveproj") : candidate,
        comparison: comparison === "noCompare" ? undefined
          : path.resolve(fixture, (comparison === "mismatch" ? "dual" : comparison) + ".waveproj"),
      })),
    }));
    const report = failure => ["wave_regression_triage", { path: "regression.json", failure }];
    const [grouped, before, traced, clocked, untimed, mismatched, missing] = callTraceMcp(dir, [
      report(), report({ run: "dual", record: 1 }), report({ run: "dual", record: 2 }),
      report({ run: "cycles", record: 2 }), report({ run: "dual", record: 3 }),
      report({ run: "mismatch", record: 2 }), report({ run: "noCompare", record: 2 }),
    ]);
    assert.equal(grouped.groups.length, 3);
    assert.equal(before.reason, "noDifferenceAtOrBeforeFailure");
    assert.equal(traced.candidateFailureFs, "6000000");
    assert.equal(traced.selected.reason, "recordedSignal");
    assert.equal(traced.selected.difference.startFs, "6000000");
    assert.equal(traced.divergence.earliestUpstream.pair.candidate, name("data_i"));
    const ranking = traced.divergence.waveformRanking;
    assert.equal(ranking.measure, "durationFs");
    assert.equal(ranking.total, "6000000");
    assert.equal(ranking.candidates[0].mismatchPpm, 833333);
    assert.equal(ranking.candidates.find(row => row.pair.candidate === name("stage")).mismatch, "4000000");
    assert.equal(clocked.selected.difference.cycle, 1);
    assert.equal(clocked.divergence.earliestUpstream.pair.candidate, name("stage"));
    const cycleRanking = clocked.divergence.waveformRanking;
    assert.equal(cycleRanking.measure, "pairedSamples");
    assert.equal(cycleRanking.total, "2");
    assert.deepEqual(cycleRanking.candidates.map(row => [row.pair.candidate, row.mismatch]), [[name("stage"), "2"]]);
    assert.equal(untimed.reason, "unresolvedFailureTime");
    assert.equal(mismatched.reason, "comparisonRunMismatch");
    assert.equal(missing.reason, "missingComparison");
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_CLOCK_GATING],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_CLOCK_GATING],
]) {
  test(simulator + " clock analysis handles latch enables, gates and synchronizer fanout", {
    skip: !fixture,
  }, () => {
    const root = "clock_gating_tb";
    const dut = root + ".dut.";
    const [, result, threeStages] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { clockSources: [root + ".clk", root + ".other_clock"] }],
      ["wave_clock_domains", { clockSources: [root + ".clk", root + ".other_clock"], synchronizerStages: 3 }],
    ]);
    assert.equal(result.moduleCount, 2);
    const groups = new Map(result.sourceGroups.map((group) => [group.id, group]));
    assert.deepEqual(Object.fromEntries([...groups].map(([id, group]) => [
      id, [group.registerCount, group.latchCount],
    ])), {
      [root + ".clk:rising"]: [2, 1],
      [root + ".clk:falling"]: [2, 2],
      [root + ".other_clock:rising"]: [4, 0],
      [dut + "gated_hold_clk:rising"]: [1, 0],
      [dut + "gated_direct_clk:rising"]: [1, 0],
      [dut + "ambiguous_clk:rising"]: [1, 0],
    });
    assert.equal(groups.get(dut + "gated_hold_clk:rising").gates[0].kind, "latchHeldEnable");
    assert.equal(groups.get(dut + "gated_direct_clk:rising").gates[0].kind, "combinational");
    assert.equal(groups.get(dut + "ambiguous_clk:rising").resolveType, "multipleClocks");
    const crossing = (data, destination) => data.crossings.find((item) => item.destination === dut + destination);
    assert.deepEqual(crossing(result, "sync_first").synchronizer.stages, [
      dut + "sync_first", dut + "sync_q",
    ]);
    assert.equal(crossing(result, "tap_first").synchronizer, undefined);
    assert.equal(crossing(threeStages, "sync_first").synchronizer, undefined);
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_IMPLICIT_LATCHES],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_IMPLICIT_LATCHES],
]) {
  test(simulator + " groups implicit latches and marks a latch-held clock enable", {
    skip: !fixture,
  }, () => {
    const scope = "latch_tb.dut.";
    const [, report] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { clockSources: ["latch_tb.clk"] }],
    ]);
    const groups = new Map(report.sourceGroups.map(group => [group.id, group]));
    for (const edge of ["rising", "falling"]) {
      const group = groups.get("latch_tb.clk:" + edge);
      assert.equal(group.latchCount, 3);
      assert.equal(group.latchBitCount, 3);
    }
    const members = edge => report.domains.find(domain => domain.id === scope + "clk:" + edge)
      .members.map(member => member.signal.slice(scope.length)).sort();
    assert.deepEqual(members("high"), ["comb_hi", "compare_hi", "star_hi"]);
    assert.deepEqual(members("low"), ["explicit_lo", "gate_en", "paren_lo"]);
    assert.equal(groups.get(scope + "gated_clk:rising").gates[0].kind, "latchHeldEnable");
    assert.ok(report.domains.every(domain => domain.members.every(member =>
      member.signal !== scope + "complete_mux" && member.signal !== scope + "defaulted")));
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_LATCH_PREDICATES],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_LATCH_PREDICATES],
]) {
  test(simulator + " groups compound latch enables and counts disjoint storage bits", {
    skip: !fixture,
  }, () => {
    const scope = "latch_tb.dut.";
    const [, report] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { clockSources: ["latch_tb.clk"] }],
    ]);
    const groups = new Map(report.sourceGroups.map(group => [group.id, group]));
    assert.equal(groups.get("latch_tb.clk:rising").latchBitCount, 8);
    assert.equal(groups.get("latch_tb.clk:falling").latchBitCount, 5);
    const member = (edge, signal) => report.domains.find(domain => domain.id === scope + "clk:" + edge)
      .members.find(row => row.signal === scope + signal);
    assert.deepEqual(member("high", "slices").latchBitRanges, [[3, 5]]);
    assert.deepEqual(member("low", "slices").latchBitRanges, [[1, 2]]);
    assert.deepEqual(member("high", "overlap").latchBitRanges, [[4, 5]]);
    for (const [signal, level, parent, inputs] of [
      ["qualified", "high", "rising", 2],
      ["compound_explicit", "high", "rising", 2],
      ["compound_inv", "low", "falling", 2],
      ["compound_or", "high", "rising", 2],
      ["compound_multi", "high", "rising", 3],
    ]) {
      const domain = report.domains.find(row => row.members.some(member => member.signal === scope + signal));
      assert.equal(domain.edge, level);
      assert.equal(domain.clockPredicateInputs.length, inputs);
      const group = report.sourceGroups.find(row => row.clocks.includes(domain.id));
      assert.equal(group.latchBitCount, 1);
      assert.deepEqual(group.parentClockGroups, ["latch_tb.clk:" + parent]);
    }
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_MIXED_LATCH_CDC],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_MIXED_LATCH_CDC],
]) {
  test(simulator + " resolves CDC through individual latch and combinational lanes", {
    skip: !fixture,
  }, () => {
    const top = "mixed_latch_cdc_tb";
    const scope = top + ".dut.";
    const [, report] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { clockSources: ["source_clk", "dest_clk", "latch_clk"].map(name => top + "." + name) }],
    ]);
    const names = crossings => crossings.map(({ path }) => path.map(name => name.slice(scope.length)).join(" -> ")).sort();
    assert.deepEqual(names(report.crossings), [
      "comb_launch -> mixed[0] -> capture_comb",
      "comb_launch -> mixed[0] -> capture_selected",
      "comb_launch -> mixed[0] -> reordered[0] -> capture_bus[2]",
      "high_launch -> dynamic_write[0]",
      "high_launch -> dynamic_write[1]",
      "high_launch -> dynamic_write[2]",
      "high_launch -> mixed[2]",
      "low_launch -> mixed[1]",
      "mixed[1] -> capture_lo",
      "mixed[1] -> capture_selected",
      "mixed[1] -> reordered[2] -> capture_bus[0]",
      "mixed[2] -> capture_hi",
      "mixed[2] -> reordered[1] -> capture_bus[1]",
    ]);
    const dynamic = report.domains.find(domain => domain.id === scope + "en:high");
    assert.deepEqual(dynamic.members.map(member => member.latchBitRanges), [[[0, 2]]]);
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_GUARDED_LATCH_SELECTOR],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_GUARDED_LATCH_SELECTOR],
]) {
  test(simulator + " derives latch lanes from the guard and selector together", {
    skip: !fixture,
  }, () => {
    const top = "latch_selectors_tb";
    const scope = top + ".dut.";
    const [, report] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { clockSources: ["enable", "idx_bit"].map(name => top + "." + name) }],
    ]);
    const ranges = report.domains.flatMap(domain => domain.members.map(member => [
      member.signal.slice(scope.length), domain.edge,
      member.latchBitRanges.flatMap(([first, last]) => Array.from({ length: last - first + 1 }, (_, i) => first + i))
        .sort((a, b) => a - b),
    ]));
    assert.deepEqual(ranges.sort(), [
      ["by_level", "high", [1]],
      ["low_level", "low", [1]],
      ["masked", "high", [0, 1]],
      ["overlapping", "high", [1]],
      ["paired", "high", [2, 3]],
    ]);
    assert.ok(!report.issues.some(issue => issue.reason === "unresolvedLatchWriteSelection"));
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_PACKED_LATCH],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_PACKED_LATCH],
]) {
  test(simulator + " retains correlated packed latch selectors and partial writes", {
    skip: !fixture,
  }, () => {
    const top = "latch_packed_tb";
    const scope = top + ".dut.";
    const [, report] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { clockSources: ["en", "row"].map(name => top + "." + name) }],
    ]);
    const members = Object.fromEntries(report.domains.flatMap(domain => domain.members.map(member => {
      const { dimensions, offsets } = member.latchPackedRanges;
      const bits = new Set(offsets.flatMap(([first, end]) =>
        Array.from({ length: end - first }, (_, i) => first + i)));
      return [member.signal.slice(scope.length), [domain.edge, dimensions, [...bits].sort((a, b) => a - b)]];
    })));
    assert.deepEqual(members, {
      masked_lane: ["high", [[1, 0], [3, 0]], [0, 2, 5]],
      correlated: ["high", [[1, 0], [1, 0], [3, 0]], [0, 2, 13, 15]],
      minus_lane: ["high", [[0, 1], [0, 3]], [0, 1, 2]],
      plus_lane: ["high", [[1, 0], [3, 0]], [4, 5, 6]],
      indexed_lane: ["high", [[1, 0], [3, 0]], [5, 7]],
      prefix_lane: ["low", [[1, 0], [3, 0]], [0, 1, 2, 3]],
    });
    assert.equal(report.sourceGroups.reduce((count, group) => count + group.latchBitCount, 0), 19);
  });
}
for (const [simulator, fixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_PACKED_CDC],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_PACKED_CDC],
]) {
  test(simulator + " follows packed CDC coordinates through dynamic reads and ports", {
    skip: !fixture,
  }, () => {
    const top = "packed_cdc_tb";
    const scope = top + ".dut.";
    const [, report] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_clock_domains", { clockSources: ["src_clk", "dst_clk", "latch_clk"].map(name => top + "." + name) }],
    ]);
    const paths = report.crossings.map(({ path }) => path.map(name => name.slice(scope.length)).join(" -> ")).sort();
    assert.deepEqual(paths, [
      "comb_source -> mixed@{(0,0)} -> capture_comb",
      "comb_source -> mixed@{(0,0)} -> capture_grid@{(0,0)}",
      "comb_source -> mixed@{(0,0)} -> relay.bus_in@{(1,3)} -> relay.lanes[0] -> lanes[0] -> capture_bus[0]",
      "mixed@{(0,2)} -> capture_grid@{(0,2)}",
      "mixed@{(0,2)} -> capture_indexed",
      "mixed@{(0,2)} -> capture_lo",
      "mixed@{(0,2)} -> relay.bus_in@{(1,1)} -> relay.lanes[3] -> lanes[3] -> capture_bus[3]",
      "mixed@{(1,1)} -> capture_grid@{(1,1)}",
      "mixed@{(1,1)} -> capture_hi",
      "mixed@{(1,1)} -> capture_indexed",
      "mixed@{(1,1)} -> relay.bus_in@{(0,2)} -> relay.lanes[2] -> lanes[2] -> capture_bus[2]",
      "whole_source -> mixed@{(0,2)}",
      "whole_source -> mixed@{(1,1)}",
    ]);
    assert.ok(!report.issues.some(issue => issue.reason === "packedRtlBitCoverage"));
  });
  test(simulator + " observes packed CDC at stable and changing selector ticks", {
    skip: !fixture,
  }, () => {
    const top = "packed_cdc_tb";
    const scope = top + ".dut.";
    const clockSources = ["src_clk", "dst_clk", "latch_clk"].map(name => top + "." + name);
    const sample = (destination, tick) => ["wave_clock_domains", {
      clockSources, observation: { destination: scope + destination, tick },
    }];
    const [, stable, unordered, held, relay, grid] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj" }],
      sample("capture_indexed", "5"), sample("capture_indexed", "15"), sample("capture_indexed", "25"),
      sample("capture_bus[2]", "5"), sample("capture_grid@{(1,1)}", "5"),
    ]).map(result => result.observation ?? result);
    const observedLanes = observation => observation.crossings.filter(({ witness }) => witness)
      .map(({ witness }) => witness[0].coordinates);
    assert.deepEqual(observedLanes(stable), [[0, 2]]);
    assert.deepEqual(observedLanes(unordered), [[0, 2], [1, 1]]);
    assert.ok(unordered.crossings.every(({ status }) => status === "possible"));
    assert.deepEqual(observedLanes(held), [[0, 2]]);
    assert.equal(held.destinationPoint.sampling, "inferredClockEdge");
    assert.equal(held.destinationPoint.tick, "25");
    assert.deepEqual(observedLanes(grid), [[1, 1]]);
    assert.deepEqual(grid.destinationPoint.coordinates, [1, 1]);
    assert.deepEqual(relay.crossings[0].witness.map(({ signal, bit, coordinates }) =>
      [signal.slice(scope.length), coordinates ?? bit]), [
      ["mixed", [1, 1]], ["relay.bus_in", [0, 2]], ["relay.lanes", 2], ["lanes", 2], ["capture_bus", 2],
    ]);
  });
}
for (const [mode, fixture, backend, sequenced] of [
  ["VCS sequential FSDB", process.env.WAVE_TEST_VCS_PACKED_SAMPLE_ORDER, "verdi", true],
  ["VCS sequential FSDB with the independent reader", process.env.WAVE_TEST_VCS_PACKED_SAMPLE_ORDER, "independent", true],
  ["VCS delta FSDB", process.env.WAVE_TEST_VCS_PACKED_SAMPLE_DELTA, "verdi", true],
  ["VCS settled FSDB", process.env.WAVE_TEST_VCS_PACKED_SAMPLE_SETTLED, "verdi", false],
  ["Verilator VCD", process.env.WAVE_TEST_VERILATOR_PACKED_SAMPLE_ORDER, undefined, false],
]) {
  test(mode + " constrains same-tick packed reads to the recorded capture window", {
    skip: !fixture,
  }, () => {
    const scope = "clock_packed_sample_order_tb.";
    const destinations = ["before_q", "between_q", "after_q", "correlated_q"];
    const [, ...samples] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj", backend }],
      ...destinations.map((name, index) => ["wave_clock_domains", {
        observation: { destination: scope + name, tick: String((index + 1) * 5) },
      }]),
    ]);
    const expected = sequenced
      ? [["high_q"], ["high_q", "low_q"], ["low_q"], ["extra_q", "high_q", "low_q"]]
      : [["high_q", "low_q"], ["high_q", "low_q"], ["high_q", "low_q"],
        ["extra_q", "high_q", "low_q", "unreachable_q"]];
    const coordinates = { high_q: [1, 1], low_q: [0, 2], extra_q: [1, 2], unreachable_q: [0, 1] };
    for (const [index, { observation }] of samples.entries()) {
      const { packedSampleSequence, destinationPoint, crossings } = observation;
      assert.equal(destinationPoint.value, "1");
      assert.equal(destinationPoint.tick, String((index + 1) * 5));
      if (sequenced) assert.ok(packedSampleSequence.clock < packedSampleSequence.destination);
      else assert.equal(packedSampleSequence, undefined);
      const selected = crossings.filter(({ status }) => status !== "unobserved")
        .map(({ source, witness }) => [source.slice(scope.length), witness.find(point => point.signal === scope + "grid")])
        .filter(([name]) => name in coordinates);
      assert.deepEqual(selected.map(([name]) => name), expected[index]);
      for (const [name, point] of selected) assert.deepEqual(point.coordinates, coordinates[name]);
    }
  });
  test(mode + " distinguishes repeated packed writes and a held capture", {
    skip: !fixture,
  }, () => {
    const scope = "clock_packed_sample_order_tb.";
    const capture = (name, tick, changeOrder) => ["wave_clock_domains", {
      observation: { destination: scope + name, tick, changeOrder },
    }];
    const [, held, automatic, ...changes] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj", backend }],
      capture("hold_q", "30"), capture("repeat_q", "25"),
      ...(sequenced ? [capture("repeat_q", "25", 1), capture("repeat_q", "25", 2)] : []),
    ]).map(result => result.observation ?? result);
    const dataSources = observation => observation.crossings.filter(({ source, witness }) =>
      witness?.some(point => point.coordinates) && source.startsWith(scope)).map(({ source }) => source.slice(scope.length));
    assert.equal(held.destinationPoint.sampling, "inferredClockEdge");
    assert.equal(held.destinationPoint.value, "1");
    assert.deepEqual(dataSources(held), sequenced ? ["high_q"] : ["high_q", "low_q"]);
    assert.equal(automatic.destinationPoint.tick, "25");
    assert.equal(automatic.destinationPoint.value, "0");
    if (!sequenced) {
      assert.equal(automatic.destinationPoint.sampling, "inferredClockEdge");
      assert.equal(held.packedSampleSequence, undefined);
      return;
    }
    assert.ok(Number.isSafeInteger(held.packedSampleSequence.clock));
    assert.equal(held.packedSampleSequence.destination, undefined);
    const [first, second] = changes;
    assert.equal(first.destinationPoint.value, "1");
    assert.equal(second.destinationPoint.value, "0");
    assert.deepEqual(dataSources(first), ["high_q"]);
    assert.deepEqual(dataSources(second), ["zero_q"]);
    assert.ok(first.packedSampleSequence.clock < first.packedSampleSequence.destination);
    assert.ok(first.packedSampleSequence.destination < second.packedSampleSequence.clock);
    assert.ok(second.packedSampleSequence.clock < second.packedSampleSequence.destination);
    assert.deepEqual(automatic.packedSampleSequence, second.packedSampleSequence);
  });
  test(mode + " attributes competing packed writes only with a unique matching edge", {
    skip: !fixture,
  }, () => {
    const scope = "clock_packed_sample_order_tb.";
    const capture = (name, tick, changeOrder) => ["wave_clock_domains", {
      observation: { destination: scope + name, tick, changeOrder },
    }];
    const [, ambiguous, automatic, ...changes] = callTraceMcp(path.resolve(fixture), [
      ["wave_open", { path: "run.waveproj", backend }],
      capture("ambiguous_q", "40"), capture("competing_q", "35"),
      ...(sequenced ? [capture("competing_q", "35", 1), capture("competing_q", "35", 2)] : []),
    ]).map(result => result.observation ?? result);
    const dataSources = observation => observation.crossings.filter(({ witness }) =>
      witness?.some(point => point.coordinates)).map(({ source }) => source.slice(scope.length));
    assert.equal(ambiguous.captureWrite, undefined);
    assert.equal(ambiguous.packedSampleSequence, undefined);
    assert.deepEqual(dataSources(ambiguous), ["high_q", "low_q"]);
    if (!sequenced) {
      assert.equal(automatic.captureWrite, undefined);
      assert.equal(automatic.packedSampleSequence, undefined);
      return;
    }
    const [first, second] = changes;
    assert.equal(first.destinationPoint.value, "1");
    assert.equal(second.destinationPoint.value, "0");
    assert.equal(first.captureWrite.clock, scope + "first_clk");
    assert.equal(second.captureWrite.clock, scope + "second_clk");
    assert.equal(automatic.captureWrite.clock, second.captureWrite.clock);
    assert.deepEqual(dataSources(first), ["high_q"]);
    assert.deepEqual(dataSources(second), ["zero_q"]);
    for (const capture of changes)
      assert.deepEqual(capture.captureWrite.waveformSequence, capture.packedSampleSequence);
  });
}
test("VCS X trace groups shared waveform causes and reports missing evidence", {
  skip: !traceXFixture,
}, () => {
  const signals = ["one", "two", "unknown_control", "missing_dump", "not_dumped"]
    .map((name) => "trace_x_tb." + name);
  const [, result] = callTraceMcp(path.resolve(traceXFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_x_summary", {
      waveform: "trace_x.vcd",
      signals,
      tick: "4",
      maxDepth: 3,
      filelist: "sources.f",
    }],
  ]);
  assert.equal(result.complete, false);
  assert.deepEqual(result.possibleCauses.find(({ signal }) => signal === "d0").symptoms,
    signals.slice(0, 2));
  assert.deepEqual(result.possibleCauses.find(({ signal }) => signal === "select").kinds, ["control"]);
  assert.equal(result.symptoms[3].coverage.status, "partial");
  assert.match(result.symptoms[4].error, /Dumped signal not found/);
});
const recurringXFixture = process.env.WAVE_TEST_VCS_RECURRING_X;
const xCauseFixture = process.env.WAVE_TEST_VCS_X_CAUSES;
test("VCS X cause paging includes an operand that entered X after its intermediate net", {
  skip: !xCauseFixture,
}, () => {
  const request = { signal: "x_cause_tb.q", tick: "5" };
  const [, first, all, known, report] = callTraceMcp(path.resolve(xCauseFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_x_causes", { ...request, maxCauses: 1 }],
    ["wave_trace_x_causes", { ...request, maxCauses: 32 }],
    ["wave_trace_x_causes", { ...request, tick: "1" }],
    ["wave_trace_signal", { ...request, detail: "full" }],
  ]);
  assert.deepEqual(all.causes.map(cause => [cause.signal, cause.tick]), [
    ["x_cause_tb.c", "4"], ["x_cause_tb.b", "3"], ["x_cause_tb.a", "2"],
  ]);
  assert.deepEqual(first.causes, all.causes.slice(0, 1));
  assert.ok(first.continuationCursor);
  assert.equal(all.continuationCursor, undefined);
  assert.deepEqual(known.causes, []);
  assert.deepEqual(report.timing.summary.x.causes, all.causes);
  assert.equal(report.timing.summary.attribution, "observedXSource");
  assert.equal(report.timing.graphSnapshot.sections.xCauses, 3);
  assert.match(report.report, /## X sources and contention/);
  assert.match(report.xMermaid, /initial block/);
});
const xFaninFixture = process.env.WAVE_TEST_VCS_X_FANIN;
const xVectorFixture = process.env.WAVE_TEST_VCS_X_VECTOR;
const xRangeFixture = process.env.WAVE_TEST_VCS_X_RANGE;
const xDynamicFixture = process.env.WAVE_TEST_VCS_X_DYNAMIC;
const xIndexExpressionFixture = process.env.WAVE_TEST_VCS_X_INDEX_EXPRESSION;
const xIndexMergeFixture = process.env.WAVE_TEST_VCS_X_INDEX_MERGE;
const xOrderFixture = process.env.WAVE_TEST_VCS_X_ORDER;
const xArithmeticFixture = process.env.WAVE_TEST_VCS_X_ARITHMETIC;
const xArithmeticWidthFixture = process.env.WAVE_TEST_VCS_X_ARITHMETIC_WIDTH;
const xCauseClassFixture = process.env.WAVE_TEST_VCS_X_CAUSE_CLASS;
const xCauseEvidenceFixture = process.env.WAVE_TEST_VCS_X_CAUSE_EVIDENCE;
const xForceExecutionFixture = process.env.WAVE_TEST_VCS_X_FORCE_EXECUTION;
const xSameValueExecutionFixture = process.env.WAVE_TEST_VCS_X_SAME_VALUE_EXECUTION;
const xOrderedForceFixture = process.env.WAVE_TEST_VCS_X_ORDERED_FORCE;
const xVectorForceFixture = process.env.WAVE_TEST_VCS_X_VECTOR_FORCE;
const xPartialForceFixture = process.env.WAVE_TEST_VCS_X_PARTIAL_FORCE;
const xProjectedForceFixture = process.env.WAVE_TEST_VCS_X_PROJECTED_FORCE;
const xForceStatementFixture = process.env.WAVE_TEST_VCS_X_FORCE_STATEMENT;
const xOrderedForceStatementFixture = process.env.WAVE_TEST_VCS_X_ORDERED_FORCE_STATEMENT;
const xPackedForceFixture = process.env.WAVE_TEST_VCS_X_NESTED_FORCE_CAPTURE;
const xOverlappingPackedForceFixture = process.env.WAVE_TEST_VCS_X_NESTED_FORCE_OVERLAP;
const xPackedPartForceFixture = process.env.WAVE_TEST_VCS_X_NESTED_PART_FORCE;
const xPackedIndexedForceFixture = process.env.WAVE_TEST_VCS_X_NESTED_INDEXED_FORCE;
const xMultiDriverForceFixture = process.env.WAVE_TEST_VCS_X_MULTI_DRIVER_FORCE;
const xDriveStrengthFixture = process.env.WAVE_TEST_VCS_X_DRIVE_STRENGTH;
const xDelayedContentionFixture = process.env.WAVE_TEST_VCS_X_DELAYED_CONTENTION;
const xOrderedContentionFixture = process.env.WAVE_TEST_VCS_X_ORDERED_CONTENTION;
const xVectorContentionFixture = process.env.WAVE_TEST_VCS_X_VECTOR_CONTENTION;
const xMixedDriveFixture = process.env.WAVE_TEST_VCS_X_MIXED_DRIVE;
const xPortDriveFixture = process.env.WAVE_TEST_VCS_X_PORT_DRIVE;
const xSwitchDriveFixture = process.env.WAVE_TEST_VCS_X_SWITCH_DRIVE;
const xResistiveDriveFixture = process.env.WAVE_TEST_VCS_X_RESISTIVE_DRIVE;
const xDelayedSwitchFixture = process.env.WAVE_TEST_VCS_X_DELAYED_SWITCH;
const xBitSwitchFixture = process.env.WAVE_TEST_VCS_X_BIT_SWITCH;
const xSwitchRoutesFixture = process.env.WAVE_TEST_VCS_X_SWITCH_ROUTES;
const xHeldDriverFixture = process.env.WAVE_TEST_VCS_X_HELD_DRIVERS;
const xHeldVectorDriverFixture = process.env.WAVE_TEST_VCS_X_HELD_VECTOR_DRIVERS;
const xHeldPrimitiveFixture = process.env.WAVE_TEST_VCS_X_HELD_PRIMITIVE_DRIVERS;
const xHeldPortDriverFixture = process.env.WAVE_TEST_VCS_X_HELD_PORT_DRIVERS;
const xHeldSwitchDriverFixture = process.env.WAVE_TEST_VCS_X_HELD_SWITCH_DRIVERS;
const xHeldDelayedSwitchFixture = process.env.WAVE_TEST_VCS_X_HELD_DELAYED_SWITCH;
const xHeldFractionalSwitchFixture = process.env.WAVE_TEST_VCS_X_HELD_FRACTIONAL_SWITCH;
const xHeldExpressionSwitchFixture = process.env.WAVE_TEST_VCS_X_HELD_EXPRESSION_SWITCH;
for (const { fixture, prefix, backend, name, on = "12300", off = "16200" } of [
  {
    fixture: xHeldFractionalSwitchFixture,
    prefix: "x_held_fractional_switch_tb.",
    name: "rounds fractional switch delays to the declaring module precision",
  },
  {
    fixture: xHeldExpressionSwitchFixture,
    prefix: "x_held_expression_switch_tb.dut.",
    name: "samples switch delays from overridden parameters and constant arithmetic",
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_HELD_EXPRESSION_SWITCH_INDEPENDENT,
    prefix: "x_held_expression_switch_tb.dut.",
    backend: "independent",
    name: "resolves the same switch evidence through independent FSDB and KDB",
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_HELD_RUNTIME_SWITCH_BEFORE,
    prefix: "x_held_runtime_switch_tb.",
    name: "samples a changed run-time delay at the next control edge",
    on: "13300",
    off: "15200",
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_HELD_RUNTIME_SWITCH_AFTER,
    prefix: "x_held_runtime_switch_tb.",
    name: "keeps switch deadlines after a run-time delay changes",
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_HELD_RUNTIME_SWITCH_SAME_BEFORE,
    prefix: "x_held_runtime_switch_tb.",
    name: "uses a delay assigned before an enable in the same tick",
    on: "13300",
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_HELD_RUNTIME_SWITCH_SAME_AFTER,
    prefix: "x_held_runtime_switch_tb.",
    name: "ignores a delay assigned after an enable in the same tick",
  },
]) test(`VCS held X ${name}`, { skip: !fixture }, () => {
  const query = (signal, from, to) => ["wave_trace_contention_range", {
    signal: prefix + signal, from, to, executionLog: "sealed.jsonl",
  }];
  const [, target, first, second, pulse] = callTraceMcp(path.resolve(fixture), [
    ["wave_open", { path: "run.waveproj", backend }],
    query("q", "3000", "18000"), query("first", "3000", "18000"),
    query("second", "3000", "18000"), query("q", "5000", "8000"),
  ]);
  assert.deepEqual(target.incidents.map(({ tick }) => tick), ["4000"]);
  assert.deepEqual(second.incidents.map(({ tick }) => tick), [on]);
  assert.deepEqual(target.driverChanges.map(({ tick, switchRoutes }) => [
    tick, switchRoutes.map(({ name }) => name.slice(prefix.length)).sort(),
  ]), [[on, ["first_path", "second_path"]], [off, ["second_path"]]]);
  assert.equal(pulse.driverChanges, undefined);
  for (const report of [target, first, second, pulse]) {
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.driverHistoryGap, undefined);
  }
});
for (const { fixture, name, secondOnset, changes } of [
  {
    fixture: process.env.WAVE_TEST_VCS_X_SWITCH_DEADLINE_BLOCKING,
    name: "keeps a due turn-on when blocking deassertion follows it",
    secondOnset: "12300",
    changes: [["12300", ["first_path", "second_path"]], ["15600", ["first_path"]]],
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_SWITCH_DEADLINE_NBA,
    name: "keeps a due turn-on with same-tick nonblocking deassertion",
    secondOnset: "12300",
    changes: [["12300", ["first_path", "second_path"]], ["15600", ["first_path"]]],
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_SWITCH_DEADLINE_CANCEL,
    name: "does not invent conduction when an earlier process cancels a due turn-on",
    changes: [],
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_SWITCH_DEADLINE_REVERSE,
    name: "uses the turn-on delay when a due turn-off is followed by reassertion",
    secondOnset: "10300",
    changes: [
      ["10300", ["first_path", "second_path"]],
      ["13200", ["second_path"]],
      ["15400", ["first_path", "second_path"]],
    ],
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_SWITCH_DEADLINE_REPEAT_CLOSED,
    name: "keeps a due turn-on after same-tick deassertion and reassertion",
    secondOnset: "12300",
    changes: [["12300", ["first_path", "second_path"]], ["16200", ["second_path"]]],
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_SWITCH_DEADLINE_REPEAT_OPEN,
    name: "applies the final turn-off delay after repeated same-tick reversals",
    secondOnset: "12300",
    changes: [["12300", ["first_path", "second_path"]], ["15600", ["first_path"]]],
  },
]) test(`VCS held X ${name}`, { skip: !fixture }, () => {
  const prefix = "x_held_switch_deadline_tb.";
  const query = signal => ["wave_trace_contention_range", {
    signal: prefix + signal, from: "3000", to: "18000", executionLog: "sealed.jsonl",
  }];
  const [, target, second] = callTraceMcp(path.resolve(fixture), [
    ["wave_open", { path: "run.waveproj" }], query("q"), query("second"),
  ]);
  assert.deepEqual(target.incidents.map(({ tick }) => tick), ["4000"]);
  assert.deepEqual(second.incidents.map(({ tick }) => tick), secondOnset ? [secondOnset] : []);
  assert.deepEqual((target.driverChanges ?? []).map(({ tick, switchRoutes }) => [
    tick, switchRoutes.map(({ name }) => name.slice(prefix.length)).sort(),
  ]), changes);
  for (const report of [target, second]) {
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.driverHistoryGap, undefined);
  }
});
for (const { fixture, name, onset, changes, controlValue = "x" } of [
  {
    fixture: process.env.WAVE_TEST_VCS_X_SWITCH_UNKNOWN_X,
    name: "recovers after an X-controlled switch becomes definitely conducting",
    onset: "40",
    changes: ["163", "182"],
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_SWITCH_UNKNOWN_Z,
    name: "recovers after a Z-controlled switch becomes definitely conducting",
    onset: "40",
    changes: ["163", "182"],
    controlValue: "z",
  },
  {
    fixture: process.env.WAVE_TEST_VCS_X_SWITCH_UNKNOWN_PENDING,
    name: "keeps the previously conducting path before a delayed X control takes effect",
    onset: "110",
    changes: ["123", "163", "182"],
  },
]) test(`VCS held X ${name}`, { skip: !fixture }, () => {
  const prefix = "x_held_switch_xz_tb.";
  const query = signal => ["wave_trace_contention_range", {
    signal: prefix + signal, from: "35", to: "210", executionLog: "sealed.jsonl",
  }];
  const [, target, isolated, causes] = callTraceMcp(path.resolve(fixture), [
    ["wave_open", { path: "run.waveproj" }], query("q"), query("isolated"),
    ["wave_trace_x_causes", { signal: prefix + "isolated", tick: "124", executionLog: "sealed.jsonl" }],
  ]);
  assert.deepEqual(target.incidents.map(({ tick, switchRoutes }) => [
    tick, switchRoutes.map(({ name }) => name.slice(prefix.length)).sort(),
  ]), [[onset, onset === "110" ? ["first_path", "second_path"] : ["first_path"]]]);
  assert.deepEqual(target.driverChanges.map(({ tick, switchRoutes }) => [
    tick, switchRoutes.map(({ name }) => name.slice(prefix.length)).sort(),
  ]), changes.map(tick => [tick,
    tick === "123" ? ["first_path"] : tick === "163" ? ["first_path", "second_path"] : ["second_path"]]));
  assert.deepEqual(target.unresolved, []);
  assert.equal(target.driverHistoryGap, undefined);
  assert.deepEqual(isolated.incidents, []);
  assert.equal(isolated.driverChanges, undefined);
  assert.deepEqual(isolated.unresolved, []);
  const [cause] = isolated.indeterminateSwitches;
  assert.equal(isolated.indeterminateSwitches.length, 1);
  assert.equal(cause.tick, "123");
  assert.equal(cause.reason, "indeterminateSwitch");
  assert.deepEqual(cause.switchRoutes.map(({ name, control, controlValue }) => [name, control, controlValue]),
    [[prefix + "isolated_path", prefix + "second_en", controlValue]]);
  assert.equal(cause.continuousDrivers.length, 1);
  assert.equal(cause.continuousDrivers[0].net, prefix + "source");
  assert.ok(causes.causes.some(row => row.reason === cause.reason && row.tick === "123"));
  const { contentionSchematic } = require("../dist/rtl-schematic");
  const diagram = contentionSchematic(cause, file => file);
  assert.ok(diagram.graph.nodes.some(node => node.waveformSignal === prefix + "second_en" && node.detail === controlValue.toUpperCase()));
  assert.ok(diagram.locations.has("switch-0"));
});
const xVectorSwitchUnknown = process.env.WAVE_TEST_VCS_X_VECTOR_SWITCH_UNKNOWN;
test("VCS identifies indeterminate switch controls on ascending and descending vector bits", {
  skip: !xVectorSwitchUnknown,
}, () => {
  const prefix = "x_vector_switch_xz_tb.";
  const targets = ["descending", "ascending", "descending[3]", "ascending[1]", "descending[4]"];
  const query = (signal, from = "50") => ["wave_trace_contention_range", {
    signal: prefix + signal, from, to: "180", executionLog: "sealed.jsonl",
  }];
  const [, descending, ascending, low, high, middle, held, causes] =
    callTraceMcp(path.resolve(xVectorSwitchUnknown), [
      ["wave_open", { path: "run.waveproj" }], ...targets.map(signal => query(signal)),
      query("descending", "129"),
      ["wave_trace_x_causes", { signal: prefix + "descending", tick: "140", executionLog: "sealed.jsonl" }],
    ]);
  const entries = report => (report.indeterminateSwitches ?? []).map(({ signal, tick, switchRoutes, carriedIntoRangeAt }) => {
    const [route] = switchRoutes;
    return [signal.slice(prefix.length), tick, route.name.slice(prefix.length),
      route.control.slice(prefix.length), route.controlValue, carriedIntoRangeAt];
  });
  const first = ["descending[5]", "123", "descending_high", "high_en", "x", undefined];
  const second = ["descending[3]", "133", "descending_low", "low_en", "z", undefined];
  const ascendingFirst = ["ascending[1]", "123", "ascending_low", "high_en", "x", undefined];
  assert.deepEqual(entries(descending), [first, second]);
  assert.deepEqual(entries(ascending), [ascendingFirst, ["ascending[3]", "133", "ascending_high", "low_en", "z", undefined]]);
  assert.deepEqual(entries(low), [second]);
  assert.deepEqual(entries(high), [ascendingFirst]);
  assert.deepEqual(entries(middle), []);
  assert.deepEqual(entries(held), [[...first.slice(0, -1), "129"], second]);
  for (const report of [descending, ascending, low, high, middle, held]) {
    assert.deepEqual(report.incidents, []);
    assert.deepEqual(report.unresolved, []);
  }
  assert.deepEqual(causes.causes.map(({ signal, reason }) => [signal, reason]).sort(), [
    [prefix + "descending[3]", "indeterminateSwitch"],
    [prefix + "descending[5]", "indeterminateSwitch"],
  ]);
});
const xSwitchUnknownNetwork = process.env.WAVE_TEST_VCS_X_SWITCH_UNKNOWN_NETWORK;
test("VCS identifies controls in serial and parallel indeterminate switch networks", {
  skip: !xSwitchUnknownNetwork,
}, () => {
  const prefix = "x_network_switch_xz_tb.";
  const [, serial, parallel, mixed, shared, bypass, unequal, mixedUnequal,
    fixedEqual, fixedZero, fixedOne, fixedRemote, fixedMasked, fixedSame] = callTraceMcp(path.resolve(xSwitchUnknownNetwork), [
    ["wave_open", { path: "run.waveproj" }],
    ...["serial_net", "parallel_net", "mixed_net", "shared_net", "bypass_net", "unequal_net", "unequal_mixed_net",
      "fixed_equal_net", "fixed_zero_net", "fixed_one_net", "fixed_remote_net", "fixed_masked_net", "fixed_same_net"].map(signal =>
      ["wave_trace_contention_range", { signal: prefix + signal, from: "50", to: "180", executionLog: "sealed.jsonl" }]),
  ]);
  const expectations = [
    [serial, ["far_path", "near_path"], ["1"]],
    [parallel, ["left_path", "right_path"], ["0", "0"]],
    [shared, ["shared_left", "shared_right"], ["1"]],
    [unequal, ["unequal_left", "unequal_right"], ["1"]],
    [mixed, ["mixed_left", "mixed_right"], ["0", "1"]],
    [mixedUnequal, ["pull_path", "strong_path"], ["0", "1"]],
  ];
  const { contentionSchematic } = require("../dist/rtl-schematic");
  for (const [report, names, driverValues] of expectations) {
    assert.deepEqual(report.incidents, []);
    assert.deepEqual(report.unresolved, []);
    const [cause] = report.indeterminateSwitches;
    assert.equal(report.indeterminateSwitches.length, 1);
    assert.equal(cause.tick, "123");
    assert.deepEqual(cause.switchRoutes.map(route => route.name.slice(prefix.length)).sort(), names);
    assert.deepEqual(cause.continuousDrivers.map(driver => driver.value).sort(), driverValues);
    const { graph } = contentionSchematic(cause, file => file);
    assert.deepEqual(graph.nodes.filter(node => node.waveformSignal?.endsWith("_en"))
      .map(node => [node.waveformSignal, node.detail]).sort(), [
      [prefix + "far_en", "Z"],
      [prefix + "near_en", "X"],
    ]);
  }
  const [sharedCause] = shared.indeterminateSwitches;
  assert.deepEqual(sharedCause.switchRoutes.map(({ from, to }) => [from, to]),
    Array(2).fill([prefix + "shared_source", prefix + "shared_net"]));
  const sharedGraph = contentionSchematic(sharedCause, file => file).graph;
  assert.ok(["shared_left", "shared_right"].every(name => sharedGraph.nodes.some(node => node.label === prefix + name)));
  const [unequalCause] = unequal.indeterminateSwitches;
  assert.equal(unequalCause.continuousDrivers[0].strength, 64);
  const unequalGraph = contentionSchematic(unequalCause, file => file).graph;
  assert.ok(unequalGraph.nodes.some(node =>
    node.label === prefix + "unequal_right" && node.detail.includes("reduces drive strength")));
  const [mixedUnequalCause] = mixedUnequal.indeterminateSwitches;
  assert.deepEqual(mixedUnequalCause.continuousDrivers.map(driver => [driver.value, driver.strength]).sort(),
    [["0", 32], ["1", 64]]);
  const mixedUnequalGraph = contentionSchematic(mixedUnequalCause, file => file).graph;
  assert.ok(["pull_path", "strong_path"].every(name =>
    mixedUnequalGraph.nodes.some(node => node.label === prefix + name && node.contention)));
  for (const [report, net, fixedDriverNet, pathName, control, value, strengths] of [
    [fixedEqual, "fixed_equal_net", "fixed_equal_net", "fixed_equal_path", "near_en", "x", [64, 64]],
    [fixedZero, "fixed_zero_net", "fixed_zero_net", "fixed_zero_path", "near_en", "x", [32, 64]],
    [fixedOne, "fixed_one_net", "fixed_one_net", "fixed_one_path", "far_en", "z", [64, 32]],
    [fixedRemote, "fixed_remote_net", "fixed_remote_source", "fixed_remote_path", "near_en", "x", [32, 64]],
  ]) {
    assert.deepEqual(report.incidents, []);
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.indeterminateSwitches.length, 1);
    const [cause] = report.indeterminateSwitches;
    assert.equal(cause.signal, prefix + net);
    assert.equal(cause.tick, "123");
    const [optional] = cause.switchRoutes.filter(route => route.control !== undefined);
    assert.equal(optional.name, prefix + pathName);
    assert.equal(optional.control, prefix + control);
    assert.equal(optional.controlValue, value);
    assert.deepEqual(cause.continuousDrivers.map(driver => [driver.value, driver.strength]).sort(),
      [["0", strengths[0]], ["1", strengths[1]]]);
    assert.ok(cause.continuousDrivers.some(driver => driver.net === prefix + fixedDriverNet));
    const { graph } = contentionSchematic(cause, file => file);
    assert.ok(graph.nodes.some(node => node.label === optional.name && node.contention));
  }
  assert.ok(fixedRemote.indeterminateSwitches[0].switchRoutes.some(route =>
    route.name === prefix + "remote_link" && route.control === undefined));
  for (const report of [bypass, fixedMasked, fixedSame]) {
    assert.deepEqual(report.incidents, []);
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.indeterminateSwitches, undefined);
  }
});
test("VCS confirms definite contention through an indeterminate switch interval", {
  skip: !xSwitchUnknownNetwork,
}, () => {
  const prefix = "x_network_switch_xz_tb.";
  const [, fixed, mixed, held, point] = callTraceMcp(path.resolve(xSwitchUnknownNetwork), [
    ["wave_open", { path: "run.waveproj" }],
    ...["contention_net", "mixed_contention_net", "held_mixed_net"].map(signal => ["wave_trace_contention_range", {
      signal: prefix + signal, from: "60", to: "220", executionLog: "sealed.jsonl",
    }]),
    ["wave_trace_x_causes", { signal: prefix + "mixed_contention_net", tick: "140", executionLog: "sealed.jsonl" }],
  ]);
  assert.deepEqual(fixed.unresolved, []);
  assert.equal(fixed.indeterminateSwitches, undefined);
  assert.deepEqual(fixed.incidents.map(cause => cause.tick), ["140"]);
  assert.deepEqual(fixed.driverChanges.map(cause => cause.tick), ["160"]);
  for (const [cause, values] of [
    [fixed.incidents[0], ["0", "1", "z"]], [fixed.driverChanges[0], ["0", "0", "1"]],
  ]) {
    assert.equal(cause.reason, "busContention");
    assert.deepEqual(cause.continuousDrivers.map(driver => driver.value).sort(), values);
    assert.deepEqual(cause.switchRoutes.map(route => [route.name, route.control]),
      [[prefix + "contention_link", undefined]]);
  }
  assert.equal(mixed.indeterminateSwitches, undefined);
  assert.deepEqual(mixed.unresolved, []);
  assert.deepEqual(mixed.incidents.map(cause => [cause.tick, cause.reason]), [["140", "mixedContention"]]);
  assert.deepEqual(point.causes, mixed.incidents);
  assert.deepEqual(mixed.driverChanges.map(cause => cause.tick), ["213"]);
  assert.deepEqual(mixed.driverChanges[0].continuousDrivers.map(driver => driver.strength), [32, 32]);
  assert.deepEqual(held.incidents.map(cause => [cause.tick, cause.reason]), [["70", "busContention"]]);
  assert.deepEqual(held.driverChanges.map(cause => [cause.tick, cause.reason]),
    [["123", "mixedContention"], ["213", "busContention"]]);
  const { contentionSchematic } = require("../dist/rtl-schematic");
  for (const [cause, optional, control, polarity] of [
    [mixed.incidents[0], "mixed_contention_optional", "near_en", "0"],
    [held.driverChanges[0], "held_mixed_optional", "far_en", "1"],
  ]) {
    assert.deepEqual(cause.continuousDrivers.map(driver => [driver.value, driver.strength]),
      [[polarity, 32], [polarity === "0" ? "1" : "0", 32], [polarity, 64]]);
    assert.deepEqual(cause.switchRoutes.map(route => [route.name, route.control]),
      [[prefix + optional, prefix + control]]);
    const { graph } = contentionSchematic(cause, file => file);
    assert.equal(graph.nodes.filter(node => node.contention && node.detail?.includes("definite contention")).length, 2);
    assert.ok(graph.nodes.some(node => node.contention && node.label === prefix + optional));
  }
});
test("VCS preserves a weaker definite path alongside an uncertain switch path", {
  skip: !process.env.WAVE_TEST_VCS_X_ALT_CONTENTION,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_ALT_CONTENTION);
  const prefix = "x_alt_contention_tb.";
  const query = ["wave_trace_contention_range", {
    signal: prefix + "q", from: "60", to: "220", executionLog: "sealed.jsonl",
  }];
  const calls = [["wave_open", { path: "run.waveproj" }], query];
  const [, onset, point] = callTraceMcp(path.join(fixture, "onset"), [
    ...calls, ["wave_trace_x_causes", { signal: prefix + "q", tick: "140", executionLog: "sealed.jsonl" }],
  ]);
  const [, held] = callTraceMcp(path.join(fixture, "held"), calls);
  assert.deepEqual(onset.incidents.map(cause => [cause.tick, cause.reason]), [["140", "mixedContention"]]);
  assert.deepEqual(point.causes, onset.incidents);
  assert.deepEqual(held.incidents.map(cause => [cause.tick, cause.reason]), [["70", "busContention"]]);
  assert.deepEqual(held.driverChanges.map(cause => [cause.tick, cause.reason]),
    [["123", "mixedContention"], ["213", "busContention"]]);
  const { contentionSchematic } = require("../dist/rtl-schematic");
  for (const report of [onset, held]) {
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.driverHistoryGap, undefined);
    const settled = report.driverChanges.at(-1);
    assert.equal(settled.tick, "213");
    assert.equal(settled.reason, "busContention");
    const cause = report === onset ? report.incidents[0] : report.driverChanges[0];
    assert.deepEqual(cause.switchRoutes.map(hop => hop.name), [prefix + "uncertain_path"]);
    assert.deepEqual(cause.continuousDrivers.map(driver => [driver.value, driver.strength]).sort(),
      [["0", 64], ["1", 32]]);
    assert.deepEqual(cause.definiteContention.switchRoutes, settled.switchRoutes);
    assert.deepEqual(cause.definiteContention.drivers, settled.continuousDrivers);
    const fixed = cause.definiteContention.drivers.find(driver => driver.value === "0");
    assert.deepEqual([fixed.net, fixed.sourceStrength, fixed.strength], [prefix + "remote_zero", 64, 32]);
    const { graph, locations } = contentionSchematic(cause, file => file);
    for (const [name, line] of [["fixed_path", 6], ["uncertain_path", 7]]) {
      const node = graph.nodes.find(node => node.label === prefix + name);
      assert.equal(locations.get(node.id).range.start.line, line - 1);
    }
  }
});
test("VCS traces X and Z controls on undelayed switches", {
  skip: !process.env.WAVE_TEST_VCS_X_UNDELAYED_CONTROL,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_UNDELAYED_CONTROL);
  const prefix = "x_undelayed_control_tb.";
  const [, high, low, held, point] = callTraceMcp(fixture, [
    ["wave_open", { path: "run.waveproj" }],
    ...["high_net", "low_net", "held"].map(signal => ["wave_trace_contention_range", {
      signal: prefix + signal, from: "40", to: "180", executionLog: "sealed.jsonl",
    }]),
    ["wave_trace_x_causes", { signal: prefix + "low_net", tick: "100", executionLog: "sealed.jsonl" }],
  ]);
  for (const [report, pathName, kind, control, value, strengths] of [
    [high, "high_path", "tranif1", "near_en", "x", [64, 32]],
    [low, "low_path", "rtranif0", "far_en", "z", [32, 32]],
  ]) {
    assert.deepEqual(report.incidents, []);
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.indeterminateSwitches.length, 1);
    const [cause] = report.indeterminateSwitches;
    assert.equal(cause.tick, "100");
    assert.deepEqual(cause.continuousDrivers.map(driver => [driver.value, driver.strength]).sort(),
      [["0", strengths[0]], ["1", strengths[1]]]);
    assert.deepEqual(cause.switchRoutes.map(hop => [hop.name, hop.kind, hop.control, hop.controlValue]),
      [[prefix + pathName, kind, prefix + control, value]]);
  }
  assert.deepEqual(point.causes, low.indeterminateSwitches);
  assert.equal(low.indeterminateSwitches[0].continuousDrivers.find(driver => driver.value === "1").sourceStrength, 64);
  assert.deepEqual(held.unresolved, []);
  assert.deepEqual(held.incidents.map(cause => [cause.tick, cause.reason]), [["50", "busContention"]]);
  assert.deepEqual(held.driverChanges.map(cause => [cause.tick, cause.reason]),
    [["100", "mixedContention"], ["150", "busContention"]]);
});
test("VCS reports conflicting binary requirements on and between recorded switch paths", {
  skip: !process.env.WAVE_TEST_VCS_X_CORRELATED_SWITCH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_CORRELATED_SWITCH);
  const prefix = "x_correlated_switch_tb.";
  const [, series, parallel, distinct, together, middle, bypass, point, distinctPoint, middlePoint] = callTraceMcp(fixture, [
    ["wave_open", { path: "run.waveproj" }],
    ...["series_net", "parallel_net", "distinct_net", "together_net", "middle", "bypass"].map(signal => ["wave_trace_contention_range", {
      signal: prefix + signal, from: "40", to: "220", executionLog: "sealed.jsonl",
    }]),
    ["wave_trace_x_causes", { signal: prefix + "series_net", tick: "100", executionLog: "sealed.jsonl" }],
    ["wave_trace_x_causes", { signal: prefix + "distinct_net", tick: "100", executionLog: "sealed.jsonl" }],
    ["wave_trace_x_causes", { signal: prefix + "middle", tick: "100", executionLog: "sealed.jsonl" }],
  ]);
  assert.deepEqual(series.unresolved, []);
  assert.deepEqual(parallel.unresolved, []);
  const [blocked] = series.indeterminateSwitches;
  assert.equal(blocked.tick, "100");
  assert.deepEqual(blocked.binaryBlockedDrivers, [0]);
  assert.deepEqual(blocked.switchRoutes.map(hop => [hop.name, hop.control, hop.controlRequires]),
    [[prefix + "series_high", prefix + "en", "1"], [prefix + "series_low", prefix + "en", "0"]]);
  assert.deepEqual(point.causes, series.indeterminateSwitches);
  const [feasible] = parallel.indeterminateSwitches;
  assert.equal(feasible.tick, "100");
  assert.equal(feasible.binaryBlockedDrivers, undefined);
  assert.deepEqual(feasible.switchRoutes.map(hop => hop.name).sort(),
    ["parallel_high", "parallel_low", "shared_low"].map(name => prefix + name));
  // With the target at the intermediate net, the onward branch has no driver.
  // This also covers parallel uncertain edges on a single floating branch.
  for (const [report, driver, hop] of [[middle, "one", "series_low"], [bypass, "other_one", "shared_low"]]) {
    assert.deepEqual(report.unresolved, []);
    const [cause] = report.indeterminateSwitches;
    assert.equal(cause.tick, "100");
    assert.equal(cause.binaryBlockedDrivers, undefined);
    assert.deepEqual(cause.continuousDrivers.map(sample => sample.net), [prefix + driver]);
    assert.deepEqual(cause.switchRoutes.map(route => [route.name, route.controlRequires]), [[prefix + hop, "0"]]);
  }
  assert.deepEqual(middlePoint.causes, middle.indeterminateSwitches);
  const { contentionSchematic } = require("../dist/rtl-schematic");
  const graph = contentionSchematic(blocked, file => file).graph;
  assert.ok(graph.nodes.find(node => node.id === "driver-0").detail.includes("conflicting binary switch controls"));
  assert.ok(graph.nodes.find(node => node.label === prefix + "series_low").detail.includes("requires 0"));
  assert.deepEqual(distinct.unresolved, []);
  assert.deepEqual(together.unresolved, []);
  assert.deepEqual(distinctPoint.causes, distinct.indeterminateSwitches);
  const [exclusive] = distinct.indeterminateSwitches;
  assert.equal(exclusive.tick, "100");
  assert.equal(exclusive.binaryBlockedDrivers, undefined);
  const [zero, one] = ["0", "1"].map(value => exclusive.continuousDrivers.findIndex(driver => driver.value === value));
  assert.deepEqual(exclusive.binaryBlockedDriverPairs, [[zero, one]]);
  const exclusiveGraph = contentionSchematic(exclusive, file => file).graph;
  assert.ok([zero, one].every(index => exclusiveGraph.nodes.find(node => node.id === "driver-" + index)
    .detail.includes("cannot conduct with the paired opposite driver")));
  const [compatible] = together.indeterminateSwitches;
  assert.equal(compatible.tick, "100");
  assert.equal(compatible.binaryBlockedDriverPairs, undefined);
  assert.equal(compatible.continuousDrivers.length, 2);
});

test("VCS attributes a switched X before and after a high-impedance driver starts driving", {
  skip: !process.env.WAVE_TEST_VCS_X_CORRELATED_SWITCH,
}, () => {
  const prefix = "x_correlated_switch_tb.";
  const query = { signal: prefix + "highz_middle", executionLog: "sealed.jsonl" };
  const [, range, first, second] = callTraceMcp(path.resolve(process.env.WAVE_TEST_VCS_X_CORRELATED_SWITCH), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_contention_range", { ...query, from: "90", to: "160" }],
    ...["100", "140"].map(tick => ["wave_trace_x_causes", { ...query, tick }]),
  ]);
  assert.deepEqual(range.unresolved, []);
  assert.deepEqual(range.incidents, []);
  const [floating, driving] = range.indeterminateSwitches;
  assert.deepEqual(range.indeterminateSwitches.map(cause => cause.tick), ["100", "140"]);
  assert.deepEqual(first.causes, [floating]);
  assert.deepEqual(second.causes, [driving]);
  assert.deepEqual(floating.continuousDrivers.map(({ net, value }) => [net, value]), [[prefix + "highz_one", "1"]]);
  assert.deepEqual(floating.switchRoutes.map(hop => hop.name), [prefix + "highz_low"]);
  assert.deepEqual(driving.continuousDrivers.map(({ net, value }) => [net, value]).sort(),
    [[prefix + "highz_far", "0"], [prefix + "highz_one", "1"]]);
  assert.deepEqual(driving.switchRoutes.map(({ name, controlRequires }) => [name, controlRequires]).sort(),
    [[prefix + "highz_high", "1"], [prefix + "highz_low", "0"]]);
  const [zero, one] = ["0", "1"].map(value => driving.continuousDrivers.findIndex(driver => driver.value === value));
  assert.deepEqual(driving.binaryBlockedDriverPairs, [[zero, one]]);
});

test("VCS traces driver strength changes while a switched net stays X", {
  skip: !process.env.WAVE_TEST_VCS_X_HELD_SWITCH_STRENGTH,
}, () => {
  const query = { signal: "x_correlated_switch_tb.highz_middle", executionLog: "sealed.jsonl" };
  const range = { ...query, from: "90", to: "170" };
  const [, full, firstPage, secondPage, before, driving, restored, recovered] =
    callTraceMcp(path.resolve(process.env.WAVE_TEST_VCS_X_HELD_SWITCH_STRENGTH), [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_trace_contention_range", range],
      ["wave_trace_contention_range", { ...range, maxOnsets: 1 }],
      ["wave_trace_contention_range", { ...range, resumeFrom: { tick: "130" } }],
      ...["120", "140", "155", "160"].map(tick => ["wave_trace_x_causes", { ...query, tick }]),
    ]);
  assert.deepEqual(full.unresolved, []);
  assert.equal(full.driverHistoryGap, undefined);
  assert.deepEqual(full.indeterminateSwitches.map(cause => cause.tick), ["100"]);
  assert.deepEqual(full.driverChanges.map(cause => [cause.tick, cause.continuousDrivers.length]),
    [["130", 2], ["150", 1]]);
  assert.equal(full.driverChanges[0].binaryBlockedDriverPairs.length, 1);
  assert.equal(full.driverChanges[1].binaryBlockedDriverPairs, undefined);
  assert.deepEqual(firstPage.nextOnset, { tick: "130" });
  assert.deepEqual(secondPage.driverChanges, full.driverChanges);
  assert.deepEqual(before.causes, full.indeterminateSwitches);
  assert.deepEqual(driving.causes, full.driverChanges.slice(0, 1));
  assert.deepEqual(restored.causes, full.driverChanges.slice(1));
  assert.deepEqual(recovered.causes, []);
});

test("VCS attributes held-X vector driver changes to the affected bit", {
  skip: !process.env.WAVE_TEST_VCS_X_HELD_VECTOR_STRENGTH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_HELD_VECTOR_STRENGTH);
  const args = signal => ({ signal: "x_correlated_switch_tb." + signal, executionLog: "sealed.jsonl" });
  const range = (signal, options = {}) => ["wave_trace_contention_range", {
    ...args(signal), from: "90", to: "170", ...options,
  }];
  const point = (signal, tick) => ["wave_trace_x_causes", { ...args(signal), tick }];
  for (const [bus, bit, neighbor] of [["held_down", 5, 4], ["held_up", 1, 2]]) {
    const target = `${bus}[${bit}]`;
    const [, vector, projected, adjacent, firstPage, resumed, carried, before, during, after] = callTraceMcp(fixture, [
      ["wave_open", { path: "run.waveproj" }],
      range(bus), range(target), range(`${bus}[${neighbor}]`), range(bus, { maxOnsets: 1 }),
      range(bus, { resumeFrom: { tick: "130", driverSample: true } }), range(target, { from: "135" }),
      point(target, "110"), point(bus, "140"), point(target, "155"),
    ]);
    for (const report of [vector, projected, adjacent, resumed, carried]) {
      assert.deepEqual(report.unresolved, []);
      assert.equal(report.driverHistoryGap, undefined);
    }
    assert.deepEqual(vector.driverChanges.map(cause => [cause.signal, cause.tick, cause.continuousDrivers.length]), [
      [args(target).signal, "130", 2], [args(target).signal, "150", 1],
    ]);
    assert.deepEqual(projected.driverChanges, vector.driverChanges);
    assert.equal(adjacent.driverChanges, undefined);
    assert.deepEqual(firstPage.nextOnset, { tick: "130", driverSample: true });
    assert.deepEqual(resumed.driverChanges, vector.driverChanges);
    assert.deepEqual(carried.indeterminateSwitches, [{ ...vector.driverChanges[0], carriedIntoRangeAt: "135" }]);
    assert.deepEqual(carried.driverChanges, vector.driverChanges.slice(1));
    assert.equal(before.causes[0].tick, "100");
    assert.equal(during.causes.find(cause => cause.signal === args(target).signal).tick, "130");
    assert.deepEqual(after.causes, vector.driverChanges.slice(1));
  }
});
const xDeltaSwitchFixture = process.env.WAVE_TEST_VCS_X_DELTA_SWITCH;
test("VCS retains both same-tick driver updates on a held X", {
  skip: !process.env.WAVE_TEST_VCS_X_SAME_TICK_STRENGTH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_SAME_TICK_STRENGTH);
  for (const target of ["highz_middle", "held_down[5]", "held_up[1]"]) {
    const args = { signal: "x_correlated_switch_tb." + target, executionLog: "sealed.jsonl" };
    const range = { ...args, from: "90", to: "170" };
    const [, full, first, resumed, settled] = callTraceMcp(fixture, [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_trace_contention_range", range],
      ["wave_trace_contention_range", { ...range, maxOnsets: 1 }],
      ["wave_trace_contention_range", { ...range, resumeFrom: { tick: "130", driverSample: true } }],
      ["wave_trace_x_causes", { ...args, tick: "130" }],
    ]);
    assert.deepEqual(full.unresolved, []);
    assert.equal(full.driverHistoryGap, undefined);
    assert.deepEqual(full.indeterminateSwitches.map(cause => cause.tick), ["100"]);
    assert.deepEqual(full.driverChanges.map(cause => [cause.tick, cause.driverSampleOrder, cause.continuousDrivers.length]),
      [["130", 1, 2], ["130", 2, 1]]);
    assert.equal(full.driverChanges[0].binaryBlockedDriverPairs.length, 1);
    assert.equal(full.driverChanges[1].binaryBlockedDriverPairs, undefined);
    assert.deepEqual(first.nextOnset, { tick: "130", driverSample: true });
    assert.deepEqual(resumed.driverChanges, full.driverChanges);
    assert.equal(settled.causes[0].tick, "130");
    assert.deepEqual(settled.causes[0].continuousDrivers, full.driverChanges[1].continuousDrivers);
  }
});
test("VCS separates the first switched X from later drivers in the same tick", {
  skip: !process.env.WAVE_TEST_VCS_X_ONSET_TICK_STRENGTH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_ONSET_TICK_STRENGTH);
  for (const target of ["highz_middle", "held_down[5]", "held_up[1]"]) {
    const args = { signal: "x_correlated_switch_tb." + target, executionLog: "sealed.jsonl" };
    const range = { ...args, from: "90", to: "170" };
    const [, full, first, resumed, transition, settled] = callTraceMcp(fixture, [
      ["wave_open", { path: "run.waveproj" }],
      ["wave_trace_contention_range", range],
      ["wave_trace_contention_range", { ...range, maxOnsets: 1 }],
      ["wave_trace_contention_range", { ...range, resumeFrom: { tick: "100", driverSample: true } }],
      ["wave_trace_x_causes", { ...args, tick: "100", changeOrder: 1 }],
      ["wave_trace_x_causes", { ...args, tick: "100" }],
    ]);
    assert.deepEqual(full.unresolved, []);
    assert.equal(full.driverHistoryGap, undefined);
    const [onset] = full.indeterminateSwitches;
    assert.equal(full.indeterminateSwitches.length, 1);
    assert.equal(onset.tick, "100");
    assert.equal(onset.changeOrder, 1);
    assert.equal(onset.continuousDrivers.length, 1);
    assert.deepEqual(full.driverChanges.map(cause => [cause.tick, cause.driverSampleOrder, cause.continuousDrivers.length]),
      [["100", 1, 2], ["130", undefined, 1]]);
    assert.deepEqual(first.nextOnset, { tick: "100", driverSample: true });
    assert.deepEqual(resumed.driverChanges, full.driverChanges);
    assert.deepEqual(transition.causes, [onset]);
    assert.equal(settled.causes[0].tick, "100");
    assert.equal(settled.causes[0].changeOrder, undefined);
    assert.deepEqual(settled.causes[0].continuousDrivers, full.driverChanges[0].continuousDrivers);
  }
});
test("VCS preserves driver updates in both X episodes within one tick", {
  skip: !process.env.WAVE_TEST_VCS_X_REPEATED_ONSET_STRENGTH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_REPEATED_ONSET_STRENGTH);
  for (const target of ["highz_middle", "held_down[5]", "held_up[1]"]) {
    const args = { signal: "x_correlated_switch_tb." + target, executionLog: "sealed.jsonl" };
    const range = { ...args, from: "90", to: "170" };
    const rangeCall = (options = {}) => ["wave_trace_contention_range", { ...range, ...options }];
    const [, report, first, second, third, enter1, enter2, settled] = callTraceMcp(fixture, [
      ["wave_open", { path: "run.waveproj" }],
      rangeCall(), rangeCall({ maxOnsets: 1 }),
      rangeCall({ maxOnsets: 1, resumeFrom: { tick: "100", changeOrder: 3 } }),
      rangeCall({ resumeFrom: { tick: "100", driverSample: true } }),
      ...[1, 3, undefined].map(changeOrder => ["wave_trace_x_causes", { ...args, tick: "100", changeOrder }]),
    ]);
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.driverHistoryGap, undefined);
    assert.deepEqual(report.indeterminateSwitches.map(cause => [cause.changeOrder, cause.continuousDrivers.length]),
      [[1, 1], [3, 2]]);
    assert.deepEqual(report.driverChanges.map(cause =>
      [cause.tick, cause.afterChangeOrder, cause.driverSampleOrder, cause.continuousDrivers.length]),
      [["100", 1, 1, 2], ["100", 3, 2, 1]]);
    assert.deepEqual(first.nextOnset, { tick: "100", changeOrder: 3 });
    assert.deepEqual(second.nextOnset, { tick: "100", driverSample: true });
    assert.deepEqual(third.driverChanges, report.driverChanges);
    assert.deepEqual(enter1.causes, report.indeterminateSwitches.slice(0, 1));
    assert.deepEqual(enter2.causes, report.indeterminateSwitches.slice(1));
    assert.deepEqual(settled.causes[0].continuousDrivers, report.driverChanges[1].continuousDrivers);
  }
});
test("VCS retains driver changes before the first value change of a held X", {
  skip: !process.env.WAVE_TEST_VCS_X_HELD_PREFIX_STRENGTH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_HELD_PREFIX_STRENGTH);
  for (const target of ["highz_middle", "held_down[5]", "held_up[1]"]) {
    const args = { signal: "x_correlated_switch_tb." + target, executionLog: "sealed.jsonl" };
    const range = { ...args, from: "80", to: "170" };
    const scan = (options = {}) => ["wave_trace_contention_range", { ...range, ...options }];
    const [, report, clipped, page1, page2, resumed] = callTraceMcp(fixture, [
      ["wave_open", { path: "run.waveproj" }],
      scan(), scan({ from: "100" }), scan({ maxOnsets: 1 }),
      scan({ maxOnsets: 1, resumeFrom: { tick: "100", changeOrder: 2 } }),
      scan({ resumeFrom: { tick: "100", driverSample: true } }),
    ]);
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.driverHistoryGap, undefined);
    assert.deepEqual(report.indeterminateSwitches.map(cause => [cause.tick, cause.changeOrder]),
      [["90", 1], ["100", 2]]);
    assert.deepEqual(report.driverChanges.map(cause =>
      [cause.tick, cause.afterChangeOrder, cause.driverSampleOrder, cause.continuousDrivers.length]),
      [["100", 0, 1, 2], ["100", 2, 2, 1]]);
    assert.deepEqual(clipped.driverChanges, report.driverChanges);
    assert.deepEqual(clipped.indeterminateSwitches, report.indeterminateSwitches.slice(1));
    assert.deepEqual(page1.nextOnset, { tick: "100", changeOrder: 2 });
    assert.deepEqual(page2.nextOnset, { tick: "100", driverSample: true });
    assert.deepEqual(resumed.driverChanges, report.driverChanges);
  }
});
test("VCS attributes both same-tick X pulses through a short switch path", {
  skip: !xDeltaSwitchFixture,
}, () => {
  const prefix = "x_delta_switch_tb.";
  const executionLog = "sealed.jsonl";
  const query = signal => ["wave_trace_contention_range", {
    signal: prefix + signal, from: "30", to: "180", executionLog,
  }];
  const [, held, pulse, firstX, firstRecovery, secondX, secondRecovery] =
    callTraceMcp(path.resolve(xDeltaSwitchFixture), [
      ["wave_open", { path: "run.waveproj" }], query("q"), query("second"),
      ...[1, 2, 3, 4].map(changeOrder => ["wave_trace_x_causes", {
        signal: prefix + "second", tick: "100", changeOrder, executionLog,
      }]),
    ]);
  assert.deepEqual(held.incidents.map(cause => cause.tick), ["40"]);
  assert.deepEqual(pulse.unresolved, []);
  assert.deepEqual(pulse.incidents.map(cause => [cause.tick, cause.changeOrder]), [["100", 1], ["100", 3]]);
  for (const [index, result] of [firstX, secondX].entries()) {
    assert.deepEqual(result.gaps, []);
    assert.deepEqual(result.causes, [pulse.incidents[index]]);
    assert.equal(result.causes[0].reason, "busContention");
    assert.deepEqual(result.causes[0].switchRoutes.map(route => route.name),
      [prefix + "second_path", prefix + "first_path"]);
  }
  for (const recovery of [firstRecovery, secondRecovery]) assert.deepEqual(recovery.causes, []);
});
test("VCS retains repeated switch driver changes while the net stays X", {
  skip: !xDeltaSwitchFixture,
}, () => {
  const prefix = "x_delta_switch_tb.";
  const range = args => ["wave_trace_contention_range", {
    signal: prefix + "q", from: "30", to: "180", executionLog: "sealed.jsonl", ...args,
  }];
  const [, complete, firstPage] = callTraceMcp(path.resolve(xDeltaSwitchFixture), [
    ["wave_open", { path: "run.waveproj" }], range(), range({ maxOnsets: 1 }),
  ]);
  assert.deepEqual(complete.incidents.map(cause => cause.tick), ["40"]);
  assert.deepEqual(complete.unresolved, []);
  assert.equal(complete.driverHistoryGap, undefined);
  assert.deepEqual(complete.driverChanges.map(cause => [
    cause.tick, cause.driverSampleOrder, cause.continuousDrivers.length,
    cause.switchRoutes.map(route => route.name.slice(prefix.length)),
  ]), [
    ["100", 1, 3, ["first_path", "second_path"]],
    ["100", 2, 2, ["first_path"]],
    ["100", 3, 3, ["first_path", "second_path"]],
    ["100", 4, 2, ["first_path"]],
  ]);
  assert.deepEqual(firstPage.nextOnset, { tick: "100", driverSample: true });
  const [, secondPage] = callTraceMcp(path.resolve(xDeltaSwitchFixture), [
    ["wave_open", { path: "run.waveproj" }], range({ maxOnsets: 1, resumeFrom: firstPage.nextOnset }),
  ]);
  assert.deepEqual(secondPage.incidents, []);
  assert.deepEqual(secondPage.driverChanges, complete.driverChanges);
  assert.equal(secondPage.nextOnset, undefined);
});
test("VCS observes switch pulses through strength-only endpoint changes", {
  skip: !process.env.WAVE_TEST_VCS_X_STRENGTH_SWITCH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_STRENGTH_SWITCH);
  const prefix = "x_strength_switch_tb.";
  const calls = [
    ["wave_open", { path: "run.waveproj" }],
    ...["q", "delayed_q"].map(signal => ["wave_trace_contention_range", {
      signal: prefix + signal, from: "30", to: "180", executionLog: "sealed.jsonl",
    }]),
  ];
  const [, direct, delayed] = callTraceMcp(path.join(fixture, "verified"), calls);
  for (const [report, names] of [
    [direct, [["path"], []]],
    [delayed, [["delayed_path", "settled_bias"], ["settled_bias"]]],
  ]) {
    assert.deepEqual(report.incidents.map(cause => cause.tick), ["40"]);
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.driverHistoryGap, undefined);
    assert.deepEqual(report.driverChanges.map(cause => [
      cause.tick, cause.driverSampleOrder,
      (cause.switchRoutes ?? []).map(route => route.name.slice(prefix.length)).sort(),
    ]), names.map((routes, index) => ["100", index + 1, routes]));
    assert.deepEqual(report.driverChanges[0].continuousDrivers.map(driver => driver.strength).sort((a, b) => a - b),
      [8, 8, 64, 64]);
    assert.ok(report.driverChanges[1].continuousDrivers.every(driver => driver.strength === 64));
  }
  const [, cancelledDirect, cancelledDelayed] = callTraceMcp(path.join(fixture, "inactive_control"), calls);
  for (const report of [cancelledDirect, cancelledDelayed]) {
    assert.deepEqual(report.incidents.map(cause => cause.tick), ["40"]);
    assert.equal(report.driverChanges, undefined);
  }
});
test("VCS retains both sides of an asymmetric delayed switch pulse in one tick", {
  skip: !process.env.WAVE_TEST_VCS_X_ASYMMETRIC_SWITCH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_ASYMMETRIC_SWITCH);
  const prefix = "x_delta_switch_tb.";
  const calls = [
    ["wave_open", { path: "run.waveproj" }],
    ...["q", "second"].map(signal => ["wave_trace_contention_range", {
      signal: prefix + signal, from: "30", to: "180", executionLog: "sealed.jsonl",
    }]),
  ];
  const [, held, endpoint] = callTraceMcp(path.join(fixture, "verified"), calls);
  assert.deepEqual(held.incidents.map(cause => cause.tick), ["40"]);
  assert.deepEqual(held.unresolved, []);
  assert.equal(held.driverHistoryGap, undefined);
  assert.deepEqual(held.driverChanges.map(cause => [
    cause.tick, cause.driverSampleOrder, cause.switchRoutes.map(route => route.name.slice(prefix.length)),
  ]), [["120", 1, ["first_path", "second_path"]], ["120", 2, ["first_path"]]]);
  assert.deepEqual(endpoint.unresolved, []);
  assert.deepEqual(endpoint.incidents.map(cause => [cause.tick, cause.changeOrder]), [["120", 1]]);
  const [, cancelled, cancelledEndpoint] = callTraceMcp(path.join(fixture, "cancelled"), calls);
  assert.deepEqual(cancelled.incidents.map(cause => cause.tick), ["40"]);
  assert.equal(cancelled.driverChanges, undefined);
  assert.deepEqual(cancelledEndpoint.incidents, []);
});
test("VCS resolves coincident delayed switch states from both endpoints", {
  skip: !process.env.WAVE_TEST_VCS_X_COINCIDENT_SWITCH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_COINCIDENT_SWITCH);
  const prefix = "x_coincident_switch_tb.";
  const calls = [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_contention_range", {
      signal: prefix + "q", from: "30", to: "180", executionLog: "sealed.jsonl",
    }],
  ];
  for (const [recording, expected] of [
    ["verified", [["path0"], ["path0", "path1"], ["path1"], []]],
    ["cancelled", [["path0"], []]],
  ]) {
    const [, report] = callTraceMcp(path.join(fixture, recording), calls);
    assert.deepEqual(report.incidents.map(cause => cause.tick), ["40"]);
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.driverHistoryGap, undefined);
    assert.deepEqual(report.driverChanges.map(cause => [
      cause.tick, cause.driverSampleOrder, cause.continuousDrivers.length,
      (cause.switchRoutes ?? []).map(route => route.name.slice(prefix.length)).sort(),
    ]), expected.map((routes, index) => ["120", index + 1, 2 + 2 * routes.length, routes]));
  }
});
test("VCS preserves all fourteen changes from seven coincident delayed switches", {
  skip: !process.env.WAVE_TEST_VCS_X_WIDE_SWITCH,
}, () => {
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_X_WIDE_SWITCH);
  const prefix = "x_wide_switch_tb.";
  const [, report] = callTraceMcp(fixture, [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_contention_range", {
      signal: prefix + "q", from: "30", to: "180", executionLog: "sealed.jsonl",
    }],
  ]);
  const routes = Array.from({ length: 7 }, (_, index) => prefix + "path" + index);
  const expected = [
    ...routes.map((_route, index) => routes.slice(0, index + 1)),
    ...routes.map((_route, index) => routes.slice(index + 1)),
  ];
  assert.deepEqual(report.incidents.map(cause => cause.tick), ["40"]);
  assert.deepEqual(report.unresolved, []);
  assert.equal(report.driverHistoryGap, undefined);
  assert.deepEqual(report.driverChanges.map(cause => [
    cause.tick, cause.driverSampleOrder, cause.continuousDrivers.length,
    (cause.switchRoutes ?? []).map(route => route.name).sort(),
  ]), expected.map((paths, index) => ["120", index + 1, 2 + 2 * paths.length, paths]));
});
test("VCS held X reports delayed switch deadlines and filters a cancelled pulse", {
  skip: !xHeldDelayedSwitchFixture,
}, () => {
  const prefix = "x_held_delayed_switch_tb.";
  const query = (from, to) => ["wave_trace_contention_range", {
    signal: prefix + "q", from, to, executionLog: "sealed.jsonl",
  }];
  const [, whole, pulse, pending, recovery] = callTraceMcp(path.resolve(xHeldDelayedSwitchFixture), [
    ["wave_open", { path: "run.waveproj" }],
    query("3", "18"), query("5", "9"), query("13", "15"), query("18", "19"),
  ]);
  assert.deepEqual(whole.incidents.map(({ tick, switchRoutes }) => [tick, switchRoutes[0].name]),
    [["4", prefix + "first_path"]]);
  assert.deepEqual(whole.driverChanges.map(({ tick, switchRoutes }) => [
    tick, switchRoutes.map(({ name }) => name.slice(prefix.length)).sort(),
  ]), [["12", ["first_path", "second_path"]], ["16", ["second_path"]]]);
  assert.equal(pulse.driverChanges, undefined);
  assert.equal(pending.driverChanges, undefined);
  assert.equal(recovery.driverChanges, undefined);
  assert.deepEqual(recovery.incidents, []);
  for (const report of [whole, pulse, pending, recovery]) {
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.driverHistoryGap, undefined);
  }
});
test("VCS held X tracks conducting switch routes without reporting a disconnected driver's changes", {
  skip: !xHeldSwitchDriverFixture,
}, () => {
  const prefix = "x_held_switch_driver_tb.";
  const [, report] = callTraceMcp(path.resolve(xHeldSwitchDriverFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_contention_range", {
      signal: prefix + "q", from: "2", to: "9", executionLog: "sealed.jsonl",
    }],
  ]);
  assert.deepEqual(report.unresolved, []);
  assert.equal(report.driverHistoryGap, undefined);
  assert.deepEqual(report.incidents.map(({ tick }) => tick), ["3"]);
  assert.deepEqual(report.driverChanges.map(({ tick, continuousDrivers, switchRoutes }) => [
    tick,
    continuousDrivers.map(({ net }) => net.slice(prefix.length)).sort(),
    switchRoutes.map(({ name }) => name.slice(prefix.length)).sort(),
  ]), [
    ["5", ["alternate", "q", "remote"], ["first_path", "link_path", "second_path"]],
    ["6", ["alternate", "q"], ["link_path", "second_path"]],
  ]);
  const { contentionSchematic } = require("../dist/rtl-schematic");
  const { graph } = contentionSchematic(report.driverChanges[1], path.resolve);
  const switches = graph.nodes.filter(node => node.id.startsWith("switch-"));
  assert.deepEqual(switches.map(node => [node.label.slice(prefix.length), node.contention]).sort(),
    [["link_path", true], ["second_path", true]]);
});
test("VCS held X tracks both child ports on a shared scalar net", {
  skip: !xHeldPortDriverFixture,
}, () => {
  const prefix = "x_held_port_driver_tb.";
  const [, report] = callTraceMcp(path.resolve(xHeldPortDriverFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_contention_range", {
      signal: prefix + "q", from: "2", to: "9", executionLog: "sealed.jsonl",
    }],
  ]);
  assert.deepEqual(report.unresolved, []);
  assert.equal(report.driverHistoryGap, undefined);
  assert.deepEqual(report.incidents.map(({ tick }) => tick), ["3"]);
  assert.deepEqual(report.driverChanges.map(({ tick, continuousDrivers }) => [
    tick, continuousDrivers.filter(driver => driver.kind === "port").map(({ port, value, strength }) =>
      [port.slice(prefix.length), value, strength]).sort(),
  ]), [
    ["5", [["first_driver.drive", "1", 64], ["second_driver.drive", "1", 64]]],
    ["6", [["first_driver.drive", "z", 1], ["second_driver.drive", "1", 64]]],
  ]);
  const { contentionSchematic } = require("../dist/rtl-schematic");
  const { graph, locations } = contentionSchematic(report.driverChanges[1], path.resolve);
  const ports = graph.nodes.filter(node => node.kind === "port");
  assert.deepEqual(ports.map(node => [node.label, node.contention]).sort(), [
    [prefix + "first_driver.drive", false], [prefix + "second_driver.drive", true],
  ]);
  assert.ok(ports.every(node => locations.get(node.id).range.start.line === 1));
});
test("VCS held X reports the effective output of a delayed three-state primitive", {
  skip: !xHeldPrimitiveFixture,
}, () => {
  const signal = "x_held_primitive_driver_tb.q";
  const range = (from, to) => ["wave_trace_contention_range", {
    signal, from, to, executionLog: "sealed.jsonl",
  }];
  const [, whole, pending, disabled] = callTraceMcp(path.resolve(xHeldPrimitiveFixture), [
    ["wave_open", { path: "run.waveproj" }],
    range("2", "12"), range("5", "5"), range("9", "11"),
  ]);
  assert.deepEqual(whole.incidents.map(({ tick }) => tick), ["3"]);
  assert.deepEqual(whole.driverChanges.map(({ tick, continuousDrivers }) => [
    tick,
    continuousDrivers.find(driver => driver.line === 5).value,
    continuousDrivers.find(driver => driver.primitive === "x_held_primitive_driver_tb.delayed_gate").value,
  ]), [["6", "1", "1"], ["7", "z", "1"], ["8", "1", "1"], ["11", "1", "z"]]);
  assert.equal(pending.driverChanges, undefined);
  assert.deepEqual(disabled.driverChanges.map(({ tick }) => tick), ["11"]);
  for (const report of [whole, pending, disabled]) {
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.driverHistoryGap, undefined);
  }
  const { contentionSchematic } = require("../dist/rtl-schematic");
  const { graph } = contentionSchematic(whole.driverChanges[1], path.resolve);
  const gate = graph.nodes.find(node => node.label === "x_held_primitive_driver_tb.delayed_gate");
  assert.equal(gate.contention, true);
  assert.equal(gate.detail, "x_held_primitive_driver_tb.sv:6");
});
test("VCS contention range distinguishes a held vector bit from a sibling onset", {
  skip: !xHeldVectorDriverFixture,
}, () => {
  const net = "x_held_vector_driver_tb.q";
  const range = (options = {}) => ["wave_trace_contention_range", {
    signal: net, from: "2", to: "9", executionLog: "sealed.jsonl", ...options,
  }];
  const [, whole, bit2, bit4, onset, settled, next] = callTraceMcp(path.resolve(xHeldVectorDriverFixture), [
    ["wave_open", { path: "run.waveproj" }],
    range(), range({ signal: net + "[2]" }), range({ signal: net + "[4]" }),
    range({ maxOnsets: 1, resumeFrom: { tick: "6", changeOrder: 1 } }),
    range({ maxOnsets: 1, resumeFrom: { tick: "6", driverSample: true } }),
    range({ maxOnsets: 1, resumeFrom: { tick: "7", driverSample: true } }),
  ]);
  const events = rows => (rows ?? []).map(({ signal, tick }) => [signal.slice(net.length), tick]);
  const changes = [["[2]", "5"], ["[2]", "6"], ["[4]", "7"]];
  assert.deepEqual(events(whole.incidents), [["[2]", "3"], ["[4]", "6"]]);
  assert.deepEqual(events(whole.driverChanges), changes);
  assert.deepEqual(events(bit2.driverChanges), changes.slice(0, 2));
  assert.deepEqual(events(bit4.driverChanges), changes.slice(2));
  assert.deepEqual(events(onset.incidents), [["[4]", "6"]]);
  assert.deepEqual(onset.nextOnset, { tick: "6", driverSample: true });
  assert.deepEqual(settled.incidents, []);
  assert.deepEqual(events(settled.driverChanges), [["[2]", "6"]]);
  assert.deepEqual(settled.driverChanges[0].continuousDrivers.map(({ value }) => value), ["z", "1", "0"]);
  assert.deepEqual(settled.nextOnset, { tick: "7", driverSample: true });
  assert.deepEqual(events(next.driverChanges), [["[4]", "7"]]);
  assert.equal(next.nextOnset, undefined);
  for (const report of [whole, bit2, bit4, onset, settled, next]) {
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.driverHistoryGap, undefined);
  }
});
test("VCS contention range reports changed drivers during uninterrupted X", {
  skip: !xHeldDriverFixture,
}, () => {
  const range = (options) => ["wave_trace_contention_range", {
    signal: "x_held_driver_tb.q", from: "2", to: "9", executionLog: "sealed.jsonl", ...options,
  }];
  const [, whole, first, next, final, clipped, recovery] = callTraceMcp(path.resolve(xHeldDriverFixture), [
    ["wave_open", { path: "run.waveproj" }],
    range(), range({ maxOnsets: 1 }),
    range({ maxOnsets: 1, resumeFrom: { tick: "5" } }),
    range({ maxOnsets: 1, resumeFrom: { tick: "6" } }),
    range({ from: "6", to: "7" }), range({ from: "9" }),
  ]);
  const changes = report => (report.driverChanges ?? []).map(({ tick, continuousDrivers }) =>
    [tick, continuousDrivers.map(({ line, value, strength }) => [line, value, strength])]);
  const added = ["5", [[5, "1", 64], [6, "1", 64], [7, "0", 64]]];
  const replaced = ["6", [[5, "z", 1], [6, "1", 64], [7, "0", 64]]];
  assert.deepEqual(whole.incidents.map(({ tick }) => tick), ["3"]);
  assert.deepEqual(changes(whole), [added, replaced]);
  assert.deepEqual(whole.driverChanges.map(item => item.driverDelta), [
    { fromTick: "3", fromCallbackOrdinal: whole.incidents[0].callbackOrdinal,
      changes: [{ index: 1, before: { value: "z", strength: 1 } }] },
    { fromTick: "5", fromCallbackOrdinal: whole.driverChanges[0].callbackOrdinal,
      changes: [{ index: 0, before: { value: "1", strength: 64 } }] },
  ]);
  assert.deepEqual([...next.driverChanges, ...final.driverChanges], whole.driverChanges);
  assert.deepEqual(clipped.driverChanges, final.driverChanges);
  assert.deepEqual(first.nextOnset, { tick: "5" });
  assert.deepEqual(changes(next), [added]);
  assert.deepEqual(next.nextOnset, { tick: "6" });
  assert.deepEqual(changes(final), [replaced]);
  assert.equal(final.nextOnset, undefined);
  assert.equal(clipped.incidents[0].carriedIntoRangeAt, "6");
  assert.deepEqual(changes(clipped), [replaced]);
  assert.deepEqual(recovery.incidents, []);
  assert.deepEqual(changes(recovery), []);
  for (const report of [whole, first, next, final, clipped, recovery]) {
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.driverHistoryGap, undefined);
  }
});
test("VCS contention schematic follows the recorded switches through an intermediate net", {
  skip: !xSwitchRoutesFixture,
}, () => {
  const prefix = "x_bit_tran_tb.";
  const [, report] = callTraceMcp(path.resolve(xSwitchRoutesFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_contention_range", {
      signal: prefix + "q[5]", from: "4", to: "7", executionLog: "sealed.jsonl",
    }],
  ]);
  assert.deepEqual(report.unresolved, []);
  assert.equal(report.incidents.length, 1);
  const [cause] = report.incidents;
  assert.equal(cause.tick, "5");
  assert.deepEqual(cause.switchRoutes.map(({ from, to, name, kind, line }) =>
    [from.slice(prefix.length), to.slice(prefix.length), name.slice(prefix.length), kind, line]), [
    ["link", "q[5]", "local_lane", "tranif1", 10],
    ["remote[4]", "link", "remote_lane", "tran", 11],
  ]);
  const { contentionSchematic } = require("../dist/rtl-schematic");
  const { graph, locations } = contentionSchematic(cause, path.resolve);
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  assert.deepEqual(graph.edges.filter(edge => edge.contention).map(({ from, to }) =>
    [byId.get(from).label, byId.get(to).label]), [
    ["Continuous assignment", prefix + "q[5]"],
    ["Continuous assignment", prefix + "remote[4]"],
    [prefix + "remote[4]", prefix + "remote_lane"],
    [prefix + "remote_lane", prefix + "link"],
    [prefix + "link", prefix + "local_lane"],
    [prefix + "local_lane", prefix + "q[5]"],
  ]);
  const switchNode = graph.nodes.find(node => node.label === prefix + "remote_lane");
  assert.equal(locations.get(switchNode.id).range.start.line, 10);
});
const xVectorContentionOrderFixture = process.env.WAVE_TEST_VCS_X_VECTOR_CONTENTION_ORDER;
test("VCS contention range uses selected-bit order when other bits change first", {
  skip: !xVectorContentionOrderFixture,
}, () => {
  const signal = "x_vector_contention_order_tb.q";
  const [, full, bit1, bit3] = callTraceMcp(path.resolve(xVectorContentionOrderFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...["", "[1]", "[3]"].map(selection => ["wave_trace_contention_range", {
      signal: signal + selection, from: "3", to: "3", executionLog: "sealed.jsonl",
    }]),
  ]);
  const bits = (report) => {
    assert.deepEqual(report.unresolved, []);
    return report.incidents.map(({ signal: path, tick, changeOrder }) => {
      assert.equal(tick, "3");
      assert.equal(changeOrder, 1);
      return path.slice(signal.length);
    });
  };
  assert.deepEqual(bits(full), ["[2]", "[1]", "[3]"]);
  assert.deepEqual(bits(bit1), ["[1]"]);
  assert.deepEqual(bits(bit3), ["[3]"]);
});
test("VCS contention range finds new vector bits while an earlier bit remains unknown", {
  skip: !xVectorContentionFixture,
}, () => {
  const signal = "x_vector_contention_tb.q";
  const query = (from, to, options = {}) => ["wave_trace_contention_range", {
    signal, from, to, executionLog: "sealed.jsonl", ...options,
  }];
  const [, all, clipped, first, next, bit, held, recovery, clippedFirst, clippedNext] =
    callTraceMcp(path.resolve(xVectorContentionFixture), [
    ["wave_open", { path: "run.waveproj" }],
    query("4", "10"), query("6", "8"), query("4", "10", { maxOnsets: 1 }),
    query("4", "10", { maxOnsets: 1, resumeFrom: { tick: "8", changeOrder: 1 } }),
    query("5", "5", { signal: signal + "[2]" }),
    query("6", "7", { signal: signal + "[2]" }),
    query("11", "12"),
    query("6", "8", { maxOnsets: 1 }),
    query("6", "8", { maxOnsets: 1, resumeFrom: { tick: "8", changeOrder: 1 } }),
  ]);
  const incident = (report) => {
    assert.equal(report.ordered, true);
    assert.deepEqual(report.unresolved, []);
    return report.incidents.map(cause => [cause.signal, cause.tick, cause.changeOrder,
      cause.continuousDrivers.map(({ line, value, strength }) => [line, value, strength])]);
  };
  const a = [signal + "[2]", "5", 1, [[5, "1", 64], [6, "0", 64]]];
  const b = [signal + "[1]", "8", 1, [[5, "0", 64], [6, "1", 64]]];
  assert.deepEqual(incident(all), [a, b]);
  assert.deepEqual(incident(clipped), [a, b]);
  assert.deepEqual(clipped.incidents.map(cause => cause.carriedIntoRangeAt), ["6", undefined]);
  assert.deepEqual(incident(first), [a]);
  assert.deepEqual(first.nextOnset, { tick: "8", changeOrder: 1 });
  assert.deepEqual(incident(next), [b]);
  assert.equal(next.nextOnset, undefined);
  assert.deepEqual(incident(bit), [a]);
  assert.deepEqual(incident(held), [a]);
  assert.equal(held.incidents[0].carriedIntoRangeAt, "6");
  assert.equal(held.scannedOnsets, 0);
  assert.deepEqual(incident(recovery), []);
  assert.deepEqual(incident(clippedFirst), [a, b]);
  assert.deepEqual(incident(clippedNext), [b]);
});
test("VCS contention range resumes between ordered changes at the same tick", {
  skip: !xOrderedContentionFixture,
}, () => {
  const signal = "x_contention_order_tb.q";
  const query = (options) => ["wave_trace_contention_range", {
    signal, from: "3", to: "3", executionLog: "sealed.jsonl", maxOnsets: 1, ...options,
  }];
  const [, first, second, noRecording] = callTraceMcp(path.resolve(xOrderedContentionFixture), [
    ["wave_open", { path: "run.waveproj" }],
    query(), query({ resumeFrom: { tick: "3", changeOrder: 3 } }),
    query({ executionLog: undefined, maxOnsets: 2 }),
  ]);
  const firstOrder = { tick: "3", changeOrder: 1 };
  const secondOrder = { tick: "3", changeOrder: 3 };
  assert.deepEqual(first.nextOnset, secondOrder);
  assert.equal(second.nextOnset, undefined);
  assert.equal(first.incidents[0].carriedIntoRangeAt, undefined);
  for (const [report, order, driverValues] of [[first, firstOrder, ["1", "0"]], [second, secondOrder, ["0", "1"]]]) {
    assert.deepEqual(report.unresolved, []);
    assert.equal(report.incidents.length, 1);
    const [cause] = report.incidents;
    assert.equal(cause.tick, order.tick);
    assert.equal(cause.changeOrder, order.changeOrder);
    assert.deepEqual(cause.continuousDrivers.map(driver => driver.value), driverValues);
  }
  assert.deepEqual(noRecording.incidents, []);
  assert.deepEqual(noRecording.unresolved.map(({ tick, changeOrder }) => ({ tick, changeOrder })),
    [firstOrder, secondOrder]);
});
test("VCS Trace X follows a bidirectional switch between selected net bits", {
  skip: !xBitSwitchFixture,
}, () => {
  const prefix = "x_bit_tran_tb.";
  const requests = [["q", "6"], ["remote", "6"], ["link", "6"],
    ["q[5]", "6"], ["remote[3]", "6"], ["q", "4"], ["q", "9"]];
  const [, local, remote, link, bit, untouched, before, disconnected] = callTraceMcp(
    path.resolve(xBitSwitchFixture), [
      ["wave_open", { path: "run.waveproj" }],
      ...requests.map(([signal, tick]) => ["wave_trace_x_causes", {
        signal: prefix + signal, tick, executionLog: "sealed.jsonl", presentation: "bit",
      }]),
    ]);
  const direct = [["q[7]", 7, "1", 64], ["remote[2]", 8, "0", 64]];
  const throughLink = [["q[5]", 7, "1", 64], ["remote[4]", 8, "0", 64]];
  for (const [page, expected] of [
    [local, [["q[5]", throughLink], ["q[7]", direct]]],
    [remote, [["remote[2]", direct], ["remote[4]", throughLink]]],
    [link, [["link", throughLink]]],
    [bit, [["q[5]", throughLink]]],
  ]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(cause => {
      assert.equal(cause.tick, "5");
      assert.equal(cause.reason, "busContention");
      return [cause.signal.slice(prefix.length),
        cause.continuousDrivers.map(({ net, line, value, strength }) =>
          [net.slice(prefix.length), line, value, strength]).sort()];
    }).sort(), expected);
  }
  for (const page of [untouched, before, disconnected]) {
    assert.deepEqual(page.causes, []);
    assert.deepEqual(page.gaps, ["No X is observed at the selected point."]);
  }
});
test("VCS Trace X follows a delayed switch at the actual conduction time", {
  skip: !xDelayedSwitchFixture,
}, () => {
  const prefix = "x_delayed_tran_tb.";
  const requests = [["q", "6"], ["q", "9"], ["q", "10"], ["remote", "10"], ["q", "12"], ["q", "14"]];
  const [, cancelled, pending, onset, remote, held, cleared] = callTraceMcp(path.resolve(xDelayedSwitchFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...requests.map(([signal, tick]) => ["wave_trace_x_causes", {
      signal: prefix + signal, tick, executionLog: "sealed.jsonl",
    }]),
  ]);
  for (const [page, signal] of [[onset, "q"], [remote, "remote"], [held, "q"]]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(cause => [cause.signal, cause.tick, cause.reason]),
      [[prefix + signal, "10", "busContention"]]);
    assert.deepEqual(page.causes[0].continuousDrivers.map(({ net, value, strength }) =>
      [net, value, strength]).sort(), [[prefix + "q", "1", 64], [prefix + "remote", "0", 64]]);
  }
  for (const page of [cancelled, pending, cleared]) {
    assert.deepEqual(page.causes, []);
    assert.deepEqual(page.gaps, ["No X is observed at the selected point."]);
  }
});
test("VCS Trace X uses effective strengths across resistive and nonresistive paths", {
  skip: !xResistiveDriveFixture,
}, () => {
  const prefix = "x_resistive_drive_tb.";
  const [, before, bypass, supply, remote, recovered, supplyRecovered] = callTraceMcp(
    path.resolve(xResistiveDriveFixture), [
      ["wave_open", { path: "run.waveproj" }],
      ...[["q", "4"], ["q", "5"], ["q_supply", "6"], ["remote", "6"], ["q", "8"], ["q_supply", "9"]]
        .map(([signal, tick]) => ["wave_trace_x_causes", {
          signal: prefix + signal, tick, executionLog: "sealed.jsonl",
        }]),
    ]);
  for (const [page, signal, tick, strength, originalStrength] of [
    [bypass, "q", "5", 32, 64], [supply, "q_supply", "6", 64, 128],
  ]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(cause => [cause.signal, cause.tick, cause.reason]),
      [[prefix + signal, tick, "busContention"]]);
    const remoteNet = signal === "q" ? "remote" : "remote_supply";
    assert.deepEqual(page.causes[0].continuousDrivers.map(driver =>
      [driver.net, driver.value, driver.strength, driver.sourceStrength]), [
      [prefix + signal, "1", strength, undefined], [prefix + remoteNet, "0", strength, originalStrength],
    ]);
  }
  for (const page of [before, remote, recovered, supplyRecovered]) {
    assert.deepEqual(page.causes, []);
    assert.deepEqual(page.gaps, ["No X is observed at the selected point."]);
  }
});
test("VCS Trace X follows both sides of a conducting bidirectional switch", {
  skip: !xSwitchDriveFixture,
}, () => {
  const prefix = "x_tran_drive_tb.";
  const [, before, local, remote, held, disconnected] = callTraceMcp(path.resolve(xSwitchDriveFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...[["q", "4"], ["q", "5"], ["remote", "5"], ["q", "6"], ["remote", "8"]]
      .map(([signal, tick]) => ["wave_trace_x_causes", { signal: prefix + signal, tick, executionLog: "sealed.jsonl" }]),
  ]);
  for (const [page, signal] of [[local, "q"], [remote, "remote"], [held, "q"]]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(cause => [cause.signal, cause.tick, cause.reason]),
      [[prefix + signal, "5", "busContention"]]);
    assert.deepEqual(page.causes[0].continuousDrivers.map(({ net, line, value, strength }) =>
      [net, line, value, strength]).sort(), [
      [prefix + "q", 5, "1", 64], [prefix + "remote", 6, "0", 64],
    ]);
  }
  for (const page of [before, disconnected]) assert.deepEqual(page.causes, []);
});
test("VCS Trace X distinguishes output ports of separate instances on the same net", {
  skip: !xPortDriveFixture,
}, () => {
  const signal = "x_port_drive_tb.q";
  const [, before, onset, held, resolved] = callTraceMcp(path.resolve(xPortDriveFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...["4", "5", "6", "8"].map(tick => ["wave_trace_x_causes", { signal, tick, executionLog: "sealed.jsonl" }]),
  ]);
  for (const page of [onset, held]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(cause => [cause.signal, cause.tick, cause.reason]),
      [[signal, "5", "busContention"]]);
    assert.deepEqual(page.causes[0].continuousDrivers.map(({ port, value, strength, kind }) =>
      [port, value, strength, kind]).sort(), [
      ["x_port_drive_tb.a_driver.drive", "1", 64, "port"],
      ["x_port_drive_tb.b_driver.drive", "0", 64, "port"],
    ]);
  }
  for (const page of [before, resolved]) assert.deepEqual(page.causes, []);
});
test("VCS Trace X identifies contention between continuous assignment and primitive output", {
  skip: !xMixedDriveFixture,
}, () => {
  const signal = "x_mixed_drive_tb.q";
  const [, before, onset, held, resolved] = callTraceMcp(path.resolve(xMixedDriveFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...["4", "5", "6", "8"].map(tick => ["wave_trace_x_causes", { signal, tick, executionLog: "sealed.jsonl" }]),
  ]);
  for (const page of [onset, held]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(cause => [cause.signal, cause.tick, cause.reason]),
      [[signal, "5", "busContention"]]);
    assert.deepEqual(page.causes[0].continuousDrivers.map(({ line, value, strength, kind }) =>
      [line, value, strength, kind]).sort((a, b) => a[0] - b[0]), [[5, "1", 64, undefined], [6, "0", 64, "primitive"]]);
  }
  for (const page of [before, resolved]) assert.deepEqual(page.causes, []);
});
test("VCS Trace X reports vector contention bits at their own delayed onsets", {
  skip: !xVectorContentionFixture,
}, () => {
  const prefix = "x_vector_contention_tb.q";
  const requests = [["[1:3]", "5"], ["[1:3]", "9"], ["[2]", "9"], ["[1]", "8", 1],
    ["[1:3]", "8", 1], ["[1:3]", "11"], ["[1:3]", "9", undefined, "bit"]];
  const [, early, both, held, selectedBit, selectedVector, resolved, bitReport, joined, unaffected] = callTraceMcp(
    path.resolve(xVectorContentionFixture), [
      ["wave_open", { path: "run.waveproj" }],
      ...requests.map(([range, tick, changeOrder, presentation]) => ["wave_trace_x_causes", {
        signal: prefix + range, tick, changeOrder, executionLog: "sealed.jsonl",
        presentation: presentation ?? "declaration",
      }]),
      ["wave_trace_signal", { signal: prefix + "[1:3]", tick: "9", executionLog: "sealed.jsonl" }],
      ["wave_trace_signal", { signal: prefix + "[1]", tick: "7", executionLog: "sealed.jsonl" }],
    ]);
  for (const page of [early, both, held, selectedBit, selectedVector, bitReport]) {
    assert.deepEqual(page.gaps, []);
    assert.ok(page.causes.every(cause => cause.reason === "busContention"));
  }
  const summarize = ({ signal, tick, continuousDrivers }) => [
    signal.slice(prefix.length), tick,
    continuousDrivers.map(({ line, value }) => [line, value]).sort((a, b) => a[0] - b[0]),
  ];
  const first = ["[2]", "5", [[5, "1"], [6, "0"]]];
  const second = ["[1]", "8", [[5, "0"], [6, "1"]]];
  for (const page of [both, selectedVector]) {
    assert.deepEqual(page.causes.map(row => [row.signal, row.tick]), [[prefix + "[1:3]", "8"]]);
    assert.deepEqual(page.causes[0].members.map(summarize), [second, first]);
  }
  assert.deepEqual(early.causes[0].members.map(summarize), [first]);
  assert.deepEqual(held.causes.map(summarize), [first]);
  assert.deepEqual(selectedBit.causes.map(summarize), [second]);
  assert.deepEqual(bitReport.causes.map(summarize), [second, first]);
  assert.deepEqual(resolved.causes, []);
  assert.deepEqual(joined.timing.summary.x.causes, bitReport.causes);
  assert.equal(joined.timing.summary.x.gapCount, 0);
  assert.equal(joined.timing.summary.attribution, "recordedContention");
  assert.equal(unaffected.timing.summary.x, undefined);
  assert.equal(unaffected.xMermaid, undefined);
});
test("VCS Trace X separates same-tick contention events and their override evidence", {
  skip: !xOrderedContentionFixture,
}, () => {
  const signal = "x_contention_order_tb.q";
  const [, first, cleared, second, resolved, settled] = callTraceMcp(path.resolve(xOrderedContentionFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...[1, 2, 3, 4, undefined].map(changeOrder => ["wave_trace_x_causes", {
      signal, tick: "3", changeOrder, executionLog: "sealed.jsonl",
    }]),
  ]);
  for (const [page, order, values] of [[first, 1, ["1", "0"]], [second, 3, ["0", "1"]]]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(cause => [cause.signal, cause.tick, cause.changeOrder, cause.reason]),
      [[signal, "3", order, "busContention"]]);
    assert.deepEqual(page.causes[0].continuousDrivers.map(driver => driver.value), values);
  }
  assert.equal(first.causes[0].recordedOverride, undefined);
  assert.equal(first.causes[0].sameValueForce, undefined);
  assert.deepEqual(second.causes[0].recordedOverride, { kind: "release", tick: "3", ordinal: 12 });
  assert.deepEqual(second.causes[0].sameValueForce,
    { tick: "3", ordinal: 9, file: "x_contention_order_tb.sv", line: 13 });
  for (const page of [cleared, resolved, settled]) assert.deepEqual(page.causes, []);
});
test("signal report preserves ordered X drivers, override sites and known changes after export", {
  skip: !xOrderedContentionFixture,
}, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-x-report-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const request = {
    signal: "x_contention_order_tb.q", tick: "3", executionLog: "sealed.jsonl", detail: "full",
  };
  const [, first, cleared, third, settled] = callTraceMcp(path.resolve(xOrderedContentionFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...[1, 2, 3, undefined].map(changeOrder => ["wave_trace_signal", {
      ...request, changeOrder, reportDirectory: changeOrder === 3 ? directory : undefined,
    }]),
  ]);
  for (const [result, order, values] of [[first, 1, ["1", "0"]], [third, 3, ["0", "1"]]]) {
    const { summary, graphSnapshot } = result.timing;
    assert.equal(summary.cursorValue, "1");
    assert.equal(summary.change.value, "x");
    assert.equal(summary.change.order, order);
    assert.equal(summary.attribution, "recordedContention");
    assert.deepEqual(summary.x.causes[0].continuousDrivers.map(site => site.value), values);
    assert.equal(graphSnapshot.sections.xCauses, 1);
    assert.equal(graphSnapshot.sections.xGaps, 0);
    assert.match(result.xMermaid, /strong/);
    assert.match(result.report, /X from bus contention/);
  }
  assert.doesNotMatch(first.report, /Same-value force/);
  assert.match(third.report, /Same-value force #9 @3.*#L13/);
  assert.match(third.report, /Recorded release #12 @3/);
  for (const result of [cleared, settled]) {
    assert.equal(result.timing.summary.x, undefined);
    assert.equal(result.timing.graphSnapshot.sections.xCauses, undefined);
    assert.equal(result.xMermaid, undefined);
  }
  const saved = JSON.parse(fs.readFileSync(third.reportFiles.summary, "utf8"));
  const read = name => fs.readFileSync(path.join(third.reportFiles.directory, name), "utf8");
  assert.deepEqual(JSON.parse(read(saved.timing.data)).sections.xCauses, third.timing.summary.x.causes);
  assert.equal(read(saved.diagrams.x[0]).trim(), third.xMermaid.trim());
});
test("VCS Trace X uses effective delayed driver values at the X transition", {
  skip: !xDelayedContentionFixture,
}, () => {
  const signal = "x_delay_tb.q";
  const [, cancelled, waiting, onset, held, recovered] = callTraceMcp(path.resolve(xDelayedContentionFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...["6", "9", "10", "12", "13"].map(tick => ["wave_trace_x_causes", {
      signal, tick, executionLog: "sealed.jsonl",
    }]),
  ]);
  for (const page of [onset, held]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(cause => [cause.signal, cause.tick, cause.reason]),
      [[signal, "10", "busContention"]]);
    assert.deepEqual(page.causes[0].continuousDrivers.map(({ file, line, value, strength }) =>
      [path.basename(file), line, value, strength]).sort(), [
      ["x_delay_tb.sv", 5, "1", 64], ["x_delay_tb.sv", 6, "0", 64],
    ]);
  }
  for (const page of [cancelled, waiting, recovered]) assert.deepEqual(page.causes, []);
});
test("VCS Trace X recognizes equal-strength contention and respects the dominant driver", {
  skip: !xDriveStrengthFixture,
}, () => {
  const prefix = "x_strength_tb.";
  const [, first, held, unequal, recovered] = callTraceMcp(path.resolve(xDriveStrengthFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...[["equal_strength", "3"], ["equal_strength", "5"], ["unequal_strength", "3"], ["equal_strength", "6"]]
      .map(([signal, tick]) => ["wave_trace_x_causes", {
        signal: prefix + signal, tick, executionLog: "sealed.jsonl",
      }]),
  ]);
  for (const page of [first, held]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(cause => [cause.signal, cause.tick, cause.reason]),
      [[prefix + "equal_strength", "3", "busContention"]]);
  }
  for (const page of [unequal, recovered]) {
    assert.deepEqual(page.causes, []);
    assert.deepEqual(page.gaps, ["No X is observed at the selected point."]);
  }
});
test("VCS Trace X identifies a recorded force on a scalar with multiple drivers", {
  skip: !xMultiDriverForceFixture,
}, () => {
  const signal = "x_multi_force_tb.q";
  const [, atEntry, ordered, held, released, contention, sameValue, stillContended] = callTraceMcp(
    path.resolve(xMultiDriverForceFixture), [
      ["wave_open", { path: "run.waveproj" }],
      ...[["3"], ["3", 1], ["4"], ["5"], ["6"], ["7"], ["8"]].map(([tick, changeOrder]) =>
        ["wave_trace_x_causes", { signal, tick, changeOrder, executionLog: "sealed.jsonl" }]),
    ]);
  for (const page of [atEntry, ordered, held]) {
    assert.deepEqual(page.gaps, []);
    assert.equal(page.causes.length, 1);
    assert.equal(page.causes[0].signal, signal);
    assert.equal(page.causes[0].reason, "forcedX");
    assert.equal(page.causes[0].tick, "3");
    assert.deepEqual(page.causes[0].recordedOverride, { kind: "force", tick: "3", ordinal: 2 });
  }
  assert.deepEqual(released.causes, []);
  for (const page of [contention, sameValue, stillContended]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(cause => [cause.signal, cause.tick, cause.reason]),
      [[signal, "6", "busContention"]]);
  }
  assert.equal(contention.causes[0].recordedOverride, undefined);
  assert.deepEqual(sameValue.causes[0].recordedOverride, { kind: "force", tick: "7", ordinal: 10 });
  assert.deepEqual(stillContended.causes[0].recordedOverride, { kind: "release", tick: "8", ordinal: 12 });
  assert.deepEqual(sameValue.causes[0].sameValueForce,
    { tick: "7", ordinal: 9, file: "x_multi_force_tb.sv", line: 14 });
});
test("VCS Trace X correlates packed bit forces with the matching FSDB fragment", {
  skip: !xPackedForceFixture,
}, () => {
  const prefix = "x_nested_force_tb.";
  const queries = [
    ["q[2][5]", "3", 1], ["q[3][5]", "4", 1],
    ["q[2][5]", "5"], ["q[3][5]", "5"],
    ["q[2][5]", "6"], ["q[3][5]", "6"], ["q[3][5]", "7"],
  ];
  const [, ...pages] = callTraceMcp(path.resolve(xPackedForceFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...queries.map(([signal, tick, changeOrder]) =>
      ["wave_trace_x_causes", { signal: prefix + signal, tick, changeOrder,
        executionLog: "sealed.jsonl", presentation: "declaration" }]),
  ]);
  const cause = page => page.causes.map(row => [
    row.signal.slice(prefix.length), row.tick, row.reason,
    row.recordedOverride?.ordinal, row.sameValueForce?.line,
  ]);
  assert.deepEqual(pages.map(cause), [
    [["q[2][5]", "3", "forcedX", 2, undefined]],
    [["q[3][5]", "4", "forcedX", 5, undefined]],
    [["q[2][5]", "3", "forcedX", 2, undefined]],
    [["q[3][5]", "4", "forcedX", 5, 11]],
    [],
    [["q[3][5]", "4", "forcedX", 5, 11]],
    [],
  ]);
  for (const index of [0, 1, 2, 3, 5]) assert.deepEqual(pages[index].gaps, []);
});
test("VCS Trace X reports a packed FSDB fragment with navigable bit causes", {
  skip: !xPackedForceFixture,
}, () => {
  const prefix = "x_nested_force_tb.";
  const [, first, second, selected, held, released, bits] = callTraceMcp(path.resolve(xPackedForceFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...[[2, "5"], [3, "5"], [3, "4", 1], [3, "6"], [2, "6"], [3, "5", undefined, "bit"]]
      .map(([index, tick, changeOrder, presentation]) => ["wave_trace_x_causes", {
        signal: prefix + `q[${index}][7:4]`, tick, changeOrder, executionLog: "sealed.jsonl",
        presentation: presentation ?? "declaration",
      }]),
  ]);
  for (const [page, lane, origin, repeated] of [[first, 2, "3"], [second, 3, "4", 11],
      [selected, 3, "4"], [held, 3, "4", 11]]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(row => [row.signal, row.tick, row.reason, row.sameValueForce?.line]),
      [[prefix + `q[${lane}][7:4]`, origin, "forcedX", repeated]]);
    assert.deepEqual(page.causes[0].members?.map(member => [member.signal, member.tick, member.changeOrder]),
      [[prefix + `q[${lane}][5]`, origin, 1]]);
  }
  assert.deepEqual(released.causes, []);
  assert.deepEqual(bits.causes.map(row => [row.signal, row.tick, row.sameValueForce?.line]),
    [[prefix + "q[3][5]", "4", 11]]);
});
test("VCS Trace X combines overlapping packed bit causes under the selected declaration range", {
  skip: !xOverlappingPackedForceFixture,
}, () => {
  const prefix = "x_nested_force_tb.q[3]";
  const queries = [["[7:4]", "10"], ["[6:5]", "10"], ["[7:4]", "9", 1], ["[7:4]", "11"]];
  const [, ...pages] = callTraceMcp(path.resolve(xOverlappingPackedForceFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...queries.map(([range, tick, changeOrder]) => ["wave_trace_x_causes", {
      signal: prefix + range, tick, changeOrder, executionLog: "sealed.jsonl", presentation: "declaration",
    }]),
  ]);
  for (const page of pages) {
    assert.deepEqual(page.gaps, []);
    assert.equal(page.causes.length, 1);
    assert.equal(page.causes[0].reason, "forcedX");
  }
  assert.deepEqual(pages.map(page => {
    const [row] = page.causes;
    return [row.signal.slice(prefix.length), row.tick, row.value,
      row.members?.map(member => [member.signal.slice(prefix.length), member.tick, member.sameValueForce?.tick])];
  }), [
    ["[7:4]", "9", "0xx1", [["[6]", "9", "10"], ["[5]", "8", undefined]]],
    ["[6:5]", "9", "xx", [["[6]", "9", "10"], ["[5]", "8", undefined]]],
    ["[7:4]", "9", "0xx1", [["[6]", "9", undefined], ["[5]", "8", undefined]]],
    ["[7:4]", "11", "0x01", [["[6]", "9", "10"]]],
  ]);
});
for (const [selection, fixture] of [
  ["part-select", xPackedPartForceFixture],
  ["indexed part-select", xPackedIndexedForceFixture],
]) test(`VCS Trace X attributes a nested ${selection} force to both bits of the correct fragment`, {
  skip: !fixture,
}, () => {
  const prefix = "x_nested_part_force_tb.q";
  const queries = [[2, "5"], [3, "5"], [3, "6"], [2, "6"], [3, "7"]];
  const [, ...pages] = callTraceMcp(path.resolve(fixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...queries.map(([lane, tick]) => ["wave_trace_x_causes", {
      signal: prefix + `[${lane}][6:5]`, tick, executionLog: "sealed.jsonl", presentation: "declaration",
    }]),
  ]);
  for (const [page, lane, origin, repeated] of [[pages[0], 2, "3"],
      [pages[1], 3, "4", 11], [pages[2], 3, "4", 11]]) {
    assert.deepEqual(page.gaps, []);
    assert.deepEqual(page.causes.map(row => [row.signal, row.tick, row.value, row.reason, row.sameValueForce?.line]),
      [[prefix + `[${lane}][6:5]`, origin, "xx", "forcedX", repeated]]);
    assert.deepEqual(page.causes[0].members?.map(member => [member.signal, member.tick, member.sameValueForce?.line]),
      [5, 6].map(bit => [prefix + `[${lane}][${bit}]`, origin, repeated]));
  }
  for (const page of pages.slice(3)) assert.deepEqual(page.causes, []);
});
test("VCS Trace X keeps same-value force statements within the selected change", {
  skip: !xOrderedForceStatementFixture,
}, () => {
  const prefix = "x_ordered_force_statement_tb.";
  const [, ...pages] = callTraceMcp(path.resolve(xOrderedForceStatementFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...["q[1:4]", "q[4]"].flatMap(signal => [1, 2, 3, undefined].map(changeOrder =>
      ["wave_trace_x_causes", { signal: prefix + signal, tick: "5", changeOrder, executionLog: "sealed.jsonl" }])),
  ]);
  const result = page => page.causes.map(cause => [
    cause.signal.slice(prefix.length), cause.changeOrder, cause.recordedOverride?.ordinal,
    cause.sameValueForce?.ordinal, cause.sameValueForce?.line,
  ]);
  const expected = [
    [["q[4]", 1, 2, 3, 10]], [], [["q[4]", 3, 10, 11, 13]], [["q[4]", 3, 10, 11, 13]],
  ];
  assert.deepEqual(pages.slice(0, 4).map(result), expected);
  assert.deepEqual(pages.slice(4, 7).map(result), expected.slice(0, 3));
  assert.deepEqual(result(pages[7]), [["q[4]", undefined, 10, 11, 13]]);
});
test("VCS Trace X attributes a same-value force to the selected statement bit", {
  skip: !xForceStatementFixture,
}, () => {
  const prefix = "x_partial_force_tb.";
  const [, selectedBit, otherBit, vector, released] = callTraceMcp(path.resolve(xForceStatementFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...[["q[4]", "7"], ["q[1]", "6"], ["q[1:4]", "6"], ["q[4]", "8"]].map(([signal, tick]) =>
      ["wave_trace_x_causes", { signal: prefix + signal, tick, presentation: "declaration", executionLog: "sealed.jsonl" }]),
  ]);
  const repeated = { tick: "6", ordinal: 12, file: "x_partial_force_tb.sv", line: 13 };
  assert.deepEqual(selectedBit.causes[0].sameValueForce, repeated);
  assert.equal(selectedBit.causes[0].members[0].recordedOverride.ordinal, 11);
  assert.equal(otherBit.causes[0].sameValueForce, undefined);
  assert.equal(vector.causes[0].sameValueForce, undefined);
  assert.deepEqual(vector.causes[0].members.map(member => [member.signal, member.sameValueForce]), [
    [prefix + "q[4]", repeated], [prefix + "q[1]", undefined],
  ]);
  assert.deepEqual(released.causes, []);
});
test("VCS Trace X keeps the original force onset in projected history", {
  skip: !xProjectedForceFixture,
}, () => {
  const [, atEntry, heldBit, heldDeclaration, otherBit, released] = callTraceMcp(
    path.resolve(xProjectedForceFixture), [
      ["wave_open", { path: "run.waveproj" }],
      ...[["q[4]", "6", "bit"], ["q[4]", "7", "bit"], ["q[4]", "7", "declaration"],
        ["q[1]", "6", "declaration"], ["q[1]", "7", "bit"]].map(([signal, tick, presentation]) =>
        ["wave_trace_x_causes", {
          signal: "x_partial_force_tb." + signal, tick, presentation, executionLog: "parent-sealed.jsonl",
        }]),
    ]);
  for (const page of [atEntry, heldBit, heldDeclaration, otherBit]) assert.deepEqual(page.gaps, []);
  assert.deepEqual(atEntry.causes[0].recordedOverride, { kind: "force", tick: "6", ordinal: 7 });
  assert.equal(heldBit.causes[0].tick, "6");
  assert.equal(heldDeclaration.causes[0].tick, "7");
  assert.equal(heldDeclaration.causes[0].members[0].tick, "6");
  assert.equal(otherBit.causes[0].members[0].tick, "5");
  assert.deepEqual(released.causes, []);
});
test("VCS Trace X keeps overlapping partial force onsets under the declaration row", {
  skip: !xPartialForceFixture,
}, () => {
  const prefix = "x_partial_force_tb.";
  const sample = [["q[1:4]", "3"], ["q[2]", "3"], ["q[1:4]", "5"],
    ["q[1:4]", "6"], ["q[1:4]", "7"], ["q[1:4]", "8"]];
  const [, ...pages] = callTraceMcp(path.resolve(xPartialForceFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...sample.map(([signal, tick]) => ["wave_trace_x_causes", {
      signal: prefix + signal, tick, presentation: "declaration", executionLog: "sealed.jsonl",
    }]),
  ]);
  assert.deepEqual(pages.map(page => page.causes.map(cause => [
    cause.signal.slice(prefix.length), cause.tick, cause.reason,
    cause.members?.map(member => [member.signal.slice(prefix.length), member.tick, member.recordedOverride.ordinal]),
  ])), [
    [["q[1:4]", "3", "forcedX", [["q[2]", "3", 1], ["q[3]", "3", 1]]]],
    [["q[2]", "3", "forcedX", undefined]],
    [["q[1:4]", "5", "forcedX", [["q[1]", "5", 5]]]],
    [["q[1:4]", "6", "forcedX", [["q[4]", "6", 7], ["q[1]", "5", 5]]]],
    [["q[1:4]", "7", "forcedX", [["q[4]", "6", 7]]]],
    [],
  ]);
  assert.equal(pages[3].causes[0].recordedOverride, undefined);
});
test("VCS Trace X distinguishes whole-vector force and projected bit changes", {
  skip: !xVectorForceFixture,
}, () => {
  const sample = [["q[1:3]", 1], ["q[1:3]", 3], ["q[1:3]", 5],
    ["q[1]", 3], ["q[2]", 1], ["q[3]", 1], ["q[1]", undefined]];
  const prefix = "x_vector_force_tb.";
  const [, ...pages] = callTraceMcp(path.resolve(xVectorForceFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...sample.map(([signal, changeOrder]) => ["wave_trace_x_causes", {
      signal: prefix + signal, tick: "5", changeOrder, executionLog: "sealed.jsonl",
    }]),
  ]);
  assert.deepEqual(pages.map(page => page.causes.map(cause => [
    cause.signal.slice(prefix.length), cause.changeOrder, cause.recordedOverride?.ordinal,
  ])), [
    [["q[1]", 1, 1], ["q[3]", 1, 1]], [["data[1]", 1, undefined]], [["q[2]", 5, 9]],
    [["data[1]", 1, undefined]], [["q[2]", 1, 9]], [["q[3]", 1, 1]], [],
  ]);
  for (const page of pages.slice(0, -1)) assert.deepEqual(page.gaps, []);
});
test("VCS Trace X matches same-tick force callbacks to the selected FSDB changes", {
  skip: !xOrderedForceFixture,
}, () => {
  const q = "x_ordered_force_tb.q";
  const [, ...pages] = callTraceMcp(path.resolve(xOrderedForceFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...[undefined, 1, 2, 3, 4, 5, 6, 7].map(changeOrder => [
      "wave_trace_x_causes", { signal: q, tick: "5", changeOrder, executionLog: "final-sealed.jsonl" },
    ]),
  ]);
  assert.deepEqual(pages.map(page => page.causes.map(cause => [
    cause.signal, cause.changeOrder, cause.reason, cause.recordedOverride?.ordinal,
  ])), [
    [[q, 7, "forcedX", 13]],
    [[q, 1, "forcedX", 1]],
    [],
    [[q, 3, "forcedX", 5]],
    [],
    [["x_ordered_force_tb.data", 1, "initialBlock", undefined]],
    [],
    [[q, 7, "forcedX", 13]],
  ]);
  assert.equal(pages[5].causes[0].possibleAssignment.line, 13);
  assert.match(pages[5].causes[0].possibleAssignment.uri, /x_ordered_force_tb\.sv$/);
  for (const index of [0, 1, 3, 5, 7]) assert.deepEqual(pages[index].gaps, []);
});
test("VCS Trace X shows the recorded same-value assignment after release", {
  skip: !xSameValueExecutionFixture,
}, () => {
  const [, atRelease, afterWrite] = callTraceMcp(path.resolve(xSameValueExecutionFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...["8", "9"].map(tick => ["wave_trace_x_causes", {
      signal: "x_cause_evidence_tb.forced", tick, executionLog: "sealed.jsonl",
    }]),
  ]);
  assert.equal(atRelease.causes[0].sameValueAssignment, undefined);
  const [cause] = afterWrite.causes;
  assert.equal(cause.tick, "7");
  assert.equal(cause.recordedOverride.kind, "release");
  assert.equal(cause.recordedOverride.tick, "8");
  assert.equal(cause.sameValueAssignment.tick, "9");
  assert.equal(cause.sameValueAssignment.file, "x_cause_evidence_tb.sv");
  assert.equal(cause.sameValueAssignment.line, 38);
  assert.ok(cause.sameValueAssignment.ordinal > cause.recordedOverride.ordinal);
});
test("VCS execution evidence keeps a held X onset and the later release", {
  skip: !xForceExecutionFixture,
}, () => {
  const forced = "x_cause_evidence_tb.forced";
  const request = (signal, tick, executionLog = "sealed.jsonl") => [
    "wave_trace_x_causes", { signal, tick, executionLog },
  ];
  const [, active, released, held, net, skipped] = callTraceMcp(path.resolve(xForceExecutionFixture), [
    ["wave_open", { path: "run.waveproj" }],
    request(forced, "7"),
    request(forced, "8"),
    request(forced, "9"),
    request("x_cause_evidence_tb.forced_net", "9"),
    request("x_cause_evidence_tb.skipped_force", "7"),
  ]);
  assert.deepEqual([active, released, held].map(page => page.causes.map(cause =>
    [cause.signal, cause.tick, cause.reason, cause.recordedOverride?.kind, cause.recordedOverride?.tick])), [
    [[forced, "7", "forcedX", "force", "7"]],
    [[forced, "7", "forcedX", "release", "8"]],
    [[forced, "7", "forcedX", "release", "8"]],
  ]);
  assert.deepEqual(held.gaps, []);
  assert.deepEqual(net.causes, []);
  assert.deepEqual(skipped.causes, []);
});
test("VCS Trace X classifies initial memory, constant writes and unambiguous force", {
  skip: !xCauseEvidenceFixture,
}, () => {
  const samples = [
    ["startup_mem", "1"], ["known_mem", "1"], ["known_mem", "3"], ["constant_x", "4"],
    ["comb_x", "5"], ["comb_two", "1"], ["forced", "7"], ["forced_net", "7"],
    ["forced_net", "9"], ["skipped_force", "7"],
  ];
  const prefix = "x_cause_evidence_tb.";
  const [, ...pages] = callTraceMcp(path.resolve(xCauseEvidenceFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...samples.map(([signal, tick]) => ["wave_trace_x_causes", {
      signal: prefix + signal, tick, presentation: "declaration",
    }]),
  ]);
  assert.deepEqual(pages.map(page => page.causes.map(cause =>
    [cause.signal.slice(prefix.length), cause.tick, cause.reason])), [
    [["mem[0]", "0", "uninitializedMemory"]],
    [["mem[1]", "0", "uninitializedMemory"]],
    [],
    [["constant_x", "0", "constantX"]],
    [["comb_x", "5", "constantX"]],
    [["comb_two", "0", "constantX"]],
    [["forced", "7", undefined]],
    [["forced_net", "7", "forcedX"]],
    [],
    [],
  ]);
  assert.match(pages[6].gaps[0], /force activation/);
});
test("VCS X cause classifications distinguish startup, initial writes and bus contention", {
  skip: !xCauseClassFixture,
}, () => {
  const samples = [
    ["startup_plain", "1"], ["startup_integer[31:0]", "1"], ["startup_storage", "1"],
    ["direct_init", "3"], ["clocked_x", "5"], ["bus", "1"], ["startup_init", "1"], ["floating", "1"],
  ];
  const prefix = "x_cause_class_tb.";
  const [, ...pages] = callTraceMcp(path.resolve(xCauseClassFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...samples.map(([signal, tick]) => ["wave_trace_x_causes", {
      signal: prefix + signal, tick, presentation: "declaration",
    }]),
  ]);
  assert.deepEqual(pages.map(page => page.causes.map(cause =>
    [cause.signal.slice(prefix.length), cause.tick, cause.reason])), [
    [["startup_plain", "0", "noDriver"]],
    [["startup_integer[31:0]", "0", "uninitializedInteger"]],
    [["startup_storage", "0", "uninitializedStorage"]],
    [["direct_init", "3", "initialBlock"]],
    [["clock_data", "4", "initialBlock"]],
    [["bus", "0", "busContention"]],
    [["startup_init", "0", "noDriver"]],
    [],
  ]);
  assert.equal(pages[4].causes[0].evidence, "temporalCandidate");
  assert.deepEqual(pages[4].gaps, [prefix + "clocked_x"]);
});
test("VCS nested arithmetic X causes use the effective width and signedness", {
  skip: !xArithmeticWidthFixture,
}, () => {
  const samples = [
    ["wide", "1"], ["wide[0]", "1"], ["signed_right", "1"], ["unsigned_right", "1"],
    ["wide", "2"], ["unsigned_right", "2"], ["selected[0]", "1"], ["selected[0]", "2"],
    ["nested_zero", "3"], ["nested_zero", "4"],
  ];
  const [, ...pages] = callTraceMcp(path.resolve(xArithmeticWidthFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...samples.map(([signal, tick]) => ["wave_trace_x_causes", {
      signal: "x_arithmetic_width_tb." + signal, tick, presentation: "declaration",
    }]),
  ]);
  const prefix = "x_arithmetic_width_tb.";
  const bits = page => page.causes
    .flatMap(cause => (cause.members ?? []).map(member => [member.signal.slice(prefix.length), member.tick]));
  assert.deepEqual(pages.map(bits), [
    [["a[1]", "1"]], [["a[1]", "1"]], [["a[1]", "1"]], [],
    [["shift[0]", "2"]], [["shift[0]", "2"]], [["a[1]", "1"]], [["shift[0]", "2"]],
    [], [["other[0]", "4"]],
  ]);
  for (const page of [pages[4], pages[5], pages[7]]) {
    assert.deepEqual(page.gaps, []);
    assert.ok(page.causes.some(cause =>
      cause.signal === prefix + "a[1:0]" && cause.evidence === "declarationRange"));
  }
  assert.deepEqual(pages[8].causes, []);
  for (const page of pages.slice(8)) assert.match(page.gaps[0], /division by zero/);
});
test("VCS arithmetic X causes retain contributing bits and identify zero divisors", {
  skip: !xArithmeticFixture,
}, () => {
  const samples = [["mul", "2"], ["rem", "3"], ["div[1]", "4"], ["div", "5"], ["rem", "5"], ["mul", "1"]];
  const [, multiply, modulo, divide, zeroDiv, zeroRem, known] = callTraceMcp(path.resolve(xArithmeticFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...samples.map(([signal, tick]) => ["wave_trace_x_causes", {
      signal: "x_arithmetic_tb." + signal, tick, presentation: "declaration",
    }]),
  ]);
  const bits = page => page.causes.flatMap(cause => (cause.members ?? []).map(member => member.signal));
  assert.deepEqual(bits(multiply), ["x_arithmetic_tb.a[2]"]);
  assert.deepEqual(bits(modulo), ["x_arithmetic_tb.b[0]", "x_arithmetic_tb.a[2]"]);
  assert.deepEqual(bits(divide), ["x_arithmetic_tb.b[0]"]);
  assert.equal(divide.causes[0].evidence, "declarationRange");
  assert.deepEqual(bits(zeroDiv), []);
  assert.deepEqual(bits(zeroRem), []);
  assert.match(zeroDiv.gaps[0], /division by zero/);
  assert.match(zeroRem.gaps[0], /remainder by zero/);
  assert.deepEqual(known.causes, []);
});
test("VCS ordered X causes reconstruct the index value at each selected same-tick transition", {
  skip: !xOrderFixture,
}, () => {
  const [, ...pages] = callTraceMcp(path.resolve(xOrderFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...[1, 3, 5, 6].map(changeOrder => ["wave_trace_x_causes", {
      signal: "x_order_tb.q", tick: "5000", changeOrder,
    }]),
    ["wave_trace_context", { signal: "x_order_tb.idx", tick: "5000", changeOrder: 5, output: "trace" }],
    ["wave_trace_context", { signal: "x_order_tb.idx[1]", tick: "5000", changeOrder: 3, output: "trace" }],
  ]);
  // The first two bus events toggle only bit 0. A cause must be selectable
  // with the ordinal of its own waveform selection.
  const bit = pages.pop().context.selectedTransition;
  const bus = pages.pop().context.selectedTransition;
  assert.deepEqual([bit.value, bit.orderAtTick, bus.value, bus.orderAtTick], ["x", 3, "x0", 5]);
  assert.deepEqual(pages.map(page => page.causes.map(({ signal, tick, changeOrder }) => [signal, tick, changeOrder])), [
    [["x_order_tb.data_i[1]", "1000", 1]],
    [["x_order_tb.data_i[2]", "2000", 1]],
    [["x_order_tb.idx[1]", "5000", 3]],
    [],
  ]);
  assert.deepEqual(pages.slice(0, 3).map(page => page.gaps), [[], [], []]);
});
test("VCS unknown index conditions attribute differing arms without blaming a shared X on the selector", {
  skip: !xIndexMergeFixture,
}, () => {
  const request = { signal: "x_index_merge_tb.q", presentation: "declaration" };
  const [, differing, shared, oneUnknown, known, highZ] = callTraceMcp(path.resolve(xIndexMergeFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...["3", "4", "5", "6"].map(tick => ["wave_trace_x_causes", { ...request, tick }]),
    ["wave_trace_x_causes", { ...request, tick: "8", presentation: "bit" }],
  ]);
  const causal = page => page.causes
    .filter(cause => cause.evidence === "settledExpression")
    .flatMap(cause => cause.members ?? [cause])
    .map(({ signal, tick, value }) => [signal.replace("x_index_merge_tb.", ""), tick, value]);
  assert.deepEqual(causal(differing), [["choose", "3", "x"]]);
  assert.deepEqual(causal(shared), [["a[2]", "4", "x"], ["b[2]", "4", "x"]]);
  assert.deepEqual(causal(oneUnknown), [["a[2]", "4", "x"], ["choose", "3", "x"]]);
  assert.deepEqual(causal(known), [["data_i[0]", "1", "x"]]);
  assert.deepEqual(causal(highZ), [["choose", "8", "z"], ["b[0]", "7", "x"]]);
});
test("VCS composite X indices retain declaration context and identify active unknown bits", {
  skip: !xIndexExpressionFixture,
}, () => {
  const requests = [["masked", "4"], ["masked", "6"], ["sum", "6"], ["mux", "7"], ["part", "6"]];
  const [, known, masked, sum, mux, part] = callTraceMcp(path.resolve(xIndexExpressionFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...requests.map(([signal, tick]) => ["wave_trace_x_causes", {
      signal: "x_index_expr_tb." + signal, tick, presentation: "declaration",
    }]),
  ]);
  const sourceBits = page => {
    assert.deepEqual(page.gaps, []);
    return page.causes.flatMap(cause => (cause.members ?? []).map(member =>
      [member.signal.replace("x_index_expr_tb.", ""), member.tick]));
  };
  assert.deepEqual(sourceBits(known), [["data_i[0]", "2"]]);
  assert.equal(known.causes.filter(cause => cause.evidence === "declarationRange").length, 2);
  assert.deepEqual(sourceBits(masked), [["b[1]", "6"], ["a[2]", "5"]]);
  assert.deepEqual(sourceBits(sum), [["b[0]", "4"], ["a[2]", "5"]]);
  assert.deepEqual(sourceBits(mux), [["b[1]", "6"], ["b[0]", "4"]]);
  assert.deepEqual(sourceBits(part), sourceBits(masked));
});
test("VCS dynamic X selections preserve data bits and distinguish invalid indices", {
  skip: !xDynamicFixture,
}, () => {
  const requests = [["q", "5"], ["q", "7"], ["qa", "7"], ["down", "7"], ["q", "8"], ["up", "10"]];
  const [, first, second, ascending, down, unknown, outside] = callTraceMcp(path.resolve(xDynamicFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...requests.map(([signal, tick]) => ["wave_trace_x_causes", {
      signal: "x_dynamic_tb." + signal, tick, presentation: "declaration",
    }]),
  ]);
  const selected = page => page.causes.flatMap(cause =>
    cause.members?.map(member => [member.signal, member.tick, member.outputBits]) ?? []);
  assert.deepEqual(selected(first), [["x_dynamic_tb.data_i[1]", "2", undefined]]);
  assert.deepEqual(selected(second), [["x_dynamic_tb.data_i[4]", "3", undefined]]);
  assert.deepEqual(selected(ascending), [["x_dynamic_tb.asc[4]", "4", undefined]]);
  assert.deepEqual(selected(down), [["x_dynamic_tb.data_i[4]", "3", [2]]]);
  assert.deepEqual(selected(unknown), [["x_dynamic_tb.idx[2]", "8", undefined]]);
  assert.equal(unknown.causes[1].evidence, "declarationRange");
  assert.deepEqual(outside.causes.map(cause => [cause.signal, cause.tick, cause.evidence]),
    [["x_dynamic_tb.data_i[7:0]", "7", "declarationRange"]]);
  assert.match(outside.gaps[0], /index outside the declared range/);
});
const xMaskReportFixture = process.env.WAVE_TEST_VCS_X_MASK_REPORT;
test("VCS X declaration report retains masked ranges without fabricating bit causes", {
  skip: !xMaskReportFixture,
}, () => {
  const request = { signal: "x_mask_report_tb.mixed[3:2]", tick: "8" };
  const [, report, bit, later, inactive] = callTraceMcp(path.resolve(xMaskReportFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_x_causes", { ...request, presentation: "declaration" }],
    ["wave_trace_x_causes", request],
    ["wave_trace_x_causes", { ...request, tick: "9", presentation: "declaration" }],
    ["wave_trace_x_causes", { ...request, signal: "x_mask_report_tb.condition[3:2]", presentation: "declaration" }],
  ]);
  assert.deepEqual(report.causes.map(cause => [cause.signal, cause.tick, cause.evidence]), [
    ["x_mask_report_tb.b[3:2]", "4", "declarationRange"],
    ["x_mask_report_tb.a[3:2]", "2", "settledExpression"],
  ]);
  assert.equal(report.causes[0].members, undefined);
  assert.deepEqual(bit.causes.map(cause => cause.signal), ["x_mask_report_tb.a[2]", "x_mask_report_tb.a[3]"]);
  assert.deepEqual(later.causes.map(cause => cause.signal), ["x_mask_report_tb.a[3:2]"]);
  assert.deepEqual(inactive.causes.map(cause => cause.signal), report.causes.map(cause => cause.signal));
});
test("VCS X cause reports keep distinct source ranges for concatenations and whole operands for shifts", {
  skip: !xRangeFixture,
}, () => {
  const requests = ["passthru[3:2]", "swapped", "hi_lo", "high", "shift_left[1]"];
  const [, direct, swapped, parts, slice, shift] = callTraceMcp(path.resolve(xRangeFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...requests.map(signal => ["wave_trace_x_causes", {
      signal: "x_range_tb." + signal, tick: "6", presentation: "declaration",
    }]),
  ]);
  const names = result => result.causes.map(cause => cause.signal);
  assert.deepEqual(names(direct), ["x_range_tb.a[3:2]"]);
  assert.deepEqual(names(swapped), ["x_range_tb.a[0]", "x_range_tb.a[3:2]"]);
  assert.deepEqual(names(parts), ["x_range_tb.a[3:0]"]);
  assert.deepEqual(names(slice), ["x_range_tb.a[3:2]"]);
  assert.deepEqual(names(shift), ["x_range_tb.a[3:0]"]);
  assert.deepEqual(shift.causes[0].members.map(member => [member.signal, member.tick]), [["x_range_tb.a[0]", "4"]]);
});
test("VCS X cause tracing preserves packed bit identity through masks, concatenation and shifts", {
  skip: !xVectorFixture,
}, () => {
  const [, vector, bit, swapped, shift, slice, declaration, point] = callTraceMcp(path.resolve(xVectorFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ...["q", "q[3]", "swapped", "left_shift"].map(signal =>
      ["wave_trace_x_causes", { signal: "x_vector_tb." + signal, tick: "10" }]),
    ["wave_trace_x_causes", { signal: "x_vector_tb.q[3:2]", tick: "10" }],
    ["wave_trace_x_causes", { signal: "x_vector_tb.q", tick: "10", presentation: "declaration" }],
    ["wave_trace_x_causes", { signal: "x_vector_tb.q[3]", tick: "9", presentation: "declaration" }],
  ]);
  const causes = page => {
    assert.deepEqual(page.gaps, []);
    return page.causes.map(({ signal, tick, outputBits }) =>
      [signal.replace("x_vector_tb.", ""), tick, outputBits]);
  };
  assert.deepEqual(causes(vector), [["b[0]", "10", [0]], ["a[2]", "9", [2]],
    ["b[1]", "3", [1]], ["a[3]", "2", [3]]]);
  assert.deepEqual(causes(bit), [["a[3]", "2", [3]]]);
  assert.deepEqual(causes(swapped), [["asc[3]", "7", [3]], ["asc[0]", "6", [2]]]);
  assert.deepEqual(causes(shift), [["a[2]", "9", [3]], ["a[0]", "4", [1]]]);
  assert.deepEqual(causes(slice), [["a[2]", "9", [2]], ["a[3]", "2", [3]]]);
  assert.deepEqual(causes(declaration), [["b[3:0]", "10", [1, 0]], ["a[3:0]", "9", [3, 2]]]);
  assert.deepEqual(declaration.causes[1].members.map(cause => cause.tick), ["9", "2"]);
  assert.deepEqual(causes(point), [["a[3]", "9", [3]]]);
  assert.equal(point.causes[0].members[0].tick, "2");
});
test("VCS recurring X trace finds new X bits in partially unknown vectors", {
  skip: !xVectorFixture,
}, () => {
  const prefix = "x_vector_tb.";
  const signals = ["q", "swapped", "asc"].map(name => prefix + name);
  const args = { signals, from: "1", tick: "10", maxOnsetsPerSignal: 8 };
  const bitArgs = { ...args, onsetMode: "bits", maxOnsetsPerSignal: 1 };
  const [, legacy, full, limited, resumed] = callTraceMcp(path.resolve(xVectorFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_x_summary", args],
    ["wave_trace_x_summary", { ...bitArgs, maxOnsetsPerSignal: 8 }],
    ["wave_trace_x_summary", bitArgs],
    ["wave_trace_x_summary", { ...bitArgs, resumeFrom: [{ signal: signals[0], tick: "9", changeOrder: 1 }] }],
  ]);
  assert.deepEqual(legacy.symptoms.map(item => item.onsets.map(onset => onset.observed.tick)), [["8"], ["6"], ["6"]]);
  const entries = result => result.symptoms.map(item => item.onsets.map(({ observed, bitTraces, error }) => {
    assert.equal(error, undefined);
    assert.ok(bitTraces.every(bit => bit.changeOrder === 1 && !bit.error));
    return [observed.tick, bitTraces.map(bit => bit.signal.slice(prefix.length))];
  }));
  assert.deepEqual(entries(full), [
    [["8", ["q[3]", "q[1]"]], ["9", ["q[2]"]], ["10", ["q[0]"]]],
    [["6", ["swapped[2]"]], ["7", ["swapped[3]"]]],
    [["6", ["asc[0]"]], ["7", ["asc[3]"]]],
  ]);
  const sources = full.symptoms.slice(0, 2).flatMap(item => item.onsets.flatMap(onset =>
    onset.bitTraces.flatMap(bit => {
      assert.deepEqual(bit.sources.gaps, []);
      return bit.sources.causes.map(cause => [cause.signal.slice(prefix.length), cause.tick]);
    })));
  assert.deepEqual(sources, [["a[3]", "2"], ["b[1]", "3"], ["a[2]", "9"], ["b[0]", "10"],
    ["asc[0]", "6"], ["asc[3]", "7"]]);
  assert.ok(full.causeGroups.some(group => group.signal === "a[2]" && group.occurrences[0].tick === "9"));
  assert.deepEqual(limited.nextOnsets, [
    { signal: signals[0], tick: "9", changeOrder: 1 },
    { signal: signals[1], tick: "7", changeOrder: 1 },
    { signal: signals[2], tick: "7", changeOrder: 1 },
  ]);
  assert.deepEqual(entries(resumed), [[["9", ["q[2]"]]]]);
  assert.deepEqual(resumed.nextOnsets, [{ signal: signals[0], tick: "10", changeOrder: 1 }]);
});
const xPackedOnsetFixture = process.env.WAVE_TEST_VCS_X_PACKED_ONSETS;
test("VCS recurring X trace pages a fragmented packed declaration by recorded change order", {
  skip: !xPackedOnsetFixture,
}, () => {
  const signal = "x_nested_onset_tb.q";
  const args = { signals: [signal], from: "1", tick: "7", onsetMode: "bits", maxOnsetsPerSignal: 8 };
  const position = { signal, tick: "4", changeOrder: 2 };
  const summary = ["wave_trace_x_summary", args];
  const [, full, first, resumed, , independent] = callTraceMcp(path.resolve(xPackedOnsetFixture, "delta"), [
    ["wave_open", { path: "run.waveproj", backend: "verdi" }],
    summary,
    ["wave_trace_x_summary", { ...args, maxOnsetsPerSignal: 1 }],
    ["wave_trace_x_summary", { ...args, resumeFrom: [position] }],
    ["wave_open", { path: "run.waveproj", backend: "independent" }],
    summary,
  ]);
  const entries = page => page.symptoms[0].onsets.map(({ observed, bitTraces }) => {
    assert.equal(observed.ordered, true);
    const [bit] = bitTraces;
    assert.equal(bit.error, undefined);
    assert.deepEqual(bit.sources.gaps, []);
    assert.equal(bit.sources.causes[0].changeOrder, bit.changeOrder);
    return [observed.tick, observed.changeOrder, bit.signal.slice(signal.length), bit.changeOrder];
  });
  assert.equal(full.symptoms[0].aggregate, "fragments");
  assert.deepEqual(entries(full), [
    ["4", 1, "@[2:3][7:4]{(3,5)}", 1], ["4", 2, "@[2:3][7:4]{(2,7)}", 1],
    ["4", 4, "@[2:3][7:4]{(3,5)}", 3], ["4", 5, "@[2:3][7:4]{(2,6)}", 1],
    ["6", 1, "@[2:3][7:4]{(2,4)}", 1],
  ]);
  assert.deepEqual(first.nextOnsets, [position]);
  assert.deepEqual(entries(resumed), entries(full).slice(1));
  assert.deepEqual(independent, full);
});

test("packed X summary retains local onsets in a VCD slot without cross-fragment sequence", {
  skip: !xPackedOnsetFixture,
}, () => {
  const signal = "x_nested_onset_tb.q";
  const args = { signals: [signal], from: "1", tick: "7", onsetMode: "bits", maxOnsetsPerSignal: 1 };
  const position = { signal, tick: "6", changeOrder: 1 };
  const [, first, resumed] = callTraceMcp(path.resolve(xPackedOnsetFixture, "vcd"), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_x_summary", args],
    ["wave_trace_x_summary", { ...args, resumeFrom: [position] }],
  ]);
  const [onset] = first.symptoms[0].onsets;
  assert.equal(onset.observed.ordered, false);
  assert.equal(onset.observed.changeOrder, undefined);
  assert.equal(onset.observed.value, "xx0000x0");
  assert.deepEqual(onset.bitTraces.map(bit => [bit.signal.slice(signal.length), bit.changeOrder]), [
    ["@[2:3][7:4]{(2,7)}", 1], ["@[2:3][7:4]{(2,6)}", 1],
    ["@[2:3][7:4]{(3,5)}", 1], ["@[2:3][7:4]{(3,5)}", 3],
  ]);
  assert.deepEqual(first.nextOnsets, [position]);
  assert.equal(resumed.symptoms[0].firstUnknown.tick, "6");
  assert.deepEqual(resumed.nextOnsets, []);
});
test("packed X summary reads mixed widths and reports undumped coordinates separately", {
  skip: !xPackedOnsetFixture,
}, t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-x-packed-mixed-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const design = path.resolve(xPackedOnsetFixture, "delta");
  const base = "x_nested_onset_tb.q";
  const physical = base + "[3][5]";
  const coordinate = base + "@[2:3][7:4]{(3,5)}";
  for (const [name, missing] of [["mixed", false], ["partial", true]]) {
    fs.writeFileSync(path.join(directory, name + ".vcd"), [
      "$timescale 1ns $end", "$scope module x_nested_onset_tb $end",
      "$var reg 4 a q [2][7:4] $end", "$var reg 1 b q [3][7] $end",
      "$var reg 1 c q [3][6] $end", "$var reg 1 d q [3][5] $end",
      ...(missing ? [] : ["$var reg 1 e q [3][4] $end"]),
      "$upscope $end", "$enddefinitions $end", "#0", "b0000 a", "0b", "0c", "0d",
      ...(missing ? [] : ["0e"]), "#4", "xd", "bx000 a", "0d", "xd", "bxx00 a",
      "#6", "bxx0x a", "#8", "",
    ].join("\n"));
    fs.writeFileSync(path.join(directory, name + ".waveproj"), JSON.stringify({
      format: "wave-workbench-project", version: 1, waveform: name + ".vcd",
      kdb: path.join(design, "simv.daidir"),
      traceProject: { filelist: path.join(design, "sources.f"), workingDirectory: design },
      view: { chosen: [], start: 0, end: 8, cursorA: 0, cursorB: null, markers: [], radix: "hex" },
    }));
    const [, summary, ...traces] = callTraceMcp(directory, [
      ["wave_open", { path: name + ".waveproj" }],
      ["wave_trace_x_summary", { signals: [base], onsetMode: "bits", maxOnsetsPerSignal: 2, from: "1", tick: "7" }],
      ...[coordinate, physical].map(signal => ["wave_trace_context", {
        signal, tick: "4", changeOrder: 3, output: "trace",
      }]),
    ]);
    const [symptom] = summary.symptoms;
    assert.equal(symptom.error, undefined);
    assert.deepEqual(symptom.packedCoverage, {
      totalBits: 8, coveredBits: missing ? 7 : 8, missingOffsets: missing ? [[0, 0]] : [],
    });
    const [first, second] = symptom.onsets;
    assert.equal(first.observed.value, missing ? "xx0000x?" : "xx0000x0");
    assert.deepEqual(first.bitTraces.filter(bit => bit.signal === coordinate).map(bit => bit.changeOrder), [1, 3]);
    assert.equal(second.bitTraces[0].signal, base + "@[2:3][7:4]{(2,4)}");
    for (const trace of traces) {
      assert.equal(trace.bitSelection.bit, 1);
      assert.equal(trace.context.selectedTransition.orderAtTick, 3);
      assert.equal(trace.context.waveformBindings[trace.root + ":1"], physical);
    }
  }
});
test("packed X summary distinguishes redundant bits from conflicting settled values and same-tick histories", {
  skip: !xPackedOnsetFixture,
}, t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-x-packed-overlap-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const design = path.resolve(xPackedOnsetFixture, "delta");
  const base = "x_nested_onset_tb.q";
  const bit = base + "[3][5]";
  const coordinate = base + "@[2:3][7:4]{(3,5)}";
  const cases = [
    ["equal", ["xs", "0s", "xs"], undefined, ["0", "x", "0", "x"]],
    ["ordered", ["xs"], "orderedChanges", ["0", "x"]],
    ["settled", ["1s"], "settledValue", ["0", "1"]],
  ];
  for (const [name, samples, conflictKind, alternativeValues] of cases) {
    fs.writeFileSync(path.join(directory, name + ".vcd"), [
      "$timescale 1ns $end", "$scope module x_nested_onset_tb $end",
      "$var reg 8 w q [7:0] $end", "$var reg 4 r q [3][7:4] $end",
      "$var reg 1 s q [3][5] $end", "$var reg 1 t q [2][4] $end",
      "$upscope $end", "$enddefinitions $end",
      "#0", "b00000000 w", "b0000 r", "0s", "1t",
      "#2", "b000000x0 w", "b00x0 r", "xs", "#3", "b00000000 w", "b0000 r", "0s", "#4", ...samples,
      "b000000x0 w", "b00x0 r", "b00000000 w", "b0000 r", "b000000x0 w", "b00x0 r",
      "#5", "#6", "b00000000 w", "b0000 r", "0s", "#7", "b000000x0 w", "b00x0 r", "xs",
      "#8", "b000x00x0 w", "#9", "",
    ].join("\n"));
    fs.writeFileSync(path.join(directory, name + ".waveproj"), JSON.stringify({
      format: "wave-workbench-project", version: 1, waveform: name + ".vcd",
      kdb: path.join(design, "simv.daidir"),
      traceProject: { filelist: path.join(design, "sources.f"), workingDirectory: design },
      view: { chosen: [], start: 0, end: 9, cursorA: 0, cursorB: null, markers: [], radix: "hex" },
    }));
    const args = { signals: [base], onsetMode: "bits", maxOnsetsPerSignal: 2, from: "1", tick: "8" };
    const navigation = base + "@[2:3][7:4]{(2,4)}";
    const [, first, resumed, middle, later, canonical, physical, canonicalCauses, physicalCauses, rowBit] =
      callTraceMcp(directory, [
      ["wave_open", { path: name + ".waveproj" }],
      ["wave_trace_x_summary", args],
      ["wave_trace_x_summary", { ...args, maxOnsetsPerSignal: 4, resumeFrom: [{ signal: base, tick: "4", changeOrder: 3 }] }],
      ["wave_trace_x_summary", { ...args, from: "5", tick: "5" }],
      ["wave_trace_x_summary", { ...args, from: "7", tick: "8" }],
      ["wave_trace_context", { signal: coordinate, tick: "4", changeOrder: 3, output: "trace" }],
      ["wave_trace_context", { signal: bit, tick: "4", output: "trace" }],
      ["wave_trace_x_causes", { signal: navigation, tick: "8" }],
      ["wave_trace_x_causes", { signal: base + "[2][4]", tick: "8" }],
      ["wave_trace_context", { signal: base + "[3][5:5]", tick: "4", changeOrder: 3, output: "trace" }],
    ]);
    assert.deepEqual(first.nextOnsets, [{ signal: base, tick: "4", changeOrder: 3 }]);
    const expected = conflictKind ? [{ tick: "4", offset: 1, primary: base + "[7:0]", alternative: bit,
      primaryValues: ["0", "x", "0", "x"], alternativeValues, kind: conflictKind }] : undefined;
    for (const result of [first, resumed, middle])
      assert.deepEqual(result.symptoms[0].packedConflicts?.filter(conflict => conflict.offset === 1) ?? [], expected ?? []);
    assert.ok(!later.symptoms[0].packedConflicts?.some(conflict => conflict.offset === 1));
    const earlierCause = first.symptoms[0].onsets[0].bitTraces[0].sources;
    const recoveredCause = resumed.symptoms[0].onsets[1].bitTraces[0].sources;
    for (const [report, tick] of [[earlierCause, "2"], [recoveredCause, "7"]])
      assert.equal(report.causes[0].tick, tick);
    if (conflictKind) {
      assert.deepEqual(first.symptoms[0].onsets[1].bitTraces[0].sources.causes, []);
      assert.deepEqual(resumed.symptoms[0].onsets[0].bitTraces[0].sources.causes, []);
      assert.equal(middle.complete, false);
    }
    assert.equal(canonical.context.selectedTransition.orderAtTick, 3);
    assert.equal(physical.context.observations.find(row => row.signal === physical.root).value, alternativeValues.at(-1));
    assert.deepEqual(canonicalCauses.gaps, []);
    assert.equal(canonicalCauses.causes[0].tick, "8");
    assert.equal(canonicalCauses.causes[0].changeOrder, 1);
    assert.equal(canonicalCauses.causes[0].waveformCoordinate, navigation);
    assert.equal(canonicalCauses.causes[0].waveformSelection, base + "[4:4]");
    assert.deepEqual(physicalCauses.gaps, ["No X is observed at the selected point."]);
    assert.equal(rowBit.context.selectedTransition.orderAtTick, 3);
    const row = rowBit.context.observations.find(observation => observation.signal === rowBit.root);
    assert.equal(row.recordedSignal.name, "q[3][7:4]");
    assert.equal(row.recordedSignal.bitOffset, 1);
    assert.equal(row.value, "x");
    assert.equal(resumed.symptoms[0].onsets[2].bitTraces[0].signal, base + "@[2:3][7:4]{(2,4)}");
  }
});
const xAggregateEventFixture = process.env.WAVE_TEST_VCS_X_AGGREGATE_EVENTS;
test("Trace X samples split packed inputs at the selected FSDB event", {
  skip: !xAggregateEventFixture,
}, () => {
  const directory = path.resolve(xAggregateEventFixture);
  const signal = "x_aggregate_event_tb.out";
  const requests = [1, 2, 3].map(changeOrder => ["wave_trace_x_causes", {
    signal, tick: "4", changeOrder,
  }]);
  for (const backend of ["verdi", "independent"]) {
    const [, first, cleared, third] = callTraceMcp(path.join(directory, "native"), [
      ["wave_open", { path: "run.waveproj", backend }], ...requests,
    ]);
    assert.deepEqual(cleared.causes, []);
    assert.deepEqual(cleared.gaps, ["No X is observed at the selected point."]);
    for (const [result, order, value] of [[first, 1, "00x0"], [third, 3, "00x1"]]) {
      assert.deepEqual(result.gaps, []);
      assert.deepEqual(result.causes.map(cause => [
        cause.signal, cause.changeOrder, cause.evidence, cause.waveformSelection, cause.declaration?.value,
      ]), [["x_aggregate_event_tb.data[3][5]", order, "settledExpression", "x_aggregate_event_tb.data[3][5:5]", value]]);
    }
  }
  const [, unsequenced] = callTraceMcp(path.join(directory, "vcd"), [
    ["wave_open", { path: "run.waveproj" }], requests[0],
  ]);
  assert.deepEqual(unsequenced.gaps, ["The selected X requires transition-level evidence."]);
  assert.ok(unsequenced.causes.every(cause => cause.evidence === "temporalCandidate"));
});
const xPartialPackedFixture = process.env.WAVE_TEST_VCS_X_PARTIAL_PACKED;
test("Trace X distinguishes a sampled packed source bit from an omitted source bit", {
  skip: !xPartialPackedFixture,
}, () => {
  const directory = path.resolve(xPartialPackedFixture);
  const base = "x_aggregate_event_tb.";
  const signal = base + "out";
  const requestedBit = base + "data@[2:3][7:4]{(3,5)}";
  const missing = requestedBit + ": packed waveform bits are not recorded";
  const requests = [
    ["wave_trace_x_causes", { signal, tick: "4", changeOrder: 1 }],
    ["wave_trace_x_causes", { signal, tick: "5" }],
    ["wave_trace_x_causes", { signal, tick: "4", sampling: "endOfTick" }],
  ];
  for (const [pathName, backend] of [
    ["run.waveproj", "verdi"], ["run.waveproj", "independent"], ["exported.waveproj", undefined],
  ]) {
    for (const variant of ["recorded", "missing"]) {
      const [, selected, held, endOfTick, continued] = callTraceMcp(path.join(directory, variant), [
        ["wave_open", { path: pathName, backend }], ...requests,
        ["wave_trace_context", {
          signal, tick: "4", historyStart: "0", maxDepth: 1, followAllContinuations: true,
        }],
      ]);
      const summary = continued.graphSnapshot.metadata.gapSummary;
      if (variant === "missing") {
        assert.equal(summary.byReason.waveformBitsUnavailable.unresolved, 1);
        assert.equal(summary.joined, 0);
      } else {
        assert.equal(summary.byReason.staticBudget.joined, 2);
        assert.equal(summary.unmatched + summary.pending + summary.unresolved, 0);
      }
      assert.equal(endOfTick.sampling, "endOfTick");
      if (!backend) {
        assert.deepEqual(selected.gaps, ["The selected X requires transition-level evidence."]);
        assert.ok(selected.causes.every(cause => cause.evidence === "temporalCandidate"));
      }
      for (const result of backend ? [selected, held, endOfTick] : [held, endOfTick]) {
        if (variant === "missing") {
          assert.deepEqual(result.gaps, [missing]);
          assert.deepEqual(result.causes, []);
          continue;
        }
        assert.deepEqual(result.gaps, []);
        assert.deepEqual(result.causes.map(cause => [
          cause.signal, cause.tick, cause.changeOrder, cause.evidence, cause.waveformCoordinate,
          cause.waveformSelection, cause.declaration?.value,
        ]), [[base + "data[3][5]", "4", 1, "settledExpression", requestedBit, base + "data[3][5:5]", "00x1"]]);
      }
    }
  }
});
const xOrderedPartialPackedFixture = process.env.WAVE_TEST_VCS_X_ORDERED_PARTIAL_PACKED;
test("ordered FSDB clips export cross-signal sequence at a large or clipped origin", {
  skip: !xOrderedPartialPackedFixture,
}, () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-ordered-clip-"));
  try {
    const base = "x_aggregate_event_tb.";
    const waveform = path.join(xOrderedPartialPackedFixture, "recorded", "trace.fsdb");
    const signals = [base + "out", base + "data[3]"];
    const args = { signals, start: "4", end: "6" };
    const clips = ["verdi", "independent"].map(backend => {
      const [, clip, file] = callTraceMcp(directory, [
        ["wave_open", { path: waveform, backend }],
        ["wave_clip", { ...args, eventMode: "ordered" }],
        ["wave_export", { ...args, format: "vcd", path: backend + ".vcd" }],
      ]);
      assert.equal(clip.eventOrder, "recordedSequence");
      assert.deepEqual(clip.traces[0].eventSequence, [null, 3, 5, 8, 3]);
      assert.deepEqual(fs.readFileSync(file.path, "utf8").split("#0\n")[1].split("#2\n")[0].trim().split("\n"), [
        "0s0", "b0000 s1", "b00x0 s1", "xs0", "b0000 s1", "0s0", "b0001 s1", "b00x1 s1", "xs0",
      ]);
      return clip;
    });
    assert.deepEqual(clips[0], clips[1]);
    const [clip] = clips;

    const { serializeClip } = require("../dist/wave-clip");
    const tick = 9007199254740992n;
    const shifted = {
      ...clip, start: String(tick), end: String(tick + 3n),
      traces: [{
        ...clip.traces[0],
        events: [[String(tick), "0"], [String(tick + 1n), "x"], [String(tick + 2n), "0"]],
      }],
    };
    assert.match(serializeClip(shifted, "vcd"), /#0\n0s0\n#1\nxs0\n#2\n0s0\n#3\n$/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test("Trace X identifies explicit and final same-tick X entries in a partial FSDB", {
  skip: !xOrderedPartialPackedFixture,
}, () => {
  const directory = path.resolve(xOrderedPartialPackedFixture);
  const base = "x_aggregate_event_tb.";
  const signal = base + "out";
  const requestedBit = base + "data@[2:3][7:4]{(3,5)}";
  const requests = [1, 2, 3, undefined].map(changeOrder => ["wave_trace_x_causes", { signal, tick: "4", changeOrder }]);
  requests.push(["wave_trace_x_causes", { signal, tick: "4", sampling: "endOfTick" }]);
  for (const backend of ["verdi", "independent"]) {
    for (const variant of ["recorded", "missing"]) {
      const [, first, cleared, third, final, endOfTick] = callTraceMcp(path.join(directory, variant), [
        ["wave_open", { path: "run.waveproj", backend }], ...requests,
      ]);
      assert.deepEqual(cleared.gaps, ["No X is observed at the selected point."]);
      assert.deepEqual(cleared.causes, []);
      for (const [result, order, value] of [
        [first, 1, "00x0"], [third, 3, "00x1"], [final, 3, "00x1"], [endOfTick, 3, "00x1"],
      ]) {
        if (variant === "missing") {
          assert.deepEqual(result.gaps, [requestedBit + ": packed waveform bits are not recorded"]);
          assert.deepEqual(result.causes, []);
          continue;
        }
        assert.deepEqual(result.gaps, []);
        assert.deepEqual(result.causes.map(cause => [
          cause.signal, cause.changeOrder, cause.evidence, cause.declaration?.value,
        ]), [[base + "data[3][5]", order, "settledExpression", value]]);
      }
    }
  }
});
test("Trace X excludes a source that changed after the scalar entered X", {
  skip: !xOrderedPartialPackedFixture,
}, () => {
  const directory = path.resolve(xOrderedPartialPackedFixture, "late-source");
  const signal = "x_late_source_tb.out";
  for (const backend of ["verdi", "independent"]) {
    const [, selected, final] = callTraceMcp(directory, [
      ["wave_open", { path: "run.waveproj", backend }],
      ["wave_trace_x_causes", { signal, tick: "4", changeOrder: 1 }],
      ["wave_trace_x_causes", { signal, tick: "4" }],
    ]);
    assert.deepEqual(final.gaps, []);
    assert.deepEqual(final.causes, selected.causes);
    assert.deepEqual(final.causes.map(cause => [cause.signal, cause.changeOrder, cause.evidence]),
      [["x_late_source_tb.left", 1, "settledExpression"]]);
  }
});
test("End-of-tick Trace X matches the Verdi time report for late inputs", {
  skip: !xOrderedPartialPackedFixture,
}, () => {
  const signal = "x_late_source_tb.out";
  for (const backend of ["verdi", "independent"]) {
    for (const variant of ["late-source", "late-source-return"]) {
      const directory = path.resolve(xOrderedPartialPackedFixture, variant);
      const [, transition, settled] = callTraceMcp(directory, [
        ["wave_open", { path: "run.waveproj", backend }],
        ["wave_trace_x_causes", { signal, tick: "4", sampling: "transition" }],
        ["wave_trace_x_causes", { signal, tick: "4", sampling: "endOfTick", presentation: "declaration" }],
      ]);
      assert.deepEqual(transition.gaps, []);
      assert.deepEqual(settled.gaps, []);
      assert.equal(settled.sampling, "endOfTick");
      assert.deepEqual(transition.causes.map(cause => cause.signal), ["x_late_source_tb.left"]);
      const expected = variant === "late-source"
        ? ["x_late_source_tb.left", "x_late_source_tb.right"] : ["x_late_source_tb.left"];
      assert.deepEqual(settled.causes.map(cause => cause.signal), expected);
      assert.ok(settled.causes.every(cause => cause.reason === "initialBlock"));
    }
  }
});
const xVectorEntryFixture = process.env.WAVE_TEST_VCS_X_VECTOR_ENTRIES;
test("Trace X samples a vector at each final bit's own entry", {
  skip: !xVectorEntryFixture,
}, () => {
  const signal = "x_lane_events_tb.out";
  for (const backend of ["verdi", "independent"]) {
    const [, entry, held, settled, declaration] = callTraceMcp(path.resolve(xVectorEntryFixture), [
      ["wave_open", { path: "run.waveproj", backend }],
      ["wave_trace_x_causes", { signal, tick: "4" }],
      ["wave_trace_x_causes", { signal, tick: "5" }],
      ["wave_trace_x_causes", { signal, tick: "4", sampling: "endOfTick" }],
      ["wave_trace_x_causes", { signal, tick: "4", sampling: "endOfTick", presentation: "declaration" }],
    ]);
    assert.deepEqual(entry.gaps, []);
    assert.deepEqual(held.gaps, []);
    assert.deepEqual(held.causes, entry.causes);
    assert.deepEqual(entry.causes.map(cause => [
      cause.signal, cause.tick, cause.changeOrder, cause.declaration?.value, cause.outputBits,
    ]), [
      ["x_lane_events_tb.left[3]", "4", 1, "x1x", [3]],
      ["x_lane_events_tb.right[2]", "4", 1, "xx1", [2]],
      ["x_lane_events_tb.left[1]", "3", 1, "11x", [1]],
    ]);
    assert.deepEqual(settled.gaps, []);
    assert.deepEqual(settled.causes.map(cause => cause.signal), [
      "x_lane_events_tb.left[2]", "x_lane_events_tb.left[3]",
      "x_lane_events_tb.right[2]", "x_lane_events_tb.right[3]", "x_lane_events_tb.left[1]",
    ]);
    assert.deepEqual(declaration.gaps, []);
    assert.deepEqual(declaration.causes.map(cause => [cause.signal, cause.tick, cause.reason]), [
      ["x_lane_events_tb.left[3:1]", "4", "initialBlock"],
      ["x_lane_events_tb.right[3:1]", "4", "initialBlock"],
    ]);
  }
});
const xPackedLaneHistoryFixture = process.env.WAVE_TEST_VCS_X_PACKED_LANE_HISTORY;
test("Trace X follows held bits across the physical records of a packed declaration", {
  skip: !xPackedLaneHistoryFixture,
}, () => {
  const base = "x_packed_lane_history_tb.";
  const signal = base + "out";
  for (const backend of ["verdi", "independent"]) {
    const [, entry, held] = callTraceMcp(path.resolve(xPackedLaneHistoryFixture), [
      ["wave_open", { path: "run.waveproj", backend }],
      ["wave_trace_x_causes", { signal, tick: "4" }],
      ["wave_trace_x_causes", { signal, tick: "5" }],
    ]);
    assert.deepEqual(entry.gaps, []);
    assert.deepEqual(held.gaps, []);
    assert.deepEqual(held.causes, entry.causes);
    assert.deepEqual(held.causes.map(cause => [
      cause.signal, cause.tick, cause.changeOrder, cause.declaration?.value, cause.outputBits,
    ]), [
      [base + "left[1][1]", "4", 1, "x1", [3]],
      [base + "right[1][0]", "4", 1, "xx", [2]],
      [base + "left[0][0]", "3", 1, "1x", [0]],
    ]);
  }
});
const xPartialOutputFixture = process.env.WAVE_TEST_VCS_X_PARTIAL_OUTPUT;
test("Trace X reports observed lanes and missing coordinates of a partial packed output", {
  skip: !xPartialOutputFixture,
}, () => {
  const base = "x_packed_lane_history_tb.";
  const signal = base + "out";
  for (const backend of ["verdi", "independent"]) {
    for (const part of ["upper", "lower"]) {
      const upper = part === "upper";
      const directory = path.resolve(xPartialOutputFixture, part);
      const [, entry, held, settled, selected, cleared] = callTraceMcp(directory, [
        ["wave_open", { path: "run.waveproj", backend }],
        ["wave_trace_x_causes", { signal, tick: "4" }],
        ["wave_trace_x_causes", { signal, tick: "5" }],
        ["wave_trace_x_causes", { signal, tick: "5", sampling: "endOfTick" }],
        ["wave_trace_x_causes", { signal, tick: upper ? "4" : "3", changeOrder: 1 }],
        ["wave_trace_x_causes", { signal, tick: "6", changeOrder: 1 }],
      ]);
      const missing = upper ? "0" : "1";
      const coverage = signal + "@[1:0][1:0]{(" + missing + ",1),(" + missing + ",0)}: packed waveform bits are not recorded";
      for (const response of [entry, held, settled, selected, cleared]) assert.deepEqual(response.gaps, [coverage]);
      assert.deepEqual(cleared.causes, []);
      assert.deepEqual(held.causes, entry.causes);
      assert.deepEqual(held.causes.map(cause => [cause.signal, cause.tick, cause.outputBits]), upper ? [
        [base + "left[1][1]", "4", [3]], [base + "right[1][0]", "4", [2]],
      ] : [[base + "left[0][0]", "3", [0]]]);
      assert.equal(settled.causes.length, upper ? 4 : 1);
      assert.deepEqual(selected.causes.map(cause => cause.signal), [base + (upper ? "left[1][1]" : "left[0][0]")]);
    }
  }
});
const xPartialOperandsFixture = process.env.WAVE_TEST_VCS_X_PARTIAL_OPERANDS;
test("Trace X resolves recorded operand lanes and reports missing required input bits", {
  skip: !xPartialOperandsFixture,
}, () => {
  const base = "x_packed_lane_history_tb.";
  const signal = base + "out";
  const coverage = (endpoint, coords) => base + endpoint + "@[1:0][1:0]{" + coords + "}: packed waveform bits are not recorded";
  const outputGap = coverage("out", "(0,1),(0,0)");
  for (const backend of ["verdi", "independent"]) {
    for (const mode of ["both", "missing"]) {
      const [, entry, held] = callTraceMcp(path.resolve(xPartialOperandsFixture, mode), [
        ["wave_open", { path: "run.waveproj", backend }],
        ["wave_trace_x_causes", { signal, tick: "4" }],
        ["wave_trace_x_causes", { signal, tick: "5" }],
      ]);
      assert.deepEqual(held.causes, entry.causes);
      assert.deepEqual(held.gaps, entry.gaps);
      if (mode === "missing") {
        assert.deepEqual(held.causes, []);
        assert.deepEqual(held.gaps, [coverage("right", "(1,1)"), coverage("right", "(1,0)"), outputGap]);
      } else {
        assert.deepEqual(held.gaps, [outputGap]);
        assert.deepEqual(held.causes.map(cause => [cause.signal, cause.tick, cause.outputBits]), [
          [base + "left[1][1]", "4", [3]], [base + "right[1][0]", "4", [2]],
        ]);
      }
    }
  }
});
const xPartialDynamicFixture = process.env.WAVE_TEST_VCS_X_PARTIAL_DYNAMIC;
test("Trace X distinguishes an unknown packed selector from a missing one", {
  skip: !xPartialDynamicFixture,
}, () => {
  const base = "x_packed_dynamic_partial_tb.";
  const requests = [["out", "4"], ["out", "7"], ["lanes", "7"], ["window", "4"], ["window", "7"], ["out", "10"], ["window", "10"]];
  for (const backend of ["verdi", "independent"]) {
    for (const variant of ["full", "recorded", "missing"]) {
      const [, ...pages] = callTraceMcp(path.join(xPartialDynamicFixture, variant), [
        ["wave_open", { path: "run.waveproj", backend }],
        ...requests.map(([signal, tick]) => ["wave_trace_x_causes", { signal: base + signal, tick }]),
      ]);
      if (variant === "missing") {
        for (const page of pages) {
          assert.deepEqual(page.gaps, [base + "sel@[1:0][1:0]{(1,0)}: packed waveform bits are not recorded"]);
          assert.deepEqual(page.causes, []);
        }
        continue;
      }
      const [selected, unknown, lanes, part, unknownPart, outside, outsidePart] = pages;
      const expected = [[selected, "data[1][0]", "4", undefined], [unknown, "sel[1][0]", "7", undefined],
        [lanes, "sel[1][0]", "7", [1, 0]], [part, "data[1][0]", "4", [0]], [unknownPart, "sel[1][0]", "7", [1, 0]]];
      for (const [page, source, tick, bits] of expected) {
        assert.deepEqual(page.gaps, []);
        assert.deepEqual(page.causes.map(cause => [cause.signal, cause.tick, cause.outputBits, cause.evidence]),
          [[base + source, tick, bits, "settledExpression"]]);
      }
      for (const page of [outside, outsidePart]) {
        assert.match(page.gaps[0], /index outside the declared range$/);
        assert.deepEqual(page.causes, []);
      }
    }
  }
});
test("VCS X trace fan-in distinguishes the active mux branch from the structural inputs", {
  skip: !xFaninFixture,
}, () => {
  const signal = "x_fanin_tb.culprit";
  const root = "x_fanin_tb.a";
  const [, active, all, directActive, directAll, sourceActive, sourceAll] = callTraceMcp(path.resolve(xFaninFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_x_fanin", { signal, tick: "4", mode: "active", maxDepth: 8 }],
    ["wave_trace_x_fanin", { signal, tick: "4", mode: "all", maxDepth: 8 }],
    ["wave_trace_x_fanin", { signal, tick: "4", mode: "active", faninDepth: "direct" }],
    ["wave_trace_x_fanin", { signal, tick: "4", mode: "all", faninDepth: "direct" }],
    ["wave_trace_x_fanin", { signal: root, tick: "4", mode: "active", faninDepth: "direct" }],
    ["wave_trace_x_fanin", { signal: root, tick: "4", mode: "all", faninDepth: "direct" }],
  ]);
  const paths = names => names.map(name => "x_fanin_tb." + name).sort();
  assert.deepEqual(active.signals.sort(), paths(["a", "choose_a", "mask", "prepared"]));
  assert.deepEqual(all.signals.sort(), paths(["a", "b", "choose_a", "mask", "prepared"]));
  assert.ok(active.possible.length);
  assert.equal(active.complete, false);
  assert.deepEqual(all.unmapped, []);
  assert.deepEqual(directActive.signals.sort(), paths(["culprit", "choose_a", "prepared"]));
  assert.deepEqual(directAll.signals.sort(), paths(["culprit", "b", "choose_a", "prepared"]));
  assert.deepEqual(directActive.possible.sort(), paths(["choose_a", "prepared"]));
  assert.deepEqual(directAll.unmapped, []);
  assert.deepEqual(directAll.marks.map(({ signal, role, tick }) => [signal.split(".").at(-1), role, tick]).sort(), [
    ["b", "other", "2"], ["choose_a", "possible", "0"], ["culprit", "root", "4"],
    ["prepared", "possible", "4"],
  ]);
  for (const source of [sourceActive, sourceAll]) {
    assert.deepEqual(source.signals, [root]);
    assert.deepEqual(source.marks, [{ signal: root, role: "root", tick: "4" }]);
  }
});
test("VCS X trace groups recurring causes and reports per-signal onset limits", {
  skip: !recurringXFixture,
}, () => {
  const signals = ["x_repeat_tb.one", "x_repeat_tb.two"];
  const request = { waveform: "trace.fsdb", signals, tick: "16", maxDepth: 4 };
  const [, first, recurring, limited, windowed] = callTraceMcp(path.resolve(recurringXFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_x_summary", request],
    ["wave_trace_x_summary", { ...request, maxOnsetsPerSignal: 8 }],
    ["wave_trace_x_summary", { ...request, maxOnsetsPerSignal: 2 }],
    ["wave_trace_x_summary", { ...request, from: "6", maxOnsetsPerSignal: 8 }],
  ]);
  const ticks = result => result.symptoms.map(symptom => symptom.onsets.map(onset => onset.observed.tick));
  assert.deepEqual(first.symptoms.map(symptom => symptom.firstUnknown.tick), ["4", "4"]);
  assert.equal(first.causeGroups, undefined);
  assert.deepEqual(ticks(recurring), [["4", "8"], ["4", "8", "12"]]);
  const shared = recurring.causeGroups.find(group => group.signal === "data_i");
  assert.deepEqual(shared.occurrences.map(cause => [cause.tick, cause.symptoms]), [["4", signals], ["8", signals]]);
  assert.deepEqual(ticks(limited), [["4", "8"], ["4", "8"]]);
  assert.deepEqual(limited.symptoms.map(symptom => symptom.truncated), [false, true]);
  assert.equal(limited.complete, false);
  assert.deepEqual(ticks(windowed), [["8"], ["8", "12"]]);
});
test("bit X onset ordinals follow value changes from the first tick and through duplicate samples", t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "wave-bit-x-order-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  fs.writeFileSync(path.join(workspace, "trace.vcd"), [
    "$timescale 1ns $end", "$scope module tb $end", "$var reg 3 q q [1:3] $end",
    "$var reg 1 b other $end", "$upscope $end", "$enddefinitions $end",
    "#0", "b000 q", "0b", "bx00 q", "#4", "bx00 q", "bxx0 q", "b0x0 q", "bxx0 q", "bx00 q", "bx0x q",
    "#5", "b000 q", "#6", "xb", "#7", "0b", "#9", "",
  ].join("\n"));
  const args = { signals: ["tb.q", "tb.other"], tick: "9", onsetMode: "bits", maxOnsetsPerSignal: 8 };
  const resume = { signal: "tb.q", tick: "4", changeOrder: 3 };
  const [, full, limited, resumed] = callTraceMcp(workspace, [
    ["wave_open", { path: "trace.vcd" }],
    ["wave_trace_x_summary", args],
    ["wave_trace_x_summary", { ...args, maxOnsetsPerSignal: 2 }],
    ["wave_trace_x_summary", { ...args, resumeFrom: [resume] }],
  ]);
  const positions = result => result.symptoms[0].onsets.map(({ observed, bitTraces }) => [
    observed.tick, observed.changeOrder, ...bitTraces.map(bit => [bit.signal, bit.changeOrder]),
  ]);
  assert.deepEqual(positions(full), [
    ["0", 1, ["tb.q[1]", 1]], ["4", 1, ["tb.q[2]", 1]],
    ["4", 3, ["tb.q[1]", 2]], ["4", 5, ["tb.q[3]", 1]],
  ]);
  assert.deepEqual(limited.nextOnsets, [resume]);
  assert.deepEqual(positions(resumed), positions(full).slice(2));
});
test("X onset continuation resumes on the same tick and skips exhausted signals", t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "wave-x-onset-resume-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const waveform = "trace.vcd";
  fs.writeFileSync(path.join(workspace, waveform), [
    "$timescale 1ns $end", "$scope module tb $end",
    "$var reg 1 q q $end", "$var reg 1 b other $end",
    "$upscope $end", "$enddefinitions $end", "#0", "0q", "0b", "#4", "xq", "0q", "xq",
    "#5", "0q", "#6", "xb", "#7", "0b", "#8", "xq", "#9", "0q", "",
  ].join("\n"));
  const signals = ["tb.q", "tb.other"];
  const args = { waveform, signals, tick: "9", maxOnsetsPerSignal: 1 };
  const [, first, second, last] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform }],
    ["wave_trace_x_summary", args],
    ["wave_trace_x_summary", { ...args, resumeFrom: [{ signal: signals[0], tick: "4", changeOrder: 3 }] }],
    ["wave_trace_x_summary", { ...args, resumeFrom: [{ signal: signals[0], tick: "8", changeOrder: 1 }] }],
  ]);
  const observed = page => page.symptoms.map(({ signal, onsets }) =>
    [signal, ...onsets.map(({ observed }) => [observed.tick, observed.changeOrder])]);
  assert.deepEqual(observed(first), [[signals[0], ["4", 1]], [signals[1], ["6", 1]]]);
  assert.deepEqual(first.nextOnsets, [{ signal: signals[0], tick: "4", changeOrder: 3 }]);
  assert.deepEqual(observed(second), [[signals[0], ["4", 3]]]);
  assert.deepEqual(second.nextOnsets, [{ signal: signals[0], tick: "8", changeOrder: 1 }]);
  assert.deepEqual(observed(last), [[signals[0], ["8", 1]]]);
  assert.deepEqual(last.nextOnsets, []);
});
test("VCS X trace evaluates correlated binary completions of a sampled expression", {
  skip: !xPessimismFixture,
}, () => {
  const names = [
    "cancel_xor", "cancel_and", "cancel_or", "partial", "cancel_vector", "mux_invariant",
    "reconvergent", "genuine", "undumped", "z_input", "multiple",
  ];
  const signals = names.map(name => "x_pessimism_tb." + name);
  const request = { waveform: "trace.vcd", tick: "5", maxDepth: 3, filelist: "sources.f" };
  const [, single, summary] = callTraceMcp(path.resolve(xPessimismFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_x", { ...request, signal: signals[0] }],
    ["wave_trace_x_summary", { ...request, signals }],
  ]);
  assert.deepEqual(summary.symptoms.map(({ pessimism }) => pessimism?.binaryCompletions), [
    "0", "0", "1", "0x", "00", "0", undefined, undefined, undefined, undefined, undefined,
  ]);
  assert.deepEqual(single.pessimism, summary.symptoms[0].pessimism);
  assert.equal(single.pessimism.testedCompletions, 2);
  assert.deepEqual(single.unknownCandidates.map(({ signal }) => signal), ["a"]);
});
test("VCS X trace preserves sampled correlation across continuous assignments", {
  skip: !xPessimismFixture,
}, () => {
  const signals = ["reconverges", "independent", "reconverges_twice", "parallel_partial", "out_missing_branch"]
    .map(name => "x_pessimism_tb." + name);
  const request = { waveform: "trace.vcd", tick: "5", maxDepth: 6, filelist: "sources.f" };
  const [, single, summary] = callTraceMcp(path.resolve(xPessimismFixture), [
    ["wave_open", { path: "run.waveproj" }],
    ["wave_trace_x", { ...request, signal: signals[0] }],
    ["wave_trace_x_summary", { ...request, signals }],
  ]);
  assert.deepEqual(summary.symptoms.map(({ pessimism }) => pessimism?.binaryCompletions),
    ["1", undefined, "0", "1x", undefined]);
  assert.deepEqual(single.pessimism, summary.symptoms[0].pessimism);
  assert.deepEqual(single.pessimism.inputs.map(({ signal }) => signal), ["a"]);
  assert.deepEqual(single.pessimism.through.map(({ signal }) => signal), ["path_a", "path_not_a"]);
  assert.equal(single.pessimism.testedCompletions, 2);
});
test("VCS X trace binds procedural completions to the recorded evaluation and commit", {
  skip: !xRecordedFixture,
}, () => {
  const waveform = "probe-current/trace.vcd";
  const request = { waveform, tick: "5", from: "2", maxDepth: 6, filelist: "sources.f" };
  const signals = ["q", "different", "blocking_result"].map(name => "x_recorded_tb." + name);
  const [, , waveformOnly, recorded, initializedUnknown] = callTraceMcp(path.resolve(xRecordedFixture), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", { ...request, signals }],
    ["wave_trace_x_summary", { ...request, signals, executionLog: "probe-current/sealed.jsonl" }],
    ["wave_trace_x", { ...request, from: "0", signal: signals[0], executionLog: "probe-current/sealed.jsonl" }],
  ]);
  assert(waveformOnly.symptoms.every(({ firstUnknown, pessimism }) =>
    firstUnknown?.tick === "5" && pessimism === undefined));
  assert.deepEqual(recorded.symptoms.map(({ pessimism }) => pessimism?.binaryCompletions), ["0", undefined, "1"]);
  assert.deepEqual(recorded.symptoms.map(({ pessimism }) => pessimism?.evaluation), [
    { tick: "5", ordinal: 10, commitOrdinal: 16 },
    undefined,
    { tick: "5", ordinal: 12, commitOrdinal: 14 },
  ]);
  assert.equal(initializedUnknown.firstUnknown.tick, "0");
  assert.equal(initializedUnknown.firstUnknown.firstObservedSample, true);
  assert.equal(initializedUnknown.firstUnknown.changeOrder, undefined);
  assert.equal(initializedUnknown.context.temporalTrace.nodes[0].initialSample, true);
  assert.equal(initializedUnknown.pessimism, undefined);
});
test("VCS X trace requires the recorded branch to survive binary completions", {
  skip: !xGuardedFixture,
}, () => {
  const waveform = "probe-current/trace.vcd";
  const signals = ["known_guard", "invariant_else", "changing_else"].map(name => "x_guarded_tb." + name);
  const request = { waveform, signals, tick: "5", from: "2", maxDepth: 6, filelist: "sources.f" };
  const [, , waveformOnly, recorded] = callTraceMcp(path.resolve(xGuardedFixture), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", request],
    ["wave_trace_x_summary", { ...request, executionLog: "probe-current/sealed.jsonl" }],
  ]);
  assert(waveformOnly.symptoms.every(({ firstUnknown, pessimism }) =>
    firstUnknown?.tick === "5" && pessimism === undefined));
  assert(recorded.symptoms.every(({ firstUnknown, pessimism, error }) =>
    firstUnknown?.tick === "5" && !error));
  assert.deepEqual(recorded.symptoms.map(({ pessimism }) => pessimism?.binaryCompletions), ["0", "0", undefined]);
  assert.deepEqual(recorded.symptoms.slice(0, 2).map(({ pessimism }) =>
    pessimism.branches.map(({ tick, takenWhenTrue, testedCompletions, nextOrdinal }) =>
      [tick, takenWhenTrue, testedCompletions, nextOrdinal])),
  [[["5", true, 1, 11]], [["5", false, 2, 12]]]);
});
test("VCS X trace evaluates the recorded wait resume before the recorded RHS", {
  skip: !xWaitFixture,
}, () => {
  const waveform = "probe-current/trace.vcd";
  const signals = ["direct", "delayed", "x_only"].map(name => "x_wait_tb." + name);
  const request = { waveform, signals, tick: "7", from: "2", maxDepth: 6, filelist: "sources.f" };
  const [, , waveformOnly, recorded] = callTraceMcp(path.resolve(xWaitFixture), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", request],
    ["wave_trace_x_summary", { ...request, executionLog: "probe-current/sealed.jsonl" }],
  ]);
  assert.deepEqual(waveformOnly.symptoms.map(({ firstUnknown }) => firstUnknown?.tick), ["4", "6", "4"]);
  assert(waveformOnly.symptoms.every(({ pessimism }) => pessimism === undefined));
  assert.deepEqual(recorded.symptoms.map(({ pessimism }) => pessimism?.binaryCompletions), ["0", "1", undefined]);
  assert.deepEqual(recorded.symptoms.slice(0, 2).map(({ pessimism }) => [
    pessimism.evaluation.tick,
    pessimism.waits.map(({ tick, nextOrdinal, testedCompletions }) => [tick, nextOrdinal, testedCompletions]),
  ]), [["4", [["4", 3, 2]]], ["6", [["4", 4, 1]]]]);
});
test("VCS X trace checks recorded case selection and priority across binary completions", {
  skip: !xCaseFixture,
}, () => {
  const waveform = "probe-current/trace.vcd";
  const signals = ["exact_match", "stable_default", "wildcard_match", "priority_changes"]
    .map(name => "x_case_tb." + name);
  const request = { waveform, signals, tick: "5", from: "2", maxDepth: 6, filelist: "sources.f" };
  const [, , waveformOnly, recorded] = callTraceMcp(path.resolve(xCaseFixture), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", request],
    ["wave_trace_x_summary", { ...request, executionLog: "probe-current/sealed.jsonl" }],
  ]);
  assert(waveformOnly.symptoms.every(({ firstUnknown, pessimism }) =>
    firstUnknown?.tick === "5" && pessimism === undefined));
  assert(recorded.symptoms.every(({ firstUnknown, error }) => firstUnknown?.tick === "5" && !error));
  assert.deepEqual(recorded.symptoms.map(({ pessimism }) => pessimism?.binaryCompletions), ["0", "0", "1", undefined]);
  assert.deepEqual(recorded.symptoms.slice(0, 3).map(({ pessimism }) =>
    pessimism.cases.map(({ tick, nextOrdinal, testedCompletions, defaultBranch }) =>
      [tick, nextOrdinal, testedCompletions, defaultBranch])),
  [[["5", 11, 1, false]], [["5", 12, 2, true]], [["5", 13, 2, false]]]);
});
test("VCS X trace checks each binary completion of a mixed X/Z case selector", {
  skip: !xCasezFixture,
}, () => {
  const waveform = "probe-current/trace.vcd";
  const signals = ["wildcard_match", "priority_changes", "plain_default"].map(name => "x_casez_tb." + name);
  const request = { waveform, signals, tick: "5", from: "2", maxDepth: 6, filelist: "sources.f" };
  const [, , recorded] = callTraceMcp(path.resolve(xCasezFixture), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", { ...request, executionLog: "probe-current/sealed.jsonl" }],
  ]);
  assert(recorded.symptoms.every(({ firstUnknown, error }) => firstUnknown?.tick === "5" && !error));
  assert.deepEqual(recorded.symptoms.map(({ pessimism }) => pessimism?.binaryCompletions), ["0", undefined, "1"]);
  assert.deepEqual(recorded.symptoms.map(({ pessimism }) =>
    pessimism?.cases.map(({ testedCompletions, defaultBranch }) => [testedCompletions, defaultBranch])),
  [[[4, false]], undefined, [[4, true]]]);
  assert(recorded.possibleCauses.some(({ value }) => value === "1zx"));
});
test("VCS X trace preserves case inside ranges and recorded item priority", {
  skip: !xCaseInsideFixture,
}, () => {
  const waveform = "probe-current/trace.vcd";
  const signals = ["range_match", "stable_default", "wildcard_match", "priority_changes"]
    .map(name => "x_case_inside_tb." + name);
  const request = { waveform, signals, tick: "5", from: "2", maxDepth: 6, filelist: "sources.f" };
  const [, , recorded] = callTraceMcp(path.resolve(xCaseInsideFixture), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", { ...request, executionLog: "probe-current/sealed.jsonl" }],
  ]);
  assert(recorded.symptoms.every(({ firstUnknown, error }) => firstUnknown?.tick === "5" && !error));
  assert.deepEqual(recorded.symptoms.map(({ pessimism }) => pessimism?.binaryCompletions), ["0", "1", "1", undefined]);
  assert.deepEqual(recorded.symptoms.slice(0, 3).map(({ pessimism }) =>
    pessimism.cases.map(({ nextOrdinal, testedCompletions, defaultBranch }) =>
      [nextOrdinal, testedCompletions, defaultBranch])),
  [[[13, 1, false]], [[14, 2, true]], [[15, 2, false]]]);
});
for (const [title, fixture, top] of [
  ["dynamic case labels and range bounds", xCaseDynamicFixture, "x_case_dynamic_tb"],
  ["case label and range expressions", process.env.WAVE_TEST_VCS_X_CASE_EXPRESSION, "x_case_expression_tb"],
  ["case selector expressions", process.env.WAVE_TEST_VCS_X_CASE_SELECTOR_EXPRESSION, "x_case_selector_expr_tb"],
]) test("VCS X trace checks " + title + " at entry", {
  skip: !fixture,
}, () => {
  const workspace = path.resolve(fixture);
  const waveform = "probe-current/trace.vcd";
  const executionLog = "probe-current/sealed.jsonl";
  const signals = ["label_match", "stable_default", "in_range", "range_priority",
    "exact_changes", "stable_priority"].map(name => top + "." + name);
  const request = { waveform, tick: "5", maxDepth: 6, filelist: "sources.f", executionLog };
  const [, , recorded, ...contexts] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", { ...request, signals, from: "2" }],
    ...signals.slice(0, 2).map(signal =>
      ["wave_trace_context", { ...request, signal, historyStart: "2" }]),
  ]);
  assert(recorded.symptoms.every(({ firstUnknown, error }) => firstUnknown?.tick === "5" && !error));
  assert.deepEqual(recorded.symptoms.map(({ pessimism }) => pessimism?.binaryCompletions),
    ["0", "1", "0", undefined, undefined, "1"]);
  assert.deepEqual(recorded.symptoms.map(({ pessimism }) => pessimism?.cases.map(
    ({ tick, testedCompletions, defaultBranch }) => [tick, testedCompletions, defaultBranch])),
  [[["5", 2, false]], [["5", 2, true]], [["5", 1, false]], undefined, undefined, [["5", 2, false]]]);

  const evaluation = fs.readFileSync(path.join(workspace, executionLog), "utf8")
    .trimEnd().split("\n").map(JSON.parse)
    .find(row => row.kind === "assignment-evaluated" && row.tick === "5" && row.signal === "label_match");
  assert.equal(evaluation.operandValues.tag, "000");
  const tag = Object.keys(evaluation.guardEntryValues).find(key => key.endsWith("_tag") && !key.endsWith("_other_tag"));
  assert.equal(evaluation.guardEntryValues[tag], "100");
  assert(!Object.keys(evaluation.guardEntryValues).some(key => key.endsWith("_later_tag")));
  if (top === "x_case_selector_expr_tb") {
    const mask = Object.keys(evaluation.guardEntryValues).find(key => key.endsWith("_selector_mask"));
    assert.equal(evaluation.guardEntryValues[mask], "111");
    assert.equal(evaluation.operandValues.selector_mask, "000");
    assert.equal(evaluation.guardEntryNextOrdinals[mask], evaluation.guardEntryNextOrdinals[tag]);
    const trace = contexts[0];
    const { nodes, edges } = trace.context.temporalTrace;
    assert(edges.some(edge =>
      edge.controlSampleEvidence === "recordedBranchEntry" &&
      nodes[edge.target].signal === trace.root &&
      trace.signals.find(({ id }) => id === nodes[edge.source].signal)?.name === "selector_mask" &&
      nodes[edge.source].value === "111"));
  }
  assert.equal(recorded.symptoms[0].pessimism.cases[0].nextOrdinal, evaluation.guardEntryNextOrdinals[tag]);
  for (const [index, [name, value]] of [["tag", "100"], ["other_tag", "00x"]].entries()) {
    const trace = contexts[index];
    const { nodes, edges } = trace.context.temporalTrace;
    assert(edges.some(edge =>
      edge.controlSampleEvidence === "recordedBranchEntry" &&
      edge.branchEntry.tick === "5" &&
      nodes[edge.target].signal === trace.root &&
      trace.signals.find(({ id }) => id === nodes[edge.source].signal)?.name === name &&
      nodes[edge.source].value === value));
  }
});
const xCaseArithmeticFixture = process.env.WAVE_TEST_VCS_X_CASE_ARITHMETIC;
test("VCS X trace checks arithmetic case expressions in their comparison context", {
  skip: !xCaseArithmeticFixture,
}, () => {
  const workspace = path.resolve(xCaseArithmeticFixture);
  const waveform = "probe-current/trace.vcd";
  const executionLog = "probe-current/sealed.jsonl";
  const names = ["wide_context", "signed_context", "label_match", "stable_default",
    "in_range", "range_priority", "exact_changes", "stable_priority"];
  const request = { waveform, executionLog, tick: "5", from: "2", maxDepth: 6,
    filelist: "sources.f", signals: names.map(name => "x_case_arithmetic_tb." + name) };
  const [, , recorded] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", request],
  ]);
  assert(recorded.symptoms.every(({ firstUnknown, error }) => firstUnknown?.tick === "5" && !error));
  const results = recorded.symptoms.map(({ pessimism }) => pessimism);
  assert.deepEqual(results.map(item => item?.binaryCompletions),
    ["0", "1", "0", "1", "0", undefined, undefined, "1"]);
  assert.deepEqual(results.slice(0, 3).map(item => item.cases[0].testedCompletions), [1, 1, 2]);

  const evaluation = fs.readFileSync(path.join(workspace, executionLog), "utf8")
    .trimEnd().split("\n").map(JSON.parse)
    .find(row => row.kind === "assignment-evaluated" && row.tick === "5" && row.signal === "label_match");
  const mask = Object.keys(evaluation.guardEntryValues).find(key => key.endsWith("_selector_mask"));
  assert.equal(evaluation.guardEntryValues[mask], "000");
  assert.equal(evaluation.operandValues.selector_mask, "111");
});
for (const [kind, fixture, top] of [
  ["indexed reads", process.env.WAVE_TEST_VCS_X_CASE_INDEXED_READ, "x_case_indexed_read_tb"],
  ["shifts and comparisons", process.env.WAVE_TEST_VCS_X_CASE_SHIFT_COMPARISON, "x_case_shift_comparison_tb"],
]) test("VCS X trace checks " + kind + " with case-entry samples", {
  skip: !fixture,
}, () => {
  const workspace = path.resolve(fixture);
  const waveform = "probe-current/trace.vcd";
  const executionLog = "probe-current/sealed.jsonl";
  const names = ["bit_match", "ascending_match", "descending_match", "stable_lane", "changing_lane"];
  const request = { waveform, executionLog, tick: "5", maxDepth: 6, filelist: "sources.f" };
  const [, , recorded, context] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", { ...request, from: "2", signals: names.map(name => top + "." + name) }],
    ["wave_trace_context", { ...request, historyStart: "2", signal: top + ".bit_match" }],
  ]);
  assert(recorded.symptoms.every(({ firstUnknown, error }) => firstUnknown?.tick === "5" && !error));
  const results = recorded.symptoms.map(({ pessimism }) => pessimism);
  assert.deepEqual(results.map(item => item?.binaryCompletions), ["0", "1", "0", "1", undefined]);
  assert.deepEqual(results.slice(0, 4).map(item => item.cases[0].testedCompletions), [1, 1, 1, 2]);
  const { nodes, edges } = context.context.temporalTrace;
  const index = context.signals.find(signal => signal.name === "bit_index").id;
  const edge = edges.find(item => nodes[item.source].signal === index &&
    item.controlSampleEvidence === "recordedBranchEntry");
  assert(edge);
  assert.equal(nodes[edge.source].value, "10");
  assert.equal(nodes[edge.target].recordedWriter.evaluation.operandValues.bit_index, "00");
});
for (const [title, fixture, top, branches = []] of [
  ["each entry of a nested case", process.env.WAVE_TEST_VCS_X_CASE_NESTED_ENTRY, "x_case_nested_entry_tb."],
  ["a case entry outside the shadowing declaration", process.env.WAVE_TEST_VCS_X_CASE_SCOPE, "x_case_scope_tb."],
  ["a named case entry with a shadowing declaration", process.env.WAVE_TEST_VCS_X_CASE_NAMED_ENTRY, "x_case_named_entry_tb."],
  ["a named case entry that reads a procedural local", process.env.WAVE_TEST_VCS_X_CASE_LOCAL_ENTRY, "x_case_local_entry_tb."],
  ["a named case entry directly under if", process.env.WAVE_TEST_VCS_X_CASE_LOCAL_IF, "x_case_local_entry_tb.", [true]],
  ["a named case entry directly under else if", process.env.WAVE_TEST_VCS_X_CASE_LOCAL_ELSE, "x_case_local_entry_tb.", [false, true]],
]) test("VCS X trace checks " + title, {
  skip: !fixture,
}, () => {
  const workspace = path.resolve(fixture);
  const waveform = "probe-current/trace.vcd";
  const executionLog = "probe-current/sealed.jsonl";
  const request = { waveform, executionLog, tick: "7", maxDepth: 6, filelist: "sources.f" };
  const [, , recorded, context] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", { ...request, from: "3",
      signals: ["wrapped_match", "direct_match", "unstable_outer"].map(name => top + name) }],
    ["wave_trace_context", { ...request, historyStart: "3", signal: top + "wrapped_match" }],
  ]);
  assert(recorded.symptoms.every(({ firstUnknown, error }) => firstUnknown?.tick === "7" && !error));
  const results = recorded.symptoms.map(({ pessimism }) => pessimism);
  assert.deepEqual(results.map(item => item?.binaryCompletions), ["0", "1", undefined]);
  assert.deepEqual(results.slice(0, 2).map(item => item.cases.map(entry => entry.tick).sort()),
    [["6", "7"], ["7", "7"]]);
  const outerCase = results[0].cases.find(entry => entry.tick === "6");
  assert.deepEqual((results[0].branches ?? []).map(entry =>
    [entry.takenWhenTrue, entry.tick, entry.nextOrdinal]),
  branches.map(takenWhenTrue => [takenWhenTrue, outerCase.tick, outerCase.nextOrdinal]));
  const { nodes, edges } = context.context.temporalTrace;
  const outer = context.signals.find(signal => signal.name === "outer").id;
  const outerEdge = edges.find(edge => nodes[edge.source].signal === outer &&
    edge.controlSampleEvidence === "recordedBranchEntry");
  assert(outerEdge);
  assert.equal(nodes[outerEdge.source].value, "1");
  assert.equal(outerEdge.branchEntry.tick, "6");
  assert.equal(nodes[outerEdge.target].recordedWriter.evaluation.operandValues.outer, "0");
});
test("VCS X trace separates cross-tick case entry from RHS evaluation", {
  skip: !xCaseCrossTickFixture,
}, () => {
  const workspace = path.resolve(xCaseCrossTickFixture);
  const waveform = "probe-current/trace.vcd";
  const executionLog = "probe-current/sealed.jsonl";
  const signals = ["stable_match", "stable_default", "priority_changes"]
    .map(name => "x_case_cross_tick_tb." + name);
  const request = { waveform, tick: "7", maxDepth: 6, filelist: "sources.f", executionLog };
  const [, , recorded, context] = callTraceMcp(workspace, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", { ...request, signals, from: "4" }],
    ["wave_trace_context", { ...request, signal: signals[0], historyStart: "4" }],
  ]);
  assert(recorded.symptoms.every(({ firstUnknown, error }) => firstUnknown?.tick === "7" && !error));
  const pessimism = recorded.symptoms.map(symptom => symptom.pessimism);
  assert.deepEqual(pessimism.map(item => item?.binaryCompletions), ["0", "1", undefined]);
  for (const [index, item] of pessimism.slice(0, 2).entries()) {
    assert.equal(item.evaluation.tick, "7");
    assert.equal(item.cases.length, 1);
    const [entry] = item.cases;
    assert.deepEqual([entry.tick, entry.defaultBranch, entry.testedCompletions], ["5", index === 1, 2]);
    assert(entry.nextOrdinal < item.evaluation.ordinal);
  }

  const { nodes, edges } = context.context.temporalTrace;
  const target = nodes.findIndex(node => node.recordedWriter?.commitOrdinal === pessimism[0].evaluation.commitOrdinal);
  assert(target >= 0);
  const sources = edges.filter(edge => edge.target === target);
  const tag = sources.find(edge => context.signals.find(({ id }) => id === nodes[edge.source].signal)?.name === "tag");
  assert.equal(tag?.controlSampleEvidence, "recordedBranchEntry");
  assert.equal(tag.branchEntry.tick, "5");
  assert.equal(nodes[tag.source].value, "100");
  assert.equal(nodes[target].recordedWriter.evaluation.operandValues.tag, "000");
  assert(sources.some(edge =>
    edge.rhsSampleEvidence === "recordedEvaluation" && nodes[edge.source].value === "x" &&
    context.signals.find(({ id }) => id === nodes[edge.source].signal)?.name === "a"));
});
test("VCS X trace recomputes recorded packed slices at their assignment width", {
  skip: !xPartialWriteFixture,
}, () => {
  const waveform = "probe-current/trace.vcd";
  const executionLog = "probe-current/sealed.jsonl";
  const signals = ["descending", "ascending", "downstream"]
    .map(name => "x_partial_write_tb." + name);
  const [, , recorded] = callTraceMcp(path.resolve(xPartialWriteFixture), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", { waveform, executionLog, signals, from: "4", tick: "7",
      filelist: "sources.f", maxDepth: 6 }],
  ]);
  assert(recorded.symptoms.every(({ firstUnknown, error }) => firstUnknown?.tick === "7" && !error));
  const [descending, ascending, downstream] = recorded.symptoms.map(symptom => symptom.pessimism);
  assert.deepEqual([descending.observed, descending.binaryCompletions,
    descending.targetRange, descending.testedCompletions], ["1xx1", "10x1", [2, 1], 8]);
  assert.equal(descending.cases[0].tick, "5");
  assert.equal(descending.evaluation.tick, "7");
  assert.deepEqual([ascending.observed, ascending.binaryCompletions,
    ascending.targetRange, ascending.testedCompletions], ["xx00", "0000", [0, 1], 4]);
  assert.equal(downstream.binaryCompletions, "10x1");
  assert.deepEqual(downstream.through.map(({ signal, targetRange, evaluation }) =>
    [signal, targetRange, evaluation.commitOrdinal]),
  [["descending", [2, 1], descending.evaluation.commitOrdinal]]);
});
test("VCS X trace uses the recorded index and effective packed write range", {
  skip: !xIndexedWriteFixture,
}, () => {
  const waveform = "probe-current/trace.vcd";
  const executionLog = "probe-current/sealed.jsonl";
  const signals = ["down", "up", "one_bit", "clipped"]
    .map(name => "x_indexed_write_tb." + name);
  const [, , recorded, graph] = callTraceMcp(path.resolve(xIndexedWriteFixture), [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_x_summary", { waveform, executionLog, signals, from: "2", tick: "5",
      filelist: "sources.f", maxDepth: 6 }],
    ["wave_trace_context", { waveform, executionLog, signal: signals[3], historyStart: "2",
      tick: "5", filelist: "sources.f", maxDepth: 6 }],
  ]);
  assert(recorded.symptoms.every(({ firstUnknown, error }) => firstUnknown?.tick === "5" && !error));
  assert.deepEqual(recorded.symptoms.map(({ pessimism }) =>
    [pessimism.observed, pessimism.binaryCompletions, pessimism.targetRange, pessimism.testedCompletions]),
  [["1xx001", "100001", [4, 3], 4], ["10xx01", "100001", [2, 3], 4],
    ["10x1", "1001", [1, 1], 4], ["10000x", "100000", [0, 0], 4]]);
  const clipped = graph.context.temporalTrace.nodes.find(({ signal, recordedWriter }) =>
    signal === graph.root && recordedWriter?.targetRange);
  assert.deepEqual(clipped.recordedWriter.attemptedTargetRange, [0, -1]);

  const rows = fs.readFileSync(path.join(xIndexedWriteFixture, executionLog), "utf8")
    .trimEnd().split("\n").map(JSON.parse);
  for (const [signal, index, expected] of [["down", "dest", "100"],
    ["up", "next_dest", "010"], ["one_bit", "bit_index", "001"]]) {
    const evaluation = rows.find(row => row.kind === "assignment-evaluated" && row.signal === signal);
    const changed = rows.find(row => row.kind === "signal-value-changed" && row.signal === index);
    assert.equal(evaluation.operandValues[index], expected);
    assert.equal(changed.value, "000");
    assert.equal(changed.tick, evaluation.tick);
    assert(changed.ordinal > evaluation.ordinal);
  }
});
test("VCS TL-UL comparison retains out-of-order responses, the error bit, and a repeated request", {
  skip: !tlulComparisons,
}, () => {
  const workspace = path.resolve(tlulComparisons);
  const top = "vcs_tlul_compare_tb.";
  const reference = {
    waveform: "reference/trace.vcd", decoderId: "opentitan.tlul",
    bindings: {
      clk: top + "clk", rst_n: top + "rst_n",
      h2d: top + "h2d[108:0]", d2h: top + "d2h[65:0]",
    },
    start: "0", end: "16",
  };
  const candidate = { ...reference, waveform: "candidate/trace.vcd", end: "24" };
  const [, , result] = callTraceMcp(workspace, [
    ["wave_open", { path: reference.waveform }],
    ["wave_open", { path: candidate.waveform }],
    ["wave_decoder_compare", { reference, candidate, identity: ["source", "address"] }],
  ]);
  assert.equal(result.complete, true);
  assert.deepEqual(result.rows.map(({ differences }) => differences), [[], ["severity", "d_error"], ["missingReference"]]);
  assert.deepEqual(result.rows.map(({ candidate }) => candidate.fields.source), [3, 7, 7]);
  assert.deepEqual(result.rows.map(({ candidate }) => candidate.points.map(({ tick }) => tick)), [
    ["3", "15"], ["7", "11"], ["19", "23"],
  ]);
});

test("VCS UVM sequence records link to the decoded TL-UL request and response", {
  skip: !uvmTransactions,
}, () => {
  const workspace = path.resolve(uvmTransactions);
  const top = "vcs_uvm_transactions_tb.link.";
  const [, result] = callTraceMcp(workspace, [
    ["wave_open", { path: "transactions.vcd" }],
    ["wave_decoder_query", {
      decoderId: "opentitan.tlul",
      bindings: {
        clk: top + "clk", rst_n: top + "rst_n",
        h2d: top + "h2d[108:0]", d2h: top + "d2h[65:0]",
      },
      start: "0", end: "9",
      verificationPath: "verification.jsonl",
      verificationFields: { source_id: "source", address: "address" },
    }],
  ]);
  assert.equal(result.transactions.length, 1);
  assert.deepEqual(result.transactions[0].points.map(({ channel, tick }) => [channel, tick]), [["A", "5"], ["D", "7"]]);
  assert.equal(result.transactions[0].fields.source, 3);
  assert.equal(result.transactions[0].fields.address, 0x40002000);
  assert.equal(result.verification.events[0].sequence, "request_sequence");
  assert.equal(result.verification.events[0].component, "driver");
  assert.deepEqual(result.verification.links, [{ record: 1, status: "linked", candidates: [0] }]);
  assert.equal(result.verification.complete, true);
});

const nativeUvmTransactions = process.env.WAVE_TEST_VCS_NATIVE_TRANSACTIONS;
const nativeUvmSequences = process.env.WAVE_TEST_VCS_NATIVE_UVM_SEQUENCES;
test("VCS nested UVM sequences retain separate executions of the same object", {
  skip: !nativeUvmSequences,
}, () => {
  const { compareUvmSequences, recordedUvmSequenceRows } = require("../dist/verification-uvm-history");
  const workspace = path.resolve(nativeUvmSequences);
  const [complete, clipped] = callTraceMcp(workspace, [
    ["wave_events", { path: "transactions.fsdb", kind: "transaction" }],
    ["wave_events", { path: "transactions.fsdb", kind: "transaction", start: "14", end: "15" }],
  ]);
  const rows = recordedUvmSequenceRows(complete.events, complete.relations);
  assert.deepEqual(rows.map(({ event, depth }) =>
    [event.message, event.uvmSequence.kind, event.tick, event.endTick, depth]), [
    ["request_sequence", "sequence", "2", "8", 0],
    ["transfer", "item", "2", "8", 1],
    ["parent_sequence", "sequence", "9", "13", 0],
    ["child_sequence", "sequence", "10", "12", 1],
    ["parent_sequence", "sequence", "13", "17", 0],
    ["child_sequence", "sequence", "14", "16", 1],
  ]);
  assert.equal(rows[2].event.uvmSequence.objectId, rows[4].event.uvmSequence.objectId);
  assert.notEqual(rows[2].event.nativeTransaction.id, rows[4].event.nativeTransaction.id);
  assert.equal(rows[3].event.uvmSequence.objectId, rows[5].event.uvmSequence.objectId);
  assert.ok(rows.every(row => !row.parentUnavailable && row.event.uvmSequence.sequencer === "sequencer"));
  assert.ok(complete.relations.some(row => row.name === "ce_link"));
  assert.deepEqual(recordedUvmSequenceRows(clipped.events, clipped.relations).map(({ event, depth }) =>
    [event.tick, depth]), [["13", 0], ["14", 1]]);
  const [child] = recordedUvmSequenceRows([rows[5].event], complete.relations);
  assert.equal(child.parentUnavailable, true);
  const sorted = recordedUvmSequenceRows(complete.events, complete.relations, compareUvmSequences("End Time", true));
  assert.deepEqual(sorted.map(({ event, depth }) => [event.tick, depth]), [
    ["13", 0], ["14", 1], ["9", 0], ["10", 1], ["2", 0], ["2", 1],
  ]);
});

test("native VCS UVM transaction streams preserve relations and link to decoded TL-UL", {
  skip: !nativeUvmTransactions,
}, () => {
  const workspace = path.resolve(nativeUvmTransactions);
  const top = "vcs_uvm_transactions_tb.link.";
  const fsdb = "transactions.fsdb";
  const [records, limited, , result] = callTraceMcp(workspace, [
    ["wave_events", { path: fsdb, scale: "1ps" }],
    ["wave_events", { path: fsdb, kind: "transaction", limit: 2 }],
    ["wave_open", { path: "transactions.vcd" }],
    ["wave_decoder_query", {
      decoderId: "opentitan.tlul",
      bindings: {
        clk: top + "clk", rst_n: top + "rst_n",
        h2d: top + "h2d[108:0]", d2h: top + "d2h[65:0]",
      },
      start: "0", end: "9", verificationPath: fsdb,
      verificationFields: { source_id: "source", address: "address" },
    }],
  ]);
  const byId = new Map(records.events.map(event => [event.nativeTransaction.id, event]));
  assert.equal(byId.size, 3);
  assert.equal(byId.get("1").tick, "5000");
  assert.equal(byId.get("2").tick, "7000");
  assert.deepEqual(records.relations, [
    { name: "parent-child", master: "0", slave: "1" },
    { name: "succ-predecessor", master: "1", slave: "2" },
  ]);
  assert.equal(records.coverage.complete, true);
  assert.equal(limited.coverage.missingEndpoints, 1);
  assert.equal(limited.truncated, true);
  const request = result.verification.events.find(row => row.nativeTransaction.id === "1");
  assert.deepEqual(request.attributes, { source_id: 3, address: 0x40002000 });
  assert.deepEqual(result.verification.links.find(link => link.record === request.record),
    { record: request.record, status: "linked", candidates: [0] });
  assert.deepEqual(result.transactions[0].points.map(({ channel, tick }) => [channel, tick]),
    [["A", "5"], ["D", "7"]]);
});

const transactionStackFixture = process.env.WAVE_TEST_VCS_TRANSACTION_STACKS;
const transactionCompareFixture = process.env.WAVE_TEST_VCS_TRANSACTION_COMPARE;
test("native FSDB comparison pairs repeated transactions by their cross-stream relation", {
  skip: !transactionCompareFixture,
}, () => {
  const stream = "$trans_root.tb.requests";
  const target = "$trans_root.tb.tags";
  const reference = { path: "ref/compare.fsdb", stream };
  const candidate = { path: "cand/compare.fsdb", stream };
  const relationIdentity = {
    name: "parent-child", direction: "master", referenceStream: target,
    candidateStream: target, attributes: ["tag_key"],
  };
  const options = { reference, candidate, identity: ["user_id"], fields: ["data"], relationIdentity };
  const tool = "wave_fsdb_transaction_compare";
  const [result, window, truncated, missing, tolerant, unmapped, alias, stopped, exactLimit] = callTraceMcp(
    path.resolve(transactionCompareFixture), [
      [tool, options],
      [tool, { ...options, reference: { ...reference, start: "3000", end: "4000", scale: "1ps" },
        candidate: { ...candidate, start: "5", end: "6" } }],
      [tool, { ...options, limit: 1 }],
      [tool, { ...options, relationIdentity: { ...relationIdentity, attributes: ["absent"] } }],
      [tool, { ...options, startToleranceFs: "7000000", endToleranceFs: "2000000" }],
      [tool, { ...options, fields: ["payload"], attributeMap: { payload: "data" } }],
      [tool, { ...options, attributeMap: { data: "user_id" } }],
      [tool, { ...options, startToleranceFs: "7000000", endToleranceFs: "2000000", maxDifferences: 1 }],
      [tool, { ...options, maxDifferences: 3 }],
    ], 30000,
  );
  assert.equal(result.complete, true);
  assert.deepEqual(result.rows.map(({ reference, candidate, differences }) => [
    reference?.native.id, candidate?.native.id, differences,
  ]), [
    ["0", "2", ["start", "end"]],
    ["4", "10", ["start", "end", "data"]],
    [undefined, "6", ["missingReference"]],
  ]);
  assert.equal(window.complete, true);
  assert.deepEqual(window.rows.map(({ reference, candidate }) => [
    reference.start, candidate.start, reference.relatedRecord.endpoint.id, candidate.relatedRecord.endpoint.id,
  ]), [["3", "5", "1", "3"]]);
  assert.equal(truncated.complete, false);
  assert.ok(truncated.warnings.candidate.length);
  assert.equal(missing.complete, false);
  assert.deepEqual(missing.unresolvedRelations.candidate.map(row => row.reason),
    ["missingAttribute", "missingAttribute", "missingAttribute"]);
  assert.deepEqual(tolerant.rows.map(row => row.differences), [[], ["end", "data"], ["missingReference"]]);
  assert.ok(unmapped.rows[0].differences.includes("payload"));
  assert.deepEqual(alias.rows[0].differences, ["start", "end", "data"]);
  assert.equal(alias.rows[0].candidate.native.id, "2");
  assert.deepEqual(stopped.rows.map(row => row.differences), [[], ["end", "data"]]);
  assert.deepEqual(stopped.differenceLimit, { maximum: 1, comparedRows: 2, comparableRows: 3 });
  assert.equal(stopped.complete, false);
  assert.equal(exactLimit.differenceLimit, undefined);
  assert.equal(exactLimit.complete, true);
});

const transactionStopOrderFixture = process.env.WAVE_TEST_VCS_TRANSACTION_STOP_ORDER;
test("native FSDB difference limits count early candidate-only transactions before later mismatches", {
  skip: !transactionStopOrderFixture,
}, () => {
  const stream = "$trans_root.tb.requests";
  const options = {
    reference: { path: "ref/compare.fsdb", stream },
    candidate: { path: "cand/compare.fsdb", stream },
    identity: ["user_id"], fields: ["payload"],
  };
  const tool = "wave_fsdb_transaction_compare";
  const [full, first, both, shifted] = callTraceMcp(path.resolve(transactionStopOrderFixture), [
    [tool, options],
    [tool, { ...options, maxDifferences: 1 }],
    [tool, { ...options, maxDifferences: 2 }],
    [tool, { ...options, maxDifferences: 1, candidateOffsetFs: "21000000", compareStart: false, compareEnd: false }],
  ], 30000);
  const rows = result => result.rows.map(({ reference, candidate, differences }) => [
    reference?.start, candidate?.start, differences,
  ]);
  const match = ["2", "2", []];
  const retry = [undefined, "10", ["missingReference"]];
  const mismatch = ["30", "30", ["payload"]];
  assert.deepEqual(rows(full), [match, mismatch, retry]);
  assert.deepEqual(rows(first), [match, retry]);
  assert.deepEqual(first.differenceLimit, { maximum: 1, comparedRows: 2, comparableRows: 3 });
  assert.equal(first.complete, false);
  assert.deepEqual(rows(both), [match, retry, mismatch]);
  assert.equal(both.differenceLimit, undefined);
  assert.equal(both.complete, true);
  assert.deepEqual(rows(shifted), [match, mismatch]);
});

const transactionVerdiStopFixture = process.env.WAVE_TEST_VCS_TRANSACTION_VERDI_STOP;
test("native FSDB Verdi stop mode retains raw transactions after the compared prefix", {
  skip: !transactionVerdiStopFixture,
}, () => {
  const stream = "$trans_root.tb.requests";
  const options = {
    reference: { path: "ref/compare.fsdb", stream },
    candidate: { path: "cand/compare.fsdb", stream },
    identity: ["user_id"], fields: ["payload"], stopMode: "verdi",
  };
  const tool = "wave_fsdb_transaction_compare";
  const [first, second, exact, full] = [1, 2, 15, 16].map(maxDifferences =>
    callTraceMcp(path.resolve(transactionVerdiStopFixture), [[tool, { ...options, maxDifferences }]], 30000)[0]);
  const stopped = (result, maximum, comparedRows, after, remainingReference, remainingCandidate) => {
    assert.equal(result.complete, false);
    assert.deepEqual(result.differenceLimit, { maximum, comparedRows, comparableRows: 1203 });
    assert.equal(result.rows.length, comparedRows);
    assert.deepEqual(result.rows.at(-1).differences, []);
    assert.equal(result.uncompared.reference.length, remainingReference);
    assert.equal(result.uncompared.candidate.length, remainingCandidate);
    assert.equal(result.uncompared.reference[0].start, after);
    assert.equal(result.uncompared.candidate[0].start, after);
    assert.equal(result.uncompared.reference.at(-1).start, "3600");
    assert.equal(result.uncompared.candidate.at(-1).start, "3600");
  };
  stopped(first, 1, 4, "12", 1197, 1199);
  stopped(second, 2, 6, "18", 1195, 1197);
  stopped(exact, 15, 1108, "3318", 95, 95);
  assert.deepEqual(first.rows.filter(row => row.differences.length).map(row => row.differences), [["missingReference"]]);
  assert.deepEqual(second.rows.filter(row => row.differences.length).map(row => row.differences), [["missingReference"], ["payload"]]);
  assert.equal(full.complete, true);
  assert.equal(full.uncompared, undefined);
  assert.equal(full.rows.length, 1203);

  const consecutive = callTraceMcp(path.resolve(transactionVerdiStopFixture, "matrix"),
    [1, 2, 3, 4, 5, 6, 7].map(maxDifferences => [tool, { ...options, maxDifferences }]), 30000);
  assert.deepEqual(consecutive.map(result => [result.rows.length,
    result.uncompared?.reference.length, result.uncompared?.candidate.length]), [
    [3, 10, 11], [4, 10, 10], [6, 9, 8], [8, 7, 6], [9, 6, 5], [10, 5, 5],
    [15, undefined, undefined],
  ]);
  assert.deepEqual(consecutive[3].rows.slice(-2).map(row => row.differences), [["payload"], ["payload"]]);
});

const transactionVerdiTimingFixture = process.env.WAVE_TEST_VCS_TRANSACTION_VERDI_TIMING;
test("native FSDB Verdi timing counts paired deltas and excludes starts outside the tolerance", {
  skip: !transactionVerdiTimingFixture,
}, () => {
  const stream = "$trans_root.tb.boundary";
  const options = {
    reference: { path: "ref/compare.fsdb", stream },
    candidate: { path: "cand/compare.fsdb", stream },
    identity: ["user_id"], fields: ["payload"], stopMode: "verdi", timingMode: "verdi",
    startToleranceFs: "2000000", endToleranceFs: "2000000",
  };
  const tool = "wave_fsdb_transaction_compare";
  const [limited, next, compared, outside, suppressed] = callTraceMcp(path.resolve(transactionVerdiTimingFixture), [
    [tool, { ...options, maxDifferences: 1 }],
    [tool, { ...options, maxDifferences: 2 }],
    [tool, options],
    [tool, { ...options, startToleranceFs: "0" }],
    [tool, { ...options, timingMode: "tolerance", maxDifferences: 1 }],
  ]);
  const rows = result => result.rows.map(({ reference, candidate, differences }) => [
    reference?.start, candidate?.start, differences,
  ]);
  const early = ["10", "8", ["start", "end"]];
  const inserted = [undefined, "21", ["missingReference"]];
  const late = ["30", "32", ["start", "end"]];
  assert.deepEqual(rows(limited), [early]);
  assert.deepEqual(limited.differenceLimit, { maximum: 1, comparedRows: 1, comparableRows: 6 });
  assert.equal(limited.rows[0].startDeltaFs, "-2000000");
  assert.equal(limited.rows[0].endDeltaFs, "-2000000");
  assert.deepEqual(rows(next), [early, inserted, late]);
  assert.equal(next.rows[2].startDeltaFs, "2000000");
  assert.deepEqual(rows(compared), [early, inserted, late, ["40", "40", ["payload"]],
    ["50", "50", []], [undefined, "60", ["missingReference"]]]);
  assert.deepEqual(rows(outside).slice(0, 5), [[undefined, "8", ["missingReference"]],
    ["10", undefined, ["missingCandidate"]], inserted, ["30", undefined, ["missingCandidate"]],
    [undefined, "32", ["missingReference"]]]);
  assert.deepEqual(rows(suppressed), [["10", "8", []], inserted, ["30", "32", []]]);
});

test("native FSDB compares same-tick recording order independently of business identity", {
  skip: !transactionVerdiTimingFixture,
}, () => {
  const stream = "$trans_root.tb.same";
  const reference = { path: "ref/compare.fsdb", stream };
  const candidate = { path: "cand/compare.fsdb", stream };
  const options = { reference, candidate, fields: ["user_id", "payload"], timingMode: "verdi", stopMode: "verdi" };
  const recorded = { ...options, associationMode: "recordingOrder" };
  const tool = "wave_fsdb_transaction_compare";
  const [full, tight, limited, reversed, keyed] = callTraceMcp(path.resolve(transactionVerdiTimingFixture), [
    [tool, recorded],
    [tool, { ...recorded, maxDifferences: 1 }],
    [tool, { ...recorded, maxDifferences: 2 }],
    [tool, { ...recorded, reference: candidate, candidate: reference, maxDifferences: 2 }],
    [tool, { ...options, identity: ["user_id"] }],
  ]);
  const userId = record => record && Number.parseInt(record.fields.user_id[1], 2);
  const rows = result => result.rows.map(({ reference, candidate, differences }) => [
    userId(reference), userId(candidate), differences,
  ]);
  const firstRows = [[undefined, 2, ["missingReference"]], [1, 99, ["user_id", "payload"]],
    [2, 1, ["user_id", "payload"]], [4, 4, ["payload"]]];
  assert.deepEqual(full.identity, []);
  assert.equal(full.associationMode, "recordingOrder");
  assert.equal(full.complete, true);
  assert.deepEqual(rows(full), [...firstRows, [5, 5, []], [6, 6, []]]);
  assert.deepEqual(rows(tight), [[1, undefined, ["missingCandidate"]], [2, 2, []],
    [undefined, 99, ["missingReference"]], [undefined, 1, ["missingReference"]], [4, 4, ["payload"]]]);
  assert.deepEqual(tight.differenceLimit, { maximum: 1, comparedRows: 5, comparableRows: 7 });
  assert.deepEqual(tight.uncompared.reference.map(userId), [5, 6]);
  assert.deepEqual(tight.uncompared.candidate.map(userId), [5, 6]);
  assert.deepEqual(rows(limited), firstRows);
  assert.deepEqual(limited.differenceLimit, { maximum: 2, comparedRows: 4, comparableRows: 6 });
  assert.deepEqual(limited.uncompared.reference.map(userId), [5, 6]);
  assert.deepEqual(limited.uncompared.candidate.map(userId), [5, 6]);
  assert.deepEqual(rows(reversed), [[2, undefined, ["missingCandidate"]], [99, 1, ["user_id", "payload"]],
    [1, 2, ["user_id", "payload"]], [4, 4, ["payload"]]]);
  assert.deepEqual(rows(keyed).slice(0, 3), [[1, 1, []], [2, 2, []], [undefined, 99, ["missingReference"]]]);
});

test("native FSDB Verdi stop uses the remaining difference budget for a competing begin-time pair", {
  skip: !transactionVerdiTimingFixture,
}, () => {
  const stream = "$trans_root.tb.window";
  const options = {
    reference: { path: "ref/compare.fsdb", stream },
    candidate: { path: "cand/compare.fsdb", stream },
    fields: ["user_id", "payload"], associationMode: "recordingOrder",
    timingMode: "verdi", stopMode: "verdi",
    startToleranceFs: "2000000", endToleranceFs: "2000000",
  };
  const tool = "wave_fsdb_transaction_compare";
  const [one, two, three, all, strict] = callTraceMcp(path.resolve(transactionVerdiTimingFixture), [
    ...[1, 2, 3, 100].map(maxDifferences => [tool, { ...options, maxDifferences }]),
    [tool, { ...options, maxDifferences: 2, stopMode: "strict" }],
  ]);
  const pairs = result => result.rows.map(({ reference, candidate }) => [reference?.start, candidate?.start]);
  const initial = ["10", "9"];
  const early = ["20", "18"];
  const late = ["20", "21"];
  const follow = ["30", "29"];
  assert.deepEqual(pairs(one), [initial, early, [undefined, "21"]]);
  assert.deepEqual(one.rows[1].differences, ["start", "user_id", "payload"]);
  assert.equal(one.differenceLimit.comparedRows, 3);
  assert.deepEqual(one.uncompared.candidate.map(record => record.start), ["29", "39", "55", "60"]);
  assert.deepEqual(pairs(two), [...pairs(one), follow]);
  assert.deepEqual(pairs(three), [initial, [undefined, "18"], late, follow]);
  assert.deepEqual(pairs(all), [...pairs(three), ["40", "39"], ["50", undefined], [undefined, "55"], ["60", "60"]]);
  assert.equal(all.complete, true);
  assert.deepEqual(pairs(strict), [initial, early]);
});

test("native FSDB Verdi timing uses the selected time and attribute fields for pairing", {
  skip: !transactionVerdiTimingFixture,
}, () => {
  const stream = "$trans_root.tb.window";
  const options = {
    reference: { path: "ref/compare.fsdb", stream }, candidate: { path: "cand/compare.fsdb", stream },
    associationMode: "recordingOrder", timingMode: "verdi", stopMode: "verdi",
    startToleranceFs: "2000000", endToleranceFs: "2000000",
  };
  const tool = "wave_fsdb_transaction_compare";
  const [times, tightTimes, begin, tightBegin] = callTraceMcp(path.resolve(transactionVerdiTimingFixture), [
    [tool, { ...options, fields: [], maxDifferences: 100 }],
    [tool, { ...options, fields: [], maxDifferences: 3 }],
    [tool, { ...options, fields: ["user_id", "payload"], compareEnd: false, maxDifferences: 100 }],
    [tool, { ...options, fields: ["user_id", "payload"], compareEnd: false, maxDifferences: 1 }],
  ]);
  const pairs = result => result.rows.map(({ reference, candidate }) => [reference?.start, candidate?.start]);
  const prefix = [["10", "9"], [undefined, "18"], ["20", "21"]];
  assert.deepEqual(pairs(times), [...prefix, [undefined, "29"], ["30", undefined], ["40", "39"],
    ["50", undefined], [undefined, "55"], ["60", "60"]]);
  assert.deepEqual(pairs(tightTimes), pairs(times).slice(0, 5));
  assert.deepEqual(pairs(begin), [...prefix, ["30", "29"], ["40", "39"],
    ["50", undefined], [undefined, "55"], ["60", "60"]]);
  assert.deepEqual(begin.rows[3].differences, ["start"]);
  assert.deepEqual(pairs(tightBegin), [["10", "9"], ["20", undefined], [undefined, "18"], [undefined, "21"]]);
});

test("native FSDB attribute-only comparison resumes pairing after an insertion in either stream", {
  skip: !transactionVerdiTimingFixture,
}, () => {
  const stream = "$trans_root.tb.window";
  const reference = { path: "ref/compare.fsdb", stream };
  const candidate = { path: "cand/compare.fsdb", stream };
  const options = {
    reference, candidate, associationMode: "recordingOrder", timingMode: "verdi", stopMode: "verdi",
    compareStart: false, compareEnd: false, fields: ["user_id", "payload"],
  };
  const tool = "wave_fsdb_transaction_compare";
  const [full, forward, reverse, end] = callTraceMcp(path.resolve(transactionVerdiTimingFixture), [
    [tool, { ...options, maxDifferences: 2 }],
    [tool, { ...options, maxDifferences: 1 }],
    [tool, { ...options, reference: candidate, candidate: reference, maxDifferences: 1 }],
    [tool, { ...options, compareEnd: true, endToleranceFs: "2000000", maxDifferences: 100 }],
  ]);
  const pairs = result => result.rows.map(({ reference, candidate, differences }) => [
    reference?.start, candidate?.start, differences,
  ]);
  const rows = [["10", "9", []], [undefined, "18", ["missingReference"]], ["20", "21", ["payload"]],
    ["30", "29", []], ["40", "39", []], ["50", "55", []], ["60", "60", []]];
  assert.equal(full.complete, true);
  assert.deepEqual(pairs(full), rows);
  assert.deepEqual(pairs(forward), rows.slice(0, 4));
  assert.deepEqual(pairs(reverse), [["9", "10", []], ["18", undefined, ["missingCandidate"]],
    ["21", "20", ["payload"]]]);
  assert.deepEqual(end.rows.map(row => row.differences), [[], ["missingReference"], ["payload"], ["end"], [], ["end"], []]);
});

test("native FSDB attribute comparison keeps same-tick runs aligned when begin time is disabled", {
  skip: !transactionVerdiTimingFixture,
}, () => {
  const stream = "$trans_root.tb.same";
  const compare = (maxDifferences, compareEnd, swap = false) => ["wave_fsdb_transaction_compare", {
    reference: { path: (swap ? "cand" : "ref") + "/compare.fsdb", stream },
    candidate: { path: (swap ? "ref" : "cand") + "/compare.fsdb", stream },
    fields: ["user_id", "payload"], associationMode: "recordingOrder",
    timingMode: "verdi", stopMode: "verdi", compareStart: false, compareEnd, maxDifferences,
  }];
  const [limited, complete, attributesOnly, reverse] = callTraceMcp(path.resolve(transactionVerdiTimingFixture), [
    compare(2, true), compare(100, true), compare(100, false), compare(3, true, true),
  ]);
  const payload = record => record && Number.parseInt(record.fields.payload[1], 2);
  const rows = result => result.rows.map(({ reference, candidate }) => [payload(reference), payload(candidate)]);
  assert.deepEqual(rows(limited), [[100, undefined], [200, 200], [undefined, 990]]);
  assert.deepEqual(limited.uncompared.reference.map(payload), [400, 500, 600]);
  assert.deepEqual(limited.uncompared.candidate.map(payload), [100, 401, 500, 600]);
  assert.deepEqual(rows(complete), [[undefined, 200], [100, 990], [200, 100], [400, 401], [500, 500], [600, 600]]);
  assert.deepEqual(rows(attributesOnly), [[undefined, 200], [undefined, 990], [100, 100], [200, undefined],
    [400, 401], [500, 500], [600, 600]]);
  assert.deepEqual(rows(reverse), [[undefined, 100], [200, 200], [990, undefined], [100, undefined], [401, 400]]);
  assert.equal(complete.complete, true);
  assert.equal(limited.complete, false);
});

test("native FSDB end-and-attribute stopping preserves the scanned window at an insertion", {
  skip: !transactionVerdiTimingFixture,
}, () => {
  const stream = "$trans_root.tb.window";
  const options = {
    reference: { path: "ref/compare.fsdb", stream }, candidate: { path: "cand/compare.fsdb", stream },
    fields: ["user_id", "payload"], associationMode: "recordingOrder", timingMode: "verdi",
    compareStart: false, compareEnd: true,
  };
  const compare = (tolerance, maxDifferences, stopMode = "verdi") => ["wave_fsdb_transaction_compare", {
    ...options, endToleranceFs: String(tolerance * 1000000), maxDifferences, stopMode,
  }];
  const [exactOne, exactTwo, exactThree, narrow, narrowAll, wide, strict] =
    callTraceMcp(path.resolve(transactionVerdiTimingFixture), [
      compare(0, 1), compare(0, 2), compare(0, 3), compare(2, 1), compare(2, 2), compare(5, 1),
      compare(0, 1, "strict"),
    ]);
  const starts = result => result.rows.map(({ reference, candidate }) => [reference?.start, candidate?.start]);
  assert.deepEqual(starts(exactOne), [["10", "9"], ["20", "18"]]);
  assert.deepEqual(exactOne.rows[1].differences, ["user_id", "payload"]);
  assert.equal(exactOne.differenceLimit.maximum, 1);
  assert.deepEqual(exactOne.uncompared.candidate.map(record => record.start), ["21", "29", "39", "55", "60"]);
  assert.deepEqual(starts(exactTwo), [["10", "9"], [undefined, "18"], ["20", "21"], ["30", "29"], ["40", "39"]]);
  assert.deepEqual(starts(exactThree), [...starts(exactTwo), ["50", "55"]]);
  assert.deepEqual(starts(narrow), starts(exactTwo).slice(0, 4));
  assert.deepEqual(starts(narrowAll), [...starts(exactThree), ["60", "60"]]);
  assert.equal(narrowAll.complete, true);
  assert.deepEqual(starts(wide), starts(narrow));
  assert.deepEqual(wide.rows[3].differences, []);
  assert.deepEqual(starts(strict), starts(exactOne).slice(0, 1));
  const swapped = { ...options, reference: options.candidate, candidate: options.reference };
  const boundary = "$trans_root.tb.boundary";
  const [displaced, recovered] = callTraceMcp(path.resolve(transactionVerdiTimingFixture), [
    ["wave_fsdb_transaction_compare", { ...swapped, maxDifferences: 1, stopMode: "verdi", endToleranceFs: "0" }],
    ["wave_fsdb_transaction_compare", { ...options,
      reference: { ...options.reference, stream: boundary }, candidate: { ...options.candidate, stream: boundary },
      maxDifferences: 2, stopMode: "verdi", endToleranceFs: "0" }],
  ]);
  assert.deepEqual(starts(displaced), [["9", "10"], ["18", undefined], ["21", "20"]]);
  assert.deepEqual(displaced.uncompared.reference.map(record => record.start), ["29", "39", "55", "60"]);
  assert.deepEqual(displaced.uncompared.candidate.map(record => record.start), ["30", "40", "50", "60"]);
  assert.deepEqual(starts(recovered), [["10", "8"], [undefined, "21"], ["30", "32"], ["40", "40"], ["50", "50"]]);
  assert.deepEqual(recovered.uncompared.candidate.map(record => record.start), ["60"]);
});

test("native FSDB begin-time-only mode keeps exact pairs and orders unmatched start windows", {
  skip: !transactionVerdiTimingFixture,
}, () => {
  const stream = "$trans_root.tb.window";
  const compare = (limit, tolerance, swap = false, stopMode = "verdi") => ["wave_fsdb_transaction_compare", {
    reference: { path: (swap ? "cand" : "ref") + "/compare.fsdb", stream },
    candidate: { path: (swap ? "ref" : "cand") + "/compare.fsdb", stream },
    fields: [], associationMode: "recordingOrder", timingMode: "verdi", stopMode,
    compareStart: true, compareEnd: false, startToleranceFs: String(tolerance * 1000000), maxDifferences: limit,
  }];
  const [full, wider, one, two, reversed, strict, three, reverseFour] = callTraceMcp(path.resolve(transactionVerdiTimingFixture), [
    compare(100, 2), compare(100, 5), compare(1, 2), compare(2, 2), compare(1, 2, true),
    compare(1, 2, false, "strict"), compare(3, 2), compare(4, 3, true),
  ]);
  const starts = result => result.rows.map(({ reference, candidate }) => [reference?.start, candidate?.start]);
  const prefix = [[undefined, "9"], ["10", undefined], [undefined, "18"], [undefined, "21"], ["20", undefined],
    [undefined, "29"], ["30", undefined], [undefined, "39"], ["40", undefined]];
  assert.deepEqual(starts(full), [...prefix, ["50", undefined], [undefined, "55"], ["60", "60"]]);
  assert.deepEqual(starts(wider), [...prefix, [undefined, "55"], ["50", undefined], ["60", "60"]]);
  assert.deepEqual(starts(one), [["10", undefined], [undefined, "9"], ["20", undefined], [undefined, "18"], [undefined, "21"]]);
  assert.deepEqual(starts(two), [[undefined, "9"], ["10", undefined], [undefined, "18"], ["20", undefined], [undefined, "21"]]);
  assert.deepEqual(starts(reversed), [["9", undefined], [undefined, "10"], ["18", undefined], [undefined, "20"]]);
  assert.deepEqual(starts(strict), [[undefined, "9"]]);
  assert.deepEqual(starts(three), [[undefined, "9"], ["10", undefined], ["20", undefined],
    [undefined, "18"], [undefined, "21"], ["30", undefined], [undefined, "29"]]);
  assert.deepEqual(starts(reverseFour), [[undefined, "10"], ["9", undefined], [undefined, "20"],
    ["18", undefined], ["21", undefined], [undefined, "30"], ["29", undefined]]);
  assert.deepEqual(three.uncompared.reference.map(record => record.start), ["40", "50", "60"]);
  assert.deepEqual(three.uncompared.candidate.map(record => record.start), ["39", "55", "60"]);
  assert.equal(full.complete, true);
  assert.equal(one.complete, false);
  assert.deepEqual(one.uncompared.reference.map(record => record.start), ["30", "40", "50", "60"]);
  assert.deepEqual(one.uncompared.candidate.map(record => record.start), ["29", "39", "55", "60"]);
});

test("native FSDB end-time-only mode pairs by end tolerance and retains unmatched records", {
  skip: !transactionVerdiTimingFixture,
}, () => {
  const stream = "$trans_root.tb.window";
  const options = {
    reference: { path: "ref/compare.fsdb", stream }, candidate: { path: "cand/compare.fsdb", stream },
    associationMode: "recordingOrder", timingMode: "verdi", stopMode: "verdi",
    compareStart: false, compareEnd: true, fields: [],
  };
  const tool = "wave_fsdb_transaction_compare";
  const [exact, pairs, all, limited, reverse, reverseStrict, tight, nextWindow, reverseTight, reverseAll] =
    callTraceMcp(path.resolve(transactionVerdiTimingFixture), [
    [tool, { ...options, endToleranceFs: "0", maxDifferences: 1 }],
    [tool, { ...options, endToleranceFs: "2000000", maxDifferences: 100 }],
    [tool, { ...options, endToleranceFs: "5000000", maxDifferences: 1 }],
    [tool, { ...options, endToleranceFs: "5000000", maxDifferences: 1, stopMode: "strict" }],
    ...["verdi", "strict"].map(stopMode => [tool, {
      ...options, reference: options.candidate, candidate: options.reference,
      endToleranceFs: "5000000", maxDifferences: 1, stopMode,
    }]),
    ...[1, 4].map(maxDifferences => [tool, { ...options, endToleranceFs: "2000000", maxDifferences }]),
    ...[3, 5].map(maxDifferences => [tool, {
      ...options, reference: options.candidate, candidate: options.reference,
      endToleranceFs: "2000000", maxDifferences,
    }]),
  ]);
  const starts = result => result.rows.map(({ reference, candidate }) => [reference?.start, candidate?.start]);
  assert.deepEqual(starts(exact), [[undefined, "9"], ["10", undefined], ["20", "18"]]);
  assert.equal(exact.complete, false);
  assert.deepEqual(starts(pairs), [["10", "9"], [undefined, "18"], ["20", "21"], [undefined, "29"],
    ["30", undefined], ["40", "39"], [undefined, "55"], ["50", undefined], ["60", "60"]]);
  assert.deepEqual(starts(all), [["10", "9"], [undefined, "18"], ["20", "21"], ["30", "29"],
    ["40", "39"], ["50", "55"], ["60", "60"]]);
  assert.equal(all.complete, true);
  assert.deepEqual(all.rows[3].differences, []);
  assert.equal(all.rows[3].endDeltaFs, "-5000000");
  assert.deepEqual(starts(limited), starts(all).slice(0, 2));
  assert.equal(limited.complete, false);
  assert.deepEqual(starts(reverse), [["9", "10"], ["18", undefined], ["21", "20"], ["29", "30"],
    ["39", "40"], ["55", "50"], ["60", "60"]]);
  assert.equal(reverse.complete, true);
  assert.deepEqual(starts(reverseStrict), starts(reverse).slice(0, 2));
  assert.equal(reverseStrict.complete, false);
  assert.deepEqual(starts(tight), [["10", "9"], [undefined, "18"], ["20", "21"],
    ["30", undefined], [undefined, "29"], ["40", "39"]]);
  assert.deepEqual(tight.uncompared.reference.map(record => record.start), ["50", "60"]);
  assert.deepEqual(tight.uncompared.candidate.map(record => record.start), ["55", "60"]);
  assert.deepEqual(starts(nextWindow), [...starts(tight), ["50", undefined], [undefined, "55"], ["60", "60"]]);
  assert.equal(nextWindow.complete, true);
  assert.deepEqual(starts(reverseTight), [["9", "10"], ["18", "20"], [undefined, "30"],
    ["21", undefined], ["29", undefined], ["39", "40"], [undefined, "50"], ["55", undefined]]);
  assert.deepEqual(starts(reverseAll), [...starts(reverseTight), ["60", "60"]]);
  assert.equal(reverseAll.complete, true);
});

test("native FSDB end-time stopping recovers from a longer leading gap", {
  skip: !transactionVerdiTimingFixture,
}, () => {
  const stream = "$trans_root.tb.boundary";
  const reference = { path: "ref/compare.fsdb", stream };
  const candidate = { path: "cand/compare.fsdb", stream };
  const compare = (maxDifferences, swapped = false) => ["wave_fsdb_transaction_compare", {
    reference: swapped ? candidate : reference, candidate: swapped ? reference : candidate,
    associationMode: "recordingOrder", timingMode: "verdi", stopMode: "verdi",
    compareStart: false, compareEnd: true, fields: [], endToleranceFs: "1000000", maxDifferences,
  }];
  const [limited, complete, reverseLimited, reverseRecovery] = callTraceMcp(path.resolve(transactionVerdiTimingFixture), [
    compare(2), compare(5), compare(3, true), compare(4, true),
  ]);
  const starts = result => result.rows.map(({ reference, candidate }) => [reference?.start, candidate?.start]);
  assert.deepEqual(starts(limited), [[undefined, "8"], [undefined, "21"], ["10", undefined], [undefined, "32"],
    ["30", undefined], ["40", "40"]]);
  assert.deepEqual(limited.uncompared.reference.map(record => record.start), ["50"]);
  assert.deepEqual(limited.uncompared.candidate.map(record => record.start), ["50", "60"]);
  assert.deepEqual(starts(complete), [[undefined, "8"], [undefined, "21"], [undefined, "32"], ["10", undefined],
    ["30", undefined], ["40", "40"], ["50", "50"], [undefined, "60"]]);
  assert.equal(complete.complete, true);
  assert.deepEqual(starts(reverseLimited), [[undefined, "10"]]);
  assert.deepEqual(starts(reverseRecovery), [[undefined, "10"], [undefined, "30"], ["8", undefined],
    ["21", undefined], ["32", undefined], ["40", "40"]]);
});

const endRecoveryFixture = process.env.WAVE_TEST_VCS_TRANSACTION_END_RECOVERY;
test("native FSDB end-time stopping finishes the recovery pair before leaving later rows uncompared", {
  skip: !endRecoveryFixture,
}, () => {
  const compare = (name, maxDifferences, swapped = false) => ["wave_fsdb_transaction_compare", {
    reference: { path: swapped ? "cand/compare.fsdb" : "ref/compare.fsdb", stream: `$trans_root.tb.${name}` },
    candidate: { path: swapped ? "ref/compare.fsdb" : "cand/compare.fsdb", stream: `$trans_root.tb.${name}` },
    associationMode: "recordingOrder", timingMode: "verdi", stopMode: "verdi",
    compareStart: false, compareEnd: true, fields: [], endToleranceFs: "1000000", maxDifferences,
  }];
  const [stopAtFirst, stopAtSecond, complete, early, long, reverse] = callTraceMcp(path.resolve(endRecoveryFixture), [
    compare("after", 1), compare("after", 2), compare("after", 3),
    compare("early", 1), compare("threebyfour", 4), compare("threebyfour", 6, true),
  ]);
  const starts = result => result.rows.map(({ reference, candidate }) => [reference?.start, candidate?.start]);
  const recovered = [["11", undefined], ["31", "32"], [undefined, "36"], [undefined, "38"], ["41", "41"]];
  for (const limited of [stopAtFirst, stopAtSecond]) {
    assert.deepEqual(starts(limited), recovered);
    assert.deepEqual(limited.uncompared.reference.map(record => record.start), ["50"]);
    assert.deepEqual(limited.uncompared.candidate.map(record => record.start), ["50", "61"]);
    assert.equal(limited.complete, false);
  }
  assert.deepEqual(starts(complete), [...recovered, ["50", "50"], [undefined, "61"]]);
  assert.equal(complete.complete, true);
  assert.deepEqual(starts(early), [[undefined, "8"], ["11", undefined], [undefined, "20"], ["31", "32"]]);
  assert.deepEqual(starts(long), [[undefined, "6"], [undefined, "17"], ["11", undefined],
    [undefined, "29"], ["21", undefined], [undefined, "36"], ["31", undefined], ["41", "41"]]);
  assert.deepEqual(starts(reverse), [[undefined, "11"], [undefined, "21"], ["6", undefined],
    [undefined, "31"], ["17", undefined], ["29", undefined], ["36", undefined], ["41", "41"]]);
});

test("native FSDB end-time stopping preserves all unexamined records when Verdi shows an empty table", {
  skip: !endRecoveryFixture,
}, () => {
  const compare = (name, maxDifferences, stopMode = "verdi") => ["wave_fsdb_transaction_compare", {
    reference: { path: "ref/compare.fsdb", stream: `$trans_root.tb.${name}` },
    candidate: { path: "cand/compare.fsdb", stream: `$trans_root.tb.${name}` },
    associationMode: "recordingOrder", timingMode: "verdi", stopMode,
    compareStart: false, compareEnd: true, fields: [], endToleranceFs: "2000000", maxDifferences,
  }];
  const [empty, resumed, noTail, doubleGap, partialGap, strict] = callTraceMcp(path.resolve(endRecoveryFixture), [
    compare("referencegaptail", 1), compare("referencegaptail", 2), compare("referencegap", 1),
    compare("referencegapdouble", 2), compare("referencegapdouble", 1), compare("referencegaptail", 1, "strict"),
  ]);
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.differenceLimit, { maximum: 1, comparedRows: 0, comparableRows: 6 });
  assert.deepEqual(empty.uncompared.reference.map(record => record.start), ["9", "21", "33", "41", "50", "61"]);
  assert.deepEqual(empty.uncompared.candidate.map(record => record.start), ["11", "31", "41", "50"]);
  assert.equal(empty.complete, false);
  assert.deepEqual(doubleGap.rows, []);
  assert.equal(doubleGap.uncompared.reference.length, 7);
  assert.equal(doubleGap.uncompared.candidate.length, 4);
  assert.deepEqual(partialGap.rows.map(({ reference, candidate }) => [reference?.start, candidate?.start]),
    [["9", "11"], [undefined, "31"]]);
  assert.deepEqual(partialGap.uncompared.reference.map(record => record.start), ["18", "21", "33", "41", "50", "61"]);
  assert.deepEqual(partialGap.uncompared.candidate.map(record => record.start), ["41", "50"]);
  assert.equal(partialGap.complete, false);
  assert.equal(resumed.complete, true);
  assert.deepEqual(resumed.rows.at(-1).differences, ["missingCandidate"]);
  assert.equal(noTail.complete, true);
  assert.deepEqual(noTail.rows.map(row => row.differences), [[], ["missingCandidate"], [], [], []]);
  assert.deepEqual(strict.rows.map(row => row.differences), [[], ["missingCandidate"]]);
});

test("native FSDB end-time comparison selects later eligible reference records when the budget covers the gap", {
  skip: !endRecoveryFixture,
}, () => {
  const compare = (name, maxDifferences, stopMode = "verdi", reverse = false) => ["wave_fsdb_transaction_compare", {
    reference: { path: reverse ? "cand/compare.fsdb" : "ref/compare.fsdb", stream: `$trans_root.tb.${name}` },
    candidate: { path: reverse ? "ref/compare.fsdb" : "cand/compare.fsdb", stream: `$trans_root.tb.${name}` },
    associationMode: "recordingOrder", timingMode: "verdi", stopMode,
    compareStart: false, compareEnd: true, fields: [], endToleranceFs: "2000000", maxDifferences,
  }];
  const [partial, empty, complete, noTail, adjacentEmpty, adjacent, strict, reversePrefix, crossForward,
    crossLimited, crossComplete, terminalLimited, terminalComplete] =
    callTraceMcp(path.resolve(endRecoveryFixture), [
      compare("competitive", 2), compare("competitive", 3), compare("competitive", 4),
      compare("competitivenotail", 3), compare("competitiveadjacent", 3), compare("competitiveadjacent", 4),
      compare("competitive", 4, "strict"),
      compare("competitive", 2, "verdi", true), compare("competitivecross", 4),
      compare("competitivecross", 3, "verdi", true), compare("competitivecross", 4, "verdi", true),
      compare("competitiveterminal", 4, "verdi", true), compare("competitiveterminal", 5, "verdi", true),
    ]);
  const ends = result => result.rows.map(({ reference, candidate }) => [reference?.end, candidate?.end]);
  assert.deepEqual(ends(partial), [["10", "12"], [undefined, "32"]]);
  assert.deepEqual(ends(empty), []);
  assert.deepEqual(ends(complete),
    [["10", undefined], ["14", "12"], ["18", undefined], ["22", undefined],
      ["34", "32"], ["42", "42"], ["51", "51"], ["62", undefined]]);
  assert.deepEqual(ends(noTail),
    [["12", undefined], ["14", "12"], ["18", undefined], ["22", undefined], ["34", "32"], ["42", "42"], ["51", "51"]]);
  assert.deepEqual(ends(adjacentEmpty), []);
  assert.deepEqual(ends(adjacent).slice(0, 3), [["10", undefined], ["12", "11"], ["14", "13"]]);
  for (const result of [complete, noTail, adjacent]) assert.equal(result.complete, true);
  assert.deepEqual(ends(strict)[0], ["10", "12"]);
  assert.deepEqual(ends(reversePrefix), [[undefined, "10"], ["12", "14"]]);
  assert.deepEqual(reversePrefix.uncompared.reference.map(record => record.end), ["32", "42", "51"]);
  assert.deepEqual(ends(crossForward).slice(0, 4), [[undefined, "4"], ["4", "6"], ["10", undefined], ["14", "12"]]);
  assert.deepEqual(ends(crossLimited).slice(0, 4), [["4", "4"], [undefined, "10"], ["6", undefined], ["12", "14"]]);
  assert.deepEqual(crossLimited.uncompared.reference.map(record => record.end), ["51"]);
  assert.deepEqual(crossLimited.uncompared.candidate.map(record => record.end), ["51", "62"]);
  assert.equal(crossComplete.complete, true);
  assert.deepEqual(ends(terminalLimited).slice(3, 6), [[undefined, "46"], ["50", "49"], [undefined, "51"]]);
  assert.deepEqual(ends(terminalComplete).slice(3, 6), [[undefined, "46"], [undefined, "49"], ["50", "51"]]);
});

const endBoundariesFixture = process.env.WAVE_TEST_VCS_TRANSACTION_END_BOUNDARIES;
test("native FSDB exact end-time stopping retains the rows compared before resynchronizing", {
  skip: !endBoundariesFixture,
}, () => {
  const stream = "$trans_root.tb.stopgap";
  const options = {
    reference: { path: "ref/compare.fsdb", stream }, candidate: { path: "cand/compare.fsdb", stream },
    associationMode: "recordingOrder", timingMode: "verdi", stopMode: "verdi",
    compareStart: false, compareEnd: true, fields: [],
  };
  const [limited, resumed, complete, reverse, strict] = callTraceMcp(path.resolve(endBoundariesFixture), [
    ...[2, 3, 4].map(maxDifferences => ["wave_fsdb_transaction_compare", { ...options, maxDifferences }]),
    ["wave_fsdb_transaction_compare", {
      ...options, reference: options.candidate, candidate: options.reference, maxDifferences: 3,
    }],
    ["wave_fsdb_transaction_compare", { ...options, stopMode: "strict", maxDifferences: 2 }],
  ]);
  const starts = result => result.rows.map(({ reference, candidate }) => [reference?.start, candidate?.start]);
  assert.deepEqual(starts(limited), [["1", "2"], [undefined, "7"], ["6", undefined]]);
  assert.deepEqual(limited.uncompared.reference.map(record => record.start), ["8", "30", "42"]);
  assert.deepEqual(limited.uncompared.candidate.map(record => record.start), ["9", "31", "41"]);
  assert.deepEqual(starts(resumed), [...starts(limited), [undefined, "9"], ["8", undefined], ["30", "31"]]);
  assert.deepEqual(resumed.uncompared.reference.map(record => record.start), ["42"]);
  assert.deepEqual(resumed.uncompared.candidate.map(record => record.start), ["41"]);
  assert.deepEqual(starts(complete), [["1", "2"], [undefined, "7"], [undefined, "9"],
    ["6", undefined], ["8", undefined], ["30", "31"], ["42", "41"]]);
  assert.equal(complete.complete, true);
  assert.deepEqual(starts(reverse), [["2", "1"], [undefined, "6"], ["7", undefined],
    [undefined, "8"], ["9", undefined], ["31", "30"]]);
  assert.deepEqual(starts(strict), starts(complete).slice(0, 3));
});

test("native FSDB end-time comparison handles nested, repeated and unfinished transactions", {
  skip: !endBoundariesFixture,
}, () => {
  const compare = (name, tolerance, maxDifferences, swap = false, stopMode = "verdi", candidate = "cand") => {
    const stream = "$trans_root.tb." + name;
    return ["wave_fsdb_transaction_compare", {
      reference: { path: (swap ? candidate : "ref") + "/compare.fsdb", stream },
      candidate: { path: (swap ? "ref" : candidate) + "/compare.fsdb", stream },
      associationMode: "recordingOrder", timingMode: "verdi", stopMode,
      compareStart: false, compareEnd: true, fields: [],
      endToleranceFs: String(tolerance * 1000000), maxDifferences,
    }];
  };
  const [nestedExact, nestedLimited, reordered, swapped, sameEnd, shorter, open, openLimited, oneOpen, strict,
    differentEnds, longCapture, mixed] =
    callTraceMcp(path.resolve(endBoundariesFixture), [
      compare("nested", 0, 100), compare("nested", 1, 1),
      compare("reordered", 1, 100), compare("reordered", 1, 100, true),
      compare("sameend", 0, 1), compare("shorter", 0, 1),
      compare("open", 1, 1), compare("open", 0, 1),
      compare("openone", 1, 2), compare("sameend", 0, 1, false, "strict"),
      compare("open", 1, 100, false, "verdi", "long"),
      compare("open", 10, 100, false, "verdi", "long"),
      compare("openone", 1, 100, false, "verdi", "mixed"),
    ]);
  const starts = result => result.rows.map(({ reference, candidate }) => [reference?.start, candidate?.start]);
  assert.deepEqual(starts(nestedExact), [[undefined, "6"], [undefined, "11"], [undefined, "22"],
    ["5", undefined], ["10", undefined], ["20", undefined], ["42", "44"]]);
  assert.deepEqual(starts(nestedLimited), [["5", "6"], ["10", "11"], [undefined, "22"],
    ["20", undefined], ["42", "44"]]);
  assert.deepEqual(starts(reordered), [[undefined, "6"], ["5", "8"], ["10", undefined], ["20", "21"], ["42", "44"]]);
  assert.deepEqual(starts(swapped), [[undefined, "5"], ["6", "10"], ["8", undefined], ["21", "20"], ["44", "42"]]);
  assert.deepEqual(starts(sameEnd), [[undefined, "4"], ["8", "7"], ["9", "10"], ["25", "24"], ["42", "41"]]);
  assert.deepEqual(starts(shorter), [["8", undefined], ["9", "7"], ["10", "11"], ["25", "24"], ["42", "41"]]);
  assert.deepEqual(starts(open), [["5", "6"], ["10", "11"], ["25", "24"], ["42", "41"]]);
  assert.equal(open.rows[0].reference.end, null);
  assert.equal(open.rows[0].candidate.end, null);
  assert.deepEqual(open.rows[0].differences, []);
  assert.deepEqual(starts(openLimited), [["5", "6"], [undefined, "11"], ["10", undefined], ["25", "24"]]);
  assert.deepEqual(openLimited.uncompared.reference.map(record => record.start), ["42"]);
  assert.deepEqual(openLimited.uncompared.candidate.map(record => record.start), ["41"]);
  assert.deepEqual(starts(oneOpen), [[undefined, "6"], ["5", undefined], ["10", "11"], ["25", "24"], ["42", "41"]]);
  assert.deepEqual(starts(strict), [[undefined, "4"]]);
  assert.deepEqual(starts(differentEnds), [[undefined, "6"], ["5", undefined], ["10", "11"], ["25", "24"], ["42", "41"]]);
  assert.deepEqual(starts(longCapture), starts(open));
  assert.equal(longCapture.rows[0].endDeltaFs, "10000000");
  assert.equal(longCapture.rows[0].candidate.end, null);
  assert.deepEqual(starts(mixed), starts(open));
  assert.equal(mixed.rows[0].reference.end, null);
  assert.equal(mixed.rows[0].candidate.end, "49");
  assert.equal(mixed.rows[0].endDeltaFs, "-1000000");
  assert.ok([nestedExact, nestedLimited, reordered, swapped, sameEnd, shorter, open, oneOpen,
    differentEnds, longCapture, mixed].every(result => result.complete));
  assert.equal(strict.complete, false);
});

const sameTickAnchorFixture = process.env.WAVE_TEST_VCS_TRANSACTION_SAME_TICK_ANCHORS;
test("native FSDB retains same-tick prefix matches and completes one pair after exhausting the limit", {
  skip: !sameTickAnchorFixture,
}, () => {
  const request = (name, candidate, maxDifferences) => {
    const stream = "$trans_root.tb." + name;
    return ["wave_fsdb_transaction_compare", {
      reference: { path: "ref/compare.fsdb", stream }, candidate: { path: candidate + "/compare.fsdb", stream },
      fields: ["user_id", "payload"], associationMode: "recordingOrder",
      timingMode: "verdi", stopMode: "verdi", maxDifferences,
    }];
  };
  const [prefix, stopped] = callTraceMcp(path.resolve(sameTickAnchorFixture), [
    request("prefix", "cand", 100), request("earlymatch", "prior", 1),
  ]);
  const payload = record => record && Number.parseInt(record.fields.payload[1], 2);
  const rows = result => result.rows.map(({ reference, candidate }) => [payload(reference), payload(candidate)]);
  assert.deepEqual(rows(prefix), [[40, 40], [100, 100], [200, 200], [undefined, 990], [700, 701], [500, 500], [600, 600]]);
  assert.equal(prefix.complete, true);
  assert.deepEqual(rows(stopped), [[40, 41], [100, 200], [undefined, 990], [undefined, 100]]);
  assert.deepEqual(stopped.differenceLimit, { maximum: 1, comparedRows: 4, comparableRows: 8 });
  assert.deepEqual(stopped.uncompared.reference.map(payload), [200, 700, 500, 600]);
  assert.deepEqual(stopped.uncompared.candidate.map(payload), [701, 500, 600]);
});

const sameTickMultiplicityFixture = process.env.WAVE_TEST_VCS_TRANSACTION_MULTIPLICITY;
test("native FSDB Verdi timing reports the surplus of indistinguishable same-tick transactions", {
  skip: !sameTickMultiplicityFixture,
}, () => {
  const stream = "$trans_root.tb.requests";
  const options = {
    identity: ["user_id"], fields: ["payload"], timingMode: "verdi", stopMode: "verdi",
  };
  const call = (reference, candidate, maxDifferences, extra) => ["wave_fsdb_transaction_compare", {
    ...options, reference: { path: reference + "/compare.fsdb", stream },
    candidate: { path: candidate + "/compare.fsdb", stream }, maxDifferences, ...extra,
  }];
  const [forward, reverse, double, strict, distinguished] = callTraceMcp(path.resolve(sameTickMultiplicityFixture), [
    call("ref2", "cand3", 1),
    call("ref3", "cand2", 1, { startToleranceFs: "2000000", endToleranceFs: "2000000" }),
    call("ref2", "cand4", 2),
    call("ref2", "cand3", 1, { stopMode: "strict" }),
    call("ref2", "cand-distinct", 100),
  ], 30000);
  const rows = result => result.rows.map(({ reference, candidate, differences }) => [
    reference?.native.id, candidate?.native.id, differences,
  ]);
  assert.deepEqual(rows(forward), [[undefined, "0", ["missingReference"]], ["0", "1", []],
    ["1", "2", []], ["4", "6", ["payload"]]]);
  assert.deepEqual(rows(reverse), [["0", undefined, ["missingCandidate"]], ["1", "0", []],
    ["2", "1", []], ["6", "4", ["payload"]]]);
  assert.deepEqual(rows(double), [[undefined, "0", ["missingReference"]], [undefined, "1", ["missingReference"]],
    ["0", "2", []], ["1", "3", []], ["4", "8", ["payload"]]]);
  assert.deepEqual(rows(strict), rows(forward).slice(0, 1));
  for (const result of [forward, reverse, double]) {
    assert.deepEqual(result.gaps, []);
    assert.deepEqual(result.uncompared.reference.map(record => record.start), ["30", "40"]);
    assert.deepEqual(result.uncompared.candidate.map(record => record.start), ["30", "40"]);
  }
  const distinct = distinguished.rows.find(row => row.candidate?.native.id === "0");
  assert.ok(distinct.differences.length);
});

const transactionCaseFixture = process.env.WAVE_TEST_VCS_TRANSACTION_CASE;
const multiRelationFixture = process.env.WAVE_TEST_VCS_TRANSACTION_MULTI_RELATION;
test("native FSDB compares unordered related endpoints with duplicates and reads endpoints outside the limited scan", {
  skip: !multiRelationFixture,
}, () => {
  const stream = "$trans_root.tb.requests";
  const tags = "$trans_root.tb.tags";
  const options = {
    reference: { path: "ref/compare.fsdb", stream },
    candidate: { path: "cand/compare.fsdb", stream },
    identity: ["user_id"], fields: [],
    relationIdentity: {
      name: "parent-child", direction: "master", referenceStream: tags,
      candidateStream: tags, attributes: ["tag_key"],
    },
  };
  const tool = "wave_fsdb_transaction_compare";
  const [compared, recovered, incomplete] = callTraceMcp(path.resolve(multiRelationFixture), [
    [tool, options],
    [tool, { ...options, limit: 2,
      reference: { ...options.reference, start: "8", end: "9" },
      candidate: { ...options.candidate, start: "15", end: "16" } }],
    [tool, { ...options, candidate: { ...options.candidate, path: "incomplete/compare.fsdb" } }],
  ], 30000);
  assert.equal(compared.complete, true);
  assert.deepEqual(compared.rows.map(row => [
    row.reference?.start, row.candidate?.start, row.differences,
  ]), [
    ["3", "5", ["start", "end"]],
    ["8", "15", ["start", "end"]],
    [undefined, "10", ["missingReference"]],
  ]);
  const keys = record => record.relatedRecords.map(({ endpoint }) =>
    Number.parseInt(endpoint.attributes.find(attr => attr.name === "tag_key").value, 2));
  assert.deepEqual(keys(compared.rows[0].reference), [101, 101]);
  assert.deepEqual(keys(compared.rows[1].reference), [202, 303]);
  assert.deepEqual(keys(compared.rows[1].candidate), [303, 202]);
  assert.equal(recovered.complete, true);
  assert.deepEqual(recovered.rows.map(row => [keys(row.reference), keys(row.candidate)]),
    [[[202, 303], [303, 202]]]);
  assert.equal(incomplete.complete, false);
  assert.deepEqual(incomplete.unresolvedRelations.candidate, [
    { id: "16", reason: "missingAttribute", endpointIds: ["17", "21"] },
  ]);
  assert.deepEqual(incomplete.rows[1].differences, ["unresolvedRelationIdentity"]);
});

test("native FSDB text case applies to comparison and identities while preserving recorded values", {
  skip: !transactionCaseFixture,
}, () => {
  const stream = "$trans_root.tb.messages";
  const options = {
    reference: { path: "ref/compare.fsdb", stream },
    candidate: { path: "cand/compare.fsdb", stream },
    identity: ["$label"], fields: ["$label", "status"],
    compareStart: false, compareEnd: false,
  };
  const tool = "wave_fsdb_transaction_compare";
  const [sensitive, folded, attribute] = callTraceMcp(path.resolve(transactionCaseFixture), [
    [tool, options],
    [tool, { ...options, caseSensitive: false }],
    [tool, { ...options, identity: ["status"], caseSensitive: false }],
  ]);
  assert.deepEqual(sensitive.rows.map(row => row.differences), [["missingCandidate"], ["missingReference"]]);
  assert.deepEqual(folded.rows.map(row => row.differences), [[]]);
  assert.deepEqual(attribute.rows.map(row => row.differences), [[]]);
  assert.deepEqual(folded.rows[0].reference.fields.status, ["text", "Ready"]);
  assert.deepEqual(folded.rows[0].candidate.fields.status, ["text", "READY"]);
});

test("native FSDB retains recorded begin and end transaction frames in SDK order", {
  skip: !transactionStackFixture,
}, () => {
  const [recording] = callTraceMcp(path.resolve(transactionStackFixture), [
    ["wave_events", { path: "novas.fsdb", kind: "transaction" }],
  ]);
  const frames = (stream, label) => recording.events.find(({ nativeTransaction }) =>
    nativeTransaction.stream === stream && nativeTransaction.label === label).nativeTransaction.callStacks;
  const explicit = frames("$trans_root.uvm.driver.requests", "TL-UL request");
  assert.deepEqual(explicit.begin.map(({ index, line }) => [index, line]),
    [[0, 61], [1, 123], [2, 123], [3, 122], [4, 93]]);
  assert.ok(explicit.begin.every(({ file }) => path.basename(file) === "vcs_uvm_transactions_tb.sv"));
  const automatic = frames("$trans_root.sequencer", "transfer");
  assert.equal(path.basename(automatic.begin[0].file), "uvm_verdi_pli.svh");
  assert.equal(automatic.begin.length, 15);
  const group = frames("$trans_root.uvm.sequencer.request_sequence", "request_sequence");
  assert.deepEqual(group.end.map(({ index, line }) => [index, line]), [[0, 118], [1, 93]]);
  assert.equal(group.begin, undefined);
  assert.equal(recording.invalid, 0);
});

test("native FSDB resolves a transaction relation outside the selected stream by ID", {
  skip: !transactionStackFixture,
}, () => {
  const file = { path: "novas.fsdb", kind: "transaction" };
  const [window, request, group] = callTraceMcp(path.resolve(transactionStackFixture), [
    ["wave_events", { ...file, stream: "$trans_root.uvm.driver.requests", start: "5", end: "7" }],
    ["wave_events", { ...file, transactionId: "4" }],
    ["wave_events", { ...file, transactionId: "0" }],
  ]);
  assert.deepEqual(window.events.map(({ nativeTransaction }) => nativeTransaction.id), ["4"]);
  assert.deepEqual(request.events[0].nativeTransaction, window.events[0].nativeTransaction);
  assert.deepEqual(request.relations, window.relations);
  assert.equal(group.coverage.visitedTransactions, 1);
  assert.deepEqual(group.relations, [{ name: "parent-child", master: "0", slave: "4" }]);
  assert.equal(group.events[0].nativeTransaction.callStacks.end[0].line, 118);
});

test("native FSDB reads several transaction IDs together and reports missing IDs", {
  skip: !transactionStackFixture,
}, () => {
  const file = { path: "novas.fsdb", kind: "transaction" };
  const [batch, group, request, missing, limited] = callTraceMcp(path.resolve(transactionStackFixture), [
    ["wave_events", { ...file, transactionIds: ["4", "0"] }],
    ["wave_events", { ...file, transactionId: "0" }],
    ["wave_events", { ...file, transactionId: "4" }],
    ["wave_events", { ...file, transactionIds: ["32767", "4", "32768"] }],
    ["wave_events", { ...file, transactionIds: ["4", "0"], limit: 1 }],
  ]);
  assert.equal(batch.idBatchApplied, true);
  assert.deepEqual(batch.missingTransactionIds, []);
  assert.equal(batch.coverage.visitedTransactions, 2);
  const records = new Map(batch.events.map(({ nativeTransaction }) => [nativeTransaction.id, nativeTransaction]));
  assert.deepEqual(records.get("0"), group.events[0].nativeTransaction);
  assert.deepEqual(records.get("4"), request.events[0].nativeTransaction);
  assert.deepEqual(batch.relations, request.relations);
  assert.deepEqual(missing.events.map(event => event.nativeTransaction.id), ["4"]);
  assert.deepEqual(missing.missingTransactionIds, ["32767", "32768"]);
  assert.equal(missing.coverage.complete, false);
  assert.equal(limited.truncated, true);
  assert.deepEqual(limited.missingTransactionIds, ["0"]);
});

const transactionWindowFixture = process.env.WAVE_TEST_VCS_TRANSACTION_WINDOW;
const independentCatalogueFixture = process.env.WAVE_TEST_VCS_TRANSACTION_CATALOGUE;
test("independent FSDB transaction catalogue reads physical and virtual recordings", {
  skip: !independentCatalogueFixture || !process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND,
}, t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "wave-fsdb-catalogue-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  for (const name of ["first.fsdb", "second.fsdb"])
    fs.copyFileSync(path.join(independentCatalogueFixture, name), path.join(workspace, name));
  const manifest = "@FSDB rc file Version 1.0\n[VRTL_FILE_HEADER]\nVersion = 1\n[VRTL_FILE_SOURCE]\nFileType = switch\n";
  fs.writeFileSync(path.join(workspace, "one.vf"), manifest + "File1 = first.fsdb\n");
  fs.writeFileSync(path.join(workspace, "both.vf"), manifest + "File1 = first.fsdb\nFile2 = second.fsdb\n");
  const [physical, single, segmented] = callTraceMcp(workspace, ["first.fsdb", "one.vf", "both.vf"].map(file =>
    ["wave_events", { path: file, streamsOnly: true, backend: "independent" }],
  ), 20000, { ...process.env, WAVE_WORKBENCH_VERDI_BACKEND: path.join(workspace, "unused-verdi") });
  assert.deepEqual(physical.transactionStreams, ["$trans_root.tb.left"]);
  assert.deepEqual(single.transactionStreams, physical.transactionStreams);
  assert.deepEqual(segmented.transactionStreams, ["$trans_root.tb.left", "$trans_root.tb.right"]);
  for (const result of [physical, single, segmented]) {
    assert.deepEqual(result.transactionRelationNames, ["annotate-to", "belong-to", "parent-child", "succ-predecessor"]);
    assert.deepEqual(result.events, []);
    assert.deepEqual(result.relations, []);
    assert.equal(result.coverage.finalized, true);
    assert.equal(result.coverage.visitedTransactions, 0);
  }
});

const independentRowsFixture = process.env.WAVE_TEST_VCS_INDEPENDENT_TRANSACTION_ROWS;
const independentAttributesFixture = process.env.WAVE_TEST_VCS_INDEPENDENT_TRANSACTION_ATTRIBUTES;
const independentRelationsFixture = process.env.WAVE_TEST_VCS_INDEPENDENT_TRANSACTION_RELATIONS;
const independentParentFixture = process.env.WAVE_TEST_INDEPENDENT_TRANSACTION_PARENT_KEYS;

const denseAssertionFixture = process.env.WAVE_TEST_VCS_DENSE_ASSERTIONS;
const segmentedAssertionFixture = process.env.WAVE_TEST_VCS_SEGMENTED_ASSERTIONS;
const evaluatedAssertionFixture = process.env.WAVE_TEST_VERDI_EVALUATED_EXPRESSIONS;
test("real Verdi expression recording preserves dependencies and filters native runs before the limit", {
  skip: !evaluatedAssertionFixture || !process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND,
}, () => {
  const summary = (mode, options = {}) => ["wave_assertion_summary", {
    path: mode + "/assertEvalLog/evaluate_result.fsdb", property: "top.a",
    backend: "independent", recordedExpressions: true, ...options,
  }];
  const expressionWindow = { startFs: "7000000", endFs: "7000000" };
  const [all, endpoint, directives] = callTraceMcp(evaluatedAssertionFixture, [
    summary("all"), summary("all", { expressionWindow, limit: 2 }), summary("assert-only"),
  ], 20000, { ...process.env, WAVE_WORKBENCH_VERDI_BACKEND: path.join(evaluatedAssertionFixture, "unused-verdi") });
  const times = expression => expression.attempts.map(({ start, end, status }) => [start, end, status]);
  assert.deepEqual(all.attempts.filter(row => row.nativeStatus === "failure").map(row => [row.tick, row.endTick]),
    [["3", "7"]]);
  const [check, outer, inner] = all.recordedExpressions.expressions;
  assert.deepEqual([check.path, outer.path, inner.path], ["top.a.check", "top.a.check.outer", "top.a.check.outer.inner"]);
  assert.deepEqual(times(outer), [["5", "7", "no-match"]]);
  assert.deepEqual(times(inner), [["7", "7", "no-match"]]);
  assert.ok(inner.dependencies.includes("outer.cache"));
  assert.deepEqual(endpoint.recordedExpressions.window, expressionWindow);
  assert.deepEqual(endpoint.recordedExpressions.expressions.map(times),
    [[["7", "7", "vacuous-match"]], [], [["7", "7", "no-match"]]]);
  assert.equal(endpoint.recordedExpressions.truncated, false);
  assert.equal(endpoint.recordedExpressions.unreadable, 0);
  assert.deepEqual(directives.recordedExpressions.dependencies, all.recordedExpressions.dependencies);
  assert.deepEqual(directives.recordedExpressions.expressions, []);
});

const overlappingAssertionFixture = process.env.WAVE_TEST_VERDI_OVERLAPPING_EXPRESSIONS;
test("real Verdi expression recording exposes both containing attempts when one child record is shared", {
  skip: !overlappingAssertionFixture || !process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND,
}, () => {
  const [result] = callTraceMcp(overlappingAssertionFixture, [
    ["wave_assertion_summary", { path: "evaluated/assertEvalLog/evaluate_result.fsdb", property: "top.b",
      backend: "independent", recordedExpressions: true, expressionWindow: { startFs: "5000000", endFs: "9000000" } }],
  ], 20000);
  assert.equal(result.recordedExpressions.rootTimingComplete, true);
  const inner = result.recordedExpressions.expressions.find(row => row.path === "top.b.converge.inner");
  assert.deepEqual(inner.attempts.map(({ start, end, status, rootTimeCandidates }) => ({
    start, end, status, rootTimeCandidates,
  })), [{
    start: "9", end: "9", status: "no-match", rootTimeCandidates: {
      examples: [{ start: "3", end: "9", status: "failure" }, { start: "5", end: "9", status: "failure" }], more: true,
    },
  }]);
});

test("independent FSDB preserves global assertion ordinals across real switch-dump members", {
  skip: !segmentedAssertionFixture || !process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND,
}, () => {
  const recording = "manual/nested.vf";
  const selection = { backend: "independent", path: recording };
  const [before, after, summary, comparison] = callTraceMcp(segmentedAssertionFixture, [
    ["wave_events", { ...selection, assertionRecord: 5000 }],
    ["wave_events", { ...selection, assertionRecord: 5001 }],
    ["wave_assertion_summary", { ...selection, property: "top.late_check", limit: 1 }],
    ["wave_compare_assertions", { backend: "independent", reference: "reference/reference.vf", candidate: recording,
      property: "top.late_check", startFs: "22001000000", endFs: "22001000000", limit: 1 }],
  ], 20000, { ...process.env, WAVE_WORKBENCH_VERDI_BACKEND: path.join(segmentedAssertionFixture, "unused-verdi") });
  assert.deepEqual([before, after].map(result => result.events.map(row => [row.record, row.tick])),
    [[[5000, "9999"]], [[5001, "10001"]]]);
  assert.equal(summary.attempts[0].record, 11004);
  assert.deepEqual(summary.coverage.assertionRanges, [{ startFs: "0", endFs: "22006000000" }]);
  assert.equal(comparison.complete, true);
  assert.deepEqual(comparison.differences.map(row => [row.kind, row.candidate[0].record]),
    [["candidateOnly", 11004]]);
});

test("independent FSDB reads a late assertion by record and shares the result with summary and comparison", {
  skip: !denseAssertionFixture || !process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND,
}, () => {
  const workspace = path.dirname(path.dirname(denseAssertionFixture));
  const candidate = "candidate/assertions.fsdb";
  const property = "top.late_check";
  const [selected, summary, comparison] = callTraceMcp(workspace, [
    ["wave_events", { backend: "independent", path: candidate, assertionRecord: 11004 }],
    ["wave_assertion_summary", { backend: "independent", path: candidate, property, limit: 1 }],
    ["wave_compare_assertions", { backend: "independent", reference: "reference/assertions.fsdb", candidate,
      property, startFs: "22001000000", endFs: "22001000000", limit: 1 }],
  ], 20000, { ...process.env, WAVE_WORKBENCH_VERDI_BACKEND: path.join(workspace, "unused-verdi") });
  assert.deepEqual(selected.events.map(row => [row.record, row.path, row.tick, row.endTick, row.nativeStatus]),
    [[11004, property, "22001", "22003", "failure"]]);
  assert.equal(selected.invalid, 0);
  assert.equal(summary.attempts[0].record, 11004);
  assert.equal(comparison.complete, true);
  assert.deepEqual(comparison.differences.map(row => [row.kind, row.candidate[0].record]),
    [["candidateOnly", 11004]]);
});

test("independent FSDB reads directed relation endpoints, including ordered and segmented recordings", {
  skip: !independentRelationsFixture || !process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND,
}, t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "wave-fsdb-relations-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const fixtureFiles = [["manual/relations.fsdb", "manual.fsdb"],
    ["transactions-only/relations.fsdb", "transactions.fsdb"], ["ordered-uvm.fsdb", "ordered-uvm.fsdb"]];
  for (const [source, filename] of fixtureFiles)
    fs.copyFileSync(path.join(independentRelationsFixture, source), path.join(workspace, filename));
  fs.writeFileSync(path.join(workspace, "both.vf"), [
    "@FSDB rc file Version 1.0", "[VRTL_FILE_HEADER]", "Version = 1", "[VRTL_FILE_SOURCE]",
    "FileType = switch", "File1 = manual.fsdb", "File2 = transactions.fsdb", "",
  ].join("\n"));
  const query = (file, options) => ["wave_events", { path: file, backend: "independent", ...options }];
  const [manual, wide, uvm, segmented] = callTraceMcp(workspace, [
    query("manual.fsdb", { transactionId: "0" }),
    query("transactions.fsdb", { transactionIds: ["269", "270"] }),
    query("ordered-uvm.fsdb", { transactionId: "47" }),
    query("both.vf", { transactionIds: ["1:0", "2:270"] }),
  ], 20000, { ...process.env, WAVE_WORKBENCH_VERDI_BACKEND: path.join(workspace, "unused-verdi") });
  const links = result => result.relations.map(({ name, master, slave }) => [name, master, slave]);
  assert.deepEqual(manual.events.map(row => [row.nativeTransaction.id, row.tick, row.endTick]), [["0", "1", "323"]]);
  assert.deepEqual(links(manual), [
    ["ce_link", "0", "4"], ["parent-child", "2", "0"], ["succ-predecessor", "0", "3"],
  ]);
  assert.deepEqual(links(wide), [["ce_link", "269", "1"], ["wide_first", "270", "269"]]);
  assert.deepEqual(wide.events.map(row => row.endTick), [undefined, undefined]);
  assert.deepEqual(links(uvm), [
    ["ce_link", "47", "46"], ["parent-child", "47", "50"], ["parent-child", "47", "51"],
  ]);
  assert.deepEqual(links(segmented), [
    ["ce_link", "1:0", "1:4"], ["parent-child", "1:2", "1:0"],
    ["succ-predecessor", "1:0", "1:3"], ["wide_first", "2:270", "2:269"],
  ]);
  for (const result of [manual, wide, uvm, segmented]) {
    assert.equal(result.invalid, 0);
    assert.equal(result.coverage.transactionDetailsComplete, false);
  }
});

test("independent FSDB preserves four-state attributes and UVM sequence identity", {
  skip: !independentAttributesFixture || !process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND,
}, () => {
  const [fields, sequence, message, group, tracedMessage] = callTraceMcp(independentAttributesFixture, [
    ["wave_events", { path: "fourstate/attribute.fsdb", backend: "independent", transactionId: "0" }],
    ["wave_events", { path: "uvm.fsdb", backend: "independent", transactionId: "43" }],
    ["wave_events", { path: "uvm.fsdb", backend: "independent", transactionId: "0" }],
    ["wave_events", { path: "uvm.fsdb", backend: "independent", transactionId: "18" }],
    ["wave_events", { path: "uvm.fsdb", backend: "independent", transactionId: "1" }],
  ], 20000, { ...process.env, WAVE_WORKBENCH_VERDI_BACKEND: path.join(independentAttributesFixture, "unused-verdi") });
  assert.deepEqual(fields.events[0].nativeTransaction.attributes, [
    { name: "four_state", format: "binary", value: "1xz01zx0" },
    { name: "signed_value", format: "binary", value: "11111111111111111111111111111001" },
    { name: "text_value", format: "text", value: "line A" },
  ]);
  assert.equal(sequence.events[0].uvmSequence.runtimeId, "630");
  assert.equal(sequence.events[0].uvmSequence.kind, "sequence");
  assert.equal(message.events[0].nativeTransaction.category, "message");
  assert.equal(message.events[0].attributes.full_name, "driver");
  assert.equal(group.events[0].nativeTransaction.category, "group");
  const groupStack = group.events[0].nativeTransaction.callStacks;
  assert.deepEqual(groupStack.begin.map(frame => [frame.index, frame.line]), [[0, 149], [1, 117]]);
  assert.deepEqual(groupStack.end, groupStack.begin);
  const messageStack = tracedMessage.events[0].nativeTransaction.callStacks;
  assert.equal(messageStack.begin.length, 16);
  assert.deepEqual(messageStack.end, messageStack.begin);
  const sequenceStack = sequence.events[0].nativeTransaction.callStacks;
  assert.equal(path.basename(sequenceStack.begin[0].file), "uvm_verdi_pli.svh");
  assert.equal(sequenceStack.end, undefined);
  assert.equal(tracedMessage.invalid, 0);
  assert.equal(group.coverage.transactionDetailsComplete, false);
});

test("independent FSDB keeps Verdi scope order across transaction pages and honors batch ID order", {
  skip: !independentAttributesFixture || !process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY,
}, async () => {
  const { Backend } = require("../dist/backend");
  const backend = new Backend(process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY, { args: ["--independent"] });
  try {
    const file = path.join(independentAttributesFixture, "uvm.fsdb");
    const query = (transactionQuery, limit) => backend.request("fsdbTransactions", { path: file, transactionQuery, limit });
    const first = await query({ start: "0", end: "25", offset: 0 }, 8);
    const second = await query({ start: "0", end: "25", offset: 8 }, 8);
    const batch = await query({ ids: ["5", "1", "3", "0"] }, 2);
    const ids = page => page.transactions.map(row => row.id);
    assert.deepEqual(ids(first), ["20", "21", "43", "46", "52", "53", "56", "57"]);
    assert.deepEqual(ids(second), ["45", "47", "54", "55", "58", "59", "0", "3"]);
    assert.deepEqual(ids(batch), ["5", "1"]);
    assert.equal(batch.truncated, true);
    assert.equal(first.unreadable + second.unreadable + batch.unreadable, 0);
  } finally {
    backend.dispose();
  }
});

test("independent FSDB retains the end stack of a group with native ID zero", {
  skip: !transactionStackFixture || !process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND,
}, () => {
  const [group] = callTraceMcp(transactionStackFixture, [
    ["wave_events", { path: "novas.fsdb", backend: "independent", transactionId: "0" }],
  ], 20000, { ...process.env, WAVE_WORKBENCH_VERDI_BACKEND: path.join(transactionStackFixture, "unused-verdi") });
  const record = group.events[0].nativeTransaction;
  assert.equal(record.category, "group");
  assert.deepEqual(record.callStacks.end.map(({ index, line }) => [index, line]), [[0, 118], [1, 93]]);
  assert.equal(record.callStacks.begin, undefined);
  assert.equal(group.invalid, 0);
});

test("independent FSDB rows preserve unfinished intervals and qualify repeated IDs by segment", {
  skip: !independentRowsFixture || !process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND,
}, t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "wave-fsdb-rows-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  for (const run of ["unfinished", "wide"])
    fs.copyFileSync(path.join(independentRowsFixture, run, "manual.fsdb"), path.join(workspace, `${run}.fsdb`));
  const manifest = "@FSDB rc file Version 1.0\n[VRTL_FILE_HEADER]\nVersion = 1\n[VRTL_FILE_SOURCE]\nFileType = switch\nFile1 = unfinished.fsdb\n";
  fs.writeFileSync(path.join(workspace, "one.vf"), manifest);
  fs.writeFileSync(path.join(workspace, "both.vf"), manifest + "File2 = wide.fsdb\n");
  const query = (file, options = {}) => ["wave_events", { path: file, backend: "independent", ...options }];
  const [open, window, batch] = callTraceMcp(workspace, [
    query("one.vf", { transactionId: "2" }),
    query("unfinished.fsdb", { start: "10000", end: "11000", scale: "1ps" }),
    query("both.vf", { transactionIds: ["1:2", "2:2", "2:7"] }),
  ], 20000, { ...process.env, WAVE_WORKBENCH_VERDI_BACKEND: path.join(workspace, "unused-verdi") });
  assert.deepEqual(open.events.map(row => [row.nativeTransaction.id, row.nativeTime.start, row.nativeTime.end]), [["2", "5", undefined]]);
  assert.deepEqual(window.events.map(row => [row.nativeTransaction.id, row.tick, row.endTick]),
    [["2", "5000", undefined], ["0", "2000", "11000"]]);
  assert.deepEqual(batch.events.map(row => [row.nativeTransaction.id, row.nativeTime.start, row.nativeTime.end]),
    [["1:2", "5", undefined], ["2:2", "770", "1281"]]);
  assert.deepEqual(batch.missingTransactionIds, ["2:7"]);
  for (const result of [open, window, batch]) {
    assert.equal(result.coverage.finalized, true);
    assert.equal(result.coverage.transactionDetailsComplete, false);
    assert.equal(result.coverage.complete, false);
  }
});

test("independent FSDB exposes native transaction sort keys", {
  skip: !independentRowsFixture || !process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY,
}, async () => {
  const { Backend } = require("../dist/backend");
  const backend = new Backend(process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY, { args: ["--independent"] });
  try {
    const file = path.join(independentRowsFixture, "base/manual.fsdb");
    for (const orderKey of ["start", "type", "unfinished", "attribute:serial"] ) {
      const result = await backend.request("fsdbTransactions", { path: file, limit: 1, transactionQuery: { orderKey } });
      assert.equal(result.orderKeys.length, 3);
      assert.equal(result.transactions.length, 0);
      assert.equal(result.truncated, false);
    }
  } finally {
    backend.dispose();
  }
});

test("independent FSDB relation sort keys follow endpoint direction", {
  skip: !independentRelationsFixture || !process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY,
}, async () => {
  const { Backend } = require("../dist/backend");
  const backend = new Backend(process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY, { args: ["--independent"] });
  try {
    const file = path.join(independentRelationsFixture, "fixture/manual/relations.fsdb");
    const tagged = async orderKey => {
      const result = await backend.request("fsdbTransactions", { path: file, limit: 1, transactionQuery: { orderKey } });
      return result.orderKeys.filter(([, value]) => value).map(([id]) => id);
    };
    assert.deepEqual(await tagged("relation:from:parent-child"), ["0", "1", "3", "10"]);
    assert.deepEqual(await tagged("relation:to:parent-child"), ["1", "2", "280"]);
    assert.deepEqual(await tagged("relation:both:parent-child"), ["0", "1", "2", "3", "10", "280"]);
    assert.deepEqual(await tagged("relation:any"), ["0", "1", "2", "3", "4", "5", "10", "263", "264", "266", "267", "269", "270", "280"]);
    const parents = await backend.request("fsdbTransactions", {
      path: file, limit: 1, transactionQuery: { orderKey: "parents" },
    });
    assert.ok(parents.orderKeys.every(([, value]) => value?.[0] === "text"));
    assert.deepEqual(parents.orderKeys.filter(([, value]) => value?.[1]).map(([id, value]) => [id, value[1]]), [
      ["0", "2"], ["1", "280"], ["3", "1"], ["10", "1,1"],
    ]);
    const scaledOverview = await backend.request("fsdbTransactions", {
      path: file, limit: 1,
      transactionQuery: { start: "1000000", end: "321000000", scaleFs: "1", overviewBins: 4 },
    });
    assert.deepEqual(scaledOverview.overview, [80, 80, 80, 80]);
    assert.equal(scaledOverview.overviewSemantics, "transaction-start");
    const occupancy = await backend.request("fsdbTransactions", {
      path: file, limit: 1,
      transactionQuery: {
        start: "1000000", end: "321000000", scaleFs: "1", overviewBins: 4,
        overviewMode: "interval-occupancy",
      },
    });
    assert.equal(occupancy.overviewSemantics, "interval-occupancy");
    assert.equal(occupancy.overview.length, 4);
    assert.ok(occupancy.overview.every(value => Number.isInteger(value) && value >= 0));
    assert.ok(occupancy.overview.reduce((total, value) => total + value, 0) >=
      scaledOverview.overview.reduce((total, value) => total + value, 0));
    const uvmFile = path.join(independentRelationsFixture, "fixture/ordered-uvm.fsdb");
    const componentStream = "$trans_root.UVM.HIER_TRACE.SNPS_COMP_TRACE";
    const portStream = "$trans_root.UVM.HIER_TRACE.SNPS_PORT_TRACE";
    const component = await backend.request("fsdbTransactions", {
      path: uvmFile, limit: 1, transactionQuery: { id: "0" },
    });
    assert.deepEqual(component.streams, [componentStream]);
    const pair = await backend.request("fsdbTransactions", {
      path: uvmFile, limit: 1, transactionQuery: { ids: ["0", "1"] },
    });
    assert.deepEqual(pair.streams, [componentStream, portStream]);
  } finally {
    backend.dispose();
  }
});

test("independent FSDB parent keys preserve multiple direct parents", {
  skip: !independentParentFixture || !process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY,
}, async () => {
  const { Backend } = require("../dist/backend");
  const backend = new Backend(process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY, { args: ["--independent"] });
  try {
    const file = path.join(independentParentFixture, "navigator.fsdb");
    const result = await backend.request("fsdbTransactions", {
      path: file, limit: 1, transactionQuery: { orderKey: "parents" },
    });
    assert.deepEqual(result.orderKeys.filter(([, value]) => value?.[1]).map(([id, value]) => [id, value[1]]), [
      ["1", "0"], ["2", "0,1"], ["5", "0"],
    ]);
    assert.equal(result.transactions.length, 0);
    assert.deepEqual(result.relations, []);
  } finally {
    backend.dispose();
  }
});

test("FSDB transaction windows retain overlapping and unfinished rows with exact tick conversion", {
  skip: !transactionWindowFixture,
}, () => {
  const stream = "$trans_root.tb.bus";
  const [catalog, scoped, boundary, limited] = callTraceMcp(path.resolve(transactionWindowFixture), [
    ["wave_events", { path: "window.fsdb", streamsOnly: true }],
    ["wave_events", { path: "window.fsdb", stream, start: "3001", end: "6001", scale: "1ps" }],
    ["wave_events", { path: "window.fsdb", stream, start: "3", end: "6" }],
    ["wave_events", { path: "window.fsdb", stream, start: "3", end: "6", limit: 2 }],
  ]);
  assert.deepEqual(catalog.transactionStreams, [stream, "$trans_root.tb.noise"]);
  assert.equal(catalog.events.length, 0);
  assert.equal(catalog.coverage.visitedTransactions, 0);
  assert.deepEqual(scoped.events.map(({ message }) => message), ["Open", "Middle", "AtEnd", "Outer"]);
  assert.equal(scoped.events.find(({ message }) => message === "Open").endTick, undefined);
  assert.equal(scoped.events.find(({ message }) => message === "Middle").endTick, "5000");
  assert.deepEqual(boundary.events.map(({ message }) => message), ["Nested", "Open", "Middle", "Outer"]);
  assert.equal(boundary.coverage.visitedTransactions, 6);
  assert.equal(boundary.coverage.missingEndpoints, 1);
  assert.equal(boundary.truncated, false);
  assert.equal(limited.events.length, 2);
  assert.equal(limited.truncated, true);
});

const transactionIndexFixture = process.env.WAVE_TEST_VCS_TRANSACTION_INDEX;
test("FSDB transaction index preserves same-tick records and invalidates on FSDB replacement", {
  skip: !transactionIndexFixture,
}, (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "wave-transaction-index-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const cache = path.join(workspace, "cache");
  const file = path.join(workspace, "transactions.fsdb");
  fs.copyFileSync(path.join(transactionIndexFixture, "first/novas.fsdb"), file);
  const read = (start, end, options = {}) => callTraceMcp(workspace, [
    ["wave_events", { path: file, kind: "transaction", start, end, ...options }],
  ], 20000, { ...process.env, WAVE_WORKBENCH_REPLAY_CACHE_DIR: cache })[0];

  const cold = read("2902", "2903");
  const warm = read("2902", "2903");
  assert.equal(cold.coverage.transactionIndexUsed, undefined);
  assert.equal(warm.coverage.transactionIndexUsed, true);
  assert.ok(warm.coverage.visitedTransactions < cold.coverage.visitedTransactions / 4);
  assert.deepEqual(warm.events, cold.events);
  assert.equal(warm.events.filter(({ tick }) => tick === "2902").length, 6);
  assert.deepEqual(warm.events.filter(({ tick }) => tick === "2902")
    .flatMap(({ attributes }) => attributes.serial ?? []), [8700, 8701, 8702]);
  assert.deepEqual(warm.events.filter(({ tick }) => tick !== "2902")
    .map(({ message }) => message), ["unfinished", "long"]);
  const limited = read("2902", "2903", { limit: 3 });
  assert.equal(limited.coverage.transactionIndexUsed, true);
  assert.equal(limited.truncated, true);
  const wider = read("2902", "2904");
  assert.equal(wider.coverage.transactionIndexUsed, undefined);
  assert.equal(wider.events.filter(({ tick }) => tick === "2903").length, 6);
  const replacement = file + ".new";
  fs.copyFileSync(path.join(transactionIndexFixture, "second/novas.fsdb"), replacement);
  fs.renameSync(replacement, file);
  const updated = read("2902", "2903");
  assert.equal(updated.coverage.transactionIndexUsed, undefined);
  assert.ok(updated.events.some(({ message }) => message === "alternate"));
  assert.ok(!updated.events.some(({ message }) => message === "boundary"));
});

const uvmHistoryFixture = process.env.WAVE_TEST_VCS_UVM_HISTORY;
test("recorded UVM history keeps phase IDs, objection counts and factory source frames", {
  skip: !uvmHistoryFixture,
}, () => {
  const file = { path: "novas.fsdb", kind: "transaction" };
  const [phase, objections, factory] = callTraceMcp(path.resolve(uvmHistoryFixture), [
    ["wave_events", { ...file, stream: "$trans_root.UVM.PHASE_TRACE.PH_TRC_[common]" }],
    ["wave_events", { ...file, stream: "$trans_root.UVM.OBJ_TRACE.OBJ_TRC_[run]" }],
    ["wave_events", { ...file, stream: "$trans_root.UVM.FAC_TRACE.Factory_[payload]" }],
  ]);
  const run = phase.events.filter(event => event.attributes.phase === "run");
  assert.deepEqual(run.map(({ tick, message }) => [tick, message]),
    [["0", "SCHEDULED: run"], ["0", "STRT: run"], ["1", "DONE: run"]]);
  assert.equal(new Set(run.map(event => event.attributes.inst_id)).size, 1);
  assert.deepEqual(run[0].uvmHistory, { kind: "phase", subject: "common" });
  assert.deepEqual(objections.events.map(event => [event.tick, event.attributes.total]),
    [["0", 1], ["0", 1], ["1", 0], ["1", 0]]);
  assert.deepEqual(objections.events[0].uvmHistory, { kind: "objection", subject: "run" });
  assert.deepEqual(factory.events.map(({ message, attributes, uvmHistory }) =>
    [message, attributes.instance, attributes.original_type, uvmHistory]), [
    ["SET override_payload", "", "payload", { kind: "factory", subject: "payload" }],
    ["CREATE override_payload", "request", "payload", { kind: "factory", subject: "payload" }],
  ]);
  for (const [index, line] of [[0, 58], [1, 44]]) {
    assert.ok(factory.events[index].nativeTransaction.callStacks.begin.some(frame =>
      path.basename(frame.file) === "vcs_native_debug_tb.sv" && frame.line === line));
  }
});

test("UVM factory reports can be read from a simulator log", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-uvm-factory-log-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, "sim.log"), [
    "UVM_INFO reporter(1) @ 3 ns: reporter [UVM/FACTORY/PRINT]",
    "#### Factory Configuration",
    "Instance Overrides:",
    "  payload  uvm_test_top.exact  exact_payload",
    "Type Overrides:",
    "  payload  general_payload",
    "All types registered with the factory: 3 total",
    "  payload",
    "  general_payload",
    "  exact_payload",
    "####",
  ].join("\n"));
  const [recording] = callTraceMcp(directory, [["wave_events", { path: "sim.log", kind: "uvm" }]]);
  const snapshot = recording.events.find(event => event.uvmFactorySnapshot)?.uvmFactorySnapshot;
  assert.deepEqual(snapshot.overrides, [
    { originalType: "payload", instance: "uvm_test_top.exact", overrideType: "exact_payload" },
    { originalType: "payload", overrideType: "general_payload" },
  ]);
  assert.equal(snapshot.registeredTypeCount, 3);
});

const uvmObjectionFixture = process.env.WAVE_TEST_VCS_UVM_OBJECTIONS;
test("recorded class lookup requires the enclosing SystemVerilog scope", () => {
  const { recordedUvmClassDeclarations } = require("../dist/verification-uvm-history");
  const source = [
    "package other; class worker; endclass endpackage",
    "module domains_tb;",
    "  typedef class worker;",
    '  string misleading = "class worker;";',
    "  class parent; virtual interface bus link; endclass",
    "  class worker extends parent; endclass",
    "endmodule",
  ].join("\n");
  const offset = source.indexOf("class worker extends parent");
  assert.deepEqual(recordedUvmClassDeclarations(source, "domains_tb.worker"), [offset]);
  assert.deepEqual(recordedUvmClassDeclarations(source, "domains_tb::worker#(1)"), [offset]);
  assert.deepEqual(recordedUvmClassDeclarations(source, "other.parent"), []);
});

test("recorded class lookup follows literal includes in the owning scope", async () => {
  const { recordedUvmClassSourceLocations } = require("../dist/verification-uvm-history");
  const files = new Map([
    ["unit.sv", 'package alpha;\n`include "alpha.svh"\nendpackage\npackage beta;\n`include "beta.svh"\nendpackage'],
    ["alpha.svh", '`include "shared.svh"'],
    ["beta.svh", "class worker; endclass"],
    ["shared.svh", '`include "alpha.svh"\nclass worker; endclass'],
  ]);
  const resolveClass = name => recordedUvmClassSourceLocations(["unit.sv"], name,
    async file => files.get(file), async include => files.has(include) ? include : undefined,
    AbortSignal.timeout(1000));
  assert.deepEqual(await resolveClass("alpha.worker"), [{
    file: "shared.svh", offset: files.get("shared.svh").indexOf("class"),
    sourceFiles: ["unit.sv", "alpha.svh", "shared.svh"],
  }]);
  assert.deepEqual(await resolveClass("beta.worker"), [{
    file: "beta.svh", offset: 0, sourceFiles: ["unit.sv", "alpha.svh", "shared.svh", "beta.svh"],
  }]);
});

test("recorded class lookup uses compile defines and preserves macro source offsets", async () => {
  const { recordedUvmClassSourceLocations } = require("../dist/verification-uvm-history");
  const files = new Map([
    ["unit.sv", [
      "package alpha;",
      "`ifdef DISABLED",
      "`include \"wrong.svh\"",
      "`elsif USE_RECORDED",
      "`define WORKER_FILE \"active.svh\"",
      "`include `WORKER_FILE",
      "`else",
      "`include \"wrong.svh\"",
      "`endif",
      "endpackage",
    ].join("\n")],
    ["active.svh", "`ifndef HEADER\n`define HEADER\n`define NAME worker\nclass `NAME;\nendclass\n`endif"],
    ["wrong.svh", "class worker; endclass"],
  ]);
  const locate = defines => recordedUvmClassSourceLocations(["unit.sv"], "alpha.worker",
    async file => files.get(file), async file => files.has(file) ? file : undefined,
    AbortSignal.timeout(1000), defines);
  assert.deepEqual(await locate(["USE_RECORDED"]), [{
    file: "active.svh", offset: files.get("active.svh").indexOf("class"), sourceFiles: ["unit.sv", "active.svh"],
  }]);
  assert.deepEqual(await locate([]), [{ file: "wrong.svh", offset: 0, sourceFiles: ["unit.sv", "wrong.svh"] }]);
});

test("recorded class lookup uses per-unit include directories and macro state", async () => {
  const { recordedUvmClassSourceLocations } = require("../dist/verification-uvm-history");
  const files = new Map([
    ["alpha-options.sv", "`define LOCAL_ALPHA"],
    ["alpha.sv", 'package alpha;\n`ifdef BUILD\n`ifdef LOCAL_ALPHA\n`include "worker.svh"\n`endif\n`endif\nendpackage'],
    ["beta.sv", 'package beta;\n`ifdef BUILD\n`ifndef LOCAL_ALPHA\n`include "worker.svh"\n`endif\n`endif\nendpackage'],
    ["alpha-inc/worker.svh", "`define CLASS_NAME(a,b) a``b\nclass `CLASS_NAME(work,er); endclass"],
    ["beta-inc/worker.svh", "class worker; endclass"],
  ]);
  const units = [
    { files: ["alpha-options.sv", "alpha.sv"], defines: ["BUILD"], includeDirectories: ["alpha-inc"] },
    { files: ["beta.sv"], defines: ["BUILD"], includeDirectories: ["beta-inc"] },
  ];
  const locate = name => recordedUvmClassSourceLocations(["alpha.sv", "beta.sv"], name,
    async file => files.get(file), async (file, _, directories) => directories
      .map(directory => directory + "/" + file).find(candidate => files.has(candidate)),
    AbortSignal.timeout(1000), [], units);
  assert.deepEqual(await locate("alpha.worker"), [{
    file: "alpha-inc/worker.svh", offset: files.get("alpha-inc/worker.svh").indexOf("class"),
    sourceFiles: ["alpha-options.sv", "alpha.sv", "alpha-inc/worker.svh"],
  }]);
  assert.deepEqual(await locate("beta.worker"), [{
    file: "beta-inc/worker.svh", offset: 0, sourceFiles: ["beta.sv", "beta-inc/worker.svh"],
  }]);
});

test("recorded class lookup maps generated classes to the original macro invocation", () => {
  const { recordedUvmClassDeclarations } = require("../dist/verification-uvm-history");
  const source = [
    "`define GLUE(first,last) first``last",
    "`define SELECT(value,ignored) value",
    "`define CLASS(name=worker) class name; \\",
    "  endclass",
    "package p;",
    "`CLASS()",
    "class `SELECT(`GLUE(second,_worker), {1,2}); endclass",
    "endpackage",
  ].join("\n");
  assert.deepEqual(recordedUvmClassDeclarations(source, "p.worker"), [source.indexOf("`CLASS()")]);
  assert.deepEqual(recordedUvmClassDeclarations(source, "p.second_worker"), [source.indexOf("class `SELECT")]);
});

test("recorded objections resolve concurrent same-name phases by recorded instance ID", {
  skip: !uvmObjectionFixture,
}, () => {
  const { uvmObjectionStreams, uvmPhaseIdentity } = require("../dist/verification-uvm-history");
  const root = path.resolve(uvmObjectionFixture);
  const file = { path: "novas.fsdb", kind: "transaction" };
  const domains = ["alpha", "beta"];
  const [catalog, ...histories] = callTraceMcp(root, [
    ["wave_events", { ...file, streamsOnly: true }],
    ...domains.map(domain => ["wave_events", { ...file, stream: "$trans_root.UVM.PHASE_TRACE.PH_TRC_[" + domain + "]" }]),
  ]);
  const selected = histories.map(history => history.events.find(event => event.attributes.phase === "inner.capture"));
  assert.ok(selected.every(Boolean));
  const exactScopes = selected.map(({ attributes }) => {
    const matches = uvmObjectionStreams(catalog.transactionStreams, attributes);
    assert.ok(matches.some(link => !link.exact && link.stream.endsWith("[capture_objection]")));
    return matches.find(link => link.exact).stream;
  });
  assert.notEqual(exactScopes[0], exactScopes[1]);
  const objections = callTraceMcp(root, exactScopes.map(stream => ["wave_events", { ...file, stream }]));
  for (let i = 0; i < domains.length; i++) {
    const phase = selected[i].attributes;
    const { events } = objections[i];
    assert.ok(events.every(event => uvmPhaseIdentity(event.attributes) === uvmPhaseIdentity(phase) &&
      event.attributes.source === "uvm_test_top." + domains[i] + "_worker"));
    assert.ok(events.some(event => event.message === "raised" && event.tick === "0" && event.attributes.total === 1));
    assert.ok(events.some(event => event.message === "dropped" && event.tick === "1" && event.attributes.total === 0));
  }
  assert.notEqual(objections[0].events[0].attributes.objection_id, objections[1].events[0].attributes.objection_id);
});

const uvmObjectionDrainFixture = process.env.WAVE_TEST_VCS_UVM_OBJECTION_DRAIN;
test("active UVM objections replay direct counts through partial drops and drain time", {
  skip: !uvmObjectionDrainFixture,
}, () => {
  const { activeUvmObjections, uvmObjectionStreams } = require("../dist/verification-uvm-history");
  const root = path.resolve(uvmObjectionDrainFixture);
  const file = { path: "novas.fsdb", kind: "transaction" };
  const [catalog, phases] = callTraceMcp(root, [
    ["wave_events", { ...file, streamsOnly: true }],
    ["wave_events", { ...file, stream: "$trans_root.UVM.PHASE_TRACE.PH_TRC_[common]" }],
  ]);
  const { attributes } = phases.events.find(event => event.attributes.phase === "run");
  const streams = uvmObjectionStreams(catalog.transactionStreams, attributes);
  const [exact, legacy] = [true, false].map(wantExact => streams.find(link => link.exact === wantExact).stream);
  const [{ events }, shared] = callTraceMcp(root, [exact, legacy].map(stream =>
    ["wave_events", { ...file, stream, scale: "10ns" }]));
  const active = timeNs => [...activeUvmObjections(events, BigInt(timeNs) * 1000000n)]
    .map(([row, remaining]) => [row.nativeTime.start, remaining]);
  assert.deepEqual(active(6), [["0", 1], ["3", 2]]);
  assert.deepEqual(active(7), [["0", 1]]);
  assert.deepEqual(active(9), []);
  assert.deepEqual(active(10), []);
  assert.ok(events.some(row => row.nativeTime.start === "13" && row.attributes.action === "all_dropped"));
  assert.ok(events.some(row => row.attributes.source_id === row.attributes.target_id));
  assert.deepEqual([...activeUvmObjections(shared.events, 6000000n)], []);
});

const uvmObjectionOverlapFixture = process.env.WAVE_TEST_VCS_UVM_OBJECTION_OVERLAP;
test("Verdi objection rows keep earlier raises after repeated drops from one source", {
  skip: !uvmObjectionOverlapFixture,
}, () => {
  const { activeUvmObjections, uvmObjectionStreams, verdiActiveUvmObjectionRows } = require("../dist/verification-uvm-history");
  const root = path.resolve(uvmObjectionOverlapFixture);
  const file = { path: "novas.fsdb", kind: "transaction" };
  const [catalog, phases] = callTraceMcp(root, [
    ["wave_events", { ...file, streamsOnly: true }],
    ["wave_events", { ...file, stream: "$trans_root.UVM.PHASE_TRACE.PH_TRC_[common]" }],
  ]);
  const { attributes } = phases.events.find(event => event.attributes.phase === "run");
  const stream = uvmObjectionStreams(catalog.transactionStreams, attributes).find(link => link.exact).stream;
  const [{ events }] = callTraceMcp(root, [["wave_events", { ...file, stream }]]);
  const at = ns => BigInt(ns) * 1000000n;
  const topRaises = rows => [...rows].filter(row => row.attributes.source === "uvm_test_top")
    .map(row => row.nativeTime.start);
  const verdi = ns => topRaises(verdiActiveUvmObjectionRows(events, at(ns), phases.events));
  assert.deepEqual(verdi(6), ["0", "3", "5"]);
  assert.deepEqual(verdi(8), ["0", "3"]);
  assert.deepEqual(verdi(14), ["0", "3"]);
  assert.deepEqual(verdi(20), []);
  assert.deepEqual(topRaises(activeUvmObjections(events, at(14)).keys()), []);
});

const uvmObjectionRepeatFixture = process.env.WAVE_TEST_VCS_UVM_OBJECTION_REPEAT;
const uvmObjectionLegacyRepeatFixture = process.env.WAVE_TEST_VCS_UVM_OBJECTION_LEGACY_REPEAT;
test("legacy FSDB objection history uses ordered same-tick IDs at a recorded phase restart", {
  skip: !uvmObjectionLegacyRepeatFixture,
}, () => {
  const { hasOrderedUvmObjectionLifecycle, uvmObjectionStreams, verdiActiveUvmObjectionRows } = require("../dist/verification-uvm-history");
  const root = path.resolve(uvmObjectionLegacyRepeatFixture);
  const file = { path: "novas.fsdb", kind: "transaction" };
  const [catalog, phases] = callTraceMcp(root, [
    ["wave_events", { ...file, streamsOnly: true }],
    ["wave_events", { ...file, stream: "$trans_root.UVM.PHASE_TRACE.PH_TRC_[alpha]" }],
  ]);
  const { attributes } = phases.events.find(event => event.attributes.phase === "main");
  const stream = uvmObjectionStreams(catalog.transactionStreams, attributes).find(link => link.exact).stream;
  const [{ events }] = callTraceMcp(root, [["wave_events", { ...file, stream }]]);
  assert.equal(hasOrderedUvmObjectionLifecycle(events), false);
  const at = ns => BigInt(ns) * 1000000n;
  const labels = rows => [...rows].map(row => row.attributes.description);
  assert.deepEqual(labels(verdiActiveUvmObjectionRows(events, at(3), phases.events)), ["worker"]);
  assert.deepEqual(labels(verdiActiveUvmObjectionRows(events, at(4), phases.events)), ["reentered main"]);
  assert.deepEqual(labels(verdiActiveUvmObjectionRows(events, at(5), phases.events)), ["reentered main"]);
  assert.deepEqual(labels(verdiActiveUvmObjectionRows(events, at(7), phases.events)), []);
  const corrupt = events.map(event => event.tick === "4" && event.message === "raised" ? {
    ...event, nativeTransaction: { ...event.nativeTransaction, id: "unknown" },
  } : event);
  assert.deepEqual(labels(verdiActiveUvmObjectionRows(corrupt, at(4), phases.events)), []);
});

test("a same-tick objection phase restart retains the new execution's raise", {
  skip: !uvmObjectionRepeatFixture,
}, () => {
  const { activeUvmObjections, uvmObjectionStreams, verdiActiveUvmObjectionRows } = require("../dist/verification-uvm-history");
  const root = path.resolve(uvmObjectionRepeatFixture);
  const file = { path: "novas.fsdb", kind: "transaction" };
  const [catalog, phases] = callTraceMcp(root, [
    ["wave_events", { ...file, streamsOnly: true }],
    ["wave_events", { ...file, stream: "$trans_root.UVM.PHASE_TRACE.PH_TRC_[alpha]" }],
  ]);
  const { attributes } = phases.events.find(event => event.attributes.phase === "main");
  const stream = uvmObjectionStreams(catalog.transactionStreams, attributes).find(link => link.exact).stream;
  const [{ events }] = callTraceMcp(root, [["wave_events", { ...file, stream }]]);
  const sameTick = events.filter(event => event.tick === "4");
  const end = sameTick.findIndex(event => event.attributes.action === "phase_ended");
  const restart = sameTick.findIndex(event => event.attributes.description === "reentered main");
  assert.ok(end >= 0 && restart > end);
  assert.ok(phases.events.some(event => event.tick === "4" && event.attributes.inst_id === attributes.inst_id &&
    event.message === "DONE: main"));
  const at = ns => BigInt(ns) * 1000000n;
  const labels = rows => [...rows].map(row => row.attributes.description);
  assert.deepEqual(labels(verdiActiveUvmObjectionRows(events, at(3), phases.events)), ["worker"]);
  assert.deepEqual(labels(verdiActiveUvmObjectionRows(events, at(4), phases.events)), ["reentered main"]);
  assert.deepEqual(labels(verdiActiveUvmObjectionRows(events, at(5), [])), ["reentered main"]);
  assert.deepEqual(labels(activeUvmObjections(events, at(4)).keys()), ["reentered main"]);
  assert.deepEqual(labels(verdiActiveUvmObjectionRows(events, at(7), phases.events)), []);
});

const uvmObjectionClearFixture = process.env.WAVE_TEST_VCS_UVM_OBJECTION_CLEAR;
test("active UVM objections distinguish a phase jump from an explicit clear in the same tick", {
  skip: !uvmObjectionClearFixture,
}, () => {
  const { activeUvmObjections, uvmObjectionStreams } = require("../dist/verification-uvm-history");
  const root = path.resolve(uvmObjectionClearFixture);
  const file = { path: "novas.fsdb", kind: "transaction" };
  const [catalog, ...histories] = callTraceMcp(root, [
    ["wave_events", { ...file, streamsOnly: true }],
    ...["alpha", "beta"].map(domain => ["wave_events", {
      ...file, stream: "$trans_root.UVM.PHASE_TRACE.PH_TRC_[" + domain + "]",
    }]),
  ]);
  const scopes = histories.map(history => {
    const { attributes } = history.events.find(event =>
      event.attributes.phase === "main" && event.message.startsWith("STRT:"));
    return uvmObjectionStreams(catalog.transactionStreams, attributes).find(link => link.exact).stream;
  });
  const [alpha, beta] = callTraceMcp(root, scopes.map(stream => ["wave_events", { ...file, stream }]));
  for (const [recording, reason] of [
    [alpha, "Phase ended prematurely"],
    [beta, "Object 'uvm_test_top.beta_worker' cleared objection counts for main_objection"],
  ]) {
    const clears = recording.events.filter(event => event.attributes.action === "cleared");
    assert.equal(clears.length, 1);
    assert.equal(clears[0].tick, "2");
    assert.equal(clears[0].attributes.description, reason);
    assert.equal(clears[0].attributes.total, 0);
    assert.deepEqual([...activeUvmObjections(recording.events, 1999999n).values()], [1]);
    assert.equal(activeUvmObjections(recording.events, 2000000n).size, 0);
  }
  const anotherPhaseStillActive = [...alpha.events, ...beta.events.filter(event =>
    event.attributes.action !== "cleared")];
  const remaining = [...activeUvmObjections(anotherPhaseStillActive, 2000000n)];
  assert.deepEqual(remaining.map(([event, count]) => [event.attributes.domain, count]), [["beta", 1]]);
});

const uvmFactoryFixture = process.env.WAVE_TEST_VCS_UVM_FACTORY;
const uvmFactoryScopeFixture = process.env.WAVE_TEST_VCS_UVM_FACTORY_SCOPE;
test("native UVM factory history confines override matches to the recorded instance, time and segment", {
  skip: !uvmFactoryScopeFixture,
}, () => {
  const { preferredRecordedUvmFactoryOverride, recordedUvmFactoryRelation, relatedRecordedUvmFactory } = require("../dist/verification-uvm-history");
  const [recording] = callTraceMcp(path.resolve(uvmFactoryScopeFixture), [
    ["wave_events", { path: "native.fsdb", kind: "transaction", stream: "$trans_root.UVM.FAC_TRACE.Factory_[payload]" }],
  ]);
  const { events } = recording;
  const sets = events.filter(row => row.uvmFactory?.action === "set");
  assert.equal(sets.length, 4);
  const matches = (row, candidates = events) =>
    candidates.filter(candidate => relatedRecordedUvmFactory(row, candidate)).map(event => event.uvmFactory.instance);
  assert.deepEqual(sets.map(row => [row.uvmFactory.instance, matches(row)]), [
    ["", ["uvm_test_top.general", "uvm_test_top.other"]],
    ["uvm_test_top.exact", ["uvm_test_top.exact"]],
    ["uvm_test_top.general", ["uvm_test_top.general"]],
    ["uvm_test_top.oth?r", ["uvm_test_top.other"]],
  ]);
  assert.equal(typeof sets[0].attributes["#_begin_step_count"], "number");
  const other = events.find(row => row.uvmFactory?.instance === "uvm_test_top.other");
  assert.deepEqual(matches(other), ["", "uvm_test_top.oth?r"]);
  const withSegment = (event, index) => ({ ...event, nativeTransaction: {
    ...event.nativeTransaction, segment: { index, path: "native.fsdb", nativeId: event.nativeTransaction.id },
  } });
  assert.deepEqual(matches(withSegment(other, 2), [withSegment(sets[0], 1), withSegment(sets[3], 2)]), ["uvm_test_top.oth?r"]);
  assert.deepEqual(matches(other, [{ ...sets[3], nativeTime: { ...sets[3].nativeTime, start: "4" } }]), []);
  assert.deepEqual(matches(other, [{ ...sets[3], uvmFactory: { ...sets[3].uvmFactory, instance: "uvm_test_top.OTH?r" } }]), []);
  const unsupported = { ...sets[3], uvmFactory: { ...sets[3].uvmFactory, instance: "uvm_test_top.{other,exact}" } };
  assert.equal(recordedUvmFactoryRelation(unsupported, other).scope, "unsupported");
  assert.equal(relatedRecordedUvmFactory(unsupported, other), false);
  const general = sets.find(row => row.uvmFactory.instance === "");
  const exact = sets.find(row => row.uvmFactory.instance === "uvm_test_top.general");
  assert.equal(recordedUvmFactoryRelation(general, events.find(row => row.uvmFactory?.action === "create" && row.uvmFactory.instance === "uvm_test_top.general")).scope, "global");
  assert.equal(recordedUvmFactoryRelation(exact, events.find(row => row.uvmFactory?.action === "create" && row.uvmFactory.instance === "uvm_test_top.general")).scope, "instance");
  const generalCreate = events.find(row => row.uvmFactory?.action === "create" && row.uvmFactory.instance === "uvm_test_top.general");
  const otherCreate = events.find(row => row.uvmFactory?.action === "create" && row.uvmFactory.instance === "uvm_test_top.other");
  assert.equal(preferredRecordedUvmFactoryOverride(generalCreate, sets).candidate.uvmFactory.instance, "uvm_test_top.general");
  assert.equal(preferredRecordedUvmFactoryOverride(otherCreate, sets).candidate.uvmFactory.instance, "uvm_test_top.oth?r");
});

test("UVM factory instance matching supports POSIX character classes and ranges", () => {
  const { recordedUvmFactoryRelation, recordedUvmFactoryResolution, recordedUvmFactorySourceOrigin, recordedUvmFactoryTypeOrigin, relatedRecordedUvmFactory } = require("../dist/verification-uvm-history");
  assert.equal(recordedUvmFactoryTypeOrigin("uvm_sequence_item"), "library");
  assert.equal(recordedUvmFactoryTypeOrigin("payload"), "user");
  assert.equal(recordedUvmFactorySourceOrigin("/opt/edatools/Synopsys/vcs/T-2022.06-SP2/etc/uvm-1.2/base/uvm_registry.svh"), "library");
  assert.equal(recordedUvmFactorySourceOrigin("/tmp/factory_history.sv"), "user");
  const event = (action, instance) => ({ path: "factory", record: action === "set" ? 1 : 2,
    attributes: {}, uvmFactory: { action, originalType: "payload", overrideType: "general_payload", instance },
    nativeTime: { start: "1", scaleFs: "1" }, nativeTransaction: { id: String(action === "set" ? 1 : 2), segment: { index: 1, path: "factory.fsdb", nativeId: String(action === "set" ? 1 : 2) } } });
  const creation = event("create", "uvm_test_top.other");
  for (const pattern of ["uvm_test_top.[oO]*", "uvm_test_top.[[:lower:]]ther", "uvm_test_top.[a-z]ther"]) {
    const relation = recordedUvmFactoryRelation(event("set", pattern), creation);
    assert.equal(relation.scope, "glob");
    assert.equal(relatedRecordedUvmFactory(event("set", pattern), creation), true);
  }
  const unsupported = recordedUvmFactoryRelation(event("set", "uvm_test_top.{other,exact}"), creation);
  assert.equal(unsupported.scope, "unsupported");
  const set = event("set", "uvm_test_top.[[:lower:]]ther");
  const resolution = recordedUvmFactoryResolution(creation, [set, creation]);
  assert.deepEqual(resolution, {
    related: 1, scopes: ["glob"], orders: ["time"], preferred: true, unsupported: 0,
  });
});

test("a complete UVM factory report preserves printed names and both override routes", {
  skip: !uvmFactoryFixture,
}, () => {
  const [recording] = callTraceMcp(path.resolve(uvmFactoryFixture), [
    ["wave_events", { path: "sim.log", kind: "uvm" }],
  ]);
  const event = recording.events.find(({ uvmFactorySnapshot }) => uvmFactorySnapshot);
  assert.equal(event.tick, "3");
  assert.ok(event.uvmFactorySnapshot.registeredTypeCount >= event.uvmFactorySnapshot.namedTypes.length);
  for (const name of ["payload", "general_payload", "exact_payload", "factory_test"])
    assert.ok(event.uvmFactorySnapshot.namedTypes.includes(name));
  assert.deepEqual(event.uvmFactorySnapshot.overrides, [
    { originalType: "payload", instance: "uvm_test_top.exact", overrideType: "exact_payload" },
    { originalType: "payload", overrideType: "general_payload" },
  ]);
});

test("saved waveform comparisons replay as JSON and text, recover from missing signals, and cancel", (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "wave-compare-mcp-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  for (const [name, sample] of [["reference", "0"], ["candidate", "1"]]) {
    fs.writeFileSync(path.join(workspace, name + ".vcd"),
      "$timescale 1ns $end\n$scope module tb $end\n$var wire 1 ! q $end\n" +
      "$upscope $end\n$enddefinitions $end\n#0\n0!\n#2\n" + sample + "!\n#5\n");
  }
  const project = {
    format: "wave-workbench-comparison", version: 1,
    reference: "reference.vcd", candidate: "candidate.vcd",
    pairs: [{ reference: "tb.q", candidate: "tb.q" }],
  };
  fs.writeFileSync(path.join(workspace, "good.waveproj"), JSON.stringify({ ...project, candidate: "reference.vcd" }));
  fs.writeFileSync(path.join(workspace, "changed.waveproj"), JSON.stringify(project));
  fs.writeFileSync(path.join(workspace, "missing.waveproj"), JSON.stringify({
    ...project, pairs: [{ reference: "tb.q", candidate: "tb.absent" }],
  }));
  const [pass, changed, report, missing] = callTraceMcp(workspace, [
    ["wave_compare", { project: "good.waveproj" }],
    ["wave_compare", { project: "changed.waveproj" }],
    ["wave_compare", { project: "changed.waveproj", format: "text" }],
    ["wave_compare", { project: "missing.waveproj" }],
  ]);
  assert.equal(pass.complete, true);
  assert.equal(pass.firstDifference, null);
  assert.equal(changed.firstDifference.startFs, "2000000");
  assert.match(report.text, /^2000000\t5000001\t2\t2\ttb\.q\ttb\.q\t0\t1/m);
  assert.deepEqual(missing.issues, [{ pair: 0, reason: "missingSignal", side: "candidate" }]);
  const call = (id, project) => ({
    jsonrpc: "2.0", id, method: "tools/call", params: { name: "wave_compare", arguments: { project } },
  });
  const child = spawnSync(process.execPath, [path.resolve(__dirname, "../dist/mcp-headless.js"), workspace], {
    input: [
      call(1, "changed.waveproj"),
      { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } },
      call(2, "good.waveproj"),
    ].map((request) => JSON.stringify(request)).join("\n") + "\n",
    encoding: "utf8", timeout: 15000,
  });
  assert.equal(child.status, 0, child.error || child.stderr);
  const responses = child.stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(responses.map(({ id }) => id), [2]);
  assert.equal(JSON.parse(responses[0].result.content[0].text).firstDifference, null);
});

for (const [simulator, splitDutBoundary] of [
  ["VCS", process.env.WAVE_TEST_VCS_SPLIT_DUT_BOUNDARY],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_SPLIT_DUT_BOUNDARY],
]) test(simulator + " traces renamed DUT ports through split buses and reports unmapped input bits", {
  skip: !splitDutBoundary,
}, () => {
  const scope = { dutScope: "map_tb.new_dut", referenceDutScope: "map_tb.old_dut" };
  const [compared, full, partial] = callTraceMcp(splitDutBoundary, [
    ["wave_compare", { project: "compare.waveproj" }],
    ["wave_trace_divergence", { ...scope, project: "compare.waveproj", difference: 1 }],
    ["wave_trace_divergence", { ...scope, project: "partial.waveproj", difference: 1 }],
  ]);
  assert.deepEqual(compared.issues, []);
  assert.equal(compared.differences.length, 2);
  assert.equal(full.earliestUpstream.pair.reference, "map_tb.old_dut.data_i[1:0]");
  assert.equal(full.earliestUpstream.difference.startFs, "1000000");
  assert.equal(full.seed.difference.startFs, "6000000");
  assert.equal(full.dutBoundary.assessment, "tracedInputDifference");
  assert.equal(full.dutBoundary.inputCoverage, true);
  assert.equal(partial.dutBoundary.assessment, "tracedInputDifference");
  assert.equal(partial.dutBoundary.inputCoverage, false);
  assert.deepEqual(partial.dutBoundary.unmatched.map(row => row.reason),
    ["partialPackedPort", "unmappedPort"]);
});

for (const [simulator, mappedFixture] of [
  ["VCS", process.env.WAVE_TEST_VCS_SPLIT_DUT_BOUNDARY],
  ["Verilator", process.env.WAVE_TEST_VERILATOR_SPLIT_DUT_BOUNDARY],
]) test(simulator + " compares packed bit permutations and tracks boundary coverage", {
  skip: !mappedFixture,
}, () => {
  const scope = { dutScope: "map_tb.new_dut", referenceDutScope: "map_tb.old_dut" };
  const [compared, full, partial, invalid, bitSeed] = callTraceMcp(mappedFixture, [
    ["wave_compare", { project: "permuted.waveproj" }],
    ["wave_trace_divergence", { ...scope, project: "permuted.waveproj", difference: 1 }],
    ["wave_trace_divergence", { ...scope, project: "partial-permuted.waveproj", difference: 1 }],
    ["wave_compare", { project: "invalid-permutation.waveproj" }],
    ["wave_trace_divergence", { ...scope, project: "permuted.waveproj", difference: 0 }],
  ]);
  assert.deepEqual(compared.issues, []);
  assert.equal(compared.differences.length, 2);
  assert.deepEqual([compared.firstDifference.referenceValue, compared.firstDifference.candidateValue], ["00", "10"]);
  assert.equal(full.dutBoundary.assessment, "tracedInputDifference");
  assert.equal(full.dutBoundary.inputCoverage, true);
  assert.equal(partial.dutBoundary.inputCoverage, false);
  assert.deepEqual(invalid.issues.map(row => row.reason), ["invalidSlice", "invalidSlice"]);
  assert.deepEqual(bitSeed.coverage.map(row => row.signal), [
    "map_tb.old_dut.data_i[0]", "map_tb.old_dut.data_i[1]",
    "map_tb.new_dut.lower_i[0]", "map_tb.new_dut.lower_i[1]",
  ]);
});

const coordinateFixture = process.env.WAVE_TEST_PACKED_COORDINATES;
test("compares SystemVerilog coordinates across VCS split FSDB and Verilator flattened VCD", {
  skip: !coordinateFixture,
}, () => {
  const [comparison, invalid, trace, inferred, unbound, inferredTrace] = callTraceMcp(coordinateFixture, [
    ["wave_compare", { project: "cross.waveproj" }],
    ["wave_compare", { project: "invalid.waveproj" }],
    ["wave_trace_divergence", { project: "cross.waveproj" }],
    ["wave_compare", { project: "auto.waveproj" }],
    ["wave_compare", { project: "auto-unbound.waveproj" }],
    ["wave_trace_divergence", { project: "auto.waveproj" }],
  ]);
  assert.equal(comparison.complete, true);
  assert.equal(comparison.pairs.length, 6);
  assert.equal(comparison.differences.length, 1);
  const difference = comparison.firstDifference;
  assert.deepEqual(comparison.pairs[difference.pair], {
    reference: "coords_tb.packed_bus@[1:0][0:3]{(0,3)}",
    candidate: "coords_tb.flat_bus[0]",
  });
  assert.deepEqual([difference.startFs, difference.referenceValue, difference.candidateValue], ["5000000", "1", "0"]);
  assert.deepEqual(invalid.issues.map(({ reason }) => reason),
    ["invalidCoordinate", "unavailableCoordinate", "invalidCoordinate"]);
  assert.deepEqual(trace.issues, []);
  assert.equal(trace.coverage.length, 2);
  assert.equal(inferred.complete, true);
  assert.deepEqual(inferred.pairs, comparison.pairs);
  assert.deepEqual(inferred.differences, comparison.differences);
  assert.deepEqual(inferredTrace.seed, trace.seed);
  assert.equal(unbound.complete, false);
  assert.equal(unbound.firstDifference, null);
  assert.ok(unbound.issues.length > 0);
  assert.ok(unbound.issues.every(({ reason }) => reason === "coordinateDimensionsUnavailable"));
});

const coordinateBoundaryFixture = process.env.WAVE_TEST_PACKED_DUT_BOUNDARY;
test("counts DUT packed coordinates across split FSDB records and flattened VCD", {
  skip: !coordinateBoundaryFixture,
}, () => {
  const port = "coordinate_tb.dut.data_i";
  const reports = callTraceMcp(coordinateBoundaryFixture,
    ["full", "cross", "partial", "overlap", "absent"].map(project => [
      "wave_trace_divergence", {
        project: project + ".waveproj", difference: 1, dutScope: "coordinate_tb.dut",
      },
    ]));
  const [full, cross, partial, overlap, absent] = reports.map(report => report.dutBoundary);
  assert.ok(reports.every(({ seed }) => seed.difference.startFs === "6000000"));
  for (const { earliestUpstream, issues, dutBoundary } of reports.slice(0, 2)) {
    const endpoint = port + "@[1:0][0:3]{(1,0)}";
    assert.equal(dutBoundary.assessment, "tracedInputDifference");
    assert.equal(earliestUpstream.pair.candidate, endpoint);
    assert.equal(earliestUpstream.difference.startFs, "1000000");
    assert.ok(earliestUpstream.evidence.some(({ path }) =>
      path.join(" ") === [endpoint, "coordinate_tb.dut.stage", "coordinate_tb.dut.q"].join(" ")));
    assert.deepEqual(issues, []);
  }
  for (const boundary of [full, cross, partial, overlap]) {
    const input = boundary.changes.find(row => row.direction === "input");
    assert.equal(input.reference, port + "@[1:0][0:3]{(1,0)}");
    assert.equal(input.difference.startFs, "1000000");
    assert.deepEqual(boundary.issues, []);
    assert.deepEqual(boundary.coordinateCoverage.map(row => [row.side, row.name, row.totalBits]),
      [["reference", port, 8], ["candidate", port, 8]]);
  }
  for (const boundary of [full, cross]) {
    assert.equal(boundary.inputCoverage, true);
    assert.deepEqual(boundary.coordinateCoverage.map(row => [row.coveredBits, row.missingOffsets]),
      [[8, []], [8, []]]);
  }
  assert.equal(partial.inputCoverage, false);
  assert.deepEqual(partial.coordinateCoverage.map(row => [row.coveredBits, row.missingOffsets]),
    [[7, [[0, 0]]], [7, [[0, 0]]]]);
  assert.ok(partial.unmatched.every(row => row.reason === "partialPackedPort"));
  assert.equal(overlap.inputCoverage, false);
  assert.deepEqual(overlap.mappingIssues.map(row => row.reason), ["overlappingMappings", "overlappingMappings"]);
  assert.deepEqual(overlap.coordinateCoverage.map(row => row.coveredBits), [8, 8]);
  assert.equal(absent.inputCoverage, false);
  assert.equal(absent.unmatched[0].reason, "unresolvedPackedPort");
  assert.equal(absent.issues[0].reason, "unavailableCoordinate");
});

test("starts RTL traces from equivalent packed coordinate bits in FSDB and VCD", {
  skip: !coordinateBoundaryFixture,
}, () => {
  const port = "coordinate_tb.dut.data_i";
  const endpoint = port + "@[1:0][0:3]{(1,0)}";
  const other = port + "@[1:0][0:3]{(0,0)}";
  const cases = [
    ["candidate.fsdb", "simv.daidir", port + "[1][0]"],
    ["candidate.vcd", "obj_dir/Vcoordinate_tb.tree.json", port + "[7]"],
  ];
  const replies = callTraceMcp(coordinateBoundaryFixture, [
    ...cases.flatMap(([waveform, design, physical]) => {
      const args = { waveform, filelist: "sources.f", output: "trace" };
      const timed = { ...args, tick: "1000", historyStart: "0" };
      return [
        ["wave_open", { path: waveform }],
        ["wave_design_attach", { waveform, path: design }],
        ["wave_trace_context", { ...timed, signal: physical }],
        ["wave_trace_context", { ...timed, signal: port + "@{(1,0)}" }],
        ["wave_trace_loads", { ...args, signal: endpoint }],
        ["wave_trace_loads", { ...args, signal: other }],
      ];
    }),
    ["wave_trace_divergence", { project: "cross.waveproj", difference: 0 }],
  ]);
  for (const [index, [, , physical]] of cases.entries()) {
    const [direct, explicit, loads, otherLoads] = replies.slice(index * 6 + 2, index * 6 + 6);
    for (const trace of [direct, explicit]) {
      assert.equal(trace.bitSelection.bit, 7);
      const key = trace.root + ":7";
      assert.equal(trace.context.waveformBindings[key], physical);
      assert.equal(trace.context.waveformCoordinates[key], endpoint);
      assert.ok(trace.context.temporalTrace.nodes.some(node =>
        node.signal === trace.root && node.bit === 7 &&
        node.tick === "1000" && node.value === "1"));
    }
    assert.equal(loads.bitSelection.bit, 7);
    assert.equal(loads.assignments.filter(row => row.kind === "nonblocking").length, 2);
    assert.equal(otherLoads.bitSelection.bit, 3);
    assert.deepEqual(otherLoads.assignments, []);
  }
  const divergence = replies.at(-1);
  assert.deepEqual(divergence.issues, []);
  assert.equal(divergence.seed.pair.reference, endpoint);
  assert.equal(divergence.earliestUpstream.pair.reference, "coordinate_tb.data_i@[1:0][0:3]{(1,0)}");
});

const livePackedCoordinates = process.env.WAVE_TEST_VCS_LIVE_PACKED_COORDINATES;
test("projects live samples using the full declaration when the reference FSDB stores rows", {
  skip: !coordinateBoundaryFixture || !livePackedCoordinates,
}, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-live-coordinates-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const fixture = path.resolve(coordinateBoundaryFixture);
  const port = "coordinate_tb.dut.data_i";
  const waveform = path.join(fixture, "candidate.fsdb");
  const query = { waveform, filelist: path.join(fixture, "sources.f"),
    output: "trace", tick: "2000", historyStart: "0" };
  const cases = [
    [port + "@{(1,0)}", 7, "1", "[1][0]", "(1,0)"],
    [port + "[1][0]", 7, "1", "[1][0]", "(1,0)"],
    [port + "@{(0,0)}", 3, "0", "[0][0]", "(0,0)"],
  ];
  const [, , , stepped, ...traces] = callTraceMcp(directory, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "simv.daidir") }],
    ["wave_live_start", { backend: "vcs", program: path.resolve(livePackedCoordinates),
      cwd: directory, plusargs: ["+candidate"], signals: ["coordinate_tb.clk", port, "coordinate_tb.data_i"] }],
    ["wave_live_control", { action: "stepClock", signal: "coordinate_tb.clk", cycles: 1 }],
    ...cases.map(([signal]) => ["wave_live_trace", { ...query, signal }]),
  ]);
  assert.equal(stepped.snapshot.values[port], "10000000");
  for (const [index, [, bit, value, physical, point]] of cases.entries()) {
    const { context, root } = traces[index];
    const key = root + ":" + bit;
    const node = context.temporalTrace.nodes[0];
    assert.deepEqual([node.signal, node.bit, node.value], [root, bit, value]);
    assert.equal(context.waveformBindings[key], port + physical);
    assert.equal(context.waveformCoordinates[key], port + "@[1:0][0:3]{" + point + "}");
  }
});

const verilatorLiveCoordinates = process.env.WAVE_TEST_VERILATOR_LIVE_PACKED_COORDINATES;
test("resolves Verilator live TOP scope for packed coordinates in an unprefixed VCD", {
  skip: !verilatorLiveCoordinates,
}, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-verilator-coordinates-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const fixture = path.resolve(verilatorLiveCoordinates);
  const dut = "coordinate_tb.dut";
  const port = dut + ".data_i";
  const waveform = path.join(fixture, "candidate.vcd");
  const query = { waveform, filelist: path.join(fixture, "sources.f"),
    output: "trace", tick: "2000", historyStart: "0" };
  const step = ["wave_live_control", { action: "stepClock", signal: "TOP.coordinate_tb.clk", cycles: 1 }];
  const [, , , paused, selected, other, physical, , downstream] = callTraceMcp(directory, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: path.join(fixture, "obj_dir/Vcoordinate_tb.tree.json") }],
    ["wave_live_start", { program: path.join(fixture, "obj_dir/Vcoordinate_tb"), cwd: directory, plusargs: ["+candidate"] }],
    step,
    ...["@{(1,0)}", "@{(0,0)}", "[7]"].map((suffix) => ["wave_live_trace", { ...query, signal: port + suffix }]),
    step,
    ["wave_live_trace", { ...query, signal: dut + ".q", tick: "6000" }],
  ]);
  assert.equal(paused.snapshot.values["TOP." + port], "10000000");
  for (const [result, bit, value, point] of [
    [selected, 7, "1", "(1,0)"], [other, 3, "0", "(0,0)"], [physical, 7, "1", "(1,0)"],
  ]) {
    const { context, root } = result;
    const key = root + ":" + bit;
    assert.deepEqual([context.temporalTrace.nodes[0].bit, context.temporalTrace.nodes[0].value], [bit, value]);
    assert.equal(context.waveformBindings[key], port + "[" + bit + "]");
    assert.equal(context.waveformCoordinates[key], port + "@[1:0][0:3]{" + point + "}");
  }
  const input = downstream.signals.find(({ instance, name }) => instance === dut && name === "data_i");
  const graph = downstream.context.temporalTrace;
  assert.ok(graph.nodes.some(({ signal, bit, tick, value }) =>
    signal === input.id && bit === 7 && tick === "1000" && value === "1"));
  assert.equal(downstream.context.waveformCoordinates[input.id + ":7"], port + "@[1:0][0:3]{(1,0)}");
});

const partialPackedDump = process.env.WAVE_TEST_VCS_PARTIAL_PACKED_DUMP;
test("keeps captured packed fan-in and identifies required bits missing from a partial VCS FSDB", {
  skip: !partialPackedDump,
}, () => {
  const waveform = "trimmed-candidate.fsdb";
  const port = "coordinate_tb.dut.data_i";
  const shape = port + "@[1:0][0:3]";
  const [, , trace, compared, divergence] = callTraceMcp(partialPackedDump, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_trace_context", {
      waveform, filelist: "sources.f", signal: "coordinate_tb.dut.q",
      tick: "6000", historyStart: "0", output: "trace",
    }],
    ["wave_compare", { project: "full.waveproj" }],
    ["wave_trace_divergence", { project: "full.waveproj", difference: 1, dutScope: "coordinate_tb.dut" }],
  ]);
  const input = trace.signals.find(entry => entry.instance === "coordinate_tb.dut" && entry.name === "data_i");
  assert.equal(trace.context.waveformCoordinates[input.id + ":7"], shape + "{(1,0)}");
  assert.ok(!trace.context.unmapped.includes(input.id));
  assert.ok(trace.context.temporalTrace.gaps.some(gap =>
    gap.signal === input.id && gap.bit === 3 && gap.reason === "waveformBitsUnavailable"));
  const coverage = trace.context.packedWaveformCoverage.find(row => row.signal === input.id);
  assert.deepEqual([coverage.coveredBits, coverage.totalBits, coverage.missingOffsets], [4, 8, [[0, 3]]]);
  assert.equal(compared.issues.length, 8);
  assert.ok(compared.issues.every(row => row.reason === "unavailableCoordinate"));
  assert.equal(divergence.earliestUpstream.pair.candidate, shape + "{(1,0)}");
  const boundary = divergence.dutBoundary;
  assert.equal(boundary.assessment, "tracedInputDifference");
  assert.equal(boundary.inputCoverage, false);
  assert.deepEqual(boundary.unmatched.map(row => row.reason), ["partialPackedPort", "partialPackedPort"]);
  assert.deepEqual(boundary.coordinateCoverage.map(row => [row.coveredBits, row.totalBits, row.missingOffsets]),
    [[4, 8, [[0, 3]]], [4, 8, [[0, 3]]]]);
  for (const row of boundary.coordinateCoverage)
    assert.deepEqual(row.unavailableCoordinates, [0, 1, 2, 3].map(bit => shape + "{(0," + bit + ")}"));
});

const parameterizedCoordinates = process.env.WAVE_TEST_PARAMETERIZED_COORDINATES;
test("specializes packed coordinate reads and writes using each elaborated instance", {
  skip: !parameterizedCoordinates,
}, () => {
  for (const [run, waveform, design] of [
    ["candidate", "candidate.fsdb", "simv.daidir"],
    ["verilator", "candidate.vcd", "obj_dir/Vparameter_coordinate_tb.tree.json"],
  ]) {
    const instances = [["narrow", 3, 5], ["wide", 5, 9]];
    const [, , ...replies] = callTraceMcp(parameterizedCoordinates, [
      ["wave_open", { path: waveform }],
      ["wave_design_attach", { waveform, path: design }],
      ...instances.flatMap(([name]) => {
        const instance = "parameter_coordinate_tb." + name;
        const args = { waveform, filelist: "sources.f", output: "trace" };
        return [
          ["wave_trace_context", { ...args, signal: instance + ".q", tick: "6000", historyStart: "1" }],
          ["wave_trace_drivers", { ...args, signal: instance + ".lanes@{(1,0)}" }],
          ["wave_trace_divergence", { project: run + "-" + name + ".waveproj", difference: 1 }],
        ];
      }),
    ]);
    for (const [i, [name, cols, bit]] of instances.entries()) {
      const [trace, drivers, divergence] = replies.slice(i * 3, i * 3 + 3);
      const instance = "parameter_coordinate_tb." + name;
      const endpoint = instance + ".lanes@[1:0][0:" + (cols - 1) + "]{(1,0)}";
      const lanes = trace.signals.find(row => row.name === "lanes");
      assert.deepEqual(lanes.packedDimensions, [[1, 0], [0, cols - 1]]);
      assert.equal(trace.context.waveformCoordinates[lanes.id + ":" + bit], endpoint);
      assert.ok(trace.assignments.some(({ value }) =>
        value?.op === "select" && value.args.join(",") === [lanes.id, bit, bit].join(",")));
      assert.equal(drivers.bitSelection.bit, bit);
      assert.deepEqual(drivers.assignments.find(row => row.kind === "continuous").targetRange, [bit, bit]);
      assert.deepEqual(divergence.issues, []);
      assert.equal(divergence.earliestUpstream.pair.candidate, endpoint);
      assert.equal(divergence.earliestUpstream.difference.startFs, "1000000");
      assert.equal(divergence.seed.difference.startFs, "6000000");
    }
  }
});

const dynamicCoordinates = process.env.WAVE_TEST_DYNAMIC_COORDINATES;
test("traces the sampled dynamic packed coordinates and their selector signals", {
  skip: !dynamicCoordinates,
}, () => {
  const scope = "dynamic_coordinate_tb.dut.";
  for (const [waveform, design] of [
    ["candidate.fsdb", "simv.daidir"],
    ["candidate.vcd", "obj_dir/Vdynamic_coordinate_tb.tree.json"],
  ]) {
    const [, , first, second, lane, outside] = callTraceMcp(dynamicCoordinates, [
      ["wave_open", { path: waveform }],
      ["wave_design_attach", { waveform, path: design }],
      ...[["q", "2000"], ["q", "6000"], ["lane[0]", "2000"], ["q", "10000"]].map(([signal, tick]) => [
        "wave_trace_context", { waveform, signal: scope + signal, tick, historyStart: "0", output: "trace", filelist: "sources.f" },
      ]),
    ]);
    for (const [trace, bit, coordinate, selectors] of [
      [first, 5, "1,0", ["col", "row"]],
      [second, 4, "1,1", ["col", "row"]],
      [lane, 5, "1,0", ["row"]],
    ]) {
      const lanes = trace.signals.find(row => row.name === "lanes" && row.instance === "dynamic_coordinate_tb.dut");
      assert.equal(trace.context.waveformCoordinates[lanes.id + ":" + bit], scope + "lanes@[1:0][0:2]{(" + coordinate + ")}");
      const { nodes, edges } = trace.context.temporalTrace;
      const indexNames = edges.filter(edge => edge.role === "index")
        .map(edge => trace.signals.find(signal => signal.id === nodes[edge.source].signal).name);
      assert.deepEqual(indexNames.sort(), selectors);
    }
    if (waveform.endsWith(".fsdb")) {
      assert.equal(outside.context.temporalTrace.nodes[0].value, "x");
      assert.equal(outside.context.waveformCoordinates, undefined);
    }
  }
});

const partialDynamicCoordinates = process.env.WAVE_TEST_PARTIAL_DYNAMIC_COORDINATES;
test("resolves dynamic reads backed by a partial packed dump", {
  skip: !partialDynamicCoordinates,
}, () => {
  const scope = "dynamic_coordinate_tb.dut.";
  const waveform = "trimmed-candidate.fsdb";
  const [, , , ...traces] = callTraceMcp(partialDynamicCoordinates, [
    ["wave_open", { path: waveform }],
    ["wave_search", { waveform, query: scope + "lanes" }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ...["q", "lane[0]"].flatMap(signal => ["2000", "6000"].map(tick => [
      "wave_trace_context", {
        waveform, signal: scope + signal, tick, historyStart: "0",
        output: "trace", filelist: "sources.f",
      },
    ])),
  ]);
  for (const [captured, missing] of [traces.slice(0, 2), traces.slice(2)]) {
    const lanesId = trace => trace.signals.find(signal =>
      signal.name === "lanes" && signal.instance === scope.slice(0, -1)).id;
    const endpoint = scope + "lanes@[1:0][0:2]";
    assert.equal(captured.context.waveformCoordinates[lanesId(captured) + ":5"], endpoint + "{(1,0)}");
    assert.ok(captured.context.assignmentCandidates.candidates.some(candidate =>
      candidate.status === "consistentWithObservations" && candidate.value?.match === true));
    assert.ok(missing.context.temporalTrace.gaps.some(gap =>
      gap.reason === "waveformBitsUnavailable" && gap.signal === lanesId(missing) &&
      gap.bit === 2 && gap.coordinate === endpoint + "{(0,0)}"));
    assert.ok(!missing.context.temporalTrace.nodes.some(node => node.signal === lanesId(missing)));
  }
});

const sameTickPackedRead = process.env.WAVE_TEST_SAME_TICK_PACKED_READ;
test("uses the recorded evaluation to resolve a packed index that changes in the same tick", {
  skip: !sameTickPackedRead,
}, () => {
  const instance = "same_tick_coordinate_tb";
  const waveform = "probe/trace.vcd";
  const query = { waveform, signal: instance + ".q", tick: "5000", historyStart: "0", output: "trace", filelist: "sources.f" };
  const [, , map, ambiguous, recorded] = callTraceMcp(sameTickPackedRead, [
    ["wave_open", { path: waveform }],
    ["wave_design_attach", { waveform, path: "simv.daidir" }],
    ["wave_execution_map", { waveform, instance, signal: "q", captureOperands: true }],
    ["wave_trace_context", query],
    ["wave_trace_context", { ...query, executionLog: "probe/sealed.jsonl" }],
  ]);
  assert.deepEqual(map.statements[0].sampleOperands, ["lanes", "row", "col"]);
  assert.equal(ambiguous.context.waveformCoordinates, undefined);
  const ambiguousCol = ambiguous.signals.find(signal => signal.name === "col").id;
  assert.ok(ambiguous.context.temporalTrace.gaps.some(row =>
    row.signal === ambiguousCol && row.tick === "5000" && row.reason === "unprovenPackedIndexOrder"));
  const { nodes, edges } = recorded.context.temporalTrace;
  assert.deepEqual(nodes[0].recordedWriter.evaluation.operandValues, { lanes: "110000", row: "1", col: "00" });
  assert.equal(nodes[0].recordedWriter.evaluation.ordinal, 0);
  assert.equal(nodes[0].recordedWriter.commitOrdinal, 3);
  assert.deepEqual(Object.values(recorded.context.waveformCoordinates), [instance + ".lanes@[1:0][0:2]{(1,0)}"]);
  const col = recorded.signals.find(signal => signal.name === "col").id;
  assert.deepEqual(edges.filter(edge => edge.target === 0 && nodes[edge.source].signal === col)
    .map(edge => [edge.role, edge.rhsSampleEvidence, nodes[edge.source].value]),
  [["index", "recordedEvaluation", "00"]]);
});

for (const [name, kind, ordinal, range, operands, fixture] of [
  ["NBA bit", "nonblocking", 3, [5, 5], { row: "1", col: "00" },
    process.env.WAVE_TEST_SAME_TICK_PACKED_WRITE],
  ["blocking bit", "blocking", 2, [5, 5], { row: "1", col: "00" },
    process.env.WAVE_TEST_SAME_TICK_PACKED_BLOCKING_BIT],
  ["blocking row", "blocking", 2, [5, 3], { row: "1" },
    process.env.WAVE_TEST_SAME_TICK_PACKED_BLOCKING_ROW],
]) {
  test("matches a same-tick packed " + name + " commit to its captured destination", {
    skip: !fixture,
  }, () => {
    const instance = "same_tick_write_tb";
    const waveform = "probe/trace.vcd";
    const query = { waveform, signal: instance + ".lanes[5]", tick: "5000", historyStart: "0", output: "trace", filelist: "sources.f" };
    const [, , map, waveformOnly, recorded] = callTraceMcp(fixture, [
      ["wave_open", { path: waveform }],
      ["wave_design_attach", { waveform, path: "simv.daidir" }],
      ["wave_execution_map", { waveform, instance, signal: "lanes" }],
      ["wave_trace_context", query],
      ["wave_trace_context", { ...query, executionLog: "probe/sealed.jsonl" }],
    ]);
    assert.equal(map.statements[0].kind, kind);
    assert.deepEqual(map.statements[0].packedTarget, {
      selectors: Object.keys(operands), dimensions: [[1, 0], [0, 2]],
    });
    assert.equal(waveformOnly.context.temporalTrace.nodes[0].recordedWriter, undefined);
    const { nodes, edges } = recorded.context.temporalTrace;
    assert.equal(nodes[0].bit, 5);
    assert.deepEqual(nodes[0].recordedWriter.targetRange, range);
    assert.equal(nodes[0].recordedWriter.commitOrdinal, ordinal);
    assert.deepEqual(nodes[0].recordedWriter.evaluation.operandValues, operands);
    for (const [selector, value] of Object.entries(operands)) {
      const id = recorded.signals.find(signal => signal.name === selector).id;
      assert.deepEqual(edges.filter(edge => edge.target === 0 && nodes[edge.source].signal === id)
        .map(edge => [edge.role, edge.rhsSampleEvidence, nodes[edge.source].value]),
      [["index", "recordedEvaluation", value]]);
    }
  });
}

const packedWrites = process.env.WAVE_TEST_PACKED_WRITES;
test("attributes dynamic packed writes to the sampled bit or row", {
  skip: !packedWrites,
}, () => {
  for (const [waveform, design] of [
    ["candidate.fsdb", "simv.daidir"],
    ["candidate.vcd", "obj_dir/Vpacked_write_tb.tree.json"],
  ]) {
    const [, , ...traces] = callTraceMcp(packedWrites, [
      ["wave_open", { path: waveform }],
      ["wave_design_attach", { waveform, path: design }],
      ...[
        ["lanes@{(1,0)}", "2000"], ["lanes@{(1,1)}", "6000"],
        ["lane_bank@{(1,0)}", "2000"], ["lane_bank@{(0,1)}", "10000"],
        ["lanes@{(1,0)}", "6000"], ["lanes@{(0,2)}", "14000"],
      ].map(([signal, tick]) => ["wave_trace_context", {
        waveform, filelist: "sources.f", signal: "packed_write_tb.dut." + signal,
        tick, historyStart: "0", output: "trace",
      }]),
    ]);
    for (const [index, range, selectors] of [
      [0, [5, 5], ["col", "row"]], [1, [4, 4], ["col", "row"]],
      [2, [5, 3], ["row"]], [3, [2, 0], ["row"]],
    ]) {
      const trace = traces[index];
      const candidate = trace.context.assignmentCandidates.candidates.find(row => row.targetIndex);
      assert.equal(candidate.status, "consistentWithObservations");
      assert.equal(candidate.value.match, true);
      assert.deepEqual(candidate.targetIndex.targetRange, range);
      const graph = trace.context.temporalTrace;
      const indexNames = graph.edges.filter(edge => edge.role === "index")
        .map(edge => trace.signals.find(signal => signal.id === graph.nodes[edge.source].signal).name);
      assert.deepEqual(indexNames.sort(), selectors);
    }
    for (const [index, status] of [[4, "differentBit"], [5, "outOfRange"]]) {
      const candidate = traces[index].context.cursorWriters.candidates.find(row => row.targetIndex);
      assert.equal(candidate.status, "contradictedByObservations");
      assert.equal(candidate.targetIndex.status, status);
    }
  }
});

const projectedOrderFixture = process.env.WAVE_TEST_VCS_PROJECTED_ORDER;
test("VCS FSDB anchors a permuted same-tick difference to each bit's recorded transition", {
  skip: !projectedOrderFixture,
}, () => {
  const project = "ordered.waveproj";
  const [comparison, trace] = callTraceMcp(projectedOrderFixture, [
    ["wave_compare", { project }],
    ["wave_trace_divergence", { project }],
  ]);
  assert.equal(comparison.firstDifference.startFs, "5000000");
  assert.deepEqual(comparison.firstDifference.orderedChanges, {
    reference: ["01", "00"],
    candidate: ["01", "11", "00"],
  });
  assert.deepEqual(trace.projectedTransitions, [
    { side: "reference", signal: "tb.q[0]", orderAtTick: 0 },
    { side: "reference", signal: "tb.q[1]", orderAtTick: 2 },
    { side: "candidate", signal: "tb.q[0]", orderAtTick: 1 },
    { side: "candidate", signal: "tb.q[1]", orderAtTick: 1 },
  ]);
  assert.deepEqual(trace.coverage.map(({ side, signal }) => [side, signal]), [
    ["reference", "tb.q[1]"], ["candidate", "tb.q[0]"], ["candidate", "tb.q[1]"],
  ]);
  assert.deepEqual(trace.issues, []);
});

const toleranceOrderFixture = process.env.WAVE_TEST_VCS_TOLERANCE_ORDER;
test("VCS FSDB traces a zero-width tolerance mismatch to exact fan-in changes", {
  skip: !toleranceOrderFixture,
}, () => {
  const project = "fanin.waveproj";
  const [comparison, trace, restored] = callTraceMcp(toleranceOrderFixture, [
    ["wave_compare", { project }],
    ["wave_trace_divergence", { project }],
    ["wave_trace_divergence", {
      project: "fanin.nce", referenceProject: "fanin-reference.waveproj", candidateProject: "fanin-candidate.waveproj",
    }],
  ]);
  assert.deepEqual(comparison.firstDifference.changeOrders, { reference: 0, candidate: 1 });
  assert.equal(comparison.firstDifference.endFsExclusive, comparison.firstDifference.startFs);
  assert.deepEqual(trace.upstream.map(item => item.evidence.map(event => [event.signal, event.tick, event.orderAtTick])), [
    [["tb.intermediate", "5000", 1]], [["tb.drive", "5000", 1]],
  ]);
  assert.equal(restored.seed.difference.nativeCode, 510);
  assert.equal(restored.nativeRule, path.resolve(toleranceOrderFixture, "fanin.ncr"));
  assert.deepEqual(restored.seed.difference.changeOrders, comparison.firstDifference.changeOrders);
  assert.deepEqual(restored.upstream, trace.upstream);
});

const openTitanRegression = process.env.WAVE_TEST_OPENTITAN_REGRESSION;
const gatedFanInFixture = process.env.WAVE_TEST_VCS_GATED_FANIN;
test("nCompare combined triggers retain native fan-in intervals and verify held inputs", {
  skip: !gatedFanInFixture,
}, () => {
  const [trace] = callTraceMcp(gatedFanInFixture, [["wave_trace_divergence", {
    project: "gated.nce", referenceProject: "reference.waveproj", candidateProject: "candidate.waveproj",
  }]], 60000);
  assert.deepEqual(trace.issues, []);
  assert.equal(trace.seed.difference.startFs, "19000000");
  const upstream = Object.fromEntries(trace.upstream.map(item => [item.pair.reference, item]));
  for (const name of ["tb.intermediate", "tb.drive"]) {
    assert.equal(upstream[name].difference.nativeCode, 510);
    assert.equal(upstream[name].difference.endFsExclusive, "27000000");
    assert.deepEqual(upstream[name].evidence.map(row => [row.side, row.tick, row.heldAtTick]), [
      ["reference", "17000", "19000"], ["candidate", "8000", "19000"],
    ]);
  }
});

const gatedSoCFixture = process.env.WAVE_TEST_VCS_GATED_SOC;
const changingGateFixture = process.env.WAVE_TEST_VCS_CHANGING_GATE;
const gatedPhaseFixture = process.env.WAVE_TEST_VCS_GATED_PHASE;
const gatedPartialFixture = process.env.WAVE_TEST_VCS_GATED_PARTIAL;
const gatedSuffixFixture = process.env.WAVE_TEST_VCS_GATED_SUFFIX;
const gatedOffsetCountFixture = process.env.WAVE_TEST_VCS_GATED_OFFSET_COUNT;
const gatedCycleTouchFixture = process.env.WAVE_TEST_VCS_GATED_CYCLE_TOUCH;
const gatedCycleFallFixture = process.env.WAVE_TEST_VCS_GATED_CYCLE_FALL;
test("Workbench preserves directional spans from shifted single-enable strobes", {
  skip: !gatedSuffixFixture,
}, () => {
  const rules = [
    "a-b-cycle2", "b-a-cycle2", "d-a-clockh", "a-d-clockh",
    "extra-full-late4-clockh", "extra-late4-full-clockh", "extra-late4-full-cycle2",
  ];
  const rows = callTraceMcp(gatedSuffixFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const extract = result => ({
    differences: result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(extract(workbench), extract(native), rule);
  }
});

test("Workbench preserves Verdi's signed spans across multiple skipped strobes", {
  skip: !gatedOffsetCountFixture,
}, () => {
  const rules = [
    "n2-s2-rc-c2", "n2-s2-rc-ch", "n3-s3-rc-ch", "n5-s2-cr-c2",
    "n5-s2-rc-ch", "n5-s3-rc-c0", "n5-s3-rc-c2", "n5-s3-rc-ch",
  ];
  const rows = callTraceMcp(gatedOffsetCountFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const spans = result => result.differences.map(row => [
    row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
    row.referenceValue, row.candidateValue,
  ]);
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(spans(workbench), spans(native), rule);
    assert.deepEqual(workbench.conditionExhaustions, [], rule);
  }
});

test("Workbench counts zero-width cycle boundaries for differences and exhaustion", {
  skip: !gatedCycleTouchFixture,
}, () => {
  const rules = [
    "9-39_v_29-49_w2", "29-49_v_9-39_w2", "8-19_v_19-29_w2",
    "9-39_v_39-59_w2", "39-59_v_9-39_w2", "9-29_v_10-29_w2", "10-29_v_9-29_w2",
    "more/9-17_v_8-37_w1", "more/8-37_v_9-17_w1", "more/18-57_v_8-47_w1",
  ];
  const rows = callTraceMcp(gatedCycleTouchFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = result => ({
    differences: result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench preserves cycle closures, including a strobe at the falling enable edge", {
  skip: !gatedCycleFallFixture,
}, () => {
  const rules = [
    "10-27_v_10-27", "10-17_v_18-27", "18-27_v_10-17", "10-47_v_30-67", "40-67_v_10-37",
    "10-17_v_12-16", "changing/cand-37-28-0", "changing/cand-37-28-1",
    "changing/cand-37-38-1", "changing/pairs/a38-b0-q0", "changing/pairs/a38-b39-q0",
    "changing/mixed/i0-t28-r0", "changing/mixed/i1-t18-r1",
    "soc/titan-shift0", "soc/nova-shift0",
    "soc/titan-shift-1", "soc/nova-shift-1",
  ];
  const rows = callTraceMcp(gatedCycleFallFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = result => ({
    differences: result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench reports partial strobes, signed spans and exhaustion for held signals", {
  skip: !gatedPartialFixture,
}, () => {
  const rules = [
    "pre-clockhr", "premid-cycle2c", "prefix-clocksc", "suffix-clockhr",
    "after-clockhc", "beyond-cycle2r", "p-medium-late-one-clockh0",
  ];
  const rows = callTraceMcp(gatedPartialFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = result => ({
    differences: result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench compares equivalent strobes and reports an exhausted side with its own time", {
  skip: !gatedPhaseFixture,
}, () => {
  const rules = [
    "d-outer-cycle2c", "d-two-clocksr", "foreign-clockhc",
    "e-pre-cycle2-d", "never-cycle2c", "e-narrow-clockh-d", "never-clockhc",
  ];
  const rows = callTraceMcp(gatedPhaseFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const extract = result => ({
    differences: result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(extract(workbench), extract(native), rule);
  }
});

const cycleBoundaryFixture = process.env.WAVE_TEST_VCS_CYCLE_BOUNDARY;
const cycleEnableGapFixture = process.env.WAVE_TEST_VCS_CYCLE_ENABLE_GAP;
const cycleResumeFixture = process.env.WAVE_TEST_VCS_CYCLE_RESUME;
const cyclePulseFixture = process.env.WAVE_TEST_VCS_CYCLE_PULSE;
const cycleActiveFixture = process.env.WAVE_TEST_VCS_CYCLE_ACTIVE;
const cycleMultiEdgeFixture = process.env.WAVE_TEST_VCS_CYCLE_MULTIEDGE;
const cycleReopenFixture = process.env.WAVE_TEST_VCS_CYCLE_REOPEN;
const cycleFinalGateFixture = process.env.WAVE_TEST_VCS_CYCLE_FINAL_GATE;
const cycleAcrossEnablesFixture = process.env.WAVE_TEST_VCS_CYCLE_ACROSS_ENABLES;
const cycleFinalGapFixture = process.env.WAVE_TEST_VCS_CYCLE_FINAL_GAP;
const cycleCutoffFixture = process.env.WAVE_TEST_VCS_CYCLE_CUTOFF;
const cycleInitialGapFixture = process.env.WAVE_TEST_VCS_CYCLE_INITIAL_GAP;
const cycleFirstGapFixture = process.env.WAVE_TEST_VCS_CYCLE_FIRST_GAP;
const cycleEarlierGapFixture = process.env.WAVE_TEST_VCS_CYCLE_EARLIER_GAP;
const nativeApertureFixture = process.env.WAVE_TEST_VCS_NATIVE_APERTURE_TRACE;
const nativeRegressionFixture = process.env.WAVE_TEST_VCS_NATIVE_REGRESSION;
const nativeMultiWindowFixture = process.env.WAVE_TEST_NATIVE_MULTI_WINDOW_RANKING;
const nativePairGroupsFixture = process.env.WAVE_TEST_NATIVE_PAIR_GROUP_RANKING;
const nativeStrobeSampleFixture = process.env.WAVE_TEST_NATIVE_STROBE_SAMPLES;
const nativeFutureValueFixture = process.env.WAVE_TEST_NATIVE_FUTURE_VALUES;
const nativePartialReplayFixture = process.env.WAVE_TEST_NATIVE_PARTIAL_REPLAY;
const nativeOrderedFutureFixture = process.env.WAVE_TEST_NATIVE_ORDERED_FUTURE_VALUES;
const nativeDurationRankingFixture = process.env.WAVE_TEST_NATIVE_DURATION_RANKING;
const nativeInactiveTailFixture = process.env.WAVE_TEST_NATIVE_INACTIVE_TAIL;

test("Regression diagnosis binds native comparison inputs and selects by verified sample time", {
  skip: !nativeRegressionFixture,
}, () => {
  const fixture = path.resolve(nativeRegressionFixture);
  const failure = (run, record, file = "regression.json") => ["wave_regression_triage", {
    path: file, failure: { run, record },
  }];
  const [earlyRule, rule, earlyReport, report, missing, wrong] = callTraceMcp(fixture, [
    failure("rule", 1), failure("rule", 2), failure("report", 1), failure("report", 2),
    failure("missing", 2, "missing.json"), failure("wrong", 2, "wrong.json"),
  ], 150000);
  for (const early of [earlyRule, earlyReport]) {
    assert.equal(early.candidateFailureFs, "3000000");
    assert.equal(early.reason, "noDifferenceAtOrBeforeFailure");
    assert.equal(early.coverage.unresolvedNativeSamples, undefined);
  }
  for (const traced of [rule, report]) {
    assert.equal(traced.selected.candidateEvidenceFs, "4000000");
    assert.equal(traced.selected.candidateEvidenceSource, "verifiedSample");
    assert.equal(traced.selected.difference.candidateStartFs, "3000000");
    assert.equal(traced.divergence.earliestUpstream.pair.candidate, "zero_rank_tb.drive");
    assert.ok(traced.divergence.earliestUpstream.evidence.some(row => row.side === "candidate" && row.tick === "1"));
    const ranking = traced.divergence.waveformRanking;
    assert.equal(ranking.verifiedBy, "nativeComparisonReplay");
    assert.equal(ranking.measure, "pairedSamples");
    assert.equal(ranking.coverage.candidateCutoffFs, "4000000");
    assert.deepEqual(ranking.candidates.map(row => [row.pair.candidate, row.total, row.mismatch]),
      [["zero_rank_tb.drive", "1", "1"]]);
    assert.deepEqual(ranking.unranked, []);
  }
  assert.equal(missing.reason, "unresolvedComparisonSamples");
  assert.equal(missing.coverage.unresolvedNativeSamples, 1);
  assert.equal(wrong.reason, "comparisonRunMismatch");
});

test("Regression groups retain the first failure and diagnose a later one with verified samples", {
  skip: !nativeRegressionFixture,
}, () => {
  const workspace = path.resolve(nativeRegressionFixture);
  const request = options => ["wave_regression_triage", { path: "regression.json", ...options }];
  const [listing] = callTraceMcp(workspace, [request()]);
  const group = listing.groups.find(item => item.failures.some(row => row.run === "rule"));
  const [report] = callTraceMcp(workspace, [request({ group: group.key })], 120000);
  assert.equal(report.runs.length, 2);
  for (const run of report.runs) {
    assert.equal(run.record, 1);
    assert.equal(run.firstFailure.reason, "noDifferenceAtOrBeforeFailure");
    assert.equal(run.firstFailure.candidateFailureFs, "3000000");
    assert.deepEqual(run.supplementalRecords, [2]);
    assert.equal(run.diagnosedRecord, 2);
    assert.equal(run.candidateFailureFs, "4000000");
    assert.equal(run.selected.candidateEvidenceSource, "verifiedSample");
    assert.equal(run.earliestUpstream.pair.candidate, "zero_rank_tb.drive");
  }
});

test("Regression group diagnosis reaches eligible samples after many early failures", {
  skip: !nativeRegressionFixture,
}, t => {
  const source = path.resolve(nativeRegressionFixture);
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "wave-regression-index-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const manifest = JSON.parse(fs.readFileSync(path.join(source, "regression.json"), "utf8"));
  const archived = manifest.runs.find(run => run.name === "report");
  const event = JSON.parse(fs.readFileSync(path.resolve(source, archived.events), "utf8").split("\n")[0]);
  const events = Array.from({ length: 1001 }, (_, index) => {
    const tick = String(3000 + index);
    return JSON.stringify({ ...event, attempt: tick, tick, endTick: tick });
  });
  fs.writeFileSync(path.join(workspace, "events.jsonl"), events.join("\n") + "\n");
  fs.writeFileSync(path.join(workspace, "regression.json"), JSON.stringify({ ...manifest,
    reference: path.resolve(source, manifest.reference),
    runs: [{ ...archived, project: path.resolve(source, archived.project), comparison: path.resolve(source, archived.comparison),
      scale: "1ps", events: "events.jsonl" }],
  }));
  const request = options => ["wave_regression_triage", { path: "regression.json", ...options }];
  const [listing] = callTraceMcp(workspace, [request()]);
  const [report] = callTraceMcp(workspace, [request({ group: listing.groups[0].key })], 120000);
  const [run] = report.runs;
  assert.equal(report.totalFailures, 1001);
  assert.equal(run.record, 1);
  assert.equal(run.firstFailure.candidateFailureFs, "3000000");
  assert.deepEqual(run.supplementalRecords, [1001]);
  assert.equal(run.diagnosedRecord, 1001);
  assert.equal(run.selected.candidateEvidenceFs, "4000000");
  assert.equal(run.earliestUpstream.pair.candidate, "zero_rank_tb.drive");
});

test("Direct native divergence traces the verified strobe rather than the report anchor", {
  skip: !nativeRegressionFixture,
}, () => {
  const workspace = path.resolve(nativeRegressionFixture);
  const manifest = JSON.parse(fs.readFileSync(path.join(workspace, "regression.json"), "utf8"));
  const reports = callTraceMcp(workspace, manifest.runs.filter(run => ["rule", "report"].includes(run.name)).map(run =>
    ["wave_trace_divergence", { project: run.comparison, difference: 0,
      referenceProject: manifest.reference, candidateProject: run.project }]), 120000);
  assert.equal(reports.length, 2);
  for (const report of reports) {
    assert.equal(report.seed.difference.candidateStartFs, "3000000");
    assert.equal(report.seed.difference.candidateSampleFs, "4000000");
    assert.equal(report.seed.difference.candidateTick, "4");
    assert.equal(report.earliestUpstream.pair.candidate, "zero_rank_tb.drive");
    assert.equal(report.seedSampleSource, "verifiedSample");
    const upstream = report.earliestUpstream;
    assert.equal(upstream.sampleSource, "verifiedSample");
    assert.equal(upstream.difference.candidateStartFs, "3000000");
    assert.equal(upstream.difference.candidateSampleFs, "4000000");
    assert.equal(upstream.comparisonTimeFs, "4000000");
    assert.equal(report.scope.endFs, "4000000");
    assert.ok(upstream.evidence.some(row => row.side === "candidate" && row.tick === "1" && row.heldAtTick === "4"));
  }
});

const sampledDutBoundary = process.env.WAVE_TEST_VCS_SAMPLED_DUT_BOUNDARY;
const skewedDutBoundary = process.env.WAVE_TEST_VCS_SKEWED_DUT_BOUNDARY;
test("DUT boundary follows the verified native sampling horizon", {
  skip: !sampledDutBoundary,
}, () => {
  const reports = callTraceMcp(path.resolve(sampledDutBoundary), ["ncr", "nce"].map(extension =>
    ["wave_trace_divergence", { project: "boundary." + extension, dutScope: "boundary_tb.dut",
      referenceProject: "reference.waveproj", candidateProject: "candidate.waveproj" }]), 90000);
  for (const report of reports) {
    const boundary = report.dutBoundary;
    assert.equal(report.seed.difference.startFs, "0");
    assert.equal(boundary.range.endFs, "4000000");
    assert.equal(boundary.assessment, "tracedInputDifference");
    assert.equal(boundary.inputCoverage, true);
    const drive = boundary.changes.find(row => row.candidate === "boundary_tb.dut.drive");
    assert.equal(drive.difference.startFs, "1000000");
    assert.equal(drive.linked, true);
    assert.deepEqual(drive.upstreamSample, { referenceFs: "0", candidateFs: "4000000", comparisonTimeFs: "4000000" });
  }
});

test("DUT boundary compares identical input waveforms at different verified sample times", {
  skip: !skewedDutBoundary,
}, () => {
  const workspace = path.resolve(skewedDutBoundary);
  const [continuous, ...reports] = callTraceMcp(workspace, [
    ["wave_compare", { project: "continuous.nce" }],
    ...["ncr", "nce"].map(extension => ["wave_trace_divergence", {
      project: "boundary." + extension, dutScope: "boundary_tb.dut",
      referenceProject: "reference.waveproj", candidateProject: "candidate.waveproj",
    }]),
  ], 90000);
  assert.equal(continuous.nativeReport.comparedSignals, 3);
  assert.deepEqual(continuous.differences.map(row => continuous.pairs[row.pair].candidate), ["boundary_tb.dut.sampled"]);
  for (const report of reports) {
    const boundary = report.dutBoundary;
    assert.equal(boundary.assessment, "sampledInputDifferenceObserved");
    assert.ok(boundary.changes.every(row => row.direction === "output"));
    assert.equal(boundary.sampled.referenceFs, "0");
    assert.equal(boundary.sampled.candidateFs, "4000000");
    assert.equal(boundary.sampled.inputCoverage, true);
    assert.deepEqual(boundary.sampled.changes.filter(row => row.direction === "input")
      .map(row => [row.candidate, row.referenceValue, row.candidateValue, row.linked]).sort(), [
      ["boundary_tb.dut.drive", "0", "1", false], ["boundary_tb.dut.launch", "0", "1", false],
    ]);
  }
});

const orderedDutBoundary = process.env.WAVE_TEST_VCS_ORDERED_DUT_BOUNDARY;
test("DUT boundary uses each port's ordered history at the selected tick", {
  skip: !orderedDutBoundary,
}, () => {
  const [report] = callTraceMcp(path.resolve(orderedDutBoundary), [
    ["wave_trace_divergence", { project: "boundary.nce", dutScope: "boundary_tb.dut",
      referenceProject: "reference.waveproj", candidateProject: "candidate.waveproj" }],
  ]);
  const { sampled } = report.dutBoundary;
  assert.deepEqual([sampled.referenceFs, sampled.candidateFs, sampled.inputCoverage], ["5000000", "5000000", false]);
  const values = new Map(sampled.changes.map(row => [row.candidate, row]));
  assert.deepEqual(values.get("boundary_tb.dut.sampled").orders, { reference: 0, candidate: 1 });
  const steady = values.get("boundary_tb.dut.steady");
  assert.deepEqual([steady.referenceValue, steady.candidateValue, steady.orders], ["0", "1", undefined]);
  const drive = values.get("boundary_tb.dut.drive");
  assert.deepEqual(drive.orders, { reference: 0, candidate: 1 });
  assert.equal(drive.linked, true);
  assert.equal(values.has("boundary_tb.dut.spare"), false);
  const [ambiguous] = sampled.issues;
  assert.equal(ambiguous.port.candidate, "boundary_tb.dut.spare");
  assert.equal(ambiguous.side, "candidate");
  assert.equal(ambiguous.reason, "ambiguousPortSampleOrder");
  assert.deepEqual(ambiguous.values, ["0", "1"]);
});

test("Native regression ranking counts paired samples from each selected window up to failure", {
  skip: !nativeMultiWindowFixture,
}, () => {
  const cases = [
    { run: "gapped-ncr", record: 3, expected: "1", secondStart: "5000000", firstEnd: "4000000" },
    { run: "post-sample-nce", record: 2, expected: "1", secondStart: "6000000", firstEnd: "5000000" },
    { run: "post-sample-nce", record: 3, expected: "2", secondStart: "6000000", firstEnd: "5000000" },
  ];
  const results = callTraceMcp(path.resolve(nativeMultiWindowFixture), cases.map(({ run, record }) =>
    ["wave_regression_triage", { path: "regression.json", failure: { run, record } }]), 150000);
  for (const [index, { expected, secondStart, firstEnd, record }] of cases.entries()) {
    const { selected, divergence } = results[index];
    assert.equal(selected.candidateEvidenceFs, "4000000");
    const ranking = divergence.waveformRanking;
    assert.equal(ranking.verifiedBy, "nativeComparisonReplay");
    assert.equal(ranking.measure, "pairedSamples");
    assert.equal(ranking.coverage.candidateCutoffFs, record === 2 ? "4000000" : "6000000");
    assert.deepEqual(ranking.coverage.windows.map(({ reference }) => [reference.startFs, reference.endFs]),
      [["0", firstEnd], [secondStart, "8000000"]]);
    assert.deepEqual(ranking.candidates.map(row => [row.pair.candidate, row.total, row.mismatch]),
      [["zero_rank_tb.drive", expected, expected]]);
    assert.deepEqual(ranking.unranked, []);
  }
});

test("Native ranking binds repeated endpoint names to the selected comparison group", {
  skip: !nativePairGroupsFixture,
}, () => {
  const cases = ["reused-ncr", "reused-nce", "appended-ncr", "shifted-nce", "matching-settings-nce"];
  const reports = callTraceMcp(path.resolve(nativePairGroupsFixture), cases.map(run =>
    ["wave_regression_triage", { path: "regression.json", failure: { run, record: 2 } }]), 150000);
  for (const [index, report] of reports.entries()) {
    const name = cases[index];
    assert.equal(report.selected.candidateEvidenceFs, "3000000", name);
    const ranking = report.divergence.waveformRanking;
    if (name === "matching-settings-nce") {
      assert.deepEqual(ranking.candidates, [], name);
      assert.equal(ranking.unranked[0].issues[0].reason, "nativeSamplingReplayMismatch");
    } else {
      assert.equal(ranking.verifiedBy, "nativeComparisonReplay", name);
      assert.deepEqual(ranking.candidates.map(row => [row.pair.candidate, row.mismatch, row.total]),
        [["zero_rank_tb.drive", "1", "2"]], name);
      assert.deepEqual(ranking.unranked, [], name);
    }
  }
});

test("Native regression sample binding ignores an identical untriggered difference", {
  skip: !nativePairGroupsFixture,
}, () => {
  const reports = callTraceMcp(path.resolve(nativePairGroupsFixture), ["ncr", "nce"].map(run =>
    ["wave_regression_triage", { path: "seed/regression.json", failure: { run, record: 1 } }]), 90000);
  for (const report of reports) {
    assert.equal(report.coverage.unresolvedNativeSamples, undefined);
    assert.equal(report.selected.candidateEvidenceSource, "verifiedSample");
    assert.equal(report.selected.candidateEvidenceFs, "3000000");
  }
});

test("Native gated strobe diagnosis verifies samples for reported full-width slices", {
  skip: !nativeStrobeSampleFixture,
}, () => {
  for (const [design, time, upstream] of [
    ["opentitan", "370000000", "rv32a_atomic_adapter_tb.dut.selected_hart[0:0]"],
    ["nova", "65000000", "dual_tag_tb.dut.arbiter_output[37:0]"],
  ]) {
    const reports = callTraceMcp(path.resolve(nativeStrobeSampleFixture, design), ["ncr", "nce"].map(run =>
      ["wave_regression_triage", { path: "regression.json", failure: { run, record: 1 } }]), 150000);
    for (const report of reports) {
      assert.equal(report.coverage.unresolvedNativeSamples, undefined, design);
      assert.equal(report.selected.candidateEvidenceSource, "verifiedSample", design);
      assert.equal(report.selected.candidateEvidenceFs, time, design);
      assert.equal(report.selected.difference.referenceSampleFs, time, design);
      assert.equal(report.divergence.earliestUpstream.pair.candidate, upstream, design);
    }
  }
});

test("Shifted native comparisons distinguish later recorded values from the report anchor", {
  skip: !nativeFutureValueFixture,
}, () => {
  const workspace = path.resolve(nativeFutureValueFixture);
  const manifest = JSON.parse(fs.readFileSync(path.join(workspace, "regression.json"), "utf8"));
  const bound = { referenceProject: manifest.reference, candidateProject: manifest.runs[0].project };
  const [rule, report, trace, shifted, reversed] = callTraceMcp(workspace, [
    ...["ncr", "nce"].map(run => ["wave_regression_triage", { path: "regression.json", failure: { run, record: 1 } }]),
    ["wave_trace_divergence", { ...bound, project: "1_400/rule.nce", difference: 1 }],
    ...["1_400", "-1_400"].map(directory =>
      ["wave_compare", { project: `${directory}/rule.ncr`, engine: "workbench" }]),
  ], 150000);
  const value = { side: "candidate", anchorFs: "389000000", anchorValue: "00", reportedValue: "10",
    windowEndFs: "399000000", recordedFs: "455000000" };
  for (const [comparison, expected] of [[shifted, value], [reversed, {
    side: "reference", anchorFs: "390000000", anchorValue: "00", reportedValue: "01",
    windowEndFs: "400000000", recordedFs: "455000000",
  }]]) {
    assert.equal(comparison.complete, true);
    assert.equal(comparison.differences.length, 2);
    const future = comparison.differences[1];
    assert.deepEqual(future.nativeOutOfWindowValues, [expected]);
    assert.equal(future.startFs, "390000000");
    assert.equal(future.referenceSampleFs, undefined);
    assert.equal(future.candidateSampleFs, undefined);
  }
  for (const diagnosis of [rule, report]) {
    assert.equal(diagnosis.selected.candidateEvidenceFs, "369000000");
    assert.equal(diagnosis.coverage.unresolvedNativeSamples, 1);
    assert.deepEqual(diagnosis.coverage.nativeOutOfWindowValues, [{ difference: 1, pair: diagnosis.selected.pair, ...value }]);
  }
  assert.deepEqual(trace.seed.difference.nativeOutOfWindowValues, [value]);
  assert.equal(trace.seed.difference.candidateSampleFs, undefined);
  assert.ok(trace.issues.some(row => row.side === "candidate" && row.reason.includes("455000000 fs")));
  assert.equal(trace.complete, false);
});

test("Regression keeps verified native samples when another signal pair cannot be replayed", {
  skip: !nativePartialReplayFixture,
}, () => {
  const reports = callTraceMcp(path.resolve(nativePartialReplayFixture),
    ["missing-same-ncr", "missing-other-nce", "stale-nce"].map(run =>
      ["wave_regression_triage", { path: "regression.json", failure: { run, record: 1 } }]), 240000);
  for (const report of reports.slice(0, 2)) {
    assert.equal(report.selected.candidateEvidenceSource, "verifiedSample");
    assert.equal(report.selected.candidateEvidenceFs, "369000000");
    assert.equal(report.coverage.unresolvedNativeSamples, 1);
    assert.deepEqual(report.coverage.nativeSampleReplay.issues.map(issue => [issue.side, issue.reason,
      issue.pair[issue.side].split(".").at(-1)]), [
      ["candidate", "missingSignal", "no_such_signal"], ["reference", "missingSignal", "no_such_signal"],
    ]);
  }
  assert.equal(reports[2].selected, undefined);
  assert.equal(reports[2].reason, "unresolvedComparisonSamples");
});

test("Ordered shifted periodic comparison retains future values without duplicating a sustained mismatch", {
  skip: !nativeOrderedFutureFixture,
}, () => {
  const directories = ["ordered-glitch-1-400", "ordered-future-glitch-1-400", "ordered-steady-0-400"];
  const reports = callTraceMcp(path.resolve(nativeOrderedFutureFixture), directories.flatMap(directory => [
    ["wave_compare", { project: `${directory}/rule.ncr`, engine: "workbench" }],
    ["wave_compare", { project: `${directory}/rule.nce` }],
  ]), 90000);
  const timeline = report => report.differences.map(row => [row.startFs, row.endFsExclusive,
    row.candidateStartFs, row.candidateEndFsExclusive, row.referenceValue, row.candidateValue]);
  for (const [index, directory] of directories.entries()) {
    const [portable, native] = reports.slice(index * 2, index * 2 + 2);
    assert.equal(portable.complete, true, directory);
    assert.equal(portable.differences.length, 2, directory);
    assert.deepEqual(timeline(portable), timeline(native), directory);
    const future = portable.differences[1];
    assert.equal(future.nativeOutOfWindowValues[0].recordedFs, "455000000", directory);
    assert.equal(future.candidateSampleFs, undefined, directory);
  }
});

test("Native gated ranking measures aligned windows through the candidate failure time", {
  skip: !nativeDurationRankingFixture,
}, () => {
  for (const [design, cutoff, total, difference, paths] of [
    ["opentitan", "373000000", "8000000", "3000000", ["rv32a_atomic_adapter_tb.dut.selected_hart[0:0]"]],
    ["nova", "68000000", "3000000", "3000000", [
      "dual_tag_tb.dut.arbiter_output[37:0]", "dual_tag_tb.dut.i_arbiter.data_o[37:0]",
    ]],
  ]) {
    const reports = callTraceMcp(path.resolve(nativeDurationRankingFixture, design), ["ncr", "nce"].map(run =>
      ["wave_regression_triage", { path: "regression.json", failure: { run, record: 1 } }]), 150000);
    for (const report of reports) {
      const ranking = report.divergence.waveformRanking;
      assert.equal(ranking.verifiedBy, "nativeComparisonReplay", design);
      assert.equal(ranking.coverage.candidateCutoffFs, cutoff, design);
      assert.equal(ranking.measure, "durationFs", design);
      assert.deepEqual(ranking.candidates.map(row => [row.pair.candidate, row.total, row.mismatch]),
        paths.map(name => [name, total, difference]), design);
      assert.deepEqual(ranking.unranked, [], design);
    }
  }
});

test("Native duration ranking excludes the inactive tail of a shifted difference", {
  skip: !nativeInactiveTailFixture,
}, () => {
  const reports = callTraceMcp(path.resolve(nativeInactiveTailFixture), ["ncr", "nce"].map(run =>
    ["wave_regression_triage", { path: "regression.json", failure: { run, record: 1 } }]), 150000);
  for (const report of reports) {
    const ranking = report.divergence.waveformRanking;
    assert.equal(ranking.verifiedBy, "nativeComparisonReplay");
    assert.equal(ranking.coverage.candidateCutoffFs, "398000000");
    assert.equal(ranking.total, "20000000");
    assert.deepEqual(ranking.candidates.map(row => [row.pair.candidate, row.mismatch]), [
      ["rv32a_atomic_adapter_tb.dut.atomic_req_valid_i[1:0]", "11000000"],
      ["rv32a_atomic_adapter_tb.atomic_req_valid[1:0]", "11000000"],
      ["rv32a_atomic_adapter_tb.dut.selected_valid", "1000000"],
    ]);
    assert.deepEqual(ranking.unranked, []);
    assert.equal(report.coverage.unresolvedNativeSamples, 1);
  }
});

test("Traces mixed-period nCompare rows with their original signal pair order", {
  skip: !nativeApertureFixture,
}, () => {
  const fixture = path.resolve(nativeApertureFixture);
  const cases = [
    { rule: "0-8-3-1-sampled", difference: 1, referenceEnd: "8000000" },
    { rule: "0-8-3-1-drive", difference: 0, referenceEnd: "0" },
    { rule: "0-8-3-1-gate", difference: 1, referenceEnd: "0" },
    { rule: "triple/gate-sampled-drive", difference: 2, referenceEnd: "0" },
    { rule: "packed", difference: 1, referenceEnd: "0", packed: true },
  ];
  const reports = callTraceMcp(fixture, cases.map(({ rule, difference, packed }) => ["wave_trace_divergence", {
    project: `${rule}/rule.nce`, difference,
    referenceProject: path.join(fixture, packed ? "packed/reference/run.waveproj" : "reference.waveproj"),
    candidateProject: path.join(fixture, packed ? "packed/candidate/run.waveproj" : "candidate.waveproj"),
  }]), 120000);
  for (const [index, { rule, referenceEnd, packed }] of cases.entries()) {
    const trace = reports[index];
    const range = packed ? "[3:0]" : "";
    assert.equal(trace.nativeRule, path.join(fixture, `${rule}/rule.ncr`));
    assert.equal(trace.seed.pair.reference, "zero_rank_tb.sampled" + range);
    const row = trace.seed.difference;
    assert.deepEqual([row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive],
      ["6000000", referenceEnd, "3000000", "4000000"]);
    const exhaustion = ({ side, startFs, endFs }) => [side, startFs, endFs];
    assert.deepEqual(trace.conditionExhaustions.map(exhaustion), [["reference", "6000000", "8000000"]]);
    const upstream = trace.earliestUpstream;
    assert.equal(upstream.pair.reference, "zero_rank_tb.drive" + range);
    assert.deepEqual(upstream.conditionExhaustions.map(exhaustion), [["reference", "6000000", "8000000"]]);
    assert.ok(upstream.evidence.some(({ side, tick, heldAtTick, value }) =>
      side === "candidate" && tick === "1" && heldAtTick === "3" && value === (packed ? "0001" : "1")));
    assert.deepEqual(trace.issues, []);
  }
});

for (const [gateCount, fixture, rules] of [
  [2, cycleFirstGapFixture, [
    "sim/vcs/19-28-38-53-i1-r",
    "sim/verilator/19-28-38-72-i0-c",
    "two-19_26_28-i0-e45-c",
    "alt-21_28_48_59_69-i1-e90-r",
    "boundary-19_29_38-i1-e52-c",
    "boundary-19_28_48_59-i1-e95-r",
  ]],
  [3, cycleEarlierGapFixture, [
    "sim/vcs/19-48-59-0-i1-c",
    "sim/verilator/19-28-38-53-i0-r",
    "early-19_28_38_85-i1-e95-c",
    "early-19_28_53-i1-e62-c",
    "phase-21_28_82-i1-e96-c",
  ]],
]) {
  test(`Workbench matches nCompare for repeated changes after the first gap with ${gateCount} enable intervals`, {
    skip: !fixture,
  }, () => {
    const results = callTraceMcp(fixture, rules.flatMap(rule => [
      ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
      ["wave_compare", { project: rule + "/rule.nce" }],
    ]));
    const records = report => ({
      differences: report.differences.map(row => [
        row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
        row.referenceValue, row.candidateValue,
      ]),
      exhaustions: report.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
        [side, startFs, endFs, startTick]),
    });
    for (const [index, rule] of rules.entries()) {
      const [workbench, native] = results.slice(2 * index, 2 * index + 2);
      assert.equal(workbench.complete, true, rule);
      assert.deepEqual(records(workbench), records(native), rule);
    }
  });
}

test("Four enable intervals with an early gap change use the native nCompare rule", {
  skip: !cycleEarlierGapFixture,
}, () => {
  const project = "four/four-19_28_38-i0-e100-c/rule.ncr";
  const [workbench, native] = callTraceMcp(cycleEarlierGapFixture, [
    ["wave_compare", { project, engine: "workbench" }],
    ["wave_compare", { project }],
  ]);
  assert.equal(workbench.complete, false);
  assert.match(workbench.issues[0].reason, /requires Verdi nCompare/);
  assert.equal(native.complete, true);
  assert.deepEqual(native.differences.map(({ startFs, endFsExclusive }) => [startFs, endFsExclusive]), [
    ["25000000", "28000000"], ["38000000", "48000000"],
    ["57000000", "79000000"], ["87000000", "98000000"],
  ]);
});

const cycleBothFutureFixture = process.env.WAVE_TEST_VCS_CYCLE_BOTH_FUTURE;
const cyclePairedTransitionFixture = process.env.WAVE_TEST_VCS_CYCLE_PAIRED_TRANSITION;
const cyclePairedCrossingFixture = process.env.WAVE_TEST_VCS_CYCLE_PAIRED_CROSSING;
const cycleAsyncEnableFixture = process.env.WAVE_TEST_VCS_CYCLE_ASYNC_ENABLE;
const cycleMissingStrobeFixture = process.env.WAVE_TEST_VCS_CYCLE_MISSING_STROBE;
const cycleRepeatedLossFixture = process.env.WAVE_TEST_VCS_CYCLE_REPEATED_LOSS;
const cycleFourEnableFixture = process.env.WAVE_TEST_VCS_CYCLE_FOUR_ENABLE;
const cycleFiveEnableFixture = process.env.WAVE_TEST_VCS_CYCLE_FIVE_ENABLE;
const cycleSixEnableFixture = process.env.WAVE_TEST_VCS_CYCLE_SIX_ENABLE;
const cycleLaterEnableFixture = process.env.WAVE_TEST_VCS_CYCLE_LATER_ENABLE;
const cycleLeadingEnableFixture = process.env.WAVE_TEST_VCS_CYCLE_LEADING_ENABLE;
for (const [scope, fixture, rules] of [
  ["during a shared enable", cyclePairedTransitionFixture, [
    "sim/vcs/28-28-65-i1-ref", "sim/verilator/52-58-65-i1-cand",
    "three-58-i0--three-58-i1-e95", "skew/phase-22-i0--phase-26-i0-e69",
  ]],
  ["across a shared enable boundary", cyclePairedCrossingFixture, [
    "sim/vcs/19-28-45-i1-ref", "sim/verilator/49-65-95-i1-ref",
    "sim/vcs/82-85-95-i0-cand", "sim/verilator/17-18-75-i1-ref",
  ]],
]) {
  test(`Workbench retains nCompare values and endpoints when both sides change ${scope}`, {
    skip: !fixture,
  }, () => {
    const results = callTraceMcp(fixture, rules.flatMap(rule => [
      ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
      ["wave_compare", { project: rule + "/rule.nce" }],
    ]));
    const records = report => ({
      differences: report.differences.map(row => [
        row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
        row.referenceValue, row.candidateValue,
      ]),
      exhaustions: report.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
        [side, startFs, endFs, startTick]),
    });
    for (const [index, rule] of rules.entries()) {
      const [workbench, native] = results.slice(2 * index, 2 * index + 2);
      assert.equal(workbench.complete, true, rule);
      assert.deepEqual(records(workbench), records(native), rule);
    }
  });
}

for (const [name, fixture, rules] of [
  ["offset enable edges over the same cycle grid", cycleAsyncEnableFixture, [
    "sim/vcs/gap-e65-p0-i1-ref",
    "sim/verilator/close-e65-p0-i1-cand",
    "sim/vcs/count-e95-p1-i0-ref",
    "sim/verilator/middle-e65-p1-i0-cand",
  ]],
  ["missing strobes and skipped enables with held values", cycleMissingStrobeFixture, [
    "sim/vcs/missing_first_cycle-e65-p0-i1-ref",
    "sim/verilator/missing_middle_cycle-e95-p0-i1-cand",
    "sim/vcs/narrow_cycle-e95-p0-i1-ref",
    "sim/verilator/missing_middle_gate-e95-p0-i1-cand",
  ]],
  ["missing strobes across successive enables", cycleRepeatedLossFixture, [
    "sim/vcs/repeated_open-e95-p0-i1-ref",
    "sim/verilator/repeated_close-e75-p0-i1-cand",
    "sim/vcs/middle_clip-e95-p0-i1-cand",
    "base-steady-i0--left-3-steady-i1-e69",
  ]],
  ["resuming comparison in the fourth enable", cycleFourEnableFixture, [
    "sim/vcs/repeated_close-e107-p0-i1-ref",
    "sim/verilator/middle_empty-e107-p0-i1-cand",
    "sim/vcs/middle_clip-e96-p0-i1-ref",
    "base-steady-i0--short-third-steady-i1-e104",
  ]],
  ["resuming comparison in the fifth enable", cycleFiveEnableFixture, [
    "sim/vcs/fourth_clip-e135-p0-i1-ref",
    "sim/verilator/repeated_close-e119-p0-i1-cand",
    "sim/vcs/repeated_open-e110-p0-i1-ref",
    "empty-third-steady-i1--base-steady-i0-e136",
  ]],
  ["resuming comparison in the sixth enable", cycleSixEnableFixture, [
    "sim/vcs/middle_clip-e149-p0-i1-ref",
    "sim/verilator/repeated_open-e149-p0-i1-cand",
    "sim/vcs/repeated_close-e132-p0-i1-ref",
    "fourth-clip-steady-i1--base-steady-i0-e159",
  ]],
  ["resuming comparison in the seventh and eighth enables", cycleLaterEnableFixture, [
    "sim/vcs/middle_clip-e214-p0-i1-ref",
    "sim/verilator/repeated_open-e214-p0-i1-cand",
    "sim/vcs/repeated_open-cutoff-e198",
    "stable-steady-i1--base-steady-i0-e224",
  ]],
  ["paired transitions after a leading strobe boundary", cycleLeadingEnableFixture, [
    "sim/vcs/28-29-e95-ref",
    "sim/verilator/52-58-e95-cand",
    "leading/base-27-i0--first-31-i0-e95",
    "leading-gap/base-21-i0--first-28-i0-e95",
    "leading-gap/base-22-i0--first-24-i0-e95",
  ]],
]) {
  test(`Workbench matches nCompare for ${name}`, { skip: !fixture }, () => {
    const results = callTraceMcp(fixture, rules.flatMap(rule => [
      ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
      ["wave_compare", { project: rule + "/rule.nce" }],
    ]));
    const records = report => ({
      differences: report.differences.map(row => [
        row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
        row.referenceValue, row.candidateValue,
      ]),
      exhaustions: report.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
        [side, startFs, endFs, startTick]),
    });
    for (const [index, rule] of rules.entries()) {
      const [workbench, native] = results.slice(2 * index, 2 * index + 2);
      assert.equal(workbench.complete, true, rule);
      assert.deepEqual(records(workbench), records(native), rule);
    }
  });
}

test("Workbench defers a ninth enable opening at the selection end to nCompare", {
  skip: !cycleLeadingEnableFixture,
}, () => {
  const rule = "base-steady-i0--fourth-clip-steady-i1-e222/rule";
  assert.throws(() => callTraceMcp(cycleLeadingEnableFixture, [
    ["wave_compare", { project: rule + ".ncr", engine: "workbench" }],
  ]), /Different enabled strobe windows require a Verdi nCompare rule/);
  const [native] = callTraceMcp(cycleLeadingEnableFixture, [
    ["wave_compare", { project: rule + ".ncr" }],
  ]);
  assert.equal(native.complete, true);
  assert.deepEqual(native.differences.map(({ startFs, endFsExclusive }) => [startFs, endFsExclusive]).at(-1),
    ["222000000", "199000000"]);
});

test("Workbench retains nCompare cycle results when both signals change at or after the selection end", {
  skip: !cycleBothFutureFixture,
}, () => {
  const rules = [
    "sim/vcs/49-55-45-i0-ref",
    "sim/verilator/65-74-65-i1-cand",
    "phase-75-i0--phase-82-i1-e69",
    "two-49-i0--two-49-i1-e25",
    "two-65-i0--two-73-i1-e25",
  ];
  const results = callTraceMcp(cycleBothFutureFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = report => ({
    differences: report.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: report.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = results.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench retains earlier endpoints when repeated cycle changes start during the final gap", {
  skip: !cycleInitialGapFixture,
}, () => {
  const rules = [
    "sim/vcs/49-58-68-85-i0-r",
    "sim/verilator/49-58-68-0-i1-r",
    "last-49_51_55-i1-e95-c",
    "last-49_58_68-i0-e55-c",
    "last-49_65_74-i0-e65-r",
    "alt-59_65_76-i1-e96-r",
  ];
  const results = callTraceMcp(cycleInitialGapFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = report => ({
    differences: report.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: report.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = results.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench matches nCompare when cycle transitions straddle the selection end", {
  skip: !cycleCutoffFixture,
}, () => {
  const rules = [
    "sim/vcs/39-49-0-0-i0-c",
    "sim/verilator/47-49-0-0-i1-r",
    "gap-35_49-i0-e47-r",
    "gap-37_49-i0-e47-c",
    "gap-38_49-i1-e38-r",
    "gap-48_49-i1-e48-c",
    "split-29_39-i1-e29-r",
  ];
  const results = callTraceMcp(cycleCutoffFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = report => ({
    differences: report.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: report.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = results.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench retains the side-specific nCompare intervals after a transition during the final gap", {
  skip: !cycleFinalGapFixture,
}, () => {
  const rules = [
    "sim/vcs/29-49-58-68-i0-c",
    "sim/verilator/27-49-0-0-i1-r",
    "gap-29_49_68-i1-e65-c",
    "gap-28_38_49_58-i1-e95-r",
    "phase-27_41_59_65-i0-e96-r",
  ];
  const results = callTraceMcp(cycleFinalGapFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = report => ({
    differences: report.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: report.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = results.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench retains the nCompare intervals when a mismatch crosses an enable boundary", {
  skip: !cycleAcrossEnablesFixture,
}, () => {
  const rules = [
    "sim/vcs/28-58-0-0-i0-r",
    "sim/verilator/28-38-57-85-i1-c",
    "cross-28_85-i0-e65-c",
    "phase-27_89-i1-e79-r",
    "four-37_57-i0-e97-c",
    "four-48_57-i1-e97-r",
  ];
  const results = callTraceMcp(cycleAcrossEnablesFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = report => ({
    differences: report.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: report.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = results.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench preserves earlier cycle endpoints when the first transition is in the final enable", {
  skip: !cycleFinalGateFixture,
}, () => {
  const rules = [
    "sim/vcs/58-68-78-85-i1-r",
    "sim/verilator/51-0-0-0-i0-c",
    "last-60-i1-e60-c",
    "phase-63-i0-e90-r",
    "four-58_68_78_95-i1-e97-c",
    "close-58_68_78-i0-e95-r",
    "close-58_68-i1-e95-c",
  ];
  const rows = callTraceMcp(cycleFinalGateFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = result => ({
    differences: result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench retains Verdi cycle report endpoints when the next enable is outside the selection", {
  skip: !cycleReopenFixture,
}, () => {
  const rules = [
    "sim/vcs/49-58-68-0-i0-c",
    "sim/vcs/49-58-68-0-i1-r",
    "sim/verilator/58-68-78-0-i1-c",
    "main-55-i1-e47-r",
    "phase-64-i1-e44-c",
    "one-41-i1-e37-r",
  ];
  const rows = callTraceMcp(cycleReopenFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = result => ({
    differences: result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench retains native strobe differences across several transitions in one enable", {
  skip: !cycleMultiEdgeFixture,
}, () => {
  const rules = [
    "sim/vcs/28-38-55-64-i0-c",
    "sim/vcs/29-38-55-72-i1-r",
    "sim/verilator/37-38-39-48-i1-c",
    "two-27_28_28p5-i0-e90-r",
    "pending/two-29_35_72-i0-e52-c",
    "pending/phase-31_38_74-i0-e66-c",
  ];
  const rows = callTraceMcp(cycleMultiEdgeFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = result => ({
    differences: result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench matches native strobe clipping when data changes after an enable reopens", {
  skip: !cycleActiveFixture,
}, () => {
  const rules = [
    "sim/vcs/8-18-25-70-29-0-52-on-c",
    "sim/vcs/8-18-25-70-29-55-52-on-r",
    "sim/vcs/8-18-25-70-29-55-85-off-c",
    "sim/vcs/8-18-25-70-29-72-85-off-r",
    "sim/vcs/8-18-25-28-31-70-29-55-85-off-c",
    "sim/vcs/8-18-25-28-31-70-29-55-85-off-r",
    "sim/verilator/8-18-25-70-29-72-85-on-c",
    "base-28-64-i0-e52-r",
    "base-28-64-i1-e52-r",
    "gap-restore/base-19-38-i1-e85-r",
    "gap-restore/triple-29-31-i1-e85-c",
  ];
  const rows = callTraceMcp(cycleActiveFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = result => ({
    differences: result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench preserves native exhaustion and partial spans for a pulse through enable gaps", {
  skip: !cyclePulseFixture,
}, () => {
  const rules = [
    "three-19-55-i0-e52-r", "three-29-55-i0-e60-r", "three-29-72-i0-e85-r",
    "late-19-72-i1-e52-r", "forward/three-19-38-i0-e85", "forward/three-19-69-i0-e85",
  ];
  const rows = callTraceMcp(cyclePulseFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = result => ({
    differences: result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench preserves native exhaustion when the enable reopens beyond the comparison range", {
  skip: !cycleResumeFixture,
}, () => {
  const rules = [
    "raw1-a80-b0-r", "raw1-a81-b75-r", "raw1-a84-b83-r",
    "raw1-a85-b0-r", "raw1-a90-b0-r",
    "reconvergence-wide/raw0-a69-b0-r-p5-d0-e79",
    "reconvergence-wide/raw0-a70-b0-c-p3-d0-e74",
    "reconvergence-wide/raw0-a71-b0-r-p5-d0-e74",
    "reconvergence-wide/raw0-a74-b0-r-p3-d0-e74",
    "reconvergence-wide/raw0-a74-b0-c-p10-d0-e74",
  ];
  const rows = callTraceMcp(cycleResumeFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const records = result => ({
    differences: result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]),
    exhaustions: result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
      [side, startFs, endFs, startTick]),
  });
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(records(workbench), records(native), rule);
  }
});

test("Workbench preserves native differences and exhaustion across enable gaps", {
  skip: !cycleEnableGapFixture,
}, () => {
  const rules = [
    "g0-gap0-21-off-c", "g0-gap1-29-on-c", "g0-gap1-29-on-r",
    "g1-gap0-18-on-c", "g1-gap2-41-off-r", "g4-gap2-38-on-c",
    "onset/e18-s19-c", "onset/e28-s29-r",
    "truncated/late-29-0-i0-e52", "short/q15-tail0-e34",
    "soc/titan-0-c", "soc/titan-2-r", "soc/nova-0-c", "soc/nova-2-r",
  ];
  const rows = callTraceMcp(cycleEnableGapFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const exhaustions = result => result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
    [side, startFs, endFs, startTick]);
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    const differences = result => result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(differences(workbench), differences(native), rule);
    assert.deepEqual(exhaustions(workbench), exhaustions(native), rule);
  }
});

test("Workbench compares multi-enable cycles whose data settles during the first enable", {
  skip: !cycleBoundaryFixture,
}, () => {
  const rules = ["early-t16", "f3-t28-w2c", "f3-t28-w2r", "multi-wide-2-w3"];
  const rows = callTraceMcp(cycleBoundaryFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + "/rule.nce" }],
  ]));
  const differences = ({ differences }) => differences.map(row => [
    row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
    row.referenceValue, row.candidateValue,
  ]);
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(differences(workbench), differences(native), rule);
    assert.deepEqual(workbench.conditionExhaustions, native.conditionExhaustions, rule);
  }
});

test("Workbench matches synchronized condition transitions and condition exhaustion", {
  skip: !changingGateFixture,
}, () => {
  const rules = [
    "cycle2-8-10", "clockh-8-10", "clocks-16-18", "extra-constant-cycle2",
    "extra-change-clockh", "extra-early-clocks", "end-three-26-clock0",
    "extra-reverse-clocksh", "end-three-28-w2",
  ];
  const rows = callTraceMcp(changingGateFixture, [
    ...rules.flatMap(rule => [
      ["wave_compare", { project: rule + "/rule.ncr", engine: "workbench" }],
      ["wave_compare", { project: rule + "/rule.nce" }],
    ]),
  ], 60000);
  const differences = result => result.differences.map(row => [
    row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
    row.referenceValue, row.candidateValue,
  ]);
  const exhaustions = result => result.conditionExhaustions.map(({ side, startFs, endFs, startTick }) =>
    [side, startFs, endFs, startTick]);
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.deepEqual(differences(workbench), differences(native), rule);
    assert.deepEqual(exhaustions(workbench), exhaustions(native), rule);
  }
  assert.equal(rows.at(-2).conditionExhaustions[0].startFs, "31000000");
});

test("Workbench computes synchronized OpenTitan and Nova strobes from the rule file", {
  skip: !gatedSoCFixture,
}, () => {
  const rules = [
    "cycle-width/rule", "cycle-delay/rule", "setup-four/rule", "same-edge/rule",
    "nova/cycle-width", "nova/clock-setup", "nova/clock-fall",
  ];
  const rows = callTraceMcp(gatedSoCFixture, rules.flatMap(rule => [
    ["wave_compare", { project: rule + ".ncr", engine: "workbench" }],
    ["wave_compare", { project: rule + ".nce" }],
  ]), 60000);
  const differences = result => result.differences.map(row => [
    row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
    row.referenceValue, row.candidateValue,
  ]);
  for (const [index, rule] of rules.entries()) {
    const [workbench, native] = rows.slice(2 * index, 2 * index + 2);
    assert.equal(workbench.complete, true, rule);
    assert.equal(workbench.nativeReport, undefined, rule);
    assert.deepEqual(differences(workbench), differences(native), rule);
    assert.deepEqual(workbench.stabilityViolations, native.stabilityViolations, rule);
    assert.deepEqual(workbench.conditionExhaustions, native.conditionExhaustions, rule);
  }
});

test("OpenTitan combined triggers retain the arbiter divergence across sample intervals", {
  skip: !gatedSoCFixture,
}, () => {
  const cases = [
    ["cycle-width", "370000000", "375000000", undefined],
    ["cycle-delay", "371000000", "374000000", "371000"],
    ["setup-four", "371000000", "375000000", "371000"],
  ];
  const traces = callTraceMcp(gatedSoCFixture, cases.map(([name]) => [
    "wave_trace_divergence", {
      project: name + "/rule.nce", referenceProject: "../titan-reference.waveproj",
      candidateProject: "../titan-candidate.waveproj",
    },
  ]), 180000);
  for (const [index, [name, start, end, heldAtTick]] of cases.entries()) {
    const trace = traces[index];
    assert.deepEqual(trace.issues, [], name);
    assert.equal(trace.seed.difference.startFs, start, name);
    assert.equal(trace.seed.difference.endFsExclusive, end, name);
    assert.equal(trace.earliestUpstream?.pair.candidate,
      "rv32a_atomic_adapter_tb.dut.selected_hart[0:0]", name);
    assert.ok(trace.earliestUpstream.evidence.some(event =>
      event.side === "candidate" && event.tick === "370000" &&
      event.value === "0" && event.heldAtTick === heldAtTick), name);
  }
});

test("Nova combined triggers verify both packed arbiter layers with flat waveform vectors", {
  skip: !gatedSoCFixture,
}, () => {
  const cases = [
    ["cycle-width", "65000000", "69000000", undefined],
    ["clock-setup", "71000000", "75000000", "71000"],
    ["clock-fall", "70000000", "73000000", "70000"],
  ];
  const traces = callTraceMcp(path.join(gatedSoCFixture, "nova"), cases.map(([name]) => [
    "wave_trace_divergence", {
      project: name + "-converted.nce", referenceProject: "reference-converted.waveproj",
      candidateProject: "candidate-converted.waveproj",
    },
  ]), 120000);
  for (const [index, [name, start, end, heldAtTick]] of cases.entries()) {
    const trace = traces[index];
    assert.deepEqual(trace.issues, [], name);
    assert.equal(trace.seed.difference.startFs, start, name);
    assert.equal(trace.seed.difference.endFsExclusive, end, name);
    assert.deepEqual(trace.upstream.map(row => row.pair.candidate), [
      "dual_tag_tb.dut.arbiter_output[37:0]", "dual_tag_tb.dut.i_arbiter.data_o[37:0]",
    ], name);
    for (const row of trace.upstream) {
      assert.deepEqual(row.evidence.map(event => [event.side, event.tick, event.heldAtTick]), [
        ["reference", "65000", heldAtTick], ["candidate", "65000", heldAtTick],
      ], name);
    }
  }
});

test("native VCS FSDB keeps packed struct members under their owning scopes", {
  skip: !gatedSoCFixture,
}, () => {
  const workspace = path.join(gatedSoCFixture, "nova");
  const arbiter = "dual_tag_tb.dut.arbiter_output";
  const port = "dual_tag_tb.dut.i_arbiter.data_o";
  const ref = "01000000010000000000000000000000";
  const cand = "01000000100000000000000000000000";
  const find = (scope, value) => ["wave_find_event", {
    tick: "64000", start: "64000", end: "66000",
    conditions: [{ signal: scope + ".result[31:0]", value }],
  }];
  const [reference, { signals }, { signals: flags }, refOutput, refPort, candidate, candOutput, candPort] =
    callTraceMcp(workspace, [
      ["wave_open", { path: "reference.waveproj" }],
      ["wave_search", { query: "result", limit: 64 }],
      ["wave_search", { query: "NV", limit: 64 }],
      find(arbiter, ref), find(port, ref),
      ["wave_open", { path: "candidate.waveproj" }],
      find(arbiter, cand), find(port, cand),
    ]);
  assert.equal(reference.backend, "native-fsdb");
  assert.equal(candidate.backend, "native-fsdb");
  for (const scope of [arbiter, port]) {
    assert.equal(signals.filter(signal => signal.scope === scope && signal.name === "result[31:0]").length, 1);
    assert.equal(flags.filter(signal => signal.scope === scope + ".status" && signal.name === "NV").length, 1);
  }
  assert.equal(signals.filter(signal => signal.scope === "dual_tag_tb.dut" && signal.name === "result[31:0]").length, 0);
  for (const [event, value] of [[refOutput, ref], [refPort, ref], [candOutput, cand], [candPort, cand]])
    assert.deepEqual(event, { tick: "65000", values: [value] });
});

test("Nova native FSDB traces elaborated struct fields and distinguishes anchor samples", {
  skip: !gatedSoCFixture,
}, () => {
  const workspace = path.join(gatedSoCFixture, "nova");
  const paths = [
    "dual_tag_tb.dut.arbiter_output.result[31:0]",
    "dual_tag_tb.dut.i_arbiter.data_o.result[31:0]",
  ];
  const cases = [
    ["cycle-width", "65000", undefined],
    ["clock-setup", "71000", "71000"],
    ["clock-fall", "70000", "70000"],
  ];
  const [opened, traced, ...reports] = callTraceMcp(workspace, [
    ["wave_open", { path: "reference.waveproj" }],
    ["wave_trace_context", {
      signal: "dual_tag_tb.dut.result_o", tick: "71000", historyStart: "60000", output: "trace",
    }],
    ...cases.map(([name]) => ["wave_trace_divergence", {
      project: name + ".nce", referenceProject: "reference.waveproj", candidateProject: "candidate.waveproj",
    }]),
  ], 120000);
  assert.equal(opened.backend, "native-fsdb");
  const context = traced.context;
  const graph = context.temporalTrace;
  assert.equal(context.provider.sampling, "orderedChanges");
  const packed = context.observations.filter(({ aggregateHistory }) => aggregateHistory === "fsdbMemberChanges");
  assert.deepEqual(packed.map(({ waveformSignal }) => waveformSignal), [
    "dual_tag_tb.dut.arbiter_output", "dual_tag_tb.dut.i_arbiter.data_o",
  ]);
  const expected = [
    ...["000000", "100000", "110000", "111000", "111100", "111110", "111111",
      "011111", "001111", "000111", "000011", "000001"].map(flags => "1".repeat(32) + flags),
    "01000000010000000000000000000000" + "000001",
  ];
  for (const observed of packed) {
    assert.equal(observed.width, 38);
    assert.equal(observed.value, expected.at(-1));
    assert.deepEqual(observed.history.filter(({ tick }) => tick === "65000").map(({ value }) => value),
      expected);
  }
  const scope = node => context.waveformBindings[node.signal + ":" + (node.bit ?? "")];
  assert.ok(graph.edges.some(({ source, target }) =>
    scope(graph.nodes[source]) === paths[1] && scope(graph.nodes[target]) === paths[0]));
  for (const [index, [name, tick, heldAtTick]] of cases.entries()) {
    const report = reports[index];
    assert.equal(report.seed.difference.nativeCode, 510, name);
    assert.equal(report.complete, false, name);
    assert.deepEqual(report.upstream.map(row => row.pair.candidate), paths, name);
    for (const row of report.upstream) {
      assert.equal(row.sampleSource, "nativeDifferenceStart", name);
      assert.equal(row.difference.nativeCode, undefined, name);
      assert.equal(row.difference.startFs, tick + "000", name);
      assert.equal(row.difference.endFsExclusive, row.difference.startFs, name);
      assert.deepEqual(row.evidence.map(event => [event.side, event.tick, event.heldAtTick]), [
        ["reference", "65000", heldAtTick], ["candidate", "65000", heldAtTick],
      ], name);
    }
  }
});

const structSlotFixture = process.env.WAVE_TEST_VCS_FSDB_STRUCT_SLOT;
test("Nova native FSDB keeps the aggregate order unknown with delta dumping disabled", {
  skip: !structSlotFixture,
}, () => {
  const [, trace] = callTraceMcp(structSlotFixture, [
    ["wave_open", { path: "slot.waveproj" }],
    ["wave_trace_context", {
      signal: "dual_tag_tb.dut.result_o", tick: "65000", historyStart: "60000", output: "trace",
    }],
  ]);
  assert.equal(trace.context.provider.sampling, "waveformChanges");
  const packed = trace.context.observations.filter(({ aggregateHistory }) => aggregateHistory === "fsdbMemberChanges");
  assert.equal(packed.length, 2);
  for (const observed of packed)
    assert.deepEqual(observed.history.filter(({ tick }) => tick === "65000").map(({ value }) => value),
      [undefined, "01000000010000000000000000000000000001"]);
});

const groupedRegression = process.env.WAVE_TEST_OPENTITAN_REGRESSION_GROUP;
const groupedDutBoundary = process.env.WAVE_TEST_VCS_GROUPED_DUT_BOUNDARY;
test("Regression groups preserve linked and observed DUT boundary evidence across runs", {
  skip: !groupedDutBoundary,
}, () => {
  const workspace = path.resolve(groupedDutBoundary);
  const request = options => ["wave_regression_triage", { path: "regression.json", ...options }];
  const [{ groups: [group] }] = callTraceMcp(workspace, [request()]);
  const [full, bounded] = callTraceMcp(workspace, [request({ group: group.key }),
    request({ group: group.key, maxRuns: 1 })], 180000);
  assert.equal(full.dutAttribution.complete, true);
  assert.equal(full.dutAttribution.commonAssessment, undefined);
  assert.deepEqual(full.dutAttribution.assessments, [
    { assessment: "tracedInputDifference", runs: ["continuous"] },
    { assessment: "sampledInputDifferenceObserved", runs: ["sampled"] },
  ]);
  const [drive, launch] = full.dutAttribution.inputPorts;
  assert.equal(drive.candidate, "boundary_tb.dut.drive");
  assert.deepEqual([drive.runCount, drive.seedCount, drive.linkedRunCount, drive.linkedSeedCount], [2, 2, 1, 1]);
  assert.deepEqual(drive.reports, [
    { run: "continuous", seed: "1", continuous: "linked", sampled: "linked" },
    { run: "sampled", seed: "2", sampled: "observed" },
  ]);
  assert.equal(launch.linkedRunCount, 0);
  assert.equal(bounded.dutAttribution.complete, false);
  assert.deepEqual(bounded.dutAttribution.unresolvedRuns, ["sampled"]);
  assert.equal(bounded.dutAttribution.commonAssessment, undefined);
});

test("OpenTitan groups common RTL edits across VCS seeds with per-seed reference waveforms", {
  skip: !groupedRegression,
}, () => {
  const request = options => ["wave_regression_triage", { path: "opentitan.json", ...options }];
  const [listing] = callTraceMcp(groupedRegression, [request()]);
  const group = listing.groups.find(({ label }) => label.endsWith(".RoundRobinPointerWins_A"));
  assert.ok(group.failures.length > 2);
  const [report, bounded] = callTraceMcp(groupedRegression, [
    request({ group: group.key }),
    request({ group: group.key, maxRuns: 1 }),
  ], 90000);
  assert.equal(report.totalFailures, group.failures.length);
  assert.deepEqual(report.runs.map(({ seed, candidateFailureFs }) => [seed, candidateFailureFs]),
    [["1", "375000000"], ["42", "275000000"]]);
  assert.deepEqual(report.omittedRuns, []);
  assert.ok(report.runs.every(({ waveformRanking }) =>
    waveformRanking.measure === "durationFs" && waveformRanking.candidates.length > 0));
  const boundary = report.runs[0].dutBoundary;
  assert.equal(boundary.assessment, "internalDivergenceWithPartialInputCoverage");
  assert.equal(boundary.inputCoverage, false);
  assert.ok(boundary.issues.some(issue => issue.port.candidate.endsWith(".atomic_req_i")));
  assert.equal(report.dutAttribution.assessedRuns, 2);
  assert.equal(report.dutAttribution.complete, false);
  assert.ok(report.dutAttribution.partialInputRuns.includes("OpenTitan arbiter"));
  assert.equal(report.dutAttribution.commonAssessment, undefined);
  const [change] = report.changes;
  assert.ok(change.file.endsWith("/rv32a_atomic_adapter.sv"));
  assert.equal(change.reference.start, 408);
  assert.equal(change.runCount, 2);
  assert.equal(change.seedCount, 2);
  assert.ok(change.reports.every(row => row.dutLocation === "withinDut"));
  assert.deepEqual(bounded.omittedRuns, ["OpenTitan arbiter seed 42"]);
  assert.equal(bounded.changes[0].runCount, 1);
});

test("OpenTitan regression correlates a waveform difference with the changed unsampled RTL driver", {
  skip: !openTitanRegression,
}, () => {
  const [report] = callTraceMcp(openTitanRegression, [
    ["wave_regression_triage", {
      path: "opentitan.json",
      failure: { run: "OpenTitan arbiter", record: 6 },
    }],
  ], 60000);
  assert.equal(report.candidateFailureFs, "375000000");
  assert.equal(report.divergence.earliestUpstream.pair.candidate,
    "rv32a_atomic_adapter_tb.dut.selected_hart[0:0]");
  assert.deepEqual(report.designChanges.issues, []);
  assert.equal(report.designChanges.matches.length, 1);
  const [change] = report.designChanges.matches;
  assert.ok(change.file.endsWith("/rv32a_atomic_adapter.sv"));
  assert.deepEqual(change.hunk, {
    reference: { start: 408, count: 1 },
    candidate: { start: 408, count: 1 },
  });
  assert.ok(change.evidence.some(row => row.side === "candidate" &&
    row.source === "idx" && row.tick === "370000" && row.support === "unobservedOperand"));
});

test("foreground, headless and Tcl share digital analysis and multi-run results", async (t) => {
  const { Backend } = require("../dist/backend");
  const { registerWaveForegroundTools } = require("../dist/wave-foreground-tools");
  const { tclWaveTool } = require("../dist/wave-tools");
  const root = path.resolve(__dirname, "..");
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "wave-analysis-mcp-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const file = path.join(root, "examples/demo.vcd");
  const alternate = path.join(workspace, "alternate.vcd");
  fs.writeFileSync(alternate, fs.readFileSync(file, "utf8").replace("b00101010", "b00101011"));
  const paths = [file, alternate];
  const backend = new Backend(path.join(root, "bin/wave-backend"));
  t.after(() => backend.dispose());
  const viewer = { uri: { fsPath: file }, backend, meta: await backend.request("open", { path: file }) };
  const subscriptions = [];
  t.after(async () => {
    for (const handle of subscriptions) await handle.dispose();
  });
  const foreground = registerWaveForegroundTools({
    Uri: { file: fsPath => ({ fsPath }) },
    workspace: { getConfiguration: () => ({ get: () => undefined }) },
  }, {
    context: { subscriptions, asAbsolutePath: relative => path.resolve(root, relative) },
    workspace, getCurrent: () => viewer, viewers: new Set([viewer]),
    trackTask: (_label, _file, run) => run(),
    output: { append() {}, appendLine(message) { assert.fail(message); } },
    createAnalysisTools: () => () => assert.fail("unexpected RTL query"),
  });
  const valid = { signal: "tb.dut.valid", value: "1" };
  const data = "tb.dut.data";
  const calls = [
    ["wave_sample_at_clock", { clock: "tb.dut.clk", signals: [data + "[3:0]"], start: "25", end: "35" }],
    ["wave_activity", { signals: [data] }],
    ["wave_find_windows", { conditions: [valid, { signal: data, operator: "greater", value: "101010" }] }],
    ["wave_fold_transactions", { begin: [valid], finish: [{ ...valid, value: "0" }], fields: [data] }],
    ["wave_diff", { paths }],
    ["wave_diff_clusters", { paths, clock: "tb.dut.clk" }],
    ["wave_signal_values", { signals: [data, data + "[3:0]"], time: "25ns" }],
    ["wave_find_windows", { predicate: { k: "bin", op: "LogicalAnd", l: { k: "sig", name: valid.signal },
      r: { k: "sig", name: "tb.dut.clk" } } }],
  ];
  const tclCalls = calls.map(([name, args]) =>
    ["wave_tcl", { script: `waveTool ${name} {${JSON.stringify(args)}}` }]);
  const [, ...results] = callTraceMcp(workspace, [["wave_open", { path: file }], ...calls, ...tclCalls]);
  for (const [index, [name, args]] of calls.entries()) {
    const expected = results[index];
    assert.equal(expected.complete, true, name);
    assert.deepEqual(JSON.parse(results[index + calls.length].result), expected, name);
    const direct = await foreground(name, args, new AbortController().signal);
    assert.deepEqual(JSON.parse(JSON.stringify(direct)), expected, name);
    const nodes = [{ value: name }, { value: JSON.stringify(args) }];
    assert.deepEqual(JSON.parse(await tclWaveTool(foreground, nodes, undefined, file)), expected, name);
  }
  assert.deepEqual(results[0].cycles.map(row => row.values[data + "[3:0]"]), ["1010", "0000"]);
  assert.equal(results[1].signals[0].xTicks, "10");
  assert.equal(results[1].signals[0].zTicks, "10");
  assert.deepEqual(results[2].windows, [{ start: "30", end: "40", duration: "10", openEnded: false }]);
  assert.equal(results[3].transactions[0].durationTicks, "20");
  assert.equal(results[4].firstDifference.timeFs, "20000000");
  assert.equal(results[5].firstDifference.timeFs, "25000000");
  assert.deepEqual(results[6].signals.map(row => row.value), ["00101010", "1010"]);
  assert.deepEqual(results[7].windows.map(row => [row.start, row.end]), [["25", "30"], ["35", "40"]]);

  const saved = { signals: [data], start: "20ns", end: "40ns", defaultsRevision: 0 };
  const invoke = (name, args) => foreground(name, args, new AbortController().signal);
  const settings = await invoke("wave_query_defaults_set", saved);
  await assert.rejects(invoke("wave_query_defaults_clear", { defaultsRevision: 0 }), /revision conflict/);
  await assert.rejects(invoke("wave_query_defaults_set", { start: "45" }), /ordered tick range/);
  assert.deepEqual(await invoke("wave_query_defaults_get", {}), settings);
  const values = await invoke("wave_signal_values", { defaultsRevision: 1 });
  assert.deepEqual(values.defaultsUsed, ["signals", "start", "end"]);
  assert.deepEqual(values.signals[0].values.map(row => row.tick), ["20", "30", "40"]);
  const [, , second, , isolated, tcl] = callTraceMcp(workspace, [
    ["wave_open", { path: file }],
    ["wave_query_defaults_set", saved],
    ["wave_open", { path: alternate }],
    ["wave_query_defaults_get", { waveform: file }],
    ["wave_query_defaults_get", {}],
    ["wave_tcl", { waveform: file, script: "waveTool wave_signal_values" }],
  ]);
  assert.equal(second.waveform, alternate);
  assert.deepEqual(isolated.defaults, { revision: 0, signals: [] });
  assert.deepEqual(JSON.parse(tcl.result), values);
});

test("VCS-MX exposes Verdi groups in a saved signal report and both sides of the first divergence", {
  skip: !process.env.WAVE_TEST_VCS_MX_TRACE,
}, t => {
  const workspace = path.resolve(process.env.WAVE_TEST_VCS_MX_TRACE);
  const runs = ["ref", "alt"].map(name => path.join(workspace, name));
  const paths = runs.map(dir => path.join(dir, "trace.fsdb"));
  const projects = runs.map(dir => ({ design: path.join(dir, "simv.daidir") }));
  const signal = "mix_tb.u_leaf.Q";
  const reportDirectory = fs.mkdtempSync(path.join(workspace, "reports-"));
  t.after(() => fs.rmSync(reportDirectory, { recursive: true, force: true }));
  const diff = { paths, projects, signals: [signal], apply: true };
  const [,, report, comparison, repeated] = callTraceMcp(workspace, [
    ["wave_open", { path: paths[0], backend: "verdi" }],
    ["wave_design_attach", { waveform: paths[0], path: projects[0].design }],
    ["wave_trace_signal", { waveform: paths[0], signal, tick: "3500", reportDirectory }],
    ["wave_diff_trace", diff],
    ["wave_tcl", { waveform: paths[0], script: `waveTool wave_diff_trace {${JSON.stringify(diff)}}` }],
  ], 300000);
  assert.equal(report.complete, false);
  const active = report.timing.activeTrace;
  assert.deepEqual([active.cursorTick, active.waveformTick, active.value], ["3500", "3000", "1"]);
  assert.equal(active.source.line, 17);
  assert.match(report.mermaid, /active source/);
  assert.match(report.mermaid, /SELECTED/);
  const markdown = fs.readFileSync(report.reportFiles.index, "utf8");
  assert.match(markdown, /mix_leaf\.vhd#L17/);
  assert.match(markdown, /mix_leaf\.vhd#L21/);
  assert.match(markdown, /marker 2000 verified `1`/);
  const saved = JSON.parse(fs.readFileSync(report.reportFiles.summary));
  assert.deepEqual(saved.timing.activeTrace, active);
  assert.equal(comparison.comparison.firstDifference.timeFs, "3000000");
  assert.deepEqual(comparison.traces.map(row => row.value), ["1", "0"]);
  const fromTcl = JSON.parse(repeated.result);
  for (const [index, { view }] of comparison.traces.entries()) {
    assert.deepEqual(fromTcl.traces[index].view.schematic, view.schematic);
    assert.equal(view.vhdl.activeTrace.source.file, path.join(runs[index], "mix_leaf.vhd"));
    assert.equal(view.vhdl.activeTrace.waveformTick, index ? "0" : "3000");
    assert.equal(view.schematic.graph.partial, true);
    assert.equal(view.cursor.applied, true);
    assert.equal(view.marker.applied, true);
    assert.ok(view.signals.added.includes(index ? "mix_tb.b" : "mix_tb.a"));
  }
});

function callTraceMcp(workspace, calls, timeout = 20000, env = process.env) {
  const child = spawnSync(process.execPath, [path.resolve(__dirname, "../dist/mcp-headless.js"), workspace], {
    input: calls.map(([name, args], id) =>
      JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })
    ).join("\n") + "\n",
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    timeout,
    env,
  });
  assert.equal(child.status, 0, child.error || child.stderr);
  const values = child.stdout.trim().split("\n").map((line, index) => {
    const { id, result } = JSON.parse(line);
    assert.equal(id, index);
    assert.equal(result.isError, undefined, result.content[0].text);
    return JSON.parse(result.content[0].text);
  });
  assert.equal(values.length, calls.length);
  return values;
}

const shmFixture = process.env.WAVE_TEST_SHM_FIXTURES;
test("SHM and PSFXL backend switching preserves channels and time windows", {
  skip: !shmFixture || process.platform !== "linux" || process.arch !== "x64",
}, () => {
  const workspace = path.resolve(shmFixture);
  for (const [relative, names, start, end] of [
    ["mixed/waves.shm/waves.dsn", ["mixed_tb.tick", "mixed_tb.filtered"], "20", "5000"],
    ["digital/waves.shm/waves.dsn", ["diff_tb.tick", "diff_tb.real_value"], "5", "50"],
    ["analog/raw/tran1.tran.tran.dat", ["step", "filtered"], "0", "100000"],
  ]) {
    const waveform = path.join(workspace, relative);
    const open = backend => ["wave_open", { path: waveform, backend }];
    const view = (action, args = {}) => ["wave_view", { waveform, action, ...args }];
    const [, , , cadence, cadenceView, independent, independentView] = callTraceMcp(workspace, [
      open("independent"),
      view("add", { signals: names }),
      view("window", { start, end }),
      open("cadence"),
      view("snapshot"),
      open("independent"),
      view("snapshot"),
    ]);
    assert.equal(cadence.backend, "shm-lib");
    assert.equal(independent.backend, "rust-independent-shm");
    for (const snapshot of [cadenceView, independentView]) {
      assert.deepEqual([snapshot.start, snapshot.end], [Number(start), Number(end)]);
      assert.deepEqual(snapshot.chosen.map(({ scope, name }) => scope ? scope + "." + name : name), names);
    }
  }
});

test("standalone MCP opens, clips and exports without a VS Code connection", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-headless-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "mixed.vcd"), [
    "$timescale 1 ns $end", "$scope module tb $end",
    "$var real 64 r voltage $end", "$var wire 1 w ready $end",
    "$upscope $end", "$enddefinitions $end",
    "#0", "r0.125 r", "0w", "#5", "r-2.5 r", "1w", "#12", "",
  ].join("\n"));
  const clip = { signals: ["tb.voltage", "tb.ready"], start: "2", end: "12" };
  const calls = [
    ["wave_open", { path: "mixed.vcd" }],
    ["wave_search", { query: "voltage" }],
    ["wave_clip", clip],
    ["wave_export", { ...clip, format: "png" }],
    ["wave_export", { ...clip, format: "vcd", path: "cut.vcd" }],
    ["wave_export", { ...clip, format: "vcd", path: "cut.vcd" }],
    ["wave_close", {}],
    ["wave_list", {}],
  ];
  const input = calls.map(([name, args], id) =>
    JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })
  ).join("\n") + "\n";
  const child = spawnSync(process.execPath, [path.resolve(__dirname, "../dist/mcp-headless.js"), dir], {
    input,
    encoding: "utf8",
    env: { ...process.env, TMPDIR: dir, DISPLAY: "", VSCODE_IPC_HOOK_CLI: "" },
    timeout: 15000,
  });
  assert.equal(child.status, 0, child.stderr);
  const responses = child.stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(responses.map(({ id }) => id), calls.map((_, id) => id));
  for (const { result, id } of responses) assert.equal(Boolean(result.isError), id === 5, JSON.stringify(result.content[0]));
  const data = (index) => JSON.parse(responses[index].result.content[0].text);
  assert.equal(data(0).scale, "1ns");
  assert.ok(data(1).signals[0].real);
  assert.deepEqual(data(2).traces[0].events, [["2", "0.125"], ["5", "-2.5"]]);
  assert.equal(responses[3].result.content[1].mimeType, "image/png");
  assert.equal(Buffer.from(responses[3].result.content[1].data, "base64").readUInt32BE(16), 1440);
  assert.match(fs.readFileSync(path.join(dir, "cut.vcd"), "utf8"), /#3\nr-2\.5 s0/);
  assert.match(responses[5].result.content[0].text, /EEXIST/);
  assert.deepEqual(data(7), { selected: null, views: [] });
});

test("standalone MCP and Tcl honor the configured FSDB backend and explicit overrides", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-backend-preference-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".vscode"));
  fs.writeFileSync(path.join(dir, ".vscode", "settings.json"),
    JSON.stringify({ "waveWorkbench.fsdbBackend": "verdi" }));
  fs.writeFileSync(path.join(dir, "bench.fsdb"), "");
  const calls = [
    ["wave_open", { path: "bench.fsdb" }, "missing-verdi"],
    ["wave_tcl", { script: "wvOpenFile bench.fsdb" }, "missing-verdi"],
    ["wave_open", { path: "bench.fsdb", backend: "independent" }, "missing-independent"],
    ["wave_open", { path: "bench.fsdb", backend: "auto" }, "missing-independent"],
  ];
  const child = spawnSync(process.execPath, [path.resolve(__dirname, "../dist/mcp-headless.js"), dir], {
    input: calls.map(([name, args], id) => JSON.stringify({
      jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args },
    })).join("\n") + "\n",
    encoding: "utf8",
    env: {
      ...process.env,
      WAVE_WORKBENCH_INDEPENDENT_BACKEND: path.join(dir, "missing-independent"),
      WAVE_WORKBENCH_VERDI_BACKEND: path.join(dir, "missing-verdi"),
    },
    timeout: 15000,
  });
  assert.equal(child.status, 0, child.stderr);
  const replies = child.stdout.trim().split("\n").map(JSON.parse);
  assert.equal(replies.length, calls.length);
  for (const { id, result } of replies) {
    assert.equal(result.isError, true);
    assert.ok(result.content[0].text.includes(calls[id][2]), result.content[0].text);
  }
});

test("both MCP hosts publish the same schema and Tcl can run math and live debug", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-tools-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "mixed.vcd"), [
    "$timescale 1 ns $end", "$scope module tb $end", "$var real 64 r voltage $end",
    "$upscope $end", "$enddefinitions $end", "#0", "r0.125 r", "#5", "r0.75 r", "#12", "",
  ].join("\n"));
  const harness = path.join(dir, "harness");
  fs.writeFileSync(harness, [
    "#!/usr/bin/env node",
    "let tick = 0;",
    "require('node:readline').createInterface({input: process.stdin}).on('line', (command) => {",
    "  if (command === 'advance') tick++;",
    "  console.log(JSON.stringify({snapshot: {tick: String(tick), scale: '1ns', done: false, values: {'tb.clk': String(tick % 2)}}}));",
    "});",
  ].join("\n"), { mode: 0o700 });

  const run = (entry, calls) => {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, "../dist", entry), dir], {
      input: calls.map(({ method, params }, id) => JSON.stringify({ jsonrpc: "2.0", id, method, params })).join("\n") + "\n",
      encoding: "utf8",
      env: { ...process.env, TMPDIR: dir, DISPLAY: "" },
      timeout: 15000,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim().split("\n").map((line) => JSON.parse(line).result);
  };
  const list = { method: "tools/list" };
  const call = (name, args = {}) => ({ method: "tools/call", params: { name, arguments: args } });
  const launch = process.platform === "win32" ? [] : [
    call("wave_live_start", { program: harness }),
    call("wave_live_debug", { action: "attach" }),
    call("wave_debug_request", { command: "evaluate", arguments: { expression: "$tick" } }),
    call("wave_live_debug", { action: "detach" }),
    call("wave_live_control", { action: "stepClock", signal: "tb.clk", cycles: 3 }),
    call("wave_live_stop"),
    call("wave_live_history", { start: "0", end: "6", limit: 3 }),
    call("wave_live_history", { start: "3", end: "6", limit: 4 }),
  ];
  const [catalog, ...responses] = run("mcp-headless.js", [
    list,
    call("wave_tcl", { script: 'waveTool wave_open {{"path":"mixed.vcd"}}' }),
    call("wave_tcl", { script: 'set conversion adc; waveTool wave_math {{"operation":"adc","signals":["tb.voltage"],"options":{"bits":4,"name":"adc"}}}' }),
    call("wave_tcl", { script: "if {$conversion ne {adc}} {error {Tcl variables were lost}}; waveView" }),
    call("wave_save_project", { path: "mixed.waveproj" }),
    call("wave_close"),
    call("wave_open", { path: "mixed.waveproj" }),
    call("wave_clip", { start: "0", end: "12" }),
    ...launch,
  ]);
  assert.deepEqual(catalog, run("mcp.js", [list])[0]);
  for (const { name, inputSchema } of catalog.tools) {
    if (["wave_trace_drivers", "wave_trace_loads", "wave_trace_context", "wave_live_trace"].includes(name))
      assert.equal(inputSchema.properties.followContinuations.minimum, 0, name);
    if (name === "wave_trace_resume")
      assert.equal(inputSchema.properties.followContinuations.minimum, 1, name);
  }
  const data = responses.map((response) => {
    assert.equal(response.isError, undefined, response.content[0].text);
    return JSON.parse(response.content[0].text);
  });
  const converted = JSON.parse(data[1].result).signal;
  assert.equal(converted.width, 4);
  assert.equal(JSON.parse(data[2].result).chosen[0].name, "adc");
  assert.deepEqual(data[6].traces[0].events.slice(0, 2), [["0", "0010"], ["5", "1011"]]);
  if (launch.length) {
    assert.equal(data[9].body.result, "0");
    assert.equal(data[12].state, "exited");
    assert.deepEqual(data[13].samples.map(({ tick }) => tick), ["0", "1", "2"]);
    assert.equal(data[13].nextStart, "3");
    assert.deepEqual(data[14].samples.map(({ tick }) => tick), ["3", "4", "5"]);
  }
});
