// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { assertionAttemptDetails, assertionSummaryTool, summarizeAssertionAttempts } = require("../dist/verification-assertion-summary");
const { readVerificationEvents } = require("../dist/verification-events");

test("assertion attempt summary groups paths and preserves result counts and records", () => {
  const summaries = summarizeAssertionAttempts([
    { kind: "assertion", path: "tb.a", result: "fail", nativeStatus: "failure", attempt: "1", tick: "3", endTick: "4", record: 4 },
    { kind: "assertion", path: "tb.a", result: "pass", nativeStatus: "match", attempt: "2", tick: "7", endTick: "8", record: 9 },
    { kind: "assertion", path: "tb.b", result: "vacuous", nativeStatus: "vacuous-success", attempt: "1", tick: "5", endTick: "5", record: 6 },
    { kind: "log", path: "tb.a", severity: "ERROR", record: 10 },
  ]);
  assert.deepEqual(summaries, [
    {
      path: "tb.a", attempts: 2, results: { fail: 1, pass: 1 },
      nativeStatuses: { failure: 1, match: 1 },
      firstTimeFs: "4", lastTimeFs: "8", records: [4, 9],
    },
    {
      path: "tb.b", attempts: 1, results: { vacuous: 1 },
      nativeStatuses: { "vacuous-success": 1 },
      firstTimeFs: "5", lastTimeFs: "5", records: [6],
    },
  ]);
});

test("assertion summaries retain non-pass Verdi statuses as independent results", () => {
  const summaries = summarizeAssertionAttempts([
    { kind: "assertion", path: "tb.accepted", result: "accepted", nativeStatus: "accepted", attempt: "1", tick: "1", endTick: "1", record: 1 },
    { kind: "assertion", path: "tb.accepted", result: "disabled", nativeStatus: "disabled", attempt: "2", tick: "2", endTick: "2", record: 2 },
    { kind: "assertion", path: "tb.accepted", result: "no-match", nativeStatus: "no-match", attempt: "3", tick: "3", endTick: "3", record: 3 },
    { kind: "assertion", path: "tb.accepted", result: "incomplete", nativeStatus: "incomplete", attempt: "4", tick: "4", endTick: "4", record: 4 },
  ]);
  assert.deepEqual(summaries[0].results, {
    accepted: 1,
    disabled: 1,
    "no-match": 1,
    incomplete: 1,
  });
  assert.deepEqual(summaries[0].nativeStatuses, {
    accepted: 1,
    disabled: 1,
    "no-match": 1,
    incomplete: 1,
  });
});

test("structured assertion input accepts incomplete, no-match and accepted results", async (t) => {
  const directory = await mkdtemp("wave-assertion-status-");
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "assertions.jsonl");
  await writeFile(file, [
    { kind: "assertion", path: "tb.check", result: "accepted", attempt: "1", tick: "1", endTick: "1" },
    { kind: "assertion", path: "tb.check", result: "disabled", attempt: "2", tick: "2", endTick: "2" },
    { kind: "assertion", path: "tb.check", result: "incomplete", attempt: "3", tick: "3", endTick: "3", subsequences: ["request", "response"], localVariables: { expected: "1", latency: 2, accepted: true, missing: null } },
    { kind: "assertion", path: "tb.check", result: "no-match", attempt: "4", tick: "4", endTick: "4" },
  ].map((event) => JSON.stringify(event)).join("\n"));
  const recording = await readVerificationEvents(file, {}, AbortSignal.timeout(1000));
  assert.deepEqual(recording.events.map(({ result }) => result), [
    "accepted", "disabled", "incomplete", "no-match",
  ]);
  assert.deepEqual(recording.events[2].subsequences, ["request", "response"]);
  assert.deepEqual(recording.events[2].localVariables, {
    expected: "1", latency: 2, accepted: true, missing: null,
  });
});

test("structured assertion metadata rejects oversized or non-scalar details", async (t) => {
  const directory = await mkdtemp("wave-assertion-metadata-");
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "invalid.jsonl");
  await writeFile(file, JSON.stringify({
    kind: "assertion", path: "tb.check", result: "fail", attempt: "1", tick: "1", endTick: "1",
    localVariables: { nested: { value: 1 } },
  }));
  const recording = await readVerificationEvents(file, {}, AbortSignal.timeout(1000));
  assert.equal(recording.events.length, 0);
  assert.equal(recording.invalid, 1);
});

test("assertion attempt details are available to background consumers", () => {
  const details = assertionAttemptDetails([
    {
      kind: "assertion", path: "tb.check", result: "fail", nativeStatus: "failure",
      attempt: "fsdb:4", tick: "10", endTick: "12", record: 4,
      subsequences: ["request"], localVariables: { expected: "1" },
      offendingExpressions: ["ready"],
    },
    { kind: "log", path: "tb.log", record: 5 },
  ]);
  assert.deepEqual(details, [{
    path: "tb.check", attempt: "fsdb:4", result: "fail", nativeStatus: "failure",
    tick: "10", endTick: "12", record: 4,
    subsequences: ["request"], localVariables: { expected: "1" },
    offendingExpressions: ["ready"],
  }]);
});

test("assertion summary tool returns aggregate and per-attempt details", async (t) => {
  const directory = await mkdtemp("wave-assertion-tool-");
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "assertions.jsonl");
  await writeFile(file, JSON.stringify({
    kind: "assertion", path: "tb.check", result: "accepted", nativeStatus: "accepted",
    attempt: "1", tick: "1", endTick: "2", record: 1,
    subsequences: ["request"], localVariables: { expected: "1" },
  }));
  const result = await assertionSummaryTool(directory, { path: "assertions.jsonl" }, AbortSignal.timeout(1000), () => {
    throw new Error("FSDB backend should not be used for JSONL input");
  });
  assert.equal(result.summaries[0].results.accepted, 1);
  assert.deepEqual(result.attempts[0].subsequences, ["request"]);
  assert.deepEqual(result.attempts[0].localVariables, { expected: "1" });
  const filtered = await assertionSummaryTool(directory, {
    path: "assertions.jsonl", property: "tb.check",
  }, AbortSignal.timeout(1000), () => {
    throw new Error("FSDB backend should not be used for JSONL input");
  });
  assert.equal(filtered.property, "tb.check");
  assert.equal(filtered.summaries.length, 1);
  const empty = await assertionSummaryTool(directory, {
    path: "assertions.jsonl", property: "tb.other",
  }, AbortSignal.timeout(1000), () => {
    throw new Error("FSDB backend should not be used for JSONL input");
  });
  assert.deepEqual(empty.summaries, []);
  const status = await assertionSummaryTool(directory, {
    path: "assertions.jsonl", result: "accepted", nativeStatus: "accepted",
  }, AbortSignal.timeout(1000), () => {
    throw new Error("FSDB backend should not be used for JSONL input");
  });
  assert.equal(status.result, "accepted");
  assert.equal(status.nativeStatus, "accepted");
  assert.equal(status.attempts.length, 1);
});
