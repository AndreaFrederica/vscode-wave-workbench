// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const { HeadlessWaveView } = require("../dist/headless-wave-view");
const { presentTraceResult } = require("../dist/wave-trace-presentation");
const { presentWaveTrace } = require("../dist/wave-diff-trace");

const waveform = "/tmp/trace.vcd";
const tick = "9007199254740993";
const location = {
  uri: "file:///tmp/trace.sv",
  range: { start: { line: 4, character: 2 } },
};
const available = ["q", "a", "b"].map((name, index) => ({
  id: String(index),
  name,
  scope: "dump",
  supported: true,
  width: 1,
}));
const options = { waveform, signal: "dump.q", tick };

function makeView() {
  const backend = {
    request: async (command, { query }) => {
      assert.equal(command, "search");
      const signals = available.filter(
        ({ name, scope }) => `${scope}.${name}` === query,
      );
      return { signals, total: signals.length };
    },
  };
  return new HeadlessWaveView(
    backend,
    { start: "0", end: "9007199254741000" },
    waveform,
  );
}

test("contention presentation pins the requested callback and live snapshot across pages", async () => {
  const view = makeView();
  const project = {
    workspace: __dirname,
    workingDirectory: path.join(__dirname, "fixtures/trace"),
    host: { workspace: { getConfiguration: () => ({ get: () => undefined }) } },
    getLive: () => session,
  };
  let snapshot = { tick };
  const session = {
    id: "live",
    status: () => ({ state: "paused", snapshot }),
    committedSnapshot: () => snapshot,
  };
  const args = { ...options, contentionCallback: 70, liveSessionId: session.id };
  const change = {
    signal: "dump.q", tick, callbackOrdinal: 70,
    continuousDrivers: [
      { file: "trace_tb.sv", line: 5, value: "1", strength: 64 },
      { file: "trace_tb.sv", line: 6, value: "0", strength: 64 },
    ],
  };
  const page = { causes: [], driverChanges: [change], gaps: [] };
  async function query(tool, request) {
    assert.equal(tool, "wave_trace_x_causes");
    assert.equal(request.liveSessionId, session.id);
    if (request.continuationCursor === "next") return page;
    return { causes: [{ ...change, signal: "dump.b" }], gaps: [], continuationCursor: "next" };
  }
  const operation = new AbortController().signal;
  const result = await presentWaveTrace(view, waveform, args, query, operation, project);
  assert.equal(result.contention.signal, "dump.q");
  assert.equal(result.schematic.kind, "contention");
  assert.equal(result.schematic.locations.length, 2);
  assert.equal(result.marker.applied, false);

  const before = await view.ui("snapshot");
  const search = view.backend.request;
  view.backend.request = async (...parameters) => {
    snapshot = { tick: "9007199254740994" };
    return search(...parameters);
  };
  await assert.rejects(presentWaveTrace(view, waveform, { ...args, apply: true }, query, operation, project),
    /live simulation snapshot changed/);
  await assert.rejects(presentWaveTrace(view, waveform, { ...args, apply: true },
    async () => ({ causes: [], gaps: ["Simulation working directory differs."] }), operation, project),
    /Simulation working directory differs/);
  assert.deepEqual(await view.ui("snapshot"), before);
});

test("a VHDL divergence shows its active file and adds mapped group members once", async () => {
  const site = {
    instance: "dump", reportedFile: "leaf.vhd", file: path.resolve("leaf.vhd"),
    line: 16, statement: "q <= a;",
  };
  const input = { reportedPath: "/dump/a", signal: "dump.a", recordedTick: "3", cursorValue: "1" };
  const evidence = {
    staticTrace: { provider: "verdiKdb", signal: "dump.q", direction: "drivers", sites: [site] },
    activeTrace: {
      cursorTick: tick, waveformTick: "3", source: site, value: "1",
      behavior: { groups: { fanin: [input], control: [], data: [input], activeValue: [] }, unavailable: [] },
    },
    reason: "Grouped source evidence.",
  };
  const view = makeView();
  const result = await presentWaveTrace(
    view, waveform, { ...options, apply: true }, async () => evidence, new AbortController().signal,
  );
  assert.equal(result.vhdl, evidence);
  assert.deepEqual(result.diagnostics, [evidence.reason]);
  assert.equal(result.complete, false);
  assert.equal(result.schematic.graph.partial, true);
  assert.deepEqual(result.signals.added, ["dump.q", "dump.a"]);
  assert.equal(result.schematic.locations[0][1].range.start.line, 15);
  assert.ok(result.schematic.graph.edges.some(edge => edge.label === "group evidence"));
  assert.equal(result.cursor.tick, tick);
  assert.equal(result.marker.applied, true);
});

const trace = {
  schemaVersion: 1,
  root: 0,
  signals: ["q", "a", "b", "missing"].map((name, id) => ({
    id,
    name,
    instance: "rtl",
    declaration: location,
  })),
  assignments: [
    {
      kind: "continuous",
      targets: [0],
      location,
      inputs: [1, 2, 3].map((signal) => ({ signal, kind: "data", edge: null })),
    },
  ],
  context: {
    waveformBindings: Object.fromEntries(
      ["q", "a", "b", "missing"].map((name, id) => [`${id}:`, `dump.${name}`]),
    ),
  },
};

test("trace presentation previews connected bounds without changing wave view", async () => {
  const view = makeView();
  const before = await view.ui("snapshot");
  const result = await presentTraceResult(
    trace,
    view,
    { ...options, maxNodes: 3, maxSignals: 1 },
    new AbortController().signal,
  );
  assert.deepEqual(
    result.schematic.graph.nodes.map(({ id }) => id),
    ["signal-0", "assignment-0", "signal-1"],
  );
  assert.equal(result.schematic.graph.edges.length, 2);
  assert.deepEqual(result.schematic.locations[1], ["assignment-0", location]);
  assert.equal(result.schematic.graph.nodes[2].waveformSignal, "dump.a");
  assert.equal(result.truncated, true);
  assert.deepEqual(result.signals.available, ["dump.q", "dump.a"]);
  assert.deepEqual(result.signals.omitted, ["dump.a"]);
  assert.equal(result.marker.applied, false);
  assert.equal(result.cursor.applied, false);
  assert.deepEqual(await view.ui("snapshot"), before);
});

test("applying presentation preserves rows and marker B, reports missing paths, and reuses the marker", async () => {
  const view = makeView();
  await view.ui("addSignals", {
    signals: [{ ...available[0], highlight: "#95f5b2" }],
  });
  await view.ui("marker", { time: 1, name: "B" });
  await view.ui("marker", {
    time: 2,
    name: "First divergence",
    independent: true,
  });
  const config = { ...options, apply: true };
  const result = await presentTraceResult(
    trace,
    view,
    config,
    new AbortController().signal,
  );
  assert.deepEqual(result.signals.missing, ["dump.missing"]);
  assert.deepEqual(result.signals.added, ["dump.a", "dump.b"]);
  assert.deepEqual(result.signals.alreadyVisible, ["dump.q"]);
  assert.deepEqual(result.cursor, { tick, applied: true });
  assert.deepEqual(result.marker, {
    name: "First divergence (2)",
    tick,
    applied: true,
  });
  const state = await view.ui("snapshot");
  assert.equal(state.cursorB, 1);
  assert.equal(state.cursorA, tick);
  assert.equal(state.chosen[0].highlight, "#95f5b2");
  assert.equal(state.markers[1].time, 2);
  const retry = await presentTraceResult(
    trace,
    view,
    config,
    new AbortController().signal,
  );
  assert.deepEqual(retry.marker, result.marker);
  assert.deepEqual(retry.signals.added, []);
  assert.equal((await view.ui("snapshot")).markers.length, 3);
});

test("temporal context preserves RTL source positions and waveform aliases", async () => {
  const context = {
    ...trace.context,
    scale: "1ps",
    tick,
    provider: { kind: "waveform", sampling: "orderedChanges" },
    observations: [],
    temporalTrace: {
      nodes: [
        { signal: 0, tick, value: "1" },
        { signal: 1, tick: "8", value: "1" },
      ],
      edges: [
        {
          source: 1,
          target: 0,
          assignment: 0,
          kind: "data",
          confidence: "possible",
        },
      ],
      gaps: [],
      coverage: { status: "resolvedWithinWindow", reasons: [] },
    },
  };
  const result = await presentTraceResult(
    { ...trace, context },
    makeView(),
    options,
    new AbortController().signal,
  );
  assert.equal(result.schematic.kind, "temporal");
  assert.equal(result.schematic.graph.root, "event-0");
  assert.ok(
    result.schematic.graph.nodes.some(
      (node) => node.waveformSignal === "dump.a" && node.wave,
    ),
  );
  assert.deepEqual(
    result.schematic.locations.find(([id]) => id.startsWith("writer-"))[1],
    location,
  );
  assert.equal(result.schematic.graph.edges.length, 2);
});
