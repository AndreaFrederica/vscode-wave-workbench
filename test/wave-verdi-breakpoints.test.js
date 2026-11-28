// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readVerdiBreakpoints, writeVerdiBreakpoints } = require("../dist/wave-verdi-breakpoints");

test("Verdi breakpoint exchange preserves HDL indices, disabled entries and exact times", async () => {
  const signals = new Map([
    ["tb.dut[0].up", { supported: true, width: 4, name: "up", packedRange: [-2, 1] }],
    ["tb.dut[0].down", { supported: true, width: 4, name: "down [5:2]" }],
    ["tb.clk", { supported: true, width: 1, name: "clk" }],
    ["tb.array[2]", { supported: true, width: 4, name: "array[2]" }],
  ]);
  const lookup = async name => signals.get(name);
  const native = [
    "stop -absolute 5125ps -disable -condition {tb.clk == 1'b1}",
    "stop -relative 7ns -once",
    "stop -relative 7ns -disable -repeat -skip 2 -condition {tb.clk == 1'b0}",
    "stop -posedge {tb.dut[0].up[-1]}",
    "stop -negedge {tb.dut[0].down[5]} -disable",
    "stop -change {tb.array[2]}",
    "stop -negedge tb.clk -once -skip 2 -condition {tb.dut[0].down == 4'b0010}",
    "stop -line 8 -file tb.sv",
    "stop -line 8 -file tb.sv -instance tb.dut -start_col 0 -end_col 0",
    "stop -line 9 -file tb.sv -instance tb.dut -mindex 0 -moffset 1",
    "stop -line 9 -file tb.sv -object tb.right -object_id {\\tb::worker @2}",
    "stop -line 9 -file {src with spaces/tb.sv} -instance tb.dut -disable -condition {{tb.q, tb.r} == 2'b01} -once -skip 2",
  ];
  const source = [
    "\uFEFF# Saved breakpoints",
    ...native,
    "stop -relative 0ns -repeat",
    "stop -line 8 -file tb.sv -start_col 0",
    "stop -absolute 0.1fs",
    "stop -posedge {tb.dut[0].up[2]}",
    "stop -posedge {tb.array[2]} -repeat",
    "stop -change tb.clk -command {puts hi}",
    "",
  ].join("\r\n");
  const { items, skipped } = await readVerdiBreakpoints(source, lookup);
  assert.deepEqual(items, [
    { enabled: false, kind: "absolute", timeFs: "5125000", condition: "tb.clk == 1'b1" },
    { enabled: true, kind: "relative", timeFs: "7000000", once: true },
    { enabled: false, kind: "relative", timeFs: "7000000", repeat: true, skip: 2, condition: "tb.clk == 1'b0" },
    { enabled: true, kind: "signal", signal: "tb.dut[0].up", edge: "rising", bitOffset: 2 },
    { enabled: false, kind: "signal", signal: "tb.dut[0].down", edge: "falling", bitOffset: 3 },
    { enabled: true, kind: "signal", signal: "tb.array[2]", edge: "change" },
    { enabled: true, kind: "signal", signal: "tb.clk", edge: "falling", once: true, skip: 2,
      condition: "tb.dut[0].down == 4'b0010" },
    { enabled: true, kind: "source", file: "tb.sv", line: 8 },
    { enabled: true, kind: "source", file: "tb.sv", line: 8, instance: "tb.dut", columns: [0, 0] },
    { enabled: true, kind: "source", file: "tb.sv", line: 9, instance: "tb.dut", macro: { index: 0, offset: 1 } },
    { enabled: true, kind: "source", file: "tb.sv", line: 9, objectPath: "tb.right", objectId: "\\tb::worker @2" },
    { enabled: false, kind: "source", file: "src with spaces/tb.sv", line: 9,
      instance: "tb.dut", condition: "{tb.q, tb.r} == 2'b01", once: true, skip: 2 },
  ]);
  assert.deepEqual(skipped.map(({ line }) => line), [14, 15, 16, 17, 18, 19]);
  assert.equal(await writeVerdiBreakpoints(items, lookup), native.join("\n") + "\n");
  await assert.rejects(writeVerdiBreakpoints(items, async () => undefined), /needs the waveform declaration/);
  await assert.rejects(readVerdiBreakpoints("if {0} {\n stop -absolute 1ns\n}\n", lookup), /line 1/);
  const conflicting = await readVerdiBreakpoints("stop -relative 2ns -repeat -once", lookup);
  assert.deepEqual(conflicting, {
    items: [],
    skipped: [{ line: 1, reason: "Verdi rejects -repeat together with -once" }],
  });
});

test("Verdi breakpoint exchange accepts absolute zero and rejects relative zero", async () => {
  const lookup = async () => undefined;
  const { items, skipped } = await readVerdiBreakpoints(
    "stop -absolute 0ns\nstop -relative 0ns\nstop -relative 0ns -repeat\n", lookup,
  );
  assert.deepEqual(items, [{ kind: "absolute", enabled: true, timeFs: "0" }]);
  assert.deepEqual(skipped.map(({ line, reason }) => [line, reason]), [
    [2, "Verdi requires a positive relative breakpoint delay"],
    [3, "Verdi requires a positive relative breakpoint delay"],
  ]);
  assert.equal(await writeVerdiBreakpoints(items, lookup), "stop -absolute 0fs\n");
  await assert.rejects(writeVerdiBreakpoints([{ ...items[0], kind: "relative" }], lookup),
    /requires a positive relative breakpoint delay/);
});

test("Verdi packed coordinates use the same logical bit in flat and split recordings", async () => {
  const name = "tb.multi";
  const source = "stop -posedge {tb.multi[1][2]}\n";
  const dimensions = async signal => signal === name ? [[1, 0], [3, 2]] : undefined;
  const flat = async signal => signal === name
    ? { name: "multi[3:0]", width: 4, supported: true } : undefined;
  const split = async signal => signal === name + "[1]"
    ? { name: "multi[1][3:2]", width: 2, supported: true } : undefined;
  const offset = { enabled: true, kind: "signal", signal: name, edge: "rising", bitOffset: 2 };
  for (const reader of [flat, split]) {
    const result = await readVerdiBreakpoints(source, reader, dimensions);
    assert.deepEqual(result, { items: [offset], skipped: [] });
    assert.equal(await writeVerdiBreakpoints(result.items, reader, dimensions), source);
    const invalid = await readVerdiBreakpoints(source.replace("[2]", "[0]"), reader, dimensions);
    assert.deepEqual(invalid.items, []);
    assert.equal(invalid.skipped.length, 1);
  }
  const withoutDesign = await readVerdiBreakpoints(source, split);
  assert.deepEqual(withoutDesign.items, [{ ...offset, signal: name + "[1]", bitOffset: 0 }]);
  assert.equal(await writeVerdiBreakpoints(withoutDesign.items, split), source);
  assert.equal((await readVerdiBreakpoints(source, flat)).skipped.length, 1);
  await assert.rejects(writeVerdiBreakpoints([{ ...offset, bitOffset: 4 }], flat, dimensions), /waveform declaration/);
  const subvector = "stop -change {tb.multi[1]}\n";
  const vectorEntry = { ...offset, edge: "change", bitWidth: 2 };
  assert.deepEqual(await readVerdiBreakpoints(subvector, flat, dimensions), {
    items: [vectorEntry], skipped: [],
  });
  assert.equal(await writeVerdiBreakpoints([vectorEntry], flat, dimensions), subvector);
  assert.equal(await writeVerdiBreakpoints([vectorEntry], split, dimensions), subvector);
  const edge = subvector.replace("-change", "-posedge");
  assert.deepEqual(await readVerdiBreakpoints(edge, flat, dimensions), {
    items: [{ ...vectorEntry, edge: "rising" }], skipped: [],
  });
  assert.equal(await writeVerdiBreakpoints([{ ...vectorEntry, edge: "rising" }], flat, dimensions), edge);
  const partSelect = "stop -change {tb.multi[1][3:2]}\n";
  for (const [reader, design, expected] of [
    [flat, dimensions, { ...vectorEntry, partSelect: true }],
    [split, undefined, { ...vectorEntry, signal: name + "[1]", bitOffset: 0, partSelect: true }],
  ]) {
    assert.deepEqual(await readVerdiBreakpoints(partSelect, reader, design), { items: [expected], skipped: [] });
    assert.equal(await writeVerdiBreakpoints([expected], reader, design), partSelect);
    assert.equal((await readVerdiBreakpoints(partSelect.replace("3:2", "2:3"), reader, design)).skipped.length, 1);
  }
  await assert.rejects(writeVerdiBreakpoints([{ ...vectorEntry, bitOffset: 1 }], flat, dimensions), /waveform declaration/);
});
