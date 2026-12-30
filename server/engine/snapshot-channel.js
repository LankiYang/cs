import { encodeDeltaSnapshot } from '../../shared/snapshot-delta.js';
import { SnapshotSender } from '../snapshot-stream.js';

// One channel per connection, created only for a delta-capable route.
// The host supplies an already projected view and decides how to deliver events.
export class SnapshotChannel {
  #sender;
  #orderedBase = null;

  constructor(join) {
    this.#sender = join.snapshotDelta === 1 && join.ackDelta === 1 ? new SnapshotSender() : null;
  }

  get usesAck() {
    return this.#sender !== null;
  }

  get ack() {
    return this.#sender?.ack ?? 0;
  }

  get baseline() {
    return this.#sender ? this.#sender.baseline : this.#orderedBase;
  }

  // Same socket, new round or audience. Keep sequence numbers monotonic.
  reset() {
    this.#sender?.reset();
    this.#orderedBase = null;
  }

  acknowledge(id, now) {
    const record = this.#sender?.acknowledge(id);
    if (!record) return;
    const elapsed = now - record.sentAt;
    // An outlier still confirms its event marker and baseline.
    return { marker: record.marker, rtt: elapsed >= 1 && elapsed <= 2000 ? elapsed : null };
  }

  // A cache belongs to one projected view in one tick. Ordered clients advance
  // on delivery, while named deltas advance only on an explicit acknowledgement.
  encode(state, now, { full = false, marker, cache } = {}) {
    if (this.#sender) {
      // Ordered deltas may carry inline events. Their patch cannot serve an
      // ACK client whose events travel separately, even with the same base.
      return this.#sender.encode(state, now, { full, marker, cache: state.events?.length ? undefined : cache });
    }
    const base = this.#orderedBase;
    let packet = state;
    if (!full && base) {
      packet = cache?.get(base);
      if (!packet) {
        packet = encodeDeltaSnapshot(state, base);
        cache?.set(base, packet);
      }
    }
    this.#orderedBase = state;
    return packet;
  }
}
