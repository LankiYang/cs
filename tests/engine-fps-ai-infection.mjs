import assert from 'node:assert/strict';
import test from 'node:test';
import { think } from '../server/infection/bots.js';
import { loadMap } from '../server/infection/maps.js';
import { InfectionMatch } from '../server/infection/match.js';
import { createPlayerState } from '../shared/physics.js';

const map = await loadMap('depot');

function pursuit(match) {
  const [bot, far, near] = match.actors.values();
  bot.spec = match.catalog.alpha;
  bot.kit = null;
  for (const [actor, z] of [[bot, 0], [far, 6], [near, 3]]) {
    actor.body = createPlayerState({ x: 0, y: 0.015, z });
  }
  match.botInput(bot, [far]);
  const first = [bot.thinkAt, bot.focusUntil, bot.input.skill];
  bot.now = 0.25;
  match.botInput(bot, [far, near]);
  return [...first, bot.focus];
}

test('infection timing, shield and close-target priority are local to each match', () => {
  const normal = new InfectionMatch({ map });
  const custom = new InfectionMatch({ map, behavior: {
    thinkSeconds: 0.25, focusSeconds: 1, priorityRange: 2, shieldRange: 6,
  } });
  assert.deepEqual(pursuit(custom), [0.25, 1, false, '2']);
  assert.deepEqual(pursuit(normal), [0.125, 3.5, true, '3']);

  const [bot, far] = normal.actors.values();
  bot.now = 4;
  think(bot, [far], null, 'active', []);
  assert.deepEqual([bot.thinkAt, bot.focusUntil, bot.input.skill], [4.125, 7.5, true]);
});

test('a longer reaction interval cannot keep attacking a newly infected teammate', () => {
  const match = new InfectionMatch({ map, count: 4, seed: 1, behavior: { thinkSeconds: 5 } });
  match.frames = 450;
  match.resolve(15, []);
  const all = [...match.actors.values()];
  const bot = all.find(a => a.spec.claw);
  const [victim, ...others] = all.filter(a => a.kit);
  const place = (a, z) => { a.body = createPlayerState({ x: 10, y: 0.015, z }); };
  for (const player of [victim, ...others]) match.link(player.id, true);
  place(bot, 5);
  place(victim, 3.48);
  others.forEach((a, i) => place(a, -8 - i * 4));
  bot.ready = 0;
  match.step();
  assert.equal(bot.botTarget, victim.id);
  for (let frame = 0; frame < 15 && victim.kit; frame++) match.step();
  assert.equal(victim.state.role, 'carrier');
  assert.ok(bot.thinkAt > match.state.time);
  match.step();
  assert.notEqual(bot.botTarget, victim.id);
  assert.notEqual(bot.focus, victim.id);
  assert.ok(!bot.input.fire && !bot.pending);
});
