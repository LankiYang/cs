import assert from 'node:assert/strict';
import test from 'node:test';
import { dustTests } from './fixtures/dust-hunt.mjs';
import { Box3, Scene } from 'three';
import { EntityViews } from '../client/entity-views.js';
import { entityForm, huntForms, maxSceneProps } from '../shared/entity-forms.js';
import { isHullClear } from '../shared/physics.js';
import { overlapsProp } from '../shared/prop-collision.js';
import { ArenaMatch } from '../server/engine/arena-match.js';
import { projectEntities } from '../server/engine/entity-views.js';
import { loadMap } from '../server/infection/maps.js';
import { loadDustMap } from '../server/prophunt/dust-map.js';
import { cycleDisguise, revealDisguises, setupDisguises } from '../server/prophunt/disguise.js';

const map = dustTests.skip ? await loadMap('depot') : loadDustMap();
function round(seed = 1) {
  const players = Array.from({ length: 8 }, (_, i) =>
    ({ id: String(i), role: i < 4 ? 'hider' : 'hunter', status: 'alive' }));
  const match = new ArenaMatch({
    map, seed, catalog: { hider: {}, hunter: {} }, state: { players, time: 0, phase: 'warmup' },
  });
  match.seed = seed;
  setupDisguises(match);
  return match;
}
function projected(match, viewer) {
  const { players, props } = match.snapshot();
  return projectEntities(players, match.entityViews.scope(viewer).masked, props);
}

test('Dust II places varied scenery clear of spawn pads and ladders', dustTests, () => {
  const layouts = new Set();
  const protectedPoints = map.ladders.map(l => l.bottom);
  for (let seed = 0; seed < 32; seed++) {
    const match = round(seed);
    for (const actor of match.actors.values()) if (actor.form) {
      for (const shape of huntForms) {
        assert.ok(isHullClear(actor.body, shape.height, shape) && match.fitsForm(actor, shape));
      }
    }
    const { items } = match.sceneProps;
    assert.equal(items.length, 90);
    for (const form of huntForms) {
      const count = items.filter(p => p.form === form.id).length;
      assert.ok(count === 4 || count === 5, form.id);
    }
    for (const hp of [25, 50, 100]) assert.equal(items.filter(p => entityForm(p.form).hp === hp).length, 30);
    for (const p of items) {
      const form = entityForm(p.form);
      assert.ok(isHullClear(p, form.height, form));
      assert.ok(!overlapsProp(p, form.height, form, items.filter(q => p !== q)));
      assert.ok(map.spawns.every(q => Math.hypot(q.x - p.x, q.z - p.z) > 1.98));
      assert.ok(protectedPoints.every(([x, y, z]) => Math.hypot(x - p.x, y - p.y, z - p.z) > 2));
    }
    layouts.add(JSON.stringify(items.map(p => [p.form, p.x, p.z]).sort()));
  }
  assert.equal(layouts.size, 32);
});

test('a hidden form change stays hidden, then only surviving anonymous props appear for all audiences', () => {
  const m = round();
  const a = m.actors.get('0'), hunter = m.actors.get('4');
  assert.equal(a.form, huntForms[0].id);
  assert.ok(cycleDisguise(m, a, 0));
  assert.equal(a.form, huntForms[1].id);
  assert.equal(cycleDisguise(m, a, 1), false);
  assert.equal(cycleDisguise(m, hunter, 1), false);
  for (const viewer of [null, hunter, m.actors.get('1')]) {
    const frame = projected(m, viewer);
    assert.deepEqual(frame.props, m.sceneProps.items);
    assert.ok(frame.players.every(p => p.role === 'hunter' || p.id === viewer.id));
  }
  m.actors.get('3').state.status = 'out';
  m.state.phase = 'active';
  revealDisguises(m);
  for (const viewer of [null, hunter, m.actors.get('1')]) {
    const { players, props } = projected(m, viewer);
    assert.equal(props.length, m.sceneProps.items.length + (viewer?.state.role === 'hider' ? 2 : 3));
    assert.equal(new Set(props.map(p => p.id)).size, props.length);
    for (const p of props) {
      assert.ok(!m.actors.has(p.id));
      assert.deepEqual(Object.keys(p).sort(), ['form', 'id', 'x', 'y', 'z']);
    }
    assert.ok(!players.some(p => p.id === a.id || p.id === '3'));
  }
  assert.ok(cycleDisguise(m, a, 2));
  assert.equal(a.form, huntForms[2].id);
  assert.equal(projected(m, hunter).props.length, m.sceneProps.items.length + 3);
  assert.ok(cycleDisguise(m, a, 4));
  assert.equal(a.form, huntForms[3].id);
});

test('no legal alternative in preparation leaves the hider and the reroll budget intact', () => {
  const m = round(), a = m.actors.get('0');
  const original = [a.form, a.formRevision, a.body.y, a.state.hp, a.rerolls, a.formReadyAt];
  const seen = new Set();
  m.fitsForm = (actor, shape) => {
    assert.equal(actor, a);
    seen.add(shape.id);
    return false;
  };
  assert.equal(cycleDisguise(m, a, 4), false);
  assert.equal(seen.size, huntForms.length - 1);
  assert.ok(!seen.has(a.form));
  assert.deepEqual([a.form, a.formRevision, a.body.y, a.state.hp, a.rerolls, a.formReadyAt], original);
  assert.match(a.formHint, /空间/);
});

test('a blocked expansion preserves the current identity, hull and cooldown', () => {
  const m = round();
  const a = m.actors.get('0'), b = m.actors.get('1');
  m.state.phase = 'active';
  revealDisguises(m);
  Object.assign(b.body, { x: a.body.x + .66, y: a.body.y, z: a.body.z });
  const before = projected(m, null).props;
  const revision = a.formRevision;
  a.body.grounded = true;
  const unchanged = () => [a.body.y, a.state.hp, a.rerolls, a.form];
  const original = unchanged();
  assert.equal(cycleDisguise(m, a, 4), false);
  assert.deepEqual(unchanged(), original);
  assert.equal(a.formRevision, revision);
  assert.equal(a.body.height, huntForms[0].height);
  assert.equal(a.formReadyAt, 0);
  assert.match(a.formHint, /空间/);
  assert.deepEqual(projected(m, null).props, before);
  b.body.x += 1;
  assert.ok(cycleDisguise(m, a, 4));
  assert.equal(a.formReadyAt, 6);
  assert.equal(a.body.height, huntForms[1].height);
});

test('bounded instanced draws cover all props and release every shared resource exactly once', () => {
  const scene = new Scene(), views = new EntityViews(scene);
  const props = huntForms.flatMap(({ id }) => Array.from({ length: 12 }, (_, i) =>
    ({ form: id, id: id + i, x: 0, y: 0, z: 0 })));
  views.sync([...props, props[0], { ...props[0], id: 'x', form: 'unknown' }]);
  assert.equal(scene.children.length, huntForms.length);
  const texture = scene.children[0].material.map;
  assert.equal(texture.image.width, 128);
  const resources = new Set([texture]);
  for (const [index, mesh] of scene.children.entries()) {
    const { width, height, depth } = huntForms[index];
    assert.ok(mesh.isInstancedMesh && mesh.count === 12);
    assert.equal(mesh.material.map, texture);
    const bounds = new Box3().setFromObject(mesh);
    const want = [-width / 2, 0, -depth / 2, width / 2, height, depth / 2];
    [...bounds.min, ...bounds.max].forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-6));
    assert.ok(mesh.geometry.index.count / 3 < 1000);
    for (const asset of [mesh, mesh.geometry, mesh.material]) resources.add(asset);
  }
  let released = 0;
  for (const asset of resources) asset.addEventListener('dispose', () => released++);
  views.sync([{ ...props[0], form: 'crate' }]);
  assert.equal(scene.children.length, 1);
  assert.ok(!scene.children[0].isInstancedMesh);
  views.sync([{ ...props[0], x: 8 }]);
  assert.equal(scene.children.length, 1);
  assert.ok(new Box3().setFromObject(scene.children[0]).min.x > 7);
  views.clear();
  assert.equal(released, 0);
  views.dispose();
  views.dispose();
  assert.equal(scene.children.length, 0);
  assert.equal(released, resources.size);
});

test('stationary props reuse their matrices while moving and disappearing props update bounds', () => {
  const scene = new Scene(), views = new EntityViews(scene);
  const fixed = { id: '1', form: 'waterTank', x: 1.13, y: .37, z: -9.2 };
  const moving = { ...fixed, id: '2', form: 'paintPail' };
  const extra = { ...moving, id: '3', x: 15 };
  views.sync([fixed, moving, extra]);
  const [tank, pails] = scene.children;
  const version = pails.instanceMatrix.version, fixedVersion = tank.instanceMatrix.version;
  assert.ok(new Box3().setFromObject(pails).max.x > 15);
  views.sync([{ ...fixed }, moving, extra]);
  assert.equal(pails.instanceMatrix.version, version);
  moving.x = -9;
  views.sync([fixed, moving, extra]);
  assert.ok(new Box3().setFromObject(pails).min.x < -9);
  assert.equal(pails.instanceMatrix.version, version + 1);
  views.sync([fixed, moving]);
  assert.ok(new Box3().setFromObject(pails).max.x < -8);
  assert.deepEqual(pails.instanceMatrix.updateRanges, [{ start: 0, count: 16 }]);
  assert.equal(tank.instanceMatrix.version, fixedVersion);
  views.dispose();
});

test('Dust II shares one contact pass and releases grounded, airborne and removed props', dustTests, () => {
  const scene = new Scene(), views = new EntityViews(scene);
  let attached = 0;
  scene.userData.attachReceiver = () => attached++;
  const props = round().sceneProps.items;
  views.sync(props);
  assert.equal(attached, 1);
  assert.equal(scene.children.length, huntForms.length + 1);
  const contact = scene.children.find(mesh => mesh.material.transparent);
  assert.equal(contact.count, props.length);
  const version = contact.instanceMatrix.version;
  views.sync(props);
  assert.equal(contact.instanceMatrix.version, version);
  // Even a room full of identical silhouettes must not drop the last player
  // or their contact shadow when the scenery and decoy pool is full.
  const full = Array.from({ length: maxSceneProps + 8 }, (_, i) => ({ ...props[0], id: String(i) }));
  views.sync(full);
  assert.equal(contact.count, full.length);
  assert.equal(scene.children.find(mesh => !mesh.material.transparent).count, full.length);
  let disposed = 0;
  for (const asset of [contact, contact.geometry, contact.material])
    asset.addEventListener('dispose', () => disposed++);
  views.sync([{ ...props[0], y: props[0].y + 1 }]);
  assert.equal(contact.parent, null);
  views.sync([props[0]]);
  assert.equal(contact.count, 1);
  assert.equal(contact.parent, scene);
  views.clear();
  assert.equal(scene.children.length, 0);
  views.dispose();
  views.dispose();
  assert.equal(disposed, 3);
});
