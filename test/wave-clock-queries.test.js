// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { runClockQuery } = require("../dist/wave-clock-queries");

function batch(traces, start = 0n, end = 20n, limit = 500) {
  return {
    start,
    end,
    limit,
    scale: "1ps",
    signal: new AbortController().signal,
    traces: new Map(
      Object.entries(traces).map(([name, events]) => [
        name,
        {
          width: events[0][1].length,
          events: events.map(([tick, bits]) => [BigInt(tick), bits]),
        },
      ]),
    ),
  };
}

test("clock sampling preserves exact ticks, settled values and clean edge counts", async () => {
  const tick = 9007199254740999n;
  const source = batch(
    {
      clk: [
        [tick - 1n, "0"],
        [tick, "1"],
        [tick + 2n, "0"],
        [tick + 3n, "x"],
        [tick + 4n, "1"],
        [tick + 5n, "0"],
        [tick + 7n, "1"],
      ],
      data: [
        [tick + 2n, "xz"],
        [tick + 7n, "10"],
      ],
    },
    tick,
    tick + 7n,
    2,
  );
  const result = await runClockQuery(
    "wave_sample_at_clock",
    {
      clock: "clk",
      edge: "both",
      signals: ["clk", "data"],
    },
    source,
  );
  assert.deepEqual(result.cycles, [
    { tick: String(tick), edge: "rising", values: { clk: "1", data: null } },
    {
      tick: String(tick + 2n),
      edge: "falling",
      values: { clk: "0", data: "xz" },
    },
  ]);
  assert.equal(result.totalCount, 4);
  assert.equal(result.truncated, true);
});

test("event-driven folding ignores uncertain edges and completes pending work before opening a request", async () => {
  const source = batch({
    req: [
      [0, "1"],
      [1, "x"],
      [2, "1"],
      [3, "0"],
      [4, "1"],
      [5, "0"],
      [6, "1"],
    ],
    ack: [
      [0, "0"],
      [6, "1"],
      [7, "0"],
      [8, "1"],
      [9, "0"],
      [10, "1"],
    ],
  });
  const result = await runClockQuery(
    "wave_fold_transactions",
    {
      begin: [{ signal: "req", value: "1" }],
      finish: [{ signal: "ack", value: "1" }],
    },
    source,
  );
  assert.deepEqual(result.transactions, [
    { status: "complete", startTick: "4", endTick: "6", durationTicks: "2" },
    { status: "complete", startTick: "6", endTick: "8", durationTicks: "2" },
    { status: "unmatchedEnd", endTick: "10" },
  ]);
  assert.equal(result.undecidable.begin, 3);
});

test("clocked folding captures back-to-back requests and pairs out-of-order responses by ID", async () => {
  const source = batch(
    {
      clk: Array.from({ length: 10 }, (_, tick) => [tick, String(tick % 2)]),
      req: [
        [0, "0"],
        [1, "1"],
        [5, "0"],
        [7, "1"],
        [9, "0"],
      ],
      ack: [
        [0, "0"],
        [5, "1"],
      ],
      rid: [
        [0, "01"],
        [3, "10"],
        [7, "1x"],
      ],
      aid: [
        [0, "00"],
        [5, "10"],
        [7, "01"],
        [9, "1x"],
      ],
      data: [
        [1, "00"],
        [3, "01"],
        [5, "11"],
        [7, "10"],
      ],
    },
    0n,
    9n,
    2,
  );
  const args = {
    clock: "clk",
    requestId: "rid",
    responseId: "aid",
    fields: ["data"],
    begin: [{ signal: "req", value: "1" }],
    finish: [{ signal: "ack", value: "1" }],
  };
  const result = await runClockQuery("wave_fold_transactions", args, source);
  assert.deepEqual(result.transactions, [
    {
      status: "complete",
      startTick: "1",
      endTick: "7",
      durationTicks: "6",
      id: "01",
      fieldsAtStart: { data: "00" },
      fieldsAtEnd: { data: "10" },
    },
    {
      status: "complete",
      startTick: "3",
      endTick: "5",
      durationTicks: "2",
      id: "10",
      fieldsAtStart: { data: "01" },
      fieldsAtEnd: { data: "11" },
    },
  ]);
  assert.equal(result.matched, 2);
  assert.equal(result.open, 1);
  assert.equal(result.unmatchedEnds, 1);
  assert.equal(result.totalCount, 4);
  assert.equal(result.unknownIds, 2);
  assert.equal(result.truncated, true);
  const all = await runClockQuery("wave_fold_transactions", args, {
    ...source,
    limit: 4,
  });
  assert.deepEqual(all.transactions.slice(2), [
    {
      status: "incomplete",
      startTick: "7",
      id: "1x",
      unknownId: true,
      fieldsAtStart: { data: "10" },
    },
    {
      status: "unmatchedEnd",
      endTick: "9",
      id: "1x",
      unknownId: true,
      fieldsAtEnd: { data: "10" },
    },
  ]);
});

test("clock sampling yields so an in-flight query can be cancelled", async () => {
  const controller = new AbortController();
  const source = batch(
    {
      clk: Array.from({ length: 8192 }, (_, tick) => [tick, String(tick % 2)]),
    },
    0n,
    8191n,
    1,
  );
  const pending = runClockQuery(
    "wave_sample_at_clock",
    {
      clock: "clk",
      signals: ["clk"],
    },
    { ...source, signal: controller.signal },
  );
  setImmediate(() => controller.abort());
  await assert.rejects(pending, { name: "AbortError" });
});

test("wide held samples respect the response budget and retain the full edge count", async () => {
  const source = batch(
    {
      clk: Array.from({ length: 1000 }, (_, tick) => [tick, String(tick % 2)]),
      data: [[0, "0".repeat(4096)]],
    },
    0n,
    999n,
  );
  const result = await runClockQuery(
    "wave_sample_at_clock",
    {
      clock: "clk",
      signals: ["data"],
    },
    source,
  );
  assert.ok(result.count > 0 && result.count < source.limit);
  assert.equal(result.count, result.rowLimit);
  assert.equal(result.totalCount, 500);
  assert.equal(result.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 1024 * 1024);
});
