import { Ray, Vector3 } from 'three';
import { hullFor } from '../../shared/physics.js';
import { entityForm } from '../../shared/entity-forms.js';
import { traceBullet } from '../bullet-penetration.js';
import { rayHitPlayer } from '../player-hit.js';

export function formContact(actor, origin) {
  const form = entityForm(actor.form);
  return form ? hullFor(actor.body, form.height, form).clampPoint(origin, new Vector3()) : null;
}

export function rayHitActor(origin, direction, pose, range = Infinity) {
  const form = entityForm(pose.form);
  if (!form) return rayHitPlayer(origin, direction, pose, range);
  const box = hullFor(pose, form.height, form);
  // Ray.intersectBox returns the exit face when firing from inside.
  if (box.containsPoint(origin)) return { distance: 0, headshot: false };
  const hit = new Ray(origin, direction).intersectBox(box, new Vector3());
  if (!hit) return null;
  const distance = hit.distanceTo(origin);
  return distance <= range ? { distance, headshot: false } : null;
}

export function traceActorBullet(options) {
  return traceBullet({ ...options, rayHitPlayer: rayHitActor });
}
