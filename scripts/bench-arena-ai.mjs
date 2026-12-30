// Run this same harness against two checkouts. Map loading, navigation baking,
// scene construction, rendering and networking are outside the timed region.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';

const { values } = parseArgs({ options: {
  root: { type: 'string', default: fileURLToPath(new URL('../', import.meta.url)) },
  order: { type: 'string', default: '012' },
  output: { type: 'string' }, trials: { type: 'string', default: '3' },
} });
const root = resolve(values.root);
const load = name => import(pathToFileURL(resolve(root, name + '.js')));
const { PveMatch } = await load('server/pve/match');
const { pyramid } = await load('server/pve/pyramid');
const { navigation } = await load('server/infection/bots');
const { loadMap } = await load('server/infection/maps');
const { createPlayerState, isHullClear } = await load('shared/physics');
const { tickRate } = await load('shared/infection');
const { propBlocked } = await load('server/engine/prop-contact');
const map = await loadMap('pyramid', resolve(root, 'resources/infection'));
const nav = navigation(map);
const trials = Number(values.trials);
assert.ok(Number.isInteger(trials) && trials >= 0 && trials <= 100);
const order = values.order;
assert.equal([...order].sort().join(''), '012', '--order expects a permutation of 012');
const seed = 197807, maxTicks = 12 * tickRate;
const lanes = [
  { mid: [-2.6, -13], near: [-3, -6.88] },
  { mid: [-8, -7.82], near: [-3.89, -6] },
  { mid: [4, -7.87], near: [-2.11, -6] },
];
function row(lane, centre, half) {
  return Array.from({ length: 2 * half + 1 }, (_, i) => {
    const point = centre.slice();
    point[lane === 0 ? 0 : 1] += (i - half) * 0.66;
    return { form: 'crate', x: point[0], y: 0, z: point[1], hp: 100 };
  });
}
function prepare(firstLane, count) {
  const match = new PveMatch({ map, nav, seed });
  match.link('1', true);
  // Same idle defender outside the approaches. Skip preparation and staggered
  // spawning, retaining the normal game loop and first-wave speed.
  const defender = createPlayerState({ x: 10, y: 0.02, z: -23 });
  assert.ok(isHullClear(defender));
  match.actors.get('1').body = defender;
  match.state.phase = 'active';
  match.state.deadline = pyramid.waveSeconds;
  match.nextId += firstLane;
  for (let i = 0; i < count; i++) match.spawnEnemy(0);
  match.pending = 0;
  return match;
}
function place(match, spec) {
  const id = match.spawnProp(spec);
  assert.ok(id, 'Invalid fixture ' + JSON.stringify(spec));
  return id;
}
// SceneProps sorts by random public ID. Adjacent contacts can depend on
// that order even with a fixed match seed. Select a matching fixture using
// only public placement/removal operations, before the next simulation step.
function arrange(match, boxes) {
  for (let attempt = 0; attempt < 256; attempt++) {
    const ids = boxes.map(box => place(match, box));
    if (boxes.length !== 3 || match.sceneProps.items.map(p => ids.indexOf(p.id)).join('') === order)
      return ids;
    for (const id of ids) assert.ok(match.removeProp(id));
  }
  throw Error('Unable to prepare the requested contact order');
}
const pos = p => [p.x, p.y, p.z].map(n => +n.toFixed(3));
const strikePoint = p => ({ x: p.x, y: p.y + 0.4, z: p.z });
function route(lane, kind) {
  const match = prepare(lane, 1), { objective } = match;
  const enemy = [...match.actors.values()].find(a => a.bot);
  const { mid, near } = lanes[lane];
  const boxes = kind === 'open' ? [] : row(lane, kind === 'near' ? near : mid, kind === 'single' ? 0 : 1);
  const addAt = kind === 'late' ? tickRate : 0, removeAt = kind === 'break' ? 2 * tickRate : null;
  let ids, arrival = null, hit = null, blockedHits = 0, stalled = false;
  const track = [pos(enemy.body)];
  for (let i = 0; i < maxTicks && !match.state.winner; i++) {
    if (i === addAt) ids = arrange(match, boxes);
    if (i === removeAt) for (const id of ids) assert.ok(match.damageProp(id, 100));
    const hp = objective.hp;
    match.step();
    const b = enemy.body;
    track.push(pos(b));
    if (Math.hypot(b.x - objective.x, b.y - objective.y, b.z - objective.z) <= pyramid.objectiveAttack.range)
      arrival ??= i + 1;
    if (objective.hp < hp) {
      if (propBlocked(match.sceneProps.items, strikePoint(b), strikePoint(objective))) blockedHits++;
      else { hit = i + 1; break; }
    }
    if (i + 1 >= tickRate) {
      const [x, , z] = track[i + 1 - tickRate];
      if (Math.hypot(x - b.x, z - b.z) < 0.2) stalled = true;
    }
  }
  return { lane, kind, boxes: boxes.map(pos), addAt, removeAt, arrival, hit, blockedHits, stalled, track };
}
const routes = ['open', 'single', 'row', 'late', 'break', 'near'].flatMap(kind =>
  lanes.map((_, i) => route(i, kind)));
const stats = [];
function measure(kind) {
  const match = prepare(0, 3);
  const specs = kind === 'open' ? [] : lanes.flatMap(({ mid }, i) => row(i, mid, 1));
  for (const spec of specs) place(match, spec);
  if (kind === 'dense') {
    // Fill remaining slots with valid distant cover on the same map.
    for (let z = -22; z <= -10 && match.sceneProps.items.length < 64; z++) {
      for (let x = -17; x <= -5 && match.sceneProps.items.length < 64; x++)
        match.spawnProp({ x, y: 0, z, form: 'crate' });
    }
    assert.equal(match.sceneProps.items.length, 64);
  }
  const times = [];
  for (let i = 0; i < 8 * tickRate; i++) {
    const start = performance.now();
    match.step();
    times.push(performance.now() - start);
  }
  assert.ok(!match.state.winner);
  const sum = times.reduce((a, b) => a + b, 0);
  const first = times[0];
  times.sort((a, b) => a - b);
  return { kind, props: match.sceneProps.items.length, ticks: times.length,
    mean: sum / times.length, p95: times[Math.ceil(times.length * 0.95) - 1], first, max: times.at(-1) };
}
if (trials) {
  const kinds = ['open', 'row', 'dense'];
  for (const kind of kinds) measure(kind);
  for (let i = 0; i < trials; i++) {
    for (const kind of kinds) stats.push(measure(kind));
    kinds.push(kinds.shift());
  }
}
const result = JSON.stringify({ seed, order, tickRate, maxTicks, objective: pos(pyramid.objective), routes, stats });
if (values.output) await writeFile(values.output, result + '\n');
else console.log(result);
