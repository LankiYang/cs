import assert from 'node:assert/strict';
import test from 'node:test';
import { toyArenaCatalog, toyArenaPlan } from '../scripts/toy-arena.mjs';
import { arenaPrimaries } from '../shared/arena-weapons.js';
import { arenaMaps, matchModes } from '../shared/match-modes.js';

const base = Buffer.from('{ "schemaVersion": 1, "maps": [{ "id": "de_dust2" }] }\n');
const core = ['de_dust2', 'de_mirage', 'de_nuke', 'de_vertigo', 'de_anubis', 'de_ancient'];

test('Toy keeps the original catalog bytes, map priority and empty arena config by default', () => {
  for (const args of [[], ['--balanced'], ['--max-skins'], ['--growth'], ['--growth', '--unknown']]) {
    const plan = toyArenaPlan(args);
    assert.equal(toyArenaCatalog(base, plan), base);
    assert.deepEqual(plan.packs, []);
    assert.deepEqual(plan.previews, []);
    assert.deepEqual(plan.hotMaps, [...core, 'de_inferno']);
    assert.deepEqual(plan.overflowMaps, ['de_cache', 'de_train']);
  }
});

test('the legacy growth flag pair adds Pyramid once, preserves paths and defers Inferno', () => {
  assert.throws(() => toyArenaPlan(['--infection']), /--infection requires --growth/);
  const plan = toyArenaPlan(['--growth', '--infection', '--infection']);
  const expected = JSON.parse(base);
  expected.maps.push({ ...arenaMaps.de_pyramid, primaryWeapons: arenaPrimaries });
  assert.equal(toyArenaCatalog(base, plan).toString(), JSON.stringify(expected));
  assert.deepEqual(matchModes.available(plan.maps), ['infection']);
  assert.deepEqual(plan.previews, ['de_pyramid-tile.webp', 'de_pyramid-sun.webp']);
  assert.equal(plan.packs.length, 1);
  assert.equal(plan.packs[0].configPath, 'assets/infection/config.json');
  assert.equal(plan.packs[0].configField, 'infectionConfigPath');
  assert.deepEqual(plan.hotMaps, core);
  assert.deepEqual(plan.overflowMaps, ['de_inferno', 'de_cache', 'de_train']);
});

test('local arena flags and stale base catalogs cannot publish unselected modes', () => {
  for (const mode of ['pve', 'prophunt'])
    assert.throws(() => toyArenaPlan(['--growth', '--infection', '--' + mode]), /Unsupported Toy arena mode/);
  for (const map of [...Object.values(arenaMaps), { id: 'de_other', modes: ['unknown'] }]) {
    const stale = Buffer.from(JSON.stringify({ maps: [map] }));
    assert.throws(() => toyArenaCatalog(stale, toyArenaPlan([])), /Unexpected dedicated map/);
  }
});
