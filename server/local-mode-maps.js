import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { matchModes, arenaMaps } from '../shared/match-modes.js';
import { arenaPrimaries } from '../shared/arena-weapons.js';

// Only trusted server code can register a process. Never serialize paths or worker env to the lobby.
export const pyramidMap = { ...arenaMaps.de_pyramid, primaryWeapons: arenaPrimaries };
const pyramidAssets = {
  entry: 'server/infection/host.js',
  root: env => env.INFECTION_ROOT || 'resources/infection',
  assets: ['LostCities/Pyramid2/preview/Pyramid.glb', 'LostCities/Pyramid2/preview/points.json'],
};
const bindings = [
  { flag: 'PERF_INFECTION', map: pyramidMap },
  { flag: 'PERF_PVE', map: { ...arenaMaps.de_pvepyramid, primaryWeapons: arenaPrimaries } },
  { flag: 'PERF_PROPHUNT', map: { ...arenaMaps.de_hidepyramid, primaryWeapons: arenaPrimaries } },
].map(({ flag, map }) => ({
  ...pyramidAssets,
  flag,
  map,
  mode: map.modes[0],
  env: { INFECTION_MAP: 'pyramid', ARENA_MODE: map.modes[0] },
}));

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
      const assetRoot = root ? resolve(repo, root(env)) : repo;
      if (!assets.every((file) => existsSync(resolve(assetRoot, file)))) continue;
      catalog.set(map.id, { ...map, modes: [mode] });
      workers.set(map.id, { entry, env: workerEnv });
    }
  return { catalog, workers };
}
