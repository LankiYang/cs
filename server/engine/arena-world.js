import { Vector3 } from 'three';
import { PLAYER_RADIUS, STAND_HEIGHT, raycastWorld } from '../../shared/physics.js';
import { propBounds } from '../../shared/prop-collision.js';
import { defaultFactions } from './factions.js';
import { propBlocked } from './prop-contact.js';

export const eye = b => new Vector3(b.x, b.y + b.height - 0.17, b.z);
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Keep authored map geometry shared. Callers testing a particular target
// (e.g. a destructible crate) can omit that shape from the occlusion test.
export function clearLine(from, to, items, ignore) {
  const dir = new Vector3().subVectors(to, from);
  const length = dir.length();
  return (length < 0.001 || raycastWorld(from, dir, length - 0.01) === null)
    && !propBlocked(items, from, to, ignore);
}

// Rank respawns by free space and enemy sightlines against static terrain.
export function spawnFor(spawns, others, team, factions = defaultFactions) {
  let best,
    rank = -Infinity;
  for (const point of spawns) {
    let near = 30,
      visible = 0;
    for (const q of others) {
      const d = Math.hypot(q.x - point.x, q.z - point.z, q.y - point.y);
      if (d < 1.4) {
        near = -100;
        break;
      }
      near = Math.min(near, d);
      if (d < 23 && factions.relation(q.team, team) === 'hostile' &&
          clearLine({ ...q, y: q.y + 1.45 }, { ...point, y: point.y + 1.45 }))
        visible++;
    }
    const score = near - visible * 7;
    if (score > rank) {
      best = point;
      rank = score;
    }
  }
  return best;
}

// Sweep the standing hull along a graph edge, in foot coordinates.
// A ray at eye height alone misses low cover. A swept bounding rectangle
// alone would reject diagonal paths that clear the corner. Allow face contact.
const epsilon = 1e-6;
const axes = ['x', 'z', 'y'];
export function crosses(box, from, to, radius) {
  let near = 0, far = 1;
  for (const axis of axes) {
    const start = from[axis], delta = to[axis] - start;
    const lo = box.min[axis] - (axis === 'y' ? STAND_HEIGHT : radius) + epsilon;
    const hi = box.max[axis] + (axis === 'y' ? 0 : radius) - epsilon;
    if (!delta) {
      if (start < lo || start > hi) return false;
      continue;
    }
    const a = (lo - start) / delta, b = (hi - start) / delta;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
    if (near > far) return false;
  }
  return true;
}

export class ArenaWorld {
  #layout;
  #boxes;
  constructor(sceneProps, entityViews) {
    this.sceneProps = sceneProps;
    this.entityViews = entityViews;
  }
  get items() { return this.sceneProps.items; }
  get hasMasks() { return this.entityViews.hasMasks; }
  canIdentify(viewer, target) { return this.entityViews.canIdentify(viewer, target.id); }
  clearLine(from, to) { return clearLine(from, to, this.items); }
  blocked(from, to, padding = 0) {
    const items = this.items;
    if (!items.length) return false;
    if (items !== this.#layout) {
      this.#layout = items;
      this.#boxes = items.map(propBounds);
    }
    const radius = PLAYER_RADIUS + padding;
    const left = Math.min(from.x, to.x) - radius, right = Math.max(from.x, to.x) + radius;
    const back = Math.min(from.z, to.z) - radius, front = Math.max(from.z, to.z) + radius;
    for (const box of this.#boxes) {
      if (box.min.x >= right || box.max.x <= left || box.min.z >= front || box.max.z <= back) continue;
      if (crosses(box, from, to, radius)) return true;
    }
    return false;
  }
}
