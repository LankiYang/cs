import profile from '../config/toy-maps.json' with { type: 'json' };
import { resolve } from 'node:path';
import { mapRegistry } from '../shared/map-registry.js';
import { resourceRoot } from '../server/map-resources.js';
import { pyramidMap } from '../server/local-mode-maps.js';
import { arenaMaps, matchModes } from '../shared/match-modes.js';

// Modes sharing this pack reuse the same scene, actors and hashed configuration.
const pyramid = {
  dedicated: true,
  configPath: 'assets/infection/config.json',
  configField: 'infectionConfigPath',
  async pack(repo, write) {
    const { packPyramid } = await import('./toy-infection.mjs');
    const root = resourceRoot(process.env, repo);
    return packPyramid(root, write);
  },
};

// Dust II already occupies a slot in the Toy. Only ship the mode's radar,
// roles and verified descriptors, never a second copy of the render/physics.
const hunt = {
  configPath: 'assets/prophunt/config.json',
  configField: 'prophuntConfigPath',
  sharedMap: 'de_dust2',
  async pack(repo) {
    const { loadDustMap } = await import('../server/prophunt/dust-map.js');
    const { huntRoles } = await import('../server/prophunt/match.js');
    const { navigation } = await import('../server/engine/arena-navigation.js');
    const { publicMapConfig } = await import('../server/engine/arena-maps.js');
    const map = loadDustMap({ directory: resolve(repo, 'artifacts/performance-maps/maps-v1/de_dust2') });
    return {
      mode: 'prophunt', catalog: huntRoles, models: {},
      map: { ...publicMapConfig(map, navigation(map).radar), ...map.clientAssets() },
    };
  },
};

// A local mode or a new lobby descriptor does not opt a mode into a Toy release.
const releases = new Map([
  ['infection', { map: pyramidMap, assets: pyramid }],
  ['prophunt', { map: { ...arenaMaps.de_hidedust2, primaryWeapons: [matchModes.modes.prophunt.fixedPrimary] }, assets: hunt }],
]);

export function toyArenaPlan(argv) {
  const maps = [], previews = new Set(), packs = new Set();
  for (const flag of new Set(argv)) {
    if (!flag.startsWith('--')) continue;
    const mode = flag.slice(2);
    const release = releases.get(mode);
    const arena = matchModes.modes[mode]?.runtime === 'arena';
    if (!release && !arena) continue;
    if (!release || !arena || !matchModes.supports(arenaMaps[release.map.id], mode))
      throw Error('Unsupported Toy arena mode: ' + mode);
    if (!argv.includes('--growth')) throw Error(flag + ' requires --growth');
    const { map, assets } = release;
    maps.push({ ...map, modes: [mode] });
    if (!assets.sharedMap) {
      previews.add(map.preview);
      previews.add(map.cover);
    } else if (mapRegistry.route(assets.sharedMap, mode) !== map.id || argv.includes('--toy-maps=none')) {
      throw Error('Missing shared Toy map: ' + assets.sharedMap);
    }
    packs.add(assets);
  }

  // Keep the CDN order unchanged. A dedicated pack uses Inferno's Toy budget.
  const hotMaps = [...profile.bundled], overflowMaps = [...profile.cdn];
  if ([...packs].some(pack => pack.dedicated)) overflowMaps.unshift(profile.deferWhenArenaBundled);
  else hotMaps.push(profile.deferWhenArenaBundled);
  const ids = hotMaps.concat(overflowMaps);
  const standard = mapRegistry.maps.filter(m => m.format === 'perf8');
  if (new Set(ids).size !== ids.length || ids.length !== standard.length || standard.some(m => !ids.includes(m.id)))
    throw Error('Toy map distribution must include every standard map exactly once');
  return { maps, previews: [...previews], packs: [...packs], hotMaps, overflowMaps };
}

export function toyArenaCatalog(bytes, plan) {
  const catalog = JSON.parse(bytes);
  // A stale base catalog must not bypass release selection or duplicate a dedicated map.
  for (const map of catalog.maps) {
    if (Object.hasOwn(arenaMaps, map.id) || map.modes?.some(mode => !matchModes.modes[mode]?.standard))
      throw Error('Unexpected dedicated map in base Toy catalog: ' + map.id);
  }
  if (!plan.maps.length) return bytes;
  for (const pack of plan.packs) if (pack.sharedMap && !catalog.maps.some(map => map.id === pack.sharedMap))
    throw Error('Missing shared Toy map: ' + pack.sharedMap);
  catalog.maps.push(...plan.maps);
  return Buffer.from(JSON.stringify(catalog));
}
