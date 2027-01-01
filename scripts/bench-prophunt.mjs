// node scripts/bench-prophunt.mjs --seeds 24
// Time only match.step(), including preparation. Map loading, path baking,
// match construction, snapshots, rendering and networking are outside the timer.
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { navigation } from '../server/engine/arena-navigation.js';
import { loadDustMap } from '../server/prophunt/dust-map.js';
import { PropHuntMatch } from '../server/prophunt/match.js';
import { tickRate } from '../shared/arena.js';
import { huntPreset } from '../shared/match-modes.js';

const { values } = parseArgs({ options: {
  seeds: { type: 'string', default: '24' },
  difficulty: { type: 'string', default: huntPreset().id },
} });
const hunterDifficulty = values.difficulty;
assert.equal(huntPreset(hunterDifficulty).id, hunterDifficulty, 'Unknown hunter difficulty');
const seeds = Number(values.seeds);
assert.ok(Number.isSafeInteger(seeds) && seeds > 0, '--seeds expects a positive integer');
const map = loadDustMap();
const nav = navigation(map);
const rounds = [], ticks = [];

function timing(samples) {
  samples.sort((a, b) => a - b);
  const ms = q => +samples[Math.ceil(q * samples.length) - 1].toFixed(4);
  return { ticks: samples.length, p95Ms: ms(0.95), p99Ms: ms(0.99) };
}

for (let i = 0; i < seeds; i++) {
  // The stride visits every spawn offset before repeating. Keep both rounds
  // on the same seed and let the mode rotate seats and place scenery.
  const seed = 1 + 137 * i;
  const firstSide = new Map();
  for (const round of [1, 2]) {
    const previousHunters = [...firstSide.keys()].filter(id => firstSide.get(id) === 'hunter');
    const match = new PropHuntMatch({ map, nav, seed, round, previousHunters, hunterDifficulty, shuffleSeats: true });
    const { state } = match;
    assert.equal(match.actors.size, 8);
    for (const role of ['hunter', 'hider']) assert.equal(state.players.filter(p => p.role === role).length, role === 'hunter' ? 2 : 6);
    for (const a of match.actors.values()) {
      assert.ok(a.bot);
      if (round === 1) firstSide.set(a.id, a.state.role);
      else if (firstSide.get(a.id) === 'hunter') assert.equal(a.state.role, 'hider');
    }
    const samples = [];
    const hiders = [...match.actors.values()].filter(a => !a.spec.gun);
    const prior = hiders.map(a => ({ flashes: a.flashes, clone: a.clone }));
    let flashes = 0, decoys = 0;
    while (!state.winner && samples.length < Math.ceil(state.deadline * tickRate)) {
      const start = performance.now();
      match.step();
      samples.push(performance.now() - start);
      for (const [j, a] of hiders.entries()) {
        if (a.clone && a.clone !== prior[j].clone) decoys++;
        if (a.flashes < prior[j].flashes) flashes++;
        prior[j].flashes = a.flashes;
        prior[j].clone = a.clone;
      }
    }
    const remainingHiders = state.players.filter(p => p.role === 'hider' && p.status === 'alive').length;
    assert.equal(state.winner, remainingHiders ? 'infected' : 'survivors', 'Invalid result for seed ' + seed + ', round ' + round);
    ticks.push(...samples);
    rounds.push({
      seed, round, winner: remainingHiders ? 'hider' : 'hunter', remainingHiders, flashes, decoys,
      seconds: +state.time.toFixed(3), ...timing(samples),
    });
  }
}

function result(role) {
  const wins = rounds.filter(r => r.winner === role).length;
  return { wins, winPercent: +(100 * wins / rounds.length).toFixed(2) };
}

// Pool the raw tick samples so short games do not outweigh longer games.
console.log(JSON.stringify({
  map: map.key, seeds, games: rounds.length, tickRate, hunterDifficulty,
  flashes: rounds.reduce((n, r) => n + r.flashes, 0), decoys: rounds.reduce((n, r) => n + r.decoys, 0),
  hunter: result('hunter'), hider: result('hider'),
  meanSeconds: +(ticks.length / tickRate / rounds.length).toFixed(3),
  ...timing(ticks), rounds,
}));
