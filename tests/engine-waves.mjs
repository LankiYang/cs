import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { arenaMode } from '../server/arena-modes.js';
import { PveMatch } from '../server/pve/match.js';
import { pyramid } from '../server/pve/pyramid.js';
import { loadMap } from '../server/infection/maps.js';
import { Room } from '../server/infection/rooms.js';
import { protocol, roleCatalog } from '../shared/infection.js';
import { tickRate } from '../shared/arena.js';

const map = await loadMap('pyramid', fileURLToPath(new URL('../resources/infection/', import.meta.url)));
const catalog = roleCatalog({ runner: { base: 'carrier', jump: 1.3 }, brute: { base: 'alpha' } });
const rules = arenaMode('pve');
const wave = { count: 1, hp: 90, speed: 0.75, spawnSeconds: 0.5 };

test('Default waves preserve counts, tuning and the global lane sequence across waves', () => {
  const m = new PveMatch({ map });
  assert.deepEqual(m.wavePlan.map(w => w.count), [3, 5, 7]);
  for (const [index, spec] of pyramid.waves.entries()) {
    m.wave = index + 1;
    m.pending = spec.count;
    while (m.pending) {
      const id = m.nextId;
      m.spawnEnemy(0);
      const a = m.actors.get(String(id));
      const { x, y, z } = a.body;
      assert.deepEqual({ x, y, z }, pyramid.lanes[(id - 5) % 3]);
      assert.deepEqual([a.state.role, a.state.hp, a.spec.speed, m.nextSpawn],
        ['carrier', spec.hp, spec.speed, spec.spawnSeconds]);
    }
  }
});

test('Only scheduled roles are registered and a fixed lane advances the global sequence', () => {
  const roster = { waves: [{ ...wave, role: 'runner', lane: 0, count: 2 }, { ...wave, role: 'alpha' }] };
  const selected = rules.roleCatalog(catalog, roster);
  assert.deepEqual(Object.keys(selected), ['scout', 'runner', 'alpha']);
  const m = new PveMatch({ map, roster, catalog: selected });
  const other = new PveMatch({ map, roster, catalog });
  roster.waves[0].hp = 1;
  roster.waves.pop();
  assert.ok(Object.isFrozen(m.wavePlan) && m.wavePlan.every(Object.isFrozen));
  m.spawnEnemy(0);
  m.spawnEnemy(1);
  for (const id of ['5', '6']) {
    const { body, spec, state } = m.actors.get(id);
    assert.deepEqual([body.x, body.z, state.role, state.hp, spec.jump, spec.speed],
      [-2, -25, 'runner', 90, 1.3, 0.75]);
  }
  assert.equal(m.nextSpawn, 1.5);
  m.wave = 2;
  m.pending = 1;
  m.spawnEnemy(2);
  const boss = m.actors.get('7');
  assert.equal(boss.body.x, pyramid.lanes[2].x);
  assert.equal(boss.state.role, 'alpha');
  assert.ok(boss.spec.claw && !boss.spec.skill);
  assert.equal(catalog.alpha.skill, 'shield');
  assert.deepEqual([other.wave, other.waves, other.pending, other.nextId], [1, 2, 2, 5]);
});

test('The host plan controls wave transitions and ignores join-time overrides', () => {
  const roster = { waves: [wave, { ...wave, role: 'brute', hp: 125 }] };
  const room = new Room('TEST', { mode: 'pve', map, roster, catalog });
  room.connect({ send() {} }, { version: protocol, roster: { waves: [] }, role: 'alpha', lane: 2 });
  const m = room.match;
  for (const [i, role] of ['carrier', 'brute'].entries()) {
    assert.equal(m.state.phase, 'warmup');
    m.state.deadline = (m.frames + 1) / tickRate;
    m.step();
    assert.equal(m.joinable, i === 0);
    const bot = [...m.actors.values()].find(a => a.bot);
    assert.equal(bot.state.role, role);
    assert.equal(bot.state.hp, i ? 125 : 90);
    assert.equal(m.snapshot().pve.waves, 2);
    m.resolve(m.state.time, [{ id: '1', life: m.actors.get('1').state.life, round: m.round,
      type: 'shot', damage: 150, target: bot.id, targetLife: bot.state.life }]);
    m.step();
  }
  assert.equal(m.reason, 'cleared');
});

test('Invalid schedules fail before model registration or room creation', () => {
  for (const bad of [null, [], { carrier: 'alpha' }, { waves: [] }, { waves: Array(1) },
    { waves: {} }, { waves: [null] }, ...[
      { count: 1.5 }, { count: 0 }, { hp: -1 }, { speed: Infinity }, { speed: 0 },
      { spawnSeconds: NaN }, { spawnSeconds: 0 }, { lane: -1 }, { lane: 3 }, { lane: 1.5 },
      { role: 'guardian' }, { role: 'missing' }, { role: ['carrier'] }, { skill: 'shield' },
    ].map(patch => ({ waves: [{ ...wave, ...patch }] }))]) {
    assert.throws(() => rules.roleCatalog(catalog, bad));
    assert.throws(() => new PveMatch({ map, catalog, roster: bad }));
  }
  assert.throws(() => rules.roleCatalog({ ...catalog, carrier: catalog.alpha }), /attacker role/);
});
