// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  readVerdiTransactionSession, verdiTransactionTime, writeVerdiTransactionSession,
} = require("../dist/wave-verdi-transaction-session");

function session(unit, multiplier, start, end, cursor) {
  return new Map([
    ["timeScaleUnit", unit],
    ["timeMultiplier", multiplier],
    ["drawVisibleStartTime", start],
    ["drawVisibleEndTime", end],
    ["drawCursorTime", cursor],
  ]);
}

test("Verdi transaction export combines matching rules and rejects conflicting rules for the same row", () => {
  const track = ["native", "$trans_root.tb.layered", 0];
  const filter = 'Kind == "request"';
  const colors = [{ expression: 'Status == "pending"', color: "#FF0000" }];
  const write = conditions => writeVerdiTransactionSession(
    "waves.fsdb", [track], { start: "0", end: "10", cursor: "0" }, "1ns", {}, conditions,
  ).text;
  const text = write([{ track, filter }, { track, filter }, { track, colors }]);
  assert.equal((text.match(/^filterExpr_layered_0 = /gm) ?? []).length, 1);
  assert.equal((text.match(/^filterColorExpr_layered_0_0 = /gm) ?? []).length, 1);
  const [restored] = readVerdiTransactionSession(text).perTrack.conditions;
  assert.equal(restored.filter, filter);
  assert.equal(restored.colors[0].expression, colors[0].expression);
  assert.throws(() => write([{ track, filter }, { track, filter: 'Kind == "response"' }]),
    /Conflicting Verdi conditions for stream layered at row 1/);
  assert.throws(() => write([{ track, colors }, { track, colors: [{ ...colors[0], color: "#00FF00" }] }]),
    /Conflicting Verdi conditions for stream layered at row 1/);
});

test("Verdi transaction session time uses the multiplier for both window bounds and cursor", () => {
  const bounds = { start: "0", end: "8" };
  const samples = [
    session("n", "2.000000", "0.996943", "2.998001", "2"),
    session("n", "0.500000", "3.987772", "11.992005", "8"),
    session("p", "125.000000", "15.951088", "47.968019", "32"),
  ];
  for (const fields of samples)
    assert.deepEqual(verdiTransactionTime(fields, "1ns", bounds), {
      range: { start: "1", end: "6" },
      cursor: "4",
      rangeOutsideRecording: false,
    });
  assert.deepEqual(verdiTransactionTime(
    session("f", "2.5e-1", "36028797018963972", "36028797018963980", "36028797018963976"),
    "1fs", { start: "0", end: "18446744073709551615" },
  ).range, { start: "9007199254740993", end: "9007199254740995" });
});

test("Verdi transaction session retains an in-range cursor when the saved window is outside the recording", () => {
  const bounds = { start: "0", end: "8" };
  const fields = session("u", "125.000000", "0.249236", "0.749500", "0.000032");
  assert.deepEqual(verdiTransactionTime(fields, "1ns", bounds), {
    range: undefined,
    cursor: "4",
    rangeOutsideRecording: true,
  });
  fields.set("timeMultiplier", "0");
  assert.throws(() => verdiTransactionTime(fields, "1ns", bounds), /unit or multiplier/);
});

test("Verdi stream-name display keeps per-column conditions attached to the right stream", () => {
  const left = ["native", "$trans_root.tb.left.requests"];
  const right = ["native", "$trans_root.tb.right.requests"];
  const response = ["native", "$trans_root.tb.right.responses"];
  const time = { start: "0", end: "22", cursor: "8" };
  const withFilter = track => ({ track, filter: '$label == "Right request"' });
  for (const [track, preferFullNames, expectedFullNames, column] of [
    [response, false, false, "responses"],
    [response, true, true, "$trans_root/tb/right/responses"],
    [right, false, true, "$trans_root/tb/right/requests"],
  ]) {
    const file = writeVerdiTransactionSession("sample.fsdb", [left, track], time, "1ns", {},
      [withFilter(track)], preferFullNames);
    const parsed = readVerdiTransactionSession(file.text);
    assert.equal(file.expandedStreamNames, expectedFullNames && !preferFullNames);
    assert.equal(parsed.fullStreamNames, expectedFullNames);
    assert.deepEqual(parsed.tracks, [left, track]);
    assert.equal(parsed.fields.get("filterAppliedColumnNames"), column);
    assert.equal(parsed.perTrack.skipped.length, 0);
    assert.deepEqual(parsed.perTrack.conditions.map(({ track, filter }) => ({ track: track.slice(0, 2), filter })),
      [withFilter(track)]);
  }
  const short = writeVerdiTransactionSession("sample.fsdb", [left, right], time, "1ns");
  assert.equal(readVerdiTransactionSession(short.text).fullStreamNames, false);
});

test("Verdi session whitespace escapes preserve quoted literals in filters and colors", () => {
  const track = ["native", "$trans_root.tb.requests"];
  const time = { start: "0", end: "22", cursor: "8" };
  const filter = '$label == "Right ace 7"';
  const colorExpression = '$label == "literal\\\\040 slash and \\"quote\\""';
  const colors = [{ expression: colorExpression, color: "#00FF00" }];
  for (const perTrack of [undefined, [{ track, filter, colors }]]) {
    const file = writeVerdiTransactionSession("sample.fsdb", [track], time, "1ns", { filter, colors }, perTrack);
    assert(file.text.includes("Right\\040ace\\0407"));
    const parsed = readVerdiTransactionSession(file.text);
    const conditions = perTrack ? parsed.perTrack.conditions[0] : parsed.conditions;
    assert.equal(conditions.filter, filter);
    assert.equal(conditions.colors[0].expression, colorExpression);
  }
});

test("Verdi transaction text fields belong to the full stream path", () => {
  const traffic = ["native", "$trans_root.tb.traffic"];
  const other = ["native", "$trans_root.other.traffic"];
  const time = { start: "0", end: "25", cursor: "4" };
  const options = { names: true, detail: true, streams: [{ stream: traffic, fields: ["$label", "amount"] }] };
  const file = writeVerdiTransactionSession("sample.fsdb", [traffic, other], time, "1ns", {}, undefined,
    false, options);
  assert.equal(file.skippedText, false);
  assert.deepEqual(readVerdiTransactionSession(file.text).text, options);
  const invalid = writeVerdiTransactionSession("sample.fsdb", [traffic, other], time, "1ns", {}, undefined,
    false, { ...options, streams: [{ stream: traffic, fields: ["unrepresentable:field"] }] });
  assert.equal(invalid.skippedText, true);
  assert.deepEqual(readVerdiTransactionSession(invalid.text).text.streams, []);
});

test("Workbench overview semantics survive Verdi session round trips", () => {
  const track = ["native", "$trans_root.tb.traffic"];
  const time = { start: "0", end: "25", cursor: "4" };
  const file = writeVerdiTransactionSession("sample.fsdb", [track], time, "1ns", {}, undefined,
    false, undefined, "interval-occupancy");
  assert.match(file.text, /waveWorkbenchOverviewMode = interval-occupancy/);
  assert.equal(readVerdiTransactionSession(file.text).overviewMode, "interval-occupancy");
});
