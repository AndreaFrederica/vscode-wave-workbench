// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  createManagedWaveViews,
  managedViewTools,
} = require("../dist/wave-managed-views");
const { validateCall } = require("../dist/mcp-stdio");
const { HeadlessWaveView } = require("../dist/headless-wave-view");

function harness(onPatch) {
  const panes = new Map();
  const annotations = [];
  const openSignals = [
    { id: "1", name: "reset", scope: "top", supported: true, width: 1 },
    { id: "2", name: "data[7:0]", scope: "top", supported: true, width: 8 },
  ];
  const api = createManagedWaveViews({
    async open(path, index) {
      const current = panes.get(path);
      if (current && !current.disposed)
        return {
          backend: current.backend,
          meta: current.meta,
          waveform: path,
          ui: current.ui.bind(current),
          isOpen: () => !current.disposed,
        };
      if (path === "missing.fst") throw Error("Missing waveform");
      const fs = path.endsWith("b.fst");
      const meta = {
        start: "0",
        end: fs ? "80000" : "80",
        scale: fs ? "1ps" : "1ns",
      };
      const backend = {
        request: async (method, { query, signals, start, end }) => {
          if (method === "query")
            return Object.fromEntries(
              signals.map((id) => [
                id,
                {
                  events: [
                    [start, "0"],
                    [end, "1"],
                  ],
                  truncated: false,
                },
              ]),
            );
          assert.equal(method, "search");
          const found = openSignals.filter((row) =>
            (row.scope + "." + row.name).startsWith(query),
          );
          return { signals: found, total: found.length };
        },
      };
      const view = new HeadlessWaveView(backend, meta, path);
      panes.set(path, view);
      return {
        backend,
        meta,
        waveform: path,
        async ui(action, args) {
          const result = await view.ui(action, args);
          if (action === "managedView") onPatch?.(path, args);
          return result;
        },
        index,
        isOpen: () => !view.disposed,
        canClose: () => !view.dirty,
        close() {
          view.disposed = true;
        },
      };
    },
    annotate(id, title, notes) {
      annotations.push({ id, title, notes });
    },
  });
  const call = (name, args = {}) =>
    api.call(name, args, new AbortController().signal);
  return { panes, api, annotations, call };
}

test("managed dual-wave view synchronizes physical coordinates and reports applied revision", async (t) => {
  const { panes, api, annotations, call } = harness();
  t.after(() => api.dispose());
  const opened = await call("open_wave_view", {
    fst_paths: ["a.fst", "b.fst"],
    labels: ["Baseline", "Candidate"],
    cursor: { time: "19ns" },
    viewport: { from: 5000, to: "33000ps", unit: "ps" },
    markers: [{ time: "7ns", label: "Run", color: "yellow" }],
    diff: { source_a: "a", source_b: "b", first_divergence: { time: "19ns" } },
    signals: [
      { path: "top.reset", group: "Control", color: "red" },
      { path: "top.data", source: "b", format: "dec" },
      { path: "top.absent", source: "b" },
    ],
    annotation: {
      markdown: "Compare after reset",
      confidence: "high",
      evidence: ["Control transition"],
    },
  });
  assert.equal(opened.mode, "comparison");
  assert.ok(opened.warnings.some((line) => line.includes("top.absent")));
  const { view_id } = opened;
  const state = await call("get_view_state", { view_id });
  assert.equal(state.title, "Baseline ↔ Candidate");
  assert.equal(state.actual.applied_revision, 1);
  assert.equal(state.actual.page_ready, true);
  assert.deepEqual(
    state.actual.panes.map((pane) => pane.cursor.time),
    ["19", "19000"],
  );
  assert.deepEqual(
    state.actual.panes.map((pane) => pane.viewport.from),
    ["5", "5000"],
  );
  assert.deepEqual(
    state.actual.panes.map((pane) => pane.viewport.to),
    ["33", "33000"],
  );
  assert.equal(state.actual.panes[1].signals[1].format, "unsigned");
  assert.equal(
    state.actual.panes[0].markers.find(
      (marker) => marker.name === "first divergence",
    ).time,
    19,
  );
  assert.equal(annotations[0].notes[0].markdown, "Compare after reset");
  const { revision } = await call("update_wave_view", {
    view_id,
    signals: [],
    markers: [],
    annotation: { markdown: "Checked" },
  });
  assert.equal(revision, 2);
  const next = await call("get_view_state", { view_id });
  assert.deepEqual(
    next.actual.panes.map((pane) => pane.signals.length),
    [0, 0],
  );
  assert.deepEqual(
    next.actual.panes.map((pane) => pane.markers.map((marker) => marker.name)),
    [["first divergence"], ["first divergence"]],
  );
  assert.equal(next.desired_summary.annotations, 2);
  assert.equal((await call("list_wave_views")).count, 1);
  await call("close_wave_view", { all_views: true });
  assert.ok(panes.get("a.fst").disposed && panes.get("b.fst").disposed);
});

test("managed groups share panes, preserve user rows and release owned views only after their last reference", async (t) => {
  const { panes, api, call } = harness();
  t.after(() => api.dispose());
  const failure = await call("open_wave_view", {
    fst_paths: ["a.fst", "missing.fst"],
  });
  assert.equal(failure.error_type, "file_not_found");
  assert.equal(panes.get("a.fst").disposed, true);
  const first = await call("open_wave_view", {
    fst_paths: ["a.fst"],
    signals: [{ path: "top.reset", color: "orange" }],
  });
  const pane = panes.get("a.fst");
  await pane.ui("addSignals", {
    signals: [
      { id: "1", name: "reset", scope: "top", supported: true, width: 1 },
    ],
  });
  await pane.ui("marker", { name: "B", time: 1 });
  await pane.ui("marker", { name: "Run", time: 2, independent: true });
  const second = await call("open_wave_view", {
    fst_paths: ["a.fst"],
    signals: [{ path: "top.reset" }],
    markers: [{ time: "4ns", label: "Run" }],
  });
  assert.equal(pane.snapshot.chosen.length, 3);
  assert.equal(pane.snapshot.markers[2].name, "Run (2)");
  assert.equal(pane.snapshot.cursorB, 1);
  await call("close_wave_view", { view_id: first.view_id });
  assert.equal(pane.disposed, false);
  assert.equal(pane.snapshot.chosen.length, 2);
  assert.equal(pane.snapshot.chosen.filter((row) => !row.rowId).length, 1);
  await call("close_wave_view", { view_id: second.view_id });
  assert.equal(pane.disposed, true);
});

test("a pane edited by the user survives the last managed view closing", async (t) => {
  const { panes, api, call } = harness();
  t.after(() => api.dispose());
  const view = await call("open_wave_view", {
    fst_paths: ["a.fst"],
    signals: [{ path: "top.reset" }],
    markers: [{ time: "6ns", label: "Managed" }],
  });
  const pane = panes.get("a.fst");
  await pane.ui("marker", { name: "User", time: 5, independent: true });
  pane.dirty = true;
  await call("close_wave_view", { view_id: view.view_id });
  assert.equal(pane.disposed, false);
  assert.deepEqual(pane.snapshot.chosen, []);
  assert.deepEqual(
    pane.snapshot.markers.map((marker) => marker.name),
    ["User"],
  );
});

test("closing a borrowed pane only removes managed rows and markers", async () => {
  const meta = { start: "0", end: "8", scale: "1ns" };
  const view = new HeadlessWaveView(
    { request: async () => ({ signals: [], total: 0 }) },
    meta,
    "user.fst",
  );
  await view.ui("marker", { name: "Keep", time: 3 });
  const manager = createManagedWaveViews({
    open: async () => ({
      waveform: "user.fst",
      backend: view.backend,
      meta,
      ui: view.ui.bind(view),
    }),
  });
  const signal = new AbortController().signal;
  await manager.call(
    "open_wave_view",
    { fst_paths: ["user.fst"], markers: [{ time: "6ns", label: "Managed" }] },
    signal,
  );
  await manager.call("close_wave_view", { all_views: true }, signal);
  assert.deepEqual(view.snapshot.markers, [{ name: "Keep", time: 3 }]);
  assert.equal(view.snapshot.cursorB, 3);
  assert.equal(view.disposed, false);
  await manager.dispose();
});

test("a diff result with a fractional physical time can be passed straight to the viewer", async (t) => {
  const { api, call } = harness();
  t.after(() => api.dispose());
  const options = {
    fst_paths: ["a.fst", "b.fst"],
    diff: {
      first_divergence: { time: "19.25ns", time_units: 19250 },
    },
  };
  validateCall(managedViewTools, "open_wave_view", options);
  const { view_id } = await call("open_wave_view", options);
  const result = await call("get_view_state", { view_id });
  assert.deepEqual(
    result.actual.panes.map((pane) => pane.markers[0].time),
    [19, 19250],
  );
  const badCursor = await call("update_wave_view", {
    view_id,
    cursor: { time: "19.25ns" },
  });
  assert.equal(badCursor.error_type, "invalid_argument");
  assert.equal(badCursor.parameter, "cursor");
});

test("cancelling a managed update rolls back its edits to an existing group", async (t) => {
  const controller = new AbortController();
  let cancel = false;
  const { api, call, panes } = harness((path, patch) => {
    if (cancel && path === "a.fst" && patch.cursor === 19) controller.abort();
  });
  t.after(() => api.dispose());
  const { view_id } = await call("open_wave_view", {
    fst_paths: ["a.fst", "b.fst"],
    cursor: { time: "12ns" },
    viewport: { from: "4ns", to: "30ns" },
    signals: [{ path: "top.data" }],
    markers: [{ time: "15ns", label: "Before" }],
  });
  const first = panes.get("a.fst");
  await first.ui("marker", { name: "Keep", time: 3 });
  const original = await call("get_view_state", { view_id });
  cancel = true;
  await assert.rejects(
    api.call(
      "update_wave_view",
      {
        view_id,
        cursor: { time: "19ns" },
        viewport: { from: "8ns", to: "40ns" },
        signals: [{ path: "top.reset" }],
        markers: [{ time: "20ns", label: "Cancelled" }],
      },
      controller.signal,
    ),
    { name: "AbortError" },
  );
  assert.deepEqual(
    (await call("get_view_state", { view_id })).actual,
    original.actual,
  );
  assert.equal(
    first.snapshot.markers.find((marker) => marker.name === "Keep").time,
    3,
  );
  assert.equal(first.snapshot.cursorB, 3);
});

test("foreground open preserves the group of an existing tab and exposes a late-created tab for cancellation cleanup", async (t) => {
  const { createWaveFiles } = require("../dist/wave-files");
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wave-managed-open-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const existingPath = path.join(root, "existing.fst");
  const pendingPath = path.join(root, "pending.fst");
  for (const file of [existingPath, pendingPath])
    fs.writeFileSync(file, "stub");
  const reveals = [];
  const makeTab = (fsPath) => ({
    uri: { fsPath },
    meta: {},
    ready: Promise.resolve(),
    panel: {
      visible: false,
      reveal: (...args) => reveals.push(args),
    },
  });
  const existing = makeTab(existingPath);
  const views = new Set([existing]);
  let completeOpen;
  let startedOpen;
  const started = new Promise((resolve) => {
    startedOpen = resolve;
  });
  const vscode = {
    Uri: { file: (fsPath) => ({ fsPath }) },
    ViewColumn: { Active: -1, Beside: -2 },
    commands: {
      executeCommand: async (_name, uri) => {
        startedOpen();
        await new Promise((resolve) => {
          completeOpen = resolve;
        });
        views.add(makeTab(uri.fsPath));
      },
    },
  };
  const context = {
    workspaceState: {
      get: (_key, fallback) => fallback,
      update: async () => {},
    },
  };
  const { openWaveform } = createWaveFiles(vscode, { context, viewers: views });
  assert.equal(
    await openWaveform(existingPath, {
      column: vscode.ViewColumn.Beside,
      preserveFocus: true,
      keepExistingColumn: true,
    }),
    existing,
  );
  assert.deepEqual(reveals, [[undefined, true]]);
  const controller = new AbortController();
  let cleanup;
  const cleaned = new Promise((resolve) => {
    cleanup = resolve;
  });
  const pending = openWaveform(pendingPath, {
    signal: controller.signal,
    onOpened: (tab, created) => {
      if (created && controller.signal.aborted) views.delete(tab);
      cleanup();
    },
  });
  await started;
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  completeOpen();
  await cleaned;
  assert.deepEqual([...views], [existing]);
});

test("managed browser URLs serve the bounded view group and follow revisions", async (t) => {
  const { api, call } = harness();
  t.after(() => api.dispose());
  const open = await call("open_wave_view", {
    fst_paths: ["a.fst"],
    cursor: { time: "19ns" },
    viewport: { from: "5ns", to: "30ns" },
    signals: [{ path: "top.data", group: "Datapath", format: "ascii" }],
    markers: [{ time: "7ns", label: "Baseline" }],
    annotation: { markdown: "Inspect <this> range" },
  });
  const location = new URL(open.url);
  assert.match(location.pathname, /^\/view\/[\w-]{32}\/$/);
  assert.equal(
    location.searchParams.get("token"),
    location.pathname.split("/")[2],
  );
  assert.match(open.ssh_hint, /ssh -N -L/);
  assert.equal(open.renderer, "wave-workbench");
  assert.match(open.native_hint, /Wave Workbench/);
  for (const path of open.fst_paths) assert.ok(open.native_hint.includes(path));
  assert.equal(open.owner, "local");
  assert.equal(open.renderer, "wave-workbench");
  assert.ok(Math.abs(Date.now() / 1000 - open.created_at) < 10);
  const read = async (uri) => await fetch(new URL(uri, open.url));
  const page = await read(".");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Wave Workbench/);
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.match(
    page.headers.get("content-security-policy"),
    /frame-ancestors 'none'/,
  );
  assert.equal((await read("viewer.css")).status, 200);
  assert.equal((await read("viewer.js")).status, 200);
  let state = await (await read("state")).json();
  assert.equal(state.revision, 1);
  assert.equal(state.panes[0].cursor, "19");
  assert.deepEqual(
    state.panes[0].markers.map((item) => item.name),
    ["Baseline"],
  );
  assert.deepEqual(
    state.panes[0].rows.map((item) => item.group),
    ["Datapath"],
  );
  assert.equal(state.annotations[0].markdown, "Inspect <this> range");
  const query = "traces?pane=0&start=5&end=30";
  const traces = await (await read(query)).json();
  assert.deepEqual(traces.traces[0].events, [
    ["5", "0"],
    ["30", "1"],
  ]);
  assert.equal((await read("traces?pane=1&start=5&end=30")).status, 404);
  assert.equal((await read("traces?pane=0&start=5&end=81")).status, 400);
  assert.equal((await read(`${query}&file=%2Fetc%2Fpasswd`)).status, 400);
  assert.equal((await read("not-a-resource")).status, 404);
  assert.equal(
    (await read("/view/this_is_an_invalid_browser_token/state")).status,
    404,
  );
  const maliciousHost = new Promise((resolve, reject) => {
    require("node:http")
      .get(
        new URL("state", open.url),
        { headers: { Host: "malicious.invalid" } },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      )
      .on("error", reject);
  });
  assert.equal(await maliciousHost, 403);
  assert.equal(
    (await fetch(new URL("state", open.url), { method: "POST" })).status,
    405,
  );
  await call("update_wave_view", {
    view_id: open.view_id,
    cursor: { time: "37ns" },
    viewport: { from: "30ns", to: "50ns" },
    signals: [{ path: "top.reset" }],
  });
  state = await (await read("state")).json();
  assert.equal(state.revision, 2);
  assert.equal(state.panes[0].start, "30");
  assert.equal(state.panes[0].end, "50");
  assert.equal(state.panes[0].cursor, "37");
  assert.equal(state.panes[0].rows[0].name, "reset");
  const second = await call("open_wave_view", { fst_paths: ["b.fst"] });
  assert.notEqual(open.url, second.url);
  await call("close_wave_view", { view_id: open.view_id });
  await assert.rejects(read("state"));
  assert.equal((await fetch(second.url)).status, 200);
  await api.dispose();
  await assert.rejects(fetch(second.url));
});

test("managed browser observes the configured eviction limit and invalidates evicted links", async (t) => {
  const previous = process.env.WAVE_MCP_MAX_VIEWS;
  process.env.WAVE_MCP_MAX_VIEWS = "1";
  const { api, call } = harness();
  t.after(async () => {
    if (previous === undefined) delete process.env.WAVE_MCP_MAX_VIEWS;
    else process.env.WAVE_MCP_MAX_VIEWS = previous;
    await api.dispose();
  });
  const first = await call("open_wave_view", { fst_paths: ["a.fst"] });
  const second = await call("open_wave_view", { fst_paths: ["b.fst"] });
  assert.equal(second.evicted_view_id, first.view_id);
  assert.equal((await call("list_wave_views")).max_views, 1);
  await assert.rejects(fetch(first.url));
  await call("close_wave_view", { all_views: true });
  await assert.rejects(fetch(second.url));
});

function httpView(open) {
  const url = new URL(open.url);
  const bearer = `Bearer ${url.searchParams.get("token")}`;
  return (name, { body, headers, ...options } = {}) =>
    fetch(new URL(name, url), {
      ...options,
      headers: {
        Authorization: bearer,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined
        ? { body: typeof body === "string" ? body : JSON.stringify(body) }
        : {}),
    });
}

test("Tencent viewer HTTP schema supports authenticated desired updates, revision waiting and actual acknowledgements", async (t) => {
  const { api, call } = harness();
  t.after(() => api.dispose());
  const open = await call("open_wave_view", {
    fst_paths: ["a.fst"],
    cursor: { time: "8ns" },
    signals: [{ path: "top.reset" }],
    annotation: { id: "first", markdown: "Original" },
  });
  const fetchView = httpView(open);
  const revision = open.revision;
  const httpState = "/api/view-state";
  const initial = await (await fetchView(httpState)).json();
  assert.equal(initial.version, 1);
  assert.equal(initial.renderer, "wave-workbench");
  assert.equal(initial.revision, revision);
  assert.deepEqual(initial.desired.cursor, { time: "8", unit: "ns" });
  assert.deepEqual(initial.desired.signals, [{ path: "top.reset" }]);
  assert.equal(initial.actual.applied_revision, 0);
  assert.equal(initial.desired.waveform.sources[0].path, "a.fst");
  assert.equal(initial.token, new URL(open.url).searchParams.get("token"));
  assert.equal((await fetch(new URL(httpState, open.url))).status, 404);
  const wrong = await fetchView(`${httpState}?token=wrong`);
  assert.equal(wrong.status, 404);
  assert.equal((await fetchView("/surver/tok/get_status")).status, 501);
  const entry = await fetchView(`/view.html?token=${initial.token}`);
  assert.equal(entry.status, 200);
  assert.equal(
    entry.headers.get("cross-origin-embedder-policy"),
    "require-corp",
  );
  const cookie = entry.headers.get("set-cookie").split(";", 1)[0];
  assert.match(entry.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/i);
  assert.equal(
    (await fetch(new URL(httpState, open.url), { headers: { Cookie: cookie } }))
      .status,
    200,
  );
  assert.equal((await fetchView(httpState, { method: "HEAD" })).status, 200);
  const foreign = await fetchView(httpState, {
    method: "PUT",
    headers: { Origin: "http://127.0.0.1:1" },
    body: { cursor: { time: "12ns" } },
  });
  assert.equal(foreign.status, 403);
  const wrongUnit = await fetchView(httpState, {
    method: "PUT",
    body: { cursor: { time: "12ns", unit: "ps" } },
  });
  assert.equal(wrongUnit.status, 400);
  assert.equal((await wrongUnit.json()).parameter, "cursor");
  const wrongField = await fetchView(httpState, {
    method: "PUT",
    body: { cursor: { time_units: 3 } },
  });
  assert.equal((await wrongField.json()).did_you_mean, "time");
  const wrongMarker = await fetchView(httpState, {
    method: "PUT",
    body: { markers: [{ time: "0" }, { label: "bad" }] },
  });
  assert.equal((await wrongMarker.json()).parameter, "markers[1]");
  assert.equal(
    (await fetchView(httpState, { method: "PUT", body: "{bad json" })).status,
    400,
  );
  assert.equal((await (await fetchView(httpState)).json()).revision, revision);
  assert.equal((await fetchView(`${httpState}?since=nope`)).status, 400);
  let awake = false;
  const waiting = fetchView(`${httpState}?since=${revision}`).then(
    async (result) => {
      awake = true;
      return result.json();
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(awake, false);
  const put = await fetchView(httpState, {
    method: "PUT",
    body: {
      cursor: null,
      viewport: { from: "12ns", to: "50ns" },
      signals: [{ path: "top.data", format: "hex" }],
      annotations: [
        { id: "first", markdown: "duplicate" },
        { id: "second", markdown: "New" },
      ],
    },
  });
  assert.deepEqual(await put.json(), { ok: true, revision: revision + 1 });
  const updated = await waiting;
  assert.deepEqual(updated.desired.cursor, { time: "8", unit: "ns" });
  assert.deepEqual(updated.desired.viewport, {
    from: "12",
    to: "50",
    unit: "ns",
  });
  assert.deepEqual(updated.desired.signals, [
    { path: "top.data", format: "hex" },
  ]);
  assert.deepEqual(
    updated.desired.annotations.map((note) => note.markdown),
    ["Original", "New"],
  );
  const ack = await fetchView(`${httpState}/actual`, {
    method: "POST",
    body: {
      applied_revision: updated.revision,
      cursor: { time: "8", unit: "ns" },
      user_dirty: true,
      page_ready: true,
      evil_key: 1,
    },
  });
  assert.deepEqual(await ack.json(), { ok: true });
  const current = await call("get_view_state", { view_id: open.view_id });
  assert.equal(current.actual.applied_revision, updated.revision);
  assert.equal(current.actual.user_dirty, true);
  assert.equal(current.actual.evil_key, undefined);
  assert.ok(current.actual.updated_at);
  assert.deepEqual(current.desired_summary.signals, ["top.data"]);
  const same = await call("update_wave_view", {
    view_id: open.view_id,
    cursor: { time: 15 },
  });
  assert.equal(same.url, open.url);
  assert.deepEqual((await (await fetchView(httpState)).json()).desired.cursor, {
    time: "15",
    unit: "ps",
  });
  const closed = await call("close_wave_view", { view_id: open.view_id });
  assert.equal(closed.surver_stopped, true);
  await assert.rejects(fetchView(httpState));
});

test("Viewer HTTP serializes concurrent writes and port allocation respects the configured range", async (t) => {
  const portBefore = process.env.WAVE_MCP_VIEWER_PORT_BASE;
  const capBefore = process.env.WAVE_MCP_MAX_VIEWS;
  process.env.WAVE_MCP_VIEWER_PORT_BASE = "45400";
  process.env.WAVE_MCP_MAX_VIEWS = "0";
  const { api, call } = harness();
  t.after(async () => {
    if (portBefore === undefined) delete process.env.WAVE_MCP_VIEWER_PORT_BASE;
    else process.env.WAVE_MCP_VIEWER_PORT_BASE = portBefore;
    if (capBefore === undefined) delete process.env.WAVE_MCP_MAX_VIEWS;
    else process.env.WAVE_MCP_MAX_VIEWS = capBefore;
    await api.dispose();
  });
  const a = await call("open_wave_view", { fst_paths: ["a.fst"] });
  const b = await call("open_wave_view", { fst_paths: ["a.fst"] });
  const ports = [a, b].map((group) => Number(new URL(group.url).port));
  assert.ok(ports.every((port) => port >= 45400 && port < 45464));
  assert.notEqual(ports[0], ports[1]);
  assert.equal((await call("list_wave_views")).max_views, 0);
  const badCross = await fetch(
    new URL(
      `/api/view-state?token=${new URL(a.url).searchParams.get("token")}`,
      b.url,
    ),
  );
  assert.equal(badCross.status, 404);
  const fetchView = httpView(a);
  await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      (async () => {
        for (let j = 0; j < 20; j++) {
          const reply = await fetchView("/api/view-state", {
            method: "PUT",
            body: {
              annotations: [{ id: `note-${i}-${j}`, markdown: `${i}/${j}` }],
            },
          });
          assert.equal(reply.status, 200);
        }
      })(),
    ),
  );
  const result = await (await fetchView("/api/view-state")).json();
  assert.equal(result.desired.annotations.length, 100);
  assert.equal(result.revision, a.revision + 100);
  assert.equal(
    (await call("close_wave_view", { view_id: a.view_id })).surver_stopped,
    false,
  );
  assert.equal((await fetch(b.url)).status, 200);
  assert.equal(
    (await call("close_wave_view", { view_id: b.view_id })).surver_stopped,
    true,
  );
});

test("viewer tool errors are structured and validation leaves existing state untouched", async (t) => {
  const { api, call } = harness();
  t.after(() => api.dispose());
  for (const paths of [[], "a.fst", ["a.fst", "b.fst", "c.fst"]])
    assert.equal(
      (await call("open_wave_view", { fst_paths: paths })).parameter,
      "fst_paths",
    );
  assert.equal(
    (await call("open_wave_view", { fst_paths: ["a.fst"], labels: ["a", "b"] }))
      .parameter,
    "labels",
  );
  assert.equal(
    (await call("open_wave_view", { fst_paths: ["bad.txt"] })).error_type,
    "unsupported_format",
  );
  assert.equal((await call("close_wave_view", {})).parameter, "view_id");
  assert.equal(
    (await call("get_view_state", { view_id: "missing" })).error_type,
    "unknown_view",
  );
  const open = await call("open_wave_view", {
    fst_paths: ["a.fst"],
    signals: [{ path: "top.reset" }],
  });
  const bad = await call("update_wave_view", {
    view_id: open.view_id,
    signals: [{ path: "top.data" }, { path: "top.reset", color: "pink" }],
  });
  assert.equal(bad.error_type, "invalid_argument");
  assert.equal(bad.parameter, "signals[1]");
  const after = await call("get_view_state", { view_id: open.view_id });
  assert.equal(after.revision, open.revision);
  assert.deepEqual(after.desired_summary.signals, ["top.reset"]);
});
