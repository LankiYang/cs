import { randomInt } from 'node:crypto';

// Confirmation is deliberately stricter than a predicted or grace-period
// reveal. A blocked direct ray alone does not prove a reveal was incorrect.
function directSight(room, side, enemy) {
  const world = room.privateMap?.world;
  if (!world?.clearSight || (room.grenades?.smokes?.length && !room.grenades.blocksSight)) return null;
  const height = enemy.crouch ? 1.1 : 1.8;
  const head = { x: enemy.x, y: enemy.y + height - 0.16, z: enemy.z };
  const chest = { x: enemy.x, y: enemy.y + height * 0.58, z: enemy.z };
  let checked = false;
  for (const p of room.players.values()) {
    if (!p?.alive || p.team !== side) continue;
    checked = true;
    const eye = { x: p.x, y: p.y + (p.crouch ? 0.95 : 1.62), z: p.z };
    for (const target of [head, chest]) {
      if (!room.grenades?.blocksSight?.(eye, target) && world.clearSight(eye, target, 0)) return true;
    }
  }
  return checked ? false : null;
}

// Call immediately after computing the real side view. No wire data, actor
// coordinates, or room identifiers are exported. The caller owns error handling.
export function createSightProbe({ compute, count, sample = 0.1, clock = () => performance.now() }) {
  if (!(sample > 0)) return () => {};
  const rooms = new WeakMap();
  return (room, side, now, served) => {
    if (served == null) return;
    let shadow = rooms.get(room);
    if (shadow === undefined) {
      // Sample a whole room, never individual frames. Avoid consuming game RNG.
      const selected = sample >= 1 || randomInt(1_000_000) < sample * 1_000_000;
      // Read the current actors, round and collision state through the room.
      // Never inherit its cache or activate a different collision world.
      shadow = selected ? Object.create(room, {
        _visCache: { value: undefined, writable: true },
        privateMap: { value: { world: room.privateMap?.world } },
      }) : null;
      rooms.set(room, shadow);
      if (selected) count('sightRooms');
    }
    if (!shadow) return;
    const start = clock();
    const candidate = compute(shadow, side, now);
    if (candidate == null) return;
    let enemies = 0;
    for (const enemy of room.players.values()) {
      if (!enemy?.alive || enemy.team === side) continue;
      enemies++;
      const shown = candidate.has(enemy.id);
      if (served.has(enemy.id) === shown) continue;
      count(shown ? 'sightShown' : 'sightHidden');
      const clear = directSight(room, side, enemy);
      if (clear === null) count('sightUnchecked');
      else if (clear) count(shown ? 'sightShownClear' : 'sightHiddenClear');
    }
    count('sightFrames');
    count('sightEnemies', enemies);
    const us = Math.round((clock() - start) * 1000);
    count('sightUs', Number.isSafeInteger(us) && us > 0 ? us : 0);
  };
}
