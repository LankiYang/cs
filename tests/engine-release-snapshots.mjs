import assert from 'node:assert/strict';
import test from 'node:test';
import { SnapshotBatch } from '../server/engine/snapshot-batch.js';
import { SnapshotChannel } from '../server/engine/snapshot-channel.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';

const named = { snapshotDelta: 1, ackDelta: 1 };
const wire = packet => JSON.parse(JSON.stringify(packet));
const view = (time, round = 1) => ({
  type: 'snapshot', room: 'FPS', time, round, events: [], players: [{ id: 'a', x: time }],
});

test('lost return traffic keeps the active ACK base through periodic full frames in a bounded window', () => {
  const stream = new SnapshotChannel(named);
  const acks = [];
  const receiver = new SnapshotReceiver(id => acks.push(id));
  for (let i = 0; i <= 100; i++) {
    const now = i * 67;
    const state = view(now, { number: 1, timeLeft: 100 - i });
    const packet = wire(stream.encode(state, now, { full: i % 45 === 0 }));
    if (i % 45) assert.equal(packet.baseSid, 1);
    assert.deepEqual(receiver.accept(packet, now), { ...state, sid: packet.sid }, 'frame ' + packet.sid);
    if (!i) stream.acknowledge(acks[0], now + 1);
    assert.ok(receiver.history.size <= 30);
  }
  assert.ok(!acks.includes(0));
  const { ackSid } = receiver.attach({}, 6710);
  stream.acknowledge(ackSid, 6720);
  const packet = wire(stream.encode(view(6800, { number: 1, timeLeft: 0 }), 6800));
  assert.equal(packet.baseSid, ackSid);
  assert.equal(receiver.accept(packet, 6800).players[0].x, 6800);
  assert.ok(!receiver.history.has(1));
});

test('a numbered patch without a usable base cannot borrow current state or acknowledge its events', () => {
  const stream = new SnapshotChannel(named);
  const acks = [];
  const receiver = new SnapshotReceiver(id => acks.push(id));
  const first = stream.encode(view(0), 0);
  receiver.accept(first, 0);
  stream.acknowledge(first.sid, 1);
  const current = receiver.accept(stream.encode(view(50), 50), 50);
  // x has returned to its original value, so the patch omits x. Applying it
  // over the latest frame instead would silently keep the wrong position.
  const broken = wire(stream.encode({ ...view(0), time: 100 }, 100));
  broken.events = [{ seq: 1, kind: 'shot' }];
  const { sid, ...unsequenced } = broken;
  assert.equal(receiver.accept(unsequenced, 99), null);
  assert.equal(receiver.current, current);
  delete broken.baseSid;
  assert.equal(receiver.accept(broken, 100), null);
  assert.equal(receiver.accept(broken, 449), null);
  assert.deepEqual(acks, [1, 0]);
  assert.deepEqual(receiver.attach({}, 449), {});
  assert.equal(receiver.current, current);
  // Lose the first resync request and deliver the retry.
  assert.equal(receiver.accept(stream.encode(view(450), 450), 450), null);
  assert.deepEqual(acks, [1, 0, 0]);
  stream.acknowledge(0, 451);
  const full = stream.encode(view(500), 500);
  assert.equal(full.type, 'snapshot');
  assert.deepEqual(receiver.accept(full, 500).events, []);
  assert.equal(receiver.accept(broken, 510), null);
  assert.equal(receiver.attach({}, 520).ackSid, full.sid);
});

test('round changes retire old bases, ACKs and late events without rewinding the sequence', () => {
  const peer = { stream: new SnapshotChannel(named), eventCursor: 0 };
  const receiver = new SnapshotReceiver();
  function publish(now, round, events) {
    return wire(new SnapshotBatch(view(now, round), events).encode(peer, now, false, events.length));
  }
  const initial = publish(0, 1, []);
  receiver.accept(initial, 0);
  peer.stream.acknowledge(initial.sid, 1);
  const late = publish(67, 1, [{ seq: 1, kind: 'shot' }]);
  peer.stream.reset();
  const fresh = publish(134, 2, [{ seq: 1, kind: 'reload' }]);
  assert.equal(fresh.type, 'snapshot');
  assert.ok(fresh.sid > late.sid);
  assert.deepEqual(receiver.accept(fresh, 134).events, [{ seq: 1, kind: 'reload' }]);
  assert.deepEqual([...receiver.history.keys()], [fresh.sid]);
  assert.equal(peer.stream.acknowledge(late.sid, 135), undefined);
  assert.equal(receiver.accept(late, 136), null);
  assert.equal(receiver.accept(fresh, 137), null);
  assert.equal(peer.stream.acknowledge(fresh.sid, 138).marker, 1);
  peer.eventCursor = 1;
  const next = publish(201, 2, [{ seq: 1, kind: 'reload' }]);
  assert.deepEqual(receiver.accept(next, 201).events, []);
});

test('ordered clients still apply unnumbered patches and inline events after reconnect', () => {
  const receiver = new SnapshotReceiver();
  receiver.accept({ ...view(0), sid: 7 }, 0);
  receiver.reset();
  const stream = new SnapshotChannel({ snapshotDelta: 1 });
  for (const now of [0, 67, 134]) {
    const state = view(now);
    if (now === 67) state.events.push({ id: 'shot-a' });
    const packet = wire(stream.encode(state, now));
    assert.equal(packet.type, now ? 'snapshotDelta' : 'snapshot');
    assert.equal(packet.sid, undefined);
    assert.deepEqual(receiver.accept(packet, now), state);
    assert.deepEqual(receiver.attach({}, now), {});
  }
});
