// Real Toy ZIP and real local rooms. Only endpoint values are replaced in memory.
// Usage: npm run qa:toy -- <toy-growth.zip> <cdn-bundle> [--all] [--faults]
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
import { checkToyFiles, checkToyPackage } from './toy-required.mjs';

const args = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const zip = resolve(args[0] || 'artifacts/deploy/toy-growth.zip');
const cdn = resolve(args[1] || 'artifacts/deploy/cdn-bundle');
const all = process.argv.includes('--all');
const faults = process.argv.includes('--faults');
const cacheFaults = ['read-denied', 'open-stalled', 'read-stalled', 'write-stalled', 'write-denied'];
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
const modes = [['deathmatch', 'de_dust2'], ['defuse', 'de_inferno'], ['infection', 'de_pyramid']];
if (all) {
  const ids = JSON.parse(read(rt.catalogPath.replace(/^\.\//, ''))).maps.map(m => m.id);
  assert.deepEqual([...ids].sort(), [...PERFORMANCE_MAPS.map(m => m.id), 'de_pyramid'].sort(), 'Toy map catalog');
  for (const id of ids) {
    if (id === 'de_pyramid') continue;
    for (const mode of ['deathmatch', 'defuse'])
      if (!modes.some(pair => pair[0] === mode && pair[1] === id)) modes.push([mode, id]);
  }
}
const { chromium, devices } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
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
    if (!mirror && path.startsWith(base)) {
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
    PERF_MAP_BASE_URL: bases.mapBaseURL, PERF_ASSET_BASE_URL: bases.assetBaseURL,
    PERF_INFECTION: '1', INFECTION_LOGIC_ONLY: '1', PERF_MAX_HUMANS: '28', PERF_MAX_WORKERS: '2',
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
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN,
    args: ['--enable-unsafe-swiftshader', '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-proxy-server'],
  });
  for (const [mode, map] of modes) {
    for (const touch of [false, true]) await play(mode, map, touch);
  }
  if (faults) {
    await play('deathmatch', 'de_dust2', false, 'manifest');
    await play('defuse', 'de_inferno', true, 'map');
    for (const [mode, map] of modes.slice(0, 3)) await play(mode, map, true, 'no-cache');
    for (const fault of cacheFaults) await play('deathmatch', 'de_dust2', true, fault);
  }
  console.log('PASS', modes.length * 2, 'cold sessions and', 2 * modes.filter(warmRepeat).length, 'warm repeats,',
    faults ? 5 + cacheFaults.length : 0, 'fault cases');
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

function warmRepeat([mode, map]) {
  return mode === 'defuse' && !rt.bundledMaps.includes(map);
}

async function play(mode, map, touch, fault = '') {
  const context = await browser.newContext({
    ...devices[touch ? 'iPhone 13' : 'Desktop Chrome'], deviceScaleFactor: 1,
    viewport: touch ? {width: 844, height: 390} : {width: 1366, height: 768}, serviceWorkers: 'block',
  });
  const p = await context.newPage();
  p.setDefaultTimeout(30000);
  const tag = [mode, map, touch ? 'touch' : 'desktop'].join(' ');
  const failures = [], requests = [];
  const injected = fault === 'manifest' ? base + 'assets/' + rt.assetManifestName :
    fault === 'map' ? '/cdn/maps/' + map + '/compiled/physics.vidx' : '';
  let intercepted = 0, acknowledged = false;
  if (fault === 'no-cache') {
    await p.addInitScript(() => Object.defineProperty(window, 'caches', {
      get() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
    }));
  } else if (cacheFaults.includes(fault)) {
    await p.addInitScript(fault => {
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
  p.on('pageerror', err => failures.push(err.message));
  p.on('response', res => {
    const path = new URL(res.url()).pathname;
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
  await p.addInitScript(gateway => {
    const probe = window.toyQA = { joins: 0, frames: 0, welcome: 0 };
    const Native = WebSocket;
    window.WebSocket = class extends Native {
      constructor(value, ...args) {
        if (new URL(value, location.href).host !== gateway) throw Error('Unexpected WebSocket host');
        super(value, ...args);
        this.addEventListener('message', ({data}) => {
          if (typeof data !== 'string') return;
          const m = JSON.parse(data);
          if (m.type === 'welcome') {
            Object.assign(probe, {room: m.room, mode: m.mode, id: m.id, resumed: m.resumed, socket: this, frames: 0});
            probe.welcome++;
          }
          if (['snapshot', 'snapshotDelta', 'frame'].includes(m.type)) probe.frames++;
        });
      }
      send(data) {
        const msg = typeof data === 'string' && JSON.parse(data);
        if (msg?.type === 'join') {
          probe.joins++;
          probe.private = !!msg.password;
        }
        super.send(data);
      }
    };
  }, new URL(origin).host);
  const act = selector => touch ? p.tap(selector) : p.click(selector);
  try {
    await p.goto(web + base + 'index.html', { waitUntil: 'domcontentloaded' });
    const repeat = !fault && warmRepeat([mode, map]);
    for (let i = 0; i <= Number(repeat); i++) {
      requests.length = 0;
      await act('#openCustomModal');
      await act('[data-custom-mode=' + mode + ']');
      await act('#customMapGrid [data-map=' + map + ']');
      const password = String(Math.floor(100000 + Math.random() * 900000));
      await p.fill('#customRoomPassword', password);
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
      if (cacheFaults.includes(fault)) {
        const calls = await p.evaluate(() => window.cacheCalls);
        assert.ok(calls > 0 && calls <= 32, 'Cache fault must trigger without per-file retries, got ' + calls);
      }
      const seat = await p.evaluate(() => [toyQA.room, toyQA.id, toyQA.mode, toyQA.private]);
      assert.ok(seat[0] && seat[1] != null && seat[2] === mode && seat[3], 'Expected a private room');
      if (!i && mode !== 'infection') {
        const name = touch ? rt.assetManifestMobileName : rt.assetManifestName;
        assert.ok(requests.includes(base + 'assets/' + name), 'Expected ' + name);
      }
      await act('#resume-button');
      if (touch) await p.waitForSelector('#touch-controls:not([hidden]) .touch-fire');
      await p.waitForSelector('#hud:visible');
      const downloaded = requests.filter(path => path.startsWith('/cdn/maps/' + map + '/') &&
        /\/(?:physics\.(?:vidx|f32)|map\.(?:p8b|mgp))$/.test(path));
      if (mode !== 'infection') assert.equal(downloaded.length > 0, !i && !rt.bundledMaps.includes(map),
        'Unexpected map source or cache behavior');
      if (!i) {
        await p.evaluate(() => toyQA.socket.close(4101, 'test-drop'));
        await p.waitForFunction(() => toyQA.welcome === 2 && toyQA.frames >= 3);
        // Standard play assigns a new connection ID on seat restoration.
        const restored = await p.evaluate(() => [toyQA.room, toyQA.id, toyQA.mode, toyQA.resumed]);
        assert.equal(restored[0], seat[0]);
        assert.equal(restored[2], mode);
        if (mode === 'infection') assert.equal(restored[1], seat[1]);
        else assert.ok(restored[3], 'Standard seat was not restored');
      }
      if (await p.isVisible('#pause-menu[data-entry=first] #resume-button')) await act('#resume-button');
      await p.waitForSelector('#pause-menu[data-entry=first]', { state: 'hidden' });
      if (!await p.isVisible('#leave-button')) {
        if (touch) await act('#touch-controls [data-action=menu]');
        else await p.keyboard.press('Escape');
      }
      await p.waitForSelector('#leave-button:visible', { timeout: 4000 });
      await act('#leave-button');
      await p.waitForURL(u => u.pathname === base + 'index.html', {waitUntil: 'domcontentloaded'});
      await p.waitForSelector('#openCustomModal');
      for (let n = 0; n < 50; n++) {
        const directory = await (await fetch(origin + '/perf/rooms.json')).json();
        if (directory.totalHumans === 0 && directory.totalRooms === 0) break;
        assert.ok(n < 49, 'A room survived a voluntary exit');
        await delay(100);
      }
      assert.deepEqual(failures, []);
      console.log('PASS', tag, fault || (i ? 'warm' : 'cold + reconnect'), requests.length, 'responses',
        downloaded.length, 'external map payloads');
    }
  } catch (err) {
    console.log(await p.evaluate(() => ({
      entry: document.querySelector('#pause-menu')?.dataset.entry,
      paused: !document.querySelector('#pause-menu')?.hidden,
      locked: !!document.pointerLockElement, page: location.pathname, joins: window.toyQA.joins,
    })).catch(() => null));
    console.error(tag, fault, failures.slice(0, 5), await p.evaluate(() =>
      document.querySelector('#loading-error-text')?.textContent || document.querySelector('#load-label')?.textContent
    ).catch(() => 'Page unavailable'));
    throw err;
  } finally { await context.close(); }
}
