// SPDX-License-Identifier: MPL-2.0
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { LiveTraceSession, matchLiveExecution } = require("../dist/rtl-live-trace");
const { LiveWaveHistory } = require("../dist/live-wave-history");
const { LiveExecutionHistory } = require("../dist/live-execution-history");
const { indexExecutionTargets, readExecutionEvidence, readExecutionEvidenceBatch } = require("../dist/rtl-execution");
const { mergeVcsWaveSignalLayout, readVcsWaveSignalList, writeVcsWaveSignalList } = require("../dist/vcs-wave-signal-list");

test("VCS batch signal lists read native nWave rows in order and round-trip paths", () => {
  const source = [
    "Magic 271485",
    "Revision Verdi_T-2022.06-SP2",
    'openDirFile -d / "" "/old/workspace/inter.fsdb"',
    'addGroup "G1"',
    "addSignal -h 15 /tb/gen[0]/clk",
    'addSignal -h 15 -UNSIGNED -HEX -holdScope "data[-1:-3]"',
    "addSignal -h 15 /tb/gen[0]/clk",
    "addSignal -h 15 -wildcard /tb/gen[*]/*",
    'activeDirFile "" "/old/other.fsdb"',
    "addSignal -h 15 -holdScope stale",
    "addSignal -h 15 /tb/other[1]",
    "exec /unused/program",
  ].join("\r\n");
  const signals = ["tb.gen[0].clk", "tb.gen[0].data[-1:-3]", "tb.other[1]"];
  const parsed = readVcsWaveSignalList(source);
  assert.deepEqual(parsed.signals, signals);
  assert.deepEqual(parsed.skipped, [8, 10]);
  assert.deepEqual(readVcsWaveSignalList(writeVcsWaveSignalList(signals, parsed.layout)), { ...parsed, skipped: [] });
  assert.throws(() => readVcsWaveSignalList("[nWave]\nversion=1"), /saved by nWave/);
});

test("VCS batch signal lists retain nWave subgroups, folded groups, and formats on duplicate rows", () => {
  const parsed = readVcsWaveSignalList([
    "Magic 271485",
    'addGroup "Timers"',
    "addSignal -h 15 /tb/clk",
    'addSubGroup "Counters"',
    "addSignal -h 15 -UNSIGNED -BIN /tb/data[7:0]",
    "addSignal -h 15 -2COMP -UDEC -holdScope slice[3:0]",
    'endSubGroup "Counters"',
    'addGroup "Memory" -e FALSE',
    "addSignal -h 15 -UNSIGNED -HEX /tb/mem[0][7:0]",
    "addSignal -h 15 -UNSIGNED -OCT /tb/data[7:0]",
  ].join("\n"));
  assert.equal(parsed.signals.length, 4);
  assert.deepEqual(parsed.layout.groups.map(({ name, parent, collapsed }) => [name, parent, collapsed]), [
    ["Timers", undefined, false], ["Counters", "Timers", false], ["Memory", undefined, true],
  ]);
  assert.deepEqual(parsed.layout.rows.map(({ group, radix }) => [group, radix]), [
    ["Timers", undefined], ["Counters", "bin"], ["Counters", "signed"], ["Memory", "hex"], ["Memory", "oct"],
  ]);
  assert.deepEqual(readVcsWaveSignalList(writeVcsWaveSignalList(parsed.signals, parsed.layout)), parsed);
  const reimport = readVcsWaveSignalList([
    "Magic 271485",
    'addGroup "Memory"',
    "addSignal -h 15 -UNSIGNED -UDEC /tb/data[7:0]",
    'addGroup "Timers"',
  ].join("\n")).layout;
  const merged = mergeVcsWaveSignalLayout(parsed.layout, reimport);
  assert.deepEqual(merged.groups.filter(group => !group.parent).map(group => [group.name, group.collapsed]), [
    ["Memory", false], ["Timers", false],
  ]);
  assert.deepEqual(merged.rows.filter(row => row.path === "tb.data[7:0]"), [
    { path: "tb.data[7:0]", group: "Memory", radix: "unsigned" },
  ]);
});

test("VCS signal list export follows the edited viewer and folds native expanded bits into one capture", t => {
  const { VcsSequenceFieldWave } = require("../dist/vcs-sequence-field-wave");
  const { createLiveCapture, liveSignalListFromView } = require("../dist/live-wave-editor");
  const { rowKey } = require("../dist/shared/signals");
  const wave = new VcsSequenceFieldWave();
  wave.record("0", "1ns", "tb.clock", "0", "digital");
  wave.record("0", "1ns", "tb.data", "0010", "digital", [4, 1]);
  const capture = createLiveCapture(wave);
  t.after(() => fs.rm(path.dirname(capture.filename), { recursive: true, force: true }));
  const bus = { id: "1", scope: "tb", name: "data[4:1]", group: "Counters", displayRadix: "bin" };
  const copy = { ...bus, rowId: "copy", group: "Memory", displayRadix: "signed" };
  const view = {
    chosen: [
      bus,
      { ...bus, bitOffset: 3, parentBus: rowKey(bus) },
      { ...bus, bitOffset: 1, parentBus: rowKey(bus), displayRadix: "signed" },
      copy,
      { ...copy, bitOffset: 2, rowId: "split", displayRadix: "bin" },
    ],
    radix: "hex", groupOrder: ["Replay", "Counters", "Memory"],
    groupParents: [["Counters", "Replay"]], collapsedGroups: ["Memory"],
    expandedBuses: [rowKey(bus)],
  };
  const saved = liveSignalListFromView(capture, view, ["tb.clock", "tb.data"]);
  assert.deepEqual(saved.hidden, ["tb.clock"]);
  const replay = writeVcsWaveSignalList(saved.signals, saved.layout);
  assert.match(replay, /addSignal -expanded -h 15 -UNSIGNED -BIN \/tb\/data\[4:1\]/);
  assert.match(replay, /addSignal -h 15 \/tb\/data\[4\]/);
  assert.match(replay, /addSignal -h 15 -2COMP -UDEC \/tb\/data\[2\]/);
  assert.doesNotMatch(replay, /data\[1\]/);
  assert.doesNotMatch(replay, /clock/);
  const parsed = readVcsWaveSignalList(replay);
  assert.deepEqual(parsed.signals, ["tb.data[4:1]", "tb.data[3]"]);
  assert.deepEqual(parsed.layout.rows.map(row => [row.group, row.radix, row.expanded]), [
    ["Counters", "bin", true], ["Memory", "signed", undefined], ["Memory", "bin", undefined],
  ]);
  assert.deepEqual(parsed.layout.rows[0].bits, [{ offset: 3 }, { offset: 1, radix: "signed" }]);
});

test("VCS batch signal lists sample packed slices and restore them through a checkpoint", {
  skip: !process.env.WAVE_TEST_VCS_SIGNAL_LIST_PROGRAM,
  timeout: 45000,
}, async (t) => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-signal-list-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.sequenceFieldWave?.disposeWaveHistory();
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_SIGNAL_LIST_PROGRAM, waveformView: "panel" });
  const request = (command, args = {}) => session.request(command, args);
  const run = ns => request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const capture = signals => request("waveVcsCaptureWaveSignals", { signals });
  const listed = () => request("waveVcsWaveSignalList");
  await request("configurationDone");
  await run(4);
  const slice = "types_tb.vector_value[3:2]";
  const reverse = "types_tb.vector_value[2:3]";
  const whole = "types_tb.vector_value[4:1]";
  const memory = "types_tb.memory_value[0][3:0]";
  const bit = "types_tb.vector_value[2]";
  const memoryBit = "types_tb.memory_value[0][2]";
  const clock = "types_tb.clk";
  const patterns = [
    "types_tb.c?k", "types_tb.*_value", "types_tb.memory_value[*]", "types_tb.C*", "absent_tb.*",
    "types_tb.vector*[4:1]", "types_tb.vector*[3:2]", "types_tb.vector_value[3:2]",
    "types_tb.memory_value[*][2:1]", "types_tb.packed_mda[*][3:0]",
  ];
  const { matches } = await request("waveVcsResolveWaveWildcards", { patterns: [...patterns, patterns[0]] });
  assert.deepEqual(matches, [
    { pattern: patterns[0], paths: ["types_tb.clk"] },
    { pattern: patterns[1], paths: ["types_tb.vector_value"] },
    { pattern: patterns[2], paths: ["types_tb.memory_value[-1]", "types_tb.memory_value[0]"] },
    { pattern: patterns[3], paths: [] },
    { pattern: patterns[4], paths: [] },
    { pattern: patterns[5], paths: [whole] },
    { pattern: patterns[6], paths: [] },
    { pattern: patterns[7], paths: [slice] },
    { pattern: patterns[8], paths: ["types_tb.memory_value[-1][3:0]", memory] },
    { pattern: patterns[9], paths: ["types_tb.packed_mda[0][3:0]", "types_tb.packed_mda[1][3:0]"] },
  ]);
  const signals = [slice, reverse, whole, memory, bit, memoryBit, clock];
  await assert.rejects(capture([clock, "types_tb.vector_value[2:0]"]), /could not resolve the packed range/);
  assert.deepEqual(await listed(), { signals: [], omitted: 0 });
  const bare = "types_tb.vector_value";
  const added = await capture([...signals, slice, bare]);
  assert.deepEqual(added.signals, signals);
  assert.deepEqual(added.aliases, { [bare]: whole });
  assert.equal(added.tick, "4");
  assert.deepEqual(await listed(), { signals, omitted: 0 });
  const wave = session.sequenceFieldWave;
  const layout = readVcsWaveSignalList('Magic 271485\naddGroup "Samples"\naddSignal -h 15 -2COMP -UDEC /types_tb/vector_value[3:2]\n').layout;
  wave.setSignalLayout(layout);
  assert.deepEqual(wave.packedRange(slice), [3, 2]);
  assert.deepEqual(wave.packedRange(reverse), [2, 3]);
  assert.deepEqual(wave.packedRange(memory), [3, 0]);
  assert.deepEqual(wave.status().snapshot.values, {
    [slice]: "01", [reverse]: "10", [whole]: "0010", [memory]: "0100",
    [bit]: "1", [memoryBit]: "1", [clock]: "1",
  });
  const { checkpoint } = await request("waveCheckpoint");
  await run(8);
  assert.equal(wave.status().snapshot.values[slice], "10");
  assert.equal(wave.status().snapshot.values[reverse], "01");
  assert.equal(wave.status().snapshot.values[whole], "0100");
  assert.equal(wave.status().snapshot.values[memory], "1000");
  assert.equal(wave.status().snapshot.values[bit], "0");
  assert.equal(wave.status().snapshot.values[memoryBit], "0");
  await request("waveRestoreCheckpoint", { checkpoint });
  assert.equal(session.sequenceFieldWave.pass, 2);
  assert.deepEqual(session.sequenceFieldWave.signalLayout, layout);
  assert.equal(session.sequenceFieldWave.status().snapshot.values[slice], "01");
  assert.deepEqual((await capture([bare])).aliases, { [bare]: whole });
  await run(8);
  assert.deepEqual(session.sequenceFieldWave.status().snapshot.values, wave.status().snapshot.values);
  const out = path.join(root, "slices.vcd");
  await require("../dist/live-wave-editor").exportLiveCapture(wave, out, AbortSignal.timeout(5000));
  const vcd = await fs.readFile(out, "utf8");
  assert.match(vcd, /\$var wire 2 \d+ vector_value \[3:2\] \$end/);
  assert.match(vcd, /\$var wire 4 \d+ memory_value\[0\] \[3:0\] \$end/);
  assert.equal((vcd.match(/\$var wire 4 \d+ vector_value \[4:1\] \$end/g) || []).length, 1);
});

test("VCS launch applies a workspace-relative nWave list before the automatic run", {
  skip: !process.env.WAVE_TEST_VCS_SIGNAL_LIST_PROGRAM,
  timeout: 45000,
}, async (t) => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-startup-list-"));
  const cwd = path.join(root, "sim");
  await fs.mkdir(cwd);
  const file = "startup signals.rc";
  await fs.writeFile(path.join(root, file), [
    "Magic 271485",
    'addGroup "Startup"',
    "addSignal -h 15 -wildcard /types_tb/vector*[4:1]",
    "addSignal -h 15 -wildcard /types_tb/absent*",
  ].join("\n"));
  const output = [];
  const reveals = [];
  const session = new VcsDebugSession(root, (event, body) => {
    if (event === "output") output.push(body.output);
  }, () => {}, (wave, reveal) => reveals.push({ wave, reveal }));
  t.after(async () => {
    await session.close().catch(() => {});
    session.sequenceFieldWave?.disposeWaveHistory();
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({
    program: process.env.WAVE_TEST_VCS_SIGNAL_LIST_PROGRAM,
    cwd, stopOnEntry: false, vcsWaveSignalList: file,
    signals: ["types_tb.clk", "types_tb.vector_value"],
  });
  const { wave } = reveals[0];
  assert.equal(reveals[0].reveal, true);
  assert.equal(wave.status().snapshot.tick, "0");
  assert.deepEqual(Object.keys(wave.status().snapshot.values), ["types_tb.vector_value[4:1]", "types_tb.clk"]);
  assert.equal(wave.signalLayout.rows[0].group, "Startup");
  assert(output.some(line => line.includes("No VCS signals match types_tb.absent*")));
  await session.request("configurationDone", {});
  assert.equal(reveals.length, 1);
  const transitions = wave.readAfter(0, 64).filter(row => row.values["types_tb.vector_value[4:1]"] !== undefined);
  assert.equal(transitions[0].tick, "0");
  assert(transitions.some(row => row.tick === "1" && row.values["types_tb.vector_value[4:1]"] === "0001"));
});

test("VCS restart begins a new waveform pass with the runtime signal selection", {
  skip: !process.env.WAVE_TEST_VCS_SIGNAL_LIST_PROGRAM,
  timeout: 45000,
}, async (t) => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-restart-"));
  const program = process.env.WAVE_TEST_VCS_SIGNAL_LIST_PROGRAM;
  const first = new VcsDebugSession(root, () => {}, () => {});
  const second = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    for (const session of [first, second]) {
      await session.close().catch(() => {});
      session.sequenceFieldWave?.disposeWaveHistory();
      session.dispose();
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  await first.launch({ program, waveformView: "panel", signals: ["types_tb.clk"] });
  await first.request("configurationDone", {});
  await first.request("waveRunToTime", { timeFs: "4000000" });
  await first.request("waveVcsLoadWaveSignalList", {
    source: 'Magic 271485\naddGroup "Runtime"\naddSignal -h 15 /types_tb/vector_value[4:1]\n',
  });
  const temporaryPath = "types_tb.packet.valid";
  await first.request("waveVcsCaptureWaveSignals", { signals: [temporaryPath] });
  const state = first.waveRestartState();
  assert.deepEqual(state.paths, ["types_tb.clk", "types_tb.vector_value[4:1]", temporaryPath]);
  assert.equal(state.pass, 1);
  await first.close();
  await second.launch({ program, waveformView: "panel", signals: ["types_tb.clk"] }, state);
  await second.request("configurationDone", {});
  const wave = second.sequenceFieldWave;
  assert.equal(wave.pass, 2);
  assert.equal(wave.status().snapshot.tick, "0");
  assert.deepEqual(wave.signalLayout, state.layout);
  assert.deepEqual(Object.keys(wave.status().snapshot.values), state.paths);
  await second.request("waveRunToTime", { timeFs: "4000000" });
  assert.equal(wave.status().snapshot.values["types_tb.vector_value[4:1]"], "0010");
  assert.equal(first.sequenceFieldWave.status().snapshot.tick, "4");
});

test("VCS Restart replays HDL force and release at their original simulation times", {
  skip: !process.env.WAVE_TEST_VCS_SIGNAL_LIST_PROGRAM,
  timeout: 45000,
}, async (t) => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-force-"));
  const program = process.env.WAVE_TEST_VCS_SIGNAL_LIST_PROGRAM;
  const sessions = [];
  t.after(async () => {
    for (const session of sessions) {
      await session.close().catch(() => {});
      session.sequenceFieldWave?.disposeWaveHistory();
      session.dispose();
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  const signal = "types_tb.vector_value";
  const slice = signal + "[3:2]";
  const start = async (settings, restart) => {
    const session = new VcsDebugSession(root, () => {}, () => {});
    sessions.push(session);
    await session.launch({ program, ...settings }, restart);
    await session.request("configurationDone", {});
    return session;
  };
  const run = (session, ns) => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const force = (session, mode, args) => session.request("waveVcsForceHdlValue", { path: signal, mode, ...args });
  const value = session => session.request("evaluate", { expression: signal });
  const first = await start({ waveformView: "panel", signals: [signal] });
  await assert.rejects(first.request("waveVcsFindHdlForces", {}), /Enable vcsForceList/);
  await first.request("waveVcsCaptureWaveSignals", { signals: [slice] });
  await run(first, 4);
  await assert.rejects(force(first, "freeze", { value: "2", timeFs: "1" }), /between two VCS ticks|already passed/);
  await assert.rejects(force(first, "freeze", { value: "2 ; quit" }), /literal/);
  await assert.rejects(force(first, "freeze", { path: "types_tb.missing", value: "2" }), /UCLI|VCS/);
  assert.equal(first.waveRestartState().forces, undefined);
  await force(first, "freeze", { value: "4'b1010" });
  const oldWave = first.sequenceFieldWave;
  assert.equal(oldWave.status().snapshot.values[signal], "1010");
  assert.equal(oldWave.status().snapshot.values[slice], "01");
  await run(first, 6);
  await force(first, "release");
  await force(first, "deposit", { value: "4'b0101", timeFs: "8000000" });
  await run(first, 10);
  const history = [4, 7, 8, 9].map(tick => [String(tick), oldWave.readAfter(0, 64)
    .filter(row => Number(row.tick) <= tick && row.values[signal] !== undefined).at(-1).values[signal]]);
  assert.deepEqual(history, [["4", "1010"], ["7", "1011"], ["8", "0101"], ["9", "0110"]]);
  await first.close();

  const second = await start({ waveformView: "panel", signals: [signal] }, first.waveRestartState());
  const wave = second.sequenceFieldWave;
  assert.equal(wave.status().snapshot.values[signal], "0000");
  await run(second, 5);
  assert.equal(wave.status().snapshot.values[signal], "1010");
  const { checkpoint } = await second.request("waveCheckpoint", {});
  await run(second, 10);
  assert.equal(wave.status().snapshot.values[signal], "0110");
  await second.request("waveRestoreCheckpoint", { checkpoint });
  assert.equal(second.sequenceFieldWave.status().snapshot.values[signal], "1010");
  await run(second, 10);
  assert.equal(second.sequenceFieldWave.status().snapshot.values[signal], "0110");
  await second.close();

  const fresh = await start({ vcsReplayHdlForces: false }, second.waveRestartState());
  await run(fresh, 6);
  assert.equal((await value(fresh)).result, "'b0011");
  await force(fresh, "freeze", { value: "0" });
  assert.equal(fresh.waveRestartState().forces, undefined);
  await fresh.close();

  const noWave = await start({});
  await force(noWave, "freeze", { value: "4'b1110", cancelFs: "2000000" });
  const state = noWave.waveRestartState();
  assert.deepEqual(state.paths, []);
  await noWave.close();
  const restartedNoWave = await start({}, state);
  assert.equal((await value(restartedNoWave)).result, "'b1110");
  await run(restartedNoWave, 4);
  assert.equal((await value(restartedNoWave)).result, "'b1111");
});

test("VCS replays timed force waveforms and queries native active forces", {
  skip: !process.env.WAVE_TEST_VCS_SIGNAL_LIST_PROGRAM,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-force-waveform-"));
  const settings = { program: process.env.WAVE_TEST_VCS_SIGNAL_LIST_PROGRAM, vcsForceList: true,
    waveformView: "panel", signals: ["types_tb.vector_value", "types_tb.clk"] };
  const first = new VcsDebugSession(root, () => {}, () => {});
  const next = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    for (const session of [first, next]) {
      await session.close().catch(() => {});
      session.sequenceFieldWave?.disposeWaveHistory();
      session.dispose();
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  const fsAt = ns => String(ns * 1000000);
  const run = (session, ns) => session.request("waveRunToTime", { timeFs: fsAt(ns) });
  const active = (session, args = {}) => session.request("waveVcsFindHdlForces", args);
  const vector = "types_tb.vector_value";
  const clk = "types_tb.clk";
  const waveform = { path: vector, mode: "freeze", value: "4'b1010", timeFs: "+1000000",
    points: [{ value: "4'b0011", timeFs: fsAt(4) }], repeatFs: fsAt(6), cancelFs: "+12000000" };
  await first.launch(settings);
  await first.request("configurationDone", {});
  assert.deepEqual(await active(first), { output: "", forces: [], other: [], timeFs: "0" });
  await run(first, 1);
  await assert.rejects(first.request("waveVcsForceHdlValue", { ...waveform, repeatFs: fsAt(2) }), /repeat period/);
  await assert.rejects(first.request("waveVcsForceHdlValue", { ...waveform, points: [{ value: "0", timeFs: fsAt(2) }] }), /increase/);
  await first.request("waveVcsForceHdlValue", waveform);
  await first.request("waveVcsForceHdlValue", { path: clk, mode: "freeze", timeFs: "+0", cancelFs: "+11000000",
    clock: { periodFs: fsAt(4), highFs: fsAt(2), startValue: "0" } });
  assert.equal((await active(first)).forces[0].path, clk);
  const scoped = { scope: "types_tb", level: 1 };
  await run(first, 6);
  const { output: snapshot, forces } = await active(first, scoped);
  assert.deepEqual(forces.map(({ path, value, origin }) => ({ path, value, origin })), [
    { path: vector, value: "'b0011", origin: "External" }, { path: clk, value: "'b0", origin: "External" },
  ]);
  assert.match(snapshot, /\{types_tb\.vector_value\} freeze 'b0011 External/);
  assert.match(snapshot, /\{types_tb\.clk\} freeze 'b0 External/);
  const { checkpoint } = await first.request("waveCheckpoint", {});
  await run(first, 14);
  assert.equal((await active(first)).output, "");
  await first.request("waveRestoreCheckpoint", { checkpoint });
  assert.equal((await active(first, scoped)).output, snapshot);
  const state = first.waveRestartState();
  assert.deepEqual(state.forces.map(({ at, cancel }) => [at, cancel]), [[fsAt(2), fsAt(13)], [fsAt(1), fsAt(12)]]);
  await first.close();

  await next.launch(settings, state);
  await next.request("configurationDone", {});
  assert.equal((await active(next)).output, "");
  await run(next, 6);
  assert.equal((await active(next, scoped)).output, snapshot);
  const wave = next.sequenceFieldWave;
  assert.equal(wave.status().snapshot.values[vector], "0011");
  assert.equal(wave.status().snapshot.values[clk], "0");
  await run(next, 8);
  assert.equal(wave.status().snapshot.values[clk], "1");
  await run(next, 9);
  assert.equal(wave.status().snapshot.values[vector], "1010");
  await run(next, 14);
  assert.equal((await active(next, scoped)).output, "");
});

test("Verilator reuses recorded Unix socket replies through replay and resumes new exchanges once", {
  skip: !process.env.WAVE_TEST_VERILATOR_EXTERNAL_EXCHANGE || process.platform === "win32",
}, async (t) => {
  const { startExchangeService } = require("./fixtures/trace/live-exchange-service.cjs");
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const program = path.resolve(process.env.WAVE_TEST_VERILATOR_EXTERNAL_EXCHANGE);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-exchange-"));
  const service = await startExchangeService(path.join(root, "live.sock"));
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.dispose();
    session?.disposeWaveHistory();
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, arguments_) => debug.request({ command, arguments: arguments_ }, AbortSignal.timeout(6000));
  async function waitFor(predicate) {
    for (let i = 0; i < 400; i++) {
      const status = session.status();
      if (predicate(status)) return status;
      if (status.state === "error") assert.fail(status.failure);
      await delay(10);
    }
    assert.fail("Expected a pause or connection error.");
  }
  const at = tick => waitFor(status => status.state === "paused" && status.snapshot.tick === String(tick));
  const breakAt = async tick => request("setFunctionBreakpoints", { breakpoints: [{ name: "$tick == " + tick }] });
  await request("launch", {
    program, cwd: root, backend: "harness", externalServiceSocket: "live.sock",
    reverseReplay: true, replayCheckpointInterval: 4,
  });
  await request("configurationDone");
  await breakAt(19);
  await request("continue");
  const initial = (await at(19)).snapshot;
  assert.equal(initial.nextExternalOrdinal, 11);
  assert.deepEqual(service.requests.filter(entry => entry.tick === "9").map(entry => entry.ordinal), [4, 5]);
  assert.equal(service.requests.length, 11);
  assert.equal(service.connections, 1);
  await assert.rejects(request("waveSaveCheckpoint", {path: "portable"}), /current reverse debug session/);
  const original = session;
  for (const fault of ["alter-exchange", "omit-exchange"]) {
    const file = path.join(root, fault);
    await fs.writeFile(file, "");
    await assert.rejects(request("waveReverseToTime", {timeFs: "9000000"}), /external exchange/);
    await fs.unlink(file);
    assert.equal(session, original);
    assert.equal(service.requests.length, 11);
  }
  const reply = await request("waveReverseToTime", {timeFs: "9000000"});
  assert.equal(reply.body.checkpointTick, "8");
  const restored = (await at(9)).snapshot;
  assert.equal(restored.nextExternalOrdinal, 6);
  assert.equal(service.requests.length, 11);
  await request("continue");
  assert.deepEqual((await at(19)).snapshot.values, initial.values);
  assert.equal(service.requests.length, 11);
  assert.equal(service.connections, 1);
  await service.disconnect();
  await breakAt(21);
  await request("continue");
  assert.equal((await at(21)).snapshot.nextExternalOrdinal, 12);
  assert.equal(service.requests.length, 12);
  assert.equal(service.requests.at(-1).connection, 2);
  service.dropReply = true;
  await breakAt(23);
  await request("continue");
  assert.match((await waitFor(status => status.state === "error")).failure, /unknown outcome/);
  assert.deepEqual(service.requests.map(entry => entry.ordinal), Array.from({length: 13}, (_, index) => index));
});

test("Verilator restores an older durable exchange checkpoint without resending external requests", {
  skip: !process.env.WAVE_TEST_VERILATOR_EXTERNAL_EXCHANGE || process.platform === "win32",
}, async (t) => {
  const { startExchangeService } = require("./fixtures/trace/live-exchange-service.cjs");
  const program = path.resolve(process.env.WAVE_TEST_VERILATOR_EXTERNAL_EXCHANGE);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-journal-"));
  const service = await startExchangeService(path.join(root, "live.sock"));
  const sessions = [];
  t.after(async () => {
    for (const session of sessions) {
      session.dispose();
      session.disposeWaveHistory();
    }
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const launch = { externalServiceSocket: "live.sock", externalExchangeJournal: "journal" };
  async function start(options) {
    const session = await LiveTraceSession.start(program, root, () => {}, undefined, options);
    sessions.push(session);
    return session;
  }
  async function advance(session, target) {
    while (Number(session.status().snapshot.tick) < target) {
      const status = await session.stepSlot();
      assert.equal(status.state, "paused", status.failure);
    }
    return session.status().snapshot;
  }
  const original = await start(launch);
  await advance(original, 8);
  await original.saveCheckpoint("c8");
  const first = await advance(original, 19);
  assert.equal(service.requests.length, 11);
  original.dispose();
  const restoredOptions = { ...launch, checkpointPath: "c8" };
  await assert.rejects(start({ ...restoredOptions, externalServiceSocket: "wrong.sock" }), /matching external exchange journal/);
  const file = path.join(root, "journal", "0.json.reply");
  const content = await fs.readFile(file, "utf8");
  const altered = JSON.parse(content);
  altered.response = "0000";
  await fs.writeFile(file, JSON.stringify(altered));
  await assert.rejects(start(restoredOptions), /differs from its digest/);
  await fs.writeFile(file, content);
  const restored = await start(restoredOptions);
  const competitor = await start(restoredOptions);
  for (const session of [restored, competitor]) {
    assert.deepEqual((await advance(session, 19)).values, first.values);
    await advance(session, 20);
  }
  assert.equal(service.requests.length, 11);
  const outcomes = await Promise.all([restored.stepSlot(), competitor.stepSlot()]);
  assert.deepEqual(outcomes.map(status => status.state).sort(), ["error", "paused"]);
  assert.match(outcomes.find(status => status.state === "error").failure, /already reserved/);
  assert.equal(service.requests.length, 12);
  assert.equal(new Set(service.requests.map(entry => entry.journalId)).size, 1);
  const winner = outcomes[0].state === "paused" ? restored : competitor;
  service.dropReply = true;
  await advance(winner, 22);
  assert.match((await winner.stepSlot()).failure, /unknown outcome/);
  assert.equal((await fs.stat(path.join(root, "journal", "12.json"))).size, 0);
  const reopened = await start(restoredOptions);
  await advance(reopened, 22);
  assert.match((await reopened.stepSlot()).failure, /unknown outcome/);
  assert.deepEqual(service.requests.map(entry => entry.ordinal), Array.from({length: 13}, (_, index) => index));
});

test("Verilator recovers an unresolved exchange using a matching service reply", {
  skip: !process.env.WAVE_TEST_VERILATOR_EXTERNAL_EXCHANGE || process.platform === "win32",
}, async (t) => {
  const { startExchangeService } = require("./fixtures/trace/live-exchange-service.cjs");
  const program = path.resolve(process.env.WAVE_TEST_VERILATOR_EXTERNAL_EXCHANGE);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-lookup-"));
  const service = await startExchangeService(path.join(root, "live.sock"));
  const sessions = [];
  t.after(async () => {
    for (const session of sessions) {
      session.dispose();
      session.disposeWaveHistory();
    }
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const launch = { externalServiceSocket: "live.sock", externalExchangeJournal: "journal", externalExchangeLookup: true };
  async function start(options) {
    const session = await LiveTraceSession.start(program, root, () => {}, undefined, options);
    sessions.push(session);
    return session;
  }
  const original = await start(launch);
  for (let tick = 1; tick <= 8; tick++) assert.equal((await original.stepSlot()).state, "paused");
  await original.saveCheckpoint("c8");
  service.dropReply = true;
  assert.match((await original.stepSlot()).failure, /unknown outcome/);
  service.dropReply = false;
  const restore = { ...launch, checkpointPath: "c8" };
  for (const map of [() => undefined, row => ({ ...row, tick: "10" }),
    row => ({ ...row, journalId: "wrong" }), row => ({ ...row, request: "0000" })]) {
    service.lookupReply = map;
    const session = await start(restore);
    assert.match((await session.stepSlot()).failure, /unknown outcome/);
    assert.equal(service.requests.length, 5);
    await assert.rejects(fs.stat(path.join(root, "journal", "4.json.reply")), {code: "ENOENT"});
  }
  service.lookupReply = row => row;
  const restored = await start(restore);
  const result = await restored.stepSlot();
  assert.equal(result.state, "paused", result.failure);
  assert.equal(result.snapshot.tick, "9");
  assert.equal(result.snapshot.values["TOP.result"], "00111101000001001100001000000101");
  assert.deepEqual(service.requests.map(row => row.ordinal), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(service.lookups.map(row => Object.keys(row).sort()),
    Array.from({length: 5}, () => ["journalId", "lookup", "ordinal"]));
  restored.dispose();
  const reopened = await start({...restore, externalExchangeLookup: false});
  assert.deepEqual((await reopened.stepSlot()).snapshot.values, result.snapshot.values);
  assert.equal(service.lookups.length, 5);
  assert.equal(service.requests.length, 6);
});

test("Verilator reopens a reverse archive with a durable external exchange journal", {
  skip: !process.env.WAVE_TEST_VERILATOR_EXTERNAL_EXCHANGE || process.platform === "win32",
  timeout: 20000,
}, async t => {
  const { startExchangeService } = require("./fixtures/trace/live-exchange-service.cjs");
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const program = path.resolve(process.env.WAVE_TEST_VERILATOR_EXTERNAL_EXCHANGE);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-archive-exchanges-"));
  const service = await startExchangeService(path.join(root, "live.sock"));
  let session;
  let debug;
  const close = () => {
    debug?.dispose();
    session?.disposeWaveHistory();
  };
  t.after(async () => {
    close();
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  async function open(checkpointPath, online = true, cwd = root) {
    close();
    debug = new AutomationDebugger({
      root, active: () => session,
      start: async (...args) => session = await LiveTraceSession.start(...args),
      replace(previous, next) { assert.equal(previous, session); session = next; },
      stop: value => value.dispose(),
    });
    await request("launch", {
      program, cwd, ...(online && { externalServiceSocket: "live.sock", externalExchangeJournal: "journal" }),
      checkpointPath, relocateCheckpoint: cwd !== root, reverseReplay: true,
      persistReplayHistory: true, replayCheckpointInterval: 4,
    });
    await request("setFunctionBreakpoints", { breakpoints: ["9", "19", "21"].map(tick => ({ name: "$tick == " + tick })) });
    await request("configurationDone");
  }
  async function stop(command, tick) {
    const reply = await request(command);
    for (let attempt = 0; attempt < 400; attempt++) {
      const status = session.status();
      if (status.state === "paused" && status.snapshot.tick === tick) return { snapshot: status.snapshot, body: reply.body };
      if (status.state === "error") assert.fail(status.failure);
      await delay(10);
    }
    assert.fail("Expected the simulation to pause at tick " + tick);
  }
  await open();
  const { snapshot: first } = await stop("continue", "9");
  const { snapshot: saved } = await stop("continue", "19");
  assert.equal(service.requests.length, 11);
  await request("waveSaveCheckpoint", { path: "archive.wwcheckpoint" });
  await open("archive.wwcheckpoint");
  assert.equal(session.waveUpdate().firstTick, "0");
  assert.deepEqual(session.status().snapshot.values, saved.values);
  const manifest = path.join(root, "archive.wwcheckpoint", "replay-checkpoints", "8", "checkpoint.json");
  const contents = await fs.readFile(manifest);
  const original = session;
  await fs.appendFile(manifest, "\n");
  await assert.rejects(request("reverseContinue"), /archived replay checkpoint manifest differs from its history at tick 8/);
  assert.equal(session, original);
  assert.equal(session.status().snapshot.tick, "19");
  await fs.writeFile(manifest, contents);
  const { snapshot: replayed, body } = await stop("reverseContinue", "9");
  assert.equal(body.checkpointTick, "8");
  assert.deepEqual(replayed.values, first.values);
  assert.equal(replayed.nextExternalOrdinal, 6);
  await request("waveSaveCheckpoint", { path: "branch.wwcheckpoint" });
  const candidates = dir => fs.readdir(path.join(root, dir, "replay-checkpoints"));
  assert.deepEqual((await candidates("archive.wwcheckpoint")).sort(), ["12", "16", "4", "8"]);
  assert.deepEqual((await candidates("branch.wwcheckpoint")).sort(), ["4", "8"]);
  await open("branch.wwcheckpoint");
  assert.equal((await request("waveReverseToTime", { timeFs: "5000000" })).body.checkpointTick, "4");
  assert.deepEqual((await stop("continue", "9")).snapshot.values, first.values);
  assert.deepEqual((await stop("continue", "19")).snapshot.values, saved.values);
  assert.equal(service.requests.length, 11);
  assert.equal(service.connections, 1);
  const { snapshot: extended } = await stop("continue", "21");
  assert.equal(extended.nextExternalOrdinal, 12);
  assert.deepEqual(service.requests.map(entry => entry.ordinal), Array.from({ length: 12 }, (_, index) => index));

  const review = path.join(root, "review");
  await fs.mkdir(review);
  const moved = path.join(review, "archive.wwcheckpoint");
  await fs.rename(path.join(root, "archive.wwcheckpoint"), moved);
  close();
  await fs.rename(path.join(root, "journal"), path.join(root, "original-journal"));
  const archived = path.join(moved, "external-exchanges.jsonl.gz");
  assert.equal((await fs.stat(archived)).mode & 0o777, 0o600);
  const bytes = await fs.readFile(archived);
  const { gunzipSync, gzipSync } = require("node:zlib");
  const records = gunzipSync(bytes).toString().trimEnd().split("\n");
  const lastExchange = JSON.parse(records.at(-1));
  assert.equal(lastExchange.ordinal, 10);
  lastExchange.response = lastExchange.response === "00" ? "ff" : "00";
  records[records.length - 1] = JSON.stringify(lastExchange);
  await fs.writeFile(archived, gzipSync(records.join("\n") + "\n"));
  await assert.rejects(open(moved, false), /record differs from its digest at ordinal 10/);
  await fs.writeFile(archived, bytes.subarray(0, bytes.length - 4));
  await assert.rejects(open(moved, false), /unexpected end of file/);
  await fs.writeFile(archived, bytes);
  await open("branch.wwcheckpoint", false);
  assert.deepEqual(session.status().snapshot.values, first.values);
  assert.deepEqual((await stop("continue", "19")).snapshot.values, saved.values);
  await open(moved, false);
  assert.deepEqual(session.status().snapshot.values, saved.values);
  assert.deepEqual((await stop("reverseContinue", "9")).snapshot.values, first.values);
  assert.deepEqual((await stop("continue", "19")).snapshot.values, saved.values);
  const offlineCopy = path.join(review, "offline-copy.wwcheckpoint");
  await request("waveSaveCheckpoint", { path: offlineCopy });
  await open(offlineCopy, false, review);
  await request("continue");
  for (let attempt = 0; attempt < 400 && session.status().state !== "error"; attempt++) await delay(10);
  assert.match(session.status().failure, /archived external exchange history ends before tick 21/);
  assert.equal(service.requests.length, 12);
  assert.equal(service.connections, 2);
});

test("Verilator preserves asynchronous socket push batches and their collection ticks on replay", {
  skip: !process.env.WAVE_TEST_VERILATOR_EXTERNAL_PUSH || process.platform === "win32",
}, async (t) => {
  const { startExchangeService } = require("./fixtures/trace/live-exchange-service.cjs");
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const program = path.resolve(process.env.WAVE_TEST_VERILATOR_EXTERNAL_PUSH);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-push-"));
  const service = await startExchangeService(path.join(root, "live.sock"));
  service.beforeCollect = entry => entry.tick === "9" ? ["ff", "", "000d"] : [];
  service.afterCollect = entry => entry.tick === "9" ? ["7f"] : [];
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.dispose();
    session?.disposeWaveHistory();
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, arguments_) => debug.request({ command, arguments: arguments_ }, AbortSignal.timeout(6000));
  const at = async tick => {
    for (let i = 0; i < 400; i++) {
      const status = session.status();
      if (status.state === "paused" && status.snapshot.tick === String(tick)) return status.snapshot;
      if (status.state === "error") assert.fail(status.failure);
      await delay(10);
    }
    assert.fail("Expected a pause at " + tick);
  };
  const breakAt = async tick => request("setFunctionBreakpoints", { breakpoints: [{ name: "$tick == " + tick }] });
  const collectResult = snapshot => Number.parseInt(snapshot.values["TOP.result"], 2);
  await request("launch", {program, cwd: root, backend: "harness", externalServiceSocket: "live.sock",
    externalExchangeJournal: "journal", reverseReplay: true, replayCheckpointInterval: 4 });
  await request("configurationDone");
  await breakAt(19);
  await request("continue");
  await at(19);
  const op = AbortSignal.timeout(6000);
  const first = await session.readWavePage(8n, 19n, 20, op);
  assert.equal(service.collections.length, 10);
  assert.equal(collectResult(first.samples.find(sample => sample.tick === "9")), 380719858);
  assert.equal(collectResult(first.samples.find(sample => sample.tick === "11")), 193);
  assert.equal(collectResult(first.samples.find(sample => sample.tick === "13")), 0);
  assert.equal(JSON.parse(await fs.readFile(path.join(root, "journal", "4.json.reply"))).response,
    "00000001ff0000000000000002000d");
  service.push("a500");
  const original = session;
  const fault = path.join(root, "omit-exchange");
  await fs.writeFile(fault, "");
  await assert.rejects(request("waveReverseToTime", { timeFs: "9000000" }), /external exchange/);
  await fs.unlink(fault);
  assert.equal(session, original);
  assert.equal((await request("waveReverseToTime", { timeFs: "9000000" })).body.checkpointTick, "8");
  assert.equal(collectResult(await at(9)), 380719858);
  await request("continue");
  await at(19);
  assert.deepEqual(await session.readWavePage(8n, 19n, 20, op), first);
  assert.equal(service.collections.length, 10);
  await breakAt(21);
  await request("continue");
  assert.equal(collectResult(await at(21)), 8712);
  assert.equal(service.collections.length, 11);
  assert.equal(service.connections, 1);
});

test("Verilator reconnects numbered pushes without advancing the original collection boundary", {
  skip: !process.env.WAVE_TEST_VERILATOR_EXTERNAL_PUSH || process.platform === "win32",
}, async (t) => {
  const { startExchangeService } = require("./fixtures/trace/live-exchange-service.cjs");
  const program = path.resolve(process.env.WAVE_TEST_VERILATOR_EXTERNAL_PUSH);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-push-resume-"));
  const service = await startExchangeService(path.join(root, "live.sock"));
  const sessions = [];
  let serviceOpen = true;
  t.after(async () => {
    for (const session of sessions) {
      session.dispose();
      session.disposeWaveHistory();
    }
    if (serviceOpen) await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const write = (socket, ...frames) => socket.write(frames.map(frame => JSON.stringify(frame)).join("\n") + "\n");
  let idleSocket;
  let interrupted = false;
  service.handleCollect = (entry, socket) => {
    const ack = pushThrough => ({ ordinal: entry.ordinal, response: "", pushThrough });
    if (entry.tick === "7") idleSocket = socket;
    if (entry.tick === "9") {
      assert.equal(entry.pushAfter, 0);
      write(socket, { sequence: 1, push: "ff" }, { sequence: 2, push: "" }, { sequence: 3, push: "000d" }, ack(3));
    } else if (entry.tick === "11" && !interrupted) {
      interrupted = true;
      assert.equal(entry.pushAfter, 3);
      socket.end('{"sequence":4,"push":"7');
    } else if (entry.tick === "11") {
      assert.equal(entry.pushAfter, 3);
      write(socket, { sequence: 4, push: "7f" }, ack(4));
    } else {
      write(socket, ack(entry.pushAfter));
    }
  };
  const launch = { externalServiceSocket: "live.sock", externalExchangeJournal: "journal", externalPushResume: true };
  async function start(options) {
    const session = await LiveTraceSession.start(program, root, () => {}, undefined, options);
    sessions.push(session);
    return session;
  }
  const session = await start(launch);
  for (let tick = 1; tick <= 8; tick++) assert.equal((await session.stepSlot()).state, "paused");
  await session.saveCheckpoint("c8");
  const { once } = require("node:events");
  const closed = once(idleSocket, "close");
  idleSocket.end('{"sequence":1,"push":"ff"}\n');
  await closed;
  for (let tick = 9; tick <= 19; tick++) {
    const status = await session.stepSlot();
    assert.equal(status.state, "paused", status.failure);
    if (tick === 9) assert.equal(parseInt(status.snapshot.values["TOP.result"], 2), 380719858);
    if (tick === 11) assert.equal(parseInt(status.snapshot.values["TOP.result"], 2), 193);
  }
  const tick11 = service.collections.filter(entry => entry.tick === "11");
  assert.equal(tick11.length, 2);
  assert.deepEqual(tick11[0], tick11[1]);
  assert.equal(service.connections, 3);
  assert.equal(JSON.parse(await fs.readFile(path.join(root, "journal", "5.json.reply"))).pushThrough, 4);
  const op = AbortSignal.timeout(6000);
  const first = await session.readWavePage(8n, 19n, 20, op);
  await session.saveCheckpoint("c19");
  session.dispose();
  await service.close();
  serviceOpen = false;
  await assert.rejects(start({...launch, checkpointPath: "c8", externalPushResume: false}), /matching external exchange journal/);
  const restored = await start({...launch, checkpointPath: "c8"});
  for (let tick = 9; tick <= 19; tick++) assert.equal((await restored.stepSlot()).state, "paused");
  assert.deepEqual(await restored.readWavePage(8n, 19n, 20, op), first);
  const archived = await start({ checkpointPath: "c19" });
  assert.deepEqual(archived.status().snapshot.values, restored.status().snapshot.values);
});

test("Verilator DAP stops before two statements in the same active evaluation slot", {
  skip: !process.env.WAVE_TEST_VERILATOR_STATEMENT_PAUSE,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-statement-pause-"));
  const filename = path.resolve(__dirname, "fixtures/trace/verilator_statement_pause_tb.sv");
  const source = await fs.readFile(filename, "utf8");
  const sha256 = require("node:crypto").createHash("sha256").update(source).digest("hex");
  const lines = source.split("\n");
  const firstLine = lines.findIndex(line => line.includes("first_q = !first_q")) + 1;
  const secondLine = lines.findIndex(line => line.includes("second_q = first_q")) + 1;
  await fs.writeFile(path.join(root, "execution.jsonl"), JSON.stringify({
    format: "wave-workbench-execution", schemaVersion: 1, buildId: sha256,
    waveformSha256: "0".repeat(64), scale: "1ns",
    statements: {
      "verilator-1": { file: filename, line: firstLine, column: 5, sha256 },
      "verilator-2": { file: filename, line: secondLine, column: 5, sha256 },
    },
  }) + "\n");
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace: (previous, next) => { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, arguments_) => debug.request({ command, arguments: arguments_ }, AbortSignal.timeout(6000));
  const at = async (tick, site) => {
    for (let i = 0; i < 400; i++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused" && status.snapshot.tick === String(tick) &&
          status.statementPaused === Boolean(site) && (!site || status.breakEvent.statementId === site))
        return status.snapshot.values;
      await delay(10);
    }
    assert.fail("Expected a pause at " + tick + " at " + site);
  };
  const pair = values => [values["TOP.first_q"], values["TOP.second_q"]];
  await request("launch", {program: process.env.WAVE_TEST_VERILATOR_STATEMENT_PAUSE,
    cwd: root, backend: "harness", executionLog: "execution.jsonl", reverseReplay: true,
    replayCheckpointInterval: 1});
  await request("configurationDone");
  const sourceLocation = { path: filename };
  const breakpoint = await request("setBreakpoints", {source: sourceLocation, breakpoints: [{line: firstLine}]});
  assert.equal(breakpoint.body.breakpoints[0].verified, true);
  await request("continue");
  assert.deepEqual(pair(await at(1, "verilator-1")), ["0", "0"]);
  assert.equal(session.waveUpdate().lastTick, "0");
  assert.equal((await request("stackTrace", {})).body.stackFrames[0].line, firstLine);
  assert.equal((await request("waveSaveCheckpoint", { path: "partial" })).body.tick, "1");
  await request("stepIn");
  assert.deepEqual(pair(await at(1, "verilator-2")), ["1", "0"]);
  assert.equal((await request("stackTrace", {})).body.stackFrames[0].line, secondLine);
  await request("next");
  assert.deepEqual(pair(await at(1)), ["1", "1"]);
  assert.equal(session.waveUpdate().lastTick, "1");
  await request("setBreakpoints", {source: sourceLocation, breakpoints: [{line: secondLine, condition: "TOP.first_q == 0"}]});
  await request("continue");
  assert.deepEqual(pair(await at(3, "verilator-2")), ["0", "1"]);
  await request("next");
  assert.deepEqual(pair(await at(3)), ["0", "1"]);
  const original = session;
  const fault = path.join(root, "alter-statement-sample");
  await fs.writeFile(fault, "");
  await assert.rejects(request("waveReverseToSource", {path: filename, line: secondLine}),
    /diverged before the recorded statement entry/);
  assert.equal(session, original);
  assert.deepEqual(pair(await at(3)), ["0", "1"]);
  await fs.unlink(fault);
  const second = await request("waveReverseToSource", {path: filename, line: secondLine});
  assert.equal(second.body.pauseTiming, "statement-entry");
  assert.equal(second.body.checkpointTick, "2");
  assert.deepEqual(pair(await at(3, "verilator-2")), ["0", "1"]);
  assert.equal(session.waveUpdate().lastTick, "2");
  const first = await request("waveReverseToSource", {path: filename, line: firstLine});
  assert.equal(first.body.pauseTiming, "statement-entry");
  assert.equal(first.body.eventOrdinal, second.body.eventOrdinal - 1);
  assert.deepEqual(pair(await at(3, "verilator-1")), ["1", "1"]);
  await request("stepIn");
  assert.deepEqual(pair(await at(3, "verilator-2")), ["0", "1"]);
  await request("next");
  assert.deepEqual(pair(await at(3)), ["0", "1"]);
  const step = await request("stepBack");
  assert.equal(step.body.eventOrdinal, second.body.eventOrdinal);
  assert.equal(step.body.pauseTiming, "statement-entry");
  assert.deepEqual(pair(await at(3, "verilator-2")), ["0", "1"]);
  await request("stepBack");
  assert.deepEqual(pair(await at(3, "verilator-1")), ["1", "1"]);
  const prior = await request("stepBack");
  assert.equal(prior.body.source.line, secondLine);
  assert.deepEqual(pair(await at(1, "verilator-2")), ["1", "0"]);
  await request("stepBack");
  assert.deepEqual(pair(await at(1, "verilator-1")), ["0", "0"]);
  await request("stepBack");
  assert.deepEqual(pair(await at(0)), ["0", "0"]);
  await request("setBreakpoints", { source: sourceLocation, breakpoints: [{ line: firstLine }] });
  await request("continue");
  assert.deepEqual(pair(await at(1, "verilator-1")), ["0", "0"]);
  if (!session.status().snapshot.statementDeposits) return;
  const currentFrame = async () => (await request("stackTrace", {})).body.stackFrames[0].id;
  const scope = async name => (await request("scopes", { frameId: await currentFrame() })).body.scopes
    .find(row => row.name === name).variablesReference;
  const firstSignals = await scope("Signals");
  const deposit = (signal, value, statementOrdinal = session.status().breakEvent.ordinal) =>
    request("waveEditLiveSignal", {
      sessionId: session.id, signal, mode: "deposit", value, statementOrdinal,
      tick: session.status().snapshot.tick, editCount: session.status().capabilities.signalEditCount,
    });
  const firstOrdinal = session.status().breakEvent.ordinal;
  assert.equal((await request("setVariable", { variablesReference: firstSignals, name: "TOP.first_q", value: "1" })).body.value, "1");
  assert.deepEqual(pair(await at(1, "verilator-1")), ["1", "0"]);
  assert.equal(session.waveUpdate().lastTick, "0");
  await request("stepIn");
  assert.deepEqual(pair(await at(1, "verilator-2")), ["0", "0"]);
  await assert.rejects(request("setVariable", { variablesReference: firstSignals, name: "TOP.second_q", value: "1" }),
    /current pause/);
  await assert.rejects(deposit("TOP.second_q", "1", firstOrdinal), /different statement/);
  await deposit("TOP.second_q", "1");
  assert.deepEqual(pair(await at(1, "verilator-2")), ["0", "1"]);
  await request("next");
  assert.deepEqual(pair(await at(1)), ["0", "1"]);
  assert.equal(session.waveUpdate().lastTick, "1");
  await request("stepBack");
  assert.deepEqual(pair(await at(1, "verilator-2")), ["0", "1"]);
  await request("stepBack");
  assert.deepEqual(pair(await at(1, "verilator-1")), ["1", "0"]);
  await request("stepIn");
  assert.deepEqual(pair(await at(1, "verilator-2")), ["0", "0"]);
  if (!session.status().frameLocals?.editable?.includes("local_value")) return;
  const rows = (await request("variables", { variablesReference: 3 })).body.variables;
  assert.equal(rows.find(row => row.name === "local_value").__vscodeVariableMenuContext, "waveWorkbenchEditableLocal");
  const readLocal = async () => (await request("evaluate", { expression: "local_value" })).body.result;
  const localDeposit = (args = {}) => request("waveDepositLiveLocal", {
    sessionId: session.id, name: "local_value", value: "0101", routine: "update_cycle",
    statementOrdinal: session.status().breakEvent.ordinal, tick: session.status().snapshot.tick,
    editCount: session.status().capabilities.signalEditCount, ...args,
  });
  assert.equal(await readLocal(), "0000");
  await assert.rejects(localDeposit({ routine: "other_task" }), /different statement or edit/);
  await assert.rejects(localDeposit({ statementOrdinal: firstOrdinal }), /different statement or edit/);
  await assert.rejects(localDeposit({ value: "01" }), /exactly 4 binary digits/);
  const oldFrame = await currentFrame();
  assert.equal((await request("evaluate", { expression: "local_value", context: "watch", frameId: oldFrame })).body.result, "0000");
  await assert.rejects(request("setExpression", { expression: "local_value", frameId: 2, value: "0101" }), /editable Verilator/);
  assert.equal((await request("setExpression", { expression: "local_value", frameId: oldFrame, value: "0101" })).body.value, "0101");
  assert.equal(await readLocal(), "0101");
  await request("next");
  assert.deepEqual(pair(await at(1)), ["0", "1"]);
  await request("stepBack");
  assert.deepEqual(pair(await at(1, "verilator-2")), ["0", "0"]);
  assert.equal(await readLocal(), "0101");
  const restoredFrame = await currentFrame();
  const watch = frameId => request("evaluate", { expression: "local_value", context: "watch", frameId });
  const setWatch = (frameId, value) => request("setExpression", { expression: "local_value", frameId, value });
  assert.equal((await watch(restoredFrame)).body.result, "0101");
  await assert.rejects(setWatch(oldFrame, "0111"), /editable Verilator.*current pause/);
  await assert.rejects(watch(oldFrame), /current pause/);
  await assert.rejects(request("scopes", { frameId: oldFrame }), /current pause/);
  await assert.rejects(setWatch(undefined, "0111"), /editable Verilator.*current pause/);
  assert.equal(await readLocal(), "0101");
  assert.equal((await setWatch(restoredFrame, "0101")).body.value, "0101");
  await request("next");
  assert.deepEqual(pair(await at(1)), ["0", "1"]);
  await request("continue");
  await at(3, "verilator-1");
  assert.equal(await readLocal(), "0000");
  if (!session.status().frameLocals?.shapes?.local_index?.signed) return;
  await request("stepIn");
  await at(3, "verilator-2");
  assert.equal((await request("evaluate", { expression: "local_index" })).body.result, "1111");
  const indexedDeposit = (select, value) => request("waveEditLiveSignal", {
    sessionId: session.id, signal: "TOP.indexed_q", mode: "deposit", select, value,
    tick: session.status().snapshot.tick, statementOrdinal: session.status().breakEvent.ordinal,
    editCount: session.status().capabilities.signalEditCount,
  });
  await assert.rejects(indexedDeposit("[local_index]", "1"), /declared range/);
  assert.equal((await indexedDeposit("[local_index + 2]", "1")).body.value, "0010");
  assert.equal((await indexedDeposit("[local_index + 1 +: 2]", "10")).body.value, "0010");
  await request("next");
  assert.deepEqual(pair(await at(3)), ["1", "1"]);
  await request("stepBack");
  assert.equal((await at(3, "verilator-2"))["TOP.indexed_q"], "0010");
  if (!session.status().capabilities.depositRanges["TOP.matrix_q"]) return;
  const matrixDeposit = (select, value) => request("waveEditLiveSignal", {
    sessionId: session.id, signal: "TOP.matrix_q", mode: "deposit", select, value,
    tick: session.status().snapshot.tick, statementOrdinal: session.status().breakEvent.ordinal,
    editCount: session.status().capabilities.signalEditCount,
  });
  await assert.rejects(matrixDeposit("[1][0:-1]", "11"), /declared range/);
  await assert.rejects(matrixDeposit("[2][0]", "1"), /declared range/);
  assert.equal((await matrixDeposit("[1][local_index]", "1")).body.value, "1000");
  assert.equal((await matrixDeposit("[1][-1:0]", "11")).body.value, "1100");
  assert.equal((await matrixDeposit("[0][TOP.matrix_q[1][-1] - 1]", "1")).body.value, "1101");
  assert.equal((await matrixDeposit("[1]", "10")).body.value, "1001");
  await request("next");
  assert.equal((await at(3))["TOP.matrix_q"], "1001");
  await request("stepBack");
  assert.equal((await at(3, "verilator-2"))["TOP.matrix_q"], "1001");
  const word = "TOP.words[-1][3]", neighbor = "TOP.words[-1][2]";
  if (!session.status().capabilities.depositRanges[word]) return;
  await request("next");
  await at(3);
  await request("continue");
  const arrayEntry = await at(5, "verilator-1");
  assert.equal(arrayEntry[word], "0000");
  const editArray = (select, value, ordinal = session.status().breakEvent.ordinal) =>
    request("waveEditLiveSignal", {
      sessionId: session.id, signal: "TOP.words", mode: "deposit", select, value,
      statementOrdinal: ordinal, tick: "5", editCount: session.status().capabilities.signalEditCount,
    });
  const arrayOrdinal = session.status().breakEvent.ordinal;
  await assert.rejects(editArray("[local_index][4]", "0001"), /unpacked array bounds/);
  assert.equal((await editArray("[local_index][3]", "1010")).body.value, "1010");
  await request("stepIn");
  assert.equal((await at(5, "verilator-2"))[word], "1010");
  await assert.rejects(editArray("[local_index][3][0]", "1", arrayOrdinal), /different statement/);
  assert.equal((await editArray("[local_index][2 + TOP.words[local_index][3][1]][0]", "1")).body.value, "1011");
  assert.equal((await editArray("[local_index][2]", "0101")).body.value, "0101");
  const beforeWrite = await at(5, "verilator-2");
  await request("next");
  const afterWrite = await at(5);
  assert.equal(afterWrite[word], "1011");
  assert.equal(afterWrite[neighbor], "0101");
  assert.equal(afterWrite["TOP.second_q"], String(Number(beforeWrite["TOP.first_q"]) ^ Number(beforeWrite["TOP.second_q"]) ^ 1));
  const editBindingFault = path.join(root, "alter-statement-edit-binding");
  const originalArray = session;
  await fs.writeFile(editBindingFault, "");
  await assert.rejects(request("waveReverseToSource", { path: filename, line: secondLine }), /changed the HDL binding/);
  assert.equal(session, originalArray);
  assert.equal((await at(5))[word], "1011");
  await fs.unlink(editBindingFault);
  await request("stepBack");
  const replayedSecond = await at(5, "verilator-2");
  assert.equal(replayedSecond[word], "1011");
  assert.equal(replayedSecond[neighbor], "0101");
  await request("stepBack");
  const replayedFirst = await at(5, "verilator-1");
  assert.equal(replayedFirst[word], "1010");
  assert.equal(replayedFirst[neighbor], "0000");
});

test("Verilator replays same-tick collection edits at their source statements", {
  skip: !process.env.WAVE_TEST_VERILATOR_STATEMENT_COLLECTIONS,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-statement-collections-"));
  const filename = path.resolve(__dirname, "fixtures/trace/verilator_statement_pause_tb.sv");
  const source = await fs.readFile(filename, "utf8");
  const sha256 = require("node:crypto").createHash("sha256").update(source).digest("hex");
  const targets = ["first_q = !first_q", "second_q = first_q", "collection_result = named_values",
    "collection_result ^= named_values[name_key];", "collection_result ^= named_values[name_key] ^"];
  const declarations = targets.map((target, index) => ["verilator-" + (index + 1), {
    file: filename, line: source.split("\n").findIndex(line => line.includes(target)) + 1, column: 7, sha256,
  }]);
  await fs.writeFile(path.join(root, "execution.jsonl"), JSON.stringify({
    format: "wave-workbench-execution", schemaVersion: 1, buildId: sha256, scale: "1ns",
    waveformSha256: "0".repeat(64), statements: Object.fromEntries(declarations),
  }) + "\n");
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const evaluate = async expression => (await request("evaluate", { expression })).body.result;
  const at = async (site) => {
    for (let attempts = 0; attempts < 200; attempts++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused" && status.snapshot.tick === "1" &&
          (site === undefined ? !status.statementPaused : status.breakEvent?.statementId === "verilator-" + site))
        return status;
      await delay(10);
    }
    assert.fail("No pause at statement " + site);
  };
  const named = "TOP.named_values";
  const read = "sv: " + named + "[TOP.name_key]";
  const exists = "sv: " + named + ".exists(TOP.name_key)";
  const leaf = named + '["hot\\u002e\\u0020\\u005b0\\u005d"]';
  const queue = "TOP.queue_values";
  const dynamic = "TOP.dynamic_values";
  await request("launch", { program: process.env.WAVE_TEST_VERILATOR_STATEMENT_COLLECTIONS,
    plusargs: ["+statement_collections"], backend: "harness", executionLog: "execution.jsonl", reverseReplay: true });
  await request("configurationDone");
  const sourceFile = { path: filename };
  const bound = await request("setBreakpoints", { source: sourceFile, breakpoints: [
    { line: declarations[2][1].line, condition: read + " == 4'h5" },
    { line: declarations[3][1].line, condition: read + " == 4'h0" },
  ] });
  assert.deepEqual(bound.body.breakpoints.map(item => item.verified), [true, true]);
  await request("continue");
  const inserted = await at(3);
  assert.equal(await evaluate(read), "0101");
  assert.equal(await evaluate('TOP.name_key'), '"hot. [0]"');
  assert.equal(await evaluate(queue + "[0]"), "1001");
  assert.equal(await evaluate("sv: " + queue + "[$]"), "1110");
  assert(!Object.hasOwn(inserted.snapshot.values, queue + "[1]"));
  assert.equal(await evaluate(exists), "0".repeat(31) + "1");
  assert.equal(await evaluate(dynamic + "[1]"), "0110");
  assert.equal(await evaluate("sv: " + dynamic + ".size()"), "0".repeat(30) + "10");
  const edit = async (signal, select, value, ordinal = session.status().breakEvent.ordinal) =>
    (await request("waveEditLiveSignal", { sessionId: session.id, mode: "deposit",
      signal, select, value, tick: "1", statementOrdinal: ordinal })).body.value;
  assert.equal(await edit(named, "[TOP.name_key]", "1100"), "1100");
  assert.equal(await edit(queue, "[$-1]", "0011"), "0011");
  assert.equal(await edit(dynamic, "[local_index + 2][2:1]", "10"), "0100");
  await request("continue");
  const removed = await at(4);
  assert.equal(await evaluate(read), "0000");
  assert.equal(await evaluate(leaf), "xxxx");
  assert.equal(await evaluate(exists), "0".repeat(32));
  assert.equal(await evaluate("sv: " + queue + "[0]"), "0000");
  assert.equal(await evaluate("sv: " + dynamic + "[1]"), "0000");
  assert.equal(await evaluate("TOP.collection_result"), "1011");
  assert(!removed.capabilities.depositSignals.includes(leaf));
  await assert.rejects(edit(named, "[TOP.name_key]", "1001", inserted.breakEvent.ordinal), /different statement/);
  await assert.rejects(edit(named, "[TOP.name_key]", "1001"), /element is absent/);
  await assert.rejects(edit(queue, "[0]", "1001"), /element is absent/);
  await request("stepIn");
  const recreated = await at(5);
  assert.equal(await evaluate(read), "0111");
  assert.equal(await evaluate(queue + "[0]"), "0100");
  assert.equal(await evaluate(dynamic + "[1]"), "xxxx");
  assert.equal(session.waveUpdate().lastTick, "0");
  await request("next");
  await at();
  assert.equal(await evaluate("TOP.collection_result"), "1000");
  assert.equal(session.status().sampleStarts[leaf], "1");
  for (const [site, value] of [[5, "0111"], [4, "0000"], [3, "1100"]]) {
    await request("stepBack");
    await at(site);
    assert.equal(await evaluate(read), value);
  }
  assert.equal(session.status().breakEvent.ordinal, recreated.breakEvent.ordinal - 2);
  assert.equal(await evaluate(queue + "[0]"), "0011");
  assert.equal(await evaluate(dynamic + "[1]"), "0100");
});

test("Verilator source breakpoints query unrecorded collection elements at the exact statement", {
  skip: !process.env.WAVE_TEST_VERILATOR_SOURCE_QUERIES,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-source-queries-"));
  const filename = path.resolve(__dirname, "fixtures/trace/verilator_statement_pause_tb.sv");
  const source = await fs.readFile(filename, "utf8");
  const sha256 = require("node:crypto").createHash("sha256").update(source).digest("hex");
  const lines = source.split("\n");
  const sites = ["collection_result = named_values", "collection_result ^= named_values[name_key];",
    "collection_result ^= named_values[name_key] ^"].map(target => lines.findIndex(line => line.includes(target)) + 1);
  await fs.writeFile(path.join(root, "execution.jsonl"), JSON.stringify({
    format: "wave-workbench-execution", schemaVersion: 1, buildId: sha256, scale: "1ns",
    waveformSha256: "0".repeat(64),
    statements: Object.fromEntries(sites.map((line, index) => ["verilator-" + (index + 3), {
      file: filename, line, column: 7, sha256,
    }])),
  }) + "\n");
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const element = 'TOP.named_values["shadow"]';
  const exists = 'TOP.named_values.exists("shadow")';
  const queue = "TOP.queue_values[$]";
  const program = process.env.WAVE_TEST_VERILATOR_SOURCE_QUERIES;
  await request("launch", { program, cwd: root, plusargs: ["+statement_collections", "+partial_statement_keys"],
    executionLog: "execution.jsonl", reverseReplay: true, breakpointCollectionReads: true });
  await request("configurationDone");
  const expressions = [element + " == 4'hb && " + queue + " == 4'he",
    "!" + exists + " && " + element + " == 0", element + " == 4'hd"];
  const bound = (await request("setBreakpoints", { source: { path: filename },
    breakpoints: sites.map((line, index) => ({ line, condition: "sv: " + expressions[index] })),
  })).body.breakpoints;
  assert.deepEqual(bound.map(point => point.verified), [true, true, true]);
  const stops = [];
  for (const [index, point] of bound.entries()) {
    await request("continue");
    for (let i = 0; i < 200; i++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused" && status.debugHit === point.id) break;
      await delay(10);
    }
    const status = session.status();
    assert.equal(status.debugHit, point.id);
    assert.equal(status.breakEvent.statementId, "verilator-" + (index + 3));
    assert.equal(status.snapshot.tick, "1");
    assert(!Object.hasOwn(status.snapshot.values, element));
    stops.push(status.breakEvent.ordinal);
  }
  assert.deepEqual(stops, [2, 3, 4]);
  const flag = path.join(root, "alter-statement-collection-reply");
  const original = session;
  await fs.writeFile(flag, "");
  await assert.rejects(request("reverseContinue"), /Replay diverged at a collection operand of the breakpoint at tick 1/);
  assert.equal(session, original);
  assert.equal(session.status().breakEvent.ordinal, 4);
  await fs.unlink(flag);
  assert.equal((await request("reverseContinue")).body.eventOrdinal, 3);
  assert.equal((await request("reverseContinue")).body.eventOrdinal, 2);
  assert.equal((await request("evaluate", { expression: "sv: " + element })).body.result, "1011");
});

test("Verilator checkpoints retain project and editor breakpoint counts through a new process and reverse replay", {
  skip: !process.env.WAVE_TEST_VERILATOR_SOURCE_QUERIES,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-hit-checkpoint-"));
  const filename = path.resolve(__dirname, "fixtures/trace/verilator_statement_pause_tb.sv");
  const source = await fs.readFile(filename, "utf8");
  const sha256 = require("node:crypto").createHash("sha256").update(source).digest("hex");
  const lines = source.split("\n");
  const first = lines.findIndex(line => line.includes("first_q = !first_q;")) + 1;
  const second = lines.findIndex(line => line.includes("second_q = first_q ^")) + 1;
  await fs.writeFile(path.join(root, "execution.jsonl"), JSON.stringify({
    format: "wave-workbench-execution", schemaVersion: 1, buildId: sha256, scale: "1ns",
    waveformSha256: "0".repeat(64),
    statements: {
      "verilator-1": { file: filename, line: first, column: 5, sha256 },
      "verilator-2": { file: filename, line: second, column: 5, sha256 },
    },
  }) + "\n");
  await fs.writeFile(path.join(root, "saved.waveproj"), JSON.stringify({
    format: "wave-workbench-project", version: 1, waveform: "previous.vcd",
    view: { chosen: [], simulationBreakpoints: [
      { kind: "source", enabled: true, file: filename, line: second, once: true },
      { kind: "signal", enabled: true, signal: "TOP.clk", edge: "rising", once: true, skip: 1 },
      { kind: "absolute", enabled: true, timeFs: "2000000" },
    ] },
  }));
  let session;
  let debug;
  const close = () => {
    debug?.dispose();
    session?.disposeWaveHistory();
  };
  t.after(async () => {
    close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const open = async (checkpointPath, sourceHit = "3", persistReplayHistory = false) => {
    close();
    debug = new AutomationDebugger({
      root, active: () => session,
      start: async (...args) => session = await LiveTraceSession.start(...args),
      replace(previous, next) { assert.equal(previous, session); session = next; },
      stop: value => value.dispose(),
    });
    await request("launch", { program: process.env.WAVE_TEST_VERILATOR_SOURCE_QUERIES, cwd: root,
      executionLog: "execution.jsonl", breakpointProject: "saved.waveproj", reverseReplay: true,
      checkpointPath, persistReplayHistory });
    const source = await request("setBreakpoints", { source: { path: filename },
      breakpoints: [{ line: first, hitCondition: sourceHit }] });
    const fn = await request("setFunctionBreakpoints", { breakpoints: [{ name: "sv: TOP.clk", hitCondition: "% 3" }] });
    assert.equal(source.body.breakpoints[0].verified, true);
    assert.equal(fn.body.breakpoints[0].verified, true);
    await request("configurationDone");
    return { source: source.body.breakpoints[0].id, fn: fn.body.breakpoints[0].id };
  };
  const stop = async (command, tick, id, statement) => {
    let response = await request(command);
    for (let attempts = 0; attempts < 200; attempts++) {
      const stopped = response.events.find(event => event.event === "stopped");
      if (stopped) {
        const status = session.status();
        assert.equal(status.snapshot.tick, tick);
        assert.deepEqual(stopped.body.hitBreakpointIds, [id]);
        assert.equal(status.statementPaused, !!statement);
        if (statement) assert.equal(status.breakEvent.statementId, statement);
        return;
      }
      if (session.status().state === "error") assert.fail(session.status().failure);
      await delay(10);
      response = await request("events");
    }
    assert.fail("No breakpoint at " + tick);
  };
  await open();
  await stop("continue", "1", 1, "verilator-2");
  await stop("continue", "2", 3);
  await request("waveSaveCheckpoint", { path: "first.wwcheckpoint" });
  const file = path.join(root, "first.wwcheckpoint", "checkpoint.json");
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  assert.deepEqual(Object.values(manifest.breakpointCounts), [1, 1, 1, 1]);
  const ids = await open("first.wwcheckpoint");
  await stop("continue", "3", 2);
  await stop("continue", "5", ids.source, "verilator-1");
  await stop("continue", "5", ids.fn);
  await stop("reverseContinue", "5", ids.source, "verilator-1");
  await stop("reverseContinue", "3", 2);
  await stop("continue", "5", ids.source, "verilator-1");
  await stop("continue", "5", ids.fn);
  await request("waveSaveCheckpoint", { path: "second.wwcheckpoint" });
  const reopened = await open("second.wwcheckpoint");
  await stop("continue", "11", reopened.fn);
  const changed = await open("first.wwcheckpoint", "2");
  await stop("continue", "3", 2);
  await stop("continue", "5", changed.source, "verilator-1");
  const archived = await open(undefined, "3", true);
  await stop("continue", "1", 1, "verilator-2");
  await stop("continue", "2", 3);
  await stop("continue", "3", 2);
  await stop("continue", "5", archived.source, "verilator-1");
  await stop("continue", "5", archived.fn);
  await request("waveSaveCheckpoint", { path: "history.wwcheckpoint" });
  const restored = await open("history.wwcheckpoint", "3", true);
  assert.equal(session.waveUpdate().firstTick, "0");
  assert.equal(session.waveUpdate().lastTick, "5");
  await stop("reverseContinue", "5", restored.source, "verilator-1");
  await stop("reverseContinue", "3", 2);
  await stop("reverseContinue", "2", 3);
  await stop("reverseContinue", "1", 1, "verilator-2");
  await stop("continue", "2", 3);
  await stop("continue", "3", 2);
  await stop("continue", "5", restored.source, "verilator-1");
  await stop("continue", "5", restored.fn);
  await request("waveSaveCheckpoint", { path: "history-again.wwcheckpoint" });
  await open("history-again.wwcheckpoint");
  assert.equal(session.waveUpdate().firstTick, "0");
  const archivedPath = path.join(root, "history.wwcheckpoint");
  const compressed = await fs.readFile(path.join(archivedPath, "replay.jsonl.gz"));
  await fs.appendFile(path.join(archivedPath, "replay.jsonl.gz"), "{}\n");
  await assert.rejects(open("history.wwcheckpoint"), /replay history differs from its manifest/);
  const plain = require("node:zlib").gunzipSync(compressed);
  const headerPath = path.join(archivedPath, "checkpoint.json");
  const header = JSON.parse(await fs.readFile(headerPath, "utf8"));
  const brokenGzip = compressed.subarray(0, compressed.length - 4);
  header.replaySha256 = require("node:crypto").createHash("sha256").update(brokenGzip).digest("hex");
  await fs.writeFile(path.join(archivedPath, "replay.jsonl.gz"), brokenGzip);
  await fs.writeFile(headerPath, JSON.stringify(header));
  await assert.rejects(open("history.wwcheckpoint"), /unexpected end of file/);
  delete header.replayEncoding;
  header.replaySha256 = require("node:crypto").createHash("sha256").update(plain).digest("hex");
  await fs.writeFile(path.join(archivedPath, "replay.jsonl"), plain);
  await fs.writeFile(headerPath, JSON.stringify(header));
  const legacy = await open("history.wwcheckpoint");
  await stop("reverseContinue", "5", legacy.source, "verilator-1");
  await stop("reverseContinue", "3", 2);
  const bad = structuredClone(manifest);
  bad.breakpointCounts[Object.keys(bad.breakpointCounts)[0]] = -1;
  await fs.writeFile(file, JSON.stringify(bad));
  await assert.rejects(open("first.wwcheckpoint"), /Invalid live checkpoint manifest/);
});

test("Verilator checkpoints reconstruct an active statement and its in-slot deposits across launches", {
  skip: !process.env.WAVE_TEST_VERILATOR_STATEMENT_COLLECTIONS,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-statement-checkpoint-"));
  const filename = path.resolve(__dirname, "fixtures/trace/verilator_statement_pause_tb.sv");
  const source = await fs.readFile(filename, "utf8");
  const sha256 = require("node:crypto").createHash("sha256").update(source).digest("hex");
  const sites = ["first_q = !first_q;", "second_q = first_q ^",
    "collection_result = named_values"].map(target => source.split("\n").findIndex(line => line.includes(target)) + 1);
  await fs.writeFile(path.join(root, "execution.jsonl"), JSON.stringify({
    format: "wave-workbench-execution", schemaVersion: 1, buildId: sha256, scale: "1ns",
    waveformSha256: "0".repeat(64),
    statements: Object.fromEntries(sites.map((line, index) => [
      "verilator-" + (index + 1), { file: filename, line, column: 5, sha256 },
    ])),
  }) + "\n");
  let session;
  let debug;
  const close = () => {
    debug?.dispose();
    session?.disposeWaveHistory();
  };
  t.after(async () => {
    close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const open = async checkpointPath => {
    close();
    debug = new AutomationDebugger({
      root, active: () => session,
      start: async (...args) => session = await LiveTraceSession.start(...args),
      replace(previous, next) { assert.equal(previous, session); session = next; },
      stop: value => value.dispose(),
    });
    await request("launch", { program: process.env.WAVE_TEST_VERILATOR_STATEMENT_COLLECTIONS, cwd: root,
      reverseReplay: true, executionLog: "execution.jsonl",
      plusargs: ["+statement_collections"], checkpointPath });
    await request("configurationDone");
  };
  const stop = async (command, site) => {
    let response = await request(command);
    for (let attempts = 0; attempts < 200; attempts++) {
      if (response.events.some(event => event.event === "stopped")) {
        const status = session.status();
        assert.equal(status.snapshot.tick, "1");
        assert.equal(status.statementPaused, site !== undefined);
        if (site) assert.equal(status.breakEvent.statementId, site);
        return status;
      }
      if (session.status().state === "error") assert.fail(session.status().failure);
      await delay(10);
      response = await request("events");
    }
    assert.fail("No statement stop");
  };
  const pause = () => ({ sessionId: session.id, tick: session.status().snapshot.tick,
    statementOrdinal: session.status().breakEvent.ordinal, editCount: session.status().capabilities.signalEditCount });
  await open();
  await stop("stepIn", "verilator-1");
  const routine = session.status().frameLocals.routine;
  await request("waveDepositLiveLocal", { ...pause(), name: "local_value", value: "0001", routine });
  await stop("stepIn", "verilator-2");
  await request("waveEditLiveSignal", { ...pause(), mode: "deposit", signal: "TOP.indexed_q", select: "[1]", value: "1" });
  const before = session.status();
  assert.equal((await request("waveSaveCheckpoint", { path: "active.wwcheckpoint" })).body.tick, "1");
  assert.equal(session.status().snapshot, before.snapshot);
  const file = path.join(root, "active.wwcheckpoint", "checkpoint.json");
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(manifest.tick, "0");
  assert.deepEqual(manifest.statement.deposits.map(edit => edit.statementOrdinal), [0, 1]);
  await open("active.wwcheckpoint");
  assert.equal(session.status().breakEvent.ordinal, before.breakEvent.ordinal);
  assert.deepEqual(session.status().snapshot.values, before.snapshot.values);
  assert.deepEqual(session.status().frameLocals, before.frameLocals);
  assert.equal(session.status().capabilities.signalEditCount, 2);
  await stop("stepIn", "verilator-3");
  await stop("stepBack", "verilator-2");
  await assert.rejects(request("stepBack"), /statement is before the replay checkpoint/);
  assert.equal((await stop("next")).snapshot.values["TOP.second_q"], "1");
  await stop("reverseContinue", "verilator-2");
  assert.deepEqual(session.status().frameLocals, before.frameLocals);
  await request("waveSaveCheckpoint", { path: "again.wwcheckpoint" });
  await open("again.wwcheckpoint");
  assert.equal(session.status().capabilities.signalEditCount, 2);
  assert.equal((await stop("next")).snapshot.values["TOP.indexed_q"], "0010");
  manifest.statement.sampleSha256 = "0".repeat(64);
  await fs.writeFile(file, JSON.stringify(manifest));
  await assert.rejects(open("active.wwcheckpoint"), /restored statement-entry sample differs/);
});

test("Verilator restores statement entries and deposits older than its execution buffer", {
  skip: !process.env.WAVE_TEST_VERILATOR_LONG_STATEMENTS,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "wave-long-statements-"));
  const root = path.join(sandbox, "original");
  const movedRoot = path.join(sandbox, "review");
  await fs.mkdir(root);
  const filename = path.join(root, "verilator_statement_pause_tb.sv");
  await fs.copyFile(path.join(__dirname, "fixtures/trace/verilator_statement_pause_tb.sv"), filename);
  const source = await fs.readFile(filename, "utf8");
  const sha256 = require("node:crypto").createHash("sha256").update(source).digest("hex");
  const lines = source.split("\n");
  const line = lines.findIndex(line => line.includes("second_q = first_q ^")) + 1;
  const sites = ["first_q = !first_q;", "second_q = first_q ^", "collection_result = named_values",
    "collection_result ^= named_values[name_key];", "collection_result ^= named_values[name_key] ^"]
    .map(target => lines.findIndex(text => text.includes(target)) + 1);
  await fs.writeFile(path.join(root, "execution.jsonl"), JSON.stringify({
    format: "wave-workbench-execution", schemaVersion: 1, buildId: sha256, scale: "1ns",
    waveformSha256: "0".repeat(64), statements: Object.fromEntries(sites.map((line, index) =>
      ["verilator-" + (index + 1), { file: filename, line, column: 5, sha256 }])),
  }) + "\n");
  let session;
  let debug;
  const close = () => {
    debug?.dispose();
    session?.disposeWaveHistory();
  };
  t.after(async () => {
    close();
    await fs.rm(sandbox, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(10000));
  async function open(checkpointPath, cwd = root, relocateCheckpoint = false) {
    close();
    debug = new AutomationDebugger({
      root: cwd, active: () => session,
      start: async (...args) => session = await LiveTraceSession.start(...args),
      replace(previous, next) { assert.equal(previous, session); session = next; },
      stop: value => value.dispose(),
    });
    await request("launch", {
      program: process.env.WAVE_TEST_VERILATOR_LONG_STATEMENTS, cwd, executionLog: "execution.jsonl",
      plusargs: ["+long_statement_trace", "+statement_collections"], checkpointPath, relocateCheckpoint,
      reverseReplay: true, persistReplayHistory: true, replayCheckpointInterval: 100,
    });
    const bound = await request("setBreakpoints", {
      source: { path: path.join(cwd, path.basename(filename)) }, breakpoints: [{ line, hitCondition: "1" }],
    });
    assert.equal(bound.body.breakpoints[0].verified, true);
    await request("setFunctionBreakpoints", { breakpoints: [{ name: "$tick == 1100" }] });
    await request("configurationDone");
  }
  async function stop(command, tick) {
    const reply = await request(command);
    for (let attempt = 0; attempt < 600; attempt++) {
      const status = session.status();
      if (status.state === "paused" && status.snapshot.tick === tick) return { status, reply };
      if (status.state === "error") assert.fail(status.failure);
      await delay(10);
    }
    assert.fail("Expected pause at " + tick);
  }
  await open();
  const { status: first } = await stop("continue", "1");
  await request("waveDepositLiveLocal", { sessionId: session.id, tick: "1", statementOrdinal: first.breakEvent.ordinal,
    name: "local_value", value: "0001", routine: first.frameLocals.routine });
  const { status: late } = await stop("continue", "1100");
  assert(late.snapshot.nextEventOrdinal > 2048);
  assert(!late.events.some(event => event.ordinal === first.breakEvent.ordinal));
  assert(session.sourceSlot("1").some(event => event.ordinal === first.breakEvent.ordinal));
  await request("waveSaveCheckpoint", { path: "long.wwcheckpoint" });
  await open("long.wwcheckpoint");
  const { reply: near } = await stop("stepBack", "1099");
  assert.equal(near.body.checkpointTick, "1000");
  const flag = path.join(root, "alter-statement-sample");
  await fs.writeFile(flag, "");
  const original = session;
  await assert.rejects(request("reverseContinue"), /Replay diverged/);
  assert.equal(session, original);
  await fs.unlink(flag);
  const { status: replayed } = await stop("reverseContinue", "1");
  assert.equal(replayed.breakEvent.ordinal, first.breakEvent.ordinal);
  assert.equal(replayed.frameLocals.values.local_value, "0001");
  close();
  await fs.rename(root, movedRoot);
  await assert.rejects(open("long.wwcheckpoint", movedRoot), /same executable, working directory/);
  await open("long.wwcheckpoint", movedRoot, true);
  await request("waveSaveCheckpoint", { path: "resaved.wwcheckpoint" });
  await open("resaved.wwcheckpoint", movedRoot);
  const relocatedSource = path.join(movedRoot, path.basename(filename));
  await fs.appendFile(relocatedSource, "\n// Changed since recording.\n");
  const mismatch = await request("setBreakpoints", {
    source: { path: relocatedSource }, breakpoints: [{ line, hitCondition: "1" }],
  });
  assert.match(mismatch.body.breakpoints[0].message, /differs from the execution recording/);
  await fs.writeFile(relocatedSource, source);
  await open("resaved.wwcheckpoint", movedRoot);
  assert.equal((await stop("stepBack", "1099")).reply.body.checkpointTick, "1000");
  assert.equal((await stop("reverseContinue", "1")).status.frameLocals.values.local_value, "0001");
  const frames = await request("stackTrace", { threadId: 1 });
  assert.equal(frames.body.stackFrames[0].source.path, relocatedSource);
});

const localBreakpointFixture = process.env.WAVE_TEST_VERILATOR_LOCAL_BREAKPOINT;
test("Verilator reverses to a local conditional breakpoint earlier in the same slot", {
  skip: !localBreakpointFixture,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const fixture = path.resolve(localBreakpointFixture);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-local-breakpoint-"));
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, arguments_) => debug.request(
    { command, arguments: arguments_ }, AbortSignal.timeout(6000),
  );
  const at = async (routine, bits) => {
    for (let i = 0; i < 300; i++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused" && status.frameLocals?.routine === routine) {
        assert.equal(status.snapshot.tick, "1");
        assert.equal(status.frameLocals.values.state, bits);
        return status.breakEvent.ordinal;
      }
      await delay(10);
    }
    assert.fail("Expected the " + routine + " breakpoint at tick 1.");
  };
  await request("launch", {
    program: path.join(fixture, "final-obj/Vcalls_tb"), cwd: root, backend: "harness",
    executionLog: path.join(fixture, "final-overlay/execution-source.jsonl"), reverseReplay: true,
  });
  await request("configurationDone");
  const { body } = await request("setBreakpoints", {
    source: { path: path.join(fixture, "calls_tb.sv") },
    breakpoints: [
      { line: 15, condition: "state == 0111" },
      { line: 9, condition: "shadow == 0011 && state == 1011 && TOP.value == 0" },
    ],
  });
  assert(body.breakpoints.every(breakpoint => breakpoint.verified));
  await request("continue");
  const outer = await at("outer", "0111");
  await request("continue");
  assert((await at("leaf", "1011")) > outer);
  const reverse = await request("reverseContinue");
  assert.equal(reverse.body.pauseTiming, "statement-entry");
  assert.equal(await at("outer", "0111"), outer);
});

const localIndexFixture = process.env.WAVE_TEST_VERILATOR_LOCAL_INDEX;
test("Verilator conditions use declared local ranges and signed indices", {
  skip: !localIndexFixture,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const fixture = path.resolve(localIndexFixture);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-local-index-"));
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    stop: current => current.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, arguments_) => debug.request(
    { command, arguments: arguments_ }, AbortSignal.timeout(6000),
  );
  await request("launch", {
    cwd: root, backend: "harness",
    program: path.join(fixture, "final-obj/Vcalls_tb"),
    executionLog: path.join(fixture, "final-overlay/execution-source.jsonl"),
  });
  await request("configurationDone");
  const source = { path: path.join(fixture, "calls_tb.sv") };
  const condition = "sv: ascending[4] && descending[12] && delta[index] && delta < 0 && delta[8] === 1'bx";
  const { body } = await request("setBreakpoints", { source, breakpoints: [{ line: 8, condition }] });
  assert.equal(body.breakpoints[0].verified, true, body.breakpoints[0].message);
  await request("continue");
  for (let attempt = 0; attempt < 300; attempt++) {
    const status = session.status();
    if (status.state === "error") assert.fail(status.failure);
    if (status.state === "paused" && status.frameLocals) {
      assert.equal(status.snapshot.tick, "1");
      assert.equal(status.frameLocals.values.delta, "1010");
      assert.equal(status.debugHit, body.breakpoints[0].id);
      return;
    }
    await delay(10);
  }
  assert.fail("Expected the local bit selection breakpoint at tick 1.");
});

const columnBreakpointFixture = process.env.WAVE_TEST_VERILATOR_COLUMN_BREAKPOINT;
test("Verilator binds an inline breakpoint to the selected same-line assignment", {
  skip: !columnBreakpointFixture,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const fixture = path.resolve(columnBreakpointFixture);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-column-breakpoint-"));
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, arguments_) => debug.request(
    { command, arguments: arguments_ }, AbortSignal.timeout(6000),
  );
  await request("launch", {
    cwd: root, backend: "harness", reverseReplay: true,
    program: path.join(fixture, "obj/Vauto_entry_tb"),
    executionLog: path.join(fixture, "execution-source.jsonl"),
  });
  await request("configurationDone");
  const source = { path: path.join(fixture, "auto_entry_tb.sv") };
  const locations = await request("breakpointLocations", { source, line: 4 });
  assert.deepEqual(locations.body.breakpoints, [{ line: 4, column: 5 }, { line: 4, column: 25 }]);
  const bindings = await request("setBreakpoints", {
    source,
    breakpoints: [{ line: 4, column: 6 }, { line: 4, column: 25 }],
  });
  assert.deepEqual(bindings.body.breakpoints.map(({ column, verified }) => [column, verified]),
    [[6, false], [25, true]]);
  const at = async (partial) => {
    for (let i = 0; i < 300; i++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused" && status.snapshot.tick === "1" && status.statementPaused === partial)
        return status.snapshot.values;
      await delay(10);
    }
    assert.fail("Expected a pause at tick 1.");
  };
  await request("continue");
  assert.equal((await at(true))["TOP.first_q"], "1");
  assert.equal((await request("stackTrace", {})).body.stackFrames[0].column, 25);
  await request("next");
  assert.equal((await at(false))["TOP.second_q"], "1");
  const reverse = await request("reverseContinue");
  assert.equal(reverse.body.source.column, 25);
  assert.equal((await at(true))["TOP.second_q"], "0");
});

test("Verilator edits unpacked array elements and freezes the scheduled coordinates", {
  skip: !process.env.WAVE_TEST_VERILATOR_UNPACKED_FORCE || !process.env.WAVE_TEST_VERILATOR_UNPACKED_DEPOSIT,
  timeout: 20000,
}, async t => {
  const { LiveTraceSession } = require("../dist/rtl-live-trace");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-live-unpacked-"));
  const start = async program => {
    const session = await LiveTraceSession.start(program, root, () => {});
    t.after(() => { session.dispose(); session.disposeWaveHistory(); });
    return session;
  };
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const array = "TOP.words";
  const first = array + "[-1][3]";
  const neighbor = array + "[-1][2]";
  const force = await start(process.env.WAVE_TEST_VERILATOR_UNPACKED_FORCE);
  const mark = (session, expected) => {
    const { snapshot, failure } = session.status();
    assert.equal(failure, undefined);
    assert.deepEqual(["TOP.a", "TOP.b", "TOP.c"].map(name => parseInt(snapshot.values[name], 2)), expected);
  };
  await force.stepSlot();
  await force.stepSlot();
  mark(force, [0x12, 0x47, 0xb8]);
  const edit = (mode, select, value) => force.editSignalWithTarget(mode, array, value, undefined, undefined, select);
  await assert.rejects(edit("deposit", "[-1]", "00000000"), /each unpacked dimension/);
  await assert.rejects(edit("deposit", "[-1][4]", "00000000"), /unpacked array bounds/);
  await assert.rejects(edit("deposit", "[-4294967297][3]", "00000000"), /unpacked array bounds/);
  await assert.rejects(edit("deposit", "[-1:0][3]", "00000000"), /index|unpacked/i);
  await assert.rejects(edit("deposit", "[TOP.row][2 + TOP.words[2][3][1]][2:0]", "111"), /known integral index/);
  const deposit = await edit("deposit", "[TOP.row][2 + TOP.words[TOP.row][3][1]][2:0]", "111");
  assert.equal(deposit.signal, first);
  assert.equal(deposit.snapshot.values[first], "00010111");
  mark(force, [0x17, 0x47, 0xb8]);
  await edit("force", "[-1][3]", "10100101");
  await edit("force", "[TOP.row][2][0]", "0");
  mark(force, [0xa5, 0x46, 0xb8]);
  await force.stepSlot();
  await force.stepSlot();
  mark(force, [0xa5, 0x60, 0x9e]);
  await edit("release", "[-1][3][0]");
  mark(force, [0xa5, 0x60, 0x9e]);
  assert.equal(force.status().capabilities.forceMasks[first], "11111110");
  assert.equal(force.status().capabilities.forceMasks[neighbor], "00000001");
  await edit("release", "[-1][3]");
  await edit("release", "[-1][2][0]");
  mark(force, [0xa5, 0x60, 0x9e]);
  while (force.status().snapshot.tick !== "7") await force.stepSlot();
  mark(force, [0x56, 0x03, 0xfc]);

  const persistent = await start(process.env.WAVE_TEST_VERILATOR_UNPACKED_DEPOSIT);
  await persistent.stepSlot();
  await persistent.stepSlot();
  const saved = path.join(root, "array state");
  await persistent.editSignal("deposit", array, "111", undefined, undefined, "[TOP.row][3][2:0]");
  const plans = persistent.scheduleSignalEdit("deposit", array, "10000001",
    "[TOP.row][2 + TOP.words[TOP.row][3][0]]", "5000000", undefined);
  assert.equal(plans[0].signal, first);
  assert.equal(plans[0].select, undefined);
  await persistent.saveCheckpoint(saved);
  while (persistent.status().snapshot.tick !== "5") await persistent.stepSlot();
  assert.equal(persistent.status().snapshot.values["TOP.row"], "00");
  mark(persistent, [0x81, 0x61, 0x9e]);
  await persistent.stepSlot();
  const branch = await persistent.replayFrom(saved, 5n, AbortSignal.timeout(5000));
  try {
    mark(branch, [0x81, 0x61, 0x9e]);
    assert.deepEqual(branch.pendingSignalPlans(), []);
  } finally {
    branch.dispose();
    branch.disposeWaveHistory();
  }
});

test("Verilator keeps collection edits bound to present elements through resize and replay", {
  skip: !process.env.WAVE_TEST_VERILATOR_COLLECTION_EDIT,
  timeout: 20000,
}, async t => {
  const { LiveTraceSession } = require("../dist/rtl-live-trace");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-collection-edit-"));
  const program = process.env.WAVE_TEST_VERILATOR_COLLECTION_EDIT;
  const log = [];
  const live = await LiveTraceSession.start(program, root, message => log.push(message));
  t.after(async () => {
    live.dispose();
    live.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const dynamic = "TOP.dynamic_values", queue = "TOP.queue_values";
  const edit = (name, select, value, tick) =>
    live.editSignal("deposit", name, value, tick, undefined, select);
  const snapshot = () => live.status().snapshot.values;
  const point = async tick => {
    while (BigInt(live.status().snapshot.tick) < BigInt(tick)) {
      const status = await live.stepSlot();
      assert.equal(status.state, "paused", status.failure);
    }
  };
  assert.deepEqual(live.status().capabilities.depositSignals, []);
  await assert.rejects(edit(queue + "[0]", undefined, "00000000"), /element is absent/);
  await point("1");
  assert.equal(snapshot()[queue + "[1]"], "01111000");
  await edit(dynamic, "[1]", "10101100");
  await edit(queue, "[TOP.dynamic_values[0][1]]", "00100101");
  const checkpoint = path.join(root, "after edited pair");
  await live.saveCheckpoint(checkpoint);
  await point("3");
  assert.equal(snapshot()[dynamic + "[1]"], "xxxxxxxx");
  assert.equal(snapshot()[queue + "[0]"], "00100101");
  assert.equal(snapshot()["TOP.result"], "00110111");
  await assert.rejects(edit(dynamic, "[1]", "11101110"), /element is absent/);
  await point("5");
  await assert.rejects(edit(queue, "[0]", "00110010", "3"), /simulation moved/i);
  assert.equal(snapshot()[dynamic + "[1]"], "10101011");
  await edit(dynamic, "[2][3:0]", "0110");
  await edit(queue, "[0]", "00110010");
  const edited = { ...snapshot() };
  assert.equal(edited[dynamic + "[2]"], "11000110");
  await point("7");
  assert.deepEqual(live.status().capabilities.depositSignals, []);
  const branch = await live.replayFrom(checkpoint, 5n, AbortSignal.timeout(6000));
  try {
    assert.deepEqual(branch.status().snapshot.values, edited);
  } finally {
    branch.dispose();
    branch.disposeWaveHistory();
  }
  const scheduled = await LiveTraceSession.start(program, root, message => log.push(message));
  t.after(() => { scheduled.dispose(); scheduled.disposeWaveHistory(); });
  const observe = () => scheduled.status().snapshot.values;
  const step = async () => {
    const status = await scheduled.stepSlot();
    assert.equal(status.state, "paused", status.failure);
  };
  await step();
  const integerKey = "TOP.keyed_values[-3]";
  const stringKey = 'TOP.named_values["a\\u002eb\\u0020x\\u005d"]';
  const hasAssociative = Object.hasOwn(observe(), stringKey);
  if (hasAssociative) {
    assert.equal(observe()[stringKey], "01000010");
    const edited = await scheduled.editSignalWithTarget("deposit", "TOP.named_values", "1100",
      undefined, undefined, '["a.b x]"][3:0]');
    assert.equal(edited.signal, stringKey);
    assert.equal(edited.snapshot.values[stringKey], "01001100");
    assert.equal((await scheduled.editSignal("deposit", "TOP.keyed_values", "10100101",
      undefined, undefined, "[-2 - 1]")).values[integerKey], "10100101");
    await assert.rejects(scheduled.editSignal("deposit", "TOP.named_values", "00000000",
      undefined, undefined, '["untracked"]'), /does not expose this associative key/);
    for (const [signal, value, tick] of [[integerKey, "11101110", 4], [stringKey, "11011101", 6]])
      scheduled.scheduleSignalEdit("deposit", signal, value, undefined, tick + "000000", undefined);
  }
  const schedule = (name, index, value, tick) =>
    scheduled.scheduleSignalEdit("deposit", name, value, "[" + index + "]", tick + "000000", undefined);
  schedule(dynamic, 0, "10101010", 2);
  schedule(dynamic, 1, "10111011", 4);
  schedule(queue, 1, "10111100", 4);
  schedule(dynamic, 1, "11001100", 6);
  schedule(queue, 1, "11001101", 6);
  await step();
  assert.equal(observe()[dynamic + "[0]"], "10101010");
  await step();
  const sampledString = scheduled.status().snapshot.stringKeySamples?.["TOP.name_key"];
  const alternate = 'TOP.named_values["alt"]';
  if (sampledString) {
    assert.equal(observe()[alternate], "00110111");
    scheduled.scheduleSignalEdit("deposit", "TOP.named_values", "10100110", "[TOP.name_key]", "6000000", undefined);
  }
  const pending = path.join(root, "plans while elements are absent");
  await scheduled.saveCheckpoint(pending);
  await step();
  assert.equal(observe()[queue + "[1]"], "xxxxxxxx");
  assert.equal(log.filter(message => message.includes("Skipped scheduled Deposit at tick 4")).length, hasAssociative ? 3 : 2);
  if (hasAssociative) {
    assert.equal(observe()[integerKey], "xxxxxxxx");
    assert.equal(observe()[stringKey], "xxxxxxxx");
    await assert.rejects(scheduled.editSignal("deposit", stringKey, "00000000"), /element is absent/);
  }
  await step();
  await step();
  assert.equal(observe()[dynamic + "[1]"], "11001100");
  assert.equal(observe()[queue + "[1]"], "11001101");
  if (hasAssociative) {
    assert.equal(observe()[integerKey], "00011001");
    assert.equal(observe()[stringKey], "11011101");
  }
  if (sampledString) assert.equal(observe()[alternate], "10100110");
  await step();
  const scheduledReplay = await scheduled.replayFrom(pending, 6n, AbortSignal.timeout(6000));
  try {
    assert.equal(scheduledReplay.status().snapshot.values[dynamic + "[1]"], "11001100");
    assert.equal(scheduledReplay.status().snapshot.values[queue + "[1]"], "11001101");
    if (hasAssociative)
      assert.equal(scheduledReplay.status().snapshot.values[stringKey], "11011101");
    if (sampledString)
      assert.equal(scheduledReplay.status().snapshot.values[alternate], "10100110");
  } finally {
    scheduledReplay.dispose();
    scheduledReplay.disposeWaveHistory();
  }
});

test("Verilator DAP evaluates associative reads and reverses to the previous match", {
  skip: !process.env.WAVE_TEST_VERILATOR_ASSOC_BREAK,
  timeout: 15000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-associative-break-"));
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  await request("initialize");
  await request("launch", { program: process.env.WAVE_TEST_VERILATOR_ASSOC_BREAK,
    backend: "harness", stopOnEntry: true, reverseReplay: true,
    verilatorTree: process.env.WAVE_TEST_VERILATOR_ASSOC_TREE });
  await request("configurationDone");
  const set = async name => (await request("setFunctionBreakpoints", { breakpoints: [{ name }] })).body.breakpoints[0];
  const key = 'TOP.named_values["a.b x]"]';
  const input = "TOP.keyed_values[TOP.key_index]";
  const unknown = await set('sv: TOP.named_values["untracked"] == 0');
  assert.match(unknown.message, /sampled associative key/);
  const sampledString = session.status().snapshot.stringKeySamples?.["TOP.name_key"];
  const stringLookup = "TOP.named_values[TOP.name_key]";
  const match = (bits) => sampledString ? ` && ${stringLookup} == 8'h${bits}` : "";
  const conditions = [
    "$tick == 1 && " + key + "[7:4] == 4'h4 && " + input + " == 8'h81" + match("42"),
    "$tick == 3 && " + key + " == 0 && " + input + " == 0" + match("37"),
    "$tick == 5 && " + key + " == 8'h28 && " + input + " == 8'h19" + match("28"),
  ];
  if (sampledString) {
    const unknownVariable = await set("sv: TOP.named_values[TOP.key_index] == 0");
    assert.match(unknownVariable.message, /sampled associative key/);
    conditions.push("$tick == 7 && " + stringLookup + " === 8'hxx");
  }
  const bound = await set("sv: (" + conditions.join(") || (") + ")");
  assert.equal(bound.verified, true, bound.message);
  const stop = async tick => {
    await request("continue");
    for (let tries = 0; tries < 200; tries++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused" && status.snapshot.tick === tick) return;
      await delay(10);
    }
    assert.fail("No breakpoint at " + tick);
  };
  await stop("1");
  await stop("3");
  if (sampledString) {
    const evaluate = async expression => (await request("evaluate", { expression })).body.result;
    assert.equal(await evaluate("TOP.name_key"), '"alt"');
    assert.equal(await evaluate("sv: " + stringLookup), "00110111");
    assert.equal(await evaluate("sv: " + stringLookup + "[3:0]"), "0111");
  }
  await stop("5");
  await request("reverseContinue");
  assert.equal(session.status().snapshot.tick, "3");
  if (sampledString) {
    const edited = await session.editSignalWithTarget("deposit", "TOP.named_values", "1100",
      undefined, undefined, "[TOP.name_key][3:0]");
    assert.equal(edited.signal, 'TOP.named_values["alt"]');
    assert.equal(edited.snapshot.values[edited.signal], "00111100");
    await stop("5");
    await stop("7");
    const lookup = await request("evaluate", { expression: "sv: " + stringLookup });
    assert.equal(lookup.body.result, "xxxxxxxx");
    await request("reverseContinue");
    assert.equal(session.status().snapshot.tick, "5");
  }
});

test("Verilator discovers new associative keys in breakpoints, deposits and replay", {
  skip: !process.env.WAVE_TEST_VERILATOR_ASSOC_ONLINE,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-associative-online-"));
  const program = process.env.WAVE_TEST_VERILATOR_ASSOC_ONLINE;
  const log = [];
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (executable, cwd, _log, ...options) =>
      session = await LiveTraceSession.start(executable, cwd, message => log.push(message), ...options),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const evaluate = async expression => (await request("evaluate", { expression })).body.result;
  const named = "TOP.named_values";
  const literal = named + '["found. [7]"]';
  const leaf = named + '["found\\u002e\\u0020\\u005b7\\u005d"]';
  const dynamic = named + "[TOP.name_key]";
  const keyed = "TOP.keyed_values[TOP.key_index]";
  const integerLeaf = "TOP.keyed_values[-2]";
  const continueTo = async tick => {
    await request("continue");
    for (let tries = 0; tries < 200; tries++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused" && status.snapshot.tick === tick) return;
      await delay(10);
    }
    assert.fail("No breakpoint at " + tick);
  };
  await request("initialize");
  await request("launch", { program, plusargs: ["+online_assoc"], backend: "harness", stopOnEntry: true,
    reverseReplay: true, verilatorTree: process.env.WAVE_TEST_VERILATOR_ASSOC_TREE });
  await request("configurationDone");
  assert.deepEqual(session.status().snapshot.depositAssociative, {});
  assert.equal(await evaluate("sv: " + literal), "00000000");
  const count = named + ".num()";
  const hasString = named + ".exists(TOP.name_key)";
  const hasInteger = "TOP.keyed_values.exists(TOP.key_index)";
  assert.equal(await evaluate("sv: " + count), "0".repeat(32));
  assert.equal(await evaluate("sv: " + named + '.exists("found. [7]")'), "0".repeat(32));
  const hit = "$tick == 7 && " + literal + "[7:4] == 4'h5 && " + dynamic + " == 8'h5a && " + keyed + " == 8'h51 && "
    + count + " == 1 && " + hasString + " && " + hasInteger;
  const missing = "$tick == 9 && " + literal + " == 0 && " + dynamic + " == 0 && " + keyed + " == 0 && "
    + count + " == 0 && !" + hasString + " && !" + hasInteger;
  const bound = await request("setFunctionBreakpoints", { breakpoints: [{ name: "sv: (" + hit + ") || (" + missing + ")" }] });
  assert.equal(bound.body.breakpoints[0].verified, true, bound.body.breakpoints[0].message);
  await continueTo("7");
  assert.equal(await evaluate("sv: " + literal), "01011010");
  assert.equal(await evaluate("sv: " + keyed), "01010001");
  assert.equal(await evaluate("sv: " + named + ".size()"), "0".repeat(31) + "1");
  assert.equal(await evaluate("sv: TOP.keyed_values.exists(32'hx)"), "0".repeat(32));
  assert.equal(session.status().sampleStarts[leaf], "7");
  assert.equal(session.status().sampleStarts[integerLeaf], "7");
  assert(session.status().capabilities.depositSignals.includes(leaf));
  const edited = await session.editSignalWithTarget("deposit", named, "1100", undefined, undefined, "[TOP.name_key][3:0]");
  assert.equal(edited.signal, leaf);
  assert.equal(await evaluate("sv: " + literal), "01011100");
  session.scheduleSignalEdit("deposit", named, "10100110", "[TOP.name_key]", "8000000", undefined);
  session.scheduleSignalEdit("deposit", named, "11111111", "[TOP.name_key]", "10000000", undefined);
  await continueTo("9");
  assert.equal(await evaluate("sv: " + literal), "00000000");
  assert.equal(await evaluate(leaf), "xxxxxxxx");
  assert.equal(await evaluate("sv: " + count), "0".repeat(32));
  assert(!session.status().capabilities.depositSignals.includes(leaf));
  const checkpoint = path.join(root, "deleted key checkpoint");
  await session.saveCheckpoint(checkpoint);
  const restored = await LiveTraceSession.start(program, root, message => log.push(message), undefined, {
    checkpointPath: checkpoint, plusargs: ["+online_assoc"],
  });
  try {
    assert.equal(restored.status().snapshot.values[leaf], "xxxxxxxx");
    assert.equal((await restored.stepSlot()).snapshot.tick, "10");
    assert(log.some(message => message.includes("Skipped scheduled Deposit at tick 10")));
  } finally {
    restored.dispose();
    restored.disposeWaveHistory();
  }
  const capture = path.join(root, "live export.vcd");
  const evidence = await exportLiveCapture(session, capture, AbortSignal.timeout(6000));
  assert.equal(evidence.sampleStarts[leaf], "7");
  const waveform = await fs.readFile(capture, "utf8");
  const declaration = waveform.split("\n").find(line => line.includes(leaf.slice(4)));
  assert(declaration);
  const channel = declaration.split(" ")[3];
  assert(waveform.includes("#8\n") && waveform.includes("b10100110 " + channel + "\n"));
  assert(waveform.includes("bxxxxxxxx " + channel + "\n"));
  await request("reverseContinue");
  assert.equal(session.status().snapshot.tick, "7");
  assert.equal(await evaluate("sv: " + literal), "01011100");
  assert.equal(await evaluate("sv: " + hasString), "0".repeat(31) + "1");
  await request("waveReverseToTime", { timeFs: "5000000" });
  assert(!Object.hasOwn(session.status().snapshot.depositAssociative, leaf));
  assert.equal(await evaluate("sv: " + literal), "00000000");
  await continueTo("7");
  assert.equal(await evaluate("sv: " + literal), "01011010");
});

test("Verilator reads dynamic array and queue sizes and elements through resize and reverse continue", {
  skip: !process.env.WAVE_TEST_VERILATOR_COLLECTION_READS,
  timeout: 15000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-collection-reads-"));
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const watch = async expression => (await request("evaluate", { expression: "sv: " + expression })).body.result;
  const dynamic = "TOP.dynamic_values", queue = "TOP.queue_values";
  const last = dynamic + "[" + dynamic + ".size() - 1]";
  await request("launch", { program: process.env.WAVE_TEST_VERILATOR_COLLECTION_READS, plusargs: ["+collection_reads"],
    stopOnEntry: true, reverseReplay: true, verilatorTree: process.env.WAVE_TEST_VERILATOR_COLLECTION_READ_TREE });
  await request("configurationDone");
  assert.equal(await watch(dynamic + ".size()"), "0".repeat(32));
  assert.equal(await watch(last), "00000000");
  assert.equal(await watch(queue + "[$]"), "00000000");
  assert.equal(await watch(queue + "[3]"), "00000000");
  await assert.rejects(watch(dynamic + ".size(1)"), /SystemVerilog integral expression/);
  await assert.rejects(watch(dynamic + "[$]"), /Signal is not sampled/);
  const conditions = [
    "$tick == 1 && " + dynamic + ".size() == 2 && " + queue + "[$] == 8'h78 && " + last + " == 8'h34",
    "$tick == 3 && " + queue + ".size() == 1 && " + queue + "[1] == 0 && " + dynamic + "[1] == 0",
    "$tick == 5 && " + queue + ".size() == 4 && " + queue + "[$] === 8'hxx && " + queue + "[$-1] == 8'h91 && " + last + " == 8'hcd",
  ];
  const bound = (await request("setFunctionBreakpoints", { breakpoints: [
    { name: "sv: (" + conditions.join(") || (") + ")" },
  ] })).body.breakpoints[0];
  assert.equal(bound.verified, true, bound.message);
  const stop = async tick => {
    await request("continue");
    for (let tries = 0; tries < 200; tries++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused" && status.snapshot.tick === tick) return;
      await delay(10);
    }
    assert.fail("No breakpoint at " + tick);
  };
  await stop("1");
  assert.equal(await watch(queue + "[32'hx]"), "00000000");
  assert.equal(await watch(dynamic + "[-1]"), "00000000");
  assert.equal(await watch(queue + "[$-1]"), "01010110");
  session.scheduleSignalEdit("deposit", queue, "10010110", "[$]", "6000000", undefined);
  await stop("3");
  const absentTrack = (await request("evaluate", { expression: dynamic + "[1]" })).body.result;
  assert.equal(absentTrack, "xxxxxxxx");
  await stop("5");
  assert.equal(await watch(queue + "[3]"), "xxxxxxxx");
  assert.equal(await watch(queue + "[$]"), "xxxxxxxx");
  assert.equal(await watch(queue + "[4]"), "00000000");
  assert.equal(await watch(last + "[7:4]"), "1100");
  const checkpointPath = path.join(root, "grown collection");
  await session.saveCheckpoint(checkpointPath);
  const restored = await LiveTraceSession.start(process.env.WAVE_TEST_VERILATOR_COLLECTION_READS,
    root, () => {}, undefined, { checkpointPath, plusargs: ["+collection_reads"] });
  try {
    assert.equal(restored.status().snapshot.values["TOP.queue_size"], "0".repeat(29) + "100");
    const edited = (await restored.stepSlot()).snapshot;
    assert.equal(edited.values[queue + "[1]"], "10010110");
    assert.equal(edited.values[queue + "[2]"], "10010001");
  } finally {
    restored.dispose();
    restored.disposeWaveHistory();
  }
  await request("reverseContinue");
  assert.equal(session.status().snapshot.tick, "3");
  assert.equal(await watch(dynamic + "[1]"), "00000000");
});

test("Verilator Watch queries unrecorded collection elements at the paused tick", {
  skip: !process.env.WAVE_TEST_VERILATOR_COLLECTION_QUERIES,
  timeout: 15000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-collection-queries-"));
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const watch = async expression => (await request("evaluate", { expression: "sv: " + expression, context: "watch" })).body.result;
  const queue = "TOP.queue_values";
  const dynamic = "TOP.dynamic_values";
  await request("launch", { program: process.env.WAVE_TEST_VERILATOR_COLLECTION_QUERIES,
    plusargs: ["+collection_reads", "+collection_queries"], stopOnEntry: true, reverseReplay: true });
  await request("configurationDone");
  const condition = "sv: $tick == 5 && " + queue + "[$] === 8'hxx && " + dynamic + "[3] === 8'hxx";
  assert.equal((await request("setFunctionBreakpoints", { breakpoints: [{ name: condition }] })).body.breakpoints[0].verified, true);
  await request("continue");
  for (let tries = 0; tries < 200; tries++) {
    if (session.status().state === "paused" && session.status().snapshot.tick === "5") break;
    if (session.status().state === "error") assert.fail(session.status().failure);
    await delay(10);
  }
  const before = session.status();
  assert.equal(before.snapshot.tick, "5");
  assert.equal(before.state, "paused");
  const results = await Promise.all([
    watch(queue + "[$]"), watch(dynamic + "[3]"),
    watch(queue + "[" + dynamic + "[3]][7:4]"),
    watch(queue + "[4]"),
  ]);
  assert.deepEqual(results, ["11100001", "00000011", "1110", "00000000"]);
  const after = session.status();
  assert.equal(after.snapshot, before.snapshot);
  assert(!Object.hasOwn(after.sampleStarts, queue + "[3]"));
  assert(!Object.hasOwn(after.sampleStarts, dynamic + "[3]"));
  assert(!Object.hasOwn((await session.readWavePage(5n, 5n, 1, AbortSignal.timeout(6000))).samples[0].values, queue + "[3]"));
  await request("stepBack");
  assert.equal(session.status().snapshot.tick, "4");
  assert.equal(await watch(queue + "[3]"), "00000000");
});

test("Verilator preserves byte string key identity in watches, edits and replay", {
  skip: !process.env.WAVE_TEST_VERILATOR_BYTE_KEYS,
  timeout: 15000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-byte-keys-"));
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const watch = async expression => (await request("evaluate", { expression })).body.result;
  const named = "TOP.named_values";
  const raw = String.raw`"\377."`;
  const utf8 = '"ÿ."';
  const rawPath = named + String.raw`["\u00ff\u002e"]`;
  const utf8Path = named + String.raw`["\u00c3\u00bf\u002e"]`;
  const lookup = named + "[TOP.name_key]";
  await request("launch", { program: process.env.WAVE_TEST_VERILATOR_BYTE_KEYS, plusargs: ["+byte_keys"],
    stopOnEntry: true, reverseReplay: true });
  await request("configurationDone");
  const condition = "sv: ($tick == 1 && " + lookup + " == 8'h64) || ($tick == 3 && " + lookup +
    " == 8'h18) || ($tick == 5 && " + named + "[" + raw + "] == 8'h29)";
  const bound = (await request("setFunctionBreakpoints", { breakpoints: [{ name: condition }] })).body.breakpoints[0];
  assert.equal(bound.verified, true, bound.message);
  const runTo = async tick => {
    await request("continue");
    for (let tries = 0; tries < 200; tries++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused" && status.snapshot.tick === tick) return;
      await delay(10);
    }
    assert.fail("No breakpoint at " + tick);
  };
  await runTo("1");
  assert.equal(await watch("TOP.name_key"), String.raw`"\u00ff\u002e"`);
  assert.equal(await watch("sv: " + named + "[" + raw + "]"), "01100100");
  assert.equal(await watch("sv: " + named + "[" + utf8 + "]"), "00011000");
  assert.equal(await watch(rawPath), "01100100");
  assert.equal(await watch(utf8Path), "00011000");
  const { signal } = await session.editSignalWithTarget("deposit", named, "1", undefined, undefined, "[TOP.name_key][0]");
  assert.equal(signal, rawPath);
  assert.equal(await watch(rawPath), "01100101");
  assert.equal(await watch(utf8Path), "00011000");
  session.scheduleSignalEdit("deposit", named, "10010101", "[" + raw + "]", "6000000", undefined);
  await runTo("3");
  assert.equal(await watch("TOP.name_key"), String.raw`"\u00c3\u00bf\u002e"`);
  assert.equal(await watch("sv: " + named + ".exists(" + raw + ")"), "0".repeat(32));
  await runTo("5");
  const checkpointPath = path.join(root, "byte key");
  await session.saveCheckpoint(checkpointPath);
  const restored = await LiveTraceSession.start(process.env.WAVE_TEST_VERILATOR_BYTE_KEYS, root, () => {}, undefined,
    { checkpointPath, plusargs: ["+byte_keys"] });
  try {
    assert.equal((await restored.stepSlot()).snapshot.values[rawPath], "10010101");
    assert.equal(restored.status().snapshot.values[utf8Path], "00011000");
  } finally {
    restored.dispose();
    restored.disposeWaveHistory();
  }
  await request("reverseContinue");
  assert.equal(session.status().snapshot.tick, "3");
  assert.equal(await watch("sv: " + lookup), "00011000");
  await request("reverseContinue");
  assert.equal(await watch("sv: " + lookup), "01100101");
});

test("Verilator Watch distinguishes unrecorded associative keys from absent keys", {
  skip: !process.env.WAVE_TEST_VERILATOR_ASSOC_QUERIES,
  timeout: 15000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-assoc-queries-"));
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const watch = async expression => (await request("evaluate", { expression: "sv: " + expression, context: "watch" })).body.result;
  const named = "TOP.named_values", keyed = "TOP.keyed_values";
  const raw = '"\\377."';
  const rawPath = named + '["\\u00ff\\u002e"]';
  const integerPath = keyed + "[-3]";
  const one = "0".repeat(31) + "1", zero = "0".repeat(32);
  const visible = named + '["ÿ."]';
  await request("launch", { program: process.env.WAVE_TEST_VERILATOR_ASSOC_QUERIES,
    plusargs: ["+byte_keys", "+partial_keys"], stopOnEntry: true, reverseReplay: true });
  await request("configurationDone");
  assert.equal(await watch(named + ".exists(" + raw + ")"), zero);
  await assert.rejects(watch(named + ".num()"), /SystemVerilog integral expression/);
  const condition = "sv: ($tick == 1 || $tick == 3 || $tick == 5) && " + named + "[" + raw + "] === 8'hxx";
  const bound = (await request("setFunctionBreakpoints", { breakpoints: [{ name: condition }] })).body.breakpoints[0];
  assert.equal(bound.verified, true, bound.message);
  const stopAt = async tick => {
    await request("continue");
    for (let tries = 0; tries < 200; tries++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused" && status.snapshot.tick === tick) return;
      await delay(10);
    }
    assert.fail("No breakpoint at " + tick);
  };
  const liveValues = () => Promise.all([
    watch(named + "[" + raw + "][7:4]"),
    watch(named + ".exists(" + raw + ")"),
    watch(keyed + "[TOP.key_index]"),
    watch(keyed + ".exists(-3)"),
    watch(named + "[TOP.name_key]"),
    watch(visible),
  ]);
  await stopAt("1");
  assert.deepEqual(await liveValues(), ["0110", one, "10000001", one, "01100100", "00011000"]);
  assert.equal(await watch(named + '.exists("unavailable")'), "x".repeat(32));
  assert.equal(await watch(named + '["unavailable"]'), "xxxxxxxx");
  const before = session.status();
  assert(!Object.hasOwn(before.snapshot.values, rawPath));
  assert(!Object.hasOwn(before.snapshot.values, integerPath));
  assert(!Object.hasOwn(before.sampleStarts, rawPath));
  assert(!Object.hasOwn(before.sampleStarts, integerPath));
  await stopAt("3");
  assert.deepEqual(await liveValues(), ["0000", zero, "00000000", zero, "00011000", "00011000"]);
  await stopAt("5");
  assert.deepEqual(await liveValues(), ["0010", one, "00011001", one, "00101001", "00011000"]);
  await request("reverseContinue");
  assert.equal(session.status().snapshot.tick, "3");
  assert.deepEqual(await liveValues(), ["0000", zero, "00000000", zero, "00011000", "00011000"]);
});

test("Verilator live collection breakpoints query unrecorded operands and verify them during reverse continue", {
  skip: !process.env.WAVE_TEST_VERILATOR_BREAKPOINT_QUERIES,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-breakpoint-queries-"));
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const named = "TOP.named_values";
  const key = '["\\377."]';
  const rawPath = named + '["\\u00ff\\u002e"]';
  const queue = "TOP.queue_values";
  const lookup = named + key;
  const exists = named + '.exists("\\377.")';
  await request("launch", { program: process.env.WAVE_TEST_VERILATOR_BREAKPOINT_QUERIES,
    cwd: root, plusargs: ["+byte_keys", "+partial_keys", "+collection_reads"],
    stopOnEntry: true, reverseReplay: true, replayCheckpointInterval: 1, breakpointCollectionReads: true });
  await request("configurationDone");
  const conditions = [
    "$tick == 1 && " + lookup + " == 8'h64 && TOP.keyed_values[-3] == 8'h81",
    "$tick == 3 && !" + exists + " && " + lookup + " == 0",
    "$tick == 5 && " + lookup + " == 8'h29 && " + queue + "[$] == 8'he1",
  ];
  const breakpoint = (await request("setFunctionBreakpoints", { breakpoints: [
    { name: "sv: (" + conditions.join(") || (") + ")", condition: "sv: " + named + '["ÿ."] == 8\'h18', hitCondition: ">= 1" },
  ] })).body.breakpoints[0];
  assert.equal(breakpoint.verified, true, breakpoint.message);
  const stopAt = async tick => {
    await request("continue");
    for (let tries = 0; tries < 200; tries++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused" && status.snapshot.tick === tick) {
        assert.equal(status.debugHit, breakpoint.id);
        assert(!Object.hasOwn(status.snapshot.values, rawPath));
        return;
      }
      await delay(10);
    }
    assert.fail("No breakpoint at " + tick);
  };
  await stopAt("1");
  await stopAt("3");
  await stopAt("5");
  const original = session;
  const flag = path.join(root, "change-replay-collection-reply");
  await fs.writeFile(flag, "");
  await assert.rejects(request("reverseContinue"), /Replay diverged at a collection operand of the breakpoint at tick 3/);
  assert.equal(session, original);
  assert.equal(session.status().snapshot.tick, "5");
  await fs.unlink(flag);
  const replay = await request("reverseContinue");
  assert.equal(replay.body.tick, "3");
  assert.equal(replay.body.checkpointTick, "2");
  assert.equal((await request("evaluate", { expression: "sv: " + exists })).body.result, "0".repeat(32));
  await stopAt("5");
});

test("Verilator queries saved waveform edge and time conditions and restores simultaneous hits", {
  skip: !process.env.WAVE_TEST_VERILATOR_PROJECT_QUERIES,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-project-queries-"));
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const key = 'TOP.named_values["\\377."]';
  const exists = 'TOP.named_values.exists("\\377.")';
  await fs.writeFile(path.join(root, "saved.waveproj"), JSON.stringify({
    format: "wave-workbench-project", version: 1, waveform: "previous.vcd",
    view: { chosen: [], simulationBreakpoints: [
      { kind: "signal", enabled: true, signal: "TOP.clk", edge: "rising", condition: exists },
      { kind: "absolute", enabled: true, timeFs: "3000000", condition: "!" + exists + " && " + key + " == 0" },
      { kind: "relative", enabled: true, timeFs: "5000000", condition: "TOP.queue_values[$] == 8'he1" },
      { kind: "absolute", enabled: true, timeFs: "4000000", condition: key + " == 8'h29" },
      { kind: "absolute", enabled: true, timeFs: "7000000" },
    ] },
  }));
  await request("launch", { program: process.env.WAVE_TEST_VERILATOR_PROJECT_QUERIES,
    cwd: root, plusargs: ["+byte_keys", "+partial_keys", "+collection_reads"],
    breakpointProject: "saved.waveproj", breakpointCollectionReads: true, reverseReplay: true, replayCheckpointInterval: 1 });
  await request("configurationDone");
  const stopWith = async (command, tick, ids) => {
    let response = await request(command);
    for (let attempts = 0; attempts < 200; attempts++) {
      const stopped = response.events.find(event => event.event === "stopped");
      if (stopped) {
        assert.equal(session.status().snapshot.tick, tick);
        assert.deepEqual(stopped.body.hitBreakpointIds, ids);
        return;
      }
      if (session.status().state === "error") assert.fail(session.status().failure);
      await delay(10);
      response = await request("events");
    }
    assert.fail("No breakpoint at " + tick);
  };
  await stopWith("continue", "1", [1]);
  await stopWith("continue", "3", [2]);
  await stopWith("continue", "5", [3, 1]);
  await stopWith("continue", "7", [5]);
  await stopWith("reverseContinue", "5", [3, 1]);
  const flag = path.join(root, "change-replay-collection-reply");
  const original = session;
  await fs.writeFile(flag, "");
  await assert.rejects(request("reverseContinue"), /Replay diverged at a collection operand of the breakpoint at tick 3/);
  assert.equal(session, original);
  assert.equal(session.status().snapshot.tick, "5");
  await fs.unlink(flag);
  await stopWith("reverseContinue", "3", [2]);
  await stopWith("continue", "5", [3, 1]);
});

test("Verilator keeps periodic project phase, first collection condition and skip state through replay", {
  skip: !process.env.WAVE_TEST_VERILATOR_PERIODIC_PROJECT,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-periodic-project-"));
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const exists = 'TOP.named_values.exists("\\377.")';
  const period = { kind: "relative", enabled: true, repeat: true, timeFs: "3000000" };
  await fs.writeFile(path.join(root, "saved.waveproj"), JSON.stringify({
    format: "wave-workbench-project", version: 1, waveform: "previous.vcd",
    view: { chosen: [], simulationBreakpoints: [
      { ...period, condition: "!" + exists, skip: 1 },
      { ...period, condition: exists },
      { ...period, timeFs: "4000000" },
      { kind: "absolute", enabled: true, timeFs: "1000000" },
    ] },
  }));
  await request("launch", { program: process.env.WAVE_TEST_VERILATOR_PERIODIC_PROJECT,
    cwd: root, plusargs: ["+byte_keys", "+partial_keys"], breakpointProject: "saved.waveproj",
    breakpointCollectionReads: true, reverseReplay: true, replayCheckpointInterval: 1 });
  await request("configurationDone");
  const stopWith = async (command, tick, ids) => {
    let response = await request(command);
    for (let attempts = 0; attempts < 200; attempts++) {
      const stopped = response.events.find(event => event.event === "stopped");
      if (stopped) {
        assert.equal(session.status().snapshot.tick, tick);
        assert.deepEqual(stopped.body.hitBreakpointIds, ids);
        return;
      }
      if (session.status().state === "error") assert.fail(session.status().failure);
      await delay(10);
      response = await request("events");
    }
    assert.fail("No breakpoint at " + tick);
  };
  for (const [tick, id] of [["1", 4], ["4", 3], ["6", 1], ["8", 3], ["9", 1]])
    await stopWith("continue", tick, [id]);
  const flag = path.join(root, "change-replay-collection-reply");
  const original = session;
  await fs.writeFile(flag, "");
  await assert.rejects(request("reverseContinue"), /Replay diverged at a collection operand of the breakpoint at tick 3/);
  assert.equal(session, original);
  assert.equal(session.status().snapshot.tick, "9");
  await fs.unlink(flag);
  for (const [tick, id] of [["8", 3], ["6", 1], ["4", 3], ["1", 4]])
    await stopWith("reverseContinue", tick, [id]);
  await stopWith("continue", "4", [3]);
  await stopWith("continue", "6", [1]);
});

test("Verilator wakes at unsampled project breakpoint ticks and reproduces them during reverse replay", {
  skip: !process.env.WAVE_TEST_VERILATOR_EXACT_PROJECT,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-exact-project-"));
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const exists = 'TOP.named_values.exists("\\377.")';
  const period = { kind: "relative", enabled: true, repeat: true, timeFs: "3000000" };
  await fs.writeFile(path.join(root, "saved.waveproj"), JSON.stringify({
    format: "wave-workbench-project", version: 1, waveform: "previous.vcd",
    view: { chosen: [], simulationBreakpoints: [
      { ...period, condition: exists, skip: 1 },
      { ...period, condition: "!" + exists },
      { ...period, timeFs: "4000000" },
      { kind: "absolute", enabled: true, timeFs: "1000000", condition: "TOP.queue_values.size() == 0" },
    ] },
  }));
  await request("launch", { program: process.env.WAVE_TEST_VERILATOR_EXACT_PROJECT,
    cwd: root, plusargs: ["+byte_keys", "+partial_keys", "+sparse_slots"], breakpointProject: "saved.waveproj",
    breakpointCollectionReads: true, reverseReplay: true, replayCheckpointInterval: 1 });
  await request("configurationDone");
  assert.equal(session.status().capabilities.exactTimeBreakpoints, true);
  const stopWith = async (command, tick, id, ordinaryTick) => {
    let response = await request(command);
    for (let attempts = 0; attempts < 200; attempts++) {
      const stopped = response.events.find(event => event.event === "stopped");
      if (stopped) {
        const snapshot = session.status().snapshot;
        assert.equal(snapshot.tick, tick);
        assert.equal(snapshot.nextEditableTick, ordinaryTick);
        assert.deepEqual(stopped.body.hitBreakpointIds, [id]);
        return;
      }
      if (session.status().state === "error") assert.fail(session.status().failure);
      await delay(10);
      response = await request("events");
    }
    assert.fail("No breakpoint at " + tick);
  };
  await stopWith("continue", "1", 4, "2");
  await stopWith("continue", "4", 3, "6");
  session.scheduleSignalEdit("deposit", "TOP.queue_values", "10100110", "[1]", "6000000", undefined);
  await stopWith("continue", "6", 1, "8");
  assert.equal(session.status().snapshot.values["TOP.queue_values[0]"], "10100110");
  await stopWith("continue", "8", 3, "10");
  await stopWith("continue", "9", 1, "10");
  assert.deepEqual((await session.readWavePage(0n, 9n, 32, AbortSignal.timeout(5000))).samples.map(sample => sample.tick),
    ["0", "1", "2", "3", "4", "6", "8", "9"]);
  const flag = path.join(root, "change-replay-collection-reply");
  const original = session;
  await fs.writeFile(flag, "");
  await assert.rejects(request("reverseContinue"), /Replay diverged at a collection operand of the breakpoint at tick 3/);
  assert.equal(session, original);
  assert.equal(session.status().snapshot.tick, "9");
  await fs.unlink(flag);
  for (const [tick, id, ordinaryTick] of [["8", 3, "10"], ["6", 1, "8"], ["4", 3, "6"], ["1", 4, "2"]])
    await stopWith("reverseContinue", tick, id, ordinaryTick);
  await stopWith("continue", "4", 3, "6");
  await stopWith("continue", "6", 1, "8");
  assert.equal(session.status().snapshot.values["TOP.queue_values[0]"], "01111000");
  await stopWith("continue", "8", 3, "10");
  await stopWith("continue", "9", 1, "10");
});

test("Verilator replays time-slot entry, HDL and timed edits in the original order", {
  skip: !process.env.WAVE_TEST_VERILATOR_SLOT_ENTRY,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-project-slot-entry-"));
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace(previous, next) { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const exists = 'TOP.named_values.exists("\\377.")';
  const periodic = timeFs => ({ kind: "relative", enabled: true, repeat: true, timeFs });
  const absolute = (timeFs, condition) => ({ kind: "absolute", enabled: true, timeFs, condition });
  await fs.writeFile(path.join(root, "saved.waveproj"), JSON.stringify({
    format: "wave-workbench-project", version: 1, waveform: "previous.vcd",
    view: { chosen: [], simulationBreakpoints: [
      { ...periodic("3000000"), condition: exists, skip: 1 },
      { ...periodic("3000000"), condition: "!" + exists },
      periodic("4000000"),
      absolute("1000000"),
      absolute("2000000", "TOP.queue_values.size() == 0"),
      { kind: "signal", signal: "TOP.clk", edge: "rising", enabled: true },
      absolute("6000000", exists),
    ] },
  }));
  await request("launch", { program: process.env.WAVE_TEST_VERILATOR_SLOT_ENTRY, cwd: root,
    plusargs: ["+byte_keys", "+partial_keys", "+sparse_slots", "+slot_entry"], breakpointProject: "saved.waveproj",
    breakpointCollectionReads: true, reverseReplay: true, replayCheckpointInterval: 1 });
  await request("configurationDone");
  assert.equal(session.status().capabilities.timeSlotEntryBreakpoints, true);
  const stopWith = async (command, tick, ids, committed, queueHead) => {
    let response = await request(command);
    for (let attempts = 0; attempts < 200; attempts++) {
      const stopped = response.events.find(event => event.event === "stopped");
      if (stopped) {
        const status = session.status();
        assert.equal(status.snapshot.tick, tick);
        assert.equal(status.timeSlotPaused, tick !== committed);
        assert.equal(session.committedSnapshot().tick, committed);
        assert.deepEqual(stopped.body.hitBreakpointIds, ids);
        assert.equal(status.snapshot.values["TOP.queue_values[0]"], queueHead);
        return;
      }
      if (session.status().state === "error") assert.fail(session.status().failure);
      await delay(10);
      response = await request("events");
    }
    assert.fail("No breakpoint at " + tick);
  };
  await stopWith("continue", "1", [4], "0", "xxxxxxxx");
  await assert.rejects(session.saveCheckpoint(path.join(root, "partial")), /Finish the current simulation slot/);
  await stopWith("continue", "2", [5], "1", "xxxxxxxx");
  await stopWith("continue", "2", [6], "2", "01010110");
  session.scheduleSignalEdit("deposit", "TOP.queue_values", "10100110", "[1]", "6000000", undefined);
  await stopWith("continue", "4", [3], "3", "01010110");
  await stopWith("continue", "6", [1, 7], "4", "01010110");
  assert.equal(session.status().snapshot.values["TOP.queue_values[1]"], "01111000");
  await stopWith("continue", "6", [6], "6", "10100110");
  await stopWith("continue", "8", [3], "6", "10100110");
  await stopWith("continue", "9", [1], "8", "10100110");
  const flag = path.join(root, "change-replay-collection-reply");
  const original = session;
  await fs.writeFile(flag, "");
  await assert.rejects(request("reverseContinue"), /Replay diverged at a collection operand of the breakpoint at tick 3/);
  assert.equal(session, original);
  assert.equal(session.status().snapshot.tick, "9");
  await fs.unlink(flag);
  await stopWith("reverseContinue", "8", [3], "6", "10100110");
  await stopWith("reverseContinue", "6", [6], "6", "10100110");
  await stopWith("reverseContinue", "6", [1, 7], "4", "01010110");
  await stopWith("continue", "6", [6], "6", "10100110");
  await stopWith("reverseContinue", "6", [1, 7], "4", "01010110");
  await stopWith("reverseContinue", "4", [3], "3", "01010110");
  await stopWith("reverseContinue", "2", [6], "2", "01010110");
  await stopWith("reverseContinue", "2", [5], "1", "xxxxxxxx");
  await stopWith("reverseContinue", "1", [4], "0", "xxxxxxxx");
  await stopWith("stepBack", "0", undefined, "0", "xxxxxxxx");
  await stopWith("continue", "1", [4], "0", "xxxxxxxx");
  await stopWith("continue", "2", [5], "1", "xxxxxxxx");
  await stopWith("continue", "2", [6], "2", "01010110");
  await stopWith("continue", "4", [3], "3", "01010110");
  await stopWith("continue", "6", [1, 7], "4", "01010110");
  await stopWith("continue", "6", [6], "6", "01111000");
});

test("Verilator checkpoints retain wave-project time breakpoint phase and decisions across launches", {
  skip: !process.env.WAVE_TEST_VERILATOR_SLOT_ENTRY,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-time-checkpoint-"));
  const filename = path.join(root, "saved.waveproj");
  let session;
  let debug;
  const close = () => {
    debug?.dispose();
    session?.disposeWaveHistory();
  };
  t.after(async () => {
    close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const open = async (checkpointPath, persistReplayHistory = false) => {
    close();
    debug = new AutomationDebugger({
      root, active: () => session,
      start: async (...args) => session = await LiveTraceSession.start(...args),
      replace(previous, next) { assert.equal(previous, session); session = next; },
      stop: value => value.dispose(),
    });
    await request("launch", { program: process.env.WAVE_TEST_VERILATOR_SLOT_ENTRY, cwd: root,
      plusargs: ["+byte_keys", "+partial_keys", "+sparse_slots", "+slot_entry"], breakpointProject: "saved.waveproj",
      breakpointCollectionReads: true, reverseReplay: true, replayCheckpointInterval: 1, checkpointPath,
      persistReplayHistory });
    await request("configurationDone");
  };
  const relative = (timeFs, repeat) => ({ enabled: true, kind: "relative", timeFs, repeat });
  const exists = 'TOP.named_values.exists("\\377.")';
  const project = {
    format: "wave-workbench-project", version: 1, waveform: "previous.vcd",
    view: { chosen: [], simulationBreakpoints: [
      { ...relative("3000000", true), condition: exists, skip: 2 },
      { ...relative("3000000", true), condition: "!" + exists },
      relative("4000000", true),
      relative("1000000"),
      relative("5000000"),
    ] },
  };
  await fs.writeFile(filename, JSON.stringify(project));
  const stop = async (command, tick, ids, entry = true) => {
    let response = await request(command);
    for (let attempts = 0; attempts < 200; attempts++) {
      const stopped = response.events.find(event => event.event === "stopped");
      if (stopped) {
        assert.deepEqual(stopped.body.hitBreakpointIds, ids);
        assert.equal(session.status().snapshot.tick, tick);
        assert.equal(session.status().timeSlotPaused, entry);
        return;
      }
      if (session.status().state === "error") assert.fail(session.status().failure);
      await delay(10);
      response = await request("events");
    }
    assert.fail("No breakpoint at " + tick);
  };
  await open();
  await stop("continue", "1", [4]);
  await stop("continue", "4", [3]);
  await stop("next", "4", undefined, false);
  await request("waveSaveCheckpoint", { path: "first.wwcheckpoint" });
  const state = path.join(root, "first.wwcheckpoint", "checkpoint.json");
  const manifest = JSON.parse(await fs.readFile(state, "utf8"));
  assert.equal(manifest.projectTimeBreakpoints[0].remainingSkip, 1);
  assert.equal(manifest.projectTimeBreakpoints[0].firstPeriodAccepted, true);
  assert.equal(manifest.projectTimeBreakpoints[1].firstPeriodAccepted, false);
  assert.equal(manifest.projectTimeBreakpoints[3].consumed, true);
  assert.equal(manifest.projectTimeBreakpoints[4].consumed, false);
  await open("first.wwcheckpoint");
  assert.equal(session.status().snapshot.tick, "4");
  await stop("continue", "5", [5]);
  await stop("continue", "8", [3]);
  await stop("continue", "9", [1]);
  await stop("reverseContinue", "8", [3]);
  await stop("continue", "9", [1]);
  await stop("next", "9", undefined, false);
  await request("waveSaveCheckpoint", { path: "second.wwcheckpoint" });
  await open("second.wwcheckpoint");
  await stop("continue", "12", [1, 3]);
  await open(undefined, true);
  await stop("continue", "1", [4]);
  await stop("continue", "4", [3]);
  await stop("continue", "5", [5]);
  await stop("continue", "8", [3]);
  await stop("continue", "9", [1]);
  await stop("next", "9", undefined, false);
  await request("waveSaveCheckpoint", { path: "history.wwcheckpoint" });
  await open("history.wwcheckpoint", true);
  assert.equal(session.waveUpdate().firstTick, "0");
  const flag = path.join(root, "change-replay-collection-reply");
  await fs.writeFile(flag, "");
  await assert.rejects(request("reverseContinue"), /Replay diverged at a collection operand of the breakpoint at tick 3/);
  await fs.unlink(flag);
  await stop("reverseContinue", "9", [1]);
  await stop("reverseContinue", "8", [3]);
  await stop("reverseContinue", "5", [5]);
  await stop("reverseContinue", "4", [3]);
  await stop("reverseContinue", "1", [4]);
  await stop("continue", "4", [3]);
  await stop("continue", "5", [5]);
  await stop("continue", "8", [3]);
  await stop("continue", "9", [1]);
  // A different definition uses the restored tick as its new relative origin.
  project.view.simulationBreakpoints[3].timeFs = "3000000";
  await fs.writeFile(filename, JSON.stringify(project));
  await open("first.wwcheckpoint");
  await stop("continue", "5", [5]);
  await stop("continue", "7", [4]);
  const corrupted = structuredClone(manifest);
  corrupted.projectTimeBreakpoints[0].remainingSkip = -1;
  await fs.writeFile(state, JSON.stringify(corrupted));
  await assert.rejects(open("first.wwcheckpoint"), /Invalid live checkpoint manifest/);
  delete manifest.projectTimeBreakpoints;
  await fs.writeFile(state, JSON.stringify(manifest));
  await open("first.wwcheckpoint");
  await stop("continue", "7", [2, 4]);
});

test("Verilator restores a time-slot entry checkpoint before executing HDL and pending edits", {
  skip: !process.env.WAVE_TEST_VERILATOR_ENTRY_CHECKPOINT,
  timeout: 20000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-slot-entry-checkpoint-"));
  let session;
  let debug;
  const close = () => {
    debug?.dispose();
    session?.disposeWaveHistory();
  };
  t.after(async () => {
    close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(6000));
  const open = async checkpointPath => {
    close();
    debug = new AutomationDebugger({
      root, active: () => session,
      start: async (...args) => session = await LiveTraceSession.start(...args),
      replace(previous, next) { assert.equal(previous, session); session = next; },
      stop: value => value.dispose(),
    });
    await request("launch", { program: process.env.WAVE_TEST_VERILATOR_ENTRY_CHECKPOINT, cwd: root,
      plusargs: ["+byte_keys", "+partial_keys", "+sparse_slots", "+slot_entry", "+entry_checkpoints"],
      breakpointProject: "saved.waveproj", breakpointCollectionReads: true, reverseReplay: true, checkpointPath });
    await request("configurationDone");
  };
  const exists = 'TOP.named_values.exists("\\377.")';
  const period = timeFs => ({ kind: "relative", enabled: true, repeat: true, timeFs });
  const absolute = (timeFs, condition) => ({ kind: "absolute", enabled: true, timeFs, condition });
  await fs.writeFile(path.join(root, "saved.waveproj"), JSON.stringify({
    format: "wave-workbench-project", version: 1, waveform: "previous.vcd",
    view: { chosen: [], simulationBreakpoints: [
      { ...period("3000000"), condition: exists, skip: 1 },
      period("4000000"),
      absolute("2000000", "TOP.queue_values.size() == 0"),
      absolute("6000000", exists),
    ] },
  }));
  const stop = async (command, tick, ids, committed) => {
    let response = await request(command);
    for (let attempts = 0; attempts < 200; attempts++) {
      const stopped = response.events.find(event => event.event === "stopped");
      if (stopped) {
        assert.deepEqual(stopped.body.hitBreakpointIds, ids);
        assert.equal(session.status().snapshot.tick, tick);
        assert.equal(session.committedSnapshot().tick, committed);
        assert.equal(session.status().timeSlotPaused, tick !== committed);
        return;
      }
      if (session.status().state === "error") assert.fail(session.status().failure);
      await delay(10);
      response = await request("events");
    }
    assert.fail("No stop at " + tick);
  };
  await open();
  await stop("continue", "2", [3], "0");
  await stop("next", "2", undefined, "2");
  session.scheduleSignalEdit("deposit", "TOP.queue_values", "10100110", "[1]", "6000000", undefined);
  await stop("continue", "4", [2], "3");
  await stop("continue", "6", [1, 4], "4");
  const before = session.status().snapshot.values;
  assert.equal((await request("waveSaveCheckpoint", { path: "entry.wwcheckpoint" })).body.tick, "6");
  assert.equal(session.status().timeSlotPaused, true);
  assert.deepEqual(session.status().snapshot.values, before);
  const file = path.join(root, "entry.wwcheckpoint", "checkpoint.json");
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(manifest.tick, "4");
  assert.equal(manifest.timeSlotEntry.tick, "6");
  assert.equal(manifest.scheduledEdits[0].tick, "6");
  await open("entry.wwcheckpoint");
  assert.equal(session.status().timeSlotPaused, true);
  assert.equal(session.status().snapshot.tick, "6");
  assert.deepEqual(session.status().snapshot.values, before);
  assert.equal((await request("evaluate", { expression: "sv: " + exists })).body.result, "0".repeat(31) + "1");
  await stop("next", "6", undefined, "6");
  assert.equal(session.status().snapshot.values["TOP.queue_values[0]"], "10100110");
  await stop("stepBack", "6", undefined, "4");
  assert.deepEqual(session.status().snapshot.values, before);
  await stop("next", "6", undefined, "6");
  assert.equal(session.status().snapshot.values["TOP.queue_values[0]"], "10100110");
  await stop("continue", "8", [2], "6");
  await stop("continue", "9", [1], "8");
  assert.equal((await request("waveSaveCheckpoint", { path: "idle.wwcheckpoint" })).body.tick, "9");
  await open("idle.wwcheckpoint");
  assert.equal(session.status().snapshot.tick, "9");
  assert.equal(session.committedSnapshot().tick, "8");
  await stop("next", "9", undefined, "9");
  await stop("continue", "12", [1, 2], "10");
  manifest.timeSlotEntry.sampleSha256 = "0".repeat(64);
  await fs.writeFile(file, JSON.stringify(manifest));
  await assert.rejects(open("entry.wwcheckpoint"), /restored time-slot entry sample differs/);
});

test("Verilator DAP restores an OpenTitan arbiter checkpoint in a new process", {
  skip: !process.env.WAVE_TEST_VERILATOR_CHECKPOINT,
}, async (t) => {
  const { LiveDebugAdapter } = require("../dist/live-debug");
  const executable = path.resolve(process.env.WAVE_TEST_VERILATOR_CHECKPOINT);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-checkpoint-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const contents = "0 0 15 15 15 15 15 15 7 7 15 15 15 15\n";
  await fs.writeFile(path.join(root, "requests.txt"), contents);
  const checkpoint = path.join(root, "saved state.wwcheckpoint");
  const launch = { program: executable, cwd: root, backend: "harness", stimulusFiles: ["requests.txt"] };
  async function open(args) {
    let session;
    let seq = 0;
    const messages = [];
    class EventEmitter {
      event() {}
      fire(message) { messages.push(message); }
      dispose() {}
    }
    const adapter = new LiveDebugAdapter({ EventEmitter }, {
      root,
      start: async (...settings) => session = await LiveTraceSession.start(...settings),
      replace: (previous, next) => {
        assert.equal(previous, session);
        session = next;
      },
      stop: value => value.dispose(),
      release() {},
    });
    t.after(() => {
      adapter.dispose();
      session?.disposeWaveHistory();
    });
    async function waitFor(match) {
      for (let retry = 0; retry < 500; retry++) {
        const result = messages.find(match);
        if (result) return result;
        await delay(10);
      }
      assert.fail("The debug adapter did not respond.");
    }
    const request = async (command, arguments_, expectedError) => {
      const id = ++seq;
      adapter.handleMessage({ type: "request", seq: id, command, arguments: arguments_ });
      const reply = await waitFor(message => message.request_seq === id);
      if (expectedError) {
        assert.equal(reply.success, false);
        assert.match(reply.message, expectedError);
        return;
      }
      assert.equal(reply.success, true, reply.message);
      return reply.body;
    };
    await request("launch", args);
    await request("configurationDone");
    return {
      request,
      get session() { return session; },
      messages,
      async stepTo(tick) {
        const prior = messages.at(-1)?.seq ?? 0;
        await request("next");
        return this.waitStop(tick, prior);
      },
      async waitStop(tick, prior) {
        await waitFor(message => message.seq > prior && message.event === "stopped" &&
          message.body.description.includes(tick + " × "));
        assert.equal(session.status().snapshot.tick, tick);
        return session.status().snapshot.values;
      },
    };
  }
  const first = await open(launch);
  for (let tick = 1; tick <= 5; tick++) await first.stepTo(String(tick));
  const atSave = first.session.status().snapshot.values;
  const saved = await first.request("waveSaveCheckpoint", { path: checkpoint });
  assert.deepEqual(saved, { path: checkpoint, tick: "5", scale: "1ns" });
  await assert.rejects(first.session.saveCheckpoint(checkpoint), { code: "EEXIST" });
  const suffix = [];
  for (let tick = 6; tick <= 11; tick++) suffix.push(await first.stepTo(String(tick)));
  await first.request("disconnect");

  const resume = { workingDirectory: root, stimulusFiles: ["requests.txt"], checkpointPath: checkpoint };
  await fs.writeFile(path.join(root, "requests.txt"), "0 0 15 15 15 0\n");
  await assert.rejects(LiveTraceSession.start(executable, root, () => {}, undefined, resume), /same executable/);
  await fs.writeFile(path.join(root, "requests.txt"), contents);
  const second = await open({ ...launch, checkpointPath: checkpoint });
  assert.notEqual(second.session.id, first.session.id);
  assert.equal(second.session.waveUpdate().firstTick, "5");
  assert.equal(second.session.status().snapshot.restoredCheckpoint, true);
  assert.deepEqual(second.session.status().snapshot.values, atSave);
  for (let tick = 6; tick <= 11; tick++) assert.deepEqual(await second.stepTo(String(tick)), suffix[tick - 6]);
  assert.deepEqual(suffix.map(sample => sample["TOP.gnt_o"]), ["0000", "1000", "0001", "0010", "0010", "0100"]);
  await second.request("disconnect");

  const breakpointProject = path.join(root, "previous.waveproj");
  await fs.writeFile(breakpointProject, JSON.stringify({
    format: "wave-workbench-project", version: 1, waveform: "previous.vcd",
    view: { chosen: [], simulationBreakpoints: [3, 7].map(ns => ({
      kind: "absolute", enabled: true, timeFs: String(ns * 1000000),
    })) },
  }));
  const fromProject = await open({ ...launch, checkpointPath: checkpoint, breakpointProject, stopOnEntry: false });
  assert.ok(!fromProject.messages.some(message =>
    message.event === "stopped" && message.body.description.includes("5 × ")),
  "The expired 3 ns breakpoint must not fire at the 5 ns restore location.");
  assert.deepEqual(await fromProject.waitStop("7", 0), suffix[1]);
  assert.deepEqual(fromProject.messages.filter(message => message.event === "stopped").map(message => [
    message.body.reason, message.body.hitBreakpointIds,
  ]), [["breakpoint", [2]]]);
  await fromProject.request("disconnect");

  if (first.session.status().capabilities.depositSignals.includes("TOP.req_i")) {
    const edit = await open(launch);
    const initial = path.join(root, "before deposit.wwcheckpoint");
    await edit.request("waveSaveCheckpoint", { path: initial });
    const signal = "TOP.req_i";
    const deposit = (value, tick) => edit.request("waveDepositSignal", {
      sessionId: edit.session.id, signal, value, tick,
    });
    await edit.stepTo("1");
    await edit.request("waveDepositSignal", { sessionId: edit.session.id, signal, value: "1001", tick: "0" }, /simulation moved/);
    await deposit("1001", "1");
    const between = path.join(root, "between deposits.wwcheckpoint");
    await edit.request("waveSaveCheckpoint", { path: between });
    assert.deepEqual(await deposit("0110", "1"), { tick: "1", value: "0110" });
    assert.equal((await edit.request("evaluate", { expression: signal })).result, "0110");
    const after = path.join(root, "after deposit.wwcheckpoint");
    await edit.request("waveSaveCheckpoint", { path: after });
    assert.equal((await edit.stepTo("2"))[signal], "1111");
    for (const checkpoint of [initial, between, after]) {
      const candidate = await edit.session.replayFrom(checkpoint, 1n, AbortSignal.timeout(5000));
      try {
        assert.equal(candidate.status().snapshot.values[signal], "0110");
      } finally {
        candidate.dispose();
        candidate.disposeWaveHistory();
      }
    }
    const manifestPath = path.join(after, "checkpoint.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    manifest.depositCount = manifest.signalEditCount;
    delete manifest.signalEditCount;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await edit.request("disconnect");
    const restored = await open({ ...launch, checkpointPath: after });
    assert.equal((await restored.request("evaluate", { expression: signal })).result, "0110");
    assert.equal(restored.session.status().capabilities.signalEditCount, 2);
    await restored.request("disconnect");
  }

  const forcePrograms = [process.env.WAVE_TEST_VERILATOR_FORCE, process.env.WAVE_TEST_VERILATOR_FORCE_CHECKPOINT];
  for (const [index, program] of forcePrograms.entries()) {
    if (!program) continue;
    const edit = await open({ ...launch, program });
    const signal = "TOP.req_i";
    const canSave = index === 1;
    assert.equal(edit.session.status().capabilities.persistentCheckpoints, canSave);
    assert.deepEqual(edit.session.status().capabilities.forceSignals, [signal]);
    const apply = (mode, value, extra, expectedError) => edit.request("waveEditLiveSignal", {
      sessionId: edit.session.id, signal, mode, value, ...extra,
    }, expectedError);
    const save = async label => {
      if (!canSave) return;
      const checkpoint = path.join(root, label + ".wwcheckpoint");
      await edit.request("waveSaveCheckpoint", { path: checkpoint });
      return checkpoint;
    };
    const before = await save("before force");
    await edit.stepTo("1");
    assert.deepEqual(await apply("force", "1000", { tick: "1", editCount: 0 }), {
      tick: "1", value: "1000", forced: true,
    });
    assert.deepEqual(edit.session.status().capabilities.forcedSignals, [signal]);
    assert.equal((await edit.stepTo("2"))[signal], "1000");
    const active = await save("active force");
    await apply("force", "0100", { tick: "2", editCount: 0 }, /signal was edited/);
    await apply("deposit", "1010", {}, /Release the signal/);
    await apply("force", "z100", {}, /binary digits/);
    assert.equal(edit.session.status().snapshot.values[signal], "1000");
    assert.deepEqual(await apply("force", "0100", { tick: "2", editCount: 1 }), {
      tick: "2", value: "0100", forced: true,
    });
    assert.equal((await edit.stepTo("3"))[signal], "0100");
    assert.deepEqual(await apply("release", undefined, { tick: "3", editCount: 2 }), {
      tick: "3", value: "1111", forced: false,
    });
    await apply("release", undefined, {}, /no active live force/);
    await apply("deposit", "0010", { tick: "3", editCount: 3 });
    const last = await save("after force and deposit");
    const retainsNetDeposit = edit.session.status().capabilities.depositRanges[signal] !== undefined;
    assert.equal((await edit.stepTo("4"))[signal], retainsNetDeposit ? "0010" : "1111");
    if (canSave) {
      for (const [checkpoint, tick, value, expectedActive] of [
        [before, 2n, "0100", [signal]], [active, 2n, "0100", [signal]],
        [active, 3n, "0010", []], [last, 3n, "0010", []],
      ]) {
        const candidate = await edit.session.replayFrom(checkpoint, tick, AbortSignal.timeout(5000));
        try {
          const { snapshot, capabilities } = candidate.status();
          assert.equal(snapshot.values[signal], value);
          assert.deepEqual(capabilities.forcedSignals, expectedActive);
        } finally {
          candidate.dispose();
          candidate.disposeWaveHistory();
        }
      }
      const restored = await open({ ...launch, program, checkpointPath: active });
      assert.equal(restored.session.status().snapshot.values[signal], "1000");
      assert.deepEqual(restored.session.status().capabilities.forcedSignals, [signal]);
      assert.equal((await restored.stepTo("3"))[signal], "1000");
      await restored.request("disconnect");
    }
    await edit.request("disconnect");

    const slices = await open({ ...launch, program });
    if (!slices.session.status().capabilities.forceRanges[signal]) {
      await slices.request("disconnect");
      continue;
    }
    assert.deepEqual(slices.session.status().capabilities.forceRanges, { [signal]: [3, 0] });
    const select = (mode, selection, value, expectedError) => slices.request("waveEditLiveSignal", {
      sessionId: slices.session.id, signal, mode, select: selection, value,
    }, expectedError);
    const forceMask = () => slices.session.status().capabilities.forceMasks[signal];
    await slices.stepTo("1");
    await select("force", "[2:3]", "10", /declaration order/);
    await select("force", "[4]", "1", /declared range/);
    await select("force", "[3:2]", "1", /binary digits/);
    assert.equal(forceMask(), "0000");
    assert.deepEqual(await select("force", "[3:2]", "10"), {
      tick: "1", value: "1000", forced: true,
    });
    assert.equal(forceMask(), "1100");
    assert.equal((await slices.stepTo("2"))[signal], "1011");
    const partial = path.join(root, "partially forced.wwcheckpoint");
    if (canSave) await slices.request("waveSaveCheckpoint", { path: partial });
    assert.equal((await select("force", "[2:1]", "00")).value, "1001");
    assert.equal(forceMask(), "1110");
    assert.equal((await select("release", "[2]")).value, "1101");
    assert.equal(forceMask(), "1010");
    await select("release", "[2]", undefined, /no active live force/);
    assert.deepEqual(await select("release", "[2:1]"), {
      tick: "2", value: "1111", forced: true,
    });
    assert.equal(forceMask(), "1000");
    assert.equal((await slices.stepTo("3"))[signal], "1111");
    if (canSave) {
      const candidate = await slices.session.replayFrom(partial, 2n, AbortSignal.timeout(5000));
      try {
        assert.equal(candidate.status().snapshot.values[signal], "1111");
        assert.equal(candidate.status().capabilities.forceMasks[signal], "1000");
      } finally {
        candidate.dispose();
        candidate.disposeWaveHistory();
      }
      const restored = await open({ ...launch, program, checkpointPath: partial });
      assert.equal(restored.session.status().capabilities.forceMasks[signal], "1100");
      assert.equal((await restored.stepTo("3"))[signal], "1011");
      await restored.request("disconnect");
    }
    assert.deepEqual(await select("release"), { tick: "3", value: "1111", forced: false });
    assert.equal(forceMask(), "0000");
    await slices.request("disconnect");
  }

  const netRun = path.join(root, "net driver");
  await fs.mkdir(netRun);
  await fs.writeFile(path.join(netRun, "requests.txt"), "0 0 15 15 11 10 10 8 7 7 15 15 15 15\n");
  for (const [index, program] of [executable, ...forcePrograms].entries()) {
    if (!program) continue;
    const net = await open({ ...launch, cwd: netRun, program });
    const signal = "TOP.req_i";
    const { depositRanges, persistentCheckpoints, forceSignals } = net.session.status().capabilities;
    if (!depositRanges[signal]) {
      await net.request("disconnect");
      continue;
    }
    assert.deepEqual(depositRanges[signal], [3, 0]);
    const edit = (mode, select, value, expectedError) => net.request("waveEditLiveSignal", {
      sessionId: net.session.id, signal, mode, select, value,
    }, expectedError);
    const before = path.join(root, "before slice deposit " + index);
    const between = path.join(root, "between slice deposits " + index);
    if (persistentCheckpoints) await net.request("waveSaveCheckpoint", { path: before });
    await net.stepTo("1");
    assert.equal((await net.stepTo("2"))[signal], "1111");
    if (forceSignals.includes(signal)) {
      await edit("force", "[3]", "1");
      await edit("deposit", "[3:2]", "00", /Release the signal or selected bits/);
    }
    await edit("deposit", "[1:2]", "00", /declaration order/);
    await edit("deposit", "[2:1]", "0", /binary digits/);
    assert.equal((await edit("deposit", "[2:1]", "00")).value, "1001");
    if (persistentCheckpoints) await net.request("waveSaveCheckpoint", { path: between });
    assert.equal((await edit("deposit", "[0]", "0")).value, "1000");
    assert.equal((await net.stepTo("3"))[signal], "1000");
    assert.equal((await net.stepTo("4"))[signal], "1011");
    if (persistentCheckpoints) {
      for (const point of [before, between]) {
        const candidate = await net.session.replayFrom(point, 3n, AbortSignal.timeout(5000));
        try {
          assert.equal(candidate.status().snapshot.values[signal], "1000");
          if (forceSignals.includes(signal)) assert.equal(candidate.status().capabilities.forceMasks[signal], "1000");
        } finally {
          candidate.dispose();
          candidate.disposeWaveHistory();
        }
      }
      const restored = await open({ ...launch, cwd: netRun, program, checkpointPath: between });
      assert.equal(restored.session.status().snapshot.values[signal], "1001");
      assert.equal((await restored.stepTo("3"))[signal], "1001");
      assert.equal((await restored.stepTo("4"))[signal], "1011");
      await restored.request("disconnect");
    }
    await net.request("disconnect");
  }

  for (const [index, program] of forcePrograms.entries()) {
    if (!program) continue;
    const timed = await open({ ...launch, cwd: netRun, program });
    if (!timed.session.status().capabilities.timedSignalEdits) {
      await timed.request("disconnect");
      continue;
    }
    const signal = "TOP.req_i";
    const schedule = (args, expectedError) => timed.request("waveScheduleLiveSignalEdit", {
      sessionId: timed.session.id, signal, ...args,
    }, expectedError);
    const save = timed.session.status().capabilities.persistentCheckpoints;
    const initial = path.join(root, "before timed force " + index);
    const armed = path.join(root, "after scheduling " + index);
    if (save) await timed.request("waveSaveCheckpoint", { path: initial });
    await timed.stepTo("1");
    await schedule({ mode: "force", value: "0", select: "[3]", timeFs: "3000001" }, /between simulation ticks/);
    await schedule({ mode: "force", value: "0", select: "[3]", timeFs: "1000000" }, /future simulation tick/);
    await schedule({ mode: "force", value: "0", select: "[3]", timeFs: "4000000", releaseFs: "3000000" },
      /Release after Force/);
    const { edits } = await schedule({ mode: "force", value: "0", select: "[3]", timeFs: "+2000000", releaseFs: "5000000" });
    assert.deepEqual(edits.map(({ mode, tick }) => [mode, tick]), [["force", "3"], ["release", "5"]]);
    await schedule({ mode: "deposit", value: "00", select: "[2:1]", timeFs: "4000000" });
    if (save) await timed.request("waveSaveCheckpoint", { path: armed });
    const samples = [];
    for (let tick = 2; tick <= 6; tick++) {
      const values = await timed.stepTo(String(tick));
      samples.push([values[signal], values["TOP.gnt_o"]]);
      if (tick === 5) await schedule({ mode: "force", value: "0", select: "[3]", timeFs: "7000000" });
    }
    assert.deepEqual(samples, [
      ["1111", "0001"], ["0111", "0010"], ["0011", "0010"], ["1010", "1000"], ["1010", "0000"],
    ]);
    if (save) {
      for (const point of [initial, armed]) {
        const branch = await timed.session.replayFrom(point, 4n, AbortSignal.timeout(5000));
        try {
          assert.equal(branch.status().snapshot.values[signal], "0011");
          assert.equal(branch.status().capabilities.forceMasks[signal], "1000");
          assert.deepEqual(branch.status().capabilities.pendingSignalEdits.map(edit => edit.tick), ["5"]);
          assert.equal((await branch.stepSlot()).snapshot.values[signal], "1010");
          assert.equal(branch.status().capabilities.forceMasks[signal], "0000");
        } finally {
          branch.dispose();
          branch.disposeWaveHistory();
        }
      }
      const resumed = await open({ ...launch, cwd: netRun, program, checkpointPath: armed });
      for (let tick = 2; tick <= 6; tick++) {
        const values = await resumed.stepTo(String(tick));
        assert.deepEqual([values[signal], values["TOP.gnt_o"]], samples[tick - 2]);
      }
      await resumed.request("disconnect");
    }
    await timed.request("disconnect");
  }

  for (const [index, program] of forcePrograms.entries()) {
    if (!program) continue;
    const clock = await open({ ...launch, cwd: netRun, program });
    if (!clock.session.status().capabilities.timedSignalEdits) {
      await clock.request("disconnect");
      continue;
    }
    const schedule = (args, expectedError) => clock.request("waveScheduleLiveSignalEdit", {
      signal: "TOP.req_i", sessionId: clock.session.id, ...args,
    }, expectedError);
    await clock.stepTo("1");
    const clk = { periodFs: "3000000", highFs: "2000000", startValue: "0" };
    await schedule({ mode: "force", select: "[3]", timeFs: "2000000",
      clock: { ...clk, highFs: "3000001" } }, /between simulation ticks/);
    await schedule({ mode: "deposit", select: "[2:1]", timeFs: "3000000", value: "00",
      points: [{ timeFs: "4000000", value: "10" }], repeatFs: "1000000" }, /repeat period/);
    const { edits } = await schedule({ mode: "force", select: "[3]", timeFs: "+1000000", releaseFs: "9000000", clock: clk });
    assert.deepEqual(edits.map(({ tick, mode, repeatTicks }) => [tick, mode, repeatTicks]), [
      ["2", "force", "3"], ["3", "force", "3"], ["9", "release", undefined],
    ]);
    const seen = [];
    const pathToState = path.join(root, "active repeated clock " + index);
    const canSave = clock.session.status().capabilities.persistentCheckpoints;
    for (let tick = 2; tick <= 10; tick++) {
      const s = await clock.stepTo(String(tick));
      seen.push([s["TOP.req_i"], s["TOP.gnt_o"]]);
      if (tick === 6 && canSave) await clock.request("waveSaveCheckpoint", { path: pathToState });
    }
    assert.deepEqual(seen, [
      ["0111", "0001"], ["1111", "0010"], ["1011", "0010"], ["0010", "0010"], ["1010", "0000"],
      ["1000", "1000"], ["0111", "0001"], ["0111", "0010"], ["1111", "0010"],
    ]);
    if (canSave) {
      const resume = await open({ ...launch, cwd: netRun, program, checkpointPath: pathToState });
      assert.deepEqual(resume.session.status().capabilities.pendingSignalEdits.map(edit => edit.tick), ["8", "9"]);
      const candidate = await clock.session.replayFrom(pathToState, 8n, AbortSignal.timeout(5000));
      try {
        assert.equal(candidate.status().snapshot.values["TOP.req_i"], "0111");
        assert.equal(candidate.status().capabilities.forceMasks["TOP.req_i"], "1000");
        await candidate.stepSlot();
        assert.equal(candidate.status().capabilities.forceMasks["TOP.req_i"], "0000");
      } finally {
        candidate.dispose();
        candidate.disposeWaveHistory();
      }
      for (let tick = 7; tick <= 10; tick++) {
        const s = await resume.stepTo(String(tick));
        assert.deepEqual([s["TOP.req_i"], s["TOP.gnt_o"]], seen[tick - 2]);
      }
      await resume.request("disconnect");
    }
    await clock.request("disconnect");

    const wave = await open({ ...launch, cwd: netRun, program });
    await wave.stepTo("1");
    await wave.request("waveScheduleLiveSignalEdit", {
      sessionId: wave.session.id, signal: "TOP.req_i", mode: "deposit", select: "[2:1]",
      timeFs: "+2000000", value: "00", points: [{ value: "10", timeFs: "4000000" }],
      repeatFs: "3000000", releaseFs: "9000000",
    });
    for (const [offset, expected] of ["1111", "1001", "1011", "1010", "1000", "1000", "0111", "0111", "1111"].entries())
      assert.equal((await wave.stepTo(String(offset + 2)))["TOP.req_i"], expected);
    await wave.request("disconnect");
  }

  for (const [index, program] of forcePrograms.entries()) {
    if (!program) continue;
    const run = await open({ ...launch, cwd: netRun, program });
    if (!run.session.status().capabilities.timedSignalEdits) {
      await run.request("disconnect");
      continue;
    }
    const signal = "TOP.req_i";
    const canSave = run.session.status().capabilities.persistentCheckpoints;
    const initial = path.join(root, "after scheduling plans " + index);
    const old = path.join(root, "before plan cancellation " + index);
    const after = path.join(root, "after plan cancellation " + index);
    const list = () => run.request("waveListLiveSignalPlans");
    const schedule = args => run.request("waveScheduleLiveSignalEdit", { sessionId: run.session.id, signal, ...args });
    const cancel = async (pause, id, release, error) => run.request("waveCancelLiveSignalPlan", {
      sessionId: pause.sessionId, tick: pause.tick, editCount: pause.editCount, id, release,
    }, error);
    await run.stepTo("1");
    await schedule({ mode: "force", select: "[3]", timeFs: "2000000", releaseFs: "9000000",
      clock: { periodFs: "3000000", highFs: "2000000", startValue: "0" } });
    await schedule({ mode: "deposit", select: "[1]", timeFs: "6000000", value: "0" });
    const armed = await list();
    const [clock, deposit] = armed.plans;
    if (canSave) await run.request("waveSaveCheckpoint", { path: initial });
    assert.deepEqual(armed.plans.map(plan => plan.edits[0].tick), ["2", "6"]);
    assert.equal(clock.edits.length, 3);
    assert.equal(clock.canRelease, false);
    await cancel(armed, clock.id, true, /no active force/);
    await run.stepTo("2");
    await cancel(armed, clock.id, false, /simulation moved/);
    await run.stepTo("3");
    if (canSave) await run.request("waveSaveCheckpoint", { path: old });
    const paused = await list();
    assert.equal(paused.plans[0].canRelease, true);
    assert.deepEqual(await cancel(paused, clock.id, true), { tick: "3", released: true });
    assert.deepEqual((await list()).plans.map(plan => plan.id), [deposit.id]);
    assert.equal(run.session.status().capabilities.forceMasks[signal], "0000");
    await cancel(await list(), clock.id, false, /no pending edits/);
    if (canSave) await run.request("waveSaveCheckpoint", { path: after });
    for (const [offset, expected] of ["1011", "1010", "1000", "1000"].entries())
      assert.equal((await run.stepTo(String(offset + 4)))[signal], expected);
    if (canSave) {
      const earlier = await run.session.replayFrom(initial, 2n, AbortSignal.timeout(5000));
      try {
        assert.deepEqual(earlier.pendingSignalPlans().map(plan => plan.id), [clock.id, deposit.id]);
        await earlier.stepSlot();
        assert.equal(earlier.status().capabilities.forceMasks[signal], "1000");
      } finally {
        earlier.dispose();
        earlier.disposeWaveHistory();
      }
      for (const checkpoint of [old, after]) {
        const candidate = await run.session.replayFrom(checkpoint, 4n, AbortSignal.timeout(5000));
        try {
          assert.deepEqual(candidate.pendingSignalPlans().map(plan => plan.id), [deposit.id]);
          assert.equal(candidate.status().capabilities.forceMasks[signal], "0000");
        } finally {
          candidate.dispose();
          candidate.disposeWaveHistory();
        }
      }
      const restored = await open({ ...launch, cwd: netRun, program, checkpointPath: old });
      assert.deepEqual(restored.session.pendingSignalPlans().map(plan => plan.id), [clock.id, deposit.id]);
      assert.equal(restored.session.status().capabilities.forceMasks[signal], "1000");
      const pause = await restored.request("waveListLiveSignalPlans");
      assert.deepEqual(await restored.request("waveCancelLiveSignalPlan", { ...pause, id: clock.id, release: false }),
        { tick: "3", released: false });
      assert.equal(restored.session.status().capabilities.forceMasks[signal], "1000");
      await restored.stepTo("4");
      assert.equal((await restored.stepTo("5"))[signal], "1010");
      assert.equal(restored.session.status().capabilities.forceMasks[signal], "1000");
      await restored.request("disconnect");
      const cancelled = await open({ ...launch, cwd: netRun, program, checkpointPath: after });
      assert.deepEqual(cancelled.session.pendingSignalPlans().map(plan => plan.id), [deposit.id]);
      await cancelled.request("disconnect");
    }
    await run.request("disconnect");
  }

  for (const [index, program] of forcePrograms.entries()) {
    if (!program) continue;
    const run = await open({ ...launch, cwd: netRun, program });
    if (!Object.hasOwn(run.session.status().snapshot.values, "TOP.cycle")) {
      await run.request("disconnect");
      continue;
    }
    const signal = "TOP.req_i";
    const requestEdit = (mode, select, value, expectedError) => run.request("waveEditLiveSignal", {
      sessionId: run.session.id, signal, mode, select, value,
    }, expectedError);
    await run.stepTo("1");
    await run.stepTo("2");
    await requestEdit("force", "[TOP.missing]", "0", /not sampled/);
    await requestEdit("force", "[TOP.cycle + 2]", "0", /declared range/);
    await requestEdit("force", "[TOP.cycle +: 3]", "000", /declared range/);
    assert.equal((await requestEdit("deposit", "[TOP.cycle - 1 +: 2]", "00")).value, "1001");
    assert.equal((await requestEdit("deposit", "[TOP.cycle -: 2]", "11")).value, "1111");
    const { edits } = await run.request("waveScheduleLiveSignalEdit", {
      sessionId: run.session.id, signal, mode: "force",
      select: run.session.status().snapshot.sampleShapes?.["TOP.relative_index"] ? "[TOP.relative_index + 3]" : "[TOP.cycle]",
      value: "0", timeFs: "+1000000", releaseFs: "5000000",
    });
    assert.deepEqual(edits.map(({ select, tick }) => [select, tick]), [["[2]", "3"], ["[2]", "5"]]);
    const saved = path.join(root, "sampled index schedule " + index);
    const canSave = run.session.status().capabilities.persistentCheckpoints;
    if (canSave) await run.request("waveSaveCheckpoint", { path: saved });
    for (const [offset, value] of ["1011", "1011", "1010", "1010"].entries())
      assert.equal((await run.stepTo(String(offset + 3)))[signal], value);
    if (canSave) {
      const branch = await run.session.replayFrom(saved, 4n, AbortSignal.timeout(5000));
      try {
        assert.equal(branch.status().capabilities.forceMasks[signal], "0100");
        assert.equal(branch.pendingSignalPlans()[0].select, "[2]");
        await branch.stepSlot();
        assert.equal(branch.status().capabilities.forceMasks[signal], "0000");
      } finally {
        branch.dispose();
        branch.disposeWaveHistory();
      }
    }
    await run.request("disconnect");
  }

  const packedPrograms = [
    process.env.WAVE_TEST_VERILATOR_PACKED_FORCE, process.env.WAVE_TEST_VERILATOR_PACKED_FORCE_CHECKPOINT,
  ];
  for (const [index, program] of packedPrograms.entries()) {
    if (!program) continue;
    const run = await open({ ...launch, cwd: netRun, program });
    const signal = "TOP.req_i";
    const edit = (mode, select, value, expectedError) => run.request("waveEditLiveSignal", {
      sessionId: run.session.id, mode, signal, select, value,
    }, expectedError);
    const mask = () => run.session.status().capabilities.forceMasks[signal];
    assert.deepEqual(run.session.status().capabilities.forceRanges[signal], [[1, 0], [-1, 0]]);
    const checkpoint = path.join(root, "active multidimensional force " + index);
    const canSave = run.session.status().capabilities.persistentCheckpoints;
    await run.stepTo("1");
    await run.stepTo("2");
    await edit("force", "[0][0:-1]", "00", /declared range/);
    await edit("force", "[2][-1]", "0", /declared range/);
    assert.equal((await edit("force", "[1]", "00")).value, "0011");
    assert.equal(mask(), "1100");
    assert.equal((await edit("force", "[0][TOP.relative_index]", "0")).value, "0001");
    assert.equal(mask(), "1110");
    if (canSave) await run.request("waveSaveCheckpoint", { path: checkpoint });
    assert.equal((await run.stepTo("3"))[signal], "0001");
    assert.equal((await edit("release", "[1][-1]")).value, "1001");
    assert.equal(mask(), "0110");
    assert.equal((await edit("deposit", "[0][0]", "0")).value, "1000");
    assert.equal(mask(), "0110");
    await edit("deposit", "[0][-1]", "1", /Release the signal or selected bits/);
    assert.equal((await run.stepTo("4"))[signal], "1001");
    assert.equal((await edit("release", "[0]")).value, "1011");
    assert.equal(mask(), "0100");
    const plan = await run.request("waveScheduleLiveSignalEdit", {
      sessionId: run.session.id, mode: "release", signal, select: "[1]", timeFs: "5000000",
    });
    assert.equal(plan.edits[0].select, "[1]");
    await run.stepTo("5");
    assert.equal(mask(), "0000");
    if (canSave) {
      const restored = await open({ ...launch, cwd: netRun, program, checkpointPath: checkpoint });
      assert.equal(restored.session.status().capabilities.forceMasks[signal], "1110");
      assert.equal((await restored.stepTo("3"))[signal], "0001");
      await restored.request("disconnect");
      const branch = await run.session.replayFrom(checkpoint, 3n, AbortSignal.timeout(5000));
      try {
        assert.equal(branch.status().snapshot.values[signal], "1000");
        assert.equal(branch.status().capabilities.forceMasks[signal], "0110");
      } finally {
        branch.dispose();
        branch.disposeWaveHistory();
      }
    }
    await run.request("disconnect");
  }

  await fs.appendFile(path.join(checkpoint, "state.bin"), "changed");
  await assert.rejects(LiveTraceSession.start(executable, root, () => {}, undefined, resume), /differs from its manifest/);

  const replay = await open({ ...launch, reverseReplay: true });
  assert(replay.messages.some(message => message.event === "capabilities" && message.body.capabilities.supportsStepBack));
  const observed = new Map();
  for (let tick = 1; tick <= 11; tick++) observed.set(String(tick), await replay.stepTo(String(tick)));
  const original = replay.session;
  await replay.request("waveReverseToTime", { timeFs: "4000001" }, /between simulation ticks/);
  await fs.writeFile(path.join(root, "requests.txt"), "0 0 15 15 15 0\n");
  await replay.request("stepBack", {}, /same executable/);
  assert.equal(replay.session, original);
  assert.equal(replay.session.status().snapshot.tick, "11");
  await fs.writeFile(path.join(root, "requests.txt"), contents);
  assert.equal((await replay.request("stepBack")).tick, "10");
  assert.notEqual(replay.session.id, original.id);
  assert.deepEqual(replay.session.status().snapshot.values, observed.get("10"));
  assert.equal(replay.session.waveUpdate().lastTick, "10");
  assert.equal((await replay.request("waveReverseToSignal", { signal: "TOP.gnt_o" })).tick, "9");
  assert.equal((await replay.request("waveReverseToSignal", {
    signal: "TOP.gnt_o", edge: "rising", bitOffset: 0,
  })).tick, "8");
  assert.equal((await replay.request("waveReverseToTime", { timeFs: "5000000" })).tick, "5");
  assert.equal(replay.session.waveUpdate().firstTick, "0");
  assert.deepEqual(await replay.stepTo("6"), observed.get("6"));

  const bindings = await replay.request("setFunctionBreakpoints", { breakpoints: [
    { name: "$tick >= 7", hitCondition: "% 2" },
  ] });
  const id = bindings.breakpoints[0].id;
  const continued = replay.messages.at(-1).seq;
  await replay.request("continue");
  await replay.waitStop("8", continued);
  assert(replay.messages.some(message => message.event === "stopped" && message.body.hitBreakpointIds?.includes(id)));
  assert.equal((await replay.request("stepBack")).tick, "7");
  const resumed = replay.messages.at(-1).seq;
  await replay.request("continue");
  await replay.waitStop("8", resumed);
  await replay.stepTo("9");
  assert.equal((await replay.request("reverseContinue")).tick, "8");
  assert.equal((await replay.request("reverseContinue")).tick, "0");
  await replay.request("disconnect");

  const unchecked = await open({ ...launch, stimulusFiles: undefined, reverseReplay: true, clock: "TOP.clk_i" });
  await unchecked.stepTo("1");
  await unchecked.stepTo("3");
  await unchecked.stepTo("5");
  assert.equal((await unchecked.request("stepBack")).tick, "3");
  await unchecked.stepTo("5");
  const lastVerified = unchecked.session;
  await fs.writeFile(path.join(root, "requests.txt"), "0 0 7 7 15 15 15 15\n");
  await unchecked.request("stepBack", {}, /diverged at recorded tick 2/);
  assert.equal(unchecked.session, lastVerified);
  await unchecked.stepTo("7");
  await unchecked.request("disconnect");

  await fs.writeFile(path.join(root, "requests.txt"), Array.from({ length: 1601 },
    (_, tick) => tick < 2 ? 0 : tick % 8 < 4 ? 15 : 7).join(" "));
  const long = await open({ ...launch, reverseReplay: true, replayCheckpointInterval: 128 });
  await long.request("setFunctionBreakpoints", { breakpoints: [{ name: "$tick == 1510" }] });
  await long.request("continue");
  await long.waitStop("1510", 0);
  const exact = { signal: new AbortController().signal };
  const originalWave = await long.session.readWavePage(0n, 1510n, 1600, exact.signal);
  const before = Date.now();
  const firstRewind = await long.request("waveReverseToTime", { timeFs: "1499000000" });
  assert.equal(firstRewind.checkpointTick, "1408");
  assert.equal(firstRewind.tick, "1499");
  assert.equal(long.session.waveUpdate().firstTick, "0");
  assert.equal(long.session.waveUpdate().lastTick, "1499");
  const replayWave = await long.session.readWavePage(0n, 1499n, 1600, exact.signal);
  assert.deepEqual(replayWave.samples, originalWave.samples.slice(0, 1500));
  t.diagnostic(`Restored 1408 and replayed 91 slots to 1499 in ${Date.now() - before} ms.`);
  assert.deepEqual(await long.stepTo("1500"), originalWave.samples[1500].values);
  assert.equal((await long.request("waveReverseToTime", { timeFs: "383000000" })).checkpointTick, "0");
  assert.equal((await long.request("waveReverseToTime", { timeFs: "200000000" })).checkpointTick, "0");
  await long.request("disconnect");
});

for (const { variable, chunked } of [
  { variable: "WAVE_TEST_VERILATOR_OUTPUT_REPLAY", chunked: false },
  { variable: "WAVE_TEST_VERILATOR_CHUNKED_OUTPUT", chunked: true },
]) test("Verilator exports the selected replay branch with " + (chunked ? "sealed chunks" : "buffered output"), {
  skip: !process.env[variable],
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const program = path.resolve(process.env[variable]);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-output-replay-"));
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace: (previous, next) => { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, arguments_) => debug.request({ command, arguments: arguments_ }, AbortSignal.timeout(5000));
  async function at(tick) {
    for (let i = 0; i < 400; i++) {
      const status = session.status();
      if (status.state === "paused" && status.snapshot.tick === String(tick)) return status.snapshot.values;
      if (status.state === "error") assert.fail(status.failure);
      await delay(10);
    }
    assert.fail("Expected a pause at " + tick);
  }
  await request("launch", { program, cwd: root, backend: "harness", reverseReplay: true, replayCheckpointInterval: 4 });
  await request("configurationDone");
  await request("setFunctionBreakpoints", { breakpoints: [{ name: "$tick == 19" }] });
  await request("continue");
  const originalValues = await at(19);
  const recordSize = chunked ? 768 * 1024 + 2 : 2;
  const expected = Buffer.concat(Array.from({ length: 10 }, (_, index) => {
    const record = Buffer.alloc(recordSize, 38 * index & 255);
    record[record.length - 1] = 0;
    return record;
  }));
  assert.deepEqual(await fs.readdir(root), []);
  const originalPath = path.join(root, "first.out");
  await request("waveExportLiveOutput", {path: originalPath});
  assert.deepEqual(await fs.readFile(originalPath), expected);
  const originalSession = session;
  const divergence = path.join(root, "alter-output");
  await fs.writeFile(divergence, "");
  await assert.rejects(request("waveReverseToTime", {timeFs: "9000000"}), /Replay diverged/);
  assert.equal(session, originalSession);
  assert.deepEqual(await fs.readFile(originalPath), expected);
  await fs.unlink(divergence);
  const reply = await request("waveReverseToTime", { timeFs: "9000000" });
  assert.equal(reply.body.checkpointTick, "8");
  await at(9);
  const prefix = path.join(root, "prefix.out");
  const result = await request("waveExportLiveOutput", {path: prefix});
  assert.equal(result.body.tick, "9");
  assert.deepEqual(await fs.readFile(prefix), expected.subarray(0, 5 * recordSize));
  await assert.rejects(request("waveExportLiveOutput", {path: originalPath}), /EEXIST/);
  assert.deepEqual(await fs.readFile(originalPath), expected);
  await request("continue");
  assert.deepEqual(await at(19), originalValues);
  const replayed = path.join(root, "replayed.out");
  await request("waveExportLiveOutput", {path: replayed});
  assert.deepEqual(await fs.readFile(replayed), expected);
  assert.deepEqual((await fs.readdir(root)).sort(), ["first.out", "prefix.out", "replayed.out"]);
  if (chunked) {
    const directory = path.join(root, "portable.checkpoint");
    await request("waveSaveCheckpoint", {path: directory});
    const manifest = JSON.parse(await fs.readFile(path.join(directory, "checkpoint.json")));
    assert.match(manifest.outputSha256, /^[a-f0-9]{64}$/);
    assert.equal((await fs.readdir(path.join(directory, "output"))).length, Math.floor(expected.length / (1024 * 1024)));
    assert.ok((await fs.stat(path.join(directory, "state.bin"))).size < 1024 * 1024);
    const savedChunk = path.join(directory, "output", "0.bin");
    assert.equal((await fs.stat(savedChunk)).nlink, 1);
    const restored = await LiveTraceSession.start(program, root, () => {}, undefined, { checkpointPath: directory });
    t.after(() => { restored.dispose(); restored.disposeWaveHistory(); });
    await fs.writeFile(savedChunk, Buffer.alloc(1024 * 1024, 1));
    await assert.rejects(LiveTraceSession.start(program, root, () => {}, undefined, { checkpointPath: directory }),
      /output chunks are missing or differ/);
    const independent = path.join(root, "restored.out");
    await restored.exportOutput(independent);
    assert.deepEqual(await fs.readFile(independent), expected);
    const second = await request("waveReverseToTime", {timeFs: "9000000"});
    assert.equal(second.body.checkpointTick, "8");
    const repeated = path.join(root, "second-prefix.out");
    await request("waveExportLiveOutput", {path: repeated});
    assert.deepEqual(await fs.readFile(repeated), expected.subarray(0, 5 * recordSize));
  }
  await request("disconnect");
});

test("Verilator replays recorded asynchronous inputs in capture order across checkpoints", {
  skip: !process.env.WAVE_TEST_VERILATOR_ASYNC_REPLAY,
}, async (t) => {
  const { execFileSync } = require("node:child_process");
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const program = path.resolve(process.env.WAVE_TEST_VERILATOR_ASYNC_REPLAY);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-async-replay-"));
  const log = path.join(root, "inputs.log");
  let session, debug;
  t.after(async () => {
    debug?.dispose();
    session?.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  execFileSync(program, ["--capture"], { cwd: root });
  const recorded = await fs.readFile(log, "utf8");
  debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace: (previous, next) => { assert.equal(previous, session); session = next; },
    stop: value => value.dispose(),
  });
  const request = (command, arguments_) => debug.request({ command, arguments: arguments_ }, AbortSignal.timeout(5000));
  async function at(tick) {
    for (let i = 0; i < 400; i++) {
      const status = session.status();
      if (status.state === "paused" && status.snapshot.tick === String(tick)) return status;
      if (status.state === "error") assert.fail(status.failure);
      await delay(10);
    }
    assert.fail("Expected a pause at " + tick);
  }
  await request("launch", { program, cwd: root, backend: "harness",
    stimulusFiles: ["inputs.log"], reverseReplay: true, replayCheckpointInterval: 4 });
  await request("configurationDone");
  await request("setFunctionBreakpoints", { breakpoints: [{ name: "$tick == 19" }] });
  await request("continue");
  const original = await at(19);
  assert.equal(parseInt(original.snapshot.values["TOP.accepted"], 2), 8);
  const burst = original.events.filter(event => event.tick === "9");
  assert.deepEqual(burst.map(event => parseInt(event.externalSteps[0].value, 2)), [255, 0, 13]);
  assert.deepEqual(burst.map(event => event.externalSteps[0].captured.ordinal), [3, 4, 5]);
  await fs.writeFile(log, recorded.replace("9 3 255\n9 4 0", "9 3 0\n9 4 255"));
  const before = session;
  await assert.rejects(request("waveReverseToTime", { timeFs: "9000000" }), /stimulus contents/);
  assert.equal(session, before);
  await fs.writeFile(log, recorded);
  const rewound = (await request("waveReverseToTime", { timeFs: "9000000" })).body;
  assert.equal(rewound.checkpointTick, "8");
  const replayed = await at(9);
  assert.equal(replayed.snapshot.nextEventOrdinal, 6);
  assert.deepEqual(replayed.events.filter(event => event.tick === "9"), burst);
  await request("continue");
  const rerun = await at(19);
  assert.deepEqual(rerun.snapshot.values, original.snapshot.values);
  assert.deepEqual(rerun.events, original.events);
  await request("disconnect");
});

test("Verilator restores a DPI file cursor and pending reply across checkpoint replay", {
  skip: !process.env.WAVE_TEST_VERILATOR_DPI_REPLAY,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const program = path.resolve(process.env.WAVE_TEST_VERILATOR_DPI_REPLAY);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-dpi-replay-"));
  const file = path.join(root, "dpi-input.bin");
  const bytes = Buffer.from([0, 255, 13, 10, 65]);
  await fs.writeFile(file, bytes);
  const settings = { stimulusFiles: ["dpi-input.bin"] };
  let original, copy, session, debug;
  t.after(async () => {
    debug?.dispose();
    for (const value of [original, copy, session]) {
      value?.dispose();
      value?.disposeWaveHistory();
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  original = await LiveTraceSession.start(program, root, () => {}, undefined, settings);
  const samples = new Map();
  const pending = path.join(root, "pending");
  const eof = path.join(root, "end");
  for (let tick = 1; tick <= 17; tick++) {
    await original.stepSlot();
    samples.set(tick, original.status().snapshot.values);
    if (tick === 4) await original.saveCheckpoint(pending);
    if (tick === 13) await original.saveCheckpoint(eof);
  }
  const result = tick => parseInt(samples.get(tick)["TOP.result"], 2) | 0;
  assert.deepEqual([3, 5, 7, 9, 11, 13, 15, 17].map(result), [0, 255, -2, 13, 10, 65, -1, -1]);
  assert.equal(parseInt(samples.get(4)["TOP.file_offset"], 2), 2);
  assert.equal(samples.get(4)["TOP.reply_ready"], "1");
  assert.equal(parseInt(samples.get(13)["TOP.file_offset"], 2), bytes.length);
  original.dispose();
  for (const [tick, checkpointPath] of [[4, pending], [13, eof]]) {
    copy = await LiveTraceSession.start(program, root, () => {}, undefined, { ...settings, checkpointPath });
    assert.deepEqual(copy.status().snapshot.values, samples.get(tick));
    for (let next = tick + 1; next <= 17; next++) {
      await copy.stepSlot();
      assert.deepEqual(copy.status().snapshot.values, samples.get(next));
    }
    copy.dispose();
    copy.disposeWaveHistory();
  }
  debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace: (previous, next) => { assert.equal(session, previous); session = next; },
    stop: value => value.dispose(),
  });
  const request = (command, arguments_) => debug.request({ command, arguments: arguments_ }, AbortSignal.timeout(5000));
  async function pauseAt(tick) {
    for (let retry = 0; retry < 400; retry++) {
      const status = session.status();
      if (status.state === "paused" && status.snapshot.tick === String(tick)) return status.snapshot.values;
      if (status.state === "error") assert.fail(status.failure);
      await delay(10);
    }
    assert.fail("Expected a pause at " + tick);
  }
  await request("launch", { program, backend: "harness", cwd: root, ...settings,
    reverseReplay: true, replayCheckpointInterval: 4 });
  await request("configurationDone");
  await request("setFunctionBreakpoints", { breakpoints: [{ name: "$tick == 17" }] });
  await request("continue");
  assert.deepEqual(await pauseAt(17), samples.get(17));
  const stillPaused = session;
  await fs.writeFile(file, Buffer.from([0, 254, 13, 10, 65]));
  await assert.rejects(request("waveReverseToTime", { timeFs: "9000000" }), /stimulus contents/);
  assert.equal(session, stillPaused);
  assert.deepEqual(await pauseAt(17), samples.get(17));
  await fs.writeFile(file, bytes);
  const restored = (await request("waveReverseToTime", { timeFs: "9000000" })).body;
  assert.equal(restored.checkpointTick, "8");
  assert.deepEqual(await pauseAt(9), samples.get(9));
  await request("continue");
  assert.deepEqual(await pauseAt(17), samples.get(17));
  await request("disconnect");
  const review = path.join(root, "relocated");
  await fs.mkdir(review);
  await fs.rename(pending, path.join(review, "pending"));
  const relocatedFile = path.join(review, "dpi-input.bin");
  await fs.rename(file, relocatedFile);
  const options = { ...settings, checkpointPath: "pending", relocateCheckpoint: true };
  await fs.writeFile(relocatedFile, Buffer.from([0, 254, 13, 10, 65]));
  await assert.rejects(LiveTraceSession.start(program, review, () => {}, undefined, options), /stimulus contents/);
  await fs.writeFile(relocatedFile, bytes);
  await assert.rejects(LiveTraceSession.start(program, review, () => {}, undefined,
    { ...options, plusargs: ["+changed"] }), /plusargs/);
  copy = await LiveTraceSession.start(program, review, () => {}, undefined, options);
  assert.deepEqual(copy.status().snapshot.values, samples.get(4));
  for (let tick = 5; tick <= 17; tick++) {
    await copy.stepSlot();
    assert.deepEqual(copy.status().snapshot.values, samples.get(tick));
  }
});

test("Verilator restores RTL and driver random draws through persistent and reverse checkpoints", {
  skip: !process.env.WAVE_TEST_VERILATOR_RANDOM_REPLAY,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const executable = path.resolve(process.env.WAVE_TEST_VERILATOR_RANDOM_REPLAY);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-random-replay-"));
  const sessions = new Set();
  let debug;
  t.after(async () => {
    debug?.dispose();
    for (const value of sessions) {
      value.dispose();
      value.disposeWaveHistory();
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  const remember = session => {
    sessions.add(session);
    return session;
  };
  const seed = "+verilator+seed+31415";
  for (const preserve of [true, false]) {
    const plusargs = preserve ? [seed] : [seed, "+skip-thread-rng"];
    const settings = { plusargs };
    const original = remember(await LiveTraceSession.start(executable, root, () => {}, undefined, settings));
    const checkpointPath = path.join(root, preserve ? "saved" : "model-only");
    for (let tick = 1; tick <= 8; tick++) await original.stepSlot();
    await original.saveCheckpoint(checkpointPath);
    const expected = new Map();
    for (let tick = 9; tick <= 15; tick++) {
      await original.stepSlot();
      expected.set(String(tick), original.status().snapshot.values);
    }
    original.dispose();
    const restored = remember(await LiveTraceSession.start(
      executable, root, () => {}, undefined, { ...settings, checkpointPath },
    ));
    assert.equal(restored.status().snapshot.tick, "8");
    let firstDifference;
    for (const [tick, values] of expected) {
      await restored.stepSlot();
      const actual = restored.status().snapshot.values;
      assert.equal(restored.status().snapshot.tick, tick);
      assert.equal(actual["TOP.driver"], values["TOP.driver"]);
      if (preserve) assert.deepEqual(actual, values);
      else if (!firstDifference && actual["TOP.rtl_draw"] !== values["TOP.rtl_draw"]) firstDifference = tick;
    }
    if (!preserve) assert.equal(firstDifference, "9");
    restored.dispose();
  }

  let session;
  debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = remember(await LiveTraceSession.start(...args)),
    replace: (previous, current) => { assert.equal(previous, session); session = remember(current); },
    stop: value => value.dispose(),
  });
  const request = (command, arguments_) => debug.request({ command, arguments: arguments_ }, AbortSignal.timeout(5000));
  async function pauseAt(tick) {
    for (let attempt = 0; attempt < 400; attempt++) {
      const status = session.status();
      if (status.state === "paused" && status.snapshot.tick === tick) return status.snapshot.values;
      if (status.state === "error") assert.fail(status.failure);
      await delay(10);
    }
    assert.fail("Expected a pause at " + tick);
  }
  await request("launch", {
    program: executable, backend: "harness", cwd: root, plusargs: [seed],
    reverseReplay: true, replayCheckpointInterval: 4,
  });
  await request("configurationDone");
  await request("setFunctionBreakpoints", { breakpoints: [{ name: "$tick == 15" }] });
  await request("continue");
  const expected = await pauseAt("15");
  const rewind = (await request("waveReverseToTime", { timeFs: "13000000" })).body;
  assert.equal(rewind.checkpointTick, "12");
  assert.equal(rewind.tick, "13");
  await request("continue");
  assert.deepEqual(await pauseAt("15"), expected);
  await request("disconnect");
});

test("Verilator reverse source selects ordered same-line assignments at a verified slot", {
  skip: !process.env.WAVE_TEST_VERILATOR_SOURCE_REPLAY,
}, async (t) => {
  const { createHash } = require("node:crypto");
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-source-replay-"));
  const filename = path.join(root, "verilator_source_replay_tb.sv");
  const source = await fs.readFile(path.join(__dirname, "fixtures/trace/verilator_source_replay_tb.sv"), "utf8");
  const lines = source.split("\n");
  const index = lines.findIndex(line => line.includes("first_q = !first_q"));
  const line = index + 1;
  const first = lines[index].indexOf("first_q") + 1;
  const second = lines[index].indexOf("second_q") + 1;
  const sha256 = createHash("sha256").update(source).digest("hex");
  await fs.writeFile(filename, source);
  await fs.writeFile(path.join(root, "execution.jsonl"), JSON.stringify({
    format: "wave-workbench-execution", schemaVersion: 1, buildId: sha256,
    waveformSha256: "0".repeat(64), scale: "1ns",
    statements: {
      "write.1": { file: filename, line, column: first, sha256 },
      "write.2": { file: filename, line, column: second, sha256 },
    },
  }) + "\n");
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    replace: (old, next) => { assert.equal(old, session); session = next; },
    stop: current => current.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, arguments_) => debug.request({ command, arguments: arguments_ }, AbortSignal.timeout(5000));
  async function at(tick) {
    for (let i = 0; i < 400; i++) {
      const status = session.status();
      if (status.state === "paused" && status.snapshot?.tick === tick) return status.snapshot.values;
      if (status.state === "error") assert.fail(status.failure);
      await delay(10);
    }
    assert.fail("Expected a pause at " + tick);
  }
  await request("launch", {
    program: process.env.WAVE_TEST_VERILATOR_SOURCE_REPLAY,
    backend: "harness", cwd: root, executionLog: "execution.jsonl",
    reverseReplay: true, replayCheckpointInterval: 1,
  });
  await request("configurationDone");
  await request("setFunctionBreakpoints", { breakpoints: [{name: "$tick == 10"}] });
  await request("continue");
  await at("10");
  const original = session;
  const originalEvents = original.status().events;
  await fs.writeFile(path.join(root, "reverse-event-order"), "");
  await assert.rejects(request("waveReverseToSource", { path: filename, line }), /diverged from the recorded statement sequence/);
  assert.equal(session, original);
  await at("10");
  await fs.unlink(path.join(root, "reverse-event-order"));
  for (const file of ["reset-ordinal", "drop-event"]) {
    await fs.writeFile(path.join(root, file), "");
    await assert.rejects(request("waveReverseToSource", { path: filename, line }), /next execution event ordinal/);
    assert.equal(session, original);
    await at("10");
    await fs.unlink(path.join(root, file));
  }
  await fs.writeFile(filename, source + "\n");
  await assert.rejects(request("waveReverseToSource", { path: filename, line }), /differs from the execution map/);
  await fs.writeFile(filename, source);
  const positioned = (await request("waveReverseToSource", { path: filename, line })).body;
  assert.deepEqual(positioned.source, { path: filename, line, column: second });
  assert.equal(positioned.tick, "9");
  assert.equal(positioned.checkpointTick, "8");
  assert.equal(positioned.pauseTiming, "end-of-slot");
  assert.deepEqual(session.status().events, originalEvents.filter(event => Number(event.tick) <= 9));
  assert.equal(session.status().missingOrdinals, 0);
  const atNine = await at("9");
  const slot = session;
  const earlier = (await request("waveReverseToSource", { path: filename, line, column: first })).body;
  assert.equal(earlier.tick, "9");
  assert.equal(earlier.eventOrdinal, positioned.eventOrdinal - 1);
  assert.equal(session, slot);
  assert.deepEqual(await at("9"), atNine);
  const stack = (await request("stackTrace")).body.stackFrames[0];
  assert.equal(stack.column, first);
  assert.equal(stack.line, line);
  assert.equal(stack.source.path, filename);
  const other = (await request("waveReverseToSource", { path: filename, line, column: second })).body;
  assert.equal(other.tick, "7");
  assert.equal(other.checkpointTick, "6");
  assert.equal(other.source.column, second);
  await request("next");
  await at("8");
  await request("next");
  await at("9");
  assert.equal(session.status().events.at(-1).ordinal, positioned.eventOrdinal);
  assert.equal(session.status().missingOrdinals, 0);
  await request("disconnect");
});

test("the compact VCS waveform carries values across changes and keeps same-tick capture events", async t => {
  const { VcsSequenceFieldWave } = require("../dist/vcs-sequence-field-wave");
  const wave = new VcsSequenceFieldWave();
  t.after(() => wave.disposeWaveHistory());
  wave.record("4", "1ns", "tb.count", "001");
  assert.equal(wave.waveUpdate().firstTick, "4");
  wave.record("5", "1ns", "tb.ready", "0");
  wave.record("5", "1ns", "tb.ready", "1");
  wave.position("6", "1ns", "paused");
  assert.deepEqual((await wave.readWaveWindow(4n, 6n, 4n)).cursor.values, { "tb.count": "001" });
  assert.deepEqual((await wave.readWaveWindow(4n, 6n, 6n)).cursor.values, { "tb.count": "001", "tb.ready": "1" });
  assert.deepEqual(wave.readAfter(0, 10).flatMap(({ values }) => values["tb.ready"] ?? []), ["0", "1"]);
  wave.disposeWaveHistory();
  assert.equal(wave.waveUpdate().lastTick, "6");
  assert.deepEqual((await wave.readWaveWindow(4n, 6n, 5n)).cursor.values, { "tb.count": "001", "tb.ready": "1" });
});

test("live waves grow from the first tick and can seek into spilled history", async (t) => {
  const history = new LiveWaveHistory(8, 640, 12);
  t.after(() => history.dispose());
  const start = 18_446_744_073_709_540_000n;
  function tick(i) { return start + BigInt(i); }
  for (let i = 0; i < 5000; i++) {
    history.push({ tick: String(tick(i)), values: { clk: String(i % 2) } });
  }
  const updated = { tick: String(tick(4999)), values: { clk: "x" } };
  history.push(updated);
  const frame = history.overviewFrame();
  assert.equal(frame.firstTick, String(start));
  assert.equal(frame.lastTick, updated.tick);
  assert.equal(frame.approximate, true);
  assert.deepEqual(frame.samples.at(-1), updated);
  assert.equal(frame.samples[0].tick, String(start));
  const early = await history.read(tick(10), tick(13), tick(11));
  assert.equal(early.approximate, false);
  assert(early.samples.some((entry) => entry.tick === String(tick(10))));
  assert.deepEqual(early.cursor.values, { clk: "1" });
  const wide = await history.read(start, tick(4999), tick(101));
  assert.equal(wide.approximate, true);
  assert.deepEqual(wide.cursor.values, { clk: "1" });
  assert.equal(wide.samples[0].tick, String(start));
  assert.deepEqual(wide.samples.at(-1), updated);
  const tail = await history.read(tick(4996), tick(4999), tick(4999));
  assert.deepEqual(tail.cursor, updated);
  assert.equal(tail.approximate, false);
  const descending = [];
  for await (const sample of history.before(tick(100), new AbortController().signal)) {
    descending.push(sample.tick);
    if (descending.length === 12) break;
  }
  assert.deepEqual(descending, Array.from({ length: 12 }, (_, index) => String(tick(99 - index))));
  const signal = new AbortController().signal;
  const exact = await history.traceWindow(tick(13), tick(10), ["clk"], signal);
  assert.equal(exact.limited, false);
  assert.deepEqual(exact.samples.map(point => point.tick), [9, 10, 11, 12, 13].map(i => String(tick(i))));
  const clipped = await history.traceWindow(tick(4999), start, ["clk"], signal);
  assert.equal(clipped.limited, true);
  assert.equal(clipped.samples.at(-1).values.clk, "x");
  await assert.rejects(history.traceWindow(tick(4999), start, ["clk"], AbortSignal.abort()), /abort/i);
  const prefix = await history.prefix(tick(256), signal);
  t.after(() => prefix.dispose());
  assert.equal(prefix.sampleCount, 257);
  assert.equal(prefix.overviewFrame().lastTick, String(tick(256)));
  assert.equal((await prefix.page(start, tick(399), 500, signal)).samples.length, 257);
  prefix.push({ tick: String(tick(257)), values: { clk: "x" } });
  assert.equal((await prefix.read(tick(257), tick(257), tick(257))).cursor.values.clk, "x");
  assert.equal(history.overviewFrame().lastTick, String(tick(4999)));
});

test("archived trace keeps the first change in a run and both boundaries of a held cursor", async t => {
  const history = new LiveWaveHistory(3);
  t.after(() => history.dispose());
  for (let i = 0; i < 40; i++)
    history.push({ tick: String(i * 5), values: { q: i < 4 ? "1" : "x", noise: String(i % 2) } });
  const result = await history.traceWindow(192n, undefined, ["q"], new AbortController().signal);
  assert.deepEqual(result.samples.map(row => [row.tick, row.values.q]),
    [["0", "1"], ["20", "x"], ["190", "x"], ["195", "x"]]);
  assert(!Object.hasOwn(result.samples[0].values, "noise"));
  const actual = await history.page(185n, 195n, 10, new AbortController().signal);
  assert.deepEqual(actual.samples.map(row => [row.tick, row.values.noise]), [["185", "1"], ["190", "0"], ["195", "1"]]);
});

test("the active launch preserves argument order and checks stimulus identity", {
  skip: process.platform === "win32",
}, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-live-launch-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const work = path.join(directory, "test case");
  const executable = path.join(directory, "harness");
  const stimulus = path.join(work, "data hex");
  await fs.mkdir(work);
  await fs.writeFile(stimulus, "1");
  await fs.writeFile(executable, "#!/usr/bin/env node\n" + `
const fs = require("node:fs");
const args = process.argv.slice(2);
const ready = args.length === 2 && args[0] === "+file=data hex" &&
  args[1] === "+mode=7" && fs.readFileSync("data hex", "utf8") === "1";
const input = require("node:readline").createInterface({ input: process.stdin });
input.on("line", () => {
  console.log(JSON.stringify({ snapshot: { tick: "0", scale: "1ps", values: { ready: ready ? "1" : "0" }, done: false } }));
});
`, { mode: 0o755 });
  const session = await LiveTraceSession.start(executable, directory, () => {}, undefined, {
    workingDirectory: "test case",
    plusargs: ["+file=data hex", "+mode=7"],
    stimulusFiles: ["data hex"],
  });
  t.after(() => session.dispose());
  assert.equal(session.status().snapshot.values.ready, "1");
  const observed = session.runtimeInputs();
  assert.equal(observed.workingDirectory, await fs.realpath(work));
  assert.equal(observed.files[0].path, path.join(await fs.realpath(work), "data hex"));
  assert.match(observed.files[0].sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(await session.runtimeDifferences(observed), []);
  assert.deepEqual(await session.runtimeDifferences({ ...observed, plusargs: [] }), ["Simulation plusargs"]);
  await fs.writeFile(stimulus, "0");
  assert.deepEqual(await session.runtimeDifferences(observed), ["Simulation stimulus " + observed.files[0].path]);
});

test("a shared execution scan keeps projections distinct and deduplicates interface events", () => {
  const entries = [
    { target: { instance: "tb", signal: "handle" } },
    { target: { instance: "bus", signal: "data" }, bit: 1 },
    { target: { instance: "bus", signal: "data" }, bit: 0 },
    { target: { instance: "bus", signal: "valid" } },
  ];
  const index = indexExecutionTargets(entries, (event, entry) => entry.bit === 0);
  const data = entries[1].target;
  const access = { instance: "tb", signal: "handle", interfaceAccesses: [data, data] };
  assert.deepEqual(index.forEvent(access), entries.slice(0, 3));
  assert.deepEqual(index.forEvent({ ...access, interfaceBindings: [{ instance: "bus" }] }), entries);
  assert.deepEqual(index.forEvent({ instance: "bus", kind: "assignment-entered" }), [entries[2]]);
  assert.deepEqual(index.forEvent({ ...data, kind: "assignment-entered" }), entries.slice(1, 3));
});

test("live execution windows keep same-tick order through cache eviction, append and reuse", (t) => {
  const history = new LiveExecutionHistory();
  t.after(() => history.dispose());
  const epoch = 2n ** 64n;
  function append(first, end) {
    for (let ordinal = first; ordinal < end; ordinal++)
      history.append({ event: { tick: String(epoch + BigInt(Math.floor(ordinal / 3))), ordinal } });
  }
  const query = (first, last, reverse = false) =>
    Array.from(history.range(epoch + first, epoch + last, reverse), record => record.event.ordinal);
  append(0, 17002);
  assert.deepEqual(query(85n, 86n), [255, 256, 257, 258, 259, 260]);
  assert.equal(query(0n, 6000n).length, 17002);
  assert.deepEqual(query(85n, 85n, true), [257, 256, 255]);
  assert.deepEqual(query(5667n, 5667n), [17001]);
  append(17002, 17500);
  assert.deepEqual(query(5667n, 5667n), [17001, 17002, 17003]);
  history.dispose();
  append(1, 258);
  assert.deepEqual(query(0n, 0n), [1, 2]);
});

test("live execution reports sequence gaps and bounded history for the requested signal", {
  skip: process.platform === "win32",
}, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-live-history-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "harness");
  await fs.writeFile(executable, "#!/usr/bin/env node\n" + `
const input = require("node:readline").createInterface({ input: process.stdin });
input.on("line", (request) => {
  if (request === "current") {
    console.log(JSON.stringify({ snapshot: { tick: "0", scale: "1ps", values: { clk: "0" }, done: false, executionEvents: true } }));
    return;
  }
  for (let ordinal = 0; ordinal < 2100; ordinal++) {
    if (ordinal === 100) continue;
    const instance = ordinal < 350 ? "first" : "second";
    const event = { tick: String(ordinal + 1), ordinal, instance, processId: "p", kind: "process-trigger" };
    console.log(JSON.stringify({ execution: event }));
  }
  console.log(JSON.stringify({ snapshot: { tick: "2100", scale: "1ps", values: { clk: "1" }, done: true, executionEvents: true } }));
  input.close();
  process.stdin.pause();
});
`, { mode: 0o755 });
  const session = await LiveTraceSession.start(executable, directory, () => {});
  t.after(() => session.dispose());
  const stopped = await session.stepClock("clk", 1);
  assert.equal(stopped.state, "exited");
  assert.equal(stopped.missingOrdinals, 1);
  assert.equal(stopped.discardedEvents, 51);
  const first = session.executionWindow("first", "q", "1", "2100");
  assert.equal(first.events.length, 256);
  assert.equal(first.events.at(-1).ordinal, 349);
  assert.deepEqual(first.coverage, {
    available: true, missingOrdinals: 1, olderEventsDiscarded: true, responseOmitted: 42,
  });
  const latest = session.executionWindow("second", "q", "2000", "2100");
  assert.equal(latest.events.length, 101);
  assert.equal(latest.coverage.olderEventsDiscarded, false);
  const batch = session.executionWindows([
    { instance: "first", signal: "q" },
    { instance: "second", signal: "q" },
    { instance: "first", signal: "q" },
  ], "1", "2100");
  assert.deepEqual(batch[0], first);
  assert.deepEqual(batch[2], first);
  assert.deepEqual(batch[1].events.slice(-101), latest.events);
  assert.equal(batch[1].coverage.responseOmitted, 1750 - 256);
});

test("a VCS archive write failure preserves the live tail and marks the lost prefix", {
  skip: process.platform === "win32",
}, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-live-retention-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "harness");
  await fs.writeFile(executable, `#!/usr/bin/env node
const input = require("node:readline").createInterface({ input: process.stdin });
const send = frame => console.log("wave-workbench " + JSON.stringify(frame));
input.on("line", request => {
  if (request === "current") {
    send({ snapshot: { tick: "0", scale: "1ps", values: { "tb.clk": "0" }, done: false, executionEvents: true } });
    return;
  }
  for (let ordinal = 0; ordinal < 2700; ordinal++) {
    send({ execution: { tick: String(ordinal + 1), ordinal, instance: "tb", processId: "p", kind: "process-trigger" } });
  }
  send({ snapshot: { tick: "2700", scale: "1ps", values: { "tb.clk": "1" }, done: true, executionEvents: true } });
  input.close();
  process.stdin.pause();
});
`, { mode: 0o755 });
  const log = [];
  const session = await LiveTraceSession.start(executable, directory, line => log.push(line), { signals: ["tb.clk"] });
  t.after(() => {
    session.dispose();
    session.disposeWaveHistory();
  });
  const disk = require("node:fs");
  const write = disk.writeFileSync;
  let blocks = 0;
  t.mock.method(disk, "writeFileSync", (file, ...args) => {
    if (String(file).includes("wave-live-execution-") && ++blocks === 2) throw Error("Archive disk full");
    return write(file, ...args);
  });
  const stopped = await session.stepClock("tb.clk", 1);
  assert.equal(stopped.state, "exited");
  assert.equal(stopped.discardedEvents, 2700 - 2048);
  assert.equal(stopped.missingOrdinals, 0);
  assert.equal(blocks, 2);
  assert.equal(log.filter(line => line.includes("Archive disk full")).length, 1);
  const lost = session.executionWindow("tb", "clk", "1", "652");
  assert.equal(lost.events.length, 0);
  assert.equal(lost.coverage.olderEventsDiscarded, true);
  const retained = session.executionWindow("tb", "clk", "653", "655");
  assert.deepEqual(retained.events.map(event => event.ordinal), [652, 653, 654]);
  assert.equal(retained.coverage.olderEventsDiscarded, false);
});

test("live stepping and a concurrent pause report a disconnected harness", {
  skip: process.platform === "win32",
}, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-live-disconnect-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "harness");
  await fs.writeFile(executable, "#!/usr/bin/env node\n" + `
const input = require("node:readline").createInterface({ input: process.stdin });
input.on("line", (request) => {
  if (request === "advance") process.exit(1);
  console.log(JSON.stringify({ snapshot: { tick: "0", scale: "1ps", values: { clk: "0" }, done: false } }));
});


`, { mode: 0o755 });
  const session = await LiveTraceSession.start(executable, directory, () => {});
  t.after(() => session.dispose());
  assert.throws(() => session.setBreakpoint({
    instance: "dut", statementId: "write", eventKind: "assignment-evaluated",
  }), /does not provide statement events/);
  const step = session.stepClock("clk", 1);
  const pause = session.pause();
  const [stepped, paused] = await Promise.all([step, pause]);
  assert.equal(stepped.state, "error");
  assert.equal(paused.state, "error");
  assert.equal(stepped.elapsedCycles, 0);
  assert.match(paused.failure, /closed before its reply/);
});

test("live Trace rejects an invalid provider time unit before publishing a sample", {
  skip: process.platform === "win32",
}, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-live-scale-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "harness");
  await fs.writeFile(executable, "#!/usr/bin/env node\n" + `
const input = require("node:readline").createInterface({ input: process.stdin });
input.once("line", () => {
  const { argv } = process;
  console.log(JSON.stringify({ snapshot: {
    tick: "0", scale: argv[2].slice(1), values: { q: "0" }, done: false,
  } }));
  input.close();
  process.stdin.pause();
});
`, { mode: 0o755 });
  for (const scale of ["ticks", "0ps", "1e999ns", "1e-320fs"]) {
    await assert.rejects(
      async () => {
        const session = await LiveTraceSession.start(executable, directory, () => {}, undefined, {
          plusargs: ["+" + scale],
        });
        await session.dispose();
      },
      /Unsupported time scale/,
    );
  }
});

test("live Trace accepts stable legacy and version 1 snapshots", {
  skip: process.platform === "win32",
}, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-live-schema-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "harness");
  await fs.writeFile(executable, "#!/usr/bin/env node\n" + `
const input = require("node:readline").createInterface({ input: process.stdin });
const versions = JSON.parse(process.argv[2].slice(1));
let tick = 0;
input.on("line", () => {
  const schemaVersion = versions[tick];
  console.log(JSON.stringify({ snapshot: {
    ...(schemaVersion === null ? {} : { schemaVersion }),
    tick: String(tick), scale: "1ps", values: { clk: String(tick++ % 2) }, done: false,
  } }));
});
`, { mode: 0o755 });
  const start = (versions) => LiveTraceSession.start(executable, directory, () => {}, undefined, {
    plusargs: ["+" + JSON.stringify(versions)],
  });
  for (const version of [0, 2, "1"])
    await assert.rejects(start([version]), /Unsupported live simulation snapshot schema/);
  for (const [versions, expected] of [[[null, null], undefined], [[1, 1], 1]]) {
    const session = await start(versions);
    t.after(() => session.dispose());
    assert.equal(session.status().snapshot.schemaVersion, expected);
    const result = await session.stepClock("clk", 1);
    assert.equal(result.snapshot.schemaVersion, expected);
  }
  const changed = await start([1, null]);
  t.after(() => changed.dispose());
  const result = await changed.stepClock("clk", 1);
  assert.equal(result.state, "error");
  assert.match(result.failure, /snapshot schema changed/);
  assert.equal(result.snapshot.tick, "0");
});

test("a simulator-commit breakpoint skips end-of-slot observations", {
  skip: process.platform === "win32",
}, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-live-commit-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "harness");
  await fs.writeFile(executable, "#!/usr/bin/env node\n" + `
const input = require("node:readline").createInterface({ input: process.stdin });
let tick = 0;
input.on("line", (request) => {
  if (request === "advance") {
    tick++;
    console.log(JSON.stringify({ execution: {
      tick: String(tick), ordinal: tick * 2 - 1, instance: "dut", processId: "p",
      statementId: "write", kind: "assignment-committed", signal: "q", value: "1",
      writeKind: "nonblocking", evaluationOrdinal: tick * 2 - 2,
      timing: tick === 1 ? "end-of-slot" : "simulator-commit",
    } }));
  }
  console.log(JSON.stringify({ snapshot: { tick: String(tick), scale: "1ps", values: { clk: String(tick % 2) }, done: false, executionEvents: true } }));
});
`, { mode: 0o755 });
  const session = await LiveTraceSession.start(executable, directory, () => {});
  t.after(() => session.dispose());
  const breakpoint = { instance: "dut", statementId: "write", eventKind: "assignment-committed", timing: "simulator-commit" };
  assert.throws(() => session.setBreakpoint({ ...breakpoint, eventKind: "assignment-evaluated" }), /Commit timing requires/);
  session.setBreakpoint(breakpoint);
  const stopped = await session.stepClock("clk", 5);
  assert.equal(stopped.state, "paused", stopped.failure);
  assert.equal(stopped.snapshot.tick, "2");
  assert.equal(stopped.breakEvent.ordinal, 3);
  assert.equal(stopped.breakEvent.timing, "simulator-commit");
  assert.deepEqual(stopped.events.map(({ timing }) => timing), ["end-of-slot", "simulator-commit"]);
});

test("cancelling a live step drains the current slot and allows another step", {
  skip: process.platform === "win32", timeout: 5000,
}, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-live-cancel-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "harness");
  const release = path.join(directory, "released");
  await fs.writeFile(executable, "#!/usr/bin/env node\n" + `
const fs = require("node:fs");
const input = require("node:readline").createInterface({ input: process.stdin });
let tick = 0;
function snapshot() {
  console.log(JSON.stringify({ snapshot: { tick: String(tick), scale: "1ps", values: { clk: String(tick % 2) }, done: false } }));
}
input.on("line", (request) => {
  if (request === "advance" && ++tick === 1) {
    console.error("first advance");
    const gate = setInterval(() => {
      if (!fs.existsSync("released")) return;
      clearInterval(gate);
      snapshot();
    }, 5);
  } else {
    snapshot();
  }
});
`, { mode: 0o755 });
  let started;
  const advancing = new Promise((resolve) => { started = resolve; });
  const session = await LiveTraceSession.start(executable, directory, () => started());
  t.after(() => session.dispose());
  const operation = new AbortController();
  await assert.rejects(session.stepClock("clk", 5, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(session.status().snapshot.tick, "0");
  const stepped = session.stepClock("clk", 5, operation.signal);
  const cancelled = assert.rejects(stepped, { name: "AbortError" });
  await advancing;
  operation.abort();
  assert.equal(session.status().state, "stepping");
  await fs.writeFile(release, "1");
  await cancelled;
  assert.equal(session.status().state, "paused");
  assert.equal(session.status().snapshot.tick, "1");
  const next = await session.stepClock("clk", 1);
  assert.equal(next.snapshot.tick, "3");
  assert.equal(next.elapsedCycles, 1);
});

const directory = process.env.WAVE_TEST_EXECUTION_TRACE;
const vcsDirectory = process.env.WAVE_TEST_VCS_LIVE;
const vcsStatementDirectory = process.env.WAVE_TEST_VCS_STATEMENTS;

test("VCS binds an editor breakpoint with a column to a native source-line callback", {
  skip: !process.env.WAVE_TEST_VCS_LIVE_NATIVE_WRITES,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const fixture = path.resolve(process.env.WAVE_TEST_VCS_LIVE_NATIVE_WRITES);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-native-dap-"));
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    stop: value => value.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, arguments_) => debug.request(
    { command, arguments: arguments_ }, AbortSignal.timeout(6000),
  );
  const source = { path: path.join(fixture, "mixed_store_tb.sv") };
  await request("launch", {
    backend: "vcs", program: path.join(fixture, "reference", "simv"), cwd: root,
    statementScopes: ["mixed_store_tb.dut"], signals: ["mixed_store_tb.dut.q"],
  });
  await request("configurationDone");
  const reply = await request("setBreakpoints", { source, breakpoints: [{ line: 12, column: 5 }] });
  assert.equal(reply.body.breakpoints[0].verified, false);
  await request("continue");
  for (let i = 0; i < 300; i++) {
    const status = session.status();
    if (status.state === "error" || status.state === "exited")
      assert.fail(status.failure ?? "The VCS simulation exited before hitting the breakpoint.");
    if (status.state === "paused" && status.debugHit !== undefined) {
      assert.equal(status.debugHit, reply.body.breakpoints[0].id);
      assert.equal(status.snapshot.tick, "2");
      const result = await request("stackTrace", { threadId: 1 });
      const [frame] = result.body.stackFrames;
      assert.equal(frame.source.path, source.path);
      assert.equal(frame.line, 12);
      return;
    }
    await delay(10);
  }
  assert.fail("Expected the VCS source breakpoint at tick 2.");
});

const dynamicDirectory = process.env.WAVE_TEST_VCS_DYNAMIC;
const conditionsDirectory = process.env.WAVE_TEST_VCS_CONDITIONS;
const checkpointDirectory = process.env.WAVE_TEST_VCS_CHECKPOINT;
const waveBreakpointDirectory = process.env.WAVE_TEST_VCS_WAVE_BREAKPOINTS;

test("VCS restores waveform time and edge breakpoints from a wave project", {
  skip: !waveBreakpointDirectory,
  timeout: 15000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-breakpoints-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    stop: (current) => current.dispose(),
  });
  t.after(() => { debug.dispose(); session?.dispose(); session?.disposeWaveHistory(); });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(10000));
  const pulse = "vcs_wave_breakpoints_tb.pulse";
  const bus = "vcs_wave_breakpoints_tb.bus";
  const project = {
    format: "wave-workbench-project", version: 1, waveform: "archived.vcd",
    view: { chosen: [], simulationBreakpoints: [
      { kind: "absolute", timeFs: "17000000", enabled: true },
      { kind: "relative", timeFs: "25000000", enabled: true },
      { kind: "absolute", timeFs: "16000000", enabled: false },
      { kind: "absolute", timeFs: "100000000", enabled: true },
      { kind: "relative", timeFs: "31000000", enabled: true, repeat: true },
      { kind: "relative", timeFs: "12000000", enabled: false, repeat: true },
      { kind: "signal", signal: pulse, edge: "rising", enabled: true, condition: pulse + " == 1'b1" },
      { kind: "signal", signal: bus, bitOffset: 3, edge: "falling", enabled: true },
      { kind: "signal", signal: bus, edge: "change", enabled: true },
    ] },
  };
  await fs.writeFile(path.join(root, "saved.waveproj"), JSON.stringify(project));
  await request("initialize");
  await request("launch", {
    program: path.join(waveBreakpointDirectory, "simv"), backend: "vcs",
    signals: [pulse], breakpointProject: "saved.waveproj", stopOnEntry: false,
  });
  assert.equal(session.status().snapshot.values[bus], "0000");
  async function stopped(response, expected, earlierHit) {
    const events = [...response.events];
    for (let attempt = 0; attempt < 120; attempt++) {
      const hit = events.find(({ event }) => event === "stopped");
      if (hit) {
        assert.equal(hit.body.reason, "breakpoint");
        assert.equal(session.status().snapshot.tick, expected);
        if (earlierHit !== undefined) {
          assert.equal(hit.body.hitBreakpointIds.length, 2);
          assert.equal(hit.body.hitBreakpointIds[1], earlierHit);
        }
        return hit.body.hitBreakpointIds[0];
      }
      events.push(...(await request("events")).events);
      await delay(10);
    }
    throw Error("No project breakpoint at tick " + expected + ": " + JSON.stringify(events));
  }
  const absolute = await stopped(await request("configurationDone"), "17");
  const relative = await stopped(await request("continue"), "25");
  const periodic = await stopped(await request("continue"), "31");
  const rising = await stopped(await request("continue"), "40");
  assert.equal(session.status().breakEvent.value, "1");
  assert.equal(session.status().snapshot.values[pulse], "0");
  const change = await stopped(await request("continue"), "50");
  const falling = await stopped(await request("continue"), "60", change);
  assert.equal(await stopped(await request("continue"), "62"), periodic);
  assert.equal(await stopped(await request("continue"), "93"), periodic);
  assert.equal(new Set([absolute, relative, periodic, rising, change, falling]).size, 6);
  let resume = await request("continue");
  if (session.status().capabilities.timeSlotEntryBreakpoints) {
    await stopped(resume, "100");
    assert.equal(session.status().timeSlotPaused, true);
    assert.equal(session.status().snapshot.done, false);
    assert.equal(session.committedSnapshot().tick, "93");
    resume = await request("continue");
  }
  const events = [...resume.events];
  for (let attempt = 0; attempt < 120 && !events.some(({ event }) => event === "terminated"); attempt++) {
    await delay(10);
    events.push(...(await request("events")).events);
  }
  assert(events.some(({ event }) => event === "terminated"));
  assert.equal(session.committedSnapshot().done, true);
  assert.equal(session.committedSnapshot().tick, "100");
});

const orderedBreakpointDirectory = process.env.WAVE_TEST_VCS_ORDERED_BREAKPOINTS;
test("VCS VPI exposes each matching signal change before committing the slot", {
  skip: !orderedBreakpointDirectory,
  timeout: 20000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const { readVerdiBreakpoints } = require("../dist/wave-verdi-breakpoints");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-ordered-breakpoints-"));
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    stop: current => current.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const mark = "ordered_tb.mark";
  const other = "ordered_tb.other";
  const imported = await readVerdiBreakpoints("stop -change " + mark + "\nstop -change " + other + "\n", async () => undefined);
  const project = {
    format: "wave-workbench-project", version: 1, waveform: "archived.vcd",
    view: { chosen: [], simulationBreakpoints: [
      ...imported.items,
      { kind: "absolute", enabled: true, timeFs: "5000000" },
      { kind: "signal", enabled: true, signal: mark, edge: "falling",
        condition: other + " == 1'b1" },
      { kind: "absolute", enabled: true, timeFs: "0" },
    ] },
  };
  await fs.writeFile(path.join(root, "saved.waveproj"), JSON.stringify(project));
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(10000));
  const nextEvent = async response => {
    for (let attempt = 0; attempt < 300; attempt++) {
      const event = response.events.find(({ event }) => event === "stopped" || event === "terminated");
      if (event) return event;
      await delay(10);
      response = await request("events");
    }
    throw Error("No DAP stop or termination event.");
  };
  await request("initialize");
  await request("launch", {
    program: path.join(orderedBreakpointDirectory, "simv"), backend: "vcs",
    signals: [mark, other], breakpointProject: "saved.waveproj", stopOnEntry: false,
    vcsSignalBreakpointPause: "value-change",
  });
  assert.equal(session.status().snapshot.values[mark], "0");
  let response = await request("configurationDone");
  for (const [tick, ordinal, values, ids] of [
    ["0", 0, ["1", "0"], [1]],
    ["5000", undefined, ["1", "0"], [3]],
    ["5000", 1, ["0", "0"], [1]],
    ["5000", 2, ["1", "0"], [1]],
    ["5000", 3, ["1", "1"], [2]],
    ["5000", 4, ["0", "1"], [1, 4]],
  ]) {
    const hit = await nextEvent(response);
    const status = session.status();
    assert.equal(hit.event, "stopped");
    assert.equal(hit.body.reason, "breakpoint");
    assert.deepEqual(hit.body.hitBreakpointIds, ids);
    assert.equal(status.snapshot.tick, tick);
    assert.deepEqual([status.snapshot.values[mark], status.snapshot.values[other]], values);
    assert.equal(status.breakEvent?.ordinal, ordinal);
    assert.equal(status.signalChangePaused, ordinal !== undefined);
    assert.equal(status.timeSlotPaused, ordinal === undefined);
    assert.equal(session.committedSnapshot()?.tick, tick === "0" ? undefined : "0");
    if (ordinal === 4) {
      const exported = await exportLiveCapture(session, path.join(root, "evidence.vcd"), AbortSignal.timeout(5000));
      assert.equal(exported.end, "0");
    }
    response = await request("continue");
  }
  assert.equal((await nextEvent(response)).event, "terminated");
  assert.equal(session.committedSnapshot().tick, "9000");
  const page = await session.readWavePage(0n, 9000n, 8, AbortSignal.timeout(5000));
  assert.deepEqual(page.samples.map(sample => [
    sample.tick, sample.values[mark], sample.values[other],
  ]), [["0", "1", "0"], ["5000", "0", "1"], ["9000", "0", "1"]]);
});

const simultaneousBreakpointDirectory = process.env.WAVE_TEST_VCS_SIMULTANEOUS_BREAKPOINTS;
for (const mode of ["end-of-slot", "value-change", "switch to end-of-slot"]) {
  test("VCS " + mode + " breakpoint attach uses callback samples for simultaneous writes", {
    skip: !simultaneousBreakpointDirectory,
    timeout: 15000,
  }, async t => {
    const { AutomationDebugger } = require("../dist/wave-debug-tools");
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-simultaneous-breakpoints-"));
    let session;
    const createDebug = () => new AutomationDebugger({
      root, active: () => session,
      start: async (...args) => session = await LiveTraceSession.start(...args),
      stop: current => current.dispose(),
    });
    let debug = createDebug();
    t.after(async () => {
      debug.dispose();
      session?.dispose();
      session?.disposeWaveHistory();
      await fs.rm(root, { recursive: true, force: true });
    });
    const a = "simultaneous_tb.a";
    const b = "simultaneous_tb.b";
    await fs.writeFile(path.join(root, "saved.waveproj"), JSON.stringify({
      format: "wave-workbench-project", version: 1, waveform: "archived.vcd",
      view: { chosen: [], simulationBreakpoints: [
        { kind: "signal", enabled: true, signal: a, edge: "rising", condition: b + " == 1'b1" },
        { kind: "signal", enabled: true, signal: b, edge: "rising", condition: a + " == 1'b1" },
      ] },
    }));
    const request = (command, args = {}) =>
      debug.request({ command, arguments: args }, AbortSignal.timeout(10000));
    const nextEvent = async response => {
      for (let attempt = 0; attempt < 300; attempt++) {
        const event = response.events.find(({ event }) => event === "stopped" || event === "terminated");
        if (event) return event;
        await delay(10);
        response = await request("events");
      }
      throw Error("No DAP stop or termination event.");
    };
    await request("initialize");
    const program = path.resolve(simultaneousBreakpointDirectory, "simv");
    session = await LiveTraceSession.start(program, root, () => {}, { signals: [a] });
    assert.equal((await session.stepSlot()).snapshot.tick, "2000");
    await session.addSampleSignal(b);
    assert.equal(session.hasOrderedValueChanges(b), false);
    const attach = pauseMode => request("attach", {
      breakpointProject: "saved.waveproj", stopOnEntry: false, vcsSignalBreakpointPause: pauseMode,
    });
    await attach(mode === "end-of-slot" ? mode : "value-change");
    assert.equal(session.hasOrderedValueChanges(b), true);
    let response = await request("configurationDone");
    const expected = {
      "end-of-slot": [["4000", [2, 1], false], ["6000", [1, 2], false]],
      "value-change": [["4000", [2], true], ["4000", [1], true], ["6000", [1], true], ["6000", [2], true]],
      "switch to end-of-slot": [["4000", [2], true], ["6000", [1, 2], false]],
    }[mode];
    for (const [tick, ids, atChange] of expected) {
      const event = await nextEvent(response);
      assert.equal(event.event, "stopped");
      assert.equal(event.body.reason, "breakpoint");
      assert.deepEqual(event.body.hitBreakpointIds, ids);
      const status = session.status();
      assert.equal(status.snapshot.tick, tick);
      assert.equal(status.signalChangePaused, atChange);
      assert.deepEqual(status.snapshot.values, { [a]: "1", [b]: "1" });
      if (mode === "switch to end-of-slot" && atChange) {
        await request("disconnect", { terminateDebuggee: false });
        debug.dispose();
        debug = createDebug();
        await request("initialize");
        await attach("end-of-slot");
        response = await request("configurationDone");
      } else {
        response = await request("continue");
      }
    }
    assert.equal((await nextEvent(response)).event, "terminated");
    assert.equal(session.executionWindow("simultaneous_tb", "b", "2000", "9000").coverage.valueChangeEvents, undefined);
    const changes = session.executionWindow("simultaneous_tb", "b", "2001", "9000");
    assert.equal(changes.coverage.valueChangeEvents, true);
    assert.deepEqual(changes.events.map(event => event.tick), ["3000", "4000", "5000", "6000"]);
  });
}

const orderedReverseDirectory = process.env.WAVE_TEST_VCS_ORDERED_REVERSE;
test("VCS UCLI restores individual project signal hits at the same tick across sessions", {
  skip: !orderedReverseDirectory,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { readVerdiBreakpoints } = require("../dist/wave-verdi-breakpoints");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-ordered-reverse-"));
  const sessions = [];
  t.after(async () => {
    for (const session of sessions) session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const mark = "ordered_tb.mark";
  const other = "ordered_tb.other";
  const { items, skipped } = await readVerdiBreakpoints(
    "stop -change " + mark + "\nstop -change " + other + "\n", async () => undefined,
  );
  assert.deepEqual(skipped, []);
  await fs.writeFile(path.join(root, "ordered.waveproj"), JSON.stringify({
    format: "wave-workbench-project", version: 1, waveform: "archived.vcd",
    view: { chosen: [], simulationBreakpoints: items },
  }));
  async function open(checkpointPath) {
    const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
    sessions.push(debug);
    const request = (command, args = {}) =>
      debug.request({ command, arguments: args }, AbortSignal.timeout(10000));
    await request("initialize");
    await request("launch", {
      backend: "vcs-ucli", program: path.resolve(orderedReverseDirectory, "simv"),
      breakpointProject: "ordered.waveproj", vcsKeepFuture: true, vcsCheckpointDepth: 25,
      ...(checkpointPath ? { checkpointPath } : {}),
    });
    await request("configurationDone");
    return request;
  }
  async function hit(request, command, tick, markValue, otherValue) {
    const response = await request(command);
    const stopped = response.events.findLast(({ event }) => event === "stopped")?.body;
    assert.equal(response.body.tick, tick);
    assert.equal(stopped?.reason, "breakpoint");
    assert.equal(stopped.hitBreakpointIds.length, 1);
    for (const [expression, value] of [[mark, markValue], [other, otherValue]])
      assert.equal((await request("evaluate", { expression })).body.result, "'b" + value);
    return stopped.hitBreakpointIds[0];
  }
  let request = await open();
  await hit(request, "continue", "0", "1", "0");
  await hit(request, "continue", "5000", "0", "0");
  await hit(request, "continue", "5000", "1", "0");
  await hit(request, "continue", "5000", "1", "1");
  await hit(request, "continue", "5000", "0", "1");
  const checkpointPath = path.join(root, "saved");
  await request("waveSaveCheckpoint", { path: checkpointPath });
  const manifest = JSON.parse(await fs.readFile(path.join(checkpointPath, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.breakpointHistory.hits.map(([, tick, keys]) => [tick, JSON.parse(keys[0])[1].signal]),
    [["0", mark], ["5000", mark], ["5000", mark], ["5000", other], ["5000", mark]]);
  await request("terminate");
  request = await open(checkpointPath);
  const otherId = await hit(request, "reverseContinue", "5000", "1", "1");
  const markId = await hit(request, "reverseContinue", "5000", "1", "0");
  assert.notEqual(markId, otherId);
  assert.equal(await hit(request, "reverseContinue", "5000", "0", "0"), markId);
  assert.equal(await hit(request, "reverseContinue", "0", "1", "0"), markId);
  assert.equal(await hit(request, "continue", "5000", "0", "0"), markId);
  await request("terminate");
});

test("VCS UCLI restores absolute time breakpoint history and retains future deadlines", {
  skip: !orderedReverseDirectory,
  timeout: 45000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { readVerdiBreakpoints } = require("../dist/wave-verdi-breakpoints");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-time-reverse-"));
  const sessions = [];
  t.after(async () => {
    for (const session of sessions) session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const source = [0, 2, 5, 7].map(ns => "stop -absolute " + ns + "ns").join("\n");
  const { items, skipped } = await readVerdiBreakpoints(source, async () => undefined);
  assert.deepEqual(skipped, []);
  await fs.writeFile(path.join(root, "absolute.waveproj"), JSON.stringify({
    format: "wave-workbench-project", version: 1, waveform: "archived.vcd",
    view: { chosen: [], simulationBreakpoints: items },
  }));
  async function open(checkpointPath) {
    const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
    sessions.push(debug);
    const request = (command, args = {}) =>
      debug.request({ command, arguments: args }, AbortSignal.timeout(10000));
    await request("initialize");
    await request("launch", {
      backend: "vcs-ucli", program: path.resolve(orderedReverseDirectory, "simv"),
      breakpointProject: "absolute.waveproj", vcsKeepFuture: true,
      ...(checkpointPath ? { checkpointPath } : {}),
    });
    await request("configurationDone");
    return request;
  }
  async function hit(request, command, tick) {
    const result = await request(command);
    const stopped = result.events.findLast(({ event }) => event === "stopped")?.body;
    assert.equal(result.body.tick, tick);
    assert.equal(stopped?.reason, "breakpoint");
    assert.equal(stopped.hitBreakpointIds.length, 1);
    return stopped.hitBreakpointIds[0];
  }
  let request = await open();
  await hit(request, "continue", "2000");
  await hit(request, "continue", "5000");
  const checkpointPath = path.join(root, "saved");
  await request("waveSaveCheckpoint", { path: checkpointPath });
  const manifest = JSON.parse(await fs.readFile(path.join(checkpointPath, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.breakpointHistory.hits.map(([, tick, keys]) => [tick, JSON.parse(keys[0])[1].timeFs]),
    [["2000", "2000000"], ["5000", "5000000"]]);
  await request("terminate");
  request = await open(checkpointPath);
  const earlier = await hit(request, "reverseContinue", "2000");
  const activePoint = await request("continue");
  assert.equal(activePoint.body.tick, "5000");
  assert.match(activePoint.body.output, /UCLI-REV-AP/);
  assert.notEqual(await hit(request, "continue", "7000"), earlier);
  await request("terminate");
});

test("VCS UCLI archives relative time breakpoint history and native policy state", {
  skip: !orderedReverseDirectory,
  timeout: 60000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { readVerdiBreakpoints } = require("../dist/wave-verdi-breakpoints");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-relative-time-"));
  const sessions = [];
  t.after(async () => {
    for (const session of sessions) session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const { items, skipped } = await readVerdiBreakpoints([
    "stop -relative 2ns -repeat -skip 1 -condition {ordered_tb.mark === 1'b1}",
    "stop -relative 3ns -once -condition {ordered_tb.mark === 1'b1}",
    "stop -relative 3ns -skip 1",
    "stop -relative 8ns -once",
  ].join("\n"), async () => undefined);
  assert.deepEqual(skipped, []);
  await fs.writeFile(path.join(root, "relative.waveproj"), JSON.stringify({
    format: "wave-workbench-project", version: 1, waveform: "archived.vcd",
    view: { chosen: [], simulationBreakpoints: items },
  }));
  async function open(checkpointPath, vcsReverseContinueMode) {
    const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
    sessions.push(debug);
    const request = (command, args = {}) =>
      debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
    await request("initialize");
    await request("launch", {
      backend: "vcs-ucli", program: path.resolve(orderedReverseDirectory, "simv"),
      breakpointProject: "relative.waveproj", vcsKeepFuture: true,
      ...(checkpointPath ? { checkpointPath } : {}),
      ...(vcsReverseContinueMode ? { vcsReverseContinueMode } : {}),
    });
    await request("configurationDone");
    return request;
  }
  async function hit(request, command, tick) {
    const result = await request(command);
    const stopped = result.events.findLast(({ event }) => event === "stopped")?.body;
    assert.equal(result.body.tick, tick);
    assert.equal(stopped?.reason, "breakpoint");
    assert.equal(stopped.hitBreakpointIds.length, 1);
    return stopped.hitBreakpointIds[0];
  }
  const original = await open();
  const first = await hit(original, "continue", "3000");
  const periodic = await hit(original, "continue", "4000");
  assert.notEqual(first, periodic);
  assert.equal((await original("waveRunToTime", { timeFs: "5000000" })).body.tick, "5000");
  const checkpointPath = path.join(root, "saved");
  await original("waveSaveCheckpoint", { path: checkpointPath });
  await original("terminate");
  const reversed = await open(checkpointPath);
  assert.equal(await hit(reversed, "reverseContinue", "4000"), periodic);
  assert.notEqual(await hit(reversed, "reverseContinue", "3000"), periodic);
  await reversed("terminate");
  const resumed = await open(checkpointPath);
  assert.equal(await hit(resumed, "continue", "7000"), periodic);
  assert.notEqual(await hit(resumed, "continue", "8000"), periodic);
  assert.equal(await hit(resumed, "continue", "9000"), periodic);
  await resumed("terminate");
  const direct = await open(undefined, "native");
  await hit(direct, "continue", "3000");
  await hit(direct, "continue", "4000");
  assert.equal((await direct("waveRunToTime", { timeFs: "5000000" })).body.tick, "5000");
  for (const tick of ["3000", "1000"]) {
    const result = await direct("reverseContinue");
    assert.equal(result.body.tick, tick);
    const stopped = result.events.findLast(({ event }) => event === "stopped")?.body;
    assert.equal(stopped?.reason, "pause");
    assert.equal(stopped.hitBreakpointIds, undefined);
  }
  await direct("terminate");
});

test("VCS UCLI restores random state and a pending delayed NBA", {
  skip: !checkpointDirectory,
  timeout: 30000,
}, async (t) => {
  const { VcsUcliSession } = require("../dist/vcs-ucli");
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-checkpoint-"));
  const session = new VcsUcliSession(scratch);
  t.after(async () => {
    session.dispose();
    await fs.rm(scratch, { recursive: true, force: true });
  });
  const call = (action, args) =>
    session.invoke({ action, ...args }, AbortSignal.timeout(15000));
  const launched = await call("open", {
    program: path.join(checkpointDirectory, "simv"),
    reverse: true,
    plusargs: ["+ntb_random_seed=113"],
  });
  assert.equal(launched.reverseStep, true);
  const run = async (duration) => {
    const { output: time } = await call("run", { duration });
    const values = {};
    for (const field of ["first_value", "second_value", "scheduled", "observed"]) {
      values[field] = (await call("get", { path: "vcs_checkpoint_tb." + field })).output;
    }
    return { time, ...values };
  };
  await run("3ns");
  const { output: checkpoint } = await call("checkpoint", { label: "Before delayed NBA" });
  const before = await run("2ns");
  const after = await run("1ns");
  const completed = await run("1ns");
  assert.equal(before.scheduled, "'b0000");
  assert.notEqual(before.first_value, "'b" + "0".repeat(32));
  assert.equal(after.scheduled, "'b1010");
  assert.equal(after.observed, "'b1010");
  assert.notEqual(completed.second_value, "'b" + "0".repeat(32));
  await call("rewind", { checkpoint });
  assert.deepEqual(await run("2ns"), before);
  assert.deepEqual(await run("1ns"), after);
  assert.deepEqual(await run("1ns"), completed);
});

const nativeUvmDebugDirectory = process.env.WAVE_TEST_VCS_NATIVE_UVM_DEBUG;
const nativeUvmSequenceDirectory = process.env.WAVE_TEST_VCS_NATIVE_UVM_SEQUENCES;
const nativeUvmSequenceCatalogDirectory = process.env.WAVE_TEST_VCS_UVM_SEQUENCE_CATALOG;
test("VCS sequence field waves preserve same-tick changes and pin object identity", {
  skip: !nativeUvmSequenceCatalogDirectory,
  timeout: 45000,
}, async (t) => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const { Backend } = require("../dist/backend");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-sequence-fields-"));
  const stops = [];
  const session = new VcsDebugSession(root, (name, body) => {
    if (name === "stopped") stops.push(body);
  }, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: path.join(nativeUvmSequenceCatalogDirectory, "simv"), plusargs: ["+UVM_TR_RECORD"] });
  const request = (command, args = {}) => session.request(command, args);
  const to = tick => request("waveRunToTime", { timeFs: String(tick * 1000000) });
  const object = field => request("waveVcsUvmSequence", { path: "vcs_uvm_transactions_tb.unnamed$$_0." + field });
  const add = (selection, fields) => request("waveVcsCaptureSequenceFields", { ...selection, fields });
  await request("configurationDone");
  const { checkpoint: beforeObjects } = await request("waveCheckpoint", { label: "Before sequence objects" });
  await to(10);
  const first = await object("nested");
  await assert.rejects(add(first, ["m_sequence_state", "unknown_wave_member"]), /could not sample/);
  const a = await add(first, ["m_sequence_state", "m_inst_id"]);
  await to(11);
  const b = await add(await object("other"), ["m_sequence_state", "m_inst_id"]);
  const clock = "vcs_uvm_transactions_tb.link.clk";
  await request("waveVcsCaptureWaveSignals", { signals: [clock] });
  const { checkpoint: beforeRestart } = await request("waveCheckpoint", { label: "Before sequence restart" });
  assert.notEqual(a.fields[0], b.fields[0]);
  await to(19);
  const wave = session.sequenceFieldWave;
  const history = wave.readAfter(0, 1000);
  const states = (field, tick) => history.filter(row => row.tick === tick && field in row.values)
    .map(row => parseInt(row.values[field], 2));
  assert.deepEqual(states(a.fields[0], "10"), [8]);
  assert.deepEqual(states(b.fields[0], "10"), []);
  assert.deepEqual(states(b.fields[0], "11"), [8]);
  assert.deepEqual(states(a.fields[0], "13"), [64, 16, 32, 256, 2, 4, 8]);
  assert.deepEqual(states(b.fields[0], "13"), [64, 16, 32, 256]);
  assert.deepEqual(states(b.fields[0], "14"), [2, 4, 8]);
  assert.deepEqual(states(clock, "10"), []);
  assert.equal(states(clock, "13").length, 1);
  const filename = path.join(root, "mixed.vcd");
  const capture = await exportLiveCapture(wave, filename, AbortSignal.timeout(10000));
  assert.equal(capture.timing, "ordered-vcs-changes");
  assert.equal(capture.sampleStarts[a.fields[0]], "10");
  assert.equal(capture.sampleStarts[clock], "11");
  const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend"));
  t.after(() => backend.dispose());
  const meta = await backend.request("open", { path: filename });
  assert.equal(meta.supportsOrderedHistory, true);
  const names = new Map(meta.signals.map(signal => [signal.scope + "." + signal.name, signal.id]));
  const [fieldId, clockId] = [a.fields[0], clock].map(name => names.get(name));
  const query = await backend.request("query", {
    signals: [fieldId, clockId], start: "13", end: "13", preserveSameTick: true,
  });
  assert.deepEqual(query[fieldId].events.filter(([tick]) => tick === "13").map(([, value]) => parseInt(value, 2)),
    [64, 16, 32, 256, 2, 4, 8]);
  assert.deepEqual(query[clockId].events.filter(([tick]) => tick === "13").map(([, value]) => Number(value)), states(clock, "13"));
  assert.ok(stops.every(stop => !stop.hitBreakpointIds?.length));
  assert.equal((await request("waveReverseToTime", { timeFs: "12000000" })).tick, "12");
  assert.equal(wave.status().state, "exited");
  assert.deepEqual(wave.readAfter(0, 1000), history);
  const replay = session.sequenceFieldWave;
  assert.equal(replay.pass, 2);
  assert.equal(replay.status().snapshot.tick, "12");
  assert.deepEqual(Object.keys(replay.status().snapshot.values).sort(), [...a.fields, ...b.fields, clock].sort());
  await to(18);
  const replayFilename = path.join(root, "replay.vcd");
  const archivedReplay = await exportLiveCapture(replay, replayFilename, AbortSignal.timeout(10000));
  assert.equal(archivedReplay.pass, 2);
  assert.equal(archivedReplay.start, "12");
  const replayMeta = await backend.request("open", { path: replayFilename });
  const replayField = replayMeta.signals.find(signal => signal.scope + "." + signal.name === a.fields[0]);
  const replayQuery = await backend.request("query", {
    signals: [replayField.id], start: "13", end: "13", preserveSameTick: true,
  });
  assert.deepEqual(replayQuery[replayField.id].events.filter(([tick]) => tick === "13")
    .map(([, value]) => parseInt(value, 2)), states(a.fields[0], "13"));
  assert.deepEqual(wave.readAfter(0, 1000), history);
  assert.equal((await request("waveRestoreCheckpoint", { checkpoint: beforeRestart })).tick, "11");
  assert.equal(session.sequenceFieldWave.pass, 3);
  assert.equal(session.sequenceFieldWave.status().snapshot.tick, "11");
  assert.equal((await request("waveRestoreCheckpoint", { checkpoint: beforeObjects })).tick, "0");
  assert.equal(session.sequenceFieldWave.pass, 4);
  assert.deepEqual(Object.keys(session.sequenceFieldWave.status().snapshot.values), [clock]);
});

const nativeUvmFieldValues = process.env.WAVE_TEST_VCS_UVM_FIELD_VALUES;
test("VCS live capture routes real members to full-precision FSDB recordings", {
  skip: !process.env.WAVE_TEST_VCS_CLASS_REAL_PROGRAM,
  timeout: 30000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-class-real-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_CLASS_REAL_PROGRAM });
  await session.request("configurationDone", {});
  await session.request("waveRunToTime", { timeFs: "1000000" });
  const base = "vcs_fsdb_class_real_tb.";
  const capture = signal => session.request("waveVcsCaptureWaveSignals", { signals: [base + signal] });
  await assert.rejects(capture("obj.gain"), /requires the Wave Workbench VPI real reader.*native FSDB/);
  await assert.rejects(capture("obj.level"), /requires the Wave Workbench VPI real reader.*native FSDB/);
  await capture("heartbeat");
  await session.request("waveRunToTime", { timeFs: "4000000" });
  assert.equal(session.sequenceFieldWave.status().snapshot.values[base + "heartbeat"], "1");
});

test("VCS captures full-precision real members alongside RTL after rewinding", {
  skip: !process.env.WAVE_TEST_VCS_LIVE_REAL_PROGRAM,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const { Backend } = require("../dist/backend");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-live-real-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  const backend = new Backend(process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND ||
    path.resolve(__dirname, "../bin/wave-backend-independent"));
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    backend.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const go = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  await session.launch({ program: process.env.WAVE_TEST_VCS_LIVE_REAL_PROGRAM });
  await session.request("configurationDone", {});
  await go(1);
  const base = "vcs_fsdb_class_real_tb.";
  const signals = ["heartbeat", "obj.gain", "obj.level"].map(name => base + name);
  await session.request("waveVcsCaptureWaveSignals", { signals: signals.slice(0, 1) });
  await session.request("waveVcsCaptureWaveSignals", { signals: signals.slice(1) });
  assert.equal(session.sequenceFieldWave.status().snapshot.values[signals[1]], "-0.12345678901234566");
  const { checkpoint } = await session.request("waveCheckpoint", {});
  await go(6);
  const forward = session.sequenceFieldWave;
  await session.request("waveRestoreCheckpoint", { checkpoint });
  await go(6);
  assert.notEqual(session.sequenceFieldWave.pass, forward.pass);
  for (const capture of [forward, session.sequenceFieldWave]) {
    const file = path.join(root, "real-" + capture.pass + ".vcd");
    await exportLiveCapture(capture, file, AbortSignal.timeout(10000));
    const metadata = await backend.request("open", { path: file });
    const rows = signals.map(full => metadata.signals.find(row => row.scope + "." + row.name === full));
    assert(rows.every(Boolean));
    assert.deepEqual(rows.map(row => Boolean(row.real)), [false, true, true]);
    const ids = rows.map(row => row.id);
    const result = await backend.request("query", {
      signals: ids, start: "0", end: metadata.end, preserveSameTick: true,
    });
    const [clock, gain, level] = ids.map(id => result[id].events);
    assert.deepEqual(clock.map(([, value]) => value), ["0", "1"]);
    assert.deepEqual(gain.map(([, value]) => Number(value)),
      [-0.12345678901234566, 1.2345678901234567, -1.2345678901234567, 0.375]);
    assert.equal(gain[1][0], gain[2][0]);
    assert.deepEqual(level.map(([, value]) => Number(value)), [0.125, 0.5, 0.625]);
  }
});

test("VCS source observations retain ordered collection element changes across a checkpoint", {
  skip: !process.env.WAVE_TEST_VCS_COLLECTION_PROGRAM,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const { Backend } = require("../dist/backend");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const { readWaveProject, saveWaveProject } = require("../dist/project");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-collections-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  const backend = new Backend(process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND ||
    path.resolve(__dirname, "../bin/wave-backend-independent"));
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    backend.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const source = path.resolve(__dirname, "fixtures/trace/vcs_fsdb_class_aggregates_tb.sv");
  const sampleAt = [30, 31, 32, 33, 34].map(line => ({ file: source, line }));
  const go = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  await session.launch({ program: process.env.WAVE_TEST_VCS_COLLECTION_PROGRAM });
  await session.request("configurationDone", {});
  await go(1);
  const elements = ['dynamic_words[2]', 'string_queue[0]', 'sparse_words["first"]', 'sparse_words["second"]']
    .map(value => "arrays_tb.obj." + value);
  const { signals } = await session.request("waveVcsCaptureCollectionElements", { elements, sampleAt });
  const { checkpoint } = await session.request("waveCheckpoint", {});
  assert.equal((await go(5)).tick, "5");
  const original = session.sequenceFieldWave;
  await session.request("waveRestoreCheckpoint", { checkpoint });
  assert.equal((await go(5)).tick, "5");
  assert.notEqual(original.pass, session.sequenceFieldWave.pass);
  const binary = value => JSON.stringify("'b" + value.toString(2).padStart(32, "0"));
  const expected = [
    [["1", "<unavailable>"], ["3", binary(0)], ["3", binary(7)]],
    [["1", '"first"'], ["3", '"second"']],
    [["1", binary(5)], ["3", "<unavailable>"]],
    [["1", "<unavailable>"], ["3", binary(8)]],
  ];
  for (const wave of [original, session.sequenceFieldWave]) {
    const file = path.join(root, "collection-" + wave.pass + ".vcd");
    const evidence = await exportLiveCapture(wave, file, AbortSignal.timeout(5000));
    assert.deepEqual(evidence.sourceObservations, Object.fromEntries(signals.map(signal => [signal, sampleAt])));
    const metadata = await backend.request("open", { path: file });
    const channels = signals.map(signal => metadata.signals.find(row => row.scope + "." + row.name === signal));
    assert(channels.every(row => row?.text));
    const ids = channels.map(row => row.id);
    const result = await backend.request("query", { signals: ids, start: "1", end: "5", preserveSameTick: true });
    assert.deepEqual(ids.map(id => result[id].events), expected);
    const project = file.replace(/\.vcd$/, ".waveproj");
    await saveWaveProject(project, file, { chosen: channels, start: 1, end: 5 }, undefined,
      undefined, undefined, undefined, undefined, evidence);
    assert.deepEqual((await readWaveProject(project)).liveEvidence.sourceObservations, evidence.sourceObservations);
  }
});

test("VCS samples composite collection elements and fields with dotted associative keys", {
  skip: !process.env.WAVE_TEST_VCS_COLLECTION_STRUCT_PROGRAM,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const { Backend } = require("../dist/backend");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-collection-struct-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  const backend = new Backend(process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND ||
    path.resolve(__dirname, "../bin/wave-backend-independent"));
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    backend.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const source = path.resolve(__dirname, "fixtures/trace/vcs_collection_struct_tb.sv");
  const sampleAt = [26, 27, 28, 29, 30, 33].map(line => ({ file: source, line }));
  const go = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  await session.launch({ program: process.env.WAVE_TEST_VCS_COLLECTION_STRUCT_PROGRAM });
  await session.request("configurationDone", {});
  await go(1);
  const base = "collection_struct_tb.";
  const elements = ["words[0]", "words[0].code", "queue[0].title", 'slots["Lane.A"].count'].map(path => base + path);
  const discover = path => session.request("waveVcsDiscoverCollectionElements", { path: base + path });
  assert.deepEqual((await discover("words")).tracks, [
    { path: base + "words[0]", kind: "PACKED_STRUCT" },
    { path: base + "words[0].code", kind: "VECTOR" },
    { path: base + "words[0].valid", kind: "BASE" },
  ]);
  assert((await discover("queue")).tracks.some(track => track.path === base + "queue[0].title"));
  const slots = await discover("slots");
  assert.equal(slots.keysUnavailable, false);
  assert.equal(slots.truncated, false);
  assert(slots.tracks.some(track => track.path === base + 'slots["Lane.A"].count'));
  const { signals } = await session.request("waveVcsCaptureCollectionElements", { elements, sampleAt });
  assert.equal(signals[3], 'vcs_collections.collection_struct_tb.slots["Lane%2EA"].count');
  assert.equal((await go(4)).tick, "4");
  assert.deepEqual((await discover("slots")).tracks, []);
  assert((await discover("queue")).tracks.some(track => track.path === base + "queue[1].title"));
  assert.equal((await go(6)).tick, "6");
  assert.deepEqual(await discover("slots"), slots);
  const file = path.join(root, "collection-struct.vcd");
  const evidence = await exportLiveCapture(session.sequenceFieldWave, file, AbortSignal.timeout(5000));
  assert.deepEqual(evidence.sourceObservations[signals[3]], sampleAt);
  const metadata = await backend.request("open", { path: file });
  const channels = signals.map(signal => metadata.signals.find(row => row.scope + "." + row.name === signal));
  assert(channels.every(row => row?.text));
  const ids = channels.map(row => row.id);
  const result = await backend.request("query", { signals: ids, start: "1", end: "6", preserveSameTick: true });
  const values = id => result[id].events.map(([tick, value]) =>
    [tick, value === "<unavailable>" ? value : JSON.parse(value)]);
  assert.deepEqual(values(ids[0]), [
    ["1", "(code => 'b01000010,valid => 'bz)"],
    ["3", "(code => 'bxxxxxxxx,valid => 'bz)"],
    ["3", "(code => 'b01010011,valid => 'bz)"],
  ]);
  assert.deepEqual(values(ids[1]), [["1", "'b01000010"], ["3", "'bxxxxxxxx"], ["3", "'b01010011"]]);
  assert.deepEqual(values(ids[2]), [["1", "first"], ["3", "second"]]);
  const bits = value => "'b" + value.toString(2).padStart(32, "0");
  assert.deepEqual(values(ids[3]), [
    ["1", bits(17)], ["3", bits(18)], ["3", "<unavailable>"], ["5", bits(40)],
  ]);
});

test("VCS samples associative members whose keys contain quotes or backslashes", {
  skip: !process.env.WAVE_TEST_VCS_ESCAPED_KEYS_PROGRAM,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const { Backend } = require("../dist/backend");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-escaped-key-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  const backend = new Backend(process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND ||
    path.resolve(__dirname, "../bin/wave-backend-independent"));
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    backend.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_ESCAPED_KEYS_PROGRAM });
  await session.request("configurationDone", {});
  const go = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  await go(1);
  const base = "vcs_collection_escaped_keys_tb.slots";
  const catalog = await session.request("waveVcsDiscoverCollectionElements", { path: base });
  const quote = catalog.tracks.find(track => track.path.includes('a\\"b') && track.path.endsWith(".count"));
  const slash = catalog.tracks.find(track => track.path.includes("c\\d") && track.path.endsWith(".title"));
  assert(quote && slash, JSON.stringify(catalog));
  const source = path.resolve(__dirname, "fixtures/trace/vcs_collection_escaped_keys_tb.sv");
  const elements = [quote.path, slash.path];
  const sampleAt = [21, 22, 23, 24, 27].map(line => ({ file: source, line }));
  const { signals } = await session.request("waveVcsCaptureCollectionElements", { elements, sampleAt });
  await go(6);
  const filename = path.join(root, "escaped-keys.vcd");
  await exportLiveCapture(session.sequenceFieldWave, filename, AbortSignal.timeout(5000));
  const meta = await backend.request("open", { path: filename });
  const ids = signals.map(name => meta.signals.find(row => row.scope + "." + row.name === name)?.id);
  assert(ids.every(Boolean));
  const result = await backend.request("query", { signals: ids, start: "1", end: "6", preserveSameTick: true });
  const changes = id => result[id].events.map(([time, value]) =>
    [time, value === "<unavailable>" ? value : JSON.parse(value)]);
  const binary = value => "'b" + value.toString(2).padStart(32, "0");
  assert.deepEqual(changes(ids[0]), [["1", binary(2)], ["3", binary(8)], ["3", binary(9)],
    ["3", "<unavailable>"], ["5", binary(25)]]);
  assert.deepEqual(changes(ids[1]), [["1", "slash"], ["3", "updated"]]);
});

test("VCS discovers nested real members of escaped associative keys and preserves full precision", {
  skip: !process.env.WAVE_TEST_VCS_ESCAPED_REAL_PROGRAM,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const { Backend } = require("../dist/backend");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-escaped-real-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  const backend = new Backend(process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND ||
    path.resolve(__dirname, "../bin/wave-backend-independent"));
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    backend.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_ESCAPED_REAL_PROGRAM });
  await session.request("configurationDone", {});
  const go = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  await go(1);
  const { tracks } = await session.request("waveVcsDiscoverCollectionElements", {
    path: "vcs_collection_escaped_real_tb.slots",
  });
  const gain = tracks.find(track => track.path.endsWith(".sample.gain"));
  const fraction = tracks.find(track => track.path.endsWith(".sample.fraction"));
  const parent = tracks.find(track => track.kind === "CLASS");
  const sample = tracks.find(track => track.path.endsWith(".sample"));
  assert.equal(gain?.kind, "REAL");
  assert.equal(fraction?.kind, "REAL");
  assert.equal(sample?.kind, "STRUCT");
  assert.equal(parent?.path, sample.path.slice(0, -".sample".length));
  const source = path.resolve(__dirname, "fixtures/trace/vcs_collection_escaped_real_tb.sv");
  const sampleAt = [19, 20, 21, 22, 25].map(line => ({ file: source, line }));
  const { signals } = await session.request("waveVcsCaptureCollectionElements", {
    elements: [gain.path, fraction.path, parent.path, sample.path], sampleAt,
  });
  const { checkpoint } = await session.request("waveCheckpoint", {});
  await go(6);
  const forward = session.sequenceFieldWave;
  await session.request("waveRestoreCheckpoint", { checkpoint });
  await go(6);
  assert.notEqual(session.sequenceFieldWave.pass, forward.pass);
  for (const capture of [forward, session.sequenceFieldWave]) {
    const file = path.join(root, "escaped-real-" + capture.pass + ".vcd");
    await exportLiveCapture(capture, file, AbortSignal.timeout(5000));
    const metadata = await backend.request("open", { path: file });
    const rows = signals.map(name => metadata.signals.find(row => row.scope + "." + row.name === name));
    assert.deepEqual(rows.map(row => row?.real ?? false), [true, true, false, false]);
    assert.equal(rows[2].text, true);
    assert.equal(rows[3].text, true);
    const ids = rows.map(row => row.id);
    const result = await backend.request("query", {
      signals: ids, start: "1", end: "6", preserveSameTick: true,
    });
    const values = id => result[id].events.map(([tick, value]) => [tick, value === "nan" ? value : Number(value)]);
    assert.deepEqual(values(ids[0]), [["1", -0.12345678901234566], ["3", 1.2345678901234567],
      ["3", -1.2345678901234567], ["3", "nan"], ["5", 0.375]]);
    assert.deepEqual(values(ids[1]), [["1", 0.125], ["3", 0.625], ["3", "nan"], ["5", 0.125]]);
    const record = (gain, fraction) => ({
      count: "'b00000000000000000000000000000010", gain, fraction,
      state: "'b01xz", label: 'label with "quote" and \\slash',
    });
    const snapshots = [
      ["1", record("-0.12345678901234566", "0.125")],
      ["3", record("1.2345678901234567", "0.125")],
      ["3", record("-1.2345678901234567", "0.125")],
      ["3", record("-1.2345678901234567", "0.625")],
      ["3", "<unavailable>"],
      ["5", record("0.375", "0.125")],
    ];
    const decode = (id) => result[id].events.map(([tick, value]) =>
      [tick, value === "<unavailable>" ? value : JSON.parse(value)]);
    assert.deepEqual(decode(ids[3]), snapshots);
    assert.deepEqual(decode(ids[2]), snapshots.map(([tick, sample]) =>
      [tick, typeof sample === "string" ? sample : { sample }]));
  }
});

test("VCS automatically samples ordered collection changes and rebinds after a checkpoint", {
  skip: !process.env.WAVE_TEST_VCS_AUTO_COLLECTION_PROGRAM,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-auto-collection-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_AUTO_COLLECTION_PROGRAM });
  await session.request("configurationDone", {});
  const go = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  await go(1);
  const scope = "vcs_collection_escaped_real_tb";
  const design = await session.request("waveVcsBrowseDesign", { scope });
  assert.deepEqual(design.collections, [{ path: scope + ".slots", kind: "ARRAY_ASSOC" }]);
  assert(design.signals.some(({ path }) => path === scope + ".marker"));
  const { tracks } = await session.request("waveVcsDiscoverCollectionElements", { path: scope + ".slots" });
  const gain = tracks.find(track => track.path.endsWith(".sample.gain"));
  const sample = tracks.find(track => track.path.endsWith(".sample"));
  const { signals: [real, aggregate] } = await session.request("waveVcsCaptureCollectionElements", {
    elements: [gain.path, sample.path], observation: "statements",
  });
  const { checkpoint } = await session.request("waveCheckpoint", {});
  await go(6);
  const forward = session.sequenceFieldWave;
  await session.request("waveRestoreCheckpoint", { checkpoint });
  await go(6);
  const replay = session.sequenceFieldWave;
  assert.notEqual(replay.pass, forward.pass);
  for (const capture of [forward, replay]) {
    const changes = path => capture.readAfter(0, 100).flatMap(({ tick, values }) =>
      values[path] === undefined ? [] : [[tick, values[path]]]);
    assert.deepEqual(changes(real), [
      ["1", "-0.12345678901234566"], ["3", "1.2345678901234567"], ["3", "-1.2345678901234567"],
      ["3", "nan"], ["5", "0.375"],
    ]);
    assert.deepEqual(changes(aggregate).map(([tick, value]) =>
      [tick, value === "<unavailable>" ? value : JSON.parse(value).fraction]),
    [["1", "0.125"], ["3", "0.125"], ["3", "0.125"], ["3", "0.625"], ["3", "<unavailable>"], ["5", "0.125"]]);
    const metadata = await exportLiveCapture(capture, path.join(root, "pass-" + capture.pass + ".vcd"),
      AbortSignal.timeout(5000));
    assert.deepEqual(metadata.statementObservations, { [real]: scope, [aggregate]: scope });
    assert.equal(metadata.sourceObservations, undefined);
  }
});

test("VCS fixed object captures a later cross-module alias and restores through it", {
  skip: !process.env.WAVE_TEST_VCS_FIXED_OBJECT_ALIAS,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-fixed-object-alias-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_FIXED_OBJECT_ALIAS });
  await session.request("configurationDone", {});
  const move = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const handle = "cross_tb.watched";
  await move(1);
  const { identity, pause } = await session.request("waveVcsDiscoverObjectTracks", { path: handle });
  assert.match(identity, / @\d+$/);
  const { signals: [member, snapshot] } = await session.request("waveVcsCaptureObjectTracks", {
    path: handle, identity, pause, elements: [handle + ".value", handle],
  });
  await move(5);
  const { checkpoint } = await session.request("waveCheckpoint", {});
  await move(9);
  const samples = (signal, decode) => session.sequenceFieldWave.readAfter(0, 100)
    .flatMap(({ tick, values }) => values[signal] === undefined ? [] : [[tick, decode(JSON.parse(values[signal]))]]);
  const bits = value => Number.parseInt(value.slice(2), 2);
  const expected = [["1", 3], ["4", 7], ["4", 8], ["6", 10]];
  assert.deepEqual(samples(member, bits), expected);
  assert.deepEqual(samples(snapshot, value => bits(value.value)), expected);
  const { checkpoint: released } = await session.request("waveCheckpoint", {});
  await move(10);
  await session.request("waveRestoreCheckpoint", { checkpoint: released });
  const missing = session.sequenceFieldWave;
  assert.equal(missing.pass, 2);
  assert.deepEqual(missing.status().snapshot.values, {
    [member]: "<unavailable>",
    [snapshot]: "<unavailable>",
  });
  const evidence = await exportLiveCapture(missing, path.join(root, "released.vcd"), AbortSignal.timeout(5000));
  assert.deepEqual({ ...evidence.sampleStarts }, { [member]: "9", [snapshot]: "9" });
  await move(10);
  assert.deepEqual(missing.status().snapshot.values, {
    [member]: "<unavailable>",
    [snapshot]: "<unavailable>",
  });
  await session.request("waveRestoreCheckpoint", { checkpoint });
  await move(9);
  assert.equal(session.sequenceFieldWave.pass, 3);
  assert.deepEqual(samples(member, bits), [["5", 8], ["6", 10]]);
});

test("VCS deposits integral values through object and watch selections at the current pause", {
  skip: !process.env.WAVE_TEST_VCS_FIXED_OBJECT_CONTAINER,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-deposit-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_FIXED_OBJECT_CONTAINER });
  await session.request("configurationDone", {});
  const run = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const objectPath = "container_tb.watched";
  const memberPath = objectPath + ".value";
  const watch = expression => session.request("evaluate", { expression, context: "watch" });
  const deposit = args => session.request("waveVcsDepositDebugValue", args);
  await run(1);
  const { variablesReference: parentReference } = await watch(objectPath);
  const { variables } = await session.request("variables", { variablesReference: parentReference });
  assert.equal(variables.find(row => row.name === "value").__vscodeVariableMenuContext, "waveVcsEditableMember");
  const selection = { parentReference, memberPath };
  const { value, pause, binding } = await deposit(selection);
  assert.equal(value, "'b0011");
  assert.equal((await deposit({ watchParent: objectPath, memberPath })).value, "'b0011");
  const rejected = JSON.stringify([memberPath, -1, null, null, null]);
  await assert.rejects(deposit({ ...selection, pause, binding: rejected, value: "9" }), /binding changed/);
  assert.equal((await deposit(selection)).value, "'b0011");
  const { value: changed } = await deposit({ ...selection, pause, binding, value: "9" });
  assert.equal(changed, "'b1001");
  assert.equal((await watch(memberPath)).type, "VCS integral value");
  assert.equal((await deposit({ watchExpression: memberPath, pause, value: "4'bx01z" })).value, "'bx01z");
  assert.equal(session.waveRestartState(), undefined);
  await run(3);
  await assert.rejects(deposit({ ...selection, pause, value: "0" }), /simulation moved/);
  const alias = "container_tb.owner.queue[0].value";
  assert.equal((await watch(alias)).result, "'bx01z");
  assert.equal((await deposit({ watchExpression: alias, value: "-2" })).value, "'b1110");
  await run(5);
  assert.equal((await watch(alias)).result, "'b1000");
});

test("VCS fixed object follows collection and active task aliases across checkpoints", {
  skip: !process.env.WAVE_TEST_VCS_FIXED_OBJECT_CONTAINER,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-fixed-object-container-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_FIXED_OBJECT_CONTAINER });
  await session.request("configurationDone", {});
  const move = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const handle = "container_tb.watched";
  await move(1);
  const { identity, pause } = await session.request("waveVcsDiscoverObjectTracks", { path: handle });
  assert.match(identity, / @\d+$/);
  const { signals: [member, snapshot] } = await session.request("waveVcsCaptureObjectTracks", {
    path: handle, identity, pause, elements: [handle + ".value", handle],
  });
  await move(3);
  const listing = await session.request("waveVcsBrowseObjects", { scope: "container_tb.owner" });
  const forPath = suffix => listing.objects.find(row => row.path === "container_tb.owner." + suffix);
  const key = forPath('by_key["only.key|ref"]');
  assert.equal(key?.identity, identity);
  // This VCS build reports signed integral keys as padded unsigned bit patterns.
  const numericKey = forPath("by_number[04294967279]");
  assert.equal(numericKey?.identity, identity);
  assert.notEqual(forPath('by_key["other"]')?.identity, identity);
  assert.equal(forPath('by_key["empty"]')?.state, "null");
  const found = await session.request("waveVcsObjectReferences", { variablesReference: key.reference });
  assert.equal(found.identity, identity);
  assert.deepEqual(found.references.map(row => row.path), [
    'container_tb.owner.by_key["only.key|ref"]', numericKey.path,
    "container_tb.owner.queue[0]", handle,
  ]);
  assert.deepEqual(await session.request("waveVcsDeclaration", { variablesReference: key.reference }), {
    file: path.resolve(__dirname, "fixtures/trace/vcs_fixed_object_container_tb.sv"), line: 17,
  });
  assert.equal(found.unavailable, 0);
  const arrayObject = await session.request("waveVcsDiscoverObjectTracks", { variablesReference: key.reference });
  assert.equal(arrayObject.identity, identity);
  assert.equal(arrayObject.fixedOnly, false);
  const { signals: [arrayField] } = await session.request("waveVcsCaptureObjectTracks", {
    variablesReference: key.reference, pause: arrayObject.pause, identity, elements: [arrayObject.path + ".value"],
  });
  assert.equal(arrayField, 'vcs_objects.container_tb.owner.by_key["only%2Ekey%7Cref"]@1.value');
  await move(5);
  const { checkpoint: queue } = await session.request("waveCheckpoint", {});
  await move(7);
  const { checkpoint: associative } = await session.request("waveCheckpoint", {});
  const source = { path: path.resolve(__dirname, "fixtures/trace/vcs_fixed_object_container_tb.sv") };
  const lines = (await fs.readFile(source.path, "utf8")).split("\n");
  const line = lines.findIndex(text => text.includes("alias_in_frame.value = 12")) + 1;
  const { breakpoints } = await session.request("setBreakpoints", { source, breakpoints: [{ line }] });
  assert.equal(breakpoints[0].verified, true);
  await move(11);
  assert.equal((await session.request("waveSimulationPosition", {})).tick, "10");
  const { threads } = await session.request("threads", {});
  const { stackFrames } = await session.request("stackTrace", { threadId: threads[0].id });
  const frameId = stackFrames[0].id;
  const { scopes } = await session.request("scopes", { frameId });
  const vars = async variablesReference => (await session.request("variables", { variablesReference })).variables;
  const alias = (await vars(scopes.find(scope => scope.name === "Locals").variablesReference))
    .find(row => row.name === "alias_in_frame");
  const watchedAlias = await session.request("evaluate", { expression: "alias_in_frame", context: "watch", frameId });
  const field = (await vars(alias.variablesReference)).find(row => row.name === "value");
  const memberSelector = { parentReference: alias.variablesReference, memberPath: field.evaluateName };
  const objectSelector = { watchExpression: "alias_in_frame" };
  assert.ok(watchedAlias.variablesReference);
  const localObject = await session.request("waveVcsDiscoverObjectTracks", objectSelector);
  const localMember = await session.request("waveVcsDiscoverObjectTracks", memberSelector);
  assert.equal(localObject.identity, identity);
  assert.equal(localObject.fixedOnly, true);
  assert.equal(localMember.member, localObject.path + ".value");
  assert.deepEqual(localMember.tracks.map(row => row.path), [localMember.member]);
  await assert.rejects(session.request("waveVcsCaptureObjectTracks", {
    ...memberSelector, pause: localMember.pause, elements: [localMember.member],
  }), /requires its current VCS object ID/);
  const { signals: [localField] } = await session.request("waveVcsCaptureObjectTracks", {
    ...memberSelector, pause: localMember.pause, identity, elements: [localMember.member],
  });
  const { signals: [localSnapshot] } = await session.request("waveVcsCaptureObjectTracks", {
    ...objectSelector, pause: localObject.pause, identity, elements: [localObject.path],
  });
  const { checkpoint: local } = await session.request("waveCheckpoint", {});
  await session.request("setBreakpoints", { source, breakpoints: [] });
  await move(13);

  const samples = (signal, decode) => session.sequenceFieldWave.readAfter(0, 100)
    .flatMap(({ tick, values }) => values[signal] === undefined ? [] : [[tick, decode(JSON.parse(values[signal]))]]);
  const bits = value => Number.parseInt(value.slice(2), 2);
  const assertSamples = expected => {
    assert.deepEqual(samples(member, bits), expected);
    assert.deepEqual(samples(snapshot, value => bits(value.value)), expected);
  };
  assertSamples([["1", 3], ["4", 7], ["4", 8], ["6", 10], ["6", 11], ["10", 12], ["10", 13]]);
  assert.deepEqual(samples(localField, bits), [["10", 11], ["10", 12], ["10", 13]]);
  assert.deepEqual(samples(localSnapshot, value => bits(value.value)), [["10", 11], ["10", 12], ["10", 13]]);
  assert.deepEqual(samples(arrayField, bits), [["3", 3], ["4", 7], ["4", 8], ["6", 10], ["6", 11], ["10", 12], ["10", 13]]);
  await assert.rejects(session.request("waveVcsCaptureObjectTracks", {
    ...memberSelector, pause: localMember.pause, identity, elements: [localMember.member],
  }), /simulation position changed/);
  await session.request("waveRestoreCheckpoint", { checkpoint: local });
  await move(13);
  assert.equal(session.sequenceFieldWave.pass, 2);
  assertSamples([["10", 11], ["10", 12], ["10", 13]]);
  await session.request("waveRestoreCheckpoint", { checkpoint: associative });
  await move(13);
  assert.equal(session.sequenceFieldWave.pass, 3);
  assertSamples([["7", 11], ["10", 12], ["10", 13]]);
  await session.request("waveRestoreCheckpoint", { checkpoint: queue });
  await move(13);
  assert.equal(session.sequenceFieldWave.pass, 4);
  assertSamples([["5", 8], ["6", 10], ["6", 11], ["10", 12], ["10", 13]]);
});

test("VCS object tracks preserve reference changes and packed member coordinates", {
  skip: !process.env.WAVE_TEST_VCS_OBJECT_REFERENCE_WAVE,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-object-references-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_OBJECT_REFERENCE_WAVE });
  await session.request("configurationDone", {});
  const move = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const discover = path => session.request("waveVcsDiscoverObjectTracks", { path });
  const capture = (path, { pause, identity }, references, elements = []) =>
    session.request("waveVcsCaptureObjectTracks", { path, pause, identity, references, elements });
  await move(1);
  const handle = "pointer_tb.watched";
  const { pause, identity, tracks } = await discover(handle);
  const memberNames = ["value", "negative_index", "descending", "matrix[-1]", "matrix[0]", "state",
    "packet.raw", "packet.fields.flags", "packet.fields.count"];
  const packed = memberNames.map(name => handle + "." + name);
  const ranges = [[4, 7], [-2, 1], [15, 12], [4, 7], [4, 7], [3, 0], [-3, 3], [4, 7], [2, 0]];
  assert.deepEqual(packed.map(path => tracks.find(track => track.path === path)?.range), ranges);
  const { signals: [snapshot, reference] } = await capture(handle, { pause }, [handle], [handle]);
  const { signals: [fixed] } = await capture(handle, { pause, identity }, [handle]);
  const { signals: packedChannels } = await session.request("waveVcsCaptureObjectTracks", { path: handle, pause, packed });
  const { signals: [fixedMember] } = await session.request("waveVcsCaptureObjectTracks", {
    path: handle, pause, identity, packed: [packed[0]],
  });
  const { signals: [fixedSlice] } = await session.request("waveVcsCaptureObjectTracks", {
    path: handle, pause, identity, packed: [packed[3]],
  });
  const box = "pointer_tb.box";
  const { signals: [nested] } = await capture(box, await discover(box), [box + ".child"]);
  await assert.rejects(capture(handle, { pause }, [handle + ".value"]), /currently available object tracks/);
  const { checkpoint: first } = await session.request("waveCheckpoint", {});
  await move(5);
  const { checkpoint: empty } = await session.request("waveCheckpoint", {});
  await move(7);

  const samples = signal => session.sequenceFieldWave.readAfter(0, 100)
    .flatMap(({ tick, values }) => values[signal] === undefined ? [] : [[tick, values[signal]]]);
  const followed = samples(reference);
  const firstPointer = followed[0][1];
  const otherPointer = followed[1][1];
  assert.match(firstPointer, /^0x[0-9a-f]{16}$/);
  assert.match(otherPointer, /^0x[0-9a-f]{16}$/);
  assert.notEqual(firstPointer, otherPointer);
  assert.deepEqual(followed, [["1", firstPointer], ["2", otherPointer], ["2", "null"], ["2", firstPointer],
    ["4", "null"], ["6", otherPointer]]);
  assert.deepEqual(samples(nested), followed);
  assert.deepEqual(samples(fixed), [["1", firstPointer]]);
  assert.equal(samples(snapshot).some(([tick, value]) => tick === "2" && value === "null"), true);
  const initialValues = ["0011", "1x0z", "1010", "10xz", "0110", "1100", "01xz110", "01xz", "110"];
  for (const [index, channel] of packedChannels.entries()) {
    const value = initialValues[index];
    assert.equal(session.sequenceFieldWave.kind(channel), "digital");
    assert.deepEqual(session.sequenceFieldWave.packedRange(channel), ranges[index]);
    const missing = "x".repeat(value.length);
    assert.deepEqual(samples(channel), [["1", value], ["2", missing], ["2", value], ["4", missing], ["6", value]]);
  }
  assert.deepEqual(samples(fixedMember), [["1", "0011"]]);
  assert.deepEqual(samples(fixedSlice), [["1", "10xz"]]);
  const filename = path.join(root, "references.vcd");
  const metadata = await exportLiveCapture(session.sequenceFieldWave, filename, AbortSignal.timeout(5000));
  assert.equal(metadata.sampleStarts[reference], "1");
  assert.equal(metadata.statementObservations[reference], "pointer_tb");
  const vcd = await fs.readFile(filename, "utf8");
  for (const [index, path] of memberNames.entries()) {
    const name = path.split(".").at(-1);
    assert.ok(vcd.split("\n").some(line => line.startsWith("$var wire " + initialValues[index].length + " ") &&
      line.endsWith(" " + name + " [" + ranges[index].join(":") + "] $end")));
  }
  await session.request("waveRestoreCheckpoint", { checkpoint: empty });
  await move(7);
  assert.deepEqual(samples(reference).map(([tick, value]) => [tick, value === "null"]), [["5", true], ["6", false]]);
  assert.deepEqual(samples(nested), samples(reference));
  for (const [index, channel] of packedChannels.entries()) {
    assert.deepEqual(session.sequenceFieldWave.packedRange(channel), ranges[index]);
    assert.deepEqual(samples(channel), [["5", "x".repeat(initialValues[index].length)], ["6", initialValues[index]]]);
  }
  await session.request("waveRestoreCheckpoint", { checkpoint: first });
  await move(7);
  const replay = samples(reference);
  assert.deepEqual(replay, [["1", replay[0][1]], ["2", replay[1][1]], ["2", "null"], ["2", replay[0][1]],
    ["4", "null"], ["6", replay[1][1]]]);
  assert.notEqual(replay[0][1], replay[1][1]);
  assert.deepEqual(samples(fixed), [["1", replay[0][1]]]);
  assert.deepEqual(session.sequenceFieldWave.packedRange(fixedSlice), [4, 7]);
  assert.deepEqual(samples(fixedSlice), [["1", "10xz"]]);
});

test("VCS statement sampling follows collection writes in class methods and NBA updates", {
  skip: !process.env.WAVE_TEST_VCS_AUTO_COLLECTION_METHODS_PROGRAM,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-collection-statements-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_AUTO_COLLECTION_METHODS_PROGRAM });
  await session.request("configurationDone", {});
  const go = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  await go(1);
  const scope = "vcs_collection_statements_tb";
  const { signals: [array, queue] } = await session.request("waveVcsCaptureCollectionElements", {
    elements: [scope + ".item.values[0]", scope + ".item.queue[0]"], observation: "statements",
  });
  await go(4);
  const changes = path => session.sequenceFieldWave.readAfter(0, 100).flatMap(({ tick, values }) =>
    values[path] === undefined ? [] : [[tick, JSON.parse(values[path])]]);
  assert.deepEqual(changes(array).map(([tick, value]) => [tick, Number.parseInt(value.slice(2), 2)]),
    [["1", 1], ["3", 7], ["3", 9], ["3", 11], ["3", 14]]);
  assert.deepEqual(changes(queue), [["1", "first"], ["3", "second"], ["3", "first"]]);
});

test("VCS collection sampling preserves forwarded ref writes through replay", {
  skip: !process.env.WAVE_TEST_VCS_AUTO_COLLECTION_PACKAGE_PROGRAM,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-collection-package-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_AUTO_COLLECTION_PACKAGE_PROGRAM });
  await session.request("configurationDone", {});
  const go = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  await go(1);
  const scope = "vcs_collection_package_tb";
  const childScope = scope + ".child[0]";
  const otherChildScope = scope + ".child[1]";
  const elements = [scope + ".item", scope + ".other", childScope + ".item", otherChildScope + ".item"]
    .map(path => path + ".values[0]");
  const { signals } = await session.request("waveVcsCaptureCollectionElements", {
    elements, observation: "statements",
  });
  const { checkpoint } = await session.request("waveCheckpoint", {});
  await go(16);
  const forward = session.sequenceFieldWave;
  await session.request("waveRestoreCheckpoint", { checkpoint });
  await go(16);
  const replay = session.sequenceFieldWave;
  assert.notEqual(replay.pass, forward.pass);
  for (const capture of [forward, replay]) {
    const changes = path => capture.readAfter(0, 100).flatMap(({ tick, values }) =>
      values[path] === undefined ? [] : [[tick, Number.parseInt(JSON.parse(values[path]).slice(2), 2)]]);
    assert.deepEqual(changes(signals[0]), [
      ["1", 1], ["3", 7], ["3", 9], ["4", 2], ["4", 3],
      ["5", 20], ["5", 21], ["5", 2], ["5", 3], ["5", 22], ["6", 31], ["6", 32],
      ["7", 71], ["7", 72], ["9", 91], ["9", 92],
      ["10", 101], ["10", 102], ["12", 131], ["12", 132],
      ["13", 141], ["13", 142], ["15", 161], ["15", 162],
    ]);
    assert.deepEqual(changes(signals[1]), [["1", 1], ["3", 7], ["3", 9]]);
    assert.deepEqual(changes(signals[2]), [
      ["1", 1], ["4", 2], ["4", 3], ["6", 41], ["6", 42], ["8", 81], ["8", 82],
      ["10", 111], ["10", 112], ["11", 121], ["11", 122],
      ["14", 151], ["14", 152],
    ]);
    assert.deepEqual(changes(signals[3]), [["1", 1], ["4", 2], ["4", 3]]);
    const metadata = await exportLiveCapture(capture, path.join(root, "pass-" + capture.pass + ".vcd"),
      AbortSignal.timeout(5000));
    assert.deepEqual(metadata.statementObservations, {
      [signals[0]]: scope, [signals[1]]: scope, [signals[2]]: childScope, [signals[3]]: otherChildScope,
    });
  }
});

for (const [description, program] of [
  ["instrumented C writes", process.env.WAVE_TEST_VCS_AUTO_COLLECTION_DPI_PROGRAM],
  ["link-wrapped C writes", process.env.WAVE_TEST_VCS_AUTO_COLLECTION_DPI_WRAP_PROGRAM],
  ["shared-library C writes", process.env.WAVE_TEST_VCS_AUTO_COLLECTION_DPI_SHARED_PROGRAM],
]) test("VCS collection sampling preserves DPI export and " + description + " through replay", {
  skip: !program,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-collection-dpi-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program });
  await session.request("configurationDone", {});
  const go = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const scope = "vcs_collection_dpi_exports_tb";
  await go(1);
  const { signals } = await session.request("waveVcsCaptureCollectionElements", {
    elements: [scope + ".values[0]", scope + ".exporter.values[0]"], observation: "statements",
  });
  const { checkpoint } = await session.request("waveCheckpoint", {});
  await go(5);
  const forward = session.sequenceFieldWave;
  await session.request("waveRestoreCheckpoint", { checkpoint });
  await go(5);
  const replay = session.sequenceFieldWave;
  assert.notEqual(replay.pass, forward.pass);
  for (const capture of [forward, replay]) {
    const changes = signal => capture.readAfter(0, 100).flatMap(({ tick, values }) =>
      values[signal] === undefined ? [] : [[tick, Number.parseInt(JSON.parse(values[signal]).slice(2), 2)]]);
    assert.deepEqual(changes(signals[0]), [["1", 10], ["2", 111], ["2", 112], ["4", 121], ["4", 122]]);
    assert.deepEqual(changes(signals[1]), [["1", 20], ["3", 211], ["3", 212]]);
  }
});

test("VCS collection snapshots distinguish null, recursive, and deleted references", {
  skip: !process.env.WAVE_TEST_VCS_ESCAPED_REFERENCES_PROGRAM,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-escaped-references-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_ESCAPED_REFERENCES_PROGRAM });
  await session.request("configurationDone", {});
  const go = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  await go(1);
  const { tracks } = await session.request("waveVcsDiscoverCollectionElements", {
    path: "vcs_collection_escaped_references_tb.slots",
  });
  const parent = tracks.find(track => track.kind === "CLASS");
  const source = path.resolve(__dirname, "fixtures/trace/vcs_collection_escaped_references_tb.sv");
  const { signals: [signal] } = await session.request("waveVcsCaptureCollectionElements", {
    elements: [parent.path], sampleAt: [19, 20, 23].map(line => ({ file: source, line })),
  });
  await go(6);
  const bits = number => "'b" + number.toString(2).padStart(32, "0");
  const record = { inherited: bits(37), value: bits(10) };
  const samples = session.sequenceFieldWave.readAfter(0, 50)
    .filter(({ values }) => values[signal] !== undefined)
    .map(({ tick, values }) => [tick, values[signal] === "<unavailable>" ? values[signal] : JSON.parse(values[signal])]);
  assert.deepEqual(samples, [
    ["1", { ...record, pointer: null }],
    ["3", { ...record, pointer: { $ref: "$" } }],
    ["3", null],
    ["5", "<unavailable>"],
  ]);
});

test("VCS archives UVM string and object reference changes alongside RTL", {
  skip: !nativeUvmFieldValues,
  timeout: 45000,
}, async (t) => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const { Backend } = require("../dist/backend");
  const { exportLiveCapture } = require("../dist/live-wave-editor");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-field-values-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend"));
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    backend.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => session.request(command, args);
  const go = tick => request("waveRunToTime", { timeFs: String(tick * 1000000) });
  const base = "vcs_uvm_transactions_tb.unnamed$$_0.";
  await session.launch({ program: path.join(nativeUvmFieldValues, "simv") });
  await request("configurationDone");
  await go(10);
  const sequence = await request("waveVcsUvmSequence", { path: base + "nested" });
  const { fields: [label, peer] } = await request("waveVcsCaptureSequenceFields", {
    ...sequence, fields: ["wave_label", "wave_peer"],
  });
  const { checkpoint } = await request("waveCheckpoint");
  const readPeer = async root =>
    (await request("evaluate", { expression: base + root + ".child.m_inst_id" })).result;
  const peers = [await readPeer("nested"), await readPeer("other")].map(raw =>
    "UVM object #" + BigInt("0b" + raw.slice(2)));
  assert.notEqual(...peers);
  const clock = "vcs_uvm_transactions_tb.link.clk";
  await request("waveVcsCaptureWaveSignals", { signals: [clock] });
  await go(16);
  const original = session.sequenceFieldWave;
  await request("waveRestoreCheckpoint", { checkpoint });
  await go(16);
  for (const wave of [original, session.sequenceFieldWave]) {
    const archive = path.join(root, "values-" + wave.pass + ".vcd");
    await exportLiveCapture(wave, archive, AbortSignal.timeout(10000));
    const meta = await backend.request("open", { path: archive });
    const [a, b, clk] = [label, peer, clock].map(full =>
      meta.signals.find(signal => signal.scope + "." + signal.name === full));
    assert.equal(a.text, true);
    assert.equal(b.text, true);
    assert.equal(clk.text, undefined);
    const changes = await backend.request("query", {
      signals: [a.id, b.id, clk.id], start: "10", end: "16", preserveSameTick: true,
    });
    assert.deepEqual(changes[a.id].events, [
      ["10", JSON.stringify("'b01")], ["12", JSON.stringify("First value")],
      ["12", JSON.stringify("Second\nvalue")], ["15", '""'],
    ]);
    assert.deepEqual(changes[b.id].events, [["10", "null"], ["12", peers[0]], ["12", peers[1]], ["15", "null"]]);
    assert(changes[clk.id].events.length > 2);
  }
});

test("VCS records distinct UVM sequence caller and body threads in callback order", {
  skip: !nativeUvmSequenceCatalogDirectory,
  timeout: 45000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-sequence-threads-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(20000));
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.join(nativeUvmSequenceCatalogDirectory, "simv"), cwd: root,
    vcsRecordUvmSequenceThreads: true,
    vcsUvmSequenceThreadRecording: { directory: "recording", scope: "vcs_uvm_transactions_tb" },
    plusargs: ["+UVM_TR_RECORD", "+UVM_VERDI_TRACE=UVM_AWARE+COMPWAVE"],
  });
  await request("configurationDone");
  await request("waveRunToTime", { timeFs: "11000000" });
  const { body: saved } = await request("waveCheckpoint");
  const base = "vcs_uvm_transactions_tb.unnamed$$_0.";
  const { body: first } = await request("waveVcsUvmSequence", { path: base + "nested" });
  const { body: second } = await request("waveVcsUvmSequence", { path: base + "other" });
  assert.notEqual(first.runtimeId, second.runtimeId);
  const run = await request("waveRunToTime", { timeFs: "18000000" });
  const stop = run.events.findLast(event => event.event === "stopped")?.body;
  assert.equal(stop?.reason, "goto");
  assert.ok(!stop.hitBreakpointIds?.length);
  const history = async object => (await request("waveVcsUvmSequenceThreadHistory", { object })).body;
  const original = await history(first.runtimeId);
  assert.equal(original.enabled, true);
  assert.equal(original.dropped, 0);
  assert.deepEqual(original.events.map(row => [row.phase, row.tick]), [
    ["start", "9"], ["body", "9"], ["end", "13"],
    ["start", "13"], ["body", "13"], ["end", "17"],
  ]);
  const [enter, body, end, , nextBody] = original.events;
  assert.equal(enter.thread, end.thread);
  assert.notEqual(enter.thread, body.thread);
  assert.notEqual(body.thread, nextBody.thread);
  assert.notEqual((await history(second.runtimeId)).events[1].thread, body.thread);
  await request("waveRestoreCheckpoint", saved);
  assert.deepEqual(await history(first.runtimeId), original);
  const { body: replayTarget } = await request("waveVcsUvmSequence", { path: base + "other" });
  const { body: breakpoint } = await request("waveSetVcsUvmSequenceBreakpoint", { ...replayTarget, method: "body" });
  const resumed = await request("continue");
  const hit = resumed.events.findLast(event => event.event === "stopped")?.body;
  assert.deepEqual(hit?.hitBreakpointIds, [breakpoint.id]);
  assert.match(hit.description, /14 × 1ns/);
  await request("waveRunToTime", { timeFs: "18000000" });
  const observed = (await history(first.runtimeId)).events;
  assert.deepEqual(observed.filter(row => row.pass === 1), original.events);
  assert.deepEqual(observed.filter(row => row.pass === 2).map(row => [row.phase, row.tick]), [
    ["end", "13"], ["start", "13"], ["body", "13"], ["end", "17"],
  ]);
  await request("disconnect", { terminateDebuggee: true });
  const { readUvmSequenceThreads, uvmSequenceThreadHistoryTool } = require("../dist/uvm-sequence-thread-recording");
  const file = "recording/sequences.uvm-sequence-history.json";
  const query = args => uvmSequenceThreadHistoryTool(root, { path: file, object: first.runtimeId, ...args },
    AbortSignal.timeout(10000));
  assert.deepEqual((await query({})).events, observed);
  assert.deepEqual((await query({ pass: 2, phase: "body" })).events,
    observed.filter(row => row.pass === 2 && row.phase === "body"));
  assert.equal(await readUvmSequenceThreads(path.join(root, "recording", "sequences.fsdb")), undefined);
});

test("VCS binds recorded UVM threads to distinct same-object FSDB executions", {
  skip: !nativeUvmSequenceCatalogDirectory || !process.env.WAVE_WORKBENCH_VERDI_BACKEND,
  timeout: 45000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { backendPlan } = require("../dist/backend-selection");
  const { readVerificationEvents } = require("../dist/verification-events");
  const { matchUvmSequenceThreads, readUvmSequenceThreads } = require("../dist/uvm-sequence-thread-recording");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-recorded-threads-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(20000));
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.join(nativeUvmSequenceCatalogDirectory, "simv"), cwd: root,
    vcsRecordUvmSequenceThreads: true,
    vcsUvmSequenceThreadRecording: { directory: "recording", scope: "vcs_uvm_transactions_tb" },
    plusargs: ["+UVM_TR_RECORD", "+UVM_VERDI_TRACE=UVM_AWARE+COMPWAVE"],
  });
  await request("configurationDone");
  const ended = await request("continue");
  assert.ok(ended.events.some(row => row.event === "output" && row.body.output.includes("Saved UVM sequence thread recording")));
  const filename = path.join(root, "recording", "sequences.fsdb");
  const history = await readUvmSequenceThreads(filename);
  const recording = await readVerificationEvents(filename, {
    kind: "transaction",
    backend: file => backendPlan(
      { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
      { get: key => key === "backendPath" ? process.env.WAVE_WORKBENCH_VERDI_BACKEND : undefined },
      file, () => {}, "verdi",
    ).createWave(),
  }, AbortSignal.timeout(20000));
  assert.equal(recording.coverage.finalized, true);
  const executions = recording.events.filter(row =>
    row.message === "parent_sequence" && row.uvmSequence?.sequencer === "sequencer");
  const bound = matchUvmSequenceThreads(executions, history.events);
  assert.equal(executions.length, 2);
  assert.equal(executions[0].uvmSequence.runtimeId, executions[1].uvmSequence.runtimeId);
  assert.deepEqual(executions.map(row => bound.get(row).map(event => [event.phase, event.tick])), [
    [["start", "9"], ["body", "9"], ["end", "13"]],
    [["start", "13"], ["body", "13"], ["end", "17"]],
  ]);
  assert.notEqual(bound.get(executions[0])[1].thread, bound.get(executions[1])[1].thread);
  assert.equal(matchUvmSequenceThreads([executions[0], { ...executions[0] }], history.events).size, 0);
  assert.equal(matchUvmSequenceThreads([executions[0]], [...history.events, ...bound.get(executions[0])]).size, 0);
  const other = path.join(nativeUvmSequenceCatalogDirectory, "transactions.fsdb");
  const swapped = path.join(root, "other.fsdb");
  await fs.copyFile(other, swapped);
  await fs.copyFile(filename + ".uvm-threads.json", swapped + ".uvm-threads.json");
  await assert.rejects(readUvmSequenceThreads(swapped), /different FSDB fingerprint/);
});

const nativeUvmSequenceArrays = process.env.WAVE_TEST_VCS_UVM_SEQUENCE_ARRAYS;
test("VCS DAP discovers sequence array elements and binds explicit associative entries", {
  skip: !nativeUvmSequenceArrays,
  timeout: 120000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-sequence-arrays-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(90000));
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.join(nativeUvmSequenceArrays, "simv"), cwd: root,
    plusargs: ["+UVM_TR_RECORD", "+UVM_VERDI_TRACE=UVM_AWARE+COMPWAVE"],
  });
  await request("configurationDone");
  await request("waveRunToTime", { timeFs: "9000000" });
  const { body: catalog } = await request("waveVcsUvmSequenceCatalog");
  for (const [name, suffix] of [
    ["fixed_sequence", ".fixed_seq[-1]"],
    ["dynamic_sequence", ".dynamic_seq[1]"],
    ["queued_sequence", ".queued_seq[1]"],
  ]) assert.ok(catalog.sequences.some(row => row.name === name && row.path.endsWith(suffix)));
  assert.ok(catalog.arrayElements >= 8);
  assert.ok(catalog.associativeArrays >= 2);
  const fixed = catalog.sequences.find(row => row.name === "fixed_sequence");
  const alias = (await request("waveVcsUvmSequence", {
    path: fixed.path.replace(/\.fixed_seq\[-1\]$/, '.named_seq["alias"]'),
  })).body;
  assert.equal(alias.identity, fixed.identity);
  const named = (await request("waveVcsUvmSequence", {
    path: fixed.path.replace(/\.fixed_seq\[-1\]$/, '.named_seq["primary lane"]'),
  })).body;
  const sparse = (await request("waveVcsUvmSequence", {
    path: fixed.path.replace(/\.fixed_seq\[-1\]$/, ".sparse_seq[-17]"),
  })).body;
  assert.deepEqual([named.name, sparse.name], ["named_sequence", "sparse_sequence"]);
  for (const [sequence, time] of [[catalog.sequences.find(row => row.name === "dynamic_sequence"), 11], [named, 13]]) {
    const point = (await request("waveSetVcsUvmSequenceBreakpoint", { ...sequence, method: "body" })).body;
    const resumed = await request("continue");
    const stop = resumed.events.find(({ event, body }) => event === "stopped" && body.hitBreakpointIds?.includes(point.id));
    assert.ok(stop?.body.description.includes(time + " × 1ns"), JSON.stringify(resumed.events));
    const receiver = (await request("waveVcsUvmSequence")).body;
    assert.equal(receiver.identity, sequence.identity);
    if (time === 11) {
      // The next breakpoint request must obtain a fresh reference after moving.
      Object.assign(named, (await request("waveVcsUvmSequence", { path: named.path })).body);
    }
    const live = (await request("waveVcsUvmSequence", { path: sequence.path })).body;
    const { body: watch } = await request("waveVcsUvmSequenceWatch", live);
    const { body: watched } = await request("evaluate", { expression: watch.expression, context: "watch" });
    const { body: members } = await request("variables", { variablesReference: watched.variablesReference });
    assert.equal(members.variables.find(row => row.name === "m_leaf_name")?.value, sequence.name);
  }
});

test("VCS DAP lists same-name UVM objects separately and binds only the selected one", {
  skip: !nativeUvmSequenceCatalogDirectory,
  timeout: 70000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-sequence-catalog-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(50000));
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.join(nativeUvmSequenceCatalogDirectory, "simv"),
    plusargs: ["+UVM_TR_RECORD", "+UVM_VERDI_TRACE=UVM_AWARE+COMPWAVE"],
  });
  await request("configurationDone");
  await request("waveRunToTime", { timeFs: "11000000" });
  const catalog = (await request("waveVcsUvmSequenceCatalog")).body;
  assert.equal(catalog.tick, "11");
  const parents = catalog.sequences.filter(row => row.name === "parent_sequence");
  assert.equal(parents.length, 2, JSON.stringify(catalog));
  assert.notEqual(parents[0].identity, parents[1].identity);
  assert.deepEqual(parents.map(row => row.sequencer).sort(), ["other_sequencer", "sequencer"]);
  assert.equal(new Set(catalog.sequences.map(row => row.identity)).size, catalog.sequences.length);
  const selected = parents.find(row => row.sequencer === "other_sequencer");
  const sequenceWatch = (await request("waveVcsUvmSequenceWatch", selected)).body.expression;
  const sequencerWatch = (await request("waveVcsUvmSequenceWatch", { ...selected, sequencer: true })).body.expression;
  assert.equal(sequenceWatch, selected.path);
  assert.equal(sequencerWatch, selected.path + ".m_sequencer");
  const verifyWatch = async (threadId) => {
    const { body: stack } = await request("stackTrace", { threadId });
    for (const [expression, field, value] of [
      [sequenceWatch, "m_leaf_name", "parent_sequence"],
      [sequencerWatch, "m_name", "other_sequencer"],
    ]) {
      const { body: watched } = await request("evaluate", {
        expression, context: "watch", frameId: stack.stackFrames[0]?.id,
      });
      assert.equal(watched.type, "VCS object");
      const { body: members } = await request("variables", { variablesReference: watched.variablesReference });
      assert.equal(members.variables.find(row => row.name === field)?.value, value);
    }
  };
  await verifyWatch(1);
  const { body: breakpoint } = await request("waveSetVcsUvmSequenceBreakpoint", { ...selected, method: "body" });
  const resumed = await request("continue");
  const stop = resumed.events.find(({ event, body }) => event === "stopped" && body.hitBreakpointIds?.includes(breakpoint.id));
  assert.match(stop?.body.description ?? "", /14 × 1ns/);
  const receiver = (await request("waveVcsUvmSequence")).body;
  assert.equal(receiver.identity, selected.identity);
  assert.equal(receiver.sequencer, "other_sequencer");
  await verifyWatch(stop.body.threadId);
  await assert.rejects(request("waveVcsUvmSequenceWatch", selected), /selection expired/);
});

test("VCS DAP binds sequence method breakpoints to a live object across nested calls", {
  skip: !nativeUvmSequenceDirectory,
  timeout: 60000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-sequence-dap-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(20000));
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.join(nativeUvmSequenceDirectory, "simv"),
    plusargs: ["+UVM_TR_RECORD", "+UVM_VERDI_TRACE=UVM_AWARE+COMPWAVE"],
  });
  await request("configurationDone");
  await request("waveRunToTime", { timeFs: "10000000" });
  const pathToParent = "vcs_uvm_transactions_tb.unnamed$$_0.nested";
  const parent = (await request("waveVcsUvmSequence", { path: pathToParent })).body;
  assert.equal(parent.name, "parent_sequence");
  assert.equal(parent.state, "Body");
  assert.equal(parent.sequencer, "sequencer");
  const child = (await request("waveVcsUvmSequence", { path: pathToParent + ".child" })).body;
  assert.equal(child.name, "child_sequence");
  assert.notEqual(parent.identity, child.identity);
  const stops = new Map();
  for (const method of ["start", "pre_start", "body", "pre_do"]) {
    const { body } = await request("waveSetVcsUvmSequenceBreakpoint", { ...parent, method });
    stops.set(method, body.id);
  }
  for (const method of ["pre_do", "start", "pre_start", "body"]) {
    const resumed = await request("continue");
    assert.ok(resumed.events.some(({ event, body }) => event === "stopped" &&
      body.hitBreakpointIds?.includes(stops.get(method))), JSON.stringify(resumed.events));
    const receiver = (await request("waveVcsUvmSequence")).body;
    assert.equal(receiver.identity, parent.identity);
    assert.ok(receiver.thread > 0);
    const stack = (await request("stackTrace", { threadId: receiver.thread })).body.stackFrames;
    assert.ok(stack.some(frame => frame.name.includes("::" + method)));
  }
  const receiver = (await request("waveVcsUvmSequence")).body;
  const references = (await request("waveVcsObjectReferences", {
    variablesReference: receiver.variablesReference,
  })).body;
  assert.ok(references.references.some(reference => reference.path === pathToParent));
  await assert.rejects(request("waveSetVcsUvmSequenceBreakpoint", { ...parent, method: "body" }), /selection expired/);
});

const nativeUvmFactoryDirectory = process.env.WAVE_TEST_VCS_LIVE_FACTORY;
test("VCS DAP reads live UVM factory registrations and overrides from the active receiver", {
  skip: !nativeUvmFactoryDirectory,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-factory-dap-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(nativeUvmFactoryDirectory, "simv"),
    plusargs: ["+UVM_NO_RELNOTES"] });
  await request("configurationDone");
  await request("waveSetVcsRoutineBreakpoint", { path: "factory_history_tb.\\factory_test::run_phase " });
  await request("continue");
  await assert.rejects(request("waveVcsUvmFactorySnapshot"), /Stop in a uvm_default_factory method/);
  const { body: breakpoint } = await request("waveSetVcsUvmFactoryCreationBreakpoint",
    { method: "create_object_by_type", name: "exact" });
  const hit = await request("continue");
  assert.ok(hit.events.some(entry => entry.event === "stopped" && entry.body.hitBreakpointIds.includes(breakpoint.id)));
  const { body: snapshot } = await request("waveVcsUvmFactorySnapshot");
  assert.equal(snapshot.registeredTypeCount, 63);
  assert.equal(snapshot.namedTypes.length, 54);
  assert.ok(snapshot.namedTypes.includes("factory_test"));
  assert.deepEqual(snapshot.overrides, [
    { originalType: "payload", instance: "uvm_test_top.exact", overrideType: "exact_payload" },
    { originalType: "payload", overrideType: "general_payload" },
  ]);
  assert.deepEqual(snapshot.creation, {
    method: "create_object_by_type", instancePath: "uvm_test_top.exact", requestedType: "payload",
  });
  assert.deepEqual((await request("waveVcsUvmFactorySnapshot")).body, snapshot);
  const readCreation = () => request("waveVcsUvmFactorySnapshot").then(reply => reply.body.creation, error => {
    if (/Stop in a uvm_default_factory method/.test(String(error))) return undefined;
    throw error;
  });
  let dispatch;
  for (let step = 0; step < 10; step++) {
    await request("next");
    dispatch = await readCreation();
    if (dispatch?.resolvedType) break;
  }
  assert.equal(dispatch.resolvedType, "exact_payload");
  assert.equal(dispatch.requestedType, undefined);
  assert.equal(dispatch.result, undefined);
  await request("stepIn");
  let creation;
  for (let step = 0; step < 6; step++) {
    creation = await readCreation();
    if (creation?.result) break;
    await request("next");
  }
  assert.equal(creation.instancePath, "uvm_test_top.exact");
  assert.equal(creation.result.type, "exact_payload");
  assert.match(creation.result.id, /^\d+$/);
  assert.match(creation.result.source.file, /uvm_registry\.svh$/);
  assert.deepEqual((await request("waveVcsUvmFactorySnapshot")).body.creation, creation);
});

test("VCS DAP records UVM factory returns while running through creation calls", {
  skip: !nativeUvmFactoryDirectory,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-factory-history-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(nativeUvmFactoryDirectory, "simv"),
    plusargs: ["+UVM_NO_RELNOTES"] });
  await request("configurationDone");
  await request("waveVcsRecordUvmFactoryCreations", { enabled: true });
  const { body: breakpoint } = await request("waveSetVcsRoutineBreakpoint",
    { path: "uvm_pkg.\\uvm_final_phase::exec_func " });
  const hit = await request("continue");
  assert.deepEqual(hit.events.filter(event => event.event === "stopped").map(event => event.body.hitBreakpointIds),
    [[breakpoint.id]]);
  const { body: history } = await request("waveVcsUvmFactoryHistory");
  const objects = history.events.filter(row => row.instancePath.startsWith("uvm_test_top."));
  assert.deepEqual(objects.map(row => [row.tick, row.instancePath, row.type]), [
    ["1", "uvm_test_top.general", "general_payload"],
    ["2", "uvm_test_top.exact", "exact_payload"],
    ["3", "uvm_test_top.other", "general_payload"],
  ]);
  assert.equal(new Set(objects.map(row => row.id)).size, 3);
  assert.ok(history.events.some(row => row.method === "create_component_by_name" &&
    row.instancePath === "uvm_test_top" && row.type === "factory_test"));
  assert.equal(history.missed, 0);
  await request("waveVcsRecordUvmFactoryCreations", { enabled: false });
  assert.deepEqual((await request("waveVcsUvmFactoryHistory")).body, { ...history, enabled: false });
  const { body: exported } = await request("waveVcsExportUvmFactoryHistory", { path: path.join(root, "creation.uvm-factory.json") });
  const { uvmFactoryHistoryTool } = require("../dist/uvm-factory-creation-recording");
  const closedWindow = { startFs: "2000000", endFs: "2000000", instancePath: "uvm_test_top.exact", pass: 1 };
  const archived = await uvmFactoryHistoryTool(root, { path: exported.path, ...closedWindow }, AbortSignal.timeout(5000));
  assert.equal(archived.total, history.events.length);
  assert.equal(archived.missed, history.missed);
  assert.equal(archived.recordingAtExport, false);
  assert.deepEqual(archived.events, [objects[1]]);
  const call = objects[1].callSite;
  assert.ok(path.isAbsolute(call.file));
  const callSource = (await fs.readFile(call.file, "utf8")).split("\n");
  assert.match(callSource[call.line - 1], /type_id::create\("exact"/);
  assert.deepEqual(archived.callSiteLocations, [{ recordedFile: call.file, file: call.file, status: "verified" }]);
  const relocatedCall = path.join(root, "relocated-testbench.sv");
  await fs.copyFile(call.file, relocatedCall);
  const callMapping = { path: exported.path, ...closedWindow, sourcePathMappings: { [call.file]: relocatedCall } };
  const movedCall = await uvmFactoryHistoryTool(root, callMapping, AbortSignal.timeout(5000));
  assert.deepEqual(movedCall.callSiteLocations, [{ recordedFile: call.file, file: relocatedCall, status: "verified" }]);
  await fs.appendFile(relocatedCall, "\n// Changed caller\n");
  const changedCall = await uvmFactoryHistoryTool(root, callMapping, AbortSignal.timeout(5000));
  assert.equal(changedCall.callSiteLocations[0].status, "changed");
  const originalSource = objects[1].source.file;
  const relocatedSource = path.join(root, "local", path.basename(originalSource));
  await fs.mkdir(path.dirname(relocatedSource), { recursive: true });
  await fs.copyFile(originalSource, relocatedSource);
  const mappedQuery = { path: exported.path, ...closedWindow,
    sourcePathMappings: { [path.dirname(originalSource)]: "local" } };
  const relocated = await uvmFactoryHistoryTool(root, mappedQuery, AbortSignal.timeout(5000));
  assert.deepEqual(relocated.sourceLocations,
    [{ recordedFile: originalSource, file: relocatedSource, status: "verified" }]);
  await fs.appendFile(relocatedSource, "\n// Different source snapshot\n");
  const changed = await uvmFactoryHistoryTool(root, mappedQuery, AbortSignal.timeout(5000));
  assert.equal(changed.sourceLocations[0].status, "changed");
  assert.deepEqual(changed.events, [objects[1]]);
});

const nativeUvmFactoryNullDirectory = process.env.WAVE_TEST_VCS_FACTORY_NULL;
test("VCS archives null returns from default UVM factory creation by name", {
  skip: !nativeUvmFactoryNullDirectory,
  timeout: 45000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { uvmFactoryHistoryTool } = require("../dist/uvm-factory-creation-recording");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-factory-null-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(18000));
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(nativeUvmFactoryNullDirectory, "simv"),
    plusargs: ["+UVM_NO_RELNOTES", "+WAVE_FACTORY_NULL"],
    vcsUvmFactoryRecording: { directory: "factory", scope: "factory_history_tb" } });
  await request("configurationDone");
  const run = await request("continue");
  assert.deepEqual(run.events.filter(row => row.event === "stopped" && row.body.reason !== "entry"), []);
  const query = args => uvmFactoryHistoryTool(root, {
    path: "factory/creations.uvm-factory.json", ...args,
  }, AbortSignal.timeout(5000));
  const failed = await query({ outcome: "null", startFs: "4000000", endFs: "4000000" });
  assert.equal(failed.waveform.status, "verified");
  assert.deepEqual(failed.events.map(({ method, requestedType, instancePath }) => [method, requestedType, instancePath]), [
    ["create_object_by_name", "unregistered_object", "uvm_test_top.missing_object"],
    ["create_component_by_name", "unregistered_component", "uvm_test_top.missing_component"],
  ]);
  for (const row of failed.events) {
    assert.equal(row.id, undefined);
    assert.equal(row.type, undefined);
    assert.match(row.source.file, /uvm_factory\.svh$/);
    const source = (await fs.readFile(row.source.file, "utf8")).split("\n");
    assert.match(source[row.source.line - 1], /^\s*return null;/);
    const callSource = (await fs.readFile(row.callSite.file, "utf8")).split("\n");
    assert.ok(callSource[row.callSite.line - 1].includes("factory." + row.method));
    assert.ok(callSource[row.callSite.line - 1].includes(row.requestedType));
  }
  assert.deepEqual((await query({ requestedType: "unregistered_component" })).events, [failed.events[1]]);
  const created = await query({ outcome: "created", instancePath: "uvm_test_top.exact" });
  assert.equal(created.events[0].type, "exact_payload");
  assert.match(created.events[0].id, /^\d+$/);
});

const nativeFactoryWrapperDirectory = process.env.WAVE_TEST_VCS_FACTORY_WRAPPER;
test("VCS records the actual result when the default factory uses a custom wrapper", {
  skip: !nativeFactoryWrapperDirectory,
  timeout: 45000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { uvmFactoryHistoryTool } = require("../dist/uvm-factory-creation-recording");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-custom-uvm-wrapper-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(18000));
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(nativeFactoryWrapperDirectory, "simv"),
    plusargs: ["+UVM_NO_RELNOTES", "+WAVE_FACTORY_WRAPPER"],
    vcsUvmFactoryRecording: { directory: "factory", scope: "factory_history_tb" } });
  await request("configurationDone");
  await request("continue");
  const query = args => uvmFactoryHistoryTool(root, { path: "factory/creations.uvm-factory.json", ...args }, AbortSignal.timeout(5000));
  const created = await query({ instancePath: "uvm_test_top.wrapper_direct" });
  assert.equal(created.waveform.status, "verified");
  assert.equal(created.events.length, 1);
  assert.equal(created.events[0].type, "exact_payload");
  assert.match(created.events[0].id, /^\d+$/);
  const failed = await query({ instancePath: "uvm_test_top.wrapper_drop", outcome: "null" });
  assert.deepEqual(failed.events.map(row => [row.tick, row.method, row.requestedType, row.resolvedType]), [
    ["5", "create_object_by_type", undefined, "custom_wrapper"],
    ["6", "create_object_by_name", "custom_wrapper", undefined],
  ]);
  assert.deepEqual((await query({ resolvedType: "custom_wrapper" })).events, [failed.events[0]]);
  assert.match(failed.events[0].source.file, /uvm_factory\.svh$/);
  assert.match(failed.events[0].callSite.file, /factory_history\.sv$/);
});

const nativeCustomFactoryDirectory = process.env.WAVE_TEST_VCS_CUSTOM_FACTORY;
test("VCS archives the outer return from configured custom UVM factory methods", {
  skip: !nativeCustomFactoryDirectory,
  timeout: 45000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { uvmFactoryHistoryTool } = require("../dist/uvm-factory-creation-recording");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-custom-uvm-factory-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(18000));
  const factory = "factory_history_tb::custom_factory";
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(nativeCustomFactoryDirectory, "simv"),
    plusargs: ["+UVM_NO_RELNOTES", "+WAVE_CUSTOM_FACTORY"], vcsUvmFactoryClasses: [factory],
    vcsUvmFactoryRecording: { directory: "factory", scope: "factory_history_tb" } });
  await request("configurationDone");
  const run = await request("continue");
  assert.deepEqual(run.events.filter(row => row.event === "stopped" && row.body.reason !== "entry"), []);
  const query = args => uvmFactoryHistoryTool(root, { path: "factory/creations.uvm-factory.json", ...args }, AbortSignal.timeout(5000));
  const result = await query({ factory });
  assert.equal(result.waveform.status, "verified");
  assert.deepEqual(result.events.map(row => [row.tick, row.instancePath, row.type, row.outcome, row.requestedType]), [
    ["4", "uvm_test_top.delegated", "general_payload", undefined, undefined],
    ["5", "uvm_test_top.direct", "exact_payload", undefined, undefined],
    ["6", "uvm_test_top.drop", undefined, "null", "payload"],
  ]);
  const delegated = await query({ instancePath: "uvm_test_top.delegated" });
  assert.deepEqual(delegated.events, [result.events[0]]);
  for (const row of result.events) {
    const source = (await fs.readFile(row.source.file, "utf8")).split("\n");
    assert.match(source[row.source.line - 1], /^\s*return /);
    assert.match(source[row.callSite.line - 1], /factory\.create_object_by_type/);
  }
});

const nativeFactoryDiscoveryDirectory = process.env.WAVE_TEST_VCS_FACTORY_DISCOVERY;
test("VCS discovers a factory installed at runtime and records its returns after rewind", {
  skip: !nativeFactoryDiscoveryDirectory,
  timeout: 45000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { uvmFactoryHistoryTool } = require("../dist/uvm-factory-creation-recording");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-factory-discovery-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(18000));
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(nativeFactoryDiscoveryDirectory, "simv"),
    plusargs: ["+UVM_NO_RELNOTES", "+WAVE_CUSTOM_FACTORY"],
    vcsUvmFactoryRecording: { directory: "factory", scope: "factory_history_tb" } });
  await request("configurationDone");
  await request("waveRunToTime", { timeFs: "7000000" });
  await request("waveReverseToTime", { timeFs: "2000000" });
  await request("waveRunToTime", { timeFs: "7000000" });
  await request("disconnect", { terminateDebuggee: true });
  const result = await uvmFactoryHistoryTool(root, {
    path: "factory/creations.uvm-factory.json", factory: "factory_history_tb::custom_factory",
  }, AbortSignal.timeout(5000));
  const events = [
    ["4", "general_payload"], ["5", "exact_payload"], ["6", "null"],
  ];
  assert.deepEqual(result.events.map(row => [row.pass, row.tick, row.type ?? row.outcome]),
    [1, 2].flatMap(pass => events.map(row => [pass, ...row])));
  assert.deepEqual(result.waveforms.map(row => [row.pass, row.status]), [[1, "verified"], [2, "verified"]]);
});

const nativeUvmFactoryBuildDirectory = process.env.WAVE_TEST_VCS_FACTORY_BUILD_SOURCES;
test("VCS factory archives verify against the compile snapshot after the source has changed", {
  skip: !nativeUvmFactoryBuildDirectory,
  timeout: 45000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { readVcsBuildSources, vcsBuildIdentity } = require("../dist/vcs-build-identity");
  const { uvmFactoryHistoryTool } = require("../dist/uvm-factory-creation-recording");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-factory-compile-source-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const program = path.join(nativeUvmFactoryBuildDirectory, "simv");
  const manifest = program + ".wave-vcs-build.json";
  const compiledFile = path.join(nativeUvmFactoryBuildDirectory, "factory_history.sv");
  const snapshot = path.join(nativeUvmFactoryBuildDirectory, "..", "compiled-original.sv");
  const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(18000));
  const build = await vcsBuildIdentity(program);
  await assert.rejects(readVcsBuildSources(manifest, { ...build, programHash: "0".repeat(64) }), /different executable/);
  await assert.rejects(readVcsBuildSources(manifest, { ...build, buildLibraries: [] }), /different executable or build library/);
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program, vcsBuildManifest: manifest,
    plusargs: ["+UVM_NO_RELNOTES"],
    vcsUvmFactoryRecording: { directory: "factory", scope: "factory_history_tb" } });
  await request("configurationDone");
  await request("continue");
  const query = args => uvmFactoryHistoryTool(root, {
    path: "factory/creations.uvm-factory.json", instancePath: "uvm_test_top.exact", ...args,
  }, AbortSignal.timeout(5000));
  const changed = await query({});
  assert.equal(changed.waveform.status, "verified");
  assert.deepEqual(changed.callSiteLocations, [{
    recordedFile: compiledFile, file: compiledFile, status: "changed", fingerprint: "compile",
  }]);
  const matching = await query({ sourcePathMappings: { [compiledFile]: snapshot } });
  assert.deepEqual(matching.callSiteLocations, [{
    recordedFile: compiledFile, file: snapshot, status: "verified", fingerprint: "compile",
  }]);
  assert.equal(matching.sourceLocations[0].fingerprint, "compile");
  const lines = (await fs.readFile(snapshot, "utf8")).split("\n");
  assert.match(lines[matching.events[0].callSite.line - 1], /type_id::create\("exact"/);
});

test("VCS binds an offline UVM factory history to its same-session FSDB", {
  skip: !nativeUvmFactoryDirectory,
  timeout: 60000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { uvmFactoryHistoryTool } = require("../dist/uvm-factory-creation-recording");
  for (const ending of ["finish", "disconnect", "rewind", "replay"]) await t.test(ending, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-factory-fsdb-"));
    const debug = new AutomationDebugger({
      root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
    });
    t.after(async () => {
      debug.dispose();
      await fs.rm(root, { recursive: true, force: true });
    });
    const request = (command, args = {}) => debug.request({ command, arguments: args }, AbortSignal.timeout(15000));
    const scope = "factory_history_tb";
    await request("initialize");
    await request("launch", { backend: "vcs-ucli", program: path.join(nativeUvmFactoryDirectory, "simv"),
      plusargs: ["+UVM_NO_RELNOTES"], vcsUvmFactoryRecording: { directory: "factory recording", scope },
      ...(ending === "finish" && { vcsRecordUvmSequenceThreads: true,
        vcsUvmSequenceThreadRecording: { directory: "sequence recording", scope } }) });
    await request("configurationDone");
    const relativeArchive = path.join("factory recording", "creations.uvm-factory.json");
    const archive = path.join(root, relativeArchive);
    await assert.rejects(fs.stat(archive), { code: "ENOENT" });
    if (ending === "finish") {
      await request("continue");
      await fs.access(path.join(root, "sequence recording", "sequences.fsdb.uvm-threads.json"));
    } else {
      await request("waveRunToTime", { timeFs: "3000000" });
      if (ending === "rewind" || ending === "replay") {
        await request("waveReverseToTime", { timeFs: "1000000" });
        await fs.access(path.join(root, "factory recording", "factory.fsdb"));
        if (ending === "replay") await request("waveRunToTime", { timeFs: "3000000" });
      }
      await request("disconnect", { terminateDebuggee: true });
    }
    const query = args => uvmFactoryHistoryTool(root, {
      instancePath: "uvm_test_top.exact", startFs: "2000000", endFs: "2000000", ...args,
    }, AbortSignal.timeout(5000));
    const original = await query({ path: relativeArchive, pass: 1 });
    assert.deepEqual(original.events.map(row => [row.tick, row.scale, row.type]), [["2", "1ns", "exact_payload"]]);
    const waveform = path.join(root, "factory recording", "factory.fsdb");
    assert.deepEqual(original.waveform, { path: waveform, status: "verified" });
    if (ending === "replay") {
      const replay = await query({ path: relativeArchive });
      assert.deepEqual(replay.events.map(row => [row.tick, row.pass]), [["2", 1], ["2", 2]]);
      assert.deepEqual(replay.waveforms, [
        { path: waveform, status: "verified", pass: 1 },
        { path: path.join(root, "factory recording", "factory-pass-2.fsdb"), status: "verified", pass: 2 },
      ]);
      await assert.rejects(query({ path: relativeArchive, waveform }), /filtering on its pass/);
      assert.equal((await query({ path: relativeArchive, pass: 2, waveform })).waveform.status, "changed");
      return;
    }
    if (ending === "finish") {
      const data = JSON.parse(await fs.readFile(archive, "utf8"));
      const { waveforms: [[, binding]], ...legacy } = data;
      const legacyPath = path.join(path.dirname(archive), "legacy.uvm-factory.json");
      await fs.writeFile(legacyPath, JSON.stringify({ ...legacy, version: 2, waveform: binding }));
      const old = await query({ path: legacyPath, pass: 1 });
      assert.deepEqual(old.waveform, original.waveform);
      assert.deepEqual(old.events, original.events);
    }
    const moved = path.join(root, "relocated.fsdb");
    await fs.rename(waveform, moved);
    assert.equal((await query({ path: relativeArchive })).waveform.status, "unavailable");
    assert.deepEqual((await query({ path: relativeArchive, waveform: "relocated.fsdb" })).waveform,
      { path: moved, status: "verified" });
    await fs.appendFile(moved, "different FSDB");
    assert.equal((await query({ path: relativeArchive, waveform: "relocated.fsdb" })).waveform.status, "changed");
  });
});

test("VCS DAP stops once at the selected UVM common phase entry", {
  skip: !nativeUvmDebugDirectory,
  timeout: 30000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-phase-dap-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.join(nativeUvmDebugDirectory, "simv"),
    plusargs: ["+UVM_VERDI_TRACE=UVM_AWARE"],
  });
  await request("configurationDone");
  const initialPhases = (await request("waveVcsUvmPhaseStates")).body.phases;
  assert.equal(initialPhases.find(row => row.phase === "run").state, "Dormant");
  const build = await request("waveSetVcsRoutineBreakpoint", { path: "uvm_pkg.\\uvm_build_phase::exec_func " });
  const run = await request("waveSetVcsRoutineBreakpoint", { path: "uvm_pkg.\\uvm_run_phase::exec_task " });
  for (const [phase, breakpoint] of [["build", build], ["run", run]]) {
    const resumed = await request("continue");
    assert.ok(resumed.events.some(({ event, body }) => event === "stopped" &&
      body.hitBreakpointIds?.includes(breakpoint.body.id)));
    const stack = (await request("stackTrace", { threadId: 1 })).body.stackFrames;
    assert.ok(stack.some(frame => frame.name.includes("uvm_" + phase + "_phase::")));
  }
  const runningPhases = (await request("waveVcsUvmPhaseStates")).body.phases;
  assert.equal(runningPhases.find(row => row.phase === "build").state, "Done");
  const running = runningPhases.find(row => row.phase === "run");
  assert.equal(running.state, "Executing");
  assert.equal(running.id, initialPhases.find(row => row.phase === "run").id);
});

const nativeUvmDomainsDirectory = process.env.WAVE_TEST_VCS_NATIVE_UVM_DOMAINS;
test("VCS DAP distinguishes same-name UVM phases with domain-scoped breakpoints", {
  skip: !nativeUvmDomainsDirectory,
  timeout: 30000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-domains-dap-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.join(nativeUvmDomainsDirectory, "simv"),
    plusargs: ["+UVM_VERDI_TRACE=UVM_AWARE"],
  });
  await request("configurationDone");
  assert.equal((await request("waveVcsUvmPhaseStates")).body.current, undefined);
  const breakpoints = new Map();
  for (const domain of ["alpha", "beta"]) {
    const { body } = await request("waveSetVcsRoutineBreakpoint", {
      path: "uvm_pkg.\\uvm_main_phase::exec_task ",
      condition: 'phase.m_parent.m_leaf_name == "uvm_sched" && phase.m_parent.m_parent.m_leaf_name == "' + domain + '"',
    });
    breakpoints.set(domain, body.id);
  }
  const current = [];
  for (let index = 0; index < 2; index++) {
    const resumed = await request("continue");
    const { body } = await request("waveVcsUvmPhaseStates");
    assert.equal(body.tick, "0");
    assert.equal(body.current.phase, "main");
    assert.equal(body.current.schedule, "uvm_sched");
    assert.equal(body.current.state, "Executing");
    assert.equal(body.current.objection.name, "main_objection");
    assert.ok(resumed.events.some(({ event, body: stopped }) => event === "stopped" &&
      stopped.hitBreakpointIds?.includes(breakpoints.get(body.current.domain))));
    current.push(body.current);
  }
  assert.deepEqual(new Set(current.map(({ domain }) => domain)), new Set(["alpha", "beta"]));
  assert.notEqual(current[0].id, current[1].id);
  assert.notEqual(current[0].objection.id, current[1].objection.id);
});

const nativeUvmCatalogDirectory = process.env.WAVE_TEST_VCS_UVM_PHASE_CATALOG;
test("VCS DAP enumerates the live UVM phase catalog and stops in the selected nested schedule", {
  skip: !nativeUvmCatalogDirectory,
  timeout: 45000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const { uvmPhaseBreakpoint } = require("../dist/verification-uvm-history");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-uvm-catalog-dap-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected native VCS."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(18000));
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(nativeUvmCatalogDirectory, "simv") });
  await request("configurationDone");
  await request("waveSetVcsRoutineBreakpoint", uvmPhaseBreakpoint({domain: "common", phase: "run"}));
  await request("continue");
  const { body } = await request("waveVcsUvmPhaseStates");
  assert.equal(body.catalog.truncated, false);
  assert.deepEqual(new Set(body.phases.map(row => row.domain)), new Set(["alpha", "beta", "common", "uvm"]));
  const final = body.phases.find(row => row.domain === "common" && row.phase === "final");
  assert.equal(final.state, "Dormant");
  const capture = body.phases.filter(row => row.phase === "capture");
  assert.equal(capture.length, 2);
  assert.notEqual(capture[0].id, capture[1].id);
  const alpha = capture.find(row => row.domain === "alpha");
  const breakpoint = await request("waveSetVcsRoutineBreakpoint", uvmPhaseBreakpoint(alpha, alpha.id));
  const stopped = await request("continue");
  assert.ok(stopped.events.some(row => row.event === "stopped" &&
    row.body.hitBreakpointIds?.includes(breakpoint.body.id)));
  const current = (await request("waveVcsUvmPhaseStates")).body.current;
  assert.equal(current.domain, "alpha");
  assert.equal(current.id, alpha.id);
  assert.deepEqual(current.schedulePath, ["outer", "inner"]);
  assert.equal(current.objection.name, "capture_objection");
  const mainObjections = async timeFs => {
    await request("waveRunToTime", { timeFs });
    const { body } = await request("waveVcsUvmPhaseStates");
    const phases = body.phases.filter(row => row.phase === "main" && ["alpha", "beta"].includes(row.domain));
    return Object.fromEntries(phases.map(row => [row.domain, row.objection?.total]));
  };
  assert.deepEqual(await mainObjections("2000000"), { alpha: 1, beta: 1 });
  const componentIds = [];
  for (const [domain, hold] of [["alpha", "3"], ["beta", "5"]]) {
    const { body: component } = await request("waveVcsUvmComponent", {
      name: "uvm_test_top." + domain + "_worker",
    });
    componentIds.push(component.instanceId);
    assert.match(component.identity, /::worker @\d+$/);
    const { body: { variables } } = await request("variables", {
      variablesReference: component.variablesReference,
    });
    const member = variables.find(row => row.name === "hold");
    assert.equal(member.value, hold);
    for (const [args, declaration] of [
      [{ variablesReference: component.variablesReference, classDeclaration: true }, /class worker/],
      [{ memberPath: member.evaluateName }, /time hold/],
    ]) {
      const { body: location } = await request("waveVcsDeclaration", args);
      const content = await fs.readFile(location.file, "utf8");
      assert.match(content.split("\n")[location.line - 1], declaration);
    }
  }
  assert.notEqual(componentIds[0], componentIds[1]);
  assert.deepEqual(await mainObjections("5000000"), { alpha: 0, beta: 1 });
});

const nativeDynamicFrameDirectory = process.env.WAVE_TEST_VCS_DYNAMIC_FRAME;
test("VCS DAP steps into a selected automatic task and reads its same-tick locals", {
  skip: !nativeDynamicFrameDirectory,
  timeout: 30000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-dynamic-frame-dap-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  const body = async (command, args) => (await request(command, args)).body;
  const stack = async threadId => (await body("stackTrace", { threadId })).stackFrames;
  const locals = async frameId => {
    const { scopes } = await body("scopes", { frameId });
    return (await body("variables", {
      variablesReference: scopes.find(scope => scope.name === "Locals").variablesReference,
    })).variables;
  };
  const evaluate = (frameId, expression, context = "watch") =>
    body("evaluate", { frameId, expression, context });
  const binary = value => "'b" + value.toString(2).padStart(32, "0");
  const fixture = path.resolve(__dirname, "fixtures/trace/vcs_dynamic_frame_tb.sv");
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(nativeDynamicFrameDirectory, "simv") });
  await request("configurationDone");
  const { breakpoints } = await body("setBreakpoints", { source: { path: fixture }, breakpoints: [{ line: 18 }] });
  assert.equal(breakpoints[0].verified, true);
  const activeThreads = [];
  const inactiveThreads = new Set();
  let selectedThread;
  for (const value of [4, 9]) {
    const { events } = selectedThread === undefined ? await request("continue")
      : await request("stepIn", { threadId: selectedThread });
    assert.equal((await body("waveSimulationPosition")).tick, "2");
    const stop = events.find(event => event.event === "stopped").body;
    const activeThread = stop.threadId;
    if (selectedThread !== undefined) {
      assert.equal(activeThread, selectedThread);
      assert.equal(stop.reason, "step");
    }
    activeThreads.push(activeThread);
    const [active, caller] = await stack(activeThread);
    assert.match(active.name, /\.concurrent$/);
    assert.equal(caller.name, "vcs_dynamic_frame_tb");
    assert.match((await locals(caller.id)).find(row => row.name === "second").value, /9/);
    assert.equal((await evaluate(caller.id, "second.data")).result, binary(9));
    const { threads } = await body("threads");
    for (const thread of threads.filter(thread => thread.id !== activeThread)) {
      const [inactive] = await stack(thread.id);
      if (!inactive?.name.endsWith(".concurrent")) continue;
      inactiveThreads.add(thread.id);
      if (value === 4) selectedThread = thread.id;
      const otherValue = value === 4 ? 9 : 4;
      const inactiveAlias = (await locals(inactive.id)).find(row => row.name === "local_alias");
      assert.match(inactiveAlias.value, new RegExp(String(otherValue)));
      const watch = await evaluate(inactive.id, "local_alias.data");
      assert.equal(watch.result, binary(otherValue));
      assert.equal(watch.variablesReference, 0);
      assert.equal((await evaluate(inactive.id, "local_alias.data", "hover")).result, binary(otherValue));
      assert.equal((await evaluate(inactive.id, "vcs_dynamic_frame_tb.first.data")).result, binary(4));
    }
    const row = (await locals(active.id)).find(row => row.name === "local_alias");
    assert.match(row.value, new RegExp(String(value)));
    assert.ok(row.variablesReference > 0);
    assert.equal((await evaluate(active.id, "local_alias.data", "hover")).result, binary(value));
    assert.equal((await evaluate(active.id, "local_alias.data")).result, binary(value));
    const references = await body("waveVcsObjectReferences", { variablesReference: row.variablesReference });
    assert.ok(references.references.some(reference =>
      reference.path === "vcs_dynamic_frame_tb.concurrent.local_alias" && reference.thread === activeThread));
    await assert.rejects(request("stepIn", { threadId: Number.MAX_SAFE_INTEGER }), /thread is no longer available/);
    assert.equal((await body("waveSimulationPosition")).tick, "2");
  }
  assert.notEqual(activeThreads[0], activeThreads[1]);
  assert.ok(inactiveThreads.has(activeThreads[1]));
  await request("setBreakpoints", { source: { path: fixture }, breakpoints: [] });
  const parent = (await body("threads")).threads.find(thread => thread.name.includes("parent: #<root>"));
  assert.ok(parent);
  const back = await request("stepBack", { threadId: parent.id });
  assert.equal(back.body.tick, "1");
  const stop = back.events.find(event => event.event === "stopped").body;
  assert.equal(stop.threadId, parent.id);
  assert.equal(stop.reason, "step");
  const { stackFrames } = await body("stackTrace", { threadId: parent.id });
  assert.equal(stackFrames[0].line, 9);
});

test("VCS DAP distinguishes and revisits entry and exit breakpoints in one tick", {
  skip: !nativeDynamicFrameDirectory,
  timeout: 30000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-thread-breakpoints-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  const body = async (command, args) => (await request(command, args)).body;
  const source = { path: path.resolve(__dirname, "fixtures/trace/vcs_dynamic_frame_tb.sv") };
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(nativeDynamicFrameDirectory, "simv") });
  await request("configurationDone");
  await request("setBreakpoints", { source, breakpoints: [{ line: 18 }] });
  const first = await request("continue");
  const firstThread = first.events.find(event => event.event === "stopped").body.threadId;
  await request("setBreakpoints", { source, breakpoints: [] });
  const { threads } = await body("threads");
  let threadId;
  for (const { id } of threads.filter(thread => thread.id !== firstThread)) {
    const { stackFrames } = await body("stackTrace", { threadId: id });
    if (stackFrames[0]?.name.endsWith(".concurrent")) threadId = id;
  }
  assert.ok(threadId);
  const enter = await body("waveSetVcsThreadBreakpoint", { threadId, event: "enter" });
  const end = await body("waveSetVcsThreadBreakpoint", { threadId, event: "end" });
  assert.notEqual(enter.id, end.id);
  assert.deepEqual(await body("waveSetVcsThreadBreakpoint", { threadId, event: "enter" }), enter);
  await assert.rejects(body("waveSetVcsThreadBreakpoint", { threadId: 700, event: "enter" }), /thread is no longer available/);

  for (const [command, expected, word] of [
    ["continue", enter, "entered"], ["continue", end, "ended"], ["reverseContinue", enter, "entered"],
  ]) {
    const { events, body: position } = await request(command);
    const { body: stop } = events.find(event => event.event === "stopped");
    assert.equal(position.tick, "2");
    assert.equal(stop.threadId, threadId);
    assert.deepEqual(stop.hitBreakpointIds, [expected.id]);
    assert.equal(stop.text, "VCS thread " + threadId + " " + word);
    if (expected === enter) {
      const { stackFrames } = await body("stackTrace", { threadId });
      const value = await body("evaluate", { context: "watch", frameId: stackFrames[0].id, expression: "local_alias.data" });
      assert.equal(value.result, "'b00000000000000000000000000001001");
    }
  }
  assert.deepEqual((await body("waveVcsThreadBreakpoints")).breakpoints, [enter, end]);
  await request("waveRemoveVcsThreadBreakpoint", { id: end.id });
  assert.deepEqual((await body("waveVcsThreadBreakpoints")).breakpoints, [enter]);
  await assert.rejects(request("waveRemoveVcsThreadBreakpoint", { id: end.id }), /breakpoint is no longer available/);
});

test("VCS DAP archives Both thread events and restores a skipped one-shot breakpoint", {
  skip: !nativeDynamicFrameDirectory,
  timeout: 60000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-thread-options-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(25000));
  const body = async (command, args) => (await request(command, args)).body;
  const source = { path: path.resolve(__dirname, "fixtures/trace/vcs_dynamic_frame_tb.sv") };
  const next = async (command, point, event) => {
    const reply = await request(command);
    const stop = reply.events.find(row => row.event === "stopped").body;
    assert.equal(reply.body.tick, "2");
    assert.equal(stop.threadId, point.threadId);
    assert.deepEqual(stop.hitBreakpointIds, [point.id]);
    assert.equal(stop.text, "VCS thread " + point.threadId + " " + event);
  };
  async function launch(checkpointPath) {
    await request("initialize");
    await request("launch", {
      backend: "vcs-ucli", program: path.join(nativeDynamicFrameDirectory, "simv"), checkpointPath,
    });
    const configured = await request("configurationDone");
    const pending = await request("waveSimulationPosition");
    return [...configured.events, ...pending.events];
  }
  await launch();
  await request("setBreakpoints", { source, breakpoints: [{ line: 18 }] });
  const initial = await request("continue");
  const active = initial.events.find(event => event.event === "stopped").body.threadId;
  await request("setBreakpoints", { source, breakpoints: [] });
  const threads = (await body("threads")).threads;
  let threadId;
  for (const { id } of threads.filter(thread => thread.id !== active)) {
    const { stackFrames } = await body("stackTrace", { threadId: id });
    if (stackFrames[0]?.name.endsWith(".concurrent")) threadId = id;
  }
  assert.ok(threadId);
  const { checkpoint } = await body("waveCheckpoint", { label: "Before thread events" });
  const add = options => body("waveSetVcsThreadBreakpoint", { threadId, event: "both", ...options });
  const condition = "vcs_dynamic_frame_tb.observation >= 4";
  let point = await add({ condition });
  await next("continue", point, "entered");
  await next("continue", point, "ended");
  const repeatArchive = path.join(root, "repeat.wwvcscheckpoint");
  await request("waveSaveCheckpoint", { path: repeatArchive });
  await request("terminate");
  const restoredEnd = await launch(repeatArchive);
  const [rebound] = (await body("waveVcsThreadBreakpoints")).breakpoints;
  assert.notEqual(rebound.id, point.id);
  assert.deepEqual({ ...rebound, id: point.id }, point);
  point = rebound;
  const savedStop = restoredEnd.find(row => row.event === "stopped").body;
  assert.deepEqual(savedStop.hitBreakpointIds, [point.id]);
  assert.equal(savedStop.text, "VCS thread " + threadId + " ended");
  await next("reverseContinue", point, "entered");
  await request("waveRestoreCheckpoint", { checkpoint });
  await request("waveRemoveVcsThreadBreakpoint", { id: point.id });
  let once = await add({ condition, once: true, skip: 1 });
  assert.deepEqual(await add({ condition, once: true, skip: 1 }), once);
  await next("continue", once, "ended");
  const onceArchive = path.join(root, "once.wwvcscheckpoint");
  await request("waveSaveCheckpoint", { path: onceArchive });
  await request("terminate");
  await launch(onceArchive);
  const [reboundOnce] = (await body("waveVcsThreadBreakpoints")).breakpoints;
  assert.deepEqual({ ...reboundOnce, id: once.id }, once);
  once = reboundOnce;
  assert.equal((await body("waveRunToTime", { timeFs: "3000000" })).tick, "3");
  await request("waveRestoreCheckpoint", { checkpoint });
  await next("continue", once, "ended");
  await request("waveRemoveVcsThreadBreakpoint", { id: once.id });
  await request("waveRestoreCheckpoint", { checkpoint });
  const onlyEntry = await add({ condition, once: true });
  await next("continue", onlyEntry, "entered");
  assert.equal((await body("waveRunToTime", { timeFs: "3000000" })).tick, "3");
  await request("waveRemoveVcsThreadBreakpoint", { id: onlyEntry.id });
  await request("waveRestoreCheckpoint", { checkpoint });
  const falseCondition = await add({ condition: "vcs_dynamic_frame_tb.observation == 99" });
  assert.equal((await body("waveRunToTime", { timeFs: "3000000" })).tick, "3");
  await request("waveRemoveVcsThreadBreakpoint", { id: falseCondition.id });
  assert.deepEqual((await body("waveVcsThreadBreakpoints")).breakpoints, []);
  await request("waveRestoreCheckpoint", { checkpoint });
  const overlap = await add({});
  const entry = await add({ event: "enter" });
  const exit = await add({ event: "end" });
  await next("continue", entry, "entered");
  await next("continue", overlap, "entered");
  await next("continue", exit, "ended");
  await next("continue", overlap, "ended");
  await next("reverseContinue", exit, "ended");
  await next("reverseContinue", overlap, "entered");
});

const nativeObjectCreationDirectory = process.env.WAVE_TEST_VCS_OBJECT_CREATION;
const invocationDirectory = process.env.WAVE_TEST_VCS_INVOCATION;
test("VCS binds the same invocation across launches with different runtime thread IDs", {
  skip: !invocationDirectory,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-invocation-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  const file = path.resolve(__dirname, "fixtures/trace/vcs_invocation_tb.sv");
  const threadIds = [];
  for (const [plusargs, tick] of [[[], "1"], [["+extra_thread"], "2"]]) {
    await request("initialize");
    await request("launch", {
      backend: "vcs-ucli", program: path.join(invocationDirectory, "simv"), plusargs,
      vcsInvocationBreakpoints: [{ routine: "vcs_invocation_tb.worker", file: path.relative(root, file), line: 37 }],
    });
    await request("configurationDone");
    if (!plusargs.length) {
      const { body: { breakpoints: [sourceStop] } } = await request("setBreakpoints", {
        source: { path: file }, breakpoints: [{ line: 36 }],
      });
      const first = await request("continue");
      assert.deepEqual(first.events.findLast(event => event.event === "stopped").body.hitBreakpointIds, [sourceStop.id]);
    }
    const { events, body } = plusargs.length ? await request("waveRunToTime", { timeFs: "3000000" }) : await request("continue");
    assert.equal(body.tick, tick);
    const stop = events.findLast(event => event.event === "stopped").body;
    assert.equal(stop.reason, "breakpoint");
    threadIds.push(stop.threadId);
    const { body: { stackFrames } } = await request("stackTrace", { threadId: stop.threadId });
    assert.deepEqual(stackFrames.map(frame => frame.line), [17, 37]);
    const value = await request("evaluate", { context: "watch", frameId: stackFrames[0].id, expression: "arg.data" });
    assert.equal(value.body.result, "'b00000000000000000000000000001001");
    assert.equal((await request("waveRunToTime", { timeFs: "4000000" })).body.tick, "4");
    const reversed = await request("reverseContinue");
    assert.equal(reversed.body.tick, tick);
    const previous = reversed.events.findLast(event => event.event === "stopped").body;
    assert.deepEqual(previous.hitBreakpointIds, stop.hitBreakpointIds);
    assert.equal(previous.threadId, stop.threadId);
    await request("terminate");
  }
  assert.notEqual(threadIds[0], threadIds[1]);
});

const moduleInvocationDirectory = process.env.WAVE_TEST_VCS_MODULE_INVOCATION;
test("VCS source-entry invocation breakpoints select the caller and active module task frame", {
  skip: !moduleInvocationDirectory,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-module-invocation-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  const file = path.resolve(__dirname, "fixtures/trace/vcs_module_invocation_tb.sv");
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.join(moduleInvocationDirectory, "simv"),
    vcsInvocationBreakpoints: [{ routine: "vcs_module_invocation_tb.worker", file, line: 17, entry: { file, line: 9 } }],
  });
  await request("configurationDone");
  const hit = await request("continue");
  const stop = hit.events.findLast(event => event.event === "stopped").body;
  assert.equal(hit.body.tick, "1");
  assert.equal(stop.reason, "breakpoint");
  assert.ok(stop.threadId > 1);
  const scalar = value => "'b" + value.toString(2).padStart(32, "0");
  const readFrame = async frameId => {
    const { body: { scopes } } = await request("scopes", { frameId });
    const locals = scopes.find(scope => scope.name === "Locals");
    const { body: { variables } } = await request("variables", { variablesReference: locals.variablesReference });
    const watch = await request("evaluate", { context: "watch", frameId, expression: "value" });
    return { local: variables.find(variable => variable.name === "local_value").value, watch: watch.body.result };
  };
  const checkStack = async hitThread => {
    const { body: { stackFrames } } = await request("stackTrace", { threadId: hitThread });
    assert.deepEqual(stackFrames.map(frame => frame.line), [9, 17]);
    const { body: { threads } } = await request("threads");
    let alternate;
    for (const thread of threads.filter(thread => thread.id !== hitThread)) {
      const { body: { stackFrames: frames } } = await request("stackTrace", { threadId: thread.id });
      if (frames[0]?.name === stackFrames[0].name) alternate = frames[0];
    }
    assert.ok(alternate);
    assert.deepEqual(await readFrame(alternate.id), { local: "4", watch: scalar(4) });
    const hover = await request("evaluate", { context: "hover", frameId: alternate.id, expression: "value" });
    assert.equal(hover.body.result, scalar(4));
    await assert.rejects(request("evaluate", { context: "hover", frameId: alternate.id, expression: "missing_local" }));
    const direct = await request("evaluate", { expression: "value" });
    assert.equal(direct.body.result, scalar(9));
    assert.deepEqual(await readFrame(stackFrames[0].id), { local: "0", watch: scalar(9) });
    assert.equal((await request("waveSimulationPosition")).body.tick, "1");
  };
  await checkStack(stop.threadId);
  assert.equal((await request("waveRunToTime", { timeFs: "3000000" })).body.tick, "3");
  const reverse = await request("reverseContinue");
  assert.equal(reverse.body.tick, "1");
  const previous = reverse.events.findLast(event => event.event === "stopped").body;
  assert.deepEqual(previous.hitBreakpointIds, stop.hitBreakpointIds);
  assert.equal(previous.threadId, stop.threadId);
  await checkStack(previous.threadId);

  const checkpointPath = path.join(root, "invocation.wwvcscheckpoint");
  assert.equal((await request("waveRunToTime", { timeFs: "3000000" })).body.tick, "3");
  await request("waveSaveCheckpoint", { path: checkpointPath });
  await request("terminate");
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(moduleInvocationDirectory, "simv"), checkpointPath });
  await request("configurationDone");
  const restored = await request("reverseContinue");
  const restoredStop = restored.events.findLast(event => event.event === "stopped").body;
  assert.equal(restored.body.tick, "1");
  assert.equal(restoredStop.reason, "breakpoint");
  assert.equal(restoredStop.hitBreakpointIds.length, 1);
  assert.equal(restoredStop.threadId, stop.threadId);
  await checkStack(restoredStop.threadId);
});

const moduleFramesDirectory = process.env.WAVE_TEST_VCS_MODULE_FRAMES;
test("VCS reads nested module frames on both threads at an ordinary source breakpoint", {
  skip: !moduleFramesDirectory,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-module-frames-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  const scalar = value => "'b" + value.toString(2).padStart(32, "0");
  const file = path.resolve(__dirname, "fixtures/trace/vcs_module_frames_tb.sv");
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(moduleFramesDirectory, "simv") });
  await request("configurationDone");
  const { body: { breakpoints: [point] } } = await request("setBreakpoints", {
    source: { path: file }, breakpoints: [{ line: 9 }],
  });
  assert.equal(point.verified, true);
  const first = await request("continue");
  const second = await request("continue");
  assert.equal(first.body.tick, "1");
  assert.equal(second.body.tick, "1");
  const stopped = reply => reply.events.findLast(event => event.event === "stopped").body;
  const threads = [stopped(first).threadId, stopped(second).threadId];
  assert.ok(threads[0] > 1 && threads[1] > 1);
  assert.notEqual(threads[0], threads[1]);
  assert.deepEqual(stopped(second).hitBreakpointIds, [point.id]);
  for (const [threadId, seed, local, argument] of [[threads[0], 4, 8, 9], [threads[1], 9, 18, 19]]) {
    const { body: { stackFrames: [inner, outer] } } = await request("stackTrace", { threadId });
    assert.match(inner.name, /[.]inner$/);
    assert.match(outer.name, /[.]outer$/);
    assert.equal(outer.line, 15);
    const { body: { scopes } } = await request("scopes", { frameId: outer.id });
    const locals = scopes.find(scope => scope.name === "Locals");
    const { body: { variables } } = await request("variables", { variablesReference: locals.variablesReference });
    assert.equal(variables.find(variable => variable.name === "outer_local").value, String(local));
    const { body: watch } = await request("evaluate", { context: "watch", frameId: outer.id, expression: "seed" });
    assert.equal(watch.result, scalar(seed));
    const { body: hover } = await request("evaluate", { context: "hover", frameId: inner.id, expression: "value" });
    assert.equal(hover.result, scalar(argument));
  }
  const { body: direct } = await request("evaluate", { expression: "value" });
  assert.equal(direct.result, scalar(19));
  assert.equal((await request("waveSimulationPosition")).body.tick, "1");
});

const svtbFramesDirectory = process.env.WAVE_TEST_VCS_SVTB_FRAMES;
test("VCS reads the other SVTB thread and the active caller without changing the stop", {
  skip: !svtbFramesDirectory,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-svtb-frames-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  const body = async (command, args = {}) => (await request(command, args)).body;
  const scalar = value => "'b" + value.toString(2).padStart(32, "0");
  const file = path.resolve(__dirname, "fixtures/trace/vcs_svtb_frames_tb.sv");
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(svtbFramesDirectory, "simv") });
  await request("configurationDone");
  const { breakpoints: [point] } = await body("setBreakpoints", {
    source: { path: file }, breakpoints: [{ line: 16 }],
  });
  assert.equal(point.verified, true);
  const first = await request("continue");
  const second = await request("continue");
  const stopped = reply => reply.events.findLast(event => event.event === "stopped").body;
  const firstThread = stopped(first).threadId;
  const secondThread = stopped(second).threadId;
  assert.notEqual(firstThread, secondThread);
  assert.ok((await body("threads")).threads.some(thread => thread.id === firstThread));
  assert.deepEqual((await body("stackTrace", { threadId: 9999 })).stackFrames, []);
  const { stackFrames: [inactive, inactiveCaller] } = await body("stackTrace", { threadId: firstThread });
  const { stackFrames: [active, activeCaller] } = await body("stackTrace", { threadId: secondThread });
  assert.match(activeCaller.name, /[.]outer$/);
  const watch = (frame, expression) => body("evaluate", { frameId: frame.id, expression, context: "watch" });
  assert.equal((await watch(inactive, "obj.data")).result, scalar(9));
  assert.equal((await watch(activeCaller, "seed")).result, scalar(9));
  assert.equal((await watch(activeCaller, "local_alias.data")).result, scalar(19));
  assert.equal((await watch(inactiveCaller, "seed")).type, "Unavailable");
  assert.equal((await watch(inactive, "missing_member")).type, "Unavailable");
  const children = async variable => {
    assert.ok(variable?.variablesReference > 0, "Expected expandable VCS object");
    return (await body("variables", { variablesReference: variable.variablesReference })).variables;
  };
  const local = async (frame, name) => {
    const { scopes } = await body("scopes", { frameId: frame.id });
    const variables = await children(scopes.find(scope => scope.name === "Locals"));
    return variables.find(variable => variable.name === name);
  };
  const inactiveObject = await watch(inactive, "obj");
  const otherLocals = await children(await local(inactive, "obj"));
  assert.equal(otherLocals.find(variable => variable.name === "data").value, "9");
  const otherWatch = await children(inactiveObject);
  const otherChild = otherWatch.find(variable => variable.name === "child");
  const otherNested = await children(otherChild);
  assert.equal(otherNested.find(variable => variable.name === "data").value, "10");
  const nullChild = otherNested.find(variable => variable.name === "child");
  assert.equal(nullChild.value, "null");
  assert.equal(nullChild.variablesReference, 0);
  assert.deepEqual(await body("waveVcsDeclaration", {
    memberPath: "obj.child.data", variablesReference: otherChild.variablesReference,
  }), { file, line: 7 });
  const activeParent = await children(await local(activeCaller, "local_alias"));
  assert.equal(activeParent.find(variable => variable.name === "data").value, "19");
  assert.equal((await children(activeParent.find(variable => variable.name === "child")))
    .find(variable => variable.name === "data").value, "20");
  await assert.rejects(request("waveReverseToObjectCreation", {
    objectPath: "obj", variablesReference: inactiveObject.variablesReference,
  }), /active frame/);
  assert.equal((await body("evaluate", { expression: "obj.data" })).result, scalar(19));
  assert.equal((await watch(active, "obj.data")).result, scalar(19));
  assert.equal((await watch(inactive, "obj.data")).result, scalar(9));
  const edit = (frameId, value) => body("setExpression", { expression: "obj.data", frameId, value });
  assert.equal((await edit(active.id, "21")).value, scalar(21));
  assert.equal((await watch(active, "obj.data")).result, scalar(21));
  await assert.rejects(edit(inactive.id, "0"), /active execution frame/);
  assert.equal((await watch(inactive, "obj.data")).result, scalar(9));
  assert.equal((await watch(active, "obj.data")).result, scalar(21));
  const staticPath = "vcs_svtb_frames_tb.observation";
  await watch(inactive, staticPath);
  assert.equal((await body("setExpression", { expression: staticPath, frameId: inactive.id, value: "42" })).value, scalar(42));
  assert.equal((await watch(active, staticPath)).result, scalar(42));
  assert.equal((await body("waveSimulationPosition")).tick, "1");
});

test("VCS Watch edits real, string and enum values without losing their native type", {
  skip: !process.env.WAVE_TEST_VCS_TYPED_WATCH,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-typed-watch-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_TYPED_WATCH });
  await session.request("configurationDone", {});
  const run = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const expression = name => "typed_watch_tb." + name;
  const watch = name => session.request("evaluate", { expression: expression(name), context: "watch" });
  const edit = (name, value) => session.request("setExpression", { expression: expression(name), value });
  await run(1);
  for (const [name, kind, initial, entered, edited] of [
    ["obj.level", "real", "0.125", "0.375", "0.375"],
    ["obj.label_text", "string", '"initial"', '"phase B"', '"phase B"'],
    ["obj.state", "enum", "'b001", "BUSY", "'b101"],
    ["scalar_real", "real", "1.25", "2.75", "2.75"],
    ["scalar_string", "string", '"ready"', '"new status"', '"new status"'],
    ["scalar_state", "enum", "'b001", "BUSY", "'b101"],
  ]) {
    assert.deepEqual(await watch(name), { result: initial, type: "VCS " + kind + " value", variablesReference: 0 });
    assert.deepEqual(await edit(name, entered), { value: edited, variablesReference: 0 });
    assert.equal((await watch(name)).result, edited);
  }
  await assert.rejects(edit("obj.level", "NaN"), /finite real/);
  await assert.rejects(edit("obj.label_text", "unquoted"), /double-quoted string/);
  await assert.rejects(edit("obj.state", "MISSING"), /declared enum name/);
  const { variablesReference } = await watch("obj");
  assert.ok(variablesReference > 0);
  const member = async () => (await session.request("variables", { variablesReference })).variables;
  assert.equal((await member()).find(row => row.name === "level").presentationHint, undefined);
  assert.equal((await session.request("setVariable", { variablesReference, name: "level", value: "0.5" })).value, "0.5");
  assert.equal((await session.request("setVariable", { variablesReference, name: "level", value: "0.375" })).value, "0.375");
  const target = name => session.request("waveVcsHdlForceTarget", { path: expression(name) });
  const force = ({ path, pause }, mode, value) => session.request("waveVcsForceHdlValue", { path, pause, mode, value });
  await assert.rejects(target("obj.level"), /class members/);
  await assert.rejects(target("scalar_string"), /Deposit on strings/);
  const realTarget = await target("scalar_real");
  assert.equal(realTarget.kind, "real");
  await force(realTarget, "freeze", "3.125");
  assert.equal((await watch("scalar_real")).result, "3.125");
  const enumTarget = await target("scalar_state");
  assert.deepEqual(enumTarget.names, ["IDLE", "BUSY"]);
  await force(enumTarget, "freeze", "IDLE");
  assert.equal((await watch("scalar_state")).result, "'b001");
  await run(3);
  assert.equal((await watch("sampled")).result, "'b" + (50).toString(2).padStart(32, "0"));
  assert.equal((await watch("scalar_real")).result, "3.125");
  assert.equal((await watch("scalar_state")).result, "'b001");
  await assert.rejects(force(realTarget, "release"), /simulation moved/);
  await force(await target("scalar_real"), "release");
  await force(await target("scalar_state"), "release");
});

test("VCS freezes static struct and union members without accepting dynamic collection elements", {
  skip: !process.env.WAVE_TEST_VCS_AGGREGATE_FORCE,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-aggregate-force-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_AGGREGATE_FORCE });
  await session.request("configurationDone", {});
  const run = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const qualified = member => "aggregate_force_tb." + member;
  const target = member => session.request("waveVcsHdlForceTarget", { path: qualified(member) });
  const force = ({ path, pause }, mode, value) => session.request("waveVcsForceHdlValue", { path, pause, mode, value });
  const bits = value => "'b" + value.toString(2).padStart(8, "0");
  const members = ["u.fields.data", "record.nested.data", "words[1].data"];
  const read = async () => Promise.all(members.map(async member => (await session.request("evaluate", {
    expression: qualified(member), context: "watch",
  })).result));
  await run(1);
  assert.deepEqual(await read(), [18, 19, 20].map(bits));
  const watch = expression => session.request("evaluate", { expression: qualified(expression), context: "watch" });
  const children = async ({ variablesReference }) => {
    assert.ok(variablesReference > 0);
    return (await session.request("variables", { variablesReference })).variables;
  };
  const union = await children(await watch("u"));
  assert.deepEqual(union.map(row => row.name), ["fields", "raw"]);
  const record = await children(await watch("record"));
  const words = await children(await watch("words"));
  const parents = [union[0], record.find(row => row.name === "nested"), words.find(row => row.name === "[1]")];
  for (const [index, row] of parents.entries()) {
    const fields = await children(row);
    const data = fields.find(field => field.name === "data");
    assert.equal(data.evaluateName, qualified(members[index]));
    assert.equal(data.value, bits(18 + index));
    assert.equal(data.type, "VCS HDL member");
    const selected = await session.request("waveVcsHdlForceTarget", {
      path: data.evaluateName, parentReference: row.variablesReference,
    });
    assert.equal(selected.path, data.evaluateName);
  }
  await assert.rejects(session.request("waveVcsHdlForceTarget", {
    path: qualified(members[1]), parentReference: parents[0].variablesReference,
  }), /member of the current VCS aggregate/);
  for (const collection of ["dyn[0].data", "queue[0].data", "assoc[2].data"])
    await assert.rejects(target(collection), /dynamic array, queue, or associative array elements/);
  for (const [index, member] of members.entries())
    await force(await target(member), "freeze", String(97 + index));
  await run(4);
  assert.deepEqual(await read(), [97, 98, 99].map(bits));
  await assert.rejects(session.request("setVariable", {
    variablesReference: parents[0].variablesReference, name: "data", value: "21",
  }), /current pause/);
  for (const member of members) await force(await target(member), "release");
  assert.deepEqual(await read(), [97, 98, 99].map(bits));
  await run(7);
  assert.deepEqual(await read(), [18, 19, 20].map(bits));
  const [fields] = await children(await watch("u"));
  assert.equal((await session.request("setVariable", {
    variablesReference: fields.variablesReference, name: "data", value: "21",
  })).value, bits(21));
  assert.equal((await watch("u.raw")).result, "'b000101011");
  const rootUnion = await watch("u");
  assert.equal(rootUnion.type, "VCS packed value");
  assert.equal(rootUnion.result, "'b000101011");
  const deposit = await session.request("setExpression", {
    expression: qualified("u"), value: "9'b10xz10111",
  });
  assert.equal(deposit.value, "'b10xz10111");
  assert.ok(deposit.variablesReference > 0);
  assert.equal((await watch("u.fields.data")).result, "'b10xz1011");
  assert.equal((await watch("u.raw")).result, "'b10xz10111");
  const wordsRoot = await watch("words");
  const packedWord = (await children(wordsRoot)).find(row => row.name === "[1]");
  assert.equal(packedWord.type, "VCS packed value");
  assert.equal((await session.request("setVariable", {
    variablesReference: wordsRoot.variablesReference, name: "[1]", value: "21",
  })).value, "'b000010101");
  assert.equal((await watch("words[1].data")).result, bits(10));
  const recordRoot = await watch("record");
  assert.equal(recordRoot.type, "VCS aggregate");
  await assert.rejects(session.request("setExpression", {
    expression: qualified("record"), value: "21",
  }), /editable VCS variable/);
  const nested = (await children(recordRoot)).find(row => row.name === "nested");
  assert.equal(nested.type, "VCS packed value");
  await force(await target("record.nested"), "freeze", "9'b110001010");
  await run(8);
  assert.equal((await watch("record.nested")).result, "'b110001010");
  await force(await target("record.nested"), "release");
  await run(10);
  assert.equal((await watch("record.nested")).result, "'b101000111");
});

test("VCS Watch reads packed aggregate arrays in declared HDL order", {
  skip: !process.env.WAVE_TEST_VCS_PACKED_AGGREGATE_ARRAY,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-packed-aggregate-array-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_PACKED_AGGREGATE_ARRAY });
  await session.request("configurationDone", {});
  const run = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const qualify = path => "packed_array_tb." + path;
  const watch = path => session.request("evaluate", { expression: qualify(path), context: "watch" });
  const edit = (path, value) => session.request("setExpression", { expression: qualify(path), value });
  const children = async ({ variablesReference }) => (await session.request("variables", { variablesReference })).variables;
  await run(1);
  const union = await watch("payload");
  assert.equal(union.result, "'b110x0z10111011000100");
  const [packet, raw] = await children(union);
  assert.equal(packet.value, union.result);
  assert.equal(raw.value, union.result);
  const fields = await children(packet);
  const lanes = fields.find(field => field.name === "lanes");
  assert.equal(lanes.value, "'b011101100010");
  assert.equal(lanes.indexedVariables, 2);
  const [first, second] = await children(lanes);
  assert.deepEqual([first.name, second.name], ["[-1]", "[0]"]);
  const firstLanes = await children(first);
  const secondLanes = await children(second);
  assert.deepEqual(firstLanes.map(row => [row.name, row.value]), [["[1]", "'b011"], ["[0]", "'b101"]]);
  assert.deepEqual(secondLanes.map(row => [row.name, row.value]), [["[1]", "'b100"], ["[0]", "'b010"]]);
  assert.equal((await watch("payload.packet.lanes")).result, lanes.value);
  const written = "12'b10xz00110101";
  assert.equal((await edit("payload.packet.lanes", written)).value, "'b10xz00110101");
  assert.equal((await watch("payload.raw")).result, "'b110x0z110xz001101010");
  const target = await session.request("waveVcsHdlForceTarget", { path: qualify("payload.packet") });
  await session.request("waveVcsForceHdlValue", { ...target, mode: "freeze", value: "20'h699f1" });
  await run(5);
  assert.equal((await watch("payload")).result, "'b01101001100111110001");
});

test("VCS Watch preserves four-state storage across packed union views", {
  skip: !process.env.WAVE_TEST_VCS_PACKED_UNION_VIEWS,
  timeout: 45000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-packed-union-views-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_PACKED_UNION_VIEWS });
  await session.request("configurationDone", {});
  const run = ns => session.request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const expression = "union_views_tb.value";
  const watch = (suffix = "") => session.request("evaluate", { expression: expression + suffix, context: "watch" });
  await run(1);
  const before = await watch();
  assert.equal(before.type, "VCS packed value");
  assert.equal(before.result, "'b1xz001zx");
  assert.equal((await watch(".view")).result, "'b100001zx");
  const assigned = await session.request("setExpression", { expression, value: "8'bzx100xz1" });
  assert.equal(assigned.value, "'bzx100xz1");
  assert.equal((await watch(".bits")).result, "'b00100001");
  assert.equal((await watch(".flags")).result, "'b00100001");
  assert.equal((await watch(".view")).result, "'b00100xz1");
  assert.equal((await watch(".raw")).result, assigned.value);
  const target = await session.request("waveVcsHdlForceTarget", { path: expression });
  await session.request("waveVcsForceHdlValue", { path: expression, mode: "freeze", value: "8'b01xz11zx", pause: target.pause });
  await run(7);
  assert.equal((await watch()).result, "'b01xz11zx");
  const current = await session.request("waveVcsHdlForceTarget", { path: expression });
  await session.request("waveVcsForceHdlValue", { path: expression, mode: "release", pause: current.pause });
  assert.equal((await watch()).result, "'b01xz11zx");
});

const svtbArraysDirectory = process.env.WAVE_TEST_VCS_SVTB_ARRAYS;
test("VCS deposits into a selected unpacked array leaf", {
  skip: !process.env.WAVE_TEST_VCS_UNPACKED_EDIT,
  timeout: 30000,
}, async t => {
  const { VcsDebugSession } = require("../dist/vcs-debug");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-unpacked-edit-"));
  const session = new VcsDebugSession(root, () => {}, () => {});
  t.after(async () => {
    await session.close().catch(() => {});
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await session.launch({ program: process.env.WAVE_TEST_VCS_UNPACKED_EDIT });
  await session.request("configurationDone", {});
  const run = timeFs => session.request("waveRunToTime", { timeFs });
  const evaluate = (expression, context) => session.request("evaluate", { expression, context });
  const children = async ({ variablesReference }) => (await session.request("variables", { variablesReference })).variables;
  const deposit = args => session.request("waveVcsDepositDebugValue", args);
  await run("2000000");
  const watchParent = "live_unpacked_tb.dut.words";
  const array = await evaluate(watchParent, "watch");
  assert.equal(array.type, "VCS array");
  const rows = await children(array);
  assert.deepEqual(rows.map(row => row.name), ["[-1]", "[0]"]);
  const row = rows[0];
  const [leaf, neighbor] = await children(row);
  assert.equal(leaf.evaluateName, watchParent + "[-1][3]");
  assert.equal(leaf.__vscodeVariableMenuContext, "waveVcsEditableMember");
  assert.equal(neighbor.value, "71");
  const selection = { parentReference: row.variablesReference, memberPath: leaf.evaluateName, watchParent };
  await assert.rejects(deposit({ ...selection, parentReference: array.variablesReference }), /individual element/);
  await assert.rejects(deposit({ ...selection, memberPath: watchParent + "[-1][4]" }), /individual element/);
  await assert.rejects(deposit({ ...selection, memberPath: watchParent + "[0][3]" }), /individual element/);
  const { value, pause, binding } = await deposit(selection);
  assert.equal(value, "'b00010010");
  const currentFrame = async () => (await session.request("stackTrace", { threadId: 1 })).stackFrames[0].id;
  const pausedFrame = await currentFrame();
  const setVariable = (parent, name, value) => session.request("setVariable", {
    variablesReference: parent.variablesReference, name, value,
  });
  await assert.rejects(setVariable(array, "[-1]", "23"), /individual element/);
  await assert.rejects(setVariable(row, "[4]", "23"), /individual element/);
  assert.equal((await setVariable(row, leaf.name, "23")).value, "'b00010111");
  assert.equal((await evaluate(leaf.evaluateName, "watch")).result, "'b00010111");
  await assert.rejects(session.request("setExpression", { expression: leaf.evaluateName, value: "0", frameId: 999 }),
    /current execution frame/);
  assert.equal((await session.request("setExpression", { expression: leaf.evaluateName, value: "25" })).value,
    "'b00011001");
  assert.equal((await deposit({ ...selection, pause, binding, value: "23" })).value, "'b00010111");
  await run("2001000");
  assert.equal((await evaluate("live_unpacked_tb.a")).result, "'b00010111");
  assert.equal((await evaluate("live_unpacked_tb.b")).result, "'b01000111");
  await assert.rejects(deposit({ ...selection, pause, value: "0" }), /simulation moved/);
  await assert.rejects(setVariable(row, leaf.name, "0"), /current pause/);
  await assert.rejects(session.request("setExpression", { expression: leaf.evaluateName, value: "0" }), /current pause/);
  const resumedFrame = await currentFrame();
  const watch = frameId => session.request("evaluate", { context: "watch", expression: leaf.evaluateName, frameId });
  assert.equal((await watch(resumedFrame)).result, "'b00010111");
  await assert.rejects(session.request("setExpression", { expression: leaf.evaluateName, value: "0", frameId: pausedFrame }),
    /current execution frame/);
  await assert.rejects(watch(pausedFrame), /current execution frame/);
  await assert.rejects(session.request("scopes", { frameId: pausedFrame }), /current execution frame/);
  assert.equal((await session.request("setExpression", { expression: leaf.evaluateName, value: "23", frameId: resumedFrame })).value,
    "'b00010111");
  await run("5000000");
  assert.equal((await evaluate("live_unpacked_tb.a")).result, "'b00110100");
  const singles = "live_unpacked_tb.dut.singles";
  const [watchedLeaf] = await children(await evaluate(singles, "watch"));
  const watchSelection = { watchParent: singles, memberPath: watchedLeaf.evaluateName };
  const bindingInfo = await deposit(watchSelection);
  assert.equal(bindingInfo.value, "'b00110100");
  assert.equal((await deposit({ ...watchSelection, ...bindingInfo, value: "5" })).value, "'b00000101");

  const laterFrame = await currentFrame();
  const rewind = await session.request("waveReverseToTime", { timeFs: "2000000" });
  assert.equal(rewind.timeFs, "2000000");
  const restoredFrame = await currentFrame();
  assert.equal((await watch(restoredFrame)).result, "'b00010010");
  for (const frameId of [pausedFrame, resumedFrame, laterFrame]) {
    await assert.rejects(session.request("setExpression", { expression: leaf.evaluateName, value: "0", frameId }),
      /current execution frame/);
  }
  assert.equal((await evaluate(leaf.evaluateName)).result, "'b00010010");
  assert.equal((await session.request("setExpression", { expression: leaf.evaluateName, value: "73", frameId: restoredFrame })).value,
    "'b01001001");
  await run("2001000");
  assert.equal((await evaluate("live_unpacked_tb.a")).result, "'b01001001");

  const selectForce = (path, parentReference, memoryReference) =>
    session.request("waveVcsHdlForceTarget", { path, parentReference, memoryReference });
  const force = ({ path, pause }, mode, value) => session.request("waveVcsForceHdlValue", { path, pause, mode, value });
  await assert.rejects(selectForce(leaf.evaluateName, row.variablesReference), /current pause/);
  const [currentRow] = await children(await evaluate(watchParent, "watch"));
  const [currentLeaf] = await children(currentRow);
  assert.equal(currentLeaf.type, "VCS array element");
  await assert.rejects(selectForce(watchParent + "[0][3]", undefined, currentLeaf.memoryReference), /individual element/);
  const selected = await selectForce(currentLeaf.evaluateName, undefined, currentLeaf.memoryReference);
  await force(selected, "freeze", "165");
  await run("5000000");
  assert.equal((await evaluate("live_unpacked_tb.a")).result, "'b10100101");
  assert.equal((await evaluate("live_unpacked_tb.b")).result, "'b01100001");
  await force(await selectForce(leaf.evaluateName), "release");
  await run("7001000");
  assert.equal((await evaluate("live_unpacked_tb.a")).result, "'b01010110");
  await assert.rejects(selectForce(currentLeaf.evaluateName, undefined, currentLeaf.memoryReference), /current pause/);

  await session.request("waveReverseToTime", { timeFs: "2000000" });
  const file = path.resolve(__dirname, "fixtures/trace/live_unpacked_tb.sv");
  const { breakpoints: [point] } = await session.request("setBreakpoints", {
    source: { path: file }, breakpoints: [{ line: 11 }],
  });
  assert.equal(point.verified, true);
  await run("5000000");
  const { threads } = await session.request("threads", {});
  const frames = (await Promise.all(threads.map(({ id: threadId }) => session.request("stackTrace", { threadId }))))
    .flatMap(result => result.stackFrames);
  const frame = frames.find(frame => frame.name === "live_unpacked_tb.dut" && frame.line === 11);
  assert.ok(frame);
  const relative = "words[-1][3]";
  const watched = await session.request("evaluate", { expression: relative, context: "watch", frameId: frame.id });
  assert.equal(watched.result, "'b00010010");
  const relativeTarget = await selectForce(relative, undefined, watched.memoryReference);
  assert.equal(relativeTarget.path, leaf.evaluateName);
  await force(relativeTarget, "freeze", "51");
  assert.equal((await evaluate(leaf.evaluateName)).result, "'b00110011");
  await run("5000000");
  await assert.rejects(selectForce(relative, undefined, watched.memoryReference), /current pause/);
});

test("VCS expands unpacked arrays and queues in the selected SVTB frame", {
  skip: !svtbArraysDirectory,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-svtb-arrays-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, arguments_ = {}) =>
    debug.request({ command, arguments: arguments_ }, AbortSignal.timeout(12000));
  const body = async (command, args) => (await request(command, args)).body;
  const file = path.resolve(__dirname, "fixtures/trace/vcs_svtb_arrays_tb.sv");
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(svtbArraysDirectory, "simv") });
  await request("configurationDone");
  const { breakpoints: [point] } = await body("setBreakpoints", {
    source: { path: file }, breakpoints: [{ line: 21 }],
  });
  assert.equal(point.verified, true);
  const stopped = reply => reply.events.findLast(event => event.event === "stopped").body.threadId;
  const first = stopped(await request("continue"));
  const second = stopped(await request("continue"));
  const topFrame = async threadId => (await body("stackTrace", { threadId })).stackFrames[0];
  const inactive = await topFrame(first);
  const active = await topFrame(second);
  const watch = (frame, expression) => body("evaluate", { frameId: frame.id, expression, context: "watch" });
  const children = async (variable, args = {}) => {
    assert.ok(variable?.variablesReference > 0, "Expected expandable VCS variable");
    return (await body("variables", { variablesReference: variable.variablesReference, ...args })).variables;
  };
  const pairs = variables => variables.map(({ name, value }) => [name, value]);
  const { scopes } = await body("scopes", { frameId: inactive.id });
  const locals = await children(scopes.find(scope => scope.name === "Locals"));
  const array = locals.find(variable => variable.name === "arr");
  assert.equal(array.indexedVariables, 2);
  const [row3, row2] = await children(array);
  assert.deepEqual([row3.name, row2.name], ["[3]", "[2]"]);
  assert.deepEqual(pairs(await children(row3)), [["[1]", "10"], ["[0]", "20"]]);
  assert.deepEqual(pairs(await children(row2, { filter: "indexed", start: 1, count: 1 })), [["[0]", "40"]]);
  assert.deepEqual(await children(row2, { filter: "named" }), []);
  const members = await children(await watch(inactive, "obj"));
  const member = name => members.find(variable => variable.name === name);
  assert.deepEqual(pairs(await children(member("data"))), [["[2]", "5"], ["[1]", "6"]]);
  assert.deepEqual(pairs(await children(member("dynamicArray"))), [["[0]", "7"], ["[1]", "8"]]);
  assert.deepEqual(pairs(await children(member("queue"))), [["[0]", "9"], ["[1]", "10"]]);
  assert.equal(member("assoc").variablesReference, 0);
  const activeArray = await watch(active, "obj.data");
  assert.equal(activeArray.indexedVariables, 2);
  assert.deepEqual(pairs(await children(activeArray)), [["[2]", "10"], ["[1]", "11"]]);
  assert.deepEqual(pairs(await children(member("data"))), [["[2]", "5"], ["[1]", "6"]]);
  const handles = locals.find(variable => variable.name === "handles");
  const [liveObject, nullObject] = await children(handles);
  assert.equal(liveObject.name, "[0]");
  assert.deepEqual((await children(handles, { start: 1, count: 1 })).map(variable => variable.name), ["[1]"]);
  assert.equal(nullObject.name, "[1]");
  assert.equal(nullObject.value, "null");
  assert.equal(nullObject.variablesReference, 0);
  const data = async object => children((await children(object)).find(variable => variable.name === "data"));
  assert.deepEqual(pairs(await data(liveObject)), [["[2]", "5"], ["[1]", "6"]]);
  const [activeObject] = await children(await watch(active, "handles"));
  assert.deepEqual(pairs(await data(activeObject)), [["[2]", "10"], ["[1]", "11"]]);
  const activeIndexedWatch = await watch(active, "handles[0]");
  assert.deepEqual(pairs(await data(activeIndexedWatch)), [["[2]", "10"], ["[1]", "11"]]);
  const inactiveIndexedWatch = await watch(inactive, "handles[0]");
  assert.deepEqual(pairs(await data(inactiveIndexedWatch)), [["[2]", "5"], ["[1]", "6"]]);
  await assert.rejects(request("waveReverseToObjectCreation", {
    objectPath: liveObject.evaluateName, variablesReference: liveObject.variablesReference,
  }), /active frame/);
  const change = (args) => body("waveVcsDepositDebugValue", args);
  for (const [name, before] of [["dynamicArray", 7], ["queue", 9]]) {
    const parent = member(name);
    const [element] = await children(parent);
    assert.equal(element.__vscodeVariableMenuContext, undefined);
    await assert.rejects(request("waveVcsDepositDebugValue", {
      parentReference: parent.variablesReference, memberPath: element.evaluateName, value: "23",
    }), /active execution frame/);
    const activeParent = await watch(active, "obj." + name);
    const [activeElement] = await children(activeParent);
    assert.equal(activeElement.__vscodeVariableMenuContext, "waveVcsEditableMember");
    const selection = { parentReference: activeParent.variablesReference, memberPath: activeElement.evaluateName };
    const { value, pause, binding } = await change(selection);
    assert.equal(parseInt(value.slice(2), 2), before + 5);
    assert.equal(parseInt((await change({ ...selection, pause, binding, value: "23" })).value.slice(2), 2), 23);
    assert.equal((await children(activeParent))[0].value, "23");
    assert.equal((await children(parent))[0].value, String(before));
  }
  const entry = "obj.assoc[3]";
  assert.equal(parseInt((await watch(inactive, entry)).result.slice(2), 2), 11);
  await assert.rejects(request("waveVcsDepositDebugValue", { watchExpression: entry, value: "23" }), /active execution frame/);
  assert.equal(parseInt((await watch(active, entry)).result.slice(2), 2), 16);
  assert.equal(parseInt((await change({ watchExpression: entry, value: "23" })).value.slice(2), 2), 23);
  assert.equal(parseInt((await watch(inactive, entry)).result.slice(2), 2), 11);
  assert.equal((await body("waveSimulationPosition")).tick, "1");
});

const svtbAssocDirectory = process.env.WAVE_TEST_VCS_SVTB_ASSOC;
test("VCS Watch reads associative entries with explicit keys in the selected SVTB thread", {
  skip: !svtbAssocDirectory,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-svtb-assoc-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, arguments_ = {}) =>
    debug.request({ command, arguments: arguments_ }, AbortSignal.timeout(12000));
  const body = async (command, args) => (await request(command, args)).body;
  const file = path.resolve(__dirname, "fixtures/trace/vcs_svtb_assoc_tb.sv");
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.join(svtbAssocDirectory, "simv") });
  await request("configurationDone");
  const { breakpoints: [point] } = await body("setBreakpoints", {
    source: { path: file }, breakpoints: [{ line: 17 }],
  });
  assert.equal(point.verified, true);
  const stopped = reply => reply.events.findLast(event => event.event === "stopped").body.threadId;
  const first = stopped(await request("continue"));
  const second = stopped(await request("continue"));
  assert.notEqual(first, second);
  const topFrame = async threadId => (await body("stackTrace", { threadId })).stackFrames[0];
  const inactive = await topFrame(first);
  const active = await topFrame(second);
  const watch = (frame, expression) => body("evaluate", { frameId: frame.id, expression, context: "watch" });
  const scalar = value => "'b" + value.toString(2).padStart(32, "0");
  assert.equal((await watch(inactive, 'obj.slots["alpha key"]')).result, scalar(50));
  assert.equal((await watch(active, 'obj.slots["alpha key"]')).result, scalar(99));
  assert.equal((await watch(inactive, 'obj.slots["brack]et"]')).result, scalar(51));
  assert.equal((await watch(inactive, 'obj.slots["tag.$ {r}; end"]')).result, scalar(52));
  assert.equal((await watch(inactive, 'obj.slots["missing"]')).type, "Unavailable");
  assert.equal((await watch(inactive, "vcs_svtb_assoc_tb.sparse[-19]")).result, scalar(101));
  assert.equal((await watch(inactive, "vcs_svtb_assoc_tb.sparse[2000000000]")).result, scalar(102));
  assert.equal((await watch(active, 'vcs_svtb_assoc_tb.labels["brack]et"]')).result, scalar(22));
  assert.equal((await body("evaluate", { expression: 'obj.slots["alpha key"]' })).result, scalar(99));
  assert.equal((await body("waveSimulationPosition")).tick, "1");
});

test("VCS DAP reverses to the selected object among instances of the same class", {
  skip: !nativeObjectCreationDirectory,
  timeout: 45000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-object-creation-dap-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  const constructorPath = "objects_tb.\\payload::new ";
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: nativeObjectCreationDirectory + "/simv" });
  await request("configurationDone");
  for (const [selector, tick, timeFs, constructor] of [
    [{ objectPath: "objects_tb.first" }, "2", "7000000", "payload"],
    [{ objectPath: "objects_tb.second", path: constructorPath }, "5", "10000000", "payload"],
    [{ objectId: "\\objects_tb::payload @1" }, "2", "10000000", "payload"],
    [{ objectPath: "objects_tb.polymorphic" }, "6", "10000000", "extended_payload"],
  ]) {
    await request("waveRunToTime", { timeFs });
    const result = await request("waveReverseToObjectCreation", selector);
    assert.equal(result.body.tick, tick);
    const { body } = await request("stackTrace", { threadId: 1 });
    assert.ok(body.stackFrames[0]?.name.includes("\\" + constructor + "::new"));
  }
  await request("waveRunToTime", { timeFs: "10000000" });
  const { body: objectRoot } = await request("waveVcsBrowseObjects");
  assert.deepEqual(objectRoot.scopes, [{ path: "objects_tb", type: "module" }]);
  const { body: browser } = await request("waveVcsBrowseObjects", { scope: "objects_tb" });
  const handle = name => browser.objects.find(row => row.path === "objects_tb." + name);
  assert.equal(handle("first").state, "null");
  assert.equal(handle("polymorphic").identity, "\\objects_tb::extended_payload @1");
  assert.equal(handle("polymorphic").type, "payload");
  const { body: scan } = await request("waveVcsObjectReferences", {
    variablesReference: handle("second").reference,
  });
  assert.equal(scan.identity, handle("second").identity);
  assert.deepEqual(scan.references.map(row => row.path), [
    "objects_tb.holder.child", "objects_tb.independent_scope.another_reference", "objects_tb.second",
  ]);
  assert.equal(scan.truncated, false);
  assert.equal((await request("waveSimulationPosition")).body.tick, "10");
  const { body: objectView } = await request("waveVcsBrowseObjects", {
    variablesReference: handle("holder").reference,
  });
  assert.equal(objectView.pause, browser.pause);
  assert.deepEqual(objectView.objects.map(({ path, state, identity }) => [path, state, identity]), [
    ["objects_tb.holder.child", "live", handle("second").identity],
    ["objects_tb.holder.empty", "null", undefined],
  ]);
  const { body: { threads } } = await request("threads");
  const { body: { stackFrames } } = await request("stackTrace", { threadId: threads[0].id });
  const { body: { scopes } } = await request("scopes", { frameId: stackFrames[0].id });
  const { body: { variables } } = await request("variables", {
    variablesReference: scopes.find(scope => scope.name === "Locals").variablesReference,
  });
  const variable = name => variables.find(row => row.name === name);
  assert.equal(variable("polymorphic").__vscodeVariableMenuContext, "waveVcsObject");
  assert.equal(variable("polymorphic").evaluateName, "objects_tb.polymorphic");
  assert.equal(variable("first").__vscodeVariableMenuContext, "waveVcsDeclaration");
  assert.equal(variable("stamp").__vscodeVariableMenuContext, undefined);
  const children = async variablesReference => (await request("variables", { variablesReference })).body.variables;
  const members = await children(variable("holder").variablesReference);
  const child = members.find(row => row.name === "child");
  assert.equal(child.evaluateName, "objects_tb.holder.child");
  assert.equal(child.__vscodeVariableMenuContext, "waveVcsObject");
  assert.equal(members.find(row => row.name === "empty").variablesReference, 0);
  assert.match(members.find(row => row.name === "label_text").value, /child with spaces/);
  const field = (await children(child.variablesReference)).find(row => row.name === "data");
  assert.equal(field.value, "23");
  assert.equal(variable("extended").variablesReference, 0);
  const dynamic = await children(variable("polymorphic").variablesReference);
  assert.deepEqual(dynamic.map(row => [row.name, row.value]), [["data", "33"], ["detail", "33"]]);
  const source = { path: path.resolve(__dirname, "fixtures/trace/vcs_object_creation_tb.sv") };
  for (const [memberPath, variablesReference, line] of [
    [field.evaluateName, child.variablesReference, 5],
    ["objects_tb.holder.empty", variable("holder").variablesReference, 65],
    [dynamic[1].evaluateName, variable("polymorphic").variablesReference, 19],
  ]) {
    assert.deepEqual((await request("waveVcsDeclaration", { memberPath, variablesReference })).body,
      { file: source.path, line });
  }
  for (const [expression, type] of [
    ["objects_tb.polymorphic", "VCS object"],
    ["objects_tb.first", "Value"],
    ["objects_tb.stamp", "Value"],
    ["objects_tb.holder.empty", "Value"],
    ["objects_tb.holder.child", "VCS object"],
    ["objects_tb.missing", "Unavailable"],
  ]) {
    const reply = await request("evaluate", { expression, context: "watch", frameId: stackFrames[0].id });
    assert.equal(reply.body.type, type);
  }
  await assert.rejects(request("waveReverseToObjectCreation", {
    path: "objects_tb.\\other_payload::new ", objectPath: "objects_tb.second",
  }));
  assert.equal((await request("waveSimulationPosition")).body.tick, "10");

  // A source stop selects the automatic task activation with the local handle.
  const { body: { breakpoints } } = await request("setBreakpoints", { source, breakpoints: [{ line: 59 }] });
  assert.ok(breakpoints[0].verified);
  await request("continue", { threadId: 1 });
  assert.equal((await request("waveSimulationPosition")).body.tick, "15");
  await assert.rejects(request("waveVcsBrowseObjects", {
    variablesReference: handle("holder").reference,
  }), /no longer available at the current pause/);
  await request("setBreakpoints", { source, breakpoints: [] });
  const { body: activeHandles } = await request("waveVcsBrowseObjects", { scope: "objects_tb" });
  const longToken = activeHandles.objects.find(row => row.path === "objects_tb.long_token");
  const { body: activeScan } = await request("waveVcsObjectReferences", { variablesReference: longToken.reference });
  const localReference = activeScan.references.find(row => row.path === "objects_tb.inspect.local_token");
  assert.ok(localReference?.thread > 0);
  assert.deepEqual((await request("waveVcsDeclaration", {
    variablesReference: localReference.reference,
  })).body, { file: source.path, line: 57 });
  const { body: localStack } = await request("stackTrace", { threadId: 1 });
  const { body: watched } = await request("evaluate", {
    expression: "local_token", context: "watch", frameId: localStack.stackFrames[0].id,
  });
  assert.equal(watched.type, "VCS object");
  assert.deepEqual((await request("waveVcsDeclaration", { watchExpression: "local_token" })).body,
    { file: source.path, line: 57 });
  assert.equal((await request("waveReverseToObjectCreation", { watchExpression: "local_token" })).body.tick, "12");
  await assert.rejects(request("waveVcsDeclaration", { watchExpression: "local_token" }),
    /unavailable at the current pause/);
  await assert.rejects(request("waveReverseToObjectCreation", { watchExpression: "local_token" }),
    /no class object at the current pause/);
  await assert.rejects(request("waveReverseToObjectCreation", {
    objectPath: child.evaluateName, variablesReference: child.variablesReference,
  }), /no longer available at the current pause/);

  // VCS assigns @1 independently to the first instance of each specialization.
  for (const [selector, tick, width] of [
    [{ objectId: "\\objects_tb::token#(7) @1" }, "11", 7],
    [{ objectId: "\\objects_tb::token#(11) @1" }, "12", 11],
  ]) {
    await request("waveRunToTime", { timeFs: "14000000" });
    const result = await request("waveReverseToObjectCreation", selector);
    assert.equal(result.body.tick, tick);
    const { body } = await request("stackTrace", { threadId: 1 });
    assert.ok(body.stackFrames[0]?.name.includes("token#(" + width + ")::new"));
  }
});

const nativeInheritedMembersDirectory = process.env.WAVE_TEST_VCS_INHERITED_MEMBERS;
test("VCS groups inherited fields and preserves shadowed values", {
  skip: !nativeInheritedMembersDirectory,
  timeout: 60000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-object-inheritance-dap-"));
  const debug = new AutomationDebugger({
    root, active: () => undefined, start: () => { throw Error("Expected a native VCS session."); }, stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.join(nativeInheritedMembersDirectory, "simv"), vcsGroupInheritedMembers: true,
  });
  await request("configurationDone");
  await request("waveRunToTime", { timeFs: "4000000" });
  const { body: { stackFrames } } = await request("stackTrace", { threadId: 1 });
  const { body: watched } = await request("evaluate", {
    expression: "inventory_tb.polymorphic", frameId: stackFrames[0].id, context: "watch",
  });
  const children = async variablesReference => (await request("variables", { variablesReference })).body.variables;
  const leaf = await children(watched.variablesReference);
  const middle = await children(leaf[0].variablesReference);
  const base = await children(middle[0].variablesReference);
  assert.deepEqual([leaf, middle, base].map(level => level.map(({ name, value }) => [name, value])), [
    [["super", ""], ["leaf_only", "30"], ["shadow", "31"]],
    [["super", ""], ["middle_only", "20"], ["shadow", "21"]],
    [["base_only", "10"], ["shadow", "11"]],
  ]);
  assert.equal(leaf[0].type, "VCS super · middle");
  assert.equal(middle[0].type, "VCS super · base");
  assert.equal(leaf[0].evaluateName, undefined);
  const { body: location } = await request("waveVcsDeclaration", { variablesReference: leaf[0].variablesReference });
  const source = path.resolve(__dirname, "fixtures/trace/vcs_inherited_members_tb.sv");
  assert.deepEqual(location, { file: source, line: 10 });
  const { body: cross } = await request("evaluate", {
    expression: "inventory_tb.cross_handle", frameId: stackFrames[0].id, context: "watch",
  });
  const crossLeaf = await children(cross.variablesReference);
  const crossBase = await children(crossLeaf[0].variablesReference);
  assert.deepEqual(crossBase.map(({ name, value }) => [name, value]), [["root_value", "11"]]);
  const actual = await request("waveVcsDeclaration", { variablesReference: crossLeaf[0].variablesReference });
  assert.deepEqual(actual.body, { file: source, line: 32 });
  for (const [handle, value] of [["imported", "34"], ["wildcard", "35"], ["aliased", "36"], ["macro", "37"]]) {
    const { body: expression } = await request("evaluate", {
      expression: "inventory_tb." + handle + "_handle", frameId: stackFrames[0].id, context: "watch",
    });
    const own = await children(expression.variablesReference);
    assert.deepEqual(own.map(({ name, value }) => [name, value]), [["super", ""], ["leaf_value", value]]);
    const ancestor = await children(own[0].variablesReference);
    assert.deepEqual(ancestor.map(({ name, value }) => [name, value]), [["root_value", "11"]]);
    const declaration = await request("waveVcsDeclaration", { variablesReference: own[0].variablesReference });
    assert.deepEqual(declaration.body, { file: source, line: 32 });
  }
  assert.equal((await request("waveVcsToggleInheritedMembers")).body.grouped, false);
  assert.deepEqual(await children(leaf[0].variablesReference), []);
  assert.deepEqual((await children(watched.variablesReference)).map(row => row.name),
    ["base_only", "shadow", "middle_only", "leaf_only"]);
  assert.equal((await request("waveVcsToggleInheritedMembers")).body.grouped, true);
  assert.equal((await children(watched.variablesReference))[0].name, "super");
  assert.equal((await request("waveSimulationPosition")).body.tick, "4");
});

test("VCS DAP reverses to a waveform event, a source line, and a native checkpoint, and binds conditions", {
  skip: !checkpointDirectory,
  timeout: 30000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-dap-reverse-"));
  const debug = new AutomationDebugger({
    root,
    active: () => undefined,
    start: () => { throw Error("The native session should launch through UCLI."); },
    stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(12000));
  const top = "vcs_checkpoint_tb.";
  const scheduled = top + "scheduled";
  const evaluate = async (expression) => (await request("evaluate", { expression })).body.result;
  const runTo = (ns) => request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const source = path.resolve(__dirname, "fixtures/trace/vcs_checkpoint_tb.sv");
  await request("initialize");
  const launched = await request("launch", {
    backend: "vcs-ucli",
    program: path.join(checkpointDirectory, "simv"),
    plusargs: ["+ntb_random_seed=113"],
    signals: [scheduled],
  });
  assert(launched.events.some(({ event, body }) => event === "capabilities" && body.capabilities.supportsStepBack));
  assert(launched.events.some(({ event, body }) => event === "capabilities" && body.capabilities.supportsConditionalBreakpoints));
  assert(launched.events.some(({ event, body }) => event === "capabilities" && body.capabilities.supportsHitConditionalBreakpoints));
  assert(launched.events.some(({ event, body }) => event === "capabilities" && body.capabilities.supportsLogPoints));
  await request("configurationDone");
  assert.equal((await runTo(3)).body.tick, "3");
  const { body: { checkpoint } } = await request("waveCheckpoint", { label: "Pending NBA" });
  const collect = async () => {
    const values = [];
    for (const time of [5, 6, 7]) {
      assert.equal((await runTo(time)).body.tick, String(time));
      values.push(await evaluate(scheduled), await evaluate(top + "observed"),
        await evaluate(top + "first_value"), await evaluate(top + "second_value"));
    }
    return values;
  };
  const original = await collect();
  assert.equal(original[0], "'b0000");
  assert.equal(original[4], "'b1010");
  const reversed = await request("waveReverseToSignal", { signal: scheduled, edge: "change" });
  assert.equal(reversed.body.tick, "5");
  assert.equal(await evaluate(scheduled), "'b1010");
  assert(reversed.events.some(({ event, body }) => event === "stopped" && body.reason === "breakpoint"));
  assert.equal((await request("waveReverseToTime", { timeFs: "3000000" })).body.tick, "3");
  assert.deepEqual(await collect(), original);
  assert.equal((await request("waveRestoreCheckpoint", { checkpoint })).body.tick, "3");
  assert.deepEqual(await collect(), original);
  assert.equal((await request("waveReverseToSource", { path: source, line: 11 })).body.tick, "4");
  assert.equal((await request("stackTrace", { threadId: 1 })).body.stackFrames[0].line, 11);
  assert.equal((await request("stepBack")).body.tick, "2");
  const lines = { source: { path: source }, breakpoints: [
    { line: 11, condition: scheduled + "[0+:4] == 4'ha" },
    { line: 12, condition: "{" + scheduled + "[3:0]} == 4'ha", hitCondition: "1" },
    { line: 11, logMessage: "Stop point #999 tick={$tick} value={" + scheduled + "} missing={unknown_name}" },
  ] };
  const { body: { breakpoints: [rejected, bound, logpoint] } } = await request("setBreakpoints", lines);
  assert.equal(rejected.verified, false);
  assert.match(rejected.message, /Failed to parse expression/);
  assert.equal(bound.verified, true, bound.message);
  assert.equal(logpoint.verified, true, logpoint.message);
  const { body: { checkpoint: beforeOneShot } } = await request("waveCheckpoint", { label: "Before one-shot hit" });
  const hit = await request("continue");
  assert.equal(hit.body.tick, "6");
  assert(hit.events.some(({ event, body }) => event === "output" &&
    body.output === "Stop point #999 tick=4 value='b0000 missing={unknown_name}\n"));
  assert.deepEqual(hit.events.find(({ event }) => event === "stopped").body.hitBreakpointIds, [bound.id]);
  const repeated = await request("setBreakpoints", lines);
  assert.equal(repeated.body.breakpoints[1].id, bound.id);
  assert.equal((await runTo(7)).body.tick, "7");
  const priorHit = await request("reverseContinue");
  assert.equal(priorHit.body.tick, "6");
  assert.deepEqual(priorHit.events.find(({ event }) => event === "stopped").body.hitBreakpointIds, [bound.id]);
  assert.equal((await request("stackTrace", { threadId: 1 })).body.stackFrames[0].line, 12);
  const afterOneShot = await runTo(7);
  assert.equal(afterOneShot.body.tick, "7");
  assert.equal(afterOneShot.events.find(({ event }) => event === "stopped").body.hitBreakpointIds, undefined);
  assert.equal((await request("waveRestoreCheckpoint", { checkpoint: beforeOneShot })).body.tick, "2");
  const replayedHit = await request("continue");
  assert.equal(replayedHit.body.tick, "6");
  assert.deepEqual(replayedHit.events.find(({ event }) => event === "stopped").body.hitBreakpointIds, [bound.id]);
  assert.equal((await runTo(7)).body.tick, "7");
  const moved = await request("waveReverseToTime", { timeFs: "6000000" });
  assert.equal(moved.body.tick, "6");
  assert.equal(moved.events.find(({ event }) => event === "stopped").body.hitBreakpointIds, undefined);
  const replayedFromTime = await request("continue");
  assert.equal(replayedFromTime.body.tick, "6");
  assert.deepEqual(replayedFromTime.events.find(({ event }) => event === "stopped").body.hitBreakpointIds, [bound.id]);
  assert.doesNotMatch((await request("waveCheckpoints")).body.output, /Wave Workbench breakpoint history/);
  assert.deepEqual((await request("setBreakpoints", { ...lines, breakpoints: [] })).body.breakpoints, []);
  await request("terminate");
});

const sameTickDirectory = process.env.WAVE_TEST_VCS_SAME_TICK;
test("VCS archives ordinary editor and project line breakpoints in same-tick order", {
  skip: !sameTickDirectory,
  timeout: 60000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-dap-source-archive-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(20000));
  const source = { path: path.resolve(__dirname, "fixtures/trace/vcs_same_tick_tb.sv") };
  const checkpointPath = path.join(root, "source.wwvcscheckpoint");
  await fs.writeFile(path.join(root, "source.waveproj"), JSON.stringify({
    format: "wave-workbench-project", version: 1, waveform: "archived.vcd",
    view: { chosen: [], simulationBreakpoints: [
      { kind: "source", file: source.path, line: 17, enabled: true },
    ] },
  }));
  const stopped = reply => reply.events.findLast(event => event.event === "stopped")?.body;
  async function open(restore) {
    await request("initialize");
    await request("launch", {
      backend: "vcs-ucli", program: path.resolve(sameTickDirectory, "simv"),
      breakpointProject: "source.waveproj",
      ...(restore ? { checkpointPath } : {}),
    });
    const { body: { breakpoints: [editor] } } = await request("setBreakpoints", {
      source, breakpoints: [{ line: 7 }],
    });
    assert.equal(editor.verified, true, editor.message);
    const configured = await request("configurationDone");
    const position = await request("waveSimulationPosition");
    return { id: editor.id, tick: position.body.tick, entry: stopped(configured) ?? stopped(position) };
  }
  async function hit(command, line, marker) {
    const result = await request(command);
    assert.equal(result.body.tick, "5");
    const stop = stopped(result);
    assert.equal(stop?.reason, "breakpoint");
    assert.equal(stop.hitBreakpointIds?.length, 1);
    assert.equal((await request("stackTrace", { threadId: stop.threadId })).body.stackFrames[0].line, line);
    assert.equal((await request("evaluate", { expression: "same_tick_tb.marker" })).body.result,
      "'b" + marker.toString(2).padStart(32, "0"));
    return stop.hitBreakpointIds[0];
  }
  const original = await open(false);
  assert.equal(await hit("continue", 7, 0), original.id);
  assert.equal(await hit("continue", 7, 1), original.id);
  assert.equal(await hit("continue", 7, 2), original.id);
  const originalProjectId = await hit("continue", 17, 3);
  assert.notEqual(originalProjectId, original.id);
  await request("waveSaveCheckpoint", { path: checkpointPath });
  const manifest = JSON.parse(await fs.readFile(path.join(checkpointPath, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.breakpointHistory.hits.map(([, tick]) => tick), ["5", "5", "5", "5"]);
  await request("terminate");

  const restored = await open(true);
  assert.equal(restored.tick, "5");
  assert.notEqual(restored.id, original.id);
  assert.equal(restored.entry?.hitBreakpointIds?.length, 1);
  assert.notEqual(restored.entry.hitBreakpointIds[0], originalProjectId);
  assert.notEqual(restored.entry.hitBreakpointIds[0], restored.id);
  assert.equal(await hit("reverseContinue", 7, 2), restored.id);
  assert.equal(await hit("reverseContinue", 7, 1), restored.id);
  assert.equal(await hit("reverseContinue", 7, 0), restored.id);
  await request("terminate");
});

test("VCS reverse continue preserves the order of same-line hits within a tick", {
  skip: !sameTickDirectory,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-dap-same-tick-"));
  const debug = new AutomationDebugger({
    root,
    active: () => undefined,
    start: () => { throw Error("Expected a VCS UCLI launch."); },
    stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(8000));
  const source = { path: path.resolve(__dirname, "fixtures/trace/vcs_same_tick_tb.sv") };
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program: path.resolve(sameTickDirectory, "simv") });
  await request("configurationDone");
  const entry = (await request("waveCheckpoint", { label: "Before binding breakpoints" })).body.checkpoint;
  const bound = await request("setBreakpoints", {
    source, breakpoints: [{ line: 7, hitCondition: ">= 1" }],
  });
  const [breakpoint] = bound.body.breakpoints;
  assert.equal(breakpoint.verified, true, breakpoint.message);
  const move = async (command, marker, line, hit, args = {}) => {
    const result = await request(command, args);
    assert.equal(result.body.tick, "5");
    assert.deepEqual(result.events.find(({ event }) => event === "stopped").body.hitBreakpointIds,
      hit ? [breakpoint.id] : undefined);
    assert.equal((await request("stackTrace", { threadId: 1 })).body.stackFrames[0].line, line);
    assert.equal((await request("evaluate", { expression: "same_tick_tb.marker" })).body.result,
      "'b" + marker.toString(2).padStart(32, "0"));
  };
  await move("continue", 0, 7, true);
  await move("continue", 1, 7, true);
  const second = (await request("waveCheckpoint", { label: "Second hit" })).body.checkpoint;
  await move("continue", 2, 7, true);
  await move("next", 2, 15, false);
  const after = (await request("waveCheckpoint", { label: "After third hit" })).body.checkpoint;
  await move("waveRestoreCheckpoint", 2, 15, false, { checkpoint: after });
  await move("reverseContinue", 2, 7, true);
  await move("waveRestoreCheckpoint", 1, 7, false, { checkpoint: second });
  await assert.rejects(request("waveRestoreCheckpoint", { checkpoint: after }), /checkpoint is no longer available/i);
  await move("reverseContinue", 0, 7, true);
  await move("continue", 1, 7, true);
  const edited = await request("setBreakpoints", {
    source, breakpoints: [{ line: 7, hitCondition: "1" }],
  });
  const [oneShot] = edited.body.breakpoints;
  assert.equal(oneShot.verified, true, oneShot.message);
  assert.notEqual(oneShot.id, breakpoint.id);
  const hit = async marker => {
    const stop = await request("continue");
    assert.equal(stop.body.tick, "5");
    assert.deepEqual(stop.events.find(({ event }) => event === "stopped").body.hitBreakpointIds, [oneShot.id]);
    assert.equal((await request("evaluate", { expression: "same_tick_tb.marker" })).body.result,
      "'b" + marker.toString(2).padStart(32, "0"));
  };
  await hit(2);
  assert.equal((await request("waveRestoreCheckpoint", { checkpoint: entry })).body.tick, "0");
  await hit(0);
  const checkpoints = (await request("waveCheckpoints")).body.output;
  const startup = /^\s*(\d+):\s*Time\s*:\s*0\s+ns\s+Descr\s*:\s*automatic time checkpoint\s*$/m.exec(checkpoints);
  assert(startup, checkpoints);
  assert.equal((await request("waveRestoreCheckpoint", { checkpoint: startup[1] })).body.tick, "0");
  await hit(0);
  await request("terminate");
});

test("VCS keepfuture restores counted checkpoints ahead of the current time", {
  skip: !sameTickDirectory,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-dap-keepfuture-"));
  const debug = new AutomationDebugger({
    root,
    active: () => undefined,
    start: () => { throw Error("Expected a VCS UCLI launch."); },
    stop: () => {},
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(8000));
  const runTo = ns => request("waveRunToTime", { timeFs: String(ns * 1000000) });
  const source = { path: path.resolve(__dirname, "fixtures/trace/vcs_same_tick_tb.sv") };
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.resolve(sameTickDirectory, "simv"), vcsKeepFuture: true,
  });
  await request("configurationDone");
  const { body: { breakpoints: [point] } } = await request("setBreakpoints", {
    source, breakpoints: [{ line: 7, hitCondition: ">= 2" }],
  });
  assert.equal(point.verified, true, point.message);
  const assertHit = async marker => {
    const stop = await request("continue");
    assert.equal(stop.body.tick, "5");
    assert.deepEqual(stop.events.find(({ event }) => event === "stopped").body.hitBreakpointIds, [point.id]);
    assert.equal((await request("evaluate", { expression: "same_tick_tb.marker" })).body.result,
      "'b" + marker.toString(2).padStart(32, "0"));
  };
  await assertHit(1);
  const { body: { checkpoint } } = await request("waveCheckpoint", { label: "Second call" });
  await assertHit(2);
  assert.equal((await runTo(7)).body.tick, "7");
  assert.equal((await request("waveReverseToTime", { timeFs: "4000000" })).body.tick, "4");
  assert.equal((await request("waveRestoreCheckpoint", { checkpoint })).body.tick, "5");
  await assertHit(2);
  await request("terminate");
});

test("VCS simulation undo and redo restore distinct same-tick call positions", {
  skip: !sameTickDirectory,
  timeout: 60000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-undo-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request(
      { command, arguments: args },
      AbortSignal.timeout(command === "waveSaveCheckpoint" ? 30000 : 10000),
    );
  const checkpointPath = path.join(root, "history.wwvcscheckpoint");
  let point;
  async function launch(checkpoint) {
    await request("initialize");
    await request("launch", {
      backend: "vcs-ucli", program: path.resolve(sameTickDirectory, "simv"), vcsUndoHistory: true,
      ...(checkpoint ? { checkpointPath } : {}),
    });
    const { body: { breakpoints } } = await request("setBreakpoints", {
      source: { path: path.resolve(__dirname, "fixtures/trace/vcs_same_tick_tb.sv") },
      breakpoints: [{ line: 7, hitCondition: ">= 2" }],
    });
    [point] = breakpoints;
    assert.equal(point.verified, true, point.message);
    await request("configurationDone");
  }
  await launch(false);
  async function at(command, marker) {
    const moved = await request(command);
    assert.equal(moved.body.tick, "5");
    const { body } = await request("evaluate", { expression: "same_tick_tb.marker" });
    assert.deepEqual(moved.events.findLast(event => event.event === "stopped").body.hitBreakpointIds,
      [point.id], JSON.stringify({ command, moved, actual: body.result }));
    assert.equal(body.result, "'b" + marker.toString(2).padStart(32, "0"));
  }
  await assert.rejects(request("waveUndoSimulation"), /No simulation command to undo/);
  await at("continue", 1);
  await at("continue", 2);
  await at("waveUndoSimulation", 1);
  await request("waveSaveCheckpoint", { path: checkpointPath });
  const manifest = JSON.parse(await fs.readFile(path.join(checkpointPath, "manifest.json"), "utf8"));
  assert.equal(manifest.motionHistory.index, 1);
  assert.equal(manifest.motionHistory.checkpoints.length, 3);
  await request("terminate");
  await launch(true);
  assert.equal((await request("waveSimulationPosition")).body.tick, "5");
  assert.equal((await request("waveUndoSimulation")).body.tick, "0");
  await at("waveRedoSimulation", 1);
  await at("waveRedoSimulation", 2);
  await at("waveUndoSimulation", 1);
  assert.equal((await request("stepIn")).body.tick, "5");
  await assert.rejects(request("waveRedoSimulation"), /No simulation command to redo/);
  await at("waveUndoSimulation", 1);
  assert.equal((await request("waveUndoSimulation")).body.tick, "0");
  await at("waveRedoSimulation", 1);
  assert.doesNotMatch((await request("waveCheckpoints")).body.output, /Wave Workbench simulation history/);
  await request("terminate");
});

test("VCS assertion failures at the same tick keep their recorded report through undo and restore", {
  skip: !process.env.WAVE_TEST_VCS_ASSERTION_UNDO,
  timeout: 60000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-assertion-undo-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const program = path.resolve(process.env.WAVE_TEST_VCS_ASSERTION_UNDO);
  const checkpointPath = path.join(root, "assertions.wwvcscheckpoint");
  const short = "verification_timeline_tb.short_check";
  const long = "verification_timeline_tb.long_check";
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(15000));
  async function launch(restore, paths = restore ? [long, short] : [short, long]) {
    await request("initialize");
    await request("launch", {
      backend: "vcs-ucli", program, vcsUndoHistory: true,
      ...(paths && { vcsAssertionBreakpoints: paths }),
      ...(restore ? { checkpointPath } : {}),
    });
    return request("configurationDone");
  }
  async function assertStop(reply, assertion, restored) {
    const body = reply.events.findLast(event => event.event === "stopped")?.body;
    assert.equal(body?.text, assertion);
    assert.match(body.description, /5 × 1ns/);
    const report = reply.events.find(event => event.event === "output" &&
      event.body.output.startsWith((restored ? "Recorded assertion failure" : "Assertion failure") +
        " · " + assertion + "\n"));
    assert.ok(report);
    assert.ok(report.body.output.includes('"' + assertion + '", 3 attempts, 0 successes, 1 failures'));
    const { body: { stackFrames } } = await request("stackTrace", { threadId: body.threadId });
    const [frame] = stackFrames;
    assert.equal(frame.name, assertion);
    assert.equal(frame.line, assertion === short ? 26 : 22);
    assert.equal(path.basename(frame.source.path), "vcs_verification_timeline_tb.sv");
    const { body: { scopes } } = await request("scopes", { frameId: frame.id });
    assert.ok(!scopes.some(scope => scope.name === "Locals"));
    const { body: watch } = await request("evaluate", { frameId: frame.id, expression: "response", context: "watch" });
    assert.equal(watch.result, "'b0");
    return body.hitBreakpointIds[0];
  }
  await launch(false);
  await request("waveRunToTime", { timeFs: "4000000" });
  const first = await assertStop(await request("continue"), short, false);
  const second = await assertStop(await request("continue"), long, false);
  assert.notEqual(first, second);
  assert.equal(await assertStop(await request("waveUndoSimulation"), short, true), first);
  await request("waveSaveCheckpoint", { path: checkpointPath });
  await request("terminate");
  await launch(true);
  const restoredLong = await assertStop(await request("waveRedoSimulation"), long, true);
  const restoredShort = await assertStop(await request("waveUndoSimulation"), short, true);
  assert.ok(restoredLong < restoredShort, "reordered paths must be associated with the new breakpoint IDs");
  assert.equal((await request("waveUndoSimulation")).body.tick, "4");
  await request("terminate");
  await launch(true, null);
  assert.ok(await assertStop(await request("waveRedoSimulation"), long, true) >
    await assertStop(await request("waveUndoSimulation"), short, true));
  await request("terminate");
});

test("VCS reads selected SVTB frames while keeping the original randomize call in the solver", {
  skip: !process.env.WAVE_TEST_VCS_SOLVER_FRAMES,
  timeout: 50000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-solver-frames-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(15000));
  const body = async (command, args) => (await request(command, args)).body;
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.resolve(process.env.WAVE_TEST_VCS_SOLVER_FRAMES), vcsSolverBreakpoints: [1],
  });
  await request("configurationDone");
  const pause = (await request("continue")).events.findLast(event => event.event === "stopped").body;
  assert.equal(pause.text, "Constraint solver · randomize #1");
  const activeThread = pause.threadId;
  const { threads } = await body("threads");
  const scalar = value => "'b" + value.toString(2).padStart(32, "0");
  const stack = async threadId => (await body("stackTrace", { threadId })).stackFrames;
  const candidates = await Promise.all(threads.filter(thread => thread.id !== activeThread).map(thread => stack(thread.id)));
  const [inactive] = candidates.find(frames => frames[0]?.name.endsWith(".inner"));
  const [active, activeParent] = await stack(activeThread);
  const watch = (frame, expression) => body("evaluate", { frameId: frame.id, expression, context: "watch" });
  assert.equal((await watch(inactive, "local_value")).result, scalar(8));
  assert.equal((await watch(inactive, "obj.origin")).result, scalar(4));
  assert.equal((await watch(activeParent, "seed")).result, scalar(9));
  assert.equal((await watch(active, "local_value")).result, scalar(18));
  assert.equal((await body("evaluate", { expression: "obj.origin" })).result, scalar(9));
  const { distribution } = await body("waveSolverRerandomize", { samples: "3" });
  assert.match(distribution, /data/);
  assert.equal((await body("waveSimulationPosition")).tick, "1");

  await request("terminate");
  await request("initialize");
  const program = path.resolve(process.env.WAVE_TEST_VCS_SOLVER_FRAMES);
  await request("launch", { backend: "vcs-ucli", program, vcsUndoHistory: true });
  await request("configurationDone");
  const file = path.resolve(__dirname, "fixtures/trace/vcs_solver_frames_tb.sv");
  const { breakpoints: [point] } = await body("setBreakpoints", {
    source: { path: file }, breakpoints: [{ line: 15 }],
  });
  assert.equal(point.verified, true);
  await request("continue");
  await request("continue");
  const fallback = (await request("waveVcsStepIntoSolver")).events.findLast(event => event.event === "stopped").body;
  assert.equal(fallback.reason, "step");
  assert.equal(fallback.text, undefined);
  assert.equal((await stack(fallback.threadId))[0].line, 16);
  const entered = await request("waveVcsStepIntoSolver");
  const manual = entered.events.findLast(event => event.event === "stopped").body;
  assert.equal(manual.reason, "step");
  assert.equal(manual.threadId, fallback.threadId);
  assert.equal(manual.text, "Constraint solver · randomize #1");
  assert.equal(manual.hitBreakpointIds, undefined);
  assert.ok(entered.events.some(event => event.event === "output" && /Constraint solver stop .*randomize #1/.test(event.body.output)));
  const manualSample = await body("waveSolverRerandomize", { samples: "3" });
  assert.match(manualSample.distribution, /data/);
  const stop = reply => reply.events.findLast(event => event.event === "stopped").body;
  const recordedReport = reply => reply.events.find(event => event.event === "output" &&
    event.body.output.startsWith("Recorded constraint solver stop · randomize #1\n"))?.body.output;
  const liveReport = entered.events.find(event => event.event === "output" &&
    event.body.output.startsWith("Constraint solver stop · randomize #1\n")).body.output;
  const expected = "Recorded " + liveReport[0].toLowerCase() + liveReport.slice(1);
  const before = await request("waveUndoSimulation");
  assert.equal(before.body.tick, "1");
  assert.equal(stop(before).text, undefined);
  assert.equal(recordedReport(before), undefined);
  const redo = await request("waveRedoSimulation");
  assert.equal(stop(redo).text, manual.text);
  assert.equal(stop(redo).hitBreakpointIds, undefined);
  assert.equal(recordedReport(redo), expected);
  await assert.rejects(request("waveSolverRerandomize", { samples: "3" }), /live VCS constraint solver/);
  const checkpointPath = path.join(root, "manual-solver.wwvcscheckpoint");
  await body("waveSaveCheckpoint", { path: checkpointPath });
  await request("terminate");
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", program, checkpointPath, vcsUndoHistory: true });
  const configured = await request("configurationDone");
  const restoredPosition = await request("waveSimulationPosition");
  const restored = { events: [...configured.events, ...restoredPosition.events] };
  assert.equal(stop(restored).reason, "entry");
  assert.equal(stop(restored).text, manual.text);
  assert.equal(recordedReport(restored), expected);
});

test("VCS solver stops preserve captured diagnostics after undo and archive restore", {
  skip: !process.env.WAVE_TEST_VCS_SOLVER_UNDO,
  timeout: 45000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-solver-undo-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const program = path.resolve(process.env.WAVE_TEST_VCS_SOLVER_UNDO);
  const checkpointPath = path.join(root, "solver.wwvcscheckpoint");
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(15000));
  async function launch(archive) {
    await request("initialize");
    await request("launch", { backend: "vcs-ucli", program, vcsUndoHistory: true,
      ...(archive ? { checkpointPath } : { vcsSolverBreakpoints: [1] }) });
    await request("configurationDone");
  }
  function solverReport(reply, restored) {
    assert.equal(reply.body.tick, "10");
    const stop = reply.events.findLast(event => event.event === "stopped");
    assert.equal(stop?.body.text, "Constraint solver · randomize #1");
    assert.equal(stop.body.hitBreakpointIds.length, 1);
    const header = (restored ? "Recorded constraint solver stop" : "Constraint solver stop") + " · randomize #1\n";
    const report = reply.events.find(event => event.event === "output" && event.body.output.startsWith(header));
    assert.ok(report);
    return report.body.output.slice(header.length);
  }
  await launch(false);
  await request("waveRunToTime", { timeFs: "9000000" });
  const report = solverReport(await request("continue"), false);
  assert.match(report, /serial:1/);
  assert.match(report, /lower_limit/);
  assert.match(report, /upper_limit/);
  assert.match(report, /value/);
  const constraint = { object: "vcs_solver_undo_tb.item", block: "upper_limit", id: "1" };
  const sample = async () => (await request("waveSolverRerandomize", { samples: "8" })).body.distribution;
  const once = () => request("waveSolverRerandomizeOnce", { object: constraint.object });
  const failed = await once();
  assert.deepEqual(failed.body, { object: constraint.object, failed: true, revision: 1,
    fields: [{ name: "value", before: "0" }] });
  assert.ok(failed.events.some(event => event.event === "output" && /CNST-CIF/.test(event.body.output)));
  assert.equal(await sample(), "");
  await request("waveSolverConstraint", { ...constraint, mode: "disable" });
  const [name, type, ...values] = (await sample()).split(/,\s*/).filter(Boolean);
  assert.equal(name, "value");
  assert.equal(type, "bit[31:0]");
  assert.equal(values.length, 8);
  assert.ok(values.every(value => /^\d+$/.test(value) && BigInt(value) > 10n));
  const expression = "value inside {[11:11]}";
  const { body: added } = await request("waveSolverAddConstraint", { object: constraint.object, expression });
  assert.deepEqual((await request("waveSolverTemporaryConstraints")).body.constraints, [added]);
  const solved = await once();
  assert.equal(solved.body.failed, false);
  assert.equal(solved.body.fields[0].after, "11");
  assert.deepEqual((await once()).body.fields, [{ name: "value", before: "11", after: "11" }]);
  const forced = (await sample()).split(/,\s*/).filter(Boolean).slice(2);
  assert.deepEqual(forced, Array(8).fill("11"));
  await request("waveSolverRemoveConstraint", { block: added.block });
  assert.deepEqual((await request("waveSolverTemporaryConstraints")).body.constraints, []);
  assert.equal((await sample()).split(/,\s*/).filter(Boolean).slice(2).some(value => value !== "11"), true);
  await assert.rejects(request("waveSolverRemoveConstraint", { block: "lower_limit" }), /temporary constraint is unavailable/i);
  assert.equal((await request("waveSimulationPosition")).body.tick, "10");
  await request("waveSolverConstraint", { ...constraint, mode: "enable" });
  assert.equal(await sample(), "");
  assert.equal((await request("waveUndoSimulation")).body.tick, "9");
  assert.equal(solverReport(await request("waveRedoSimulation"), true), report);
  await assert.rejects(request("waveSolverRerandomize", { samples: "8" }), /live VCS constraint solver/);
  assert.equal((await request("waveUndoSimulation")).body.tick, "9");
  await request("waveSaveCheckpoint", { path: checkpointPath });
  await request("terminate");
  await launch(true);
  assert.equal(solverReport(await request("waveRedoSimulation"), true), report);
  await request("terminate");
});

test("VCS preserves solver undo and redo across a save with all native checkpoint slots in use", {
  skip: !process.env.WAVE_TEST_VCS_SOLVER_UNDO,
  timeout: 45000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-solver-full-checkpoints-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(15000));
  const program = path.resolve(process.env.WAVE_TEST_VCS_SOLVER_UNDO);
  const checkpointPath = path.join(root, "full.wwvcscheckpoint");
  async function launch(archive = false) {
    await request("initialize");
    await request("launch", { backend: "vcs-ucli", program, vcsUndoHistory: true, vcsSolverBreakpoints: [1],
      ...(archive ? { checkpointPath } : {}) });
    await request("configurationDone");
  }
  await launch();
  await request("waveRunToTime", { timeFs: "9000000" });
  const { body: { checkpoint: target } } = await request("waveCheckpoint", { label: "Before solver" });
  assert.equal((await request("continue")).body.tick, "10");
  for (let index = 0; index < 6; index++) {
    await request("waveCheckpoint", { label: index === 0 ? "after constraints" : "Manual " + index });
  }
  const checkpoints = async () => (await request("waveCheckpoints")).body.output;
  const before = await checkpoints();
  assert.match(before, /Descr : after constraints/);
  assert.equal((await request("waveSaveCheckpoint", { path: checkpointPath })).body.tick, "10");
  assert.equal(await checkpoints(), before);
  assert.equal((await request("waveUndoSimulation")).body.tick, "9");
  const after = await checkpoints();
  assert.match(after, /Descr : active point/);
  assert.equal(after.split("\n").filter(row => !row.endsWith("Descr : active point")).join("\n"), before);
  const redo = await request("waveRedoSimulation");
  assert.equal(redo.body.tick, "10");
  assert.ok(redo.events.some(event => event.event === "output" &&
    /Recorded constraint solver stop · randomize #1/.test(event.body.output)));
  assert.equal((await request("waveRestoreCheckpoint", { checkpoint: target })).body.tick, "9");
  await request("terminate");
  await launch(true);
  assert.equal((await request("waveUndoSimulation")).body.tick, "9");
  assert.equal((await request("waveRedoSimulation")).body.tick, "10");
  assert.equal((await request("waveRestoreCheckpoint", { checkpoint: target })).body.tick, "9");
  await request("terminate");
});

test("VCS applies the configured checkpoint capacity and restores it independently of the native save slot", {
  skip: !process.env.WAVE_TEST_VCS_SOLVER_UNDO,
  timeout: 45000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-checkpoint-depth-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(15000));
  const program = path.resolve(process.env.WAVE_TEST_VCS_SOLVER_UNDO);
  const checkpointPath = path.join(root, "capacity.wwvcscheckpoint");
  async function launch(settings) {
    await request("initialize");
    await request("launch", { backend: "vcs-ucli", program, vcsKeepFuture: true, ...settings });
    await request("configurationDone");
  }
  async function checkpointLabels(prefix) {
    for (let index = 1; index <= 5; index++) await request("waveCheckpoint", { label: prefix + index });
    const { output } = (await request("waveCheckpoints")).body;
    return [...output.matchAll(/Descr : (\w+\d+)$/gm)].map(match => match[1]).filter(label => label.startsWith(prefix));
  }
  await launch({ vcsCheckpointDepth: 3 });
  await request("waveRunToTime", { timeFs: "9000000" });
  assert.deepEqual(await checkpointLabels("original"), ["original3", "original4", "original5"]);
  await request("waveSaveCheckpoint", { path: checkpointPath });
  const manifest = JSON.parse(await fs.readFile(path.join(checkpointPath, "manifest.json"), "utf8"));
  assert.equal(manifest.checkpointDepth, 3);
  await request("terminate");
  await launch({ checkpointPath });
  assert.deepEqual(await checkpointLabels("inherited"), ["inherited3", "inherited4", "inherited5"]);
  await request("terminate");
  await launch({ checkpointPath, vcsCheckpointDepth: 2 });
  assert.deepEqual(await checkpointLabels("override"), ["override4", "override5"]);
  await request("terminate");
});

test("VCS single re-randomization compares array shape and packed struct members", {
  skip: !process.env.WAVE_TEST_VCS_SOLVER_COMPOUND,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-solver-compound-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(15000));
  await request("initialize");
  await request("launch", { backend: "vcs-ucli", vcsSolverBreakpoints: [1],
    program: path.resolve(process.env.WAVE_TEST_VCS_SOLVER_COMPOUND) });
  await request("configurationDone");
  assert.equal((await request("continue")).body.tick, "2");
  const object = "compound_tb.item";
  const { body: added } = await request("waveSolverAddConstraint", {
    object, expression: "switch_shape == 1; packet.payload inside {[12'habc:12'habf]}",
  });
  const compare = () => request("waveSolverRerandomizeOnce", { object });
  const result = (await compare()).body;
  assert.equal(result.failed, false);
  const values = Object.fromEntries(result.fields.map(({ name, before, after }) => [name, [before, after]]));
  assert.deepEqual(values["dyn_values.size()"], ["2", "0"]);
  assert.deepEqual(values["dyn_values[0]"], ["'b00010010", null]);
  assert.deepEqual(values["dyn_values[1]"], ["'b00110100", null]);
  assert.deepEqual(values["queued_values.size()"], ["1", "3"]);
  assert.deepEqual(values["queued_values[0]"], ["'b01010110", "'b01010110"]);
  assert.deepEqual(values["queued_values[2]"], [null, "'b10011010"]);
  const originalFields = new Map(result.fields.map(field => [field.name, field.original]));
  assert.equal(originalFields.get("queued_values.size()"), "31'h1");
  assert.equal(originalFields.get("queued_values[0]"), "8'h56");
  assert.equal(originalFields.get("queued_values[2]"), null);
  assert.equal(originalFields.get("packet"), "20'h12abc");
  const tag = result.fields.find(field => field.name === "packet.tag");
  const payload = result.fields.find(field => field.name === "packet.payload");
  assert.equal(tag.original, "8'b00010010");
  assert.equal(tag.originalEqual, true);
  assert.equal(payload.original, "12'b101010111100");
  assert.equal(payload.originalEqual, false);
  assert.deepEqual(values["fixed_values[1]"], ["'b00110100", "'b00110101"]);
  assert.deepEqual(values["packet.tag"], ["'b00010010", "'b00010010"]);
  assert.deepEqual(values["packet.payload"], ["'b101010111100", "'b101010111111"]);
  const related = async variable => (await request("waveSolverRelations", { variable, revision: result.revision })).body;
  const packet = await related("packet.payload");
  assert.equal(packet.queryVariable, "packet");
  const packetDeclaration = (await related("packet")).declaration;
  assert.ok(packet.declaration && packetDeclaration);
  assert.equal(packet.declaration.file, packetDeclaration.file);
  assert.ok(packet.declaration.line < packetDeclaration.line);
  const payloadExpression = "(packet.payload inside {[12'hABC:12'hABF]})";
  assert.deepEqual(packet.temporaryConstraints, [{
    name: added.block, expressions: [{ text: payloadExpression, enabled: true }],
  }]);
  assert.deepEqual((await related("packet.tag")).temporaryConstraints, []);
  assert.ok(packet.variables.some(variable => variable.name === "switch_shape" && variable.solvedTogether));
  assert.ok(packet.blocks.some(block => block.line > 0 &&
    block.expressions.some(expression => expression.includes("switch_shape"))));
  const shape = await related("switch_shape");
  assert.deepEqual(shape.temporaryConstraints, [{
    name: added.block, expressions: [{ text: "(switch_shape == 1)", enabled: true }],
  }]);
  assert.ok(shape.variables.some(variable => variable.name === "queued_values.size()"));
  const length = await related("queued_values.size()");
  assert.ok(length.variables.some(variable => variable.name === "queued_values[2]"));
  const item = await related("queued_values[2]");
  assert.ok(item.variables.some(variable => variable.name === "queued_values.size()"));
  assert.ok(item.declaration);
  assert.deepEqual(item.declaration, length.declaration);
  await request("waveSolverConstraint", { object, block: added.block, id: "1", mode: "disable" });
  await assert.rejects(related("packet.payload"), /earlier solver state/);
  const disabled = (await compare()).body;
  const repeatedLength = disabled.fields.find(field => field.name === "queued_values.size()");
  assert.deepEqual(repeatedLength, { name: "queued_values.size()", before: "3", original: "31'h1", after: "3" });
  const disabledRelation = (await request("waveSolverRelations", { variable: "packet.payload", revision: disabled.revision })).body;
  assert.deepEqual(disabledRelation.temporaryConstraints, [{
    name: added.block, expressions: [{ text: payloadExpression, enabled: false }],
  }]);
  await request("waveSolverRemoveConstraint", { block: added.block });
  await assert.rejects(related("packet.payload"), /earlier solver state/);
  const returned = (await compare()).body;
  const clean = (await request("waveSolverRelations", { variable: "packet.payload", revision: returned.revision })).body;
  assert.deepEqual(clean.temporaryConstraints, []);
  const restored = Object.fromEntries(returned.fields.map(({ name, before, after }) => [name, [before, after]]));
  assert.deepEqual(restored["dyn_values[1]"], [null, "'b00110100"]);
  assert.deepEqual(restored["queued_values[2]"], ["'b10011010", null]);
  const { revision } = (await request("waveSolverRerandomize", { samples: "2" })).body;
  const sampled = (await request("waveSolverRelations", { variable: "queued_values[2]", revision })).body;
  assert.deepEqual(sampled.declaration, item.declaration);
  await request("terminate");
});

test("VCS checkpoint archives retain active temporary solver constraints", {
  skip: !process.env.WAVE_TEST_VCS_SOLVER_UNDO,
  timeout: 45000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-runtime-constraint-"));
  const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const program = path.resolve(process.env.WAVE_TEST_VCS_SOLVER_UNDO);
  const checkpointPath = path.join(root, "edited.wwvcscheckpoint");
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(15000));
  async function launch(settings) {
    await request("initialize");
    await request("launch", { backend: "vcs-ucli", program, vcsSolverBreakpoints: [1], ...settings });
    await request("configurationDone");
  }
  const list = async () => (await request("waveSolverTemporaryConstraints")).body.constraints;
  const sample = async () => (await request("waveSolverRerandomize", { samples: "2" })).body.distribution;
  await launch({ vcsKeepFuture: true });
  await request("continue");
  await request("waveSolverConstraint", { object: "vcs_solver_undo_tb.item", block: "upper_limit", id: "1", mode: "disable" });
  const baseline = await sample();
  const { body: added } = await request("waveSolverAddConstraint", {
    object: "vcs_solver_undo_tb.item", expression: "value inside {[11:11]}",
  });
  const constrained = await sample();
  assert.match(constrained, /\n11,\n11,$/);
  assert.notEqual(constrained, baseline);
  await request("waveSaveCheckpoint", { path: checkpointPath });
  await request("terminate");
  await launch({ checkpointPath, vcsKeepFuture: true });
  assert.deepEqual(await list(), [added]);
  await assert.rejects(sample(), /live VCS constraint solver/);
  await request("terminate");
  await launch({ checkpointPath });
  assert.deepEqual(await list(), [added]);
  assert.equal(await sample(), constrained);
  await request("waveSolverRemoveConstraint", { block: added.block });
  assert.deepEqual(await list(), []);
  assert.equal(await sample(), baseline);
  await request("terminate");
});

test("VCS checkpoint archives resume a counted breakpoint in a new process", {
  skip: !sameTickDirectory,
  timeout: 60000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-dap-vcs-archive-"));
  const sessions = [];
  t.after(async () => {
    for (const session of sessions) session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const program = path.resolve(sameTickDirectory, "simv");
  const source = { path: path.resolve(__dirname, "fixtures/trace/vcs_same_tick_tb.sv") };
  const dependency = path.join(root, "stimulus.txt");
  await fs.writeFile(dependency, "reference");
  async function open(launch = {}, breakpointSource = source) {
    const debug = new AutomationDebugger({ root, active: () => undefined, stop: () => {} });
    sessions.push(debug);
    const request = (command, args = {}) =>
      debug.request({ command, arguments: args }, AbortSignal.timeout(10000));
    await request("initialize");
    const reply = await request("launch", {
      backend: "vcs-ucli", program, sourceDirectory: path.dirname(source.path),
      stimulusFiles: ["stimulus.txt"], plusargs: ["+reference"], ...launch,
    });
    assert.equal(reply.events.find(({ event }) => event === "capabilities").body.capabilities.supportsStepBack, true);
    const { body: { breakpoints: [point] } } = await request("setBreakpoints", {
      source: breakpointSource, breakpoints: [{ line: 7, hitCondition: ">= 2" }],
    });
    assert.equal(point.verified, true, point.message);
    await request("configurationDone");
    return { request, point };
  }
  async function hit({ request, point }, marker, command = "continue") {
    const stopped = await request(command);
    assert.equal(stopped.body.tick, "5");
    assert.deepEqual(stopped.events.findLast(({ event }) => event === "stopped").body.hitBreakpointIds, [point.id]);
    assert.equal((await request("evaluate", { expression: "same_tick_tb.marker" })).body.result,
      "'b" + marker.toString(2).padStart(32, "0"));
  }
  const first = await open();
  assert.equal((await first.request("waveRunToTime", { timeFs: "4000000" })).body.tick, "4");
  const earlier = (await first.request("waveCheckpoint", { label: "Before calls" })).body.checkpoint;
  await hit(first, 1);
  await hit(first, 2);
  const checkpointPath = path.join(root, "paused.wwvcscheckpoint");
  assert.equal((await first.request("waveSaveCheckpoint", { path: checkpointPath })).body.tick, "5");
  const manifestPath = path.join(checkpointPath, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  assert.deepEqual(manifest.hitTicks, [[manifest.counts[0][0], ["5", "5", "5"]]]);
  assert.equal(manifest.breakpointHistory.hits.length, 2);
  await first.request("terminate");
  const resumed = await open({ checkpointPath });
  assert.equal((await resumed.request("waveSimulationPosition")).body.tick, "5");
  await hit(resumed, 1, "reverseContinue");
  await hit(resumed, 2);
  assert.equal((await resumed.request("waveRunToTime", { timeFs: "7000000" })).body.tick, "7");
  const reversed = await resumed.request("waveReverseToTime", { timeFs: "6000000" });
  assert.equal(reversed.body.tick, "6");
  assert.ok(!reversed.events.some(({ event, body }) =>
    event === "output" && /counts could not be restored/.test(body.output)));
  assert.match((await resumed.request("waveCheckpoints")).body.output, /Before calls/);
  assert.equal((await resumed.request("waveRestoreCheckpoint", { checkpoint: earlier })).body.tick, "4");
  await hit(resumed, 1);
  const nextPath = path.join(root, "next.wwvcscheckpoint");
  assert.equal((await resumed.request("waveSaveCheckpoint", { path: nextPath })).body.tick, "5");
  await resumed.request("terminate");

  const relocatedDirectory = path.join(root, "review");
  await fs.mkdir(relocatedDirectory);
  const relocatedSource = { path: path.join(relocatedDirectory, path.basename(source.path)) };
  await fs.copyFile(source.path, relocatedSource.path);
  const compiledDirectory = path.dirname(source.path);
  const mappings = {
    [path.dirname(compiledDirectory)]: path.join(root, "parent"),
    [compiledDirectory]: relocatedDirectory,
  };
  await assert.rejects(open({
    checkpointPath,
    sourcePathMappings: { ...mappings, [path.join(root, "other")]: relocatedDirectory },
  }), /More than one compiled directory maps/);
  const moved = await open({ checkpointPath, sourcePathMappings: mappings }, relocatedSource);
  await hit(moved, 1, "reverseContinue");
  const threads = (await moved.request("threads")).body.threads;
  const frames = (await moved.request("stackTrace", { threadId: threads[0].id })).body.stackFrames;
  assert.equal(frames[0].source.path, relocatedSource.path);
  await hit(moved, 2);
  await moved.request("terminate");

  if (process.platform === "linux") {
    assert.ok(manifest.startupLibraries.length);
    const next = JSON.parse(await fs.readFile(path.join(nextPath, "manifest.json"), "utf8"));
    assert.deepEqual(next.startupLibraries, manifest.startupLibraries);
    const nextLibraries = new Map(next.mappedLibraries);
    for (const [file, digest] of manifest.mappedLibraries)
      assert.equal(nextLibraries.get(file), digest);
    await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, startupLibraries: manifest.startupLibraries.slice(1) }));
    await assert.rejects(open({ checkpointPath }), /different startup libraries/i);

    const [library, digest] = manifest.mappedLibraries[0];
    const changedDigest = digest.replace(/^./, first => first === "0" ? "1" : "0");
    manifest.mappedLibraries[0][1] = changedDigest;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await assert.rejects(open({ checkpointPath }), /mapped by the saved VCS simulation changed or is missing/i);
    manifest.mappedLibraries[0] = [library, digest];
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
  }

  const modified = path.join(root, "simv");
  await fs.copyFile(program, modified);
  await fs.cp(program + ".daidir", modified + ".daidir", { recursive: true });
  assert.ok(manifest.buildLibraries.length);
  await fs.appendFile(path.join(modified + ".daidir", manifest.buildLibraries[0][0]), "changed");
  await assert.rejects(open({ checkpointPath, program: modified }),
    /different simulation libraries in the \.daidir directory/i);
  await assert.rejects(open({ checkpointPath, plusargs: ["+alternate"] }), /different simulation plusargs/i);
  await fs.writeFile(dependency, "alternate");
  await assert.rejects(open({ checkpointPath }), /different stimulusFiles dependencies/i);
});

test("VCS DAP finalizes and restores two FSDB files in a different working directory", {
  skip: !process.env.WAVE_TEST_VCS_FSDB_STOP || !process.env.VERDI_HOME,
  timeout: 30000,
}, async t => {
  const { execFileSync } = require("node:child_process");
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-fsdb-stop-"));
  const captures = [];
  const debug = new AutomationDebugger({
    root, active: () => undefined, stop: () => {},
    vcsWaveCaptureChanged: (wave, reveal) => captures.push({ wave, reveal }),
  });
  t.after(async () => {
    debug.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const compiled = path.resolve(process.env.WAVE_TEST_VCS_FSDB_STOP);
  const convert = path.join(process.env.VERDI_HOME, "bin", "fsdb2vcd");
  const checkpointPath = path.join(root, "saved.wwvcscheckpoint");
  const original = path.join(root, "original");
  const restored = path.join(root, "restored");
  const previousBuild = path.join(root, "build-before");
  const currentBuild = path.join(root, "build-after");
  const count = "vcs_fsdb_stop_tb.count";
  await fs.mkdir(original);
  await fs.mkdir(restored);
  await fs.mkdir(previousBuild);
  await fs.copyFile(compiled, path.join(previousBuild, "simv"));
  await fs.cp(compiled + ".daidir", path.join(previousBuild, "simv.daidir"), { recursive: true });
  await fs.writeFile(path.join(original, "stimulus.txt"), "reference");
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(15000));
  const launch = async (checkpoint, relocateCheckpoint = false) => {
    await request("initialize");
    const cwd = checkpoint ? restored : original;
    const program = path.join(checkpoint ? currentBuild : previousBuild, "simv");
    await request("launch", {
      backend: "vcs-ucli", program, cwd, signals: [count, "vcs_fsdb_stop_tb.missing"],
      waveformView: "editor", stimulusFiles: ["stimulus.txt"],
      ...(checkpoint ? { checkpointPath, relocateCheckpoint } : {}),
    });
    await request("configurationDone");
  };
  async function samples(cwd, name) {
    const snapshot = path.basename(cwd) + "-" + name + ".fsdb";
    const vcd = snapshot + ".vcd";
    await fs.copyFile(path.join(cwd, name + ".fsdb"), path.join(root, snapshot));
    execFileSync(convert, [snapshot, "-o", vcd], { cwd: root, timeout: 10000 });
    const wave = await fs.readFile(path.join(root, vcd), "utf8");
    return [...wave.matchAll(/^b([01]+) /gm)].map(([, bits]) => parseInt(bits, 2));
  }
  await launch(false);
  await request("waveRunToTime", { timeFs: "4000000" });
  assert.equal(captures.length, 1);
  assert.equal(captures[0].reveal, true);
  assert.deepEqual(Object.keys(captures[0].wave.status().snapshot.values), [count]);
  assert.deepEqual(captures[0].wave.readAfter(0, 100).flatMap(({ values }) =>
    values[count] === undefined ? [] : [parseInt(values[count], 2)]), [0, 1, 2, 3]);
  assert.equal((await request("waveSaveCheckpoint", { path: checkpointPath })).body.tick, "4");
  await request("terminate");
  assert.deepEqual(await samples(original, "state"), [0, 1, 2, 3]);
  assert.deepEqual(await samples(original, "tagged"), [100, 102, 104, 106]);
  await fs.rename(path.join(original, "state.fsdb"), path.join(root, "moved.fsdb"));
  await fs.rename(previousBuild, currentBuild);
  const input = path.join(restored, "stimulus.txt");
  await fs.writeFile(input, "different");
  await assert.rejects(launch(true, true), /different stimulusFiles dependencies/);
  await fs.writeFile(input, "reference");
  await assert.rejects(launch(true), /different stimulusFiles dependencies/);
  await launch(true, true);
  assert.equal((await request("waveSimulationPosition")).body.tick, "4");
  await request("waveRunToTime", { timeFs: "8000000" });
  assert.equal(captures.length, 2);
  assert.equal(captures[1].reveal, true);
  assert.equal(captures[1].wave.readAfter(0, 1)[0].tick, "4");
  assert.equal(captures[1].wave.status().snapshot.tick, "8");
  await request("disconnect");
  assert.deepEqual(await samples(restored, "state"), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(await samples(restored, "tagged"), [100, 102, 104, 106, 108, 110, 112, 114]);
  await assert.rejects(fs.stat(path.join(original, "state.fsdb")), { code: "ENOENT" });
  assert.deepEqual(await fs.readFile(path.join(original, "tagged.fsdb")),
    await fs.readFile(path.join(root, "original-tagged.fsdb")));
});

test("VCS starts empty and captures newly selected waveform signals from the current pause", {
  skip: !process.env.WAVE_TEST_VCS_FSDB_STOP,
  timeout: 30000,
}, async t => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-add-samples-"));
  const captures = [];
  const debug = new AutomationDebugger({
    root, active: () => undefined, stop: () => {},
    vcsWaveCaptureChanged: (wave) => captures.push(wave),
  });
  t.after(async () => {
    debug.dispose();
    for (const wave of captures) wave.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(15000));
  const top = "vcs_fsdb_stop_tb";
  const count = top + ".count", aux = top + ".aux_count";
  await request("initialize");
  await request("launch", {
    backend: "vcs-ucli", program: path.resolve(process.env.WAVE_TEST_VCS_FSDB_STOP),
    cwd: root, waveformView: "panel",
  });
  await request("configurationDone");
  await request("waveSimulationPosition");
  assert.equal(captures.length, 1);
  const [first] = captures;
  assert.equal(first.waveUpdate().firstTick, undefined);
  await request("waveRunToTime", { timeFs: "3000000" });
  await request("waveVcsCaptureWaveSignals", { signals: [count] });
  await request("waveRunToTime", { timeFs: "5000000" });
  const added = await request("waveVcsCaptureWaveSignals", { signals: [aux] });
  assert.equal(added.body.tick, "5");
  assert.equal(first.waveUpdate().firstTick, "3");
  assert.equal((await first.readWaveWindow(3n, 5n, 4n)).cursor.values[aux], undefined);
  assert.equal(parseInt((await first.readWaveWindow(3n, 5n, 5n)).cursor.values[aux], 2), 108);
  await request("waveRunToTime", { timeFs: "7000000" });
  assert.equal(parseInt(first.status().snapshot.values[aux], 2), 112);
  await request("waveReverseToTime", { timeFs: "4000000" });
  assert.equal(captures.length, 2);
  const second = captures[1];
  assert.equal(second.waveUpdate().firstTick, "4");
  assert.equal(parseInt(second.status().snapshot.values[aux], 2), 106);
  assert.equal(first.status().snapshot.tick, "7");
  await request("disconnect");
});

test("VCS DAP conditions use sampled X, hit counts, instance filters and continuing logpoints", {
  skip: !conditionsDirectory,
  timeout: 15000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-conditions-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let session;
  const debug = new AutomationDebugger({
    root, active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    stop: (current) => current.dispose(),
  });
  t.after(() => { debug.dispose(); session?.dispose(); session?.disposeWaveHistory(); });
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(10000));
  const source = { path: path.resolve(__dirname, "fixtures/trace/vpi_dap_conditions_tb.sv") };
  const top = "dap_conditions_tb";
  const left = top + ".left", right = top + ".right", data = top + ".d";
  await request("initialize");
  const launch = await request("launch", {
    program: path.join(conditionsDirectory, "simv"), backend: "vcs",
    signals: [top + ".clk", data, left + ".q", right + ".q"],
    statementScopes: [left, right], stopOnEntry: true,
  });
  assert(launch.events.some((entry) => entry.event === "initialized"));
  const setSource = (config) => request("setBreakpoints", { source, breakpoints: [{ line: 5, ...config }] });
  const collect = async (response) => {
    const events = [...response.events];
    for (let attempt = 0; attempt < 100; attempt++) {
      if (events.some((item) => item.event === "stopped")) return events;
      events.push(...(await request("events")).events);
      await delay(15);
    }
    throw Error("No VCS stop event: " + JSON.stringify(events));
  };
  const missing = await setSource({ condition: top + ".unknown == 1" });
  assert.match(missing.body.breakpoints[0].message, /Signal is not sampled/);
  await setSource({
    condition: "$instance == " + left,
    hitCondition: "2",
    logMessage: "left at {$tick} d={" + data + "}",
  });
  await request("setFunctionBreakpoints", { breakpoints: [{ name: "$tick >= 3" }] });
  await collect(await request("configurationDone"));
  const first = await collect(await request("continue"));
  assert.equal(session.status().snapshot.tick, "3");
  assert(first.some((entry) => entry.event === "output" && /left at 3 d=x/i.test(entry.body.output)));
  assert.equal(first.filter((entry) => entry.event === "stopped").length, 1);
  await request("setFunctionBreakpoints", { breakpoints: [] });
  const bound = await setSource({
    condition: "$instance == " + right + " && " + data + " === x",
    hitCondition: "1",
  });
  const second = await collect(await request("continue"));
  assert.equal(session.status().snapshot.tick, "5");
  assert.equal(session.status().breakEvent.instance, right);
  assert.deepEqual(second.find((entry) => entry.event === "stopped").body.hitBreakpointIds, [bound.body.breakpoints[0].id]);
});
test("VCS DAP SystemVerilog predicates retain X and distinguish logical from case equality", {
  skip: !conditionsDirectory,
  timeout: 15000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-sv-condition-"));
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    stop: current => current.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request(
    { command, arguments: args }, AbortSignal.timeout(6000),
  );
  const data = "dap_conditions_tb.d";
  await request("launch", {
    program: path.join(conditionsDirectory, "simv"), backend: "vcs",
    signals: [data], stopOnEntry: true,
  });
  await request("configurationDone");
  const set = name => request("setFunctionBreakpoints", { breakpoints: [{ name }] });
  const invalid = await set("sv: " + data + "[0] == 1'b0");
  assert.match(invalid.body.breakpoints[0].message, /declared HDL index ranges/);
  const stop = async (name, tick, sample) => {
    const { body } = await set(name);
    assert.equal(body.breakpoints[0].verified, true, body.breakpoints[0].message);
    await request("continue");
    for (let attempt = 0; attempt < 300; attempt++) {
      const status = session.status();
      if (status.state === "error") assert.fail(status.failure);
      if (status.state === "paused") {
        assert.equal(status.snapshot.tick, tick);
        assert.equal(status.snapshot.values[data], sample);
        return;
      }
      await delay(10);
    }
    assert.fail("Expected a VCS breakpoint at tick " + tick);
  };
  await stop("sv: (" + data + " === 1'bx || " + data + " === 1'bz) && $tick >= 2", "2", "x");
  await stop("sv: (" + data + " == 1'b1) && !(" + data + " === 1'bz)", "6", "1");
});

const sampledShapesFixture = process.env.WAVE_TEST_VCS_SAMPLED_SHAPES;
test("VCS conditions use the declaration range of a dynamically sampled bus", {
  skip: !sampledShapesFixture,
  timeout: 15000,
}, async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-sampled-shapes-"));
  let session;
  const debug = new AutomationDebugger({
    root,
    active: () => session,
    start: async (...args) => session = await LiveTraceSession.start(...args),
    stop: current => current.dispose(),
  });
  t.after(async () => {
    debug.dispose();
    session?.disposeWaveHistory();
    await fs.rm(root, { recursive: true, force: true });
  });
  const request = (command, args = {}) => debug.request(
    { command, arguments: args }, AbortSignal.timeout(6000),
  );
  const signal = name => "sampled_tb." + name;
  await request("launch", {
    program: path.resolve(sampledShapesFixture, "simv"), backend: "vcs",
    signals: ["clk", "ascending", "delta", "index", "packed_multi"].map(signal), stopOnEntry: true,
  });
  await request("configurationDone");
  const set = name => request("setFunctionBreakpoints", { breakpoints: [{ name }] });
  const name = "sv: sampled_tb.clk && sampled_tb.ascending[4:5] == 2'b10" +
    " && sampled_tb.descending[13-:2] == 2'b01 && sampled_tb.delta[sampled_tb.index+:2] == 2'b10" +
    " && sampled_tb.ascending[3:5] === 3'bx10 && sampled_tb.delta < 0" +
    " && sampled_tb.packed_multi[1][3] && sampled_tb.matrix[2][sampled_tb.index+:2] == 2'b10" +
    " && sampled_tb.matrix[3][sampled_tb.index-1+:2] === 2'bx0";
  assert.equal((await set(name)).body.breakpoints[0].verified, false);
  assert.equal((await set("sv: sampled_tb.packed_multi[0]")).body.breakpoints[0].verified, true);
  assert.deepEqual(session.sampledDeclarationShapes().get(signal("packed_multi")),
    { signed: false, dimensions: [[1, 0], [3, 0]] });
  assert.match((await set("sv: sampled_tb.ascending[7:4]")).body.breakpoints[0].message, /direction/);
  assert.equal((await set("sv: sampled_tb.delta[0+:sampled_tb.index]")).body.breakpoints[0].verified, false);
  assert.deepEqual(session.sampledDeclarationShapes().get(signal("delta")), { signed: true, range: [-2, 1] });
  assert.equal((await session.stepSlot()).snapshot.tick, "1");
  const added = await session.addSampleSignal(signal("descending"));
  assert.equal(added.sampleStarts[signal("descending")], "1");
  assert.deepEqual(session.sampledDeclarationShapes().get(signal("descending")), { signed: false, range: [15, 12] });
  assert.equal((await session.addSampleSignal(signal("matrix"))).sampleStarts[signal("matrix")], "1");
  assert.deepEqual(session.sampledDeclarationShapes().get(signal("matrix")),
    { signed: false, dimensions: [[2, 3], [-2, 1]] });
  const reply = await set(name);
  assert.equal(reply.body.breakpoints[0].verified, true, reply.body.breakpoints[0].message);
  await request("continue");
  for (let attempt = 0; attempt < 300; attempt++) {
    const status = session.status();
    if (status.state === "error") assert.fail(status.failure);
    if (status.state === "paused") {
      assert.equal(status.snapshot.tick, "5");
      assert.equal(status.debugHit, reply.body.breakpoints[0].id);
      return;
    }
    await delay(10);
  }
  assert.fail("Expected the sampled bit selection breakpoint at tick 5.");
});

test("VCS adds a packed watch at tick 3 without inventing earlier history", {
  skip: !dynamicDirectory,
  timeout: 15000,
}, async (t) => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-dynamic-"));
  t.after(() => fs.rm(scratch, { recursive: true, force: true }));
  const clock = "clock_tb.clk", data = "clock_tb.d";
  const session = await LiveTraceSession.start(path.join(dynamicDirectory, "simv"), scratch, () => {}, { signals: [clock] });
  t.after(() => {
    session.dispose();
    session.disposeWaveHistory();
  });
  const paused = await session.stepClock(clock, 2);
  assert.equal(paused.snapshot.tick, "3");
  assert.equal(paused.snapshot.scale, "1ns");
  if (paused.capabilities.sampleCatalogue)
    assert.deepEqual(await session.availableSampleSignals("clock_tb"), ["clock_tb.d", "clock_tb.q"]);
  await assert.rejects(session.addSampleSignal("clock_tb.absent"), /cannot sample/);
  const added = await session.addSampleSignal(data);
  assert.equal(added.sampleStarts[data], "3");
  assert.equal(added.snapshot.values[data], "0101");
  if (added.capabilities.sampleCatalogue)
    assert.deepEqual(await session.availableSampleSignals("clock_tb"), ["clock_tb.q"]);
  await session.stepClock(clock, 1);
  const history = await session.readWavePage(0n, 5n, 32, AbortSignal.timeout(3000));
  assert(history.samples.filter(({ tick }) => BigInt(tick) < 3n).every(({ values }) => values[data] === undefined));
  assert.equal(history.samples.find(({ tick }) => tick === "4").values[data], "1010");
  assert.equal(session.executionWindow("clock_tb", "d", "0", "4").coverage.valueChangeEvents, undefined);
  const exported = path.join(scratch, "saved.vcd");
  const evidence = await require("../dist/live-wave-editor").exportLiveCapture(session, exported, AbortSignal.timeout(3000));
  assert.equal(evidence.sampleStarts[data], "3");
  const { Backend } = require("../dist/backend");
  const backend = new Backend(path.join(__dirname, "../bin/wave-backend-independent"));
  t.after(() => backend.dispose());
  const metadata = await backend.request("open", { path: exported });
  assert.equal(metadata.supportsOrderedHistory, false);
  assert.deepEqual((await backend.request("query", { signals: ["1"], start: "0", end: "5" }))["1"].events,
    [["3", "0101"], ["4", "1010"], ["5", "1010"]]);
});
test("VCS records assignment entry when an NBA holds its previous value", {
  skip: !vcsStatementDirectory,
  timeout: 10000,
}, async (t) => {
  const runDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-statement-"));
  t.after(() => fs.rm(runDirectory, { recursive: true, force: true }));
  const instance = "clock_tb";
  const target = { instance, signal: "q" };
  const clock = instance + ".clk";
  const q = instance + ".q";
  const recording = path.join(runDirectory, "live.jsonl");
  const session = await LiveTraceSession.start(
    path.join(vcsStatementDirectory, "simv"), runDirectory, () => {}, {
      signals: [clock, instance + ".d", q],
      statementScopes: [instance],
      recording,
    },
  );
  t.after(() => session.dispose());

  const reference = path.join(vcsStatementDirectory, "reference.vcd");
  const log = path.join(vcsStatementDirectory, "sealed.jsonl");
  const replay = await readExecutionEvidence(log, reference, "1ns", instance, "q", "0", "5");
  const [held, changed, callback] = replay.events;
  assert.deepEqual(replay.events.slice(0, 3).map(({ kind }) => kind), [
    "assignment-entered", "assignment-entered", "signal-value-changed",
  ]);
  assert.deepEqual([held.tick, changed.tick, callback.tick], ["1", "3", "3"]);
  assert.match(held.statementSite.file, /vpi_live_tb\.sv$/);
  assert.equal(held.statementSite.line, 8);
  assert.equal(held.writeKind, "nonblocking");
  assert.equal(replay.coverage.status, "partial");
  assert.deepEqual(session.status().capabilities.statementEventKinds, ["assignment-entered"]);

  const breakpoint = { instance, statementId: held.statementId, eventKind: "assignment-entered" };
  assert.throws(() => session.setBreakpoint({ ...breakpoint, eventKind: "assignment-committed" }),
    /does not provide assignment-committed/);
  session.setBreakpoint(breakpoint);
  const hit = await session.stepClock(clock, 5);
  assert.equal(hit.state, "paused", hit.failure);
  assert.equal(hit.snapshot.tick, "1");
  assert.equal(hit.snapshot.values[q], "0000");
  assert.equal(hit.breakEvent.ordinal, held.ordinal);
  assert.equal(hit.breakEvent.statementId, held.statementId);
  assert.equal(hit.breakEvent.kind, "assignment-entered");
  assert.equal(session.executionWindow(instance, "q", "0", "1").events.length, 1);

  session.setBreakpoint();
  const stepped = await session.stepClock(clock, 2);
  assert.equal(stepped.snapshot.tick, "5");
  assert.equal(stepped.snapshot.values[q], "1010");
  const batch = await readExecutionEvidenceBatch(log, reference, "1ns",
    [target, { instance, signal: "d" }], "0", "5");
  for (const [index, signal] of ["q", "d"].entries())
    assert.equal(matchLiveExecution(batch[index], session.executionWindow(instance, signal, "0", "5"),
      index === 0), "matched");
  const finished = await session.stepClock(clock, 3);
  assert.equal(finished.state, "exited");
  assert.equal(finished.snapshot.tick, "8");
  assert.equal(await fs.readFile(recording, "utf8"),
    await fs.readFile(path.join(vcsStatementDirectory, "raw.jsonl"), "utf8"));
});

test("VCS pauses between slots and matches watched callbacks against offline replay", {
  skip: !vcsDirectory,
  timeout: 10000,
}, async (t) => {
  const runDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-vcs-live-"));
  t.after(() => fs.rm(runDirectory, { recursive: true, force: true }));
  const executable = path.join(vcsDirectory, "simv");
  const instance = "clock_tb";
  const clock = instance + ".clk";
  const data = instance + ".d";
  const output = instance + ".q";
  const recording = path.join(runDirectory, "live.jsonl");
  const session = await LiveTraceSession.start(executable, runDirectory, () => {}, {
    signals: [clock, data, output],
    recording,
  });
  t.after(() => session.dispose());

  const start = session.status();
  assert.equal(start.state, "paused");
  assert.equal(start.snapshot.tick, "0");
  assert.equal(start.snapshot.scale, "1ns");
  assert.equal(start.capabilities.valueChangeEvents, true);
  assert.equal(start.capabilities.statementBreakpoints, false);
  assert.throws(() => session.setBreakpoint({
    instance, statementId: "write", eventKind: "assignment-evaluated",
  }), /does not provide statement events/);

  session.resume();
  assert.equal((await session.pause()).snapshot.tick, "1");
  assert.equal((await session.pause()).snapshot.tick, "1");
  const stepped = await session.stepClock(clock, 1);
  assert.equal(stepped.elapsedCycles, 1);
  assert.equal(stepped.snapshot.tick, "3");
  assert.equal(stepped.snapshot.values[output], "0101");
  session.setBreakpoint({ signal: output, value: "1010" });
  session.resume();
  while (session.status().state === "running") await delay(5);
  const hit = session.status();
  assert.equal(hit.state, "paused", hit.failure);
  assert.deepEqual(hit.breakHit, { signal: output, value: "1010" });
  assert.equal(hit.snapshot.tick, "5");
  assert.equal(hit.snapshot.values[output], "1010");

  const replay = await readExecutionEvidenceBatch(
    path.join(vcsDirectory, "sealed.jsonl"), path.join(vcsDirectory, "reference.vcd"),
    "1ns", [{ instance, signal: "q" }, { instance, signal: "d" }],
    "0", "5",
  );
  for (const [index, signal] of ["q", "d"].entries()) {
    const window = session.executionWindow(instance, signal, "0", "5");
    assert.equal(matchLiveExecution(replay[index], window, index === 0), "matched");
    assert.equal(window.events.length, 2);
    assert(window.events.every(({ kind }) => kind === "signal-value-changed"));
  }
  assert.equal(session.executionWindow(instance, "unwatched", "0", "5").coverage.available, false);
  session.setBreakpoint();
  const finished = await session.stepClock(clock, 3);
  assert.equal(finished.state, "exited");
  assert.equal(finished.snapshot.tick, "8");
  assert.equal(finished.snapshot.values[output], "1010");
  const liveRaw = (await fs.readFile(recording, "utf8")).trim().split("\n").map(JSON.parse);
  const offlineRaw = (await fs.readFile(path.join(vcsDirectory, "offline.jsonl"), "utf8"))
    .trim().split("\n").map(JSON.parse);
  assert.deepEqual(liveRaw, offlineRaw);
});

test("real Verilator harness supports stepping, breakpoints and matching execution replay", {
  skip: !directory,
}, async (t) => {
  const instance = "TOP.trace_tb.dut";
  const executable = path.join(directory, "obj_dir", process.platform === "win32" ? "Vtrace_tb.exe" : "Vtrace_tb");
  const session = await LiveTraceSession.start(executable, directory, () => {});
  t.after(() => session.dispose());
  assert.equal(session.status().snapshot.tick, "0");
  assert.equal(session.status().state, "paused");

  const stepped = await session.stepClock(instance + ".clk", 1);
  assert.equal(stepped.elapsedCycles, 1);
  assert.equal(stepped.snapshot.tick, "1");
  session.resume();
  const paused = await session.pause();
  assert.equal(paused.state, "paused");
  assert(BigInt(paused.snapshot.tick) <= 2n);
  const stepping = session.stepClock(instance + ".clk", 100);
  const interrupted = await session.pause();
  assert.equal(interrupted.state, "paused");
  assert((await stepping).elapsedCycles <= 1);
  assert(BigInt(interrupted.snapshot.tick) < 7n);

  const breakpoint = { signal: instance + ".owner_q", value: "1" };
  session.setBreakpoint(breakpoint);
  session.resume();
  for (let attempt = 0; attempt < 100 && session.status().state === "running"; attempt++) {
    await delay(5);
  }
  const stopped = session.status();
  assert.equal(stopped.state, "paused");
  assert.equal(stopped.snapshot.tick, "7");
  assert.deepEqual(stopped.breakHit, breakpoint);
  const sampled = session.observations(new Map([[0, instance + ".owner_q"], [1, instance + ".unrecorded"]]), "1");
  assert.equal(sampled.tick, "7");
  assert.equal(sampled.observations[0].initial.value, "0");
  assert.deepEqual(sampled.observations[0].history, [{ tick: "7", value: "1" }]);
  assert.equal(sampled.observations[1].status, "unavailable");
  const earlier = session.observations(
    new Map([[0, instance + ".owner_q"]]), "0", undefined, undefined, "1",
  );
  assert.equal(earlier.historyEnd, "1");
  assert.equal(earlier.observations[0].value, "0");
  assert(earlier.observations[0].history.every(({ tick }) => BigInt(tick) <= 1n));
  assert.equal(session.status().snapshot.tick, "7");
  assert.throws(() => session.observations(new Map(), "0", undefined, undefined, "99"),
    /no retained live snapshot/);
  const offline = await readExecutionEvidence(path.join(directory, "execution.jsonl"), path.join(directory, "trace.fst"),
    "1ps", instance, "owner_q", "1", "7");
  assert.deepEqual(
    stopped.events.filter(({ tick }) => tick !== "0").map(({ tick, kind, statementId, value }) => [tick, kind, statementId, value]),
    offline.events.map(({ tick, kind, statementId, value }) => [tick, kind, statementId, value]),
  );
  session.setBreakpoint();
  session.resume();
  for (let attempt = 0; attempt < 100 && session.status().state === "running"; attempt++) {
    await delay(5);
  }
  assert.equal(session.status().state, "exited");
  assert.equal(session.status().snapshot.tick, "8");
});

const livePipeline = process.env.WAVE_TEST_LIVE_RECORDED_UPSTREAM;
test("online and offline Verilator replay agree for both pipeline stages", {
  skip: !livePipeline,
}, async (t) => {
  const instance = "TOP.sampled_pipe_tb";
  const binary = process.platform === "win32" ? "Vsampled_pipe_tb.exe" : "Vsampled_pipe_tb";
  const session = await LiveTraceSession.start(path.join(livePipeline, "obj_verified", binary), livePipeline, () => {});
  t.after(() => session.dispose());
  assert.equal((await session.stepClock(instance + ".clk", 2)).snapshot.tick, "3");
  const recordings = await readExecutionEvidenceBatch(
    path.join(livePipeline, "execution.jsonl"), path.join(livePipeline, "trace.fst"), "1ps",
    ["second_q", "first_q"].map((signal) => ({ instance, signal })), "0", "3",
  );
  const [downstream, upstream] = recordings;
  const live = session.executionWindow(instance, "second_q", "0", "3");
  assert.equal(matchLiveExecution(downstream, live, true), "matched");
  assert.equal(matchLiveExecution(upstream, session.executionWindow(instance, "first_q", "0", "3"), false), "matched");
  const altered = downstream.events.map((event) =>
    event.ordinal === 8 ? { ...event, value: "0" } : event,
  );
  assert.equal(matchLiveExecution({ ...downstream, events: altered }, live, true), "eventSequenceDiffers");
  assert.equal(matchLiveExecution({ ...downstream, truncated: true }, live, true), "recordingCoverageIncomplete");
  assert.equal(matchLiveExecution(downstream, {
    ...live, coverage: { ...live.coverage, olderEventsDiscarded: true },
  }, true), "liveCoverageIncomplete");
});

const statementDirectory = process.env.WAVE_TEST_LIVE_STATEMENTS;
test("statement breakpoint pauses at the matching Verilator time slot and replays the hit", {
  skip: !statementDirectory,
}, async (t) => {
  const instance = "TOP.trace_tb.dut";
  const binary = process.platform === "win32" ? "Vtrace_tb.exe" : "Vtrace_tb";
  const session = await LiveTraceSession.start(path.join(statementDirectory, "obj_dir", binary), statementDirectory, () => {});
  t.after(() => session.dispose());
  assert.equal(session.status().capabilities.statementBreakpoints, true);
  const breakpoint = { instance, statementId: "owner.accept", eventKind: "assignment-evaluated" };
  session.setBreakpoint({ ...breakpoint, instance: instance + "_other" });
  assert.equal((await session.stepClock(instance + ".clk", 1)).breakHit, undefined);
  session.setBreakpoint(breakpoint);
  const stopped = await session.stepClock(instance + ".clk", 5);
  assert.equal(stopped.state, "paused");
  assert.equal(stopped.snapshot.tick, "3");
  assert.equal(stopped.snapshot.values[instance + ".owner_q"], "0");
  assert.deepEqual(stopped.breakHit, breakpoint);
  assert.equal(stopped.breakEvent.kind, "assignment-evaluated");
  const replay = await readExecutionEvidence(
    path.join(statementDirectory, "execution.jsonl"), path.join(statementDirectory, "trace.fst"),
    "1ps", instance, "owner_q", "3", "3",
  );
  const recorded = replay.events.find(({ ordinal }) => ordinal === stopped.breakEvent.ordinal);
  assert.deepEqual(stopped.breakEvent, {
    tick: recorded.tick, ordinal: recorded.ordinal, instance: recorded.instance,
    processId: recorded.processId, statementId: recorded.statementId,
    kind: recorded.kind, signal: recorded.signal, value: recorded.value,
  });
  session.setBreakpoint({ ...breakpoint, eventKind: "assignment-committed" });
  session.resume();
  for (let attempt = 0; attempt < 100 && session.status().state === "running"; attempt++) await delay(5);
  assert.equal(session.status().snapshot.tick, "7");
  assert.equal(session.status().breakEvent.kind, "assignment-committed");
});
