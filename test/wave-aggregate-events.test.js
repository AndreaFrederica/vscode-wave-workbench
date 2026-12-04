// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readVhdlAggregateTick } = require("../dist/wave-aggregate-events");
const { recordedChangeMatches } = require("../dist/wave-ordered-projection");

test("VHDL aggregate trace separates recorded sequence from comparison and four-state ordinals", async () => {
  const members = [
    { id: "1", scope: "tb.rec", name: "data", width: 1, vhdlStdLogic: true },
    { id: "2", scope: "tb.rec", name: "tag", width: 1, vhdlStdLogic: true },
  ];
  const descriptor = { members, vhdlAggregate: true, width: 2, supported: true };
  const signal = new AbortController().signal;
  const blocks = {
    "1": { events: [["0", "-"], ["5", "0"], ["5", "-"]], eventSequence: [5, 2, 4] },
    "2": { events: [["0", "-"], ["5", "X"], ["5", "-"], ["5", "X"], ["5", "-"]], eventSequence: [6, 3, 5, 6, 7] },
  };
  const source = {
    meta: { start: "0", supportsOrderedHistory: true, supportsEventSequence: true },
    backend: { request: async (_method, { signals }) => ({ [signals[0]]: blocks[signals[0]] }) },
  };
  const collect = async recorded => {
    const samples = await readVhdlAggregateTick(source, members, 5n, signal, recorded);
    return Array.from(samples, ({ order, sequence, compared, memberValues }) =>
      [order, sequence, compared, memberValues().map(member => [member.order, member.traceOrder])]);
  };
  assert.deepEqual(await collect(true), [
    [0, undefined, "00", [[0, 0], [0, 0]]],
    [1, 2, "x0", [[1, 1], [0, 0]]],
    [2, 3, "x1", [[1, 1], [1, undefined]]],
    [3, 4, "01", [[2, 2], [1, undefined]]],
    [4, 5, "00", [[2, 2], [2, undefined]]],
    [5, 6, "01", [[2, 2], [3, undefined]]],
    [6, 7, "00", [[2, 2], [4, undefined]]],
  ]);
  assert.deepEqual(await collect(false), [
    [0, undefined, "00", [[0, 0], [0, 0]]],
    [1, undefined, "x1", [[1, 1], [1, undefined]]],
    [2, undefined, "00", [[2, 2], [2, undefined]]],
    [3, undefined, "01", [[2, 2], [3, undefined]]],
    [4, undefined, "00", [[2, 2], [4, undefined]]],
  ]);
  assert.deepEqual(await recordedChangeMatches(source, descriptor, 5n, "01", signal),
    { status: "ambiguous", orders: [3, 5] });
  source.meta.supportsEventSequence = false;
  await assert.rejects(collect(true), /does not establish the order/);
  assert.equal((await collect(false)).length, 5);
});
