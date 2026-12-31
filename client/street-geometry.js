import {
  BoxGeometry, Color, DataTexture, Float32BufferAttribute, LinearFilter,
  LinearMipmapLinearFilter, RepeatWrapping,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildStreetProp } from './street-props.js';

// One small seamless linear albedo map shared by all static and playable props.
// Seeded grain keeps the same surface on every client and after disposal.
export function streetTexture() {
  const size = 128, data = new Uint8Array(size * size * 4);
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
    const wear = noise(x, y, 32) * 77 + noise(x, y, 8) * 62 + noise(x, y, 2) * 46;
    const value = Math.min(255, 213 + wear + grain[i] * 55);
    data[4 * i] = value;
    data[4 * i + 1] = value * .985;
    data[4 * i + 2] = value * .958;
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
  const wood = id === 'supplyCrate' || id === 'timberCrate';
  function part(geometry, color, x, y, z) {
    geometry.translate(x, y, z);
    const { position, normal, uv } = geometry.attributes;
    const c = new Color(color);
    const colors = new Float32BufferAttribute(new Float32Array(position.count * 3), 3);
    const cylinder = geometry.type === 'CylinderGeometry';
    for (let i = 0; i < position.count; i++) {
      const h = position.getY(i), px = position.getX(i), pz = position.getZ(i);
      const occlusion = .63 + .37 * Math.min(1, h * 4);
      const dust = .04 * Math.max(0, normal.getY(i));
      const age = .96 + .075 * Math.sin(px * 23 + h * 42 + pz * 13);
      const light = occlusion * age;
      colors.setXYZ(i, light * c.r + dust, light * c.g + dust * .78, light * c.b + dust * .5);
      if (cylinder && Math.abs(normal.getY(i)) < .98)
        uv.setXY(i, uv.getX(i) * 3, h * 1.45);
      else if (wood) {
        // Run the grain along the board, offsetting adjacent boards.
        const vertical = geometry.parameters.height > geometry.parameters.width;
        uv.setXY(i, uv.getX(i) * (vertical ? 3 : .65) + x, uv.getY(i) * (vertical ? .65 : 3) + y);
      }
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
