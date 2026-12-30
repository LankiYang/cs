import test from 'node:test';
import assert from 'node:assert/strict';
import { entityForm } from '../shared/entity-forms.js';
import { createPlayerState, STAND_HEIGHT, CROUCH_HEIGHT } from '../shared/physics.js';
import { initArenaPhysics, stepRole } from '../shared/infection-physics.js';
import { overlapsProp } from '../shared/prop-collision.js';
import { MovementPrediction } from '../client/movement-prediction.js';
import { separateActors } from '../server/engine/actor-physics.js';

const crate = entityForm('crate');
const box = (x = 0, y = 0, z = 0) => Object.freeze({ id: 'box', form: 'crate', x, y, z });
const props = Object.freeze([box()]);
const arena = (...walls) => initArenaPhysics({
  key: 'props', boxes: [[0, -0.5, 0, 40, 1, 40], ...walls], ladders: [],
});
const spawn = (x = 0, y = 0.0001, z = 0) => createPlayerState({ x, y, z });
function advance(p, ticks, input = {}, form = null, scene = props) {
  for (let i = 0; i < ticks; i++) {
    stepRole(p, input, 1, form, scene);
    assert.equal(overlapsProp(p, p.height, entityForm(form), scene), false);
  }
}
const close = (a, b) => assert.ok(Math.abs(a - b) < 0.0002, a + ' vs ' + b);

test('placement uses exact shape bounds and permits flush faces', () => {
  const p = spawn(0.62);
  assert.equal(overlapsProp(p, STAND_HEIGHT, null, props), false);
  assert.equal(overlapsProp(p, STAND_HEIGHT, crate, props), true);
  assert.equal(overlapsProp(spawn(0, 0.8), STAND_HEIGHT, crate, props), false);
  assert.equal(overlapsProp(spawn(0, 0), STAND_HEIGHT, crate, [box(0, 0.8)]), false);
});

test('walking and sliding stop against props and map corners for both hulls', () => {
  arena([1.4, 1, 0, 2, 2, 10]);
  for (const form of [null, 'crate']) {
    const p = spawn(-0.5, 0.0001, 2);
    advance(p, 30, { forward: 1 }, form);
    advance(p, 15, { forward: 1, right: 1 }, form);
    close(p.z, form ? 0.64 : 0.62);
    close(p.x, form ? 0.08 : 0.1);
    assert.ok(p.grounded);
  }
});

test('fall onto stacked crates, walk over the seam and fall off the edge', () => {
  arena();
  const scene = [box(), box(0, 0.8), box(0.64, 0.8)];
  for (const form of [null, 'crate']) {
    const p = spawn(0, 4);
    advance(p, 40, {}, form, scene);
    close(p.y, 1.6);
    assert.ok(p.grounded && p.vy === 0);
    advance(p, 6, { right: 1 }, form, scene);
    assert.ok(p.x > 0.62 && p.grounded);
    advance(p, 30, { right: 1 }, form, scene);
    close(p.y, 0);
    assert.ok(p.grounded);
  }
});

test('jump hits underside at stance height and standing requires headroom', () => {
  arena();
  for (const form of [null, 'crate']) {
    const p = spawn();
    const height = form ? crate.height : STAND_HEIGHT;
    const scene = [box(0, height + 0.35)];
    advance(p, 2, {}, form, scene);
    advance(p, 2, { jump: true }, form, scene);
    assert.ok(p.y > 0.33 && p.vy <= 0 && !p.grounded);
    advance(p, 25, {}, form, scene);
    close(p.y, 0);
  }
  const p = spawn();
  advance(p, 3, { crouch: true }, null, [box(0, 1.3)]);
  advance(p, 2, {}, null, [box(0, 1.3)]);
  assert.equal(p.height, CROUCH_HEIGHT);
  advance(p, 1, {}, null, []);
  assert.equal(p.height, STAND_HEIGHT);
});

test('unacknowledged movement replays against the latest authoritative props', () => {
  arena();
  let scene = [];
  const p = spawn(0, 0.0001, 1), start = { ...p };
  const prediction = new MovementPrediction((body, move) => stepRole(body, move, 1, null, scene));
  prediction.reset(p);
  for (let i = 0; i < 7; i++) prediction.step(p, { forward: 1 });
  assert.ok(p.z < 0.62);
  scene = props;
  prediction.reconcile(p, { movementAck: 0, movementState: start });
  close(p.z, 0.62);
  advance(start, 7, { forward: 1 });
  assert.deepEqual(p, start);
});

test('separation leaves disguises in place and cannot shove players into scenery', () => {
  arena();
  const player = { id: 'player', body: spawn(0.5) };
  const disguised = { id: 'box', body: { ...spawn(), height: crate.height }, form: 'crate' };
  separateActors([disguised, player], props);
  close(disguised.body.x, 0);
  close(player.body.x, 0.62);
  separateActors([player, { id: 'other', body: spawn(1.15) }], props);
  close(player.body.x, 0.62);
});

test('support follows a moving prop even when the snapshot reuses its object', () => {
  arena();
  const scene = [{ ...box() }];
  const p = spawn(0, 0.8);
  advance(p, 5, {}, null, scene);
  assert.ok(p.grounded);
  scene[0].x = 4;
  advance(p, 1, {}, null, scene);
  assert.ok(!p.grounded && p.y < 0.8);
  advance(p, 20, {}, null, scene);
  close(p.y, 0);
});
