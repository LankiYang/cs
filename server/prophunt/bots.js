import { entityForm } from '../../shared/entity-forms.js';
import { matchModes } from '../../shared/match-modes.js';
import { clearLine, distance, eye } from '../engine/arena-world.js';
import { follow } from '../engine/arena-navigation.js';
import { flashReaches } from './abilities.js';

const localCoverSeconds = matchModes.modes.prophunt.hideSeconds / 2;

export const huntBotDefaults = Object.freeze({
  scanSeconds: 0.19,
  probeRange: 17,
});

// Dust II. Follow the streets through A, mid, the T market, tunnels and B.
// Use real heights so the CT street below short isn't mistaken for the ledge.
export const circuit = [
  [7, -3.1, -55], [23, -1, -54], [35, 0, -57],
  [28, 2.45, -65], [13, 2.45, -65], [10, 2.45, -51], [5, 0, -37],
  [-4, 0, -20], [0, 0, -10], [15, 0, -12], [24, 0, -24], [37, 0, -37],
  [32, 0, -24], [14, 0, -5], [3, 0, 11], [-18, 3, 20], [-32, 3.3, 11],
  [-42, 0, -6], [-43, .8, -25], [-48, .8, -35],
  [-48, 0, -52], [-41, 0, -66], [-34, 0, -54], [-19, -2.5, -53],
  [-10, -3, -41], [-25, -2.8, -36], [-10, -3, -32], [-11, -3, -53],
].map(([x, y, z]) => ({ x, y, z }));

// Sweep the far market corner after the western ramp. These are inspection
// detours, not reserved waypoints: props can still spawn in both areas.
const marketCorner = { x: -46, y: 3, z: 21 };
const listeningPosts = [...circuit, marketCorner, { x: -40, y: 0, z: -12 }];
const flat = (p, q) => Math.hypot(p.x - q.x, p.z - q.z);

function memory(a, seed) {
  let state = seed >>> 0;
  for (const c of String(a.id)) state = (Math.imul(state, 31) + c.charCodeAt(0)) >>> 0;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  const step = a.patrolStep ?? (state & 2 ? 1 : -1);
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
  // Disguises cannot use ladders or chains of precision jumps.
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
    const p = m.detour ?? circuit[m.start];
    if (!m.detour) m.start = (m.start + m.step + circuit.length) % circuit.length;
    m.detour = p.x === -32 && p.z === 11 ? marketCorner : null;
    m.goal = { ...p, fixed: true };
    m.deadline = a.now + 11;
  }
  const status = travel(a, m, nav, 1.5);
  if (status === 'walking') return;
  m.goal = null;
  if (status === 'arrived') m.turnUntil = a.now + 1.2;
  else m.walkAt = a.now + 0.35;
}

// The same rounded, short-lived audio cue as a human hunter gets. Walk to
// the nearest street, then look around. Only visible props can be targeted.
function listen(a, m) {
  if (!a.calls?.length || a.calls[0].at === m.heard) return;
  m.heard = a.calls[0].at;
  const clue = a.calls.reduce((p, q) => flat(q, a.body) < flat(p, a.body) ? q : p);
  m.clue = clue;
  m.turnUntil = 0;
  const near = listeningPosts.reduce((p, q) => flat(q, clue) < flat(p, clue) ? q : p);
  m.goal = { ...near, fixed: true };
  m.deadline = a.now + 12;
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
function observe(a, m, items, origin, { scanSeconds, probeRange }, inspected) {
  const now = a.now;
  m.scanAt = now + scanSeconds;
  for (const [id, sample] of m.seen) if (now - sample.at > 95) m.seen.delete(id);
  let best;
  for (const item of items) {
    const aim = visible(origin, a.body, item, items);
    if (!aim) continue;
    const old = m.seen.get(item.id) ?? inspected.get(item.id);
    const moved = old && distance(item, old) > 0.06;
    const { id, x, y, z } = item;
    const sample = { x, y, z, at: now, motion: moved ? now + 2 : old?.motion };
    if (moved && now > old.at && now - old.at < .5) {
      sample.vx = (x - old.x) / (now - old.at);
      sample.vz = (z - old.z) / (now - old.at);
    }
    m.seen.set(id, sample);
    const moving = sample.motion > now;
    // Keep half the health budget in reserve for a chase or a fresh call.
    const audible = m.clue && now - m.clue.at < 11 && flat(item, m.clue) < 3;
    if (!moving && (inspected.has(id) || aim.d > probeRange ||
        (!audible && (now < m.probeAt || a.state.hp <= 50)))) continue;
    if (m.lock && (!moving || m.lock.id === id || m.lock.moving)) continue;
    const score = aim.d + (moving ? 0 : audible ? 30 : 50);
    if (!best || score < best.score || (score === best.score && aim.yaw < best.yaw)) {
      best = { id, moving, score, yaw: aim.yaw };
    }
  }
  if (best) m.lock = { ...best, hp: a.state.hp, ready: now + (best.moving ? 0.18 : 0.4), shots: a.shots ?? 0 };
}

function hunt(a, m, nav, items, behavior, inspected) {
  listen(a, m);
  const origin = eye(a.body);
  const slot = a.kit?.slots[a.kit.slot];
  if (slot && !slot.ammo && !slot.reserve) a.input.slot = 1;
  if (a.now >= m.scanAt && !a.body.ladderId) observe(a, m, items, origin, behavior, inspected);
  const lock = m.lock;
  if (lock) {
    const item = items.find(p => p.id === lock.id);
    const aim = item && visible(origin, a.body, item, items);
    const sample = m.seen.get(lock.id);
    const moving = sample.motion > a.now;
    // Stop immediately on a miss. A fresh movement sample may reacquire
    // the prop, even if this hunter or their teammate checked it earlier.
    const missed = a.state.hp < lock.hp || (!moving && inspected.has(lock.id));
    if (aim && !missed && a.now < lock.ready + (moving ? 0.85 : 0.47) && (a.shots ?? 0) - lock.shots < (moving ? 8 : 4)) {
      // Extrapolate only the last pair of visible samples within the
      // 5 Hz perception window. Never query the actor or its movement.
      const lead = Math.min(.17, a.now - sample.at);
      a.input.yaw = sample.vx != null && distance(item, sample) < .06 ?
        Math.atan2(origin.x - sample.x - lead * sample.vx, origin.z - sample.z - lead * sample.vz) : aim.yaw;
      a.input.pitch = aim.pitch;
      a.input.fire = a.now >= lock.ready;
      return;
    }
    if (a.shots > lock.shots) {
      if (!moving && !inspected.has(lock.id)) inspected.set(lock.id, sample);
      m.probeAt = a.now + 12 + m.random() * 5;
    }
    m.lock = null;
  }
  if (slot && slot.ammo < 5 && slot.reserve) a.input.reload = true;
  patrol(a, m, nav);
}

function settle(a, m, active, remaining) {
  a.route = m.goal = null;
  m.fleeing = false;
  m.danger = null;
  // A prop that settled early must not start another crossing just before release.
  m.walkAt = a.now + (active ? 0 : remaining) + 48 + m.random() * 45;
}

// Hiders see public hunter poses only. Never inspect the hunter's target,
// trigger or private inventory. A burst starts one reaction window:
// further hits can't keep postponing it or trigger an instant flash.
export function planEscape(a, hunters, items, now) {
  const m = a.hunt;
  if (!m) return;
  if (m.hit && now >= (m.hurtUntil ?? 0)) {
    m.hurtUntil = now + .9;
    m.reactAt = now + .22;
  }
  if (now < m.reactAt || now < m.escapeReady || (!m.hit && now < m.lookAt)) return;
  m.lookAt = now + 0.2;
  const hurt = now < m.hurtUntil;
  let nearest, best = Infinity;
  for (const b of hunters) {
    const dx = a.body.x - b.x, dz = a.body.z - b.z;
    const d = Math.hypot(dx, dz);
    if (d >= best || (!hurt && (d > 9 || -dx * Math.sin(b.yaw) - dz * Math.cos(b.yaw) < d * 0.94))) continue;
    if (!flashReaches(a, b, items)) continue;
    nearest = b;
    best = d;
  }
  if (!nearest) {
    m.spottedAt = null;
    return;
  }
  m.spottedAt ??= now;
  // A passing glance is not a reason to give away a stationary disguise.
  if (!hurt && (now - m.spottedAt < .45 || (!m.goal && best > 4))) return;
  if (!hurt && (!a.flashes || now < a.flashReady)) return;
  m.escapeReady = now + 5;
  m.danger = { x: nearest.x, z: nearest.z };
  if (a.flashes && now >= a.flashReady) a.edges.flash = true;
  m.retreat = true;
}

function hide(a, m, nav, items, active, remaining) {
  if (!nav) return;
  let leaveClone = false;
  if (!active && !m.startPad) m.startPad = { x: a.body.x, y: a.body.y, z: a.body.z };
  // Shrinking can lower absolute HP without taking a hit.
  const hit = m.hit || m.retreat;
  m.hit = m.retreat = false;
  if (hit && active && !m.fleeing) {
    m.goal = null;
    m.fleeing = true;
    m.walkAt = a.now + 0.15;
  }
  if (!active && remaining < 6.5) {
    // Leave the final five-second countdown clear after landing and braking.
    if (a.now >= m.walkAt || m.goal) settle(a, m, active, remaining);
    return;
  }
  if (a.now < m.walkAt) {
    if (!active && a.rerolls > 0 && m.disguise && m.disguise !== a.form && a.now >= (a.formReadyAt ?? 0)) {
      // After a rejected expansion there is no reason to retry in place.
      if (m.lastForm === a.form) m.disguise = null;
      else {
        m.lastForm = a.form;
        a.input.skill = true;
      }
    }
    return;
  }
  if (!m.goal) {
    // Settle alongside a cluster without occupying another object's hull.
    // After a long route times out, choose nearby cover on this floor
    // instead of spending the second half of hiding crossing the map.
    const hurry = !active && remaining <= localCoverSeconds;
    const range = active ? 8 + 15 * m.random() : hurry ? 2 + 4 * m.random() : 13 + 37 * m.random();
    let cost = Infinity, anchor;
    for (const p of items) {
      const d = distance(a.body, p);
      // A blocked route can trigger a second long draw. Don't lead a
      // disguised bot back to its own spawn, even before the hurry phase.
      if (d < (hurry ? 1 : 5) || (!active && flat(m.startPad, p) < 7)) continue;
      const towardHunter = m.danger ? Math.max(0, flat(a.body, m.danger) + 5 - flat(p, m.danger)) : 0;
      const score = Math.abs(d - range) + towardHunter * 2 + (p.form === a.form ? 0 : 3) +
        (hurry ? Math.abs(p.y - a.body.y) * 4 : 0);
      if (score < cost || (score === cost && p.x < anchor.x)) {
        cost = score;
        anchor = p;
      }
    }
    anchor ??= circuit[Math.floor(m.random() * circuit.length)];
    const angle = m.random() * 2 * Math.PI;
    const goal = nav.nearest({ x: anchor.x + 1.4 * Math.cos(angle), y: anchor.y, z: anchor.z + 1.4 * Math.sin(angle) });
    if (!goal || Math.abs(goal.y - anchor.y) > 0.5 || (!active && flat(m.startPad, goal) < 5.5)) {
      m.walkAt = a.now + 0.5;
      return;
    }
    m.goal = { x: goal.x, y: goal.y, z: goal.z, fixed: true };
    // Try to match the neighbouring prop after settling, with the same
    // limited reroll budget and cooldown as human players.
    if (!active) m.disguise = anchor.form;
    m.deadline = a.now + (active || hurry ? 8 : remaining - localCoverSeconds);
    if (active && !a.clone && !a.pendingClone && a.body.grounded && a.now >= (m.decoyReady ?? 0)) {
      // Mark only on a real departure. The shared ability rechecks both
      // placement and clearance once the caster moves away.
      leaveClone = true;
    } else if (active && !a.clone && !a.pendingClone && a.now >= (a.formReadyAt ?? 0)) a.input.skill = true;
  }
  const status = travel(a, m, nav, 0.48);
  if (leaveClone && status === 'walking') {
    a.edges.skill = true;
    m.decoyReady = a.now + 10;
  }
  if (status === 'walking') {
    // Do not repeatedly attempt a jump into a blocked downhill waypoint.
    if (a.input.jump && a.route.points[a.route.index].y < a.body.y - 0.5) a.input.jump = false;
    return;
  }
  if (status === 'arrived' && (active || a.body.grounded)) settle(a, m, active, remaining);
  else {
    m.goal = null;
    m.walkAt = a.now + 0.5;
  }
}

export function huntBotInput(a, { nav, world, phase, remaining, now, seed, behavior = huntBotDefaults, inspected }) {
  a.now = now;
  a.input = { yaw: a.body.yaw, pitch: a.body.pitch, forward: 0, right: 0, fire: false };
  if (phase !== 'active' && (phase !== 'warmup' || a.state.role !== 'hider')) return;
  if (a.hunt?.role !== a.state.role || a.hunt?.life !== a.state.life) {
    a.route = null;
    a.hunt = memory(a, seed);
  }
  const items = world?.items ?? [];
  if (a.state.role === 'hider') hide(a, a.hunt, nav, items, phase === 'active', remaining);
  else hunt(a, a.hunt, nav, items, behavior, inspected ?? (a.hunt.inspected ??= new Map()));
}
