import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMapRegistry, mapRegistry } from '../shared/map-registry.js';
import { arenaScenes, arenaMaps } from '../shared/match-modes.js';
import { verifyScene, sceneFiles, resourceRoot, arenaPreview } from '../server/map-resources.js';
import { localModeMaps } from '../server/local-mode-maps.js';

test('Pyramid and Dust II share map files across isolated match routes', () => {
  assert.equal(mapRegistry.maps.length, 10);
  const map = mapRegistry.lookup('de_pyramid');
  const { catalog, workers } = localModeMaps({ enabled: true, repo: process.cwd(), reserved: new Set(),
    env: { PERF_INFECTION: '1', PERF_PVE: '1', PERF_PROPHUNT: '1' } });
  assert.equal(mapRegistry.route('de_dust2','prophunt'), 'de_hidedust2');
  assert.equal(mapRegistry.lookup('de_hidedust2'), mapRegistry.lookup('de_dust2'));
  assert.equal(mapRegistry.lookup('de_hidepyramid'), undefined);
  assert.throws(()=>mapRegistry.route('de_pyramid','prophunt'));
  assert.throws(()=>mapRegistry.route('de_mirage','prophunt'));
  assert.equal(workers.size, 2);
  assert.ok(!catalog.has('de_hidedust2'));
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
  assert.throws(()=>mapRegistry.route('de_hidedust2','infection'));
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

test('a local hunt needs the shared render pack while the logic worker only needs collision and navigation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cs-hunt-check-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const add = async files => {
    for (const name of files) {
      const file = join(root, 'de_dust2', name);
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(file, '');
    }
  };
  const register = env => localModeMaps({ enabled: true, repo: process.cwd(), reserved: new Set(['de_dust2']),
    env: { PERF_MAP_ROOT: root, PERF_PROPHUNT: '1', ...env } });
  await add(['compiled/map.json', 'compiled/nav.json', 'compiled/physics.vidx', 'compiled/physics-mask.u8',
    'compiled/physics-groups.json', 'entity-collision-policy.json', 'navigation-audit.json']);
  assert.equal(register().catalog.size, 0);
  assert.equal(register({ PERF_LOGIC_GATEWAY_ONLY: '1' }).workers.size, 1);
  await add(['READY.json', 'compact-manifest.json', 'render/map.mgp']);
  assert.equal(register().catalog.size, 0);
  await add(['render/map.p8b']);
  const { catalog, workers } = register();
  assert.deepEqual(workers.get('de_hidedust2').env, { INFECTION_MAP: 'dust2', ARENA_MODE: 'prophunt' });
  assert.deepEqual(catalog.get('de_hidedust2').modes, ['prophunt']);
});
