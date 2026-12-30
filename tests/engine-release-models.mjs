import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Mesh, PerspectiveCamera, PlaneGeometry, Texture } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { preloadRoomSkins } from '../client/room-skin-preload.js';
import { loadAgentArms, loadedAgentArms } from '../client/agent-arms.js';
import { loadSkin, loadedSkin, loadWeaponSkin, isSkinBackedOff } from '../client/skin-assets.js';
import { cancelBackgroundDownloads } from '../client/loading.js';
import { loadGlove, loadedGlove } from '../client/glove-assets.js';
import { RemoteWeaponGeometry } from '../client/remote-weapon-geometry.js';
import { ViewWeapon } from '../client/viewmodel.js';

function localAssets(t) {
  const { document, fetch, createImageBitmap } = globalThis;
  t.after(() => Object.assign(globalThis, { document, fetch, createImageBitmap }));
  globalThis.document = { baseURI: 'https://fixture.invalid/' };
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(url);
    if (pathname === '/download-config.json') return new Response(null, { status: 404 });
    assert.ok(pathname.startsWith('/assets/'));
    return new Response(await readFile(new URL('../public' + pathname, import.meta.url)));
  };
}

function localGloves(t) {
  localAssets(t);
  const images = [], entered = Promise.withResolvers(), gate = Promise.withResolvers();
  globalThis.createImageBitmap = async () => {
    const image = { closed: 0, close() { this.closed++; } };
    images.push(image);
    if (images.length === 2) entered.resolve();
    if (images.length <= 2) await gate.promise;
    return image;
  };
  return { images, entered: entered.promise, resume: gate.resolve };
}

test('leaving and rejoining in the same turn drops jobs without probing fallback skins', async t => {
  localAssets(t);
  const entered = Promise.withResolvers();
  let calls = 0;
  globalThis.fetch = async url => {
    if (new URL(url).pathname === '/download-config.json') return new Response(null, { status: 404 });
    if (++calls === 1) {
      entered.resolve();
      return new Promise(() => {});
    }
    return new Response(null, {status:404});
  };
  const id = 'ak47-wild-lotus';
  const queued = loadSkin(id);
  cancelBackgroundDownloads();
  await assert.rejects(queued, {name:'AbortError'});
  assert.equal(calls, 0);
  const active = loadWeaponSkin(id, {fallbackToDefault:true,signal:new AbortController().signal});
  await entered.promise;
  cancelBackgroundDownloads();
  const fresh = loadSkin(id);
  await assert.rejects(active, {name:'AbortError'});
  await assert.rejects(fresh, e => e.name !== 'AbortError');
  assert.equal(isSkinBackedOff(id), false);
  assert.equal(calls, 2);
});

test('rejoining while old glove bitmaps decode never installs the cancelled room’s textures', async t => {
  const { images, entered, resume } = localGloves(t);
  const id = 'sporty-pandora';
  const room = new AbortController();
  const stale = loadGlove(id, { signal: room.signal });
  await entered;
  room.abort();
  const fresh = loadGlove(id);
  resume();
  const [previous, current] = await Promise.allSettled([stale, fresh]);
  assert.equal(previous.status, 'rejected');
  assert.equal(previous.reason.name, 'AbortError');
  assert.equal(current.status, 'fulfilled');
  assert.deepEqual(images.map(image => image.closed), [1, 1, 0, 0]);
  assert.equal(loadedGlove(id).colorMap, current.value.colorMap);
  assert.ok(images.slice(2).includes(current.value.colorMap.image));
  assert.ok(images.slice(2).includes(current.value.ormMap.image));
});

test('one caller may leave a shared glove load while another keeps the same decode', async t => {
  const { images, entered, resume } = localGloves(t);
  const id = 'sporty-vice';
  const room = new AbortController();
  const stale = loadGlove(id, { signal: room.signal });
  const fresh = loadGlove(id);
  await entered;
  room.abort();
  resume();
  await assert.rejects(stale, { name: 'AbortError' });
  assert.ok((await fresh).colorMap);
  assert.deepEqual(images.map(image => image.closed), [0, 0]);
  await assert.rejects(loadGlove(id, { signal: room.signal }), { name: 'AbortError' });
});

test('an unresponsive remote weapon worker releases outstanding jobs and ignores late replies', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let closed = 0, job;
  const worker = { postMessage(data) { job = data; }, terminate() { closed++; } };
  const pool = new RemoteWeaponGeometry(() => worker);
  const source = new PlaneGeometry(2, 3, 82, 46);
  const mesh = new Mesh(source);
  assert.equal(pool.apply(mesh), false);
  const deliver = worker.onmessage;
  t.mock.timers.tick(60000);
  assert.equal(closed, 1);
  assert.equal(pool.jobs.size, 0);
  assert.equal(pool.results.size, 0);
  deliver({ data: { id: job.id, indices: job.indices.slice(0, 102) } });
  assert.equal(pool.apply(mesh), false);
  assert.equal(mesh.geometry, source);
  pool.dispose();
  source.dispose();
  assert.equal(closed, 1);
});

test('an unavailable animation library leaves no abandoned rig on the camera', () => {
  const camera = new PerspectiveCamera(52);
  assert.throws(() => new ViewWeapon(camera), /not loaded/);
  assert.equal(camera.children.length, 0);
  assert.equal(camera.fov, 52);
});

for (const [id, load, loaded] of [
  ['ct-sas', loadAgentArms, loadedAgentArms],
  ['ak47-vanilla', loadSkin, loadedSkin],
]) {
  test(id + ' drops a cancelled decode and shares the new room’s replacement', async t => {
    localAssets(t);
    const entered = Promise.withResolvers(), gate = Promise.withResolvers();
    let disposed = 0, parsed = 0;
    t.mock.method(GLTFLoader.prototype, 'parseAsync', async () => {
      const scene = new Mesh();
      scene.material.map = new Texture({ close() { disposed++; } });
      if (++parsed === 1) {
        entered.resolve();
        await gate.promise;
      }
      return { scene, animations: [] };
    });
    const old = new AbortController();
    const stale = load(id, { signal: old.signal });
    await entered.promise;
    old.abort();
    const next = new AbortController();
    const fresh = load(id, { signal: next.signal });
    const same = load(id);
    gate.resolve();
    const [previous, current, duplicate] = await Promise.allSettled([stale, fresh, same]);
    assert.equal(previous.status, 'rejected');
    assert.equal(previous.reason.name, 'AbortError');
    assert.equal(current.status, 'fulfilled');
    assert.equal(duplicate.value, current.value);
    assert.equal(loaded(id), current.value);
    assert.equal(await load(id), current.value);
    assert.equal(parsed, 2);
    assert.equal(disposed, 1);
    await assert.rejects(load(id, { signal: old.signal }), { name: 'AbortError' });
  });
}

test('switching finishes discards late animation clips but reuses a completed set', async t => {
  localAssets(t);
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  let motionLoads = 0;
  t.mock.method(GLTFLoader.prototype, 'parseAsync', async (_bytes, path) => {
    if (path) return { scene: new Mesh(), animations: [] };
    const clip = { revision: ++motionLoads };
    if (motionLoads === 1) {
      entered.resolve();
      await gate.promise;
    }
    return { scene: new Mesh(), animations: [clip] };
  });
  const room = new AbortController();
  const stale = loadSkin('p90-asiimov', { signal: room.signal });
  await entered.promise;
  room.abort();
  await assert.rejects(stale, { name: 'AbortError' });
  const fresh = await loadSkin('p90-emerald-dragon');
  assert.equal(fresh.animations[0].revision, 2);
  gate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loadedSkin('p90-asiimov'), undefined);
  const switched = await loadSkin('p90-asiimov');
  assert.equal(switched.animations, fresh.animations);
  assert.equal(motionLoads, 2);
});

test('discarding a pending remote mesh cannot time out another weapon worker', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const workers = [];
  const pool = new RemoteWeaponGeometry(() => {
    const worker = { closed: 0, postMessage(data) { this.job = data; }, terminate() { this.closed++; } };
    workers.push(worker);
    return worker;
  });
  const old = new Mesh(new PlaneGeometry(2, 3, 82, 46));
  const fresh = new Mesh(new PlaneGeometry(2, 3, 82, 46));
  pool.apply(old);
  t.mock.timers.tick(10000);
  old.geometry.dispose();
  assert.equal(workers[0].closed, 1);
  pool.apply(fresh);
  t.mock.timers.tick(6000);
  assert.equal(workers[1].closed, 0);
  const { id, indices } = workers[1].job;
  workers[1].onmessage({ data: { id, indices: indices.slice(0, 102) } });
  t.mock.timers.tick(60000);
  assert.equal(pool.apply(fresh), true);
  assert.equal(workers[1].closed, 1);
  pool.dispose();
  assert.equal(pool.apply(fresh), false);
});

test('cancelling one of two finishes keeps their shared animation decode alive', async t => {
  localAssets(t);
  const ids = ['aug-akihabara-accept', 'aug-vanilla'];
  await preloadRoomSkins(ids, {
    saved: async () => false,
    fetchAsset: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }),
  });
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  let motionLoads = 0;
  t.mock.method(GLTFLoader.prototype, 'parseAsync', async (_bytes, path) => {
    if (path) return { scene: new Mesh(), animations: [] };
    motionLoads++;
    entered.resolve();
    await gate.promise;
    return { scene: new Mesh(), animations: [{ name: 'aug/idle' }] };
  });
  const owner = new AbortController();
  const first = loadSkin(ids[0], { signal: owner.signal });
  const second = loadSkin(ids[1]);
  await entered.promise;
  owner.abort();
  await assert.rejects(first, { name: 'AbortError' });
  gate.resolve();
  assert.equal((await second).animations[0].name, 'aug/idle');
  assert.equal(loadedSkin(ids[0]), undefined);
  assert.equal(motionLoads, 1);
});
