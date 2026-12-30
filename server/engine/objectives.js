import { damageHealth } from './actor-effects.js';
import { distance } from './arena-world.js';

// Foot coordinates, including vertical separation. The perimeter belongs to
// the zone. A caller asking for clearance must be strictly inside that margin.
export function inObjectiveZone(body, center, radius, margin = 0) {
  if (!Number.isFinite(radius) || !Number.isFinite(margin) || margin < 0) return false;
  const d = distance(body, center);
  return margin ? d < radius - margin : d <= radius;
}

// One instance per room and objective. Navigation uses the same stable point
// as combat. Attack tuning stays server-side and timers belong to attackers.
export class DamageableObjective {
  #attack;

  constructor({ x, y, z, maxHp }, { range, height, damage, intervalSeconds }) {
    if (![x, y, z, maxHp, range, height, damage, intervalSeconds].every(Number.isFinite) ||
        maxHp <= 0 || range < 0 || damage <= 0 || intervalSeconds < 0)
      throw Error('Invalid objective or attack configuration');
    this.x = x;
    this.y = y;
    this.z = z;
    this.maxHp = maxHp;
    this.hp = maxHp;
    this.#attack = Object.freeze({ range, height, damage, intervalSeconds });
  }

  get attack() { return this.#attack; }
  get destroyed() { return this.hp === 0; }

  // A low wall can intercept this ray even when the eye ray is clear.
  clearStrike(world, body) {
    const atBase = p => ({ x: p.x, y: p.y + this.attack.height, z: p.z });
    return world.clearLine(atBase(body), atBase(this));
  }

  // AI can hold its position while a strike is still on cooldown.
  inReach(world, body, margin = 0) {
    return inObjectiveZone(body, this, this.attack.range, margin) && this.clearStrike(world, body);
  }

  damage(amount) {
    const damage = damageHealth(this, amount);
    return damage ? { damage, destroyed: this.destroyed } : null;
  }

  strike(world, actor, now) {
    if (this.destroyed || !Number.isFinite(now) || now < (actor.nextStrike ?? 0) ||
        !this.inReach(world, actor.body)) return null;
    const hit = this.damage(this.attack.damage);
    actor.nextStrike = now + this.attack.intervalSeconds;
    return hit;
  }

  snapshot() {
    const { x, y, z, maxHp, hp } = this;
    return { x, y, z, maxHp, hp };
  }
}
