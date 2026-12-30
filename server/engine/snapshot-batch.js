import { encodeDeltaSnapshot } from '../../shared/snapshot-delta.js';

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
