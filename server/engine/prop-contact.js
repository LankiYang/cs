import { Vector3 } from 'three';
import { propBounds } from '../../shared/prop-collision.js';
import { raycastWorldSurfaces } from '../../shared/physics.js';
import { traceBullet } from '../bullet-penetration.js';
import { rayHitActor, traceActorBullet } from './hit-shapes.js';
import { bulletDamage } from '../firearm.js';

export function propPoint(item, origin) {
  return propBounds(item).clampPoint(origin, new Vector3());
}

// Slab intersection for unit directions. Track the entry axis for grenade bounces.
export function propContact(items, origin, direction, range, ignore) {
  let nearest = null;
  outer: for (const item of items) {
    if (item === ignore) continue;
    const box = propBounds(item);
    let near = -Infinity, far = nearest?.distance ?? range, face;
    for (const axis of ['x', 'y', 'z']) {
      const d = direction[axis], low = box.min[axis] - origin[axis], high = box.max[axis] - origin[axis];
      if (!d) {
        if (low > 0 || high < 0) continue outer;
        continue;
      }
      const entry = (d > 0 ? low : high) / d;
      if (entry > near) {
        near = entry;
        face = axis;
      }
      far = Math.min(far, (d > 0 ? high : low) / d);
      if (near > far || far < 0) continue outer;
    }
    if (!face) continue;
    const normal = { x: 0, y: 0, z: 0 };
    normal[face] = -Math.sign(direction[face]);
    nearest = { item, distance: Math.max(0, near), normal };
  }
  return nearest;
}

export function propBlocked(items, start, end, ignore) {
  if (!items?.length) return false;
  const ray = new Vector3().subVectors(end, start);
  const length = ray.length();
  return length > 0 && !!propContact(items, start, ray.normalize(), length, ignore);
}

// A private marker lets the penetration solver compute the exact remaining
// damage at cover, including losses through earlier actors and map surfaces.
const stopId = Symbol('prop');
export function tracePropBullet(options, items, damage) {
  const { origin, direction, weapon, players } = options;
  const contact = propContact(items, origin, direction, weapon.range);
  if (!contact) return traceActorBullet(options);
  const { item, distance } = contact;
  const stop = { id: stopId, alive: true, team: stopId };
  const trace = traceBullet({
    ...options,
    players: [...players, stop],
    surfaces: options.surfaces?.filter(s => s.distance <= distance)
      ?? raycastWorldSurfaces(origin, direction, distance),
    rayHitPlayer(o, d, player) {
      if (player === stop) return { distance, headshot: false };
      const hit = rayHitActor(o, d, player, distance);
      return hit && hit.distance < distance ? hit : null;
    },
  });
  const index = trace.hits.findIndex(h => h.playerId === stopId);
  if (index !== -1) {
    const [hit] = trace.hits.splice(index);
    damage(item, bulletDamage(weapon, distance, false, hit.damageScale));
    trace.end = new Vector3().copy(origin).addScaledVector(direction, distance);
    trace.hitWorld = true;
  }
  return trace;
}
