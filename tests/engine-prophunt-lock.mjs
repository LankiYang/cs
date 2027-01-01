import assert from 'node:assert/strict';
import test from 'node:test';
import { MovementPrediction } from '../client/movement-prediction.js';
import { loadMap } from '../server/infection/maps.js';
import { PropHuntMatch } from '../server/prophunt/match.js';
import { stepRole } from '../shared/arena-physics.js';
import { tickRate } from '../shared/arena.js';
import { matchModes } from '../shared/match-modes.js';
import { unpackMovementState } from '../shared/movement-commands.js';
import { huntRules } from '../shared/prophunt.js';

const map = await loadMap('depot');
const { hideSeconds } = matchModes.modes.prophunt;
const position = b => [b.x, b.y, b.z];
const velocity = b => [b.vx, b.vy, b.vz];

function room() {
  const match = new PropHuntMatch({ map });
  for (const id of match.playerIds) match.link(id, true);
  const a = match.actors.get('1');
  Object.assign(a.body, { x: 0, y: .0001, z: 1, grounded: true });
  function send(keys = {}) {
    assert.ok(match.input(a.id, { seq: a.lastSeq + 1, round: match.round, life: a.state.life, ...keys }));
  }
  function step(keys) {
    send(keys);
    match.step();
  }
  return { match, a, send, step };
}

test('locking while running consumes held inputs, including slow movement, until another explicit tap', () => {
  const { a, send, step, match } = room();
  step({ right: 1 });
  assert.ok(a.body.vx > 0);
  const spot = position(a.body);
  const held = { use: true, jump: true, walk: true, forward: 1, right: 1 };
  step(held);
  for (let n = 0; n < 18; n++) match.step(); // movement packets time out during a held key
  step({ ...held, yaw: 1.1, pitch: .5 });
  assert.ok(match.personal(a.id).frozen);
  assert.deepEqual(position(a.body), spot);
  assert.deepEqual(velocity(a.body), [0, 0, 0]);
  assert.equal(a.body.yaw, 1.1);
  assert.equal(a.body.pitch, .5);
  step({ forward: 1, jump: true });
  send({ use: true, jump: true });
  step({ right: 1, jump: true }); // press and release within a single tick
  assert.equal(a.anchored, false);
  assert.ok(a.body.x > spot[0] && a.body.grounded);
  assert.equal(a.body.jumpBufferRemaining, 0);
  for (let n = 0; n < 4 * tickRate; n++) match.step();
  assert.equal(a.anchored, false);
});

for (const rising of [true, false]) {
  test('air lock stops ' + (rising ? 'ascent' : 'descent') + ' on both simulation and owner prediction', () => {
    const { a, step, match } = room();
    step({ jump: true, right: 1 });
    for (let n = 0; n < (rising ? 3 : 14); n++) step();
    assert.equal(a.body.grounded, false);
    assert.equal(a.body.vy > 0, rising);
    const spot = position(a.body);
    step({ use: true, forward: 1 });
    const view = match.personal(a.id);
    assert.ok(view.frozen);
    const p = unpackMovementState(view.move);
    const prediction = new MovementPrediction((b, i) => stepRole(b, i, 1, a.form, [], view.frozen), 1 / tickRate);
    prediction.reset(p);
    const predictedSpot = position(p);
    for (let i = 0; i < tickRate; i++) {
      const keys = { forward: 1, jump: true, walk: true, yaw: .3 };
      step(keys);
      prediction.step(p, keys);
    }
    assert.deepEqual(position(p), predictedSpot);
    assert.deepEqual(position(a.body), spot);
    assert.deepEqual(velocity(a.body), [0, 0, 0]);
    assert.equal(a.body.grounded, false);
    step({ use: true });
    assert.ok(a.body.y < spot[1] && a.body.vy < 0);
    for (let n = 0; n < tickRate; n++) match.step();
    assert.ok(a.body.grounded);
  });
}

test('release, impacts, alias changes and reconnection preserve locks until elimination', () => {
  const { match, a, step } = room();
  const h = match.actors.get('2');
  step({ use: true });
  const spot = position(a.body);
  match.frames = hideSeconds * tickRate - 1;
  step({ right: 1 });
  assert.equal(h.anchored, false);
  assert.ok(a.anchored);
  Object.assign(h.body, a.body, { height: h.body.height, x: a.body.x + .2 });
  match.step();
  assert.ok(h.body.x > a.body.x + .2);
  const hit = damage => match.resolve(match.state.time, [{
    round: match.round, type: 'shot', id: h.id, life: h.state.life,
    target: a.id, targetLife: a.state.life, damage, impulse: 2,
  }]);
  const hp = a.state.hp;
  hit(1);
  assert.equal(a.state.hp, hp - 1);
  assert.deepEqual(velocity(a.body), [0, 0, 0]);
  match.link(a.id, false);
  match.step();
  match.link(a.id, true);
  match.frames = huntRules.switchAt * tickRate - 1;
  match.step();
  assert.ok(match.personal(a.id).frozen);
  assert.deepEqual(position(a.body), spot);
  hit(1000);
  assert.equal(a.state.status, 'out');
  assert.equal(match.personal(a.id).frozen, false);
});

test('a bot taking over an airborne disguise does not inherit a permanent lock', () => {
  const { match, a, step } = room();
  step({ jump: true });
  step({ use: true });
  const y = a.body.y;
  assert.ok(a.anchored);
  match.release(a.id);
  match.step();
  assert.ok(a.bot && !a.anchored && a.body.y < y);
});
