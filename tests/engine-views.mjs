import assert from 'node:assert/strict';
import test from 'node:test';
import { Box3, PerspectiveCamera, Scene } from 'three';
import { entityForm } from '../shared/entity-forms.js';
import { infectionRoles } from '../shared/infection.js';
import { EntityViews } from '../client/entity-views.js';
import { actors } from '../client/infection/visuals.js';
import { infectionFrame } from '../client/infection/presentation.js';
import { feedback } from '../client/infection/feedback.js';
import { RemotePlayers } from '../client/remote-players.js';

const crate = Object.freeze({ id: '__proto__', form: 'crate', x: 1, y: 2, z: -4 });

test('crate extents match the shared form at foot level and meshes share one asset', () => {
  const scene = new Scene();
  const views = new EntityViews(scene);
  views.sync([crate, { ...crate, id: '2', x: -1 }, crate]);
  assert.equal(scene.children.length, 2);
  const [a, b] = scene.children;
  assert.ok(a.geometry === b.geometry && a.material === b.material);
  const { width, height, depth } = entityForm(crate.form);
  const box = new Box3().setFromObject(a);
  const expected = [crate.x - width / 2, crate.y, crate.z - depth / 2,
    crate.x + width / 2, crate.y + height, crate.z + depth / 2];
  [...box.min, ...box.max].forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-6));

  let releases = 0;
  for (const resource of [a.geometry, a.material]) resource.addEventListener('dispose', () => releases++);
  views.sync([{ ...crate, x: 4 }]);
  assert.ok(!b.parent && scene.children[0] === a);
  assert.equal(a.position.x, 4);
  views.sync([{ ...crate, form: 'unknown' }, { ...crate, x: NaN }, null]);
  assert.ok(!a.parent);
  views.sync([crate]);
  views.sync([]);
  views.sync([crate]);
  views.sync();
  assert.equal(scene.children.length, 0);
  assert.equal(releases, 0);
  views.sync([crate]);
  assert.ok(scene.children[0].geometry === a.geometry);
  views.dispose();
  views.dispose();
  views.sync([crate]);
  assert.equal(scene.children.length, 0);
  assert.equal(releases, 2);
});

test('arena swaps a human for a prop without interpolated bodies or stale footstep history', t => {
  const scene = new Scene();
  const models = actors(scene, new PerspectiveCamera(), infectionRoles,
    { roles: { get: () => null }, dispose() {} }, false, { dispose() {} }, new Scene(), new PerspectiveCamera());
  t.after(() => models.dispose());
  const history = new RemotePlayers({ tickRate: 30, snapshotTicks: 1 });
  const sounds = [];
  const fx = feedback('ak47', { ready: true, switchWeapon() {}, footstep: e => sounds.push(e) }, { playPhase() {} });
  const me = { id: '1', role: 'scout', status: 'out', x: 0, y: 0, z: 0 };
  const human = { id: '2', role: 'scout', x: 0, y: 0, z: -4, height: 1.8, yaw: 0, life: 1, status: 'alive', ground: false };
  const teamOf = () => 'CT';
  function frame(tick, players, props) {
    const state = { tick, time: tick / 30, phase: 'active', players, props, drops: [] };
    const { snapshot } = infectionFrame({ state, me, teamOf });
    models.sync(snapshot);
    history.push(snapshot, tick * 1000 / 30);
    fx.update(state, me, 0, teamOf, false, me);
    const poses = history.samplePoses(tick * 1000 / 30, snapshot.players);
    models.update({ ...state, players: poses }, me, 1 / 30, state.time, false, 0);
  }
  frame(1, [me, human]);
  const body = scene.children.find(o => o.position.z === -4);
  assert.ok(body?.visible);
  frame(2, [me], [crate]);
  assert.ok(!body.parent);
  // A delayed render pose must never resurrect a player omitted from the roster.
  models.update({ players: [me, human], drops: [], time: 2 / 30 }, me, 1 / 30, 2 / 30, false, 0);
  assert.equal(scene.children.length, 1);
  const prop = scene.children[0];
  assert.ok(prop.isMesh && prop.position.x === crate.x);
  frame(3, [me, { ...human, ground: true }]);
  assert.ok(!prop.parent && scene.children.some(o => o.position.z === -4 && o !== body));
  assert.equal(sounds.length, 0);
  frame(4, [me], [crate]);
  models.resetView();
  assert.equal(scene.children.length, 0);
  frame(5, [me], [crate]);
  models.reset();
  assert.equal(scene.children.length, 0);
});

test('switching audiences resets remote steps without replaying the local weapon or round cue', () => {
  const calls = [];
  const fx = feedback('ak47', {
    ready: true, switchWeapon: () => calls.push('equip'), footstep: () => calls.push('step'),
  }, { playPhase: () => calls.push('cue') });
  const me = { id: '1', status: 'alive', weapon: 'ak47', x: 0, y: 0, z: 0 };
  const other = { ...me, id: '2', life: 1, ground: false };
  const frame = { players: [me, other], time: 10, phase: 'active', remaining: 60 };
  const update = () => fx.update(frame, me, 0, () => 'CT', false, me);
  update();
  const before = calls.slice();
  assert.ok(before.includes('cue'));
  fx.resetView();
  other.ground = true;
  update();
  assert.deepEqual(calls, before);
});
