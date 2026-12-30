import test from 'node:test';
import assert from 'node:assert/strict';
import { infectionRoles, meleeProfiles } from '../shared/infection.js';
import { WEAPONS } from '../shared/weapons.js';
import { propContact, tracePropBullet } from '../server/engine/prop-contact.js';
import { combat, infectionUtility, loadout } from '../server/infection/combat.js';

const forward = { x: 0, y: 0, z: -1 };
const origin = { x: 0, y: 0.4, z: 0 };
const box = (z, id = 'secret') => Object.freeze({ id, x: 0, y: 0, z, form: 'crate' });
function scene(...items) {
  return {
    items: Object.freeze(items),
    hits: [],
    damage(id, amount) {
      assert.ok(Number.isFinite(amount) && amount > 0);
      this.hits.push({ id, amount });
      this.items = Object.freeze(this.items.filter(p => p.id !== id));
      return true;
    },
  };
}
function actor(id, z, role = 'carrier') {
  return {
    id, form: 'crate', spec: infectionRoles[role],
    body: { x: 0, y: 0, z, yaw: 0, pitch: 0, grounded: true, height: 0.8 },
    state: { life: 1, status: 'alive', immuneUntil: 0 },
    now: 1, ready: 0, shots: 0, random: () => 0, input: { fire: true },
  };
}
function fire(props, targets, gun = 'ak47') {
  const a = actor(1, 0, 'scout');
  a.kit = loadout(gun);
  const hits = [];
  let shot;
  combat(a, targets, (_, victim) => hits.push(victim.id), (type, id, event) => {
    assert.equal(type, 'shot');
    shot = event;
  }, null, null, props);
  return { hits, shot };
}

test('nearest cover uses the foot-centred hull, range and outward normals', () => {
  const near = box(-2), items = [box(-4, 'far'), near];
  const cast = (point, direction = forward, range = 10) => propContact(items, point, direction, range);
  const hit = cast(origin);
  assert.equal(hit.item, near);
  assert.equal(hit.distance, 1.68);
  assert.deepEqual(hit.normal, { x: 0, y: 0, z: 1 });
  assert.equal(cast(origin, forward, 1.67), null);
  assert.equal(cast({ ...origin, x: 0.321 }), null);
  assert.equal(cast({ ...origin, y: 0.801 }), null);
  assert.equal(cast({ ...origin, z: -2 }).distance, 0);
  assert.equal(cast({ ...origin, z: -2, y: 2 }, { x: 0, y: -1, z: 0 }).normal.y, 1);
  assert.equal(cast({ ...origin, z: -2, x: -2 }, { x: 1, y: 0, z: 0 }).normal.x, -1);
});

test('a transformed actor in front takes one hit, cover shields later actors without exposing its id', () => {
  const near = actor(2, -1), far = actor(3, -4);
  const props = scene(box(-2));
  const { hits, shot } = fire(props, [far, near]);
  assert.deepEqual(hits, [near.id]);
  assert.equal(shot.hitWorld, true);
  assert.equal(shot.end.z, -1.68);
  assert.ok(!JSON.stringify(shot).includes('secret'));
  assert.equal(props.hits.length, 1);
  assert.ok(props.hits[0].amount < WEAPONS.ak47.damage * 0.6);
  assert.deepEqual(fire(props, [far]).hits, [far.id]);
  assert.deepEqual(fire(scene({ ...box(-2), x: 2 }), [far]), fire(null, [far]));
});

test('all pellets stop on the same destructible face and apply damage once', () => {
  const props = scene(box(-3, 'rear'), box(-2));
  const { hits, shot } = fire(props, [actor(2, -5)], 'nova');
  assert.deepEqual(hits, []);
  assert.equal(shot.pellets.length, WEAPONS.nova.pellets);
  assert.ok(shot.pellets.every(p => p.hitWorld && p.end.z === -1.68));
  assert.deepEqual(props.hits.map(h => h.id), ['secret']);
  assert.ok(props.hits[0].amount > WEAPONS.nova.damage);
});

test('map stops, penetration losses and exit segments respect the cover plane', () => {
  const props = scene(box(-2));
  const trace = surfaces => tracePropBullet({
    origin, direction: forward, weapon: WEAPONS.ak47, shooter: { id: 1, team: 'human' },
    players: [], now: 0, surfaces,
  }, props.items, (item, damage) => props.hits.push(damage));
  const entry = { distance: 1, material: 3, normal: { x: 0, y: 0, z: 1 } };
  const exit = { distance: 1.05, material: 3, normal: forward };
  assert.equal(trace([entry]).end.z, -1);
  assert.equal(trace([entry, { ...exit, distance: 1.7 }]).end.z, -1);
  assert.equal(props.hits.length, 0);
  const through = trace([entry, exit]);
  assert.equal(through.end.z, -1.68);
  assert.deepEqual(through.hits, []);
  assert.equal(through.segments.length, 1);
  assert.equal(trace([{ ...entry, distance: 3 }]).end.z, -1.68);
  assert.ok(props.hits[0] < props.hits[1]);
});

test('claw and multi-target blade strikes cannot break cover and hit behind it in one swing', () => {
  for (const [role, kind] of [['carrier', 'claw'], ['scout', 'blade']]) {
    const a = actor(1, 0, role), t = actor(2, -1.8), props = scene(box(-0.9));
    a.input = {};
    a.pending = { at: 1, heavy: true, profile: meleeProfiles[kind][1] };
    combat(a, [t], () => assert.fail('protected'), () => {}, null, null, props);
    assert.deepEqual(props.hits, [{ id: 'secret', amount: a.spec[kind][1] }]);
  }
});

test('grenade sweep contacts cover and HE calculates occlusion before applying destruction', () => {
  const props = scene(box(-1), box(-3, 'rear'));
  let now = 0;
  const utility = infectionUtility(() => now, () => {}, props);
  const sim = utility.simulation;
  const a = actor(1, 0, 'scout'), t = actor(2, -2);
  a.kit = loadout('ak47');
  const actors = new Map([[a.id, a], [t.id, t]]);
  const sweep = sim.sweep(origin, forward, 2);
  assert.ok(Math.abs(sweep.distance - 0.62) < 1e-8);
  assert.equal(sweep.normal.z, 1);
  const hits = [];
  for (let i = 0; i < 2; i++) {
    assert.ok(sim.throwGrenade({ ...a.body, id: 1, lifeId: 1 }, 'hegrenade', a.body));
    Object.assign(sim.projectiles[0], origin, { resting: true });
    now += 1500;
    utility.step(1 / 30, actors, (_, victim) => hits.push(victim.id));
    assert.equal(props.hits.length, i + 1);
    assert.equal(hits.length, i);
  }
  assert.deepEqual(props.hits.map(h => h.id), ['secret', 'rear']);
  assert.deepEqual(hits, [t.id]);
  assert.equal(sim.sweep(origin, forward, 2), null);
});
