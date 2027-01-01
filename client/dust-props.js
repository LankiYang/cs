import { BufferGeometry, Float32BufferAttribute, Matrix3, MeshLambertMaterial, Vector3 } from 'three';
import { entityForm } from '../shared/entity-forms.js';

// Perf.8 merges scenery by finish. Locate one example per form in world
// metres. Reject a changed cut instead of rendering fragments of a neighbour.
// Form, albedo key, triangle count, min XYZ, max XYZ, optional radial limit.
const samples = [
  ['oilDrum', '25c15e6387f1e2da', 658, [5.37,-.01,-12.20], [6.16,1.15,-11.42]],
  ['basket', '60ee2755300eb0f1', 543, [13.52,2.43,-65.52], [14.52,3.52,-64.52]],
  ['streetJar', 'd6adab183dce41d7', 278, [4.73,4.88,28.61], [5.24,5.69,29.13]],
  ['clayPot', 'd6adab183dce41d7', 568, [-18.67,3.22,27.71], [-17.90,4.13,28.43]],
  ['gasCylinder', 'c731234475e732fb', 591, [14.638,-.01,-39.567], [15.13,.75,-39.073], .258],
  ['grainSack', '0795a26efe6d1a10', 1248, [33.75,2.89,-72.65], [34.62,4.08,-71.82]],
  ['planter', 'e32fcf5f590ae2ba', 274, [-25.25,3.24,4.11], [-24.65,3.80,4.70], .31],
  ['timberCrate', '6bfecc84b9c3d7df', 244, [-9.03,-3.21,-35.845], [-8.15,-1.574,-34.972]],
  ['supplyCrate', '1687f77ad619a42f', 327, [-49.92,.83,-79.61], [-48.07,1.79,-77.77]],
  // Vertex-painted street batches have no texture. Filter by the size of
  // their original index buffer to avoid scanning unrelated city blocks.
  ['tireStack', 93863, 482, [4.72,4.76,-1.96], [5.69,5.05,-.99]],
  ['cementBags', 111332, 880, [-35.66,4.25,-45.09], [-35.04,4.86,-43.91]],
  ['trashBag', 111332, 928, [-36.74,.17,-1.23], [-35.90,.98,-.60]],
];

function extract(mesh, form, faces, min, max, radius) {
  const { index, attributes: { position, normal, uv, color } } = mesh.geometry;
  if (!position || !index || index.count < faces * 3) return null;
  if (mesh.material.map && !uv) return null;
  if (!mesh.material.map && (!color || uv || normal)) return null;
  const point = new Vector3();
  const inside = new Uint8Array(position.count);
  const cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2;
  for (let i = 0; i < position.count; i++) {
    const { x, y, z } = point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
    inside[i] = x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] &&
      z >= min[2] && z <= max[2] && (!radius || (x - cx) ** 2 + (z - cz) ** 2 <= radius ** 2);
  }
  const selected = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    if (inside[a] && inside[b] && inside[c]) selected.push(a, b, c);
  }
  if (selected.length !== faces * 3) return null;

  // Decode normalized attributes once. Keep the texture's own UV transform.
  const positions = [], normals = [], coords = [], colors = [], indices = [];
  const transform = new Matrix3().getNormalMatrix(mesh.matrixWorld);
  const vertices = new Map();
  for (const i of selected) {
    if (!vertices.has(i)) {
      vertices.set(i, positions.length / 3);
      point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).toArray(positions, positions.length);
      if (uv) coords.push(uv.getX(i), uv.getY(i));
      else colors.push(color.getX(i), color.getY(i), color.getZ(i));
      if (normal) point.fromBufferAttribute(normal, i).applyNormalMatrix(transform).toArray(normals, normals.length);
    }
    indices.push(vertices.get(i));
  }
  // Stack four copies of the street tyre into one indexed draw.
  if (form.id === 'tireStack') {
    const count = vertices.size;
    for (let layer = 1; layer < 4; layer++) {
      for (let i = 0; i < count * 3; i += 3) {
        positions.push(positions[i], positions[i + 1] + layer * .28, positions[i + 2]);
        colors.push(colors[i], colors[i + 1], colors[i + 2]);
      }
      for (let i = 0; i < selected.length; i++) indices.push(indices[i] + layer * count);
    }
  }
  const geometry = new BufferGeometry().setIndex(indices);
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  if (uv) geometry.setAttribute('uv', new Float32BufferAttribute(coords, 2));
  else geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  if (normal) geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  else geometry.computeVertexNormals();
  if (form.id === 'cementBags') geometry.rotateY(Math.PI / 2);
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const size = box.getSize(new Vector3());
  if (!(Math.min(size.x, size.y, size.z) > .1)) {
    geometry.dispose();
    return null;
  }
  const center = box.getCenter(point);
  geometry.translate(-center.x, -box.min.y, -center.z);
  geometry.scale(form.width / size.x, form.height / size.y, form.depth / size.z);
  return geometry;
}

// Run at map mount, before visibility culling rewrites the street indices.
// The map owns these meshes across scenery, decoys, team views and HUD cards.
export function dustProps(root, attachReceiver) {
  const assets = new Map();
  const materials = new Map();
  root.traverse(mesh => {
    const source = mesh.material;
    if (!mesh.isMesh || !source || mesh.isInstancedMesh || mesh.name === 'Static tile batch') return;
    const cell = mesh.name.startsWith('static_refit_') && !mesh.geometry.attributes.repairUV;
    if (!cell && !source.map) return;
    const finish = cell ? mesh.geometry.index?.count / 3 : source.map.name;
    for (const [id, key, faces, min, max, radius] of samples) {
      if (assets.has(id)) continue;
      if (finish !== (typeof key === 'number' ? key : 'prop-' + key + '.webp')) continue;
      const geometry = extract(mesh, entityForm(id), faces, min, max, radius);
      if (!geometry) continue;
      // The original rounded props already use instancing-aware receivers.
      // Baked street batches need their own dynamic lighting, sharing albedo.
      let material = source;
      if (source.isMeshBasicMaterial) {
        if (!materials.has(source)) {
          // The static street shader uses flat face normals. Smooth normals
          // would turn the folded bags and tyre walls into round balloons.
          const dynamic = new MeshLambertMaterial({
            map: source.map, side: source.side, vertexColors: !source.map, flatShading: true,
          });
          attachReceiver(dynamic);
          materials.set(source, dynamic);
        }
        material = materials.get(source);
      }
      assets.set(id, { geometry, material });
    }
  });
  return {
    assets,
    dispose() {
      for (const asset of assets.values()) asset.geometry.dispose();
      for (const material of materials.values()) material.dispose();
      assets.clear();
      materials.clear();
    },
  };
}
