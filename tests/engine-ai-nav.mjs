import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { navigation, roomNavigation, follow } from '../server/infection/bot-navigation.js';
import { distance } from '../server/infection/combat.js';
import { loadMap } from '../server/infection/maps.js';
import { SceneProps } from '../server/engine/scene-props.js';
import { createPlayerState } from '../shared/physics.js';
import { stepRole } from '../shared/infection-physics.js';
import { tickRate } from '../shared/infection.js';
import { pyramid } from '../server/pve/pyramid.js';
import { PveMatch } from '../server/pve/match.js';
import { ArenaWorld } from '../server/engine/arena-world.js';
const map = await loadMap('pyramid', fileURLToPath(new URL('../resources/infection/', import.meta.url)));
const graph = navigation(map);
const { lanes, objective } = pyramid;
function room() {
  const scene = new SceneProps();
  const world = new ArenaWorld(scene);
  const nav = roomNavigation(graph, world);
  function box(x, z) {
    const id = scene.spawn({ form: 'crate', x, y: 0, z }, [], [...lanes, objective]);
    assert.ok(id, 'crate at ' + [x, z]);
    return id;
  }
  return { scene, world, nav, box };
}
function actor(from) {
  return { body: createPlayerState(from), input: {}, nextHop: 0, now: 0 };
}

function run({ world, nav }, lane, speedScale) {
  const a = actor(lane), b = a.body;
  for (let frame = 0; frame < tickRate * 9; frame++) {
    if (distance(b, objective) < 1.2 && !world.blocked(b, objective)) return;
    a.now = frame / tickRate;
    a.input = { yaw: b.yaw, pitch: 0, speedScale };
    assert.ok(follow(a, nav, objective));
    stepRole(b, a.input, 1.2, null, world.items);
  }
  assert.fail(`Lane ${lane.x} at speed ${speedScale} stopped at ${b.x}, ${b.z}`);
}

test('Pyramid followers clear single crates and rows on all three lanes at every wave speed', () => {
  for (const [index, [x, z]] of [[-2.6, -13], [-8, -7.82], [4, -7.87]].entries()) {
    const r = room(), lane = lanes[index];
    r.box(x, z);
    assert.ok(r.world.blocked(lane, objective));
    for (const { speed } of pyramid.waves) run(r, lane, speed);
    for (const d of [-0.66, 0.66]) r.box(x + (index ? 0 : d), z + (index ? d : 0));
    for (const { speed } of pyramid.waves) run(r, lane, speed);
  }
});

test('Cover near the destination forces a turn before entering attack range', () => {
  const r = room();
  for (const x of [-3.66, -3, -2.34]) r.box(x, -6.88);
  for (const lane of lanes) run(r, lane, 0.7);
});

test('A sealed goal stops movement, shares the failed search and reopens on the next tick', () => {
  const { nav, box, world, scene } = room();
  const other = room(), lane = lanes[0];
  const baseline = graph.path(lane, objective);
  const a = actor(lane);
  assert.ok(follow(a, nav, objective));
  assert.deepEqual(a.route.points, baseline);
  const gate = [-3.66, -3, -2.34].map(x => box(x, -7.32));
  for (const d of [-1.32, 1.32]) {
    for (const t of [-1.32, -0.66, 0, 0.66, 1.32]) box(-3 + d, -6 + t);
    box(-3 + d / 2, -4.68);
  }
  box(-3, -4.68);
  assert.ok(nav.nearest(objective));
  assert.equal(follow(a, nav, objective), false);
  assert.equal(a.input.forward, 0);
  assert.equal(a.input.right, 0);
  assert.deepEqual(other.nav.path(lane, objective), baseline);
  let checks = 0;
  const blocked = world.blocked.bind(world);
  world.blocked = (...args) => { checks++; return blocked(...args); };
  for (let i = 0; i < tickRate; i++) {
    a.now = i / tickRate;
    assert.equal(follow(a, nav, objective), false);
  }
  assert.equal(checks, 0);
  assert.deepEqual(nav.path(lanes[1], objective), []);
  assert.ok(checks < 120, 'only endpoint checks should be repeated');
  for (const id of gate) assert.ok(scene.remove(id));
  assert.ok(follow(a, nav, objective));
  run({ nav, world }, lane, 0.7);
});

test('Both ladder passages remain usable with distant cover', () => {
  const { nav, box } = room();
  box(-3, -13);
  for (const { bottom: [x, y, z], exits: [[tx, ty, tz]] } of map.ladders) {
    const start = { x, y, z: z - 2 }, goal = { x: tx, y: ty, z: tz };
    const route = nav.path(start, goal);
    assert.equal(route.filter(p => p.kind === 'ladder').length, 2);
    assert.equal(route.at(-1), goal);
  }
});

test('A blocked diagonal between two clear cells is never taken as a shortcut', () => {
  const { nav, world, box, scene } = room();
  const from = { x: -3.2, y: 0, z: -13.6 }, to = { x: -2.4, y: 0, z: -12.8 };
  const id = box(-3.2, -12.8);
  assert.ok(world.blocked(from, to));
  const route = nav.path(from, to);
  assert.equal(route.at(-1), to);
  for (const [i, p] of route.entries()) assert.ok(!world.blocked(route[i - 1] ?? from, p));
  const a = actor(from);
  assert.ok(follow(a, nav, to));
  assert.ok(!world.blocked(from, a.route.points[a.route.index]));
  assert.ok(scene.remove(id));
  assert.ok(follow(a, nav, to));
  assert.deepEqual(a.route.points, graph.path(from, to));
});

test('The sweep allows face contact and separates eye, foot and overhead clearance', () => {
  const { world, box } = room();
  box(-3, -13);
  const segment = (x, y) => [{ x, y, z: -14 }, { x, y, z: -12 }];
  assert.ok(world.clearLine(...segment(-3, 1.5)));
  assert.ok(world.blocked(...segment(-3, 0)));
  assert.ok(world.blocked(...segment(-3, 0.79)));
  assert.ok(!world.blocked(...segment(-3, 0.8)));
  assert.ok(!world.blocked(...segment(-2.38, 0)));
  assert.ok(world.blocked(...segment(-2.38, 0), 0.05));
});

function north() {
  const m = new PveMatch({ map, nav: graph, seed: 17 });
  m.link('1', true);
  m.state.deadline = 1 / tickRate;
  m.pending = 1;
  const defender = m.actors.get('1');
  defender.body = createPlayerState({ x: 10, y: 0.02, z: -23 });
  m.spawnEnemy(0);
  const enemy = [...m.actors.values()].find(a => a.bot);
  const place = (x, z) => assert.ok(m.spawnProp({ x, y: 0, z, form: 'crate' }));
  function untilHit(seconds) {
    for (let i = 0; i < seconds * tickRate; i++) {
      m.step();
      assert.ok(!enemy.botTarget && !enemy.input.fire);
      if (m.objective.hp < objective.maxHp) {
        assert.ok(m.clearStrike(enemy.body));
        return;
      }
    }
    assert.fail('No legal objective strike by ' + seconds + ' s');
  }
  return { m, enemy, defender, place, untilHit };
}

test('PvE completes a long detour past a low map wall after clearing nine crates', () => {
  const { place, untilHit } = north();
  for (let i = -4; i <= 4; i++) place(-2.42 + 0.66 * i, -17);
  untilHit(10);
});

test('PvE waits for a clear strike before dealing damage or spending cooldown', () => {
  const { m, enemy, place, untilHit } = north();
  enemy.body = createPlayerState({ x: -3, y: 0.02, z: -7.75 });
  place(-3, -6.91);
  m.step();
  assert.equal(m.objective.hp, objective.maxHp);
  assert.ok(!enemy.nextStrike);
  untilHit(2);
});

test('PvE passes a visible or hidden disguise without targeting or attacking its owner', () => {
  for (const visible of [true, false]) {
    const { m, defender, untilHit } = north();
    defender.body = createPlayerState({ x: -2.42, y: 0.02, z: -17 });
    assert.ok(m.setEntityView(defender.id, { form: 'crate', visibleTo: () => visible }));
    untilHit(9);
    assert.equal(defender.state.hp, defender.state.maxHp);
  }
});
