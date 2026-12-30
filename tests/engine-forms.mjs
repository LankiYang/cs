import test from 'node:test';
import assert from 'node:assert/strict';
import { PlayerTimeline } from '../shared/player-timeline.js';
import { infectionRoles, meleeProfiles } from '../shared/infection.js';
import { WEAPONS } from '../shared/weapons.js';
import { rewindShotTargets } from '../server/shot-targets.js';
import { rayHitPlayer } from '../server/player-hit.js';
import { combat, infectionUtility, loadout, shotPose, withinArc } from '../server/infection/combat.js';
import { rayHitActor, traceActorBullet } from '../server/engine/hit-shapes.js';

function target(form = 'crate') {
  return {
    id: 'target', form, formRevision: 0, spec: infectionRoles.carrier,
    state: { life: 1, status: 'alive', immuneUntil: 0 },
    body: { x: 0, y: 0, z: -5, height: 1.8, yaw: 0, pitch: 0, crouch: false },
  };
}
const forward = { x: 0, y: 0, z: -1 };
const origin = (y, x = 0) => ({ x, y, z: 0 });

test('arena form uses the foot-centred box at all stances and angles, including a ray starting inside', () => {
  const a = target();
  Object.assign(a.body, { y: 1.5, crouch: true, yaw: 0.7 });
  const p = shotPose(a);
  const hit = { distance: 4.68, headshot: false };
  assert.deepEqual(rayHitActor(origin(1.5, 0.32), forward, p), hit);
  assert.deepEqual(rayHitActor(origin(2.3), forward, p), hit);
  assert.equal(rayHitActor(origin(1.499), forward, p), null);
  assert.equal(rayHitActor(origin(2.301), forward, p), null);
  assert.equal(rayHitActor(origin(2, 0.321), forward, p), null);
  assert.equal(rayHitActor(origin(2), forward, p, 4.67), null);
  assert.deepEqual(rayHitActor({ x: 0, y: 2, z: -5 }, forward, p), { distance: 0, headshot: false });
});

test('ordinary and unregistered forms retain the exact default player hit volumes', () => {
  for (const form of [null, 'unregistered']) {
    const p = shotPose(target(form));
    assert.equal(p.lifeId, 1);
    assert.ok(!Object.hasOwn(p, 'form'));
    for (const y of [0.05, 0.7, 1.62, 1.95])
      assert.deepEqual(rayHitActor(origin(y), forward, p), rayHitPlayer(origin(y), forward, p));
  }
});

test('form targets respect opaque cover, nearer hits, and the existing penetration order', () => {
  const crate = shotPose(target());
  const player = { ...shotPose(target(null)), id: 'far', z: -8 };
  const trace = (y, surfaces) => traceActorBullet({
    origin: origin(y), direction: forward, shooter: { id: 'shooter', team: 'human' },
    weapon: WEAPONS.ak47, players: [player, crate], now: 1, surfaces,
  });
  assert.deepEqual(trace(0.5, []).hits.map(h => h.playerId), ['target', 'far']);
  assert.deepEqual(trace(1.62, []).hits.map(h => [h.playerId, h.headshot]), [['far', true]]);
  const entry = { distance: 2, normal: { x: 0, y: 0, z: 1 }, material: 3 };
  assert.equal(trace(0.5, [entry]).hits.length, 0);
  const exit = { distance: 2.03, normal: { x: 0, y: 0, z: -1 }, material: 3 };
  const first = trace(0.5, [entry, exit]).hits[0];
  assert.equal(first.playerId, crate.id);
  assert.equal(first.wallbang, true);
  assert.equal(first.headshot, false);
});

function shot(t, pitch, history = new PlayerTimeline(), viewTime = null) {
  const a = {
    id: 'shooter', spec: infectionRoles.scout, state: { life: 2 }, kit: loadout('ak47'),
    body: { ...origin(0), height: 1.8, yaw: 0, pitch, grounded: true },
    now: 1, ready: 0, shots: 0, random: () => 0,
    input: { fire: true, form: 'crate', viewTime },
  };
  const hits = [];
  combat(a, [t], (_, victim, type, details) => hits.push({ victim, type, ...details }), () => {}, null, history);
  return hits;
}

test('authoritative gunfire supports same-form rewind and never rewards hits above the crate', () => {
  const t = target();
  const low = -Math.atan2(1.62 - 0.4, 5);
  assert.equal(shot(t, 0).length, 0);
  assert.equal(shot(target(null), 0)[0].head, true);
  const history = new PlayerTimeline();
  history.push(900, [shotPose(t)]);
  t.body.x = 1;
  history.push(1000, [shotPose(t)]);
  assert.equal(shot(t, low).length, 0);
  const [hit] = shot(t, low, history, 920);
  assert.equal(hit.victim, t);
  assert.equal(hit.type, 'shot');
  assert.equal(hit.head, false);
  assert.ok(hit.damage > 0 && hit.damage <= WEAPONS.ak47.damage);
  assert.equal(t.body.x, 1);
});

test('no positional rewind across transformation, return to the original form, or respawn', () => {
  const history = new PlayerTimeline();
  const t = target(null);
  history.push(850, [shotPose(t)]);
  Object.assign(t, { form: 'crate', formRevision: 1 });
  t.body.x = 1;
  const p = shotPose(t);
  history.push(900, [p]);
  // Interpolation at a transition must not slide the new box through the old body.
  assert.equal(history.sample(875)[0].x, 1);
  assert.equal(rewindShotTargets(history, [p], 850, 1000).players[0], p);
  Object.assign(t, { form: null, formRevision: 2 });
  t.body.x = 2;
  const restored = shotPose(t);
  assert.equal(rewindShotTargets(history, [restored], 850, 1000).players[0], restored);
  assert.equal(shot(t, 0, history, 850).length, 0);
  Object.assign(t, { form: 'crate', formRevision: 3 });
  assert.equal(shot(t, 0, history, 850).length, 0);
  t.formRevision = 1;
  t.state.life++;
  const next = shotPose(t);
  assert.equal(rewindShotTargets(history, [next], 900, 1000).players[0], next);
});

test('melee measures range and swing angle to the box surface without adding a human radius', () => {
  const t = target(), a = target(null);
  Object.assign(a.body, { z: 0, pitch: -0.5 });
  const strike = () => withinArc(a, [t], meleeProfiles.blade[0]);
  t.body.z = -2;
  assert.deepEqual(strike(), [t]);
  t.body.z = -2.1;
  assert.deepEqual(strike(), []);
  t.body.z = -0.7;
  a.body.pitch = 0;
  assert.deepEqual(strike(), []);
  t.form = null;
  assert.deepEqual(strike(), [t]);
});

test('HE range uses distance to the nearest box surface and keeps the humanoid eye rule', () => {
  for (const form of ['crate', null]) {
    let now = 0;
    const utility = infectionUtility(() => now, () => {});
    const t = target(form), a = target(null);
    Object.assign(a, { id: 'owner', spec: infectionRoles.scout, kit: loadout('ak47') });
    assert.ok(utility.simulation.throwGrenade({ ...a.body, id: a.id, team: 'human', lifeId: 1 }, 'hegrenade', a.body));
    Object.assign(utility.simulation.projectiles[0], { x: 0, y: 0.4, z: 2.1, resting: true });
    now = 1500;
    const hits = [];
    utility.step(1 / 30, new Map([[t.id, t], [a.id, a]]), (_, victim) => hits.push(victim));
    assert.deepEqual(hits, form ? [t] : []);
  }
});
