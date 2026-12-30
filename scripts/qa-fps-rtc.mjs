// From the project root: node scripts/qa-fps-rtc.mjs
// Requires the compiled de_dust2 pack, node-datachannel and Playwright Chromium.
// INFECTION_PLAYWRIGHT may point to a local playwright-core entry, CHROME_BIN to Chrome.
// No builds, downloads, saved profiles, or existing gateway are needed.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '..');
const host = '127.0.0.1';
const play = '/perf/play/de_dust2';

if (process.argv[2] === '--gateway') {
  assert.ok(process.send && process.env.PERF_HOST === host, 'Use the QA launcher');
  // The public/local IP settings rewrite SDP only. Bind the native mux as well.
  const { default: rtc } = await import('node-datachannel');
  rtc.PeerConnection = new Proxy(rtc.PeerConnection, {
    construct(Ctor, [name, options]) {
      return new Ctor(name, { ...options, bindAddress: host, iceServers: [] });
    },
  });
  const localFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    assert.equal(new URL(url.url ?? url).hostname, host);
    return localFetch(url, { ...options, redirect: 'error' });
  };
  await import('../server/performance-maps.js');
  process.once('message', () => {
    // Exercise native wrapper lifetime while the mux has no player channels.
    globalThis.gc();
    process.send('collected');
  });
} else {
  await run();
}

async function until(check, label, timeout = 15000) {
  for (const end = Date.now() + timeout; Date.now() < end; await delay(75)) {
    const value = await check();
    if (value) return value;
  }
  throw Error('Timed out waiting for ' + label);
}

async function run() {
  const { chromium } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
  const packs = resolve(root, process.env.PERF_MAP_ROOT || 'artifacts/performance-maps/maps-v1');
  await access(join(packs, 'de_dust2/compiled/map.json'));
  const udp = createSocket('udp4');
  udp.bind(0, host);
  await once(udp, 'listening');
  const port = udp.address().port;
  udp.close();
  await once(udp, 'close');

  const dir = await mkdtemp(join(tmpdir(), 'fps-rtc-'));
  let gateway, exited, browser;
  try {
    // Start a fresh gateway. Never inherit cluster, control plane or auth settings.
    gateway = fork(import.meta.filename, ['--gateway'], {
      cwd: root, execArgv: ['--expose-gc'], stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
      env: {
        PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TEMP: dir, TMP: dir,
        PERF_HOST: host, PORT: '0', PERF_MAP_ROOT: packs, PERF_TOY_IDENTITY_MODE: 'off',
        PERF_RTC_PUBLIC_IP: host, PERF_RTC_LOCAL_IP: host, PERF_RTC_UDP_PORT: String(port),
        PERF_TELEMETRY_DIR: join(dir, 'telemetry'), PERF_AC_BAN_FILE: join(dir, 'bans.json'),
        PERF_MAIL_CONFIG: join(dir, 'mail.json'), PERF_REPORT_FILE: join(dir, 'reports.json'),
      },
    });
    exited = once(gateway, 'exit');
    let log = '';
    gateway.stdout.on('data', chunk => { log = (log + chunk).slice(-4096); });
    const origin = await until(() => {
      assert.equal(gateway.exitCode, null, 'Gateway exited during startup');
      return log.match(/Performance map pool: (http:\/\/127\.0\.0\.1:\d+)\/perf\//)?.[1];
    }, 'local gateway');
    async function get(path) {
      const response = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(60000) });
      assert.equal(response.status, 200, path);
      return response.json();
    }
    async function peers(count) {
      return until(async () => {
        const { rtc, workers, controlPlane, identityAuth } = await get('/perf/health');
        assert.equal(controlPlane, false);
        assert.equal(identityAuth.mode, 'off');
        if (rtc.enabled && rtc.activePeers === count && !rtc.pendingPeers &&
            workers.reduce((n, w) => n + w.connections, 0) === count) return rtc;
      }, count + ' RTC peers and worker connections');
    }
    assert.equal((await peers(0)).udpPort, port);
    const { id, mapSignature } = await get(play + '/private-map.json');
    assert.ok(id && mapSignature);
    browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      args: ['--disable-background-networking', '--disable-component-update', '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--allow-loopback-in-peer-connection', '--disable-features=WebRtcHideLocalIpsWithMdns'],
    });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    const modules = ['/client/rtc-transport.js', '/shared/snapshot-delta.js', '/shared/input-envelope.js'];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html>' });
      if (modules.includes(url.pathname)) {
        return route.fulfill({ contentType: 'text/javascript', path: join(root, url.pathname) });
      }
      return url.pathname === play + '/rtc-offer' ? route.continue() : route.abort();
    });
    await page.goto(origin);
    await page.evaluate(setup, { id, mapSignature, play });
    const wait = fn => until(() => page.evaluate(fn), fn.name || fn.toString());
    await wait(() => clients[0].base > 0);
    await page.evaluate(() => connect(1));
    await wait(() => clients[1].base > 0 && clients[0].players === 2);
    await peers(2);
    await page.evaluate(() => {
      for (const c of clients) c.input(77);
      clients[0].send({ type: 'chat', channel: 'all', text: 'RTC local test' });
    });
    await wait(() => clients.every(c => c.seq === 77 && c.chat === 1 && c.pong === 77));
    const results = await page.evaluate(() => Promise.all(clients.map(c => c.report())));
    for (const r of results) {
      assert.equal(r.mode, 'UDP');
      assert.ok(r.loopback && r.sent && r.received);
      assert.equal(r.counts['cs2/welcome'], 1);
      for (const key of ['cs2/snapshot', 'cs2/events', 'cs2-u/snapshotDelta', 'cs2-u/pong']) {
        assert.ok(r.counts[key], key);
      }
    }
    console.log('Chrome', browser.version(), 'two players, input 77, reliable chat', results);

    await page.evaluate(() => {
      const c = clients[1];
      c.beforeReset = c.counts['cs2/snapshot'];
      c.fast({ type: 'snapAck', ackSid: 0 });
    });
    await wait(() => clients[1].counts['cs2/snapshot'] > clients[1].beforeReset);
    await page.evaluate(() => clients[0].channels['cs2-u'].close());
    await wait(() => !clients[0].socket.hasUnreliable);
    await page.evaluate(() => clients[0].fast({ type: 'ping', time: 1234 }));
    await wait(() => clients[0].pong === 1234 && clients[0].counts['cs2/pong'] && clients[0].counts['cs2/snapshotDelta']);
    await page.evaluate(() => clients[1].channels.cs2.close());
    await wait(() => clients[1].closes.length === 1);
    await peers(1);
    await page.evaluate(() => connect(2, clients[1]));
    await wait(() => clients[2].base > 0);
    assert.ok(await page.evaluate(() => clients[2].resumed));
    await page.evaluate(() => clients[2].input(88));
    await wait(() => clients[2].seq === 88 && clients[2].pong === 88);
    await page.evaluate(() => { clients[0].socket.close(); clients[2].socket.close(); });
    await peers(0);
    assert.deepEqual(await page.evaluate(() => clients.map(c => c.closes)), [[1000], [1006], [1000]]);
    assert.deepEqual(await page.evaluate(() => clients.map(c => c.chat)), [1, 1, 0]);
    const collected = once(gateway, 'message', { signal: AbortSignal.timeout(5000) });
    gateway.send('collect');
    assert.equal((await collected)[0], 'collected');
    console.log('Full refresh, reliable fallback, channel loss and resume with input 88 passed');

    // A drained mux must be reusable, including after an unannounced tab close.
    await page.evaluate(() => connect(0));
    await wait(() => clients[0].base > 0);
    await peers(1);
    await page.close();
    const final = await peers(0);
    assert.deepEqual([final.offers, final.opened, final.rejected, final.timedOut], [4, 4, 0, 0]);
    assert.deepEqual(errors, []);
    console.log('After tab close', final);
  } finally {
    try {
      await browser?.close();
    } finally {
      if (gateway?.connected) gateway.disconnect();
      const exit = await exited;
      await rm(dir, { recursive: true, force: true });
      if (exit) assert.deepEqual(exit, [0, null], 'Gateway must exit normally');
    }
  }
  console.log('PASS WebRTC game and gateway shutdown');
}

// Runs in Chrome. Observe the native channel before the transport forwards the
// packet, so a WebSocket or a misplaced reliable event cannot satisfy the test.
async function setup({ id, mapSignature, play }) {
  const { createGameSocket } = await import('/client/rtc-transport.js');
  const { SnapshotReceiver } = await import('/shared/snapshot-delta.js');
  const { hexToKeyBytes, encodeInputEnvelope } = await import('/shared/input-envelope.js');
  const localOnly = sdp => sdp.split(/\r?\n/).filter(line =>
    !line.startsWith('a=candidate:') || line.split(' ')[4] === '127.0.0.1').join('\r\n');
  async function offer(url, init) {
    const body = JSON.parse(init.body);
    body.sdp = localOnly(body.sdp);
    const res = await fetch(url, { ...init, body: JSON.stringify(body), redirect: 'error' });
    const { sdp } = await res.clone().json();
    if (!sdp || localOnly(sdp) !== sdp) throw Error('Expected a loopback answer');
    return res;
  }
  window.clients = [];
  window.connect = (i, previous) => {
    const c = clients[i] = { channels: {}, counts: {}, closes: [], chat: 0 };
    let pc, label;
    class Peer extends RTCPeerConnection {
      createDataChannel(name, options) {
        pc = this;
        const channel = c.channels[name] = super.createDataChannel(name, options);
        channel.addEventListener('message', () => { label = name; });
        return channel;
      }
    }
    const socket = c.socket = createGameSocket('ws://' + location.host + play + '/ws', {
      PeerConnectionCtor: Peer, fetchFn: offer,
      WebSocketCtor: class { constructor() { throw Error('WebSocket fallback disabled'); } },
    });
    c.send = packet => socket.send(JSON.stringify(packet));
    c.fast = packet => socket.sendUnreliable(JSON.stringify(packet));
    const receiver = new SnapshotReceiver(ackSid => c.fast({ type: 'snapAck', ackSid }));
    socket.addEventListener('open', () => c.send({
      type: 'join', mapId: id, mapSignature, room: 'RTC101', name: 'LocalRTC' + i,
      team: 'CT', mode: 'deathmatch', bots: 0, snapshotDelta: 1, ackDelta: 1, rtcAsyncClose: 1,
      reconnect: true, existing: i > 0, resumeOnly: !!previous, resumeToken: previous?.token,
    }));
    socket.addEventListener('close', e => c.closes.push(e.code));
    socket.addEventListener('message', e => {
      const packet = JSON.parse(e.data);
      const key = label + '/' + packet.type;
      c.counts[key] = (c.counts[key] || 0) + 1;
      if (packet.type === 'error') throw Error(packet.code);
      if (packet.type === 'welcome') {
        c.token = packet.resumeToken;
        c.resumed = packet.resumed && c.token === previous?.token;
        c.id = packet.id;
        const inputKey = hexToKeyBytes(packet.inputKey);
        c.input = seq => {
          const input = receiver.attach({ type: 'input', seq, forward: 1, right: 0,
            yaw: 0.3, pitch: 0, slot: 1, lifeId: c.lifeId });
          socket.send(encodeInputEnvelope(input, inputKey));
          c.fast({ type: 'ping', time: seq });
        };
      }
      if (key === 'cs2/events') c.chat += packet.events.filter(e => e.type === 'chat' && e.text === 'RTC local test').length;
      if (packet.type === 'pong') c.pong = packet.time;
      const state = receiver.accept(packet);
      if (!state) return;
      const player = state.players.find(p => p.id === c.id);
      c.lifeId = player?.lifeId;
      c.seq = player?.seq;
      c.players = state.players.length;
      c.base = receiver.baseSid;
    });
    c.report = async () => {
      const stats = await pc.getStats();
      const transport = [...stats.values()].find(row => row.type === 'transport');
      const pair = stats.get(transport.selectedCandidatePairId);
      const loopback = pair.state === 'succeeded' && [pair.localCandidateId, pair.remoteCandidateId]
        .map(id => stats.get(id)).every(row => row.protocol === 'udp' && row.address === '127.0.0.1');
      return { mode: socket.transportMode, loopback, sent: pair.bytesSent, received: pair.bytesReceived, counts: c.counts };
    };
  };
  connect(0);
}
