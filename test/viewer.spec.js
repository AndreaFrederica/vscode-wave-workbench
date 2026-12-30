// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

async function clickTool(page,selector){const target=page.locator(selector),parent=target.locator('xpath=ancestor::details[contains(@class,"toolMenu")]');if(await parent.count()&&!await parent.evaluate(e=>e.open)){await parent.locator('summary').click();}await target.click();}
const {test,expect}=require('@playwright/test');
const fs=require('node:fs');const path=require('node:path');const {Backend}=require('../dist/backend');
async function observeProjectStates(page) {
  await page.addInitScript(() => {
    window.projectStates = [];
    window.acquireVsCodeApi = () => ({
      getState: () => null,
      setState() {},
      postMessage(message) {
        if (message.type === "projectState") window.projectStates.push(structuredClone(message));
      },
    });
  });
  await page.route("http://wave.test/**", async route => {
    const name = new URL(route.request().url()).pathname.slice(1) || "index.html";
    const contentType = { "index.html": "text/html", "wave.js": "text/javascript", "wave.css": "text/css" }[name];
    if (!contentType) return route.abort();
    let body = fs.readFileSync(path.resolve(__dirname, name.endsWith(".js") ? "../dist/webview" : "../media", name), "utf8");
    if (name === "index.html") body = body.replaceAll("{{csp}}", "http://wave.test").replaceAll("{{nonce}}", "testnonce")
      .replace("{{css}}", "/wave.css").replace("{{script}}", "/wave.js");
    await route.fulfill({ body, contentType });
  });
  const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent("message", { data })), data);
  const states = () => page.evaluate(() => window.projectStates);
  await page.goto("http://wave.test/");
  return { send, states };
}

test("MCP waveform overlays preserve pending edits and stay transient on ordinary recordings", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 });
  const { send, states } = await observeProjectStates(page);
  const clk = { id: "1", scope: "tb", name: "clk", width: 1, supported: true };
  await send({
    type: "metadata", start: "0", end: "500", scale: "1 ns", total: 1,
    title: "clock.fst", backend: "rust-fst", signals: [clk],
  });
  await send({
    type: "ui", action: "managedView", id: 1,
    payload: { owner: "session", rows: [{ ...clk, rowId: "session:1", managedPath: "tb.clk" }], cursor: 30, window: { start: 10, end: 60 } },
  });
  const catalog = page.locator("main > aside");
  const toggle = page.locator("#managedCatalog");
  await expect(catalog).toBeHidden();
  await expect(toggle).toBeVisible();
  expect((await page.locator("#plot").boundingBox()).width).toBeGreaterThan(185);
  await toggle.click();
  await expect(catalog).toBeVisible();
  await toggle.click();
  await expect(catalog).toBeHidden();
  await page.setViewportSize({ width: 1024, height: 600 });
  await expect(catalog).toBeVisible();
  await expect(toggle).toBeHidden();
  await page.setViewportSize({ width: 420, height: 600 });
  await expect(catalog).toBeHidden();
  expect((await states()).filter(message => !message.baseline)).toMatchObject([
    { transient: true, view: { start: 10, end: 60, cursorA: 30, chosen: [{ name: "clk" }] } },
  ]);
  await page.evaluate(() => {
    const radix = document.querySelector("#radix");
    for (const value of ["bin", "unsigned"]) {
      radix.value = value;
      radix.dispatchEvent(new Event("change"));
    }
    window.dispatchEvent(new MessageEvent("message", { data: {
      type: "ui", action: "managedView", id: 2, payload: { owner: "session", rows: [] },
    } }));
  });
  expect((await states()).slice(-3)).toMatchObject([
    { transient: false, view: { radix: "bin" } },
    { transient: false, view: { radix: "unsigned", chosen: [{ name: "clk" }] } },
    { transient: true, view: { radix: "unsigned", chosen: [] } },
  ]);
  await expect(catalog).toBeVisible();
  await expect(toggle).toBeHidden();
});

test("live samples publish the current view without marking it as a project edit", async ({ page }) => {
  const original = { id: "1", scope: "tb", name: "clk", width: 1, supported: true };
  const later = { id: "2", scope: "tb", name: "data", width: 4, supported: true };
  const { send, states } = await observeProjectStates(page);
  await send({
    type: "metadata", start: "0", end: "0", scale: "1 ns", total: 1,
    title: "Live Simulation.vcd", backend: "rust-vcd", live: true, signals: [original],
  });
  await send({
    type: "liveSamples", end: "10", changed: true, state: "paused", total: 2, added: [later],
    liveLayout: { groups: [{ id: "capture" }], rows: [{ id: later.id, group: "capture", expanded: true }] },
  });
  const live = (await states()).at(-1);
  expect(live).toMatchObject({ transient: true, view: { cursorA: 10, groupOrder: ["capture"] } });
  expect(live.view.chosen.map(signal => [signal.name, signal.bitOffset])).toEqual([
    ["data", undefined], ["clk", undefined], ["data", 3], ["data", 2], ["data", 1], ["data", 0],
  ]);
  await send({ type: "liveSamples", end: "15", changed: true, state: "paused" });
  await expect(page.locator("#cursorAInput")).toHaveValue("15");
  expect((await states()).at(-1)).toMatchObject({ transient: true, view: { cursorA: 15, end: 15 } });
  expect((await states()).filter(message => !message.baseline && !message.transient)).toEqual([]);

  // A real edit and a second edit waiting on the debounce must both reach the host.
  await page.locator("#radix").selectOption("bin");
  await page.evaluate(() => {
    const radix = document.querySelector("#radix");
    radix.value = "unsigned";
    radix.dispatchEvent(new Event("change"));
    window.dispatchEvent(new MessageEvent("message", { data: {
      type: "liveSamples", end: "20", changed: true, state: "paused",
    } }));
  });
  const updates = (await states()).slice(-3);
  expect(updates).toMatchObject([
    { transient: false, editRevision: 1, view: { radix: "bin", cursorA: 15 } },
    { transient: false, editRevision: 2, view: { radix: "unsigned", cursorA: 15 } },
    { transient: true, editRevision: 2, view: { radix: "unsigned", cursorA: 20 } },
  ]);
  await send({ type: "projectSaved", view: updates[1].view, editRevision: updates[1].editRevision });
  expect((await states()).at(-1)).toEqual(updates[2]);
  await page.locator("#radix").selectOption("hex");
  expect((await states()).at(-1)).toMatchObject({
    transient: false, editRevision: 3, view: { radix: "hex", cursorA: 20 },
  });
});

test("large Verilator FST webview seeks and adds signals outside the initial preview", async ({ page }) => {
  const fixture = process.env.WAVE_TEST_VERILATOR_LARGE;
  test.skip(!fixture, "Set WAVE_TEST_VERILATOR_LARGE for the real FST webview");
  const wave = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"), {
    useVerdiLibraries: false,
  });
  const { VerilatorDesign } = require("../dist/verilator");
  let design, source;
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction("bridge", async (m) => {
    const send = (data) => page.evaluate((data) => window.dispatchEvent(new MessageEvent("message", { data })), data);
    if (m.type === "ready") {
      const meta = await wave.request("open", { path: path.join(fixture, "top.fst") });
      design = await VerilatorDesign.open(path.join(fixture, "Vtop.tree.json"), meta.signals, [fixture]);
      await send({ type: "metadata", ...meta, title: "top.fst" });
      await send({ type: "kdbAttached", path: design.path });
      await send({ type: "kdbHierarchy", scope: "", children: await design.children() });
    } else if (m.type === "query") {
      const result = await wave.request("query", {
        signals: m.signals, start: String(m.start), end: String(m.end), limit: m.limit || 20000,
      });
      await send({ type: "data", request: m.request, result });
    } else if (m.type === "search") {
      const result = await wave.request("search", { query: m.query, offset: m.offset, limit: m.limit });
      await send({ type: "searchResult", request: m.request, ...result });
    } else if (m.type === "kdbChildren") {
      await send({ type: "kdbHierarchy", scope: m.scope, children: await design.children(m.scope) });
    } else if (m.type === "source") {
      source = await design.resolve(m.scope + "." + m.name);
    }
  });
  await page.addInitScript(() => {
    window.acquireVsCodeApi = () => ({ getState: () => null, setState() {}, postMessage: (m) => window.bridge(m) });
  });
  await page.route("http://wave.test/**", async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1) || "index.html";
    const contentTypes = { "index.html": "text/html", "wave.js": "text/javascript", "wave.css": "text/css" };
    if (!contentTypes[name]) return route.abort();
    let body = fs.readFileSync(path.resolve(__dirname, name.endsWith(".js") ? "../dist/webview" : "../media", name), "utf8");
    if (name === "index.html") body = body.replaceAll("{{csp}}", "http://wave.test").replaceAll("{{nonce}}", "testnonce").replace("{{css}}", "/wave.css").replace("{{script}}", "/wave.js");
    await route.fulfill({ body, contentType: contentTypes[name] });
  });
  try {
    await page.goto("http://wave.test/");
    await expect(page.locator("#backend")).toContainText("rust-fst");
    const tree = page.locator("#kdbTree");
    await tree.locator('button[title="TOP.top"]').click();
    await expect(tree.locator('button[title="TOP.top.bank[0]"]')).toBeVisible();
    await tree.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(tree.locator('button[title="TOP.top.bank[255]"]')).toBeVisible();
    await page.locator("#search").fill("top.bank[255].flipped");
    await expect(page.locator(".leaf")).toHaveCount(1);
    await page.locator(".leaf").dblclick();
    await expect(page.locator(".row")).toHaveCount(1);
    const cursor = page.locator("#cursorAInput");
    await cursor.fill("99000");
    await cursor.press("Enter");
    await expect(page.locator(".row .value")).toHaveText(/^[A-Fa-f0-9]{16}$/);
    await clickTool(page, '[data-action="source"]');
    await expect.poll(() => source?.instance).toBe("TOP.top.bank[255]");
    expect(errors).toEqual([]);
  } finally {
    wave.dispose();
  }
});

test('native-backed webview: tree, bus, zoom, cursors, edge, source, remove and state',async({page})=>{
  const backend=new Backend(path.resolve(__dirname,'../bin/wave-backend'));
  const errors=[];page.on('pageerror',e=>errors.push(e.message));let state,source,trace;
  await page.exposeFunction('bridge',async message=>{
    let reply;
    if(message.type==='ready')reply={type:'metadata',...await backend.request('open',{path:path.resolve(__dirname,'../examples/demo.vcd')}),title:'demo.vcd',vide:'1.2.5'};
    else if(message.type==='query')reply={type:'data',request:message.request,result:await backend.request('query',{signals:message.signals,start:String(message.start),end:String(message.end),limit:20000})};
    else if(message.type==='search')reply={type:'searchResult',request:message.request,...await backend.request('search',{query:message.query,offset:message.offset,limit:message.limit})};
    else if(message.type==='scopeSignals')reply={type:'scopeSignals',request:message.request,...await backend.request('scopeSignals',{query:message.scope,offset:message.offset,limit:512})};
    else if(message.type==='source')source=message;
    else if(message.type==='rtlTrace')trace=message;
    if(reply)await page.evaluate(msg=>window.dispatchEvent(new MessageEvent('message',{data:msg})),reply);
  });
  await page.exposeFunction('saveState',s=>{state=s;});
  await page.addInitScript(()=>{window.acquireVsCodeApi=()=>({getState:()=>null,setState:s=>window.saveState(s),postMessage:m=>window.bridge(m)});});
  await page.route('http://wave.test/**',async route=>{
    const name=new URL(route.request().url()).pathname.slice(1)||'index.html';
    if(!['index.html','wave.js','wave.css'].includes(name)){await route.abort();return;}
    let body=fs.readFileSync(path.resolve(__dirname,name.endsWith('.js')?'../dist/webview':'../media',name),'utf8');
    if(name==='index.html')body=body.replaceAll('{{csp}}',"http://wave.test").replaceAll('{{nonce}}','testnonce').replace('{{css}}','/wave.css').replace('{{script}}','/wave.js');
    await route.fulfill({body,contentType:name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html'});
  });
  try{
    await page.goto('http://wave.test/');
    await expect(page.locator('#backend')).toContainText('rust-vcd · Vide 1.2.5');
    const rootScope=page.locator('#treeViewport .scope[title="tb"]'),childScope=page.locator('#treeViewport .scope[title="tb.dut"]'),clock=page.locator('.leaf').filter({hasText:'+ clk'});
    await expect(rootScope).toHaveCSS('padding-left','8px');await expect(childScope).toHaveCSS('padding-left','24px');await expect(clock).toHaveCSS('padding-left','40px');
    await childScope.click({position:{x:28,y:12}});await expect(clock).toHaveCount(0);await childScope.click({position:{x:28,y:12}});await expect(clock).toHaveCSS('padding-left','40px');
    await childScope.click({position:{x:60,y:12}});
    const traceDrivers=page.locator('.scopeActions').getByRole('button',{name:'追踪驱动'});
    const traceLoads=page.locator('.scopeActions').getByRole('button',{name:'追踪负载'});
    await expect(traceDrivers).toBeDisabled();
    await page.locator('.scopeSignal[title="tb.dut.clk"]').click();
    await traceDrivers.click();
    await expect.poll(()=>[trace?.signal,trace?.mode]).toEqual(['tb.dut.clk','drivers']);
    await traceLoads.click();
    await expect.poll(()=>[trace?.signal,trace?.mode]).toEqual(['tb.dut.clk','loads']);
    // VS Code injects theme variables and changes body theme attributes at runtime.
    async function setTheme(kind,values){await page.evaluate(({kind,values})=>{document.body.className=kind;document.body.style.cssText='';for(const [name,value] of Object.entries(values))document.body.style.setProperty('--vscode-'+name,value);document.body.dataset.vscodeThemeId=kind;},{kind,values});}
    const light={'editor-background':'#ffffff','sideBar-background':'#f3f3f3','foreground':'#242424','descriptionForeground':'#555555','input-background':'#ffffff','input-foreground':'#242424','panel-border':'#cccccc','charts-green':'#187a38','charts-blue':'#005fb8','editorIndentGuide-background1':'#dddddd','errorForeground':'#b00020','editorWarning-foreground':'#795e00','charts-purple':'#812da8','list-activeSelectionBackground':'#005fb8','list-activeSelectionForeground':'#ffffff'};
    await setTheme('vscode-light',light);await expect(page.locator('body')).toHaveCSS('background-color','rgb(255, 255, 255)');await expect(page.locator('aside')).toHaveCSS('background-color','rgb(243, 243, 243)');await expect(clock).toHaveCSS('padding-left','40px');
    const canvasBackground=()=>page.locator('canvas').evaluate(c=>Array.from(c.getContext('2d').getImageData(2,c.height-3,1,1).data).slice(0,3));
    await expect.poll(canvasBackground).toEqual([255,255,255]);

    await page.locator('.leaf').filter({hasText:'+ clk'}).dblclick();
    await page.locator('.leaf').filter({hasText:'+ data'}).dblclick();
    await expect(page.locator('.row')).toHaveCount(2);
    await expect(page.locator('#status')).toContainText('2 个信号');
    await expect(page.locator('.row').first().locator('.name')).toHaveCSS('color','rgb(24, 122, 56)');
    await clock.hover();await expect(clock).toHaveCSS('background-color','rgb(255, 255, 255)');await expect(clock).toHaveCSS('color','rgb(36, 36, 36)');
    await page.screenshot({path:'test-results/viewer-light.png'});
    await setTheme('vscode-dark',{'editor-background':'#202020','sideBar-background':'#252526','foreground':'#dddddd','input-background':'#333333','input-foreground':'#dddddd','charts-green':'#65dc8c','charts-blue':'#6fbfff','editorIndentGuide-background1':'#444444'});
    await expect(page.locator('body')).toHaveCSS('background-color','rgb(32, 32, 32)');await expect.poll(canvasBackground).toEqual([32,32,32]);await expect(page.locator('.row').first().locator('.name')).toHaveCSS('color','rgb(101, 220, 140)');
    await setTheme('vscode-high-contrast',{'editor-background':'#000000','foreground':'#ffffff','contrastBorder':'#ffffff','contrastActiveBorder':'#ffff00'});await expect(page.locator('#compactToolbar')).toHaveCSS('border-bottom-color','rgb(255, 255, 255)');await expect.poll(canvasBackground).toEqual([0,0,0]);
    await setTheme('vscode-light',light);await expect.poll(canvasBackground).toEqual([255,255,255]);

    await page.locator('[data-action="in"]').click();await expect(page.locator('#range')).not.toHaveText('0 → 50 × 1ns');
    await page.locator('[data-action="fit"]').click();
    const box=await page.locator('canvas').boundingBox();
    await page.mouse.click(box.x+box.width*.4,box.y+50);
    await page.keyboard.down('Shift');await page.mouse.click(box.x+box.width*.6,box.y+50);await page.keyboard.up('Shift');
    await expect(page.locator('#cursors')).toContainText('Δ:');
    await page.locator('#radix').selectOption('unsigned');await expect(page.locator('.row').nth(1).locator('.value')).toHaveText('42');
    await page.locator('.row').first().click();await page.locator('[data-action="next"]').click();await expect(page.locator('#cursorAInput')).toHaveValue('25');
    await clickTool(page,'[data-action="traceRecordedContext"]');
    await expect.poll(()=>[trace?.mode,trace?.tick]).toEqual(['recordedContext','25']);
    await clickTool(page,'[data-action="traceContinuations"]');
    await expect.poll(()=>[trace?.mode,trace?.tick,trace?.followContinuations]).toEqual(['context','25',true]);
    await clickTool(page,'[data-action="traceStaticContinuations"]');
    await expect.poll(()=>[trace?.mode,trace?.signal,trace?.followContinuations]).toEqual(['drivers','tb.dut.clk',true]);
    await clickTool(page,'[data-action="source"]');await expect.poll(()=>source?.name).toBe('clk');
    await page.screenshot({path:'test-results/viewer.png'});
    await clickTool(page,'[data-action="remove"]');await expect(page.locator('.row')).toHaveCount(1);
    await expect.poll(()=>state?.chosen?.length).toBe(1);
    await page.locator('#search').fill('nonexistent');await expect(page.locator('.leaf')).toHaveCount(0);
    await page.evaluate(() => {
      const send = (id, action, payload) =>
        window.dispatchEvent(new MessageEvent("message", { data: { type: "ui", id, action, payload } }));
      send(1, "window", { start: 0, end: 10 });
      send(2, "cursor", { time: 45, reveal: true });
    });
    await expect(page.locator('#cursorAInput')).toHaveValue('45');
    await expect(page.locator('#cursors')).not.toHaveClass(/offscreen/);
    expect(errors).toEqual([]);
  }finally{backend.dispose();}
});

test('real FSDB/KDB webview: attach, browse elaborated design and resolve selected wave',async({page})=>{
  test.skip(!process.env.WAVE_TEST_KDB,'Set WAVE_TEST_KDB for licensed NPI integration');
  const {KdbSession}=require('../dist/kdb');
  const wave=new Backend(path.resolve(__dirname,'../bin/wave-backend'));
  const kdb=new KdbSession(path.resolve(__dirname,'../bin/wave-backend'),process.env.VERDI_HOME);
  let resolved;
  await page.exposeFunction('bridge',async m=>{
    const send=msg=>page.evaluate(msg=>window.dispatchEvent(new MessageEvent('message',{data:msg})),msg);
    if(m.type==='ready')await send({type:'metadata',...await wave.request('open',{path:path.resolve(process.env.WAVE_TEST_KDB,'../waves.fsdb')}),title:'waves.fsdb',vide:'1.2.5'});
    else if(m.type==='query')await send({type:'data',request:m.request,result:await wave.request('query',{signals:m.signals,start:String(m.start),end:String(m.end),limit:20000})});
    else if(m.type==='search')await send({type:'searchResult',request:m.request,...await wave.request('search',{query:m.query,offset:m.offset,limit:m.limit})});
    else if(m.type==='attachKdb'){await kdb.open(process.env.WAVE_TEST_KDB);await send({type:'kdbAttached',path:kdb.path});await send({type:'kdbHierarchy',scope:'',children:await kdb.children()});}
    else if(m.type==='kdbChildren')await send({type:'kdbHierarchy',scope:m.scope,children:await kdb.children(m.scope)});
    else if(m.type==='source')resolved=await kdb.resolve(m.scope+'.'+m.name);
  });
  await page.addInitScript(()=>{window.acquireVsCodeApi=()=>({getState:()=>null,setState(){},postMessage:m=>window.bridge(m)});});
  await page.route('http://wave.test/**',async route=>{const name=new URL(route.request().url()).pathname.slice(1)||'index.html';if(!['index.html','wave.js','wave.css'].includes(name)){await route.abort();return;}let body=fs.readFileSync(path.resolve(__dirname,name.endsWith('.js')?'../dist/webview':'../media',name),'utf8');if(name==='index.html')body=body.replaceAll('{{csp}}','http://wave.test').replaceAll('{{nonce}}','testnonce').replace('{{css}}','/wave.css').replace('{{script}}','/wave.js');await route.fulfill({body,contentType:name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html'});});
  try{
    await page.goto('http://wave.test/');await expect(page.locator('#backend')).toContainText('native-fsdb');
    await clickTool(page,'[data-action="attachKdb"]');
    await expect(page.locator('#kdbTree')).toContainText('cv32e40p_mac_trace_tb');
    await page.locator('#kdbTree button').filter({hasText:'▸ cv32e40p_mac_trace_tb ·'}).click();await expect(page.locator('#kdbState')).toHaveText('cv32e40p_mac_trace_tb');
    await expect(page.locator('#kdbTree')).toContainText('dut');
    const full='cv32e40p_mac_trace_tb.dut.u_core.u_core.core_i.clk_i';
    await page.locator('#search').fill(full);await expect(page.locator('.leaf')).toHaveCount(1);await page.locator('.leaf').dblclick();
    await expect(page.locator('.row')).toHaveCount(1);await expect(page.locator('#status')).toContainText('1 个信号');
    await clickTool(page,'[data-action="source"]');await expect.poll(()=>resolved?.line).toBe(45);expect(resolved.fullname).toBe(full);
    await page.screenshot({path:'test-results/native-kdb-viewer.png'});
  }finally{wave.dispose();kdb.dispose();}
});

test("u64 cursor ticks keep distinct values, markers and trace requests after project restore", async ({ page }, testInfo) => {
  const { createWaveEditorQueries } = require("../dist/wave-editor-queries");
  const { editWaveView } = require("../dist/wave-view-tools");
  const { readClip } = require("../dist/wave-clip");
  const { restoreView } = require("../dist/view-state");
  const ticks = ["9007199254740992", "9007199254740993", "9007199254740994"];
  const filename = process.env.WAVE_TEST_U64_CURSOR || testInfo.outputPath("cursor.vcd");
  if (!process.env.WAVE_TEST_U64_CURSOR) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, [
      '$timescale 1ps $end', '$scope module u64_tick_tb $end', '$var wire 1 ! q $end',
      '$upscope $end', '$enddefinitions $end', '#0', '0!', '#9007199254740991',
      '1!', '#' + ticks[0], '0!', '#' + ticks[1], '1!', '#' + ticks[2], '0!',
    ].join("\n") + "\n");
  }
  const fsdb = filename.endsWith(".fsdb");
  const backend = new Backend(path.resolve(__dirname, fsdb ? "../bin/wave-backend" : "../bin/wave-backend-independent"), {
    useVerdiLibraries: fsdb,
  });
  const requests = new Map();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let sequence = 0;
  let rtlCursor, trace;
  try {
    const meta = await backend.request("open", { path: filename });
    const surface = {
      async postMessage(data) {
        await page.evaluate(data =>
          window.dispatchEvent(new MessageEvent("message", { data })), data);
        return true;
      },
    };
    const view = {
      backend, meta,
      async ui(action, payload) {
        const id = ++sequence;
        const response = new Promise((resolve, reject) => requests.set(id, { resolve, reject }));
        await surface.postMessage({ type: "ui", action, payload, id });
        return response;
      },
    };
    const receive = createWaveEditorQueries(view, { get: () => 20000 }, () => {});
    await page.exposeFunction("bridge", async message => {
      if (message.type === "ready")
        return surface.postMessage({ type: "metadata", ...meta, title: "cursor.vcd" });
      if (message.type === "rtlCursor") rtlCursor = message.tick;
      if (message.type === "rtlTrace") trace = message;
      if (message.type === "uiResult") {
        const response = requests.get(message.id);
        requests.delete(message.id);
        if (message.error) response.reject(new Error(message.error));
        else response.resolve(message.result);
      }
      await receive(backend, surface, message);
    });
    await page.addInitScript(() => {
      window.acquireVsCodeApi = () => ({ getState: () => null, setState() {}, postMessage: window.bridge });
    });
    await page.route("http://wave.test/**", async route => {
      const file = new URL(route.request().url()).pathname.slice(1) || "index.html";
      const contentType = { "index.html": "text/html", "wave.js": "text/javascript", "wave.css": "text/css" }[file];
      if (!contentType) return route.abort();
      let body = fs.readFileSync(path.resolve(__dirname, file.endsWith(".js") ? "../dist/webview" : "../media", file), "utf8");
      if (file === "index.html")
        body = body.replaceAll("{{csp}}", "http://wave.test").replaceAll("{{nonce}}", "testnonce")
          .replace("{{css}}", "/wave.css").replace("{{script}}", "/wave.js");
      await route.fulfill({ body, contentType });
    });
    await page.goto("http://wave.test/");
    await expect(page.locator("#backend")).toContainText(meta.backend);
    const operation = new AbortController().signal;
    const edit = (action, args) => editWaveView(view, { action, ...args }, operation);
    const input = page.locator("#cursorAInput");
    const row = page.locator(".row .value");
    await edit("add", { signals: ["u64_tick_tb.q"] });
    await edit("window", { start: ticks[0], end: ticks[2] });
    await expect(page.locator("#range")).toContainText(ticks[0] + " → " + ticks[2]);
    const canvas = page.locator("#canvas");
    const bounds = await canvas.boundingBox();
    await canvas.click({ position: { x: bounds.width / 2, y: 45 } });
    await expect(input).toHaveValue(ticks[1]);
    await expect(row).toHaveText("1");
    for (const [index, tick] of ticks.entries()) {
      await input.fill(tick);
      await input.press("Tab");
      await expect(input).toHaveValue(tick);
      await expect(row).toHaveText(index === 1 ? "1" : "0");
      await expect.poll(() => rtlCursor).toBe(tick);
    }
    const cursorB = page.locator("#cursorBInput");
    await cursorB.fill(ticks[0]);
    await cursorB.press("Tab");
    await edit("cursor", { tick: ticks[1] });
    await edit("marker", { name: "even", tick: ticks[0] });
    await expect(page.locator("#cursorBInput")).toHaveValue(ticks[0]);
    await expect(page.locator("#cursors")).toContainText("Δ: 1");
    await clickTool(page, '[data-action="traceRecordedContext"]');
    await expect.poll(() => trace?.tick).toBe(ticks[1]);
    const state = JSON.parse(JSON.stringify(await view.ui("snapshot")));
    expect([state.start, state.end]).toEqual([ticks[0], ticks[2]]);
    expect([state.cursorA, state.cursorB, state.markers[0]]).toEqual([
      ticks[1], ticks[0], { name: "even", time: ticks[0] },
    ]);
    const clip = await readClip(
      { backend, meta, filename }, await view.ui("clipContext"), { range: "cursors" }, false,
    );
    expect([clip.start, clip.end, clip.traces[0].events]).toEqual([
      ticks[0], ticks[1], [[ticks[0], "0"], [ticks[1], "1"]],
    ]);
    await edit("cursor", { tick: ticks[2] });
    await edit("window", { start: "9007199254740991", end: ticks[1] });
    await view.ui("restoreView", await restoreView(backend, state, meta));
    await expect(page.locator("#range")).toContainText(ticks[0] + " → " + ticks[2]);
    await expect(input).toHaveValue(ticks[1]);
    await expect(row).toHaveText("1");
    await clickTool(page, '[data-action="between"]');
    await expect(page.locator("#range")).toContainText(ticks[0] + " → " + ticks[1]);
    expect(errors).toEqual([]);
  } finally {
    backend.dispose();
  }
});
