// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  runWindowQuery,
  windowQuerySignals,
} = require("../dist/wave-window-queries");

function batch(start, end, entries, limit = 500) {
  return {
    start,
    end,
    scale: "1ps",
    limit,
    signal: new AbortController().signal,
    traces: new Map(
      Object.entries(entries).map(([name, [width, events]]) => [
        name,
        { width, events },
      ]),
    ),
  };
}

test("window search evaluates all same-tick changes and preserves unknown time", async () => {
  const start = 18446744073709551616n;
  const args = {
    conditions: [
      { signal: "tb.valid", value: "1" },
      { signal: "tb.bus", otherSignal: "tb.expected", operator: "equal" },
    ],
  };
  assert.deepEqual(windowQuerySignals("wave_find_windows", args), [
    "tb.valid",
    "tb.bus",
    "tb.expected",
  ]);
  const result = await runWindowQuery(
    "wave_find_windows",
    args,
    batch(
      start,
      start + 20n,
      {
        "tb.valid": [
          1,
          [
            [start - 1n, "0"],
            [start + 3n, "1"],
            [start + 11n, "0"],
            [start + 18n, "1"],
          ],
        ],
        "tb.bus": [
          3,
          [
            [start, "0x0"],
            [start + 5n, "100"],
            [start + 13n, "001"],
            [start + 18n, "111"],
          ],
        ],
        "tb.expected": [
          3,
          [
            [start + 4n, "100"],
            [start + 18n, "111"],
            [start + 20n, "000"],
          ],
        ],
      },
      1,
    ),
  );
  assert.deepEqual(result, {
    start: String(start),
    end: String(start + 20n),
    timescale: "1ps",
    windows: [
      {
        start: String(start + 5n),
        end: String(start + 11n),
        duration: "6",
        openEnded: false,
      },
    ],
    totalWindows: 2,
    undecidableTicks: "2",
    truncated: true,
  });
});

test("window search combines explicit X/Z patterns and minimum duration under any", async () => {
  const result = await runWindowQuery(
    "wave_find_windows",
    {
      mode: "any",
      minDuration: "4",
      conditions: [
        { signal: "tb.a", value: "x?" },
        { signal: "tb.b", value: "0", operator: "notMatches" },
      ],
    },
    batch(0n, 20n, {
      "tb.a": [
        2,
        [
          [0n, "00"],
          [5n, "xz"],
          [10n, "00"],
          [13n, "x1"],
          [16n, "11"],
        ],
      ],
      "tb.b": [
        1,
        [
          [2n, "z"],
          [8n, "1"],
          [11n, "0"],
        ],
      ],
    }),
  );
  assert.deepEqual(result.windows, [
    { start: "5", end: "11", duration: "6", openEnded: false },
  ]);
  assert.equal(result.totalWindows, 1);
  assert.equal(result.undecidableTicks, "5");
});

test("activity retains missing samples, exact boundaries, overlapping X/Z time and scalar edge counts", async () => {
  const result = await runWindowQuery(
    "wave_activity",
    { signals: ["tb.clock", "tb.bus", "tb.absent"] },
    batch(2n, 18n, {
      "tb.clock": [
        1,
        [
          [1n, "0"],
          [2n, "1"],
          [4n, "0"],
          [7n, "x"],
          [14n, "1"],
          [18n, "0"],
        ],
      ],
      "tb.bus": [
        2,
        [
          [6n, "xz"],
          [8n, "10"],
        ],
      ],
      "tb.absent": [1, []],
    }),
  );
  assert.deepEqual(result.signals[0], {
    signal: "tb.clock",
    width: 1,
    changes: 4,
    rises: 1,
    falls: 1,
    firstChange: "2",
    lastChange: "14",
    initialValue: "1",
    finalValue: "1",
    constant: false,
    knownTicks: "9",
    xTicks: "7",
    zTicks: "0",
    missingTicks: "0",
    xRatio: 0.4375,
    zRatio: 0,
    missingRatio: 0,
    longestStable: { start: "7", end: "14", duration: "7", value: "x" },
  });
  assert.deepEqual(result.signals[1], {
    signal: "tb.bus",
    width: 2,
    changes: 1,
    rises: 0,
    falls: 0,
    firstChange: "8",
    lastChange: "8",
    initialValue: null,
    finalValue: "10",
    constant: false,
    knownTicks: "10",
    xTicks: "2",
    zTicks: "2",
    missingTicks: "4",
    xRatio: 0.125,
    zRatio: 0.125,
    missingRatio: 0.25,
    longestStable: { start: "8", end: "18", duration: "10", value: "10" },
  });
  assert.equal(result.signals[2].constant, null);
  assert.equal(result.signals[2].missingRatio, 1);
  assert.equal(result.signals[2].longestStable, null);
  assert.equal(result.truncated, false);
});

test("window queries reject malformed patterns or mixed comparison operands", async () => {
  const input = batch(0n, 8n, { "tb.n": [2, [[0n, "11"]]] });
  await assert.rejects(
    () =>
      runWindowQuery(
        "wave_find_windows",
        { conditions: [{ signal: "tb.n", value: "1" }] },
        input,
      ),
    /signal width/,
  );
  assert.throws(
    () =>
      windowQuerySignals("wave_find_windows", {
        conditions: [
          {
            signal: "tb.n",
            value: "10",
            otherSignal: "tb.other",
            operator: "greater",
          },
        ],
      }),
    /requires either/,
  );
});

test("nested four-state predicates support bit selection, case equality and minimum physical duration", async () => {
  const sig = (name) => ({ k: "sig", name });
  const bin = (op, l, r) => ({ k: "bin", op, l, r });
  const args = {
    minDuration: "4ps",
    predicate: bin(
      "LogicalAnd",
      { k: "un", op: "LogicalNot", a: sig("tb.reset") },
      {
        k: "cond",
        cond: sig("tb.select"),
        t: bin("CaseEquality", sig("tb.bus"), { k: "const", lit: "4'b1x_z0" }),
        f: bin(
          "GreaterThan",
          {
            k: "bitselect",
            base: bin("BinaryXor", sig("tb.bus"), { k: "const", lit: "4'hf" }),
            idx: 0,
          },
          { k: "const", lit: "0" },
        ),
      },
    ),
  };
  assert.deepEqual(windowQuerySignals("wave_find_windows", args), [
    "tb.reset",
    "tb.select",
    "tb.bus",
  ]);
  const result = await runWindowQuery(
    "wave_find_windows",
    args,
    batch(
      0n,
      25n,
      {
        "tb.reset": [
          1,
          [
            [0n, "1"],
            [2n, "0"],
            [10n, "x"],
            [14n, "0"],
          ],
        ],
        "tb.select": [
          1,
          [
            [0n, "1"],
            [6n, "0"],
            [18n, "x"],
            [21n, "1"],
          ],
        ],
        "tb.bus": [
          4,
          [
            [0n, "1xz0"],
            [6n, "1101"],
            [8n, "1100"],
            [21n, "1xz0"],
          ],
        ],
      },
      2,
    ),
  );
  assert.deepEqual(result.windows, [
    { start: "2", end: "6", duration: "4", openEnded: false },
    { start: "14", end: "18", duration: "4", openEnded: false },
  ]);
  assert.equal(result.undecidableTicks, "7");
  assert.equal(result.totalWindows, 3);
  assert.equal(result.truncated, true);
});

test("nested predicates reject mixed syntax, bad literals and unbounded trees", () => {
  const signal = { k: "sig", name: "tb.valid" };
  const paths = (args) => windowQuerySignals("wave_find_windows", args);
  assert.throws(
    () => paths({ predicate: signal, mode: "all" }),
    /Choose either/,
  );
  assert.throws(
    () =>
      paths({
        predicate: {
          k: "bin",
          op: "CaseEquality",
          l: signal,
          r: { k: "const", lit: "4'b2" },
        },
      }),
    /Invalid digits/,
  );
  assert.throws(
    () =>
      paths({
        predicate: {
          k: "bitselect",
          idx: -1,
          base: signal,
        },
      }),
    /non-negative offset/,
  );
  let nested = signal;
  for (let index = 0; index < 50; index++)
    nested = { k: "un", op: "LogicalNot", a: nested };
  assert.throws(() => paths({ predicate: nested }), /nesting levels/);
});

test("large activity and window queries yield to a pending cancellation", async () => {
  const input = batch(0n, 5000n, {
    "tb.n": [
      1,
      Array.from({ length: 5000 }, (_, index) => [
        BigInt(index),
        String(index % 2),
      ]),
    ],
  });
  for (const [name, args] of [
    ["wave_activity", { signals: ["tb.n"] }],
    ["wave_find_windows", { conditions: [{ signal: "tb.n", value: "1" }] }],
  ]) {
    const controller = new AbortController();
    setImmediate(() => controller.abort());
    await assert.rejects(
      runWindowQuery(name, args, { ...input, signal: controller.signal }),
      { name: "AbortError" },
    );
  }
});
