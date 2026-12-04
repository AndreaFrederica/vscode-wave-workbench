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
