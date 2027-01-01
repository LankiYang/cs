import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { disposePhysics } from '../shared/physics.js';
import { DEFAULT_SKINS } from '../shared/skins.js';
import { registerDefaultSkin } from '../client/skin-assets.js';
import { actors, arena } from '../client/arena/visuals.js';
import { squadAssets } from '../client/arena/squad.js';
import { ArenaWeapons } from '../client/arena/guns.js';
import { ViewWeapon } from '../client/viewmodel.js';
import { feedback } from '../client/arena/feedback.js';

function room(t) {
  const original = globalThis.location;
  globalThis.location = new URL('https://room.invalid/play/');
  t.after(() => {
    if (original === undefined) delete globalThis.location;
    else globalThis.location = original;
    disposePhysics();
  });
  return t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array([1])));
}

function releases(...resources) {
  const counts = resources.map(() => 0);
  resources.forEach((r, i) => r.addEventListener('dispose', () => counts[i]++));
  return expected => assert.deepEqual(counts, resources.map(() => expected));
}

function decodedModel(t) {
  const close = t.mock.fn();
  const texture = new T.Texture({ close });
  const mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial({ map: texture }));
  const scene = new T.Group();
  scene.add(mesh, mesh.clone());
  const check = releases(mesh.geometry, mesh.material, texture);
  return { scene, check(n) { check(n); assert.equal(close.mock.callCount(), n); } };
}

const ladder = { bottom: [0, 0, 0], top: [0, 2, 0], normal: [1, 0] };
const map = { key: 'test', ladders: [ladder, ladder], exclude: [] };

test('arena exit removes ladders, lights and owned geometry while preserving the host scene', async t => {
  t.after(disposePhysics);
  const scene = new T.Scene(), host = new T.Mesh();
  const background = scene.background = new T.Color(0x111111);
  const fog = scene.fog = new T.Fog(0xffffff, 1, 3);
  scene.add(host);
  const shared = releases(host.geometry, host.material);
  const renderer = { shadowMap: {} };
  for (const controller of [null, new AbortController(), new AbortController()]) {
    await arena(scene, renderer, { ...map, boxes: [[0, 0, 0, 4, 1, 4]] }, false, controller?.signal ?? AbortSignal.abort());
    if (controller) {
      const meshes = [];
      scene.traverse(o => { if (o.isMesh && o !== host) meshes.push(o); });
      assert.equal(meshes.length, 3);
      const check = releases(...new Set(meshes.flatMap(m => [m.geometry, m.material])));
      check(0);
      controller.abort();
      check(1);
    }
    assert.equal(scene.children.length, 1);
    assert.equal(scene.children[0], host);
    assert.equal(scene.background, background);
    assert.equal(scene.fog, fog);
    shared(0);
  }
});

test('a map rejected after parsing releases the GLB once, even before parent cancellation', async t => {
  room(t);
  const world = new T.Scene(), model = decodedModel(t), controller = new AbortController();
  t.mock.method(GLTFLoader.prototype, 'parseAsync', async () => model);
  await assert.rejects(arena(world, { shadowMap: {} }, { ...map, ao: '!' }, false, controller.signal),
    { name: 'InvalidCharacterError' });
  assert.equal(world.children.length, 0);
  model.check(1);
  controller.abort();
  model.check(1);
});

test('map batching leaves shared source buffers alive and frees replaced materials with the map', async t => {
  room(t);
  const world = new T.Scene(), scene = new T.Group(), controller = new AbortController();
  const host = new T.Mesh();
  world.add(host);
  const geometry = new T.PlaneGeometry().toNonIndexed();
  const positions = geometry.attributes.position.array.slice();
  const texture = new T.Texture({ close: t.mock.fn() });
  const first = new T.MeshStandardMaterial({ map: texture }), second = first.clone();
  const a = new T.Mesh(geometry, first), b = new T.Mesh(geometry, second), retained = a.clone();
  a.position.x = 2;
  b.position.x = 4;
  retained.name = 'skip';
  scene.add(a, b, retained);
  const check = releases(geometry, first, second, texture);
  t.mock.method(GLTFLoader.prototype, 'parseAsync', async () => ({ scene }));
  await arena(world, { shadowMap: {} }, { ...map, lighting: 'skylight', exclude: ['skip'] }, false, controller.signal);
  check(0);
  assert.deepEqual(geometry.attributes.position.array, positions);
  assert.equal(host.castShadow, false);
  assert.equal(texture.image.close.mock.callCount(), 0);
  controller.abort();
  check(1);
  assert.equal(texture.image.close.mock.callCount(), 1);
});

test('late map decoding cannot alter the next scene or release its resources', async t => {
  room(t);
  const world = new T.Scene(), model = decodedModel(t), controller = new AbortController();
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  t.mock.method(GLTFLoader.prototype, 'parseAsync', () => { entered.resolve(); return gate.promise; });
  const waiting = arena(world, { shadowMap: {} }, map, false, controller.signal);
  await entered.promise;
  const background = world.background = new T.Color(0x111111);
  const host = new T.Mesh();
  world.add(host);
  const shared = releases(host.geometry, host.material);
  controller.abort();
  gate.resolve(model);
  await waiting;
  assert.equal(world.children.length, 1);
  assert.equal(world.children[0], host);
  assert.equal(world.background, background);
  model.check(1);
  shared(0);
});

test('actors release pooled effects once and reject stale frames without disposing shared meshes', () => {
  const world = new T.Scene(), view = new T.Scene(), camera = new T.PerspectiveCamera();
  const calls = [];
  const sources = { roles: { get() {} }, dispose: () => calls.push('sources') };
  const models = actors(world, camera, {}, sources, false, { dispose: () => calls.push('worker') }, view, camera);
  const state = { players: [], drops: [{ id: 1, x: 1, y: 1, z: 1 }] };
  const explosion = { type: 'explosion', origin: new T.Vector3() };
  const update = () => models.update(state, { status: 'out' }, 0, 0);
  update();
  const crate = world.children[0], shared = releases(crate.geometry, crate.material);
  models.utilityEvent(explosion);
  const blast = world.children[1], check = releases(blast.geometry, blast.material);
  models.dispose();
  models.dispose();
  models.sync({ ...state, props: [{ ...state.drops[0], id: 'a', form: 'crate' }] });
  models.utilityEvent(explosion);
  models.event({ kind: 'shot', weapon: 'ak47', origin: {}, end: {}, hitWorld: true });
  assert.equal(update(), false);
  assert.deepEqual(calls, ['worker', 'sources']);
  assert.equal(world.children.length + view.children.length + camera.children.length, 0);
  check(1);
  shared(0);
});

test('a view change keeps the active hands, a new round detaches them, and only exit releases the source', () => {
  const view = new T.Scene(), scene = new T.Group(), camera = new T.PerspectiveCamera();
  const mixer = new T.AnimationMixer(scene);
  const idle = mixer.clipAction(new T.AnimationClip('Idle', 1, []));
  const source = { scene, mixer, play: () => idle.reset().play() };
  let disposed = 0;
  const sources = { roles: { get: () => source }, dispose: () => disposed++ };
  const catalog = { role: { base: 'test', claw: true, model: 'test' } };
  const models = actors(new T.Scene(), camera, catalog, sources, false, { dispose() {} }, view, camera);
  const me = { id: 1, status: 'alive', role: 'role', weapon: 'knife' };
  const state = { players: [me], drops: [], time: 1 };
  for (let i = 0; i < 2; i++) {
    models.update(state, me, 0.01, 1, false, 0);
    const hand = scene.parent;
    assert.equal(hand.parent, view);
    models.resetView();
    assert.equal(scene.parent, hand);
    assert.ok(idle.isRunning());
    models.reset();
    assert.equal(view.children.length, 0);
    assert.equal(scene.parent, null);
    assert.ok(!idle.isRunning());
    assert.equal(disposed, 0);
  }
  models.dispose();
  assert.equal(disposed, 1);
});

test('delayed arena weapons never show substitute meshes or replay a late selection', async t => {
  const view = new T.Scene(), camera = new T.PerspectiveCamera();
  view.add(camera);
  const sources = { roles: { get() {} }, dispose() {} };
  const catalog = { hunter: { base: 'scout', gun: true }, guardian: { base: 'guardian' } };
  const models = actors(new T.Scene(), new T.PerspectiveCamera(), catalog, sources, true, { dispose() {} }, view, camera);
  t.after(() => models.dispose());
  const me = { id: 1, status: 'alive', role: 'hunter' };
  const state = { players: [me], drops: [], time: 1 };
  const gates = new Map(['m4a1', 'deagle', 'knife', 'dual'].map(id => [id, Promise.withResolvers()]));
  let rig;
  t.mock.method(ArenaWeapons.prototype, 'loadAppearance', async () => ({ agentId: 'ct-sas' }));
  const load = t.mock.method(ArenaWeapons.prototype, 'loadItem', async function (id) {
    rig = this;
    await gates.get(id).promise;
    if (this.controller.signal.aborted) return;
    registerDefaultSkin(id, { scene: new T.Group() });
    this.ready.set(id, { skinId: DEFAULT_SKINS[id], agentId: 'ct-sas' });
  });
  // Replace asset lookup, keeping the actual selection, animation and rig cache.
  t.mock.method(ViewWeapon.prototype, 'set', function (id, skinId) {
    this.equip(id, skinId, 'ct-sas', 'default');
  });
  t.mock.method(ArenaWeapons.prototype, 'build', function (id, skinId) {
    const arms = new T.Group(), wpn = new T.Group();
    wpn.name = 'wpn';
    arms.add(wpn);
    const scene = new T.Mesh(new T.BoxGeometry(0.1, 0.1, 0.3));
    scene.name = id;
    const animations = ['idle', 'draw', 'shoot'].map(name => new T.AnimationClip(id + '/' + name, 0.5, []));
    return this.buildItem({ id, skinId, animations, source: { scene }, armSource: { scene: arms } });
  });
  function frame(weapon, role = 'hunter') {
    Object.assign(me, { weapon, role });
    const rendered = models.update(state, me, 0.016, 1, false, 0);
    const meshes = [];
    view.traverseVisible(o => { if (o.isMesh) meshes.push(o.name); });
    assert.equal(rendered, meshes.length > 0);
    return meshes;
  }
  const finish = async id => {
    const job = rig.loading.get(id);
    gates.get(id).resolve();
    await job;
  };
  assert.deepEqual(frame('m4a1'), []);
  assert.deepEqual(frame('m4a1'), []);
  assert.deepEqual(frame('deagle'), []);
  assert.deepEqual(frame('knife'), []);
  assert.equal(load.mock.callCount(), 3);
  await finish('m4a1');
  assert.deepEqual(frame('knife'), []);
  assert.deepEqual(frame('m4a1'), ['m4a1']);
  assert.equal(rig.active.actionName, 'draw');
  models.fire('m4a1');
  assert.equal(rig.active.actionName, 'shoot');
  assert.deepEqual(frame('deagle'), []);
  assert.equal(rig.active, null);
  await finish('deagle');
  assert.deepEqual(frame('deagle'), ['deagle']);
  await finish('knife');
  assert.deepEqual(frame('knife'), ['knife']);
  assert.ok(frame('knife', 'guardian').length >= 2);
  assert.deepEqual(frame('knife'), ['knife']);
  rig.ready.set('m4a1', { skinId: 'evicted-skin' });
  assert.deepEqual(frame('m4a1'), []);
  assert.equal(rig.ready.has('m4a1'), false);
  await rig.loading.get('m4a1');
  assert.deepEqual(frame('m4a1'), ['m4a1']);
  models.dispose();
  await finish('dual');
});

test('squad decoding discards the motion scene and a late body when leaving mid-load', async t => {
  room(t);
  const agent = decodedModel(t), motion = decodedModel(t);
  const joint = new T.Group();
  joint.name = 'wpn';
  agent.scene.add(joint);
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  let count = 0;
  t.mock.method(GLTFLoader.prototype, 'parseAsync', async () => {
    if (!count++) return agent;
    entered.resolve();
    await gate.promise;
    return { ...motion, animations: [new T.AnimationClip('rifle/idle', 1, [])] };
  });
  const controller = new AbortController();
  const pending = squadAssets(controller.signal);
  await entered.promise;
  controller.abort();
  gate.resolve();
  await assert.rejects(pending, { name: 'AbortError' });
  agent.check(1);
  motion.check(1);
});

test('a broken weapon motion file can be retried, and motion scenes never own a shared skin', async t => {
  const fetcher = room(t);
  const gun = new ArenaWeapons(new T.PerspectiveCamera());
  t.after(() => gun.dispose());
  const skin = decodedModel(t), broken = decodedModel(t), valid = decodedModel(t);
  registerDefaultSkin('ak47', { scene: skin.scene, animations: [] });
  gun.equipment = { skins: { ak47: DEFAULT_SKINS.ak47 } };
  gun.appearance = Promise.resolve({ agentId: 'ct-sas' });
  const loader = t.mock.method(gun.loader, 'parseAsync', async () => ({
    ...valid, animations: [new T.AnimationClip('ak47/idle', 1, [])],
  }));
  loader.mock.mockImplementationOnce(async () => ({ ...broken, animations: [] }));
  await assert.rejects(gun.loadItem('ak47'), /Missing idle/);
  assert.equal(gun.motion.size, 0);
  broken.check(1);
  const previous = globalThis.__CS2_STATIC_RUNTIME__;
  try {
    globalThis.__CS2_STATIC_RUNTIME__ = {};
    gun.commonMotion = Promise.resolve([]);
    await assert.rejects(gun.loadItem('ak47'), /Missing idle/);
    assert.equal(gun.commonMotion, null);
  } finally {
    if (previous === undefined) delete globalThis.__CS2_STATIC_RUNTIME__;
    else globalThis.__CS2_STATIC_RUNTIME__ = previous;
  }
  await gun.loadItem('ak47');
  assert.equal(fetcher.mock.callCount(), 2);
  assert.equal(gun.ready.get('ak47').skinId, DEFAULT_SKINS.ak47);
  valid.check(1);
  gun.dispose();
  skin.check(0);
});

test('leaving during audio preparation cannot restart weapon downloads', async () => {
  const gate = Promise.withResolvers(), calls = [];
  const sound = feedback('ak47', {
    setVolume() {}, async resume() {}, prepareSamples: () => gate.promise,
    prepareWeapon: id => calls.push(id), stopAll: options => calls.push(options?.keepSession ? 'round' : 'exit'),
  }, { stop() {} });
  sound.unlock();
  sound.reset();
  sound.dispose();
  sound.dispose();
  gate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  sound.unlock();
  assert.deepEqual(calls, ['round', 'exit']);
});
