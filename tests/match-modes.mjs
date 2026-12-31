import test from 'node:test';
import assert from 'node:assert/strict';
import { arenaMaps, createModeRegistry, matchModes, modeDefinitions } from '../shared/match-modes.js';
import { isAllowedWinTarget, roomTimeLimitSeconds, QUICK_JOIN_WIN_TARGETS } from '../shared/match-rules.js';
import { localModeMaps } from '../server/local-mode-maps.js';
import { rankQuickJoinCandidates } from '../shared/quick-join-rank.js';

const fixture = { id: 'practice', label: '试验', summary: '限时', capacity: 8, autoRoster: true };
const registry = createModeRegistry([...modeDefinitions, fixture]);
const map = { id: 'de_practice', modes: [fixture.id] };

test('another mode needs no hard-coded pairing, target or bot controls', () => {
  assert.deepEqual(registry.available([{ id: 'de_dust2' }, map]), ['defuse', 'deathmatch', 'practice']);
  assert.deepEqual(matchModes.available([map]), []);
  assert.throws(() => registry.createParams('defuse', map));
  assert.deepEqual(
    Object.fromEntries(registry.createParams('practice', map, { target: 40, bots: 5, team: 'CT' })),
    { autostart: '1', matchMode: 'practice' }
  );
  const rooms = registry.ids.map((mode) => ({ mode, humans: 1, capacity: 8, joinable: true }));
  const rank = (mode) => rankQuickJoinCandidates(rooms, { mode, registry }).map((r) => r.mode);
  assert.deepEqual(rank('practice'), ['practice']);
  assert.deepEqual(rank('defuse'), ['defuse', 'deathmatch']);
  assert.deepEqual(rank('infection'), ['infection']);
  assert.deepEqual(rank('pve'), ['pve']);
  assert.equal(rank('any').length, registry.ids.length);
  assert.throws(() => createModeRegistry([fixture, fixture]));
});

test('only enabled maps with present assets can publish metadata, never worker configuration', () => {
  const entry = {
    mode: 'practice',
    flag: 'TEST_MODE',
    entry: 'test-worker',
    assets: ['package.json'],
    env: { TEST_MAP: 'practice' },
    map: { id: map.id },
  };
  const opts = {
    enabled: true,
    env: { TEST_MODE: '1' },
    repo: process.cwd(),
    reserved: new Set(['de_dust2']),
    entries: [entry],
    registry,
  };
  for (const patch of [
    { enabled: false },
    { env: {} },
    { entries: [{ ...entry, assets: ['missing-fixture.glb'] }] },
  ]) {
    assert.equal(localModeMaps({ ...opts, ...patch }).catalog.size, 0);
  }
  const { catalog, workers } = localModeMaps(opts);
  assert.deepEqual(catalog.get(map.id), map);
  assert.equal(workers.get(map.id).entry, entry.entry);
  assert.throws(() => localModeMaps({ ...opts, entries: [entry, entry] }));
  assert.throws(() => localModeMaps({ ...opts, reserved: new Set([map.id]) }));
});

test('lobby targets agree with server timeouts, legacy regulation preserved and fixed rounds have no time cap', () => {
  for (const id of ['deathmatch', 'defuse']) {
    const { options } = matchModes.modes[id];
    assert.equal(QUICK_JOIN_WIN_TARGETS[id], options[0].value);
    for (const { value, timeMinutes } of options) {
      assert.equal(roomTimeLimitSeconds(id, value), timeMinutes * 60);
      assert.ok(isAllowedWinTarget(id, value));
    }
  }
  assert.equal(roomTimeLimitSeconds('defuse', 13), 1800);
  for (const n of [5,9,13]) assert.ok(isAllowedWinTarget('infection',n));
  assert.equal(isAllowedWinTarget('infection',7),false);
  assert.equal(roomTimeLimitSeconds('infection', 5), undefined);
  const params = matchModes.createParams(
    'infection',
    { modes: ['infection'], primaryWeapons: ['nova'] },
    { primary: 'ak47' }
  );
  assert.equal(params.get('primary'), 'nova');
  assert.equal(params.get('winTarget'), '9');
});

test('quick creation respects map bindings, exact modes and unscored modes with no extra routing code', () => {
  const maps = [{ id: 'de_dust2' }, map];
  const here = { preferredMap: map.id, sameMap: true };
  const expected = { mapId: map.id, mode: 'practice' };
  assert.deepEqual(registry.quickCreate(maps, here), expected);
  assert.deepEqual(registry.quickCreate(maps, { mode: 'practice' }), expected);
  assert.equal(registry.quickCreate(maps, { ...here, mode: 'defuse' }), null);
  assert.equal(registry.quickCreate(maps, { ...here, preferredMap: 'de_missing' }), null);
  assert.equal(registry.quickCreate(maps.slice(0, 1), { mode: 'practice' }), null);
  assert.equal(registry.quickCreate(maps, { mode: 'unknown' }), null);
  assert.equal(registry.quickCreate(maps, { mode: 'any', availableModes: new Set() }), null);
  assert.deepEqual(registry.quickCreate(maps, { mode: 'any', availableModes: new Set(['practice']) }), expected);
  assert.equal(registry.quickCreate(maps, { mode: 'practice', availableModes: new Set(['defuse']) }), null);
  assert.deepEqual(registry.quickCreate(maps, { mode: 'deathmatch', preferredMap: map.id }), {
    mode: 'deathmatch',
    mapId: 'de_dust2',
    winTarget: 40,
  });
});

test('PvE is a separate four-player arena without tactical controls or infection targets', () => {
  const { de_pvepyramid: pve, de_pyramid: infection } = arenaMaps;
  const maps = [{ id: 'de_dust2' }, { id: 'de_mirage' }, pve, infection];
  assert.equal(pve.nameZh, '日轮石室');
  assert.equal(pve.preview, infection.preview);
  assert.equal(pve.cover, infection.cover);
  assert.deepEqual(matchModes.lobbyOrder(maps).slice(2), [infection, pve]);
  assert.deepEqual(matchModes.available([pve]), ['pve']);
  for (const mode of ['defuse', 'deathmatch', 'infection', 'pve']) {
    assert.equal(matchModes.modes[mode].runtime, ['infection', 'pve'].includes(mode) ? 'arena' : 'standard');
    assert.equal(matchModes.compatible('pve', mode), mode === 'pve');
  }
  assert.equal(matchModes.modes.pve.capacity, 4);
  assert.equal(matchModes.modes.pve.waves, 3);
  assert.equal(matchModes.modes.pve.options.length, 0);
  assert.equal(matchModes.targetTag('pve', 5), '');
  assert.equal(matchModes.quickCreate([infection], { mode: 'pve' }), null);
  assert.deepEqual(matchModes.quickCreate(maps, { mode: 'pve' }), { mapId: 'de_pvepyramid', mode: 'pve' });
  assert.deepEqual(
    Object.fromEntries(matchModes.createParams('pve', pve, { target: 9, bots: 9, team: 'CT' })),
    { autostart: '1', matchMode: 'pve' },
  );
  const rooms = [3,4].map(humans => ({ mode: 'pve', humans, joinable: true }));
  assert.deepEqual(rankQuickJoinCandidates(rooms, { mode: 'pve' }), [rooms[0]]);
});
