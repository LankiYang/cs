import assert from 'node:assert/strict';
import test from 'node:test';
import { dustTests } from './fixtures/dust-hunt.mjs';
import { launch } from '../server/infection/host.js';
import { navigation } from '../server/engine/arena-navigation.js';
import { loadDustMap } from '../server/prophunt/dust-map.js';
import { initPhysics, raycastWorldSurfaces } from '../shared/physics.js';

test('navigation can query player floors without changing bullet crossings', () => {
  initPhysics([-1, 1, -1, 0, 1, 1, 1, 1, -1, -1, 0, -1, 0, 0, 1, 1, 0, -1], null, {
    mapPatches: false, sharedChannelMask: new Uint8Array([1, 2]),
  });
  const down = { x: 0, y: -1, z: 0 }, top = { x: 0, y: 2, z: 0 };
  assert.deepEqual(raycastWorldSurfaces(top, down, 3, 'player').map(hit => hit.distance), [1]);
  assert.deepEqual(raycastWorldSurfaces(top, down, 3).map(hit => hit.distance), [2]);
});

test('Dust II keeps both spawns connected and short A stairs walkable both ways', dustTests, () => {
  const map = loadDustMap();
  const nav = navigation(map);
  const low = nav.nearest({ x: 4.8, y: 0.3, z: -36.8 });
  const high = nav.nearest({ x: 9.6, y: 2.6, z: -51.2 });
  assert.ok(high.y - low.y > 2);
  for (const [a, b] of [[low, high], [high, low]]) {
    const { cost } = nav.field(b);
    assert.ok(cost[a.index] < 30, 'stairs should not require a detour through long A');
    assert.ok(cost.every(Number.isFinite), 'a disconnected floor remained on the radar');
    for (const p of map.spawns) assert.ok(Number.isFinite(cost[nav.nearest(p)?.index]));
  }
});

test('standalone Hunt hosts serve only the selected Perf8 assets without an arena GLB', dustTests, async t => {
  await assert.rejects(launch({ mode: 'prophunt', port: 0, key: 'pyramid' }), /Unsupported arena map/);
  const host = await launch({ mode: 'prophunt', port: 0 });
  t.after(() => host.close());
  const base = 'http://127.0.0.1:' + host.port + '/';
  const { map } = await (await fetch(base + 'config')).json();
  assert.equal(map.key, 'dust2');
  assert.equal(map.perf8.id, 'de_dust2');
  assert.equal(map.perf8.flatOnly, true);
  for (const asset of [map.perf8.perf8Render, map.perf8.compactRender, map.perf8.compactPhysics]) {
    assert.ok(asset.url.startsWith('maps/de_dust2/'));
    assert.ok(asset.url.endsWith('?v=' + asset.sha256));
    const response = await fetch(base + asset.url, { method: 'HEAD', headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(response.status, 200);
    assert.equal(Number(response.headers.get('content-length')), asset.bytes);
  }
  for (const file of ['arena.glb', 'maps/de_dust2/render/map.gltf', 'maps/de_dust2/READY.json'])
    assert.equal((await fetch(base + file)).status, 404);
});
