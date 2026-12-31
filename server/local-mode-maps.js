import { mapRegistry } from '../shared/map-registry.js';
import { resourceRoot, sceneFiles } from './map-resources.js';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { matchModes, arenaMaps } from '../shared/match-modes.js';
import { arenaPrimaries } from '../shared/arena-weapons.js';

// Only trusted server code can register a process. Never serialize paths or worker env to the lobby.
export const pyramidMap = { ...arenaMaps.de_pyramid, primaryWeapons: arenaPrimaries };
const flags = { infection: 'PERF_INFECTION', pve: 'PERF_PVE', prophunt: 'PERF_PROPHUNT' };
const bindings = mapRegistry.maps.flatMap(scene =>
  Object.entries(scene.routes).filter(([mode]) => matchModes.modes[mode].runtime === 'arena').map(([mode, route]) => ({
    entry: 'server/infection/host.js',
    ...(scene.format === 'perf8' ? {
      source: scene.id,
      clientFiles: ['READY.json', 'compact-manifest.json', 'render/map.p8b', 'render/map.mgp'],
      root: (env, repo) => resolve(env.PERF_MAP_ROOT || resolve(repo, 'artifacts/performance-maps/maps-v1'), scene.id),
      assets: ['compiled/map.json', 'compiled/nav.json', 'compiled/physics.vidx', 'compiled/physics-mask.u8',
        'compiled/physics-groups.json', 'entity-collision-policy.json', 'navigation-audit.json'],
    } : { root: resourceRoot, assets: Object.values(sceneFiles(scene.id)) }),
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
    for (const { mode, flag, map, entry, env: workerEnv, assets, root, source, clientFiles } of entries) {
      if (env[flag] !== '1' || (source && !reserved.has(source))) continue;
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
      const present = file => existsSync(resolve(assetRoot, file));
      if (!assets.every(file => present(file) || (source && (present(file + '.br') || present(file + '.gz'))))) continue;
      // The local client reads the release manifests and renders the shared
      // map. Dedicated logic workers have no render files by design.
      const local = (env.PERF_HOST || '127.0.0.1') === '127.0.0.1' &&
        env.PERF_LOGIC_GATEWAY_ONLY !== '1' && env.PERF_DISABLE_LOCAL_ASSETS !== '1';
      if (local && clientFiles && !clientFiles.every(present)) continue;
      catalog.set(map.id, { ...map, modes: [mode] });
      workers.set(map.id, { entry, env: workerEnv });
    }
  return { catalog, workers };
}
