// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {TclRunner}=require('../dist/tcl');const {formatValue,quote}=require('../dist/commands');
test('real Tcl: variables, loops, nested lists, source, persistence, errors and isolation',async t=>{
  const seen=[];const runner=new TclRunner(async(name,args)=>{seen.push({name,args});if(name==='wvZoom'&&args[0].value==='bad')throw Error('bad time');return '1';});t.after(()=>runner.dispose());
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-tcl-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'signals.tcl'),'set w [wvCreateWindow]; foreach sig {clk data} {wvAddSignal -win $w -group [list {MAC group} [list $sig]]}; set sum [expr {3+4}]');
  assert.equal(await runner.run('source signals.tcl',dir),'7');assert.equal(await runner.run('expr {$sum+1}',dir),'8');
  assert.equal(seen[1].args[3].items[0].value,'MAC group');
  assert.equal(seen[1].args[3].items[1].items[0].value,'clk');
  await assert.rejects(runner.run('wvZoom bad 10',dir),/bad time/);
  await assert.rejects(runner.run('wvNonexistent',dir),/Unsupported Verdi/);
  await assert.rejects(runner.run('exec touch should-not-exist',dir),/Unsupported Verdi/);
  assert.equal(await runner.run('set sum',dir),'7');
  assert.equal(await runner.isComplete('expr {'),false);
  assert.equal(await runner.isComplete('expr {\n  $sum + 1\n}'),true);
  assert.equal(await runner.run('set sum',dir),'7');
  const dangerous='a [$sum] $var "x" \\ {hello}\nend';assert.equal(await runner.run('set literal '+quote(dangerous),dir),dangerous);
});
test('value formats preserve bit order, signed values and partial unknown nibbles',()=>{
  assert.equal(formatValue('11110000',8,'2Com'),'-16');assert.equal(formatValue('11110000',8,'Hex'),'f0');assert.equal(formatValue('1',8,'Hex',true),'01');assert.equal(formatValue('1010xxxx',8,'Hex'),'ax');assert.equal(formatValue('zzzz',8,'Bin',true),'zzzzzzzz');
});

test("clock SDC parses Tcl variables without exposing waveform or host file commands", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, "external.sdc"),
    "create_clock -name external -period 9 top.clk\n");
  const filename = path.join(directory, "constraints.sdc");
  fs.writeFileSync(filename, [
    "set period 4",
    "create_clock -name local -period $period [get_ports clk]",
    "set_false_path -from [get_clocks missing] -to [get_clocks local]",
    "source external.sdc",
  ].join("\n"));
  const design = {
    async children() { return [{ fullname: "top" }]; },
    async resolve(fullname) {
      if (fullname === "top.clk") return { fullname, kind: "npiPort" };
    },
  };
  const result = await readClockSdc(filename, design, undefined, new AbortController().signal);
  assert.deepEqual(result.clocks, [{ name: "local", targets: ["top.clk"], period: 4 }]);
  assert.ok(result.issues.some(({ command, reason }) => command === "Tcl" && /invalid command name "source"/.test(reason)));
  assert.ok(result.issues.some(({ command, reason }) => command === "set_false_path" && /Unbound clock selector: missing/.test(reason)));
});

test("clock SDC expands hierarchical object collections across nested scopes", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-hierarchical-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "constraints.sdc");
  fs.writeFileSync(filename, [
    "create_clock -name data_clock -period 4 [get_nets -hierarchical data]",
    "set_false_path -through [get_cells -hierarchical * -filter {ref_name == leaf}]",
    "create_clock -name regex_clock -period 4 [get_nets -hierarchical -regexp {^u[01]\\.data$}]",
    "set_false_path -through [get_cells -regexp {^u[01]$}]",
  ].join("\n"));
  const children = {
    "": [{ fullname: "top", kind: "npiModule" }],
    top: [
      { fullname: "top.u0", kind: "npiModule" },
      { fullname: "top.u1", kind: "npiModule" },
      { fullname: "top.u1.inner", kind: "npiModule" },
    ],
  };
  const design = {
    kind: "verilator",
    async children(fullname = "", all = false) {
      const values = children[fullname] ?? [];
      return all || fullname !== "top" ? values : values.slice(0, 2);
    },
    async resolve(fullname) {
      if (["top.u0", "top.u1", "top.u1.inner"].includes(fullname))
        return { fullname, kind: "npiModule", module: fullname.endsWith("inner") ? "other" : "leaf" };
    },
    async signals(instance) { return ["top.u0", "top.u1", "top.u1.inner"].includes(instance) ? ["data"] : []; },
  };
  const result = await readClockSdc(filename, design, undefined, new AbortController().signal);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.clocks[0].targets, ["top.u1.inner.data"]);
  assert.deepEqual(result.falsePaths[0].through[0].values, ["top.u0", "top.u1"]);
  assert.deepEqual(result.clocks[1].targets, ["top.u0.data", "top.u1.data"]);
  assert.deepEqual(result.falsePaths[1].through[0].values, ["top.u0", "top.u1"]);
});

test("clock SDC preserves propagated clocks and ideal network declarations", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-network-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "constraints.sdc");
  fs.writeFileSync(filename, [
    "create_clock -name sys -period 4 [get_ports clk]",
    "set_propagated_clock [get_clocks sys]",
    "set_ideal_network [get_nets clk]",
    "set_clock_uncertainty -setup 0.25 -from [get_clocks sys] -to [get_clocks sys]",
    "set_clock_latency 0.2 [get_clocks sys]",
    "set_clock_latency -source -late -rise 0.4 [get_clocks sys]",
    "set_clock_transition -fall -max 0.08 [get_clocks sys]",
    "set_case_analysis static -comment {mode setup} [get_ports data]",
    "set_load -max -fall 0.12 -subtract_pin_load [get_ports q]",
    "set_driving_cell -lib_cell NAND2_X1 -pin A -from_pin B -library lsi_10k -max -rise -clock sys -clock_fall -sms_scenarios [get_sms_scenarios fast] -input_transition_rise 0.03 [get_ports data]",
    "set_size_only [get_cells u0]",
    "set_critical_range 0.2 [get_ports q]",
    "set_input_delay -max 1.5 -clock [get_clocks sys] -reference_pin [get_ports clk] -level_sensitive -sms_scenarios [get_sms_scenarios fast] [get_ports data]",
    "set_output_delay -min 0.75 -clock_fall -network_latency_included -clock [get_clocks sys] [get_ports q]",
    "set_input_delay -max 0.5 -add_delay -clock [get_clocks sys] [get_ports data]",
  ].join("\n"));
  const design = {
    async children() { return [{ fullname: "top" }]; },
    async resolve(fullname) {
      if (["top.clk", "top.data", "top.q"].includes(fullname)) return { fullname, kind: "npiPort" };
      if (fullname === "top.u0") return { fullname, kind: "npiModule" };
    },
    kind: "verilator",
  };
  const result = await readClockSdc(filename, design, undefined, new AbortController().signal);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.networkRules.map(({ kind, selector }) => [kind, selector.kind, selector.values]), [
    ["propagatedClock", "clocks", ["sys"]],
    ["idealNetwork", "objects", ["top.clk"]],
  ]);
  assert.deepEqual(result.clockUncertainties, [{
    value: 0.25,
    from: { kind: "clocks", values: ["sys"] },
    to: { kind: "clocks", values: ["sys"] },
    check: "setup",
  }]);
  assert.deepEqual(result.clockLatencies, [
    { delay: 0.2, clocks: ["sys"] },
    { delay: 0.4, clocks: ["sys"], source: true, transition: "rising", earlyLate: "late" },
  ]);
  assert.deepEqual(result.clockTransitions, [{ value: 0.08, clocks: ["sys"], transition: "falling", check: "max" }]);
  assert.deepEqual(result.clockTransitionResolution, [
    { clock: "sys", check: "max", transition: "falling", rules: [1], appliedRule: 1, value: 0.08 },
  ]);
  assert.deepEqual(result.caseAnalyses, [{ value: "static", objects: ["top.data"], comment: "mode setup" }]);
  assert.deepEqual(result.caseAnalysisResolution, [{ value: "static", objects: ["top.data"], comment: "mode setup", object: "top.data", rules: [1], appliedRule: 1 }]);
  assert.deepEqual(result.loadConstraints, [{
    value: 0.12, objects: ["top.q"], check: "max", transition: "falling", subtractPinLoad: true,
  }]);
  assert.deepEqual(result.drivingCellConstraints, [{
    objects: ["top.data"], libCell: "NAND2_X1", pin: "A", fromPin: "B", library: "lsi_10k", clock: "sys", clockFall: true, smsScenarios: ["fast"], check: "max", transition: "rising", inputTransitionRise: 0.03,
  }]);
  assert.deepEqual(result.sizeOnlyConstraints, [{ objects: ["top.u0"] }]);
  assert.deepEqual(result.sizeOnlyResolution, [{ object: "top.u0", rules: [1], appliedRule: 1, value: true }]);
  assert.deepEqual(result.criticalRangeConstraints, [{ value: 0.2, objects: ["top.q"] }]);
  assert.deepEqual(result.clockLatencyResolution, [{ clock: "sys", rules: [2, 1], appliedRules: [2, 1], selectedRule: 2 }]);
  assert.deepEqual(result.ioDelays, [
    { kind: "input", delay: 1.5, ports: ["top.data"], clock: ["sys"], referencePin: "top.clk", levelSensitive: true, smsScenarios: ["fast"], check: "max" },
    { kind: "output", delay: 0.75, ports: ["top.q"], clock: ["sys"], check: "min", clockFall: true, networkLatencyIncluded: true },
    { kind: "input", delay: 0.5, ports: ["top.data"], clock: ["sys"], check: "max", addDelay: true },
  ]);
  assert.deepEqual(result.ioDelayResolution, [
    { kind: "input", port: "top.data", clock: "sys", referencePin: "top.clk", levelSensitive: true, smsScenarios: ["fast"], rules: [1], appliedRules: [1], selectedRule: 1, totalDelay: 1.5 },
    { kind: "output", port: "top.q", clock: "sys", rules: [2], appliedRules: [2], selectedRule: 2, totalDelay: 0.75, networkLatencyIncluded: true },
    { kind: "input", port: "top.data", clock: "sys", rules: [3], appliedRules: [3], selectedRule: 3, totalDelay: 0.5 },
  ]);
});

test("clock SDC rejects an early latency without source", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-latency-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "constraints.sdc");
  fs.writeFileSync(filename, [
    "create_clock -name sys -period 4 [get_ports clk]",
    "set_clock_latency -early 0.1 [get_clocks sys]",
  ].join("\n"));
  const design = {
    async children() { return [{ fullname: "top" }]; },
    async resolve(fullname) {
      if (fullname === "top.clk") return { fullname, kind: "npiPort" };
    },
  };
  const result = await readClockSdc(filename, design, undefined, new AbortController().signal);
  assert.deepEqual(result.clockLatencies, undefined);
  assert.deepEqual(result.issues, [{ command: "set_clock_latency", reason: "Clock latency -early requires -source" }]);
});

test("clock SDC resolves case analysis transition values by latest declaration", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-case-resolution-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "constraints.sdc");
  fs.writeFileSync(filename, [
    "set_case_analysis rising [get_ports sel]",
    "set_case_analysis falling [get_ports sel]",
  ].join("\n"));
  const design = {
    async children() { return [{ fullname: "top" }]; },
    async resolve(fullname) {
      if (fullname === "top.sel") return { fullname, kind: "npiPort" };
    },
  };
  const result = await readClockSdc(filename, design, undefined, new AbortController().signal);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.caseAnalysisResolution, [{
    value: "falling", objects: ["top.sel"], object: "top.sel", rules: [1, 2], appliedRule: 2,
  }]);
});

test("clock SDC imports simple uncertainty and rejects mixed forms", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-uncertainty-simple-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const design = {
    async children() { return [{ fullname: "top" }]; },
    async resolve(fullname) {
      if (["top.clk", "top.pin"].includes(fullname)) return { fullname, kind: "npiPort" };
    },
  };
  const simple = path.join(directory, "simple.sdc");
  fs.writeFileSync(simple, [
    "set_clock_uncertainty -setup 0.4 [get_clocks sys]",
    "set_clock_uncertainty -hold 0.2 [get_ports clk]",
    "set_clock_uncertainty -setup 0.7 -from [get_clocks sys] -to [get_clocks sys]",
  ].join("\n"));
  const simpleResult = await readClockSdc(simple, design, undefined, new AbortController().signal);
  assert.deepEqual(simpleResult.issues, []);
  assert.deepEqual(simpleResult.clockUncertainties, [
    { value: 0.4, objects: ["sys"], simpleKind: "clock", check: "setup" },
    { value: 0.2, objects: ["top.clk"], simpleKind: "object", check: "hold" },
    { value: 0.7, from: { kind: "clocks", values: ["sys"] }, to: { kind: "clocks", values: ["sys"] }, check: "setup" },
  ]);
  assert.deepEqual(simpleResult.clockUncertaintyResolution, [
    { object: "top.clk", rules: [2], appliedRule: 2, value: 0.2, priority: "port/pin", check: "hold" },
    { targetClock: "sys", from: "sys", to: "sys", rules: [3], appliedRule: 3, value: 0.7, priority: "interclock", check: "setup" },
  ]);
  const mixed = path.join(directory, "mixed.sdc");
  fs.writeFileSync(mixed, "set_clock_uncertainty 0.4 -from [get_clocks sys] -to [get_clocks sys] [get_ports pin]\n");
  const mixedResult = await readClockSdc(mixed, design, undefined, new AbortController().signal);
  assert.deepEqual(mixedResult.issues, [{ command: "set_clock_uncertainty", reason: "Simple uncertainty cannot be combined with -from or -to" }]);
});

test("clock SDC resolves a later I/O delay across reference clocks", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-multi-clock-delay-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "constraints.sdc");
  fs.writeFileSync(filename, [
    "create_clock -name sys_a -period 4 [get_ports clk_a]",
    "create_clock -name sys_b -period 6 [get_ports clk_b]",
    "set_input_delay 1.0 -clock [get_clocks sys_a] [get_ports data]",
    "set_input_delay 2.0 -clock [get_clocks sys_b] [get_ports data]",
  ].join("\n"));
  const design = {
    async children() { return [{ fullname: "top" }]; },
    async resolve(fullname) {
      if (["top.clk_a", "top.clk_b", "top.data"].includes(fullname)) return { fullname, kind: "npiPort" };
    },
  };
  const result = await readClockSdc(filename, design, undefined, new AbortController().signal);
  assert.deepEqual(result.ioDelayResolution, [{
    kind: "input", port: "top.data", clock: "sys_b", rules: [2], appliedRules: [2], selectedRule: 2, totalDelay: 2,
  }]);
});

test("clock SDC chooses PrimeTime max and min values for same-clock add delay", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-io-add-select-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "constraints.sdc");
  fs.writeFileSync(filename, [
    "create_clock -name sys -period 4 [get_ports clk]",
    "set_input_delay 1.0 -max -clock sys [get_ports data]",
    "set_input_delay 0.5 -max -add_delay -clock sys [get_ports data]",
    "set_input_delay 0.25 -max -add_delay -clock sys [get_ports data]",
    "set_input_delay 0.8 -min -clock sys [get_ports data]",
    "set_input_delay 1.1 -min -add_delay -clock sys [get_ports data]",
  ].join("\n"));
  const design = {
    async children() { return [{ fullname: "top" }]; },
    async resolve(fullname) {
      if (["top.clk", "top.data"].includes(fullname)) return { fullname, kind: "npiPort" };
    },
  };
  const result = await readClockSdc(filename, design, undefined, new AbortController().signal);
  assert.deepEqual(result.ioDelayResolution, [
    { kind: "input", port: "top.data", clock: "sys", rules: [1, 2, 3], appliedRules: [1, 2, 3], selectedRule: 1, totalDelay: 1 },
    { kind: "input", port: "top.data", clock: "sys", rules: [4, 5], appliedRules: [4, 5], selectedRule: 4, totalDelay: 0.8 },
  ]);
});

test("clock SDC enforces generated-clock add and rate option rules", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-generated-options-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const design = {
    async children() { return [{ fullname: "top" }]; },
    async resolve(fullname) {
      if (["top.clk", "top.generated"].includes(fullname)) return { fullname, kind: "npiPort" };
      if (["top.pll.I", "top.pll.O"].includes(fullname)) return { fullname, kind: "npiPin" };
    },
    kind: "verilator",
  };
  const valid = path.join(directory, "valid.sdc");
  fs.writeFileSync(valid, [
    "create_clock -name sys -period 4 [get_ports clk]",
    "create_generated_clock -name first -source [get_ports clk] -divide_by 2 [get_ports generated]",
    "create_generated_clock -name second -source [get_pins pll/I] -divide_by 2 -add -master_clock sys -pll_output [get_pins pll/O] -pll_feedback [get_pins pll/I] -sms_scenarios [get_sms_scenarios {slow fast}] -comment {PLL feedback clock} [get_ports generated]",
  ].join("\n"));
  const validResult = await readClockSdc(valid, design, undefined, new AbortController().signal);
  assert.deepEqual(validResult.issues, []);
  assert.deepEqual(validResult.clocks.map(({ name, targets }) => [name, targets]), [
    ["sys", ["top.clk"]], ["first", ["top.generated"]], ["second", ["top.generated"]],
  ]);
  assert.deepEqual(validResult.clocks[2].generated, {
    source: "top.pll.I", master: "sys", divideBy: 2, multiplyBy: 1, inverted: false,
    combinational: false, pllOutput: "top.pll.O", pllFeedback: "top.pll.I", smsScenarios: ["slow", "fast"],
    comment: "PLL feedback clock",
  });
  for (const [name, script, reason] of [
    ["missing-name", [
      "create_clock -name sys -period 4 [get_ports clk]",
      "create_generated_clock -source [get_ports clk] -divide_by 2 -add -master_clock sys [get_ports generated]",
    ], "The -add option requires -name for a generated clock"],
    ["missing-master", [
      "create_clock -name sys -period 4 [get_ports clk]",
      "create_generated_clock -name second -source [get_ports clk] -divide_by 2 -add [get_ports generated]",
    ], "The -add option requires -master_clock for a generated clock"],
    ["mixed-rate", [
      "create_clock -name sys -period 4 [get_ports clk]",
      "create_generated_clock -name second -source [get_ports clk] -divide_by 2 -multiply_by 3 [get_ports generated]",
    ], "Cannot specify -multiply_by with -edges or -divide_by"],
  ]) {
    const filename = path.join(directory, name + ".sdc");
    fs.writeFileSync(filename, script.join("\n"));
    const result = await readClockSdc(filename, design, undefined, new AbortController().signal);
    assert.ok(result.issues.some(({ command, reason: actual }) => command === "create_generated_clock" && actual === reason));
  }
});

test("clock SDC resolves load constraints per check and transition", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-load-resolution-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "constraints.sdc");
  fs.writeFileSync(filename, [
    "set_load 0.1 [get_ports q]",
    "set_load -max -rise -pin_load 0.2 [get_ports q]",
    "set_load -max -fall -wire_load 0.3 [get_ports q]",
    "set_load -min 0.4 -subtract_pin_load -allow_negative_cap [get_ports q]",
  ].join("\n"));
  const design = {
    async children() { return [{ fullname: "top" }]; },
    async resolve(fullname) {
      if (fullname === "top.q") return { fullname, kind: "npiPort" };
    },
    kind: "verilator",
  };
  const result = await readClockSdc(filename, design, undefined, new AbortController().signal);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.loadResolution, [
    { object: "top.q", check: "min", transition: "rising", rules: [1, 4], appliedRule: 4, value: 0.4, subtractPinLoad: true, allowNegativeCap: true },
    { object: "top.q", check: "min", transition: "falling", rules: [1, 4], appliedRule: 4, value: 0.4, subtractPinLoad: true, allowNegativeCap: true },
    { object: "top.q", check: "max", transition: "rising", rules: [1, 2], appliedRule: 2, value: 0.2, pinLoad: true },
    { object: "top.q", check: "max", transition: "falling", rules: [1, 3], appliedRule: 3, value: 0.3, wireLoad: true },
  ]);
  fs.writeFileSync(filename, "set_load -allow_negative_cap 0.1 [get_ports q]\n");
  const invalid = await readClockSdc(filename, design, undefined, new AbortController().signal);
  assert.deepEqual(invalid.issues, [{ command: "set_load", reason: "Load -allow_negative_cap requires -subtract_pin_load" }]);
});

test("clock SDC rejects non-PrimeTime driving-cell removal options", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-driving-options-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const design = {
    async children() { return [{ fullname: "top" }]; },
    async resolve(fullname) {
      if (fullname === "top.data") return { fullname, kind: "npiPort" };
    },
    kind: "verilator",
  };
  for (const option of ["-none", "-dont_scale", "-multiply_by 2"]) {
    const filename = path.join(directory, option.replace(/[^a-z]+/g, "_") + ".sdc");
    fs.writeFileSync(filename, "set_driving_cell -lib_cell AN2 " + option + " [get_ports data]\n");
    const result = await readClockSdc(filename, design, undefined, new AbortController().signal);
    assert.ok(result.issues.some(({ command, reason }) => command === "set_driving_cell" && /Unsupported option/.test(reason)));
  }
});

test("clock SDC resolves driving-cell overrides per check and transition", async (t) => {
  const { readClockSdc } = require("../dist/wave-clock-sdc");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clock-sdc-driving-resolution-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "constraints.sdc");
  fs.writeFileSync(filename, [
    "set_driving_cell -lib_cell BUF -pin Y [get_ports data]",
    "set_driving_cell -lib_cell NAND2 -pin A -max -rise [get_ports data]",
  ].join("\n"));
  const design = {
    async children() { return [{ fullname: "top" }]; },
    async resolve(fullname) {
      if (fullname === "top.data") return { fullname, kind: "npiPort" };
    },
    kind: "verilator",
  };
  const result = await readClockSdc(filename, design, undefined, new AbortController().signal);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.drivingCellResolution, [
    { object: "top.data", check: "min", transition: "rising", rules: [1], appliedRule: 1, libCell: "BUF", pin: "Y" },
    { object: "top.data", check: "min", transition: "falling", rules: [1], appliedRule: 1, libCell: "BUF", pin: "Y" },
    { object: "top.data", check: "max", transition: "rising", rules: [1, 2], appliedRule: 2, libCell: "NAND2", pin: "A" },
    { object: "top.data", check: "max", transition: "falling", rules: [1], appliedRule: 1, libCell: "BUF", pin: "Y" },
  ]);
});
