// SPDX-License-Identifier: MPL-2.0

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { Backend } = require("../dist/backend");
const { VerilatorDesign } = require("../dist/verilator");
const { readWaveProject, saveWaveProject } = require("../dist/project");
const { restoreView } = require("../dist/view-state");

const fixture = process.env.WAVE_TEST_VERILATOR;
const stress = process.env.WAVE_TEST_VERILATOR_LARGE;

test("Verilator live build verification rejects replaced artifacts before launch", async (t) => {
  const { AutomationDebugger } = require("../dist/wave-debug-tools");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-live-build-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tree = path.join(directory, "Vtop.tree.json");
  const metadata = path.join(directory, "Vtop.tree.meta.json");
  const program = path.join(directory, "harness");
  const manifest = path.join(directory, "live-build.json");
  const legacyManifest = path.join(directory, "legacy-build.json");
  const executionLog = path.join(directory, "execution-source.jsonl");
  fs.writeFileSync(tree, JSON.stringify({
    type: "NETLIST",
    modulesp: [{ type: "MODULE", name: "top", level: 1 }],
  }));
  fs.writeFileSync(metadata, '{"files":{}}\n');
  fs.writeFileSync(program, "original harness");
  const header = JSON.stringify({
    format: "wave-workbench-execution", schemaVersion: 1, buildId: "fixture",
    waveformSha256: "0".repeat(64), scale: "1ns", statements: {},
  }) + "\n";
  fs.writeFileSync(executionLog, header);
  const seal = (output, ...args) => execFileSync(process.execPath, [
    path.resolve(__dirname, "../scripts/verilator-execution.mjs"),
    "seal-live-build", program, tree, output, ...args,
  ]);
  seal(manifest, "--execution-log", executionLog);
  seal(legacyManifest);
  const debugger_ = new AutomationDebugger({
    root: directory,
    active: () => undefined,
    start: () => assert.fail("Mismatched artifacts reached the harness launch."),
    stop: () => {},
  });
  t.after(() => debugger_.dispose());
  const launch = (verilatorBuildManifest = manifest) => debugger_.request({
    command: "launch",
    arguments: { program, verilatorTree: metadata, verilatorBuildManifest, executionLog },
  }, AbortSignal.timeout(5000));
  await assert.rejects(launch(legacyManifest), /Seal the execution source map/);
  fs.appendFileSync(executionLog, "\n");
  await assert.rejects(launch(), /execution source map SHA-256/);
  fs.writeFileSync(executionLog, header);
  fs.appendFileSync(metadata, "\n");
  await assert.rejects(launch, /elaboration metadata SHA-256/);
  fs.writeFileSync(metadata, '{"files":{}}\n');
  fs.writeFileSync(program, "different harness");
  await assert.rejects(launch, /harness executable differs/);
});

const startBackend = () =>
  new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"), {
    useVerdiLibraries: false,
  });

test("Verilator VCD and FST agree on alias values and source locations", { skip: !fixture }, async (t) => {
  const expected = [["29", "1111"], ["31", "0000"], ["33", "0001"], ["35", "0010"], ["37", "0011"]];
  for (const format of ["vcd", "fst"]) {
    await t.test(format, async (t) => {
      const backend = startBackend();
      t.after(() => backend.dispose());
      const waveform = path.join(fixture, "top." + format);
      const meta = await backend.request("open", { path: waveform });
      assert.equal(meta.backend, "rust-" + format);
      assert.equal(meta.scale, "1ps");
      const pc = meta.signals.find((s) => s.scope === "TOP.top.u0" && s.name === "pc[3:0]");
      const port = meta.signals.find((s) => s.scope === "TOP" && s.name === "left[3:0]");
      assert.equal(pc.id, port.id);
      const result = await backend.request("query", { signals: [pc.id], start: "30", end: "38", limit: 9 });
      assert.deepEqual(result[pc.id].events.map(([tick, value]) => [tick, value.padStart(pc.width, "0")]), expected);
      const design = await VerilatorDesign.open(path.join(fixture, "obj_dir/Vtop.tree.json"), meta.signals, [fixture]);
      assert.deepEqual((await design.children()).map((s) => s.fullname), ["TOP.top"]);
      assert.deepEqual((await design.instances("leaf")).map((s) => s.fullname).sort(), ["TOP.top.u0", "TOP.top.u1"]);
      const declaration = await design.resolve("TOP.top.u0.pc[3:0]");
      assert.equal(declaration.file, path.join(fixture, "fixture.sv"));
      assert.equal(declaration.line, 4);
      assert.equal(declaration.instance, "TOP.top.u0");
      assert.equal((await design.resolve("TOP.left[3:0]")).line, 18);
      const instance = await design.resolve("TOP.top.u1");
      assert.equal(instance.line, 20);
      assert.equal(instance.definitionLine, 4);
      assert.equal(await design.parent("TOP.top.u1.stages[0].u1"), "TOP.top.u1.stages[0]");
      assert.ok((await design.children("TOP.top.u1")).some((entry) => entry.fullname.endsWith("stages[1]")));

      const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-project-verilator-"));
      t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
      const projectFile = path.join(directory, "debug.waveproj");
      const designView = { selected: instance.fullname, expanded: ["TOP.top"], includeOther: true };
      const view = {
        chosen: [{ ...pc, group: "Core", annotation: { tags: ["verify"], note: "counter" } }],
        start: 28, end: 40, cursorA: 30, cursorB: 37,
        markers: [{ name: "overflow", time: 31 }], groupOrder: ["Core"],
        radix: "hex", collapsedGroups: [], expandedBuses: [], virtualDefinitions: [],
      };
      const traceProject = { filelist: path.join(directory, "sim.f"), workingDirectory: directory };
      const fsmViews = [{ signal: "TOP.top.state", states: { "00": "IDLE", "01": "BUSY" }, sequence: ["IDLE", "BUSY"], transitionLabels: { "00>01": "start" }, transitionConditions: { "00>01": "req_valid && ready" }, transitionActions: { "00>01": "start_tx" }, stateActions: { "00": "reset_regs" } }];
      await saveWaveProject(projectFile, waveform, view, undefined, design.path, designView, traceProject,
        undefined, undefined, undefined, undefined, fsmViews);
      const saved = JSON.parse(fs.readFileSync(projectFile, "utf8"));
      assert.ok(!path.isAbsolute(saved.verilator));
      assert.deepEqual(saved.traceProject, { filelist: "sim.f", workingDirectory: "" });
      const reopened = await readWaveProject(projectFile);
      assert.deepEqual(reopened.traceProject, traceProject);
      assert.deepEqual(reopened.fsmViews, fsmViews);
      const newBackend = startBackend();
      t.after(() => newBackend.dispose());
      const newMeta = await newBackend.request("open", { path: reopened.waveform });
      const newDesign = await VerilatorDesign.open(reopened.verilator, newMeta.signals, [fixture]);
      const restored = await restoreView(newBackend, reopened.view, newMeta);
      assert.equal(restored.chosen[0].group, "Core");
      assert.deepEqual(restored.chosen[0].annotation, view.chosen[0].annotation);
      assert.deepEqual(restored.markers, view.markers);
      assert.equal(restored.cursorB, 37);
      assert.deepEqual(reopened.designView, designView);
      assert.deepEqual(await newDesign.resolve(reopened.designView.selected), instance);
    });
  }
});

test("large Verilator FST pages past preview and seeds held signals at late seeks", { skip: !stress }, async (t) => {
  const backend = startBackend();
  t.after(() => backend.dispose());
  const waveform = path.join(stress, "top.fst");
  assert.ok(fs.statSync(waveform).size > 100 * 1024 * 1024);
  const meta = await backend.request("open", { path: waveform });
  assert.equal(meta.end, "99999");
  assert.ok(meta.total > meta.signals.length);
  const tail = await backend.request("search", { query: "", offset: meta.signals.length, limit: 512 });
  assert.equal(tail.signals.length, meta.total - meta.signals.length);
  const scope = "TOP.top.bank[255]";
  const page = await backend.request("scopeSignals", { query: scope, offset: 0, limit: 2 });
  assert.equal(page.signals.length, 2);
  assert.ok(page.total > page.signals.length);
  const constant = meta.signals.find((s) => s.name === "holding[63:0]");
  const ids = [...new Set(meta.signals.map((s) => s.id))].slice(0, 64);
  assert.equal(ids.length, 64);
  assert.ok(ids.includes(constant.id));
  const args = { signals: ids, start: "99000", end: "99031", limit: 100 };
  const data = await backend.request("query", args);
  assert.equal(Object.values(data).length, 64);
  for (const block of Object.values(data)) {
    assert.ok(Number(block.events[0][0]) <= Number(args.start));
    assert.ok(Number(block.events.at(-1)[0]) <= Number(args.end));
  }
  assert.equal(BigInt("0b" + data[constant.id].events[0][1]), 0x87654321f0e1d2c3n);
  const reduced = await backend.request("query", { ...args, signals: [ids[0], constant.id], limit: 3 });
  assert.equal(reduced[ids[0]].truncated, true);
  assert.equal(reduced[constant.id].truncated, false);
  const design = await VerilatorDesign.open(path.join(stress, "Vtop.tree.json"), meta.signals, [stress]);
  assert.equal((await design.children("TOP.top")).length, 256);
  assert.equal((await design.resolve(scope + ".flipped[63:0]")).instance, scope);
});

test("sampled Verilator declarations require an unambiguous path and matching width", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-sampled-declarations-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "Vtop.tree.json");
  const variable = (name, dtypep) => ({ type: "VAR", name, dtypep });
  fs.writeFileSync(filename, JSON.stringify({
    type: "NETLIST",
    modulesp: [{
      type: "MODULE", name: "top", level: 1,
      stmtsp: [
        variable("state", "asc"),
        variable("matrix", "matrix"),
        variable("shortMatrix", "matrix"),
        variable("rows", "rows"),
        variable("grid", "grid"),
        variable("flags", "flags"),
        { type: "GENBLOCK", name: "top", stmtsp: [variable("state", "signed")] },
        { type: "GENBLOCK", name: "lane[0]", stmtsp: [variable("delta", "signed")] },
      ],
    }],
    miscsp: [{ type: "TYPETABLE", typesp: [
      { type: "BASICDTYPE", addr: "asc", keyword: "logic", range: "4:7" },
      { type: "BASICDTYPE", addr: "signed", keyword: "logic", range: "-2:1", signed: true },
      { type: "PACKARRAYDTYPE", addr: "matrix", declRange: "[2:3]", refDTypep: "element" },
      { type: "BASICDTYPE", addr: "element", keyword: "logic", range: "-2:1" },
      { type: "UNPACKARRAYDTYPE", addr: "rows", declRange: "[-1:1]", refDTypep: "matrix" },
      { type: "UNPACKARRAYDTYPE", addr: "grid", declRange: "[2:1]", refDTypep: "rows" },
      { type: "UNPACKARRAYDTYPE", addr: "flags", declRange: "[0:1]", refDTypep: "bits" },
      { type: "BASICDTYPE", addr: "bits", keyword: "bit", range: "4:7" },
    ] }],
  }));
  fs.writeFileSync(filename.replace(".tree.json", ".tree.meta.json"), '{"files":{}}');
  const design = await VerilatorDesign.open(filename, [], [directory]);
  t.after(() => design.dispose());
  const shapes = design.liveSignalShapes({
    "TOP.state": "0000",
    "TOP.matrix": "10100011",
    "TOP.shortMatrix": "0011",
    "TOP.rows[-1]": "10010011",
    "TOP.rows[0]": "0000",
    "TOP.rows[2]": "01010101",
    "TOP.grid[2][-1]": "10010011",
    "TOP.grid[0][-1]": "10010011",
    "TOP.grid[2]": "10010011",
    "TOP.flags[1]": "1010",
    "TOP.top.state": "0000",
    "TOP.top.lane[0].delta": "0000",
    "TOP.lane[0].delta": "0",
    "TOP.lane[1].delta": "0000",
  });
  assert.deepEqual([...shapes], [
    ["TOP.state", { signed: false, range: [4, 7] }],
    ["TOP.matrix", { signed: false, dimensions: [[2, 3], [-2, 1]] }],
    ["TOP.rows[-1]", { signed: false, dimensions: [[2, 3], [-2, 1]], unpacked: { range: [-1, 1], twoState: false } }],
    ["TOP.grid[2][-1]", {
      signed: false, dimensions: [[2, 3], [-2, 1]],
      unpacked: { dimensions: [[2, 1], [-1, 1]], twoState: false },
    }],
    ["TOP.flags[1]", { signed: false, range: [4, 7], unpacked: { range: [0, 1], twoState: true } }],
    ["TOP.top.lane[0].delta", { signed: true, range: [-2, 1] }],
  ]);
});

test("module schematic uses elaborated port references and follows generated instances", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wave-module-schematic-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "Vtop.tree.json");
  const variable = (name, addr, direction) => ({ type: "VAR", name, addr, direction, loc: "f,3:1" });
  const ref = (name, varp, access = "RD") => ({ type: "VARREF", name, varp, access });
  const pin = (modVarp, expression) => ({ type: "PIN", modVarp, exprp: [expression] });
  fs.writeFileSync(filename, JSON.stringify({
    type: "NETLIST",
    modulesp: [
      { type: "MODULE", name: "top", level: 1, stmtsp: [
        variable("data", "data", "INPUT"),
        variable("q", "q", "OUTPUT"),
        { type: "GENBLOCK", name: "lanes[0]", itemsp: [
          { type: "CELL", name: "u", modp: "leaf", pinsp: [
            pin("d", { type: "SEL", fromp: [ref("data", "data")], lsbp: [{ name: "32'h4" }], widthConst: 4, declRange: "[7:0]" }),
            pin("out", ref("q", "q", "WR")),
            pin("enable", { type: "CONST", name: "1'h1" }),
            pin("complex", { type: "CONCAT" }),
          ] },
        ] },
      ] },
      { type: "MODULE", name: "leaf", addr: "leaf", stmtsp: [
        variable("d", "d", "INPUT"), variable("out", "out", "OUTPUT"),
        variable("en", "enable", "INPUT"), variable("complex", "complex", "INPUT"),
        variable("unused", "unused", "INPUT"),
        { type: "ALWAYS", keyword: "always_ff", loc: "f,7:1",
          stmtsp: [ref("d", "d"), ref("out", "out", "WR")] },
      ] },
    ],
  }));
  fs.writeFileSync(filename.replace(".tree.json", ".tree.meta.json"), JSON.stringify({
    files: { f: { filename: "fixture.sv" } },
  }));
  const design = await VerilatorDesign.open(filename, [], [directory]);
  t.after(() => design.dispose());
  const top = design.moduleSchematic();
  assert.equal(top.module.instance, "top");
  const instance = top.nodes.find((node) => node.kind === "module");
  assert.equal(instance.instance, "top.lanes[0].u");
  const ports = Object.fromEntries(instance.ports.map((port) => [port.label, port]));
  assert.equal(ports.unused.status, "open");
  assert.equal(ports.complex.status, "unresolved");
  assert.equal(top.partial, true);
  assert.ok(top.edges.some((edge) => edge.from === "net:top.data" && edge.toPort === ports.d.id && edge.label === "[7:4]"));
  assert.ok(top.edges.some((edge) => edge.fromPort === ports.out.id && edge.to === "net:top.q"));
  const constant = top.nodes.find((node) => node.kind === "constant");
  assert.equal(constant.label, "1'b1");
  assert.ok(top.edges.some((edge) => edge.from === constant.id && edge.toPort === ports.en.id));
  const leaf = design.moduleSchematic(instance.instance);
  const process = leaf.nodes.find((node) => node.label === "always_ff");
  assert.equal(leaf.module.parent, "top");
  assert.equal(leaf.partial, false);
  assert.equal(process.location.line, 7);
  assert.ok(leaf.edges.some((edge) => edge.from === "net:top.lanes[0].u.d" && edge.to === process.id));
  assert.ok(leaf.edges.some((edge) => edge.from === process.id && edge.to === "net:top.lanes[0].u.out"));
});
