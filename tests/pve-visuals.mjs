import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene, PerspectiveCamera } from 'three';
import { actors } from '../client/infection/visuals.js';
import { feedback } from '../client/infection/feedback.js';
import { infectionRoles } from '../shared/infection.js';

test('a removed creature leaves its final hit effect but no frozen model between waves', t => {
  const scene = new Scene();
  const models = actors(scene, new PerspectiveCamera(), infectionRoles,
    { roles: { get: () => null }, dispose() {} }, false, { dispose() {} }, new Scene(), new PerspectiveCamera());
  t.after(() => models.dispose());
  const me = { id: '1', role: 'scout', status: 'out' };
  const enemy = { id: '5', role: 'carrier', x: 0, y: 0, z: -4, height: 1.8, yaw: 0, status: 'alive', ground: true };
  function frame(tick, players) {
    const state = { players, tick, time: tick / 30, drops: [], grenades: [] };
    models.sync(state);
    models.update(state, me, 1 / 30, state.time, false, 0);
  }
  frame(1, [me, enemy]);
  const creature = scene.children.find(o => o.position.z === -4);
  assert.ok(creature?.visible);
  models.event({ kind: 'eliminate', id: enemy.id }, me.id, 1 / 30);
  frame(2, [me]);
  assert.ok(!creature.parent);
  assert.ok(scene.children.some(o => o.userData.fall));
  frame(10, [me]);
  assert.equal(scene.children.length, 0);
  frame(11, [me, enemy]);
  assert.ok(scene.children.some(o => o.position.z === -4 && o !== creature));
});

test('a reused seat does not inherit landing sounds from a departed actor', () => {
  const sounds = [];
  const audio = { ready: true, switchWeapon() {}, footstep: e => sounds.push(e) };
  const fx = feedback('ak47', audio, { playPhase() {} });
  const listener = { id: '1', status: 'alive', x: 0, y: 0, z: 0 };
  const other = { ...listener, id: '2', life: 1, ground: false };
  const update = (players) => fx.update({ players, phase: 'active', time: 1 }, listener, 0, () => 'CT', false, listener);
  update([listener, other]);
  update([listener]);
  update([listener, { ...other, ground: true }]);
  assert.equal(sounds.length, 0);
  update([listener, other]);
  update([listener, { ...other, ground: true }]);
  assert.equal(sounds.length, 1);
});
