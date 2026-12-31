import { randomUUID } from 'node:crypto';
import { entityForm } from '../../shared/entity-forms.js';
import { floorHeight, isHullClear, STAND_HEIGHT } from '../../shared/physics.js';
import { overlapsProp } from '../../shared/prop-collision.js';

// Bounded per simulation. Reuse immutable lists across ticks and ACK windows.
// Durability and the arena's actor handles never belong to the wire format.
export const maxSceneProps = 64;
export const propOrder = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
export const roundToHundredth = n => Math.round(n * 100) / 100;
export function propView(id, form, { x, y, z }) {
  return { id, form, x: roundToHundredth(x), y: roundToHundredth(y), z: roundToHundredth(z) };
}

// Static scenery needs ground under the centre and all four corners. Probe
// only near the requested base so a bad placement cannot jump between floors.
function grounded(p, shape) {
  const dx = shape.width / 2 - 0.001, dz = shape.depth / 2 - 0.001;
  const feet = [[0, 0], [dx, dz], [dx, -dz], [-dx, dz], [-dx, -dz]];
  const heights = feet.map(([x, z]) => floorHeight(p.x + x, p.z + z, p.y + 0.05, 0.10));
  if (heights.includes(null)) return false;
  const highest = Math.max(...heights);
  if (highest - Math.min(...heights) > 0.01) return false;
  p.y = Math.ceil((highest - 0.0002) * 100) / 100 || 0;
  return isHullClear(p, shape.height, shape);
}

export class SceneProps {
  #entries = new Map();
  #items = Object.freeze([]);

  get items() { return this.#items; }

  // The caster may stand on a planned decoy. Always repeat every check,
  // including the caster, before the final placement becomes solid.
  placement(spec, actors, reserved, ignore = null) {
    const shape = entityForm(spec?.form);
    if (!shape || this.#entries.size >= maxSceneProps) return false;
    const { x, y, z, hp } = spec;
    if (![x, y, z].every(n => Number.isFinite(n) && Number.isSafeInteger(Math.round(n * 100)))) return false;
    if (hp !== undefined && !(Number.isSafeInteger(hp) && hp > 0)) return false;
    const prop = propView(null, shape.id, spec);
    if (!grounded(prop, shape) || overlapsProp(prop, shape.height, shape, this.#items)) return false;
    const placement = [prop];
    for (const a of actors) {
      if (a !== ignore && a.state.status === 'alive' && overlapsProp(a.body, a.body.height, entityForm(a.form), placement)) return false;
    }
    for (const spawn of reserved) {
      if (overlapsProp(spawn, STAND_HEIGHT, null, placement)) return false;
    }
    return prop;
  }

  spawn(spec, actors, reserved) {
    const prop = this.placement(spec, actors, reserved);
    if (!prop) return false;
    prop.id = randomUUID();
    this.#entries.set(prop.id, { hp: spec.hp });
    this.#items = Object.freeze([...this.#items, Object.freeze(prop)].sort(propOrder));
    return prop.id;
  }

  remove(id) {
    if (!this.#entries.delete(id)) return false;
    this.#items = Object.freeze(this.#items.filter(p => p.id !== id));
    return true;
  }

  // Server-side query for planning. Keep durability out of prop views.
  isBreakable(id) { return this.#entries.get(id)?.hp !== undefined; }

  // True exactly once, on destruction. Nonlethal damage leaves the same public list.
  damage(id, amount) {
    const entry = this.#entries.get(id);
    if (entry?.hp === undefined || !Number.isFinite(amount) || amount <= 0) return false;
    entry.hp -= amount;
    return entry.hp <= 0 && this.remove(id);
  }
}
