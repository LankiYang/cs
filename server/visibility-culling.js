import { eyePosition } from '../shared/aim.js';
import { sightBlocked } from '../shared/physics.js';

/**
 * Pure-server anti-wallhack visibility culling (Fog-of-War).
 *
 * Visibility rules:
 * 1. Team-shared union visibility: runs at most once per team (T/CT) per 15Hz snapshot
 *    and ONLY for teams that have at least one connected human socket.
 *    Automatically keeps teammate spectating consistent with zero extra raycasts.
 * 2. 360-degree wall + smoke occlusion avoids relying on camera orientation.
 * 3. Cache only blocked rays across snapshots. When the grace period ends,
 *    confirm with live rays before removing an enemy from the team's view.
 * 4. 300ms hysteresis + 180ms corner velocity lookahead smooth short peeks.
 * 5. Constant-valued masked placeholder (`visible: false`, `y: -9999`):
 *    - Zero array-length leak (same player slots preserved for scoreboard/HUD).
 *    - Zero delta snapshot bandwidth while hidden (unchanged sentinel fields).
 *    - 100% backward-compatible with older clients during rolling Blue/Green deploy.
 */

export const HIDDEN_Y = -9999;
export const VISIBILITY_GRACE_MS = 300;
const PEEK_LOOKAHEAD_SEC = 0.18;
const SHOULDER_OFFSET_M = 0.52;
const SHOULDER_RANGE_M = 24;
const MOVE_LOOKAHEAD_MIN_SPEED = 0.6;
const MAX_LOOKAHEAD_DIST_M = 1.35;
const BOMB_CAM_VIS_RADIUS_M = 28;
const DISTANT_OCCLUDED_M = 16;
const STATIC_RECHECK_MS = 350;
const DISTANT_RECHECK_MS = 80; // At most one skipped 15 Hz snapshot.
const DISTANT_MOVE_SQ = 0.9 * 0.9;
const MAX_VELOCITY_CHANGE_SQ = 0.6 ** 2;

const NEVER_TRANSPARENT = () => false;

const IDLE_GRENADE = Object.freeze({
  state: 'idle',
  weapon: null,
  mode: 'full',
  strength: 1,
  primedAt: 0,
});

function fastWallClear(room, from, to, tolerance = 0.18) {
  if (typeof room.privateMap?.world?.clearSight === 'function') {
    return room.privateMap.world.clearSight(from, to, tolerance);
  }
  if (!room.grenades) {
    // Unit-test mock room path
    return typeof room.visibleToBot === 'function' ? room.visibleToBot(from, to) : true;
  }
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const d = Math.hypot(dx, dy, dz);
  if (d <= tolerance) return true;
  return !sightBlocked(from, { x: dx / d, y: dy / d, z: dz / d }, d - tolerance, NEVER_TRANSPARENT);
}

function hasLineOfSight(room, from, to) {
  // Check smoke occlusion first (cheap sphere-segment test, avoids BVH raycast through smoke).
  if (room.grenades && room.grenades.blocksSight(from, to)) return false;
  return fastWallClear(room, from, to, 0.18);
}

function predictedPoint(room, base, vx, vz) {
  const speed = Math.hypot(vx || 0, vz || 0);
  if (speed < MOVE_LOOKAHEAD_MIN_SPEED) return null;
  const scale = Math.min(PEEK_LOOKAHEAD_SEC, MAX_LOOKAHEAD_DIST_M / speed);
  const next = {
    x: base.x + (vx || 0) * scale,
    y: base.y,
    z: base.z + (vz || 0) * scale,
  };
  // Never project a peek probe through a solid wall when running into cover.
  return fastWallClear(room, base, next, 0.12) ? next : null;
}

function pairCanSee(room, obsInfo, enInfo) {
  const obsEye = obsInfo.eye;
  // 1. Direct head & chest rays (most common fast short-circuit when visible).
  if (hasLineOfSight(room, obsEye, enInfo.head)) return true;
  if (hasLineOfSight(room, obsEye, enInfo.chest)) return true;

  // 2. Precomputed enemy velocity peek point (prevents late appearance on enemy swing).
  if (enInfo.peek && hasLineOfSight(room, obsEye, enInfo.peek)) return true;

  // 3. Precomputed observer velocity peek point (prevents late appearance on observer swing).
  if (obsInfo.pred && hasLineOfSight(room, obsInfo.pred, enInfo.head)) return true;

  // 4. Close/mid-range shoulder/barrel probe around corners (< 24m) to catch held corner angles.
  const dx = enInfo.p.x - obsEye.x;
  const dz = enInfo.p.z - obsEye.z;
  const horiz = Math.hypot(dx, dz);
  if (horiz > 0.1 && horiz < SHOULDER_RANGE_M) {
    const rx = (-dz / horiz) * SHOULDER_OFFSET_M;
    const rz = (dx / horiz) * SHOULDER_OFFSET_M;
    const sy = enInfo.shoulderY;
    const left = { x: enInfo.p.x - rx, y: sy, z: enInfo.p.z - rz };
    if (hasLineOfSight(room, obsEye, left) && fastWallClear(room, enInfo.chest, left, 0.12)) return true;
    const right = { x: enInfo.p.x + rx, y: sy, z: enInfo.p.z + rz };
    if (hasLineOfSight(room, obsEye, right) && fastWallClear(room, enInfo.chest, right, 0.12)) return true;
  }

  return false;
}

function pairCacheKey(aId, bId) {
  return aId < bId ? `${aId}|${bId}` : `${bId}|${aId}`;
}

function canReuseBlocked(memo, obs, en, now) {
  const age = now - memo.at;
  if (age < 0 || age > STATIC_RECHECK_MS ||
      memo.viewer !== obs.lifeId || memo.life !== en.lifeId ||
      memo.oc !== obs.crouch || memo.ec !== en.crouch ||
      memo.oy !== obs.y || memo.ey !== en.y) return false;

  const dObsSq = (obs.x - memo.ox) ** 2 + (obs.z - memo.oz) ** 2;
  const dEnSq = (en.x - memo.ex) ** 2 + (en.z - memo.ez) ** 2;
  if (!memo.predicting) return dObsSq === 0 && dEnSq === 0;

  // Only a distant pair continuing the same movement can skip a snapshot.
  // Retest on a change of direction, a new shoulder probe or an elevation change.
  if (age > DISTANT_RECHECK_MS || dObsSq > DISTANT_MOVE_SQ || dEnSq > DISTANT_MOVE_SQ) return false;
  const distSq = (en.x - obs.x) ** 2 + (en.z - obs.z) ** 2;
  if (distSq < DISTANT_OCCLUDED_M ** 2 ||
      (distSq < SHOULDER_RANGE_M ** 2) !== (memo.distSq < SHOULDER_RANGE_M ** 2)) return false;
  return ((obs.vx || 0) - memo.ovx) ** 2 + ((obs.vz || 0) - memo.ovz) ** 2 <= MAX_VELOCITY_CHANGE_SQ &&
    ((en.vx || 0) - memo.evx) ** 2 + ((en.vz || 0) - memo.evz) ** 2 <= MAX_VELOCITY_CHANGE_SQ;
}

/**
 * Compute the set of enemy player IDs currently visible to `side` ('T' or 'CT').
 * Returns `null` when all enemies should remain visible (e.g., round ended / waiting).
 */
export function computeSideVisibleEnemies(room, side, now = Date.now()) {
  if (!room || (side !== 'T' && side !== 'CT')) return null;
  if (room.match?.status === 'ended') return null;
  const phase = room.round?.phase;
  if (phase === 'waiting' || phase === 'ended' || phase === 'matchEnded') return null;

  const cache = (room._visCache ||= {
    T: new Map(),
    CT: new Map(),
    pairMemo: new Map(),
    roundNum: -1,
    frameTime: -1,
    frameSeenPairs: new Set(),
  });
  const roundNum = room.round?.number ?? 0;
  if (cache.roundNum !== roundNum) {
    cache.T.clear();
    cache.CT.clear();
    cache.pairMemo.clear();
    cache.frameSeenPairs.clear();
    cache.roundNum = roundNum;
  }
  if (cache.frameTime !== now) {
    cache.frameTime = now;
    cache.frameSeenPairs.clear();
  }
  room.privateMap?.activate?.(room);
  const sideSeen = cache[side];
  const hasActiveSmokes = Boolean(room.grenades?.smokes?.length);
  const collisionKey = room.mapBreakables?.collisionKey?.();
  if (cache.collisionKey !== collisionKey || cache.smoke !== hasActiveSmokes) {
    cache.collisionKey = collisionKey;
    cache.smoke = hasActiveSmokes;
    cache.pairMemo.clear();
    cache.frameSeenPairs.clear();
  }

  const observers = [];
  const enemies = [];
  for (const p of room.players.values()) {
    if (!p) continue;
    if (p.team === side) {
      if (p.alive) observers.push(p);
    } else {
      enemies.push(p);
    }
  }

  const visibleIds = new Set();
  const livingEnemies = [];
  for (const en of enemies) {
    if (!en.alive) visibleIds.add(en.id);
    else livingEnemies.push(en);
  }
  if (!livingEnemies.length) return visibleIds;

  // Precompute observer and enemy probe points ONCE per snapshot (not O(N^2)).
  const obsInfos = observers.map((p) => {
    const eye = eyePosition(p);
    return { p, key: `${p.id}:${p.lifeId}`, eye, pred: predictedPoint(room, eye, p.vx, p.vz) };
  });
  const enInfos = livingEnemies.map((p) => {
    const h = p.crouch ? 1.1 : 1.8;
    const head = { x: p.x, y: p.y + h - 0.16, z: p.z };
    const chest = { x: p.x, y: p.y + h * 0.58, z: p.z };
    const peek = predictedPoint(room, chest, p.vx, p.vz);
    return { p, head, chest, peek, shoulderY: p.y + h * 0.68 };
  });

  // When whole team is wiped in defuse and bomb is planted, bomb camera sees near bomb.
  const bombObserver = !obsInfos.length
    && room.mode === 'defuse'
    && room.bomb?.state === 'planted'
    && Number.isFinite(room.bomb.x)
    ? { p: room.bomb, eye: { x: room.bomb.x, y: room.bomb.y + 1.15, z: room.bomb.z }, pred: null }
    : null;

  for (let ei = 0; ei < enInfos.length; ei++) {
    const enInfo = enInfos[ei];
    const en = enInfo.p;
    const visKey = `${en.id}:${en.lifeId}`;
    const lastSeen = sideSeen.get(visKey);
    const confirmingHide = lastSeen !== undefined && now - lastSeen > VISIBILITY_GRACE_MS;
    let seenNow = false;

    for (let oi = 0; oi < obsInfos.length; oi++) {
      const obsInfo = obsInfos[oi];
      const obs = obsInfo.p;
      const pKey = pairCacheKey(obsInfo.key, visKey);

      // Cross-team symmetry within the same snapshot tick: if opposite side already
      // proved this pair sees each other at `now`, skip all raycasts.
      if (cache.frameSeenPairs.has(pKey)) {
        seenNow = true;
        break;
      }

      const dirKey = `${obs.id}>${en.id}`;
      const predicting = (obsInfo.pred ? 1 : 0) | (enInfo.peek ? 2 : 0);
      if (!hasActiveSmokes && !confirmingHide) {
        const memo = cache.pairMemo.get(dirKey);
        if (memo && memo.predicting === predicting && canReuseBlocked(memo, obs, en, now)) continue;
      }

      if (pairCanSee(room, obsInfo, enInfo)) {
        cache.pairMemo.delete(dirKey);
        seenNow = true;
        cache.frameSeenPairs.add(pKey);
        break;
      }
      if (!hasActiveSmokes) {
        cache.pairMemo.set(dirKey, {
          viewer: obs.lifeId,
          life: en.lifeId,
          oc: obs.crouch,
          ec: en.crouch,
          ox: obs.x,
          oy: obs.y,
          oz: obs.z,
          ovx: obs.vx || 0,
          ovz: obs.vz || 0,
          ex: en.x,
          ey: en.y,
          ez: en.z,
          evx: en.vx || 0,
          evz: en.vz || 0,
          distSq: (en.x - obs.x) ** 2 + (en.z - obs.z) ** 2,
          predicting,
          at: now,
        });
      }
    }

    if (!seenNow && bombObserver) {
      const d = Math.hypot(en.x - bombObserver.eye.x, en.y - bombObserver.eye.y, en.z - bombObserver.eye.z);
      if (d <= BOMB_CAM_VIS_RADIUS_M && pairCanSee(room, bombObserver, enInfo)) {
        seenNow = true;
      }
    }

    if (seenNow) {
      sideSeen.set(visKey, now);
      visibleIds.add(en.id);
    } else if (confirmingHide) {
      sideSeen.delete(visKey);
    } else if (lastSeen !== undefined) {
      visibleIds.add(en.id);
    }
  }

  if (sideSeen.size > 32) {
    for (const [k, ts] of sideSeen) if (now - ts > VISIBILITY_GRACE_MS * 4) sideSeen.delete(k);
  }
  if (cache.pairMemo.size > 64) {
    for (const [k, m] of cache.pairMemo) if (now - m.at > 1000) cache.pairMemo.delete(k);
  }

  return visibleIds;
}

/**
 * Strip all spatial & tactical state from a hidden enemy player while keeping
 * stable scoreboard/roster metadata and safe finite sentinel coordinates.
 */
export function maskHiddenEnemy(player) {
  return {
    id: player.id,
    seat: player.seat,
    lifeId: player.lifeId,
    name: player.name,
    team: player.team,
    teamId: player.teamId,
    bot: player.bot,
    ...(player.controllerId ? { controllerId: player.controllerId } : {}),
    ...(player.controlledBotId ? { controlledBotId: player.controlledBotId } : {}),
    agentId: player.agentId,
    visible: false,
    x: 0,
    y: HIDDEN_Y,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: 0,
    pitch: 0,
    crouch: false,
    grounded: true,
    objectiveLocked: false,
    health: player.alive ? 100 : 0,
    armor: 0,
    helmet: false,
    defuseKit: false,
    zoomLevel: 0,
    utilityCounts: { hegrenade: 0, flashbang: 0, smokegrenade: 0, molotov: 0, incendiary: 0, decoy: 0 },
    alive: player.alive,
    weapon: player.team === 'CT' ? 'usp' : 'pistol',
    skinId: '',
    slot: 2,
    ammo: 0,
    reserve: 0,
    reserveAmmoAsClips: false,
    reserveClips: 0,
    grenadeState: IDLE_GRENADE,
    reloadRemaining: 0,
    reloadDuration: 0,
    reloadElapsed: 0,
    reloadEmpty: false,
    reloadCommitted: false,
    fireReadyRemaining: 0,
    money: 0,
    kills: player.kills,
    deaths: player.deaths,
    assists: player.assists,
    headshots: player.headshots || 0,
    seq: 0,
    buyAllowed: false,
    buyReason: '',
    refundable: [],
    inventory: [],
    hasBomb: false,
    bombAction: null,
    bombProgress: 0,
    bombActionDuration: 0,
    spawnProtectionRemaining: 0,
    roundKills: player.roundKills || 0,
    lifeKills: player.lifeKills || 0,
    killCards: player.killCards || [],
    respawnIn: player.respawnIn || 0,
    lastShotTime: 0,
  };
}
