// Installed beside the live worker. The candidate has no access to sockets,
// player objects, identity strings, the production ban store or its callbacks.
function pose(p) {
  if (!p) return null;
  const { id, lifeId, bot, alive, team, weapon, lastShotId, x, y, z, vx, vz, crouch } = p;
  return { id, lifeId, bot, alive, team, weapon, lastShotId, x, y, z, vx, vz, crouch };
}

function sample(input) {
  if (!input) return null;
  const { seq, shotId, yaw, pitch, forward, right, fire, fire2 } = input;
  const last = input.moves?.at(-1);
  return { seq, shotId, yaw, pitch, forward, right, fire, fire2,
    moves: last ? [{ yaw: last.yaw, pitch: last.pitch }] : undefined };
}

export function comparePolicy({ live, createCandidate, count, active, fail }) {
  const sessions = new Map();
  let candidate;
  let stopped = false;
  let syncing = false;

  // The recorder, disable switch and fault reporter are also outside the
  // gameplay contract. A failure anywhere in observation stops the mirror.
  function observe(fn) {
    if (stopped) return;
    try {
      if (active()) return fn();
    } catch {
      stopped = true;
      try { fail(); } catch {}
    }
    stopped = true;
    sessions.clear();
    candidate = null;
  }

  candidate = observe(() => createCandidate({
    enforceMode: live.enforceMode,
    banFile: '',
    persistBans: false,
    emitEvent(event) {
      observe(() => {
        count('signals');
        if (event.val?.reviewOnly) count('reviewOnly');
      });
    },
    onObservation({ playerId, scope }) {
      observe(() => {
        const pair = sessions.get(playerId);
        if (!pair || pair.would || pair.sync) return;
        if (scope !== 'account' && scope !== 'session') throw Error('Unknown candidate scope');
        pair.would = true;
        count(scope === 'account' ? 'wouldAccount' : 'wouldSession');
      });
    },
  }));
  if (!candidate) return live;

  function sync(method, args) {
    const previous = syncing;
    syncing = true;
    try { return live[method](...args); }
    finally { syncing = previous; }
  }

  // Compare at session close, not per tick. A late candidate decision on
  // the same sample must not produce two mutually exclusive divergences.
  function finish(id) {
    const pair = sessions.get(id);
    if (!pair) return;
    sessions.delete(id);
    candidate.endSession(id);
    count('ended');
    if (pair.sync) return;
    if (pair.actual) count(pair.would ? 'both' : 'liveOnly');
    else count(pair.would ? 'candidateOnly' : 'neither');
  }

  return {
    ...live,
    mergeBans(...args) { return sync('mergeBans', args); },
    kickBannedSessions(...args) { return sync('kickBannedSessions', args); },
    startSession(info) {
      const { playerId, onKick } = info;
      const pair = { actual: false, would: false, sync: false };
      const result = live.startSession({
        ...info,
        onKick(...args) {
          observe(() => {
            if (pair.actual || pair.sync || sessions.get(playerId) !== pair) return;
            pair.sync = syncing;
            pair.actual = !syncing;
            count(syncing ? 'syncKicks' : 'liveActions');
          });
          return onKick?.apply(this, args);
        },
      });
      observe(() => {
        finish(playerId);
        const verified = typeof info.uid === 'string' && info.uid === info.verifiedUid &&
          !!info.uid.trim() && info.uid.toLowerCase() !== 'anon';
        sessions.set(playerId, pair);
        candidate.startSession({
          playerId, mode: info.mode, touchMode: info.touchMode,
          uid: verified ? 'observed' : null, verifiedUid: verified ? 'observed' : null,
        });
        count('sessions');
        if (info.mode === 'defuse') count('defuse');
        if (info.mode === 'infection') count('infection');
        if (info.mode === 'deathmatch') count('deathmatch');
        if (verified) count('verified');
      });
      return result;
    },
    endSession(id) {
      const result = live.endSession(id);
      observe(() => finish(id));
      return result;
    },
    updateClientSignals(id, data, now) {
      const result = live.updateClientSignals(id, data, now);
      observe(() => {
        const { acMask, untrustedCount, touchMode } = data;
        candidate.updateClientSignals(id, { acMask, untrustedCount, touchMode }, now);
      });
      return result;
    },
    observeViewTime(id, data, now) {
      const result = live.observeViewTime(id, data, now);
      observe(() => {
        const { viewTime, receivedAt, maxAllowedRewindMs } = data;
        candidate.observeViewTime(id, { viewTime, receivedAt, maxAllowedRewindMs }, now);
      });
      return result;
    },
    observeShotFlood(id, data, now) {
      const result = live.observeShotFlood(id, data, now);
      observe(() => {
        const { reason, jumpSize, shotsPerSec } = data;
        candidate.observeShotFlood(id, { reason, jumpSize, shotsPerSec }, now);
      });
      return result;
    },
    onInput(player, input, raw, now) {
      const result = live.onInput(player, input, raw, now);
      observe(() => {
        candidate.onInput(pose(player), sample(input), null, now);
        count('inputs');
      });
      return result;
    },
    checkShotRateAndJump(player, input, now) {
      const result = live.checkShotRateAndJump(player, input, now);
      observe(() => {
        const other = candidate.checkShotRateAndJump(pose(player), sample(input), now);
        count('rateChecks');
        if (result.allow !== other.allow) count('rateDiff');
      });
      return result;
    },
    maxAllowedRewindMsFor(...args) {
      const result = live.maxAllowedRewindMsFor(...args);
      observe(() => {
        const other = candidate.maxAllowedRewindMsFor(...args);
        count('rewindChecks');
        if (result !== other) count('rewindDiff');
      });
      return result;
    },
    evaluateShot(player, input, command, now) {
      const result = live.evaluateShot(player, input, command, now);
      return observe(() => {
        const other = candidate.evaluateShot(pose(player), sample(input),
          command ? { receivedAt: command.receivedAt } : null, now);
        count('shots');
        if (!result.allow) count('liveRejects');
        if (!other.allow) count('candidateRejects');
        if (result.allow !== other.allow) count('rejectDiff');
        if (!result.allow || !other.allow || !other.shot) return result;
        // Only internal settlement sees this pair. Serialized responses,
        // authorization and rejection reasons always belong to live.
        const wrapped = { ...result };
        Object.defineProperty(wrapped, 'shot', { value: { live: result.shot, other: other.shot } });
        if (other.afterFire) {
          Object.defineProperty(wrapped, 'afterFire', { value() {
            const output = result.afterFire?.();
            observe(() => other.afterFire());
            return output;
          } });
        }
        return wrapped;
      }) ?? result;
    },
    confirmShotHit(shot, shooter, victim, data, now) {
      const result = live.confirmShotHit?.(shot.live ?? shot, shooter, victim, data, now);
      observe(() => {
        if (!shot.other) return;
        const { weapon, headshot, killed } = data;
        candidate.confirmShotHit(shot.other, pose(shooter), pose(victim), { weapon, headshot, killed }, now);
      });
      return result;
    },
    observeRoomEvents(room, events, now) {
      const result = live.observeRoomEvents(room, events, now);
      observe(() => {
        // Candidate gun evidence is supplied directly by confirmShotHit.
        // Only kill credit needs the event stream and victim roster metadata.
        if (!events?.length) return;
        const kills = [], players = new Map();
        for (const e of events) {
          if (e.type !== 'kill') continue;
          const { killerId, killerControllerId, victimId, credited, headshot, weapon } = e;
          kills.push({ type: 'kill', killerId, killerControllerId, victimId, credited, headshot, weapon });
          const p = room.players.get(victimId);
          if (p) players.set(victimId, { bot: p.bot, controllerId: p.controllerId });
        }
        if (kills.length) candidate.observeRoomEvents({ players }, kills, now);
      });
      return result;
    },
  };
}
