import { streetGeometry, streetTexture } from './street-geometry.js';
import { floorHeight } from '../shared/physics.js';
import { BoxGeometry, Color, Float32BufferAttribute, InstancedMesh, Mesh, MeshStandardMaterial, PlaneGeometry, ShaderMaterial } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { entityForm, maxSceneProps } from '../shared/entity-forms.js';

const batchCapacity = maxSceneProps + 8; // allow for every seat, even if all share a form

// The server sorts props by opaque ID, so most slots stay put between frames.
// InstancedMesh initializes every slot to identity. Only translation and the
// contact width/depth can vary. Compare in GPU precision to avoid false changes.
function place(batch, x, y, z, width = 1, depth = 1) {
  const offset = batch.count++ * 16;
  const data = batch.instanceMatrix.array;
  if (data[offset + 12] === Math.fround(x) && data[offset + 13] === Math.fround(y) &&
      data[offset + 14] === Math.fround(z) && data[offset] === Math.fround(width) &&
      data[offset + 10] === Math.fround(depth)) return;
  data[offset] = width;
  data[offset + 10] = depth;
  data[offset + 12] = x;
  data[offset + 13] = y;
  data[offset + 14] = z;
  batch.userData.changed = true;
}

// One draw per crate. Keep the origin at the base and the braces inside the hit box.
function crateGeometry({ width, height, depth }) {
  const parts = [];
  function plank(w, h, d, x, y, z, tint, tilt = 0, side = false) {
    const part = new BoxGeometry(w, h, d);
    const color = new Color(tint);
    const colors = new Float32BufferAttribute(new Float32Array(part.attributes.position.count * 3), 3);
    for (let i = 0; i < colors.count; i++) colors.setXYZ(i, color.r, color.g, color.b);
    part.setAttribute('color', colors);
    part.rotateZ(tilt).rotateY(side ? Math.PI / 2 : 0).translate(x, y, z);
    parts.push(part);
  }
  const rim = Math.min(width, height, depth) * 0.1;
  const inset = rim * 0.35;
  const board = (height - rim * 2) / 5;
  for (let i = 0; i < 5; i++) {
    plank(width - inset * 2, board, depth - inset * 2, 0, rim + board * (i + 0.5), 0, i % 2 ? 0x99653c : 0xb57d4b);
  }
  for (const y of [rim / 2, height - rim / 2]) plank(width, rim, depth, 0, y, 0, 0x80502d);
  for (const sign of [-1, 1]) {
    const x = sign * (width - rim) / 2;
    for (const z of [1, -1]) plank(rim, height - 2 * rim, rim, x, height / 2, z * (depth - rim) / 2, 0xc08d54);
    for (const side of [false, true]) {
      const span = (side ? depth : width) - 2 * rim;
      const rise = height - 2 * rim;
      const edge = sign * ((side ? width : depth) - inset) / 2;
      plank(Math.hypot(span, rise), rim, inset, side ? edge : 0, height / 2, side ? 0 : edge,
        0xe0b274, sign * Math.atan2(rise, span), side);
    }
  }
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return geometry;
}

// One soft contact pass for all silhouettes. Only stamp surfaces immediately
// below the feet. A jumping player gets no floating shadow or mark downstairs.
function contactBatch() {
  const geometry = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const material = new ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    vertexShader: `
      varying vec2 offset;
      void main() {
        offset = uv * 2. - 1.;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 offset;
      void main() {
        float fade = 1. - smoothstep(.16, 1., dot(offset,offset));
        gl_FragColor = vec4(.09,.055,.035,.52 * fade * fade);
      }`,
  });
  const batch = new InstancedMesh(geometry, material, batchCapacity);
  batch.count = 0;
  return batch;
}

// Props have their own opaque IDs. Never resolve them against the player roster.
export class EntityViews {
  constructor(scene) {
    this.scene = scene;
    this.nodes = new Map();
    this.seen = new Set();
    this.batches = new Map();
    this.feet = new Map();
  }

  contact(id, form, x, y, z) {
    const batch = this.contacts;
    if (!batch || batch.count >= batch.instanceMatrix.count) return;
    let point = this.feet.get(id);
    if (!point || point.x !== x || point.y !== y || point.z !== z) {
      point = { x, y, z, floor: floorHeight(x, z, y + .045, .12) };
      this.feet.set(id, point);
    }
    if (point.floor === null) return;
    place(batch, x, point.floor + .006, z, form.width * 1.78, form.depth * 1.78);
  }

  sync(props) {
    if (!this.scene) return;
    if (!Array.isArray(props) || !props.length) return this.clear();
    for (const batch of this.batches.values()) batch.count = 0;
    for (const prop of props) {
      if (!prop || typeof prop.id !== 'string' || !prop.id || this.seen.has(prop.id)) continue;
      const { id, x, y, z } = prop;
      const form = entityForm(prop.form);
      if (!form || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      this.seen.add(id);
      if (form.id !== 'crate') {
        // One instanced draw per silhouette, mixing scene and player props.
        let batch = this.batches.get(form.id);
        if (!batch) {
          const { attachReceiver, streetAssets } = this.scene.userData;
          const asset = streetAssets?.get(form.id);
          if (!this.contacts && attachReceiver) {
            this.contacts = contactBatch();
            this.batches.set('contacts', this.contacts);
          }
          if (!asset && !this.streetMaterial) {
            this.streetMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: .88, map: streetTexture() });
            attachReceiver?.(this.streetMaterial);
          }
          batch = new InstancedMesh(asset?.geometry ?? streetGeometry(form), asset?.material ?? this.streetMaterial, batchCapacity);
          batch.userData.borrowed = !!asset;
          batch.count = 0;
          this.batches.set(form.id, batch);
        }
        if (batch.count < batch.instanceMatrix.count) {
          place(batch, x, y, z);
          this.contact(id, form, x, y, z);
        }
        const previous = this.nodes.get(id);
        if (previous) {
          previous.removeFromParent();
          this.nodes.delete(id);
        }
        continue;
      }
      let mesh = this.nodes.get(id);
      if (!mesh) {
        this.material ??= new MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
        this.geometry ??= crateGeometry(form);
        mesh = new Mesh(this.geometry, this.material);
        this.nodes.set(id, mesh);
        this.scene.add(mesh);
      }
      mesh.position.set(x, y, z);
    }
    for (const [id, mesh] of this.nodes) {
      if (this.seen.has(id)) continue;
      mesh.removeFromParent();
      this.nodes.delete(id);
    }
    for (const batch of this.batches.values()) {
      if (!batch.count) batch.removeFromParent();
      else {
        if (batch.userData.changed || batch.userData.used !== batch.count) {
          batch.instanceMatrix.clearUpdateRanges();
          batch.instanceMatrix.addUpdateRange(0, batch.count * 16);
          batch.instanceMatrix.needsUpdate = true;
          batch.boundingSphere = null;
          batch.boundingBox = null;
          batch.userData.changed = false;
          batch.userData.used = batch.count;
        }
        if (!batch.parent) this.scene.add(batch);
      }
    }
    for (const id of this.feet.keys()) if (!this.seen.has(id)) this.feet.delete(id);
    this.seen.clear();
  }

  clear() {
    for (const mesh of this.nodes.values()) mesh.removeFromParent();
    this.nodes.clear();
    this.feet.clear();
    for (const batch of this.batches.values()) batch.removeFromParent();
  }

  dispose() {
    if (!this.scene) return;
    this.clear();
    for (const batch of this.batches.values()) {
      if (!batch.userData.borrowed) batch.geometry.dispose();
      batch.dispose();
    }
    this.batches.clear();
    this.geometry?.dispose();
    this.material?.dispose();
    this.contacts?.material.dispose();
    this.contacts = null;
    this.streetMaterial?.map.dispose();
    this.streetMaterial?.dispose();
    this.geometry = this.material = this.streetMaterial = this.scene = null;
  }
}
