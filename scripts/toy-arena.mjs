import { resolve } from 'node:path';
import { pyramidMap } from '../server/local-mode-maps.js';
import { arenaMaps, matchModes } from '../shared/match-modes.js';

// Modes sharing this pack reuse the same scene, actors and hashed configuration.
const pyramid = {
  configPath: 'assets/infection/config.json',
  configField: 'infectionConfigPath',
  async pack(repo, write) {
    const { packPyramid } = await import('./toy-infection.mjs');
    const root = process.env.INFECTION_ROOT ? resolve(process.env.INFECTION_ROOT) : resolve(repo, 'resources/infection');
    return packPyramid(root, write);
  },
};

// A local mode or a new lobby descriptor does not opt a mode into a Toy release.
const releases = new Map([
  ['infection', { map: pyramidMap, assets: pyramid }],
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
    previews.add(map.preview);
    previews.add(map.cover);
    packs.add(assets);
  }

  // Keep the CDN order unchanged. A dedicated pack uses Inferno's Toy budget.
  const hotMaps = ['de_dust2', 'de_mirage', 'de_nuke', 'de_vertigo', 'de_anubis', 'de_ancient'];
  const overflowMaps = ['de_cache', 'de_train'];
  if (packs.size) overflowMaps.unshift('de_inferno');
  else hotMaps.push('de_inferno');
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
  catalog.maps.push(...plan.maps);
  return Buffer.from(JSON.stringify(catalog));
}
