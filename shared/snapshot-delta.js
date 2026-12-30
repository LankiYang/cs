/**
 * Lossless delta compression for authoritative JSON snapshots.
 * Omits unchanged top-level metadata and unchanged per-player fields so
 * steady-state ticks shrink by ~50-70% while reconstructing the exact same
 * snapshot object on the client.
 */

const TOP_LEVEL_SKIP = new Set(['type', 'time', 'players', 'events', 'sid', 'baseSid']);

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  const aArr = Array.isArray(a);
  if (aArr !== Array.isArray(b)) return false;
  if (aArr) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) return false;
  }
  return true;
}

function diffPlayer(curr, prev) {
  if (!prev) return curr;
  let patch = null;
  const currKeys = Object.keys(curr);
  for (let i = 0; i < currKeys.length; i++) {
    const k = currKeys[i];
    if (k === 'id') continue;
    if (!deepEqual(curr[k], prev[k])) {
      if (!patch) patch = { id: curr.id };
      patch[k] = curr[k];
    }
  }
  const prevKeys = Object.keys(prev);
  let deleted = null;
  for (let i = 0; i < prevKeys.length; i++) {
    const k = prevKeys[i];
    if (k === 'id') continue;
    if (!Object.prototype.hasOwnProperty.call(curr, k)) {
      if (!deleted) deleted = [];
      deleted.push(k);
    }
  }
  if (deleted) {
    if (!patch) patch = { id: curr.id };
    patch._del = deleted;
  }
  return patch;
}

/**
 * Produce a compact `snapshotDelta` packet against `prevSnapshot`, or return
 * `currSnapshot` unchanged when no baseline exists.
 */
export function encodeDeltaSnapshot(currSnapshot, prevSnapshot) {
  if (!prevSnapshot || prevSnapshot.room !== currSnapshot.room) {
    return currSnapshot;
  }
  const delta = { type: 'snapshotDelta', time: currSnapshot.time };

  for (const key of Object.keys(currSnapshot)) {
    if (TOP_LEVEL_SKIP.has(key)) continue;
    if (!deepEqual(currSnapshot[key], prevSnapshot[key])) {
      delta[key] = currSnapshot[key];
    }
  }

  const prevDeleted = [];
  for (const key of Object.keys(prevSnapshot)) {
    if (TOP_LEVEL_SKIP.has(key)) continue;
    if (!Object.prototype.hasOwnProperty.call(currSnapshot, key)) {
      prevDeleted.push(key);
    }
  }
  if (prevDeleted.length) delta._del = prevDeleted;

  const prevById = new Map();
  for (const p of prevSnapshot.players || []) prevById.set(p.id, p);

  const currOrder = [];
  const playerPatches = [];
  const currIds = new Set();
  for (const p of currSnapshot.players || []) {
    currIds.add(p.id);
    currOrder.push(p.id);
    const patch = diffPlayer(p, prevById.get(p.id));
    if (patch) playerPatches.push(patch);
  }
  const removedPlayers = [];
  for (const id of prevById.keys()) {
    if (!currIds.has(id)) removedPlayers.push(id);
  }

  if (playerPatches.length) delta.p = playerPatches;
  if (removedPlayers.length) delta.rm = removedPlayers;
  const prevOrder = (prevSnapshot.players || []).map(p => p.id);
  if (!deepEqual(currOrder, prevOrder)) delta.po = currOrder;
  if (currSnapshot.events?.length) delta.events = currSnapshot.events;

  return delta;
}

/**
 * Reconstruct a full `type: 'snapshot'` object from a `snapshotDelta` and the
 * previous full snapshot.
 */
export function applyDeltaSnapshot(packet, prevSnapshot) {
  if (!packet || packet.type !== 'snapshotDelta') return packet;
  if (!prevSnapshot) return null;

  const full = { ...prevSnapshot, type: 'snapshot', time: packet.time, events: packet.events || [] };

  if (Array.isArray(packet._del)) {
    for (const k of packet._del) delete full[k];
  }
  for (const key of Object.keys(packet)) {
    if (key === 'type' || key === 'time' || key === 'p' || key === 'rm' || key === 'po' || key === '_del' || key === 'events' || key === 'sid' || key === 'baseSid' || key === 'propMoves') continue;
    full[key] = packet[key];
  }

  if (Object.hasOwn(packet, 'propMoves')) {
    // Only a named base can define these slots. Validate before accepting
    // the frame and leave the base intact for reordered packets.
    const moves = packet.propMoves, props = prevSnapshot.props;
    if (!Number.isSafeInteger(packet.sid) || !Number.isSafeInteger(packet.baseSid) ||
        packet.baseSid <= 0 || packet.sid <= packet.baseSid || !Array.isArray(props) || full.props !== props ||
        !Array.isArray(moves) || !moves.length || moves.length > props.length) return null;
    full.props = props.slice();
    let last = -1;
    for (const move of moves) {
      if (!Array.isArray(move) || move.length !== 4 || !move.every(Number.isFinite)) return null;
      const [index, x, y, z] = move;
      if (!Number.isInteger(index) || index <= last || !props[index]) return null;
      last = index;
      full.props[index] = { ...props[index], x, y, z };
    }
  }

  const byId = new Map();
  for (const p of prevSnapshot.players || []) byId.set(p.id, p);

  if (Array.isArray(packet.rm)) {
    for (const id of packet.rm) byId.delete(id);
  }
  if (Array.isArray(packet.p)) {
    for (const patch of packet.p) {
      const prev = byId.get(patch.id);
      if (!prev) {
        const clean = { ...patch };
        delete clean._del;
        byId.set(patch.id, clean);
      } else {
        const merged = { ...prev, ...patch };
        if (Array.isArray(patch._del)) {
          for (const k of patch._del) delete merged[k];
        }
        delete merged._del;
        byId.set(patch.id, merged);
      }
    }
  }

  if (Array.isArray(packet.po)) {
    const ordered = [];
    for (const id of packet.po) {
      const p = byId.get(id);
      if (p) ordered.push(p);
    }
    full.players = ordered;
  } else {
    full.players = [...byId.values()];
  }

  return full;
}

// Keep the same bounded window at both ends. Until a newer ACK reaches the
// sender, even the oldest frame can still be the base for the next delta.
export function rememberSnapshot(history, sid, entry, baseSid) {
  history.set(sid, entry);
  if (history.size > 30) {
    const ids = history.keys();
    const oldest = ids.next().value;
    history.delete(oldest === baseSid ? ids.next().value : oldest);
  }
}

function roundNumber(state) {
  const round = state?.round;
  return typeof round === 'object' ? round?.number : round;
}

/** Handles both ordered legacy snapshots and deltas against a named, acknowledged base. */
export class SnapshotReceiver {
  constructor(sendAck) {
    this.sendAck = sendAck;
    this.history = new Map();
    this.reset();
  }
  reset() {
    this.history.clear();
    this.current = null;
    this.sid = this.baseSid = this.lastSent = 0;
    this.lastAckAt = this.lastRequest = -Infinity;
    this.recovering = false;
  }
  attach(packet, now = performance.now()) {
    if (this.sid && !this.recovering) {
      packet.ackSid = this.sid;
      this.lastSent = this.sid;
      this.lastAckAt = now;
    }
    return packet;
  }
  accept(packet, now = performance.now()) {
    if (!packet || (packet.type !== 'snapshot' && packet.type !== 'snapshotDelta')) return null;
    const numbered = Number.isSafeInteger(packet.sid);
    // A connection negotiates one format. A missing sequence on an ACK
    // stream must not turn a delayed packet into an ordered legacy frame.
    if (!numbered && (this.sid || packet.sid !== undefined || packet.baseSid !== undefined)) return null;
    if (numbered && packet.sid <= this.sid) return null;
    let state = packet;
    if (packet.type === 'snapshotDelta') {
      // Only ordered legacy deltas can implicitly refer to the latest state.
      const base = numbered ? this.history.get(packet.baseSid) : this.current;
      state = !this.recovering && base && applyDeltaSnapshot(packet, base);
      if (!state) {
        if (numbered && now - this.lastRequest >= 350) {
          this.lastRequest = now;
          this.recovering = true;
          this.sendAck?.(0);
        }
        return null;
      }
    }
    // A periodic full can still be followed by deltas on the previous base.
    // Retire the window only at a transition, without rewinding the sequence.
    if (packet.type === 'snapshot' && (packet.room !== this.current?.room ||
        packet.viewEpoch !== this.current?.viewEpoch || roundNumber(packet) !== roundNumber(this.current))) {
      this.history.clear();
      this.baseSid = 0;
    }
    if (numbered) {
      if (state !== packet) {
        state.sid = packet.sid;
        this.baseSid = packet.baseSid;
      }
      this.sid = packet.sid;
      rememberSnapshot(this.history, this.sid, state, this.baseSid);
      this.recovering = false;
      if (this.sid > this.lastSent && (packet.type === 'snapshot' || now - this.lastAckAt > 150)) {
        this.lastSent = this.sid;
        this.lastAckAt = now;
        this.sendAck?.(this.sid);
      }
    }
    this.current = state;
    return state;
  }
}
