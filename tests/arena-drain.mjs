import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { arenaProtocol } from '../shared/arena.js';
import { launch } from '../server/infection/host.js';

async function open(url) {
  const ws = new WebSocket(url);
  await once(ws, 'open', { signal: AbortSignal.timeout(15000) });
  return ws;
}

async function reply(ws, payload) {
  const next = once(ws, 'message', { signal: AbortSignal.timeout(15000) });
  if (payload) ws.send(JSON.stringify(payload));
  return JSON.parse((await next)[0]);
}

const join = { type: 'join', mode: 'infection', version: arenaProtocol, snapshotDelta: 1, ackDelta: 1 };
test('arena drain keeps active seats, hides admission and rejects pending joins', async t => {
  const previous = process.env.INFECTION_LOGIC_ONLY;
  process.env.INFECTION_LOGIC_ONLY = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.INFECTION_LOGIC_ONLY;
    else process.env.INFECTION_LOGIC_ONLY = previous;
  });
  const worker = await launch({ port: 0, key: 'depot' });
  t.after(() => worker.close());
  const base = 'http://127.0.0.1:' + worker.port;
  const active = await open(base.replace('http:', 'ws:') + '/ws');
  const late = await open(base.replace('http:', 'ws:') + '/ws');
  const welcome = await reply(active, join);
  assert.equal(welcome.type, 'welcome');
  assert.equal((await fetch(base + '/ready')).status, 200);
  worker.beginDrain();
  worker.beginDrain();
  assert.equal((await fetch(base + '/ready')).status, 503);
  const rows = await (await fetch(base + '/room-directory.json')).json();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].joinable, false);
  assert.equal((await reply(late, join)).code, 'SERVER_DRAINING');
  assert.equal((await reply(late, { ...join, existing: true, room: welcome.room })).code, 'SERVER_DRAINING');
  assert.equal(worker.rooms.size, 1);
  assert.equal((await reply(active)).type, 'frame');
});

const installed = existsSync('resources/infection/LostCities/Pyramid2/preview/Pyramid.glb') &&
  existsSync('resources/infection/LostCities/Pyramid2/preview/points.json') &&
  existsSync('artifacts/performance-maps/maps-v1/de_dust2/compiled/map.json');
test('SIGUSR2 drains live infection, deathmatch and defuse workers without terminating matches', {
  skip: process.platform === 'win32' || !installed, timeout: 60000,
}, async t => {
  const gateway = spawn(process.execPath, ['server/performance-maps.js'], {
    env: {
      PORT: '0', PERF_HOST: '127.0.0.1', PERF_INFECTION: '1', INFECTION_LOGIC_ONLY: '1',
      PERF_ROOMS_CACHE_MS: '0', PERF_TOY_JWKS_URL: 'data:application/json,{"keys":[]}',
    },
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  const exited = once(gateway, 'exit'), sessions = [];
  t.after(async () => {
    if (gateway.exitCode === null && !gateway.signalCode) gateway.kill();
    await exited;
  });
  let base;
  const signal = AbortSignal.timeout(15000);
  while (!base) {
    const [line] = await once(gateway.stdout, 'data', { signal });
    base = line.toString().match(/http:\/\/127\.0\.0\.1:\d+\/perf\//)?.[0];
  }
  const get = async path => (await fetch(base + path)).json();
  const config = await get('play/de_dust2/private-map.json');
  for (const mode of ['infection', 'deathmatch', 'defuse']) {
    const mapId = mode === 'infection' ? 'de_pyramid' : 'de_dust2';
    const ws = await open(base.replace('http:', 'ws:') + 'play/' + mapId + '/ws');
    t.after(() => ws.terminate());
    const welcome = await reply(ws, mode === 'infection' ? join :
      { type: 'join', mode, mapId, mapSignature: config.mapSignature, bots: 0 });
    assert.equal(welcome.type, 'welcome', mode);
    assert.equal(welcome.mode, mode);
    sessions.push({ ws, mode, room: welcome.room });
  }
  const pending = await open(base.replace('http:', 'ws:') + 'play/de_pyramid/ws');
  t.after(() => pending.terminate());
  gateway.kill('SIGUSR2');
  for (let n = 0; n < 50 && !(await get('ready')).draining; n++) await pause(40);
  assert.equal((await fetch(base + 'ready')).status, 503);
  for (const id of ['de_pyramid', 'de_dust2']) {
    const path = 'play/' + id + '/health';
    for (let n = 0; n < 50 && !(await get(path)).draining; n++) await pause(40);
    const health = await get(path);
    assert.equal(health.draining, true, id);
    assert.equal(health.rooms, id === 'de_pyramid' ? 1 : 2);
  }
  const directory = await get('rooms.json');
  assert.equal(directory.totalRooms, 3);
  assert.equal(directory.totalHumans, 3);
  assert.equal(directory.joinableRooms, 0);
  assert.equal((await reply(pending, join)).code, 'SERVER_DRAINING');
  pending.close();
  const fresh = new WebSocket(base.replace('http:', 'ws:') + 'play/de_pyramid/ws');
  const [, rejected] = await once(fresh, 'unexpected-response', { signal: AbortSignal.timeout(5000) });
  rejected.resume();
  assert.equal(rejected.statusCode, 503);
  gateway.kill('SIGUSR2');
  for (const { ws, mode, room } of sessions) {
    const frame = await reply(ws);
    assert.equal(frame.type, mode === 'infection' ? 'frame' : 'snapshot');
    assert.equal((frame.state ?? frame).room, room, mode);
    ws.close(1000, 'leave');
  }
  for (let n = 0; n < 50 && (await get('health')).node.humans; n++) await pause(40);
  assert.equal((await get('health')).node.humans, 0);
  gateway.kill('SIGTERM');
  assert.deepEqual(await exited, [0, null]);
});
