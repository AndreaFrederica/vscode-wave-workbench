// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { test } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { mermaidLabel } = require("../dist/trace-mermaid");

const root = path.resolve(__dirname, "..");
const script = name => path.join(root, "scripts", name + ".mjs");

// Keep the reference FSDB and its build manifest separate from the live
// simulator's output. Both runs use the same instrumented executable.
function fixture(directory, library, name, inputs, monitor = true, image) {
  const top = `x_${name}_tb`;
  const source = top + ".sv";
  const work = path.join(directory, name + (monitor ? "" : "-onset"));
  const run = path.join(work, "run");
  const reference = path.join(work, "reference");
  const pli = path.join(process.env.VERDI_HOME, "share/PLI/VCS/LINUX64");
  const program = path.join(work, "simv");
  const design = program + ".daidir";
  const signals = inputs.map(signal => `${top}.${signal}`);
  const plusargs = ["+fsdb+sequential", "+fsdb+delta",
    monitor ? "+wave_record_driver_changes" : "+wave_record_drivers"];
  const waveform = path.join(reference, "trace.fsdb");
  const executionLog = path.join(reference, "measured.jsonl");
  const referenceWave = path.join(reference, "comparison.fsdb");
  const exec = (cwd, command, args) => execFileSync(command, args, {
    cwd, timeout: 90000, maxBuffer: 16 * 1024 * 1024,
  });
  fs.mkdirSync(run, { recursive: true });
  fs.mkdirSync(reference);
  const stimulusFiles = [];
  if (image) {
    const file = path.join(run, "boot.hex");
    fs.writeFileSync(file, image);
    stimulusFiles.push(file);
    plusargs.push("+image=" + file);
  }
  fs.copyFileSync(path.join(__dirname, "fixtures/trace", source), path.join(work, source));
  fs.writeFileSync(path.join(work, "sources.f"), source + "\n");
  exec(work, process.execPath, [
    script("record-vcs-build"), "--executable", "simv", "--source", source, "--",
    // Skip DVE's optional identifier database. Its C identifier scanner
    // crashes on the VPI library in VCS T-2022.06-SP2. KDB is still required.
    path.join(process.env.VCS_HOME, "bin/vcs"), "-full64", "-sverilog", "-kdb", "-debug_access+all", "-nogenid_db",
    "+vpi", "-top", top, "-P", path.join(pli, "novas.tab"), path.join(pli, "pli.a"),
    "-load", library + ":wave_workbench_register_vpi", library, "-f", "sources.f",
  ]);
  exec(run, program, plusargs);
  fs.copyFileSync(path.join(run, "trace.fsdb"), referenceWave);
  exec(run, process.execPath, [
    script("record-trace-run"), "--vcs-kdb", design, "--waveform", "trace.fsdb",
    ...stimulusFiles.flatMap(file => ["--input", file]), "--", program,
    ...plusargs, "+wave_statement_scope=" + top, ...signals.map(signal => "+wave_watch=" + signal),
    "+wave_execution_events=callbacks.jsonl",
  ]);
  exec(run, process.execPath, [
    script("verilator-execution"), "seal-vpi", "trace.fsdb", "callbacks.jsonl", executionLog,
    "--reference-wave", referenceWave,
  ]);
  for (const file of ["trace.fsdb", "trace.fsdb.wave-build.json"])
    fs.copyFileSync(path.join(run, file), path.join(reference, file));
  const launch = { backend: "vcs", program, cwd: run, statementScopes: [top], signals, plusargs };
  if (stimulusFiles.length) launch.stimulusFiles = stimulusFiles;
  return { work, waveform, executionLog, design, launch, top };
}

async function withTraceServer(work, run) {
  const server = spawn(process.execPath, [path.join(root, "dist/mcp-headless.js"), work], {
    stdio: ["pipe", "pipe", "inherit"], timeout: 90000,
  });
  const closed = once(server, "close");
  const messages = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function call(name, args = {}) {
    const request = { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } };
    server.stdin.write(JSON.stringify(request) + "\n");
    const line = await messages.next();
    assert.ok(!line.done, `MCP stopped during ${name}`);
    const response = JSON.parse(line.value);
    assert.equal(response.id, id);
    if (response.error) throw Error(response.error.message);
    const text = response.result.content[0].text;
    if (response.result.isError) throw Error(text);
    return JSON.parse(text);
  }
  try {
    await run(call);
  } finally {
    server.stdin.end();
    await closed;
  }
}

test("VCS planning follows a wide root assignment without losing its inputs", {
  skip: !process.env.WAVE_WORKBENCH_VIDE_PATH || !process.env.WAVE_WORKBENCH_VERILATOR_PATH,
}, async t => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "wave-watch-plan-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const inputs = Array.from({ length: 300 }, (_, i) => "request_" + i);
  fs.writeFileSync(path.join(work, "mux.sv"), [
    `module mux(input logic ${inputs.join(", ")}, output logic selected);`,
    `  assign selected = |{${inputs.join(", ")}};`,
    "endmodule",
  ].join("\n"));
  await withTraceServer(work, async call => {
    const { sessionId } = await call("wave_static_open", { sources: ["mux.sv"], top: "mux" });
    const args = { sessionId, signal: "mux.selected", mode: "static", includeLoads: false, vcsWatch: {} };
    const plan = await call("wave_trace_signal", args);
    assert.deepEqual(new Set(plan.vcsWatchPlan.signals), new Set([args.signal, ...inputs.map(name => "mux." + name)]));
    assert.deepEqual(plan.upstream.continuation.stopReasons, []);
    const limited = await call("wave_trace_signal", { ...args, maxSignals: 65 });
    assert.equal(limited.complete, false);
    assert.ok(limited.upstream.continuation.stopReasons.includes("noProgress"));
    await call("wave_static_close", { sessionId });
  });
});

async function checkSession(project, check, stopAtFirstLow = false) {
  const { work, waveform, executionLog, design, launch, top } = project;
  await withTraceServer(work, async call => {
    await call("wave_open", { path: waveform });
    await call("wave_design_attach", { waveform, path: design });
    const { liveSessionId } = await call("wave_live_start", launch);
    if (stopAtFirstLow)
      await call("wave_live_control", { action: "setBreakpoint", signal: top + ".first", value: "0" });
    let status = await call("wave_live_control", { action: "resume" });
    while (status.state === "running") {
      await delay(20);
      status = await call("wave_live_status");
    }
    assert.equal(status.state, stopAtFirstLow ? "paused" : "exited");
    if (stopAtFirstLow) assert.equal(status.snapshot.tick, "6");
    const args = (signal, tick, options) => ({ waveform, signal: top + "." + signal, tick, ...options });
    async function compare(signal, tick, options = {}) {
      const base = args(signal, tick, options);
      const query = { ...base, liveSessionId };
      const live = await call("wave_trace_x_causes", query);
      const recorded = await call("wave_trace_x_causes", { ...base, executionLog });
      const replay = await call("wave_trace_x_causes", { ...query, executionLog });
      const slots = await call("wave_trace_x_causes", { ...base, executionLog, observationSource: "recording" });
      assert.equal(slots.observationSource, "recording");
      for (const key of ["causes", "driverChanges", "gaps"]) {
        assert.deepEqual(recorded[key], live[key], `offline ${signal} @${tick} ${key}`);
        assert.deepEqual(replay[key], live[key], `replay ${signal} @${tick} ${key}`);
        assert.deepEqual(slots[key], live[key], `recorded slots ${signal} @${tick} ${key}`);
      }
      return live;
    }
    async function compareRange(query) {
      const request = { ...query, liveSessionId };
      const live = await call("wave_trace_contention_range", request);
      const recorded = await call("wave_trace_contention_range", { ...query, executionLog });
      const replay = await call("wave_trace_contention_range", { ...request, executionLog });
      const slots = await call("wave_trace_contention_range", { ...query, executionLog, observationSource: "recording" });
      assert.deepEqual(live, { ...recorded, liveSessionId });
      assert.deepEqual(replay, live);
      assert.deepEqual(slots, { ...recorded, observationSource: "recording" });
      const script = `waveTool wave_trace_contention_range {${JSON.stringify(request)}}`;
      const tcl = await call("wave_tcl", { waveform, script });
      assert.deepEqual(JSON.parse(tcl.result), live);
      return live;
    }
    await check({ args, call, compare, compareRange, liveSessionId, ...project });
    await call("wave_live_stop");
    if (stopAtFirstLow) {
      const last = { waveform, signal: launch.signals[0], tick: "6", liveSessionId };
      const page = await call("wave_trace_x_causes", { ...last, maxCauses: 1 });
      assert.ok(page.continuationCursor);
      const retained = await call("wave_trace_signal", { ...last, detail: "full" });
      assert.deepEqual(retained.timing.summary.x.causes, page.causes);
      assert.deepEqual(retained.timing.summary.x.driverChanges.map(({ tick }) => tick), ["5", "6"]);
      const interval = { ...args("q"), from: "5", to: "6" };
      const scan = await compareRange(interval);
      assert.equal(scan.incidents[0].carriedIntoRangeAt, "5");
      assert.deepEqual(scan.driverChanges, retained.timing.summary.x.driverChanges);
      const next = await call("wave_live_start", launch);
      assert.notEqual(next.liveSessionId, liveSessionId);
      await assert.rejects(call("wave_trace_x_causes", last), /session changed/);
      await assert.rejects(call("wave_trace_contention_range", { ...interval, liveSessionId }), /session changed/);
      await assert.rejects(call("wave_trace_x_causes", {
        waveform, liveSessionId: next.liveSessionId, continuationCursor: page.continuationCursor,
      }), /continuation is unavailable/);
      await call("wave_live_stop");
    }
  });
}

test("live VCS, replay and offline X sources agree through MCP and Tcl", {
  skip: process.env.WAVE_TEST_VCS_LIVE_X !== "1",
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-live-x-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const library = path.join(directory, "probe.so");
  execFileSync("gcc", [
    "-std=c11", "-Wall", "-Wextra", "-Werror", "-shared", "-fPIC",
    "-I" + path.join(process.env.VCS_HOME, "include"), "-I" + path.join(root, "native"),
    path.join(root, "native/vpi_execution.c"), "-o", library,
  ]);
  const build = (name, inputs, monitor) => fixture(directory, library, name, inputs, monitor);
  const drivers = ["q", "first", "second", "opposing"];
  await t.test("VCS samples and pauses above watch 63 without aliasing earlier callbacks", async () => {
    const { LiveTraceSession } = require("../dist/rtl-live-trace");
    const inputs = Array.from({ length: 4096 }, (_, index) => `lane[${index}].sample`);
    const project = build("watch_limit", inputs);
    const { program, signals, plusargs } = project.launch;
    const cwd = path.join(project.work, "breakpoints");
    fs.mkdirSync(cwd);
    const extra = `${project.top}.data`;
    await assert.rejects(LiveTraceSession.start(program, cwd, () => {}, {
      signals: [...signals, extra],
    }), /1–4096/);
    const session = await LiveTraceSession.start(program, cwd, () => {}, { signals }, { plusargs });
    try {
      assert.equal(session.status().capabilities.watchLimit, 4096);
      assert.deepEqual(Object.keys(session.status().snapshot.values), signals);
      await assert.rejects(session.addSampleSignal(extra), /supports up to 4096/);
      const seen = [];
      session.setDebugBreakpoints({
        statement() {},
        sample() {},
        valueChange(event, sample) {
          if (!sample || event.value !== "1") return;
          const path = `${event.instance}.${event.signal}`;
          seen.push([path, sample.values[path]]);
          if (path === signals[4095]) return 1;
        },
      });
      await session.configureSignalConditionSamples([signals[64]]);
      await session.configureSignalChangeBreakpoints([signals[4095]]);
      for (let step = 0; step < 8 && !session.status().signalChangePaused; ++step)
        await session.stepSlot();
      assert.equal(session.status().signalChangePaused, true);
      assert.deepEqual(seen, [[signals[64], "1"], [signals[4095], "1"]]);
      await session.configureSignalChangeBreakpoints([]);
      await session.configureSignalConditionSamples([]);
      for (let step = 0; step < 8 && session.status().state === "paused"; ++step)
        await session.stepSlot();
      assert.equal(session.status().state, "exited");
      assert.equal(session.status().snapshot.values[signals[4095]], "0");
    } finally {
      session.dispose();
      session.disposeWaveHistory();
    }
    await checkSession(project, async ({ call }) => {
      const status = await call("wave_live_status");
      assert.equal(status.capabilities.watchLimit, 4096);
      assert.equal(status.snapshot.values[signals[64]], "1");
      assert.equal(status.snapshot.values[signals[255]], "1");
      assert.equal(status.snapshot.values[signals[4095]], "0");
    });
  });
  await t.test("VCS replay keeps startup callback identities through a named generate block", async () => {
    const project = build("block_callbacks", ["enable", "q", "gen_regs.enable"]);
    const { top, executionLog } = project;
    const callbacks = fs.readFileSync(executionLog, "utf8").trim().split("\n").map(line => JSON.parse(line))
      .filter(event => event.kind === "signal-value-changed" && event.tick === "0");
    const byPath = new Map(callbacks.map(event => [`${event.instance}.${event.signal}`, event]));
    assert.equal(byPath.get(`${top}.enable`).value, "0");
    assert.equal(byPath.get(`${top}.gen_regs.enable`).value, "1");
    await checkSession(project, async ({ args, call, liveSessionId }) => {
      for (const mode of [{ liveSessionId }, { liveSessionId, executionLog }, { executionLog },
        { executionLog, observationSource: "recording" }]) {
        const result = await call("wave_trace_signal", args("q", "0", {
          ...mode, historyStart: "0", detail: "full", maxDepth: 5,
        }));
        const { items } = await call("wave_trace_graph_page", {
          graphCursor: result.timing.graphSnapshot.graphCursor, section: "nodes",
        });
        assert.deepEqual(items.map(item => item.signal), [`${top}.q`, `${top}.gen_regs.enable`]);
        for (const { signal, point } of items) {
          assert.equal(point.value, byPath.get(signal).value);
          const ordinal = point.initialSample ? point.initialCallbackOrdinal : point.valueChangeOrdinal;
          assert.equal(ordinal, byPath.get(signal).ordinal, signal);
        }
      }
    });
  });

  await t.test("VCS plans upstream watches and checks each nested FSDB member", async () => {
    const project = build("watch_members", ["clk", "ready", "packet", "data"]);
    const { top, work, waveform, launch } = project;
    const header = JSON.parse(fs.readFileSync(project.executionLog, "utf8").split("\n")[0]);
    const packet = header.observationCoverage.signals.find(row => row.signal === "packet");
    assert.equal(packet.width, 9);
    assert.match(packet.initialValue, /^[01xz]{9}$/i);
    const manifest = JSON.parse(fs.readFileSync(waveform + ".wave-build.json", "utf8"));
    const variable = manifest.runtime.vcsParameters.variables.find(([name]) => name === `${top}.packet`);
    assert.deepEqual(variable.slice(3), [9, null, 0, "struct"]);
    assert.equal(header.observationCoverage.overrideEvents, true);
    const changed = path.join(work, "changed");
    fs.mkdirSync(changed);
    execFileSync(launch.program, [...launch.plusargs, "+change_payload"], { cwd: changed });
    const output = path.join(changed, "measured.jsonl");
    assert.throws(() => execFileSync(process.execPath, [
      script("verilator-execution"), "seal-vpi", waveform, path.join(launch.cwd, "callbacks.jsonl"), output,
      "--reference-wave", path.join(changed, "trace.fsdb"),
    ], { stdio: "pipe" }), /Reference waveform differs for .*packet\.lanes\[0\]\.payload/);
    assert.equal(fs.existsSync(output), false);
    await checkSession(project, async ({ args, call, liveSessionId }) => {
      const clock = `${top}.clk`;
      const query = args("ready", undefined, {
        mode: "static", includeLoads: false, vcsWatch: { signals: [clock] }, maxDepth: 8,
      });
      const report = await call("wave_trace_signal", { ...query, reportDirectory: work });
      const { signals } = report.vcsWatchPlan;
      assert.equal(signals[0], clock);
      assert.deepEqual([...signals].sort(), ["clk", "data", "fault", "packet", "ready"].map(s => `${top}.${s}`));
      assert.deepEqual(JSON.parse(fs.readFileSync(report.reportFiles.vcsSignals, "utf8")), signals);
      assert.match(fs.readFileSync(report.reportFiles.index, "utf8"), /\]\(vcs-signals.json\)/);
      const tcl = await call("wave_tcl", { waveform, script: `waveTool wave_trace_signal {${JSON.stringify(query)}}` });
      assert.deepEqual(JSON.parse(tcl.result).vcsWatchPlan, report.vcsWatchPlan);
      const limited = await call("wave_trace_signal", { ...query, vcsWatch: { signals: [clock], limit: 2 } });
      assert.deepEqual(limited.vcsWatchPlan.signals, signals.slice(0, 2));
      assert.deepEqual(limited.vcsWatchPlan.pending, signals.slice(2));
      assert.equal(limited.vcsWatchPlan.omitted, 3);
      const live = await call("wave_trace_signal", args("ready", "4", {
        liveSessionId, historyStart: "0", vcsWatch: {}, maxDepth: 8,
      }));
      assert.deepEqual(live.vcsWatchPlan.signals.slice(0, launch.signals.length), launch.signals);
      assert.deepEqual([...live.vcsWatchPlan.signals].sort(), [...signals].sort());
      const projection = args("ready", "4", {
        executionLog: project.executionLog, observationSource: "recording", historyStart: "0", maxDepth: 8,
      });
      const context = await call("wave_trace_context", projection);
      assert.deepEqual(context.context.provider, { kind: "recording", sampling: "endOfSlot" });
      const drivers = await call("wave_trace_active_drivers", projection);
      assert.equal(drivers.observationSource, "recording");
      const driver = drivers.drivers[0];
      const contributors = await call("wave_driver_contributors", { ...projection, driverId: driver.driverId });
      assert.equal(contributors.observationSource, "recording");
      assert.deepEqual(contributors.driver, driver);
      assert(driver.contributors.some(row => row.tick === "1" && row.changeOrder === 3));
      const streamed = args("ready", "4", { liveSessionId, historyStart: "0", maxDepth: 8 });
      const aggregate = await call("wave_trace_context", args("packet", "1", { historyStart: "0" }));
      const root = aggregate.context.observations.find(row => row.signal === aggregate.root);
      assert.equal(root.value, "000100000");
      assert.equal(aggregate.context.waveformFragments[aggregate.root].length, 5);
      for (const source of [streamed, { ...streamed, executionLog: project.executionLog }, projection]) {
        const shallow = { ...source, tick: "1", maxDepth: 1 };
        const tool = source.liveSessionId ? "wave_live_trace" : "wave_trace_context";
        for (const [output, input] of [["ready", "packet"], ["packet", "data[7:0]"]]) {
          const startup = await call(tool, { ...shallow, signal: `${top}.${output}`, tick: "0" });
          const { nodes, gaps } = startup.context.temporalTrace;
          const first = gaps.filter(gap => gap.reason === "staticBudget");
          assert.deepEqual(first.map(gap => gap.continuation?.changeOrder), [1, 2, 3]);
          const last = first.at(-1);
          assert.equal(last.continuation.signal, `${top}.${input}`);
          assert.equal(nodes[last.anchor].valueChangeOrdinal, undefined);
          const continued = await call(tool, { ...shallow, ...last.continuation });
          const resumed = continued.context.temporalTrace.nodes.filter(node => node.signal === continued.root);
          assert.deepEqual(resumed.map(node => node.orderAtTick), [3]);
          assert.equal(resumed[0].value, nodes[last.anchor].value);
        }
        const result = await call(tool, shallow);
        const word = result.context.observations.find(row => row.waveformSignal === `${top}.packet`);
        assert(!result.context.unmapped.includes(word.signal));
        const inputs = result.context.temporalTrace.gaps.filter(gap =>
          gap.signal === word.signal && gap.tick === "1" && gap.reason === "staticBudget");
        assert.deepEqual(inputs.map(gap => gap.continuation), [1, 2, 3].map(changeOrder => ({
          signal: `${top}.packet`, tick: "1", changeOrder, ...(source.liveSessionId && { liveSessionId }),
        })));
        const followed = await call("wave_trace_signal", { ...shallow, followAllContinuations: true });
        const timing = followed.timing.graphSnapshot;
        assert.equal(timing.sections.queryFailures, 0);
        // Four links reach packet, then fifteen reads resume on data.
        assert.deepEqual(timing.metadata.gapSummary.byReason.staticBudget, {
          joined: 19, pending: 0, unmatched: 0, unresolved: 0,
        });
        assert.equal(timing.metadata.gapSummary.unmatched, 0);
      }
      for (const result of [
        context,
        await call("wave_live_trace", streamed),
        await call("wave_live_trace", { ...streamed, executionLog: project.executionLog }),
      ]) {
        const row = result.context.observations.find(item => item.waveformSignal === `${top}.packet`);
        assert.deepEqual(row.history.filter(item => item.tick === "1"), [{ tick: "1", value: "000100000" }]);
        const point = result.context.temporalTrace.nodes.find(node => node.signal === row.signal && node.tick === "1");
        assert.equal(point.orderAtTick, 3);
        assert.equal(point.value, "000100000");
      }
      const sample = await call("wave_tcl", {
        waveform, script: `waveTool wave_trace_context {${JSON.stringify(projection)}}`,
      });
      assert.deepEqual(JSON.parse(sample.result).context.observations, context.context.observations);
      const fromLog = await call("wave_trace_signal", { ...projection, detail: "full", vcsWatch: {} });
      assert.equal(fromLog.observationSource, "recording");
      assert.match(fromLog.report, /VCS watch startup values/);
      assert.deepEqual(fromLog.timing.graphSnapshot.sections, live.timing.graphSnapshot.sections);
      assert.deepEqual(fromLog.vcsWatchPlan, live.vcsWatchPlan);
      await assert.rejects(call("wave_trace_signal", { ...projection, liveSessionId }), /waveform mode/);
      await assert.rejects(call("wave_trace_context", { ...projection, executionLog: undefined }), /executionLog/);
      await assert.rejects(call("wave_trace_signal", { ...query, vcsWatch: { signals: ["clk"] } }),
        /fully qualified/);
      const next = await call("wave_live_start", { ...launch, signals });
      assert.deepEqual(Object.keys(next.snapshot.values), signals);
      await call("wave_live_stop");
      const sparse = await call("wave_live_start", { ...launch, signals: [clock, `${top}.ready`] });
      await call("wave_live_control", { action: "resume" });
      while ((await call("wave_live_status")).state === "running") await delay(20);
      const packed = await call("wave_trace_signal", args("ready", "4", {
        liveSessionId: sparse.liveSessionId, historyStart: "0", followContinuations: 0,
        vcsWatch: {},
      }));
      assert.deepEqual([...packed.vcsWatchPlan.signals].sort(), [
        clock, `${top}.ready`, `${top}.data`, `${top}.fault`, `${top}.packet`,
      ].sort());
    });
  });
  await t.test("both KDB readers restore the order of nested struct and enum array members", async () => {
    const { top, work, waveform, executionLog, design } = build("indexed_members", ["packet", "data", "ready"]);
    const value = (word) => word.toString(2).padStart(45, "0");
    const first = value(0x123456789abcn);
    const expected = [value(0n), first, first.slice(0, 9) + "xz" + first.slice(11), value(0x0eacd49b3473n)];
    for (const backend of ["verdi", "independent"]) {
      await withTraceServer(work, async call => {
        await call("wave_open", { path: waveform, backend });
        await call("wave_design_attach", { waveform, path: design });
        for (const options of [{}, { executionLog, observationSource: "recording" }]) {
          const { context, root } = await call("wave_trace_context", {
            waveform, signal: top + ".packet", tick: "3", historyStart: "0", maxDepth: 1, ...options,
          });
          assert.equal(context.waveformFragments[root].length, 22);
          const packet = context.observations.find(row => row.signal === root);
          assert.equal(packet.width, 45);
          for (const [tick, bits] of expected.entries())
            assert.equal(packet.history.findLast(sample => sample.tick === String(tick))?.value, bits);
        }
      });
    }
  });
  await t.test("VCS instance parameters distinguish empty loops and packed enum arrays", async () => {
    const project = build("enum_pipeline", [
      "enable", "op", "bypass_op", "staged_op", "bypass_valid", "staged_valid",
      "bypass.ready", "staged.ready", "staged.lanes[0].local_enable",
      "bypass.op_o", "staged.op_o", "bypass.ops", "staged.ops",
    ]);
    const manifest = JSON.parse(fs.readFileSync(project.waveform + ".wave-build.json", "utf8"));
    const { entries, variables } = manifest.runtime.vcsParameters;
    assert.equal(entries.find(([name]) => name.endsWith(".staged.Stages"))[3].slice(-2), "01");
    assert.deepEqual(variables.find(([name]) => name.endsWith(".staged.ready"))[4], [0, 1]);
    await checkSession(project, async ({ args, call, executionLog, liveSessionId }) => {
      const options = { maxDepth: 8, maxSignals: 96, detail: "full", historyStart: "0" };
      for (const mode of [{}, { executionLog }, { liveSessionId }, { liveSessionId, executionLog }]) {
        const tool = mode.liveSessionId ? "wave_live_trace" : "wave_trace_context";
        for (const [name, last] of [["bypass", 0], ["staged", 1]]) {
          const ready = await call(tool, args(name + ".ready", "1", { ...options, ...mode }));
          const root = ready.signals.find(signal => signal.id === ready.root);
          assert.deepEqual(root.packedRange, [0, last]);
          assert.equal(ready.context.temporalTrace.nodes[0].value, "1".repeat(last + 1));
          assert.equal(ready.assignments.some(a => a.generateIndices?.i === 0), last === 1);
          assert(!ready.frontier.some(stop => stop.reason === "unresolvedGenerateBranch"));
          const result = await call(tool, args(name + ".op_o", "2", { ...options, ...mode }));
          const ops = result.signals.find(signal => signal.name === "ops");
          assert.deepEqual(ops.packedDimensions, [[0, last], [3, 0]]);
          assert.equal(result.context.temporalTrace.nodes[0].value, "1001");
          assert(!result.context.temporalTrace.gaps.some(gap => gap.signal === ops.id && gap.reason === "unmapped"));
          assert(result.signals.some(signal => signal.instanceParameterValue?.source === "vcs-vpi"));
          if (mode.liveSessionId) {
            const input = result.signals.find(signal => signal.name === "op_i");
            const expected = `${project.top}.${name}.op_i`;
            const gaps = result.context.temporalTrace.gaps.filter(gap => gap.signal === input.id);
            assert.ok(gaps.length > 0);
            assert.ok(gaps.every(gap => gap.bindingIssue === "liveSignalUnavailable" &&
              gap.watchSignal === expected && gap.staticDrivers?.total));
            const stages = result.signals.find(signal => signal.name === "Stages");
            assert.equal(result.context.observations.find(row => row.signal === stages.id).status, "unavailable");
            assert.ok(result.context.temporalTrace.nodes.some(node =>
              node.signal === stages.id && node.elaboratedParameter && parseInt(node.value, 2) === last));
            assert.ok(!result.context.temporalTrace.gaps.some(gap => gap.signal === stages.id));
            const query = args(name + ".op_o", "2", { ...options, ...mode, followContinuations: 1 });
            const auto = await call("wave_trace_signal", query);
            assert.deepEqual(auto.vcsWatchPlan, {
              signals: [...project.launch.signals, expected], added: 1, omitted: 0, limit: 4096,
            });
            assert.match(auto.report, /VCS inputs for the next run/);
            const page = await call("wave_tcl", {
              waveform: project.waveform, script: `waveTool wave_trace_signal {${JSON.stringify(query)}}`,
            });
            assert.deepEqual(JSON.parse(page.result).vcsWatchPlan, auto.vcsWatchPlan);
            const absent = await call("wave_trace_signal", args(name + ".op_i[3]", "2", {
              ...options, ...mode, followContinuations: 0,
            }));
            assert.deepEqual(absent.vcsWatchPlan, auto.vcsWatchPlan);
            const missing = await call("wave_trace_graph_page", {
              graphCursor: absent.timing.graphSnapshot.graphCursor, section: "gaps",
            });
            assert.equal(missing.items[0].evidence.bit, 3);
            assert.equal(missing.items[0].evidence.watchSignal, expected);
            assert.equal(missing.items[0].evidence.bindingIssue, "liveSignalUnavailable");
          }
        }
      }
    });
  });
  await t.test("live memory reads use sampled words and retain tick-zero callback order", async () => {
    const project = fixture(directory, library, "memory_image", [
      "clk", "addr", "idata", "data", "be", "mem[1]", "mem[35]", "next_addr", "next_data",
    ], true, "00000013\n00000013\n00000013\n00000293\n00000124\n");
    await checkSession(project, async ({ args, call, waveform, executionLog, liveSessionId }) => {
      const options = { maxDepth: 8, maxSignals: 96, detail: "full", historyStart: "0" };
      let expectedWord;
      for (const mode of [{ executionLog }, { liveSessionId }, { liveSessionId, executionLog },
        { executionLog, observationSource: "recording" }]) {
        const tool = mode.liveSessionId ? "wave_live_trace" : "wave_trace_context";
        const query = (signal, tick) => args(signal, tick, { ...options, ...mode });
        const bit = await call(tool, query("mem[35][9]", "0"));
        const root = bit.context.temporalTrace.nodes[0];
        assert.equal(bit.context.observations[0].waveformSignal, project.top + ".mem[35][9]");
        assert.equal(root.value, "1");
        const { word } = root.memorySources[0];
        assert.deepEqual([word.index, word.line, word.comparison], [35, 4, "match"]);
        assert.deepEqual(word.callbacks.map(row => parseInt(row.value, 2)), [0x13, 0x293]);
        assert.equal(root.valueChangeOrdinal, word.callbacks[1].ordinal);
        expectedWord ??= word;
        assert.deepEqual(word, expectedWord);
        assert.match(bit.report, /image line 4/);
        const request = args("mem[35][9]", "0", { historyStart: "0", ...mode });
        const { schematic } = await call("wave_present_trace", request);
        const image = schematic.graph.nodes.find(node => node.label === "boot.hex L4");
        assert.ok(image.source);
        const location = new Map(schematic.locations).get(image.id);
        assert.match(location.uri, /\/boot\.hex$/);
        assert.deepEqual(location.range.start, { line: 3, character: 0 });
        assert.ok(schematic.graph.edges.some(edge => edge.from === image.id && edge.to === schematic.graph.root));
        const auto = await call("wave_trace_signal", { ...request, detail: "full" });
        assert.match(auto.causalMermaid, /boot.hex/);
        assert.match(auto.report, /### Source locations along the paths\n[\s\S]*boot\.hex#L4/);
        const { graphCursor, metadata } = auto.timing.graphSnapshot;
        const gapQuery = { graphCursor, nodeId: metadata.roots[0], section: "gaps" };
        const page = await call("wave_trace_graph_page", gapQuery);
        const gapPage = await call("wave_tcl", {
          waveform, script: `waveTool wave_trace_graph_page {${JSON.stringify(gapQuery)}}`,
        });
        assert.deepEqual(JSON.parse(gapPage.result), page);
        assert.equal(page.references.length, page.items.length);
        assert.equal(page.staticSignals.upstream, auto.upstream.graphSnapshot.metadata.root);
        const drivers = await call("wave_trace_graph_page", {
          graphCursor: auto.upstream.graphSnapshot.graphCursor, section: "inputs", nodeId: page.staticSignals.upstream,
        });
        assert.ok(drivers.items.some(site => site.targetSignal === project.top + ".mem[35]"));
        const whole = await call(tool, query("mem[35]", "0"));
        assert.deepEqual(whole.context.temporalTrace.nodes[0].memorySources[0].word, word);
        const fill = await call(tool, query("mem[1][3]", "0"));
        assert.equal(fill.context.temporalTrace.nodes[0].memorySources[0].word.comparison, "outsideImage");
        const read = await call(tool, query("idata[9]", "1"));
        const sources = read.context.temporalTrace.nodes.flatMap(node => node.memorySources ?? []);
        assert.deepEqual(sources.map(item => item.word), [word]);
        const script = `waveTool ${tool} {${JSON.stringify(query("idata[9]", "1"))}}`;
        const tcl = JSON.parse((await call("wave_tcl", { waveform, script })).result);
        assert.deepEqual(tcl.context.temporalTrace, read.context.temporalTrace);
        const unwatched = await call(tool, query("idata[2]", "3"));
        const other = unwatched.context.temporalTrace;
        assert.ok(other.wordReads.some(row => row.index === "36"));
        const watchesOnly = !!mode.liveSessionId || mode.observationSource === "recording";
        assert.equal(other.nodes.some(node => node.memorySources?.some(item => item.word.index === 36)),
          !watchesOnly);
        if (watchesOnly) {
          const word36 = project.top + ".mem[36]";
          assert.ok(other.gaps.some(gap => gap.bindingIssue === "liveSignalUnavailable" &&
            gap.watchSignal === word36));
          const watch = await call("wave_trace_signal", query("idata[2]", "3"));
          assert.deepEqual(watch.vcsWatchPlan.signals, [...project.launch.signals, word36]);
          const addressChange = query("next_data", "1");
          const plan = await call("wave_trace_signal", addressChange);
          const candidates = [2, 3].map(index => `${project.top}.mem[${index}]`);
          assert.deepEqual(plan.vcsWatchPlan.signals, [...project.launch.signals, ...candidates]);
          const gaps = await call("wave_trace_graph_page", {
            graphCursor: plan.timing.graphSnapshot.graphCursor, section: "gaps",
          });
          const gap = gaps.items.find(item => item.evidence.watchSignals);
          assert.deepEqual(gap.evidence.watchSignals, candidates);
          const tclPlan = await call("wave_tcl", {
            waveform, script: `waveTool wave_trace_signal {${JSON.stringify(addressChange)}}`,
          });
          assert.deepEqual(JSON.parse(tclPlan.result).vcsWatchPlan, plan.vcsWatchPlan);
        }
        const updated = await call(tool, query("mem[35][9]", "5"));
        assert.equal(updated.context.temporalTrace.nodes[0].value, "0");
        assert.equal(updated.context.temporalTrace.nodes[0].memorySources, undefined);
      }
    });
  });
  await t.test("paused conflict retains every driver change and graph page", async () => {
    await checkSession(build("held_driver", drivers), async ({ args, call, compare, executionLog, liveSessionId, waveform }) => {
      const q = { ...args("q", "6"), liveSessionId };
      const live = await compare("q", "6");
      assert.deepEqual(live.gaps, []);
      assert.deepEqual(live.causes.map(row => [row.reason, row.tick]), [["busContention", "3"]]);
      assert.deepEqual(live.driverChanges.map(row => [row.tick, row.callbackOrdinal]), [["5", 6], ["6", 9]]);
      assert.deepEqual(live.driverChanges.map(row => row.driverDelta), [
        { fromTick: "3", fromCallbackOrdinal: 3, changes: [{ index: 1, before: { value: "z", strength: 1 } }] },
        { fromTick: "5", fromCallbackOrdinal: 6, changes: [{ index: 0, before: { value: "1", strength: 64 } }] },
      ]);
      const episodes = [...live.causes, ...live.driverChanges];
      assert.deepEqual(episodes.map(row => {
        const [input] = row.driverInputs;
        assert.equal(input.evidence, "consistentWithObservations");
        assert.equal(input.tick, row.tick);
        return [input.signal, input.before, input.value, input.matchingWrite.line,
          row.continuousDrivers[input.driverIndex].line];
      }), [
        ["x_held_driver_tb.opposing", "0", "1", 11, 7],
        ["x_held_driver_tb.second", "0", "1", 12, 6],
        ["x_held_driver_tb.first", "1", "0", 13, 5],
      ]);
      const { graph: diagram, locations } = require("../dist/rtl-schematic").contentionSchematic(
        live.driverChanges[0], file => path.resolve(file));
      const node = diagram.nodes.find(node => node.waveformSignal === "x_held_driver_tb.second");
      assert(node.wave && node.source);
      assert.equal(locations.get(node.id).range.start.line, 11);
      assert(diagram.edges.some(edge => edge.from === node.id && edge.to === "driver-1"));
      const handoff = { ...args("q", "5"), contentionCallback: live.driverChanges[0].callbackOrdinal };
      const streamed = await call("wave_present_trace", { ...handoff, liveSessionId });
      assert.equal(streamed.schematic.kind, "contention");
      assert.deepEqual(streamed.contention, live.driverChanges[0]);
      assert.match(streamed.title, /q @ 5 · callback #6/);
      const recorded = await call("wave_present_trace", { ...handoff, executionLog, apply: true });
      assert.deepEqual(streamed.schematic, recorded.schematic);
      const sampled = await call("wave_present_trace", { ...handoff, executionLog, observationSource: "recording" });
      assert.equal(sampled.observationSource, "recording");
      assert.deepEqual(sampled.schematic, streamed.schematic);
      assert.deepEqual(recorded.signals.added, [handoff.signal, "x_held_driver_tb.second"]);
      assert.equal(recorded.cursor.tick, "5");
      assert.equal(recorded.schematic.locations.length, 4);
      const command = `waveTool wave_present_trace {${JSON.stringify({ ...handoff, executionLog })}}`;
      const shown = await call("wave_tcl", { waveform, script: command });
      assert.deepEqual(JSON.parse(shown.result).schematic, streamed.schematic);
      await assert.rejects(call("wave_present_trace", { ...handoff, executionLog, tick: "6", apply: true }),
        /No contention callback/);
      const clipped = await call("wave_trace_contention_range", {
        ...args("q"), executionLog, from: "6", to: "7", maxOnsets: 1,
      });
      assert.deepEqual(clipped.driverChanges, live.driverChanges.slice(1));
      await assert.rejects(call("wave_trace_contention_range", {
        ...args("q"), liveSessionId, from: "6", to: "7",
      }), /retained live ticks/);
      const first = await call("wave_trace_x_causes", { ...q, maxCauses: 1 });
      const second = await call("wave_trace_x_causes", { waveform, liveSessionId, maxCauses: 1,
        continuationCursor: first.continuationCursor });
      assert.deepEqual(second.causes, []);
      assert.deepEqual([...first.driverChanges, ...second.driverChanges], live.driverChanges);
      const request = { ...q, detail: "full", includeLoads: true };
      const result = await call("wave_trace_signal", request);
      assert.match(result.xMermaid, /strong/);
      assert(result.xMermaid.includes(mermaidLabel("Z → 1")));
      assert(result.xMermaid.includes(mermaidLabel("1 → Z")));
      assert.match(result.report, /Driver changes while the signal held X/);
      assert.match(result.report, /Changed since tick 5 \(callback #6\).*1 → Z/);
      const graph = await call("wave_trace_graph_page", {
        graphCursor: result.timing.graphSnapshot.graphCursor, section: "xDriverChanges",
      });
      assert.deepEqual(graph.items, live.driverChanges);
      const opposing = await call("wave_trace_signal", {
        ...args("opposing", "6"), liveSessionId, detail: "full",
      });
      const scheduled = opposing.timing.summary.drivers.filter(driver => driver.initialSchedule);
      assert.deepEqual(scheduled.map(driver => [driver.location.line, driver.status, driver.initialSchedule]), [
        [11, "active", { tick: "3", match: true }],
        [15, "suppressed", { tick: "9", match: false }],
      ]);
      const tcl = await call("wave_tcl", { waveform, script: `waveTool wave_trace_signal {${JSON.stringify(request)}}` });
      assert.deepEqual(JSON.parse(tcl.result).timing.summary.x, result.timing.summary.x);
      const raw = await call("wave_live_trace", { ...q, output: "trace", detail: "full", format: "mermaid" });
      assert.equal(raw.executionCoverage.driverChangeMask, "1");
      assert.equal(raw.xMermaid, result.xMermaid);
    }, true);
  });
  await t.test("release restores an unchanged conflict and links the monitor sample to the release site", async () => {
    await checkSession(build("multi_force", ["q", "d0", "d1"]), async ({ args, call, compare, executionLog, liveSessionId }) => {
      const forced = await compare("q", "7");
      assert.equal(forced.causes[0].recordedOverride.kind, "force");
      assert.equal(forced.driverChanges, undefined);
      const resumed = await compare("q", "8");
      const [row] = resumed.driverChanges;
      assert.equal(resumed.driverChanges.length, 1);
      assert.equal(row.tick, "8");
      assert.deepEqual(row.continuousDrivers, resumed.causes[0].continuousDrivers);
      assert.equal(row.driverDelta, undefined);
      assert.deepEqual(row.releaseEntry, { file: "x_multi_force_tb.sv", line: 15, ordinal: 11 });
      assert.equal(row.recordedOverride.ordinal, 12);
      assert.equal(row.callbackOrdinal, 13);
      const range = { ...args("q"), executionLog, from: "6", to: "9", maxOnsets: 1 };
      const page = await call("wave_trace_contention_range", range);
      const next = await call("wave_trace_contention_range", { ...range, resumeFrom: page.nextOnset });
      assert.deepEqual(next.driverChanges, resumed.driverChanges);
      const direct = await call("wave_present_trace", {
        ...args("q", row.tick), liveSessionId, contentionCallback: row.callbackOrdinal,
      });
      const site = direct.schematic.locations.find(([node]) => node === "release");
      assert.equal(site[1].range.start.line, 14);
      assert.equal(direct.schematic.graph.nodes.find(node => node.id === "release").label, "release #11");
      const result = await call("wave_trace_signal", { ...args("q", "8"), liveSessionId, detail: "full" });
      assert.match(result.report, /Resolution resumed after release entry #11/);
      assert.match(result.xMermaid, /resolution resumed/);
    });
  });
  await t.test("a force can precede the first conflicting drives on a scalar or vector", async () => {
    await checkSession(build("release_conflict", ["q", "scalar", "d0", "d1"]),
      async ({ args, call, compare, compareRange, liveSessionId, top }) => {
        const before = await compare("q[3]", "4");
        assert.equal(before.causes[0].reason, "forcedX");
        assert.equal(before.driverChanges, undefined);
        const bus = await compare("q", "7");
        assert.deepEqual(bus.gaps, []);
        assert.deepEqual(bus.causes.map(row => [row.signal, row.reason, row.tick]), [
          [top + ".q[3]", "forcedX", "3"], [top + ".q[2]", "busContention", "2"],
        ]);
        for (const [signal, force, release] of [["q[3]", 16, 19], ["scalar", 17, 20]]) {
          const page = await compare(signal, "7");
          if (signal === "q[3]") assert.deepEqual(page.driverChanges, bus.driverChanges);
          assert.equal(page.causes[0].forceEntry.line, force);
          assert.equal(page.causes[0].recordedOverride.kind, "release");
          assert.deepEqual(page.driverChanges.map(row => row.tick), ["5", "7"]);
          const [first, repeated] = page.driverChanges;
          assert.equal(first.precedingForce.line, force);
          assert.equal(first.releaseEntry.line, release);
          assert.equal(first.driverDelta, undefined);
          const [input] = first.driverInputs;
          assert.deepEqual([input.signal, input.tick, input.before, input.value], [top + ".d1[3]", "4", "1", "0"]);
          assert.equal(input.matchingWrite.line, 18);
          assert.equal(repeated.precedingForce.tick, "6");
          assert.equal(repeated.driverInputs, undefined);
          const range = { ...args(signal), from: "5", to: "7", maxOnsets: 1 };
          const head = await compareRange(range);
          const tail = await compareRange({ ...range, resumeFrom: head.nextOnset });
          assert.deepEqual([...head.driverChanges, ...tail.driverChanges], page.driverChanges);
          const shown = await call("wave_present_trace", {
            ...args(signal, "5"), liveSessionId, contentionCallback: first.callbackOrdinal,
          });
          assert.deepEqual(shown.contention, first);
          const sites = new Map(shown.schematic.locations);
          assert.equal(sites.get("force").range.start.line, force - 1);
          assert.equal(sites.get("release").range.start.line, release - 1);
          assert.equal(sites.get("input-" + input.driverIndex).range.start.line, 17);
          const report = await call("wave_trace_signal", { ...args(signal, "7"), liveSessionId, detail: "full" });
          assert.equal(report.timing.summary.attribution, "recordedForce");
          assert.match(report.report, /Preceding force #\d+ @3/);
          assert.match(report.xMermaid, /while forced/);
        }
        const word = await compare("q", "11");
        assert.deepEqual(word.causes.map(row => row.reason), ["forcedX", "forcedX", "forcedX"]);
        assert.deepEqual(word.driverChanges.map(row => row.driverInputs[0].signal).sort(),
          [top + ".d1[2]", top + ".d1[3]", top + ".d1[4]"]);
        const ambiguous = await compare("q[4]", "17");
        assert.equal(ambiguous.driverChanges[0].releaseEntry.line, 34);
        assert.equal(ambiguous.driverChanges[0].driverInputs, undefined);
      });
  });
  await t.test("sibling overrides preserve the conflict and release resumes monitoring", async () => {
    await checkSession(build("sibling_force", drivers), async ({ args, call, compare, executionLog, liveSessionId }) => {
      const early = await compare("q[3]", "2");
      assert.equal(early.causes[0].reason, "forcedX");
      const both = await compare("q", "6");
      assert.deepEqual(both.gaps, []);
      assert.deepEqual(both.causes.map(row => [row.reason, row.tick]).sort(),
        [["busContention", "3"], ["forcedX", "2"]]);
      assert.equal(both.causes.find(row => row.reason === "forcedX").sameValueForce.tick, "4");
      assert.deepEqual(both.driverChanges.map(row => row.tick), ["5", "6"]);
      const forced = await compare("q[2]", "12");
      assert.equal(forced.causes[0].recordedOverride.kind, "force");
      const after = await compare("q[2]", "13");
      assert.equal(after.causes[0].recordedOverride.kind, "release");
      assert.deepEqual(after.driverChanges.map(row => row.tick), ["5", "6", "9", "13"]);
      const range = await call("wave_trace_contention_range", {
        ...args("q[2]"), executionLog, from: "4", to: "13",
      });
      assert.equal(range.driverHistoryGap, undefined);
      assert.deepEqual(range.driverChanges.map(row => row.callbackOrdinal), after.driverChanges.map(row => row.callbackOrdinal));
      const summary = await call("wave_trace_signal", { ...args("q", "7"), liveSessionId });
      assert.equal(summary.timing.summary.attribution, "recordedForce");
    });
  });
  await t.test("onset-only recording exposes the coverage gap", async () => {
    await checkSession(build("held_driver", drivers, false), async ({ args, call, compare, executionLog }) => {
      const live = await compare("q", "7");
      assert.match(live.gaps[0], /not monitored/);
      const range = await call("wave_trace_contention_range", { ...args("q"), executionLog, from: "5", to: "7" });
      assert.equal(range.driverHistoryGap, live.gaps[0]);
      // Pre-mask VPI logs have the same run manifest and explicit onset-only
      // plusarg, but lack driverChangeMask on their watched signals.
      const [header, ...events] = fs.readFileSync(executionLog, "utf8").split("\n");
      const legacy = JSON.parse(header);
      for (const signal of legacy.observationCoverage.signals) delete signal.driverChangeMask;
      const log = path.join(path.dirname(executionLog), "legacy.jsonl");
      fs.writeFileSync(log, [JSON.stringify(legacy), ...events].join("\n"));
      const prior = await call("wave_trace_x_causes", { ...args("q", "7"), executionLog: log });
      assert.deepEqual(prior.causes, live.causes);
      assert.deepEqual(prior.gaps, live.gaps);
      const clipped = await call("wave_trace_contention_range", { ...args("q"), executionLog: log, from: "5", to: "7" });
      assert.equal(clipped.driverHistoryGap, live.gaps[0]);
    });
  });
  await t.test("held tri-state contention distinguishes enable, data and masked input changes", async () => {
    await checkSession(build("held_data", ["q", "enabled", "data", "opposing"]),
      async ({ args, call, compare, compareRange, executionLog, liveSessionId, top }) => {
        const page = await compare("q", "9");
        assert.deepEqual(page.causes.map(row => [row.tick, row.reason]), [["3", "busContention"]]);
        assert.deepEqual(page.driverChanges.map(row => {
          const [input] = row.driverInputs;
          return [row.tick, input.signal, input.before, input.value, input.matchingWrite.line,
            row.driverDelta.changes[0].before.value, row.continuousDrivers[input.driverIndex].value];
        }), [
          ["5", `${top}.enabled`, "0", "1", 13, "z", "1"],
          ["6", `${top}.data`, "1", "0", 14, "1", "0"],
          ["8", `${top}.enabled`, "1", "0", 15, "0", "z"],
        ]);
        const query = { ...args("q"), from: "6", to: "9", maxOnsets: 1 };
        const first = await compareRange(query);
        const next = await compareRange({ ...query, resumeFrom: first.nextOnset });
        assert.deepEqual([...first.driverChanges, ...next.driverChanges], page.driverChanges.slice(1));
        assert.equal(next.nextOnset, undefined);
        // The archive starts with X. VPI starts after this time-zero delta,
        // and attaching the recording must not inject FSDB samples into VPI.
        const startup = { ...args("q"), from: "0", to: "1" };
        const archived = await call("wave_trace_contention_range", { ...startup, executionLog });
        assert.equal(archived.unresolved[0].tick, "0");
        for (const recording of [undefined, executionLog]) {
          const retained = await call("wave_trace_contention_range", { ...startup, liveSessionId, executionLog: recording });
          assert.equal(retained.scannedOnsets, 0);
          assert.deepEqual(retained.unresolved, []);
        }
      });
  });
  await t.test("two conflicts in the same tick use the input history up to each callback", async () => {
    await checkSession(build("contention_order", ["q", "a", "b"]), async ({ args, compare, compareRange, top }) => {
      const range = { ...args("q"), from: "3", to: "3", maxOnsets: 1 };
      const first = await compareRange(range);
      assert.deepEqual(first.nextOnset, { tick: "3", changeOrder: 3 });
      const next = await compareRange({ ...range, resumeFrom: first.nextOnset });
      assert.deepEqual([...first.incidents, ...next.incidents].map(row => row.changeOrder), [1, 3]);
      for (const [changeOrder, signal, line] of [[1, "b", 10], [3, "a", 12]]) {
        const page = await compare("q", "3", { changeOrder });
        const [input] = page.causes[0].driverInputs;
        assert.deepEqual([input.signal, input.before, input.value, input.matchingWrite.line],
          [`${top}.${signal}`, "1", "0", line]);
      }
      const settled = await compare("q", "3");
      assert.deepEqual(settled.causes, []);
    });
  });
  await t.test("held vector lanes retain their input bits and monitor ordinals across a page boundary", async () => {
    const project = build("held_vector_driver", [...drivers, "other"]);
    await checkSession(project, async ({ args, call, compare, compareRange, executionLog, liveSessionId, top }) => {
      const whole = await compare("q", "7");
      const selected = await compare("q[2]", "7");
      assert.deepEqual(whole.driverChanges.map(row => {
        const [input] = row.driverInputs;
        return [row.signal, row.tick, input.signal, input.matchingWrite.line];
      }), [
        [`${top}.q[2]`, "5", `${top}.second[2]`, 12],
        [`${top}.q[2]`, "6", `${top}.first[2]`, 14],
        [`${top}.q[4]`, "7", `${top}.second[4]`, 16],
      ]);
      assert.deepEqual(selected.driverChanges, whole.driverChanges.slice(0, 2));
      const edge = whole.driverChanges[1];
      const presented = await call("wave_present_trace", {
        ...args("q[2]", edge.tick), executionLog, contentionCallback: edge.callbackOrdinal,
      });
      assert.deepEqual(presented.contention, edge);
      assert.deepEqual(presented.signals.available, [edge.signal, `${top}.first[2]`]);
      const range = { ...args("q"), executionLog, from: "5", to: "7" };
      const scan = await call("wave_trace_contention_range", range);
      assert.deepEqual(scan.driverChanges, whole.driverChanges);
      const changes = [];
      let resumeFrom;
      do {
        const page = await call("wave_trace_contention_range", { ...range, maxOnsets: 1, resumeFrom });
        changes.push(...page.driverChanges ?? []);
        assert.notDeepEqual(page.nextOnset, resumeFrom);
        resumeFrom = page.nextOnset;
      } while (resumeFrom);
      assert.deepEqual(changes, whole.driverChanges);
      assert.equal(changes[1].driverDelta.fromCallbackOrdinal, changes[0].callbackOrdinal);
      const low = await compareRange({ ...args("q[3:4]"), from: "3", to: "7" });
      assert.equal(low.signal, top + ".q[3:4]");
      assert.equal(low.scannedOnsets, 1);
      assert.deepEqual(low.incidents.map(row => row.signal), [top + ".q[4]"]);
      assert.deepEqual(low.driverChanges, whole.driverChanges.slice(2));
      const lane = await compareRange({ ...args("q[4:4]"), from: "1", to: "7" });
      assert.deepEqual(lane.incidents, low.incidents);
      assert.deepEqual(lane.driverChanges, low.driverChanges);
      const middle = await compareRange({ ...args("q[3:3]"), from: "3", to: "7" });
      assert.equal(middle.scannedOnsets, 0);
      assert.equal(middle.driverChanges, undefined);
      for (const source of [{ liveSessionId }, { executionLog }]) {
        await assert.rejects(call("wave_trace_contention_range", {
          ...args("q[4:3]"), from: "3", to: "7", ...source,
        }), /does not match the dumped range/);
      }
    });
  });
  await t.test("gate data and enable callbacks explain the changing output pins", async () => {
    const project = build("logic_gates", ["a", "b", "enable", "buffered", "inverted", "extra", "both",
      "either", "parity", "neither", "opposite", "same", "gated", "negated", "lanes"]);
    await checkSession(project, async ({ args, call, compare, liveSessionId, executionLog, top }) => {
      const events = fs.readFileSync(executionLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
      function callback(signal, tick) {
        return events.find(row => row.kind === "signal-value-changed" && row.signal === signal && row.tick === tick).ordinal;
      }
      for (const [name, tick, value, pin, role, lines] of [
        ["both", "5", "1", "b", "data", [12]],
        ["buffered", "7", "x", "a", "data", [10]],
        ["extra", "7", "x", "a", "data", [10]],
        ["gated", "9", "z", "enable", "control", [18]],
        ["negated", "13", "x", "enable", "control", [19]],
        ["same", "13", "x", "enable", "data", [17]],
        ["opposite", "17", "1", "b", "data", [16]],
        ["lanes", "7", "x11", "a", "data", [20]],
        ["lanes", "9", "x00", "enable", "data", [21, 22]],
        ["lanes", "13", "xxx", "enable", "data", [20, 21, 22]],
      ]) {
        const request = { ...args(name, tick), historyStart: "0", detail: "full" };
        for (const origin of [{ liveSessionId }, { liveSessionId, executionLog }, { executionLog }]) {
          const result = await call("wave_trace_signal", { ...request, ...origin });
          const summary = result.timing.summary;
          assert.equal(summary.cursorValue, value);
          assert.equal(summary.attribution, "orderedContinuousCause");
          const active = summary.drivers.filter(driver => driver.status === "active");
          assert.deepEqual(active.map(driver => driver.location.line).sort((a, b) => a - b), lines);
          for (const driver of summary.drivers) {
            assert.equal(driver.kind, "primitive");
            assert.equal(driver.cursorDrive.status, "matches");
            if (driver.status !== "active") {
              assert.equal(driver.evidence, "targetUnchanged");
              continue;
            }
            const changes = driver.contributors.filter(input => input.continuousCause);
            assert.equal(changes.length, 1);
            const [cause] = changes;
            assert.deepEqual([cause.signal, cause.role, cause.continuousCause],
              [`${top}.${pin}`, role, { sourceOrdinal: callback(pin, tick), targetOrdinal: callback(name, tick) }]);
          }
          if (name === "gated") assert.match(result.causalMermaid, /condition L18 callback/);
          if (name === "lanes" && tick === "13") {
            const cause = result.evidencePaths.flatMap(path => path.steps).find(step => step.continuousCause);
            assert.deepEqual([cause.assignment, ...cause.alsoAssignments], [0, 1, 2]);
            assert.match(result.causalMermaid, /data L20 L21 L22 callback/);
          }
        }
      }
      const highZ = await compare("lanes", "9");
      assert.deepEqual(highZ.gaps, []);
      assert.deepEqual(highZ.causes.map(row => [row.signal, row.tick, row.value, row.outputBits, row.evidence]),
        [[`${top}.a`, "7", "z", [1], "settledExpression"]]);
      const unknown = await compare("lanes", "13");
      assert.deepEqual(unknown.causes.map(row => [row.signal, row.outputBits]), [[`${top}.enable`, [1, 2, 3]]]);
    });
  });
  await t.test("a pending output retains the input that scheduled it across masked activity", async () => {
    const project = build("delayed_outputs", ["data", "enable", "delayed", "combined", "inverted", "gated"]);
    await checkSession(project, async ({ args, call, liveSessionId, executionLog, top }) => {
      const events = fs.readFileSync(executionLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
      const callback = (signal, tick) => events.find(row =>
        row.kind === "signal-value-changed" && row.instance === top && row.signal === signal && row.tick === tick).ordinal;
      for (const [name, tick, output, pin, input, kind, ns] of [
        ["delayed", "21", "21", "enable", "17", "fall", 4],
        ["combined", "21", "21", "enable", "17", "fall", 4],
        ["inverted", "21", "20", "data", "18", "rise", 2],
        ["gated", "21", "21", "enable", "17", "turnOff", 4],
        ["combined", "33", "21", "enable", "17", "fall", 4],
        ["combined", "39", "38", "enable", "35", "rise", 3],
      ]) {
        const request = { ...args(name, tick), detail: "full", historyStart: "0" };
        const label = `${kind === "turnOff" ? "turn-off" : kind} delay ${ns} ns`;
        const targetOrdinal = callback(name, output);
        const expected = {
          evaluatedTick: input, delayKind: kind, delayFs: String(ns * 1_000_000),
          callbacks: { sourceOrdinal: callback(pin, input), targetOrdinal },
        };
        for (const mode of [{ liveSessionId }, { liveSessionId, executionLog }, { executionLog }]) {
          const report = await call("wave_trace_signal", { ...request, ...mode });
          const { change, callbackOrdinal, attribution, drivers } = report.timing.summary;
          assert.deepEqual([change.tick, callbackOrdinal, attribution], [output, targetOrdinal, "consistentWithObservations"]);
          const inputs = drivers[0].contributors;
          const active = inputs.filter(item => item.status === "active");
          assert.deepEqual(active.map(item => [item.signal, item.tick, item.driveDelay]), [[`${top}.${pin}`, input, expected]]);
          assert.equal(active[0].callbackOrdinal, expected.callbacks.sourceOrdinal);
          if (output === "21") {
            const data = inputs.find(item => item.signal === `${top}.data`);
            assert.deepEqual([data.tick, data.value], ["11", "1"]);
          }
          assert.deepEqual(report.evidencePaths.flatMap(path => path.steps).find(step => step.driveDelay)?.driveDelay, expected);
          for (const text of [report.report, report.mermaid, report.causalMermaid]) assert(text.includes(label));
          for (const diagram of [report.mermaid, report.causalMermaid]) {
            for (const ordinal of Object.values(expected.callbacks))
              assert(diagram.includes("<br/>" + mermaidLabel(`callback #${ordinal}`)));
          }
        }
      }
      for (const mode of [{ liveSessionId }, { liveSessionId, executionLog }, { executionLog }]) {
        const filtered = await call("wave_trace_signal", { ...args("delayed", "9"), ...mode, historyStart: "0" });
        const { change, callbackOrdinal, attribution, drivers } = filtered.timing.summary;
        assert.deepEqual([change.tick, callbackOrdinal, attribution], ["4", callback("delayed", "4"), "unresolved"]);
        assert(!drivers[0].contributors.some(input => input.driveDelay));
      }
    });
  });
  await t.test("automatic history follows a long gate delay at the change and at a later cursor", async () => {
    const watch = ["q", "data", "enable", "secondary", "through", "forwarded", "dut.d", "dut.q", "dut.delayed",
      "masked", "busy", "permit"];
    await checkSession(build("long_delay", watch),
      async ({ args, call, executionLog, liveSessionId, top }) => {
        const modes = [{ liveSessionId }, { liveSessionId, executionLog }, { executionLog }, {}];
        for (const [signal, tick, change, pin, input, kind, delay] of [
          ["q", "275", "275", "data", "155", "rise", "120000000"],
          ["q", "473", "473", "enable", "353", "fall", "120000000"],
          ["q", "484", "473", "enable", "353", "fall", "120000000"],
          ["masked", "416", "416", "permit", "241", "rise", "175000000"],
          ["masked", "684", "667", "permit", "492", "fall", "175000000"],
        ]) {
          const request = { ...args(signal, tick), detail: "full" };
          let callbacks;
          for (const mode of modes) {
            const report = await call("wave_trace_signal", { ...request, ...mode });
            const summary = report.timing.summary;
            assert.equal(summary.change.tick, change);
            const inputs = summary.drivers[0].contributors.filter(item => item.status === "active");
            assert.deepEqual(inputs.map(item => [item.signal, item.tick, item.value, item.sampleOnly]),
              [[`${top}.${pin}`, input, kind === "rise" ? "1" : "0", undefined]]);
            const { driveDelay, callbackOrdinal } = inputs[0];
            assert.deepEqual([driveDelay.delayKind, driveDelay.delayFs, driveDelay.evaluatedTick],
              [kind, delay, input]);
            if (mode.liveSessionId || mode.executionLog) {
              assert(callbackOrdinal < summary.callbackOrdinal);
              callbacks ??= { sourceOrdinal: callbackOrdinal, targetOrdinal: summary.callbackOrdinal };
              assert.deepEqual(driveDelay.callbacks, callbacks);
            } else {
              assert.equal(driveDelay.callbacks, undefined);
            }
          }
        }
        for (const mode of modes) {
          for (const signal of ["secondary", "through", "forwarded"]) {
            const report = await call("wave_trace_signal", { ...args(signal, "560"), ...mode, detail: "full", maxDepth: 8 });
            const steps = report.evidencePaths.flatMap(path => path.steps);
            const delays = new Map(steps.filter(step => step.driveDelay)
              .map(({ driveDelay }) => [driveDelay.evaluatedTick, driveDelay.delayFs]));
            assert.equal(delays.get("353"), "120000000");
            assert.equal(delays.get("473"), signal === "through" ? undefined : "75000000");
            assert(!delays.has("355"));
            if (signal === "forwarded") {
              const transfers = steps.filter(step => step.portTransfer);
              assert.deepEqual(new Set(transfers.map(step => step.portTransfer)), new Set(["input", "output"]));
              assert(transfers.every(step => step.confidence === "consistentWithObservations" && !step.continuousCause));
              assert.match(report.causalMermaid, /input port/);
              assert.match(report.causalMermaid, /output port/);
              assert.equal(report.timing.summary.attribution, "consistentWithObservations");
              const query = { ...args(signal, "560"), ...mode, maxDepth: 8, historyStart: "auto" };
              const graph = await call("wave_present_trace", query);
              assert.equal(graph.liveSessionId, mode.liveSessionId);
              assert.equal(graph.schematic.kind, "temporal");
              const edges = graph.schematic.graph.edges.map(edge => edge.label).join("\n");
              assert.match(edges, /matching input port transition/);
              assert.match(edges, /matching output port transition/);
              if (mode.liveSessionId) {
                assert.match(edges, /source callback after target/);
                const tcl = await call("wave_tcl", {
                  waveform: query.waveform, script: `waveTool wave_present_trace {${JSON.stringify(query)}}`,
                });
                assert.deepEqual(JSON.parse(tcl.result), graph);
              }
            }
          }
        }
        await assert.rejects(call("wave_present_trace", {
          ...args("forwarded", "560"), liveSessionId: liveSessionId + "-stale", apply: true,
        }), /live simulation session changed/);
        const clipped = await call("wave_trace_signal", { ...args("q", "484"), executionLog, historyStart: "353" });
        assert(!clipped.timing.summary.drivers[0].contributors.some(item => item.driveDelay));
        const dense = { ...args("masked", "416"), detail: "full", historyStart: "0" };
        const current = await call("wave_trace_signal", { ...dense, liveSessionId });
        const busy = current.timing.summary.drivers[0].contributors.find(item => item.signal === `${top}.busy`);
        assert.equal(busy.tick, "231");
        assert.equal(busy.status, "possible");
        assert(Number.isSafeInteger(busy.callbackOrdinal));
        for (const mode of [{ executionLog }, { executionLog, liveSessionId }]) {
          const recorded = await call("wave_trace_signal", { ...dense, ...mode });
          assert.equal(recorded.mermaid, current.mermaid);
          assert.deepEqual(recorded.timing.summary.drivers[0].contributors, current.timing.summary.drivers[0].contributors);
        }
      });
  });
  await t.test("live trace restores archived contention and held cursors across 5000 unrelated slots", async () => {
    const project = build("deep_contention", ["q", "data", "enabled", "opposing", "noise"]);
    await checkSession(project, async ({ args, call, compare, compareRange, liveSessionId, executionLog }) => {
      const status = await call("wave_live_status");
      assert.equal(status.snapshot.tick, "5020");
      assert(status.discardedSnapshots > 4096);
      assert.equal(status.discardedEvents, 0);
      const prior = await compare("q", "7");
      const later = await compare("q", "5018", { historyStart: "0" });
      assert.deepEqual(prior.driverChanges.map(row => row.tick), ["5", "6"]);
      assert.deepEqual(later.driverChanges.map(row => row.tick), ["5016", "5017"]);
      const scan = await compareRange({ ...args("q"), from: "6", to: "9" });
      assert.deepEqual(scan.driverChanges.map(row => row.tick), ["6", "8"]);
      const change = scan.driverChanges[0];
      const item = await call("wave_present_trace", {
        ...args("q", change.tick), liveSessionId, contentionCallback: change.callbackOrdinal,
      });
      assert.deepEqual(item.contention, change);
      const report = await call("wave_trace_signal", { ...args("q", "7"), liveSessionId, detail: "full" });
      assert.deepEqual(report.timing.summary.heldSample, { fromTick: "6", nextSnapshotTick: "8" });
      assert.deepEqual(report.timing.summary.x.driverChanges, prior.driverChanges);
      const late = args("q", "5014");
      for (const mode of [{ liveSessionId }, { liveSessionId, executionLog }, { executionLog }]) {
        const { timing } = await call("wave_trace_signal", { ...late, ...mode, detail: "full" });
        assert.equal(timing.summary.attribution, "recordedContention");
        assert.deepEqual(timing.summary.x.causes, later.causes);
      }
      const clipped = await call("wave_trace_signal", { ...late, executionLog, historyStart: "5000" });
      assert.equal(clipped.timing.summary.x.causes.length, 0);
    });
  });
  await t.test("dense target history restores the final X and checks for earlier overrides", async () => {
    const project = build("dense_contention", ["q", "primary_data", "enabled", "data", "opposing", "forced_q"]);
    await checkSession(project, async ({ args, call, compare, compareRange, liveSessionId, executionLog }) => {
      const causes = await compare("q", "5018");
      assert.deepEqual(causes.causes.map(item => [item.tick, item.reason]), [["5014", "busContention"]]);
      assert.deepEqual(causes.driverChanges.map(item => item.tick), ["5016", "5017"]);
      const scan = await compareRange({ ...args("q"), from: "5014", to: "5020" });
      assert.equal(scan.incidents[0].callbackOrdinal, causes.causes[0].callbackOrdinal);
      assert.deepEqual(scan.driverChanges.map(item => item.tick), ["5016", "5017", "5019"]);
      for (const [index, item] of [scan.incidents[0], ...scan.driverChanges].entries()) {
        const write = item.driverInputs[0].matchingWrite;
        assert.equal(write.line, 19 + index);
        assert.equal(write.valueChangeOrdinal, write.entryOrdinal + 1);
        assert.ok(write.valueChangeOrdinal < item.callbackOrdinal);
        assert.equal(write.initialOffsetFs, undefined);
      }
      const handoff = scan.driverChanges[0];
      const shown = await call("wave_present_trace", {
        ...args("q", handoff.tick), liveSessionId, contentionCallback: handoff.callbackOrdinal,
      });
      const input = shown.schematic.graph.nodes.find(node => node.waveformSignal === handoff.driverInputs[0].signal);
      assert.ok(input.wave && input.source);
      assert.match(input.detail, /entry L20/);
      assert.equal(new Map(shown.schematic.locations).get(input.id).range.start.line, 19);
      for (const mode of [{ liveSessionId }, { executionLog }, { liveSessionId, executionLog }]) {
        for (const historyStart of [undefined, "0"]) {
          const query = { ...args("q", "5018"), ...mode, historyStart, detail: "full", followContinuations: 3 };
          const { timing, report, xMermaid } = await call("wave_trace_signal", query);
          assert.equal(timing.summary.attribution, "recordedContention");
          assert.equal(timing.summary.change.tick, "5014");
          assert.deepEqual(timing.summary.x.causes, causes.causes);
          assert.deepEqual(timing.summary.x.driverChanges, causes.driverChanges);
          assert.match(report, /matching statement entry #\d+ .*input callback #\d+/);
          assert.match(xMermaid, /entry L20/);
          assert.ok(timing.graphSnapshot.metadata.gapSummary.joined > 0);
          if (historyStart === "0") assert(Number(timing.summary.focusedHistory.start) > 0);
        }
        const forced = await call("wave_trace_signal", {
          ...args("forced_q", "5018"), ...mode, historyStart: "0", followContinuations: 1,
        });
        assert.equal(forced.timing.summary.cursorValue, "x");
        assert.notEqual(forced.timing.summary.attribution, "recordedContention");
        assert(!forced.timing.summary.x.causes.some(item => item.reason === "busContention"));
      }
      const clipped = await call("wave_trace_signal", { ...args("q", "5018"), executionLog, historyStart: "1" });
      assert.equal(clipped.timing.summary.observation, "incompleteHistory");
      assert.equal(clipped.timing.summary.attribution, "unresolved");
    });
  });
  await t.test("counter feedback keeps bit and whole bus continuations distinct in both range directions", async () => {
    const project = build("packed_counter", ["q", "asc", "clk", "incr", "next_asc"]);
    await checkSession(project, async ({ args, call, executionLog, liveSessionId, top }) => {
      for (const [name, bit, range] of [["incr", 0, "7:0"], ["next_asc", 7, "0:7"]]) {
        const selection = `${name}[${bit}]`;
        const bus = `${top}.${name}[${range}]`;
        const base = args(selection, "195", { maxDepth: 5, maxSignals: 64, detail: "full", historyStart: "auto" });
        for (const mode of [{}, { executionLog }, { liveSessionId }, { liveSessionId, executionLog }]) {
          const tool = mode.liveSessionId ? "wave_live_trace" : "wave_trace_context";
          const { root, context } = await call(tool, { ...base, ...mode, output: "trace" });
          assert.equal(context.waveformBindings[`${root}:${bit}`], `${top}.${selection}`);
          assert.equal(context.waveformBindings[`${root}:`], bus);
          const feedback = context.temporalTrace.gaps.filter(gap =>
            gap.signal === root && gap.bit === undefined && gap.continuation);
          assert.ok(feedback.length > 0);
          for (const gap of feedback) {
            assert.equal(gap.value.length, 8);
            assert.equal(gap.continuation.signal, bus);
          }
          const walk = await call(tool, { ...base, ...mode, output: "paged", followAllContinuations: true });
          const gaps = walk.graphSnapshot.metadata.gapSummary;
          assert.ok(gaps.joined > 0);
          assert.equal(gaps.unmatched + gaps.pending, 0);
        }
      }
    });
  });
  await t.test("mixed contention links a named primitive to the observed enable transition", async () => {
    await checkSession(build("mixed_drive", ["q", "a", "b", "enable_b"]),
      async ({ args, call, compare, compareRange, liveSessionId, top }) => {
        const { causes: [cause] } = await compare("q", "5");
        assert.equal(cause.reason, "busContention");
        const [pin] = cause.driverInputs;
        const gate = cause.continuousDrivers[pin.driverIndex];
        assert.deepEqual([gate.primitive, gate.value, gate.line], [`${top}.g_b`, "0", 6]);
        assert.deepEqual([pin.signal, pin.before, pin.value, pin.matchingWrite.line, pin.evidence],
          [`${top}.enable_b`, "0", "1", 10, "consistentWithObservations"]);
        const range = await compareRange({ ...args("q"), from: "1", to: "8" });
        assert.deepEqual(range.incidents[0].driverInputs, cause.driverInputs);
        const { schematic } = await call("wave_present_trace", {
          ...args("q", "5"), liveSessionId, contentionCallback: cause.callbackOrdinal,
        });
        const node = schematic.graph.nodes.find(node => node.waveformSignal === pin.signal);
        assert(node.wave && node.source);
        assert.equal(new Map(schematic.locations).get(node.id).range.start.line, 9);
        assert.deepEqual((await compare("q", "8")).causes, []);
      });
  });
  await t.test("held X tracks independent rise and turn-off delays back to the enable writes", async () => {
    await checkSession(build("held_primitive_driver", ["q", "first", "gate_enable", "opposing"]),
      async ({ args, call, compare, compareRange, liveSessionId, top }) => {
        const { causes, driverChanges } = await compare("q", "11");
        assert.deepEqual(causes.map(cause => cause.tick), ["3"]);
        assert.deepEqual(driverChanges.map(change => change.tick), ["6", "7", "8", "11"]);
        const range = await compareRange({ ...args("q"), from: "5", to: "11" });
        assert.deepEqual(range.driverChanges, driverChanges);
        for (const [index, tick, value, kind, delay, line] of [
          [0, "5", "1", "rise", "1000000", 13], [3, "9", "z", "turnOff", "2000000", 16],
        ]) {
          const change = driverChanges[index];
          const [pin] = change.driverInputs;
          const gate = change.continuousDrivers[pin.driverIndex];
          assert.deepEqual([gate.primitive, gate.line, gate.value], [`${top}.delayed_gate`, 6, value]);
          assert.deepEqual([pin.signal, pin.tick, pin.delayKind, pin.delayFs, pin.matchingWrite.line, pin.evidence],
            [`${top}.gate_enable`, tick, kind, delay, line, "consistentWithObservations"]);
        }
        const request = { ...args("q", "11"), liveSessionId };
        const last = driverChanges.at(-1);
        const { schematic, contention } = await call("wave_present_trace", {
          ...request, contentionCallback: last.callbackOrdinal,
        });
        assert.deepEqual(contention.driverInputs, last.driverInputs);
        const enable = schematic.graph.nodes.find(node => node.waveformSignal === `${top}.gate_enable`);
        assert.equal(new Map(schematic.locations).get(enable.id).range.start.line, 15);
        const report = await call("wave_trace_signal", { ...request, detail: "full", format: "mermaid" });
        assert.match(report.report, /gate_enable` @9 .*L16.*turn-off delay 2 ns/);
        assert.equal(report.xMermaidPages[0], report.xMermaid);
        assert.match(report.xMermaidPages[0], /rise delay 1 ns/);
        assert.match(report.xMermaidPages[1], /turn-off delay 2 ns/);
      });
  });
  await t.test("an inertially filtered pulse is absent from the delayed contention history", async () => {
    await checkSession(build("delay", ["q", "a", "b"]), async ({ args, compare, compareRange, top }) => {
      const { incidents } = await compareRange({ ...args("q"), from: "3", to: "13" });
      assert.deepEqual(incidents.map(item => item.tick), ["10"]);
      const { causes: [cause] } = await compare("q", "10");
      assert.deepEqual(incidents[0].driverInputs, cause.driverInputs);
      const [pin] = cause.driverInputs;
      assert.deepEqual([pin.signal, pin.tick, pin.delayKind, pin.delayFs, pin.matchingWrite.line],
        [`${top}.b`, "8", "fall", "2000000", 12]);
    });
  });
  await t.test("each delayed vector lane retains its own input tick and polarity", async () => {
    await checkSession(build("vector_contention", ["q", "a", "b"]), async ({ compare, top }) => {
      const { causes } = await compare("q", "8");
      const pins = causes.map(({ signal, tick, driverInputs: [pin] }) =>
        [signal, tick, pin.signal, pin.tick, pin.delayKind, pin.delayFs, pin.matchingWrite.line]);
      assert.deepEqual(pins, [
        [`${top}.q[1]`, "8", `${top}.b[1]`, "6", "rise", "2000000", 11],
        [`${top}.q[2]`, "5", `${top}.b[2]`, "3", "fall", "2000000", 10],
      ]);
    });
  });
  await t.test("a delayed pass switch keeps both terminals, its control and the selected bit", async () => {
    const project = build("vector_switch_xz", ["high_en", "low_en", "ascending", "descending",
      "source_one", "source_zero", "ascending_one", "ascending_zero"]);
    await checkSession(project, async ({ args, call, compare, compareRange, liveSessionId, top }) => {
      for (const [signal, direction, firstOutput] of [
        ["ascending[1]", "drivers", 0], ["ascending[1]", "loads", 1],
        ["ascending_one", "drivers", 1], ["ascending_one", "loads", 0],
      ]) {
        const result = await call(`wave_trace_${direction}`, { ...args(signal), format: "mermaid", detail: "full" });
        const gates = result.assignments.filter(site => site.primitive);
        assert.deepEqual(gates.map(site => site.primitive.output), [firstOutput, 1 - firstOutput]);
        for (const site of gates) {
          assert.equal(site.primitive.name, "ascending_low");
          assert.equal(site.primitive.bidirectional, true);
          assert.deepEqual(site.primitive.switchDelayFs, ["2300000", "3300000"]);
          assert.equal(site.inputs[1].kind, "control");
          assert.equal(site.location.range.start.line + 1, 13);
          if (site.primitive.output === 1) assert.deepEqual(site.inputs[0].readBits, [1]);
          else assert.deepEqual(site.writtenBits, [1]);
        }
        assert.match(result.mermaid, /tranif1 ascending_low L13/);
        assert.doesNotMatch(result.mermaid, /ascending_high|low_en|ascending_zero/);
        assert.match(result.report, /turn on 2.3 ns · turn off 3.3 ns/);
      }
      const loads = await call("wave_trace_loads", args("high_en"));
      assert.deepEqual(loads.assignments.filter(site => site.primitive)
        .map(site => site.primitive.name).sort(), ["ascending_low", "ascending_low", "descending_high", "descending_high"]);
      const startup = await compare("ascending[1]", "0");
      assert.deepEqual(startup.causes, []);
      assert.match(startup.gaps[0], /delayed switch/);
      const report = await call("wave_trace_signal", {
        ...args("ascending[1]", "123"), liveSessionId, historyStart: "0", format: "mermaid", detail: "full",
      });
      assert.match(report.xMermaid, /initial L19/);
      assert.match(report.report, /turn-on delay 2\.3 ns/);
      const range = await compareRange({ ...args("ascending[1:2]"), from: "1", to: "180" });
      assert.equal(range.indeterminateSwitches.length, 1);
      const { causes: [cause] } = await compare("ascending[1]", "123", { historyStart: "0" });
      assert.equal(cause.reason, "indeterminateSwitch");
      const [control] = cause.switchInputs;
      assert.deepEqual(range.indeterminateSwitches[0].switchInputs, cause.switchInputs);
      assert.deepEqual([control.signal, control.tick, control.before, control.value, control.delayFs,
        control.matchingWrite.line, control.evidence], [`${top}.high_en`, "100", "0", "x", "2300000", 19,
        "consistentWithObservations"]);
      const other = await compareRange({ ...args("descending[3]"), from: "50", to: "180" });
      const [low] = other.indeterminateSwitches[0].switchInputs;
      assert.deepEqual([low.signal, low.tick, low.value, low.delayFs, low.matchingWrite.line],
        [`${top}.low_en`, "100", "z", "3300000", 20]);
      // Between retained snapshots there is no new activation. The last
      // value change and each bit's own X entry must retain their real ticks.
      const held = await compare("ascending", "140", { historyStart: "0" });
      assert.deepEqual(held.heldSample, { fromTick: "133", nextSnapshotTick: "160" });
      assert.deepEqual(held.causes.map(item => item.tick).sort(), ["123", "133"]);
      const request = { ...args("ascending", "140"), liveSessionId, historyStart: "0", detail: "full" };
      const between = await call("wave_trace_signal", request);
      assert.deepEqual(between.timing.summary.heldSample, held.heldSample);
      assert.equal(between.timing.summary.change.tick, "133");
      assert.equal(between.timing.summary.cursorValue, "x1x");
      assert.match(between.report, /held from snapshot 133 through tick 140/);
      assert.match(between.causalMermaid, /low_en/);
      assert.doesNotMatch(between.causalMermaid, /high_en/);
      assert.match(between.xMermaid, /high_en/);
      assert.match(between.xMermaid, /low_en/);
      const suppressed = between.timing.summary.drivers.filter(driver => driver.evidence === "targetUnchanged");
      assert.deepEqual(suppressed.map(driver => driver.location.line).sort((a, b) => a - b), [9, 13]);
      assert(suppressed.every(driver => driver.status === "suppressed"));
      const direct = await call("wave_live_trace", { ...request, output: "temporal" });
      assert.deepEqual(direct.context.heldSample, held.heldSample);
      assert.equal(direct.context.observations[0].history.at(-1).tick, "133");
      await assert.rejects(call("wave_live_trace", { ...request, tick: "231" }), /no retained live snapshot/);
      assert.equal((await call("wave_live_status")).snapshot.tick, "230");
    });
  });
  await t.test("a chosen change can be X even when the final vector is known", async () => {
    await checkSession(build("vector_contention_order", ["q", "a", "b"]), async ({ compare, top }) => {
      const chosen = await compare("q", "3", { changeOrder: 3 });
      assert.equal(chosen.causes[0].signal, top + ".q[3]");
      assert.equal(chosen.causes[0].reason, "busContention");
      assert.equal(chosen.causes[0].rootChangeOrder, 3);
      assert.equal(chosen.causes[0].waveformChangeOrder, 1);
      assert.equal(chosen.causes[0].driverInputs[0].signal, top + ".b[3]");
      assert.equal(chosen.causes[0].driverInputs[0].matchingWrite.line, 12);
      assert.deepEqual((await compare("q", "3")).causes, []);
    });
  });
  await t.test("a vector force navigates to the corresponding change on the selected bit", async () => {
    await checkSession(build("vector_force", ["q", "data"]), async ({ args, call, compare, liveSessionId, top }) => {
      const { causes: [cause] } = await compare("q", "5", { changeOrder: 5 });
      assert.equal(cause.signal, top + ".q[2]");
      assert.equal(cause.changeOrder, 5);
      assert.equal(cause.rootChangeOrder, 5);
      assert.equal(cause.waveformChangeOrder, 1);
      const selected = await compare("q[2]", cause.tick, { changeOrder: cause.waveformChangeOrder });
      assert.equal(selected.causes[0].callbackOrdinal, cause.callbackOrdinal);
      const fanin = await call("wave_trace_x_fanin", {
        ...args("q[2]", cause.tick), liveSessionId, mode: "active", faninDepth: "direct",
        changeOrder: cause.waveformChangeOrder,
      });
      assert.ok(fanin.signals.includes(top + ".q[2]"));
      const report = await call("wave_trace_signal", {
        ...args("q", "5"), liveSessionId, changeOrder: 5, detail: "full",
      });
      assert.match(report.report, /bit change #1 · vector change #5/);
      assert.equal(report.timing.summary.attribution, "recordedForce");
    });
  });
  await t.test("mixed-age vector lanes and multidimensional force selections", async () => {
    await checkSession(build("lane_events", ["out", "left", "right"]), async ({ compare, top }) => {
      const { causes } = await compare("out", "4");
      assert.equal(causes.find(row => row.signal === top + ".left[1]").tick, "3");
    });
    await checkSession(build("nested_part_force", ["q", "data"]), async ({ args, compare, compareRange }) => {
      const { causes } = await compare("q[3][6:5]", "5");
      assert.deepEqual(causes.map(row => [row.reason, row.tick, row.sameValueForce.tick]),
        [["forcedX", "4", "5"], ["forcedX", "4", "5"]]);
      for (const [selection, count] of [["q[2][5]", 1], ["q[3][6:5]", 1], ["q[3][4:4]", 0]]) {
        const row = await compareRange({ ...args(selection), from: "1", to: "7" });
        assert.equal(row.scannedOnsets, count);
        assert.deepEqual(row.incidents, []);
        assert.deepEqual(row.unresolved, []);
      }
    });
    await checkSession(build("late_source", ["out", "left", "right"]), async ({ compare, top }) => {
      const onset = await compare("out", "4", { changeOrder: 1 });
      assert.deepEqual(onset.causes.map(row => row.signal), [top + ".left"]);
      const settled = await compare("out", "4", { sampling: "endOfTick" });
      assert.deepEqual(settled.causes.map(row => row.signal), [top + ".left", top + ".right"]);
    });
  });
});
