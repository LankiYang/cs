import { huntRules as rules } from '../../shared/prophunt.js';
import { entityForm } from '../../shared/entity-forms.js';
import { arenaRules } from '../../shared/arena.js';
import { distance, clearLine, eye } from '../engine/arena-world.js';

const cloneGround = Object.freeze({ allowSlope: true });
const clonePlaced = '已留下分身';
const cloneActive = '分身已放置';

export function clearClone(match, a) {
  if (a.clone) match.removeProp(a.clone);
  a.clone = a.pendingClone = null;
}

function hint(a, now, text) {
  a.formHintUntil = now + 1.5;
  a.formHint = text;
}

export function syncDestroyedClone(match, a) {
  if (!a.clone || match.sceneProps.isBreakable(a.clone)) return;
  a.clone = null;
  if (a.formHint === clonePlaced || a.formHint === cloneActive) a.formHintUntil = 0;
}

export function disguiseActions(match, a, now, released) {
  const b = a.body;
  syncDestroyedClone(match, a);
  if (a.edges.skill) {
    if (a.pendingClone) {
      a.pendingClone = null;
      hint(a, now, '已取消分身');
    } else if (a.clone) hint(a, now, cloneActive);
    else if (b.grounded) {
      const point = { x: b.x, y: b.y, z: b.z, form: a.form, hp: 1 };
      if (match.sceneProps.placement(point, match.actors.values(), match.reservedPositions, a, cloneGround)) {
        a.pendingClone = point;
        hint(a, now, '移开以留下分身');
      } else hint(a, now, '换到平地，避开出生点和障碍');
    } else hint(a, now, '落地后放置分身');
  }
  // Never put a solid collider inside the caster.
  if (a.pendingClone && distance(b, a.pendingClone) > 1.25) {
    a.clone = match.spawnProp(a.pendingClone, cloneGround);
    a.pendingClone = null;
    hint(a, now, a.clone ? clonePlaced : '此处无法放置');
  }
  // A lock is explicit, even in the air. Movement and inactivity cannot toggle it.
  if (a.toggleFreeze) a.anchored = !a.anchored;
  a.toggleFreeze = false;
  if (!released) return;
  if (now >= a.nextCall || (a.edges.call && now >= a.callReady)) {
    a.callReady = now + rules.callCooldown;
    a.nextCall = now + rules.tauntEvery;
    for (const hunter of match.actors.values()) {
      if (!hunter.spec.gun || hunter.state.status !== 'alive') continue;
      const d = distance(b, hunter.body);
      if (d > 45) continue;
      hunter.calls ??= [];
      hunter.calls.push({ at: now, x: Math.round(b.x / 4) * 4, z: Math.round(b.z / 4) * 4 });
    }
    hint(a, now, '已发出声响');
  }
  if (a.edges.flash && a.flashes && now >= a.flashReady) {
    a.flashes--;
    a.flashReady = now + rules.flashCooldown;
    for (const h of match.actors.values()) {
      if (h.spec.gun && h.state.status === 'alive' && flashReaches(a, h.body, match.sceneProps.items)) {
        blind(h, now + rules.flashSeconds);
      }
    }
    hint(a, now, '闪光已释放');
  }
}

// A disguise has no human eye line. A low crate can hide its centre while
// the top or one side is still visible. Keep every sample inside its hull.
export function flashReaches(actor, hunter, items) {
  if (distance(actor.body, hunter) > rules.flashRadius) return false;
  const target = eye(hunter);
  const { x, y, z } = actor.body;
  const { width, height, depth } = entityForm(actor.form);
  const visible = (dx, dy, dz) => clearLine(target, { x: x + dx, y: y + dy, z: z + dz }, items);
  const mid = height * .5;
  return visible(0, height - .02, 0) || visible(0, mid, 0) ||
    visible(width * .4, mid, 0) || visible(-width * .4, mid, 0) ||
    visible(0, mid, depth * .4) || visible(0, mid, -depth * .4);
}

export function blind(a, until) {
  a.blindUntil = Math.max(a.blindUntil || 0, until);
  a.input = {};
  a.edges = {};
  a.pending = a.hunt = null;
}

export function scan(match, a, now) {
  if (a.scans < 1 || a.ready > now || a.kit.reload || a.pending) return;
  const player = { ...a.body, id: a.id, lifeId: a.state.life, team: a.spec.team };
  if (!match.utility.simulation.throwGrenade(player, 'hegrenade', a.input)) return;
  a.scans--;
  a.ready = a.throwUntil = now + arenaRules.throwRecovery;
}

export function scanMarkers(match) {
  const points = [];
  const add = (body, form) => {
    if (distance(body, match.scan.center) <= rules.scanRadius) {
      points.push([body.x, body.y + entityForm(form).height / 2, body.z].map(n => Math.round(n * 10) / 10));
    }
  };
  for (const item of match.sceneProps.items) add(item, item.form);
  for (const actor of match.actors.values()) if (actor.form && actor.state.status === 'alive') add(actor.body, actor.form);
  return points.sort(([x,y,z],[u,v,w]) => x-u || z-w || y-v);
}
