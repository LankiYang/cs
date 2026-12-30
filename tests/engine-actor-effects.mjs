import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activateShield, cooldownSeconds, damageHealth, healHealth, immune, push, shielded, speedScale, startLife,
} from '../server/engine/actor-effects.js';

test('Health loss is capped at remaining HP and healing cannot revive an actor', () => {
  const state = { maxHp: 100, hp: 60 };
  for (const invalid of [-1, NaN, Infinity, '5']) {
    assert.equal(damageHealth(state, invalid), 0);
    healHealth(state, invalid);
    assert.equal(state.hp, 60);
  }
  healHealth(state, 80);
  assert.equal(state.hp, 100);
  assert.equal(damageHealth(state, 900), 100);
  assert.equal(damageHealth(state, 25), 0);
  healHealth(state, 75);
  assert.equal(state.hp, 0);
});

test('Protection ends at its deadline and changing life never refunds a spent shield', () => {
  const state = { readyAt: 0, life: 1 };
  assert.ok(activateShield(state, 10, 4, 24));
  assert.ok(shielded(state, 13.99));
  assert.equal(shielded(state, 14), false);
  assert.equal(activateShield(state, 33.99, 4, 24), false);
  assert.ok(activateShield(state, 34, 4, 24));
  startLife(state, 100, 37);
  assert.equal(state.life, 2);
  assert.equal(shielded(state, 35), false);
  assert.ok(immune(state, 36.99));
  assert.equal(immune(state, 37), false);
  assert.equal(cooldownSeconds(state, 57.1), 1);
  assert.equal(cooldownSeconds(state, 58), 0);
  assert.equal(cooldownSeconds(state, 59), 0);
});

test('Ground and air impulses use shield or resistance and respect the horizontal speed cap', () => {
  const actor = {
    body: { x: 1, z: 0, vx: 0, vz: 0, grounded: true },
    spec: { speed: 1, resist: 0.35 },
    state: { level: 3, shieldUntil: 4 },
    slowUntil: 0,
  };
  const source = { x: 0, z: 0 };
  push(actor, source, 1, false, 3);
  assert.ok(Math.abs(actor.body.vx - 0.82) < 1e-10);
  assert.equal(speedScale(actor, 3), (1 - 0.37 * 0.2) * 1.05);
  assert.equal(speedScale(actor, actor.slowUntil), 1.05);
  actor.body.grounded = false;
  actor.body.vx = 0;
  push(actor, source, 1, true, 4);
  assert.equal(actor.body.vx, 1.7 * 0.65);
  assert.equal(actor.slowUntil, 4 + 0.28 * 0.65);
  push(actor, actor.body, 40, false, 4);
  assert.equal(actor.body.vx, 1.7 * 0.65);
  assert.equal(actor.slowUntil, 4 + 0.28 * 0.65);
  push(actor, { x: 0, z: -1 }, 40, true, 5);
  assert.ok(Math.abs(Math.hypot(actor.body.vx, actor.body.vz) - 9) < 1e-10);
});
