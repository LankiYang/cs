import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { on, once } from 'node:events';
import test from 'node:test';
import { dustTests } from './fixtures/dust-hunt.mjs';
import { setTimeout as pause } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { protocol } from '../shared/infection.js';
import { huntForms } from '../shared/entity-forms.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';
import { launch } from '../server/infection/host.js';

const mapId = 'de_hidedust2';
const play = 'play/' + mapId + '/';
const quick = 'quick-join.json?mode=prophunt';

async function gateway(t, enabled, settings = {}) {
  const child = spawn(process.execPath, ['server/performance-maps.js'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env, PERF_HOST: '127.0.0.1', PORT: '0',
      PERF_PROPHUNT: enabled ? '1' : '0', PERF_INFECTION: '1', PERF_PVE: '1',
      PERF_ROOMS_CACHE_MS: '0', PERF_CONTROL_PLANE_URL: '', PERF_CLUSTER_PEERS: '', PERF_CLUSTER_CONFIG: '',
      PERF_TOY_JWKS_URL: 'data:application/json,%7B%22keys%22%3A%5B%5D%7D',
      ...settings,
    },
  });
  const sockets = new Set();
  const exited = once(child, 'exit');
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    child.kill();
    await exited;
  });
  let output = '';
  const signal = AbortSignal.timeout(15000);
  while (!output.includes('/perf/')) output += (await once(child.stdout, 'data', { signal }))[0];
  const base = output.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const get = path => fetch(base + '/perf/' + path, { signal: AbortSignal.timeout(15000), redirect: 'manual' });
  async function json(path) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    return response.json();
  }
  async function enter(fields = {}) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/perf/' + play + 'ws', { origin: base });
    sockets.add(ws);
    const signal = AbortSignal.timeout(95000);
    const inbox = on(ws, 'message', { signal, close: ['close'] });
    const send = message => ws.send(JSON.stringify(message));
    const receiver = new SnapshotReceiver(ackSid => send({ type: 'snapAck', ackSid }));
    async function next(accept) {
      for (;;) {
        const { value, done } = await inbox.next();
        assert.ok(!done, 'socket closed before the expected packet');
        const packet = JSON.parse(value[0]);
        const state = packet.type === 'frame' ? receiver.accept(packet.state) : null;
        if (accept(packet, state)) return { packet, state };
        assert.notEqual(packet.type, 'error', packet.code);
      }
    }
    await once(ws, 'open', { signal });
    send({ type: 'join', version: protocol, mode: 'prophunt', snapshotDelta: 1, ackDelta: 1, propMoves: 1, ...fields });
    const { packet: welcome } = await next(packet => packet.type === 'welcome');
    return { ws, welcome, next, send };
  }
  return { base, get, json, enter };
}

test('staged rollout never creates a hunt room on a healthy node without its route', { ...dustTests, timeout: 25000 }, async t => {
  const previous = await gateway(t, false, { PERF_NODE_ID:'original', PERF_MAX_HUMANS:'8' });
  const current = await gateway(t, true, {
    PERF_NODE_ID:'current', PERF_MAX_HUMANS:'1',
    PERF_CLUSTER_PEERS:'original|original|' + previous.base,
  });
  const peer = async () => (await current.json('health')).cluster.nodes.find(n => n.id === 'original');
  for (let i = 0; i < 60 && !(await peer())?.ready; i++) await pause(100);
  assert.ok((await peer()).ready);
  assert.equal((await previous.json(quick)).unavailable, true);
  const occupied = await current.enter({ password:'only-for-test' });
  const recommendation = await current.json(quick);
  assert.equal(recommendation.action, 'full', 'The other node has slots but cannot run this mode');
  assert.equal(recommendation.clusterFull, false);
  assert.equal(recommendation.unavailable, true);
  assert.ok(!recommendation.joinUrl);
  const any = 'quick-join.json?mode=any&preferredMap=' + mapId + '&availableModes=prophunt,deathmatch';
  assert.equal((await current.json(any)).mode, 'deathmatch');
  assert.equal((await current.json(any + '&sameMap=1')).action, 'full');
  for (const query of ['', '?node=original']) {
    const config = await current.json(play + 'private-map.json' + query);
    assert.ok(!config.wsOrigins.includes(previous.base), 'Stale node hints must not override mode availability');
  }
  const standard = await current.json('quick-join.json?mode=deathmatch');
  assert.equal(standard.nodeId, 'original');
  assert.equal((await current.json('quick-join.json?mode=infection')).nodeId, 'original');
  const found = await current.json('find-room.json?code=' + occupied.welcome.room);
  assert.equal(found.room.mode, 'prophunt');
});

test('staged rollout uses a second enabled gateway when the first is full', { ...dustTests, timeout: 25000 }, async t => {
  const extra = await gateway(t, true, { PERF_NODE_ID:'extra', PERF_MAX_HUMANS:'8' });
  const host = await gateway(t, true, {
    PERF_NODE_ID:'host', PERF_MAX_HUMANS:'1', PERF_PUBLIC_WS_ORIGIN:'https://local.example.invalid',
    PERF_CLUSTER_PEERS:'extra|extra|' + extra.base,
  });
  const entered = await host.enter({ password:'only-for-test' });
  const peer = async () => (await host.json('health')).cluster.nodes.find(n => n.id === 'extra');
  for (let i = 0; i < 60 && !(await peer())?.ready; i++) await pause(100);
  assert.ok((await peer()).arenaMapIds.includes(mapId));
  const recommendation = await host.json(quick);
  assert.equal(recommendation.action, 'create');
  assert.equal(recommendation.nodeId, 'extra');
  assert.deepEqual(recommendation.wsOrigins, [extra.base]);
  assert.deepEqual((await host.json(play + 'private-map.json?node=host')).wsOrigins, [extra.base]);
  const original = play + 'private-map.json?room=' + entered.welcome.room + '&node=extra';
  assert.deepEqual((await host.json(original)).wsOrigins, ['https://local.example.invalid']);
});

test('hunt creation fixes the preset for subsequent joiners and isolates rooms', { ...dustTests, timeout: 25000 }, async t => {
  const { enter, json } = await gateway(t, true);
  for (const [hunterDifficulty, expected, scenery, penalty] of [
    ['easy', 'easy', 72, 8], ['challenge', 'challenge', 90, 15], [{ missDamage: 0 }, 'standard', 90, 10],
  ]) {
    const creator = await enter({ hunterDifficulty });
    const { room } = creator.welcome;
    const hunter = await enter({ room, hunterDifficulty: 'standard' });
    const { state } = await creator.next((_, s) => s);
    assert.equal(state.props.length, scenery);
    const { packet } = await hunter.next((_, s) => s);
    assert.equal(packet.me.missDamage ?? 10, penalty);
    const listing = (await json('find-room.json?code=' + room)).room;
    assert.equal(listing.hunterDifficulty, expected);
  }
});

test('a full hunt worker distinguishes occupied rooms from exhausted room quota', { ...dustTests, timeout: 15000 }, async t => {
  const host = await launch({ mode: 'prophunt', port: 0, maxRooms: 1 });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await host.close();
  });
  const signal = AbortSignal.timeout(10000);
  async function join(room) {
    const socket = new WebSocket('ws://127.0.0.1:' + host.port + '/ws');
    sockets.push(socket);
    await once(socket, 'open', { signal });
    const first = once(socket, 'message', { signal });
    socket.send(JSON.stringify({ type: 'join', mode: 'prophunt', version: protocol, room }));
    return JSON.parse((await first)[0]);
  }
  const first = await join();
  assert.equal(first.type, 'welcome');
  assert.equal((await join()).code, 'SERVER_FULL');
  for (let i = 1; i < first.capacity; i++) assert.equal((await join(first.room)).type, 'welcome');
  assert.equal((await join(first.room)).code, 'ROOM_FULL');
  assert.equal(host.rooms.size, 1);
  assert.equal(host.rooms.get(first.room).peers.size, first.capacity);
});

test('Prop Hunt requires its own map opt-in even with both Pyramid modes enabled', async t => {
  const { get, json } = await gateway(t, false);
  const { maps } = await json('catalog.json');
  assert.ok(!maps.some(map => map.id === mapId));
  assert.equal((await json(quick)).unavailable, true);
  assert.equal((await get(play + '?matchMode=prophunt')).status, 400);
  assert.equal((await json('quick-join.json?mode=infection')).mapId, 'de_pyramid');
  assert.equal((await json('quick-join.json?mode=pve')).mapId, 'de_pvepyramid');
  assert.equal((await json('health')).workers.length, 0);
});

test('Prop Hunt gateway reports bot seats and preserves anonymity from hiding through search and resume',
  { ...dustTests, timeout: 100000 }, async t => {
    const { get, json, enter } = await gateway(t, true);
    const { maps } = await json('catalog.json');
    assert.deepEqual(maps.find(map => map.id === mapId).modes, ['prophunt']);
    const huntMap = maps.find(map => map.id === mapId);
    assert.equal(huntMap.preview, 'de_dust2-thumb.webp');
    assert.equal((await get('mode-previews/' + huntMap.cover)).status, 200);
    assert.ok(!maps.some(map => map.id === 'de_hidepyramid'));
    assert.equal((await get('play/de_dust2/?matchMode=prophunt')).status, 400);
    assert.equal((await get(play + '?matchMode=defuse')).status, 302);
    for (const mode of ['defuse', 'deathmatch']) {
      const normal = await json('quick-join.json?mode=' + mode + '&sameMap=1&preferredMap=de_dust2');
      assert.equal(normal.mapId, 'de_dust2');
    }
    const create = await json(quick);
    assert.equal(create.action, 'create');
    assert.equal(create.mapId, mapId);
    assert.equal(create.mode, 'prophunt');
    assert.match(create.joinUrl, /matchMode=prophunt/);
    assert.doesNotMatch(create.joinUrl, /winTarget|bots=/);
    assert.equal((await json(quick + '&sameMap=1&preferredMap=de_pyramid')).unavailable, true);
    assert.equal((await json(play + 'private-map.json')).mapId, mapId);
    assert.equal((await json('health')).workers.length, 0);
    const config = await json(play + 'config');
    assert.equal(config.mode, 'prophunt');
    assert.equal(config.map.key, 'dust2');
    assert.equal(config.map.perf8.mapId, 'de_dust2');
    assert.match(config.map.perf8.perf8Render.url, /^\/perf\/maps\/de_dust2\/render\/map\.p8b\?v=[a-f0-9]{64}$/);
    assert.equal((await get(play + 'arena.glb')).status, 404);
    assert.deepEqual(Object.keys(config.catalog).sort(), ['hider', 'hunter']);
    assert.deepEqual(config.models, {});
    assert.equal((await get(play + 'room-directory.json')).status, 404);

    const hider = await enter({ winTarget: 13, bots: 7 });
    const { room, id, resumeToken } = hider.welcome;
    assert.equal(hider.welcome.mode, 'prophunt');
    assert.equal(hider.welcome.capacity, 8);
    assert.equal(hider.welcome.ackDelta, 1);
    const existing = { room, existing: true };
    const hunter = await enter(existing);
    const { packet: own, state: hidden } = await hider.next((_, state) => state);
    const self = hidden.players.find(p => p.id === id);
    assert.equal(own.totalRounds, 2);
    assert.equal(hidden.props.length, 90);
    assert.equal(own.me.kit, null);
    assert.ok(huntForms.some(form => form.id === own.me.form));
    assert.equal(self.role, 'hider');
    assert.ok(self.reportId);
    assert.equal(hidden.players.filter(p => p.role === 'hider').length, 1);
    const { packet: ready, state: blind } = await hunter.next((p, state) => state && p.state.type === 'snapshotDelta');
    assert.equal(ready.me.buyAllowed, false);
    assert.equal(ready.me.form, undefined);
    assert.equal(blind.phase, 'warmup');
    assert.deepEqual(blind.hunt, { hunters: 2, hiders: 6 });
    assert.equal(blind.players.length, 2);
    assert.ok(blind.players.every(p => p.role === 'hunter'));
    assert.deepEqual(blind.props, []);

    async function directory(count) {
      let row;
      for (let i = 0; i < 40; i++) {
        row = (await json('find-room.json?code=' + room)).room;
        if (row?.humans === count) break;
        await pause(75);
      }
      assert.equal(row.humans, count);
      assert.equal(row.bots, 8 - count);
      assert.equal(row.capacity, 8);
      assert.equal(row.mode, 'prophunt');
      assert.equal(row.mapId, mapId);
      assert.equal(row.winTarget, undefined);
      assert.ok(!JSON.stringify(row).includes(resumeToken));
      assert.ok(!JSON.stringify(row).includes(self.reportId));
      assert.equal(row.players?.length ?? 0, 0);
      return row;
    }
    assert.ok((await directory(2)).joinable);
    const recommendation = await json(quick);
    assert.equal(recommendation.action, 'join');
    assert.equal(recommendation.room.code, room);
    const any = 'quick-join.json?mode=any&preferredMap=de_dust2';
    assert.equal((await json(any)).action, 'create', 'previous Toy cannot load a new arena');
    assert.equal((await json(any + '&availableModes=deathmatch')).mode, 'deathmatch');
    assert.equal((await json(any + '&availableModes=defuse,deathmatch,infection,prophunt')).room.code, room);
    assert.equal((await json(any + '&availableModes=unknown')).unavailable, true);
    assert.equal((await json('quick-join.json?mode=pve')).action, 'create');

    // Observe the real countdown and the first packet after the audience changes.
    const active = (_, state) => state?.phase === 'active';
    const [seen, searched] = await Promise.all([hunter.next(active), hider.next(active)]);
    assert.equal(seen.packet.state.type, 'snapshot');
    assert.equal(seen.state.props.length, hidden.props.length + 6);
    assert.ok(seen.state.players.every(p => p.role === 'hunter'));
    assert.ok(!JSON.stringify(seen.packet).includes(self.reportId));
    const target = searched.state.players.find(p => p.id === id);
    assert.ok(seen.state.props.some(p => p.form === target.form && p.x === target.x && p.z === target.z));
    for (const prop of seen.state.props) {
      assert.deepEqual(Object.keys(prop), ['id', 'form', 'x', 'y', 'z']);
      assert.match(prop.id, /^[0-9a-f-]{36}$/);
    }
    const late = await enter(existing);
    const spectator = await late.next((_, state) => state);
    assert.equal(spectator.packet.waiting, true);
    assert.equal(spectator.packet.me, null);
    assert.ok(!spectator.state.players.some(p => p.role === 'hider'));
    assert.ok(!JSON.stringify(spectator.packet).includes(self.reportId));
    await directory(3);

    const closed = once(hunter.ws, 'close');
    hunter.ws.terminate();
    await closed;
    await directory(2);
    const back = await enter({ ...existing, resumeOnly: true, resumeToken: hunter.welcome.resumeToken });
    assert.ok(back.welcome.resumed);
    assert.equal(back.welcome.id, hunter.welcome.id);
    const resumed = await back.next((_, state) => state);
    assert.equal(resumed.packet.state.type, 'snapshot');
    assert.equal(resumed.packet.waiting, false);
    assert.ok(!resumed.state.players.some(p => p.role === 'hider'));
    assert.ok(!JSON.stringify(resumed.packet).includes(self.reportId));
  });
