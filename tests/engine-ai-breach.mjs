import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { navigation } from '../server/engine/arena-navigation.js';
import { loadMap } from '../server/infection/maps.js';
import { createPlayerState } from '../shared/physics.js';
import { meleeProfiles, tickRate } from '../shared/infection.js';
import { PveMatch } from '../server/pve/match.js';

const map = await loadMap('pyramid', fileURLToPath(new URL('../resources/infection/', import.meta.url)));
const nav = navigation(map);
function fixture(behavior) {
  const m = new PveMatch({ map, nav, seed: 17, behavior });
  m.link('1', true);
  m.state.deadline = 1 / tickRate;
  m.pending = 1;
  const defender = m.actors.get('1');
  defender.body = createPlayerState({ x: 10, y: 0.02, z: -23 });
  m.spawnEnemy(0);
  const bot = [...m.actors.values()].find(a => a.bot);
  function crate(x, z, hp) {
    const id = m.spawnProp({ x, y: 0, z, form: 'crate', hp });
    assert.ok(id, 'legal placement at ' + [x, z]);
    return id;
  }
  // A single north gate, otherwise permanent. A decoy sits directly in
  // the incoming lane, closer than the sealed objective.
  function ring(hp, n = 2, gx = 0, gz = -n) {
    const decoy = crate(-2.5, -13, 1);
    let gate;
    for (let x = -n; x <= n; x++) for (let z = -n; z <= n; z++) {
      if (Math.max(Math.abs(x), Math.abs(z)) !== n) continue;
      const door = x === gx && z === gz;
      if (door && hp === null) continue;
      const id = crate(-3 + x * 0.65, -6 + z * 0.65, door ? hp : undefined);
      if (door) gate = id;
    }
    return { gate, decoy };
  }
  function run(check, seconds = 10) {
    for (let i = 0; i < seconds * tickRate; i++) {
      m.step();
      check();
      if (m.objective.hp < m.objective.maxHp) return true;
    }
    return false;
  }
  return { m, defender, bot, crate, ring, run };
}

test('Pyramid bots bypass breakable rows and use a clear base strike through an open gate', () => {
  for (const open of [true, false]) {
    const { bot, crate, ring, run } = fixture();
    if (open) ring(null);
    else for (let i = -4; i <= 4; i++) crate(-2.42 + 0.66 * i, -17, 1);
    assert.ok(run(() => assert.ok(!bot.input.fire)));
  }
});

test('A sealed objective only costs the blocking crate, with real claw delay and cooldown', () => {
  for (const n of [1, 2]) {
    const { m, bot, ring, run } = fixture();
    const { gate, decoy } = ring(bot.spec.claw[0] + 1, n);
    const swings = [];
    let removed;
    assert.ok(run(() => {
      if (bot.input.fire) assert.equal(bot.input.breach, gate);
      if (bot.pending && swings.at(-1) !== bot.pending) swings.push(bot.pending);
      if (!m.sceneProps.isBreakable(gate)) removed ??= bot.now;
    }));
    assert.equal(swings.length, 2);
    assert.ok(swings[1].at - swings[0].at >= meleeProfiles.claw[0].period);
    assert.ok(removed >= swings[1].at);
    assert.ok(m.sceneProps.isBreakable(decoy));
  }
});

test('Two layers are breached outside-in, never through the first crate', () => {
  const { m, bot, crate, ring, run } = fixture();
  const { gate, decoy } = ring(1);
  assert.ok(m.removeProp(decoy));
  const outer = crate(-3, -7.95, 1);
  for (const i of [-2, -1, 1, 2]) crate(-3 + i * 0.65, -7.95);
  const order = new Set();
  assert.ok(run(() => { if (bot.input.fire) order.add(bot.input.breach); }));
  assert.deepEqual([...order], [outer, gate]);
});

test('Permanent or disguised closures never justify striking unrelated scenery', () => {
  for (const disguise of [false, true]) {
    const { m, bot, defender, ring, run } = fixture();
    ring(disguise ? null : undefined);
    if (disguise) {
      defender.body = createPlayerState({ x: -3, y: 0.02, z: -7.3 });
      assert.ok(m.setEntityView(defender.id, { form: 'crate' }));
    }
    assert.equal(run(() => assert.ok(!bot.input.fire && !bot.botTarget), 6), false);
    assert.equal(defender.state.hp, defender.state.maxHp);
  }
});

test('Removing the gate during wind-up cannot redirect a claw to a defender', () => {
  const { m, bot, defender, ring } = fixture();
  const { gate } = ring(1);
  for (let i = 0; i < 7 * tickRate && !bot.pending; i++) m.step();
  assert.equal(bot.input.breach, gate);
  const { at } = bot.pending;
  assert.ok(m.removeProp(gate));
  defender.body = createPlayerState({ ...bot.body, z: bot.body.z + 1 });
  while (bot.now <= at) m.step();
  assert.equal(defender.state.hp, defender.state.maxHp);
  assert.ok(!bot.pending);
});

test('Each of the 16 possible gates, including corners, permits a clear strike', () => {
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) {
    if (Math.max(Math.abs(x), Math.abs(z)) !== 2) continue;
    const { m, bot, ring, run } = fixture();
    const { gate } = ring(1000, 2, x, z);
    const hit = run(() => {
      if (bot.input.fire) assert.equal(bot.input.breach, gate);
    });
    assert.ok(hit && !m.sceneProps.isBreakable(gate), 'gate at ' + [x, z]);
  }
});

test('A wave with breaching disabled waits for the scene to open', () => {
  const { bot, ring, run } = fixture({ breach: false });
  ring(1);
  assert.equal(run(() => assert.ok(!bot.input.fire)), false);
});
