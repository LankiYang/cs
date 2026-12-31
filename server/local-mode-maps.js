import { mapRegistry } from '../shared/map-registry.js';
import { resourceRoot, sceneFiles } from './map-resources.js';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { matchModes, arenaMaps } from '../shared/match-modes.js';
import { arenaPrimaries } from '../shared/arena-weapons.js';

// Only trusted server code can register a process. Never serialize paths or worker env to the lobby.
export const pyramidMap = { ...arenaMaps.de_pyramid, primaryWeapons: arenaPrimaries };
const flags = { infection: 'PERF_INFECTION', pve: 'PERF_PVE', prophunt: 'PERF_PROPHUNT' };
const bindings = mapRegistry.maps.filter(scene => scene.format === 'glb').flatMap(scene =>
  Object.entries(scene.routes).map(([mode, route]) => ({
    entry: 'server/infection/host.js',
    root: resourceRoot,
    assets: Object.values(sceneFiles(scene.id)),
    flag: flags[mode],
    map: { ...arenaMaps[route], primaryWeapons: matchModes.modes[mode].fixedPrimary ? [matchModes.modes[mode].fixedPrimary] : arenaPrimaries },
    mode,
    env: { INFECTION_MAP: scene.key, ARENA_MODE: mode },
  }))
);

export function localModeMaps({
  enabled,
  repo,
  reserved,
  env = process.env,
  registry = matchModes,
  entries = bindings,
}) {
  const catalog = new Map(),
    workers = new Map();
  if (enabled)
    for (const { mode, flag, map, entry, env: workerEnv, assets, root } of entries) {
      if (env[flag] !== '1') continue;
      if (
        !registry.modes[mode] ||
        registry.modes[mode].standard ||
        !/^de_[a-z0-9_]+$/.test(map.id) ||
        reserved.has(map.id) ||
        workers.has(map.id) ||
        !entry
      )
        throw Error('Invalid mode binding ' + mode + '/' + map.id);
      const assetRoot = root ? resolve(repo, root(env, repo)) : repo;
      if (!assets.every((file) => existsSync(resolve(assetRoot, file)))) continue;
      catalog.set(map.id, { ...map, modes: [mode] });
      workers.set(map.id, { entry, env: workerEnv });
    }
  return { catalog, workers };
}
