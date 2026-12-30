import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { arenaPositions, initArenaPhysics } from '../../shared/arena-physics.js';
import { isHullClear, floorHeight, raycastWorld, STAND_HEIGHT } from '../../shared/physics.js';

async function loadGeometry(buffer, exclude, walls) {
  const view = new DataView(buffer);
  const len = view.getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, len)));
  // Only embedded, static triangles. Do not decode images or fetch external URIs in the server.
  if (doc.buffers.length !== 1 || doc.buffers[0].uri || doc.skins?.length)
    throw Error('Expected self-contained static GLB');
  delete doc.images;
  delete doc.textures;
  delete doc.materials;
  for (const mesh of doc.meshes) for (const p of mesh.primitives) delete p.material;
  const bytes = new Uint8Array(buffer);
  bytes.fill(32, 20, 20 + len);
  bytes.set(new TextEncoder().encode(JSON.stringify(doc)), 20);
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const { scene } = await new GLTFLoader().parseAsync(buffer, '');
  return arenaPositions(scene, exclude, walls);
}

// Each worker owns one collision world. Rooms on that worker share the map.
// The content registry sets its spawn requirement, independent of the loader.
export function createMapLoader(defaultRegistry, requiredSpawns) {
  if (!Number.isSafeInteger(requiredSpawns) || requiredSpawns < 1) throw Error('Invalid spawn count');
  return async function loadMap(key, root, registry = defaultRegistry) {
    if (!Object.hasOwn(registry, key)) throw Error('Unknown map ' + key);
    return loadDefinition(key, root, registry[key], requiredSpawns);
  };
}

// Only expose client fields, in the order used by the packaged JSON hash.
// AO is the loaded text (or null), never the registry's local file path.
export function publicMapConfig(map, radar) {
  const { key, name, center, boxes, ladders, walls, exclude, lighting, shading } = map;
  return { key, name, center, radar, boxes, ladders, walls, exclude, lighting, ao: shading };
}

async function loadDefinition(key, root, definition, requiredSpawns) {
  const {
    name,
    center,
    boxes,
    file,
    points,
    ao,
    exclude = [],
    ladders = [],
    walls = [],
    lighting,
  } = definition;
  if (
    !Array.isArray(center) ||
    center.length !== 2 ||
    !center.every(Number.isFinite) ||
    !points ||
    !!boxes === !!file
  )
    throw Error('Invalid map definition ' + key);
  const asset = file && (await readFile(resolve(root, file)));
  const triangles = asset && await loadGeometry(
    asset.buffer.slice(asset.byteOffset, asset.byteOffset + asset.byteLength), exclude, walls
  );
  const triangleCount = initArenaPhysics({ key, ladders, boxes, walls }, triangles);
  const raw = typeof points === 'string' ? JSON.parse(await readFile(resolve(root, points), 'utf8')) : points;
  const spawns = [];
  for (const [x, h, z] of raw) {
    if (![x, h, z].every(Number.isFinite)) throw Error('Invalid spawn point');
    const floor = floorHeight(x, z, h + 0.6, 1.6);
    if (floor === null) continue;
    const p = { x, y: floor + 0.015, z, yaw: Math.atan2(x - center[0], z - center[1]) };
    // Triangle contacts miss a body fully enclosed by an authored solid.
    // Discard it before it can displace a valid roof point at the same XZ.
    const mid = p.y + STAND_HEIGHT / 2;
    if (boxes?.some(([cx, cy, cz, w, h, d]) =>
      Math.abs(x - cx) < w / 2 && Math.abs(mid - cy) < h / 2 && Math.abs(z - cz) < d / 2
    )) continue;
    const view = p.yaw;
    let best = -Infinity;
    for (let i = 0; i < 16; i++) {
      const yaw = view + (i * Math.PI) / 8;
      const clearance =
        raycastWorld({ ...p, y: p.y + 1.54 }, { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) }, 15) ?? 15;
      const score = clearance + Math.cos(view - yaw) * 4;
      if (score > best) {
        best = score;
        p.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
      }
    }
    if (isHullClear(p) && !spawns.some((q) => Math.hypot(x - q.x, z - q.z) < 0.85)) spawns.push(p);
  }
  if (spawns.length < requiredSpawns) throw Error('Need ' + requiredSpawns + ' safe spawns, found ' + spawns.length);
  const shading = ao ? await readFile(resolve(root, ao), 'utf8').catch(() => null) : null;
  return {
    key,
    name,
    boxes,
    center,
    ladders,
    walls,
    defense: definition.defense,
    exclude,
    lighting,
    spawns,
    asset,
    shading,
    triangles: triangleCount,
  };
}
