// SPDX-License-Identifier: MPL-2.0

const { test, expect } = require("@playwright/test");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { readFile, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { createInterface } = require("node:readline");

const root = path.resolve(__dirname, "..");

async function connect(server, token) {
  let url;
  for await (const line of createInterface({ input: server.stderr })) {
    const match = line.match(/listening on (http:\/\/127\.0\.0\.1:\d+\/mcp)/);
    if (match) {
      url = match[1];
      break;
    }
  }
  expect(url).toBeTruthy();
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: `Bearer ${token}`,
  };
  let id = 0;
  async function send(method, params, notification = false) {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: notification ? undefined : ++id,
        method,
        params,
      }),
    });
    expect(response.status).toBe(notification ? 202 : 200);
    if (notification) return;
    if (method === "initialize")
      headers["Mcp-Session-Id"] = response.headers.get("mcp-session-id");
    return (await response.json()).result;
  }
  const initialized = await send("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "Workbench view test", version: "1" },
  });
  headers["MCP-Protocol-Version"] = initialized.protocolVersion;
  await send("notifications/initialized", {}, true);
  expect((await send("tools/list", {})).tools).toHaveLength(37);
  return async (name, args) => {
    const result = await send("tools/call", { name, arguments: args });
    expect(result.isError, result.content[0].text).toBeFalsy();
    expect(result.structuredContent.error, result.content[0].text).toBeFalsy();
    return result.structuredContent;
  };
}

function startServer() {
  const token = randomUUID();
  const server = spawn(
    process.execPath,
    [
      path.join(root, "dist/mcp-headless.js"),
      root,
      "--transport",
      "http",
      "--port",
      "0",
    ],
    {
      env: { ...process.env, WAVE_MCP_TOKEN: token },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  const exited = once(server, "exit");
  return { server, token, exited };
}

async function expectDrawn(tab) {
  await expect
    .poll(() =>
      tab.locator("canvas").evaluate((canvas) => {
        const { data } = canvas
          .getContext("2d")
          .getImageData(0, 0, canvas.width, canvas.height);
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 1] > 125 && data[i + 1] > data[i] + 35) return true;
        }
        return false;
      }),
    )
    .toBe(true);
}

test("MCP dual view acknowledges both canvases and keeps zoom and drag in physical time", async ({
  page,
}, info) => {
  const first = path.join(root, "examples/demo.vcd");
  const second = info.outputPath("candidate.vcd");
  const demo = await readFile(first, "utf8");
  await writeFile(
    second,
    demo
      .replace("1 ns", "100 ps")
      .replace(/^#(\d+)/gm, (_, tick) => `#${Number(tick) * 10}`)
      .replace("b00101010", "b00101011"),
  );
  const { server, token, exited } = startServer();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const call = await connect(server, token);
    const opened = await call("open_wave_view", {
      fst_paths: [first, second],
      labels: ["Baseline", "Candidate"],
      signals: [{ path: "tb.dut.clk" }, { path: "tb.dut.data", format: "hex" }],
      cursor: { time: "20ns" },
      viewport: { from: 5, to: 45, unit: "ns" },
    });
    const view = { view_id: opened.view_id };
    await page.goto(opened.url);
    const tracks = page.locator("canvas");
    const ranges = page.locator(".range");
    await expect(tracks).toHaveCount(2);
    for (const canvas of await tracks.all())
      await expect(canvas).toHaveAttribute("aria-label", /2 signal tracks/);
    await expect(ranges).toHaveText([/^5 – 45 ticks/, /^50 – 450 ticks/]);
    await tracks.first().hover();
    await page.mouse.wheel(0, -120);
    await expect(ranges.first()).not.toHaveText(/^5 – 45 ticks/);
    const coordinates = async () =>
      (await ranges.allTextContents()).map((text) =>
        text.match(/\d+/g).slice(0, 2).map(Number),
      );
    const [zoomed, peer] = await coordinates();
    expect(peer).toEqual(zoomed.map((tick) => tick * 10));
    const box = await tracks.first().boundingBox();
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2);
    await page.mouse.up();
    const [moved, movedPeer] = await coordinates();
    expect(moved[0]).toBeGreaterThan(zoomed[0]);
    expect(movedPeer).toEqual(moved.map((tick) => tick * 10));
    await page.getByRole("button", { name: "Follow session" }).click();
    await expect(ranges).toHaveText([/^5 – 45 ticks/, /^50 – 450 ticks/]);
    const updated = await call("update_wave_view", {
      ...view,
      signals: [
        { path: "tb.dut.clk" },
        { path: "tb.dut.valid" },
        { path: "tb.dut.data", format: "hex" },
      ],
      markers: [{ time: "20ns", label: "Mismatch", color: "red" }],
      annotation: { markdown: "Data differs at 20 ns while `valid` is high." },
    });
    await expect(
      page.getByText("Data differs at 20 ns", { exact: false }),
    ).toBeVisible();
    await expect(page.locator("article code")).toHaveText("valid");
    await expect
      .poll(async () => (await call("get_view_state", view)).actual)
      .toMatchObject({
        page_ready: true,
        applied_revision: updated.revision,
        displayed_signals: ["tb.dut.clk", "tb.dut.valid", "tb.dut.data"],
      });
    await page.screenshot({ path: info.outputPath("dual-view.png") });
    await call("close_wave_view", view);
    await expect(page.locator("canvas")).toHaveCount(0, { timeout: 8000 });
    expect(errors).toEqual([]);
  } finally {
    server.kill();
    await exited;
  }
});

test("Two browser tabs keep independent annotations and recover after an interrupted waveform connection", async ({
  page,
  context,
}, info) => {
  const { server, token, exited } = startServer();
  const errors = [];
  try {
    const call = await connect(server, token);
    const second = await context.newPage();
    const opened = await call("open_wave_view", {
      fst_paths: [path.join(root, "examples/demo.vcd")],
      signals: [{ path: "tb.dut.valid" }],
      annotation: {
        id: "first",
        markdown: "## Handshake\n- **Valid** at `20 ns`\n- <em>raw note</em>",
        evidence: ["tb.dut.valid"],
      },
    });
    const view = { view_id: opened.view_id };
    await page.setViewportSize({ width: 430, height: 610 });
    await second.setViewportSize({ width: 700, height: 640 });
    for (const tab of [page, second]) {
      tab.on("pageerror", (error) => errors.push(error.message));
      await tab.goto(opened.url);
      await expect(tab.locator("canvas")).toHaveAttribute(
        "aria-label",
        /1 signal tracks?/,
      );
      await expect(
        tab.getByRole("heading", { name: "Handshake" }),
      ).toBeVisible();
      await expectDrawn(tab);
      await expect(tab.locator("article strong")).toHaveText("Valid");
      await expect(tab.locator(".evidence")).toHaveText("tb.dut.valid");
      await expect(tab.locator("article em")).toHaveCount(0);
      await expect(tab.locator("article")).toContainText("<em>raw note</em>");
      expect(
        await tab.evaluate(() => document.body.scrollWidth <= innerWidth),
      ).toBe(true);
    }
    await page.locator("summary").click();
    let reloads = 0;
    page.on("request", (request) => {
      if (request.url().includes("/traces?")) reloads++;
    });
    await call("update_wave_view", {
      ...view,
      annotation: { markdown: "Second finding" },
    });
    await expect(second.getByText("Second finding")).toBeVisible();
    await expect(page.locator("#unread")).toHaveText("1 new");
    await expect(page.getByText("Second finding")).toBeHidden();
    await page.locator("summary").click();
    await expect(page.getByText("Second finding")).toBeVisible();
    await expect(page.locator("#unread")).toBeHidden();
    expect(reloads).toBe(0);
    await page.screenshot({ path: info.outputPath("single-view.png") });

    // Simulate a dropped SSH tunnel, then deliver a new revision before recovery.
    await page.route("**/state", (route) => route.fulfill({ status: 503 }));
    await expect(page.locator("#status")).toContainText("Reconnecting");
    await expect(page.locator("canvas")).toHaveCount(0, { timeout: 8000 });
    const changed = await call("update_wave_view", {
      ...view,
      signals: [{ path: "tb.dut.clk" }, { path: "tb.dut.data" }],
      viewport: { from: 10, to: 30, unit: "ns" },
    });
    await expect(second.locator("canvas")).toHaveAttribute(
      "aria-label",
      /2 signal tracks/,
    );
    await page.unroute("**/state");
    await expect(page.locator("canvas")).toHaveAttribute(
      "aria-label",
      /2 signal tracks/,
      { timeout: 12000 },
    );
    await expect(page.locator(".range")).toContainText("10 – 30 ticks");
    await expectDrawn(page);
    await expect(page.locator("#status")).toContainText(
      `Revision ${changed.revision}`,
    );
    await expect(page.locator("article")).toHaveCount(2);
    await expect(
      page.getByRole("button", { name: "Follow session" }),
    ).toBeEnabled();
    expect(reloads).toBeGreaterThan(0);
    expect(errors).toEqual([]);
    await call("close_wave_view", view);
  } finally {
    server.kill();
    await exited;
  }
});
