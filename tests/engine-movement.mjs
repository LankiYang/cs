import { Room } from '../server/infection/rooms.js';
import { eyePosition } from '../shared/aim.js';
import { separateActors } from '../server/engine/actor-physics.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { entityForm } from '../shared/entity-forms.js';
import { createPlayerState, isHullClear, stepPlayer, STAND_HEIGHT, CROUCH_HEIGHT } from '../shared/physics.js';
import { initArenaPhysics, stepRole } from '../shared/infection-physics.js';
import { packMovementState, unpackMovementState } from '../shared/movement-commands.js';
import { tickRate } from '../shared/infection.js';

const crate = entityForm('crate');
const floor = [0, -0.5, 0, 40, 1, 40];
const arena = (...boxes) => initArenaPhysics({ key: 'forms', boxes: [floor, ...boxes], ladders: [] });
const spawn = (z = 2) => createPlayerState({ x: 0, y: 0.0001, z });

test('only the crate clears a 90 cm ceiling, and crouching never retracts the crate', () => {
  arena([0, 1.9, -2, 6, 2, 4]);
  const low = spawn(-1);
  assert.equal(isHullClear(low, STAND_HEIGHT, crate), true);
  assert.equal(isHullClear(low, CROUCH_HEIGHT), false);
  assert.equal(isHullClear(low), false);
  const box = spawn(), human = spawn();
  for (let i = 0; i < 45; i++) {
    stepRole(box, { forward: 1, crouch: true, walk: true }, 1, 'crate');
    stepRole(human, { forward: 1, crouch: true, form: 'crate' }, 1);
  }
  assert.equal(box.height, crate.height);
  assert.equal(box.crouch, false);
  assert.ok(box.z < -1);
  assert.ok(human.z >= 0.299);
  assert.equal(human.height, CROUCH_HEIGHT);
});

test('fixed clearance and movement use independent half-width and half-depth', () => {
  arena([1, 1.5, 0, 2, 3, 20], [-5, 1.5, -1, 10, 3, 2]);
  const nearWall = { x: -0.31, y: 0.001, z: 2 };
  assert.equal(isHullClear(nearWall), true);
  assert.equal(isHullClear(nearWall, undefined, crate), false);
  const hull = { width: 1.2, height: 0.8, depth: 0.8 };
  const p = createPlayerState({ x: -2, y: 0.01, z: 2 });
  for (let i = 0; i < 40; i++) stepPlayer(p, { right: 1, forward: 1 }, 1 / tickRate, hull);
  assert.ok(Math.abs(p.x + 0.6) < 0.001);
  assert.ok(Math.abs(p.z - 0.4) < 0.001);
  assert.ok(isHullClear(p, undefined, hull));
});

test('fixed role prediction and server stepping agree through stairs, a jump, and a landing', () => {
  arena([0, 0.15, -5, 6, 0.3, 10]);
  const server = spawn(), client = unpackMovementState(packMovementState(server));
  let peak = 0;
  for (let i = 0; i < 80; i++) {
    const input = { forward: i < 30 ? 1 : 0, jump: i === 32, crouch: i % 2 === 0 };
    stepRole(server, input, 1.2, 'crate');
    stepRole(client, input, 1.2, 'crate');
    assert.deepEqual(packMovementState(client), packMovementState(server));
    if (i === 29) assert.ok(server.grounded && Math.abs(server.y - 0.3) < 0.001);
    peak = Math.max(peak, server.y);
  }
  assert.ok(peak > 1.5 && server.grounded);
  assert.ok(Math.abs(server.y - 0.3) < 0.001);
  stepRole(server, {}, 1);
  assert.equal(server.height, STAND_HEIGHT);
});

test('fixed shapes cannot mount or remain on a ladder; invalid form IDs retain normal movement', () => {
  const rail = { id: 1, normal: [0, 1], width: 1, top: [0, 5, 0], bottom: [0, 0, 0], exits: [] };
  initArenaPhysics({ key: 'rail', boxes: [floor], ladders: [rail] });
  const human = spawn(0.36), box = spawn(0.36), missing = spawn(0.36);
  for (let i = 0; i < 6; i++) {
    stepRole(human, { forward: 1 }, 1);
    stepRole(missing, { forward: 1 }, 1, 'unknown');
    stepRole(box, { forward: 1 }, 1, 'crate');
  }
  assert.deepEqual(human, missing);
  assert.equal(human.ladderId, 1);
  assert.equal(box.ladderId, 0);
  assert.ok(box.y < 0.01);
  stepRole(human, { forward: 1, crouch: true }, 1, 'crate');
  assert.equal(human.ladderId, 0);
  assert.equal(human.height, crate.height);
  assert.equal(human.crouch, false);
});

test('blocked transformations leave form, eye, rewind revision and audience unchanged', () => {
  arena([0, 1.9, -2, 6, 2, 4], [2, 1, 3, 2, 2, 1]);
  const m = new Room('HULL01', { mode: 'pve', map: { spawns: [spawn()] } }).match;
  m.link('1', true);
  const a = m.actors.get('1');
  a.body = spawn();
  a.body.ladderId = 1;
  assert.equal(m.setEntityView(a.id, { form: 'crate' }), false);
  a.body.ladderId = 0;
  assert.equal(m.setEntityView(a.id, { form: 'crate' }), true);
  assert.equal(a.body.height, crate.height);
  assert.ok(eyePosition({ ...a.body, form: a.form }).y < a.body.y + crate.height);
  const { key } = m.entityViews.scope(null);
  a.body.z = -1;
  assert.equal(m.setEntityView(a.id, {}), false);
  assert.equal(m.entityViews.scope(null).key, key);
  assert.equal(a.form, 'crate');
  assert.equal(a.formRevision, 1);
  assert.equal(a.body.height, crate.height);
  a.body.z = 2;
  assert.equal(m.setEntityView(a.id, {}), true);
  assert.equal(a.body.height, STAND_HEIGHT);
  assert.equal(a.formRevision, 2);
  Object.assign(a.body, { x: 0.69, z: 3 });
  assert.equal(m.setEntityView(a.id, { form: 'crate' }), false);
  assert.equal(a.form, null);
});

test('box corners separate along the shallow axis without moving a player above the box', () => {
  arena();
  const box = { form: 'crate', body: { ...spawn(0), height: crate.height } };
  const human = { body: { ...spawn(0.5), x: 0.59 } };
  separateActors([human, box]);
  assert.ok(Math.abs(human.body.x - box.body.x - 0.62) < 1e-6);
  assert.equal(human.body.z, 0.5);
  Object.assign(human.body, { x: 0, y: 1, z: 0 });
  separateActors([box, human]);
  assert.equal(human.body.x, 0);
});
