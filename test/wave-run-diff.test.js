// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

function createRuns(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "wave-run-diff-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const paths = ["ref.vcd", "candidate.vcd", "repeat.vcd"];
  const changes = [
    [
      [5, "1!", "1a", "bx001 b"],
      [10, "0!"],
      [15, "1!"],
      [20, "0!"],
    ],
    [
      [5, "1!", "0a", "bz001 b"],
      [10, "0!"],
      [15, "1!"],
      [20, "0!"],
    ],
    [
      [2, "1a"],
      [3, "0a"],
      [5, "1!", "1a", "bz001 b"],
      [10, "0!"],
      [15, "1!"],
      [20, "0!"],
    ],
  ];
  paths.forEach((filename, run) => {
    const ps = run === 1;
    const declarations = [
      "$timescale " + (ps ? "1ps" : "1ns") + " $end",
      "$scope module tb $end",
      "$var wire 1 ! clk $end",
      "$var wire 1 a input $end",
      "$var wire 4 b bus [3:0] $end",
      "$upscope $end",
      "$enddefinitions $end",
      "#0",
      "0!",
      "0a",
      "b0000 b",
    ];
    const events = changes[run].flatMap(([tick, ...values]) => [
      "#" + (ps ? tick * 1000 : tick),
      ...values,
    ]);
    fs.writeFileSync(
      path.join(workspace, filename),
      [...declarations, ...events, ""].join("\n"),
    );
  });
  return { workspace, paths };
}

function callTools(workspace, calls) {
  const input =
    calls
      .map(([name, args], index) =>
        JSON.stringify({
          jsonrpc: "2.0",
          id: index,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      )
      .join("\n") + "\n";
  const result = spawnSync(
    process.execPath,
    [path.resolve(__dirname, "../dist/mcp-headless.js"), workspace],
    {
      input,
      encoding: "utf8",
      timeout: 15000,
    },
  );
  assert.equal(result.status, 0, result.stderr || result.error);
  const responses = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  return calls.map((_, index) => {
    const response = responses.find((reply) => reply.id === index);
    assert.ok(response?.result, JSON.stringify(response));
    assert.ok(!response.result.isError, JSON.stringify(response.result));
    return JSON.parse(response.result.content[0].text);
  });
}

test("multi-run MCP diff compares by physical time and clusters four-state values after clock edges", (t) => {
  const { workspace, paths } = createRuns(t);
  const [events, clock, tcl] = callTools(workspace, [
    ["wave_diff", { paths, scope: "tb" }],
    ["wave_diff_clusters", { paths, clock: "tb.clk", start: "5", end: "15" }],
    [
      "wave_tcl",
      { script: `waveTool wave_diff {${JSON.stringify({ paths })}}` },
    ],
  ]);
  assert.equal(events.complete, true);
  assert.equal(events.firstDifference.path, "tb.input");
  assert.equal(events.firstDifference.timeFs, "2000000");
  assert.equal(clock.complete, true);
  assert.equal(clock.clockEdges, 2);
  assert.deepEqual(clock.compared, {
    eligible: 3,
    signals: 3,
    identical: 1,
    diverging: 2,
  });
  assert.deepEqual(clock.firstDifference, {
    path: "tb.bus",
    timeFs: "5000000",
    complete: true,
    groups: [
      { value: "x001", runs: [0] },
      { value: "z001", runs: [1, 2] },
    ],
  });
  assert.deepEqual(
    clock.clusters.map((cluster) => cluster.groups),
    [
      [[0], [1, 2]],
      [[0, 2], [1]],
    ],
  );
  assert.deepEqual(JSON.parse(tcl.result), events);
});

test("MCP waveform diff reports missing signals and incomplete histories", (t) => {
  const { workspace, paths } = createRuns(t);
  const [missing, limited, catalogued] = callTools(workspace, [
    ["wave_diff", { paths, signals: ["tb.missing", "tb.bus"] }],
    ["wave_diff", { paths, signals: ["tb.input"], eventLimit: 1 }],
    ["wave_diff", { paths, maxSignals: 1 }],
  ]);
  assert.equal(missing.complete, false);
  assert.equal(missing.firstDifference.complete, false);
  assert.equal(missing.differences[0].complete, true);
  assert.deepEqual(
    missing.issues
      .filter((issue) => issue.reason === "missingSignal")
      .map((issue) => issue.runs),
    [[0], [1], [2]],
  );
  assert.equal(limited.complete, false);
  assert.equal(limited.firstDifference, null);
  assert.ok(
    limited.issues.some(
      (issue) => issue.path === "tb.input" && issue.reason === "eventLimit",
    ),
  );
  assert.equal(catalogued.complete, false);
  assert.ok(
    catalogued.issues.some((issue) => issue.reason === "catalogueLimit"),
  );
});

test("first divergence opens the contrasting pair at physical time and keeps waveform navigation without RTL", (t) => {
  const { workspace, paths } = createRuns(t);
  const args = { paths, apply: true };
  const [equal, empty, first, repeated, views, reference, candidate] =
    callTools(workspace, [
      ["wave_diff_trace", { paths, signals: ["tb.clk"] }],
      ["wave_list", {}],
      ["wave_diff_trace", args],
      [
        "wave_tcl",
        { script: `waveTool wave_diff_trace {${JSON.stringify(args)}}` },
      ],
      ["wave_list", {}],
      ...[0, 2].map((index) => [
        "wave_view",
        { waveform: paths[index], action: "snapshot" },
      ]),
    ]);
  assert.deepEqual(equal.traces, []);
  assert.deepEqual(empty.views, []);
  assert.deepEqual(
    first.traces.map(({ index, tick }) => [index, tick]),
    [
      [0, "2"],
      [2, "2"],
    ],
  );
  assert.equal(first.complete, false);
  assert.equal(views.views.length, 2);
  for (const { view } of JSON.parse(repeated.result).traces) {
    assert.equal(view.schematic.kind, "signal");
    assert.equal(view.schematic.graph.partial, true);
    assert.deepEqual(view.signals.added, []);
    assert.deepEqual(view.signals.alreadyVisible, ["tb.input"]);
  }
  for (const view of [reference, candidate]) {
    assert.equal(String(view.cursorA), "2");
    assert.equal(view.markers.length, 1);
    assert.equal(view.markers[0].name, "First divergence");
  }
});

test("first divergence respects sub-tick offsets on the coarser run", (t) => {
  const { workspace, paths } = createRuns(t);
  const file = path.join(workspace, paths[1]);
  fs.writeFileSync(
    file,
    fs.readFileSync(file, "utf8").replace("#5000", "#4500"),
  );
  const [result] = callTools(workspace, [
    ["wave_diff_trace", { paths: paths.slice(0, 2), signals: ["tb.clk"] }],
  ]);
  assert.deepEqual(
    result.traces.map((row) => [
      row.tick,
      row.offsetFs,
      row.view.cursor.applied,
    ]),
    [
      ["4", "500000", false],
      ["4500", "0", false],
    ],
  );
});
