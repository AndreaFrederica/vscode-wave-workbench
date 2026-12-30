// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");
const { createAnalysisProjects } = require("../dist/wave-analysis-projects");
const { createStaticTools } = require("../dist/wave-static-tools");
const { queryStaticRtl } = require("../dist/wave-mcp-static");
const { headlessTraceHost } = require("../dist/headless-vide");

const trackTask = (_label, _file, work) => work();

async function fixture(t) {
  const workspace = await fs.mkdtemp(
    path.join(os.tmpdir(), "wave-static-test-"),
  );
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const file = "RTL top.sv";
  await fs.writeFile(path.join(workspace, "rtl.f"), `"${file}"\n`);
  await fs.writeFile(
    path.join(workspace, "vide.toml"),
    `source_files = ["${file}"]\ntop_modules = ["top"]\n`,
  );
  await fs.writeFile(
    path.join(workspace, file),
    [
      "module top(input logic a, input logic en, output logic y);",
      "  /* 😀 */ wire b;",
      "  assign b = a;",
      "  always_comb begin",
      "    if (en) y = b;",
      "    else y = 1'b0;",
      "  end",
      "endmodule",
    ].join("\n"),
  );
  const host = headlessTraceHost(workspace, {}, () => {});
  t.after(() => host.dispose());
  return { workspace, file, host };
}

test("two runs of one KDB can take turns using the same unchanged VIDE index", async (t) => {
  const { workspace, file, host } = await fixture(t);
  const input = path.join(workspace, file);
  const opened = [];
  host.getVide = async () => ({
    openTraceProject: async () => {
      const session = { closed: false, dispose() { this.closed = true; } };
      opened.push(session);
      return session;
    },
  });
  const projects = createAnalysisProjects(host, () => undefined, () => undefined, trackTask);
  t.after(() => {
    projects.dispose();
    opened.forEach(session => session.dispose());
  });
  const project = { filelist: path.join(workspace, "rtl.f"), workingDirectory: workspace };
  async function acquire(database) {
    const viewer = { kdb: { kind: "kdb", path: database }, backend: {} };
    const batch = {
      compilation: { complete: true, files: [pathToFileURL(input).href], includeDirs: [] },
    };
    const { session } = await projects.openSimulationTrace(project, viewer, viewer.kdb, batch);
    return { session, release: () => batch.keepSession(session) };
  }
  // Freshly written files are excluded from the cache during indexing.
  await new Promise(resolve => setTimeout(resolve, 20));
  const reference = await acquire("simv.daidir");
  assert.equal(await reference.release(), true);
  const second = await acquire("simv.daidir");
  assert.equal(second.session, reference.session);
  const concurrent = await acquire("simv.daidir");
  assert.notEqual(concurrent.session, second.session);
  assert.equal(await second.release(), true);
  const other = await acquire("other.daidir");
  assert.notEqual(other.session, reference.session);
  await fs.appendFile(input, "\n");
  const changed = await acquire("simv.daidir");
  assert.notEqual(changed.session, reference.session);
  assert.equal(reference.session.closed, true);
});

test("static trace resolves an identifier with UTF-16 coordinates and closes sessions", async (t) => {
  const { workspace, file, host } = await fixture(t);
  const input = path.join(workspace, file);
  let closed = false;
  let seen;
  host.getVide = async () => ({
    openTraceProject: async (manifest) => {
      assert.ok(manifest.includes(input));
      return {
        get closed() {
          return closed;
        },
        dispose() {
          closed = true;
        },
        traceDrivers(params) {
          seen = params;
          return {
            schemaVersion: 1,
            root: 0,
            scope: "file",
            signals: [{ id: 0, name: "b" }],
            assignments: [],
            frontier: [],
            diagnostics: [],
          };
        },
      };
    },
  });
  const projects = createAnalysisProjects(
    host,
    () => undefined,
    () => undefined,
    trackTask,
  );
  const service = createStaticTools(host, projects);
  t.after(() => service.dispose());
  const operation = new AbortController().signal;
  const request = (name, args) =>
    service.request(name, args, operation, workspace);
  const { sessionId } = await request("wave_static_open", {
    filelist: "rtl.f",
  });
  const args = { sessionId, file, line: 2, signal: "b" };
  const result = await request("wave_static_trace", args);
  assert.equal(result.column, "  /* 😀 */ wire ".length + 1);
  assert.equal(seen.textDocument.uri, pathToFileURL(input).href);
  assert.deepEqual(seen.position, { line: 1, character: result.column - 1 });
  assert.equal(result.coverage.status, "resolvedWithinScope");
  await fs.appendFile(input, "\n");
  await assert.rejects(request("wave_static_trace", args), /inputs changed/);
  assert.deepEqual(await request("wave_static_close", { sessionId }), {
    sessionId,
    closed: true,
  });
  assert.equal(closed, true);
  await assert.rejects(
    request("wave_static_trace", args),
    /Unknown static RTL session/,
  );
});

test(
  "modified VIDE traces static drivers and loads without wave data",
  {
    skip: !process.env.WAVE_WORKBENCH_VIDE_PATH,
  },
  async (t) => {
    const { workspace, file, host } = await fixture(t);
    const projects = createAnalysisProjects(
      host,
      () => undefined,
      () => undefined,
      trackTask,
    );
    const service = createStaticTools(host, projects);
    t.after(() => service.dispose());
    const operation = new AbortController().signal;
    const request = (name, args) =>
      service.request(name, args, operation, workspace);
    for (const project of [
      { filelist: "rtl.f" },
      { videManifest: "vide.toml" },
    ]) {
      const { sessionId } = await request("wave_static_open", project);
      const { trace } = await request("wave_static_trace", {
        sessionId,
        file,
        line: 1,
        signal: "y",
      });
      assert.equal(trace.signals.find(({ id }) => id === trace.root).name, "y");
      const assignment = trace.assignments.find(
        ({ location }) => location.range.start.line === 4,
      );
      const roles = assignment.inputs.map(({ kind, signal }) => [
        kind,
        trace.signals.find(({ id }) => id === signal).name,
      ]);
      assert.ok(roles.some(([kind, name]) => kind === "data" && name === "b"));
      assert.ok(
        roles.some(([kind, name]) => kind === "control" && name === "en"),
      );
      const { trace: loads } = await request("wave_static_trace", {
        sessionId,
        file,
        line: 2,
        signal: "b",
        direction: "loads",
      });
      assert.equal(loads.signals.find(({ id }) => id === loads.root).name, "b");
      assert.ok(
        loads.assignments.some(
          ({ location }) => location.range.start.line === 4,
        ),
      );
      await request("wave_static_close", { sessionId });
    }
  },
);

async function designFixture(workspace) {
  const source = "design.sv";
  await fs.writeFile(
    path.join(workspace, source),
    [
      "module child(input logic [7:0] data, output logic y);",
      "  assign y = data[0];",
      "endmodule",
      "module dut_top(input logic [7:0] a, output logic y);",
      "  child u(.data(a), .y(y));",
      "  task automatic probe(input logic arg);",
      "    logic scratch;",
      "  endtask",
      "endmodule",
    ].join("\n"),
  );
  const port = (name, addr, loc, direction, dtypep) => ({
    type: "VAR",
    name,
    addr,
    loc,
    direction,
    dtypep,
  });
  const pin = (modVarp, name, varp, access) => ({
    type: "PIN",
    modVarp,
    loc: "f,5:12",
    exprp: [{ type: "VARREF", name, varp, access }],
  });
  const designJson = "Vdesign.tree.json";
  await fs.writeFile(
    path.join(workspace, designJson),
    JSON.stringify({
      type: "NETLIST",
      modulesp: [
        {
          type: "MODULE",
          name: "dut_top",
          level: 1,
          loc: "f,4:8",
          stmtsp: [
            port("a", "ta", "f,4:33", "INPUT", "bus"),
            port("y", "ty", "f,4:49", "OUTPUT", "scalar"),
            {
              type: "CELL",
              name: "u",
              modName: "child",
              loc: "f,5:9",
              pinsp: [pin("d", "a", "ta", "RD"), pin("c", "y", "ty", "WR")],
            },
            {
              type: "TASK",
              name: "probe",
              loc: "f,6:18",
              stmtsp: [
                port("arg", "taskarg", "f,6:36", "INPUT", "scalar"),
                {
                  type: "VAR",
                  name: "scratch",
                  addr: "taskscratch",
                  loc: "f,7:11",
                  dtypep: "scalar",
                },
              ],
            },
          ],
        },
        {
          type: "MODULE",
          name: "child",
          loc: "f,1:8",
          stmtsp: [
            port("data", "d", "f,1:32", "INPUT", "bus"),
            port("y", "c", "f,1:51", "OUTPUT", "scalar"),
          ],
        },
      ],
      miscsp: [
        {
          type: "TYPETABLE",
          typesp: [
            { type: "BASICDTYPE", addr: "bus", keyword: "logic", range: "7:0" },
            { type: "BASICDTYPE", addr: "scalar", keyword: "logic" },
          ],
        },
      ],
    }),
  );
  const metadata = "Vdesign.tree.meta.json";
  await fs.writeFile(
    path.join(workspace, metadata),
    JSON.stringify({ files: { f: { filename: source } } }),
  );
  return { designJson, metadata, source };
}

test("static design JSON lists files, scopes and signal declarations without a running VIDE instance", async (t) => {
  const { workspace, host } = await fixture(t);
  const { designJson, metadata, source } = await designFixture(workspace);
  host.getVide = () => assert.fail("JSON enumeration should not start VIDE");
  const service = createStaticTools(
    host,
    createAnalysisProjects(
      host,
      () => undefined,
      () => undefined,
      trackTask,
    ),
  );
  t.after(() => service.dispose());
  const operation = new AbortController().signal;
  const request = (name, args) =>
    service.request(name, args, operation, workspace);
  const opened = await request("wave_static_open", { designJson: metadata });
  const { sessionId } = opened;
  assert.equal(opened.designJson, path.join(workspace, designJson));
  assert.equal(opened.top, "dut_top");
  const files = await request("wave_static_files", { sessionId });
  assert.deepEqual(files.rows, [
    { file: path.join(workspace, source), modules: ["dut_top", "child"] },
  ]);
  assert.deepEqual(
    (await request("wave_static_files", { sessionId, modulesOf: source })).rows,
    ["dut_top", "child"],
  );
  assert.deepEqual(
    (await request("wave_static_modules", { sessionId, nameContains: "HILD" }))
      .rows,
    ["child"],
  );
  assert.equal(
    (
      await request("wave_static_files", {
        sessionId,
        exact: true,
        name: source,
      })
    ).total,
    1,
  );
  const first = await request("wave_static_instances", {
    sessionId,
    depth: 2,
    limit: 1,
  });
  assert.equal(first.total, 2);
  assert.equal(first.nextOffset, 1);
  assert.equal(first.rows[0].fullname, "dut_top");
  const second = await request("wave_static_instances", {
    sessionId,
    under: "dut_top",
  });
  assert.equal(second.rows[0].fullname, "dut_top.u");
  assert.equal(second.rows[0].parent, "dut_top");
  assert.equal(second.nextOffset, null);
  assert.deepEqual(
    (
      await request("wave_static_instances", {
        sessionId,
        module: "child",
        nameContains: "U",
      })
    ).rows.map((row) => row.fullname),
    ["dut_top.u"],
  );
  const scope = await request("wave_static_scope_info", {
    sessionId,
    path: "dut_top.u",
  });
  assert.equal(scope.module, "child");
  assert.equal(scope.declaration.line, 1);
  assert.equal(scope.instantiation.line, 5);
  const signals = await request("wave_static_signals", {
    sessionId,
    instance: "dut_top.u",
  });
  assert.deepEqual(
    signals.rows.map(({ name, direction, width, line }) => [
      name,
      direction,
      width,
      line,
    ]),
    [
      ["data", "input", 8, 1],
      ["y", "output", 1, 1],
    ],
  );
  assert.equal(
    (
      await request("wave_static_signal_info", {
        sessionId,
        path: "dut_top.u.data",
      })
    ).width,
    8,
  );
  assert.deepEqual(
    (
      await request("wave_static_signals", {
        sessionId,
        instance: "dut_top.u",
        signalType: "Input",
        nameContains: "ATA",
      })
    ).rows.map((row) => row.name),
    ["data"],
  );
  const query = (name, args) =>
    queryStaticRtl(name, args, sessionId, request, operation);
  assert.deepEqual(
    (await query("find_instances", { under: "", max_depth: 2, limit: 2 }))
      .instances,
    [
      {
        path: "dut_top",
        module_type: "dut_top",
        scope_kind: "module",
        source: "netlist",
      },
      {
        path: "dut_top.u",
        module_type: "child",
        scope_kind: "module",
        source: "netlist",
      },
    ],
  );
  assert.deepEqual(
    (await query("find_instances", { module: "child", name_contains: "U" }))
      .instances,
    ["dut_top.u"],
  );
  assert.deepEqual((await query("list_modules", {})).modules, [
    "child",
    "dut_top",
  ]);
  assert.equal(
    (await query("scope_info", { path: "child" })).module_type,
    "child",
  );
  assert.equal(
    (await query("list_signals", { path: "u", signal_type: "Output" }))
      .signals[0].name,
    "y",
  );
  assert.deepEqual(
    (await query("signal_info", { path: "child.data" })).declaration,
    {
      file: path.join(workspace, source),
      line: 1,
    },
  );
  assert.deepEqual(
    (await query("files", { name: source, exact: true })).files,
    [path.join(workspace, source)],
  );
  assert.deepEqual((await query("files", { modules_of: source })).modules, []);
  assert.deepEqual(
    (await query("files", { modules_of: path.join(workspace, source) }))
      .modules,
    ["dut_top", "child"],
  );
  assert.deepEqual(
    (await query("list_signals", { path: "dut_top" })).signals.map(
      ({ name }) => name,
    ),
    ["a", "y"],
  );
  assert.match(
    (await query("signal_info", { path: "dut_top.scratch" })).error,
    /signal not found/,
  );
  await assert.rejects(
    request("wave_static_signals", { sessionId, instance: "dut_top.u.y" }),
    /Unknown RTL scope/,
  );
  await fs.appendFile(path.join(workspace, metadata), "\n");
  await assert.rejects(
    request("wave_static_files", { sessionId }),
    /inputs changed/,
  );
  await request("wave_static_close", { sessionId });
});

test(
  "static JSON traces through an elaborated child's port without wave data",
  {
    skip: !process.env.WAVE_WORKBENCH_VIDE_PATH,
  },
  async (t) => {
    const { workspace, host } = await fixture(t);
    const { designJson } = await designFixture(workspace);
    const service = createStaticTools(
      host,
      createAnalysisProjects(
        host,
        () => undefined,
        () => undefined,
        trackTask,
      ),
    );
    t.after(() => service.dispose());
    const operation = new AbortController().signal;
    const request = (name, args) =>
      service.request(name, args, operation, workspace);
    const { sessionId } = await request("wave_static_open", { designJson });
    const report = await request("wave_static_trace", {
      sessionId,
      path: "dut_top.y",
    });
    assert.equal(report.trace.scope, "elaborated");
    assert.equal(report.coverage.status, "partial");
    assert.ok(report.trace.assignments.some(({ kind }) => kind === "port"));
    assert.ok(
      report.trace.signals.some(
        ({ name, instance }) => name === "data" && instance === "dut_top.u",
      ),
    );
    assert.deepEqual(
      (
        await request("wave_static_fanin", {
          sessionId,
          path: "dut_top.y",
          depth: 2,
        })
      ).rows,
      ["dut_top.a", "dut_top.u.data", "dut_top.u.y"],
    );
    assert.deepEqual(
      (
        await request("wave_static_connectivity", {
          sessionId,
          path: "dut_top.u.data",
        })
      ).rows,
      ["dut_top.a", "dut_top.u.y"],
    );
    assert.ok(
      report.trace.signals.some(
        ({ name, instance }) => name === "a" && instance === "dut_top",
      ),
    );
    await request("wave_static_close", { sessionId });
  },
);

test(
  "source-list and filelist static sessions generate and clean up a Verilator design",
  {
    skip:
      !process.env.WAVE_WORKBENCH_VIDE_PATH ||
      !process.env.WAVE_WORKBENCH_VERILATOR_PATH,
  },
  async (t) => {
    const { workspace, host } = await fixture(t);
    const source = "state top.sv";
    await fs.writeFile(
      path.join(workspace, source),
      [
        '`include "state.svh"',
        "module enum_top(input logic clk, output logic [1:0] value);",
        "  typedef enum logic [1:0] {IDLE = 0, GO = `GO_VALUE} state_t;",
        "  state_t state = IDLE;",
        "  logic gate;",
        "  enum_gate u_gate(.a(clk), .y(gate));",
        "  always @(posedge gate) state <= state == IDLE ? GO : IDLE;",
        "  assign value = state;",
        "endmodule",
      ].join("\n"),
    );
    await fs.mkdir(path.join(workspace, "includes"));
    await fs.writeFile(
      path.join(workspace, "includes", "state.svh"),
      "`ifndef GO_VALUE\n`define GO_VALUE 1\n`endif\n",
    );
    await fs.mkdir(path.join(workspace, "library"));
    const gate = path.join("library", "enum_gate.sv");
    await fs.writeFile(
      path.join(workspace, gate),
      "module enum_gate(input logic a, output logic y); assign y = a; endmodule\n",
    );
    await fs.writeFile(
      path.join(workspace, "enum.f"),
      `"${source}"\n-y library\n+libext+.sv\n--top-module wrong_top\n+define+GO_VALUE=3\n`,
    );
    const service = createStaticTools(
      host,
      createAnalysisProjects(
        host,
        () => undefined,
        () => undefined,
        trackTask,
      ),
    );
    t.after(() => service.dispose());
    const operation = new AbortController().signal;
    const request = (name, args) =>
      service.request(name, args, operation, workspace);
    for (const args of [
      { sources: [source, gate] },
      { filelist: "enum.f", generateDesign: true },
    ]) {
      Object.assign(args, {
        includeDirs: ["includes"],
        defines: ["GO_VALUE=2"],
        ...(args.filelist && { top: "enum_top" }),
      });
      const opened = await request("wave_static_open", args);
      assert.equal(opened.top, "enum_top");
      const manifest = await fs.readFile(opened.videManifest, "utf8");
      assert.match(manifest, /include_dirs = .*includes/);
      assert.match(manifest, /defines = \["GO_VALUE=2"\]/);
      assert.match(manifest, /top_modules = \["enum_top"\]/);
      if (args.filelist)
        assert.match(manifest, /library_files = .*enum_gate\.sv/);
      await fs.access(opened.designJson);
      const state = await request("wave_static_signal_info", {
        sessionId: opened.sessionId,
        path: "enum_top.state",
      });
      assert.deepEqual(state.enumValues, [
        { name: "IDLE", bits: "00" },
        { name: "GO", bits: "10" },
      ]);
      assert.equal(state.width, 2);
      await request("wave_static_close", { sessionId: opened.sessionId });
      await assert.rejects(fs.stat(opened.designJson), { code: "ENOENT" });
      await assert.rejects(fs.stat(opened.videManifest), { code: "ENOENT" });
    }
  },
);

test(
  "static generation uses option-only filelists and detects all root modules",
  {
    skip:
      !process.env.WAVE_WORKBENCH_VIDE_PATH ||
      !process.env.WAVE_WORKBENCH_VERILATOR_PATH,
  },
  async (t) => {
    const { workspace, host } = await fixture(t);
    await fs.mkdir(path.join(workspace, "config", "includes"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(workspace, "config", "options.f"),
      "+incdir+includes\n+define+BUS_WIDTH=8\n",
    );
    await fs.writeFile(
      path.join(workspace, "config", "includes", "second.svh"),
      "module zeta(input logic b); endmodule\n",
    );
    await fs.writeFile(
      path.join(workspace, "two-roots.sv"),
      [
        '`include "second.svh"',
        "module alpha(input logic [`BUS_WIDTH-1:0] a); endmodule",
      ].join("\n"),
    );
    const service = createStaticTools(
      host,
      createAnalysisProjects(
        host,
        () => undefined,
        () => undefined,
        trackTask,
      ),
    );
    t.after(() => service.dispose());
    const operation = new AbortController().signal;
    const call = (name, args) =>
      service.request(name, args, operation, workspace);
    const args = { filelist: "config/options.f", generateDesign: true };
    await assert.rejects(call("wave_static_open", args), /needs RTL sources/);
    const opened = await call("wave_static_open", {
      ...args,
      sources: ["two-roots.sv"],
    });
    const actual = await queryStaticRtl(
      "find_instances",
      { under: "", max_depth: 10 },
      opened.sessionId,
      call,
      operation,
    );
    assert.deepEqual(
      actual.instances.map(({ path }) => path),
      ["alpha", "zeta"],
    );
    assert.deepEqual(opened.topModules.slice().sort(), ["alpha", "zeta"]);
    const signal = await call("wave_static_signal_info", {
      sessionId: opened.sessionId,
      path: "alpha.a",
    });
    assert.equal(signal.width, 8);
    await call("wave_static_close", { sessionId: opened.sessionId });
  },
);
