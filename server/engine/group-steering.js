import { floorHeight, isHullClear } from '../../shared/physics.js';
import { defaultFactions } from './factions.js';
import { steer } from './arena-navigation.js';

const queueGap = 0.66;
const waitingDistance = 0.78;

// Two arrivals from opposite sides can pin each other even when the opening
// is free. The nearer one enters first. Only yield outside the firing line.
function yieldAtGate(a, other, gate, offset, world) {
  const ahead = Math.hypot(other.x - gate.x, other.z - gate.z);
  if (ahead > offset || (ahead === offset && other.actor.id >= a.id)) return false;
  const b = a.body, scale = waitingDistance / offset;
  const to = { x: gate.x + (b.x - gate.x) * scale, z: gate.z + (b.z - gate.z) * scale, y: b.y };
  if (world.blocked(b, to) || !isHullClear(to) || floorHeight(to.x, to.z, b.y + 0.1, 0.2) === null) return false;
  steer(b, a.input, to, Math.min(1, (waitingDistance - offset) * 3));
  a.input.jump = false;
  return true;
}

// Room-local snapshot. Simulation steps actors sequentially, so reading a
// neighbour's live body would give later actors a one-tick advantage.
export class GroupSteering {
  #poses = [];
  constructor(canHold, factions = defaultFactions) {
    this.factions = factions;
    this.canHold = canHold;
  }

  capture(actors) {
    this.#poses.length = 0;
    for (const actor of actors) {
      if (!actor.bot || actor.state.status !== 'alive') continue;
      const { x, y, z } = actor.body;
      this.#poses.push({ actor, x, y, z });
    }
  }

  // Keep a gap before a crawl, never brake or turn inside the low opening.
  spacePassage(a, world) {
    const { body: b, input, route } = a;
    if (!route || !b.grounded || b.ladderId || input.fire || !(input.forward || input.right)) return;
    const { points, index } = route;
    let k = index;
    while (k < index + 5 && points[k] && !points[k].kind && !points[k].jump) k++;
    const gate = points[k];
    if (gate?.kind !== 'crawl' || points[k - 1]?.kind === 'crawl') return;
    const offset = Math.hypot(b.x - gate.x, b.z - gate.z);
    if (offset > 4 || offset < gate.tolerance) return;
    const exit = points[k + 1];
    if (exit?.kind !== 'crawl') return;
    // Rank by the far side: a leader who has passed the entrance is
    // still ahead of someone approaching it. Stable IDs break ties.
    const remaining = Math.hypot(b.x - exit.x, b.z - exit.z);
    let throttle = 1;
    for (const other of this.#poses) {
      if (other.actor === a || !world.canIdentify(a, other.actor) ||
          this.factions.between(a, other.actor) !== 'ally' || Math.abs(other.y - b.y) > 0.4) continue;
      const ahead = Math.hypot(other.x - exit.x, other.z - exit.z);
      if (ahead > remaining || (ahead === remaining && other.actor.id >= a.id)) continue;
      const gap = Math.hypot(other.x - b.x, other.z - b.z);
      // Leave braking room at running speed, but keep creeping so a
      // stalled leader cannot indefinitely reserve the passage.
      throttle = Math.min(throttle, Math.max(0.12, (gap - 1.4) * 1.5));
    }
    if (throttle < 1) input.jump = false;
    input.forward = (input.forward ?? 0) * throttle;
    input.right = (input.right ?? 0) * throttle;
  }

  steer(a, world, goal) {
    const { body: b, input } = a;
    // At a breach the final approach can include sideways input. Brake
    // along the requested motion before two attackers pin each other to a box.
    const approach = a.route?.breach?.route;
    const point = approach?.points[approach.index];
    if (a.route?.breach && b.grounded && !input.fire && !b.ladderId && !point?.kind && !point?.jump) {
      const c = Math.cos(input.yaw), s = Math.sin(input.yaw);
      const mx = input.right * c - input.forward * s;
      const mz = -input.right * s - input.forward * c;
      const gate = a.route.breach.item ? null : a.route.breach.strike;
      const offset = gate ? Math.hypot(b.x - gate.x, b.z - gate.z) : Infinity;
      const canYield = offset < queueGap && offset > 0.04 &&
        (b.x - gate.x) * (goal.x - gate.x) + (b.z - gate.z) * (goal.z - gate.z) <= 0;
      let throttle = 1;
      for (const other of this.#poses) {
        if (other.actor === a || !world.canIdentify(a, other.actor) ||
            this.factions.between(a, other.actor) !== 'ally' || Math.abs(other.y - b.y) > 0.4) continue;
        const dx = other.x - b.x, dz = other.z - b.z;
        const gap = Math.hypot(dx, dz);
        if (canYield && gap < 0.8 && yieldAtGate(a, other, gate, offset, world)) return;
        // Let slow alignment steps pass a neighbour beside the opening.
        // Only brake for a teammate we are closing on at speed.
        if (mx * dx + mz * dz > 0.55 * gap)
          throttle = Math.min(throttle, Math.max(0, (gap - queueGap) * 4));
      }
      input.forward *= throttle;
      input.right *= throttle;
      if (throttle < 1) input.jump = false;
      return;
    }
    // Keep authored paths, failed searches, jumps and contact recovery intact.
    const next = a.route?.points[a.route.index];
    if (!b.grounded || b.ladderId || input.crouch || input.fire || input.jump ||
        (a.route && (!next || next.kind || next.jump || Math.abs(next.y - b.y) > 0.1)) ||
        !(input.forward > 0) || Math.abs(input.right) > 0.01) return;
    const c = Math.cos(input.yaw), s = Math.sin(input.yaw);
    const range = Math.hypot(b.x - goal.x, b.z - goal.z);
    let turn = 0, narrow;
    for (const other of this.#poses) {
      if (other.actor === a || !world.canIdentify(a, other.actor) ||
          this.factions.between(a, other.actor) !== 'ally' || Math.abs(other.y - b.y) > 0.4) continue;
      const dx = other.x - b.x, dz = other.z - b.z;
      const forward = -dx * s - dz * c, side = dx * c - dz * s;
      if (Math.abs(forward) > 1.5 || Math.abs(side) > 1.15) continue;
      // Stay on the path through cover. Ease off behind the closest leader,
      // without stopping at corners or waiting behind an attacker at the goal.
      narrow ??= !!a.route || world.blocked(b, goal, 0.4);
      if (narrow) {
        if (range > 3 && forward > 0.3 && forward < 0.78 && Math.abs(side) < 0.5) {
          const gap = Math.hypot(dx, dz);
          input.forward = Math.min(input.forward, Math.max(0.5, 1 - 2.5 * (0.78 - gap)));
        }
        continue;
      }
      // Yield the inner position only if the mode confirms we can attack here.
      if (forward >= 0 && dx * dx + dz * dz < 1 && this.canHold?.(b)) {
        a.progress = null;
        input.forward = input.right = 0;
        return;
      }
      // Symmetric lateral repulsion. Break collinear ties by stable ID.
      const sign = Math.abs(side) < 0.001 ? (a.id > other.actor.id ? 1 : -1) : -Math.sign(side);
      turn += sign * (1.15 - Math.abs(side)) * Math.min(1, 1.5 - Math.abs(forward)) * (range < 4 ? 1.5 : 0.55);
    }
    if (!turn) return;
    // Cap the sidestep at ~27 degrees and preserve the requested move speed.
    turn = Math.max(-0.5, Math.min(0.5, turn));
    const f = 1 / Math.hypot(1, turn), r = f * turn;
    const to = { x: b.x + (c * r - s * f) * 0.55, y: b.y, z: b.z + (-s * r - c * f) * 0.55 };
    if (world.blocked(b, to, 0.08) || !isHullClear(to) || floorHeight(to.x, to.z, to.y + 0.1, 0.2) === null) return;
    input.right = input.forward * r;
    input.forward *= f;
  }
}
