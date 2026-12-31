import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { Scene } from 'three';
import { MAP } from '../shared/map-data.js';
import { arenaMapConfig, mountPerf8Arena } from '../client/arena/perf8.js';
import { bootstrapPrivateMap, privatePhysicsOptions } from '../client/private-map-bootstrap.js';
import { PRIVATE_MOVEMENT_MODEL } from '../shared/ladder-movement.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const origin = 'http://127.0.0.1:39700';
const room = origin + '/perf/play/de_hidedust2/?matchMode=prophunt';
const digest = sha('Dust II');
function fixture(base = '/perf/maps/de_dust2/') {
  const meta = JSON.stringify({
    id: 'de_dust2', sourceSha256: digest, public: false, sites: { A: {}, B: {} },
    physics: { triangles: 1 }, bounds: { min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } },
    spawns: { CT: [{ yaw: 0 }], T: [{ yaw: 0 }] },
  });
  const perf8 = {
    private: true, id: 'de_dust2', mapId: 'de_dust2', flatOnly: true,
    mapSignature: digest, physicsSha256: digest, maskSha256: digest, policySha256: digest,
    sourceSha256: digest, metadataSha256: sha(meta), movementModel: PRIVATE_MOVEMENT_MODEL,
    jumpLinksSha256: sha('[]'), laddersSha256: sha('[]'), navigationSha256: sha('[]'),
    metadataUrl: base + 'map.json', navUrl: base + 'nav.json', physicsUrl: base + 'physics.f32',
    maskUrl: base + 'physics-mask.u8', groupsUrl: base + 'physics-groups.json',
    policyUrl: base + 'entity-collision-policy.json', renderUrl: base + 'render/map.gltf',
    perf8Render: { url: base + 'render/map.p8b', bytes: 4096 }, compactPhysics: { url: base + 'physics.vidx' },
  };
  return { map: { key: 'dust2', perf8 }, meta };
}

test('Hunt uses Dust II assets and keeps its own room route in both gateway and standalone play', () => {
  for (const [href, base] of [[room, '/perf/maps/de_dust2/'],
    [origin + '/play.html?map=de_hidedust2&matchMode=prophunt', 'maps/de_dust2/']]) {
    const { map } = fixture(base);
    const config = arenaMapConfig(map, href);
    assert.equal(config.id, 'de_dust2');
    assert.equal(config.perf8Render.url, new URL(base + 'render/map.p8b', href).href);
    assert.equal(config.maskUrl, new URL(base + 'physics-mask.u8', href).href);
    assert.equal(config.socketURL, new URL('ws', href).href.replace('http:', 'ws:'));
  }
  const { map } = fixture();
  for (const route of ['de_pyramid', 'de_dust2', 'de_hidepyramid'])
    assert.throws(() => arenaMapConfig(map, room.replace('de_hidedust2', route)), /房间与地图/);
  assert.throws(() => arenaMapConfig({ ...map, key: 'pyramid' }, room), /房间与地图/);
  map.perf8.compactPhysics.url = '/perf/maps/de_dust2/../de_mirage/physics.vidx';
  assert.throws(() => arenaMapConfig(map, room), /地图资源地址/);
});

test('Hunt validates metadata and navigation before initializing the shared movement world', async t => {
  const { map, meta } = fixture();
  const config = arenaMapConfig(map, room);
  const requests = t.mock.method(globalThis, 'fetch', async url => new Response(
    String(url).endsWith('/map.json') ? meta : '[]'
  ));
  await assert.rejects(bootstrapPrivateMap(config, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(requests.mock.callCount(), 0);
  for (const field of ['metadataSha256', 'navigationSha256', 'jumpLinksSha256', 'laddersSha256'])
    await assert.rejects(bootstrapPrivateMap({ ...config, [field]: digest }), /版本不同/);
  const { map: verified } = await bootstrapPrivateMap(config);
  const mask = new Uint8Array([1, 3, 7]);
  const options = privatePhysicsOptions({
    mapData: verified, sharedChannelMask: mask,
    breakableCollision: { collisionKey: () => '0', triangleEnabled: (channel, index) => !!(mask[index] & channel) },
  }, config);
  assert.equal(options.map.id, 'de_dust2');
  assert.equal(options.copyPositions, false);
  assert.equal(options.airMovement, 'source');
  assert.equal(options.mapPatches, false);
  assert.equal(options.sharedChannelMask, mask);
  assert.equal(options.triangleEnabled(4, 1), false);
  assert.equal(options.triangleEnabled(4, 2), true);
  assert.equal(options.collisionKey(), '0');
});

test('a cancelled Perf8 load restores the old map, room socket and scene', async t => {
  const { map, meta } = fixture();
  const before = { ...MAP };
  const socket = globalThis.__DUST2_PRIVATE_MAP__;
  const location = globalThis.location;
  t.after(() => {
    if (location === undefined) delete globalThis.location;
    else globalThis.location = location;
  });
  const controller = new AbortController();
  const scene = new Scene();
  globalThis.location = new URL(room);
  t.mock.method(globalThis, 'fetch', async url => new Response(
    String(url).endsWith('/map.json') ? meta : '[]'
  ));
  await assert.rejects(mountPerf8Arena(scene, map, controller.signal, () => controller.abort()),
    { name: 'AbortError' });
  assert.deepEqual(MAP, before);
  assert.equal(globalThis.__DUST2_PRIVATE_MAP__, socket);
  assert.equal(scene.children.length, 0);
});
