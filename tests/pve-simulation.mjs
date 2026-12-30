import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PveMatch } from '../server/pve/match.js';
import { loadMap } from '../server/infection/maps.js';
import { navigation } from '../server/infection/bots.js';
import { tickRate } from '../shared/infection.js';
import { createPlayerState } from '../shared/physics.js';

const map = await loadMap('pyramid', fileURLToPath(new URL('../resources/infection/', import.meta.url)));
const nav = navigation(map);
function match() {
  const m = new PveMatch({ map, nav, seed: 1 });
  m.link('1', true, 'ak47');
  return m;
}
function until(m, condition, seconds = 20) {
  for (let i = 0; i < seconds * tickRate && !condition(); i++) m.step();
  assert.ok(condition(), 'Expected condition within ' + seconds + ' seconds');
}
const enemies = m => [...m.actors.values()].filter(a => a.bot);

test('Pyramid: ordinary gun inputs clear three waves, including gaps with zero spawned enemies', () => {
  const m = match(), a = m.actors.get('1');
  const seen = new Set();
  let gap = false;
  for (let seq = 0; seq < tickRate * 90 && !m.state.winner; seq++) {
    const target = enemies(m)[0];
    if (target) {
      seen.add(target.id);
      const b = a.body, t = target.body;
      assert.ok(m.input('1', {
        seq, round: m.round, life: a.state.life, fire: true,
        yaw: Math.atan2(b.x - t.x, b.z - t.z),
        pitch: Math.atan2(t.y - b.y - 0.38, Math.hypot(t.x - b.x, t.z - b.z)),
      }));
    }
    if (m.wave === m.waves && m.state.phase === 'active') assert.equal(m.joinable, false);
    m.step();
    if (!enemies(m).length && m.state.phase === 'active') {
      gap = true;
      assert.ok(m.snapshot().pve.remaining > 0);
    }
  }
  assert.ok(gap);
  assert.equal(seen.size, 15);
  assert.equal(a.state.score, 15);
  assert.equal(a.state.role, 'scout');
  assert.equal(m.state.winner, 'survivors');
  assert.equal(m.snapshot().pve.remaining, 0);
  assert.equal(m.snapshot().pve.reason, 'cleared');
  const final = m.snapshot();
  m.step();
  assert.deepEqual(m.snapshot(), final);
});

test('Pyramid: all three lanes reach the objective and destroy it when left unguarded', () => {
  const m = match(), start = m.snapshot();
  until(m, () => m.state.winner, 40);
  assert.equal(m.reason, 'objective');
  assert.equal(m.state.winner, 'infected');
  assert.equal(m.objective.hp, 0);
  assert.equal(start.pve.objective.hp, 100);
  assert.equal(enemies(m).filter(a => a.nextStrike > 0).length, 3);
});

test('Pyramid: claws kill without converting the last defender and the room ends once', () => {
  const m = match(), a = m.actors.get('1');
  until(m, () => enemies(m).length > 0);
  a.body = createPlayerState({ x: -2, y: 0.02, z: -24 });
  until(m, () => m.state.winner);
  assert.equal(a.state.role, 'scout');
  assert.equal(a.state.status, 'out');
  assert.equal(m.reason, 'wipe');
  m.step();
  assert.equal(m.events.filter(e => e.kind === 'result').length, 1);
});

test('Pyramid: seats, reconnect and wave respawn are independent of the enemy roster', () => {
  const m = match();
  assert.deepEqual(m.playerIds, ['1', '2', '3', '4']);
  assert.deepEqual(m.snapshot().players.map(p => p.id), ['1']);
  m.link('2', true);
  until(m, () => enemies(m).length > 0);
  const b = m.actors.get('2'), enemy = enemies(m)[0];
  const life = b.state.life;
  m.link('1', false);
  m.link('2', false);
  const frame = m.frames;
  for (let i = 0; i < tickRate; i++) m.step();
  assert.equal(m.frames, frame);
  m.link('1', true);
  m.link('2', true);
  assert.equal(b.state.life, life);
  m.link('3', true);
  m.link('4', true);
  m.link(enemy.id, true);
  assert.equal(enemy.bot, true);
  assert.equal(m.actors.get('3').state.status, 'out');
  assert.equal(m.snapshot().pve.remaining, 3);
  b.body = createPlayerState({ x: -2, y: 0.02, z: -24 });
  until(m, () => b.state.status === 'out');
  m.link('2', false);
  m.link('2', true);
  assert.equal(b.state.status, 'out');
  m.release('4');
  m.link('4', true);
  assert.equal(m.actors.get('4').state.status, 'out');
  for (let i = 0; i < 300 && m.wave === 1; i++) {
    m.resolve(m.state.time, enemies(m).map(a => ({
      round: 1, id: '1', life: 1, type: 'shot', damage: 200, target: a.id, targetLife: a.state.life,
    })));
    m.step();
  }
  assert.equal(m.wave, 2);
  assert.equal(m.state.phase, 'warmup');
  assert.equal(m.snapshot().players.filter(p => p.status === 'alive').length, 4);
  assert.equal(b.state.life, life + 1);
  assert.equal(m.input('2', { round: 1, life, seq: 100, fire: true }), false);
});

test('Pyramid: simultaneous last defender and last enemy deaths produce one loss', () => {
  const m = match();
  until(m, () => enemies(m).length > 0);
  m.wave = m.waves;
  m.pending = 0;
  m.actors.get('1').state.hp = 1;
  const id = enemies(m)[0].id;
  const command = { round: 1, life: 1, targetLife: 1 };
  m.resolve(m.state.time, [
    { ...command, id: '1', type: 'shot', target: id, damage: 200 },
    { ...command, id, type: 'claw', target: '1' },
  ]);
  m.step();
  assert.equal(m.state.winner, 'infected');
  assert.equal(m.reason, 'wipe');
  assert.equal(m.events.filter(e => e.kind === 'result').length, 1);
});

test('Pyramid: invalid and stale inputs cannot damage the objective or alter a finished wave', () => {
  const m = match();
  const input = { round: 1, life: 1, seq: 1, fire: true };
  assert.equal(m.input('2', { ...input, life: 0 }), false);
  m.link('1', false);
  assert.equal(m.input('1', input), false);
  m.link('1', true);
  until(m, () => enemies(m).length > 0);
  const enemy = enemies(m)[0];
  const command = { ...input, id: '1', type: 'shot', target: enemy.id, targetLife: 1, damage: 200 };
  m.resolve(m.state.time, [{ ...command, life: 2 }, { ...command, targetLife: 2 }]);
  assert.equal(enemy.state.hp, enemy.state.maxHp);
  m.state.deadline = m.state.time;
  m.step();
  assert.equal(m.reason, 'timeout');
  assert.equal(m.input('1', input), false);
  const final = m.snapshot();
  m.resolve(m.state.time, [command]);
  assert.deepEqual(m.snapshot(), final);
});

test('Pyramid: empty active rooms do not admit a spectator during the retirement delay', () => {
  const m = match();
  until(m, () => m.state.phase === 'active');
  m.link('1', false);
  assert.equal(m.joinable, false);
  m.release('1');
  m.link('2', true);
  assert.equal(m.joinable, false);
  assert.equal(m.snapshot().players.filter(p => !p.bot).length, 0);
});

test('Pyramid: spectators cannot unpause a disconnected defender or prevent a wipe after expiry', () => {
  const m = match();
  until(m, () => m.state.phase === 'active');
  m.link('2', true);
  m.link('1', false);
  const paused = m.snapshot();
  m.step();
  assert.deepEqual(m.snapshot(), paused);
  assert.equal(m.joinable, false);
  m.link('1', true);
  m.step();
  assert.ok(m.state.time > paused.time);
  assert.equal(m.joinable, true);
  m.link('1', false);
  m.release('1');
  m.step();
  assert.equal(m.reason, 'wipe');
  assert.equal(m.state.winner, 'infected');
});

test('Pyramid: reusing an active seat starts a clean spectator, reconnect preserves its owner', () => {
  const m = match();
  m.link('2', true, 'ak47');
  until(m, () => m.state.phase === 'active');
  const former = m.actors.get('2');
  Object.assign(former.body, { x: 27, vx: 4 });
  former.state.score = 3;
  m.link('2', false);
  m.link('2', true, 'awp');
  assert.equal(m.personal('2').kit.slots[0].id, 'ak47');
  assert.equal(former.body.x, 27);
  m.link('2', false);
  m.release('2');
  m.link('2', true, 'awp');
  const spectator = m.snapshot().players.find(p => p.id === '2');
  assert.equal(spectator.status, 'out');
  assert.equal(spectator.score, 0);
  assert.notEqual(spectator.x, 27);
  assert.equal(spectator.moving, false);
  assert.equal(spectator.weapon, 'awp');
  assert.equal(m.personal('2').kit.slots[0].id, 'awp');
});

test('Pyramid: leaving during results does not remove a player or score from the final snapshot', () => {
  const m = match();
  m.link('2', true);
  m.actors.get('1').state.score = 4;
  until(m, () => m.state.winner, 40);
  const final = m.snapshot();
  m.link('1', false);
  m.release('1');
  m.step();
  assert.deepEqual(m.snapshot(), final);
});
