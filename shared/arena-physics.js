import { BoxGeometry, Vector3 } from 'three';
import { initPhysics, stepPlayer, JUMP_SPEED } from './physics.js';
import { wallPositions } from './arena-walls.js';
import { entityForm } from './entity-forms.js';
import { propCollision } from './prop-collision.js';
import { tickRate } from './arena.js';

// Read the source mesh before the client batches geometry or adds decorative ladders.
export function arenaPositions(scene, exclude = [], walls = []) {
  scene.updateMatrixWorld(true);
  const meshes = [];
  let size = walls.length * 18;
  scene.traverseVisible((o) => {
    if (!o.isMesh || exclude.includes(o.name)) return;
    meshes.push(o);
    size += (o.geometry.index?.count ?? o.geometry.attributes.position.count) * 3;
  });
  const positions = new Float32Array(size);
  const v = new Vector3();
  let offset = 0;
  for (const o of meshes) {
    const g = o.geometry, pos = g.attributes.position;
    for (let i = 0; i < (g.index?.count ?? pos.count); i++) {
      v.fromBufferAttribute(pos, g.index ? g.index.getX(i) : i).applyMatrix4(o.matrixWorld);
      v.toArray(positions, offset);
      offset += 3;
    }
  }
  for (const wall of walls) {
    const vertices = wallPositions(wall);
    positions.set(vertices, offset);
    offset += vertices.length;
  }
  return positions;
}

export function initArenaPhysics({ key, ladders, boxes, walls = [] }, positions) {
  const triangles = positions ?? boxes.flatMap(([x, y, z, w, h, d]) =>
    Array.from(new BoxGeometry(w, h, d).translate(x, y, z).toNonIndexed().attributes.position.array)
  ).concat(walls.flatMap(wallPositions));
  if (!triangles.length || triangles.length % 9 || !triangles.every(Number.isFinite))
    throw Error('Invalid map geometry');
  initPhysics(triangles, null, {
    mapPatches: false, copyPositions: false, customLadders: ladders, airMovement: 'source',
    map: { id: 'infection_' + key, sourceSha256: 'local' },
  });
  return triangles.length / 9;
}

export function stepRole(body, input, jumpScale, formId = null, props = [], anchored = false) {
  const grounded = body.grounded;
  // Prop precision movement is predicted and simulated with identical controls.
  const shape = entityForm(formId);
  if (shape && !anchored && shape.id !== 'crate' && input.walk && grounded)
    input = { ...input, speedScale: (input.speedScale ?? 1) * (input.jump ? 0.08 : 0.35), jump: false };
  stepPlayer(body, input, 1 / tickRate, shape, propCollision(props), anchored);
  if (grounded && !body.grounded && body.vy > JUMP_SPEED - 1)
    body.vy += JUMP_SPEED * (Math.sqrt(jumpScale) - 1);
}
