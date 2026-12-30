import { PLAYER_RADIUS, STEP_HEIGHT, isHullClear } from '../../shared/physics.js';
import { entityForm } from '../../shared/entity-forms.js';
import { propBounds } from '../../shared/prop-collision.js';
import { follow, steer } from './arena-navigation.js';
import { crosses, clearLine, distance, eye } from './arena-world.js';
import { propPoint, propBlocked } from './prop-contact.js';

// Only used after ordinary routing failed. Each audience/layout shares one
// lazy reverse field. Treat disguises as solid even when they look like crates.
const plans = new WeakMap();
const radius = PLAYER_RADIUS + 0.08;
function plan(nav, world, scene, goal, { range, height }) {
  const base = p => ({ x: p.x, y: p.y + height, z: p.z });
  const center = nav.rawNearest(goal);
  if (!center) return null;
  const cover = world.items.map(item => ({
    item, box: propBounds(item), breakable: scene.isBreakable(item.id),
  })).sort((a, b) => a.item.x - b.item.x || a.item.z - b.item.z || a.item.y - b.item.y);
  // Finishing a route requires a clear base strike, not walking through
  // the objective. Give every nearby firing position a final virtual edge.
  const end = { index: center.index, incoming: [] };
  // Include an offset of one crate width on either side of each axis.
  const offset = Math.asin(entityForm('crate').width / (range - 0.04));
  const angles = [0, offset, Math.PI / 6, Math.PI / 4, Math.PI / 3, Math.PI / 2 - offset];
  for (let i = 0; i < 4; i++) for (const delta of angles) {
    const angle = Math.PI * i / 2 + delta;
    const p = { x: goal.x + Math.cos(angle) * (range - 0.04),
      z: goal.z + Math.sin(angle) * (range - 0.04), y: goal.y + 0.035 };
    if (!isHullClear(p) || !clearLine(base(p), base(goal), [])) continue;
    const a = nav.rawNearest(p, (_, n) => !world.blocked(n, n, 0.08)) ?? nav.rawNearest(p);
    if (!a || distance(a, p) >= 1.3 || !clearLine(base(a), base(p), [])) continue;
    // Align before entering a gap narrower than the navigation grid.
    const via = Math.abs(a.z - goal.z) >= Math.abs(a.x - goal.x) ? { ...p, z: a.z } : { ...p, x: a.x };
    end.incoming.push({ a, b: end, p, via, cost: distance(a, p) });
  }
  const blockers = new Map();
  function penalty(e) {
    const { a, b } = e;
    if (e.points) {
      let from = a;
      for (const to of [...e.points, b]) {
        if (world.blocked(from, to, 0.08)) return Infinity;
        from = to;
      }
      return 0;
    }
    if (b !== end && !world.blocked(a, b, 0.08)) return 0;
    let count = 0, closest = Infinity;
    for (const { item, box, breakable } of cover) {
      const blocked = b === end
        ? crosses(box, a, e.via, PLAYER_RADIUS) || crosses(box, e.via, e.p, PLAYER_RADIUS)
          || propBlocked([item], base(e.p), base(goal))
        : crosses(box, a, b, radius);
      if (!blocked) continue;
      if (!breakable) return Infinity;
      // Charge once on entry, even if the same crate spans several cells.
      if (crosses(box, a, a, radius)) continue;
      count++;
      const d = distance(a, item);
      if (d < closest) {
        closest = d;
        blockers.set(e, item);
      }
    }
    // Longer than any walking detour in Pyramid.
    return 1000 * count;
  }
  const tree = nav.field(end, penalty);
  return from => {
    const start = nav.nearest(from);
    if (!start) return null;
    tree.expand(start);
    if (!Number.isFinite(tree.cost[start.index])) return null;
    // Reuse this tree's unobstructed prefix instead of running a second
    // path search to the crate. Preserve authored passages and jumps.
    const points = [start];
    for (let e = tree.next[start.index]; e; e = tree.next[e.b.index]) {
      const item = blockers.get(e);
      if (item || e.b === end) {
        const approach = item ? e.a : e.via;
        if (approach !== e.a) points.push(approach);
        return { item, approach, strike: e.p, nav: { layout: nav.layout, cutsCorner: nav.cutsCorner, path: () => points } };
      }
      if (e.points) points.push(...e.points);
      points.push({ x: e.b.x, y: e.b.y, z: e.b.z, jump: !e.points && e.b.y - e.a.y > STEP_HEIGHT });
    }
    return null;
  };
}

export function breach(a, nav, world, scene, goal, attack, reach) {
  const route = a.route;
  if (route.breach === undefined) {
    let cached = plans.get(world);
    if (!cached || cached.layout !== world.items || cached.goal !== goal || cached.attack !== attack) {
      cached = { layout: world.items, goal, attack, search: plan(nav, world, scene, goal, attack) };
      plans.set(world, cached);
    }
    route.breach = cached.search?.(a.body) ?? null;
  }
  if (!route.breach) return;
  const { item, approach } = route.breach;
  if (item) {
    const origin = eye(a.body), point = propPoint(item, origin);
    if (point.distanceTo(origin) <= reach && clearLine(origin, point, world.items, item)) {
      const v = point.sub(origin);
      a.input.yaw = Math.atan2(-v.x, -v.z);
      a.input.pitch = Math.atan2(v.y, Math.hypot(v.x, v.z));
      a.input.breach = item.id;
      a.input.fire = true;
      return;
    }
  }
  if (!item && distance(a.body, approach) < 1.3 && !world.blocked(a.body, route.breach.strike)) {
    steer(a.body, a.input, route.breach.strike, Math.min(1, distance(a.body, route.breach.strike) * 2));
    return;
  }
  // Preserve the failed normal route and its replan timer while approaching.
  a.route = route.breach.route;
  follow(a, route.breach.nav, approach);
  route.breach.route = a.route;
  a.route = route;
}
