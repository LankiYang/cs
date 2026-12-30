import { templeGeometry } from './temple-geometry.js';
import { BoxGeometry, Color, Float32BufferAttribute, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { entityForm } from '../shared/entity-forms.js';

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

// Props have their own opaque IDs. Never resolve them against the player roster.
export class EntityViews {
  constructor(scene) {
    this.scene = scene;
    this.nodes = new Map();
    this.seen = new Set();
    this.batches = new Map();
    this.matrix = new Matrix4();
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
      this.material ??= new MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
      if (form.id !== 'crate') {
        // One instanced draw per silhouette, mixing scene and player props.
        let batch = this.batches.get(form.id);
        if (!batch) {
          // 64 pieces of scenery plus eight seats, allocated once per form.
          batch = new InstancedMesh(templeGeometry(form), this.material, 72);
          batch.count = 0;
          this.batches.set(form.id, batch);
        }
        if (batch.count < batch.instanceMatrix.count)
          batch.setMatrixAt(batch.count++, this.matrix.makeTranslation(x, y, z));
        const previous = this.nodes.get(id);
        if (previous) {
          previous.removeFromParent();
          this.nodes.delete(id);
        }
        continue;
      }
      let mesh = this.nodes.get(id);
      if (!mesh) {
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
        batch.instanceMatrix.needsUpdate = true;
        batch.boundingSphere = null;
        batch.boundingBox = null;
        if (!batch.parent) this.scene.add(batch);
      }
    }
    this.seen.clear();
  }

  clear() {
    for (const mesh of this.nodes.values()) mesh.removeFromParent();
    this.nodes.clear();
    for (const batch of this.batches.values()) batch.removeFromParent();
  }

  dispose() {
    if (!this.scene) return;
    this.clear();
    for (const batch of this.batches.values()) {
      batch.geometry.dispose();
      batch.dispose();
    }
    this.batches.clear();
    this.geometry?.dispose();
    this.material?.dispose();
    this.geometry = this.material = this.scene = null;
  }
}
