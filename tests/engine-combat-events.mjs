import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCombat } from '../server/engine/combat-events.js';
import { createInfectionRound } from '../server/infection-round.js';
import { InfectionMatch } from '../server/infection/match.js';
import { loadMap } from '../server/infection/maps.js';
import { PveMatch } from '../server/pve/match.js';

const command = (type, a, t) => ({
  type, round: 1, id: a.id, life: a.life, target: t.id, targetLife: t.life,
});

test('Only hits carry actual damage and only one outcome scores for a life', () => {
  const a = { id: 'A', life: 3, score: 0 };
  const t = { id: 'B', life: 7, status: 'alive', hp: 12, shieldUntil: 40 };
  const shot = command('shot', a, t);
  const events = [];
  const apply = c => resolveCombat(a, t, c, {
    damage: 50, weapon: 'awp', head: true, points: 1, respawnAt: 27,
  }, e => events.push(e));
  apply({ ...shot, life: 2 });
  apply({ ...shot, targetLife: 6 });
  apply(shot);
  apply(shot);
  const credit = { round: 1, by: 'A', byLife: 3, id: 'B', life: 7, attack: 'shot', weapon: 'awp', head: true };
  assert.deepEqual(events, [
    { ...credit, kind: 'hit', damage: 12, points: 0 },
    { ...credit, kind: 'down', points: 1 },
  ]);
  assert.equal(a.score, 1);
  assert.deepEqual(t, { id: 'B', life: 7, status: 'down', hp: 0, shieldUntil: 0, respawnAt: 27 });
});

test('Conversion credits the old life without a damage event or a second score', () => {
  const a = { id: 'A', life: 2, score: 0 };
  const t = { id: 'B', life: 1, status: 'alive' };
  const claw = command('claw', a, t);
  const events = [];
  const infect = (_, victim) => victim.life++;
  for (let i = 0; i < 2; i++)
    resolveCombat(a, t, claw, { infect, weapon: 'knife', points: 2 }, e => events.push(e));
  assert.equal(t.life, 2);
  assert.equal(a.score, 2);
  assert.deepEqual(events, [{
    round: 1, kind: 'infect', by: 'A', byLife: 2, id: 'B', life: 1,
    attack: 'claw', weapon: 'knife', head: false, points: 2,
  }]);
});

test('Infection keeps its sparse claw events and rejects the pre-transform strike', () => {
  const ids = Array.from({ length: 8 }, (_, i) => String(i + 1));
  const game = createInfectionRound({ ids, round: 1, seed: 5 });
  game.step(15);
  const players = game.snapshot().players;
  const alpha = players.find(p => p.role === 'alpha');
  const [last, ...others] = players.filter(p => p.role === 'scout');
  game.step(16, others.map(p => command('claw', alpha, p)));
  const old = command('claw', alpha, last);
  game.step(17, [{ ...old, type: 'transform', id: last.id, life: last.life }, old]);
  const guardian = game.snapshot().players.find(p => p.id === last.id);
  assert.equal(guardian.hp, 3600);
  const heavy = { ...command('claw', alpha, guardian), heavy: true };
  const hits = game.step(18, [heavy, heavy, heavy]);
  const event = (seq, kind) => ({ round: 1, seq, time: 18, kind, id: last.id, by: alpha.id });
  assert.equal(JSON.stringify(hits), JSON.stringify([
    event(10, 'hit'), event(11, 'hit'), event(12, 'eliminate'),
    { round: 1, seq: 13, time: 18, kind: 'result', id: 'infected' },
  ]));
  assert.equal(game.snapshot().players.find(p => p.id === alpha.id).score, 14);
});

test('only the accepted hit supplies shot confirmation and knockback when a stale attack precedes it', async () => {
  const facts = [];
  const m = new InfectionMatch({ map: await loadMap('depot'), count: 4, onCombat: event => facts.push(event) });
  m.resolve(15, []);
  const actors = [...m.actors.values()];
  const shooter = actors.find(a => a.spec.gun);
  const target = actors.find(a => a.spec.claw);
  const { x, z } = target.body;
  const shot = { ...command('shot', shooter.state, target.state), damage: 20, weapon: 'ak47', impulse: 1 };
  const confirmations = [];
  m.resolve(16, [
    { ...shot, targetLife: target.state.life - 1, from: { x: x + 1, z },
      confirmGunHit: () => assert.fail('stale life confirmed') },
    { ...shot, from: { x: x - 1, z },
      confirmGunHit: (victim, event, killed) => confirmations.push([victim.id, event.damage, killed]) },
  ]);
  assert.deepEqual(confirmations, [[target.id, 20, false]]);
  assert.ok(target.body.vx > 0);
  assert.deepEqual(facts.map(e => [e.kind, e.life, e.damage]), [['hit', target.state.life, 20]]);
  assert.ok(!Object.hasOwn(m.events.at(-1), 'byLife'));
});

test('PvE preserves the ordered hit and elimination payloads for simultaneous kills', async () => {
  const facts = [];
  const m = new PveMatch({ map: await loadMap('depot'), onCombat: event => facts.push(event) });
  m.link('1', true);
  m.state.phase = 'active';
  m.spawnEnemy(0);
  const defender = m.actors.get('1').state;
  const enemy = [...m.actors.values()].find(a => a.bot).state;
  defender.hp = 4;
  const shot = { ...command('shot', defender, enemy), damage: 900, weapon: 'ak47', head: true };
  const claw = command('claw', enemy, defender);
  m.resolve(1, [shot, shot, claw, claw]);
  const bullet = { id: enemy.id, by: '1', head: true, weapon: 'ak47', damage: 75 };
  const slash = { id: '1', by: enemy.id, head: false, weapon: 'knife', damage: 4 };
  assert.equal(JSON.stringify(m.events), JSON.stringify([
    { seq: 1, kind: 'hit', ...bullet }, { seq: 2, kind: 'eliminate', ...bullet },
    { seq: 3, kind: 'hit', ...slash }, { seq: 4, kind: 'eliminate', ...slash },
  ]));
  assert.equal(defender.score, 1);
  assert.equal(enemy.score, 1);
  assert.deepEqual(facts.map(e => [e.kind, e.damage, e.points]), [
    ['hit', 75, 0], ['eliminate', undefined, 1], ['hit', 4, 0], ['eliminate', undefined, 1],
  ]);
});
