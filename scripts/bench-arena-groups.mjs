// Run the same fixtures against both checkouts. The crowd scenarios deliberately
// spawn a full wave at once. Ordinary wave timing is covered by pve-simulation.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PerformanceObserver } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  root: { type: 'string', default: fileURLToPath(new URL('../', import.meta.url)) },
  output: { type: 'string' }, rooms: { type: 'string', default: '4' },
  trials: { type: 'string', default: '3' },
  seconds: { type: 'string', default: '5' }, kind: { type: 'string' },
  diagnose: { type: 'boolean' },
} });
const root = resolve(values.root);
const rooms = Number(values.rooms), trials = Number(values.trials), seconds = Number(values.seconds);
const kinds = ['packed', 'change', 'moving', 'breach'];
assert.ok(Number.isInteger(rooms) && rooms >= 1 && rooms <= 32);
assert.ok(Number.isInteger(trials) && trials >= 0 && trials <= 100);
assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600, '--seconds must be 1–3600');
assert.ok(values.kind === undefined || kinds.includes(values.kind), '--kind must be one of ' + kinds.join(', '));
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
  // Reproduce the seven-actor regression fixture, including the original
  // guard spawn and 0.8 m spacing on the north lane.
  queue: { start: [[-2, -20], [-2, -20.8], [-2, -21.6], ...merge.slice(3)], faceGoal: true,
    player: [-4.65, -4], boxes: ring.map(([x, z]) => [x, z, 120]), seconds: 18 },
  west: { start: [[-14, -10]], faceGoal: true, player: [-3.5, -8] },
  flank: { start: [[-2, -25]], player: [0.7, -22.5] },
  hidden: { start: [[-2, -25]], player: [0.7, -22.5], hidden: true },
};
function spawn([x, z]) {
  const b = createPlayerState({ x, y: 0.02, z });
  assert.ok(isHullClear(b) && Math.abs(floorHeight(x, z, 0.15, 0.25) ?? 10) < 0.03);
  return b;
}
function prepare({ start, boxes = [], player = [10, -23], hidden, faceGoal }, graph = nav) {
  const m = new PveMatch({ map, nav: graph, seed });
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
    if (faceGoal) a.body.yaw = Math.atan2(p[0] - m.objective.x, p[1] - m.objective.z);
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
  for (let f = 1; f <= (spec.seconds ?? 15) * tickRate && !m.state.winner; f++) {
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
// moving object use the same authoritative APIs as in a match. --seconds
// controls simulated time per trial, independent of wall time and warmup.
async function measure(kind, duration = 5, diagnostics) {
  function makeRoom() {
    const data = prepare(kind === 'moving' ? { start: merge, player: [-4, -15] } :
      kind === 'breach' ? cases.breach : cases.packed, diagnostics?.graph ?? nav);
    if (kind === 'moving') assert.ok(data.m.setEntityView('1', { form: 'crate' }));
    return data;
  }
  const matches = list(rooms, makeRoom);
  const rebuild = { rooms: 0, ms: 0, maxMs: 0, firstAfterFrame: null };
  const times = new Float64Array(tickRate * duration), slowFrames = [];
  let maxIndex = 0, overBudget = 0;
  for (let i = 0; i < times.length; i++) {
    const roomMs = diagnostics && [];
    const before = diagnostics && cpuUsage();
    const start = performance.now();
    let previous = start;
    for (const data of matches) {
      const { m, guard } = data, f = m.frames;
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
      if (diagnostics) {
        const now = performance.now();
        roomMs.push(now - previous);
        previous = now;
      }
    }
    const end = performance.now();
    const ms = end - start;
    times[i] = ms;
    const frame = i + 1;
    const details = diagnostics?.sample(frame, start, end, roomMs, before);
    if (ms > times[maxIndex]) maxIndex = i;
    if (ms > 1000 / tickRate) {
      overBudget++;
      slowFrames.push(details ?? { frame, ms });
      slowFrames.sort((a, b) => b.ms - a.ms);
      if (slowFrames.length > 8) slowFrames.pop();
    }
    if (diagnostics && (frame % (tickRate * 5) === 0 || frame === times.length)) await diagnostics.flush();
    // A finished match has a no-op step. Replace only finished rooms, outside
    // the timed section, and restart each room's input sequence with its clock.
    if (matches.some(({ m }) => m.state.winner)) {
      assert.ok(duration > 5, 'Match ended during the original five-second fixture');
      if (frame === times.length) break;
      const begin = performance.now();
      for (let r = 0; r < rooms; r++) {
        if (!matches[r].m.state.winner) continue;
        matches[r] = makeRoom();
        rebuild.rooms++;
      }
      const elapsed = performance.now() - begin;
      rebuild.ms += elapsed;
      rebuild.maxMs = Math.max(rebuild.maxMs, elapsed);
      rebuild.firstAfterFrame ??= frame;
    }
  }
  // Frame 1 is the first match step (input seq 0). Preserve the indices
  // before sorting, even when no frame exceeded the 30 Hz budget.
  const first = times[0];
  times.sort();
  return { kind, ticks: times.length, first, mean: times.reduce((a, b) => a + b) / times.length,
    p95: times[Math.ceil(times.length * 0.95) - 1], p99: times[Math.ceil(times.length * 0.99) - 1],
    max: times.at(-1), maxFrame: maxIndex + 1, overBudget, slowFrames,
    rebuild: duration > 5 ? rebuild : undefined };
}

// Older supported Node versions only expose process-wide CPU usage.
const cpuUsage = process.threadCpuUsage ?? process.cpuUsage;
async function diagnose(kind) {
  const samples = [], gc = [];
  const totals = { cpuSource: process.threadCpuUsage ? 'thread' : 'process',
    cpuMs: 0, gcMs: 0, trees: 0, fieldMs: 0, roomMs: list(rooms, () => 0), windows: [] };
  const observer = new PerformanceObserver(list => gc.push(...list.getEntries()));
  // Time dynamic field construction and lazy expansion, including breach plans.
  // Leave the static graph untouched, including when testing an older checkout.
  let trees = 0, fieldMs = 0;
  const graph = { ...nav, field(...args) {
    const start = performance.now(), tree = nav.field(...args);
    fieldMs += performance.now() - start;
    trees++;
    const { expand } = tree;
    if (expand) tree.expand = (...starts) => {
      const before = performance.now();
      const result = expand.apply(tree, starts);
      fieldMs += performance.now() - before;
      return result;
    };
    return tree;
  } };
  function sample(frame, start, end, roomMs, before) {
    const { user, system } = cpuUsage(before);
    const details = { frame, ms: end - start, roomMs, cpuMs: (user + system) / 1000, trees, fieldMs, gcMs: 0 };
    samples.push({ start, end, details });
    trees = fieldMs = 0;
    return details;
  }
  const metrics = ['cpuMs', 'gcMs', 'trees', 'fieldMs'];
  async function flush() {
    // GC notifications are asynchronous. Drain outside the timed loop and
    // attribute only the part of each event overlapping a measured frame.
    await setImmediate();
    gc.push(...observer.takeRecords());
    const window = { frame: samples.at(-1).details.frame, cpuMs: 0, gcMs: 0, trees: 0, fieldMs: 0,
      max: 0, memory: process.memoryUsage() };
    for (const { start, end, details } of samples) {
      for (const { startTime, duration } of gc) {
        details.gcMs += Math.max(0, Math.min(end, startTime + duration) - Math.max(start, startTime));
      }
      for (const key of metrics) window[key] += details[key];
      for (let r = 0; r < rooms; r++) totals.roomMs[r] += details.roomMs[r];
      window.max = Math.max(window.max, details.ms);
      if (!totals.peak || details.ms > totals.peak.ms) totals.peak = details;
    }
    for (const key of metrics) totals[key] += window[key];
    totals.windows.push(window);
    // Keep only one window of frame data so the probe itself doesn't grow
    // proportionally to the number of ticks × rooms in a long run.
    samples.length = gc.length = 0;
  }
  observer.observe({ entryTypes: ['gc'] });
  try {
    const result = await measure(kind, seconds, { graph, sample, flush });
    result.diagnostics = totals;
    return result;
  } finally {
    observer.disconnect();
  }
}
const routes = Object.entries(cases).map(([name, spec]) => record(name, spec));
const stats = [];
if (trials) {
  const selected = values.kind ? [values.kind] : kinds;
  for (const k of selected) await measure(k);
  for (let i = 0; i < trials; i++) {
    for (const k of selected) stats.push(values.diagnose ? await diagnose(k) : await measure(k, seconds));
    selected.push(selected.shift());
  }
}
const data = JSON.stringify({
  format: 'groups-v1', seed, tickRate, rooms, maxTicks: tickRate * Math.max(...Object.values(cases).map(c => c.seconds ?? 15)),
  objective: pyramid.objective, attack: pyramid.objectiveAttack, wave: pyramid.waves[2], routes, stats,
});
if (values.output) await writeFile(values.output, data + '\n');
else console.log(data);
