import assert from 'node:assert/strict';
import { EventEmitter, on, once } from 'node:events';
import { connect } from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { closeAfterNotice, socketHeartbeat } from '../server/engine/socket-heartbeat.js';
import { RoomLifetime, retireVacantRoom } from '../server/room-lifecycle.js';
import { startGameServer } from '../server/index.js';
import { launch } from '../server/infection/host.js';
import { arenaProtocol } from '../shared/arena.js';
import { Room } from '../server/infection/rooms.js';
import { loadMap } from '../server/infection/maps.js';
import { createPlayerTelemetry } from '../server/player-telemetry.js';

test('rejoining before publication cannot inherit deaths from an offline seat', async () => {
  const map = await loadMap('depot', '/no-models');
  for (const companion of [false, true]) {
    const records = [];
    const telemetry = createPlayerTelemetry({ emitEvent: e => records.push(e) });
    const room = new Room('LOCAL', { map, telemetry });
    const join = resumeToken => room.connect({ readyState: 1, bufferedAmount: 0, send() {} }, { version: arenaProtocol, resumeToken });
    const first = join();
    const other = companion && join();
    room.publish();
    room.disconnect(first, first.socket);
    room.publish();
    room.advance();
    room.match.signal('down', first.id, { by: 2 });
    const resumed = join(first.secret);
    room.publish();
    room.disconnect(resumed, resumed.socket, true);
    assert.equal(records.filter(e => e.k === 'sess').at(-1).cmb.d, 0);
    if (other) room.disconnect(other, other.socket, true);
  }
});

const loopback = { host: '127.0.0.1', port: 0 };
test('an orderly shutdown counts an unpublished elimination exactly once', async () => {
  const records = [];
  const telemetry = createPlayerTelemetry({ emitEvent: e => records.push(e) });
  const room = new Room('LOCAL', { map: await loadMap('depot', '/no-models'), telemetry });
  const peer = room.connect({ readyState: 1, bufferedAmount: 0, send() {} }, { version: arenaProtocol });
  room.match.signal('down', peer.id, { by: 2 });
  room.dispose('shutdown');
  room.dispose('shutdown');
  assert.deepEqual(records.filter(e => e.k === 'sess').map(e => e.cmb.d), [1]);
});
const deadline = { timeout: 15000 };

async function join(t, host, options) {
  const ws = new WebSocket('ws://127.0.0.1:' + host.port + '/ws');
  t.after(() => ws.terminate());
  const packets = on(ws, 'message', { close: ['close'], signal: t.signal });
  const send = message => ws.send(JSON.stringify(message));
  async function read(predicate) {
    for (;;) {
      const { done, value } = await packets.next();
      assert.ok(!done, 'connection closed before expected message');
      const message = JSON.parse(value[0]);
      if (predicate(message)) return message;
      assert.notEqual(message.type, 'error', message.code);
    }
  }
  await once(ws, 'open');
  send({ type: 'join', ...options });
  const welcome = await read(msg => msg.type === 'welcome');
  return { ws, welcome, send, read };
}

test('closing sockets stop sampling RTT, pinging and scheduling delayed kicks', async () => {
  const socket = new EventEmitter();
  const events = [];
  for (const key of ['close', 'ping', 'terminate']) socket[key] = () => events.push(key);
  socket.readyState = WebSocket.OPEN;
  const beat = socketHeartbeat(socket, () => events.push('rtt'));
  beat();
  socket.emit('pong');
  closeAfterNotice(socket, 1000, 'AFK', 50);
  socket.readyState = WebSocket.CLOSING;
  beat();
  socket.emit('close');
  socket.emit('pong');
  beat();
  await delay(65);
  assert.equal(socket.listenerCount('pong'), 0);
  assert.deepEqual(events, ['ping', 'rtt']);
});

test('retirement releases leftover legacy seats even when the simulation clock lags', () => {
  const expired = [];
  const lifetime = new RoomLifetime({ clock: () => 0, onExpire: value => expired.push(value) });
  const room = { lifetime };
  const rooms = new Map([['LATE', room]]);
  lifetime.reserve('legacy', 1, 30000, { keepRoom: false });
  lifetime.reserve('active', 2, 5000);
  lifetime.vacant(100);
  assert.equal(retireVacantRoom(rooms, 'LATE', room, 5099), false);
  assert.equal(lifetime.held.size, 2);
  assert.equal(retireVacantRoom(rooms, 'LATE', room, 5100), true);
  assert.equal(lifetime.held.size, 0);
  assert.deepEqual(expired, [1, 2]);
});

test('standard shutdown waits for active connections and discards both live and held seats', deadline, async t => {
  const host = await startGameServer(loopback);
  t.after(() => host.close());
  const options = { room: 'FINISH', bots: 0, reconnect: true, snapshotDelta: 1 };
  const first = await join(t, host, options);
  const second = await join(t, host, options);
  const room = host.rooms.get(options.room);
  const old = room.clients.get(first.welcome.id);
  const live = room.clients.get(second.welcome.id);
  const dropped = once(old, 'close');
  first.ws.terminate();
  await dropped;
  assert.equal(room.lifetime.held.size, 1);
  const incoming = once(host.server, 'connection');
  const pending = connect(host.port, loopback.host);
  t.after(() => pending.destroy());
  const [request] = await incoming;
  const received = once(request, 'data');
  pending.write('GET /health HTTP/1.1\r\n');
  await received;
  const closing = host.close();
  assert.equal(host.close(), closing);
  await closing;
  assert.equal(host.rooms.size, 0);
  assert.equal(host.wss.clients.size, 0);
  assert.equal(request.destroyed, true);
  assert.equal(room.humanCount, 0);
  assert.equal(room.lifetime.held.size, 0);
  assert.equal(live.snapshots, null);
  assert.equal(old.snapshots, null);
  assert.equal(live.readyState, WebSocket.CLOSED);
});

test('a busy local port rejects worker startup without taking down the existing worker', deadline, async t => {
  const host = await startGameServer(loopback);
  t.after(() => host.close());
  await assert.rejects(startGameServer({ ...loopback, port: host.port }), { code: 'EADDRINUSE' });
  await join(t, host, { room: 'LISTEN', bots: 0 });
});

test('one failed simulation is retired once and other rooms keep advancing', deadline, async t => {
  const host = await startGameServer(loopback);
  t.after(() => host.close());
  const failed = await join(t, host, { room: 'FAILED', bots: 0, reconnect: true });
  const live = await join(t, host, { room: 'INTACT', bots: 0 });
  const room = host.rooms.get('FAILED');
  const closed = once(failed.ws, 'close');
  const log = t.mock.method(console, 'error', () => {});
  room.tick = () => { throw Error('fixture failure'); };
  await failed.read(msg => msg.type === 'error' && msg.code === 'SIMULATION_ERROR');
  assert.equal((await closed)[0], 1011);
  assert.equal(host.rooms.has('FAILED'), false);
  assert.equal(room.lifetime.held.size, 0);
  host.rooms.get('INTACT').emit('afterFailure');
  await live.read(msg => msg.events?.some(e => e.type === 'afterFailure'));
  assert.equal(log.mock.callCount(), 1);
});

test('backlogged ACK peers keep reliable events while ordered peers flush a large batch losslessly', deadline, async t => {
  const host = await startGameServer(loopback);
  t.after(() => host.close());
  const options = { room: 'BOUNDS', bots: 0, team: 'CT', snapshotDelta: 1 };
  const ordered = await join(t, host, options);
  const ack = await join(t, host, { ...options, ackDelta: 1 });
  const room = host.rooms.get(options.room);
  const stream = room.clients.get(ack.welcome.id);
  const queue = room.clients.get(ordered.welcome.id);
  const initial = await ack.read(msg => msg.type === 'snapshot');
  ack.send({ type: 'ping', time: 1, ackSid: initial.sid });
  await ack.read(msg => msg.type === 'pong');
  assert.equal(stream.snapshots.ack, initial.sid);
  // Hold the 250 ms coalescing window open independently of CI load.
  for (const socket of [queue, stream]) {
    socket.gatewayBufferedBytes = 26000;
    socket.lastSnapshotSentAt = Infinity;
  }
  const batch = msg => msg.events?.some(e => e.type === 'batch');
  const ids = msg => msg.events.filter(e => e.type === 'batch').map(e => e.index);
  room.emit('batch', { index: 0 });
  assert.deepEqual(ids(await ack.read(batch)), [0]);
  assert.equal(stream.lastSnapshotSentAt, Infinity);
  assert.deepEqual(ids({ events: queue.pendingEvents }), [0]);
  for (let index = 1; index <= 135; index++) room.emit('batch', { index });
  const reliable = await ack.read(batch);
  assert.equal(reliable.type, 'events');
  assert.equal(ids(reliable).length, 135);
  assert.equal(queue.pendingEvents.length, 0);
  const flushed = await ordered.read(batch);
  assert.deepEqual(ids(flushed), Array.from({ length: 136 }, (_, i) => i));
  stream.gatewayBufferedBytes = 0;
  await ack.read(msg => msg.type === 'snapshotDelta' && msg.baseSid === initial.sid);
});

// The map loader owns one collision world. Run the arena case after the
// standard worker cases, with an in-memory training map and no model files.
test('arena recovery and shutdown release old streams without generating offline frames or new reservations', deadline, async t => {
  const host = await launch({ port: 0, key: 'depot', root: '/no-local-models' });
  t.after(() => host.close());
  const options = { mode: 'infection', version: arenaProtocol, snapshotDelta: 1, ackDelta: 1 };
  const first = await join(t, host, options);
  const { room: code, resumeToken } = first.welcome;
  const room = host.rooms.get(code);
  const peer = room.peers.get(resumeToken);
  const dropped = once(peer.socket, 'close');
  first.ws.terminate();
  await dropped;
  assert.equal(room.lifetime.held.size, 1);
  assert.equal(peer.stream, null);
  assert.equal(peer.views.size, 0);
  const count = room.published;
  room.advance();
  room.publish();
  assert.equal(room.published, count);
  const back = await join(t, host, { ...options, room: code, resumeToken, resumeOnly: true });
  assert.equal(back.welcome.resumed, true);
  assert.equal((await back.read(msg => msg.type === 'frame')).state.type, 'snapshot');
  const live = peer.socket;
  live.gatewayBufferedBytes = 180000;
  room.publish();
  assert.equal(peer.full, true);
  live.gatewayBufferedBytes = 0;
  room.publish();
  assert.equal(peer.full, false);
  const other = await join(t, host, { ...options, room: code });
  const held = room.peers.get(other.welcome.resumeToken);
  const gone = once(held.socket, 'close');
  other.ws.terminate();
  await gone;
  assert.equal(room.lifetime.held.size, 1);
  const closing = host.close();
  assert.equal(host.close(), closing);
  await closing;
  assert.equal(host.rooms.size, 0);
  assert.equal(room.peers.size, 0);
  assert.equal(room.lifetime.held.size, 0);
  assert.equal(room.antiCheat.summary().activeSessions, 0);
  assert.equal(peer.stream, null);
  assert.equal(peer.socket, null);
  assert.equal(live.readyState, WebSocket.CLOSED);
});
