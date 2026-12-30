import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { navigation } from '../server/engine/arena-navigation.js';
import { loadMap } from '../server/infection/maps.js';
import { huntBotInput } from '../server/prophunt/bots.js';
import { PropHuntMatch } from '../server/prophunt/match.js';
import { createPlayerState } from '../shared/physics.js';
import { tickRate } from '../shared/arena.js';

const map = await loadMap('pyramid', fileURLToPath(new URL('../resources/infection/', import.meta.url)));
const nav = navigation(map);
const prop = (id, x, z) => ({ id, x, y: 0, z, form: 'templeJar' });
function hunter() {
  return {
    id: '2', state: { role: 'hunter', life: 1 },
    body: createPlayerState({ x: -3, y: 0.015, z: -6 }), shots: 0,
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
  const rear = prop('rear', -3, -4), front = prop('front', -3, -12);
  for (let i = 0; i < 30; i++) {
    const input = think(a, [front], i / tickRate, 'warmup');
    assert.ok(!input.fire && !input.forward && !input.right);
  }
  for (let i = 30; i < 60; i++) assert.equal(think(a, [rear], i / tickRate).fire, false);
  think(a, [front], 2);
  assert.ok(think(a, [front], 2.5).fire);
  a.shots++;
  const cover = prop('cover', -3, -11);
  for (let i = 0; i < 15; i++) {
    const hidden = { ...front, x: -3 + i * 0.01 };
    assert.equal(think(a, [cover, hidden], 2.54 + i / tickRate).fire, false);
  }
});

test('Visible motion interrupts a routine check regardless of alias or array order', () => {
  function aim(reverse) {
    const a = hunter(), left = prop(reverse ? 'z' : 'a', -4, -10), right = prop(reverse ? 'a' : 'z', -2, -10);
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
  const a = hunter(), item = prop('opaque', -3, -12);
  for (let i = 0; i < 12 * tickRate; i++) {
    if (think(a, [{ ...item }], i / tickRate).fire) a.shots++;
  }
  assert.equal(a.shots, 4);
  item.x += 0.4;
  think(a, [item], 12.1);
  assert.ok(think(a, [item], 12.4).fire);
});

test('Pyramid bots hide before release, patrol, and land real weapon hits across both sides', () => {
  for (const seed of [1, 42]) for (const round of [1, 2]) {
    const game = new PropHuntMatch({ map, nav, seed, round });
    const all = [...game.actors.values()];
    const hunters = all.filter(a => a.state.role === 'hunter'), hiders = all.filter(a => a.state.role === 'hider');
    const starts = new Map(all.map(a => [a, { ...a.body }]));
    const travel = a => Math.hypot(a.body.x - starts.get(a).x, a.body.z - starts.get(a).z);
    for (let i = 1; i < 20 * tickRate; i++) game.step();
    assert.equal(game.state.phase, 'warmup');
    assert.ok(hunters.every(a => !a.shots && !travel(a)));
    assert.ok(hiders.every(a => travel(a) > 2 && Math.hypot(a.body.vx, a.body.vz) < 0.1));
    const walked = new Map(hunters.map(a => [a, 0]));
    while (!game.state.winner && game.frames < 110 * tickRate) {
      game.step();
      for (const a of hunters) {
        walked.set(a, walked.get(a) + travel(a));
        starts.set(a, { ...a.body });
      }
    }
    assert.ok(game.state.winner);
    assert.ok(hunters.every(a => a.shots > 0 && walked.get(a) > 25));
    assert.ok(hiders.some(a => a.state.hp === 0));
    assert.ok(hunters.some(a => a.state.score > 0));
  }
});

test('Hiders clear the west ledges, guarded balcony and crate jumps, then change shape at rest', () => {
  const forms = new Set();
  for (const [seed, round, id] of [[15, 2, '4'], [7, 2, '8'], [11, 1, '1'], [33, 2, '8']]) {
    const game = new PropHuntMatch({ map, nav, seed, round });
    const target = game.actors.get(id), start = { ...target.body };
    const hiders = [...game.actors.values()].filter(a => a.state.role === 'hider');
    const previous = new Map(hiders.map(a => [a, { form: a.form, ready: 0 }]));
    let jumps = 0;
    for (let i = 1; i < 20 * tickRate; i++) {
      game.step();
      if (target.input.jump) jumps++;
      for (const a of hiders) {
        const before = previous.get(a);
        if (before.form === a.form) continue;
        assert.ok(game.state.time >= before.ready, 'form change before cooldown');
        previous.set(a, { form: a.form, ready: a.formReadyAt });
      }
      if (i >= 18 * tickRate) {
        assert.ok(target.body.grounded);
        assert.ok(Math.hypot(target.body.vx, target.body.vz) < 0.1);
      }
    }
    const b = target.body;
    assert.ok(jumps < 3, 'repeated jumps at seed ' + seed);
    assert.ok(Math.hypot(b.x - start.x, b.z - start.z) > 5 && Math.abs(b.y) < 0.1);
    for (const a of hiders) forms.add(a.form);
  }
  assert.deepEqual(forms, new Set(['templeJar', 'sunPlinth', 'lotusChest']));
});
