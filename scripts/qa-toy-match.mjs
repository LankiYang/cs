// Real Toy ZIP and real local rooms. Only endpoint values are replaced in memory.
// Usage: npm run qa:toy -- <toy-growth.zip> <cdn-bundle> [--all|--hunt-only|--full-hunt] [--faults] [--passwords] [--repeat=5] [--webkit] [--embed] [--logic-only] [--rotate]
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { unzipSync } from 'three/addons/libs/fflate.module.js';
import { PERFORMANCE_MAPS } from '../shared/performance-map-pool.js';
import { arenaMaps, matchModes } from '../shared/match-modes.js';
import { checkToyFiles, checkToyPackage } from './toy-required.mjs';

const args = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const zip = resolve(args[0] || 'artifacts/deploy/toy-growth.zip');
const cdn = resolve(args[1] || 'artifacts/deploy/cdn-bundle');
const all = process.argv.includes('--all');
const faults = process.argv.includes('--faults');
const useWebKit = process.argv.includes('--webkit');
const embedded = process.argv.includes('--embed');
const logicOnly = process.argv.includes('--logic-only');
const rotate = process.argv.includes('--rotate');
// Viewport width, height and CSS safe insets in top/right/bottom/left order.
// These cases exercise layout only. The host SDK and hardware are not simulated.
const screens = [
  { device: 'iPhone SE', dpr: 2, wide: [667,375,0,0,0,0], tall: [375,667,20,0,0,0] },
  { device: 'iPhone 13', dpr: 3, wide: [844,390,0,47,21,47], tall: [390,844,47,0,34,0] },
  { device: 'Pixel 7', dpr: 2, wide: [915,412,0,0,16,34], tall: [412,915,28,0,16,0] },
  { device: 'iPad (gen 7)', dpr: 2, wide: [1024,768,24,0,20,0], tall: [768,1024,24,0,20,0] },
];
const repeat = Number(process.argv.find(arg => arg.startsWith('--repeat='))?.slice(9) ?? 1);
assert.ok(Number.isSafeInteger(repeat) && repeat >= 1 && repeat <= 20, '--repeat requires 1 to 20 sessions');
const cacheFaults = ['read-denied', 'open-stalled', 'read-stalled', 'write-stalled', 'write-denied'];
const controlFaults = [
  ['deathmatch', 'de_dust2', false, 'fullscreen-denied'],
  ['defuse', 'de_inferno', true, 'fullscreen-denied'],
  ['deathmatch', 'de_dust2', false, 'mouse-denied'],
  ['deathmatch', 'de_dust2', true, 'mouse-denied'],
  ['defuse', 'de_inferno', false, 'mouse-denied'],
  ['defuse', 'de_inferno', true, 'mouse-denied'],
  ['infection', 'de_pyramid', false, 'mouse-denied'],
  ['infection', 'de_pyramid', true, 'mouse-denied'],
];
const files = unzipSync(await readFile(zip));
const runtimeFile = Object.keys(files).find(name => /^runtime-config-[\da-f]+\.js$/.test(name));
assert.ok(runtimeFile, 'Missing runtime configuration');
const read = name => new TextDecoder().decode(files[name]);
const rt = JSON.parse(read(runtimeFile).split('__CS2_STATIC_RUNTIME__=')[1].trim().replace(/;$/, ''));
checkToyPackage(rt, (await stat(zip)).size);
checkToyFiles(rt, rel => files[rel]?.length);
for (const name of [rt.assetManifestName, rt.assetManifestMobileName]) {
  const { files: entries } = JSON.parse(read('assets/' + name));
  assert.ok(entries.length && entries.every(f => f.path && Number.isSafeInteger(f.bytes) &&
    f.bytes >= 0 && /^[0-9a-f]{64}$/i.test(f.sha256)), name);
}
const ids = JSON.parse(read(rt.catalogPath.replace(/^\.\//, ''))).maps.map(m => m.id);
const hunt = !!rt.prophuntConfigPath;
const fullHunt = process.argv.includes('--full-hunt');
const passwords = process.argv.includes('--passwords');
assert.ok(!passwords || (embedded && !fullHunt && !all && !faults && !rotate && repeat === 1),
  '--passwords tests the four lobby routes with --embed');
const huntOnly = fullHunt || process.argv.includes('--hunt-only');
assert.ok(!fullHunt || (!rotate && !faults && repeat === 1), '--full-hunt is one real-time session');
assert.ok(!huntOnly || !all, 'Choose either --hunt-only or --all');
if (huntOnly) { cacheFaults.length = 0; controlFaults.length = 0; }
assert.equal(ids.includes('de_hidedust2'), hunt, 'Toy Hunt catalog/config mismatch');
if (huntOnly) assert.ok(hunt, 'Expected --prophunt in the Toy build');
const modes = huntOnly ? [] : [['deathmatch', 'de_dust2'], ['defuse', 'de_inferno']];
if (!huntOnly && ids.includes('de_pyramid')) modes.push(['infection', 'de_pyramid']);
if (hunt) {
  modes.push(['prophunt', 'de_hidedust2']);
  controlFaults.push(['prophunt', 'de_hidedust2', false, 'cold-worker'],
    ['prophunt', 'de_hidedust2', false, 'mouse-denied'], ['prophunt', 'de_hidedust2', true, 'mouse-denied']);
  const config = JSON.parse(read(rt.prophuntConfigPath));
  assert.equal(config.map.perf8.id, 'de_dust2');
  assert.equal(config.map.perf8.perf8Render.sha256, rt.bundledPerf8Meta.de_dust2[1]);
  assert.equal(config.mode, 'prophunt');
  assert.ok(!Object.keys(files).some(name => name.startsWith('maps/de_hidedust2/')), 'Duplicated Dust II');
}
const mainModes = [...modes];
if (all) {
  const expected = PERFORMANCE_MAPS.map(m => m.id);
  if (rt.infectionConfigPath) expected.push('de_pyramid');
  if (hunt) expected.push('de_hidedust2');
  assert.deepEqual([...ids].sort(), expected.sort(), 'Toy map catalog');
  for (const id of ids) {
    if (arenaMaps[id]) continue;
    for (const mode of ['deathmatch', 'defuse'])
      if (!modes.some(pair => pair[0] === mode && pair[1] === id)) modes.push([mode, id]);
  }
}
const { chromium, webkit, devices } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const host = '127.0.0.1';
const base = '/toy/qa/';
const tmp = await mkdtemp(join(tmpdir(), 'toy-match-'));
// Serve a real loopback document so browser network checks apply to both HTTP and WS.
const mime = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css',
  json: 'application/json', svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp',
  woff2: 'font/woff2', otf: 'font/otf', jpg: 'image/jpeg', mp3: 'audio/mpeg', glb: 'model/gltf-binary' };
let origin, browser;
async function serve(req, res, mirror) {
  if (mirror) res.setHeader('Access-Control-Allow-Origin', web);
  try {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    let body;
    if (embedded && mirror && path === '/embed.html') {
      // This second origin holds no player data. Deny pointer lock and
      // fullscreen to exercise real browser restrictions without SDK mocks.
      body = '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<iframe name="game" style="border:0;position:fixed;inset:0;width:100%;height:100%" ' +
        'sandbox="allow-scripts allow-same-origin" src="' + web + base + 'index.html"></iframe>';
    } else if (!mirror && path.startsWith(base)) {
      const rel = decodeURIComponent(path.slice(base.length)) || 'index.html';
      if (rel === runtimeFile) {
        const local = { ...rt, gameServerOrigin: origin, gameServerOrigins: [origin], ...bases };
        body = 'globalThis.__CS2_STATIC_RUNTIME__=' + JSON.stringify(local) + ';';
      } else if (Object.hasOwn(files, rel)) body = files[rel];
    } else if (mirror && path.startsWith('/cdn/')) {
      const file = resolve(cdn, decodeURIComponent(path.slice(5)));
      if (file.startsWith(cdn + sep)) body = await readFile(file);
    }
    if (body) {
      res.writeHead(200, { 'Content-Type': mime[path.split('.').at(-1)] || 'application/octet-stream',
        'Cache-Control': 'no-store' });
      return res.end(body);
    }
  } catch {}
  res.writeHead(404).end();
}
const site = createServer((req, res) => serve(req, res, false));
const mirror = createServer((req, res) => serve(req, res, true));
async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return 'http://' + host + ':' + server.address().port;
}
const web = await listen(site);
const cdnOrigin = await listen(mirror);
const bases = { assetBaseURL: cdnOrigin + '/cdn/assets/', mapBaseURL: cdnOrigin + '/cdn/maps/' };
const gateway = spawn(process.execPath, ['server/performance-maps.js'], {
  env: {
    PATH: process.env.PATH, HOME: tmp, TMPDIR: tmp, TEMP: tmp, TMP: tmp,
    PERF_HOST: host, PORT: '0', PERF_ALLOWED_ORIGINS: web,
    ...(logicOnly ? { PERF_LOGIC_GATEWAY_ONLY: '1', PERF_DISABLE_LOCAL_ASSETS: '1' } : {}),
    PERF_MAP_BASE_URL: bases.mapBaseURL, PERF_ASSET_BASE_URL: bases.assetBaseURL,
    PERF_INFECTION: '1', PERF_PROPHUNT: hunt || process.argv.includes('--enable-hunt-server') ? '1' : '0',
    INFECTION_LOGIC_ONLY: '1', PERF_MAX_HUMANS: '28', PERF_MAX_WORKERS: '2',
    PERF_STRICT_HEAVY_LOCK: '0', PERF_IDLE_MS: '5000',
    PERF_TOY_IDENTITY_MODE: 'off', PERF_TOY_JWKS_URL: 'data:application/json,{"keys":[]}',
    PERF_ROOMS_CACHE_MS: '0', PERF_TELEMETRY_DIR: join(tmp, 'telemetry'),
    PERF_MAIL_CONFIG: join(tmp, 'mail.json'), PERF_AC_BAN_FILE: join(tmp, 'bans.json'),
    PERF_REPORT_FILE: join(tmp, 'reports.json'),
  },
  stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
});
const exited = once(gateway, 'exit');
try {
  let text = '';
  gateway.stdout.on('data', part => { text = (text + part).slice(-4096); });
  for (let i = 0; !origin && i < 300; i++) {
    assert.equal(gateway.exitCode, null, 'Local gateway failed to start');
    origin = text.match(/http:\/\/127\.0\.0\.1:\d+\/perf\//)?.[0].split('/perf/')[0];
    if (!origin) await delay(50);
  }
  assert.ok(origin, 'No local gateway');
  browser = useWebKit ? await webkit.launch() : await chromium.launch({
    executablePath: process.env.CHROME_BIN,
    args: ['--enable-unsafe-swiftshader', '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-proxy-server'],
  });
  console.log('Browser', browser.browserType().name(), browser.version());
  for (const [mode, map] of modes) {
    if (passwords) {
      await play(mode, map, false, 'locked');
    } else if (fullHunt) {
      await play(mode, map, useWebKit);
    } else if (rotate) {
      for (const screen of screens) await play(mode, map, true, '', screen);
    } else {
      for (const touch of [false, true]) await play(mode, map, touch);
    }
  }
  if (faults) {
    if (!huntOnly) {
      await play('deathmatch', 'de_dust2', false, 'manifest');
      await play('defuse', 'de_inferno', true, 'map');
    }
    for (const [mode, map] of mainModes) await play(mode, map, true, 'no-cache');
    for (const fault of cacheFaults) await play('deathmatch', 'de_dust2', true, fault);
    for (const args of controlFaults) await play(...args);
  }
  const variants = fullHunt || passwords ? 1 : rotate ? screens.length : 2;
  console.log('PASS', modes.length * variants, 'cold sessions and',
    passwords ? 0 : variants * modes.reduce((n, pair) => n + visits(pair) - 1, 0), 'warm repeats,',
    faults ? (huntOnly ? 0 : 2) + mainModes.length + cacheFaults.length + controlFaults.length : 0, 'fault cases');
} finally {
  try { await browser?.close(); }
  finally {
    for (const server of [site, mirror]) {
      server.closeAllConnections();
      server.close();
    }
    if (gateway.connected) gateway.disconnect();
    const result = await exited;
    await rm(tmp, { force: true, recursive: true });
    assert.deepEqual(result, [0, null], 'Shutdown');
  }
}

function visits([mode, map]) {
  if (rotate) return repeat;
  return Math.max(repeat, mode === 'defuse' && !rt.bundledMaps.includes(map) ? 2 : 1);
}

async function sampleLobby(cdp, tag, visit, readyMs) {
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  const {documents, nodes, jsEventListeners} = await cdp.send('Memory.getDOMCounters');
  console.log('LOBBY', JSON.stringify({
    tag, visit, readyMs, documents, nodes, jsEventListeners,
    heapMiB: +(heap.usedSize / 2 ** 20).toFixed(2),
    buffersMiB: heap.backingStorageSize == null ? null : +(heap.backingStorageSize / 2 ** 20).toFixed(2),
  }));
}

async function verifyEdgeTurn(page, frame, hunt = false) {
  await frame.waitForFunction(hunt => hunt ? Number.isFinite(toyQA.yaw) : window.__dust2?.getStatus().player?.alive, hunt);
  const {width,height} = page.viewportSize();
  const y = Math.floor(height / 2);
  const center = Math.floor(width / 2);
  const move = x => page.mouse.move(x, y, {steps: 10});
  const turn = async (x, seconds, minAngle=0) => {
    await move(x);
    // The arena probe samples 30 Hz *outgoing inputs*, not the render camera.
    // Take the first packet after mousemove as the baseline. Otherwise the
    // final movement of the return sweep is counted as idle edge rotation.
    if (hunt) {
      const lastPacket = await frame.evaluate(() => toyQA.inputSeq);
      await frame.waitForFunction(seq => toyQA.inputSeq > seq, lastPacket, {timeout:1500});
    }
    return frame.evaluate(async ({seconds,minAngle,hunt}) => {
      const yaw = () => hunt ? toyQA.yaw : window.__dust2.getStatus().cameraAim.yaw;
      await new Promise(requestAnimationFrame);
      const start = performance.now();
      let last = yaw(), angle = 0, frames = 0;
      do {
        await new Promise(requestAnimationFrame);
        const current = yaw(), delta = current-last;
        angle += Math.atan2(Math.sin(delta), Math.cos(delta));
        last = current;
        frames++;
        if (minAngle && Math.abs(angle) >= minAngle) break;
      } while (performance.now()-start < seconds*1000);
      return {angle, frames, elapsed: Math.round(performance.now()-start)};
    }, {seconds,minAngle,hunt});
  };
  await move(center);
  const right = await turn(width-8, 12, Math.PI*2+0.1);
  const stop = await turn(center, 0.42);
  const left = await turn(8, 2);
  console.log('Edge turn', hunt ? 'prophunt' : 'deathmatch', JSON.stringify({right, stop, left}));
  assert.ok(Math.abs(right.angle) > Math.PI*2, 'Could not turn through a full circle');
  assert.ok(Math.abs(stop.angle) < 0.02, 'Turning continued away from the edge');
  assert.ok(Math.abs(left.angle) > 0.2 && left.angle * right.angle < 0, 'Left edge did not reverse turning');
  await move(center);
}

async function applyInsets(frame, dims) {
  await frame.evaluate(([, , ...insets]) => {
    const root = document.documentElement;
    for (const [i, dir] of ['top', 'right', 'bottom', 'left'].entries())
      root.style.setProperty('--toy-safe-' + dir, insets[i] + 'px', 'important');
    document.body.classList.add('toy-host');
    window.dispatchEvent(new Event('resize'));
  }, dims);
}

async function verifyRotations(page, frame, screen, mode, map) {
  for (const orientation of ['wide', 'tall', 'wide']) {
    const dims = screen[orientation];
    await page.setViewportSize({ width: dims[0], height: dims[1] });
    await applyInsets(frame, dims);
    await frame.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, dims);
    await frame.waitForSelector('#touch-controls:not([hidden]) .touch-fire');
    // Allow the resize handler and the layout transition to settle.
    await delay(560);
    const result = await frame.evaluate(([width, height, top, right, bottom, left]) => {
      const shown = [], blocked = [];
      let enabled = 0;
      for (const el of document.querySelectorAll('#touch-controls [data-layout-id]')) {
        const box = el.getBoundingClientRect();
        if (!box.width || !box.height || getComputedStyle(el).visibility === 'hidden') continue;
        shown.push(el.dataset.layoutId);
        if (el.disabled) continue;
        enabled++;
        const x = box.x + box.width/2, y = box.y + box.height/2;
        if (x < left || x >= width-right || y < top || y >= height-bottom ||
            !el.contains(document.elementFromPoint(x, y))) blocked.push(el.dataset.layoutId);
      }
      const missing = ['fire', 'move', 'jump', 'menu'].filter(name => !shown.includes(name));
      return { missing, blocked, shown: shown.length, enabled };
    }, dims);
    const stats = { device: screen.device, dpr: screen.dpr, mode, map, orientation, dims, ...result };
    console.log('MOBILE', JSON.stringify(stats));
    assert.deepEqual(result.missing, [], 'Missing essential control');
    assert.deepEqual(result.blocked, [], 'Control center outside safe area or covered');
  }
}

async function play(mode, map, touch, fault = '', screen = null) {
  const arena = matchModes.modes[mode].runtime === 'arena';
  const count = fault ? 1 : visits([mode, map]);
  // WebKit's ephemeral context drops Cache entries on navigation even on
  // an empty page. Give warm runs a fresh, disposable on-disk profile.
  const profile = useWebKit && count > 1 ? await mkdtemp(join(tmp, 'profile-')) : null;
  const options = {
    ...devices[touch ? 'iPhone 13' : useWebKit ? 'Desktop Safari' : 'Desktop Chrome'], deviceScaleFactor: 1,
    viewport: touch ? {width: 844, height: 390} : {width: 1366, height: 768}, serviceWorkers: 'block',
  };
  if (screen) {
    assert.ok(devices[screen.device], 'Unknown emulation device ' + screen.device);
    Object.assign(options, devices[screen.device], { deviceScaleFactor: screen.dpr,
      viewport: { width: screen.wide[0], height: screen.wide[1] } });
  }
  const context = profile ? await webkit.launchPersistentContext(profile, options) : await browser.newContext(options);
  const page = context.pages()[0] ?? await context.newPage();
  let p = page.mainFrame();
  const cdp = !useWebKit && repeat > 1 && !fault ? await context.newCDPSession(page) : null;
  page.setDefaultTimeout(30000);
  const tag = [mode, map, touch ? 'touch' : 'desktop'].join(' ');
  const failures = [], requests = [];
  const injected = fault === 'manifest' ? base + 'assets/' + rt.assetManifestName :
    fault === 'map' ? '/cdn/maps/' + map + '/compiled/physics.vidx' : '';
  let intercepted = 0, acknowledged = false;
  if (fault === 'fullscreen-denied' || fault === 'mouse-denied') {
    await page.addInitScript(fault => {
      window.permissionReads = 0;
      const deny = () => {
        window.permissionReads++;
        throw new DOMException('The operation is insecure.', 'SecurityError');
      };
      if (fault === 'fullscreen-denied') {
        Object.defineProperty(document, 'fullscreenEnabled', {get: deny});
        Object.defineProperty(navigator, 'keyboard', {get: deny});
      } else {
        Object.defineProperty(document, 'pointerLockElement', {get: deny});
      }
    }, fault);
  } else if (fault === 'no-cache') {
    await page.addInitScript(() => Object.defineProperty(window, 'caches', {
      get() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
    }));
  } else if (cacheFaults.includes(fault)) {
    await page.addInitScript(fault => {
      const [kind, action] = fault.split('-');
      const proto = kind === 'open' ? CacheStorage.prototype : Cache.prototype;
      const method = { open: 'open', read: 'match', write: 'put' }[kind];
      window.cacheCalls = 0;
      proto[method] = async () => {
        window.cacheCalls++;
        if (action === 'denied') throw new DOMException('The operation is insecure.', 'SecurityError');
        return new Promise(() => {});
      };
    }, fault);
  }
  let policyNotices = 0;
  page.on('pageerror', err => {
    // On WebKit the inspector emits this exact host-level notice even for
    // a plain read that returns false without raising a JS exception.
    if (useWebKit && embedded && err.stack?.startsWith("Permission policy 'Fullscreen' check failed for document with origin '" + web + "'.")) {
      policyNotices++;
    } else failures.push(err.message);
  });
  page.on('crash', () => failures.push('Page crashed'));
  page.on('response', res => {
    const url = new URL(res.url());
    if (url.protocol === 'blob:' || url.protocol === 'data:') return;
    const path = url.pathname;
    if (path === injected && res.status() === 503) acknowledged = true;
    else if (res.status() >= 400) failures.push([path, res.status()]);
    requests.push(path);
  });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (![web, cdnOrigin, origin].includes(url.origin)) return route.abort();
    if (url.pathname === injected && !intercepted++) {
      return route.fulfill({ status: 503, headers: { 'Access-Control-Allow-Origin': web }, body: '' });
    }
    return route.continue();
  });
  await page.addInitScript(({gateway, delayJoin}) => {
    const probe = window.toyQA = { joins: 0, frames: 0, welcome: 0, contextLosses: 0 };
    document.addEventListener('webglcontextlost', () => { probe.contextLosses++; }, true);
    const Native = WebSocket;
    window.WebSocket = class extends Native {
      constructor(value, ...args) {
        if (new URL(value, location.href).host !== gateway) throw Error('Unexpected WebSocket host');
        super(value, ...args);
        this.addEventListener('message', event => {
          const { data } = event;
          if (typeof data !== 'string') return;
          const m = JSON.parse(data);
          if (m.type === 'frame' && this === probe.stalledSocket) {
            probe.blockedFrames++;
            event.stopImmediatePropagation();
            return;
          }
          if (m.type === 'welcome') {
            Object.assign(probe, {room: m.room, mode: m.mode, id: m.id, resumed: m.resumed, socket: this, frames: 0});
            probe.welcome++;
          }
          if (['snapshot', 'snapshotDelta', 'frame'].includes(m.type)) {
            if (!probe.frames && probe.welcome === 1) probe.earlyEntry = document.getElementById('loading-screen')?.hidden;
            probe.frames++;
          }
        });
      }
      send(data) {
        const msg = typeof data === 'string' && JSON.parse(data);
        if (msg?.type === 'input') {
          probe.yaw = msg.yaw;
          probe.inputSeq = msg.seq;
        }
        if (msg?.type === 'join') {
          probe.joins++;
          probe.private = !!msg.password;
          // Keep the socket open without a seat while the first map worker warms up.
          if (delayJoin && probe.joins === 1) {
            setTimeout(() => {
              if (this.readyState === Native.OPEN) {
                probe.delayedJoin = true;
                super.send(data);
              }
            }, 6500);
            return;
          }
        }
        super.send(data);
      }
    };
  }, { gateway: new URL(origin).host, delayJoin: fault === 'cold-worker' });
  const act = selector => touch ? p.tap(selector) : p.click(selector);
  async function enterBattle() {
    await act('#resume-button');
    // The HUD is already drawn under the entry menu. Wait for control to be
    // handed over, or exercise the visible fallback when the browser denies lock.
    await p.waitForFunction(() => {
      const menu = document.getElementById('pause-menu');
      return (menu.hidden && menu.dataset.entry !== 'first') ||
        document.getElementById('resume-fallback-button')?.getClientRects().length > 0;
    });
    if (await p.isVisible('#resume-fallback-button')) {
      assert.ok(!touch, 'A tap offered mouse controls');
      await act('#resume-fallback-button');
      await p.waitForSelector('body.drag-look-active', { state: 'attached' });
      console.log('Mouse fallback', tag);
    }
    await p.waitForSelector('#pause-menu', { state: 'hidden' });
    if (touch) await p.waitForSelector('#touch-controls:not([hidden]) .touch-fire');
    await p.waitForSelector('#hud:visible');
  }
  try {
    if (embedded) {
      await page.goto(cdnOrigin + '/embed.html', {waitUntil: 'load'});
      p = page.frame({name: 'game'});
      assert.ok(p && p.parentFrame() === page.mainFrame(), 'Missing embedded game');
    } else {
      await page.goto(web + base + 'index.html', { waitUntil: 'domcontentloaded' });
    }
    for (let i = 0; i < count; i++) {
      requests.length = 0;
      if (screen) await applyInsets(p, screen.wide);
      await act('#openCustomModal');
      await act('[data-custom-mode=' + mode + ']');
      await act('#customMapGrid [data-map=' + map + ']');
      const password = String(Math.floor(100000 + Math.random() * 900000));
      await p.fill('#customRoomPassword', password);
      if (passwords) {
        // A WebView may deny writes without throwing. Do not create a public room instead.
        await p.evaluate(() => {
          const set = Storage.prototype.setItem;
          Storage.prototype.setItem = function(k, v) {
            if (k !== 'cs.room.password.v1') return set.call(this, k, v);
          };
          window.restoreStorage = () => { Storage.prototype.setItem = set; };
        });
        await act('#customLaunchBtn');
        await p.waitForSelector('#customLaunchBtn:has-text("未建房")');
        assert.equal((await (await fetch(origin + '/perf/rooms.json')).json()).totalRooms, 0);
        await p.evaluate(() => window.restoreStorage());
      }
      const start = performance.now();
      await act('#customLaunchBtn');
      await p.waitForURL(u => u.pathname === base + 'play.html', { waitUntil: 'domcontentloaded' });
      const route = new URL(p.url());
      assert.equal(route.searchParams.get('map'), map);
      assert.equal(route.searchParams.get('matchMode'), mode);
      assert.ok(![...route.searchParams.values()].includes(password), 'Room password in URL');
      await p.waitForSelector('#resume-button:visible, #loading-error:not([hidden])');
      if (injected) {
        assert.ok(acknowledged, 'Fault was not observed by the client');
        if (await p.isVisible('#loading-error')) {
          assert.equal(await p.evaluate(() => toyQA.joins), 0, 'Joined before required assets loaded');
          await act('#retry-load');
          await p.waitForSelector('#resume-button:visible');
        }
        assert.equal(intercepted, 2, 'Expected one retry after the failed download');
      }
      assert.ok(!await p.isVisible('#loading-error'), await p.textContent('#loading-error-text'));
      await p.waitForFunction(() => toyQA.welcome === 1 && toyQA.frames >= 3);
      if (fault === 'cold-worker') {
        assert.deepEqual(await p.evaluate(() => [toyQA.joins, toyQA.delayedJoin, toyQA.earlyEntry]),
          [1, true, false], 'A slow first join should keep one connection and wait for the first frame');
      }
      if (cacheFaults.includes(fault)) {
        const calls = await p.evaluate(() => window.cacheCalls);
        assert.ok(calls > 0 && calls <= 32, 'Cache fault must trigger without per-file retries, got ' + calls);
      }
      const seat = await p.evaluate(() => [toyQA.room, toyQA.id, toyQA.mode, toyQA.private]);
      assert.ok(seat[0] && seat[1] != null && seat[2] === mode && seat[3], 'Expected a private room');
      if (!i && !arena) {
        const name = touch ? rt.assetManifestMobileName : rt.assetManifestName;
        assert.ok(requests.includes(base + 'assets/' + name), 'Expected ' + name);
      }
      if (screen) await applyInsets(p, screen.wide);
      await enterBattle();
      if (mode === 'prophunt') {
        assert.ok(requests.includes(base + rt.prophuntConfigPath));
        assert.ok(!requests.includes(base + rt.infectionConfigPath));
        assert.ok(!requests.some(path => path.includes('arena.glb') || path.includes('/cdn/maps/de_dust2/') ||
          path.startsWith('/perf/maps/')), 'Hunt downloaded external map data');
        if (!i) assert.ok(requests.includes(base + 'maps/de_dust2/render/map.p8b.zst.glb'), 'Hunt missed bundled Dust II');
        await p.waitForSelector('#identity:has-text("躲藏者")');
        const old = await p.locator('#identity').innerText();
        if (touch) await act('#touch-controls [data-action=reload]');
        else await page.keyboard.press('KeyR', { delay: 100 });
        await p.waitForFunction(name => document.querySelector('#identity').innerText !== name, old);
      }
      const readyMs = Math.round(performance.now() - start);
      if (fault === 'fullscreen-denied' || fault === 'mouse-denied') {
        assert.ok(await p.evaluate(() => window.permissionReads > 0), 'Permission fault was not exercised');
      }
      const downloaded = requests.filter(path => path.startsWith('/cdn/maps/' + map + '/') &&
        /\/(?:physics\.(?:vidx|f32)|map\.(?:p8b|mgp))$/.test(path));
      if (!arena) assert.equal(downloaded.length > 0, !i && !rt.bundledMaps.includes(map),
        'Unexpected map source or cache behavior');
      if (!i || repeat > 1) {
        if (fault === 'cold-worker') {
          // After admission, withhold only state frames. Pongs and outbound
          // inputs still flow, so only the in-game silence watchdog can fire.
          await p.evaluate(() => {
            const ws = toyQA.socket;
            const start = performance.now();
            toyQA.stalledSocket = ws;
            toyQA.blockedFrames = 0;
            ws.addEventListener('close', event => {
              toyQA.stall = { code: event.code, elapsed: performance.now() - start };
            }, { once: true });
          });
        } else await p.evaluate(() => toyQA.socket.close(4101, 'test-drop'));
        await p.waitForFunction(() => toyQA.welcome === 2 && toyQA.frames >= 3);
        if (fault === 'cold-worker') {
          const { stall, blockedFrames } = await p.evaluate(() => ({ stall: toyQA.stall, blockedFrames: toyQA.blockedFrames }));
          assert.ok(blockedFrames > 0);
          assert.equal(stall.code, 4001);
          assert.ok(stall.elapsed >= 4500 && stall.elapsed < 8500, JSON.stringify(stall));
          console.log('Frame stall recovered', mode, Math.round(stall.elapsed), 'ms to disconnect');
        }
        // Standard play assigns a new connection ID on seat restoration.
        const restored = await p.evaluate(() => [toyQA.room, toyQA.id, toyQA.mode, toyQA.resumed]);
        assert.equal(restored[0], seat[0]);
        assert.equal(restored[2], mode);
        if (arena) assert.equal(restored[1], seat[1]);
        else assert.ok(restored[3], 'Standard seat was not restored');
      }
      if (await p.isVisible('#pause-menu[data-entry=first] #resume-button')) await enterBattle();
      await p.waitForSelector('#pause-menu', { state: 'hidden' });
      if (screen) await verifyRotations(page, p, screen, mode, map);
      if (passwords) await verifyLockedJoin(mode, map, seat[0], password);
      if (embedded && !touch && (!fault || fault === 'mouse-denied') && !i &&
          ((mode === 'deathmatch' && map === 'de_dust2') || mode === 'prophunt'))
        await verifyEdgeTurn(page, p, mode === 'prophunt');
      if (fault === 'mouse-denied')
        assert.equal(await p.evaluate(() => window.permissionReads), 1, 'Repeated pointer lock probes after denial');
      if (repeat > 1) await p.waitForFunction(() => toyQA.frames >= 15);
      assert.equal(await p.evaluate(() => toyQA.contextLosses), 0, 'Lost WebGL context');
      if (fullHunt) {
        await playThroughHunt(page, p, touch, start);
      } else if (!await p.isVisible('#leave-button')) {
        if (touch) await act('#touch-controls [data-action=menu]');
        else {
          const fullscreen = await p.evaluate(() => !!document.fullscreenElement);
          await page.keyboard.press('Escape');
          // WebKit can consume Esc itself, leaving fullscreen without sending
          // a keydown to the page. Only repeat when that transition occurred.
          if (fullscreen) {
            await p.waitForFunction(() => !document.fullscreenElement || !document.getElementById('pause-menu').hidden);
            if (await p.evaluate(() => !document.fullscreenElement && document.getElementById('pause-menu').hidden))
              await page.keyboard.press('Escape');
          }
        }
      }
      if (!fullHunt) {
        await p.waitForSelector('#leave-button:visible', { timeout: 4000 });
        await act('#leave-button');
      }
      await p.waitForURL(u => u.pathname === base + 'index.html', {waitUntil: 'domcontentloaded'});
      if (embedded) assert.equal(page.url(), cdnOrigin + '/embed.html', 'Game navigated the host page');
      await p.waitForSelector('#openCustomModal');
      for (let n = 0; n < 50; n++) {
        const directory = await (await fetch(origin + '/perf/rooms.json')).json();
        if (directory.totalHumans === 0 && directory.totalRooms === 0) break;
        assert.ok(n < 49, 'A room survived the return to the lobby');
        await delay(100);
      }
      if (cdp) await sampleLobby(cdp, tag, i + 1, readyMs);
      if (policyNotices) console.log('Host fullscreen notices', tag, policyNotices);
      assert.ok(policyNotices <= i + 1, 'Repeated fullscreen policy probes on a restricted page');
      assert.deepEqual(failures, []);
      console.log('PASS', tag, fault || (i ? 'warm' : 'cold + reconnect'), requests.length, 'responses',
        downloaded.length, 'external map payloads');
    }
  } catch (err) {
    console.log(await p.evaluate(() => ({
      entry: document.querySelector('#pause-menu')?.dataset.entry,
      paused: !document.querySelector('#pause-menu')?.hidden,
      page: location.pathname, joins: window.toyQA?.joins,
      welcome: window.toyQA?.welcome, frames: window.toyQA?.frames,
      blockedFrames: window.toyQA?.blockedFrames, stall: window.toyQA?.stall, socketState: window.toyQA?.socket?.readyState,
    })).catch(() => null));
    console.error(tag, fault, failures.slice(0, 5), await p.evaluate(() =>
      document.querySelector('#loading-error-text')?.textContent || document.querySelector('#load-label')?.textContent
    ).catch(() => 'Page unavailable'));
    throw err;
  } finally {
    await context.close();
    if (profile) await rm(profile, {recursive: true, force: true});
  }
}

// Both dialogs must work with scripts enabled but no allow-forms permission.
async function verifyLockedJoin(mode, map, room, password) {
  const context = await browser.newContext({ ...devices['iPhone 13'], viewport:{width:667,height:375},
    deviceScaleFactor:1, serviceWorkers:'block' });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => {
      if (!useWebKit || !e.stack?.startsWith("Permission policy 'Fullscreen' check failed for document with origin '" + web + "'."))
        errors.push(e.message);
    });
    page.on('response', res => { if (res.status() >= 400) errors.push([new URL(res.url()).pathname, res.status()]); });
    await context.route('**/*', route => [web, cdnOrigin, origin].includes(new URL(route.request().url()).origin)
      ? route.continue() : route.abort());
    await page.goto(cdnOrigin + '/embed.html');
    const f = page.frame({name:'game'});
    const join = '[data-room="' + map + ':' + room + '"]';
    await f.tap(join);
    await f.tap('#roomPasswordSubmit');
    await f.waitForSelector('#roomPasswordError:visible');
    await f.tap('#cancelRoomPasswordBtn');
    await f.tap(join);
    const incorrect = password + '9';
    await f.fill('#roomPasswordInput', incorrect);
    if (useWebKit) await f.press('#roomPasswordInput', 'Enter');
    else await f.tap('#roomPasswordSubmit');
    const retry = '#match-password-prompt input';
    await f.waitForSelector(retry);
    const url = new URL(f.url());
    assert.equal(url.searchParams.get('map'), map);
    // The standard runtime consumes matchMode on navigation. Check the
    // authoritative room below, after the password challenge succeeds.
    assert.equal(url.searchParams.get('room'), room);
    assert.ok(![...url.searchParams.values()].includes(incorrect));
    await f.fill(retry, password);
    if (useWebKit) await f.tap('#match-password-prompt [data-pw-confirm]');
    else await f.press(retry, 'Enter');
    await f.waitForSelector('#resume-button:visible');
    await f.tap('#resume-button');
    await f.waitForSelector('#touch-controls:not([hidden]) .touch-fire');
    const row = (await (await fetch(origin + '/perf/find-room.json?code=' + room)).json()).room;
    assert.equal(row?.humans, 2);
    assert.equal(row.mode, mode);
    assert.equal(row.mapId, map);
    assert.equal(row.locked, true);
    assert.equal(await f.evaluate(() => sessionStorage.getItem('cs.room.password.v1')), null);
    await f.tap('#touch-controls [data-action=menu]');
    await f.tap('#leave-button');
    await f.waitForURL(u => u.pathname === base + 'index.html');
    assert.deepEqual(errors, []);
    console.log('Password guest passed', mode, map);
  } finally {
    await context.close();
  }
}

// The worker owns both clocks. Use real inputs, never change server step or room state.
async function playThroughHunt(page, frame, touch, start) {
  const elapsed = () => Math.round((performance.now() - start) / 1000);
  for (const round of [1, 2]) {
    const phase = stage => frame.locator('#phase').filter({ hasText: '第 ' + round + '/2 局' }).filter({ hasText: stage });
    await phase('躲藏中').waitFor();
    await frame.locator('#identity').filter({ hasText: round === 1 ? '躲藏者' : '猎人' }).waitFor();
    console.log('Hunt round', round, 'hiding at', elapsed());
    await phase('搜寻中').waitFor({ timeout: 80000 });
    console.log('Hunt round', round, 'search at', elapsed());
    // Leave the hider still to exercise AFK exemption. Actively move the hunter.
    const end = phase('本局结束');
    const limit = elapsed() + 335;
    while (!await end.isVisible()) {
      assert.ok(elapsed() < limit, 'Search did not finish in time');
      if (round === 2) {
        if (touch) {
          const jump = frame.locator('#touch-controls [data-action=jump]');
          const mask = frame.locator('#hunt-blind:not([hidden])');
          if (await mask.isVisible()) {
            assert.ok(await jump.isDisabled(), 'Blind hunter could jump');
            console.log('Hunt blackout at', elapsed(), await mask.textContent());
            await mask.waitFor({state:'hidden', timeout:16000});
            if (await end.isVisible()) break;
            await frame.waitForSelector('#touch-controls [data-action=jump]:enabled', { timeout:2000 });
            console.log('Hunt recovered at', elapsed());
          }
          await jump.tap({timeout:4000});
        } else await page.keyboard.press('KeyW', { delay: 160 });
      }
      await end.waitFor({ timeout: 15000 }).catch(error => {
        if (error.name !== 'TimeoutError') throw error;
      });
      assert.equal(await frame.evaluate(() => window.toyQA?.welcome), 2, 'Unexpected disconnect or navigation');
    }
    const rows = frame.locator('.hunt-round');
    await rows.nth(round - 1).waitFor({ timeout: 3000 });
    assert.equal(await rows.count(), round);
    assert.equal(await frame.evaluate(() => toyQA.contextLosses), 0);
    console.log('Hunt round', round, 'result at', elapsed(), await rows.allTextContents());
  }
  await frame.waitForURL(u => u.pathname === base + 'index.html', { timeout: 15000, waitUntil: 'domcontentloaded' });
  console.log('Hunt automatic return at', elapsed());
}
