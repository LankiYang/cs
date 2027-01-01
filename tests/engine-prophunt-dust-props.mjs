import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { BoxGeometry, Group, Mesh, MeshLambertMaterial, Scene, Texture, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { dustProps } from '../client/dust-props.js';
import { EntityViews } from '../client/entity-views.js';
import { applyFlatMaterials } from '../client/flat-map-renderer.js';
import { installPerf8CellBatches } from '../client/map-repairs.js';
import { parsePerf8Bundle } from '../client/perf8-map-bundle.js';
import { disposeModelSource } from '../client/resource-lifecycle.js';
import { entityForm } from '../shared/entity-forms.js';
import { dustTests } from './fixtures/dust-hunt.mjs';

// Use the installed game package. Only image decoding is replaced in Node.
async function fixture() {
  const path = resolve(process.env.PERF_MAP_ROOT || 'artifacts/performance-maps/maps-v1', 'de_dust2/render/map.p8b');
  const { baseGlb, cellsGlb, header } = parsePerf8Bundle(readFileSync(path));
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  loader.register(parser => ({
    name: 'test-albedo',
    async loadTexture(index) {
      const texture = new Texture();
      texture.name = parser.json.images[parser.json.textures[index].source].uri;
      return texture;
    },
  }));
  const parse = bytes => loader.parseAsync(Uint8Array.from(bytes).buffer, '');
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add((await parse(baseGlb)).scene);
  root.updateMatrixWorld(true);
  applyFlatMaterials(root, null, 'de_dust2');

  // Only opaque, vertex-painted cells contribute to the three untextured props.
  const { scene } = await parse(cellsGlb);
  scene.updateMatrixWorld(true);
  const cells = [];
  for (const meta of header.cellsMeta) {
    if (meta.kind !== 0) continue;
    const mesh = scene.getObjectByName(meta.meshName).getObjectByProperty('isMesh', true);
    const { index, attributes: { position, color } } = mesh.geometry;
    const pos = new Float32Array(position.count * 3);
    const rgba = new Uint8Array(position.count * 4);
    const v = new Vector3();
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).toArray(pos, i * 3);
      for (let j = 0; j < 4; j++) rgba[4 * i + j] = Math.round(color.getComponent(i, j) * 255);
    }
    cells.push({ ...meta, pos, rgba, index: index.array });
  }
  assert.ok(installPerf8CellBatches(root, { cells }));
  disposeModelSource(scene);
  return root;
}

test('Dust II loads complete, correctly sized props and keeps one owner through view changes', dustTests, async () => {
  const root = await fixture();
  const scene = new Scene();
  const actors = new EntityViews(scene), world = new EntityViews(scene);
  const dynamic = new Set();
  const pool = dustProps(root, material => dynamic.add(material));
  const names = ['streetJar', 'oilDrum', 'basket', 'clayPot', 'supplyCrate', 'gasCylinder',
    'tireStack', 'timberCrate', 'cementBags', 'planter', 'trashBag', 'grainSack'];
  assert.deepEqual(new Set(pool.assets.keys()), new Set(names));
  scene.userData.streetAssets = pool.assets;
  const props = names.map((form, x) => ({ id: String(x), x, y: 0, z: 0, form }));
  actors.sync(props);
  world.sync([...props, { ...props[0], id: 'decoy' }]);
  assert.equal(world.batches.get('streetJar').count, 2);
  const sources = new Set(), textures = new Set(), geometries = new Set();
  root.traverse(o => {
    if (!o.isMesh) return;
    sources.add(o.material);
    if (o.material.map) textures.add(o.material.map);
    geometries.add(o.geometry);
  });
  const disposed = new Map();
  function track(object) {
    if (disposed.has(object)) return;
    disposed.set(object, 0);
    object.addEventListener('dispose', () => disposed.set(object, disposed.get(object) + 1));
  }
  const v = new Vector3();
  for (const [id, { geometry, material }] of pool.assets) {
    for (const view of [world, actors]) {
      assert.equal(view.batches.get(id).geometry, geometry);
      assert.equal(view.batches.get(id).material, material);
    }
    assert.ok(!geometries.has(geometry));
    assert.ok(dynamic.has(material) || sources.has(material));
    const { width, height, depth } = entityForm(id);
    const { min, max } = geometry.boundingBox;
    const expected = [-width / 2, 0, -depth / 2, width / 2, height, depth / 2];
    [...min, ...max].forEach((n, i) => assert.ok(Math.abs(n - expected[i]) < 1e-6, id));
    const { position, normal, uv, color } = geometry.attributes;
    assert.ok(geometry.index.count / 3 <= 2000);
    assert.ok(geometry.index.array.every(index => index < position.count));
    for (let i = 0; i < position.count; i++)
      assert.ok(Math.abs(v.fromBufferAttribute(normal, i).length() - 1) < 1e-5, id);
    if (material.map) {
      assert.ok(textures.has(material.map) && uv.count === position.count && uv.array.every(Number.isFinite));
      track(material.map);
    } else assert.ok(material.vertexColors && color.count === position.count && color.array.every(Number.isFinite));
    track(geometry);
    track(material);
  }
  actors.dispose();
  world.sync(props);
  world.dispose();
  assert.ok([...disposed.values()].every(n => !n));
  pool.dispose();
  pool.dispose();
  assert.equal(pool.assets.size, 0);
  for (const [object, count] of disposed)
    assert.equal(count, object.isBufferGeometry || dynamic.has(object) ? 1 : 0);
  disposeModelSource(root);
  assert.ok([...disposed.values()].every(n => n === 1));
});

test('a changed Dust II cut falls back to a visible procedural prop', () => {
  const scene = new Scene();
  const texture = new Texture();
  texture.name = 'prop-25c15e6387f1e2da.webp';
  const changed = new Mesh(new BoxGeometry(.5, .7, .5, 10, 10, 10), new MeshLambertMaterial({ map: texture }));
  changed.position.set(5.765, .569, -11.81);
  changed.updateMatrixWorld(true);
  const pool = dustProps(changed, assert.fail);
  assert.equal(pool.assets.size, 0);
  scene.userData.streetAssets = pool.assets;
  const view = new EntityViews(scene);
  view.sync([{ id: 'barrel', form: 'oilDrum', x: 0, y: 0, z: 0 }]);
  assert.equal(scene.children.length, 1);
  assert.equal(scene.children[0].material.map.image.width, 128);
  view.dispose();
  pool.dispose();
  disposeModelSource(changed);
});
