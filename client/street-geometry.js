import {
  BoxGeometry, Color, DataTexture, Float32BufferAttribute, LinearFilter,
  LinearMipmapLinearFilter, RepeatWrapping,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildStreetProp } from './street-props.js';

// Horizontal strips wrap around each vessel. The inset keeps bilinear taps
// inside the strip and the similar average tones blend at distant mip levels.
const size = 128;
const strips = { grain: [0, 48], enamel: [48, 80], reed: [80, 112], tread: [112, size] };

// One small linear albedo map shared by all static and playable props.
// Seeded grain keeps the same surface on every client and after disposal.
export function streetTexture() {
  const data = new Uint8Array(size * size * 4);
  let seed = 1317;
  const grain = Float32Array.from({ length: size * size }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 4294967296 - .5;
  });
  function noise(x, y, scale) {
    const u = x % scale / scale, v = y % scale / scale;
    const left = x - x % scale, right = (left + scale) % size;
    const top = y - y % scale, bottom = (top + scale) % size;
    const row = j => grain[j * size + left] * (1 - u) + grain[j * size + right] * u;
    return row(top) * (1 - v) + row(bottom) * v;
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    const coarse = noise(x, y, 8), fine = noise(x, y, 2);
    let value = 214 + noise(x, y, 32) * 63 + coarse * 55 + fine * 49 + grain[i] * 65;
    let oxide = 0;
    if (y >= strips.tread[0]) {
      // Paired directional cuts separated by two circumferential channels.
      const side = Math.abs(y - 119.5);
      const cut = (x + Math.floor(side) + (y < 120 ? 0 : 3)) % 8;
      value = 223 + grain[i] * 42 - (cut < 2 || side === 2.5 ? 87 : 0);
    } else if (y >= strips.reed[0]) {
      // A tie passes in front of alternate rows of bundled grass.
      const row = Math.floor(y / 3);
      const tie = (x + row * 4) % 8;
      const bundle = y % 3 === 0 ? 121 : 238;
      value = (tie === 0 ? 161 : tie === 1 ? 241 : bundle) + grain[i] * 63 + coarse * 66;
    } else if (y >= strips.enamel[0]) {
      // Pitted paint at the edges, a few chips in the field and drips below.
      const edge = Math.abs(y - 63.5) / 16;
      const pits = coarse * .8 + fine * .6 + grain[i] * .66 + edge ** 5 * .33;
      oxide = Math.max(0, Math.min(1, (pits - .46) * 5));
      value = 220 + coarse * 41 + fine * 41 + grain[i] * 50 + grain[48 * size + x] * edge * 49;
    }
    value = Math.min(255, value);
    data[4 * i] = value * (1 - .44 * oxide);
    data[4 * i + 1] = value * (.985 - .58 * oxide);
    data[4 * i + 2] = value * (.958 - .64 * oxide);
    data[4 * i + 3] = 255;
  }
  const texture = new DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.generateMipmaps = true;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.needsUpdate = true;
  return texture;
}

// Normalize around the bottom face, then apply the authoritative hull dimensions.
// Bake dust, contact shade and weathering at build time, never in the render loop.
export function streetGeometry({ id, width, height, depth }) {
  const parts = [];
  const wood = id === 'supplyCrate' || id === 'timberCrate' || id === 'marketFruit';
  function part(geometry, color, x, y, z, surface = 'grain') {
    geometry.translate(x, y, z);
    const { position, normal, uv } = geometry.attributes;
    const c = new Color(color);
    const colors = new Float32BufferAttribute(new Float32Array(position.count * 3), 3);
    const rounded = geometry.type === 'CylinderGeometry' || geometry.type === 'LatheGeometry';
    const [start, end] = strips[surface];
    for (let i = 0; i < position.count; i++) {
      const h = position.getY(i), px = position.getX(i), pz = position.getZ(i);
      const occlusion = .58 + .42 * Math.min(1, h * 4);
      const dust = (id === 'tireStack' ? .006 : .026) * Math.max(0, normal.getY(i));
      const age = .97 + .083 * Math.sin(px * 23 + h * 42 + pz * 13);
      const light = occlusion * age;
      colors.setXYZ(i, light * c.r + dust, light * c.g + dust * .78, light * c.b + dust * .5);
      let u = uv.getX(i), v = uv.getY(i);
      if (surface === 'enamel') {
        // Each pressed panel starts at a different point in the chipped paint.
        u = 2 * u + y * 1.36;
      } else if (surface === 'reed') {
        u = 2 * u + .005 * Math.sin(h * 37);
      } else if (surface === 'tread') {
        u = u * 3 + h * .28;
      } else if (rounded && Math.abs(normal.getY(i)) < .98) {
        v = h;
      } else if (wood && geometry.type === 'BoxGeometry') {
        // Run the grain along the board, offsetting adjacent boards.
        const { width, depth, height } = geometry.parameters;
        const vertical = height > Math.max(width, depth);
        u = u * (vertical ? 1.65 : .21) + x + y + z;
        v *= vertical ? .36 : 1;
      } else {
        // Keep grain compact on flat panels and circular lids.
        u = u * .4 + x + y + z;
      }
      uv.setXY(i, u, (start + 2 + v * (end - start - 4)) / size);
    }
    geometry.setAttribute('color', colors);
    parts.push(geometry);
  }
  function box(w, h, d, y, color, x = 0, z = 0, tilt = 0) {
    part(new BoxGeometry(w, h, d).rotateZ(tilt), color, x, y, z);
  }
  buildStreetProp(id, { part, box });
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return geometry.scale(width, height, depth);
}
