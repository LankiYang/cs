import { entityForm, huntForms } from '../../shared/entity-forms.js';
import { clearLine, distance, eye } from '../engine/arena-world.js';
import { follow, steer } from '../engine/arena-navigation.js';

export const huntBotDefaults = Object.freeze({
  scanSeconds: 0.19,
  probeRange: 17,
});

// Ground-level circuits through Pyramid's courtyards, trench and side halls.
// Each hunter joins near its spawn, then alternates directions by seat.
const circuit = [
  [-3, -26], [15, -24], [19, -7, -1.375], [18, 9, -1.375], [22, 19],
  [17, 37], [-3, 35], [-16, 34], [-16, 17], [-9, 5], [8, -6],
  [-6, -10], [-17, -18], [-30, -9], [-30, 11], [-26, -7], [-17, -23],
].map(([x, z, y = 0]) => ({ x, y, z }));

function memory(a, seed) {
  let state = seed >>> 0;
  for (const c of String(a.id)) state = (Math.imul(state, 31) + c.charCodeAt(0)) >>> 0;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  const step = state & 2 ? 1 : -1;
  state = Math.imul(state ^ (state >>> 16), 0x9e3779b9) >>> 0;
  const start = circuit.reduce((i, p, j) => distance(a.body, p) < distance(a.body, circuit[i]) ? j : i, 0);
  return {
    role: a.state.role, life: a.state.life, random, start, step,
    seen: new Map(), scanAt: 0, probeAt: 0, walkAt: a.now + random() * 0.35, turnUntil: 0,
  };
}

// The engine samples moving obstacles at 5 Hz. Keep the path cursor across
// distant updates. Check corners against the current world and abandon a
// blocked leg on follow's no-progress timeout instead of rebuilding each tick.
function travel(a, m, nav, radius) {
  if (distance(a.body, m.goal) < radius) return 'arrived';
  if (a.now > m.deadline) return 'blocked';
  // A disguise cannot climb a ladder, and the stacked-crate hop chain
  // takes longer than the travel budget. Pick another cluster instead.
  function path(from, goal) {
    const points = nav.path(from, goal);
    if (a.form && points.some(p => p.kind === 'hop' || p.kind === 'ladder')) return [];
    return points;
  }
  const route = { layout: true, path, cutsCorner: nav.cutsCorner ?? (() => false) };
  return follow(a, route, m.goal) ? 'walking' : 'blocked';
}

function patrol(a, m, nav) {
  if (!nav || a.now < m.walkAt) return;
  if (a.now < m.turnUntil) {
    const yaw = a.body.yaw + m.step * 0.14;
    a.input.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    a.input.pitch = -0.1;
    return;
  }
  if (!m.goal) {
    const p = circuit[m.start];
    m.start = (m.start + m.step + circuit.length) % circuit.length;
    m.goal = { ...p, fixed: true };
    m.deadline = a.now + 11;
  }
  const status = travel(a, m, nav, 1.5);
  if (status === 'walking') return;
  m.goal = null;
  if (status === 'arrived') m.turnUntil = a.now + 1.2;
  else m.walkAt = a.now + 0.35;
}

function visible(origin, body, item, items) {
  const { x, y, z } = item;
  const dx = x - origin.x, dz = z - origin.z, d = Math.hypot(dx, dz);
  if (d > 26 || -dx * Math.sin(body.yaw) - dz * Math.cos(body.yaw) < 0.54 * d) return;
  const point = { x, y: y + entityForm(item.form).height * 0.5, z };
  const pitch = Math.atan2(point.y - origin.y, d);
  if (Math.abs(pitch - body.pitch) > 0.85 || !clearLine(origin, point, items, item)) return;
  return { d, pitch, yaw: Math.atan2(-dx, -dz) };
}

// IDs are opaque handles for matching successive visible samples only.
// A motion clue preempts an ordinary inspection. Distance and bearing break
// ties so neither the incoming order nor random aliases affect decisions.
function observe(a, m, items, origin, { scanSeconds, probeRange }) {
  const now = a.now;
  m.scanAt = now + scanSeconds;
  for (const [id, sample] of m.seen) if (now - sample.at > 95) m.seen.delete(id);
  let best;
  for (const item of items) {
    const aim = visible(origin, a.body, item, items);
    if (!aim) continue;
    const old = m.seen.get(item.id);
    const moved = old && distance(item, old) > 0.06;
    const { id, x, y, z } = item;
    const sample = { x, y, z, at: now, motion: moved ? now + 1.6 : old?.motion, checked: old?.checked };
    m.seen.set(id, sample);
    const moving = sample.motion > now;
    if (!moving && (sample.checked || now < m.probeAt || aim.d > probeRange)) continue;
    if (m.lock && (!moving || m.lock.id === id || m.lock.moving)) continue;
    const score = aim.d + (moving ? 0 : 30);
    if (!best || score < best.score || (score === best.score && aim.yaw < best.yaw)) {
      best = { id, moving, score, yaw: aim.yaw };
    }
  }
  if (best) m.lock = { ...best, ready: now + (best.moving ? 0.18 : 0.4), shots: a.shots ?? 0 };
}

function hunt(a, m, nav, items, behavior) {
  const origin = eye(a.body);
  const slot = a.kit?.slots[a.kit.slot];
  if (slot && !slot.ammo && !slot.reserve) a.input.slot = 1;
  if (a.now >= m.scanAt && !a.body.ladderId) observe(a, m, items, origin, behavior);
  const lock = m.lock;
  if (lock) {
    const item = items.find(p => p.id === lock.id);
    const aim = item && visible(origin, a.body, item, items);
    const sample = m.seen.get(lock.id);
    const moving = sample.motion > a.now;
    if (aim && a.now < lock.ready + (moving ? 0.85 : 0.47) && (a.shots ?? 0) - lock.shots < (moving ? 8 : 4)) {
      a.input.yaw = aim.yaw;
      a.input.pitch = aim.pitch;
      a.input.fire = a.now >= lock.ready;
      return;
    }
    if (a.shots > lock.shots) {
      sample.checked = true;
      m.probeAt = a.now + 3 + m.random() * 2.4;
    }
    m.lock = null;
  }
  if (slot && slot.ammo < 5 && slot.reserve) a.input.reload = true;
  patrol(a, m, nav);
}

function settle(a, m, active) {
  a.route = m.goal = null;
  m.fleeing = false;
  // Stay small through tight passages. Cycle into a chosen disguise at
  // rest via normal skill presses, including the second press for a chest.
  if (!active) m.disguise = huntForms[Math.floor(m.random() * huntForms.length)].id;
  m.walkAt = a.now + 48 + m.random() * 45;
}

function hide(a, m, nav, items, active, remaining) {
  if (!nav) return;
  const hit = a.state.hp < m.hp;
  m.hp = a.state.hp;
  if (hit && active && !m.fleeing) {
    m.goal = null;
    m.fleeing = true;
    m.walkAt = a.now + 0.15;
  }
  if (!active && remaining < 1.75) {
    // Budget time for a last jump to land and horizontal velocity to decay.
    if (a.now >= m.walkAt || m.goal) settle(a, m, active);
    return;
  }
  if (a.now < m.walkAt) {
    if (!active && m.disguise && m.disguise !== a.form && a.now >= (a.formReadyAt ?? 0)) {
      // After a rejected expansion there is no reason to retry in place.
      if (m.lastForm === a.form) m.disguise = null;
      else {
        m.lastForm = a.form;
        a.input.skill = true;
      }
    }
    return;
  }
  // The rear balcony exit narrows beside a reserved spawn. Follow its
  // inside edge until clear: the 0.8 m navigation grid misses this gap.
  if (!active && a.body.y > 5 && a.body.z > 46 && a.body.x > 2) {
    steer(a.body, a.input, { x: 2.64, z: 46 });
    return;
  }
  if (!m.goal) {
    // Settle alongside a cluster without occupying another object's hull.
    const range = 8 + 15 * m.random();
    let cost = Infinity, anchor;
    for (const p of items) {
      const d = distance(a.body, p);
      if (d < 5) continue;
      const score = Math.abs(d - range) + (p.form === a.form ? 0 : 3);
      if (score < cost || (score === cost && p.x < anchor.x)) {
        cost = score;
        anchor = p;
      }
    }
    anchor ??= circuit[Math.floor(m.random() * circuit.length)];
    const angle = m.random() * 2 * Math.PI;
    const goal = nav.nearest({ x: anchor.x + 1.4 * Math.cos(angle), y: anchor.y, z: anchor.z + 1.4 * Math.sin(angle) });
    // The west gallery's outermost column lies beneath stacked ledges.
    // A standing navigation node there may require landing through a shelf.
    if (!goal || goal.x < -35 || Math.abs(goal.y - anchor.y) > 0.3) {
      m.walkAt = a.now + 0.5;
      return;
    }
    m.goal = { x: goal.x, y: goal.y, z: goal.z, fixed: true };
    m.deadline = a.now + 8;
    if (active && a.now >= (a.formReadyAt ?? 0)) a.input.skill = true;
  }
  const status = travel(a, m, nav, 0.48);
  if (status === 'walking') {
    // Do not repeatedly attempt a jump into a blocked downhill waypoint.
    if (a.input.jump && a.route.points[a.route.index].y < a.body.y - 0.5) a.input.jump = false;
    return;
  }
  if (status === 'arrived') settle(a, m, active);
  else {
    m.goal = null;
    m.walkAt = a.now + 0.5;
  }
}

export function huntBotInput(a, { nav, world, phase, remaining, now, seed, behavior = huntBotDefaults }) {
  a.now = now;
  a.input = { yaw: a.body.yaw, pitch: a.body.pitch, forward: 0, right: 0, fire: false };
  if (phase !== 'active' && (phase !== 'warmup' || a.state.role !== 'hider')) return;
  if (a.hunt?.role !== a.state.role || a.hunt?.life !== a.state.life) {
    a.route = null;
    a.hunt = memory(a, seed);
  }
  const items = world?.items ?? [];
  if (a.state.role === 'hider') hide(a, a.hunt, nav, items, phase === 'active', remaining);
  else hunt(a, a.hunt, nav, items, behavior);
}
