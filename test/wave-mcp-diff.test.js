// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { diffMcpWaveforms } = require("../dist/wave-mcp-diff");
const { runWaveDiff } = require("../dist/wave-run-diff");

const repo = process.env.WAVE_DIFF_TEST_REPO || path.resolve(__dirname, "..");
const context = { asAbsolutePath: (file) => path.join(repo, file) };
const config = { get: () => undefined };

function setup(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "wave-mcp-diff-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const write = (name, declarations, initial, changes) => {
    fs.writeFileSync(
      path.join(workspace, name),
      [
        "$timescale 1ns $end",
        "$scope module tb $end",
        ...declarations.map(
          ([id, signal]) => `$var wire 1 ${id} ${signal} $end`,
        ),
        "$upscope $end",
        "$enddefinitions $end",
        "#0",
        ...initial,
        ...changes.flatMap(([tick, ...values]) => ["#" + tick, ...values]),
        "",
      ].join("\n"),
    );
  };
  const call = (args, override) => {
    const signal = new AbortController().signal;
    return diffMcpWaveforms(workspace, args, signal, (options, operation) =>
      runWaveDiff(
        "wave_diff",
        { ...options, ...override },
        workspace,
        context,
        () => config,
        () => {},
        operation,
        true,
      ),
    );
  };
  return { write, call };
}

test("Tencent diff uses the reference catalogue, reports missing paths and samples clean rising edges", async (t) => {
  const { write, call } = setup(t);
  const a = [
    ["!", "clk"],
    ["a", "data"],
    ["m", "reference_only"],
  ];
  const b = [
    ["!", "clk"],
    ["a", "data"],
    ["z", "candidate_only"],
  ];
  write(
    "a.vcd",
    a,
    ["0!", "0a", "0m"],
    [
      [5, "1!", "1a"],
      [10, "0!"],
      [15, "1!", "0a"],
    ],
  );
  write(
    "b.vcd",
    b,
    ["0!", "0a", "0z"],
    [
      [5, "1!"],
      [10, "0!"],
      [15, "1!", "1a"],
    ],
  );
  const args = { fst_paths: ["a.vcd", "b.vcd"] };
  const raw = await call(args);
  assert.deepEqual(raw.compared, {
    signals: 2,
    identical: 1,
    diverging: 1,
    missing_in_one: 1,
  });
  assert.deepEqual(raw.first_divergence, { time: "5ns", time_units: 5 });
  assert.deepEqual(raw.diverging_signals[0].groups, { 0: [1], 1: [0] });
  const aligned = await call({
    ...args,
    signals: ["tb.data"],
    scope: "ignored",
    clock: "tb.clk",
    after: "5ns",
  });
  assert.equal(aligned.sampling, "clock-aligned");
  assert.deepEqual(aligned.first_divergence, { time: "15ns", time_units: 15 });
  assert.equal(aligned.diverging_signals[0].value_a, "0");
  assert.equal(aligned.diverging_signals[0].value_b, "1");
  assert.deepEqual(
    (
      await call({
        ...args,
        signals: ["tb.data"],
        scope: "ignored",
        clock: "tb.clk",
        after: "5000ps",
      })
    )._fp,
    aligned._fp,
  );
  const unmatched = await call({ ...args, signals: ["tb.reference_only"] });
  assert.deepEqual(unmatched.missing_examples, ["tb.reference_only"]);
  const missing = await call({ ...args, clock: "tb.reference_only" });
  assert.deepEqual(missing.missing_in, ["b.vcd"]);
  assert.equal(missing.parameter, "clock");
  assert.equal((await call({ ...args, after: "someday" })).parameter, "after");
});

test("Tencent diff paginates large transition histories and marks a limited comparison truncated", async (t) => {
  const { write, call } = setup(t);
  const signals = Array.from({ length: 16 }, (_, index) => [
    `x${index}`,
    `d${index}`,
  ]);
  const initial = signals.map(([id]) => "0" + id);
  const changes = Array.from({ length: 3200 }, (_, index) => [
    index + 1,
    ...signals.map(([id]) => (index % 2 ? "0" : "1") + id),
  ]);
  const modified = changes.map((values) => [...values]);
  modified.at(-1)[1] = "1x0";
  write("a.vcd", signals, initial, changes);
  write("b.vcd", signals, initial, modified);
  const args = { fst_paths: ["a.vcd", "b.vcd"] };
  const full = await call(args);
  assert.equal(full.coverage, "complete");
  assert.deepEqual(full.first_divergence, { time: "3.2us", time_units: 3200 });
  const limited = await call(args, { eventLimit: 2 });
  assert.equal(limited.coverage, "truncated");
  assert.equal(limited.first_divergence, null);
});
