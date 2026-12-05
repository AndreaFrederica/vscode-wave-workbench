// SPDX-License-Identifier: MPL-2.0
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { parseVhdlTraceReport } = require("../dist/wave-vhdl-trace");

test("Verdi source trace preserves member path, scopes, and pass-through multiplicity", () => {
  const signal = "logic_tb.dut.MATRIX[0][-2].PAYLOAD[2:0]";
  const text = [
    signal,
    "         <L> logic.sv(4): vhdl_leaf dut(.mode(mode));",
    "     logic_tb : 1 load pass-through(s)",
    "        *<2L> src tree/leaf.vhd(16): report \"example(28): quoted text\";",
    "    *logic_tb.dut : 2 load(s)",
    "    *Total : 2 load(s), 1 load pass-through(s)",
  ].join("\n");
  const trace = parseVhdlTraceReport(text, signal, "loads");
  assert.deepEqual(trace.sites.map(site => [
    site.instance, site.reportedFile, site.line, site.count, site.passThrough,
  ]), [
    ["logic_tb", "logic.sv", 4, 1, true],
    ["logic_tb.dut", "src tree/leaf.vhd", 16, 2, false],
  ]);
  assert.match(trace.sites[1].statement, /example\(28\): quoted text/);
  assert.throws(() => parseVhdlTraceReport(text.replace("Total : 2", "Total : 1"), signal, "loads"), /site counts/);
  assert.throws(() => parseVhdlTraceReport(text, signal + ".FLAG", "loads"), /different signal/);
  assert.deepEqual(parseVhdlTraceReport(signal + "\n  Cannot find any driver results.\n", signal, "drivers").sites, []);
});

test("Verdi Behavior Trace markers bind to saved signal positions and retain file ticks", () => {
  const { parseBehaviorTrace } = require("../dist/wave-vhdl-trace");
  const hex = path => Buffer.from(path).toString("hex");
  const endpoint = "/top/dut/ALT";
  const report = ["10ps", "-1", "1 1", hex(endpoint), "0 1", hex(endpoint), "-1"].join("\n");
  const session = [
    "Magic 271485",
    "windowTimeUnit 1fs",
    "addGroup \"Earlier request\"",
    "addSignal -h 15 -tri 1 { 70 } /top/dut/ALT",
    "addGroup \"Current request\"",
    "addSignal -h 15 -tri 2 { 400 512 } -holdScope ALT",
  ].join("\n");
  const result = parseBehaviorTrace(report, session);
  assert.equal(result.markerScale, "10ps");
  assert.deepEqual(result.groups.control, [{ reportedPath: endpoint, markers: [{ tick: "400" }, { tick: "512" }] }]);
  assert.deepEqual(result.groups.data[0].markers, [{ tick: "70" }]);
  const mismatched = parseBehaviorTrace(report, session.replace("-holdScope ALT", "-holdScope SRC"));
  assert.match(mismatched.markerIssue, /differ from the displayed signal list/);
  assert.deepEqual(mismatched.groups.control, [{ reportedPath: endpoint }]);
});

test("VHDL active tracing selects the requested ordered same-tick value", () => {
  const { selectVhdlSameTickValue } = require("../dist/wave-vhdl-trace");
  assert.equal(selectVhdlSameTickValue(["0", "1", "1", "0"], 1), "0");
  assert.equal(selectVhdlSameTickValue(["0", "1", "1", "0"], 2), "1");
  assert.equal(selectVhdlSameTickValue(["0", "1", "1", "0"], 3), "0");
  assert.equal(selectVhdlSameTickValue(["0", "1"], 3), undefined);
});
