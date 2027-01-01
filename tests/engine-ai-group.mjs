import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PveMatch } from '../server/pve/match.js';
import { pyramid } from '../server/pve/pyramid.js';
import { loadMap } from '../server/infection/maps.js';
import { navigation } from '../server/infection/bots.js';
import { tickRate } from '../shared/infection.js';
import { createPlayerState, PLAYER_RADIUS } from '../shared/physics.js';

const map = await loadMap('pyramid', fileURLToPath(new URL('../resources/', import.meta.url)));
const nav = navigation(map);
function match(coordinate = true) {
  const m = new PveMatch({ map, nav, seed: 1, behavior: { coordinate } });
  m.link('1', true, 'ak47');
  return m;
}

function column(wave, enabled) {
  const m = match(enabled);
  m.state.phase = 'active';
  m.state.deadline = pyramid.waveSeconds;
  m.wave = wave;
  m.pending = pyramid.waves[wave - 1].count;
  const group = [];
  while (m.pending) {
    m.spawnEnemy(0);
    const a = [...m.actors.values()].at(-1);
    const z = -20 - group.length * 0.65;
    a.body = createPlayerState({ x: -2, y: 0.02, z, yaw: Math.atan2(1, z + 6) });
    group.push(a);
  }
  return { m, group };
}

test('Pyramid dense columns spread out and every attacker reaches strike range', t => {
  function run(wave, enabled, rows) {
    const { m, group } = column(wave, enabled);
    for (const [center, z, count] of rows) {
      for (let i = 0; i < count; i++) {
        const x = center + (i - (count - 1) / 2) * 0.65;
        assert.ok(m.spawnProp({ x, y: 0, z, form: 'crate' }));
      }
    }
    let near = 0, moving = 0;
    for (let frame = 1; frame <= tickRate * 8; frame++) {
      m.step();
      if (group.every(a => a.nextStrike)) return { last: frame, contact: near / moving };
      for (const a of group) {
        if (a.nextStrike) continue;
        moving++;
        if (group.some(b => a !== b && Math.hypot(a.body.x - b.body.x, a.body.z - b.body.z) < 0.7)) near++;
      }
    }
    assert.fail('Incomplete wave ' + wave);
  }
  const gate = [[-5.25, -14, 7], [0.25, -14, 7]];
  const stagger = [[-3.5, -16, 5], [-1.5, -13, 5], [-3.5, -10, 5]];
  for (const [wave, rows] of [[1, []], [2, []], [3, []], [3, gate], [3, stagger]]) {
    const before = run(wave, false, rows), after = run(wave, true, rows);
    t.diagnostic(JSON.stringify({ wave, rows, before, after }));
    assert.ok(after.contact < before.contact / 2);
    assert.ok(after.last < before.last + tickRate / 2);
  }
});

test('crawl traffic yields only to visible allies ahead and keeps moving inside the passage', () => {
  const { m, group: [a, b] } = column(1);
  const gate = { x: -2, z: -18, kind: 'crawl', tolerance: 0.36 };
  const exit = { ...gate, z: -16 };
  a.body.grounded = true;
  b.body.z = -19.2;
  a.route = { points: [gate, exit], index: 0 };
  m.group.capture([a, b]);
  const speed = () => {
    a.input = { forward: 1, right: 0, jump: true };
    m.group.spacePassage(a, m.world);
    return a.input.forward;
  };
  const slow = speed();
  assert.ok(slow > 0 && slow < 1 && !a.input.jump);
  assert.ok(m.setEntityView(b.id, { visibleTo: () => false }));
  assert.equal(speed(), 1);
  m.entityViews.clear(b);
  a.route.index++;
  assert.equal(speed(), 1);
  a.route.index = 0;
  b.body.z = -21;
  m.group.capture([a, b]);
  assert.equal(speed(), 1);
});

test('Steering uses a room-local pose snapshot and the current viewer permissions', () => {
  const { m, group: [a, b] } = column(1);
  a.body.grounded = true;
  const steer = (input = {}) => {
    a.input = { yaw: Math.PI, forward: 1, right: 0, ...input };
    m.group.steer(a, m.world, m.objective);
    return a.input;
  };
  m.group.capture([a, b]);
  const spread = steer();
  assert.notEqual(spread.right, 0);
  assert.ok(Math.abs(Math.hypot(spread.forward, spread.right) - 1) < 1e-9);
  b.body.x += 8;
  const other = match();
  other.group.capture(other.actors.values());
  assert.deepEqual(steer(), spread);
  assert.ok(m.setEntityView(b.id, { visibleTo: viewer => viewer !== a }));
  assert.equal(steer().right, 0);
  m.entityViews.clear(b);
  assert.deepEqual(steer(), spread);
  assert.equal(steer({ forward: 0 }).right, 0);
  assert.equal(steer({ fire: true }).right, 0);
  a.route = { index: 0, points: [m.objective] };
  const queued = steer({ yaw: 0 });
  assert.equal(queued.right, 0);
  assert.ok(queued.forward >= 0.5 && queued.forward < 1);
  for (const next of [{ kind: 'ladder' }, { jump: true }, { y: 2 }]) {
    a.route.points = [next];
    assert.equal(steer({ yaw: 0 }).forward, 1);
  }
  a.route.points = [];
  assert.equal(steer({ forward: 0 }).forward, 0);
  a.route = null;
  m.group.capture([a, b]);
  assert.equal(steer().right, 0);
});

for (const singleGate of [false, true]) test(singleGate ? 'Opposite lanes take turns at the only breakable gate' :
  'Seven attackers queue at a one-crate breach without piling into the same space', () => {
  const m = match();
  m.state.phase = 'active';
  m.state.deadline = pyramid.waveSeconds;
  m.wave = 3;
  m.pending = 7;
  const group = [];
  const step = singleGate ? 0.65 : 0.8;
  if (singleGate) m.actors.get('1').body = createPlayerState({ x: 10, y: 0.02, z: -23 });
  for (const [x, z] of [[-2, -20], [-2, -20 - step], [-2, -20 - 2 * step], [-9, -10], [-9.8, -10], [7, -10], [7.8, -10]]) {
    m.spawnEnemy(0);
    const a = [...m.actors.values()].at(-1);
    a.body = createPlayerState({ x, y: 0.02, z, yaw: Math.atan2(x + 3, z + 6) });
    group.push(a);
  }
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) {
    if (Math.max(Math.abs(x), Math.abs(z)) === 2)
      assert.ok(m.spawnProp({ form: 'crate', hp: singleGate ? (x === 0 && z === -2 ? 1000 : undefined) : 120, x: -3 + x * 0.65, y: 0, z: -6 + z * 0.65 }));
  }
  const reached = new Map();
  for (let i = 0; i < tickRate * 25 && !m.state.winner; i++) {
    m.step();
    for (const [j, a] of group.entries()) {
      if (a.nextStrike && reached.get(a.id) !== a.nextStrike) {
        assert.ok(m.clearStrike(a.body), 'objective hit through cover');
        reached.set(a.id, a.nextStrike);
      }
      assert.ok(!m.world.blocked(a.body, a.body));
      for (const b of group.slice(j + 1))
        assert.ok(Math.hypot(a.body.x - b.body.x, a.body.z - b.body.z, a.body.y - b.body.y) >= 2 * PLAYER_RADIUS);
    }
  }
  assert.equal(m.sceneProps.items.length, 15);
  assert.ok(reached.size >= (singleGate ? 4 : 5), 'front attackers should leave the opening clear for the queue');
  assert.equal(m.reason, 'objective');
});
