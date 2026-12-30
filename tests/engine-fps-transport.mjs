import assert from 'node:assert/strict';
import { EventEmitter, on, once } from 'node:events';
import test from 'node:test';
import { WebSocket } from 'ws';
import { startGameServer } from '../server/index.js';
import { SnapshotChannel } from '../server/engine/snapshot-channel.js';
import { socketHeartbeat } from '../server/engine/socket-heartbeat.js';
import { SnapshotSender } from '../server/snapshot-stream.js';
import { encodeDeltaSnapshot } from '../shared/snapshot-delta.js';

const named = { snapshotDelta: 1, ackDelta: 1 };
const view = (time, events = []) => ({
  type: 'snapshot', room: 'FPS', time, events, players: [{ id: 'a', x: time }],
});

test('the same views retain ordered and ACK wire formats across loss and a visibility reset', () => {
  const ordered = new SnapshotChannel({ snapshotDelta: 1 });
  const ack = new SnapshotChannel(named);
  const reference = new SnapshotSender();
  let previous;
  for (const time of [0, 67, 134, 201, 268, 335, 402, 469, 536]) {
    if (time === 134 || time === 268) {
      const id = time === 134 ? 1 : 0;
      ack.acknowledge(id, time);
      reference.acknowledge(id);
    }
    if (time === 469) {
      previous = null;
      ordered.reset();
      reference.reset();
      ack.reset();
      assert.equal(ack.acknowledge(1, time), undefined);
    }
    const state = view(time, [{ seq: time }]);
    const cache = new Map();
    const expected = encodeDeltaSnapshot(state, previous);
    const actual = ordered.encode(state, time, { cache });
    assert.equal(JSON.stringify(actual), JSON.stringify(expected));
    assert.equal(JSON.stringify(ack.encode(state, time, { cache })), JSON.stringify(reference.encode(state, time)));
    previous = state;
  }
});

test('a shared projected base cannot transfer inline events between ordered and ACK peers', () => {
  for (const ackFirst of [true, false]) {
    const ack = new SnapshotChannel(named);
    const ordered = new SnapshotChannel({ ackDelta: 1 }); // Missing delta capability.
    assert.equal(ordered.usesAck, false);
    const initial = view(0);
    ack.acknowledge(ack.encode(initial, 0).sid, 10);
    ordered.encode(initial, 0);
    assert.equal(ack.baseline, ordered.baseline);
    const state = view(70, [{ type: 'chat' }]);
    const cache = new Map();
    for (const channel of ackFirst ? [ack, ordered] : [ordered, ack]) {
      const packet = channel.encode(state, 70, { cache });
      assert.equal(packet.type, 'snapshotDelta');
      assert.deepEqual(packet.events, channel === ack ? undefined : state.events);
    }
  }
});

test('invalid timing excludes only the latency sample and duplicate ACKs cannot reconfirm events', () => {
  const channel = new SnapshotChannel(named);
  for (const elapsed of [-1, 0, 1, 2000, 2001]) {
    const { sid } = channel.encode(view(elapsed), 100, { marker: elapsed });
    assert.deepEqual(channel.acknowledge(sid, 100 + elapsed), {
      marker: elapsed, rtt: elapsed >= 1 && elapsed <= 2000 ? elapsed : null,
    });
    assert.equal(channel.ack, sid);
    assert.equal(channel.acknowledge(sid, 120), undefined);
  }
});

test('host-driven heartbeats terminate only the unresponsive connection and sample one RTT per ping', () => {
  const samples = [];
  function connect(onRtt) {
    const socket = new EventEmitter();
    const calls = [];
    socket.ping = () => calls.push('ping');
    socket.terminate = () => calls.push('terminate');
    return { calls, heartbeat: socketHeartbeat(socket, onRtt), pong: () => socket.emit('pong') };
  }
  const direct = connect(rtt => samples.push(rtt));
  const silent = connect();
  direct.pong();
  direct.heartbeat();
  silent.heartbeat();
  direct.pong();
  direct.pong();
  silent.heartbeat();
  direct.heartbeat();
  assert.deepEqual(silent.calls, ['ping', 'terminate']);
  assert.deepEqual(direct.calls, ['ping', 'ping']);
  assert.equal(samples.length, 1);
  assert.ok(samples[0] >= 0);
});

test('standard sockets send team events inline or separately and recover a lost ACK base', { timeout: 15000 }, async t => {
  const server = await startGameServer({ host: '127.0.0.1', port: 0 });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await server.close();
  });
  async function join(ackDelta) {
    const ws = new WebSocket('ws://127.0.0.1:' + server.port + '/ws');
    sockets.push(ws);
    const signal = AbortSignal.timeout(10000);
    const inbox = on(ws, 'message', { signal, close: ['close'] });
    const send = packet => ws.send(JSON.stringify(packet));
    async function read(matches) {
      for (;;) {
        const { value, done } = await inbox.next();
        assert.ok(!done);
        const packet = JSON.parse(value[0]);
        assert.notEqual(packet.type, 'error', packet.code);
        assert.ok(!packet.events?.some(e => e.type === 'enemyOnly'));
        if (matches(packet)) return packet;
      }
    }
    await once(ws, 'open', { signal });
    send({ type: 'join', room: 'MIXED', bots: 0, team: 'CT', snapshotDelta: 1, ackDelta });
    const welcome = await read(p => p.type === 'welcome');
    assert.equal(welcome.snapshotDelta, 1);
    assert.equal(welcome.team, 'CT');
    const initial = await read(p => p.type === 'snapshot');
    assert.equal(initial.sid, ackDelta ? 1 : undefined);
    return { send, read, initial };
  }

  const ack = await join(1);
  const ordered = await join(0);
  const room = server.rooms.get('MIXED');
  room.emit('enemyOnly', { audienceTeam: 'T' });
  room.emit('ours', { audienceTeam: 'CT' });
  const ours = p => p.events?.some(e => e.type === 'ours');
  const event = await ack.read(ours);
  const delta = await ordered.read(ours);
  assert.equal(event.type, 'events');
  assert.equal(delta.type, 'snapshotDelta');
  assert.equal(delta.sid, undefined);
  assert.deepEqual(event.events, delta.events);

  ack.send({ type: 'ping', time: 17, ackSid: ack.initial.sid });
  const patch = await ack.read(p => p.type === 'snapshotDelta');
  assert.equal(patch.baseSid, ack.initial.sid);
  assert.equal(patch.events, undefined);
  ack.send({ type: 'snapAck', ackSid: 0 });
  const recovered = await ack.read(p => p.type === 'snapshot');
  assert.ok(recovered.sid > patch.sid);
  assert.deepEqual(recovered.events, []);
});
