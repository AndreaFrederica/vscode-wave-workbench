// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { mkdir, mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { Backend } = require("../dist/backend");
const { createMcpHierarchy } = require("../dist/wave-mcp-hierarchy");
const { readMcpMaps, resolveMapNet } = require("../dist/wave-mcp-maps");

const backendPath = path.join(__dirname, "../bin/wave-backend-independent");
const vcd2fst = spawnSync("vcd2fst", ["--help"]).error === undefined;

test("a renamed DUT inherits an unambiguous child definition and resolves generated array widths", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "ww-map-anchors-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, "maps.json");
  const tree = {
    core: "Core",
    "core.stages": "Stages",
    "core.stages.u_decode": "Decoder",
    "core.stages.u_reg": "Register",
    "core.u_reg": "OtherRegister",
  };
  await writeFile(
    filename,
    JSON.stringify({
      top: "core",
      instance_tree: tree,
      modules: {
        Core: { signals: { array: { width: 8 } } },
        Stages: {},
        Decoder: {},
        Register: {},
        OtherRegister: {},
      },
    }),
  );
  const operation = new AbortController().signal;
  const maps = await readMcpMaps(filename, [], {}, operation);
  const scopes = [
    "tb",
    "tb.chip",
    "tb.chip.renamed",
    "tb.chip.renamed.u_decode",
    "tb.chip.generated",
    "tb.stages",
    "tb.stages.u_reg",
    "tb.unknown",
    "tb.unknown.u_reg",
  ].map((path) => ({ path, component: "", kind: 0 }));
  const source = {
    meta: { total: 2 },
    backend: {
      async request(name, args) {
        if (name === "fstScopes") return { scopes, total: scopes.length };
        assert.equal(name, "scopeSignals");
        assert.equal(args.query, "tb.chip.generated");
        const signals = [0, 1].map((index) => ({
          scope: args.query,
          name: `array[3][${index}]`,
          width: 4,
        }));
        return { total: signals.length, signals };
      },
    },
  };
  const hierarchy = await createMcpHierarchy(
    source,
    { maps, files: [], scopeMap: {} },
    operation,
  );
  assert.equal(maps.waveformScopes.get("tb.chip.renamed"), "Stages");
  assert.equal(maps.waveformScopes.get("tb.chip"), "Core");
  assert.equal(maps.waveformScopes.get("tb.stages.u_reg"), "Register");
  assert.equal(maps.waveformScopes.has("tb.unknown.u_reg"), false);
  assert.deepEqual({ ...maps.instance_tree }, tree);
  const array = resolveMapNet(maps, "tb.chip.generated.array[3]");
  assert.equal(array.full, "tb.chip.array");
  const result = await hierarchy.query(
    "list_signals",
    { path: "tb.chip.generated" },
    operation,
  );
  assert.equal(result.signals[0].rtl_width, 8);
  assert.equal(result.signals[0].width_matches_rtl, true);
});

test("generated RTL binds renamed roots and their descendants across static catalog pages", async () => {
  const scopes = [
    { path: "tb", kind: 0, component: "" },
    { path: "tb.u_dut", kind: 0, component: "chip" },
    { path: "tb.u_dut.gen", kind: 5, component: "" },
    { path: "tb.u_dut.gen.u_leaf", kind: 0, component: "" },
    { path: "tb.unrelated", kind: 0, component: "" },
    { path: "tb.unrelated.u_leaf", kind: 0, component: "" },
  ];
  const source = {
    backend: {
      async request(name, args) {
        if (name === "fstScopes") return { scopes, total: scopes.length };
        assert.equal(name, "scopeSignals");
        assert.equal(args.query, "tb.u_dut.gen.u_leaf");
        return {
          signals: [
            { scope: args.query, name: "split[0]", width: 1 },
            { scope: args.query, name: "split[2]", width: 1 },
            { scope: args.query, name: "CONST", width: 2 },
          ],
          declarations: [
            [16, 0],
            [16, 0],
            [2, 0],
          ],
          total: 3,
        };
      },
    },
    meta: { total: 0 },
  };
  const offsets = [];
  const operation = new AbortController().signal;
  const rtl = [
    {
      fullname: "chip",
      module: "chip",
      parent: "",
      definitionFile: "/rtl/chip.sv",
      definitionLine: 1,
    },
    {
      fullname: "chip.gen.u_leaf",
      module: "leaf",
      parent: "chip.gen",
      definitionFile: "/rtl/leaf.sv",
      definitionLine: 14,
    },
  ];
  const call = async (name, args, signal) => {
    assert.equal(args.sessionId, "static");
    assert.equal(signal, operation);
    if (name === "wave_static_instances") {
      assert.equal(args.modulesOnly, true);
      offsets.push(args.offset);
      return {
        rows: [rtl[args.offset]],
        nextOffset: args.offset === 0 ? 1 : null,
      };
    }
    if (name === "wave_static_scope_info")
      return { path: args.path, module: "leaf" };
    if (name === "wave_static_signals") {
      assert.equal(args.instance, "chip.gen.u_leaf");
      return {
        rows: [
          {
            name: "split",
            width: 3,
            type: "Internal",
            kind: "Internal-wire",
            declaration: { file: "/rtl/leaf.sv", line: 17 },
          },
        ],
        nextOffset: null,
      };
    }
    assert.equal(name, "wave_static_signal_info");
    assert.equal(args.path, "CONST");
    assert.equal(args.includeParameters, false);
    return {};
  };
  const options = { staticId: "static", call, files: [], scopeMap: {} };
  const hierarchy = await createMcpHierarchy(source, options, operation);
  assert.deepEqual(offsets, [0, 1]);
  assert.deepEqual(hierarchy.summary.definition_coverage, {
    module_scopes: 5,
    resolved: 2,
    unresolved: 3,
    coverage_pct: 40,
    by_source: { netlist: 2 },
  });
  const scope = await hierarchy.query(
    "scope_info",
    { path: "tb.u_dut.gen.u_leaf" },
    operation,
  );
  assert.equal(scope.definition_source, "netlist");
  assert.deepEqual(scope.declaration, {
    file: "/rtl/leaf.sv",
    line: 14,
    module: "leaf",
  });
  const instance = await hierarchy.query(
    "find_instances",
    { module: "leaf" },
    operation,
  );
  assert.deepEqual(instance.instances, ["tb.u_dut.gen.u_leaf"]);
  const list = await hierarchy.query(
    "list_signals",
    { path: "tb.u_dut.gen.u_leaf" },
    operation,
  );
  assert.equal(list.signals[0].rtl_width, 3);
  assert.equal(list.signals[0].width_matches_rtl, true);
  assert.equal(
    (
      await hierarchy.query(
        "signal_info",
        { path: "tb.u_dut.gen.u_leaf.CONST" },
        operation,
      )
    ).declaration,
    null,
  );

  const controller = new AbortController();
  let requests = 0;
  await assert.rejects(
    createMcpHierarchy(
      source,
      {
        ...options,
        async call() {
          requests++;
          controller.abort();
          return { rows: [rtl[0]], nextOffset: 1 };
        },
      },
      controller.signal,
    ),
    { name: "AbortError" },
  );
  assert.equal(requests, 1);
});

test(
  "MCP hierarchy preserves FST aliases, types and split-bus selections",
  {
    skip: !vcd2fst || !existsSync(backendPath),
  },
  async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), "ww-fst-hierarchy-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const vcd = path.join(dir, "trace.vcd");
    const fst = path.join(dir, "trace.fst");
    const rtl = path.join(dir, "top.sv");
    const mapsFile = path.join(dir, "session", "netlist", "maps.json");
    await mkdir(path.dirname(mapsFile), { recursive: true });
    await writeFile(
      vcd,
      [
        "$timescale 1ns $end",
        "$scope module top $end",
        "$scope module u_circuit $end",
        "$var wire 1 a split [0] $end",
        "$var wire 1 b split [1] $end",
        "$var wire 1 c split [3] $end",
        "$var wire 1 a alias $end",
        "$var reg 4 d vec [7:4] $end",
        "$scope begin job $end",
        "$upscope $end",
        "$upscope $end",
        "$upscope $end",
        "$enddefinitions $end",
        "#0",
        "0a",
        "0b",
        "1c",
        "b1010 d",
        "#1",
      ].join("\n"),
    );
    execFileSync("vcd2fst", [vcd, fst]);
    await writeFile(
      rtl,
      "module top;\nendmodule\nmodule circuit;\nendmodule\n",
    );
    await writeFile(
      mapsFile,
      JSON.stringify({
        top: "top",
        modules: {
          top: { file: "top.sv", line: 1 },
          circuit: {
            file: "top.sv",
            line: 3,
            ports: {},
            signals: {
              split: { kind: "net", width: 4, file: "top.sv", line: 3 },
            },
            loc: { split: { file: "top.sv", line: 3 } },
          },
        },
        instance_tree: { top: "top", "top.u_circuit": "circuit" },
      }),
    );
    const operation = new AbortController().signal;
    const files = [rtl];
    const maps = await readMcpMaps(mapsFile, files, {}, operation);
    const backend = new Backend(backendPath);
    t.after(() => backend.dispose());
    const meta = await backend.request("open", { path: fst });
    const call = () =>
      assert.fail("queries should use maps and the native waveform backend");
    const options = { maps, scopeMap: {}, files, call };
    const hierarchy = await createMcpHierarchy(
      { backend, meta },
      options,
      operation,
    );
    const query = (name, args) => hierarchy.query(name, args, operation);
    assert.equal(hierarchy.summary.num_signals, 5);
    assert.equal(hierarchy.summary.num_scopes, 3);
    assert.deepEqual(hierarchy.summary.definition_coverage.by_source, {
      netlist: 2,
    });
    assert.equal(
      (
        await query("find_instances", {
          under: "top",
          max_depth: 2,
          filter_noise: true,
        })
      ).count,
      1,
    );
    assert.equal(
      (await query("scope_info", { path: "top.u_circuit" })).declaration.line,
      3,
    );
    const listed = await query("list_signals", {
      path: "top.u_circuit",
      name_contains: "SPLIT",
    });
    assert.equal(listed.count, 1);
    assert.equal(listed.signals[0].name, "split[3:0]");
    assert.equal(listed.signals[0].width_matches_rtl, true);
    assert.deepEqual(listed.signals[0].present_bits, [0, 1, 3]);
    const slice = await query("signal_info", {
      path: "top.u_circuit.vec[6:5]",
    });
    assert.equal(slice.width, 2);
    assert.equal(slice.select_of, "top.u_circuit.vec");
    const aggregated = await query("signal_info", {
      path: "top.u_circuit.split[1:0]",
    });
    assert.equal(aggregated.width, 2);
    assert.equal(aggregated.full_path, "top.u_circuit.split [1]");
    assert.equal(aggregated.aggregated_from, 2);
    const staticOnly = await createMcpHierarchy(undefined, options, operation);
    const records = await staticOnly.query(
      "list_signals",
      { path: "circuit" },
      operation,
    );
    assert.equal(records.signals[0].width, 4);
    assert.equal(records.signals[0].kind, "net");
    const relocatedMaps = await readMcpMaps(mapsFile, [], {}, operation);
    const noFilelist = { ...options, maps: relocatedMaps, files: [] };
    const fromMaps = await createMcpHierarchy(undefined, noFilelist, operation);
    assert.deepEqual(await fromMaps.query("files", {}, operation), {
      count: 1,
      files: [rtl],
    });
    const fromMapsAndFst = await createMcpHierarchy(
      { backend, meta },
      noFilelist,
      operation,
    );
    assert.equal(
      (
        await fromMapsAndFst.query(
          "scope_info",
          { path: "top.u_circuit" },
          operation,
        )
      ).declaration.file,
      rtl,
    );
    assert.deepEqual(
      (await fromMapsAndFst.query("files", { modules_of: rtl }, operation))
        .modules,
      ["top", "circuit"],
    );
    const inferred = await createMcpHierarchy(
      { backend, meta },
      { ...options, maps: undefined },
      operation,
    );
    assert.equal(
      (await inferred.query("scope_info", { path: "top.u_circuit" }, operation))
        .definition_source,
      "inferred",
    );
  },
);
