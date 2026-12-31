import { PERFORMANCE_MAPS } from './performance-map-pool.js';
import { arenaScenes, matchModes } from './match-modes.js';

// Standard maps already have a complete release lock. Do not copy their hashes
// into the arena catalogue or add worker flags to browser-facing descriptors.
export function createMapRegistry(standard = PERFORMANCE_MAPS, arenas = arenaScenes) {
  const byId = new Map(), byRoute = new Map();
  const standardModes = matchModes.ids.filter(id => matchModes.modes[id].standard);
  const add = (map, format, routes) => {
    if (!/^de_[a-z0-9_]+$/.test(map.id) || byId.has(map.id) || !Object.keys(routes).length)
      throw Error('Invalid or duplicate map ' + map.id);
    const record = Object.freeze({ ...map, format, routes: Object.freeze({ ...routes }) });
    byId.set(map.id, record);
    for (const [mode, route] of Object.entries(routes)) {
      const runtime = format === 'perf8' && route === map.id ? 'standard' : 'arena';
      if (matchModes.modes[mode]?.runtime !== runtime || !/^de_[a-z0-9_]+$/.test(route) ||
          (byRoute.has(route) && byRoute.get(route) !== record)) throw Error('Invalid map route ' + route);
      byRoute.set(route, record);
    }
  };
  // A room can use arena rules on an existing Perf8 map. Give the worker its
  // own route while keeping one physical record and the standard map ID intact.
  const shared = new Map();
  for (const scene of arenas) if (scene.format === 'perf8') {
    if (shared.has(scene.id) || !standard.some(m => m.id === scene.id)) throw Error('Invalid shared map ' + scene.id);
    for (const [mode, id] of Object.entries(scene.routes)) {
      if (matchModes.modes[mode]?.runtime !== 'arena' || id === scene.id) throw Error('Invalid map route ' + id);
    }
    shared.set(scene.id, scene);
  }
  for (const map of standard) {
    const scene = shared.get(map.id);
    add(scene ? { ...scene, ...map } : map, 'perf8', {
      ...Object.fromEntries(standardModes.map(id => [id, map.id])), ...scene?.routes,
    });
  }
  for (const map of arenas) if (map.format !== 'perf8') add(map, 'glb', map.routes);
  for (const [id, map] of byId) if (byRoute.get(id) !== map) throw Error('Missing canonical route ' + id);
  return Object.freeze({
    maps: Object.freeze([...byId.values()]),
    lookup: id => byRoute.get(id),
    route(id, mode) {
      const map = byId.get(id);
      if (!map || !Object.hasOwn(map.routes, mode)) throw Error('Unsupported map/mode ' + id + '/' + mode);
      return map.routes[mode];
    },
  });
}
export const mapRegistry = createMapRegistry();
