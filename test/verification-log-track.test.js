// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const {
  verificationLogTrackTool,
  trackRelatedVerificationLog,
} = require("../dist/verification-log-track");

test("upward log search keeps physical lines across filters and pages", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-log-track-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(directory, "sim.log"),
    [
      "request ID=7",
      "response ID=9",
      "",
      "response ID=7 repeat",
      "response ID=7",
      "response ID=7 after failure",
    ].join("\r\n"),
  );
  const run = (args) =>
    verificationLogTrackTool(
      directory,
      { path: "sim.log", ...args },
      AbortSignal.timeout(5000),
    );
  const query = {
    include: ["ID=7", "response"],
    exclude: ["repeat"],
    includeMode: "all",
  };
  const first = await run({ ...query, startLine: 5 });
  assert.deepEqual(first.matches, [{ line: 5, text: "response ID=7" }]);
  const page = await run({
    include: ["ID=7", "response"],
    exclude: ["repeat"],
    startLine: 5,
    limit: 2,
  });
  assert.deepEqual(
    page.matches.map((match) => match.line),
    [5, 2],
  );
  assert.equal(page.nextStartLine, 1);
  assert.deepEqual(
    (await run({ include: ["ID=7"], startLine: page.nextStartLine })).matches,
    [{ line: 1, text: "request ID=7" }],
  );
  assert.equal((await run({ ...query })).startLine, 6);
  await assert.rejects(run({ ...query, startLine: 7 }), /past the end/);
  await assert.rejects(
    verificationLogTrackTool(
      directory,
      { path: "sim.log", ...query },
      AbortSignal.abort(),
    ),
    { name: "AbortError" },
  );
});

test("related log search collects shared transaction attributes upward", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "wave-log-related-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "sim.log");
  await fs.writeFile(
    filename,
    [
      "accept SRC(RN_F, IDX(1), ID(44)) ADDR(388a40a8)",
      "accept SRC(RN_F, IDX(2), ID(12)) ADDR(1000)",
      "error SRC(RN_F, IDX(1), ID(44)) ADDR(388a40a8)",
      "tail unrelated",
    ].join("\n"),
  );
  const result = await trackRelatedVerificationLog(
    filename,
    {
      anchorLine: 3,
      lookback: 3,
      attributeKeys: ["SRC", "ADDR"],
    },
    AbortSignal.timeout(5000),
  );
  assert.deepEqual(result.attributes, {
    SRC: "RN_F, IDX(1), ID(44)",
    ADDR: "388a40a8",
  });
  assert.deepEqual(
    result.matches.map((match) => match.line),
    [3, 1],
  );
  assert.equal(result.attributeMode, "any");
  assert.equal(result.truncated, false);

  const strict = await trackRelatedVerificationLog(
    filename,
    {
      anchorLine: 3,
      lookback: 3,
      attributeKeys: ["SRC", "ADDR"],
      attributeMode: "all",
    },
    AbortSignal.timeout(5000),
  );
  assert.deepEqual(strict.matches.map((match) => match.line), [3, 1]);
  assert.equal(strict.attributeMode, "all");
});

test("related log search can require every selected attribute", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wave-log-related-all-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "sim.log");
  await fs.writeFile(filename, [
    "accept SRC(RN_F) ID(44) ADDR(388a40a8)",
    "same-src SRC(RN_F) ID(99) ADDR(1000)",
    "error SRC(RN_F) ID(44) ADDR(388a40a8)",
  ].join("\n"));
  const result = await trackRelatedVerificationLog(filename, {
    anchorLine: 3, lookback: 3, attributeKeys: ["SRC", "ID"], attributeMode: "all",
  }, AbortSignal.timeout(5000));
  assert.deepEqual(result.matches.map((match) => match.line), [3, 1]);
});
