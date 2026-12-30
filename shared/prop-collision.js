import { entityForm } from './entity-forms.js';
import { hullFor } from './physics.js';

// Movement snapshots round to six decimal places. Face contact is legal.
const epsilon = 1e-6;
const axes = ['y', 'x', 'z'];

export function intersects(a, b) {
  return a.max.x > b.min.x + epsilon && a.min.x < b.max.x - epsilon &&
    a.max.z > b.min.z + epsilon && a.min.z < b.max.z - epsilon &&
    a.max.y > b.min.y + epsilon && a.min.y < b.max.y - epsilon;
}

// Static props are shared by many actors. Revalidate coordinates too, as
// moving disguises can retain their object identity across ticks.
const bounds = new WeakMap();
export function propBounds(prop) {
  const cached = bounds.get(prop);
  const { x, y, z, form } = prop;
  if (cached && cached.x === x && cached.y === y && cached.z === z && cached.form === form)
    return cached.box;
  const shape = entityForm(form);
  if (!shape) return null;
  const box = hullFor(prop, shape.height, shape);
  bounds.set(prop, { x, y, z, form, box });
  return box;
}

export function overlapsProp(body, height, form, props = []) {
  if (!props.length) return false;
  const hull = hullFor(body, height, form);
  return props.some(prop => {
    const box = propBounds(prop);
    return box && intersects(hull, box);
  });
}

// Build bounds once per command. No map rebuild or mutation of snapshot data.
export function propCollision(props) {
  if (!props.length) return null;
  const boxes = [];
  for (const prop of props) {
    const box = propBounds(prop);
    if (box) boxes.push(box);
  }
  return {
    blocked(hull) {
      for (const box of boxes) if (intersects(hull, box)) return true;
      return false;
    },
    clip(before, hull, body) {
      let grounded = false;
      for (const box of boxes) {
        if (!intersects(hull, box)) continue;
        // At a corner, the last face crossed is the one that stopped us.
        // A moving prop can also have entered the body since the last tick.
        // In that case take the shortest way out.
        let axis, push, latest = -Infinity;
        for (const key of axes) {
          const low = box.min[key] - hull.max[key], high = box.max[key] - hull.min[key];
          const delta = hull.min[key] - before.min[key];
          const offset = Math.abs(low) < high ? low : high;
          let time = -1 - Math.abs(offset), correction = offset;
          if (delta > 0 && before.max[key] <= box.min[key] + epsilon) {
            time = 1 + low / delta;
            correction = low;
          } else if (delta < 0 && before.min[key] >= box.max[key] - epsilon) {
            time = 1 + high / delta;
            correction = high;
          }
          if (time > latest) {
            latest = time;
            axis = key;
            push = correction;
          }
        }
        hull.min[axis] += push;
        hull.max[axis] += push;
        if (body['v' + axis] * push < 0) body['v' + axis] = 0;
        if (axis === 'y' && push > 0) grounded = true;
      }
      return grounded;
    },
  };
}
