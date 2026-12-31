import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMapRegistry, mapRegistry } from '../shared/map-registry.js';
import { arenaScenes, arenaMaps } from '../shared/match-modes.js';
import { verifyScene, sceneFiles, resourceRoot, arenaPreview } from '../server/map-resources.js';
import { localModeMaps } from '../server/local-mode-maps.js';

test('one Pyramid resource serves three independently routed modes', () => {
  assert.equal(mapRegistry.maps.length, 10);
  const map = mapRegistry.lookup('de_pyramid');
  const {catalog, workers} = localModeMaps({ enabled: true, repo: process.cwd(), reserved: new Set(),
    env: { PERF_INFECTION:'1', PERF_PVE:'1', PERF_PROPHUNT:'1' } });
  assert.equal(workers.size, 3);
  for (const [mode,id] of Object.entries(map.routes)) {
    assert.equal(mapRegistry.lookup(id), map);
    assert.equal(mapRegistry.route(map.id,mode),id);
    assert.deepEqual(catalog.get(id).modes,[mode]);
    assert.deepEqual(workers.get(id).env, { INFECTION_MAP:'pyramid', ARENA_MODE: mode });
    assert.deepEqual(sceneFiles(id),sceneFiles('de_pyramid'));
    assert.equal(arenaMaps[id].cover, map.cover);
  }
  assert.equal(mapRegistry.route('de_dust2','defuse'),'de_dust2');
  assert.throws(()=>mapRegistry.route('de_dust2','infection'));
  assert.throws(()=>mapRegistry.route('de_pyramid','deathmatch'));
  assert.throws(()=>mapRegistry.route('de_hidepyramid','infection'));
  assert.throws(()=>arenaPreview('../config.json'));
});

test('duplicate map and conflicting route do not silently replace a map', () => {
  const [map] = arenaScenes;
  assert.throws(()=>createMapRegistry([], [map, map]), /duplicate/);
  assert.throws(()=>createMapRegistry(undefined, [{...map, routes:{infection:'de_dust2'}}]),/Invalid map route/);
});

test('override must match repository hashes, even with a copied manifest', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'cs-map-check-'));
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  const root = resourceRoot({});
  await cp(join(root, 'maps'),join(tmp,'maps'),{recursive:true});
  assert.equal(resourceRoot({INFECTION_ROOT:tmp}),tmp);
  verifyScene(tmp,'de_pyramid',{logicOnly:true});
  assert.throws(()=>verifyScene(tmp,'de_pyramid'),/ENOENT/);
  await writeFile(join(tmp,sceneFiles('de_pyramid').ao),'bad');
  await writeFile(join(tmp,'maps/de_pyramid/manifest.json'),'{}');
  assert.throws(()=>verifyScene(tmp,'de_pyramid',{logicOnly:true}),/Resource mismatch/);
});
