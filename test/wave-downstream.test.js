// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  createDownstreamSampler,
  traceDownstream,
} = require("../dist/wave-downstream");

const trace = {
  root: 0,
  scope: "elaborated",
  frontier: [],
  diagnostics: [],
  signals: ["root", "mid", "end", "held", "unreachable", "absent"].map(
    (name, id) => ({ id, name, instance: "tb" }),
  ),
  assignments: [
    [0, 1],
    [1, 2],
    [0, 3],
    [3, 4],
    [0, 5],
    [2, 0],
  ].map(([from, to]) => ({
    kind: "continuous",
    location: {
      uri: "file:///test.sv",
      range: { start: { line: 0, character: 0 } },
    },
    inputs: [{ signal: from, kind: "data" }],
    targets: [to],
  })),
};

function backend(records) {
  const descriptors = Object.keys(records).map((name) => ({
    id: name,
    name,
    scope: "tb",
    width: 1,
    supported: true,
  }));
  return {
    async request(command, args) {
      if (command === "search") {
        const signals = descriptors.filter((row) =>
          `${row.scope}.${row.name}`.startsWith(args.query),
        );
        return { signals, total: signals.length };
      }
      if (command !== "query")
        throw Error(`Unsupported test request ${command}`);
      const [signal] = args.signals;
      const events = records[signal].filter(
        ([tick]) => BigInt(tick) <= BigInt(args.end),
      );
      const first = events.findIndex(
        ([tick]) => BigInt(tick) >= BigInt(args.start),
      );
      return {
        [signal]: {
          events: events.slice(first < 0 ? -1 : Math.max(0, first - 1)),
          truncated: false,
        },
      };
    },
  };
}

const options = {
  maxDepth: 4,
  limit: 10,
  path: (signal) => `tb.${signal.name}`,
  operation: new AbortController().signal,
};
const source = {
  meta: { start: "0", end: "100", scale: "1ps" },
  backend: backend({
    mid: [
      ["0", "0"],
      ["20", "1"],
    ],
    end: [
      ["0", "0"],
      ["15", "1"],
      ["20", "z"],
      ["30", "x"],
    ],
    held: [
      ["0", "1"],
      ["29", "1"],
    ],
    unreachable: [
      ["0", "0"],
      ["25", "1"],
    ],
  }),
};

test("first global and stage-specific changes differ while held paths do not propagate", async () => {
  const result = await traceDownstream(trace, {
    ...options,
    timing: { source, tick: 10n, end: 100n, maxEvents: 100 },
  });
  const byName = new Map(result.downstream.map((row) => [row.path, row]));
  assert.equal(byName.size, 5);
  assert.equal(byName.get("tb.mid").firstChangeAfter.tick, "20");
  assert.equal(byName.get("tb.end").firstChangeAfter.tick, "15");
  assert.deepEqual(byName.get("tb.end").propagated, {
    status: "observed",
    from: "tb.mid",
    after: "20",
    sameTick: true,
    change: { tick: "20", previous: "1", value: "z" },
  });
  assert.equal(byName.get("tb.held").waveformStatus, "unchanged");
  assert.equal(byName.get("tb.unreachable").firstChangeAfter.tick, "25");
  assert.deepEqual(byName.get("tb.unreachable").propagated, {
    status: "noObservedPath",
  });
  assert.equal(byName.get("tb.absent").waveformStatus, "missingSignal");
  assert.equal(result.complete, false);
});

test("static depth, result cap and dynamic event cap are enforced independently", async () => {
  const result = await traceDownstream(trace, { ...options, maxDepth: 1 });
  assert.equal(result.complete, true);
  assert.deepEqual(
    result.downstream.map((row) => row.path),
    ["tb.mid", "tb.held", "tb.absent"],
  );
  assert.ok(
    result.downstream.every((row) => row.firstChangeAfter === undefined),
  );
  const limited = await traceDownstream(trace, {
    ...options,
    limit: 1,
    timing: { source, tick: 10n, end: 100n, maxEvents: 1 },
  });
  assert.equal(limited.downstream.length, 1);
  assert.equal(limited.scannedEvents, 1);
  assert.deepEqual(limited.diagnostics, ["resultLimit", "eventBudget"]);
});

test("recorded downstream paths distinguish a large memory from its dumped elements", async () => {
  const memory = Object.fromEntries(
    Array.from({ length: 4096 }, (_, i) => [
      `memory[${i}]`,
      [
        ["0", "0"],
        ["12", "0"],
      ],
    ]),
  );
  const sampler = createDownstreamSampler(
    {
      source: { ...source, backend: backend(memory) },
      tick: 10n,
      end: 100n,
      maxEvents: 10,
      recordedOnly: true,
    },
    options.operation,
  );
  try {
    assert.deepEqual(await sampler.firstChange("tb.memory", 10n), {
      status: "missingSignal",
    });
    const write = await sampler.firstChange("tb.memory[0]", 10n);
    assert.equal(write.status, "observed");
    assert.equal(write.change.tick, "12");
  } finally {
    await sampler.close();
  }
});
