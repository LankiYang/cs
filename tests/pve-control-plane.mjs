import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { protocol } from '../shared/infection.js';

test('an unavailable control plane does not hide local PvE rooms or receive arena allocations', { timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'pve-control-plane-'));
  const requests = [];
  const control = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url);
    req.resume();
    // Exercise a rejected directory request and a transport failure on lookup.
    if (req.url.startsWith('/api/v1/rooms/')) return res.destroy();
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'control plane unavailable' }));
  });
  let child, exited, ws;
  t.after(async () => {
    ws?.terminate();
    child?.kill();
    control.closeAllConnections();
    control.close();
    await exited;
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, 'catalog.json'), JSON.stringify({ maps: [] }));
  control.listen(0, '127.0.0.1');
  await once(control, 'listening');
  const origin = 'https://lobby.example.test';
  child = spawn(process.execPath, ['server/performance-maps.js'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env, PERF_HOST: '127.0.0.1', PORT: '0', PERF_MAP_ROOT: root,
      PERF_PVE: '1', PERF_INFECTION: '0', PERF_ALLOWED_ORIGINS: origin, PERF_ROOMS_CACHE_MS: '0',
      PERF_CONTROL_PLANE_URL: 'http://127.0.0.1:' + control.address().port,
    },
  });
  exited = once(child, 'exit');
  const signal = AbortSignal.timeout(15000);
  let out = '';
  while (!out.includes('/perf/')) out += (await once(child.stdout, 'data', { signal }))[0];
  const base = out.match(/http:\/\/127\.0\.0\.1:\d+\/perf\//)[0];
  const request = async (path, body) => fetch(base + path, {
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    method: body ? 'POST' : 'GET',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const get = async path => {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    return response.json();
  };

  const mapId = 'de_pvepyramid';
  for (const route of ['api/quick-join', 'api/rooms']) {
    const field = route === 'api/rooms' ? 'mapId' : 'preferredMap';
    for (const [mode, map] of [
      ['pve', 'de_dust2'], ['infection', 'de_dust2'], ['unknown', 'de_dust2'],
      ['defuse', mapId], ['deathmatch', 'de_pyramid'],
    ]) {
      const response = await request(route, { mode, [field]: map });
      await response.text();
      assert.equal(response.status, 400, route + ' ' + mode + ' ' + map);
    }
  }
  assert.deepEqual(requests.filter(row => row.startsWith('POST ')), []);

  ws = new WebSocket(base.replace('http:', 'ws:') + 'play/' + mapId + '/ws', { origin });
  await once(ws, 'open', { signal: AbortSignal.timeout(20000) });
  const first = once(ws, 'message', { signal: AbortSignal.timeout(10000) });
  ws.send(JSON.stringify({ type: 'join', mode: 'pve', version: protocol, snapshotDelta: 1 }));
  const welcome = JSON.parse((await first)[0]);
  assert.equal(welcome.type, 'welcome');
  assert.equal(welcome.mode, 'pve');
  const code = welcome.room;
  const directory = await get('rooms.json');
  assert.ok(requests.includes('GET /api/v1/rooms'));
  assert.equal(directory.totalRooms, 1);
  assert.equal(directory.totalHumans, 1);
  assert.equal(directory.rooms[0].code, code);
  assert.equal(directory.rooms[0].joinable, true);
  const found = await get('find-room.json?code=' + code);
  assert.equal(found.found, true);
  const quick = await get('quick-join.json?mode=pve&preferredMap=' + mapId);
  assert.equal(quick.action, 'join');
  for (const result of [found, quick]) {
    assert.equal(result.room.code, code);
    assert.equal(result.room.mode, 'pve');
    assert.equal(result.room.mapId, mapId);
    const url = new URL(result.joinUrl, base);
    assert.equal(url.pathname, '/perf/play/' + mapId + '/');
    assert.equal(url.searchParams.get('room'), code);
    assert.equal(url.searchParams.get('matchMode'), 'pve');
    assert.equal(url.searchParams.has('winTarget'), false);
  }
  assert.ok(!requests.some(row => row.includes('/api/v1/quick-join')));
});
