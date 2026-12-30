// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { existsSync } = require("node:fs");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { test } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");

const root = join(__dirname, "..");
const skip =
  process.platform === "win32" ||
  !existsSync(join(root, "bin/wave-backend-independent")) ||
  !!spawnSync("vcd2fst", ["--help"]).error;

test(
  "HTTP clients can cancel identical request ids independently and reuse a preloaded session",
  {
    skip,
    timeout: 20000,
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "wave-http-"));
    const binary = join(dir, "vcd2fst");
    const token = randomUUID();
    const log = join(dir, "audit.log");
    t.after(() => rm(dir, { recursive: true, force: true }));
    execFileSync("vcd2fst", [
      join(root, "examples/demo.vcd"),
      join(dir, "demo.fst"),
    ]);
    await writeFile(
      join(dir, "session.json"),
      JSON.stringify({ fst_path: "demo.fst", top: "tb" }),
    );
    // Hold two real conversion calls in flight until the owning client cancels.
    await writeFile(
      binary,
      `#!/usr/bin/env node
const fs = require("node:fs");
const input = process.argv[process.argv.indexOf("-v") + 1];
fs.writeFileSync(input + ".ready", String("WAVE_MCP_TOKEN" in process.env));
setTimeout(() => process.exit(1), 15000);
`,
      { mode: 0o755 },
    );
    const server = spawn(
      process.execPath,
      [
        join(root, "dist/mcp-headless.js"),
        dir,
        "--transport",
        "http",
        "--port",
        "0",
        "--session",
        "session.json",
      ],
      {
        stdio: ["ignore", "ignore", "pipe"],
        env: {
          ...process.env,
          WAVE_MCP_TOKEN: token,
          WAVE_MCP_AUDIT_LOG: log,
          VCD2FST_BIN: binary,
          WAVE_MCP_WORKERS: "2",
          WAVE_MCP_PER_OWNER_RUNNING: "2",
        },
      },
    );
    const exit = once(server, "exit");
    t.after(async () => {
      if (server.exitCode === null) server.kill();
      await exit;
    });
    let url;
    for await (const line of createInterface({ input: server.stderr })) {
      url = /listening on (http:\/\/127\.0\.0\.1:\d+\/mcp)/.exec(line)?.[1];
      if (url) break;
    }
    assert.ok(url);
    function send(session, method, id, params, extra = {}) {
      return fetch(url, {
        method: method === "DELETE" ? "DELETE" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...(session && { "Mcp-Session-Id": session }),
          ...extra,
        },
        body:
          method === "DELETE"
            ? undefined
            : JSON.stringify({ jsonrpc: "2.0", method, id, params }),
        signal: AbortSignal.timeout(10000),
      });
    }
    assert.equal(
      (await send(null, "initialize", 0, {}, { Authorization: "" })).status,
      401,
    );
    assert.equal(
      (await send(null, "initialize", 0, {}, { Origin: "null" })).status,
      403,
    );
    const sessions = [];
    const pending = [];
    for (const file of ["left.vcd", "right.vcd"]) {
      const initialized = await send(null, "initialize", 1, {
        protocolVersion: "2025-06-18",
      });
      const id = initialized.headers.get("Mcp-Session-Id");
      assert.ok(id);
      sessions.push(id);
      await writeFile(join(dir, file), "slow");
      const task = {
        name: "convert_vcd_to_fst",
        arguments: { vcd_path: file },
      };
      pending.push(send(id, "tools/call", 2, task));
      const ready = join(dir, file + ".ready");
      for (let i = 0; i < 200 && !existsSync(ready); i++) await delay(20);
      assert.equal(await readFile(ready, "utf8"), "false");
    }
    const [a, b] = sessions;
    assert.notEqual(a, b);
    assert.equal((await send(a, "ping", 2)).status, 400);
    assert.equal(
      (await send(a, "notifications/cancelled", undefined, { requestId: 2 }))
        .status,
      202,
    );
    assert.equal((await (await pending[0]).json()).result.isError, true);
    assert.equal((await send(a, "ping", 2)).status, 200);
    assert.equal((await send(b, "ping", 2)).status, 400);
    assert.equal((await send(b, "DELETE")).status, 204);
    assert.equal((await (await pending[1]).json()).result.isError, true);
    assert.equal((await send(b, "ping", 3)).status, 404);
    const response = await send(a, "tools/call", 3, {
      name: "signal_values",
      arguments: { paths: "tb.dut.data", time: "20ns" },
    });
    const body = await response.json();
    assert.equal(body.result.structuredContent.signals[0].value, "00101010");
    const events = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map(JSON.parse);
    assert.deepEqual(
      events.map((event) => event.status),
      ["ok", "error", "error", "ok"],
    );
    assert.ok(events.at(-1).dataset.identity);
    assert.equal(JSON.stringify(events).includes(token), false);
    assert.equal(JSON.stringify(events).includes("tb.dut.data"), false);
  },
);
