import { entityForm } from '../../shared/entity-forms.js';
import { intersects, overlapsProp } from '../../shared/prop-collision.js';
import { hullFor, isHullClear, PLAYER_RADIUS, STAND_HEIGHT } from '../../shared/physics.js';

// Read live poses for separation. A box may have just been moved by the
// solver, so the colliders sampled for the beginning of the tick are stale.
function overlapsActors(point, height, shape, others, self, partner) {
  const hull = hullFor(point, height, shape);
  for (const a of others) {
    if (a === self || a === partner) continue;
    if (intersects(hull, hullFor(a.body, a.body.height, entityForm(a.form)))) return true;
  }
  return false;
}

export function fitsAmongActors(actor, shape, others, scenery) {
  const height = shape?.height ?? STAND_HEIGHT;
  return !overlapsProp(actor.body, height, shape, scenery) &&
    !overlapsActors(actor.body, height, shape, others, actor);
}

// Validate before changing the network identity or the rewind history. Never
// let a rejected expansion silently change what a viewer sees or can hit.
export function changeBodyForm(actor, formId, retiring = false) {
  const body = actor.body;
  const form = entityForm(formId);
  const height = form?.height ?? STAND_HEIGHT;
  if (!retiring && (body.ladderId || body.objectiveLocked || !isHullClear(body, height, form))) return false;
  body.crouch = false;
  body.height = height;
  actor.form = formId;
  actor.formRevision = (actor.formRevision ?? 0) + 1;
  return true;
}

function moveAside(actor, shape, dx, dz, props, boxes, partner) {
  if (actor.anchored) return false;
  const { body } = actor;
  const x = body.x + dx, z = body.z + dz;
  const next = { x, y: body.y, z };
  if (!isHullClear(next, body.height, shape)) return false;
  if (overlapsProp(next, body.height, shape, props)) return false;
  if (boxes?.length && overlapsActors(next, body.height, shape, boxes, actor, partner)) return false;
  body.x = x;
  body.z = z;
  return true;
}

// Horizontal separation only. A second actor cannot be used as a step
// through a ceiling. Ordinary players keep the original circular separation.
export function separateActors(actors, props = []) {
  const boxes = actors.some(a => a.form) ? actors.filter(a => a.form) : null;
  for (let i = 0; i < actors.length; i++) {
    const a = actors[i].body;
    for (let j = i + 1; j < actors.length; j++) {
      const b = actors[j].body;
      if (a.y >= b.y + b.height || b.y >= a.y + a.height) continue;
      const dx = a.x - b.x, dz = a.z - b.z;
      const left = entityForm(actors[i].form), right = entityForm(actors[j].form);
      let x, z;
      if (left || right) {
        const overlapX = ((left?.width ?? 2 * PLAYER_RADIUS) + (right?.width ?? 2 * PLAYER_RADIUS)) / 2 - Math.abs(dx);
        const overlapZ = ((left?.depth ?? 2 * PLAYER_RADIUS) + (right?.depth ?? 2 * PLAYER_RADIUS)) / 2 - Math.abs(dz);
        if (overlapX <= 0 || overlapZ <= 0) continue;
        x = overlapX <= overlapZ ? (dx < 0 ? -1 : 1) * overlapX / 2 : 0;
        z = overlapX > overlapZ ? (dz < 0 ? -1 : 1) * overlapZ / 2 : 0;
      } else {
        const distance = Math.hypot(dx, dz);
        if (distance > 0.63) continue;
        const bias = (0.64 - distance) * 0.5;
        x = bias * (distance ? dx / distance : 1);
        z = bias * (distance ? dz / distance : 0);
      }
      // A stationary disguise must not drift when someone walks up to it.
      // If the person is pinned, stop the incoming box at the contact face.
      if (Boolean(left) !== Boolean(right)) {
        const [player, box, sign] = left ? [actors[j], actors[i], -2] : [actors[i], actors[j], 2];
        if (!moveAside(player, null, sign * x, sign * z, props, boxes, box)) {
          if (moveAside(box, left || right, -sign * x, -sign * z, props, boxes, player)) {
            if (x) box.body.vx = 0;
            if (z) box.body.vz = 0;
          }
        }
      } else {
        moveAside(actors[i], left, x, z, props, boxes, actors[j]);
        moveAside(actors[j], right, -x, -z, props, boxes, actors[i]);
      }
    }
  }
}
