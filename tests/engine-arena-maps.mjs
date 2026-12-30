import test from 'node:test';
import assert from 'node:assert/strict';
import { createMapLoader, publicMapConfig } from '../server/engine/arena-maps.js';
import { spawnFor } from '../server/engine/arena-world.js';
import { loadMap, spawnFor as originalSpawnFor } from '../server/infection/maps.js';

const yard = {
  center: [0, 0],
  boxes: [[0, -0.5, 0, 24, 1, 24], [2.5, 1.5, 0, 1, 3, 4]],
  // Two distinct safe positions, one near-duplicate and one overlapping the wall face.
  points: [[5, 0, 0], [0, 0, -10], [5.2, 0, 0], [3.1, 0, 0]],
};
const loadYard = createMapLoader({ yard }, 2);

test('Arena map registries set their own minimum number of safe spawns', async () => {
  const map = await loadYard('yard');
  assert.deepEqual(map.spawns.map(p => [p.x, p.z]), [[5, 0], [0, -10]]);
  await assert.rejects(loadYard('depot'), /Unknown map/);
  await assert.rejects(loadMap('yard', undefined, { yard }), /Need 16 safe spawns, found 2/);
});

test('A solid box cannot contain a spawn, but its roof remains walkable', async () => {
  const tower = {
    center: [0, 0],
    boxes: [yard.boxes[0], [0, 1.5, 0, 4, 3, 4]],
    points: [[0, 0, 0], [0, 3, 0], [4, 0, 0]],
  };
  const { spawns } = await loadYard('tower', undefined, { tower });
  assert.deepEqual(spawns.map(p => [p.x, Math.round(p.y), p.z]), [[0, 3, 0], [4, 0, 0]]);
});

test('Respawn selection accounts for occupancy and enemy sightlines on the loaded map', async () => {
  const { spawns } = await loadYard('yard');
  const [covered, exposed] = spawns;
  const peer = { x: 0, y: 0, z: 0, team: 'blue' };
  assert.equal(spawnFor, originalSpawnFor);
  assert.equal(spawnFor(spawns, [peer], 'red'), covered);
  assert.equal(spawnFor(spawns, [peer], 'blue'), exposed);
  assert.equal(spawnFor(spawns, [peer, { ...covered, team: 'red' }], 'red'), exposed);
});

test('Public map JSON keeps field order, AO text and no server-only data', async () => {
  const map = await loadYard('yard');
  const radar = { rows: ['012'] };
  assert.equal(publicMapConfig(map, radar).ao, null);
  const config = publicMapConfig({
    ...map, name: 'Yard', lighting: 'sky', shading: '1 0.5\n', ao: 'local/ao.txt',
    asset: Buffer.from('mesh'), defense: { posts: [] },
  }, radar);
  assert.equal(JSON.stringify(config), JSON.stringify({
    key: 'yard', name: 'Yard', center: yard.center, radar, boxes: yard.boxes,
    ladders: [], walls: [], exclude: [], lighting: 'sky', ao: '1 0.5\n',
  }));
});
