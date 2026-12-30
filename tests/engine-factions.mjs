import test from 'node:test';
import assert from 'node:assert/strict';
import { createFactions, defaultFactions } from '../server/engine/factions.js';
import { createMapLoader } from '../server/engine/arena-maps.js';
import { combat } from '../server/engine/arena-combat.js';
import { defenses } from '../server/infection/bots.js';
import { InfectionMatch } from '../server/infection/match.js';
import { PveMatch } from '../server/pve/match.js';
import { createPlayerState } from '../shared/physics.js';
import { meleeProfiles } from '../shared/arena.js';

const map = await createMapLoader({
  yard: {
    center: [0, 0], boxes: [[0, -0.5, 0, 60, 1, 60], [2.5, 1.5, 0, 1, 3, 4]],
    points: [[5, 0, 0], [0, 0, -10]],
  },
}, 2)('yard');
const body = (x, z) => createPlayerState({ x, y: 0.015, z, yaw: 0 });
const hit = (a, t, type = 'shot') => ({
  id: a.id, life: a.state.life, target: t.id, targetLife: t.state.life, round: 1, type, damage: 10,
});

function fixture() {
  const ids = ['red', 'gold', 'observer', 'blue'];
  const factions = createFactions({
    factionOf: state => ids[state.id - 1], fallback: 'neutral',
    relations: [['red', 'gold', 'ally'], ['red', 'blue', 'hostile'], ['red', 'green', 'hostile']],
  });
  const m = new PveMatch({ map, factions });
  for (const id of m.playerIds) m.link(id, true);
  const actors = [...m.actors.values()];
  actors.forEach((a, i) => { a.body = body(0, -i); });
  m.state.phase = 'active';
  return { ids, m, actors };
}

test('symmetric relations are isolated from input mutation, missing factions and other rooms', () => {
  const pairs = [['human', 'infected', 'neutral'], ['human', 'rescue', 'ally']];
  const rules = createFactions({ relations: pairs });
  pairs[0][2] = 'hostile';
  assert.equal(rules.relation('infected', 'human'), 'neutral');
  assert.equal(rules.relation('rescue', 'human'), 'ally');
  assert.equal(rules.relation('rescue', 'infected'), 'hostile');
  assert.equal(rules.relation('rescue', 'rescue'), 'ally');
  assert.equal(rules.relation(null, 'human'), 'neutral');
  assert.equal(defaultFactions.relation('infected', 'human'), 'hostile');
  for (const relations of [[['x', 'x', 'hostile']], [['x', 'y', 'bad']], [['x', 'y', 'ally'], ['y', 'x', 'neutral']]])
    assert.throws(() => createFactions({ relations }), /faction/);
  const first = fixture(), other = fixture();
  first.ids[3] = 'observer';
  for (const { m, actors: [a, ally, neutral, enemy] } of [first, other]) {
    m.resolve(1, [hit(a, ally), hit(a, neutral), hit(a, enemy)]);
    assert.deepEqual([ally.state.hp, neutral.state.hp, enemy.state.hp], [100, 100, m === first.m ? 100 : 90]);
    assert.ok(!JSON.stringify(m.snapshot()).includes('observer'));
  }
});

test('PvE resolves hostile actions by current membership and weapon capability, independent of controller', () => {
  const m = new PveMatch({ map });
  m.link('1', true);
  m.link('2', true);
  m.spawnEnemy(0);
  m.state.phase = 'active';
  const [a, b] = m.actors.values(), enemy = [...m.actors.values()].at(-1);
  a.bot = true;
  const hp = enemy.state.hp;
  m.resolve(1, [hit(a, b), hit(a, enemy, 'claw'), hit(a, enemy), hit(enemy, a), hit(enemy, a, 'claw')]);
  assert.deepEqual([a.state.hp, b.state.hp, enemy.state.hp], [88, 100, hp - 10]);
});

test('rewind and melee skip neutral and allied bodies even when all four actors use one role', () => {
  const { m, ids, actors: [a, , , enemy] } = fixture();
  m.frames = 27;
  const viewTime = m.recordPoses();
  enemy.body.x = 1;
  const fire = () => {
    const hits = [];
    Object.assign(a, { ready: 0, now: 1, random: () => 0, input: { fire: true, viewTime } });
    combat(a, [...m.actors.values()], (_, t) => hits.push(t.id), () => {}, null, m.poseHistory, null, m.factions);
    return hits;
  };
  assert.deepEqual(fire(), [enemy.id]);
  ids[3] = 'green'; // Still hostile, but a previous faction's geometry cannot be rewound.
  assert.deepEqual(fire(), []);
  enemy.body = body(0, -1.8);
  ids[3] = 'gold';
  assert.deepEqual(fire(), []);
  ids[3] = 'blue';
  a.kit.slot = 2;
  a.pending = { at: 0.9, profile: meleeProfiles.blade[0] };
  a.ready = 2;
  a.input = {};
  const melee = [];
  combat(a, [...m.actors.values()], (_, t) => melee.push(t.id), () => {}, null, null, null, m.factions);
  assert.deepEqual(melee, [enemy.id]);
});

test('returning to an earlier faction cannot restore its old hit geometry', () => {
  for (const capture of [true, false]) {
    const { m, ids, actors: [a, , , enemy] } = fixture();
    m.frames = 24;
    const viewTime = m.recordPoses();
    enemy.body.x = 1;
    ids[3] = 'observer';
    m.frames++;
    if (capture) m.recordPoses();
    else m.simulate(25 / 30);
    ids[3] = 'blue';
    m.frames++;
    m.recordPoses();
    Object.assign(a, { ready: 0, now: 1, random: () => 0, input: { fire: true, viewTime } });
    const hits = [];
    combat(a, [...m.actors.values()], (_, t) => hits.push(t.id), () => {}, null, m.poseHistory, null, m.factions);
    assert.deepEqual(hits, []);
  }
});

test('a shooter switching sides cannot claim a hit from a friendly frame', () => {
  const { m, ids, actors: [a, , , enemy] } = fixture();
  ids[0] = 'blue';
  m.frames = 24;
  const viewTime = m.recordPoses();
  ids[0] = 'red';
  enemy.body.x = 1;
  m.nextSpawn = 60;
  m.state.deadline = 75;
  a.random = () => 0;
  assert.ok(m.input(a.id, { round: 1, life: a.state.life, seq: 1, fire: true, yaw: 0, pitch: 0 }, viewTime));
  m.step();
  assert.ok(m.events.some(e => e.kind === 'shot'));
  assert.equal(enemy.state.hp, 100);
});

test('a bot-controlled defender keeps its seat when an attacker changes sides', () => {
  const ids = ['red', 'red', 'red', 'red', 'blue', 'blue'];
  const factions = createFactions({ factionOf: p => ids[p.id - 1], fallback: 'neutral',
    relations: [['red', 'blue', 'hostile']] });
  const m = new PveMatch({ map, factions });
  m.link('1', true);
  m.link('2', true);
  const guard = m.actors.get('2');
  guard.bot = true;
  m.state.phase = 'active';
  m.pending = 2;
  m.spawnEnemy(0);
  m.spawnEnemy(0);
  ids[4] = 'red';
  m.step();
  assert.equal(m.remaining, 1);
  assert.equal(m.wave, 1);
  assert.equal(m.actors.get('2'), guard);
  assert.ok(!m.actors.has('5'));
  m.link('2', false);
  m.link('2', true);
  assert.equal(guard.state.disconnectedAt, null);
});

test('non-hostile wave actors cannot damage the objective or hold up the next wave', () => {
  for (const relation of ['neutral', 'ally']) {
    const factions = createFactions({ relations: [['human', 'infected', relation]] });
    const m = new PveMatch({ map, factions });
    m.link('1', true);
    m.state.phase = 'active';
    m.pending = 1;
    m.spawnEnemy(0);
    m.objective.hp = 4;
    const enemy = [...m.actors.values()].at(-1);
    enemy.body = body(m.objective.x, m.objective.z - 1);
    m.step();
    assert.equal(m.objective.hp, 4);
    assert.equal(m.wave, 2);
    assert.ok(!m.actors.has(enemy.id));
    assert.equal(m.actors.get('1').state.score, 0);
  }
});

test('explosion checks both current memberships at detonation, including a same-life switch', () => {
  const { m, ids, actors: [a, ally] } = fixture();
  a.input = { throw: true };
  combat(a, [], () => {}, () => {}, m.utility.simulation, null, null, m.factions);
  const g = m.grenades[0];
  assert.equal(g.team, 'red');
  Object.assign(g, { resting: true, x: 0, y: 1, z: -1, detonateAt: 0 });
  ids[0] = 'blue';
  ids[1] = 'red';
  const hits = [];
  m.utility.step(1 / 30, m.actors, (_, t) => hits.push(t.id));
  assert.deepEqual(hits, [ally.id]);
});

test('respawns count every occupied space but only hostile sightlines', () => {
  const { m, ids, actors: [a, b, c, d] } = fixture();
  c.state.status = d.state.status = 'out';
  b.body = body(0, 0);
  for (const [id, x] of [['blue', 5], ['gold', 0], ['observer', 0]]) {
    ids[1] = id;
    m.relocate(a);
    assert.equal(a.body.x, x);
  }
  b.body = body(0, -10);
  m.relocate(a);
  assert.equal(a.body.x, 5);
});

test('infection checks the authoritative role after each command in the same tick', () => {
  const factions = createFactions({ factionOf: (_, spec) => spec.base, fallback: 'neutral',
    relations: [['alpha', 'scout', 'hostile'], ['carrier', 'scout', 'ally']] });
  const m = new InfectionMatch({ map, count: 4, factions });
  m.resolve(15, []);
  const actors = [...m.actors.values()], alpha = actors.find(a => a.spec.claw);
  const [a, b] = actors.filter(a => a.kit);
  m.resolve(16, [hit(alpha, a, 'claw'), hit(a, alpha),
    { ...hit(b, a), targetLife: a.state.life + 1 }, { ...hit(a, b, 'claw'), life: a.state.life + 1 }]);
  assert.equal(a.spec.base, 'carrier');
  assert.equal(a.state.hp, a.state.maxHp);
  assert.equal(alpha.state.hp, alpha.state.maxHp);
  assert.equal(b.spec.base, 'scout');
  assert.equal(alpha.state.score, 2);
});

test('a neutral switch cancels a bot wind-up and pursuit before the next scheduled think', () => {
  let neutral = false;
  const factions = createFactions({ factionOf: (_, spec) => neutral ? null : spec.team });
  const m = new InfectionMatch({ map, count: 4, factions });
  m.resolve(15, []);
  const actors = [...m.actors.values()], alpha = actors.find(a => a.spec.claw);
  actors.filter(a => a.kit).forEach((a, i) => { a.body = body(0, -1 - i); a.bot = false; });
  alpha.body = body(0, 0);
  alpha.ready = 0;
  m.simulate(15);
  assert.ok(alpha.pending && alpha.botTarget);
  neutral = true;
  m.simulate(15 + 1 / 30);
  assert.ok(!alpha.pending && !alpha.botTarget && !alpha.focus && !alpha.input.fire);
});

test('only allies coordinate movement and only enemies cause a defensive retreat', () => {
  const { m, ids, actors: [a, b, c, d] } = fixture();
  a.bot = b.bot = true;
  a.body.grounded = true;
  b.body.z = -0.6;
  m.group.capture([a, b]);
  const steer = () => {
    a.input = { forward: 1, right: 0, yaw: 0 };
    m.group.steer(a, m.world, body(0, -8));
    return a.input.right;
  };
  assert.notEqual(steer(), 0);
  ids[1] = 'observer';
  assert.equal(steer(), 0);

  const post = { slots: [a.body, b.body] };
  const plan = defenses({ posts: [post], nearest: p => p, dist: () => 0 }, 1, m.world, m.factions);
  d.spec = { ...d.spec, claw: [1, 2] };
  d.kit = null;
  d.body.z = -1;
  a.order = { post, slot: a.body };
  b.order = { post, slot: b.body };
  plan.update([a, b, c, d], 1);
  assert.equal(a.retreatUntil, 5);
  assert.equal(b.order.post, post);
  assert.ok(!b.retreatUntil);
});
