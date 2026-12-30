import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { DamageableObjective, inObjectiveZone } from '../server/engine/objectives.js';
import { PveMatch } from '../server/pve/match.js';
import { pyramid } from '../server/pve/pyramid.js';
import { loadMap } from '../server/infection/maps.js';
import { createPlayerState } from '../shared/physics.js';
import { tickRate } from '../shared/arena.js';

const point = { x: 0, y: 0, z: 0, maxHp: 10 };
const attack = { range: 2, height: 0.4, damage: 4, intervalSeconds: 1 };
const clear = { clearLine: () => true };

test('Objective zones include the 3D perimeter but require strict clearance for holding', () => {
  assert.ok(inObjectiveZone({ x: 3, y: 4, z: 0 }, point, 5));
  assert.ok(!inObjectiveZone({ x: 3, y: 4, z: 0.01 }, point, 5));
  assert.ok(!inObjectiveZone({ x: 1.8, y: 0, z: 0 }, point, 2, 0.2));
  assert.ok(inObjectiveZone({ x: 1.79, y: 0, z: 0 }, point, 2, 0.2));
  assert.ok(!inObjectiveZone(point, point, Infinity));
  assert.ok(!inObjectiveZone(point, point, 2, -1));
});

test('Objective tuning, mutable health and public snapshots have independent lifetimes', () => {
  const spec = { ...point, secret: true }, settings = { ...attack };
  const a = new DamageableObjective(spec, settings), b = new DamageableObjective(spec, settings);
  spec.x = 42;
  settings.damage = 7;
  const before = a.snapshot();
  assert.deepEqual(before, { ...point, hp: 10 });
  assert.deepEqual(a.strike(clear, { body: point }, 0), { damage: 4, destroyed: false });
  assert.equal(before.hp, 10);
  before.x = -3;
  assert.deepEqual(a.snapshot(), { ...point, hp: 6 });
  assert.deepEqual(b.snapshot(), { ...point, hp: 10 });
  assert.ok(Object.isFrozen(a.attack));
  assert.throws(() => new DamageableObjective({ ...point, maxHp: 0 }, attack));
  assert.throws(() => new DamageableObjective(point, { ...attack, intervalSeconds: NaN }));
});

test('Only the hit that exhausts the remaining health reports destruction', () => {
  const target = new DamageableObjective(point, attack);
  for (const amount of [0, -1, NaN, Infinity, '4']) assert.equal(target.damage(amount), null);
  assert.deepEqual(target.damage(7), { damage: 7, destroyed: false });
  assert.deepEqual(target.damage(100), { damage: 3, destroyed: true });
  assert.equal(target.damage(1), null);
  assert.equal(target.hp, 0);
});

test('Strikes require a clear base ray, respect each attacker’s deadline and stop on destruction', () => {
  const target = new DamageableObjective(point, attack);
  const a = { body: { x: 2, y: 0.01, z: 0 } }, b = { body: point };
  assert.equal(target.strike(clear, a, 0), null);
  a.body.y = 0;
  const blocked = { clearLine(from, to) {
    assert.deepEqual(from, { x: 2, y: 0.4, z: 0 });
    assert.deepEqual(to, { x: 0, y: 0.4, z: 0 });
    return false;
  } };
  assert.ok(!target.inReach(blocked, a.body));
  assert.equal(target.strike(blocked, a, 0), null);
  assert.equal(a.nextStrike, undefined);
  assert.deepEqual(target.strike(clear, a, 0), { damage: 4, destroyed: false });
  assert.equal(a.nextStrike, 1);
  assert.ok(target.inReach(clear, a.body));
  assert.equal(target.strike(clear, a, 0.999), null);
  assert.equal(target.strike(clear, b, 0).damage, 4);
  assert.deepEqual(target.strike(clear, a, 1), { damage: 2, destroyed: true });
  assert.equal(target.strike(clear, b, 1), null);
  assert.equal(b.nextStrike, 1);
});

test('Pyramid resolves two simultaneous attackers once and preserves the objective wire shape', async () => {
  const map = await loadMap('pyramid', fileURLToPath(new URL('../resources/infection/', import.meta.url)));
  const m = new PveMatch({ map }), other = new PveMatch({ map });
  m.link('1', true);
  const initial = m.snapshot().pve.objective;
  assert.equal(JSON.stringify(initial), '{"x":-3,"y":0,"z":-6,"maxHp":100,"hp":100}');
  m.state.deadline = 1 / tickRate;
  m.pending = 2;
  m.objective.hp = 1;
  for (const x of [-3.5, -2.5]) {
    m.spawnEnemy(0);
    const a = [...m.actors.values()].at(-1);
    a.body = createPlayerState({ x, y: 0.02, z: -7 });
  }
  m.step();
  m.step();
  assert.equal(m.reason, 'objective');
  assert.equal(m.events.filter(e => e.kind === 'result').length, 1);
  assert.equal([...m.actors.values()].filter(a => a.nextStrike).length, 1);
  assert.deepEqual(m.snapshot().pve.objective, { ...pyramid.objective, hp: 0 });
  assert.equal(initial.hp, 100);
  assert.deepEqual(other.snapshot().pve.objective, initial);
});
