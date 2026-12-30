import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Box3, Scene } from 'three';
import { EntityViews } from '../client/entity-views.js';
import { entityForm, huntForms } from '../shared/entity-forms.js';
import { isHullClear } from '../shared/physics.js';
import { overlapsProp } from '../shared/prop-collision.js';
import { ArenaMatch } from '../server/engine/arena-match.js';
import { projectEntities } from '../server/engine/entity-views.js';
import { loadMap } from '../server/infection/maps.js';
import { cycleDisguise, revealDisguises, setupDisguises } from '../server/prophunt/disguise.js';

const map = await loadMap('pyramid', fileURLToPath(new URL('../resources/infection/', import.meta.url)));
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

test('Pyramid places varied scenery clear of spawn pads, passages and ladders', () => {
  const layouts = new Set();
  const protectedPoints = [...map.defense.passages.flatMap(p => p.points), ...map.ladders.map(l => l.bottom)];
  for (let seed = 0; seed < 32; seed++) {
    const match = round(seed);
    for (const actor of match.actors.values()) if (actor.form) {
      for (const shape of huntForms) {
        assert.ok(isHullClear(actor.body, shape.height, shape) && match.fitsForm(actor, shape));
      }
    }
    const { items } = match.sceneProps;
    assert.equal(items.length, 30);
    for (const form of huntForms) assert.equal(items.filter(p => p.form === form.id).length, 10);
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
    assert.equal(props.length, viewer?.state.role === 'hider' ? 32 : 33);
    assert.equal(new Set(props.map(p => p.id)).size, props.length);
    for (const p of props) {
      assert.ok(!m.actors.has(p.id));
      assert.deepEqual(Object.keys(p).sort(), ['form', 'id', 'x', 'y', 'z']);
    }
    assert.ok(!players.some(p => p.id === a.id || p.id === '3'));
  }
  assert.ok(cycleDisguise(m, a, 2));
  assert.equal(a.form, huntForms[2].id);
  assert.equal(projected(m, hunter).props.length, 33);
  assert.ok(cycleDisguise(m, a, 4));
  assert.equal(a.form, huntForms[0].id);
});

test('a blocked expansion preserves the current identity, hull and cooldown', () => {
  const m = round();
  const a = m.actors.get('0'), b = m.actors.get('1');
  m.state.phase = 'active';
  revealDisguises(m);
  Object.assign(a.body, { x: -3, y: .02, z: -6 });
  Object.assign(b.body, { x: -2.34, y: .02, z: -6 });
  const before = projected(m, null).props;
  const revision = a.formRevision;
  assert.equal(cycleDisguise(m, a, 4), false);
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

test('three bounded instanced draws cover all props and release every shared resource exactly once', () => {
  const scene = new Scene(), views = new EntityViews(scene);
  const props = huntForms.flatMap(({ id }) => Array.from({ length: 12 }, (_, i) =>
    ({ form: id, id: id + i, x: 0, y: 0, z: 0 })));
  views.sync([...props, props[0], { ...props[0], id: 'x', form: 'unknown' }]);
  assert.equal(scene.children.length, huntForms.length);
  const resources = new Set();
  for (const [index, mesh] of scene.children.entries()) {
    const { width, height, depth } = huntForms[index];
    assert.ok(mesh.isInstancedMesh && mesh.count === 12);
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
