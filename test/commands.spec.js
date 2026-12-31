// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const {projectFile}=require('./fixtures');
async function clickTool(page,selector){const target=page.locator(selector),parent=target.locator('xpath=ancestor::details[contains(@class,"toolMenu")]');if(await parent.count()&&!await parent.evaluate(e=>e.open)){await parent.locator('summary').click();}await target.click();}
const {test,expect}=require('@playwright/test');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {Backend}=require('../dist/backend');const {TclRunner}=require('../dist/tcl');const {WaveCommands,quote}=require('../dist/commands');const {KdbSession}=require('../dist/kdb');
async function setup(page,filename,kdbPath,decoderConfig,options={}){
  const backend=new Backend(path.resolve(__dirname,options.independent?'../bin/wave-backend-independent':'../bin/wave-backend'));const pending=new Map();let sequence=0,queryDelay=0;const logs=[],queries=[],catalogRequests=[],decoderRequests=[],rtlRequests=[],mathRequests=[],consoleRequests=[];
  let deliveredQueries = 0;
  const ongoingQueries = new Set();
  const viewer={backend,uri:{fsPath:filename},meta:await backend.request('open',{path:filename})};
  const send=m=>page.evaluate(m=>window.dispatchEvent(new MessageEvent('message',{data:m})),m);
  viewer.ui=(action,payload)=>new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});send({type:'ui',id,action,payload}).catch(reject);});
  if(kdbPath){viewer.kdb=new KdbSession(path.resolve(__dirname,'../bin/wave-backend'),process.env.VERDI_HOME);await viewer.kdb.open(kdbPath);}
  const engine=new WaveCommands({getViewer:()=>viewer,open:async file=>{if(path.resolve(file)!==filename)throw Error('Unexpected test open');},scope:async name=>{await send({type:'kdbHierarchy',scope:name,children:await viewer.kdb.children(name)});}});
  const runner=new TclRunner((name,args,dir)=>{viewer.scriptDirectory=dir;return engine.execute(name,args);},{log:text=>logs.push(text)});
  const decoderEditor = options.transactionService && require('../dist/wave-editor-decoders').createWaveEditorDecoders({}, viewer, {
    decodeWindow: async (viewer, instance, start, end, signal) => {
      const {decoderRegistry} = require('../dist/decoder-runtime/registry');
      const {DecoderScheduler} = require('../dist/decoder-runtime/scheduler');
      return require('../dist/wave-decoder-service').decodeWaveWindow(viewer, new DecoderScheduler(''), await decoderRegistry([]), instance, start, end, signal);
    },
  });
  await page.exposeFunction('bridge',async m=>{
    if (decoderEditor && ['queryWaveDecoder','cancelWaveDecoder','revealTlulHandshake'].includes(m.type))
      return decoderEditor.receive({postMessage:send},m);
    if(m.type==='waveMath')mathRequests.push(m);
    if(m.type==='showTclConsole')consoleRequests.push(m);
    if(['rtlTrace','rtlSchematic','rtlModuleSchematic','rtlTraceSchematic','rtlReportPath','simulationBreakpoint','runProjectBreakpoints'].includes(m.type))rtlRequests.push(m);
    if(m.type==='ready'){await send({type:'metadata',...viewer.meta,title:path.basename(filename),vide:'1.2.5'});}
    else if(m.type==='queryWaveDecoder'){decoderRequests.push(m);}
    else if (m.type === 'measureWave') {
      const {measureWave} = require('../dist/wave-measurements');
      try {
        const rows = await measureWave(backend, viewer.meta, m.operation, m.signals, m.start, m.end, m.reverse);
        await send({type:'waveMeasurement', request:m.request, rows});
      } catch (error) {
        await send({type:'waveMeasurement', request:m.request, error:error.message});
      }
    }

    else if(m.type==='decoderCatalog'){
      const {loadDecoderCatalog}=require('../dist/decoder-config');
      await send({type:'decoderCatalog',...await loadDecoderCatalog(decoderConfig),workspaceAvailable:!!decoderConfig});
    }
    else if(m.type==='saveDecoderProfile'){
      const {saveDecoderProfile}=require('../dist/decoder-config');
      try {
        const profile=await saveDecoderProfile(decoderConfig,m.group,m.original,m.edited);
        await send({type:'decoderProfileSaved',request:m.request,profile});
      } catch(error) {
        await send({type:'decoderProfileSaved',request:m.request,error:error.message});
      }
    }
    else if(m.type==='uiResult'){const p=pending.get(m.id);if(p){pending.delete(m.id);if(m.error)p.reject(new Error(m.error));else p.resolve(m.result);}}
    else if (m.type === 'query') {
      queries.push(m);
      const query = (async () => {
        if (queryDelay) await new Promise((resolve) => setTimeout(resolve, queryDelay));
        const result = await backend.request('query', {
          signals: m.signals, start: String(m.start), end: String(m.end),
          limit: m.limit || options.queryLimit || 20000,
        });
        await send({type: 'data', request: m.request, result});
        deliveredQueries++;
      })();
      ongoingQueries.add(query);
      try { await query; } finally { ongoingQueries.delete(query); }
    }
    else if (m.type === 'overview') {
      try {
        const result = await backend.request('overview', {
          name: m.signal, start: String(m.start), end: String(m.end), bins: m.bins,
        });
        await send({ type: 'overview', request: m.request, result });
      } catch (error) {
        await send({ type: 'overview', request: m.request, error: String(error) });
      }
    }
    else if(m.type==='defineVirtual')await send({type:'virtualCreated',...await backend.request('defineVirtual',{definition:m.definition,name:m.name})});
    else if(m.type==='search'){catalogRequests.push(m);await send({type:'searchResult',request:m.request,...await backend.request('search',{query:m.query,offset:m.offset,limit:m.limit})});}
    else if(m.type==='scopeSignals')await send({type:'scopeSignals',request:m.request,...await backend.request('scopeSignals',{query:m.scope,offset:m.offset,limit:512})});
    else if(m.type==='executeTcl'){try{const result=await runner.run(m.script,path.dirname(filename));await send({type:'commandLog',text:result||'OK'});}catch(e){await send({type:'commandLog',text:'ERROR: '+e.message});}}
  });
  await page.addInitScript(() => {
    window.acquireVsCodeApi = () => ({
      getState: () => JSON.parse(sessionStorage.getItem('waveState') || 'null'),
      setState(state) {
        window.__savedWaveState = state;
        sessionStorage.setItem('waveState', JSON.stringify(state));
      },
      postMessage: message => window.bridge(message),
    });
  });
  await page.route('http://wave.test/**',async route=>{const name=new URL(route.request().url()).pathname.slice(1)||'index.html';if(!['index.html','wave.js','wave.css'].includes(name)){await route.abort();return;}let body=fs.readFileSync(path.resolve(__dirname,name.endsWith('.js')?'../dist/webview':'../media',name),'utf8');if(name==='index.html')body=body.replaceAll('{{csp}}','http://wave.test').replaceAll('{{nonce}}','testnonce').replace('{{css}}','/wave.css').replace('{{script}}','/wave.js');await route.fulfill({body,contentType:name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html'});});
  await page.goto('http://wave.test/');await expect(page.locator('#backend')).toContainText(viewer.meta.backend);
  return {viewer,send,logs,queries,catalogRequests,decoderRequests,rtlRequests,mathRequests,consoleRequests,running:()=>!!runner.pending,setQueryDelay(ms){queryDelay=ms;},run:(script,directory)=>runner.run(script,directory||path.dirname(filename)),dispose(){runner.dispose();backend.dispose();viewer.kdb?.dispose();},
    get deliveredQueries() { return deliveredQueries; },
    async awaitWaveQueries() {
      while (ongoingQueries.size) await Promise.all(ongoingQueries);
    },
  };
}

test('wave toolbar fits two rows in a narrow editor and remembers the layout', async ({page}) => {
  await page.setViewportSize({width: 560, height: 700});
  const env = await setup(page, path.resolve(__dirname, '../examples/demo.vcd'));
  try {
    // VS Code injects this rule before the webview's own stylesheet.
    await page.evaluate(() => {
      document.styleSheets[0].insertRule('body { margin: 0; padding: 0 20px; }', 0);
    });
    for (const selector of ['#compactToolbar', 'main']) {
      const bounds = await page.locator(selector).boundingBox();
      expect(bounds.x).toBe(0);
      expect(bounds.width).toBe(560);
    }
    const toolbar = page.locator('#compactToolbar');
    const toggle = page.getByRole('button', {name: '双行工具栏'});
    const fit = page.locator('[data-action="fit"]');
    const search = page.locator('#findSignal');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    const oneRow = (await toolbar.boundingBox()).height;

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect((await toolbar.boundingBox()).height).toBeGreaterThan(oneRow);
    expect((await search.boundingBox()).y).toBeGreaterThan((await fit.boundingBox()).y);
    const fits = await toolbar.locator('.toolbarRow').evaluateAll(
      rows => rows.every(row => row.scrollWidth <= row.clientWidth + 1),
    );
    expect(fits).toBe(true);

    await search.fill('clk');
    await page.locator('#toggleFilter').click();
    await expect(page.locator('#filterSignals')).toBeVisible();
    await page.locator('#markerMenu > summary').click();
    await expect(page.locator('#manageMarkers')).toBeVisible();

    await expect.poll(() => page.evaluate(() => window.__savedWaveState?.toolbarRows)).toBe(2);
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');

    await page.setViewportSize({width: 390, height: 700});
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect((await toolbar.boundingBox()).height).toBeLessThan(oneRow + 5);
  } finally {
    env.dispose();
  }
});

test('real Tcl and wave UI: groups, units, values, markers, transition, export/replay, errors',async({page})=>{
  const env=await setup(page,path.resolve(__dirname,'../examples/demo.vcd'));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-save-test-'));
  try{
    await clickTool(page,'[data-action="showTclConsole"]');
    await expect.poll(()=>env.consoleRequests).toEqual([{type:'showTclConsole'}]);
    await page.locator('#console > summary').click();
    await page.locator('#commandInput').fill('set w [wvCreateWindow]; foreach s {clk data[7:0]} {wvAddSignal -win $w -group [list MAC [list /tb/dut/$s]]}; wvSetCursor 20; wvSetMarker -name EX 30');
    await page.locator('#commandForm button').click();await expect(page.locator('.row')).toHaveCount(2);await expect(page.locator('#commandLog')).not.toContainText('ERROR');
    await expect(page.locator('.row .group').first()).toHaveText('MAC');await expect.poll(()=>env.running()).toBe(false);
    expect(await env.run('wvGetSigValueByTime {/tb/dut/data[7:0]} -time 20 -format Hex')).toBe('2a');
    expect(await env.run('wvSetWindowTimeUnit 0.001 us; wvGetWindowTimeUnit')).toBe('0.001 us');
    await env.run('wvSetRadix -format Dec {/tb/dut/data[7:0]}; wvSelectSignal /tb/dut/clk');
    expect(await env.run('wvSearchNext')).toBe('1 25');
    await env.run('wvSetWindowTimeUnit 10 ns; wvSetCursor 2');await expect(page.locator('#cursorAInput')).toHaveValue('2');expect(await env.run('wvGetSigValueByTime {/tb/dut/data[7:0]} -time 2')).toBe('2a');await env.run('wvSetWindowTimeUnit 1 ns; wvSetCursor 25');
    await env.run('wvZoomCursorMarker');await expect(page.locator('#range')).toContainText('25');
    const saved=path.join(dir,'saved.tcl');await env.run('wvSaveSignal '+quote(saved));expect(fs.readFileSync(saved,'utf8')).toContain('wvAddSignal -group');
    await env.run('wvDeleteSignal /tb/dut/clk {/tb/dut/data[7:0]}');await expect(page.locator('.row')).toHaveCount(0);
    await env.run('wvRestoreSignal '+quote(saved));await expect(page.locator('.row')).toHaveCount(2);await expect(page.locator('.row .group').first()).toHaveText('MAC');
    await expect(page.locator('#cursorAInput')).toHaveValue('25');
    await expect(env.run('wvRestoreSignal '+quote(path.join(dir,'missing.tcl')))).rejects.toThrow('Signal script not found');await expect(page.locator('.row')).toHaveCount(2);
    await expect(env.run('wvSaveSignal '+quote(path.join(dir,'native.sav')))).rejects.toThrow('Native Verdi .sav');expect(fs.existsSync(path.join(dir,'native.sav'))).toBe(false);
    await page.locator('#commandInput').fill('wvUnsupportedFeature');await page.locator('#commandForm button').click();await expect(page.locator('#commandLog')).toContainText('Unsupported Verdi/nWave command');
  }finally{env.dispose();fs.rmSync(dir,{recursive:true,force:true});}
});
test('existing MAC Tcl script runs against native FSDB and KDB',{timeout:120000},async({page})=>{
  test.skip(!process.env.WAVE_TEST_KDB,'Set WAVE_TEST_KDB for real Verdi script compatibility');
  const run=fs.realpathSync(path.resolve(process.env.WAVE_TEST_KDB,'..'));
  const env=await setup(page,path.join(run,'waves.fsdb'),process.env.WAVE_TEST_KDB);
  try{
    const result=await env.run('set ::env(CV32E40P_MAC_RUN_DIR) '+quote(run)+'; source '+quote(projectFile('doc/cv32e40p_mac_trace/verdi_cv32e40p_mac.tcl')),run);
    expect(env.logs.join('\n')).toContain('MAC_VERDI_READY');expect(env.logs.join('\n')).toContain('WAVE_CHECK');expect(result).toBe('');
    const count=Number(/MAC_VERDI_READY: (\d+) signals/.exec(env.logs.join('\n'))[1]);await expect(page.locator('#tracks')).toHaveAttribute('data-total',String(count));expect(await page.locator('.row').count()).toBeLessThanOrEqual(count);
    await expect(page.locator('#kdbState')).toContainText('mult_i');
    await expect(page.locator('#status')).toContainText(count+' 个信号',{timeout:30000});
    await page.screenshot({path:'test-results/nwave-mac-script.png'});
  }finally{env.dispose();}
});

test('10000 signals: viewport DOM/canvas/query bounds, scroll alignment, Rust cache reuse and paged catalogue',async({page})=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-virtual-test-')),file=path.join(dir,'many.vcd');
  let vcd='$timescale 1 ns $end\n$scope module top $end\n';
  for(let i=0;i<10000;i++)vcd+=`$var wire 8 v${i} sig_${i} [7:0] $end\n`;
  vcd+='$upscope $end\n$enddefinitions $end\n#0\n';for(let i=0;i<10000;i++)vcd+=`b${(i%256).toString(2)} v${i}\n`;
  vcd+='#50\n';for(let i=0;i<10000;i++)vcd+=`b${((i+1)%256).toString(2)} v${i}\n`;vcd+='#100\n';fs.writeFileSync(file,vcd);
  const env=await setup(page,file);
  try{
    const all=[];for(let offset=0;offset<10000;offset+=1500)all.push(...(await env.viewer.backend.request('search',{query:'',offset,limit:1500})).signals);
    await env.viewer.ui('addSignals',{signals:all});await expect(page.locator('#tracks')).toHaveAttribute('data-total','10000');
    await expect(page.locator('.row[data-index="0"] .value')).toHaveText('00');
    expect(await page.locator('.row').count()).toBeLessThan(50);
    const sizes=await page.evaluate(()=>({canvas:document.querySelector('canvas').clientHeight,viewport:document.querySelector('#tracks').clientHeight,extent:document.querySelector('#tracks').scrollHeight}));
    expect(sizes.canvas).toBeLessThanOrEqual(sizes.viewport+1);expect(sizes.extent).toBeGreaterThan(300000);
    expect(env.queries.every(q=>q.signals.length<=64)).toBe(true);expect(env.queries[0].signals.length).toBeLessThan(50);expect(env.queries.flatMap(q=>q.signals)).not.toContain('v9999');
    const firstPrefetched = Number(await page.locator('.row').last().getAttribute('data-index')) + 1;
    await expect.poll(() => env.queries.some(q => q.signals.includes('v' + firstPrefetched))).toBe(true);
    await env.viewer.backend.request('cacheStats');
    env.setQueryDelay(1000);
    await page.locator('#tracks').evaluate(e => { e.scrollTop = 6 * 32; });
    await expect(page.locator(`.row[data-index="${firstPrefetched}"] .value`)).toHaveText(
      firstPrefetched.toString(16).padStart(2, '0').toUpperCase(), {timeout: 500},
    );
    env.setQueryDelay(0);
    await page.locator('#tracks').evaluate(e=>{e.scrollTop=e.scrollHeight;});
    await expect(page.locator('.row[data-index="9999"] .value')).toHaveText('0F');
    const prefetchedAbove = Number(await page.locator('.row').first().getAttribute('data-index')) - 1;
    await expect.poll(() => env.queries.some(q => q.signals.includes('v' + prefetchedAbove))).toBe(true);
    const before=await env.viewer.backend.request('cacheStats');
    await page.locator('#tracks').evaluate(e=>{e.scrollTop=0;});await expect(page.locator('.row[data-index="0"] .value')).toHaveText('00');
    const after=await env.viewer.backend.request('cacheStats');expect(after.hits).toBeGreaterThan(before.hits);expect(after.reads).toBe(before.reads);expect(after.bytes).toBeLessThanOrEqual(after.budget);fs.mkdirSync('test-results',{recursive:true});fs.writeFileSync('test-results/virtual-metrics.json',JSON.stringify({selected:10000,initialRows:await page.locator('.row').count(),...sizes,readsBeforeReturn:before.reads,readsAfterReturn:after.reads,hitsAfterReturn:after.hits,cacheBytes:after.bytes,cacheBudget:after.budget},null,2));
    // A request for an old viewport/window must not populate the latest viewport.
    await env.run('wvZoom 0 40');await expect(page.locator('.row[data-index="0"] .value')).toHaveText('00');
    env.setQueryDelay(200);await page.locator('#tracks').evaluate(e=>{e.scrollTop=120000;});
    await expect.poll(()=>env.queries.some(q=>q.signals.includes('v3750'))).toBe(true);
    await env.run('wvZoom 60 100; wvSetCursor 75');await page.locator('#tracks').evaluate(e=>{e.scrollTop=e.scrollHeight;});
    await expect(page.locator('.row[data-index="9999"] .value')).toHaveText('10');env.setQueryDelay(0);
    // More than 64 visible rows are split into transport batches, not rejected.
    await page.setViewportSize({width:1440,height:3000});await page.locator('#tracks').evaluate(e=>{e.scrollTop=0;});
    await expect(page.locator('.row[data-index="60"] .value')).toHaveText('3D');expect(env.queries.some(q=>q.signals.length===64)).toBe(true);expect(env.queries.every(q=>q.signals.length<=64)).toBe(true);
    await page.setViewportSize({width:1440,height:850});
    await page.locator('#catalogAll').click();await expect(page.locator('#count')).toContainText('10000 个匹配信号');
    await page.locator('#tree').evaluate(e=>{e.scrollTop=e.scrollHeight;});
    await expect(page.locator('.leaf').filter({hasText:'top.sig_9999[7:0]'})).toHaveCount(1);
    expect(await page.locator('.leaf').count()).toBeLessThan(60);expect(env.catalogRequests.some(r=>r.offset>1500)).toBe(true);
    const scrollBefore=await page.locator('#tracks').evaluate(e=>e.scrollTop),windowBefore=await env.viewer.ui('snapshot'),canvasBox=await page.locator('canvas').boundingBox();await page.mouse.move(canvasBox.x+80,canvasBox.y+100);await page.mouse.wheel(0,120);await expect.poll(()=>page.locator('#tracks').evaluate(e=>e.scrollTop)).toBeGreaterThan(scrollBefore);const windowAfter=await env.viewer.ui('snapshot');expect(windowAfter.start).toBe(windowBefore.start);expect(windowAfter.end).toBe(windowBefore.end);
    await page.screenshot({path:'test-results/virtual-10000.png'});
  }finally{env.dispose();fs.rmSync(dir,{recursive:true,force:true});}
});

test('large waveform interaction benchmark', async ({browser}) => {
  test.setTimeout(180000);
  const filename = process.env.WAVE_TEST_BENCHMARK;
  test.skip(!filename, 'Set WAVE_TEST_BENCHMARK to a waveform file');
  const rowCount = Number(process.env.WAVE_TEST_BENCHMARK_ROWS ?? 20);
  const query = process.env.WAVE_TEST_BENCHMARK_QUERY ?? 'clk';
  const steps = Number(process.env.WAVE_TEST_BENCHMARK_STEPS ?? 8);
  const samples = [];
  const quantiles = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const percentile = (p) => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(2));
    return {p50: percentile(0.5), p95: percentile(0.95), n: values.length};
  };
  const peakKiB = (pid) => process.platform === 'linux'
    ? Number(/^VmHWM:\s+(\d+)/m.exec(fs.readFileSync('/proc/' + pid + '/status', 'utf8'))?.[1]) || null
    : null;
  for (let fresh = 0; fresh < 3; fresh++) {
    const page = await browser.newPage({viewport: {width: 1600, height: 1000}});
    const openedAt = performance.now();
    const env = await setup(page, filename, undefined, undefined, {
      independent: process.env.WAVE_TEST_BENCHMARK_BACKEND === 'independent',
    });
    try {
      const frame = () => page.evaluate(() => new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const timing = async (action) => {
        const start = performance.now();
        await action();
        await frame();
        return performance.now() - start;
      };
      const {signals} = await env.viewer.backend.request('search', {query, offset: 0, limit: rowCount});
      const rows = signals.filter((signal) => signal.supported);
      expect(rows.length).toBeGreaterThan(0);
      const lo = Number(env.viewer.meta.start);
      const hi = Number(env.viewer.meta.end);
      expect(Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && hi - lo >= 100).toBe(true);
      const firstQuery = env.deliveredQueries;
      await env.viewer.ui('window', {start: lo, end: lo + Math.max(1, Math.floor((hi - lo) / 200))});
      await env.viewer.ui('addSignals', {signals: rows});
      await expect.poll(
        () => env.deliveredQueries,
        {timeout: 35000, message: 'Paint first viewport samples for ' + rows.map((row) => row.id).join(', ')},
      ).toBeGreaterThan(firstQuery);
      await expect(page.locator('.row').first()).toBeVisible();
      await frame();
      const firstInteractiveMs = performance.now() - openedAt;
      const results = {search: [], cursor: [], pan: [], zoom: []};
      for (let step = 0; step < steps; step++) {
        const left = lo + Math.floor((hi - lo) * (step % 6) / 16);
        const width = Math.max(4, Math.floor((hi - lo) / (step % 2 ? 400 : 200)));
        results.search.push(await timing(async () => {
          const result = await env.viewer.backend.request('search', {query, offset: 0, limit: rowCount});
          expect(result.signals.length).toBeGreaterThan(0);
        }));
        results.cursor.push(await timing(async () => {
          const cursor = left + width + 1;
          await env.viewer.ui('cursor', {time: cursor});
          expect((await env.viewer.ui('snapshot')).cursorA).toBe(cursor);
          await frame();
          await env.awaitWaveQueries();
        }));
        for (const [kind, start, end] of [
          ['pan', left, left + width],
          ['zoom', left, left + Math.floor(width / 4)],
        ]) {
          results[kind].push(await timing(async () => {
            await env.viewer.ui('window', {start, end});
            // Wait for the query and response when the viewport misses its cache.
            await frame();
            await env.awaitWaveQueries();
          }));
        }
      }
      samples.push({
        firstInteractiveMs, backend: env.viewer.meta.backend, rows: rows.length,
        backendPeakKiB: peakKiB(env.viewer.backend.child.pid),
        playwrightHostPeakKiB: peakKiB(process.pid),
        results,
      });
    } finally {
      env.dispose();
      await page.close();
    }
  }
  const timings = Object.fromEntries(Object.keys(samples[0].results).map((key) => [
    key, quantiles(samples.flatMap((sample) => sample.results[key])),
  ]));
  const report = {
    filename, sizeBytes: fs.statSync(filename).size, query, timings,
    firstInteractive: quantiles(samples.map((sample) => sample.firstInteractiveMs)),
    cache: 'Fresh waveform backend per page. Interaction samples reuse the loaded backend. OS file cache is uncontrolled.',
    samples: samples.map(({results, ...sample}) => sample),
  };
  console.log(JSON.stringify(report, null, 2));
  await test.info().attach('waveform-benchmark', {body: JSON.stringify(report, null, 2), contentType: 'application/json'});
});

test('VCS UVM records open the matching source record and decoded waveform row', async ({page}) => {
  const fixture = process.env.WAVE_TEST_VCS_UVM_TRANSACTIONS;
  test.skip(!fixture, 'Set WAVE_TEST_VCS_UVM_TRANSACTIONS to the VCS UVM transaction run');
  const {spawnSync} = require('node:child_process');
  const {transactionTable} = require('../dist/wave-transaction-table');
  const channel = 'vcs_uvm_transactions_tb.link.';
  const query = {
    decoderId: 'opentitan.tlul',
    bindings: {clk: channel + 'clk', rst_n: channel + 'rst_n', h2d: channel + 'h2d[108:0]', d2h: channel + 'd2h[65:0]'},
    start: '0', end: '9',
    verificationPath: 'verification.jsonl',
    verificationFields: {source_id: 'source', address: 'address'},
  };
  const calls = [['wave_open', {path: 'transactions.vcd'}], ['wave_decoder_query', query]];
  const input = calls.map(([name, args], id) =>
    JSON.stringify({id, jsonrpc: '2.0', method: 'tools/call', params: {name, arguments: args}}),
  ).join('\n') + '\n';
  const output = spawnSync(process.execPath, [path.resolve(__dirname, '../dist/mcp-headless.js'), fixture], {
    input, encoding: 'utf8', timeout: 15000,
  });
  expect(output.status).toBe(0);
  const reply = JSON.parse(output.stdout.trim().split('\n')[1]);
  expect(reply.result.isError).toBeUndefined();
  const result = JSON.parse(reply.result.content[0].text);
  const messages = [];
  await page.exposeFunction('sendToHost', message => messages.push(message));
  await page.addInitScript(() => {
    window.acquireVsCodeApi = () => ({postMessage: message => window.sendToHost(message)});
  });
  await page.route('http://wave.test/transactions', route => route.fulfill({
    contentType: 'text/html', body: transactionTable('TL-UL', result),
  }));
  await page.goto('http://wave.test/transactions');
  const row = page.locator('tbody tr');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('request_sequence');
  await expect(row).toContainText('1073750016');
  await expect.poll(() => messages).toEqual([{channels: 0}]);
  await page.evaluate(points => window.postMessage({row: 0, points}), result.transactions[0].points);
  await page.locator('#events').getByRole('button', {name: /7$/}).click();
  await row.getByRole('button', {name: 'driver · request_sequence · transfer'}).click();
  await row.getByRole('button', {name: '5', exact: true}).click();
  await expect.poll(() => messages).toEqual([{channels: 0}, {row: 0, point: 1}, {record: 1}, {row: 0}]);
});

test('million-signal native FSDB catalogue: compressed scrollbar reaches the final declaration',{timeout:120000},async({page})=>{
  test.skip(!process.env.WAVE_TEST_LARGE_FSDB,'Set WAVE_TEST_LARGE_FSDB for large native catalogue integration');
  const env=await setup(page,process.env.WAVE_TEST_LARGE_FSDB);
  try{
    const total=env.viewer.meta.total;expect(total).toBeGreaterThan(1000000);
    const expected=(await env.viewer.backend.request('search',{query:'',offset:total-1,limit:1})).signals[0];
    await page.locator('#catalogAll').click();await expect(page.locator('#count')).toContainText(total+' 个匹配信号');
    await page.locator('#tree').evaluate(e=>{e.scrollTop=e.scrollHeight;});
    await expect(page.locator('.leaf').filter({hasText:expected.scope+'.'+expected.name})).toHaveCount(1);
    expect(await page.locator('.leaf').count()).toBeLessThan(60);expect(env.catalogRequests.some(r=>r.offset>1000000)).toBe(true);
    await page.screenshot({path:'test-results/million-catalogue.png'});
  }finally{env.dispose();}
});

test('previous full-chip FPU trace: original view script and matching KDB',{timeout:120000},async({page})=>{
  test.setTimeout(120000);test.skip(!process.env.WAVE_TEST_FPU_RUN,'Set WAVE_TEST_FPU_RUN for the previous full-chip FPU trace');
  const run=fs.realpathSync(process.env.WAVE_TEST_FPU_RUN),manifest=JSON.parse(fs.readFileSync(path.join(run,'trace_manifest.json'),'utf8'));
  const workspaceFile=projectFile('doc/cv32e40p_fpu_trace/fpu-wave-workbench.code-workspace');
  const workspace=JSON.parse(fs.readFileSync(workspaceFile,'utf8')),workspaceRoot=path.resolve(path.dirname(workspaceFile),workspace.folders[0].path);
  const configuredFile=path.resolve(workspaceRoot,workspace.settings['waveWorkbench.defaultWaveform']);expect(fs.realpathSync(configuredFile)).toBe(path.join(run,'fpu_soc.fsdb'));expect(workspace.settings['waveWorkbench.kdbPath']).toBe(manifest.kdb);
  const env=await setup(page,configuredFile,workspace.settings['waveWorkbench.kdbPath']);
  try{
    await env.run('source '+quote(projectFile('doc/cv32e40p_fpu_trace/wave_workbench_fpu.tcl')),run);
    expect(env.logs.join('\n')).toContain('FPU_VERDI_READY');
    const snapshot=await env.viewer.ui('snapshot');expect(snapshot.chosen.length).toBeGreaterThanOrEqual(100);expect(snapshot.cursorA).toBe(3707211701);
    const component='tb.dut.top_earlgrey.u_cv32e40p_dsp.u_core.u_core.fpu_gen.fp_wrapper_i.i_fpnew_bulk';
    const location=await env.viewer.kdb.resolve(component);expect(fs.existsSync(location.definitionFile)).toBe(true);
    expect(location.definitionFile).toContain('fpnew_top.sv');
    await expect(page.locator('#status')).toContainText(snapshot.chosen.length+' 个信号',{timeout:30000});
    await page.screenshot({path:'test-results/fpu-fdiv-view.png'});
  }finally{env.dispose();}
});

test('Verdi-style workflow: scoped signals, drag add, multiselect, context group, folding, cursor inputs, wheel and box zoom',async({page})=>{
  const env=await setup(page,path.resolve(__dirname,'../examples/demo.vcd'));
  try{
    await page.locator('#treeViewport .scope[title="tb.dut"]').click({position:{x:90,y:12}});
    await expect(page.locator('#scopeTitle')).toContainText('tb.dut');await expect(page.locator('.scopeSignal')).toHaveCount(4);
    await page.locator('.scopeSignal').filter({hasText:'clk'}).dblclick();await expect(page.locator('.row')).toHaveCount(1);
    await page.locator('.scopeSignal').filter({hasText:'data'}).dragTo(page.locator('canvas'));await expect(page.locator('.row')).toHaveCount(2);
    await page.locator('.scopeSignal').filter({hasText:'valid'}).dblclick();await expect(page.locator('.row')).toHaveCount(3);
    await page.locator('.row').nth(0).click();await page.locator('.row').nth(1).click({modifiers:['Control']});await expect(page.locator('.row.active')).toHaveCount(2);
    await page.locator('.row').first().click({button:'right'});await page.getByRole('menuitem',{name:'添加到分组…'}).click();await page.getByRole('textbox',{name:'分组名称'}).fill('GROUP1');await page.getByRole('button',{name:'确定分组'}).click();
    await expect(page.locator('.groupRow')).toContainText('GROUP1 (2)');await page.locator('.groupRow').click();await expect(page.locator('.row')).toHaveCount(1);await page.locator('.groupRow').click();await expect(page.locator('.row')).toHaveCount(3);
    await page.locator('#cursorAInput').fill('20');await page.locator('#cursorAInput').press('Tab');await page.locator('#cursorBInput').fill('30');await page.locator('#cursorBInput').press('Tab');
    await expect(page.locator('#cursors')).toContainText('Δ: 10');await page.locator('[data-action="between"]').click();await expect(page.locator('#range')).toContainText('20 → 30 × 1ns');
    await env.run('wvZoomAll');const box=await page.locator('canvas').boundingBox();await page.mouse.move(box.x+box.width*.2,box.y+50);await page.mouse.down();await page.mouse.move(box.x+box.width*.6,box.y+50);await page.mouse.up();await expect(page.locator('#range')).toContainText('10 → 30 × 1ns');
    const before=(await env.viewer.ui('snapshot'));await page.mouse.move(box.x+50,box.y+100);await page.mouse.wheel(0,160);expect((await env.viewer.ui('snapshot')).end-before.start).toBe(before.end-before.start);
    await page.keyboard.down('Control');await page.mouse.wheel(0,-100);await page.keyboard.up('Control');await expect.poll(async()=>{const s=await env.viewer.ui('snapshot');return s.end-s.start;}).toBeLessThan(before.end-before.start);
    await page.screenshot({path:'test-results/verdi-workflow.png'});
  }finally{env.dispose();}
});

// A is independent of the display window: neither an initial-value gap nor
// extrapolating the last visible event may produce a wrong Value @ A.
test('offscreen cursor values and sidebar layout remain synchronized',async({page})=>{
  const env=await setup(page,path.resolve(__dirname,'../examples/demo.vcd'));
  try{
    await env.run('wvAddSignal {/tb/dut/data[7:0]}; wvZoom 10 20; wvSetCursor 35');
    await expect(page.locator('.row .value')).toHaveText('F0');
    await env.run('wvSetCursor 15; wvZoom 30 40');
    await expect(page.locator('.row .value')).toHaveText('00');
    env.setQueryDelay(150);
    await env.run('wvSetCursor 25; wvSetCursor 35');
    await expect(page.locator('.row .value')).toHaveText('F0');
    await page.evaluate(()=>window.dispatchEvent(new MessageEvent('message',{data:{type:'sidebarVisibility',visible:true}})));
    await expect(page.locator('#catalogPanel')).not.toHaveAttribute('open','');
    await expect(page.locator('#legacyKdb')).toBeHidden();
    await page.evaluate(()=>window.dispatchEvent(new MessageEvent('message',{data:{type:'scopeSelected',scope:'tb.dut'}})));
    await expect(page.locator('.scopeSignal')).toHaveCount(4);
    await expect(page.locator('main>aside')).toBeHidden();
    await page.evaluate(()=>window.dispatchEvent(new MessageEvent('message',{data:{type:'sidebarVisibility',visible:false}})));
    await expect(page.locator('#legacyKdb')).toBeVisible();await page.locator('#catalogPanel summary').click();await expect(page.locator('#treeViewport .scope').first()).toBeVisible();
  }finally{env.dispose();}
});

test('visible waveform group controls: empty groups, drag, rename, folding and persisted state',async({page})=>{
  const env=await setup(page,path.resolve(__dirname,'../examples/demo.vcd'));
  try{
    await clickTool(page,'#newGroup');await page.locator('#groupName').fill('FPU');await page.locator('#groupForm button[type=submit]').click();
    await expect(page.locator('.groupRow')).toContainText('FPU (0)');
    await env.run('wvAddSignal /tb/dut/clk {/tb/dut/data[7:0]} /tb/dut/valid');
    await expect(page.locator('.groupRow')).toContainText('FPU (3)');
    await clickTool(page,'#collapseGroups');await expect(page.locator('.row')).toHaveCount(0);await expect(page.locator('.groupRow')).toHaveAttribute('aria-expanded','false');
    const count=env.queries.length;await page.waitForTimeout(150);expect(env.queries.length).toBe(count);
    await clickTool(page,'#expandGroups');await expect(page.locator('.row')).toHaveCount(3);
    await clickTool(page,'#renameGroup');await page.locator('#groupName').fill('FPU Result');await page.locator('#groupForm button[type=submit]').click();await expect(page.locator('.groupRow')).toContainText('FPU Result (3)');
    await page.locator('.row').first().click();await clickTool(page,'#ungroupSignals');await expect(page.locator('.groupRow')).toContainText('FPU Result (2)');
    await clickTool(page,'#newGroup');await page.locator('#groupName').fill('Clock');await page.locator('#groupForm button[type=submit]').click();await expect(page.locator('.groupRow')).toHaveCount(2);
    await page.locator('.row').filter({hasText:'data'}).dragTo(page.locator('.groupRow[data-group="Clock"]'));await expect(page.locator('.groupRow[data-group="Clock"]')).toContainText('Clock (2)');await expect(page.locator('.groupRow[data-group="FPU Result"]')).toContainText('(1)');
    await clickTool(page,'#collapseGroups');await expect(page.locator('.row')).toHaveCount(0);
    await expect.poll(()=>page.evaluate(()=>window.__savedWaveState?.collapsedGroups?.length)).toBe(2);
    const snapshot=await env.viewer.ui('snapshot');expect(snapshot.groupOrder).toEqual(['FPU Result','Clock']);expect(snapshot.chosen.filter(s=>s.group==='Clock')).toHaveLength(2);
    await clickTool(page,'#expandGroups');await page.evaluate(()=>window.dispatchEvent(new MessageEvent('message',{data:{type:'sidebarVisibility',visible:true}})));await page.screenshot({path:'test-results/waveform-groups.png'});
    await env.run('wvAddSignal -clear -group {A {/tb/dut/clk}}; wvAddSignal -group {B {/tb/dut/valid}}; wvAddSignal -group {A {/tb/dut/data[7:0]}}');await expect(page.locator('.groupRow')).toHaveCount(2);await expect(page.locator('.groupRow[data-group="A"]')).toContainText('A (2)');
  }finally{env.dispose();}
});

test('signal tools: rename, find, filter, move, cut/paste, notation and bounded report',async({page})=>{
 const env=await setup(page,path.resolve(__dirname,'../examples/demo.vcd'));
 try{
  await env.run('wvAddSignal /tb/dut/clk {/tb/dut/data[7:0]} /tb/dut/valid; wvSetCursor 20');
  await page.locator('.row').filter({hasText:'data'}).click();await clickTool(page,'#renameSignal');await page.locator('#signalAlias').fill('Result Bus');await page.locator('#renameSignalForm button[type=submit]').click();await expect(page.locator('.row .name').nth(1)).toHaveText('Result Bus');
  await page.locator('#toggleFilter').click();await page.locator('#filterSignals').fill('Result Bus');await expect(page.locator('.row')).toHaveCount(1);expect((await env.viewer.ui('snapshot')).chosen).toHaveLength(3);
  await page.locator('#filterSignals').fill('');await page.locator('#findSignal').fill('Result');await page.locator('#findNext').click();await expect(page.locator('.row.active .name')).toHaveText('Result Bus');
  await clickTool(page,'#moveUp');await expect(page.locator('.row .name').first()).toHaveText('Result Bus');
  await page.locator('.row.active').click({button:'right'});await page.getByRole('menuitem',{name:'高亮颜色…',exact:true}).click();await page.getByLabel('高亮颜色',{exact:true}).fill('#ff8800');expect((await env.viewer.ui('snapshot')).chosen[0].highlight).toBe('#ff8800');await page.locator('canvas').click();
  await page.locator('.row.active').click({button:'right'});await page.getByRole('menuitem',{name:'Verilog 数值表示',exact:true}).click();await env.run('wvSetCursor 20');await expect(page.locator('.row.active .value')).toHaveText("8'h2A");
  await page.locator('canvas').focus();await page.keyboard.press('Control+x');await expect(page.locator('.row')).toHaveCount(2);await page.keyboard.press('Control+v');await expect(page.locator('.row')).toHaveCount(3);await expect(page.locator('.row.active .name')).toHaveText('Result Bus');
  await clickTool(page,'#signalReport');await expect(page.locator('#eventReport')).toBeVisible();await expect(page.locator('#reportBody')).toContainText('tb.dut.data[7:0]');await expect(page.locator('#reportBody')).toContainText("8'h2A");await expect(page.locator('#reportSummary')).toContainText('含窗口起点值');
  expect(env.queries.filter(q=>String(q.request).startsWith('report:')).every(q=>q.signals.length<=64)).toBe(true);await page.locator('#closeReport').click();await expect(page.locator('#eventReport')).toBeHidden();
  await page.screenshot({path:'test-results/signal-tools.png'});
 }finally{env.dispose();}
});

test('Bus bits: values, X/Z, shared reads, bit edges, collapse and Tcl replay',async({page})=>{
 const env=await setup(page,path.resolve(__dirname,'../examples/demo.vcd'));const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-bits-'));
 try{
  await env.run('wvAddSignal {/tb/dut/data[7:0]}; wvSetCursor 20');await expect(page.locator('.row .value')).toHaveText('2A');const before=await env.viewer.backend.request('cacheStats');
  await clickTool(page,'#expandBus');await expect(page.locator('.row')).toHaveCount(9);
  const bit=n=>page.locator('.row').filter({has:page.locator('.name',{hasText:new RegExp('^data\\['+n+'\\]$')})});
  await expect(bit(7).locator('.value')).toHaveText('0');await expect(bit(5).locator('.value')).toHaveText('1');await expect(bit(0).locator('.value')).toHaveText('0');expect((await env.viewer.backend.request('cacheStats')).reads).toBe(before.reads);
  await bit(0).click();expect(await env.run('wvSearchNext')).toBe('1 40');await expect(bit(0).locator('.value')).toHaveText(/^[zZ]$/);await env.run('wvSetCursor 0');await expect(bit(5).locator('.value')).toHaveText(/^[xX]$/);
  await clickTool(page,'#collapseBus');await expect(page.locator('.row')).toHaveCount(1);await clickTool(page,'#expandBus');await expect(page.locator('.row')).toHaveCount(9);
  await env.run('wvZoom 0 25; wvSetCursor 30');await expect(bit(7).locator('.value')).toHaveText('1');await expect(bit(0).locator('.value')).toHaveText('0');
  await env.run('wvSetWindowTimeUnit 10 ns');const file=path.join(dir,'bits.tcl');await env.run('wvSaveSignal '+quote(file));expect(fs.readFileSync(file,'utf8')).toContain('waveRestoreView');await env.run('wvRestoreSignal '+quote(file));expect(await env.run('wvGetWindowTimeUnit')).toBe('10 ns');await env.run('wvSetWindowTimeUnit 1 ns');await expect(page.locator('.row')).toHaveCount(9);await expect(bit(7).locator('.value')).toHaveText('1');
  const snapshot=await env.viewer.ui('snapshot');expect(snapshot.chosen.slice(1).map(s=>s.bitOffset)).toEqual([7,6,5,4,3,2,1,0]);expect(snapshot.chosen.slice(1).every(s=>s.width===1&&s.sourceWidth===8)).toBe(true);
  expect(await env.run('wvGetSigValueByTime {/tb/dut/data[7]} -time 30')).toBe('1');expect(await env.run('wvGetSigValueByTime {/tb/dut/data[0]} -time 40')).toBe('z');
  expect(env.queries.every(q=>new Set(q.signals).size===q.signals.length)).toBe(true);await page.screenshot({path:'test-results/bus-bits.png'});
  await page.locator('.row').first().click({button:'right'});await page.getByRole('menuitem',{name:'拆分为独立位',exact:true}).click();await expect(page.locator('.row')).toHaveCount(8);expect((await env.viewer.ui('snapshot')).chosen.every(s=>!s.parentBus)).toBe(true);
  await page.locator('.row').first().click({button:'right'});await page.getByRole('menuitem',{name:'同源位还原总线',exact:true}).click();await expect(page.locator('.row')).toHaveCount(1);await expect(page.locator('.row .value')).toHaveText('F0');
 }finally{env.dispose();fs.rmSync(dir,{recursive:true,force:true});}
});

test('Rust virtual UI: concat, nested NOT, Bus expansion and Tcl replay',async({page})=>{
 const env=await setup(page,path.resolve(__dirname,'../examples/demo.vcd'));const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-virtual-ops-'));
 try{
  await env.run('wvAddSignal /tb/dut/clk /tb/dut/valid; wvSetCursor 25');await page.locator('.row').first().click();await page.locator('.row').nth(1).click({modifiers:['Control']});
  await clickTool(page,'#createVirtual');await page.locator('#virtualName').fill('control_bundle');await page.locator('#virtualOp').selectOption('concat');await page.locator('#virtualForm button[type=submit]').click();await expect(page.locator('.row')).toHaveCount(3);await expect(page.locator('.row.active .value')).toHaveText('3');
  await clickTool(page,'#createVirtual');await page.locator('#virtualName').fill('inverted');await page.locator('#virtualOp').selectOption('not');await page.locator('#virtualForm button[type=submit]').click();await expect(page.locator('.row')).toHaveCount(4);await expect(page.locator('.row.active .value')).toHaveText('0');
  await clickTool(page,'#expandBus');await expect(page.locator('.row')).toHaveCount(6);await expect(page.locator('.row.busBit .value')).toHaveText(['0','0']);
  const snapshot=await env.viewer.ui('snapshot');expect(snapshot.virtualDefinitions).toHaveLength(2);const saved=path.join(dir,'virtual.tcl');await env.run('wvSaveSignal '+quote(saved));await env.run('wvRestoreSignal '+quote(saved));await expect(page.locator('.row')).toHaveCount(6);await expect(page.locator('.row.busBit .value')).toHaveText(['0','0']);
  const restored=await env.viewer.ui('snapshot');expect(restored.virtualDefinitions).toHaveLength(2);expect(restored.chosen.filter(s=>s.id.startsWith('@virtual:'))).toHaveLength(4);await page.screenshot({path:'test-results/virtual-operations.png'});
 }finally{env.dispose();fs.rmSync(dir,{recursive:true,force:true});}
});

test('RTL batch delivery adds many signals once and reports existing rows',async({page})=>{
 const env=await setup(page,path.resolve(__dirname,'../examples/demo.vcd'));try{const result=await require('../dist/rtl-selection').resolveSelection(env.viewer.backend,['clk','valid','data[0]','data[7]'],'tb.dut');expect(result.signals).toHaveLength(4);expect(await env.viewer.ui('batchAdd',{signals:result.signals})).toEqual({added:4,duplicates:0});await expect(page.locator('.row')).toHaveCount(4);expect(await env.viewer.ui('batchAdd',{signals:result.signals})).toEqual({added:0,duplicates:4});await expect(page.locator('.row')).toHaveCount(4);}finally{env.dispose();}
});

test('waveform breakpoint uses the clicked time and signal and survives view restore', async ({page}) => {
  const env = await setup(page, path.resolve(__dirname, '../examples/demo.vcd'));
  try {
    await env.run('wvAddSignal /tb/dut/clk; wvZoom 0 40; wvSetCursor 5');
    const canvas = page.locator('#canvas');
    const plot = await canvas.boundingBox();
    await canvas.click({button: 'right', position: {x: plot.width / 2, y: 45}});
    await page.locator('#contextMenu').getByRole('menuitem', {
      name: /Set Simulation Breakpoint Here|在此处设置仿真断点/,
    }).click();
    const request = env.rtlRequests.find(message => message.type === 'simulationBreakpoint');
    expect(request.tick).toBe(20);
    expect(request.signal).toMatchObject({scope:'tb.dut', name:'clk'});
    const items = [{kind:'absolute', timeFs:'20000000', enabled:true}];
    await env.viewer.ui('simulationBreakpoints', {items});
    const saved = await env.viewer.ui('snapshot');
    expect(saved.cursorA).toBe(5);
    expect(saved.simulationBreakpoints).toEqual(items);
    await env.viewer.ui('simulationBreakpoints', {items:[]});
    await canvas.click({button: 'right', position: {x: plot.width / 2, y: 45}});
    const run = page.locator('#contextMenu').getByRole('menuitem', {
      name: /Run with Project Simulation Breakpoints|运行至工程仿真断点/,
    });
    await expect(run).toHaveCount(0);
    await page.keyboard.press('Escape');
    await env.viewer.ui('restoreView', saved);
    expect((await env.viewer.ui('snapshot')).simulationBreakpoints).toEqual(items);
    await canvas.click({button: 'right', position: {x: plot.width / 2, y: 45}});
    await run.click();
    await expect.poll(() => env.rtlRequests.at(-1)?.type).toBe('runProjectBreakpoints');
  } finally {
    env.dispose();
  }
});

test('compact controls leave waveform height available; editors float and menus close',async({page})=>{
 const env=await setup(page,path.resolve(__dirname,'../examples/demo.vcd'));try{
  await page.setViewportSize({width:1200,height:480});await page.evaluate(()=>window.dispatchEvent(new MessageEvent('message',{data:{type:'sidebarVisibility',visible:true}})));await env.run('wvAddSignal -group {G1 {/tb/dut/clk} {/tb/dut/data[7:0]} {/tb/dut/valid}}; wvSetCursor 20');
  const height=()=>page.locator('#tracks').evaluate(e=>e.clientHeight+document.querySelector('#waveScrollbars').clientHeight);expect(await height()).toBeGreaterThanOrEqual(390);await expect(page.locator('header:visible')).toHaveCount(0);
  await clickTool(page,'#newGroup');await expect(page.locator('#editPopover')).toBeVisible();expect(await height()).toBeGreaterThanOrEqual(390);await page.keyboard.press('Escape');await expect(page.locator('#editPopover')).toBeHidden();
  await page.locator('#signalMenu summary').click();await expect(page.locator('#expandBus')).toBeVisible();await page.locator('#groupMenu summary').click();await expect(page.locator('#expandBus')).toBeHidden();await page.keyboard.press('Escape');
  await page.screenshot({path:'test-results/compact-waveform.png'});
  await page.setViewportSize({width:720,height:400});expect(await height()).toBeGreaterThanOrEqual(310);await page.locator('#sourceMenu summary').click();await expect(page.locator('[data-action=source]')).toBeVisible();
  await expect.poll(async()=>{
    const rect=await page.locator('#sourceMenu .menuPanel').boundingBox();
    return rect!==null && rect.x>=0 && rect.x+rect.width<=720;
  }).toBe(true);
  await page.keyboard.press('Escape');await page.screenshot({path:'test-results/compact-waveform-narrow.png'});
 }finally{env.dispose();}
});

test('trace and schematic toolbar menus dispatch to the selected waveform signal', async ({page}) => {
  const env = await setup(page, path.resolve(__dirname,'../examples/demo.vcd'));
  try {
    await clickTool(page, '#schematicMenu [data-action=rtlSchematicTop]');
    await env.run('wvAddSignal {/tb/dut/clk}; wvSetCursor 20');
    await page.locator('.row').first().click();
    await clickTool(page, '#traceMenu [data-action=traceSignalReport]');
    await clickTool(page, '#traceMenu [data-action=traceRecordedReport]');
    await clickTool(page, '#traceMenu [data-action=traceLiveReport]');
    await clickTool(page, '#traceMenu [data-action=traceXCauses]');
    await clickTool(page, '#traceMenu [data-action=traceLiveXCauses]');
    await clickTool(page, '#traceMenu [data-action=traceContentionByTimeRange]');
    await clickTool(page, '#traceMenu [data-action=exportSignalReport]');
    await clickTool(page, '#traceMenu [data-action=exportReachableTrace]');
    await clickTool(page, '#traceMenu [data-action=exportVcsWatches]');
    await clickTool(page, '#traceMenu [data-action=traceContext]');
    await clickTool(page, '#traceMenu [data-action=traceLoadContinuations]');
    await clickTool(page, '#schematicMenu [data-action=rtlTraceSchematic]');
    await clickTool(page, '#schematicMenu [data-action=rtlReportPath]');
    await clickTool(page, '#schematicMenu [data-action=rtlSchematicLoads]');
    await clickTool(page, '#schematicMenu [data-action=rtlSchematicModule]');
    await expect.poll(() => env.rtlRequests).toMatchObject([
      {type: 'rtlModuleSchematic'},
      {type: 'rtlTrace', mode: 'report', signal: 'tb.dut.clk', tick: '20'},
      {type: 'rtlTrace', mode: 'recordedReport', signal: 'tb.dut.clk', tick: '20'},
      {type: 'rtlTrace', mode: 'liveReport', signal: 'tb.dut.clk'},
      {type: 'rtlTrace', mode: 'xCauses', signal: 'tb.dut.clk', tick: '20'},
      {type: 'rtlTrace', mode: 'liveXCauses', signal: 'tb.dut.clk'},
      {type: 'rtlTrace', mode: 'contentionRange', signal: 'tb.dut.clk'},
      {type: 'rtlTrace', mode: 'exportReport', signal: 'tb.dut.clk', tick: '20'},
      {type: 'rtlTrace', mode: 'exportReachable', signal: 'tb.dut.clk', tick: '20'},
      {type: 'rtlTrace', mode: 'vcsWatches', signal: 'tb.dut.clk'},
      {type: 'rtlTrace', mode: 'context', signal: 'tb.dut.clk', tick: '20'},
      {type: 'rtlTrace', mode: 'loads', signal: 'tb.dut.clk', followContinuations: true},
      {type: 'rtlTraceSchematic'},
      {type: 'rtlReportPath'},
      {type: 'rtlSchematic', direction: 'loads', signal: 'tb.dut.clk', tick: '20'},
      {type: 'rtlModuleSchematic', signal: 'tb.dut.clk'},
    ]);
  } finally {
    env.dispose();
  }
});

test('named time markers: add, render dashed line, drag, edit, navigate, hide and replay',async({page})=>{
 const env=await setup(page,path.resolve(__dirname,'../examples/demo.vcd'));const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wave-markers-'));
 try{
  await page.setViewportSize({width:1200,height:480});await page.evaluate(()=>window.dispatchEvent(new MessageEvent('message',{data:{type:'sidebarVisibility',visible:true}})));await env.run('wvAddSignal /tb/dut/clk {/tb/dut/data[7:0]}; wvSetCursor 20');
  await page.locator('canvas').focus();await page.keyboard.press('m');await page.locator('#markerName').fill('fdiv_accept');await page.locator('#markerTime').fill('999');await page.locator('#markerForm button[type=submit]').click();await expect(page.locator('#markerError')).toContainText('超出');expect((await env.viewer.ui('snapshot')).markers).toHaveLength(0);await page.locator('#markerTime').fill('20');await page.locator('#markerForm button[type=submit]').click();await expect(page.getByRole('button',{name:'时间标记 fdiv_accept',exact:true})).toBeVisible();expect((await env.viewer.ui('snapshot')).cursorB).toBeNull();
  await env.run('wvSetMarker -name fdiv_result -keepViewRange 30');await expect(page.getByRole('button',{name:'时间标记 fdiv_result',exact:true})).toBeVisible();
  const geometry=await page.locator('canvas').boundingBox();const marker=page.getByRole('button',{name:'时间标记 fdiv_accept',exact:true});const markerBox=await marker.boundingBox();await page.mouse.move(markerBox.x+5,markerBox.y+8);await page.mouse.down();await page.mouse.move(markerBox.x+5+geometry.width*.1,markerBox.y+8);await page.mouse.up();expect((await env.viewer.ui('snapshot')).markers.find(m=>m.name==='fdiv_accept').time).toBe(25);
  await clickTool(page,'#manageMarkers');await expect(page.locator('.markerItem')).toHaveCount(2);await page.locator('.markerItem').filter({hasText:'fdiv_accept'}).getByRole('button',{name:'编辑',exact:true}).click();await page.locator('#markerName').fill('fdiv_round');await page.locator('#markerTime').fill('26');await page.locator('#markerForm button[type=submit]').click();await expect(page.getByRole('button',{name:'时间标记 fdiv_round',exact:true})).toBeVisible();await page.locator('#closeMarkerManager').click();
  const saved=path.join(dir,'markers.tcl');await env.run('wvSaveSignal '+quote(saved));await env.run('wvRestoreSignal '+quote(saved));expect((await env.viewer.ui('snapshot')).markers.map(m=>m.name).sort()).toEqual(['fdiv_result','fdiv_round']);
  await clickTool(page,'#toggleMarkers');await expect(page.locator('#markerLayer')).toBeHidden();await clickTool(page,'#toggleMarkers');await expect(page.getByRole('button',{name:'时间标记 fdiv_round',exact:true})).toBeVisible();
  await env.run('wvSetCursor 10');await clickTool(page,'#nextMarker');expect((await env.viewer.ui('snapshot')).cursorA).toBe(26);
  const dashed=await page.locator('canvas').evaluate(canvas=>{const ctx=canvas.getContext('2d'),x=Math.round(canvas.width*26/50);let green=0,gaps=0;for(let y=80;y<144;y++){const d=ctx.getImageData(x-1,y,3,1).data;let hit=false;for(let p=0;p<12;p+=4)if(d[p+1]>d[p]+25&&d[p+2]>d[p]+25)hit=true;if(hit)green++;else gaps++;}return {green,gaps};});expect(dashed.green).toBeGreaterThan(15);expect(dashed.gaps).toBeGreaterThan(15);
  await page.screenshot({path:'test-results/named-time-markers.png'});
  await clickTool(page,'#manageMarkers');await page.locator('.markerItem').filter({hasText:'fdiv_round'}).getByRole('button',{name:'删除',exact:true}).click();await expect(page.locator('.markerItem')).toHaveCount(1);
 }finally{env.dispose();fs.rmSync(dir,{recursive:true,force:true});}
});

test("transaction boundaries follow the viewport and do not enter saved markers", async ({ page }) => {
  const env = await setup(page, path.resolve(__dirname, "../examples/demo.vcd"));
  try {
    await env.run("wvSetMarker -name manual -keepViewRange 20");
    const before = await env.viewer.ui("snapshot");
    const guides = page.locator(".transactionBoundary");
    await env.viewer.ui("markTransactionBoundaries", { start: "10", end: "30" });
    await expect(guides).toHaveText(["Start", "End"]);
    await env.run("wvZoom 15 35");
    await expect(guides).toHaveText(["End"]);
    await env.viewer.ui("markTransactionBoundaries", { start: "25", end: "25" });
    await expect(guides).toHaveText(["Instant"]);
    await env.viewer.ui("markTransactionBoundaries", { start: "25" });
    await expect(guides).toHaveText(["Start"]);
    await env.viewer.ui("markTransactionBoundaries");
    await expect(guides).toHaveCount(0);
    const after = await env.viewer.ui("snapshot");
    expect(after.markers).toEqual(before.markers);
    expect(after.cursorA).toEqual(before.cursorA);
  } finally {
    env.dispose();
  }
});

test('waveform hover shows position value, bit and virtual content without changing cursors',async({page})=>{
 const env=await setup(page,path.resolve(__dirname,'../examples/demo.vcd'));
 try{
  await env.run('wvAddSignal -group {G1 {/tb/dut/clk} {/tb/dut/data[7:0]} {/tb/dut/valid}}; wvSetCursor 10; wvSetMarker -name test_marker -keepViewRange 15');await expect(page.locator('.row').nth(1).locator('.value')).toHaveText('00');
  async function hoverRow(row,time){const c=await page.locator('canvas').boundingBox(),r=await row.boundingBox();await page.mouse.move(c.x+c.width*time/50,r.y+r.height/2);}
  const before=await env.viewer.ui('snapshot'),queries=env.queries.length;await hoverRow(page.locator('.row').nth(1),20);await expect(page.locator('#waveTooltip')).toContainText('tb.dut.data[7:0]');await expect(page.locator('#waveTooltip')).toContainText('20 × 1ns');await expect(page.locator('#waveTooltip')).toContainText('2A');await expect(page.locator('#waveTooltip')).toContainText('00101010');
  await page.waitForTimeout(220);expect(env.queries.length).toBe(queries);expect((await env.viewer.ui('snapshot')).cursorA).toBe(before.cursorA);expect((await env.viewer.ui('snapshot')).cursorB).toBe(before.cursorB);await page.screenshot({path:'test-results/waveform-hover.png'});
  await hoverRow(page.locator('.row').nth(1),40);await expect(page.locator('#waveTooltip')).toContainText('zzzzzzzz');
  await page.locator('.row').nth(1).click();await clickTool(page,'#expandBus');const bit=page.locator('.row').filter({has:page.locator('.name',{hasText:/^data\[5\]$/})});await hoverRow(bit,20);await expect(page.locator('#waveTooltip')).toContainText('tb.dut.data[5]');await expect(page.locator('#waveTooltip')).toContainText('1 bit');
  await page.mouse.move(5,5);await expect(page.locator('#waveTooltip')).toBeHidden();
  await page.locator('.row').first().click();await clickTool(page,'#createVirtual');await page.locator('#virtualName').fill('invert_clock');await page.locator('#virtualOp').selectOption('not');await page.locator('#virtualForm button[type=submit]').click();await expect(page.locator('.row.active .value')).not.toHaveText('—');await hoverRow(page.locator('.row.active'),20);await expect(page.locator('#waveTooltip')).toContainText('$virtual.invert_clock');await expect(page.locator('#waveTooltip')).toBeVisible();
  await page.screenshot({path:'test-results/waveform-hover-virtual.png'});await page.keyboard.press('Escape');await expect(page.locator('#waveTooltip')).toBeHidden();
 }finally{env.dispose();}
});

test('hover reads truncated tail on demand and drops tooltip on leave', async ({page}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-hover-tail-'));
  const file = path.join(directory, 'dense.vcd');
  let text = '$timescale 1 ns $end\n$scope module top $end\n$var wire 8 v bus [7:0] $end\n$upscope $end\n$enddefinitions $end\n';
  for (let tick = 0; tick <= 25000; tick++)
    text += `#${tick}\nb${(tick % 256).toString(2)} v\n`;
  fs.writeFileSync(file, text);
  const env = await setup(page, file);
  try {
    await env.run('wvAddSignal {/top/bus[7:0]}');
    await expect(page.locator('#status')).toHaveText(/^(波形概览 ·|部分信号的概览不可用)/);
    const canvas = await page.locator('canvas').boundingBox();
    const row = await page.locator('.row').boundingBox();
    const tooltip = page.locator('#waveTooltip');
    const hoverQueries = () => env.queries.filter(({request}) => String(request).startsWith('hover:')).length;
    await page.mouse.move(canvas.x + canvas.width * 24000 / 25000, row.y + 16);
    await expect.poll(hoverQueries).toBe(1);
    await expect(tooltip).toContainText('24000 × 1ns');
    await expect(tooltip).toContainText('C0');
    expect((await env.viewer.ui('snapshot')).cursorA).toBe(0);

    env.setQueryDelay(200);
    await page.mouse.move(canvas.x + canvas.width * 24500 / 25000, row.y + 16);
    await expect.poll(hoverQueries).toBe(2);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await expect(tooltip).toBeHidden();
  } finally {
    env.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('changing row height scales the waveform and its hover band', async ({page}) => {
  const env = await setup(page, path.resolve(__dirname, '../examples/demo.vcd'));
  try {
    await env.run('wvAddSignal {/tb/dut/clk} {/tb/dut/data[7:0]}');
    await expect(page.locator('.row .value').first()).toHaveText('0');
    const traceOffsets = () => page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      const ctx = canvas.getContext('2d');
      const bounds = canvas.getBoundingClientRect();
      const scale = canvas.height / bounds.height;
      const x = Math.floor(canvas.width * 0.26);
      return [...document.querySelectorAll('.row')].slice(0, 2).map((row, index) => {
        const box = row.getBoundingClientRect();
        const y = Math.round((box.top - bounds.top) * scale);
        const data = ctx.getImageData(x, y, 1, Math.round(box.height * scale)).data;
        const offsets = [];
        for (let p = 0; p < data.length; p += 4) {
          const [r, g, b] = data.subarray(p, p + 3);
          if (index === 0 ? g > r + 30 && g > b + 10 : b > r + 40 && b > g + 15)
            offsets.push(Math.round(p / 4 / scale));
        }
        return offsets;
      });
    });
    await expect.poll(async () => {
      const [clock, bus] = await traceOffsets();
      return [clock.at(-1), bus[0], bus.at(-1)];
    }).toEqual([25, 6, 25]);
    await page.locator('#displayMenu summary').click();
    await page.locator('#waveRowHeight').fill('64');
    await page.locator('#displayMenu summary').click();
    await expect.poll(async () => {
      const [clock, bus] = await traceOffsets();
      return [clock.at(-1), bus[0], bus.at(-1)];
    }).toEqual([50, 13, 50]);
    const canvas = await page.locator('canvas').boundingBox();
    const bus = await page.locator('.row').nth(1).boundingBox();
    await page.mouse.move(canvas.x + canvas.width * 0.26, bus.y + 54);
    await expect(page.locator('#waveTooltip')).toContainText('data[7:0]');
    await expect(page.locator('#hoverBand')).toHaveCSS('height', '64px');
    expect((await page.locator('#hoverBand').boundingBox()).y).toBe(bus.y);

    await env.run('wvAddSignal /tb/dut/valid');
    await page.locator('#displayMenu summary').click();
    const slider = page.getByRole('slider', {name: '波形行高'});
    await expect(slider).toHaveAttribute('max', '320');
    await slider.fill('320');
    await page.locator('#displayMenu summary').click();
    await expect(page.locator('.row').first()).toHaveCSS('height', '320px');
    const snapshot = await env.viewer.ui('snapshot');
    expect(snapshot.rowHeight).toBe(320);
    await env.run('wvSelectSignal /tb/dut/valid');
    await expect.poll(() => page.locator('#tracks').evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    expect(JSON.parse(await env.run('waveLayout 240 30')).rowHeight).toBe(240);
    await env.viewer.ui('restoreView', snapshot);
    await expect(page.locator('.row').first()).toHaveCSS('height', '320px');
  } finally {
    env.dispose();
  }
});

test('horizontal pan keeps cached traces visible and signal names scroll independently', async ({page}) => {
  const env = await setup(page, path.resolve(__dirname, '../examples/demo.vcd'));
  try {
    await env.run('wvZoom 10 20; wvAddSignal /tb/dut/clk; wvSetCursor 12');
    await expect(page.locator('.row .value')).toHaveText('0');
    const count = env.queries.length;
    env.setQueryDelay(1000);
    await page.locator('[data-action="right"]').click();
    await expect(page.locator('#range')).toContainText('13 → 23');
    expect(env.queries).toHaveLength(count);
    await page.locator('[data-action="right"]').click();
    await expect(page.locator('#range')).toContainText('16 → 26');
    await expect(page.locator('#status')).toContainText('正在读取');
    const overlapVisible = await page.locator('canvas').evaluate(canvas => {
      const row = document.querySelector('.row').getBoundingClientRect();
      const bounds = canvas.getBoundingClientRect();
      const scale = canvas.height / bounds.height;
      const ctx = canvas.getContext('2d');
      const pixels = ctx.getImageData(
        Math.round(canvas.width * 0.5),
        Math.round((row.top - bounds.top) * scale),
        1,
        Math.round(row.height * scale),
      ).data;
      for (let i = 0; i < pixels.length; i += 4) {
        const [red, green, blue] = pixels.subarray(i, i + 3);
        if (green > red + 30 && green > blue + 10) return true;
      }
      return false;
    });
    expect(overlapVisible).toBe(true);
    await expect(page.locator('.row .value')).toHaveText('0');
    await expect(page.locator('#status')).toContainText('1 个信号');

    const bounds = await page.locator('canvas').boundingBox();
    await page.mouse.move(bounds.x + bounds.width * 0.6, bounds.y + 80);
    await page.mouse.down({button: 'middle'});
    await page.mouse.move(bounds.x + bounds.width * 0.3, bounds.y + 80);
    await expect(page.locator('#range')).toContainText('19 → 29');
    await page.mouse.up({button: 'middle'});

    await page.locator('.row').click();
    await clickTool(page, '#renameSignal');
    await page.locator('#signalAlias').fill('pipeline_stage_'.repeat(10) + 'CLK_TAIL');
    await page.locator('#renameSignalForm button[type=submit]').click();
    await expect(page.locator('#nameScroll')).toBeVisible();
    const valueBefore = await page.locator('.row .value').boundingBox();
    const name = page.locator('.signalNameContent');
    const nameBefore = await name.boundingBox();
    const edit = page.locator('.row .signalAnnotation');
    const editBefore = await edit.boundingBox();
    await page.locator('#nameScroll').evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await expect.poll(async () => (await name.boundingBox()).x).toBeLessThan(nameBefore.x - 100);
    expect(await edit.boundingBox()).toEqual(editBefore);
    await edit.click();
    await expect(page.locator('#annotationForm')).toBeVisible();
    await page.locator('#cancelAnnotation').click();
    expect(await page.locator('.row .value').boundingBox()).toEqual(valueBefore);
    await expect(page.locator('#range')).toContainText('19 → 29');
  } finally {
    env.dispose();
  }
});

test('full-wave scrollbar reflects the zoomed time range and pans to both bounds', async ({page}) => {
  const env = await setup(page, path.resolve(__dirname, '../examples/demo.vcd'));
  try {
    await env.run('wvAddSignal /tb/dut/clk; wvSetCursor 12');
    const bar = page.getByRole('scrollbar', {name: '全波形时间轴'});
    const thumb = page.locator('#timeThumb');
    await expect(bar).toHaveAttribute('aria-valuetext', /100%/);
    await expect(bar).toHaveAttribute('aria-disabled', 'true');
    const divider = page.locator('.valueHeader');
    expect(await page.locator('#valueSplit').evaluate(el => getComputedStyle(el, '::before').borderLeftWidth)).toBe('1px');
    expect((await divider.boundingBox()).x).toBeCloseTo(
      (await page.locator('.row .value').boundingBox()).x, 0,
    );

    await env.run('wvZoom 10 20');
    await expect(bar).toHaveAttribute('aria-valuetext', /20%/);
    await expect(bar).toHaveAttribute('aria-valuenow', '10');
    const track = await bar.boundingBox();
    const plot = await page.locator('canvas').boundingBox();
    const handle = await thumb.boundingBox();
    expect(track.x).toBeCloseTo(plot.x, 0);
    expect(track.width).toBeCloseTo(plot.width, 0);
    expect(handle.width / track.width).toBeCloseTo(0.2, 2);
    expect((handle.x - track.x) / track.width).toBeCloseTo(0.2, 2);

    await page.mouse.move(handle.x + 5, handle.y + 5);
    await page.mouse.down();
    await page.mouse.move(track.x + track.width - 1, handle.y + 5, {steps: 6});
    await expect(page.locator('#range')).toContainText('40 → 50');
    await page.mouse.up();
    await bar.press('Home');
    await expect(page.locator('#range')).toContainText('0 → 10');
    await bar.press('ArrowRight');
    await expect(page.locator('#range')).toContainText('1 → 11');
    await bar.press('End');
    await expect(page.locator('#range')).toContainText('40 → 50');
    await expect(page.locator('#cursorAInput')).toHaveValue('12');

    await page.locator('#waveSplit').press('ArrowRight');
    await expect.poll(async () => {
      const [updatedTrack, updatedPlot] = await Promise.all([bar.boundingBox(), page.locator('canvas').boundingBox()]);
      return Math.abs(updatedTrack.x - updatedPlot.x) + Math.abs(updatedTrack.width - updatedPlot.width);
    }).toBeLessThan(1);
    await env.run('wvZoomAll');
    await expect(bar).toHaveAttribute('aria-disabled', 'true');
    expect((await thumb.boundingBox()).width).toBeCloseTo((await bar.boundingBox()).width, 0);
  } finally {
    env.dispose();
  }
});

test('time unit selector and sidebar annotations use the current waveform project', async ({page}) => {
  const env = await setup(page, path.resolve(__dirname, '../examples/demo.vcd'));
  try {
    const units = page.getByRole('combobox', {name:'时间轴单位'});
    await units.selectOption('1ps');
    await expect(page.locator('#range')).toContainText('0 → 50000 × 1ps');
    await env.run('wvSetCursor 12000');
    await expect(page.locator('#cursorAInput')).toHaveValue('12000');
    await units.selectOption('1us');
    await expect(page.locator('#range')).toContainText('0 → 0.05 × 1us');
    await page.locator('#cursorAInput').fill('0.022');
    await page.locator('#cursorAInput').press('Tab');
    expect((await env.viewer.ui('snapshot')).cursorA).toBe(22);
    await env.run('wvSetWindowTimeUnit 10 ns');
    await expect(units).toHaveValue('10ns');
    await units.selectOption('');
    await expect(page.locator('#cursorAInput')).toHaveValue('22');

    const {signals} = await env.viewer.backend.request('scopeSignals', {query:'tb.dut'});
    const signal = signals.find((entry) => entry.name === 'data[7:0]');
    await env.send({type:'sidebarAdd', signals:[signal], editAnnotation:true});
    await expect(page.locator('#annotationForm')).toBeVisible();
    await page.locator('#annotationTags').fill('bus');
    await page.locator('#annotationForm button[type=submit]').click();
    await expect(page.locator('.row.active')).toHaveAttribute('title', /#bus/);
  } finally {
    env.dispose();
  }
});

test('narrow bus cells render compact values on the canvas and in PNG', async ({page}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-bus-label-'));
  const filename = path.join(directory, 'narrow.vcd');
  fs.writeFileSync(filename, [
    '$timescale 1 ns $end', '$scope module top $end',
    '$var wire 32 v bus [31:0] $end', '$upscope $end', '$enddefinitions $end',
    '#0', 'b101 v', '#50', 'b' + (0xF7ADBEEF).toString(2) + ' v',
    '#100', 'b110 v', '#1000', '',
  ].join('\n'));
  await page.setViewportSize({width: 1100, height: 700});
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    window.drawnLabels = [];
    CanvasRenderingContext2D.prototype.fillText = function (label, ...args) {
      window.drawnLabels.push({label: String(label), viewer: this.canvas.id === 'canvas'});
      return fillText.call(this, label, ...args);
    };
  });
  const env = await setup(page, filename);
  const labels = (viewer) => page.evaluate(
    viewer => window.drawnLabels.filter(entry => entry.viewer === viewer).map(entry => entry.label),
    viewer,
  );
  try {
    await env.run('wvAddSignal {/top/bus[31:0]}');
    await expect(page.locator('.row .value')).toHaveText('00000005');
    await expect.poll(() => labels(true)).toContain('5');
    await expect.poll(async () => (await labels(true)).some(label => /^…[A-F]*F$/.test(label))).toBe(true);
    await expect.poll(() => labels(true)).toContain('00000006');
    const {collectClip} = require('../dist/wave-clip');
    const clip = await collectClip(env.viewer, {}, true);
    await env.viewer.ui('renderClipImage', clip);
    expect((await labels(false)).some(label => /^…[A-Fa-f]*f$/i.test(label))).toBe(true);

    await page.locator('#displayMenu summary').click();
    await page.evaluate(() => { window.drawnLabels.length = 0; });
    await page.getByLabel('总线格数值').selectOption('full');
    expect(await env.run('waveBusLabels')).toBe('full');
    await expect.poll(() => labels(true)).toContain('00000006');
    expect(await labels(true)).not.toContain('5');
    expect((await labels(true)).some(label => label.startsWith('…'))).toBe(false);
    expect(await env.run('waveBusLabels auto')).toBe('auto');
    await expect(page.getByLabel('总线格数值')).toHaveValue('auto');
    await expect.poll(() => labels(true)).toContain('5');
  } finally {
    env.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('trace observations keep independent rows and restore with the waveform project', async ({page}) => {
  const file = path.resolve(__dirname, '../examples/demo.vcd');
  const env = await setup(page, file);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-trace-rows-'));
  const {addDirectFanin} = require('../dist/wave-view-tools');
  const {saveWaveProject, readWaveProject} = require('../dist/project');
  const {restoreView} = require('../dist/view-state');
  try {
    const add = (group, tick) => addDirectFanin(env.viewer, group, [
      {signal: 'tb.dut.clk', role: 'root', tick},
      {signal: 'tb.dut.data[7:0]', role: 'possible', tick: '0'},
    ], new AbortController().signal);
    await env.run('wvAddSignal -group {Original {/tb/dut/clk}}; wvSetMarker 8');
    await add('Active fan-in', '4');
    await add('All fan-in', '6');
    await page.locator('.row').filter({hasText: 'All fan-in'}).filter({hasText: 'data[7:0]'}).click();
    await env.viewer.ui('expandBus');
    const snapshot = await env.viewer.ui('snapshot');
    expect(snapshot.chosen.filter(row => row.name === 'clk').map(row => [row.group, row.traceTick]))
      .toEqual([['Original', undefined], ['Active fan-in', 4], ['All fan-in', 6]]);
    expect(snapshot.chosen.filter(row => row.parentBus)).toHaveLength(8);
    expect(snapshot.chosen.filter(row => row.parentBus).every(row => row.group === 'All fan-in' && row.traceTick === undefined)).toBe(true);
    const projectFile = path.join(directory, 'trace.waveproj');
    const replayFile = path.join(directory, 'trace.tcl');
    await saveWaveProject(projectFile, file, snapshot);
    await env.run('wvSaveSignal ' + quote(replayFile));
    await env.viewer.ui('clear');
    await env.viewer.ui('restoreView', await restoreView(env.viewer.backend, (await readWaveProject(projectFile)).view, env.viewer.meta));
    const traceRows = (await env.viewer.ui('snapshot')).chosen;
    expect(traceRows).toEqual(snapshot.chosen);
    const { collectClip, serializeClip } = require('../dist/wave-clip');
    const view = await env.viewer.ui('clipContext');
    const clipped = await collectClip(env.viewer, { start: '1', end: '7' }, true, {
      ...view,
      selected: view.displayed.filter(row => row.name === 'clk'),
    });
    expect(clipped.traces.map(row => [row.group, row.observation?.tick]))
      .toEqual([['Original', undefined], ['Active fan-in', '4'], ['All fan-in', '6']]);
    expect(serializeClip(clipped, 'csv')).toContain('"All fan-in",6');
    expect(serializeClip(clipped, 'vcd')).toContain('s2 observation at source tick 6 All fan-in');
    const image = await env.viewer.ui('renderClipImage', clipped);
    const pixels = await page.evaluate(async base64 => {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/png'}));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return [[886, 140], [1237, 182]].map(([x, y]) =>
        [...ctx.getImageData(x, y, 1, 1).data]);
    }, image);
    expect(pixels).toEqual([[104, 199, 244, 255], [104, 199, 244, 255]]);
    await page.locator('.row').filter({hasText: 'All fan-in'}).filter({hasText: 'clk'}).locator('.traceObservation').click();
    expect(await env.viewer.ui('snapshot')).toMatchObject({cursorA: 6, cursorB: 8});
    expect(await env.viewer.ui('activeSignal')).toMatchObject({name: 'clk', group: 'All fan-in'});
    await env.viewer.ui('remove');
    expect((await env.viewer.ui('snapshot')).chosen.filter(row => row.name === 'clk').map(row => row.group))
      .toEqual(['Original', 'Active fan-in']);
    await env.run('wvRestoreSignal ' + quote(replayFile));
    await env.run('wvSelectSignal /tb/dut/clk');
    expect(await env.viewer.ui('activeSignal')).toMatchObject({name: 'clk', group: 'Original'});
    expect((await env.viewer.ui('snapshot')).chosen).toEqual(traceRows);
    await expect(page.locator('.traceObservation')).toHaveCount(4);
    await add('Active fan-in', '4');
    expect((await env.viewer.ui('snapshot')).chosen.filter(row => row.name === 'clk').map(row => row.group))
      .toEqual(['Original', 'Active fan-in', 'All fan-in', 'Active fan-in (2)']);
    await expect(page.locator('.traceObservation')).toHaveCount(6);
  } finally {
    env.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('group headers reorder, row selection sets the add target and projects restore the view', async ({page}) => {
  const file = path.resolve(__dirname, '../examples/demo.vcd');
  const env = await setup(page, file);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-project-test-'));
  const {saveWaveProject, readWaveProject} = require('../dist/project');
  const {restoreView} = require('../dist/view-state');
  try {
    await env.run('wvAddSignal -group {A {/tb/dut/clk}}; wvAddSignal -group {B {/tb/dut/valid}}');
    await page.locator('.groupRow[data-group="B"]').dragTo(
      page.locator('.groupRow[data-group="A"]'), {targetPosition: {x: 10, y: 4}}
    );
    await expect.poll(async () => (await env.viewer.ui('snapshot')).groupOrder).toEqual(['B', 'A']);
    await page.getByText('clk', {exact: true}).first().click();
    await env.run('wvAddSignal {/tb/dut/data[7:0]}');
    await expect(page.locator('.groupRow[data-group="A"]')).toContainText('A (2)');
    const tooltipToggle = page.getByRole('checkbox', {name: '悬停提示'});
    await tooltipToggle.uncheck();
    await expect(tooltipToggle).not.toBeChecked();
    await page.locator('#displayMenu summary').click();
    await page.locator('#waveRowHeight').fill('48');
    await expect.poll(() => page.locator('.row').first().evaluate(row => row.getBoundingClientRect().height)).toBe(48);
    const separator = await page.locator('#waveSplit').boundingBox();
    const width = (await page.locator('#names').boundingBox()).width;
    await page.mouse.move(separator.x + 3, separator.y + 12);
    await page.mouse.down();
    await page.mouse.move(separator.x + 140, separator.y + 12, {steps: 5});
    await page.mouse.up();
    await expect.poll(async () => (await page.locator('#names').boundingBox()).width).toBeGreaterThan(width + 80);
    const divider = page.getByRole('separator', {name:'调整信号名与数值列宽度'});
    const dividerBounds = await divider.boundingBox();
    await page.mouse.move(dividerBounds.x + 4, dividerBounds.y + 12);
    await page.mouse.down();
    await page.mouse.move(dividerBounds.x - 66, dividerBounds.y + 12, {steps:5});
    await page.mouse.up();
    await expect(divider).toHaveAttribute('aria-valuenow', '160');
    await env.run('wvZoom 10 40; wvSetCursor 20; wvSetMarker -name Result 30; waveBusLabels full');
    const state = await env.viewer.ui('snapshot');
    const filename = path.join(directory, 'demo.waveproj');
    await saveWaveProject(filename, file, state);
    await divider.dblclick({position:{x:4,y:12}});
    await expect(divider).toHaveAttribute('aria-valuenow', '90');
    await env.run('waveGroup move B A after; waveTooltip 1; waveLayout 32 30; waveBusLabels auto; wvZoomAll');
    await expect(tooltipToggle).toBeChecked();
    const project = await readWaveProject(filename);
    expect(project.waveform).toBe(file);
    await env.viewer.ui('restoreView', await restoreView(env.viewer.backend, project.view, env.viewer.meta));
    const restored = await env.viewer.ui('snapshot');
    expect(restored.groupOrder).toEqual(['B', 'A']);
    expect(restored.activeGroup).toBe('A');
    expect(restored.tooltipEnabled).toBe(false);
    expect(restored.busLabelMode).toBe('full');
    await expect(tooltipToggle).not.toBeChecked();
    expect(restored.rowHeight).toBe(48);
    expect(restored.namesFraction).toBe(state.namesFraction);
    expect(restored.valueFraction).toBe(state.valueFraction);
    await expect(divider).toHaveAttribute('aria-valuenow', '160');
    expect(restored.markers).toEqual(state.markers);
    expect([restored.start, restored.end, restored.cursorA]).toEqual([10, 40, 20]);
  } finally {
    env.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('decoder and annotation bindings survive a waveform project round trip', async ({page}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-decoder-'));
  const filename = path.join(directory, 'instructions.vcd');
  fs.writeFileSync(filename, [
    '$timescale 1 ns $end', '$scope module top $end',
    '$var wire 32 i instr [31:0] $end', '$var wire 1 v valid $end',
    '$upscope $end', '$enddefinitions $end',
    '#0', 'b' + (0x18c58553).toString(2) + ' i', '1v',
    '#20', 'b' + (0x00128293).toString(2) + ' i', '#40', '',
  ].join('\n'));
  const env = await setup(page, filename);
  try {
    const name = '{/top/instr[31:0]}';
    await env.run(`wvAddSignal ${name} /top/valid; wvSelectSignal ${name}; waveDecode set ${name} rv32-zfinx`);
    const row = page.locator('.row').first();
    await expect(row.locator('.value')).toHaveText('fdiv.s x10, x11, x12, rne');
    await env.run('wvSelectSignal /top/valid');
    const edit = row.getByRole('button', {name:'编辑 instr[31:0] 的标签和注释'});
    const otherEdit = page.locator('.row').nth(1).getByRole('button', {name:'编辑 valid 的标签和注释'});
    await expect.poll(async () => {
      const [first, second] = await Promise.all([edit.boundingBox(), otherEdit.boundingBox()]);
      return first !== null && second !== null && first.x === second.x;
    }).toBe(true);
    await edit.click();
    await expect(page.locator('#annotationSignal')).toHaveText('instr[31:0]');
    await page.getByLabel('标签（逗号分隔）').fill('CV32, ID, CV32');
    await page.getByLabel('注释', {exact: true}).fill('IF/ID 指令\n参照 valid。');
    await page.getByRole('button', {name:'保存标签和注释'}).click();
    await expect(row).toHaveAttribute('title', /#CV32 #ID/);
    await expect(row.locator('.signalTags')).toHaveCount(0);
    await page.locator('#displayMenu summary').click();
    const inlineTags = page.getByRole('checkbox', {name: '在信号名旁显示标签'});
    const decodedValues = page.getByRole('checkbox', {name: '显示解码值'});
    await expect(inlineTags).not.toBeChecked();
    await expect(decodedValues).toBeChecked();
    await inlineTags.check();
    await expect(row.locator('.signalTags .tagBadge')).toHaveText(['#CV32', '#ID']);
    await env.viewer.ui('tagAppearance', {style: 'dot', tag: 'CV32', color: '#123456'});
    await expect(row.locator('.tagStyle-dot')).toBeVisible();
    await expect(row.locator('.tagBadge').first()).toHaveCSS('--tag-color', '#123456');
    await expect(row.locator('.value')).toHaveText('fdiv.s x10, x11, x12, rne');
    await decodedValues.uncheck();
    await expect(row.locator('.value')).toHaveText('18C58553');
    await expect(row.locator('.signalTags .tagBadge')).toHaveText(['#CV32', '#ID']);
    await page.locator('#displayMenu summary').click();
    await page.locator('#toggleFilter').click();
    await page.locator('#filterSignals').fill('tag:ID');
    await expect(page.locator('.row')).toHaveCount(1);
    const events = JSON.parse(await env.run(`waveDecodeEvents ${name} 0 39`));
    expect(events.events.map(event => event[2])).toEqual(['fdiv.s x10, x11, x12, rne', 'addi x5, x5, 1']);
    const {saveWaveProject, readWaveProject} = require('../dist/project');
    const {restoreView} = require('../dist/view-state');
    const project = path.join(directory, 'instructions.waveproj');
    await saveWaveProject(project, filename, await env.viewer.ui('snapshot'));
    await page.locator('#displayMenu summary').click();
    await inlineTags.uncheck();
    await decodedValues.check();
    await page.locator('#displayMenu summary').click();
    await env.run(`waveDecode clear ${name}; waveAnnotate ${name} {} {}`);
    const view = await restoreView(env.viewer.backend, (await readWaveProject(project)).view, env.viewer.meta);
    await env.viewer.ui('restoreView', view);
    await expect(row.locator('.value')).toHaveText('18C58553');
    await expect(row.locator('.signalTags .tagBadge')).toHaveText(['#CV32', '#ID']);
    await expect(row.locator('.tagStyle-dot')).toBeVisible();
    await expect(row.locator('.tagBadge').first()).toHaveCSS('--tag-color', '#123456');
    await expect(row).toHaveAttribute('title', /参照 valid。/);
    await page.locator('#displayMenu summary').click();
    await expect(inlineTags).toBeChecked();
    await expect(decodedValues).not.toBeChecked();
    await decodedValues.check();
    await expect(row.locator('.value')).toHaveText('fdiv.s x10, x11, x12, rne');

    await page.locator('#decoderMenu > summary').click();
    await expect(page.locator('#decoderSelection')).toContainText('Zfinx');
    await page.getByRole('button', {name: '编辑此信号的自定义规则…'}).click();
    const editor = page.locator('#decoderForm');
    await editor.getByLabel('规则名称').fill('自定义指令');
    await editor.getByLabel('掩码').fill('0');
    await editor.getByLabel('显示文本').fill('未知操作');
    await editor.getByRole('button', {name: '添加规则'}).click();
    const second = editor.locator('#decoderRules tr').nth(1);
    await second.getByLabel('掩码').fill('0x100000000');
    await second.getByLabel('匹配值').fill('0x18C58553');
    await second.getByLabel('显示文本').fill('除法 rd={11:7:dec}');
    await editor.getByRole('button', {name: '应用到信号'}).click();
    await expect(editor.locator('#decoderError')).toContainText('超出位宽');
    await expect(row.locator('.value')).toHaveText('fdiv.s x10, x11, x12, rne');
    await second.getByLabel('掩码').fill('0xFFFFFFFF');
    await second.getByRole('button', {name: '上移规则'}).click();
    await editor.getByRole('button', {name: '应用到信号'}).click();
    await expect(editor).toBeHidden();
    await expect(row.locator('.value')).toHaveText('除法 rd=10');
    await saveWaveProject(project, filename, await env.viewer.ui('snapshot'));
    const savedRules = (await readWaveProject(project)).view.chosen[0].decoder.rules;
    expect(savedRules.map(rule => rule.label)).toEqual(['除法 rd={11:7:dec}', '未知操作']);
    await page.locator('#decoderMenu > summary').click();
    await expect(page.locator('#decoderSelection')).toContainText('自定义指令');
    await page.getByRole('button', {name: '清除解码'}).click();
    await expect(row.locator('.value')).toHaveText('18C58553');
  } finally {
    env.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('decoder menu lists rule files and applies edited copies of built-in rules', async ({page}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-decoder-files-'));
  const config = path.join(directory, 'wave-decoders.json');
  const groupDirectory = path.join(directory, 'wave-decoders');
  fs.mkdirSync(groupDirectory);
  const workspaceFile = path.join(groupDirectory, 'example.json');
  fs.writeFileSync(workspaceFile, JSON.stringify({
    version: 1, label: '工作区字节', profiles: [{
      id: 'workspace-data', label: '工作区数据', width: 8,
      rules: [{mask:'0x0', value:'0x0', label:'通道 {3:0:dec}'}],
    }],
  }));
  const env = await setup(page, path.resolve(__dirname, '../examples/demo.vcd'), undefined, config);
  try {
    await env.run('wvAddSignal {/tb/dut/data[7:0]}; wvSetCursor 20');
    const menu = page.locator('#decoderMenu');
    await menu.locator('summary').first().click();
    const uart = menu.locator('details[data-group="builtin/uart"]');
    await uart.locator('summary').click();
    await uart.getByRole('radio', {name:'UART 数据字节'}).check();
    await expect(uart.getByRole('radio', {name:'UART 数据字节'})).toBeChecked();
    await expect(page.locator('.row .value')).toHaveText('UART 0x2a');

    await uart.getByRole('button', {name:'编辑副本… UART 数据字节'}).click();
    const form = page.locator('#decoderForm');
    await form.getByLabel('规则名称').fill('串口副本');
    await form.getByLabel('显示文本').last().fill('串口 {7:0:hex}');
    await form.getByRole('button', {name:'保存副本并应用'}).click();
    await expect(form).toBeHidden();
    await expect(page.locator('.row .value')).toHaveText('串口 0x2a');
    const files = fs.readdirSync(groupDirectory);
    const copy = files.find(name => /^uart-byte-copy-/.test(name));
    expect(copy).toBeTruthy();
    await menu.locator('summary').first().click();
    await expect(menu.locator(`details[data-group="workspace/${copy}"]`).getByRole('radio', {name:'串口副本'})).toBeChecked();
    await uart.locator('summary').click();
    await uart.getByRole('radio', {name:'UART 数据字节'}).check();
    await expect(page.locator('.row .value')).toHaveText('UART 0x2a');

    const workspace = menu.locator('details[data-group="workspace/example.json"]');
    await workspace.locator('summary').click();
    await workspace.getByRole('button', {name:'编辑… 工作区数据'}).click();
    await form.getByLabel('显示文本').fill('数据 {3:0:dec}');
    await form.getByRole('button', {name:'保存并应用'}).click();
    await expect(page.locator('.row .value')).toHaveText('数据 10');
    expect(JSON.parse(fs.readFileSync(workspaceFile)).profiles[0].rules[0].label).toBe('数据 {3:0:dec}');
  } finally {
    env.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

for (const origin of [0n, 9007199254740993n]) {
test('UART frame parameters and rule branches decode a serial waveform at ' + origin, async ({page}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-uart-'));
  const filename = path.join(directory, 'uart.vcd');
  const events = ['$timescale 1 ns $end', '$scope module top $end', '$var wire 1 u tx $end',
    '$upscope $end', '$enddefinitions $end', '#0', '0u'];
  const tick = offset => String(origin + BigInt(offset));
  function frame(start, word, parity) {
    const bits = [0, ...Array.from({length: 7}, (_, i) => (word >> (6 - i)) & 1), parity, 1, 1];
    bits.forEach((bit, i) => events.push('#' + tick(start + i * 1000), (1 - bit) + 'u'));
  }
  frame(1000, 0x53, 0);
  frame(12000, 0x52, 0);
  events.push('#' + tick(25000), '');
  fs.writeFileSync(filename, events.join('\n'));
  const env = await setup(page, filename, undefined, path.join(directory, 'wave-decoders.json'));
  try {
    await env.run(`wvAddSignal {/top/tx}; wvZoom ${tick(4000)} ${tick(22000)}; wvSetCursor ${tick(4500)}`);
    const menu = page.locator('#decoderMenu');
    await menu.locator('summary').first().click();
    const uart = menu.locator('details[data-group="builtin/uart"]');
    await uart.locator('summary').click();
    await uart.getByRole('button', {name:'编辑副本… UART 串行帧 · 115200 8N1'}).click();
    const form = page.locator('#decoderForm');
    await form.getByLabel('波特率').fill('1000000');
    await form.getByLabel('数据位').selectOption('7');
    await form.getByLabel('校验').selectOption('even');
    await form.getByLabel('停止位').selectOption('2');
    await form.getByLabel('位序').selectOption('msb');
    await form.getByRole('checkbox', {name:'反相'}).check();
    await form.getByRole('button', {name:'添加规则'}).click();
    await form.getByLabel('掩码').fill('0');
    await form.getByLabel('显示文本').fill('数据');
    await form.getByText('条件分支', {exact:true}).click();
    await form.getByLabel('条件分支 JSON').fill(JSON.stringify([{
      when:[{mask:'0x40',value:'0x40'},{mask:'0x1',value:'0x1'}],
      label:'命令 {6:0:dec}',
    }]));
    await form.getByRole('button', {name:'保存副本并应用'}).click();
    await expect(page.locator('.row .value')).toHaveText('命令 83');
    const result = JSON.parse(await env.run(`waveDecodeEvents {/top/tx} ${tick(4000)} ${tick(22000)}`));
    expect(result.frames).toEqual([
      {start:tick(1000),end:tick(12000),word:83,errors:[],label:'命令 83'},
      {start:tick(12000),end:tick(23000),word:82,errors:['parity'],label:'数据 · 校验错误'},
    ]);
    expect(result.truncated).toBe(false);
    const project = (await env.viewer.ui('snapshot')).chosen[0].decoder;
    expect(project.uart).toEqual({baud:1000000,dataBits:7,parity:'even',stopBits:2,bitOrder:'msb',inverted:true});
    expect(project.rules[0].branches).toHaveLength(1);
  } finally {
    env.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});
}

test('waveform clips preserve initial values, reopen as VCD and return PNG through MCP', async ({page}) => {
  const file = path.resolve(__dirname, '../examples/demo.vcd');
  const env = await setup(page, file);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-clip-test-'));
  const {collectClip, serializeClip} = require('../dist/wave-clip');
  const {serveWaveMcp} = require('../dist/mcp');
  const {spawn} = require('node:child_process');
  const readline = require('node:readline');
  const backend = new Backend(path.resolve(__dirname, '../bin/wave-backend'));
  let host;
  let client;
  let replies;
  try {
    await env.run('wvAddSignal -group {CPU {/tb/dut/clk} {/tb/dut/data[7:0]}}; wvSelectSignal {/tb/dut/data[7:0]}');
    await env.run('wvSetCursor 17; wvSetMarker 37');
    const clip = await collectClip(env.viewer, {range: 'cursors'}, true);
    expect(clip.traces).toHaveLength(1);
    expect(clip.traces[0].events).toEqual([['17', '00000000'], ['20', '00101010'], ['30', '11110000']]);
    expect(serializeClip(clip, 'csv')).toContain('"tb.dut.data[7:0]",17,"1ns","00000000",false');
    const filename = path.join(directory, 'clip.vcd');
    fs.writeFileSync(filename, serializeClip(clip, 'vcd'));
    const meta = await backend.request('open', {path: filename});
    expect([meta.start, meta.end, meta.scale]).toEqual(['0', '20', '1ns']);
    const id = meta.signals[0].id;
    const data = await backend.request('query', {signals: [id], start: '0', end: '20', limit: 10});
    expect(data[id].events).toEqual([['0', '00000000'], ['3', '00101010'], ['13', '11110000']]);

    await new Promise((resolve, reject) => {
      host = serveWaveMcp(directory, async (name, args) => {
        if (name === 'wave_list') return {selected: file, views: [file]};
        const segment = await collectClip(env.viewer, args, name === 'wave_clip');
        if (name === 'wave_clip') return segment;
        expect(name).toBe('wave_export');
        return {start: segment.start, imagePng: await env.viewer.ui('renderClipImage', segment)};
      }, (message) => String(message).startsWith('MCP socket ') ? resolve() : reject(Error(message)));
    });
    client = spawn(process.execPath, [path.resolve(__dirname, '../dist/mcp.js'), directory], {stdio: ['pipe', 'pipe', 'inherit']});
    replies = readline.createInterface({input: client.stdout});
    const lines = replies[Symbol.asyncIterator]();
    async function call(id, name, args) {
      client.stdin.write(JSON.stringify({
        jsonrpc: '2.0', id, method: 'tools/call', params: {name, arguments: args},
      }) + '\n');
      const reply = JSON.parse((await lines.next()).value);
      expect(reply.id).toBe(id);
      expect(reply.result.isError, JSON.stringify(reply.result)).toBeUndefined();
      return reply.result.content;
    }
    const args = {start: '17', end: '37', signals: ['/tb/dut/data[5]']};
    const [content] = await call(1, 'wave_clip', args);
    expect(JSON.parse(content.text).traces[0].events).toEqual([['17', '0'], ['20', '1']]);
    const [, png] = await call(2, 'wave_export', {...args, format: 'png'});
    expect(png.mimeType).toBe('image/png');
    expect(Buffer.from(png.data, 'base64').subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const truncated = await collectClip(env.viewer, {...args, limit: 1}, true);
    expect(truncated.truncated).toBe(true);
  } finally {
    replies?.close();
    client?.stdin.end();
    host?.dispose();
    backend.dispose();
    env.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('transaction rows accept only the current request and keep bindings across restore', async ({page}) => {
  const env = await setup(page, path.resolve(__dirname, '../examples/demo.vcd'));
  const first = {instanceId: 'first', decoderId: 'sample.lua', engine: 'lua', bindings: {data: 'tb.dut.data[7:0]'}};
  const second = {instanceId: 'second', decoderId: 'sample.javascript', engine: 'javascript', bindings: {data: 'tb.dut.data[7:0]'}};
  const row = index => page.locator('#decoderTracks .decoderTrack').nth(index);
  try {
    await env.viewer.ui('decoderAttach', first);
    await env.viewer.ui('decoderAttach', second);
    await expect.poll(() => env.decoderRequests.length).toBe(2);
    const [a, b] = env.decoderRequests;
    const send = (request, instanceId, label) => env.send({
      type: 'waveDecoderResult', request, instanceId,
      decoded: {transactions: [{start: '12', end: '23', label, fields: {value: '42'}}], warnings: [], truncated: false},
    });
    await send(a.request, 'first', 'Lua transaction');
    await send(b.request, 'second', 'JS transaction');
    await expect(row(0).locator('.decoderTransaction')).toHaveText('Lua transaction');
    await expect(row(1).locator('.decoderTransaction')).toHaveText('JS transaction');
    await row(0).locator('.decoderTransaction').click();
    await expect(page.locator('#cursorAInput')).toHaveValue('12');
    const inspector = page.locator('#protocolDetails');
    await expect(inspector).toContainText('Lua transaction');
    await row(1).locator('.decoderTransaction').click();
    await expect(inspector).toContainText('JS transaction');
    await expect(page.locator('#protocolDetailInterface')).toHaveText('second');
    await expect(row(0).locator('.decoderTransaction.selected')).toHaveCount(0);
    const firstInterface = page.locator('#protocolInterfaces > details').first();
    await firstInterface.locator(':scope > summary').click();
    await firstInterface.getByRole('listbox').selectOption('0');
    await expect(inspector).toContainText('Lua transaction');
    await row(0).getByRole('button', {name:'接口操作'}).click();
    await row(0).getByRole('button', {name: '取消', exact: true}).click();
    await send(a.request, 'first', 'late result');
    await expect(row(0).locator('.decoderTrackStatus')).toHaveText('已取消');
    const snapshot = await env.viewer.ui('snapshot');
    expect(snapshot.decoderInstances).toEqual([first, second]);
    await env.viewer.ui('decoderDetach', {instanceId: 'second'});
    await expect(page.locator('#decoderTracks .decoderTrack')).toHaveCount(1);
    await env.viewer.ui('restoreView', snapshot);
    await expect(page.locator('#decoderTracks .decoderTrack')).toHaveCount(2);
    await expect.poll(() => env.decoderRequests.length).toBe(4);
    expect(env.decoderRequests[2].start).toBe(a.start);
    expect(env.decoderRequests[2].end).toBe(a.end);
    for (const query of env.decoderRequests.slice(2))
      await send(query.request, query.instance.instanceId, query.instance.instanceId);
    await env.run('wvZoom 10 20');
    expect(await env.viewer.ui('snapshot')).toMatchObject({start: 10, end: 20});
    await expect(row(1).locator('.decoderTransaction')).toHaveText('second');
    // Allow a debounced query to reach the host if the cache missed.
    await page.waitForTimeout(100);
    expect(env.decoderRequests).toHaveLength(4);

    const report = process.env.WAVE_DECODER_UI_REPORT;
    if (report) {
      const results = [];
      for (const count of [32, 512, 2048]) {
        const runs = [];
        for (let index = 0; index < 16; ++index) {
          const previous = env.decoderRequests.length;
          await env.viewer.ui('decoderReload', {instanceId: 'second'});
          await expect.poll(() => env.decoderRequests.length).toBe(previous + 1);
          const request = env.decoderRequests.at(-1).request;
          const elapsed = await page.evaluate(({request, count}) => {
            const lane = [...document.querySelectorAll('#decoderTracks .decoderTrack')].at(-1);
            const decoded = {transactions: Array.from({length: count}, (_, index) => ({
              start: '12', end: '13', label: String(index),
            })), warnings: [], truncated: false};
            const started = performance.now();
            window.dispatchEvent(new MessageEvent('message', {data: {
              type: 'waveDecoderResult', request, instanceId: 'second', decoded,
            }}));
            lane.querySelector('.decoderTransaction:last-child').getBoundingClientRect();
            return performance.now() - started;
          }, {request, count});
          if (index) runs.push(elapsed);
        }
        runs.sort((a, b) => a - b);
        const at = q => runs[Math.ceil(q * runs.length) - 1];
        results.push({count, p50: at(0.5), p95: at(0.95), p99: at(0.99)});
      }
      fs.writeFileSync(report, JSON.stringify({chromium: page.context().browser().version(), repeats: 15, results}, null, 2) + '\n');
    }
  } finally {
    env.dispose();
  }
});

test('mixed wave rows preserve real cursor values and Tcl range measurements', async ({page}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-real-ui-'));
  const filename = path.join(directory, 'mixed.vcd');
  fs.writeFileSync(filename, [
    '$timescale 1ns $end', '$scope module tb $end', '$var real 64 ! voltage $end',
    '$var wire 1 " ready $end', '$upscope $end', '$enddefinitions $end',
    '#0', 'r-0.125 !', '0"', '#4', 'r0.125 !', '#9', 'r0.9 !', '1"', '#17',
  ].join('\n') + '\n');
  const env = await setup(page, filename);
  try {
    await env.run('wvAddSignal /tb/voltage /tb/ready; wvSetCursor 9');
    await expect(page.locator('.row').nth(0).locator('.value')).toHaveText('0.9');
    await expect(page.locator('.row').nth(1).locator('.value')).toHaveText('1');
    await page.locator('.row').nth(0).click();
    await page.locator('.row').nth(1).click({modifiers:['Control']});
    await clickTool(page, '#mathMenu [data-action=math-adc]');
    await expect.poll(() => env.mathRequests).toMatchObject([
      { type: 'waveMath', operation: 'adc', signals: [{name:'voltage'}, {name:'ready'}] },
    ]);
    const answers = ['0, 1, 3', '0', 'adc_code'];
    const code = {
      window: {
        showInputBox: async () => answers.shift(),
        showQuickPick: async (choices) => choices[0],
      },
    };
    env.viewer.panel = {webview: {postMessage: env.send}};
    await require('../dist/wave-math-editor').showWaveMath(
      code, env.viewer, 'adc', env.mathRequests[0].signals, undefined,
      (work) => work(), async () => { throw Error('unexpected open'); },
    );
    await expect(page.locator('.row')).toHaveCount(3);
    await expect(page.locator('.row').last().locator('.value')).toHaveText('6');
    const snapshot = await env.viewer.ui('snapshot');
    expect(snapshot.virtualDefinitions[0].definition.samples).toEqual([['0','xxx'], ['9','110']]);
    expect(await env.run('wvGetSigValueByTime /tb/voltage -time 1')).toBe('-0.125');
    const stats = JSON.parse(await env.run('waveMeasureAnalog /tb/voltage 0 9'));
    expect(stats).toMatchObject({min: -0.125, max: 0.125, rms: 0.125, coveredTicks: '9'});
  } finally {
    env.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('dense waveforms fill the viewport and analog scales restore per channel', async ({page}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-overview-ui-'));
  const filename = path.join(directory, 'dense.vcd');
  fs.writeFileSync(filename, [
    '$timescale 1ns $end', '$scope module tb $end', '$var real 64 ! voltage $end',
    '$var real 64 " current $end', '$upscope $end', '$enddefinitions $end',
    '#0', 'r0 !', 'r10 "', '#4', 'r0.125 !', '#9', 'r0.9 !', '#12', 'r3 !', '#17',
  ].join('\n') + '\n');
  const env = await setup(page, filename, undefined, undefined, {independent:true,queryLimit:2});
  try {
    await env.run('wvAddSignal /tb/voltage /tb/current; wvSetCursor 15');
    await expect(page.locator('#status')).toContainText('波形概览');
    await expect(page.locator('.row .value').first()).toHaveText('3');
    const [voltage] = env.viewer.meta.signals;
    const extrema = await env.viewer.backend.request('overview', {
      name: voltage.id, start: '4', end: '9', bins: 1,
    });
    expect(extrema).toEqual([['4','9','0.125','0.9']]);
    await page.locator('.row').first().click();
    await clickTool(page, '[data-action=analogScale]');
    await page.locator('#analogScaleMode').selectOption('manual');
    await page.locator('#analogScaleMin').fill('-1');
    await page.locator('#analogScaleMax').fill('2');
    await page.locator('#analogScaleForm [type=submit]').click();
    const snapshot = await env.viewer.ui('snapshot');
    expect(snapshot.chosen[0].analogScale).toEqual({mode:'manual',min:-1,max:2});
    expect(snapshot.chosen[1].analogScale).toBeUndefined();
    await env.viewer.ui('restoreView', snapshot);
    await clickTool(page, '[data-action=analogScale]');
    await expect(page.locator('#analogScaleMin')).toHaveValue('-1');
    await page.locator('#analogScaleMode').selectOption('window');
    await page.locator('#analogScaleStart').fill('4');
    await page.locator('#analogScaleEnd').fill('9');
    await page.locator('#analogScaleForm [type=submit]').click();
    expect((await env.viewer.ui('snapshot')).chosen[0].analogScale)
      .toEqual({mode:'window',start:4,end:9});
  } finally {
    env.dispose();
    fs.rmSync(directory, {recursive:true, force:true});
  }
});

test('analog scale windows preserve adjacent large ticks outside the viewport', async ({page}, testInfo) => {
  const start = '9007199254740992';
  const end = '9007199254740993';
  const filename = process.env.WAVE_TEST_U64_ANALOG || testInfo.outputPath('large-analog.vcd');
  if (!process.env.WAVE_TEST_U64_ANALOG) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, [
      '$timescale 1ps $end', '$scope module tb $end', '$var real 64 ! voltage $end',
      '$upscope $end', '$enddefinitions $end', '#0', 'r-10 !',
      '#' + start, 'r0.125 !', '#' + end, 'r0.9 !', '#9007199254740994', 'r3 !',
    ].join('\n') + '\n');
  }
  const env = await setup(page, filename, undefined, undefined, { independent: true });
  try {
    const { restoreView } = require('../dist/view-state');
    const reads = [];
    const { backend, meta } = env.viewer;
    const request = backend.request.bind(backend);
    backend.request = async (method, args) => {
      const result = await request(method, args);
      if (method === 'overview' && args.bins === 1) reads.push({ args, result });
      return result;
    };
    await env.run('wvSetWindowTimeUnit 1 ns; wvSetCursor 9007199254740.993');
    expect((await env.viewer.ui('snapshot')).cursorA).toBe(end);
    expect(await env.run('wvGetSigValueByTime /tb/voltage -time 9007199254740.992')).toBe('0.125');
    expect(await env.run('wvGetSigValueByTime /tb/voltage -time 9007199254740.993')).toBe('0.9');
    const history = JSON.parse(await env.run('waveGetEvents /tb/voltage 9007199254740.992 9007199254740.993'));
    expect(history.events.map(([time, value]) => [time, Number(value)])).toEqual([
      ['9007199254740.992', 0.125], ['9007199254740.993', 0.9],
    ]);
    await env.run('wvSetWindowTimeUnit 1 ps');
    await env.run('wvAddSignal /tb/voltage');
    await env.viewer.ui('window', { start: 0, end: 2 });
    await clickTool(page, '[data-action=analogScale]');
    await page.locator('#analogScaleMode').selectOption('window');
    await page.locator('#analogScaleStart').fill(start);
    await page.locator('#analogScaleEnd').fill(end);
    await page.locator('#analogScaleForm [type=submit]').click();
    await expect.poll(() => reads.at(-1)).toEqual({
      args: { name: meta.signals.find(signal => signal.name === 'voltage').id, start, end, bins: 1 },
      result: [[start, end, '0.125', '0.9']],
    });
    const saved = JSON.parse(JSON.stringify(await env.viewer.ui('snapshot')));
    expect(saved.chosen[0].analogScale).toEqual({ mode: 'window', start, end });
    await env.viewer.ui('restoreView', await restoreView(backend, saved, meta));
    await clickTool(page, '[data-action=analogScale]');
    await expect(page.locator('#analogScaleStart')).toHaveValue(start);
    await expect(page.locator('#analogScaleEnd')).toHaveValue(end);
  } finally {
    env.dispose();
  }
});

test('AMS viewport reuses the prefetched overview and refills before the edge', async ({page}) => {
  test.skip(!process.env.WAVE_TEST_AMS_SHM, 'Set WAVE_TEST_AMS_SHM to the SAR ADC database');
  const env = await setup(page, process.env.WAVE_TEST_AMS_SHM, undefined, undefined,
    {independent: true, queryLimit: 20});
  const viewportQueries = () => env.queries.filter(query => typeof query.request === 'number');
  const move = (start, end) => env.viewer.ui('window', {start, end});
  try {
    await move(1400000000, 1500000000);
    await env.run('wvAddSignal /sar_adc_ams_tb/I_BRIDGE/I_ANA/topp');
    await expect(page.locator('#status')).toContainText('波形概览 · 1 条信号');
    expect(viewportQueries().map(({start, end}) => [start, end]))
      .toEqual([[1300000000, 1600000000]]);

    // Move within the buffer, then shrink the view while the requested
    // resolution can still be rendered from the prefetched overview.
    await move(1430000000, 1530000000);
    await move(1380000000, 1480000000);
    await move(1410000000, 1490000000);
    await expect(page.locator('#status')).toContainText('波形概览 · 1 条信号');
    expect(viewportQueries()).toHaveLength(1);

    await move(1505000000, 1585000000);
    await expect.poll(() => viewportQueries().length).toBe(2);
    expect(viewportQueries().at(-1)).toMatchObject({start: 1425000000, end: 1665000000});
    await expect(page.locator('#status')).toContainText('波形概览 · 1 条信号');

    await move(1510100000, 1510101000);
    await expect.poll(() => viewportQueries().length).toBe(3);
    await expect(page.locator('#status')).not.toContainText('波形概览');
  } finally {
    env.dispose();
  }
});

test('amplitude cursor toolbar uses the pinned analog axis and leaves time cursors independent', async ({page}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-amplitude-ui-'));
  const filename = path.join(directory, 'amplitude.vcd');
  fs.writeFileSync(filename, [
    '$timescale 1ns $end', '$scope module tb $end', '$var real 64 ! voltage $end',
    '$var real 64 " current $end', '$var wire 1 # clock $end',
    '$upscope $end', '$enddefinitions $end',
    '#0', 'r-2 !', 'r10 "', '0#', '#4', 'r2 !', 'r20 "', '1#', '#12', '0#',
  ].join('\n') + '\n');
  const env = await setup(page, filename, undefined, undefined, {independent:true});
  try {
    await env.run('wvAddSignal /tb/voltage /tb/current /tb/clock; wvSetCursor 3; wvSetMarker 9');
    const time = page.getByRole('toolbar', {name:'游标', exact:true});
    const toggle = time.getByRole('button', {name:'幅值', exact:true});
    const amplitude = page.getByRole('toolbar', {name:'幅值游标'});
    const y1 = amplitude.getByRole('textbox', {name:'Y1 幅值'});
    const y2 = amplitude.getByRole('textbox', {name:'Y2 幅值'});
    const first = page.getByRole('slider', {name:'拖动 Y1 幅值游标'});
    const second = page.getByRole('slider', {name:'拖动 Y2 幅值游标'});
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.locator('.row').nth(0).click();
    await env.send({type:'analogUnit', signal:env.viewer.meta.signals.find(s => s.name === 'voltage'), unit:'V'});
    await toggle.click();
    await expect(y1).toHaveValue('1');
    await expect(y2).toHaveValue('-1');
    await expect(amplitude.locator('output')).toHaveText('ΔY 2 V');
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();

    const handle = await first.boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, handle.y - 15, {steps:4});
    await page.mouse.up();
    await expect(y1).toHaveValue('2');
    await expect(time.getByRole('textbox', {name:'Cursor A'})).toHaveValue('3');
    await expect(time.getByRole('textbox', {name:'Cursor B'})).toHaveValue('9');

    await y2.fill('-3.125');
    await y2.press('Enter');
    await expect(amplitude.locator('output')).toHaveText('ΔY 5.125 V');
    await expect(second).toHaveAttribute('aria-valuetext', '-3.125 V（超出当前纵轴）');
    await second.press('Home');
    await expect(y2).toHaveValue('-2');

    await page.locator('.row').nth(1).click();
    await expect(amplitude.locator('#amplitudeCursorSource')).toHaveText('voltage · V');
    await amplitude.getByRole('button', {name:'使用选中通道'}).click();
    await expect(amplitude.locator('#amplitudeCursorSource')).toHaveText('current');
    await expect(y1).toHaveValue('17.5');
    await expect(y2).toHaveValue('12.5');
    await toggle.click();
    await expect(amplitude).toBeHidden();
    await expect(first).toBeHidden();
    await toggle.click();
    await expect(y1).toHaveValue('17.5');
  } finally {
    env.dispose();
    fs.rmSync(directory, {recursive:true, force:true});
  }
});

test('measurement cards follow the gate and keep results across docked and floating layouts', async ({page}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-measurement-ui-'));
  const filename = path.join(directory, 'clock.vcd');
  fs.writeFileSync(filename, [
    '$timescale 1us $end', '$scope module tb $end', '$var wire 1 ! clk $end',
    '$var wire 1 " gated $end', '$var wire 1 # divided $end', '$var real 64 % voltage $end',
    '$upscope $end', '$enddefinitions $end',
    '#0', '0!', '0"', '0#', 'r0 %', '#1', '1!', '#2', '1#', '#3', '1"', '#5', '0!', 'r2 %',
    '#8', '0#', '#9', '1!', '#10', 'r0 %', '#13', '0!', '#14', '1#', '#15', 'r2 %',
    '#17', '1!', '#20', 'r0 %', '#21', '0!', '0#', '#25', 'r2 %',
  ].join('\n') + '\n');
  const env = await setup(page, filename);
  try {
    await env.run('wvAddSignal /tb/clk /tb/gated /tb/divided /tb/voltage; wvSetCursor 1; wvSetMarker 21');
    const panel = page.locator('#measurementPanel');
    const layout = panel.getByLabel('测量显示方式');
    const trackHeight = () => page.locator('#tracks').evaluate(e => e.clientHeight);
    const emptyHeight = await trackHeight();
    const clocks = panel.getByRole('region', {name: '脉宽、周期、频率和占空比'});
    const pulse = clocks.filter({has: page.locator('.measurement-card-source').getByText('clk', {exact:true})});
    const gated = clocks.filter({has: page.locator('.measurement-card-source').getByText('gated', {exact:true})});
    await page.locator('.row').first().click();
    await page.locator('.row').nth(1).click({modifiers:['Control']});
    await clickTool(page, '[data-action=measure-pulse]');
    await expect(clocks).toHaveCount(2);
    await expect(pulse.getByRole('row', {name: /^平均周期 /})).toContainText('8 µs');
    await expect(pulse.getByRole('row').filter({hasText: '高电平占空比'})).toContainText('50 %');
    await expect(pulse.getByRole('row').filter({hasText: '频率'})).toContainText('125 kHz');
    await expect(gated.getByRole('row', {name: /^上升沿 /})).toContainText('1');
    await expect.poll(trackHeight).toBeLessThan(emptyHeight);

    await layout.selectOption('floating');
    await expect.poll(trackHeight).toBe(emptyHeight);
    await expect(pulse.getByRole('row', {name: /^平均周期 /})).toContainText('8 µs');
    const move = panel.getByRole('button', {name:'移动浮动测量面板'});
    const before = await panel.boundingBox();
    const handle = await move.boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 - 30, handle.y + handle.height / 2 - 50, {steps:3});
    await page.mouse.up();
    await expect.poll(async () => (await panel.boundingBox()).y).toBeLessThan(before.y - 30);

    await panel.getByLabel('添加测量', {exact:true}).selectOption('measure-pulse');
    await expect(clocks).toHaveCount(2);
    await panel.getByLabel('添加测量', {exact:true}).selectOption('measure-delay');
    const delay = panel.getByRole('region', {name: '双通道延时、相位和建立／保持时间'});
    await expect(delay.getByRole('row').filter({hasText: '首个上升沿延时'})).toContainText('2 µs');
    await expect(delay.getByRole('row').filter({hasText: '最小建立时间 · 上升沿'})).toContainText('2 µs');
    await clickTool(page, '[data-action=measure-cursors]');
    const cursors = panel.getByRole('region', {name: 'A/B 游标读数与差值'});
    await expect(cursors.getByRole('row').filter({hasText: 'clk'})).toContainText('A 1 · B 0');

    await env.run('wvSetMarker 17');
    await expect(cursors.getByRole('row').filter({hasText: 'clk'})).toContainText('A 1 · B 1');
    await expect(pulse.getByRole('row').filter({hasText: '测量区间'})).toContainText('17 µs');
    await expect(gated.getByRole('row').filter({hasText: '测量区间'})).toContainText('17 µs');
    await expect(delay.getByRole('row').filter({hasText: '测量区间'})).toContainText('17 µs');
    const sourceDialog = page.locator('#measurementSourceDialog');
    const choose = async (text) => {
      await sourceDialog.getByRole('searchbox').fill(text);
      const option = sourceDialog.getByRole('option').filter({hasText: text});
      await expect(option).toHaveCount(1);
      const value = await option.getAttribute('value');
      await sourceDialog.getByRole('listbox').selectOption(value);
      await sourceDialog.getByRole('button', {name: '绑定'}).click();
      await expect(sourceDialog).toBeHidden();
    };
    await pulse.getByRole('button', {name: '更换通道 · clk'}).click();
    await choose('divided');
    const divided = clocks.filter({has: page.locator('.measurement-card-source').getByText('divided', {exact:true})});
    await expect(divided.getByRole('row', {name: /^平均周期 /})).toContainText('12 µs');
    await expect(gated.getByRole('row', {name: /^上升沿 /})).toContainText('1');
    await expect(clocks).toHaveCount(2);
    await delay.getByRole('button', {name: '更换源 / 数据 · clk'}).click();
    await choose('gated');
    await expect(delay.getByRole('button', {name: '更换源 / 数据 · gated'})).toBeVisible();
    await expect(delay.getByRole('button', {name: '更换目标 / 时钟 · clk'})).toBeVisible();
    await expect(delay.getByRole('row').filter({hasText: '首个上升沿延时'})).toContainText('-2 µs');
    await layout.selectOption('docked');
    await expect.poll(trackHeight).toBeLessThan(emptyHeight);
    await expect(move).toBeHidden();
    await panel.getByLabel('测量区间').selectOption('full');
    await expect(divided.getByRole('row').filter({hasText: '测量区间'})).toContainText('25 µs');
    await panel.getByRole('button', {name: '收起'}).click();
    await expect(divided).toBeHidden();
    await panel.getByRole('button', {name: '展开'}).click();
    await expect(divided).toBeVisible();
    await delay.getByRole('button', {name: '移除此项测量'}).click();
    await expect(delay).toHaveCount(0);
    await expect(divided).toBeVisible();
    await panel.getByRole('button', {name: '清空'}).click();
    await expect(panel).toBeHidden();

    await page.locator('.row').nth(3).click();
    await page.locator('.row').nth(0).click({modifiers:['Control']});
    await clickTool(page, '[data-action=measure-pulse]');
    await expect(clocks).toHaveCount(2);
    const voltage = clocks.filter({has: page.locator('.measurement-card-source').getByText('voltage', {exact:true})});
    await expect(voltage.getByRole('row', {name: /^平均周期 /})).toContainText('10 µs');
    await expect(voltage.getByRole('row', {name: /^高电平占空比 /})).toContainText('50 %');
    await pulse.getByRole('button', {name:'更换通道 · clk'}).click();
    await choose('divided');
    await divided.getByRole('button', {name:'更换通道 · divided'}).click();
    await expect(sourceDialog.getByRole('option').filter({hasText:'voltage'})).toBeVisible();
    await sourceDialog.getByRole('button', {name:'取消'}).click();
  } finally {
    env.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

async function openSchematic(page, persistent = false) {
  await page.addInitScript(persistent => {
    window.acquireVsCodeApi = () => ({
      postMessage: window.bridge,
      ...(persistent ? {
        getState: () => JSON.parse(sessionStorage.getItem('schematic')),
        setState: state => sessionStorage.setItem('schematic', JSON.stringify(state)),
      } : {}),
    });
  }, persistent);
  await page.route('http://schematic.test/**', async route => {
    const name = new URL(route.request().url()).pathname.slice(1) || 'schematic.html';
    if (!['schematic.html', 'schematic.js', 'schematic.css'].includes(name)) return route.abort();
    let body = fs.readFileSync(path.resolve(__dirname, name.endsWith('.js') ? '../dist/webview' : '../media', name), 'utf8');
    if (name === 'schematic.html') body = body.replaceAll('{{csp}}', 'http://schematic.test').replaceAll('{{nonce}}', 'testnonce').replace('{{css}}', '/schematic.css').replace('{{script}}', '/schematic.js');
    await route.fulfill({body, contentType: name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html'});
  });
  await page.goto('http://schematic.test/');
}

test('trace node menu binds the clicked input to source and waveform across graph changes', async ({page}) => {
  const messages = [];
  await page.exposeFunction('bridge', message => messages.push(message));
  await openSchematic(page);
  const draw = revision => page.evaluate(revision => window.dispatchEvent(new MessageEvent('message', {data: {
    type: 'schematic', traceSnapshot: true, title: 'Bus contention', revision,
    graph: {
      root: 'q', partial: false,
      nodes: [
        {id: 'q', label: 'q', detail: 'X', kind: 'signal', wave: true},
        {id: 'driver', label: 'assign', detail: 'L6', kind: 'logic', source: true},
        {id: 'input', label: 'data', detail: 'L14', kind: 'signal', source: true, wave: true},
      ],
      edges: [{from: 'input', to: 'driver'}, {from: 'driver', to: 'q'}],
    },
  }})), revision);
  await draw(4);
  const input = page.locator('.node[aria-label="data"]');
  const menu = page.getByRole('menu');
  await input.click({button: 'right'});
  await expect(menu.getByRole('menuitem')).toHaveText(['查看源码', '加入波形']);
  await menu.getByText('查看源码').click();
  await expect.poll(() => messages.at(-1)).toEqual({type: 'source', id: 'input', revision: 4});
  await expect(menu).toBeHidden();
  await input.press('Shift+F10');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => messages.at(-1)).toEqual({type: 'wave', id: 'input', revision: 4});
  await page.locator('.node[aria-label="assign"]').click({button: 'right'});
  await expect(menu.getByRole('menuitem')).toHaveText(['查看源码']);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await page.locator('.node.root').click({button: 'right'});
  await expect(menu.getByRole('menuitem')).toHaveText(['加入波形']);
  await draw(5);
  await expect(menu).toBeHidden();
  await expect(page.locator('#selected')).toContainText('q');
  expect(messages.filter(message => message.type !== 'ready')).toHaveLength(2);
});

test('long trace paths open at the root and keep the node menu across changes in footer height', async ({page}) => {
  const messages = [];
  await page.exposeFunction('bridge', message => messages.push(message));
  await openSchematic(page);
  const draw = initialSelection => page.evaluate(initialSelection => {
    const nodes = Array.from({length: 49}, (_, index) => ({
      id: `node-${index}`, label: `stage_${index}`, instance: 'tb.dut',
      kind: index % 2 ? 'logic' : 'signal', wave: index % 2 === 0, source: true,
      detail: index === 2 ? 'tick 9 · ' + 'branch entry #1234 · '.repeat(40) : `tick ${index}`,
    }));
    if (initialSelection) nodes.at(-1).kind = 'gap';
    const edges = nodes.slice(1).map((node, index) => ({from: node.id, to: nodes[index].id}));
    window.dispatchEvent(new MessageEvent('message', {data: {
      type: 'schematic', traceSnapshot: true, title: 'Trace path · ' + 'tb.dut.'.repeat(12) + 'stage_0 @445000', revision: 12,
      graph: {root: nodes[0].id, initialSelection, nodes, edges, partial: true},
    }}));
  }, initialSelection);
  await draw();
  const root = page.locator('.node.root');
  await expect(root).toBeInViewport();
  const height = (await root.boundingBox()).height;
  expect(height).toBeGreaterThan(30);
  await page.locator('#fit').click();
  expect((await root.boundingBox()).height).toBeLessThan(height / 2);
  const locate = page.getByRole('combobox', {name: '定位信号'});
  await locate.selectOption('node-48');
  await expect(page.locator('.node.selected')).toHaveAttribute('aria-label', 'stage_48');
  await expect(page.locator('.node.selected')).toBeInViewport();
  await locate.selectOption('node-24');
  await page.setViewportSize({width: 375, height: 700});
  await expect.poll(async () => {
    const box = await page.locator('.node.selected').boundingBox();
    return Math.abs(box.x + box.width / 2 - 375 / 2);
  }).toBeLessThan(2);
  const suffix = await page.locator('#title').evaluate(title => {
    const range = document.createRange();
    range.selectNodeContents(title);
    range.setStart(title.firstChild, title.textContent.indexOf('stage_0'));
    const bounds = range.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth;
  });
  expect(suffix).toBe(true);
  await locate.selectOption('node-2');
  await expect(page.locator('#selected')).toContainText('branch entry #1234');
  expect((await page.locator('#selected').boundingBox()).width).toBeGreaterThan(330);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await page.locator('#out').click();
  await page.locator('#out').click();
  await expect(page.locator('.node[aria-label="stage_1"]')).toBeInViewport();
  await page.locator('.node[aria-label="stage_1"]').click({button: 'right'});
  await expect(page.locator('#selected')).toHaveText('stage_1 · tick 1');
  await page.getByRole('menuitem', {name: '查看源码'}).click();
  await expect.poll(() => messages.at(-1)).toEqual({type: 'source', id: 'node-1', revision: 12});
  await draw('node-48');
  await expect(page.locator('.node.selected')).toHaveAttribute('aria-label', 'stage_48');
  await expect(page.locator('.node.selected')).toBeInViewport();
  await expect(root).toHaveAttribute('aria-label', 'stage_0');
  await locate.selectOption('node-0');
  await expect(root).toBeInViewport();
  await locate.selectOption('node-48');
  await expect(page.locator('.node.selected')).toBeInViewport();
});

test('local RTL schematic lays out data and control and dispatches cross-probe actions', async ({page}) => {
  const messages = [];
  await page.exposeFunction('bridge', async message => {
    messages.push(message);
    if (message.type === 'ready' || message.type === 'follow' || message.type === 'back' || message.type === 'refresh') {
      await page.evaluate(({action, revision}) => window.dispatchEvent(new MessageEvent('message', {data: {
        type: 'schematic', title: action === 'follow' ? 'tb.a' : 'tb.q', revision, canGoBack: action === 'follow', graph: {
          root: action === 'follow' ? 'a' : 'q', partial: false,
          nodes: [
            {id: 'a', label: 'a', detail: 'tb', kind: 'signal', wave: true, source: true},
            {id: 'clk', label: 'clk', detail: 'tb', kind: 'signal', wave: true},
            {id: 'dff', label: 'DFF', detail: '', kind: 'register'},
            {id: 'q', label: 'q', detail: 'tb · 1', kind: 'signal', wave: true},
          ],
          edges: [{from: 'a', to: 'dff'}, {from: 'clk', to: 'dff', control: true},
            {from: 'dff', to: 'q', label: 'data · matching output port transition evidence · source callback before target'}],
        },
      }})), {action: message.type, revision: (message.revision ?? -1) + 1});
    }
  });
  await openSchematic(page);
  await expect(page.locator('svg .node')).toHaveCount(4);
  await expect(page.locator('svg .edge.control')).toHaveCount(1);
  const label = page.locator('.wire-label');
  await expect(label.locator('title')).toHaveText('data · matching output port transition evidence · source callback before target');
  const lines = await label.locator('tspan').allTextContents();
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.every(line => line.length <= 30)).toBe(true);
  expect(lines).toContain('source callback before target');
  const scene = page.locator('#scene');
  const bounds = await scene.boundingBox();
  const viewBox = async () => (await page.locator('#diagram').getAttribute('viewBox')).split(' ').map(Number);
  const before = await viewBox();
  const overview = page.getByRole('group', {name: /原理图鸟瞰图/});
  await expect(overview).toBeVisible();
  await page.mouse.move(bounds.x + bounds.width * 0.4, bounds.y + bounds.height * 0.3);
  await page.mouse.wheel(0, -160);
  await expect.poll(async () => (await viewBox())[2]).toBeLessThan(before[2]);
  const zoomed = await viewBox();
  expect(zoomed[0] + zoomed[2] * 0.4).toBeCloseTo(before[0] + before[2] * 0.4, 0);
  expect(zoomed[1] + zoomed[3] * 0.3).toBeCloseTo(before[1] + before[3] * 0.3, 0);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.4 + 60, bounds.y + bounds.height * 0.3 + 35, {steps: 4});
  await page.mouse.up();
  const shifted = await viewBox();
  expect(shifted[0]).toBeLessThan(zoomed[0]);
  expect(shifted[1]).toBeLessThan(zoomed[1]);
  expect(shifted[2]).toBeCloseTo(zoomed[2]);
  await page.getByRole('button', {name: '适应视图'}).click();
  expect(await viewBox()).toEqual(before);
  const overviewButton = page.getByRole('button', {name: '鸟瞰图'});
  const map = await overview.boundingBox();
  await overviewButton.click();
  await expect(overview).toBeHidden();
  // Put the selected signal in the default map corner before showing the map.
  const root = page.locator('svg .node.root');
  const box = await root.boundingBox();
  const x = bounds.x + bounds.width - map.width / 2 - 10;
  const y = bounds.y + bounds.height - map.height / 2 - 10;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, {steps: 4});
  await page.mouse.up();
  await expect(root).toHaveClass(/selected/);
  await overviewButton.click();
  await expect(overview).toBeVisible();
  expect(await root.evaluate((node, point) =>
    node.contains(document.elementFromPoint(point.x, point.y)), {x, y})).toBe(true);
  await page.getByRole('button', {name: '适应视图'}).click();
  await page.getByRole('button', {name: 'a', exact: true}).click();
  await page.getByRole('button', {name: '查看源码'}).click();
  await page.getByRole('button', {name: '加入波形'}).click();
  await expect.poll(() => messages.slice(1)).toEqual([{type: 'source', id: 'a', revision: 0}, {type: 'wave', id: 'a', revision: 0}]);
  await page.getByRole('button', {name: '展开上游'}).click();
  await expect(page.locator('#title')).toHaveText('tb.a');
  await expect(page.locator('svg .node')).toHaveCount(4);
  await expect(page.locator('svg .node.root')).toHaveAttribute('aria-label', 'a');
  await page.getByRole('button', {name: '返回'}).click();
  await expect(page.locator('svg .node.root')).toHaveAttribute('aria-label', 'q');
  await page.getByRole('button', {name: '刷新 A 游标'}).click();
  await expect.poll(() => messages.at(-1)).toEqual({type: 'refresh', revision: 2});
  await expect(page.locator('svg .node')).toHaveCount(4);
});

test('dense trace renders visible nodes and keeps pan and zoom interactive', async ({page}) => {
  const nodes = Array.from({length: 800}, (_, id) => ({
    id: String(id), kind: 'signal', label: 'net' + id, detail: 'tb.dut',
  }));
  const edges = [];
  for (let id = 1; id < nodes.length; id++) {
    edges.push({from: String(id), to: String(Math.floor((id - 1) / 4))});
    for (let offset = 1; offset <= 9; offset++)
      edges.push({from: String(id), to: String((id + offset) % nodes.length)});
  }
  await page.exposeFunction('bridge', message => {
    if (message.type === 'ready') return page.evaluate(graph => {
      window.dispatchEvent(new MessageEvent('message', {data: {
        type: 'schematic', traceSnapshot: true, title: 'Dense trace', graph,
      }}));
    }, {nodes, edges, root: '0', partial: false});
  });
  await openSchematic(page);
  await expect(page.locator('#trace-edges')).toBeVisible();
  await expect(page.getByRole('button', {name: 'net0', exact: true})).toBeVisible();
  await expect(page.locator('svg .edge')).toHaveCount(0);
  expect(await page.locator('svg .node').count()).toBeLessThan(160);
  const view = await page.locator('#diagram').getAttribute('viewBox');
  const scene = page.locator('#scene');
  await scene.hover();
  await page.mouse.wheel(0, -120);
  await expect(page.locator('#diagram')).not.toHaveAttribute('viewBox', view);
  const zoomed = await page.locator('#diagram').getAttribute('viewBox');
  await page.mouse.down();
  await page.mouse.move(800, 500, {steps: 5});
  await page.mouse.up();
  await expect(page.locator('#diagram')).not.toHaveAttribute('viewBox', zoomed);
  const overview = page.getByRole('group', {name: /原理图鸟瞰图/});
  const overviewBounds = await overview.boundingBox();
  const footprint = overview.locator('#overview-window');
  const footprintY = await footprint.getAttribute('y');
  const beforeJump = await page.locator('#diagram').getAttribute('viewBox');
  await overview.click({position: {x: overviewBounds.width / 2, y: overviewBounds.height * .65}});
  await expect(page.locator('#diagram')).not.toHaveAttribute('viewBox', beforeJump);
  await expect(footprint).not.toHaveAttribute('y', footprintY);
  const afterJump = await page.locator('#diagram').getAttribute('viewBox');
  await page.mouse.move(overviewBounds.x + overviewBounds.width / 2, overviewBounds.y + overviewBounds.height * .65);
  await page.mouse.down();
  await page.mouse.move(overviewBounds.x + overviewBounds.width / 2, overviewBounds.y + overviewBounds.height * .82, {steps: 5});
  await page.mouse.up();
  await expect(page.locator('#diagram')).not.toHaveAttribute('viewBox', afterJump);
  await page.getByRole('button', {name: '适应视图'}).click();
  await expect(page.locator('#status')).toContainText('放大查看连线');
});

test('module schematic draws named pins and navigates hierarchy', async ({page}) => {
  const messages = [];
  const module = {
    id: 'module:top.dut', label: 'dut', detail: 'leaf', kind: 'module',
    ports: [{id: 'd', label: 'd', direction: 'input'}, {id: 'q', label: 'q', direction: 'output'}],
    source: true,
  };
  const input = {id: 'data', label: 'data', detail: 'input', kind: 'port', direction: 'input'};
  await page.exposeFunction('bridge', async message => {
    messages.push(message);
    const leaf = message.type === 'enter';
    const instance = leaf ? 'top.dut' : 'top';
    if (['ready', 'enter', 'parent', 'back'].includes(message.type)) {
      await page.evaluate(data => window.dispatchEvent(new MessageEvent('message', {data})), {
        type: 'schematic', title: instance, revision: (message.revision ?? -1) + 1, canGoBack: leaf,
        graph: {
          root: '', partial: false, module: {instance, name: leaf ? 'leaf' : 'top', parent: leaf ? 'top' : undefined},
          nodes: leaf ? [input] : [input, module],
          edges: leaf ? [] : [{from: 'data', to: module.id, toPort: 'd', label: '[7:4]'}],
        },
      });
    }
  });
  await openSchematic(page);
  await expect(page.getByText('[7:4]', {exact: true})).toBeVisible();
  await expect(page.getByRole('group', {name: /原理图鸟瞰图/})).toBeVisible();
  await expect(page.locator('.node.module .pin text')).toHaveText(['d', 'q']);
  await expect(page.getByRole('button', {name: '刷新 A 游标'})).toBeHidden();
  await page.getByRole('button', {name: 'dut', exact: true}).click();
  await expect(page.locator('.edge.active')).toHaveCount(1);
  await page.getByRole('button', {name: '查看源码'}).click();
  await expect.poll(() => messages.at(-1)).toEqual({type: 'source', id: module.id, revision: 0});
  const moduleBox = await page.getByRole('button', {name: 'dut', exact: true}).boundingBox();
  await page.mouse.move(moduleBox.x + moduleBox.width / 2, moduleBox.y + moduleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(moduleBox.x + moduleBox.width / 2 + 43, moduleBox.y + moduleBox.height / 2 + 15, {steps: 4});
  await page.mouse.up();
  expect(messages.some(({type}) => type === 'enter')).toBe(false);
  await page.getByRole('button', {name: 'dut', exact: true}).dblclick();
  await expect(page.locator('#title')).toHaveText('top.dut');
  await expect(page.locator('.node.module')).toHaveCount(0);
  await page.getByRole('button', {name: '上一级'}).click();
  await expect(page.locator('.node.module')).toHaveCount(1);
  await expect(page.locator('#title')).toHaveText('top');
});

test('trace schematic groups instances, exposes boundary ports and restores its view', async ({page}) => {
  const messages = [];
  const graph = {
    root: 'q', partial: false,
    nodes: [
      {id: 'd', kind: 'signal', label: 'd', detail: '', instance: 'tb.cpu', source: true},
      {id: 'ff', kind: 'register', label: 'DFF', detail: '', instance: 'tb.bus', source: true},
      {id: 'q', kind: 'signal', label: 'q', detail: '', instance: 'tb.bus'},
    ],
    edges: [{from: 'd', to: 'ff', control: true}, {from: 'ff', to: 'q'}],
  };
  await page.exposeFunction('bridge', message => {
    messages.push(message);
    if (message.type === 'ready')
      return page.evaluate(graph => window.dispatchEvent(new MessageEvent('message', {data: {
        type: 'schematic', traceSnapshot: true, title: 'trace', graph, restore: {version: 1},
      }})), graph);
  });
  await openSchematic(page, true);
  const mode = page.getByRole('combobox', {name: '追踪图显示方式'});
  await mode.selectOption('modules');
  await expect(page.locator('.node.module')).toHaveCount(2);
  await expect(page.locator('.node.module .pin')).toHaveCount(2);
  await page.getByRole('button', {name: 'bus', exact: true}).dblclick();
  await expect(page.getByRole('button', {name: 'DFF', exact: true})).toBeVisible();
  await expect(page.locator('.node.port')).toHaveAttribute('aria-label', 'd');
  await page.getByRole('button', {name: 'DFF', exact: true}).click();
  await page.getByRole('button', {name: '放大', exact: true}).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('schematic')).view.zoom)).toBeGreaterThan(1);
  const viewBox = await page.locator('#diagram').getAttribute('viewBox');
  await page.reload();
  await expect(mode).toHaveValue('modules');
  await expect(page.locator('#title')).toHaveText('trace · tb.bus');
  await expect(page.locator('#diagram')).toHaveAttribute('viewBox', viewBox);
  await page.getByRole('button', {name: '查看源码'}).click();
  await expect.poll(() => messages.at(-1)).toMatchObject({type: 'source', id: 'ff'});
  await page.getByRole('button', {name: '返回'}).click();
  await expect(page.locator('.node.module')).toHaveCount(2);
  await mode.selectOption('signals');
  await expect(page.locator('.node.module')).toHaveCount(0);
  await expect(page.locator('.node')).toHaveCount(3);
});

test('expanded trace draws module boundaries around nodes and connects their pins', async ({page}) => {
  const messages = [];
  const graph = {
    root: 'q', partial: false,
    nodes: [
      {id: 'cmd', kind: 'signal', label: 'cmd', detail: '', instance: 'tb.cpu', source: true},
      {id: 'req', kind: 'signal', label: 'req', detail: '', instance: 'tb.cpu', wave: true},
      {id: 'ff', kind: 'register', label: 'DFF', detail: '', instance: 'tb.bus', source: true},
      {id: 'q', kind: 'signal', label: 'q', detail: '', instance: 'tb.bus'},
    ],
    edges: [
      {from: 'cmd', to: 'req'},
      {from: 'req', to: 'ff', control: true, label: '[7:4]'},
      {from: 'ff', to: 'q'},
    ],
  };
  await page.exposeFunction('bridge', message => {
    messages.push(message);
    if (message.type === 'ready')
      return page.evaluate(graph => window.dispatchEvent(new MessageEvent('message', {data: {
        type: 'schematic', traceSnapshot: true, title: 'trace', graph, restore: {version: 1},
      }})), graph);
  });

  await openSchematic(page, true);
  const mode = page.getByRole('combobox', {name: '追踪图显示方式'});
  await mode.selectOption('expanded');
  await expect(page.locator('.trace-frame')).toHaveCount(2);
  await expect(page.locator('.trace-boundary-port')).toHaveCount(2);
  await expect(page.locator('.trace-interface.control')).toHaveCount(1);
  await expect(page.getByText('[7:4]', {exact: true})).toBeVisible();
  const geometry = await page.locator('#scene').evaluate(scene => {
    const frame = instance => scene.querySelector(`.trace-frame[data-instance="${instance}"] rect`).getBoundingClientRect();
    const cpu = frame('tb.cpu');
    const bus = frame('tb.bus');
    const element = label => scene.querySelector(`.node[aria-label="${label}"]`).getBoundingClientRect();
    const inside = (node, box) => node.left > box.left && node.right < box.right &&
      node.top > box.top && node.bottom < box.bottom;
    const center = selector => {
      const {left, width} = scene.querySelector(selector).getBoundingClientRect();
      return left + width / 2;
    };
    return {
      bothInside: inside(element('req'), cpu) && inside(element('DFF'), bus),
      outputDistance: Math.abs(center('[data-direction=output] circle') - cpu.right),
      inputDistance: Math.abs(center('[data-direction=input] circle') - bus.left),
    };
  });
  expect(geometry.bothInside).toBe(true);
  expect(geometry.outputDistance).toBeLessThan(1);
  expect(geometry.inputDistance).toBeLessThan(1);
  await page.getByRole('button', {name: 'DFF', exact: true}).click();
  await page.getByRole('button', {name: '查看源码'}).click();
  await expect.poll(() => messages.at(-1)).toMatchObject({type: 'source', id: 'ff'});
  await page.reload();
  await expect(mode).toHaveValue('expanded');
  await expect(page.locator('.trace-frame')).toHaveCount(2);
  await expect(page.getByRole('button', {name: '查看源码'})).toBeEnabled();
  await mode.selectOption('signals');
  await expect(page.locator('.trace-frame')).toHaveCount(0);
  await expect(page.locator('.node')).toHaveCount(4);
});

test('TL-UL inspector filters real handshakes, pins fields and restores the project', async ({page}) => {
  const filename = process.env.WAVE_TLUL_VCD;
  test.skip(!filename, 'Set WAVE_TLUL_VCD to the RV32A atomic adapter VCD');
  const env = await setup(page, filename, undefined, undefined, {independent:true, transactionService:true});
  const scope = 'rv32a_atomic_adapter_tb.';
  const instance = {instanceId:'memory', decoderId:'opentitan.tlul', engine:'builtin',
    bindings:{clk:scope+'clk',rst_n:scope+'rst_n',h2d:scope+'memory_h2d',d2h:scope+'memory_d2h'}};
  try {
    await env.viewer.ui('decoderAttach',instance);
    const lane = page.locator('.decoderTrack');
    await expect(lane.locator('.decoderTransaction')).toHaveCount(976);
    await lane.getByRole('button',{name:'接口操作'}).click();
    await lane.getByRole('button',{name:'事务列表'}).click();
    const search = page.locator('#protocolExplorer').getByRole('searchbox');
    await search.fill('d_error=1');
    await expect(lane.locator('.decoderTransaction')).toHaveCount(8);
    await search.fill('PutPartialData');
    const tx = lane.locator('.decoderTransaction');
    await expect(tx).toHaveCount(1);
    await page.locator('#protocolInterfaces .transactionBrowser select').selectOption({index:0});
    await page.locator('#protocolDetails').getByRole('checkbox',{name:'address',exact:true}).check();
    await page.locator('#protocolDetails').getByRole('checkbox',{name:'mask',exact:true}).check();
    await expect(tx).toContainText('address=0x104 · mask=0x2');
    await page.locator('#protocolDetails .protocolHandshakes > summary').click();
    await expect(lane.locator('.protocolPoint')).toContainText(['UL A · PutPartialData', 'UL D · AccessAck']);
    await lane.locator('.protocolPoint').filter({hasText:'UL D'}).click();
    await expect.poll(async () => (await env.viewer.ui('snapshot')).chosen.map(s=>s.displayName)).toContain('d_valid');
    expect((await env.viewer.ui('snapshot')).cursorA).toBe(955000);
    await env.run('wvZoom 920000 960000');
    await expect(page.locator('#protocolDetails').getByRole('checkbox',{name:'mask',exact:true})).toBeChecked();
    const snapshot = await env.viewer.ui('snapshot');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'tlul-project-'));
    try {
      const project = path.join(tmp,'memory.waveproj');
      const {saveWaveProject,readWaveProject} = require('../dist/project');
      await saveWaveProject(project,filename,snapshot);
      await env.viewer.ui('restoreView',(await readWaveProject(project)).view);
      await expect(lane.locator('.decoderTransaction')).toHaveText('PutPartialData · address=0x104 · mask=0x2');
    } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
  } finally { env.dispose(); }
});

test('Partial FSM expands and cuts states independently of the full diagram', async ({page}) => {
  const {inspectStateMachine} = require('../dist/wave-fsm');
  const {showStateGraph} = require('../dist/wave-fsm-view');
  const recording = process.env.WAVE_TEST_PARTIAL_FSM ?? path.resolve(__dirname, '../examples/demo.vcd');
  const native = !!process.env.WAVE_TEST_PARTIAL_FSM;
  const signal = native ? 'coverage_tb.dut.state' : 'tb.dut.clk';
  const labels = native ? {'00': 'LOW', '01': 'HIGH', '10': 'EXTRA'} : {0: 'LOW', 1: 'HIGH'};
  const backend = new Backend(path.resolve(__dirname, '../bin/wave-backend'), {useVerdiLibraries: recording.endsWith('.fsdb')});
  const panels = [];
  const errors = [];
  // VS Code hides a panel when switching editors. Finish any cursor update
  // already sent to the old webview before Playwright destroys its frame.
  const pending = new Set();
  const frameFor = id => page.frames().find(frame => frame.url().endsWith('/' + id));
  const navigate = async url => {
    for (const panel of panels) panel.visible = false;
    await Promise.all(pending);
    await page.goto(url);
    for (const [id, panel] of panels.entries()) panel.visible = !!frameFor(id);
  };
  try {
    const meta = await backend.request('open', {path: recording});
    const viewer = {backend, meta, rtlCursor: {tick: Number(meta.start)}, panel: {reveal() {}}, document: {},
      ui: async (action, {time}) => {
        expect(action).toBe('cursor');
        viewer.rtlCursor = {tick: time};
      }};
    const result = await inspectStateMachine(viewer, {signal, states: labels}, AbortSignal.timeout(5000));
    const code = {ViewColumn: {}, window: {
      showQuickPick: async items => items.filter(({label}) => label === 'HIGH'),
      createWebviewPanel: (_kind, title) => {
        const id = panels.length;
        const panel = {title, visible: false, onDidDispose: callback => {panel.dispose = callback;},
          webview: {
            onDidReceiveMessage: callback => {panel.receive = callback; return {dispose() {}};},
            postMessage: async data => {
              if (!panel.visible) return false;
              const sent = frameFor(id).evaluate(message => window.dispatchEvent(new MessageEvent('message', {data: message})), data);
              pending.add(sent);
              try { return await sent; } finally { pending.delete(sent); }
            },
          }};
        panels.push(panel);
        return panel;
      },
    }};
    showStateGraph(code, viewer, result, error => errors.push(String(error)));
    page.on('pageerror', error => errors.push(error.message));
    await page.exposeFunction('sendToHost', (panel, message) => panels[panel].receive(message));
    await page.addInitScript(() => {
      const panel = Number(location.pathname.split('/').at(-1));
      window.acquireVsCodeApi = () => ({postMessage: message => window.sendToHost(panel, message)});
    });
    await page.route('http://wave.test/fsm/*', route => route.fulfill({
      contentType: 'text/html', body: panels[Number(route.request().url().split('/').at(-1))].webview.html,
    }));
    await navigate('http://wave.test/fsm/0');
    const partial = page.getByRole('button', {name: 'Partial FSM', exact: true});
    await expect(partial).toBeDisabled();
    await page.getByRole('searchbox', {name: 'Find State'}).fill('LOW');
    await page.getByRole('searchbox', {name: 'Find State'}).press('Enter');
    await partial.click();
    await expect.poll(() => panels.length).toBe(2);
    expect(panels[1].title).toBe('Partial FSM · ' + signal);
    await navigate('http://wave.test/fsm/1');
    const states = page.locator('#state-labels > li:visible');
    const visibleLabels = () => states.locator('[data-state-edit]').allTextContents();
    expect(await visibleLabels()).toEqual(['LOW']);
    await page.getByRole('searchbox', {name: 'Find State'}).fill('LOW');
    await page.getByRole('searchbox', {name: 'Find State'}).press('Enter');
    await page.getByRole('button', {name: 'Next States', exact: true}).click();
    await expect.poll(visibleLabels).toContain('HIGH');
    const tick = native ? 15 : 5;
    const transition = page.locator('li[data-from][data-to]:visible [data-tick="' + tick + '"]');
    await transition.click();
    await expect.poll(() => viewer.rtlCursor.tick).toBe(tick);
    await page.getByRole('button', {name: 'Undo', exact: true}).click();
    expect(await visibleLabels()).toEqual(['LOW']);
    await page.getByRole('button', {name: 'Add States'}).click();
    await expect.poll(visibleLabels).toEqual(['LOW', 'HIGH']);
    await page.getByRole('button', {name: 'Cut Selected States'}).click();
    expect(await visibleLabels()).toEqual(['LOW']);
    await page.getByRole('button', {name: 'Duplicate Window'}).click();
    await expect.poll(() => panels.length).toBe(3);
    await navigate('http://wave.test/fsm/2');
    expect(await visibleLabels()).toEqual(['LOW']);
    await navigate('http://wave.test/fsm/0');
    expect(await visibleLabels()).toContain('HIGH');
    await page.route('http://wave.test/side-by-side', route => route.fulfill({
      contentType: 'text/html',
      body: '<iframe title="Full FSM" src="/fsm/0" width="47%" height="650"></iframe>' +
        '<iframe title="Partial FSM" src="/fsm/1" width="47%" height="650"></iframe>',
    }));
    await navigate('http://wave.test/side-by-side');
    const fullFrame = page.frameLocator('iframe[title="Full FSM"]');
    const partialFrame = page.frameLocator('iframe[title="Partial FSM"]');
    const dropTarget = partialFrame.getByRole('region', {name: 'State diagram viewport'});
    const visibleHigh = partialFrame.locator('#state-labels > li:visible').getByRole('button', {name: 'HIGH', exact: true});
    await expect(visibleHigh).toHaveCount(0);
    const source = fullFrame.locator('#state-labels').getByRole('button', {name: 'HIGH', exact: true});
    await source.scrollIntoViewIfNeeded();
    await dropTarget.scrollIntoViewIfNeeded();
    const from = await source.boundingBox(), to = await dropTarget.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 15, from.y + from.height / 2);
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {steps: 12});
    await page.mouse.move(to.x + to.width / 2 + 10, to.y + to.height / 2);
    await page.mouse.up();
    await expect(visibleHigh).toBeVisible();
    await partialFrame.getByRole('button', {name: 'Undo', exact: true}).click();
    await expect(visibleHigh).toHaveCount(0);
    await fullFrame.getByRole('searchbox', {name: 'Find State'}).fill('HIGH');
    await fullFrame.getByRole('searchbox', {name: 'Find State'}).press('Enter');
    await fullFrame.getByRole('region', {name: 'State diagram viewport'}).press('Control+c');
    await expect(fullFrame.getByText('Copied 1 state', {exact: true})).toBeVisible();
    await dropTarget.press('Control+v');
    await expect(visibleHigh).toBeVisible();
    await partialFrame.getByRole('button', {name: 'Undo', exact: true}).click();
    await expect(visibleHigh).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    for (const panel of panels) panel.dispose();
    backend.dispose();
  }
});

test('nState searches across pages and expands a boundary transition in Partial FSM', async ({page}) => {
  const {inspectStateMachine} = require('../dist/wave-fsm');
  const {showStateGraph} = require('../dist/wave-fsm-view');
  const {saveWaveProject, readWaveProject} = require('../dist/project');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-large-fsm-'));
  const recording = process.env.WAVE_TEST_LARGE_FSM ?? path.join(directory, 'large.vcd');
  const encoding = value => value.toString(2).padStart(9, '0');
  if (!process.env.WAVE_TEST_LARGE_FSM) {
    fs.writeFileSync(recording, [
      '$timescale 1ns $end', '$scope module large_fsm $end', '$var wire 9 ! state [8:0] $end',
      '$upscope $end', '$enddefinitions $end',
      ...Array.from({length: 301}, (_, tick) => '#' + tick + '\nb' + encoding(tick % 300) + ' !'),
    ].join('\n') + '\n');
  }
  const backend = new Backend(path.resolve(__dirname, '../bin/wave-backend'), {useVerdiLibraries: recording.endsWith('.fsdb')});
  const panels = [];
  const errors = [];
  try {
    const meta = await backend.request('open', {path: recording});
    const viewer = {backend, meta, panel: {reveal() {}}, document: {}, rtlCursor: {tick: 0},
      ui: async (_action, {time}) => { viewer.rtlCursor = {tick: time}; }};
    const result = await inspectStateMachine(viewer, {signal: 'large_fsm.state'}, AbortSignal.timeout(5000));
    const code = {ViewColumn: {}, window: {
      showInputBox: async options => {
        expect(options.validateInput('Return to idle')).toBeUndefined();
        return 'Return to idle';
      },
      showQuickPick: async items => items.find(item => item.label === 'Return to idle'),
      createWebviewPanel: (_type, title) => {
        const panel = {title, visible: true, onDidDispose: callback => {panel.dispose = callback;},
          webview: {onDidReceiveMessage: callback => {panel.receive = callback; return {dispose() {}};},
            postMessage: async () => true}};
        panels.push(panel);
        return panel;
      },
    }};
    showStateGraph(code, viewer, result, error => errors.push(String(error)));
    page.on('pageerror', error => errors.push(error.message));
    await page.exposeFunction('sendToHost', (panel, message) => panels[panel].receive(message));
    await page.addInitScript(() => {
      const panel = Number(location.pathname.split('/').at(-1));
      window.acquireVsCodeApi = () => ({postMessage: message => window.sendToHost(panel, message)});
    });
    await page.route('http://wave.test/fsm/*', route => route.fulfill({contentType: 'text/html',
      body: panels[Number(route.request().url().split('/').at(-1))].webview.html}));
    await page.goto('http://wave.test/fsm/0');
    const canvas = page.locator('#diagram');
    await expect(canvas).toBeVisible();
    const status = page.locator('#diagram-page-status');
    await expect(status).toHaveText('Page 1 of 2 · states 1–256 of 300');
    await page.getByRole('button', {name: 'Next Page', exact: true}).click();
    await expect(status).toHaveText('Page 2 of 2 · states 257–300 of 300');
    await page.getByRole('button', {name: 'Previous Page', exact: true}).click();
    const search = page.getByRole('searchbox', {name: 'Find State'});
    await search.fill(encoding(299));
    await search.press('Enter');
    await expect(status).toHaveText('Page 2 of 2 · states 257–300 of 300');
    await page.getByRole('button', {name: 'Partial FSM', exact: true}).click();
    await expect.poll(() => panels.length).toBe(2);
    await page.goto('http://wave.test/fsm/1');
    await expect(canvas).toHaveAttribute('width', '760');
    await expect(page.locator('#partial-members')).toHaveText('1 of 300 states');
    await search.fill(encoding(299));
    await search.press('Enter');
    await page.getByRole('button', {name: 'Next States', exact: true}).click();
    await expect(page.locator('#partial-members')).toHaveText('2 of 300 states');
    await page.locator('li[data-from="' + encoding(299) + '"] [data-tick="300"]').click();
    await expect.poll(() => viewer.rtlCursor.tick).toBe(300);
    await page.goto('http://wave.test/fsm/0');
    const boundaries = page.locator('#diagram-boundaries');
    await boundaries.locator('summary').click();
    const crossPage = boundaries.getByRole('listitem').filter({hasText: encoding(299) + ' → ' + encoding(0)});
    await crossPage.getByRole('button', {name: 'Show ' + encoding(299), exact: true}).click();
    await expect(status).toHaveText('Page 2 of 2 · states 257–300 of 300');
    await crossPage.getByRole('button', {name: 'Jump to tick 300', exact: true}).click();
    await crossPage.getByRole('button', {name: 'Open in Partial FSM', exact: true}).click();
    await expect.poll(() => panels.length).toBe(3);
    await page.goto('http://wave.test/fsm/2');
    await expect(page.locator('#partial-members')).toHaveText('2 of 300 states');
    await expect(page.locator('li[data-from="' + encoding(299) + '"] [data-tick="300"]')).toBeVisible();
    await page.getByRole('button', {name: 'Save Partial FSM', exact: true}).click();
    await expect.poll(() => viewer.document.fsmViews?.[0]?.partialViews).toEqual([
      {name: 'Return to idle', states: [encoding(0), encoding(299)]},
    ]);
    const project = path.join(directory, 'saved.waveproj');
    await saveWaveProject(project, recording, {chosen: []}, ...Array(8).fill(undefined), viewer.document.fsmViews);
    const reopened = await readWaveProject(project);
    showStateGraph(code, {...viewer, document: {fsmViews: reopened.fsmViews}}, result, error => errors.push(String(error)));
    await page.goto('http://wave.test/fsm/3');
    await page.getByRole('button', {name: 'Saved Partial FSMs', exact: true}).click();
    await expect.poll(() => panels.length).toBe(5);
    expect(panels[4].title).toBe('Partial FSM · Return to idle · large_fsm.state');
    await page.goto('http://wave.test/fsm/4');
    await expect(page.locator('#partial-members')).toHaveText('2 of 300 states');
    await expect(page.locator('li[data-from="' + encoding(299) + '"] [data-tick="300"]')).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    for (const panel of panels) panel.dispose();
    backend.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('nState fits selected nodes, restores its viewport, and keeps the latest cursor hidden or shown', async ({page}) => {
  const {inspectStateMachine} = require('../dist/wave-fsm');
  const {showSavedPartialFsm, showStateGraph} = require('../dist/wave-fsm-view');
  const backend = new Backend(path.resolve(__dirname, '../bin/wave-backend'));
  const errors = [];
  const messages = [];
  const openedSource = [];
  const location = {uri: 'file:///fsm.sv', range: {start: {line: 6, character: 4}}};
  const override = {uri: location.uri, range: {start: {line: 7, character: 4}}};
  const actionLocation = {uri: location.uri, range: {start: {line: 9, character: 4}}};
  const portLocation = {uri: location.uri, range: {start: {line: 12, character: 4}}};
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nstate-links-'));
  const recording = path.join(directory, 'linked.vcd');
  const analysisFile = path.join(directory, 'analysis.json');
  fs.writeFileSync(recording, fs.readFileSync(path.resolve(__dirname, '../examples/demo.vcd'), 'utf8')
    .replace('$upscope $end\n$enddefinitions', '$scope module linked $end\n$var wire 1 % state $end\n$upscope $end\n$upscope $end\n$enddefinitions')
    .replace('$dumpvars\n', '$dumpvars\n0%\n')
    .replace('#30\n', '#30\n1%\n'));
  let receive;
  let dispose;
  let linkedPanel;
  let receiveLinked;
  let disposeLinked;
  let sourceOpens = 0;
  const inputs = ['Upcoming high', 'HIGH', 'tb.dut.rst_n', '2'];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const meta = await backend.request('open', {path: recording});
    const result = await inspectStateMachine({backend, meta}, {
      signal: 'tb.dut.clk', tick: '5', states: {0: 'LOW', 1: 'HIGH'},
    }, AbortSignal.timeout(5000));
    const panel = {
      visible: true,
      webview: {
        postMessage: data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', {data})), data),
        onDidReceiveMessage: callback => {
          receive = callback;
          return {dispose() {}};
        },
      },
      onDidDispose: callback => { dispose = callback; },
    };
    const viewer = {
      backend, meta, rtlCursor: {tick: 20}, panel: {reveal() {}}, document: {},
      async ui(action, args) {
        expect(action).toBe('cursor');
        viewer.rtlCursor = {tick: args.time};
      },
    };
    const code = {ViewColumn: {}, Uri: {parse: uri => uri}, workspace: {fs: fs.promises},
      Position: class { constructor(line, character) { Object.assign(this, {line, character}); } },
      Range: class { constructor(start) { this.start = start; } }, window: {
      createWebviewPanel: (_type, title) => {
        if (!title.includes('tb.linked.state')) {
          sourceOpens++;
          return panel;
        }
        linkedPanel = {webview: {onDidReceiveMessage: callback => {
          receiveLinked = callback;
          return {dispose() {}};
        }},
          onDidDispose: callback => { disposeLinked = callback; }};
        return linkedPanel;
      },
      showTextDocument: async (uri, options) => openedSource.push({uri, ...options.selection.start}),
      showSaveDialog: async () => analysisFile,
      showOpenDialog: async () => [analysisFile],
      showQuickPick: async entries => entries[0],
      showInputBox: async ({validateInput}) => {
        const value = inputs.shift();
        expect(validateInput?.(value)).toBeUndefined();
        return value;
      },
    }};
    showStateGraph(code, viewer, result, error => errors.push(String(error)), async (_operation, direction, signal) => signal === 'tb.leaf.state' ? ({
        root: 6, scope: 'elaborated',
        signals: [{id: 6, name: 'state', instance: 'tb.leaf', packedRange: [0, 0]},
          {id: 0, name: 'clk', instance: 'tb.dut'}, {id: 7, name: 'ready', instance: 'tb.leaf'},
          {id: 8, name: 'feedback', instance: 'tb.dut'}],
        assignments: direction === 'loads' ? [
          {kind: 'continuous', targets: [7], location: actionLocation, inputs: [{kind: 'data', signal: 6}]},
          {kind: 'port', targets: [8], location: portLocation, inputs: [{kind: 'data', signal: 7}]},
          {kind: 'nonblocking', targets: [0], location, value: {op: 'unsignedBit', args: true},
            inputs: [{kind: 'control', signal: 0}, {kind: 'control', signal: 8}, {kind: 'trigger', signal: 7, edge: 'rising'}]},
        ] : [],
      }) : signal === 'tb.linked.state' ? ({
        root: 4, scope: 'elaborated',
        signals: [{id: 4, name: 'state', instance: 'tb.linked', declaration: portLocation},
          {id: 0, name: 'clk', instance: 'tb.dut'}, {id: 2, name: 'ready', instance: 'tb.dut'},
          {id: 3, name: 'go', instance: 'tb.linked'}, {id: 5, name: 'sample', instance: 'tb'},
          {id: 6, name: 'state', instance: 'tb.leaf'}, {id: 7, name: 'ready', instance: 'tb.linked'},
          {id: 8, name: 'go', instance: 'tb.leaf'}],
        assignments: direction === 'drivers' ? [
          {kind: 'nonblocking', targets: [4], location: override, value: {op: 'unsignedBit', args: true},
            inputs: [{kind: 'control', signal: 3}, {kind: 'trigger', signal: 5, edge: 'rising'}]},
          {kind: 'port', targets: [3], location: portLocation, inputs: [{kind: 'data', signal: 2}]},
          {kind: 'continuous', targets: [2], location: actionLocation, inputs: [{kind: 'data', signal: 0}]},
          {kind: 'nonblocking', targets: [0], location, value: {op: 'unsignedBit', args: true},
            inputs: [{kind: 'control', signal: 0}, {kind: 'trigger', signal: 5, edge: 'rising'}]},
        ] : [
          {kind: 'continuous', targets: [7], location: actionLocation, inputs: [{kind: 'data', signal: 4}]},
          {kind: 'port', targets: [8], location: portLocation, inputs: [{kind: 'data', signal: 7}]},
          {kind: 'nonblocking', targets: [6], location: override, value: {op: 'unsignedBit', args: true},
            inputs: [{kind: 'control', signal: 6}, {kind: 'control', signal: 8}, {kind: 'trigger', signal: 5, edge: 'rising'}]},
        ],
      }) : ({
        root: 0, scope: 'elaborated',
        signals: [{id: 0, name: 'clk', instance: 'tb.dut', declaration: location},
          {id: 2, name: 'ready', instance: 'tb.dut', packedRange: [0, 0]},
          {id: 3, name: 'go', instance: 'tb.linked'}, {id: 4, name: 'state', instance: 'tb.linked'}],
        assignments: direction === 'loads' ? [{kind: 'continuous', targets: [2], value: {op: 'signal', args: 0},
          location: actionLocation, hasUnresolvedOperands: false, inputs: [{signal: 0, kind: 'data'}]},
          {kind: 'port', targets: [3], location: portLocation, inputs: [{kind: 'data', signal: 2}]},
          {kind: 'nonblocking', targets: [4], location: override, value: {op: 'unsignedBit', args: true},
            inputs: [{kind: 'control', signal: 3}, {kind: 'control', signal: 4}, {kind: 'trigger', signal: 0, edge: 'rising'}]},
        ] : [
          {kind: 'nonblocking', targets: [0], delayedNonblockingValue: [{op: 'unsignedBit', args: true}, '2000000'],
            location, process: location, linearWriteOrder: 1, hasUnresolvedOperands: false, inputs: []},
          {kind: 'nonblocking', targets: [0], delayedNonblockingValue: [{op: 'unsignedBit', args: false}, '2000000'],
            location: override, process: location, linearWriteOrder: 2, hasUnresolvedOperands: false, inputs: [],
            guards: [{location: override, takenWhenTrue: true, expression: {op: 'signal', args: 1}}]},
          {kind: 'nonblocking', targets: [0], delayedNonblockingValue: [{op: 'fillUnknown', args: 'x'}, '2000000'],
            location: portLocation, process: location, linearWriteOrder: 3, hasUnresolvedOperands: false, inputs: [],
            guards: [{location: portLocation, takenWhenTrue: true, expression: {op: 'signal', args: 2}}]},
        ],
      }));
    await page.exposeFunction('sendToHost', async message => {
      await (page.url().endsWith('/linked') ? receiveLinked : receive)(message);
      messages.push(message);
    });
    await page.addInitScript(() => {
      window.acquireVsCodeApi = () => ({postMessage: message => window.sendToHost(message)});
    });
    await page.route('http://wave.test/fsm', route => route.fulfill({
      contentType: 'text/html', body: panel.webview.html,
    }));
    await page.goto('http://wave.test/fsm');
    const diagram = page.locator('#diagram');
    const viewport = page.locator('#diagram-scroll');
    const width = () => diagram.evaluate(element => element.getBoundingClientRect().width);
    const fit = page.getByRole('button', {name: 'Fit Select Set', exact: true});
    const last = page.getByRole('button', {name: 'Last View', exact: true});
    const zoomIn = page.getByRole('button', {name: 'Zoom In', exact: true});
    const originalWidth = await width();
    await expect(fit).toBeDisabled();
    await viewport.focus();
    await page.keyboard.press('Shift+Z');
    expect(await width()).toBeGreaterThan(originalWidth);
    await last.click();
    expect(await width()).toBe(originalWidth);

    await page.getByRole('searchbox', {name: 'Find State'}).fill('HIGH');
    await page.getByRole('searchbox', {name: 'Find State'}).press('Enter');
    await expect(page.locator('span.found').first()).toHaveText('HIGH');
    await fit.click();
    expect(await width()).toBeGreaterThan(originalWidth);
    await last.click();
    expect(await width()).toBe(originalWidth);
    await last.click();
    expect(await width()).toBeGreaterThan(originalWidth);
    const fitAlways = page.getByRole('button', {name: 'Fit All Always', exact: true});
    await fitAlways.click();
    await expect(zoomIn).toBeDisabled();
    await page.setViewportSize({width: 500, height: 550});
    await expect.poll(() => viewport.evaluate(element =>
      element.scrollWidth === element.clientWidth && element.scrollHeight === element.clientHeight,
    )).toBe(true);
    await fitAlways.click();
    await expect(zoomIn).toBeEnabled();

    await page.getByRole('button', {name: 'Hide active annotation'}).click();
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
      data: {tick: '20', bits: '0', label: 'LOW'},
    })));
    await expect(page.locator('span.active')).toHaveCount(0);
    await page.getByRole('button', {name: 'Show active annotation'}).click();
    await expect(page.locator('#current')).toHaveText('Cursor A · 20 · LOW');
    await expect(page.locator('span.active').first()).toHaveText('LOW');
    await page.getByRole('button', {name: 'Junction', exact: true}).click();
    await expect(page.locator('span.active').first()).toHaveText('LOW');
    await page.getByRole('button', {name: 'Next State', exact: true}).click();
    await expect.poll(() => messages).toContainEqual({stateStep: 'next'});
    expect(viewer.rtlCursor.tick).toBe(25);
    await page.getByRole('button', {name: 'Previous State', exact: true}).click();
    await expect.poll(() => viewer.rtlCursor.tick).toBe(20);
    await page.getByRole('button', {name: 'Edit Search Sequences', exact: true}).click();
    await expect(page.getByLabel('Search for')).toHaveValue('sequence:Upcoming high');
    await page.getByRole('button', {name: 'Search Forward', exact: true}).click();
    await expect.poll(() => viewer.rtlCursor.tick).toBe(25);
    await expect(page.getByRole('status')).toHaveText('Match at ticks 25–25');
    await page.getByRole('button', {name: 'Clock and State Delay', exact: true}).click();
    await expect(page.locator('#clock-description')).toHaveText('tb.dut.rst_n · rising · delay 2 ticks');
    await expect(page.locator('#current')).toHaveText('Cursor A · 25 · LOW · sampled at 12');
    await page.getByRole('button', {name: 'Detect State Delay', exact: true}).click();
    await expect(page.getByRole('status')).toHaveText('No consistent delay. Conflicting state change at tick 15.');
    expect(viewer.document.fsmViews[0]).toMatchObject({
      sequences: [{name: 'Upcoming high', states: ['1']}],
      clock: {signal: 'tb.dut.rst_n', edge: 'rising', delay: '2'},
    });
    await page.getByRole('button', {name: 'Load RTL Conditions'}).click();
    const rtl = page.getByRole('region', {name: 'RTL conditions'});
    await expect(rtl).toContainText('LOW → HIGH · NBA delay 2000000 fs');
    const rtlOnly = page.locator('#state-transitions [data-from="0"][data-to="x"][data-rtl-only]');
    await expect(rtlOnly).toHaveCount(1);
    await expect(rtlOnly.locator('button[data-tick]')).toHaveCount(0);
    await expect(page.locator('#state-labels [data-state-row="x"]')).toBeVisible();
    await expect(page.locator('#state-transitions [data-from="0"][data-to="1"][data-rtl-only]')).toHaveCount(0);
    await rtlOnly.getByRole('button', {name: 'Open transition RTL'}).click();
    await expect.poll(() => openedSource.at(-1)?.line).toBe(12);
    expect(viewer.rtlCursor.tick).toBe(25);
    openedSource.length = 0;
    const properties = page.getByRole('region', {name: 'Object Properties'});
    await page.locator('#state-labels [data-state-row="0"] [data-object-state]').click();
    await expect(properties.getByRole('heading', {name: 'State Properties'})).toBeVisible();
    await expect(properties).toContainText('tb.dut.ready');
    await page.locator('li[data-from="0"][data-to="1"] [data-object-edge]').click();
    await expect(properties.getByRole('heading', {name: 'Transition Properties'})).toBeVisible();
    await expect(properties).toContainText('LOW (0)');
    await expect(properties).toContainText('HIGH (1)');
    await expect(properties.getByRole('button', {name: 'Open overriding write'})).toHaveCount(2);
    await properties.getByRole('button', {name: 'Close Properties'}).click();
    await page.getByRole('button', {name: 'Analysis Report', exact: true}).click();
    const analysis = page.getByRole('region', {name: 'FSM analysis report'});
    await expect(analysis.getByRole('table', {name: 'State Report', exact: true})).toBeVisible();
    await expect(analysis.getByRole('table', {name: 'Transition Report', exact: true})).toContainText('Overridden when');
    await analysis.getByRole('button', {name: '12', exact: true}).click();
    await expect.poll(() => viewer.rtlCursor.tick).toBe(12);
    await page.getByRole('button', {name: 'Save Analysis Report'}).click();
    // The workspace provider creates the file before the JSON write finishes.
    await expect.poll(() => fs.existsSync(analysisFile) && fs.readFileSync(analysisFile, 'utf8').endsWith('\n')).toBe(true);
    expect(JSON.parse(fs.readFileSync(analysisFile, 'utf8'))).toMatchObject({
      mode: 'clock', first: {bits: '0', tick: '12'},
      states: [{bits: '0', count: '1', tick: '12'}, {bits: '1', count: '0'}, {bits: 'x', count: '0'}],
    });
    await page.getByRole('button', {name: 'Load Report Files'}).click();
    const accumulated = analysis.getByRole('table', {name: 'Accumulated State Report', exact: true});
    await expect(accumulated.getByRole('row', {name: 'LOW 0 2'})).toBeVisible();
    await expect(accumulated.getByRole('button')).toHaveCount(0);
    await fs.promises.writeFile(analysisFile, '{}');
    await page.getByRole('button', {name: 'Load Report Files'}).click();
    await expect(page.getByText('Prior FSM report 1:', {exact: false})).toBeVisible();
    await expect(accumulated.getByRole('row', {name: 'LOW 0 2'})).toBeVisible();
    await page.getByRole('button', {name: 'Clear Prior Reports'}).click();
    await expect(accumulated).toHaveCount(0);
    viewer.rtlCursor = {tick: 25};
    const lowToHigh = rtl.getByRole('listitem').filter({hasText: 'LOW → HIGH'});
    await lowToHigh.getByRole('button', {name: 'Open RTL', exact: true}).click();
    await lowToHigh.getByRole('button', {name: 'Open overriding write'}).first().click();
    await expect(rtl.getByRole('heading', {name: 'RTL state actions'})).toBeVisible();
    await rtl.getByRole('button', {name: 'Open action RTL'}).first().click();
    await expect.poll(() => openedSource).toEqual([
      {uri: location.uri, line: 6, character: 4}, {uri: override.uri, line: 7, character: 4},
      {uri: actionLocation.uri, line: 9, character: 4},
    ]);
    await rtl.getByRole('button', {name: 'Port Links', exact: true}).click();
    await expect(rtl.getByRole('button', {name: 'Open linked state graph'})).toBeHidden();
    await rtl.getByRole('button', {name: 'Port Links', exact: true}).click();
    await rtl.getByText('tb.linked.state', {exact: true}).click();
    await rtl.getByRole('button', {name: 'tb.dut.ready → tb.linked.go'}).click();
    await expect.poll(() => openedSource.at(-1)?.line).toBe(12);
    await rtl.getByRole('button', {name: 'Show connected FSMs'}).click();
    const network = page.getByRole('region', {name: 'Connected state machines'});
    await expect(network.getByRole('article')).toHaveCount(3);
    await expect(network.getByRole('article', {name: 'tb.leaf.state'})).toContainText('State signal is not recorded');
    await expect(network.getByText('tb.leaf.state → tb.dut.clk', {exact: true})).toBeVisible();
    await network.getByText('tb.linked.state → tb.leaf.state', {exact: true}).click();
    await network.getByRole('button', {name: 'tb.linked.ready → tb.leaf.go'}).click();
    await expect.poll(() => openedSource.at(-1)?.line).toBe(12);
    const linkedCard = network.getByRole('article', {name: 'tb.linked.state'});
    await expect(linkedCard).toContainText('Cursor A · 25 · 0');
    await linkedCard.getByRole('button', {name: '0 → 1'}).click();
    await expect(linkedCard).toContainText('Cursor A · 30 · 1');
    await expect(network.getByRole('article', {name: 'tb.dut.clk'})).toContainText('Cursor A · 30');
    await network.getByRole('button', {name: 'Hide connected FSMs'}).click();
    await expect(network).toBeHidden();
    viewer.rtlCursor = {tick: 25};
    await rtl.getByRole('button', {name: 'Open linked state graph'}).click();
    await expect.poll(() => linkedPanel?.webview.html).toContain('Cursor A · 25');
    expect(linkedPanel.webview.html).toContain('<h2>tb.linked.state</h2>');
    await page.route('http://wave.test/linked', route => route.fulfill({
      contentType: 'text/html', body: linkedPanel.webview.html,
    }));
    // Both panels share one Playwright page. Stop the outgoing panel's
    // cursor polling before navigation destroys its JavaScript context.
    dispose();
    dispose = undefined;
    await page.goto('http://wave.test/linked');
    const linkedRtl = page.getByRole('region', {name: 'RTL conditions'});
    await linkedRtl.getByText('tb.dut.clk', {exact: true}).click();
    await expect(linkedRtl.getByText('Upstream', {exact: true})).toBeVisible();
    await expect(linkedRtl.getByRole('button', {name: 'tb.dut.ready → tb.linked.go'})).toBeVisible();
    await linkedRtl.getByRole('listitem').filter({has: page.getByText('tb.dut.clk', {exact: true})})
      .getByRole('button', {name: 'Open linked state graph'}).click();
    await expect.poll(() => sourceOpens).toBe(2);
    expect(panel.webview.html).toContain('Cursor A · 25');
    const sourceOnlyQuery = async (_operation, direction) => ({
      root: 0, scope: 'elaborated', frontier: [],
      signals: [{id: 0, name: 'state', instance: 'tb.undumped', declaration: location, packedRange: [0, 0]}],
      assignments: direction === 'drivers' ? [{kind: 'nonblocking', targets: [0], inputs: [],
        value: {op: 'unsignedBit', args: true}, location: actionLocation}] : [],
    });
    const sourceOnly = await inspectStateMachine(viewer, {
      signal: 'tb.undumped.state', tick: '25', states: {0: 'Idle', 1: 'Run'},
    }, AbortSignal.timeout(5000), sourceOnlyQuery);
    expect(sourceOnly.recorded).toBe(false);
    dispose?.();
    expect(showSavedPartialFsm(code, viewer, sourceOnly, {name: 'RTL recovery', states: ['0', '1'], rtl: true},
      error => errors.push(String(error)), sourceOnlyQuery)).toBe(2);
    await page.route('http://wave.test/undumped', route => route.fulfill({
      contentType: 'text/html', body: panel.webview.html,
    }));
    await page.goto('http://wave.test/undumped');
    await expect(page.locator('#diagram')).toBeVisible();
    await expect(page.locator('#partial-members')).toHaveText('2 of 2 states');
    await expect(page.getByRole('button', {name: 'Add Signal(s) to Waveform'})).toBeDisabled();
    await page.getByRole('button', {name: 'Open transition RTL'}).first().click();
    await expect.poll(() => openedSource.at(-1)?.line).toBe(9);
    expect(errors).toEqual([]);
  } finally {
    dispose?.();
    disposeLinked?.();
    backend.dispose();
    fs.rmSync(directory, {recursive: true, force: true});
  }
});
