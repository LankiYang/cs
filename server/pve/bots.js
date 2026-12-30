import { distance, eye } from '../engine/arena-world.js';
import { breach } from '../engine/bot-breach.js';
import { intercept } from '../engine/bot-targeting.js';
import { follow, steer } from '../engine/arena-navigation.js';
import { meleeProfiles } from '../../shared/infection.js';
import { pyramid } from './pyramid.js';

// A body outside the bot's audience can still stop it physically. React
// only to our own lost progress, never to the hidden position or identity.
function bypassContact(a) {
  const { x, z, grounded } = a.body;
  const progress = a.progress;
  if (!grounded || !progress) {
    a.progress = { x, z, at: a.now, until: 0, side: 1 };
    return;
  }
  if (a.now - progress.at >= 0.4) {
    if (Math.hypot(x - progress.x, z - progress.z) < 0.15) {
      progress.side *= -1;
      progress.until = a.now + 0.4;
    }
    progress.x = x;
    progress.z = z;
    progress.at = a.now;
  }
  if (a.now < progress.until) {
    a.input.right = progress.side;
    a.input.forward = 0.5;
  }
}

// Tactical choices stay in the mode. The simulation consumes the same
// movement and weapon inputs as before, including charge time and cooldowns.
export function assault(match, a, targets, nav, world) {
  const { objective, behavior } = match;
  const b = a.body;
  const input = a.input = { yaw: b.yaw, pitch: 0 };
  const range = distance(b, objective);
  const atGoal = range <= pyramid.objectiveAttack.range && match.clearStrike(b);
  const contact = !atGoal && intercept(a, targets, world, objective, behavior);
  if (contact) {
    a.progress = a.route = null;
    const { target, melee } = contact;
    input.yaw = Math.atan2(b.x - target.body.x, b.z - target.body.z);
    if (melee) {
      input.fire = true;
      input.meleeTarget = target.id;
    } else steer(b, input, target.body);
    return;
  }
  a.botTarget = undefined;
  if (atGoal && range < 1.2) return;
  if (atGoal && a.route?.breach && !world.blocked(b, objective)) {
    steer(b, input, objective);
    match.group?.steer(a, world, objective);
    return;
  }
  // Complete the detour even when the eye ray clears a low map wall.
  const following = a.route?.layout === world.items && a.route.points.length;
  if (nav && (following || world.blocked(b, objective, 0.08) ||
      !world.clearLine(eye(b), { ...objective, y: 1 }))) {
    a.progress = null;
    if (!follow(a, nav, objective) && a.route?.points.length === 0 && behavior.breach)
      breach(a, nav, world, match.sceneProps, objective, pyramid.objectiveAttack, meleeProfiles.claw[0].reach);
  } else {
    a.route = null;
    input.yaw = Math.atan2(b.x - objective.x, b.z - objective.z);
    steer(b, input, objective);
    bypassContact(a);
  }
  match.group?.steer(a, world, objective);
}
