import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';
import { WebSocket } from 'ws';
import { protocol } from '../shared/infection.js';
import { applyDeltaSnapshot } from '../shared/snapshot-delta.js';
import { GameRoom } from '../server/game.js';
import { startGameServer } from '../server/index.js';

async function connect(t, base, path, fields) {
  const ws = new WebSocket(base.replace('http:', 'ws:') + path, { origin: base });
  t.after(() => ws.terminate());
  ws.on('message', bytes => {
    const message = JSON.parse(bytes);
    if (message.type === 'frame') {
      ws.snapshot = applyDeltaSnapshot(message.state, ws.snapshot);
      if (message.state.type === 'snapshotDelta') ws.delta = true;
    }
  });
  await once(ws, 'open', { signal: AbortSignal.timeout(5000) });
  const reply = once(ws, 'message', { signal: AbortSignal.timeout(5000) });
  ws.send(JSON.stringify({ type: 'join', ...fields }));
  ws.reply = JSON.parse((await reply)[0]);
  return ws;
}

test('standard rooms reject unsupported explicit modes before allocating a seat', async t => {
  const server = await startGameServer({ port: 0, host: '127.0.0.1' });
  t.after(() => server.close());
  const request = fields => connect(t, 'http://127.0.0.1:' + server.port, '/ws', { bots: 0, ...fields });
  for (const mode of ['pve', 'infection', 'not_registered', ['defuse']]) {
    assert.equal((await request({ mode })).reply.code, 'BAD_JOIN');
    assert.throws(() => new GameRoom('BADMODE', { mode }), /Unsupported standard mode/);
  }
  assert.equal(server.rooms.size, 0);
  assert.equal((await request({})).reply.mode, 'defuse');
});

test('PvE gateway keeps four human seats separate from the wave and restores reserved seats', { timeout: 60000 }, async t => {
  // The arena is in Git. Its gateway does not depend on the nine optional map downloads.
  const root = await mkdtemp(join(tmpdir(), 'pve-gateway-'));
  await writeFile(join(root, 'catalog.json'), JSON.stringify({ maps: [] }));
  const child = spawn(process.execPath, ['server/performance-maps.js'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env, PERF_MAP_ROOT: root, PERF_HOST: '127.0.0.1', PORT: '0',
      PERF_PVE: '1', PERF_INFECTION: '1', PERF_ROOMS_CACHE_MS: '0', PERF_CONTROL_PLANE_URL: '',
    },
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
    await rm(root, { recursive: true, force: true });
  });
  let out = '';
  const deadline = AbortSignal.timeout(15000);
  while (!out.includes('/perf/')) out += (await once(child.stdout, 'data', { signal: deadline }))[0];
  const base = out.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const json = async path => {
    const response = await fetch(base + '/perf/' + path, { signal: AbortSignal.timeout(20000) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const quick = mode => json('quick-join.json?mode=' + mode);
  const create = await quick('pve');
  assert.equal(create.mapId, 'de_pvepyramid');
  assert.equal(create.mode, 'pve');
  assert.equal(create.action, 'create');
  assert.ok(!create.joinUrl.includes('winTarget'));
  assert.equal((await quick('unregistered')).unavailable, true);
  assert.equal((await quick('infection')).mapId, 'de_pyramid');
  const config = await json('play/de_pvepyramid/config');
  assert.equal(config.mode, 'pve');
  assert.deepEqual(Object.keys(config.catalog).sort(), ['carrier', 'scout']);
  assert.deepEqual(Object.keys(config.models), ['carrier']);
  const enter = fields => connect(t, base, '/perf/play/de_pvepyramid/ws', {
    mode: 'pve', version: protocol, snapshotDelta: 1, ...fields,
  });
  const owner = await enter({});
  const { room } = owner.reply;
  assert.equal(owner.reply.type, 'welcome');
  assert.equal(owner.reply.mode, 'pve');
  assert.equal(owner.reply.capacity, 4);
  const existing = { room, existing: true };
  const others = await Promise.all(Array.from({ length: 3 }, () => enter(existing)));
  assert.equal(new Set([owner, ...others].map(ws => ws.reply.id)).size, 4);
  assert.equal((await enter(existing)).reply.code, 'ROOM_FULL');
  for (let i = 0; i < 60 && !owner.delta; i++) await pause(50);
  assert.ok(owner.delta);
  assert.equal(owner.snapshot.pve.waves, 3);
  assert.equal(owner.snapshot.pve.wave, 1);
  assert.equal(owner.snapshot.pve.remaining, 3);
  const gone = once(owner, 'close');
  owner.terminate();
  await gone;
  let row;
  for (let i = 0; i < 60; i++) {
    row = (await json('find-room.json?code=' + room)).room;
    if (row?.humans === 3) break;
    await pause(50);
  }
  assert.equal(row.humans, 3);
  assert.equal(row.capacity, 4);
  assert.equal(row.bots, 0);
  assert.equal(row.joinable, false);
  assert.equal((await quick('pve')).action, 'create');
  const back = await enter({ ...existing, resumeToken: owner.reply.resumeToken, resumeOnly: true });
  assert.equal(back.reply.resumed, true);
  assert.equal(back.reply.id, owner.reply.id);
  assert.equal(back.reply.room, room);
});
