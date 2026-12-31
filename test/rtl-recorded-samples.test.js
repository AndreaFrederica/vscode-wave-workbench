// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { attachRecordedTaskTransfers, readExecutionEvidence } = require("../dist/rtl-execution");
const { recordedTraceWindow } = require("../dist/rtl-recorded-samples");

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wave-slot-history-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const waveform = path.join(dir, "example.fsdb");
  const log = path.join(dir, "events.jsonl");
  await fs.writeFile(waveform, "test");
  const header = {
    format: "wave-workbench-execution", schemaVersion: 1, scale: "1ps", buildId: "test",
    waveformSha256: createHash("sha256").update("test").digest("hex"), statements: {},
    observationCoverage: {
      start: "0", overrideEvents: true,
      signals: [
        { instance: "tb.gen[1]", signal: "q", width: 4, initialValue: "X00Z" },
        { instance: "tb", signal: "hold", width: 1, initialValue: "z" },
      ],
    },
  };
  const write = async (changes, tick) => {
    const rows = changes.map(([time, value], ordinal) => ({
      tick: time, value, ordinal, instance: "tb.gen[1]", signal: "q", kind: "signal-value-changed",
    }));
    const end = { type: "end", tick, eventCount: rows.length };
    await fs.writeFile(log, [header, ...rows, end].map(row => JSON.stringify(row)).join("\n"));
  };
  const selection = {
    root: 1,
    signals: new Map([[1, "tb.gen[1].q"], [2, "tb.hold"], [3, "tb.missing"]]),
  };
  const read = (tick, signal) => recordedTraceWindow(log, waveform, "1ps", tick, selection, signal);
  return { header, selection, log, waveform, read, write };
}

test("VPI projection preserves startup, held X/Z and stable slots without renumbering callbacks", async t => {
  const { read, write, selection, log, waveform } = await fixture(t);
  const tick = "9007199254740993";
  await write([["0", "x10z"], ["3", "1010"], ["3", "x10z"], [tick, "0111"]], tick);
  const { readWindow, watchNames } = await read(tick);
  assert.deepEqual(watchNames(), ["tb.gen[1].q", "tb.hold"]);
  const [q, hold, missing] = readWindow().observations;
  assert.deepEqual(q.history, [{ tick: "0", value: "x10z" }, { tick, value: "0111" }]);
  assert.equal(hold.value, "z");
  assert.deepEqual(hold.history, [{ tick: "0", value: "z" }]);
  assert.equal(missing.status, "unavailable");
  assert.deepEqual(missing.history, []);
  assert.equal(readWindow("3").observations[0].initial.value, "x10z");
  assert.throws(() => readWindow("9007199254740994"), /before/);
  const evidence = await readExecutionEvidence(log, waveform, "1ps", "tb.gen[1]", "q", "0", tick);
  assert.deepEqual(evidence.events.map(e => e.ordinal), [0, 1, 2, 3]);
  assert.equal(evidence.observationCoverage.overrideEvents, true);
  assert.equal(evidence.observationCoverage.initialValue, "X00Z");
  selection.bindings = new Map([[1, { name: "q[0:3]", width: 1, sourceWidth: 4, bitOffset: 0 }]]);
  const projected = (await read("3")).readWindow();
  assert.equal(projected.observations[0].bit, 3);
  assert.equal(projected.observations[0].value, "z");
  assert.equal(projected.wholeRoot.value, "x10z");
});

test("a watched VCS recording shares the verified prefix across slots and covered writes", async t => {
  const { read, header, log, waveform } = await fixture(t);
  const target = { instance: "tb.gen[1]", signal: "q" };
  const site = { ...target, statementId: "load", processId: "writer", writeKind: "nonblocking" };
  header.statements.load = { file: "tb.sv", line: 12, column: 3 };
  header.coverage = [{ ...target, start: "0", writers: ["writer"] }];
  const events = [
    { ...site, tick: "1", kind: "assignment-evaluated", ordinal: 0, value: "10xz" },
    { instance: "tb", signal: "hold", tick: "2", kind: "signal-value-changed", ordinal: 1, value: "1" },
    { ...site, tick: "3", kind: "assignment-committed", ordinal: 2, evaluationOrdinal: 0, value: "10xz" },
    { ...target, tick: "3", kind: "signal-value-changed", ordinal: 3, value: "10xz" },
    { ...site, tick: "5", kind: "assignment-evaluated", ordinal: 4, value: "1010" },
  ];
  const save = () => fs.writeFile(log, [
    header, ...events, { type: "end", tick: "6", eventCount: events.length },
  ].map(JSON.stringify).join("\n"));
  await save();
  assert.equal((await read("6")).readWindow().observations[0].value, "10xz");
  const stream = t.mock.method(require("node:fs"), "createReadStream");
  const query = (start, end) => readExecutionEvidence(log, waveform, "1ps", target.instance, "q", start, end);
  const pending = await query("0", "1");
  assert.deepEqual(pending.coverage.gaps, ["pendingEvaluation"]);
  assert.equal(pending.coverage.checkedThrough, "1");
  const committed = await query("2", "3");
  assert.deepEqual(committed.events.map(event => event.ordinal), [2, 3]);
  assert.equal(committed.cursor.latestCommit.evaluationOrdinal, 0);
  assert.equal(committed.coverage.checkedThrough, "4");
  committed.coverage.declared.writers.length = 0;
  committed.events[0].value = "0000";
  const repeated = await query("0", "4");
  assert.deepEqual(repeated.coverage.declared.writers, ["writer"]);
  assert.equal(repeated.cursor.latestCommit.value, "10xz");
  assert.equal((await query("0", "6")).cursor, undefined);
  assert.equal((await read("2")).readWindow().observations[1].value, "1");
  await attachRecordedTaskTransfers(log, waveform, "1ps", "3", {}, {}, new Set());
  assert.equal(stream.mock.callCount(), 0);

  // A slot query validates the callback stream. A later writer query must
  // still check its evaluation/commit pair, including a pre-window evaluation.
  events[2].value = "1111";
  await save();
  await read("6");
  await assert.rejects(query("2", "3"), /outcome does not match/);
  assert.equal(stream.mock.callCount(), 1);
});

test("VPI projection checks identity, coverage and malformed or older headers before returning samples", async t => {
  const { read, write, header, log, waveform } = await fixture(t);
  await write([["1", "0101"]], "2");
  await assert.rejects(read("3"), /recording ends/);
  await assert.rejects(read("2", AbortSignal.abort()), /abort/i);
  const text = await fs.readFile(log, "utf8");
  await fs.writeFile(log, text.replace('"ordinal":0', '"ordinal":1').replace('"eventCount":1', '"eventCount":2'));
  await assert.rejects(read("2"), /missing event ordinals/);
  const coverage = header.observationCoverage;
  for (const invalid of ["?", "000", "Xxz!", 1234]) {
    coverage.signals[0].initialValue = invalid;
    await write([], "2");
    await assert.rejects(read("2"), /Unsupported execution trace header/);
  }
  delete coverage.signals[0].initialValue;
  await write([], "2");
  await assert.rejects(read("2"), /Rebuild the VPI probe/);
  const legacy = await readExecutionEvidence(log, waveform, "1ps", "tb.gen[1]", "q", "0", "2");
  assert.equal(legacy.observationCoverage.status, "complete");
  coverage.start = "1";
  await write([], "2");
  await assert.rejects(read("2"), /from tick 0/);
  await fs.writeFile(waveform, "changed");
  await assert.rejects(read("2"), /hash mismatch/);
});

test("dense slot histories survive the execution response cap and a wide watch header", async t => {
  const { read, write, header } = await fixture(t);
  for (let i = 0; i < 1024; i++) header.observationCoverage.signals.push({
    instance: "tb", signal: `bus${i}`, width: 4096, initialValue: "x".repeat(4096),
  });
  await write(Array.from({ length: 3000 }, (_, i) => [String(i + 1), i % 2 ? "0000" : "1111"]), "3000");
  const { readWindow } = await read("3000");
  const q = readWindow("2999").observations[0];
  assert.deepEqual(q.initial, { tick: "2998", value: "0000" });
  assert.deepEqual(q.history, [{ tick: "2999", value: "1111" }, { tick: "3000", value: "0000" }]);
});
