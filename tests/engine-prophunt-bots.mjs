import test from 'node:test';
import { dustTests } from './fixtures/dust-hunt.mjs';
import assert from 'node:assert/strict';
import { navigation } from '../server/engine/arena-navigation.js';
import { loadDustMap } from '../server/prophunt/dust-map.js';
import { huntBotInput } from '../server/prophunt/bots.js';
import { PropHuntMatch } from '../server/prophunt/match.js';
import { createPlayerState } from '../shared/physics.js';
import { huntForms } from '../shared/entity-forms.js';
import { tickRate } from '../shared/arena.js';
import { matchModes } from '../shared/match-modes.js';
import { huntRules } from '../shared/prophunt.js';

const { hideSeconds, searchSeconds } = matchModes.modes.prophunt;

const map = dustTests.skip ? null : loadDustMap();
const nav = map && navigation(map);
const prop = (id, x, z) => ({ id, x, y: 0, z, form: 'streetJar' });
function hunter() {
  return {
    id: '2', state: { role: 'hunter', life: 1 },
    body: createPlayerState({ x: 34, y: 0.015, z: -40 }), shots: 0,
  };
}
function think(a, items, now, phase = 'active') {
  // The bot receives no player list, damage attribution or scenery registry.
  huntBotInput(a, { world: { items }, now, phase, seed: 27 });
  a.body.yaw = a.input.yaw;
  a.body.pitch = a.input.pitch;
  return a.input;
}

test('Hunters ignore warmup, rear objects and movement behind cover, and stop when sight is lost', () => {
  const a = hunter();
  const rear = prop('rear', 34, -38), front = prop('front', 34, -46);
  for (let i = 0; i < 30; i++) {
    const input = think(a, [front], i / tickRate, 'warmup');
    assert.ok(!input.fire && !input.forward && !input.right);
  }
  for (let i = 30; i < 60; i++) assert.equal(think(a, [rear], i / tickRate).fire, false);
  think(a, [front], 2);
  assert.ok(think(a, [front], 2.5).fire);
  a.shots++;
  const cover = prop('cover', 34, -45);
  for (let i = 0; i < 15; i++) {
    const hidden = { ...front, x: 34 + i * 0.01 };
    assert.equal(think(a, [cover, hidden], 2.54 + i / tickRate).fire, false);
  }
});

test('Visible motion interrupts a routine check regardless of alias or array order', () => {
  function aim(reverse) {
    const a = hunter(), left = prop(reverse ? 'z' : 'a', 33, -44), right = prop(reverse ? 'a' : 'z', 35, -44);
    const view = () => reverse ? [right, left] : [left, right];
    const first = think(a, view(), 0).yaw;
    left.x -= 0.3;
    const second = think(a, view(), 0.21).yaw;
    assert.ok(think(a, view(), 0.42).fire);
    assert.ok(first < 0 && second > 0);
    return [first, second];
  }
  assert.deepEqual(aim(true), aim(false));
});

test('A burst finishes once and an unchanged object is left alone until it moves', () => {
  const a = hunter(), item = prop('opaque', 34, -46);
  for (let i = 0; i < 12 * tickRate; i++) {
    if (think(a, [{ ...item }], i / tickRate).fire) a.shots++;
  }
  assert.equal(a.shots, 4);
  item.x += 0.4;
  think(a, [item], 12.1);
  assert.ok(think(a, [item], 12.4).fire);
});

test('A miss penalty stops the routine burst but movement can trigger another inspection', () => {
  const a = hunter(), item = prop('opaque', 34, -46);
  a.state.hp = 100;
  think(a, [item], 0);
  assert.ok(think(a, [item], 0.5).fire);
  a.shots++;
  a.state.hp -= huntRules.missDamage;
  assert.equal(think(a, [item], 0.54).fire, false);
  assert.equal(think(a, [item], 0.75).fire, false);
  item.x += 0.4;
  think(a, [item], 1);
  assert.ok(think(a, [item], 1.2).fire);
});

test('a blocked hiding route cannot send a bot back to matching scenery at its spawn', () => {
  const a = { id: '2', form: 'clayPot', state: { role: 'hider', life: 1 },
    body: createPlayerState({ x: 0, y: 0, z: 0 }) };
  const world = { items: [{ ...prop('start', 1, 0), form: a.form }, prop('street', 11, 0)] };
  const nav = { nearest: p => p, path: () => [] };
  huntBotInput(a, { world, nav, now: 0, remaining: 30, phase: 'warmup', seed: 42 });
  a.body.x = 20;
  huntBotInput(a, { world, nav, now: 6, remaining: 24, phase: 'warmup', seed: 42 });
  assert.equal(a.hunt.disguise, 'streetJar');
  assert.equal(a.hunt.goal, null);
});

test('Dust II bots hide before release, patrol, and land real weapon hits across both sides', dustTests, () => {
  let decoys = 0, flashes = 0;
  // Cover both fixed test seats and the server's shuffled first round.
  for (const [seed, round, shuffleSeats] of [[1, 1], [1, 2], [42, 1], [42, 2], [1, 1, true]]) {
    const game = new PropHuntMatch({ map, nav, seed, round, shuffleSeats });
    const all = [...game.actors.values()];
    const hunters = all.filter(a => a.state.role === 'hunter'), hiders = all.filter(a => a.state.role === 'hider');
    const starts = new Map(all.map(a => [a, { ...a.body }]));
    const travel = a => Math.hypot(a.body.x - starts.get(a).x, a.body.z - starts.get(a).z);
    for (let i = 1; i < hideSeconds * tickRate; i++) game.step();
    assert.equal(game.state.phase, 'warmup');
    assert.ok(hunters.every(a => !a.shots && !travel(a)));
    assert.ok(hiders.every(a => travel(a) > 2 && Math.hypot(a.body.vx, a.body.vz) < 0.1));
    const walked = new Map(hunters.map(a => [a, 0]));
    let split = false;
    while (!game.state.winner && game.frames < (hideSeconds + searchSeconds) * tickRate) {
      const prior = hiders.map(a => ({ clone: a.clone, flashes: a.flashes }));
      game.step();
      for (const [i, a] of hiders.entries()) {
        if (a.clone && !prior[i].clone) {
          assert.ok(game.sceneProps.isBreakable(a.clone));
          assert.ok(!a.pendingClone);
          decoys++;
        }
        if (a.flashes < prior[i].flashes) {
          assert.ok(hunters.some(h => h.blindUntil > game.state.time));
          flashes++;
        }
      }
      const [left, right] = hunters.map(a => a.body);
      if (game.state.time < hideSeconds + 20 && Math.hypot(left.x - right.x, left.z - right.z) > 25) split = true;
      for (const a of hunters) {
        walked.set(a, walked.get(a) + travel(a));
        starts.set(a, { ...a.body });
      }
    }
    assert.ok(game.state.winner);
    assert.ok(split, 'nearby hunters should cover different streets after release');
    assert.ok(hunters.every(a => a.shots > 0 && walked.get(a) > 25));
    assert.ok(hiders.some(a => a.state.hp === 0));
    assert.ok(hunters.some(a => a.state.score > 0));
  }
  assert.ok(decoys > 0 && flashes > 0, 'bots must actually deploy both abilities in live rounds');
});

test('Dust II hiders reach cover from both spawns and stay still until release', dustTests, () => {
  const forms = new Set();
  for (const seed of [15, 7, 11, 33, 1, 42]) for (const round of [1, 2]) {
    const game = new PropHuntMatch({ map, nav, seed, round });
    const hiders = [...game.actors.values()].filter(a => a.state.role === 'hider');
    const starts = new Map(hiders.map(a => [a, { ...a.body }]));
    const previous = new Map(hiders.map(a => [a, { form: a.form, ready: 0 }]));
    for (let i = 1; i < hideSeconds * tickRate; i++) {
      game.step();
      for (const a of hiders) {
        forms.add(a.form);
        if (i >= (hideSeconds - 5) * tickRate) {
          assert.ok(a.body.grounded);
          assert.ok(!a.input.jump && Math.hypot(a.body.vx, a.body.vz) < 0.1);
        }
        const before = previous.get(a);
        if (before.form === a.form) continue;
        assert.ok(game.state.time >= before.ready, 'form change before cooldown');
        previous.set(a, { form: a.form, ready: a.formReadyAt });
      }
    }
    for (const a of hiders) {
      const b = a.body, start = starts.get(a);
      assert.ok(Math.hypot(b.x - start.x, b.z - start.z) > 5);
      assert.ok(game.sceneProps.items.some(p => Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z) < 3),
        'expected a nearby prop at seed ' + seed + ' seat ' + a.id);
    }
  }
  assert.deepEqual(forms, new Set(huntForms.map(f => f.id)));
});
