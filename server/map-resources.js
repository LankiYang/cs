import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mapRegistry } from '../shared/map-registry.js';
import { infectionModelPath, infectionModels } from '../shared/infection-models.js';

const repo = fileURLToPath(new URL('../', import.meta.url));
export function resourceRoot(env = process.env, base = repo) {
  return resolve(base, env.INFECTION_ROOT || 'resources');
}
export function sceneFiles(id) {
  const scene = mapRegistry.lookup(id);
  if (scene?.format !== 'glb') throw Error('Unknown arena ' + id);
  const dir = 'maps/' + scene.id;
  return {
    file: dir + '/render/arena.glb', points: dir + '/navigation/spawns.json', ao: dir + '/lighting/ao.txt',
  };
}
export function arenaPreview(name, root = resourceRoot()) {
  const scene = mapRegistry.maps.find(m => m.format === 'glb' && (m.preview === name || m.cover === name));
  if (!scene) throw Error('Unknown arena preview ' + name);
  return resolve(root, 'maps', scene.id, 'previews', name);
}
export function actorFile(root, role, view) {
  return resolve(root, 'actors', infectionModelPath(role, view));
}

// Trust the checked-in manifests, including when a deployment overrides the
// asset directory. No extra reads on the game tick or per room.
function verify(root, dir, expected) {
  const manifest = JSON.parse(readFileSync(resolve(repo, 'resources', dir, 'manifest.json'), 'utf8'));
  if (manifest.schemaVersion !== 1 || Object.keys(manifest.files).length !== expected.length)
    throw Error('Invalid resource manifest ' + dir);
  for (const path of expected) {
    const pin = manifest.files[path];
    const bytes = readFileSync(resolve(root, dir, path));
    if (bytes.length !== pin?.bytes || createHash('sha256').update(bytes).digest('hex') !== pin.sha256)
      throw Error('Resource mismatch ' + dir + '/' + path);
  }
}
export function verifyScene(root, id, { logicOnly = false } = {}) {
  const scene = mapRegistry.lookup(id);
  const paths = Object.values(sceneFiles(id));
  const dir = 'maps/' + scene.id;
  verify(root, dir, [...paths.map(p => p.slice(dir.length + 1)),
    'previews/' + scene.preview, 'previews/' + scene.cover]);
  if (!logicOnly) verify(root, 'actors', Object.keys(infectionModels).flatMap(role =>
    ['first', 'third'].map(view => infectionModelPath(role, view))));
}
