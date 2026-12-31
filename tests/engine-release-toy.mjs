import assert from 'node:assert/strict';
import test from 'node:test';
import { toyArenaCatalog, toyArenaPlan } from '../scripts/toy-arena.mjs';
import { arenaPrimaries } from '../shared/arena-weapons.js';
import { arenaMaps, matchModes } from '../shared/match-modes.js';
import { arenaConfigPath } from '../client/match-runtime.js';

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

test('Toy Hunt is opt-in, shares Dust II with tactical rooms and never requests Pyramid assets', () => {
  assert.throws(() => toyArenaPlan(['--prophunt']), /requires --growth/);
  assert.throws(() => toyArenaPlan(['--growth', '--prophunt', '--toy-maps=none']), /Missing shared Toy map/);
  const solo = toyArenaPlan(['--growth', '--prophunt', '--prophunt']);
  assert.equal(solo.packs.length, 1);
  assert.equal(solo.packs[0].sharedMap, 'de_dust2');
  assert.deepEqual(solo.hotMaps, [...core, 'de_inferno']);
  assert.deepEqual(solo.previews, []);
  assert.throws(() => toyArenaCatalog(Buffer.from('{"maps":[]}'), solo), /Missing shared Toy map/);
  const plan = toyArenaPlan(['--growth', '--infection', '--prophunt']);
  const { maps } = JSON.parse(toyArenaCatalog(base, plan));
  assert.deepEqual(maps.map(m => m.id), ['de_dust2', 'de_pyramid', 'de_hidedust2']);
  assert.deepEqual(plan.packs.map(p => p.configField), ['infectionConfigPath', 'prophuntConfigPath']);
  assert.deepEqual(plan.hotMaps, core);
  assert.deepEqual(maps[2].primaryWeapons, ['m4a1']);
  const rt = { infectionConfigPath: 'assets/infection/config-fc491fc2.json', prophuntConfigPath: 'assets/prophunt/config-0acabce2.json' };
  assert.equal(arenaConfigPath('infection', rt), rt.infectionConfigPath);
  assert.equal(arenaConfigPath('prophunt', rt), rt.prophuntConfigPath);
  assert.equal(arenaConfigPath('prophunt', null), 'config');
  for (const path of [null, rt.infectionConfigPath, '/config', 'https://example.com/config', '../assets/prophunt/config.json'])
    assert.throws(() => arenaConfigPath('prophunt', { ...rt, prophuntConfigPath: path }), /未开放/);
});

test('local arena flags and stale base catalogs cannot publish unselected modes', () => {
  assert.throws(() => toyArenaPlan(['--growth', '--infection', '--pve']), /Unsupported Toy arena mode/);
  for (const map of [...Object.values(arenaMaps), { id: 'de_other', modes: ['unknown'] }]) {
    const stale = Buffer.from(JSON.stringify({ maps: [map] }));
    assert.throws(() => toyArenaCatalog(stale, toyArenaPlan([])), /Unexpected dedicated map/);
  }
});
