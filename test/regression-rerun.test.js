// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const { test } = require("node:test");
const { regressionRerunTool, rerunVerificationRegression } = require("../dist/regression-rerun");
const { indexVerificationRegressionGroup, regressionTriageTool, summarizeVerificationRegression, triageVerificationRegression } = require("../dist/verification-regression");
const { readComparisonProject } = require("../dist/wave-compare-project");
const { readWaveProject } = require("../dist/project");
const { AutomationDebugger } = require("../dist/wave-debug-tools");
const { importDvsimRegression } = require("../dist/regression-dvsim");
const { matchRegressionAssertion, readRerunAssertion } = require("../dist/regression-assertion");
const { readVerificationEvents } = require("../dist/verification-events");
const { sampleAssertionExpressions } = require("../dist/assertion-wave-evidence");

test("SVA expression evidence preserves contextual width and four-state values", async () => {
  const input = {
    a: ["11", "01"],
    b: ["01", "01"],
    ready: ["0", "1"],
    unknown: ["x", "x"],
  };
  const result = await sampleAssertionExpressions("tb.check", [
    "(a + b == 3'b100) || (ready && !unknown)",
    "unknown === 1'bx",
    "ready &&& unknown",
  ], "5000", "new.fsdb", () => ({
    async request(method, args) {
      if (method === "open") return { start: "0", end: "8", scale: "1ps" };
      if (method === "search") {
        const name = args.query.split(".").at(-1);
        return { signals: [{ id: name, scope: "tb", name, supported: true, width: input[name][0].length }] };
      }
      assert.equal(method, "query");
      const [id] = args.signals;
      return { [id]: { events: [["4", input[id][0]], ["5", input[id][1]]], truncated: false } };
    },
    dispose() {},
  }), new AbortController().signal, [
    { signal: "tb.a", bits: "01" },
    { signal: "tb.b", bits: "01" },
    { signal: "tb.ready", bits: "0" },
  ]);
  const [compound, caseEquality, unsupported] = result.expressions;
  assert.deepEqual([compound.beforeTick, compound.atTick], ["1", "x"]);
  const sum = compound.subexpressions.find(term => term.expression === "a + b");
  assert.deepEqual([sum.beforeTick, sum.atTick], ["100", "010"]);
  assert.equal(sum.sampled, "010");
  assert.equal(compound.sampled, "0");
  assert.equal(compound.operands.find(operand => operand.path === "tb.unknown").sampled, undefined);
  assert.deepEqual([caseEquality.beforeTick, caseEquality.atTick], ["1", "1"]);
  assert.equal(unsupported.status, "unsupportedExpression");
});

test("SVA sampling functions use the recorded result of each call", async () => {
  const result = await sampleAssertionExpressions("tb.check", [
    "($past(data, 2, gate) == 0) && !$rose(data)",
    "$past(data, 1, gate)",
    "$stable(data)",
  ], "5000", "new.fsdb", () => ({
    async request(method, args) {
      if (method === "open") return { start: "0", end: "8", scale: "1ps" };
      assert.equal(method, "search");
      assert.equal(args.query, "tb.data");
      return { signals: [{ id: "data", name: "data", scope: "tb", width: 1, supported: true }] };
    },
    dispose() {},
  }), new AbortController().signal, [
    { expression: "$past( data,2,gate )", bits: "1", signed: false },
    { expression: "$rose(data)", bits: "0" },
  ]);
  const [compound, differentCall, unavailable] = result.expressions;
  assert.deepEqual([compound.sampled, compound.beforeTick, compound.atTick], ["0", undefined, undefined]);
  assert.equal(compound.subexpressions.find(term => term.expression === "$rose(data)").sampled, "0");
  assert.equal(differentCall.status, "unavailable");
  assert.equal(unavailable.status, "unavailable");
  assert.deepEqual(result.signals, ["tb.data"]);
});

test("SVA clock history marks attempt boundaries and retains intermediate edges", async () => {
  const clock = { signal: "tb.clk", edge: "rising" };
  const result = await sampleAssertionExpressions("tb.check", ["data"], "5000", "new.fsdb", () => ({
    async request(method, args) {
      if (method === "open") return { start: "0", end: "8", scale: "1ps" };
      if (method === "search") {
        const name = args.query.split(".").at(-1);
        return { signals: [{ id: name, scope: "tb", name, supported: true, width: 1 }] };
      }
      assert.equal(method, "query");
      const [id] = args.signals;
      if (id === "clk") {
        assert.equal(args.preserveSameTick, true);
        return { clk: { events: [["0", "0"], ["1", "1"], ["2", "0"], ["3", "1"], ["4", "0"], ["5", "1"]], truncated: false } };
      }
      return { data: { events: [[args.start, "0"], [args.end, "1"]], truncated: false } };
    },
    dispose() {},
  }), new AbortController().signal, [{ signal: "tb.data", bits: "0" }], { startFs: "1000", clock });
  const { clockHistory } = result;
  assert.equal(clockHistory.status, "read");
  assert.equal(clockHistory.boundariesOnClock, true);
  assert.equal(clockHistory.truncated, false);
  assert.deepEqual(clockHistory.observations.map(point => [
    point.tick, point.attemptStart, point.attemptEnd, point.expressions[0].sampled,
  ]), [["1", true, false, undefined], ["3", false, false, undefined], ["5", false, true, "0"]]);
});

test("SVA evidence matches the entire attempt interval and reports ambiguity", async () => {
  const original = {
    kind: "assertion", path: "tb.check", result: "fail", record: 1,
    nativeTime: { scaleFs: "1000000", start: "3", end: "5" },
  };
  const other = { path: "tb.check", status: "failure", start: "1000", end: "5000" };
  const exact = { ...other, start: "3000" };
  const match = (attempts, truncated = false) => matchRegressionAssertion(original, undefined, "new.fsdb", () => ({
    async request(method, args) {
      assert.equal(method, "fsdbAssertions");
      assert.deepEqual(args.assertionQuery, { path: "tb.check", startFs: "3000000" });
      return { scale: "1ps", finalized: true, attempts, truncated };
    },
    dispose() {},
  }), new AbortController().signal);
  assert.equal((await match([other, exact])).status, "matched");
  assert.equal((await match([other, exact, exact])).status, "ambiguous");
  assert.equal((await match([other])).status, "notObserved");
  assert.equal((await match([other, exact], true)).status, "incomplete");
});

test("SVA replay preserves a late diagnostic and all same-end sample candidates", async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "wave-sva-long-log-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const log = path.join(directory, "replay.log");
  const sample = fields => "WW_SVA_SAMPLE " + JSON.stringify({
    path: "tb.check", scaleFs: "1000000", end: "5", bits: "1", ...fields,
  });
  await fs.writeFile(log, [
    ...Array(10001).fill('"tb.sv", 10: tb.noise: started at 3ns failed at 5ns'),
    '"tb.sv", 11: tb.check: started at 1ns failed at 5ns',
    '"tb.sv", 11: tb.check: started at 3ns failed at 5ns',
    "  Offending 'ack'",
    sample({ signal: "tb.req" }),
    sample({ signal: "tb.ack", start: "3" }),
  ].join("\n"));
  const replay = await readRerunAssertion("tb.check", { startFs: "3000000", endFs: "5000000" },
    log, new AbortController().signal, 1);
  assert.deepEqual(replay.event.offendingExpressions, ["ack"]);
  assert.deepEqual(replay.event.sampledValues, [{ signal: "tb.ack", bits: "1" }]);
  assert.equal(replay.sampleAssociation.ambiguous, 1);
});

test("regression pages retain late failures and stable file records in logs and FSDB", async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "wave-regression-pages-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, "run.log"), [
    ...Array(10001).fill('"tb.sv", 10: tb.noise: started at 1ns failed at 3ns'),
    '"tb.sv", 11: tb.target: started at 3ns failed at 5ns',
    "  Offending 'ack'",
  ].join("\n"));
  await fs.writeFile(path.join(directory, "wave.fsdb"), "");
  await fs.writeFile(path.join(directory, "regression.json"), JSON.stringify({
    version: 1, runs: [
      { name: "log", seed: "1", events: "run.log" },
      { name: "native", seed: "1", events: "wave.fsdb" },
    ],
  }));
  const offsets = [];
  const recordRequests = [];
  let backendCount = 0;
  let supportsCursor = false;
  const backend = () => ({
    id: ++backendCount,
    async request(method, { offset = 0, keepAssertionCursor, assertionRecords }) {
      assert.equal(method, "fsdbAssertions");
      offsets.push([offset, this.id, keepAssertionCursor]);
      const noise = { path: "tb.noise", status: "failure", start: "1", end: "3" };
      if (assertionRecords) {
        recordRequests.push(assertionRecords);
        // This backend predates selection by record number.
      }
      const attempts = offset
        ? [{ ...noise, path: "tb.target", start: "3", end: "5" }]
        : [noise, { ...noise, status: "success" }];
      return {
        attempts, scale: "1ns", finalized: true, unreadable: 0,
        truncated: !offset, nextOffset: offset ? null : 2,
        ...(supportsCursor && { cursorRetained: !offset }),
      };
    },
    dispose() {},
  });
  const read = page => regressionTriageTool(directory, { path: "regression.json", page },
    new AbortController().signal, backend);
  const summary = await read({ limit: 4 });
  assert(!summary.gaps.some(gap => gap.reason === "partialEvents"));
  const grouped = new Map(summary.groups.map(group => [group.key, group]));
  const target = [...grouped.values()].filter(group => group.label === "tb.target");
  assert.equal(target.length, 2);
  const found = [];
  for (const group of target) {
    const { failures } = await read({ group: group.key, limit: 1 });
    found.push([failures[0].run, failures[0].event.record]);
  }
  assert.deepEqual(found.sort(), [["log", 10002], ["native", 3]]);
  const noise = summary.groups.find(group => group.failureCount === 10001);
  supportsCursor = true;
  const last = await read({ group: noise.key, offset: 10000, limit: 25 });
  assert.deepEqual(last.failures.map(({ event }) => event.record), [10001]);
  assert.equal(last.nextOffset, undefined);
  assert.deepEqual(recordRequests, [[3]]);
  assert.deepEqual(offsets, [
    [0, 1, true], [2, 2, undefined], [0, 3, true], [2, 4, undefined],
    [0, 5, true], [2, 6, undefined], [0, 7, undefined], [0, 8, true],
    [2, 9, undefined], [0, 10, true], [2, 10, true],
  ]);
});

test("indexed failure pages keep timing, sampled values, and source record identity", async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "wave-group-index-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const manifest = path.join(directory, "regression.json");
  const log = path.join(directory, "run.log");
  await fs.writeFile(manifest, JSON.stringify({
    version: 1, runs: ["first", "second"].map(name => ({
      name, seed: "1", events: "run.log", scale: "1ns",
    })),
  }));
  await fs.writeFile(log, [
    '"tb.sv", 11: tb.check: started at 7ns failed at 9ns',
    '"tb.sv", 11: tb.check: started at 1ns failed at 3ns',
    "  Offending 'q'",
    'WW_SVA_SAMPLE {"path":"tb.check","signal":"tb.q","bits":"0","start":"1","end":"3","scaleFs":"1000000"}',
    '"tb.sv", 11: tb.check: started at 2ns failed at 3ns',
  ].join("\n"));
  const operation = new AbortController().signal;
  const full = await triageVerificationRegression(manifest, operation);
  const index = await indexVerificationRegressionGroup(manifest, full.groups[0].key, operation);
  assert.equal(index.total, 6);
  assert.deepEqual(await index.page(1, 4, operation), full.groups[0].failures.slice(1, 5));
  assert.equal(index.find(2), undefined);
  const selected = await index.find(2, "second")(operation);
  assert.deepEqual(selected.event.sampledValues, [{ signal: "tb.q", bits: "0" }]);
  assert.deepEqual(selected.event.offendingExpressions, ["q"]);
  await fs.appendFile(log, "\n");
  await assert.rejects(index.page(0, 1, operation), /evidence changed/);
});

test("text failure pages preserve VCS context after a split CRLF checkpoint", async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "wave-log-checkpoint-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const manifest = path.join(directory, "regression.json");
  await fs.writeFile(manifest, JSON.stringify({
    version: 1, runs: [{ name: "vcs", seed: "1", events: "run.log", scale: "1ns" }],
  }));
  const firstLines = ["说明\r", ...Array(4094).fill("prefix\n")].join("");
  const prefix = firstLines + "x".repeat(65535 - Buffer.byteLength(firstLines)) + "\r";
  const log = [
    "", ...Array(1030).fill("context"),
    "Solver failed when solving following set of constraints",
    "from randomize serial 7 partition 2.",
    "constraint legal { ready == 1; } (tb.sv:12)",
    "Error-[CNST-CIF] constraint inconsistent",
    "tb.sv, 13",
    "Error-[NOA] Null object access",
    "tb.sv, 80",
    "dereference depth 2",
    "#0 in tb.check",
    "  V C S  S i m",
    "Time: 8 ns",
  ];
  await fs.writeFile(path.join(directory, "run.log"), prefix + log.join("\n"));
  const operation = new AbortController().signal;
  const full = await triageVerificationRegression(manifest, operation);
  assert.equal(full.groups.length, 2);
  for (const group of full.groups) {
    const index = await indexVerificationRegressionGroup(manifest, group.key, operation);
    assert.deepEqual(await index.page(0, 1, operation), group.failures);
    const [failure] = group.failures;
    assert.deepEqual(await index.find(failure.event.record)(operation), failure);
  }
  const constraint = full.groups.find(group => group.category === "constraint").failures[0].event;
  assert.equal(constraint.record, 5130);
  assert.deepEqual(constraint.diagnostic.constraints, [{ name: "legal", file: "tb.sv", line: 12 }]);
  assert.equal(constraint.diagnostic.serial, 7);
  const nullObject = full.groups.find(group => group.category === "nullObject").failures[0].event;
  assert.deepEqual(nullObject.diagnostic.stack, ["#0 in tb.check"]);
  assert.equal(nullObject.diagnostic.timeFs, "8000000");
});

test("FSDB record selection preserves original numbers and rejects a different selection", async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "wave-regression-records-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "native.fsdb");
  await fs.writeFile(file, "");
  let recordNumbers = [3, 1000001];
  const options = {
    kind: "assertion", assertionRecords: recordNumbers,
    backend: () => ({
      async request(method, args) {
        assert.equal(method, "fsdbAssertions");
        assert.deepEqual(args.assertionRecords, [3, 1000001]);
        assert.equal(args.limit, 2);
        const attempts = [
          { path: "tb.x", status: "failure", start: "5", end: "5" },
          { path: "tb.y", status: "failure", start: "1", end: "3" },
        ];
        return { attempts, recordNumbers, scale: "1ns", finalized: true, unreadable: 0, truncated: false };
      },
      dispose() {},
    }),
  };
  const operation = new AbortController().signal;
  const evidence = await readVerificationEvents(file, options, operation);
  assert.deepEqual(evidence.events.map(event => event.record), [1000001, 3]);
  recordNumbers = [3, 1000000];
  await assert.rejects(readVerificationEvents(file, options, operation), /unexpected assertion record numbers/);
});

test("streamed regression summaries agree with detailed groups for paired and multiline diagnostics", async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "wave-regression-summary-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const manifest = path.join(directory, "regression.json");
  await fs.writeFile(manifest, JSON.stringify({
    version: 1, runs: [{ name: "vcs", seed: "1", events: "run.log", scale: "1ns" }],
  }));
  await fs.writeFile(path.join(directory, "run.log"), [
    'Error: "tb.sv", 10: tb.before: at time 15 ns duplicate',
    '"tb.sv", 12: tb.independent: started at 2ns failed at 3ns',
    '"tb.sv", 10: tb.before: started at 10ns failed at 15ns',
    '"tb.sv", 11: tb.after: started at 20ns failed at 25ns',
    'Error: "tb.sv", 11: tb.after: at time 25 ns duplicate',
    'Error: "tb.sv", 11: tb.after: at time 30 ns unrelated',
    "Error-[NOA] Null object access",
    "tb.sv, 80",
    "  V C S  S i m",
    "Time: 8 ns",
  ].join("\n"));
  const operation = new AbortController().signal;
  const full = await triageVerificationRegression(manifest, operation);
  const summary = await summarizeVerificationRegression(manifest, operation);
  assert.deepEqual(summary.gaps, full.gaps);
  assert.deepEqual(summary.groups, full.groups.map(({ failures, ...group }) => ({
    ...group, failureCount: failures.length,
  })));
  assert.equal(summary.groups.length, 5);
  assert(!summary.groups.some(group => group.label === "duplicate"));
  assert(summary.groups.find(group => group.category === "nullObject").key.includes("tb.sv"));
});

test("selected assertion records preserve late VCS diagnostics and verify native offsets", async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "wave-assertion-record-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const log = path.join(directory, "run.log");
  const header = '"tb.sv", 10: tb.noise: started at 1ns failed at 3ns';
  const record = 10002;
  await fs.writeFile(log, [
    ...Array(record - 1).fill(header),
    '"tb.sv", 11: tb.target: started at 3ns failed at 5ns',
    "  Offending 'ack'", "  Offending 'ready'",
    header, "  Offending 'unrelated'",
  ].join("\n"));
  const operation = new AbortController().signal;
  const options = { kind: "assertion", assertionRecord: record };
  const { events } = await readVerificationEvents(log, options, operation);
  assert.deepEqual(events.map(event => [event.record, event.path, event.offendingExpressions]),
    [[record, "tb.target", ["ack", "ready"]]]);

  const waveform = path.join(directory, "result.fsdb");
  await fs.writeFile(waveform, "");
  const calls = [];
  const noise = { path: "tb.noise", status: "failure", start: "1", end: "3" };
  const target = { ...noise, path: "tb.target", start: "3", end: "5" };
  for (const supportsOffset of [true, false]) {
    const result = await readVerificationEvents(waveform, {
      ...options,
      backend: () => ({
        async request(method, { offset, limit }) {
          assert.equal(method, "fsdbAssertions");
          calls.push([offset, limit]);
          const direct = offset === record - 1;
          const attempts = direct ? [supportsOffset ? target : noise]
            : offset === undefined ? Array(10000).fill(noise) : [noise, target];
          return {
            attempts, scale: "1ns", finalized: true, unreadable: 0,
            truncated: offset === undefined, nextOffset: offset === undefined ? 10000 : null,
            ...(supportsOffset && { recordOffset: offset }),
          };
        },
        dispose() {},
      }),
    }, operation);
    assert.deepEqual(result.events.map(event => [event.record, event.path]), [[record, "tb.target"]]);
  }
  assert.deepEqual(calls, [[10001, 1], [10001, 1], [undefined, undefined], [10000, undefined]]);
});

test("DVsim imports historical failures without a waveform and publishes reopenable views", async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "wave-dvsim-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const current = path.join(directory, "0.smoke", "latest");
  const previous = path.join(directory, "0.smoke", "20261120_000000");
  const passed = path.join(directory, "passed");
  await Promise.all([current, previous, passed].map(dir => fs.mkdir(dir, { recursive: true })));
  await fs.symlink(current, path.join(passed, "0.smoke.2"), "junction");
  await fs.writeFile(path.join(current, "run.log"), "simv +ntb_random_seed=2\n");
  await fs.writeFile(path.join(previous, "run.log"), "simv +ntb_random_seed=1\nUVM_ERROR dut.sv(5) @ 5 ns: reporter [CHECK] mismatch\n");
  const waveform = path.join(current, "dump.fsdb");
  await fs.writeFile(waveform, "fixture");
  const operation = new AbortController().signal;
  let disposed = false;
  const imported = await importDvsimRegression(directory, directory, { scale: "1ns" }, operation, () => ({
    async request(method, args) {
      assert.equal(method, "open");
      assert.equal(args.path, waveform);
      return { start: "10", end: "100" };
    },
    dispose() { disposed = true; },
  }));
  assert(disposed);
  const [archive, latest] = imported.runs;
  assert.deepEqual([archive.status, archive.seed, archive.issues], ["archived", "1", ["missingWaveform"]]);
  assert.deepEqual([latest.status, latest.seed], ["passed", "2"]);
  const project = await readWaveProject(latest.project);
  assert.deepEqual([project.waveform, project.view.start, project.view.end], [waveform, 10, 100]);
  const triage = await triageVerificationRegression(imported.manifest, operation);
  assert.equal(triage.groups[0].failures[0].file, archive.events);
  assert.deepEqual(triage.gaps, [{ run: archive.name, reason: "missingWaveformProject" }]);
});

test("DVsim replay stages archived inputs and groups the resulting log", {
  skip: process.platform === "win32",
}, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "wave-dvsim-replay-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const latest = path.join(root, "0.smoke", "latest");
  const archive = path.join(root, "0.smoke", "20261120_000000");
  await fs.mkdir(archive, { recursive: true });
  const simv = path.join(root, "simv");
  const failure = "UVM_ERROR dut.sv(5) @ 5 ns: reporter [CHECK] mismatch";
  const args = ["-ucli", "-do", path.join(root, "tools", "sim.tcl"), "+ntb_random_seed=42"];
  await fs.writeFile(simv, `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
assert.deepEqual(process.argv.slice(2), ${JSON.stringify(args)});
assert.equal(process.env.SIMULATOR, "vcs");
assert.equal(fs.readFileSync("boot.32.vmem", "utf8"), "ba5e");
if (process.env.WAVES === "fsdb") fs.writeFileSync("waves.fsdb", "fixture");
console.log(${JSON.stringify(failure)});
`, { mode: 0o700 });
  await fs.writeFile(path.join(archive, "boot.32.vmem"), "ba5e");
  await fs.writeFile(path.join(archive, "env_vars"),
    `SIMULATOR=vcs\nGUI=0\nGUI_DEBUG=0\nWAVES=none\nTB_TOP=tb\ndv_root=${root}\n`);
  await fs.writeFile(path.join(archive, "run.log"),
    `cd ${latest} && ${simv} ${args.join(" ")}\n${failure}\nUVM_ERROR dut.sv(8) @ 5 ns: reporter [OTHER] absent\n`);
  const operation = new AbortController().signal;
  const imported = await importDvsimRegression(root, root, { scale: "1ns" }, operation, () => {
    throw Error("Unexpected waveform");
  });
  const result = await regressionRerunTool(root, { path: imported.manifest, allGroups: true }, operation);
  assert.equal(result.runs.length, 1);
  assert.deepEqual(result.groups.map(({ status, occurrences }) => [status, occurrences]),
    [["reproduced", 1], ["notObserved", 0]]);
  assert.equal((await triageVerificationRegression(result.manifest, operation)).groups.length, 1);

  await fs.mkdir(simv + ".daidir");
  await fs.writeFile(path.join(simv + ".daidir", "simv.kdb"), "fixture");
  const createBackend = () => ({
    async request(method, args) {
      assert.equal(method, "open");
      assert.equal(path.basename(args.path), "waves.fsdb");
      return { start: "5", end: "20" };
    },
    dispose() {},
  });
  const referenceDirectory = path.join(root, "reference");
  async function referenceRun(slot, seed, loggedSeed = seed, status = "passed") {
    const directory = path.join(referenceDirectory, slot, "latest");
    const statusDirectory = path.join(referenceDirectory, status);
    await fs.mkdir(directory, { recursive: true });
    await fs.mkdir(statusDirectory, { recursive: true });
    await fs.symlink(directory, path.join(statusDirectory, slot + "." + seed));
    await fs.writeFile(path.join(directory, "run.log"), "simv +ntb_random_seed=" + loggedSeed + "\n");
    const waveform = path.join(directory, "waves.fsdb");
    await fs.writeFile(waveform, "fixture");
    return waveform;
  }
  const referenceWaveform = await referenceRun("5.smoke", 42);
  await referenceRun("6.smoke", 43);
  await referenceRun("7.smoke", 42, 43);
  await referenceRun("8.smoke", 42, 42, "failed");
  const comparison = { pairs: [{ reference: "tb.q", candidate: "tb.q" }] };
  const filelist = path.join(root, "sources.f");
  const referenceFilelist = path.join(referenceDirectory, "sources.f");
  await fs.writeFile(filelist, "candidate.sv\n");
  await fs.writeFile(referenceFilelist, "reference.sv\n");
  const options = { scale: "1ns", rerunWaves: "fsdb", referenceDirectory, comparison, filelist, referenceFilelist };
  const withWaves = await importDvsimRegression(root, root, options, operation, createBackend);
  assert.equal(withWaves.runs[0].project, undefined);
  assert.equal(withWaves.runs[0].comparison, undefined);
  assert.equal(withWaves.runs[0].referenceRun, "5.smoke/latest");
  const referenceProject = await readWaveProject(withWaves.runs[0].reference);
  assert.equal(referenceProject.waveform, referenceWaveform);
  assert.deepEqual(referenceProject.traceProject, { filelist: referenceFilelist, workingDirectory: referenceDirectory });
  const rerun = await rerunVerificationRegression(withWaves.manifest, withWaves.runs[0].name, operation, undefined, createBackend);
  assert.equal(rerun.status, "collected");
  const view = await readWaveProject(rerun.waveProject);
  assert.deepEqual([view.view.start, view.view.end, view.kdb], [5, 20, simv + ".daidir"]);
  assert.equal(view.waveform, rerun.waveform);
  assert.deepEqual(view.traceProject, { filelist, workingDirectory: root });
  const pair = await readComparisonProject(rerun.comparisonProject);
  assert.equal(pair.reference, withWaves.runs[0].reference);
  assert.equal(pair.candidate, rerun.waveProject);
  assert.deepEqual(pair.pairs, comparison.pairs);

  await fs.writeFile(path.join(archive, "waves.fsdb"), "candidate fixture");
  const withCandidate = await importDvsimRegression(root, root, options, operation, createBackend);
  const importedPair = await readComparisonProject(withCandidate.runs[0].comparison);
  assert.equal(importedPair.candidate, withCandidate.runs[0].project);
  assert.equal(importedPair.reference, withCandidate.runs[0].reference);
  assert.deepEqual(importedPair.pairs, comparison.pairs);
  await referenceRun("9.smoke", 42);
  const ambiguous = await importDvsimRegression(root, root, options, operation, createBackend);
  assert.equal(ambiguous.runs[0].comparison, undefined);
  assert(ambiguous.runs[0].issues.includes("ambiguousReferenceRun"));
  assert((await triageVerificationRegression(ambiguous.manifest, operation)).gaps.some(
    gap => gap.reason === "ambiguousReferenceRun",
  ));
});

test("DVsim imports and reruns use the recorded compiler directory for relative source", {
  skip: process.platform === "win32",
}, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "wave-dvsim-source-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { resolveRegressionSource } = require("../dist/verification-regression");
  const compile = path.join(root, "default", "fusesoc-work");
  const simv = path.join(root, "default", "simv");
  const buildLog = path.join(root, "default", "build.log");
  const source = path.join(root, "rtl", "tb.sv");
  await fs.mkdir(compile, { recursive: true });
  await fs.mkdir(path.dirname(source));
  await fs.writeFile(source, "module tb; endmodule\n");
  await fs.writeFile(buildLog, `cd ${compile} && vcs -o ${simv} -f sources.f\n`);
  const failure = file => `"${file}", 1: tb.check: started at 1ns failed at 2ns\n`;
  await fs.writeFile(simv, "#!" + process.execPath + "\nprocess.stdout.write(" +
    JSON.stringify(failure("../../rtl/tb.sv")) + ");\n", { mode: 0o700 });
  const logs = [];
  for (const [index, file] of ["../../rtl/tb.sv", source].entries()) {
    const run = path.join(root, `${index}.smoke`, "latest");
    await fs.mkdir(run, { recursive: true });
    await fs.writeFile(path.join(run, "env_vars"),
      `SIMULATOR=vcs\nGUI=0\nGUI_DEBUG=0\nWAVES=none\nTB_TOP=tb\ndv_root=${root}\n`);
    const log = path.join(run, "run.log");
    logs.push(log);
    await fs.writeFile(log, `cd ${run} && ${simv} -do ${root}/tools/sim.tcl +ntb_random_seed=${index + 1}\n` + failure(file));
  }
  const operation = new AbortController().signal;
  const load = async () => triageVerificationRegression(
    (await importDvsimRegression(root, root, { sourceRoot: root }, operation)).manifest, operation,
  );
  const triage = await load();
  assert.equal(triage.groups.length, 1);
  const [relative, absolute] = triage.groups[0].failures;
  assert.deepEqual([relative.event.source.file, absolute.event.source.file], ["../../rtl/tb.sv", source]);
  assert.equal(resolveRegressionSource(triage.runs[0], relative.event.source.file, path.dirname(relative.file)), source);
  const batch = await regressionRerunTool(root, { path: triage.filename, allGroups: true }, operation);
  assert.deepEqual(batch.groups.map(({ status, occurrences }) => [status, occurrences]), [["reproduced", 1]]);
  const published = await triageVerificationRegression(batch.manifest, operation);
  assert.equal(published.runs[0].sourceWorkingDirectory, compile);
  assert.equal(published.groups[0].key, triage.groups[0].key);

  for (const log of logs) await fs.utimes(log, new Date(0), new Date(0));
  const archived = await load();
  assert.ok(archived.runs.every(run => run.sourceWorkingDirectory === undefined));
});

test("DVsim prebuilt coverage reruns copy the model and isolate new test data", {
  skip: process.platform === "win32",
}, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "wave-dvsim-coverage-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const compile = path.join(root, "default");
  const latest = path.join(root, "0.smoke", "latest");
  const simv = path.join(compile, "simv");
  const database = path.join(compile, "archived.vdb");
  const coverage = "snps/coverage/db";
  await fs.mkdir(latest, { recursive: true });
  await fs.mkdir(path.join(database, coverage, "design"), { recursive: true });
  await fs.mkdir(path.join(database, coverage, "testdata", "old-seed"), { recursive: true });
  await fs.writeFile(path.join(database, coverage, "design", "verilog.design.xml"), "model");
  await fs.writeFile(path.join(database, coverage, "testdata", "old-seed", "sample.xml"), "historical");
  await fs.writeFile(path.join(compile, "build.log"), `cd ${compile} && vcs -o ${simv} -cm line -cm_dir archived.vdb tb.sv\n`);
  await fs.writeFile(simv, "#!" + process.execPath + "\n" + `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const path = require("node:path");
    const database = process.argv[process.argv.indexOf("-cm_dir") + 1];
    assert.equal(database, path.join(process.cwd(), "simv.vdb"));
    const db = path.join(database, "${coverage}");
    const model = path.join(db, "design", "verilog.design.xml");
    assert.equal(fs.readFileSync(model, "utf8"), "model");
    assert.ok(!fs.existsSync(path.join(db, "testdata", "old-seed")));
    fs.mkdirSync(path.join(db, "testdata", "new-seed"), { recursive: true });
    fs.writeFileSync(path.join(db, "testdata", "new-seed", "sample.xml"), "new coverage");
    console.log("replay");
  `, { mode: 0o700 });
  await fs.writeFile(path.join(latest, "env_vars"),
    `SIMULATOR=vcs\nGUI=0\nGUI_DEBUG=0\nWAVES=none\nTB_TOP=tb\ndv_root=${root}\n`);
  await fs.writeFile(path.join(latest, "run.log"),
    `cd ${latest} && ${simv} -do ${root}/tools/sim.tcl -cm line -cm_dir ${database} +ntb_random_seed=2\n`);
  const operation = new AbortController().signal;
  const imported = await importDvsimRegression(root, root, {}, operation);
  const [run] = imported.runs;
  assert.deepEqual(run.rerun.dvsimCoverage, { model: database });
  for (const oldRecipe of [false, true]) {
    if (oldRecipe) {
      const manifest = JSON.parse(await fs.readFile(imported.manifest, "utf8"));
      delete manifest.runs[0].rerun.dvsimCoverage;
      await fs.writeFile(imported.manifest, JSON.stringify(manifest));
    }
    const result = await rerunVerificationRegression(imported.manifest, run.name, operation);
    assert.equal(result.status, "collected");
    assert.equal(result.simulationExit.code, 0);
    assert.deepEqual(result.coverage, { database: path.join(result.output, "simv.vdb"), model: "copied" });
    assert.equal(await fs.readFile(path.join(result.coverage.database, coverage, "testdata", "new-seed", "sample.xml"), "utf8"),
      "new coverage");
  }
  assert.deepEqual(await fs.readdir(path.join(database, coverage, "testdata")), ["old-seed"]);
});

test("DVsim rebuilds can recover a missing executable and isolate compiler outputs", {
  skip: process.platform === "win32",
}, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "wave-dvsim-rebuild-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const build = path.join(root, "default");
  const compile = path.join(build, "fusesoc-work");
  const latest = path.join(root, "0.smoke", "latest");
  await fs.mkdir(path.join(compile, "src"), { recursive: true });
  await fs.mkdir(latest, { recursive: true });
  const simv = path.join(build, "simv");
  const buildLog = path.join(build, "build.log");
  const define = '+define+WW_NAME="test mode"';
  const command = `cd ${compile} && vcs -o ${simv} -Mdir=${simv}.csrc -F ../lists/original.scr -Xcflags='-Wno-error -O2' '${define}' +incdir+../rtl/inc ../rtl/direct.sv -f last.f -load src/probe.so:register_probe ../rtl/probe.so -cm line -cm_hier ../rtl/coverage.cfg+../rtl/extra.cfg -cm_dir original.vdb`;
  await fs.writeFile(buildLog, command + "\n");
  await fs.writeFile(path.join(build, "env_vars"), "CC=/usr/bin/gcc\nCXX=/usr/bin/g++\n");
  await fs.mkdir(path.join(build, "lists", "nested"), { recursive: true });
  await fs.mkdir(path.join(build, "rtl", "inc"), { recursive: true });
  await fs.writeFile(path.join(build, "lists", "original.scr"), "../fusesoc-work/src/tb.sv\n-F $WW_TEST_LIST\n");
  await fs.writeFile(path.join(build, "lists", "extra.f"), "+incdir+${WW_TEST_INC}\n-f nested/leaf.f\n");
  await fs.writeFile(path.join(build, "lists", "nested", "leaf.f"),
    "// keep the comment\n+define+SEED=4'h1\n$WW_TEST_SOURCE\n");
  await fs.writeFile(path.join(build, "rtl", "side.sv"), "module side; endmodule\n");
  await fs.writeFile(path.join(compile, "last.f"), "../rtl/final.sv\n");
  await fs.writeFile(path.join(build, "rtl", "final.sv"), "module final_source; endmodule\n");
  const direct = path.join(build, "rtl", "direct.sv");
  const incdir = "+incdir+" + path.join(build, "rtl", "inc");
  await fs.writeFile(direct, "module direct_source; endmodule\n");
  await fs.writeFile(path.join(compile, "src", "tb.sv"), "module tb; endmodule\n");
  await fs.writeFile(path.join(latest, "run.log"), `cd ${latest} && ${simv} -do ${root}/tools/sim.tcl -cm line -cm_dir ${compile}/original.vdb +ntb_random_seed=2\n`);
  await fs.writeFile(path.join(latest, "env_vars"), `SIMULATOR=vcs\nGUI=0\nGUI_DEBUG=0\nWAVES=none\nTB_TOP=tb\ndv_root=${root}\n`);
  const operation = new AbortController().signal;
  const importRun = () => importDvsimRegression(root, root, { rebuildVcs: true }, operation, () => {
    throw Error("Unexpected waveform");
  });
  const imported = await importRun();
  const [run] = imported.runs;
  assert.equal(run.build, undefined);
  assert.deepEqual(run.rerun.build.args, ["-o", "${output}/build/simv",
    "-Mdir=${output}/build/csrc", "-f", "${output}/build/sources-top-1.f", "-Xcflags=-Wno-error -O2",
    define, incdir, direct,
    "-f", "${output}/build/sources-top-2.f",
    "-load", "${output}/build/src/probe.so:register_probe", path.join(build, "rtl", "probe.so"),
    "-cm", "line", "-cm_hier", [path.join(build, "rtl", "coverage.cfg"), path.join(build, "rtl", "extra.cfg")].join("+"),
    "-cm_dir", "${output}/build/simv.vdb",
    "-cc", "/usr/bin/gcc", "-cpp", "/usr/bin/g++"]);
  assert.equal(run.rerun.run.args[run.rerun.run.args.indexOf("-cm_dir") + 1], "${output}/build/simv.vdb");

  const manifest = JSON.parse(await fs.readFile(imported.manifest, "utf8"));
  assert.equal(manifest.runs[0].rerun.dvsimBuild.cwd, compile);
  assert.deepEqual(manifest.runs[0].rerun.dvsimBuild.filelists, [
    { file: path.join(build, "lists", "original.scr"), base: path.join(build, "lists") },
    { file: path.join(compile, "last.f") },
  ]);
  manifest.runs[0].rerun.build = {
    program: process.execPath,
    env: { WW_TEST_LIST: "extra.f", WW_TEST_INC: "../rtl/inc", WW_TEST_SOURCE: "../rtl/side.sv" },
    args: ["-e", `
    const fs = require("node:fs");
    const assert = require("node:assert/strict");
    const path = require("node:path");
    assert.equal(fs.readFileSync("sources.f", "utf8"),
      ${JSON.stringify(["-f", "sources-top-1.f", '"' + define.replaceAll('"', '\\"') + '"',
        incdir, direct, "-f", "sources-top-2.f", ""].join("\n"))});
    assert.equal(fs.readFileSync("sources-top-1.f", "utf8"), "src/tb.sv\\n-f " + path.resolve("sources-2.f") + "\\n");
    assert.equal(fs.readFileSync("sources-top-2.f", "utf8"), ${JSON.stringify(path.join(build, "rtl", "final.sv"))} + "\\n");
    assert.equal(fs.readFileSync("sources-2.f", "utf8"), "+incdir+" +
      ${JSON.stringify(path.join(build, "rtl", "inc"))} + "\\n-f " + path.resolve("sources-3.f") + "\\n");
    assert.equal(fs.readFileSync("sources-3.f", "utf8"), "// keep the comment\\n+define+SEED=4'h1\\n" +
      ${JSON.stringify(path.join(build, "rtl", "side.sv"))} + "\\n");
    assert.equal(fs.readFileSync("src/tb.sv", "utf8"), "module tb; endmodule\\n");
    fs.writeFileSync("simv", "#!${process.execPath}\\nconsole.log('rerun');\\n", { mode: 0o700 });
  `] };
  await fs.writeFile(imported.manifest, JSON.stringify(manifest));
  const result = await rerunVerificationRegression(imported.manifest, run.name, operation);
  assert.equal(result.status, "collected");
  assert.equal((await triageVerificationRegression(result.manifest, operation)).runs[0].build, result.command.program);
  await assert.rejects(fs.stat(simv), { code: "ENOENT" });
  await fs.writeFile(buildLog, command + " && echo malformed\n");
  const malformed = await importRun();
  assert(!malformed.runs[0].rerun);
  assert((await triageVerificationRegression(malformed.manifest, operation)).gaps.some(
    gap => gap.reason === "rebuildUnavailable",
  ));
});

test("RDA facilitator recipes run combined hooks, retain bucket members and honor reported failures", {
  skip: process.platform === "win32",
}, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "wave-rda-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const evidence = path.join(root, "candidate.log");
  const other = path.join(root, "other.log");
  const failure = "UVM_ERROR tb.sv(5) @ 5 ns: reporter [CHECK] mismatch\n";
  await Promise.all([evidence, other].map(file => fs.writeFile(file, failure)));
  const script = (file, text) => fs.writeFile(path.join(root, file), "#!" + process.execPath + "\n" + text, { mode: 0o700 });
  const build = "build hook";
  const rerun = "rerun hook";
  await script(build, `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    assert.equal(process.env.SNPS_RCA_COMP_OPT, "-kdb -debug_access+all");
    assert.equal(fs.readFileSync(process.argv[2], "utf8"), ${JSON.stringify(evidence + "\n" + other + "\n")});
    console.error("separate build diagnostics");
    console.log("NO_SIMV\\nEMPTY_PATH");
  `);
  await script(rerun, `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const path = require("node:path");
    assert.deepEqual(process.argv.slice(3), [${JSON.stringify(evidence)}, "EMPTY_PATH"]);
    assert.equal(process.env.SNPS_RCA_RUN_OPT, "+collect");
    const dir = path.resolve("vc run");
    fs.mkdirSync(dir);
    fs.copyFileSync(process.argv[3], path.join(dir, "new.log"));
    fs.writeFileSync(path.join(dir, "new.fsdb"), "fixture");
    console.log(dir + "\\nnew.log\\nnew.fsdb");
    console.error("separate run diagnostics");
  `);
  const manifest = path.join(root, "regression.json");
  await fs.writeFile(manifest, JSON.stringify({ version: 1, runs: [
    { name: "case", seed: "42", events: evidence, sourceRoot: root, rerun: {
      rda: { buildScript: build, rerunScript: rerun, compileOptions: "-kdb -debug_access+all", runOptions: "+collect" },
    } },
    { name: "other", seed: "43", events: other, sourceRoot: root },
  ] }));
  const operation = new AbortController().signal;
  const createBackend = () => ({
    async request(method, args) {
      assert.equal(method, "open");
      assert.equal(path.basename(args.path), "new.fsdb");
      return { start: "0", end: "20" };
    },
    dispose() {},
  });
  const batch = await regressionRerunTool(root, { path: manifest, allGroups: true }, operation, createBackend);
  assert.deepEqual(batch.groups.map(group => [group.status, group.occurrences]), [["reproduced", 1]]);
  const result = JSON.parse(await fs.readFile(batch.runs[0].statusFile, "utf8"));
  assert.equal(result.rda.buildStatus, "NO_SIMV");
  assert.equal(result.runLog, path.join(result.rda.workingDirectory, "new.log"));
  assert.equal((await readWaveProject(result.waveProject)).waveform, result.waveform);
  assert.match(await fs.readFile(result.rda.runStderr, "utf8"), /separate run diagnostics/);

  await script(build, 'console.log("FAIL\\n");');
  const failed = await rerunVerificationRegression(manifest, "case", operation, undefined, createBackend);
  assert.equal(failed.status, "buildFailed");
  assert.equal(failed.rda.buildStatus, "FAIL");
  await assert.rejects(fs.stat(failed.rda.runStdout), { code: "ENOENT" });
});

test("regression reruns isolate artifacts, preserve seeds and publish only usable evidence", async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "wave-rerun-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = name => path.join(directory, name);
  const json = (name, value) => fs.writeFile(file(name), JSON.stringify(value));
  const command = (script, args = [], env) => ({
    program: process.execPath, args: ["-e", script, ...args], env,
  });
  await json("candidate.waveproj", {
    format: "wave-workbench-project", version: 1,
    waveform: "old.vcd", view: { chosen: [], start: 0, end: 10 },
  });
  await json("pair.waveproj", {
    format: "wave-workbench-comparison", version: 1,
    reference: "reference.vcd", candidate: "candidate.waveproj",
    pairs: [{ reference: "tb.q", candidate: "tb.q" }],
  });
  const event = { kind: "log", path: "tb", severity: "ERROR", tick: "5", message: "A failed" };
  const waveform = [
    "$timescale 1ns $end", "$scope module tb $end", "$var wire 1 ! q $end",
    "$upscope $end", "$enddefinitions $end", "#0", "0!", "#5", "1!", "",
  ].join("\n");
  const valid = {
    build: command("require('node:fs').writeFileSync('input', process.env.TEST_SEED)", [], { TEST_SEED: "${seed}" }),
    run: command(`
      const fs = require("node:fs");
      if (fs.readFileSync("input", "utf8") !== process.argv[1]) process.exit(9);
      fs.writeFileSync("fresh.vcd", ${JSON.stringify(waveform)});
      console.log(${JSON.stringify(JSON.stringify(event))});
      process.exitCode = 3;
    `, ["${seed}"]),
    waveform: "fresh.vcd",
  };
  const entry = (name, rerun) => ({
    name, seed: "42", scale: "1ns", project: "candidate.waveproj",
    comparison: "pair.waveproj", rerun,
  });
  await json("regression.json", {
    version: 1, reference: "reference.vcd",
    runs: [
      entry("valid", valid),
      entry("build error", { ...valid, build: command("process.exit(7)") }),
      entry("cancel", { ...valid, build: undefined,
        run: command("console.log('started'); setInterval(() => {}, 1000)") }),
    ],
  });
  const invoke = (name, signal = new AbortController().signal) =>
    rerunVerificationRegression(file("regression.json"), name, signal);
  const [first, second, broken] = await Promise.all([
    invoke("valid"), invoke("valid"), invoke("build error"),
  ]);
  assert.notEqual(first.output, second.output);
  for (const report of [first, second]) {
    assert.equal(report.status, "collected");
    assert.equal(report.simulationExit.code, 3);
    assert.equal((await readWaveProject(report.waveProject)).waveform, report.waveform);
    assert.equal((await readComparisonProject(report.comparisonProject)).candidate, report.waveProject);
    const triage = await triageVerificationRegression(report.manifest, new AbortController().signal);
    assert.equal(triage.groups[0].failures[0].event.tick, "5");
    assert.equal(triage.runs[0].seed, "42");
  }
  assert.equal(broken.status, "buildFailed");
  assert.equal(broken.buildExit.code, 7);
  await assert.rejects(fs.access(broken.runLog), { code: "ENOENT" });

  const controller = new AbortController();
  const task = invoke("cancel", controller.signal);
  try {
    const outputs = new Set([first.output, second.output, broken.output].map(directory => path.basename(directory)));
    const timeout = AbortSignal.timeout(5000);
    for (;;) {
      timeout.throwIfAborted();
      const active = (await fs.readdir(file("reruns"))).find(name => !outputs.has(name));
      if (active) {
        const log = await fs.readFile(file("reruns/" + active + "/run.log"), "utf8").catch(() => "");
        if (log.includes("started")) break;
      }
      await delay(25);
    }
  } finally {
    controller.abort();
    const cancelled = await task;
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.manifest, undefined);
    assert.equal(JSON.parse(await fs.readFile(cancelled.statusFile)).status, "cancelled");
  }
});

const vcsCheckpointManifest = process.env.WAVE_TEST_OPENTITAN_RERUN_CHECKPOINT;
test("group reruns share a representative and distinguish reproduced and unavailable failures", async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "wave-rerun-groups-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = name => path.join(directory, name);
  const event = (name, tick) => JSON.stringify({
    kind: "log", severity: "ERROR", path: "tb." + name, tick,
  });
  await fs.writeFile(file("previous.jsonl"), [
    event("returned", "18"), event("gone", "14"), event("returned", "9"), event("shifted", "10"), "",
  ].join("\n"));
  await fs.writeFile(file("unavailable.jsonl"), event("unavailable", "3") + "\n");
  await fs.writeFile(file("candidate.waveproj"), JSON.stringify({
    format: "wave-workbench-project", version: 1,
    waveform: "old.vcd", view: { chosen: [], start: 0, end: 20 },
  }));
  const run = (name, events, rerun) => ({
    name, events, seed: "42", scale: "1ns", project: "candidate.waveproj", rerun,
  });
  await fs.writeFile(file("regression.json"), JSON.stringify({
    version: 1, reference: "reference.vcd",
    runs: [
      run("no recipe", "unavailable.jsonl"),
      run("available", "previous.jsonl", {
        waveform: "fresh.vcd",
        run: { program: process.execPath, args: ["-e",
          `require("node:fs").writeFileSync("fresh.vcd", "$enddefinitions $end\\n#0\\n#9\\n"); console.log(${JSON.stringify(event("returned", "9"))}); console.log(${JSON.stringify(event("shifted", "8"))});`,
        ] },
      }),
    ],
  }));
  const report = await regressionRerunTool(directory, { path: "regression.json", allGroups: true },
    AbortSignal.timeout(5000));
  assert.equal(report.runs.length, 1);
  assert.equal(report.runs[0].status, "collected");
  assert.equal(report.groups.find(x => x.label === "tb.returned").record, 3);
  assert.deepEqual(Object.fromEntries(report.groups.map(x => [x.label, x.status])), {
    "tb.returned": "reproduced", "tb.gone": "notObserved", "tb.unavailable": "missingRecipe", "tb.shifted": "reproduced",
  });
  const timing = report.groups.map(({ label, representativeTimeFs, rerunFirstTimeFs, representativeTiming }) =>
    [label, representativeTimeFs, rerunFirstTimeFs, representativeTiming]);
  assert.deepEqual(timing.find(([label]) => label === "tb.returned"), ["tb.returned", "9000000", "9000000", "sameTime"]);
  assert.deepEqual(timing.find(([label]) => label === "tb.shifted"), ["tb.shifted", "10000000", "8000000", "differentTime"]);
  const returned = report.groups.find(({ label }) => label === "tb.returned");
  assert.equal(returned.original.file, file("previous.jsonl"));
  assert.equal(returned.original.event.record, 3);
  assert.equal(returned.rerun.event.record, 1);
  assert.equal(path.basename(returned.rerun.project), "collected.waveproj");
  assert.equal(report.groups.find(({ label }) => label === "tb.gone").rerun, undefined);
  assert.equal((await triageVerificationRegression(report.manifest, AbortSignal.timeout(5000))).groups.length, 2);
  const keys = report.groups.filter(({ label }) => label !== "tb.unavailable").map(({ key }) => key);
  const selected = await regressionRerunTool(directory, { path: "regression.json", groups: [...keys, keys[0]] },
    AbortSignal.timeout(5000));
  assert.equal(selected.runs.length, 1);
  assert.deepEqual(selected.groups.map(({ key, status }) => [key, status]),
    report.groups.filter(({ key }) => keys.includes(key)).map(({ key, status }) => [key, status]));
  for (const groups of [[], [keys[0], "missing group"]])
    await assert.rejects(regressionRerunTool(directory, { path: "regression.json", groups },
      AbortSignal.timeout(5000)), /exact failure group keys|failure group not found/);
});

test("VCS regression checkpoint opens in a new native debug session before the failure", {
  skip: !vcsCheckpointManifest,
  timeout: 30000,
}, async t => {
  const name = "OpenTitan arbiter seed 42";
  const report = await rerunVerificationRegression(
    vcsCheckpointManifest, name, AbortSignal.timeout(20000), { record: 5 },
  );
  t.after(() => fs.rm(report.output, { recursive: true, force: true }));
  assert.equal(report.status, "collected", report.error);
  assert.equal(report.checkpoint.timeFs, "270000000");
  assert.equal(report.checkpoint.failureFs, "275000000");
  const original = await fs.readFile(report.waveform);
  const debug = new AutomationDebugger({
    root: report.output,
    active: () => undefined,
    start: () => { throw Error("Expected a VCS UCLI launch."); },
    stop: () => {},
  });
  t.after(() => debug.dispose());
  const request = (command, args = {}) =>
    debug.request({ command, arguments: args }, AbortSignal.timeout(8000));
  await request("initialize");
  const launched = await request("launch", report.checkpoint.debugConfiguration);
  assert.ok(launched.events.some(({ event, body }) =>
    event === "capabilities" && body.capabilities.supportsStepBack === false));
  await request("configurationDone");
  assert.equal((await request("evaluate", { expression: "$timeFs" })).body.result, "270000000");
  const stopped = await request("waveRunToTime", { timeFs: "280000000" });
  assert.equal(stopped.body.timeFs, "280000000");
  assert.match(stopped.body.output, /RoundRobinPointerWins_A: started at 275000ps failed at 275000ps/);
  await request("terminate");
  assert.deepEqual(await fs.readFile(report.waveform), original);
});
