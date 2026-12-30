import { encodeDeltaSnapshot } from '../../shared/snapshot-delta.js';

// A moving disguise should not force a retransmission of every stationary
// object. Indices are valid only in the named ACK base, in its opaque ID order.
function compactMoves(packet, base) {
  const next = packet.props;
  if (packet.type !== 'snapshotDelta' || !next || next.length < 2 || next.length !== base?.props?.length)
    return packet;
  const propMoves = [];
  for (let i = 0; i < next.length; i++) {
    const { id, form, x, y, z } = next[i], prev = base.props[i];
    if (id !== prev.id || form !== prev.form) return packet;
    if (x !== prev.x || y !== prev.y || z !== prev.z) propMoves.push([i, x, y, z]);
  }
  // The original patch may also serve an older client.
  const { props, ...rest } = packet;
  return { ...rest, propMoves };
}

// Exactly one tick and one visibility scope. Only already-projected data is
// allowed here. Each connection owns its ACK window or ordered baseline.
export class SnapshotBatch {
  #patches = new Map();
  #batches = new Map();

  constructor(state, events) {
    this.state = state;
    this.events = events;
  }

  encode(peer, now, full, marker) {
    let packet;
    if (peer.stream) {
      packet = peer.stream.encode(this.state, now, { full, marker, cache: this.#patches });
      if (!packet) return null;
      if (peer.propMoves) packet = compactMoves(packet, peer.stream.baseline);
    } else {
      const base = peer.baseline;
      if (full || !base) packet = this.state;
      else {
        packet = this.#patches.get(base);
        if (!packet) {
          packet = encodeDeltaSnapshot(this.state, base);
          this.#patches.set(base, packet);
        }
      }
      peer.baseline = this.state;
    }

    // Send only the connection-local generation, never the server's scope key.
    // Deltas inherit it from their base. Changing scope always forces a full.
    if (peer.viewEpoch && packet.type === 'snapshot') packet = { ...packet, viewEpoch: peer.viewEpoch };
    let events = this.#batches.get(peer.eventCursor);
    if (!events) {
      events = this.events.filter(e => e.seq > peer.eventCursor);
      this.#batches.set(peer.eventCursor, events);
    }
    return events.length ? { ...packet, events } : packet;
  }
}
