import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mapRegistry } from '../shared/map-registry.js';
import { matchModes } from '../shared/match-modes.js';
import { syncPerf8Maps } from './perf8-maps.mjs';
import { resourceRoot, verifyScene } from '../server/map-resources.js';

const repo = fileURLToPath(new URL('../', import.meta.url));
const [command, id, mode] = process.argv.slice(2);
if (command === 'list') {
  for (const map of mapRegistry.maps) {
    const modes = Object.keys(map.routes).map(key => matchModes.modes[key].label).join(' / ');
    console.log(map.id.padEnd(14), map.format.padEnd(6), map.nameZh, modes);
  }
  console.log('独立地图', mapRegistry.maps.length);
} else if (command === 'check') {
  if (mode) mapRegistry.route(id, mode);
  const selected = id ? [mapRegistry.lookup(id)] : mapRegistry.maps;
  if (!selected[0] || (id && selected[0].id !== id)) throw Error('请使用 maps:list 中的地图 ID');
  if (selected.some(m => m.format === 'perf8')) {
    await syncPerf8Maps({ root: resolve(repo, 'artifacts/performance-maps/maps-v1'), cache: resolve(repo, '.downloads'), check: true });
  }
  for (const scene of selected.filter(m => m.format === 'glb')) {
    const root = resourceRoot();
    verifyScene(root, scene.id);
    const { loadMap } = await import('../server/infection/maps.js');
    const map = await loadMap(scene.key, root);
    if (!map.triangles || !map.shading) throw Error('Missing geometry or AO ' + scene.id);
    console.log(scene.id, '已核验地图、角色和封面，安全出生点', map.spawns.length, '碰撞三角形', map.triangles);
  }
} else throw Error('Expected list or check');
