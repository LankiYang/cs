import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPrivateMapRuntime } from '../private-map-runtime.js';
import { floorHeight, isHullClear } from '../../shared/physics.js';
import { MAP } from '../../shared/map-data.js';
import { huntForms } from '../../shared/entity-forms.js';
import { laddersForMap } from '../../shared/ladder-movement.js';

const defaultRoot = fileURLToPath(new URL('../../artifacts/performance-maps/maps-v1/', import.meta.url));

export function loadDustMap({ directory = resolve(process.env.PERF_MAP_ROOT || defaultRoot, 'de_dust2') } = {}) {
  const { meta, config } = loadPrivateMapRuntime(directory, { id: 'de_dust2' });
  // The private runtime normalizes spawn yaw and points blocked starts at a clear exit.
  const { bounds: navBounds, spawns: pads } = MAP;
  const spawnGroups = [[], []];
  for (const [i, team] of [pads.CT, pads.T].entries()) for (const { x, y, z, yaw } of team) {
    const floor = floorHeight(x, z, y + 0.6, 2.2);
    if (floor === null) continue;
    const p = { x, y: floor + 0.04, z, yaw };
    if (isHullClear(p) && huntForms.every(form => isHullClear(p, form.height, form))) spawnGroups[i].push(p);
  }
  if (spawnGroups.some(group => group.length < 8)) throw Error('Need 8 safe spawns per side on Dust2');
  const center = ['x', 'z'].map(k => (navBounds.min[k] + navBounds.max[k]) / 2);
  return {
    key: 'dust2', name: meta.nameZh, center, spawns: spawnGroups.flat(), spawnGroups, navBounds,
    ladders: laddersForMap(meta),
    clientAssets: (prefix, files) => ({ perf8: dustConfig(directory, config, prefix, files) }),
  };
}

// Reuse the standard worker's verified identity and the gateway's versioned
// URLs. Only direct local play needs a file allowlist on the arena host.
function dustConfig(directory, config, prefix, files) {
  const read = file => JSON.parse(readFileSync(resolve(directory, file), 'utf8'));
  const { gameplayHashes } = read('READY.json');
  const { mesh, physics, perf8 } = read('compact-manifest.json');
  const base = (prefix ? '/perf/' : '') + 'maps/de_dust2/';
  function asset(name, digest) {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('Missing Dust2 resource hash: ' + name);
    if (!prefix && files) {
      const file = resolve(directory, name.startsWith('render/') || name === 'entity-collision-policy.json'
        ? name : 'compiled/' + name);
      const type = name.endsWith('.json') ? 'application/json' : 'application/octet-stream';
      files.set('/' + base + name, [type, () => readFile(file)]);
    }
    return base + name + '?v=' + digest;
  }
  function packed(name, { bytes, sha256 }) {
    return { url: asset(name, sha256), bytes, sha256 };
  }
  return {
    ...config, flatOnly: true,
    metadataUrl: asset('map.json', gameplayHashes['map.json']),
    navUrl: asset('nav.json', gameplayHashes['nav.json']),
    physicsUrl: asset('physics.f32', gameplayHashes['physics.f32']),
    maskUrl: asset('physics-mask.u8', gameplayHashes['physics-mask.u8']),
    groupsUrl: asset('physics-groups.json', gameplayHashes['physics-groups.json']),
    policyUrl: asset('entity-collision-policy.json', gameplayHashes['entity-collision-policy.json']),
    renderUrl: base + 'render/map.gltf',
    compactRender: packed('render/map.mgp', mesh),
    compactPhysics: packed('physics.vidx', physics),
    perf8Render: packed('render/map.p8b', perf8),
  };
}
