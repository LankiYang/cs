import assert from 'node:assert/strict';
import test from 'node:test';
import { dustTests } from './fixtures/dust-hunt.mjs';
import { arenaMode } from '../server/arena-modes.js';
import { cycleDisguise } from '../server/prophunt/disguise.js';
import { navigation } from '../server/engine/arena-navigation.js';
import { maxSceneProps } from '../server/engine/scene-props.js';
import { disguiseActions } from '../server/prophunt/abilities.js';
import { loadDustMap } from '../server/prophunt/dust-map.js';
import { PropHuntMatch } from '../server/prophunt/match.js';
import { circuit } from '../server/prophunt/bots.js';
import { MAP } from '../shared/map-data.js';
import { entityForm, huntForms } from '../shared/entity-forms.js';
import { createPlayerState, floorHeight, isHullClear, raycastWorld, stepPlayer, supportedFootY } from '../shared/physics.js';

const map = dustTests.skip ? null : loadDustMap();
const nav = map && navigation(map);
const match = (seed, round) => new PropHuntMatch({ map, nav, seed, round, shuffleSeats: true });
const layout = m => m.sceneProps.items.map(p => [p.form, p.x, p.y, p.z]).sort();
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

test('Dust2 mixes cargo clusters and loose items near walls on walkable ground across both rotations', dustTests, () => {
  const axes = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const spawns = Object.values(MAP.spawns).flat();
  const covered = new Set();
  for (let seed = 0; seed < 16; seed++) {
    const first = match(seed, 1), second = match(seed, 2);
    assert.deepEqual(layout(first), layout(match(seed, 1)));
    assert.notDeepEqual(layout(first), layout(second));
    const stock = m => m.sceneProps.items.map(p => p.form).sort();
    assert.notDeepEqual(stock(first), stock(second), 'rotate extra copies between rounds');
    const reused = first.sceneProps.items.filter(p => second.sceneProps.items.some(q => distance(p, q) < .5));
    assert.ok(reused.length < first.sceneProps.items.length / 3, 'change positions as well as forms');
    for (const m of [first, second]) {
      const { items } = m.sceneProps;
      const cells = new Set();
      let loose = 0, clusters = 0, corners = 0;
      for (const p of items) {
        const cell = [Math.floor(p.x / 10), Math.floor(p.z / 10)].join('/');
        cells.add(cell);
        covered.add(cell);
        const { width, depth } = entityForm(p.form);
        const heights = [];
        for (const dx of [-1, 0, 1]) for (const dz of [-1, 0, 1]) {
          const h = floorHeight(p.x + dx * (width / 2 - .001), p.z + dz * (depth / 2 - .001), p.y + .05, .1);
          assert.ok(h !== null && h <= p.y + .0003);
          heights.push(h);
        }
        assert.ok(Math.max(...heights) - Math.min(...heights) <= .04);
        assert.ok(p.y - Math.max(...heights) < .01);
        const origin = { x: p.x, y: p.y + .45, z: p.z };
        assert.ok(axes.some(([x, z]) => raycastWorld(origin, { x, y: 0, z }, 2.15) != null &&
          raycastWorld(origin, { x: -x, y: 0, z: -z }, 2.35) == null));
        if (axes.filter(([x, z]) => raycastWorld(origin, { x, y: 0, z }, 1.65) !== null).length > 1) corners++;
        assert.ok(nav.nearest(p, (_, q) => !m.world.blocked(q, q, .08) &&
          Math.abs(p.y - q.y) < .5 && distance(p, q) < 1.85), 'no walkable approach');
        assert.ok(spawns.every(q => distance(p, q) > 2));
        const neighbours = items.filter(q => p !== q && distance(p, q) < 1.4);
        if (!neighbours.length) loose++;
        if (neighbours.length > 1) clusters++;
      }
      assert.ok(circuit.every(p => !m.world.blocked(p, p, .08)));
      assert.ok(cells.size >= 40, 'spread beyond the old ten districts');
      assert.ok(loose >= 20 && clusters >= 1 && corners >= 4);
      assert.ok(items.filter(p => p.x > 20 && p.z < -60 && p.y > 2).length >= 5);
      assert.ok(items.filter(p => p.x < -30 && p.z < -45).length >= 5);
      assert.ok(items.filter(p => Math.abs(p.x) < 14 && p.z < -30 && p.z > -39).length >= 5);
      assert.ok(items.some(p => p.y < -1.5 && p.z < -45), 'lower CT streets');
      assert.ok(items.some(p => p.x > 33 && p.z < -25), 'long A');
      assert.ok(items.some(p => p.x < -30 && p.z >= -40 && p.z < -17), 'B tunnels');
      assert.ok(items.some(p => p.z > 9 && p.x < 0), 'T approaches');
    }
  }
  assert.ok(covered.size >= 80);
});

test('every Dust2 spawn retains an unobstructed bot route to A, B and mid', dustTests, () => {
  const targets = [{ x: 25, y: 2.5, z: -64 }, { x: -39, y: .18, z: -68 }, { x: -2, y: .05, z: -36 }];
  for (const target of targets) assert.ok(isHullClear(target));
  for (const round of [1, 2]) {
    const m = match(17, round);
    for (const target of targets) for (const spawn of map.spawns) {
      const path = m.nav.path(spawn, target);
      assert.ok(path.length);
      assert.ok(path.every((p, i) => !m.world.blocked(path[i - 1] ?? spawn, p, .08)));
    }
  }
});

test('a cluster cannot seal the rear B alcove or the passage outside long doors', dustTests, () => {
  // A clear spot beside the prop is only useful if a player can walk there.
  for (const [seed, round] of [[5, 1], [59, 2], [90, 2], [214, 1], [240, 1]]) {
    const m = match(seed, round);
    const reachable = new Set([m.nav.nearest(map.spawns[0])]);
    for (const node of reachable) for (const { b } of node.edges) {
      if (!reachable.has(b) && !m.world.blocked(node, b, .08)) reachable.add(b);
    }
    for (const p of m.sceneProps.items) {
      assert.ok(nav.nearest(p, (_, q) => reachable.has(q) &&
        Math.abs(p.y - q.y) < .5 && distance(p, q) < 1.85), 'no route to ' + [p.x, p.z]);
    }
  }
});

test('a blocked Dust2 row uses spare space while preserving all forms and reserved pads', dustTests, () => {
  const baseline = match(17, 1);
  const pad = baseline.sceneProps.items.find(p =>
    baseline.sceneProps.items.filter(q => p !== q && distance(p, q) < 1.4).length > 1);
  class WithReservedPad extends PropHuntMatch {
    get reservedPositions() { return [...super.reservedPositions, pad]; }
  }
  const m = new WithReservedPad({ map, nav, seed: 17, round: 1, shuffleSeats: true });
  const forms = m => m.sceneProps.items.map(p => p.form).sort();
  assert.deepEqual(forms(m), forms(baseline));
  assert.ok(m.sceneProps.items.every(p => distance(p, pad) > 2));
});

test('Dust2 decoys tolerate gentle slopes while untrusted spawn specs cannot relax checks', dustTests, () => {
  const m = match(25, 1);
  m.link('1', true);
  m.step();
  const a = [...m.actors.values()].find(a => a.form);
  const shape = entityForm('oilDrum');
  const base = { x: 11.2, y: 2.46, z: -69.6 };
  // Random scenery can now occupy this exact patch of pavement.
  for (const p of m.sceneProps.items) if (distance(p, base) < 1.2) m.removeProp(p.id);
  base.y = supportedFootY(base, shape.height, shape, 0.15);
  assert.ok(Number.isFinite(base.y));
  assert.equal(m.spawnProp({ ...base, form: shape.id, hp: 1, allowSlope: true }), false);
  a.form = shape.id;
  Object.assign(a.body, base, { height: shape.height, grounded: true });
  a.edges.skill = true;
  disguiseActions(m, a, 0, false);
  assert.ok(a.pendingClone);
  assert.ok(!a.clone);
  a.edges.skill = false;
  a.body.x += 2;
  disguiseActions(m, a, 0.5, false);
  const placed = m.sceneProps.items.find(p => p.id === a.clone);
  assert.equal(placed?.form, shape.id);
  assert.ok(placed.y >= base.y - 0.001 && placed.y <= base.y + 0.01);
  assert.ok(isHullClear(placed, shape.height, shape));
  assert.ok(m.sceneProps.isBreakable(a.clone));
});

test('all six hiders can leave a decoy alongside 90 Dust2 props', dustTests, () => {
  const m = match(5, 1);
  const hiders = [...m.actors.values()].filter(a => a.form);
  assert.equal(hiders.length, 6);
  assert.equal(m.sceneProps.items.length, 90);
  // A different rotation supplies real, walkable positions unused this round.
  const unused = match(5, 2).sceneProps.items.filter(p =>
    m.sceneProps.items.every(q => distance(p, q) > .98));
  for (const a of hiders) {
    const { x, y, z } = unused.find(p => m.sceneProps.placement(
      { ...p, form: a.form, hp: 1 }, m.actors.values(), m.reservedPositions, null, { allowSlope: true }));
    a.pendingClone = { x, y, z, form: a.form, hp: 1 };
    disguiseActions(m, a, 0, false);
    assert.ok(m.sceneProps.isBreakable(a.clone));
  }
  assert.equal(m.sceneProps.items.length, 96);
  assert.equal(m.sceneProps.items.length, maxSceneProps);
});

test('hunters switch pads without blocking the hider camera on both sides', dustTests, () => {
  for (const round of [1, 2]) for (let seed = 0; seed < 16; seed++) {
    const m = match(seed, round);
    m.step();
    const hunters = m.snapshot().players.filter(p => p.role === 'hunter');
    assert.equal(hunters.length, 2);
    assert.ok(hunters.every(p => p.ground));
    const players = [...m.actors.values()];
    const hiders = players.filter(p => p.form);
    for (const a of players.filter(p => !p.form)) {
      for (const hider of hiders) assert.ok(distance(a.body, hider.body) > 30);
      const before = a.start;
      m.applyInput(a, { use: true, seq: 1 });
      assert.notDeepEqual(a.start, before);
      for (const hider of hiders) assert.ok(distance(a.start, hider.body) > 30);
    }
  }
});

test('new room seed cannot cancel the second round Dust2 side swap', dustTests, () => {
  const first = match(12, 1);
  const second = new PropHuntMatch({ map, nav, seed: 13, round: 2, ...arenaMode('prophunt').nextRound(first) });
  assert.equal(second.pads.hunter, first.pads.hider);
  assert.equal(second.pads.hider, first.pads.hunter);
});

test('a bot passing the Dust II start cannot waste a quick tap when another disguise fits', dustTests, () => {
  const m = match(0, 1);
  m.link('1', true);
  const a = m.actors.get('1');
  // Place a passing bot beside the original hull, without depending on bot path timing.
  const bot = [...m.actors.values()].find(p => p.bot && p.form);
  const gap = (entityForm(bot.form).width + entityForm(a.form).width) / 2 + .01;
  Object.assign(bot.body, { x: a.body.x + gap, y: a.body.y, z: a.body.z });
  assert.ok(m.fitsForm(a, entityForm(a.form)));
  const before = a.form;
  const other = huntForms.filter(f => f.hp !== entityForm(before).hp);
  const blocked = other.find(f => !m.fitsForm(a, f));
  assert.ok(blocked && other.some(f => m.fitsForm(a, f)));
  m.roll = () => (other.indexOf(blocked) + .5) / other.length;
  const start = { x: a.body.x, z: a.body.z };
  m.applyInput(a, { seq: 1, reload: true, yaw: a.body.yaw });
  m.applyInput(a, { seq: 2, reload: false, yaw: a.body.yaw });
  m.step();
  assert.notEqual(a.form, before);
  assert.notEqual(a.form, blocked.id);
  assert.equal(a.rerolls, 2);
  assert.ok(distance(a.body, start) < .02);
  assert.ok(isHullClear(a.body, a.body.height, entityForm(a.form)));
  assert.equal(cycleDisguise(m, a, m.state.time), false);
  assert.equal(a.rerolls, 2);
});

test('grounded hiders can change between every pair of disguises on each Dust2 spawn', dustTests, () => {
  const m = match(12, 1);
  // Search draws can directly target every alternative, including the current size.
  m.state.phase = 'active';
  const a = m.actors.get('1');
  for (const other of m.actors.values()) if (a !== other) other.state.status = 'idle';
  for (const pad of map.spawns) for (const [i, from] of huntForms.entries()) {
    const settled = createPlayerState(pad);
    for (let t = 0; t < 30; t++) stepPlayer(settled, {}, 1 / 30, from);
    assert.ok(settled.grounded);
    for (let offset = 1; offset < huntForms.length; offset++) {
      const to = huntForms[(i + offset) % huntForms.length];
      m.entityViews.clear(a);
      a.body = createPlayerState(pad);
      assert.ok(m.setEntityView(a.id, { form: from.id }));
      Object.assign(a.body, settled, { height: from.height });
      a.state.hp = a.state.maxHp = from.hp;
      a.rerolls = 3;
      a.formReadyAt = 0;
      m.roll = () => (offset - .5) / (huntForms.length - 1);
      assert.ok(cycleDisguise(m, a, 4), [pad.x, pad.z, from.id, to.id].join(' '));
      assert.equal(a.form, to.id);
      assert.ok(isHullClear(a.body, to.height, to));
      assert.ok(Math.abs(a.body.y - settled.y) <= .04);
    }
  }
});
