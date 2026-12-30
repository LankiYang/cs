import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PveMatch } from '../server/pve/match.js';
import { navigation } from '../server/infection/bots.js';
import { loadMap } from '../server/infection/maps.js';
import { combat } from '../server/engine/arena-combat.js';
import { createPlayerState } from '../shared/physics.js';
import { tickRate } from '../shared/infection.js';
import { pyramid } from '../server/pve/pyramid.js';
import { intercept } from '../server/engine/bot-targeting.js';

const map = await loadMap('pyramid', fileURLToPath(new URL('../resources/infection/', import.meta.url)));
const nav = navigation(map);
const body = (x, z) => createPlayerState({ x, y: 0.02, z });
function fixture(behavior) {
  const m = new PveMatch({ map, nav, seed: 197807, behavior });
  m.link('1', true);
  const p = m.actors.get('1');
  p.body = body(0.7, -22.5);
  m.pending = 1;
  m.state.deadline = 1 / tickRate;
  m.spawnEnemy(0);
  const a = [...m.actors.values()].find(t => t.bot);
  return { m, p, a };
}

test('A visible flank defender can be intercepted without extending claw range', () => {
  const { m, a, p } = fixture();
  m.step();
  assert.equal(a.botTarget, p.id);
  assert.ok(!a.input.fire && !a.pending);
  for (let i = 0; i < tickRate && p.state.hp === 100; i++) m.step();
  assert.equal(p.state.hp, 88);
  assert.equal(m.objective.hp, pyramid.objective.maxHp);
});

test('A west lane attacker stops striking a nearby guard after committing to the objective', () => {
  const { m, p, a } = fixture();
  m.state.phase = 'active';
  m.state.deadline = pyramid.waveSeconds;
  m.wave = 3;
  a.spec = { ...a.spec, speed: pyramid.waves[2].speed };
  a.body = body(-14, -10);
  p.body = body(-3.5, -8);
  for (let i = 0; i < tickRate * 5 && !a.nextStrike; i++) m.step();
  assert.ok(a.nextStrike);
  assert.equal(p.state.hp, 88);
  const objective = m.objective.hp;
  for (let i = 0; i < tickRate * 3; i++) m.step();
  assert.ok(m.objective.hp < objective);
  assert.equal(p.state.hp, 88);
});

test('Room tuning disables chase independently of immediate melee and other rooms', () => {
  const { m, a, p } = fixture({ pursuitRange: 0 });
  m.step();
  assert.ok(!a.botTarget);
  assert.equal(fixture().m.behavior.pursuitRange, 4.25);
  p.body = body(-2, -23.5);
  m.step();
  assert.equal(a.botTarget, p.id);
  assert.ok(a.input.fire);
});

test('Threat selection respects identity, reach, hysteresis, expiry and recovery', () => {
  const { m, a, p } = fixture();
  const b = { id: '2', body: body(-2, -22) };
  const hidden = { id: '3', get body() { assert.fail('read hidden position'); } };
  const world = { canIdentify: (_, t) => t !== hidden, clearLine: () => true, blocked: () => false };
  function pick(time, actors = [p, b]) {
    a.now = time;
    return intercept(a, [hidden, ...actors], world, m.objective, m.behavior)?.target;
  }
  assert.equal(pick(0), b);
  p.body = body(-2, -22.1);
  assert.equal(pick(0.1), b);
  p.body = body(-2, -22.5);
  assert.equal(pick(0.2), p);
  assert.equal(pick(1.25), undefined);
  assert.equal(pick(3.7), undefined);
  assert.equal(pick(3.75), p);
  b.body = body(-2, -23.2);
  assert.equal(pick(3.8), b);
  assert.equal(pick(5.1, [p]), undefined);
});

test('Loss of identity or intervening low cover immediately ends pursuit', () => {
  for (const action of ['hidden', 'disguised', 'blocked']) {
    const { m, a, p } = fixture();
    m.step();
    assert.equal(a.botTarget, p.id);
    if (action === 'blocked') assert.ok(m.spawnProp({ form: 'crate', x: -0.65, z: -23.75, y: 0 }));
    else assert.ok(m.setEntityView(p.id, action === 'hidden' ? { visibleTo: () => false } : { form: 'crate' }));
    m.step();
    assert.ok(!a.botTarget && !a.pending && !a.input.fire);
  }
});

test('An enemy already attacking the objective cannot simultaneously claw a defender', () => {
  const { m, p, a } = fixture();
  a.body = body(-3, -7);
  p.body = body(-2, -7);
  for (let i = 0; i < tickRate; i++) m.step();
  assert.equal(m.objective.hp, pyramid.objective.maxHp - pyramid.objectiveAttack.damage);
  assert.equal(p.state.hp, p.state.maxHp);
  assert.ok(!a.pending && !a.botTarget);
});

test('A wind-up cannot transfer damage to a new player, another crate or a disguise', () => {
  const { m, p, a } = fixture();
  const place = () => m.spawnProp({ form: 'crate', x: -2, y: 0, z: -23.9, hp: 5 });
  const original = place();
  assert.ok(original);
  a.body.yaw = Math.PI;
  a.body.pitch = -0.65;
  a.now = 1;
  a.input = { fire: true, breach: original };
  const swing = () => combat(a, [p], (_, victim, type) => { assert.equal(type, 'attack'); assert.equal(victim, null); }, () => {}, null, null, m.sceneProps);
  swing();
  assert.equal(a.pending.breach, original);
  const ready = a.ready;
  assert.ok(m.removeProp(original));
  const replacement = place();
  a.now = a.pending.at;
  swing();
  assert.ok(m.sceneProps.isBreakable(replacement));
  assert.equal(a.ready, ready);
  assert.ok(m.removeProp(replacement));
  p.body = body(-2, -23.9);
  assert.ok(m.setEntityView(p.id, { form: 'crate' }));
  a.now = ready;
  a.input.breach = replacement;
  swing();
  a.now = a.pending.at;
  swing();
  assert.equal(p.state.hp, 100);
});

test('Clients cannot provide directed melee or obstacle target fields', () => {
  const { m, p } = fixture();
  assert.ok(m.input(p.id, { seq: 1, life: p.state.life, round: m.round, fire: true,
    meleeTarget: '5', breach: 'secret' }));
  assert.ok(!('meleeTarget' in p.input) && !('breach' in p.input));
});
