// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const {
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { convertMcpFst } = require("../dist/wave-convert-fst");

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "wave-convert-fst-test-"));
  const old = {
    FSDB2FST_BIN: process.env.FSDB2FST_BIN,
    VCD2FST_BIN: process.env.VCD2FST_BIN,
    WAVE_MCP_CACHE_ROOT: process.env.WAVE_MCP_CACHE_ROOT,
  };
  t.after(async () => {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  const binary = join(root, "fsdb2fst");
  process.env.FSDB2FST_BIN = binary;
  process.env.WAVE_MCP_CACHE_ROOT = join(root, "cache");
  await writeFile(
    binary,
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const source = args[0] === '--info' ? args[1] : args.at(-2);
const data = fs.readFileSync(source, 'utf8');
function finish() {
  console.error('[fsdb2fst] scale: 1ps (1000 fs per tick)');
  console.error('[fsdb2fst] signals: 2 (1 real, 0 strength-skipped, 0 unsupported-type)');
  console.error('[fsdb2fst] census: 3 total-vars, 2 unique-paths, 2 convertible');
  if (args[0] === '--info') return;
  const output = args.at(-1);
  fs.writeFileSync(output, 'mock FST');
  if (data !== 'broken') fs.writeFileSync(output + '.hier', 'mock hierarchy');
  const list = args[args.indexOf('-L') + 1];
  if (args.includes('-L')) fs.readFileSync(list, 'utf8');
  console.error('[fsdb2fst] selected: ' + (args.includes('-L') || args.includes('-l') ? 1 : 2) + ' signals');
}
if (data === 'slow') setTimeout(finish, 5000);
else finish();
`,
    { mode: 0o755 },
  );
  const factory = () => ({
    async request(method, { path }) {
      assert.equal(method, "open");
      assert.equal(await readFile(path, "utf8"), "mock FST");
      assert.equal(await readFile(path + ".hier", "utf8"), "mock hierarchy");
      return { total: 2, scale: "1ps" };
    },
    dispose() {},
  });
  const call = (args, signal = new AbortController().signal) =>
    convertMcpFst(
      root,
      "convert_fsdb_to_fst",
      { fsdb_path: "source.fsdb", ...args },
      signal,
      factory,
    );
  return { root, call };
}

const skip = process.platform === "win32";

test(
  "MCP VCD conversion retries unsupported parallel writers and preserves the actual mode on cache hits",
  { skip },
  async (t) => {
    const { root } = await setup(t);
    const binary = join(root, "vcd2fst");
    process.env.VCD2FST_BIN = binary;
    await writeFile(
      binary,
      `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const input = fs.readFileSync(args[args.indexOf("-v") + 1], "utf8");
const out = args[args.indexOf("-f") + 1];
const parallel = args.includes("-p");
fs.appendFileSync(${JSON.stringify(join(root, "calls"))}, input + ":" + parallel + "\\n");
if (parallel && input !== "supported") {
  fs.writeFileSync(out, "partial");
  console.error(input === "unsupported" ? "FST_WRITER_PARALLEL not enabled during compile" : "invalid data");
  process.exit(255);
}
fs.writeFileSync(out, "converted", {flag: "wx"});
`,
      { mode: 0o755 },
    );
    const convert = (input) =>
      convertMcpFst(
        root,
        "convert_vcd_to_fst",
        { vcd_path: input + ".vcd" },
        new AbortController().signal,
        () => ({
          async request(method, { path }) {
            assert.equal(method, "open");
            assert.equal(await readFile(path, "utf8"), "converted");
            return { total: 1, scale: "1ns" };
          },
          dispose() {},
        }),
      );
    for (const input of ["supported", "unsupported", "corrupt"]) {
      await writeFile(join(root, input + ".vcd"), input);
    }
    for (const input of ["supported", "unsupported"]) {
      for (const cached of [false, true]) {
        const result = await convert(input);
        assert.equal(result.status, "ok");
        assert.equal(result.cached, cached);
        assert.equal(result.parallel, input === "supported");
        assert.equal(result.command.includes(" -p "), result.parallel);
      }
    }
    assert.match((await convert("corrupt")).error, /invalid data/);
    assert.equal(
      await readFile(join(root, "calls"), "utf8"),
      "supported:true\nunsupported:true\nunsupported:false\ncorrupt:true\n",
    );
  },
);

test(
  "MCP FSDB conversion reports a census and reuses an adjacent complete pair",
  { skip },
  async (t) => {
    const { root, call } = await setup(t);
    await writeFile(join(root, "source.fsdb"), "source");
    const info = await call({ info_only: true });
    assert.equal(info.status, "ok");
    assert.equal(info.info_only, true);
    assert.equal(info.stats.real, 1);
    assert.equal(info.stats.total_vars, 3);
    assert.equal((await readdir(root)).includes("source.fst"), false);
    const full = await call({ pack: "zlib" });
    assert.equal(full.status, "ok");
    assert.equal(full.fst_path, join(root, "source.fst"));
    assert.equal(full.hier_path, full.fst_path + ".hier");
    const repeated = await call({ pack: "zlib" });
    assert.equal(repeated.cached, true);
    assert.deepEqual(repeated.stats, full.stats);
    const anotherPack = await call({ pack: "fastlz" });
    assert.equal(anotherPack.placement, "cache");
    assert.notEqual(anotherPack.fst_path, full.fst_path);
    await writeFile(join(root, "source.fsdb"), "source changed");
    const updated = await call({ pack: "zlib" });
    assert.equal(updated.placement, "cache");
    assert.equal(updated.cached, false);
  },
);

test(
  "MCP FSDB conversion isolates filtered caches and preserves conflicting user files",
  { skip },
  async (t) => {
    const { root, call } = await setup(t);
    await writeFile(join(root, "source.fsdb"), "source");
    await writeFile(join(root, "signals.txt"), "top.adc\n");
    const result = await call({ scopes: ["top"], signals_file: "signals.txt" });
    assert.equal(result.status, "ok");
    assert.equal(result.placement, "cache");
    assert.equal(result.stats.selected, 1);
    assert.deepEqual((await readdir(result.cache_dir)).sort(), [
      "result.json",
      "source.fst",
      "source.fst.hier",
    ]);
    assert.equal(
      (await call({ scopes: ["top"], signals_file: "signals.txt" })).cached,
      true,
    );
    await writeFile(join(root, "signals.txt"), "top.digital\n");
    assert.notEqual(
      (await call({ scopes: ["top"], signals_file: "signals.txt" })).fst_path,
      result.fst_path,
    );
    await writeFile(join(root, "out.fst.hier"), "existing user file");
    const collision = await call({ out_path: "out.fst" });
    assert.equal(collision.status, "error");
    assert.match(collision.error, /destination already exists/);
    assert.equal(
      await readFile(join(root, "out.fst.hier"), "utf8"),
      "existing user file",
    );
    assert.equal((await readdir(root)).includes("out.fst"), false);
  },
);

test(
  "MCP FSDB conversion removes incomplete, cancelled and timed-out stages",
  { skip },
  async (t) => {
    const { root, call } = await setup(t);
    await writeFile(join(root, "source.fsdb"), "broken");
    const missing = await call({ out_path: "broken.fst" });
    assert.equal(missing.status, "error");
    assert.match(missing.error, /hierarchy sidecar/);
    await writeFile(join(root, "source.fsdb"), "slow");
    const timeout = await call({ out_path: "timeout.fst", timeout: 0.1 });
    assert.equal(timeout.status, "error");
    assert.match(timeout.error, /0\.1-second time budget/);
    const controller = new AbortController();
    const cancel = setTimeout(() => controller.abort(), 100);
    try {
      await assert.rejects(call({ out_path: "abort.fst" }, controller.signal), {
        name: "AbortError",
      });
    } finally {
      clearTimeout(cancel);
    }
    assert.deepEqual((await readdir(root)).sort(), ["fsdb2fst", "source.fsdb"]);
  },
);
