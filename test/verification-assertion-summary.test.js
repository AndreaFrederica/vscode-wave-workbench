// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { summarizeAssertionAttempts } = require("../dist/verification-assertion-summary");

test("assertion attempt summary groups paths and preserves result counts and records", () => {
  const summaries = summarizeAssertionAttempts([
    { kind: "assertion", path: "tb.a", result: "fail", attempt: "1", tick: "3", endTick: "4", record: 4 },
    { kind: "assertion", path: "tb.a", result: "pass", attempt: "2", tick: "7", endTick: "8", record: 9 },
    { kind: "assertion", path: "tb.b", result: "vacuous", attempt: "1", tick: "5", endTick: "5", record: 6 },
    { kind: "log", path: "tb.a", severity: "ERROR", record: 10 },
  ]);
  assert.deepEqual(summaries, [
    {
      path: "tb.a", attempts: 2, results: { fail: 1, pass: 1 },
      firstTimeFs: "4", lastTimeFs: "8", records: [4, 9],
    },
    {
      path: "tb.b", attempts: 1, results: { vacuous: 1 },
      firstTimeFs: "5", lastTimeFs: "5", records: [6],
    },
  ]);
});
