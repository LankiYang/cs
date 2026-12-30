import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { arenaMode } from '../server/arena-modes.js';
import { ArenaMatch } from '../server/engine/arena-match.js';
import { loadMap } from '../server/infection/maps.js';
import { tickRate } from '../shared/arena.js';
import { infectionRoles } from '../shared/infection.js';

const map = await loadMap('pyramid', fileURLToPath(new URL('../resources/infection/', import.meta.url)));
const create = id => new (arenaMode(id).Match)({ map, seed: 1 });

test('PvE uses only the wave roles and does not trim the infection roster', () => {
  const pve = arenaMode('pve'), infection = arenaMode('infection');
  const minimal = pve.roleCatalog(infectionRoles);
  assert.deepEqual(Object.keys(minimal), ['scout', 'carrier']);
  assert.deepEqual(pve.roleCatalog(minimal), minimal);
  assert.throws(() => pve.roleCatalog({ ...minimal, carrier: infectionRoles.alpha }), /attacker role/);
  assert.throws(() => infection.roleCatalog(minimal, {}), /Role mismatch/);
  assert.equal(infection.roleCatalog(infectionRoles, {}).alpha.model, 'alpha');
});

test('Arena modes share the simulation but keep distinct clocks, refund rules and roster sizes', () => {
  const infection = create('infection'), pve = create('pve');
  for (const match of [infection, pve]) {
    assert.ok(match instanceof ArenaMatch);
    match.link('1', true);
    assert.equal(match.personal('1').money, 8000);
    assert.equal(match.drops.next, 45);
    assert.equal(match.refund('1').ok, false);
  }
  assert.match(infection.refund('1').message, /生化/);
  assert.match(pve.refund('1').message, /守点/);
  assert.equal(infection.snapshot().players.length, 16);
  assert.equal(pve.snapshot().players.length, 1);
  assert.equal(infection.snapshot().remaining, 15);
  assert.equal(pve.snapshot().remaining, 12);
  for (let frame = 0; frame < tickRate * 12; frame++) pve.step();
  assert.equal(pve.snapshot().remaining, 75);
  assert.equal(infection.snapshot().remaining, 15);
});

test('An injured PvE attacker does not enqueue infection regeneration during combat', t => {
  const m = create('pve');
  m.link('1', true);
  m.state.phase = 'active';
  m.state.deadline = 75;
  m.spawnEnemy(0);
  const enemy = [...m.actors.values()].find(a => a.bot);
  assert.ok(enemy.spec.claw);
  const hp = --enemy.state.hp;
  const resolve = t.mock.method(m, 'resolve');
  m.frames = 5 * tickRate - 1;
  m.step();
  assert.equal(m.frames, 5 * tickRate);
  assert.equal(enemy.state.hp, hp);
  for (const call of resolve.mock.calls) assert.ok(!call.arguments[1].some(c => c.type === 'heal'));
});
