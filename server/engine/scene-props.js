import { randomUUID } from 'node:crypto';
import { entityForm, maxSceneProps } from '../../shared/entity-forms.js';
import { floorHeight, isHullClear, PLAYER_RADIUS, STAND_HEIGHT } from '../../shared/physics.js';
import { overlapsProp } from '../../shared/prop-collision.js';

// Bounded per simulation. Reuse immutable lists across ticks and ACK windows.
// Durability and the arena's actor handles never belong to the wire format.
export { maxSceneProps };
export const propOrder = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
export const roundToHundredth = n => Math.round(n * 100) / 100;
export function propView(id, form, { x, y, z }) {
  return { id, form, x: roundToHundredth(x), y: roundToHundredth(y), z: roundToHundredth(z) };
}

// Static scenery needs ground under the centre and all four corners. Probe
// only near the requested base so a bad placement cannot jump between floors.
function grounded(p, shape, { allowSlope = false } = {}) {
  const dx = shape.width / 2 - 0.001, dz = shape.depth / 2 - 0.001;
  const feet = [[0, 0], [dx, dz], [dx, -dz], [-dx, dz], [-dx, -dz]];
  if (allowSlope) feet.push([dx, 0], [-dx, 0], [0, dz], [0, -dz]);
  const heights = [];
  let highest = -Infinity, lowest = Infinity;
  for (const [x, z] of feet) {
    const h = floorHeight(p.x + x, p.z + z, p.y + 0.05, 0.10);
    if (h === null) return false;
    highest = Math.max(h, highest);
    lowest = Math.min(h, lowest);
    if (highest - lowest > (allowSlope ? 0.04 : 0.01)) return false;
    heights.push(h);
  }
  if (allowSlope) {
    // A shallow continuous slope is OK. A step, a lip or a hole under an
    // edge isn't, even when the corner heights alone would be in range.
    const [center, ne, se, nw, sw, e, w, n, s] = heights;
    const uneven = (a, mid, b) => Math.abs((a + b) / 2 - mid) > 0.01;
    if (uneven(ne, e, se) || uneven(nw, w, sw) || uneven(ne, n, nw) ||
        uneven(se, s, sw) || uneven(e, center, w) || uneven(n, center, s)) return false;
  }
  p.y = Math.ceil((highest - 0.0002) * 100) / 100 || 0;
  return isHullClear(p, shape.height, shape);
}

export class SceneProps {
  #entries = new Map();
  #items = Object.freeze([]);

  get items() { return this.#items; }

  // The caster may stand on a planned decoy. Always repeat every check,
  // including the caster, before the final placement becomes solid.
  placement(spec, actors, reserved, ignore = null, groundOptions) {
    const shape = entityForm(spec?.form);
    if (!shape || this.#entries.size >= maxSceneProps) return false;
    const { x, y, z, hp } = spec;
    if (![x, y, z].every(n => Number.isFinite(n) && Number.isSafeInteger(Math.round(n * 100)))) return false;
    if (hp !== undefined && !(Number.isSafeInteger(hp) && hp > 0)) return false;
    const prop = propView(null, shape.id, spec);
    if (!grounded(prop, shape, groundOptions) || overlapsProp(prop, shape.height, shape, this.#items)) return false;
    const placement = [prop];
    // Skip distant spawns and actors before allocating collision boxes.
    const nearby = (p, form) =>
      Math.abs(p.x - prop.x) <= shape.width / 2 + (form ? form.width / 2 : PLAYER_RADIUS) &&
      Math.abs(p.z - prop.z) <= shape.depth / 2 + (form ? form.depth / 2 : PLAYER_RADIUS);
    for (const a of actors) {
      if (a === ignore || a.state.status !== 'alive') continue;
      const form = entityForm(a.form);
      if (nearby(a.body, form) && overlapsProp(a.body, a.body.height, form, placement)) return false;
    }
    for (const spawn of reserved) {
      if (nearby(spawn, null) && overlapsProp(spawn, STAND_HEIGHT, null, placement)) return false;
    }
    return prop;
  }

  spawn(spec, actors, reserved, groundOptions) {
    const prop = this.placement(spec, actors, reserved, null, groundOptions);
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
