// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  annotateMcpFsmTransitions,
  runMcpTrace,
} = require("../dist/wave-mcp-trace");

const site = { file: "counter.sv", line: 1 };
const noReset = { k: "un", op: "LogicalNot", a: { k: "sig", name: "rst_n" } };
const set = {
  ...site,
  line: 4,
  kind: "nonblocking",
  rhs: [],
  control: ["rst_n"],
  guard: [{ cond: noReset, expect: 1 }],
  snippet: "count <= '0;",
};
const step = {
  ...site,
  line: 5,
  kind: "nonblocking",
  rhs: ["count"],
  control: ["rst_n", "clk"],
  guard: [{ cond: noReset, expect: 0 }],
  snippet: "count <= count + 1;",
};
const mod = (name, props = {}) => ({
  ...site,
  name,
  ports: {},
  signals: {},
  loc: {},
  drivers: {},
  loads: {},
  fanin: {},
  instances: [],
  ...props,
});
const maps = {
  top: "top",
  diagnostics: 0,
  resolveFile: (name) => `/mapped/${name}`,
  instance_tree: { top: "top", "top.u": "counter" },
  modules: {
    top: mod("top", {
      signals: { clk: { kind: "wire" } },
      instances: [
        {
          name: "u",
          def: "counter",
          conns: { clk: "clk", rst_n: "rst_n", count: "count" },
        },
      ],
    }),
    counter: mod("counter", {
      ports: {
        clk: { direction: "input" },
        rst_n: { direction: "input" },
        count: { direction: "output" },
      },
      drivers: { count: [set, step] },
      loads: { rst_n: ["count"], count: ["count"] },
      fanin: { count: ["clk", "count", "rst_n"] },
    }),
  },
};

const events = {
  "top.rst_n": [
    ["0", "0"],
    ["10", "1"],
  ],
  "top.u.rst_n": [
    ["0", "0"],
    ["10", "1"],
  ],
  "top.u.clk": [
    ["0", "0"],
    ["20", "1"],
  ],
  "top.u.count": [
    ["0", "00"],
    ["20", "01"],
    ["30", "xx"],
  ],
  "top.count": [
    ["0", "00"],
    ["20", "01"],
    ["30", "xx"],
  ],
  "top.u.bits[1]": [
    ["0", "1"],
    ["10", "0"],
  ],
  "top.u.bits[0]": [
    ["0", "0"],
    ["20", "1"],
  ],
};
const descriptors = Object.keys(events).map((path) => ({
  id: path,
  scope: path.slice(0, path.lastIndexOf(".")),
  name: path.split(".").at(-1),
  supported: true,
  width: path.endsWith(".count") ? 2 : 1,
}));
const backend = {
  async request(command, args) {
    if (command === "search") {
      const signals = descriptors.filter((row) =>
        row.id.startsWith(args.query),
      );
      return { signals, total: signals.length };
    }
    assert.equal(command, "query");
    return Object.fromEntries(
      args.signals.map((id) => {
        const from = events[id].findLastIndex(
          ([tick]) => BigInt(tick) <= BigInt(args.start),
        );
        return [
          id,
          {
            events: events[id]
              .slice(Math.max(0, from))
              .filter(([tick]) => BigInt(tick) <= BigInt(args.end)),
            truncated: false,
          },
        ];
      }),
    );
  },
};
const operation = new AbortController().signal;
const context = {
  maps,
  waveform: "/fixture.fst",
  scale: "1ns",
  drivers: new Map(),
  source: { backend, meta: { start: "0", end: "100", scale: "1ns" } },
  call: () => {
    throw Error("A map trace should not need VIDE");
  },
};
const path = "top.u.count";

test("wave-mcp direct maps supply connectivity, contributors and bounded cross-module timing", async () => {
  const run = (tool, args = {}) =>
    runMcpTrace(tool, { path, ...args }, context, operation);
  assert.deepEqual((await run("signal_connectivity")).connected, [
    "top.u.clk",
    path,
    "top.u.rst_n",
  ]);
  assert.deepEqual((await run("signal_fanin")).fan_in, [
    "top.u.clk",
    path,
    "top.u.rst_n",
  ]);
  assert.deepEqual((await run("signal_loads")).loads, [path]);
  assert.deepEqual(
    (await run("signal_drivers")).drivers.map((row) => row.line),
    [4, 5],
  );
  const contributors = await run("driver_contributors", {
    driver_unique_id: "counter.count#1",
  });
  assert.equal(contributors.file, "/mapped/counter.sv");
  assert.deepEqual(contributors.rhs_signals, ["count"]);
  assert.deepEqual(contributors.control_signals, ["rst_n", "clk"]);
  const downstream = await run("signal_downstream", {
    path: "top.rst_n",
    max_depth: 2,
    time: "5",
  });
  assert.deepEqual(downstream.fan_out, [path, "top.u.rst_n"]);
  assert.deepEqual(
    downstream.downstream.map((row) => row.first_change_after),
    ["20ns", "10ns"],
  );
});

test("wave-mcp direct map guards report settled eligibility and observe state transitions", async () => {
  const active = await runMcpTrace(
    "active_drivers",
    { path, time: "25" },
    context,
    operation,
  );
  assert.equal(active.likely_active_index, 1);
  assert.deepEqual(
    active.active_drivers.map((row) => row.guard_active),
    [false, true],
  );
  const traced = await runMcpTrace(
    "trace_value",
    { path, time: "25" },
    context,
    operation,
  );
  assert.equal(traced.tree.driver.line, 5);
  assert.equal(traced.tree.value, "01");
  assert.ok(
    traced.tree.contributors.find((row) => row.signal === path).truncated,
  );
  const known = await runMcpTrace(
    "trace_x",
    { path, time: "25" },
    context,
    operation,
  );
  assert.equal(known.result, "no-x");
  const unknown = await runMcpTrace(
    "trace_x",
    { path, time: "30" },
    context,
    operation,
  );
  assert.equal(unknown.tree.value, "xx");
  assert.deepEqual(
    unknown.tree.contributors.map((row) => row.signal),
    [path],
  );
  const fsm = await annotateMcpFsmTransitions(
    path,
    BigUint64Array.of(20n, 30n),
    context,
    operation,
  );
  assert.deepEqual(
    fsm.branches.map((row) => row.count),
    [0, 2],
  );
  const incomplete = { ...step, snippet: "default: count <= count + 1;" };
  const incompleteMaps = {
    ...maps,
    modules: {
      ...maps.modules,
      counter: {
        ...maps.modules.counter,
        drivers: { count: [set, incomplete] },
      },
    },
  };
  const result = await runMcpTrace(
    "active_drivers",
    { path, time: "25" },
    { ...context, maps: incompleteMaps },
    operation,
  );
  assert.equal(result.active_drivers[1].guard_active, true);
  assert.equal(result.active_drivers[1].guard_confirmed, null);
  assert.match(result.active_drivers[1].guard_limit, /case label exclusions/);
  const incompleteFsm = await annotateMcpFsmTransitions(
    path,
    BigUint64Array.of(20n),
    { ...context, maps: incompleteMaps },
    operation,
  );
  assert.equal(incompleteFsm.branches[1].count, 1);
  assert.equal(incompleteFsm.branches[1].confirmed_count, 0);
  assert.equal(incompleteFsm.branches[1].undecided_at, 1);
});

test("mapped FST guards use one batch for long histories and sample just before a transition", async () => {
  let requests = 0;
  const source = {
    meta: { ...context.source.meta, end: "5000", supportsFstAnalysis: true },
    backend: {
      async request(command, args) {
        if (command === "search") return backend.request(command, args);
        assert.equal(command, "fstAnalyze");
        assert.deepEqual(args.analysis, {
          kind: "timelines",
          start: "0",
          end: "4999",
          columns: [{ id: "top.u.rst_n", width: 1, offset: 0 }],
        });
        requests++;
        return {
          kind: "timelines",
          columns: [{ ticks: "0000000000000000000000000000000a", bits: "01" }],
          truncatedAt: null,
        };
      },
    },
  };
  const ticks = BigUint64Array.from({ length: 5000 }, (_, i) => BigInt(i + 1));
  const result = await annotateMcpFsmTransitions(
    path,
    ticks,
    { ...context, source },
    operation,
  );
  assert.equal(requests, 1);
  assert.equal(result.branches_truncated, undefined);
  assert.deepEqual(
    result.branches.map((branch) => [branch.count, branch.first_time]),
    [
      [10, "1ns"],
      [4990, "11ns"],
    ],
  );
});

test("map trace keeps bit selections through the compatibility envelope and follows instance drivers", async () => {
  const module = {
    ...maps.modules.top,
    drivers: {
      count: [
        {
          ...site,
          kind: "instance_port",
          rhs: [],
          control: [],
          guard: [],
          snippet: "counter u(.count(count));",
          port_ref: {
            instance: "u",
            def: "counter",
            port: "count",
            direction: "output",
          },
        },
      ],
    },
  };
  const partial = {
    ...context,
    maps: {
      ...maps,
      modules: {
        top: module,
        counter: { ...maps.modules.counter, fanin: {}, loads: {} },
      },
    },
  };
  const fanin = await runMcpTrace(
    "signal_fanin",
    { path: "top.count[1]" },
    partial,
    operation,
  );
  assert.equal(fanin.select_of, "top.count");
  assert.deepEqual(fanin.fan_in, [path]);
  const loads = await runMcpTrace(
    "signal_loads",
    { path: "top.u.rst_n" },
    partial,
    operation,
  );
  assert.deepEqual(loads.loads, [path]);
  const known = await runMcpTrace(
    "trace_x",
    { path: "top.count[1]", time: "25" },
    partial,
    operation,
  );
  assert.equal(known.result, "no-x");
  assert.equal(known.value, "0");
  const unknown = await runMcpTrace(
    "trace_x",
    { path: "top.count[1]", time: "30" },
    partial,
    operation,
  );
  assert.equal(unknown.tree.value, "x");
  assert.equal(unknown.tree.select_of, "top.count");
  assert.match(unknown.tree.select_note, /whole vector/);
  assert.deepEqual(unknown.tree.crosses_into, module.drivers.count[0].port_ref);
  assert.equal(unknown.tree.contributors[0].signal, path);
  assert.equal(unknown.tree_summary.modules_crossed, 1);
  const heldMaps = {
    ...partial.maps,
    modules: {
      ...partial.maps.modules,
      counter: { ...partial.maps.modules.counter, drivers: { count: [set] } },
    },
  };
  const held = await runMcpTrace(
    "trace_value",
    { path, time: "25" },
    { ...partial, maps: heldMaps },
    operation,
  );
  assert.equal(held.tree.driver.selection_method, "single");
  assert.equal(held.tree.driver.evidence, "single_structural_driver");
  assert.match(held.tree.note, /earlier write/);
});

test("compatibility trace distinguishes unguarded drivers, recent activity and unresolved inputs", async () => {
  const unconditional = { ...set, guard: [], snippet: "initial count = 0;" };
  const dataDriver = {
    ...step,
    guard: [],
    control: [],
    snippet: "count <= count + 1;",
  };
  const traceContext = {
    ...context,
    maps: {
      ...maps,
      modules: {
        ...maps.modules,
        counter: {
          ...maps.modules.counter,
          drivers: { count: [unconditional, dataDriver] },
        },
      },
    },
  };
  const active = await runMcpTrace(
    "active_drivers",
    { path, time: "25" },
    traceContext,
    operation,
  );
  assert.deepEqual(
    active.active_drivers.map((row) => row.guard_active),
    [null, null],
  );
  assert.equal(active.likely_active_index, 1);
  assert.equal(active.selection_method, "heuristic");
  assert.match(active.note, /approximate/);
  const contributor = await runMcpTrace(
    "driver_contributors",
    { driver_unique_id: active.active_drivers[1].driver_unique_id },
    traceContext,
    operation,
  );
  assert.equal(contributor.line, dataDriver.line);
  const absent = await runMcpTrace(
    "signal_drivers",
    { path: "top.u.clk" },
    traceContext,
    operation,
  );
  assert.deepEqual(absent.drivers, []);
  assert.equal(absent.reason, "primary_input");
  assert.deepEqual(absent.port_connections, ["top.clk"]);
  const constant = await runMcpTrace(
    "signal_connectivity",
    { path: "top.u.CONST" },
    traceContext,
    operation,
  );
  assert.equal(constant.reason, "parameter_or_constant");
  const aggregate = await runMcpTrace(
    "trace_value",
    { path: "top.u.bits[1:0]", time: "25" },
    traceContext,
    operation,
  );
  assert.equal(aggregate.tree.value, null);
  assert.equal(aggregate.tree.aggregated_from, 2);
  const fsm = await annotateMcpFsmTransitions(
    path,
    BigUint64Array.of(20n),
    traceContext,
    operation,
  );
  assert.ok(fsm.branches.every((branch) => branch.guard === "(unconditional)"));
});

function staticFixture() {
  const location = (line) => ({
    uri: "file:///counter.sv",
    range: { start: { line: line - 1, character: 0 } },
  });
  const signal = (id, instance, name, packedRange) => ({
    id,
    instance,
    name,
    declaration: location(1),
    packedRange,
  });
  const count = signal(1, "top.u", "count", [1, 0]);
  const externalCount = signal(2, "top", "externalCount", [1, 0]);
  const staged = signal(3, "top.u", "staged", [1, 0]);
  const clk = signal(4, "top.u", "clk");
  const externalClock = signal(5, "top", "clk");
  const localClock = signal(6, "top", "localClock");
  const read = (signal, line) => ({
    signal,
    kind: "data",
    edge: null,
    location: location(line),
  });
  const assignment = (kind, target, input, line, instance) => ({
    kind,
    instance,
    location: location(line),
    targets: [target],
    inputs: [read(input, line)],
    hasUnresolvedOperands: false,
  });
  const advances = assignment("nonblocking", 1, 1, 10, "top.u");
  advances.inputs.push({
    signal: 4,
    kind: "trigger",
    edge: "rising",
    location: location(9),
  });
  const passesOutput = assignment("port", 2, 1, 21, "top");
  const passesInput = assignment("port", 4, 5, 20, "top");
  const copiesClock = assignment("continuous", 6, 5, 16, "top");
  const updatesStage = assignment("continuous", 3, 1, 8, "top.u");
  const trace = (root) => ({
    schemaVersion: 1,
    revision: "test",
    scope: "elaborated",
    root,
    signals: [count, externalCount, staged, clk, externalClock, localClock],
    assignments: [
      passesOutput,
      passesInput,
      copiesClock,
      advances,
      updatesStage,
    ],
    frontier: [],
    diagnostics: [],
  });
  const calls = [];
  return {
    calls,
    traceContext: {
      ...context,
      maps: undefined,
      staticId: "test",
      drivers: new Map(),
      async call(tool, args) {
        calls.push([tool, args]);
        if (tool === "wave_static_signal_info")
          return { direction: args.path === "top.u.clk" ? "input" : "output" };
        if (tool === "wave_static_scope_info")
          return args.path === "top.u"
            ? {
                module: "counter",
                instantiation: { file: "/counter.sv", line: 20, column: 1 },
              }
            : { module: "top" };
        if (tool === "wave_static_trace") {
          const roots = {
            [path]: 1,
            "top.externalCount": 2,
            "top.u.clk": 4,
            "top.clk": 5,
          };
          assert.ok(roots[args.path], `unexpected static path ${args.path}`);
          return { trace: trace(roots[args.path]) };
        }
        assert.equal(tool, "wave_trace_context");
        if (args.signal !== path) throw Error("Signal was not dumped");
        return {
          ...trace(1),
          context: {
            observations: [
              { signal: 1, status: "observed", value: "1", width: 2 },
            ],
          },
        };
      },
    },
  };
}

test("generated RTL retains structural evidence without extending the last value past the dump", async () => {
  const { calls, traceContext } = staticFixture();
  for (const time of ["-1", "101"]) {
    for (const tool of ["trace_value", "trace_x"]) {
      const result = await runMcpTrace(tool, { path, time }, traceContext, operation);
      assert.equal(result.tree.value, "");
      assert.equal(result.tree.boundary, "outside-waveform");
      assert.equal(result.tree.driver.line, 10);
      assert.equal(result.waveform_value_available, false);
      if (tool === "trace_x") assert.equal(result.result, "no_observation");
    }
  }
  assert.equal(calls.some(([name]) => name === "wave_trace_context"), false);
  for (const time of ["0", "100"]) {
    const value = await runMcpTrace("trace_value", { path, time }, traceContext, operation);
    assert.notEqual(value.tree.boundary, "outside-waveform");
  }
});

test("generated RTL traces preserve whole-vector drivers while sampling the selected bits", async () => {
  const { calls, traceContext } = staticFixture();
  const bitPath = `${path}[1]`;
  const active = await runMcpTrace(
    "active_drivers",
    { path: bitPath, time: "25" },
    traceContext,
    operation,
  );
  assert.equal(active.select_of, path);
  assert.equal(active.active_drivers[0].driver_unique_id, "counter.count#0");
  assert.deepEqual(active.active_drivers[0].rhs_values, { count: "01" });
  assert.deepEqual(
    calls
      .filter(([tool]) => tool === "wave_trace_context")
      .map(([, args]) => args.signal),
    [path],
  );
  const contributor = await runMcpTrace(
    "driver_contributors",
    { driver_unique_id: "counter.count#0" },
    traceContext,
    operation,
  );
  assert.deepEqual(contributor.rhs_signals, ["count"]);
  const sampled = await runMcpTrace(
    "trace_x",
    { path: bitPath, time: "25" },
    traceContext,
    operation,
  );
  assert.equal(sampled.result, "no-x");
  assert.equal(sampled.value, "0");
});

test("generated RTL traces follow output port connections without inventing an undumped value", async () => {
  const { traceContext } = staticFixture();
  const output = "top.externalCount";
  const reference = {
    instance: "u",
    def: "counter",
    port: "count",
    direction: "output",
  };
  const staticDrivers = await runMcpTrace(
    "signal_drivers",
    { path: output },
    traceContext,
    operation,
  );
  assert.deepEqual(staticDrivers.drivers[0].port_ref, reference);
  assert.equal(staticDrivers.drivers[0].line, 20);
  assert.equal(staticDrivers.drivers[0].connection_location.line, 21);
  const value = await runMcpTrace(
    "trace_value",
    { path: output, time: "25" },
    traceContext,
    operation,
  );
  assert.equal(value.waveform_value_available, false);
  assert.equal(value.tree.value, null);
  assert.deepEqual(value.tree.crosses_into, reference);
  assert.equal(value.tree.contributors[0].signal, path);
  const unknown = await runMcpTrace(
    "trace_x",
    { path: output, time: "25" },
    traceContext,
    operation,
  );
  assert.equal(unknown.result, "no_observation");
  assert.deepEqual(unknown.coverage.reasons, ["undumped-signal"]);

  const loads = await runMcpTrace(
    "signal_loads",
    { path },
    traceContext,
    operation,
  );
  assert.deepEqual(loads.loads, ["top.u.staged", path]);
  const downstream = await runMcpTrace(
    "signal_downstream",
    { path, max_depth: 2 },
    traceContext,
    operation,
  );
  assert.deepEqual(downstream.fan_out, [path, "top.u.staged"]);

  const input = "top.u.clk";
  const inputDrivers = await runMcpTrace(
    "signal_drivers",
    { path: input },
    traceContext,
    operation,
  );
  assert.deepEqual(inputDrivers.drivers, []);
  assert.equal(inputDrivers.reason, "primary_input");
  assert.deepEqual(inputDrivers.port_connections, ["top.clk"]);
  const fanin = await runMcpTrace(
    "signal_fanin",
    { path: input },
    traceContext,
    operation,
  );
  assert.deepEqual(fanin.fan_in, []);
  assert.deepEqual(fanin.port_connections, ["top.clk"]);
  const connectivity = await runMcpTrace(
    "signal_connectivity",
    { path: input },
    traceContext,
    operation,
  );
  assert.deepEqual(connectivity.connected, [path]);
  assert.deepEqual(connectivity.port_connections, ["top.clk"]);
  const clockLoads = await runMcpTrace(
    "signal_loads",
    { path: "top.clk" },
    traceContext,
    operation,
  );
  assert.deepEqual(clockLoads.loads, ["top.localClock", "top.u.clk"]);
  const clockDownstream = await runMcpTrace(
    "signal_downstream",
    { path: "top.clk", max_depth: 2 },
    traceContext,
    operation,
  );
  assert.deepEqual(clockDownstream.fan_out, [
    "top.localClock",
    "top.u.clk",
    path,
    "top.u.staged",
  ]);
});
