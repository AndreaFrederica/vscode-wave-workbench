// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const {
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { Backend } = require("../dist/backend");
const { createWaveMcp } = require("../dist/wave-mcp");
const { McpExecution } = require("../dist/wave-mcp-execution");
const { formatTime, mcpTick, wireTick } = require("../dist/wave-mcp-time");
const { prefetchEventPage } = require("../dist/wave-query-batch");
const { readSignalEvents } = require("../dist/wave-compare");

const root = path.resolve(__dirname, "..");
const binary = path.join(root, "bin/wave-backend-independent");
const haveReader =
  existsSync(binary) && !spawnSync("vcd2fst", ["--help"]).error;
const signal = new AbortController().signal;

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function configure(t, options) {
  for (const [key, value] of Object.entries(options)) {
    const name = "WAVE_MCP_" + key;
    const previous = process.env[name];
    process.env[name] = String(value);
    t.after(() => {
      if (previous == null) delete process.env[name];
      else process.env[name] = previous;
    });
  }
}

test("wave-mcp time parsing rounds exactly at a half tick and keeps uint64 bounds", () => {
  assert.equal(mcpTick("15.5ns", "1ns"), 16n);
  assert.equal(mcpTick("62.5ns", "1ns"), 62n);
  assert.equal(mcpTick("62.5000000000000000000001ns", "1ns"), 63n);
  assert.equal(mcpTick(".5", "1ms"), 500n);
  assert.equal(
    wireTick(mcpTick("9.007199254740993s", "1fs")),
    "9007199254740993",
  );
  assert.equal(
    wireTick(mcpTick("18446744073709551615.4fs", "1fs")),
    "18446744073709551615",
  );
  assert.throws(() => mcpTick("18446744073709551615.5fs", "1fs"), /range/);
  assert.throws(() => mcpTick("1e5ns", "1ns"), /Invalid/);
  assert.equal(formatTime(0n, "100ps"), "0ps");
  assert.equal(formatTime(10005n, "1ps"), "10ns");
  assert.equal(formatTime(10125n, "1ps"), "10.12ns");
  assert.equal(formatTime(10045n, "1ns"), "10.05us");
  assert.equal(formatTime(10000500n, "1ms"), "1e+04s");
});

test("stdio allows overlapping queries between session mutations and drains reads at EOF", () => {
  const program = `
    const { serveMcpStdio } = require("./dist/mcp-stdio");
    const { waveMcpTools } = require("./dist/wave-mcp-schema");
    let revision = 0, readers = 0, together;
    const gate = new Promise(resolve => { together = resolve; });
    serveMcpStdio("test", waveMcpTools, async name => {
      if (name === "query_defaults_clear") return { revision: ++revision, readers };
      if (++readers === 2) together();
      await gate;
      readers--;
      return { revision };
    });
  `;
  const input =
    [
      "query_defaults_clear",
      "signal_info",
      "signal_values",
      "query_defaults_clear",
      "signal_info",
    ]
      .map((name, id) =>
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name },
        }),
      )
      .join("\n") + "\n";
  const rows = execFileSync(process.execPath, ["-e", program], {
    cwd: root,
    input,
    encoding: "utf8",
    timeout: 10000,
  })
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .sort((a, b) => a.id - b.id);
  assert.deepEqual(
    rows.map((row) => row.result.structuredContent),
    [
      { revision: 1, readers: 0 },
      { revision: 1 },
      { revision: 1 },
      { revision: 2, readers: 0 },
      { revision: 2 },
    ],
  );
});

test("wave-mcp admission is FIFO and accounts for saturation, timeout, cancellation and shutdown", async (t) => {
  configure(t, {
    WORKERS: 1,
    QUEUE_CAPACITY: 2,
    QUEUE_TIMEOUT: 0.05,
    SHUTDOWN_GRACE: 0.05,
  });
  const execution = new McpExecution();
  const gate = deferred();
  const order = [];
  const enqueue = (id, operation = signal) =>
    execution.run(operation, async () => order.push(id));
  const first = execution.run(signal, () => gate.promise);
  const abort = new AbortController();
  const cancelled = enqueue(1, abort.signal);
  const timed = enqueue(2);
  await assert.rejects(enqueue(3), { type: "server_busy" });
  abort.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  await assert.rejects(timed, { type: "queue_timeout" });
  const second = enqueue(4);
  const third = enqueue(5);
  gate.resolve();
  await Promise.all([first, second, third]);
  assert.deepEqual(order, [4, 5]);
  const stats = execution.stats();
  assert.equal(stats.busy_refusals, 1);
  assert.equal(stats.queue_timeouts, 1);
  assert.equal(stats.admitted, 3);
  assert.equal(stats.running + stats.waiting, 0);
  const active = execution.run(
    signal,
    (operation) =>
      new Promise((resolve) =>
        operation.addEventListener("abort", () => resolve("cancelled"), {
          once: true,
        }),
      ),
  );
  const waiting = enqueue(6);
  const drain = execution.dispose();
  await assert.rejects(waiting, { type: "server_shutting_down" });
  await assert.rejects(enqueue(7), { type: "server_shutting_down" });
  assert.equal(await active, "cancelled");
  await drain;
  assert.equal(execution.stats().running, 0);
});

test("multi-column prefetch shares physical handles and reads a truncated boundary exactly once", async () => {
  const requests = [];
  const backend = {
    async request(method, args) {
      assert.equal(method, "query");
      assert.equal(args.rawLogic, true);
      requests.push([args.signals, args.start]);
      if (args.start === "0")
        return {
          bus: {
            events: [
              ["0", "00"],
              ["1", "1z"],
              ["3", "0x"],
            ],
            truncated: true,
          },
          parameter: { events: [], initial: "1" },
        };
      return {
        bus: {
          events: [
            ["1", "1z"],
            ["3", "01"],
            ["5", "0x"],
          ],
        },
      };
    },
  };
  const left = { id: "bus", width: 1, slice: { width: 2, offset: 0 } };
  const right = { ...left, slice: { width: 2, offset: 1 } };
  const param = { id: "parameter", width: 1 };
  const source = await prefetchEventPage(
    { backend, includeInitial: true, meta: { start: "0" } },
    [left, right, param],
    0n,
    5n,
    signal,
  );
  async function events(column) {
    const rows = [];
    for await (const event of readSignalEvents(
      source,
      column,
      0n,
      5n,
      signal,
      false,
    ))
      rows.push(event);
    return rows;
  }
  assert.deepEqual(await events(left), [
    [0n, "00"],
    [1n, "1z"],
    [3n, "01"],
    [5n, "0x"],
  ]);
  assert.deepEqual(await events(param), [[0n, "1"]]);
  assert.deepEqual(requests, [
    [["bus", "parameter"], "0"],
    [["bus"], "3"],
  ]);
});

test("ordered reference pages retain same-tick changes and stay separate from slot-end samples", async () => {
  const requests = [];
  const backend = {
    async request(method, { signals, start, preserveSameTick }) {
      assert.equal(method, "query");
      requests.push([signals, start, preserveSameTick]);
      if (!preserveSameTick)
        return { q: { events: [["0", "0"], ["1", "1"], ["2", "0"]] } };
      if (start === "0")
        return {
          q: {
            events: [["0", "0"], ["1", "x"], ["1", "1"], ["2", "z"]],
            truncated: true,
          },
          clk: { events: [["0", "1"]] },
        };
      return { q: { events: [["2", "z"], ["2", "0"]] } };
    },
  };
  const q = { id: "q", width: 1 };
  const clk = { id: "clk", width: 1 };
  const operation = new AbortController().signal;
  const source = await prefetchEventPage(
    { backend, meta: { start: "0" } },
    [q, clk],
    0n,
    2n,
    operation,
    true,
  );
  const rows = async (column, ordered) => {
    const values = [];
    for await (const event of readSignalEvents(source, column, 0n, 2n, operation, ordered))
      values.push(event);
    return values;
  };
  assert.deepEqual(await rows(q, true), [
    [0n, "0"], [1n, "x"], [1n, "1"], [2n, "z"], [2n, "0"],
  ]);
  assert.deepEqual(await rows(clk, true), [[0n, "1"]]);
  assert.deepEqual(await rows(q, false), [[0n, "0"], [1n, "1"], [2n, "0"]]);
  assert.deepEqual(requests, [
    [["q", "clk"], "0", true],
    [["q"], "2", true],
    [["q"], "0", false],
  ]);
});

async function openFixture(t) {
  const workspace = await mkdtemp(path.join(tmpdir(), "wave-mcp-"));
  const file = path.join(workspace, "dump.fst");
  const manifest = path.join(workspace, "session.json");
  const contents = JSON.stringify({ fst_path: "dump.fst", top: "tb" });
  t.after(() => rm(workspace, { recursive: true, force: true }));
  execFileSync("vcd2fst", [path.join(root, "examples/demo.vcd"), file]);
  await writeFile(manifest, contents);
  const readers = [];
  const server = createWaveMcp({
    workspace,
    traceHost: {},
    views: {},
    createBackend() {
      const backend = new Backend(binary, { useVerdiLibraries: false });
      readers.push(backend);
      return backend;
    },
  });
  t.after(() => server.dispose());
  const call = (name, args = {}, operation = signal) =>
    server.call(name, args, operation);
  const open = (session_id) =>
    call("open_session", { session_path: workspace, session_id });
  const list = () => call("session_info", { list_sessions: true });
  return { file, manifest, contents, workspace, readers, call, open, list };
}

test(
  "shared read-only sessions keep independent defaults and reject changed and mismatched resumes",
  { skip: !haveReader },
  async (t) => {
    configure(t, { PER_OWNER_SESSIONS: 2, SESSION_TTL: 0 });
    const { file, manifest, contents, workspace, readers, call, open, list } =
      await openFixture(t);
    assert.equal((await call("close_session")).error_type, "no_active_session");
    const a = await open();
    const b = await call("open_session", { session_path: manifest });
    assert.equal(b.resource_shared, true);
    assert.equal(a.resource_id, b.resource_id);
    assert.notEqual(a.session_id, b.session_id);
    assert.equal((await open()).error_type, "resource_limit");
    assert.equal((await call("signal_values")).error_type, "ambiguous_session");
    const session_id = a.session_id;
    const set = await call("query_defaults_set", {
      paths: "tb.dut.clk",
      start: "5ns",
      session_id,
    });
    assert.equal(set.query_defaults.revision, 1);
    const listResult = await list();
    assert.deepEqual(
      listResult.sessions.map((s) => s.query_defaults.is_set),
      [true, false],
    );
    assert.equal(listResult.server.resources_loaded, 1);
    assert.equal(
      (await call("signal_values", { session_id, defaults_revision: 0 }))
        .error_type,
      "defaults_conflict",
    );
    assert.equal((await open(session_id)).query_defaults.start, 5);
    assert.equal(
      (
        await call("prepare_session", {
          session_id,
          wave_path: file,
          out_dir: workspace,
        })
      ).error_type,
      "session_input_mismatch",
    );
    assert.equal(
      (await call("close_session", { session_id: b.session_id })).status,
      "disconnected",
    );
    assert.equal(
      (await call("close_session", { session_id: b.session_id })).status,
      "no-such-session",
    );
    const info = await stat(file);
    await utimes(file, info.atime, new Date(info.mtimeMs + 5000));
    assert.equal((await open(session_id)).error_type, "input_changed");
    assert.equal(readers.length, 1);
    assert.equal(
      (await call("signal_values", { session_id, time: "5ns" })).signals[0]
        .value,
      "1",
    );
    const fresh = await open();
    assert.notEqual(fresh.resource_id, a.resource_id);
    assert.equal((await list()).server.resources_loaded, 2);
    await call("close_session", { session_id: fresh.session_id });
    assert.equal(
      (await call("prepare_session", { wave_path: file, out_dir: workspace }))
        .parameter,
      "out_dir",
    );
    assert.equal(await readFile(manifest, "utf8"), contents);
    await call("close_session");
    assert.equal((await list()).server.resources_loaded, 0);
    assert.ok(readers.every((reader) => reader.closed));
  },
);

test(
  "closing during a read releases the reader after the captured defaults and fingerprint are returned",
  { skip: !haveReader },
  async (t) => {
    const { open, call, readers, list } = await openFixture(t);
    const { session_id, resource_id } = await open();
    await call("query_defaults_set", { paths: "tb.dut.clk" });
    const entered = deferred();
    const gate = deferred();
    const [reader] = readers;
    const request = reader.request.bind(reader);
    reader.request = async (method, args) => {
      if (method === "query") {
        entered.resolve();
        await gate.promise;
      }
      return request(method, args);
    };
    const answer = call("signal_values", { time: "5ns" });
    await entered.promise;
    try {
      assert.equal((await list()).server.sessions_in_flight, 1);
      await call("query_defaults_clear");
      await call("close_session", { session_id });
      assert.equal(reader.closed, false);
      assert.equal((await list()).count, 0);
    } finally {
      gate.resolve();
    }
    const value = await answer;
    assert.equal(value._query.defaults_revision, 1);
    assert.equal(value._fp.dataset.version, resource_id);
    assert.equal(value.signals[0].value, "1");
    assert.equal(reader.closed, true);
    assert.equal((await list()).server.resources_loaded, 0);
  },
);

test(
  "an in-flight read keeps a session alive until the idle interval after completion",
  { skip: !haveReader },
  async (t) => {
    configure(t, { SESSION_TTL: 30 });
    const { open, call, readers, list } = await openFixture(t);
    let time = Date.now();
    t.mock.method(Date, "now", () => time);
    const first = await open();
    const [reader] = readers;
    const request = reader.request.bind(reader);
    const gate = deferred();
    const entered = deferred();
    reader.request = async (method, args) => {
      if (method === "query") {
        entered.resolve();
        await gate.promise;
      }
      return request(method, args);
    };
    const pending = call("signal_values", { paths: "tb.dut.clk", time: "5ns" });
    await entered.promise;
    try {
      time += 60_000;
      const second = await open();
      assert.equal(second.resource_shared, true);
      assert.equal((await list()).server.sessions_reaped, 0);
    } finally {
      gate.resolve();
    }
    assert.equal((await pending).signals[0].value, "1");
    time += 31_000;
    const fresh = await open();
    assert.equal(fresh.resource_shared, false);
    assert.equal((await list()).server.sessions_reaped, 2);
    assert.equal(
      (await call("session_info", { session_id: first.session_id })).error_type,
      "session_not_found",
    );
    assert.equal(reader.closed, true);
  },
);

test(
  "native FST projections share handles, preserve edge alignment and recover after a bad column",
  { skip: !haveReader },
  async (t) => {
    const { open, call, readers } = await openFixture(t);
    await open();
    const [reader] = readers;
    const paths = ["tb.dut.data[7:4]", "tb.dut.data[3:0]", "tb.dut.clk"];
    const sample = await call("sample_at_clock", {
      paths,
      clock: "tb.dut.clk",
      limit: 3,
    });
    assert.equal(sample.total_available, 5);
    assert.deepEqual(
      sample.cycles.map((row) => [
        row.time_units,
        ...paths.map((path) => row.values[path]),
      ]),
      [
        [5, "xxxx", "xxxx", "1"],
        [25, "0010", "1010", "1"],
        [45, "zzzz", "zzzz", "1"],
      ],
    );
    const { signals } = await reader.request("search", { query: "clk" });
    const clock = { id: signals[0].id, offset: 0, width: 1 };
    const analysis = {
      start: "5",
      end: "25",
      columns: [],
      kind: "edges",
      clock,
    };
    const edges = await reader.request("fstAnalyze", { analysis });
    assert.equal(edges.ticks, "000000000000000f0000000000000019");
    await assert.rejects(
      reader.request("fstAnalyze", {
        analysis: { ...analysis, clock: { ...clock, offset: 2 } },
      }),
      /slice offset/,
    );
    const activity = await call("signal_activity", {
      paths,
      start: "5ns",
      end: "45ns",
    });
    assert.deepEqual(
      activity.signals.map((row) => [row.toggles, row.x_ratio, row.z_ratio]),
      [
        [4, 0.125, 0.125],
        [4, 0.125, 0.125],
        [8, 0, 0],
      ],
    );
    const fsm = await call("fsm_transitions", {
      path: paths[0],
      start: "21ns",
      end: "45ns",
    });
    assert.deepEqual(
      fsm.transitions.map((row) => [row.from, row.to, row.first_time_units]),
      [
        ["0010", "1111", 30],
        ["1111", "zzzz", 40],
      ],
    );
  },
);
