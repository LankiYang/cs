// Run the same fixtures against both checkouts. The crowd scenarios deliberately
// spawn a full wave at once. Ordinary wave timing is covered by pve-simulation.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  root: { type: 'string', default: fileURLToPath(new URL('../', import.meta.url)) },
  output: { type: 'string' }, rooms: { type: 'string', default: '4' },
  trials: { type: 'string', default: '3' },
} });
const root = resolve(values.root);
const rooms = Number(values.rooms), trials = Number(values.trials);
assert.ok(Number.isInteger(rooms) && rooms >= 1 && rooms <= 32);
assert.ok(Number.isInteger(trials) && trials >= 0 && trials <= 100);
const load = name => import(pathToFileURL(resolve(root, name + '.js')));
const { PveMatch } = await load('server/pve/match');
const { pyramid } = await load('server/pve/pyramid');
const { navigation } = await load('server/infection/bots');
const { loadMap } = await load('server/infection/maps');
const { createPlayerState, isHullClear, floorHeight } = await load('shared/physics');
const { tickRate } = await load('shared/infection');
const map = await loadMap('pyramid', resolve(root, 'resources/infection'));
const nav = navigation(map), seed = 197807;
const list = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const train = list(7, i => [-2, -20 - i * 0.65]);
const merge = [...train.slice(0, 3), [-9, -10], [-9.8, -10], [7, -10], [7.8, -10]];
const row = (x, z) => list(5, i => [x + (i - 2) * 0.65, z]);
const turns = [...row(-3.5, -16), ...row(-1.5, -13), ...row(-3.5, -10)];
const ring = [];
for (let x = -2; x <= 2; x++) {
  for (let z = -2; z <= 2; z++) {
    if (Math.max(Math.abs(x), Math.abs(z)) === 2) ring.push([-3 + x * 0.65, -6 + z * 0.65]);
  }
}
const passage = [-5.25, 0.25].flatMap(x => list(7, i => [x + (i - 3) * 0.65, -14]));
const cases = {
  packed: { start: train }, merge: { start: merge }, turns: { start: train, boxes: turns },
  passage: { start: train, boxes: passage },
  closed: { start: merge, boxes: ring },
  gate: { start: merge, boxes: ring.map(([x, z]) => [x, z, x === -3 && z < -7 ? 1000 : undefined]) },
  breach: { start: merge, boxes: ring.map(([x, z]) => [x, z, 1000]) },
  flank: { start: [[-2, -25]], player: [0.7, -22.5] },
  hidden: { start: [[-2, -25]], player: [0.7, -22.5], hidden: true },
};
function spawn([x, z]) {
  const b = createPlayerState({ x, y: 0.02, z });
  assert.ok(isHullClear(b) && Math.abs(floorHeight(x, z, 0.15, 0.25) ?? 10) < 0.03);
  return b;
}
function prepare({ start, boxes = [], player = [10, -23], hidden }) {
  const m = new PveMatch({ map, nav, seed });
  m.link('1', true);
  const guard = m.actors.get('1');
  guard.body = spawn(player);
  if (hidden) assert.ok(m.setEntityView('1', { visibleTo: () => false }));
  m.state.phase = 'active';
  m.state.deadline = 75;
  m.wave = 3;
  m.pending = start.length;
  const actors = start.map(p => {
    const id = String(m.nextId);
    m.spawnEnemy(0);
    const a = m.actors.get(id);
    a.body = spawn(p);
    return a;
  });
  const ids = boxes.map(([x, z, hp]) => {
    const id = m.spawnProp({ form: 'crate', x, y: 0, z, hp });
    assert.ok(id);
    return id;
  });
  return { m, guard, actors, ids };
}
const pos = b => [b.x, b.z].map(v => +v.toFixed(3));
function record(name, spec) {
  const { m, guard, actors, ids } = prepare(spec);
  const track = [], hit = actors.map(() => null), broken = ids.map(() => null);
  let close = 0, samples = 0;
  function frame() {
    track.push({ bots: actors.map(a => pos(a.body)), player: pos(guard.body),
      hp: guard.state.hp, objective: m.objective.hp });
  }
  frame();
  for (let f = 1; f <= 15 * tickRate && !m.state.winner; f++) {
    m.step();
    frame();
    if (m.sceneProps.items.length < ids.length) {
      ids.forEach((id, i) => {
        if (!broken[i] && !m.sceneProps.items.some(p => p.id === id)) broken[i] = f;
      });
    }
    actors.forEach((a, i) => {
      if (a.nextStrike) hit[i] ??= f;
      if (hit[i]) return;
      samples++;
      if (actors.some(b => b !== a && Math.hypot(a.body.x - b.body.x, a.body.z - b.body.z) < 0.7)) close++;
    });
  }
  return { name, boxes: spec.boxes ?? [], broken, hit, close, samples, track, result: m.reason };
}

// Measure the sum of all rooms on one worker, including simultaneous changes.
// Bootstrap and fixture construction are excluded. The layout changes and
// moving object use the same authoritative APIs as in a match.
function measure(kind) {
  const matches = list(rooms, () => {
    const data = prepare(kind === 'moving' ? { start: merge, player: [-4, -15] } :
      kind === 'breach' ? cases.breach : cases.packed);
    if (kind === 'moving') assert.ok(data.m.setEntityView('1', { form: 'crate' }));
    return data;
  });
  const times = [];
  for (let f = 0; f < tickRate * 5; f++) {
    const start = performance.now();
    for (const data of matches) {
      const { m, guard } = data;
      if (kind === 'moving') {
        assert.ok(m.input('1', { seq: f, round: m.round, life: guard.state.life,
          yaw: 0, pitch: 0, right: f % 60 < 30 ? 0.5 : -0.5 }));
      }
      if (kind === 'change' && f % 30 === 0) {
        if (data.wall) {
          for (const id of data.wall) assert.ok(m.removeProp(id));
          data.wall = null;
        } else {
          data.wall = row(-2.5, f === 0 ? -13 : -19).map(([x, z]) => m.spawnProp({ form: 'crate', x, y: 0, z }));
          assert.ok(data.wall.every(Boolean));
        }
      }
      m.step();
      assert.ok(!m.state.winner);
    }
    times.push(performance.now() - start);
  }
  const first = times[0];
  times.sort((a, b) => a - b);
  return { kind, ticks: times.length, first, mean: times.reduce((a, b) => a + b) / times.length,
    p95: times[Math.ceil(times.length * 0.95) - 1], max: times.at(-1),
    overBudget: times.filter(ms => ms > 1000 / tickRate).length };
}
const routes = Object.entries(cases).map(([name, spec]) => record(name, spec));
const stats = [];
if (trials) {
  const kinds = ['packed', 'change', 'moving', 'breach'];
  for (const k of kinds) measure(k);
  for (let i = 0; i < trials; i++) {
    for (const k of kinds) stats.push(measure(k));
    kinds.push(kinds.shift());
  }
}
const data = JSON.stringify({
  format: 'groups-v1', seed, tickRate, rooms, maxTicks: tickRate * 15,
  objective: pyramid.objective, attack: pyramid.objectiveAttack, wave: pyramid.waves[2], routes, stats,
});
if (values.output) await writeFile(values.output, data + '\n');
else console.log(data);
