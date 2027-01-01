// Real-time loopback soak. One long-lived match per group, except the
// final group which retires during play to exercise the empty-room path.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { WebSocket } from 'ws';
import { launch } from '../server/infection/host.js';
import { arenaProtocol } from '../shared/arena.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';

const { values } = parseArgs({ options: { seconds: { type: 'string', default: '1800' } } });
const seconds = Number(values.seconds);
assert.ok(Number.isSafeInteger(seconds) && seconds >= 60 && seconds <= 7200);
const groups = 4;
const host = await launch({ mode: 'prophunt', port: 0, maxRooms: groups });
let sharedNav;
const scenes = new WeakSet();
const clients = new Set(), errors = [];
let created = 0, retired = 0, resumed = 0, frames = 0, rotations = 0, finished = 0;
let maxGap = 0, samples = 0;
const gaps = new Uint32Array(5001);
const start = performance.now(), end = start + seconds * 1000;
const time = () => Math.round((performance.now() - start) / 1000);
const percentile = p => {
  let n = 0;
  return gaps.findIndex(k => (n += k) >= samples * p);
};
function report() {
  global.gc?.();
  const { heapUsed, rss, arrayBuffers } = process.memoryUsage();
  console.log(JSON.stringify({ seconds: time(), frames, created, retired, resumed, rotations, finished,
    rooms: host.rooms.size, sockets: clients.size, heapUsed, rss, arrayBuffers, errors: errors.length,
    gapMs: { p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), max: Math.ceil(maxGap) } }));
}
async function connect(group, index, seat = {}) {
  const ws = new WebSocket('ws://127.0.0.1:' + host.port + '/ws');
  clients.add(ws);
  ws.on('close', () => clients.delete(ws));
  ws.on('error', err => errors.push(err));
  const receiver = new SnapshotReceiver(ackSid => {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'snapAck', ackSid }));
  });
  const ready = Promise.withResolvers();
  let seq = 0, previous, welcome;
  ws.on('message', data => {
    const packet = JSON.parse(data);
    if (packet.type === 'welcome') {
      // ws can deliver the first frame before the promise continuation.
      welcome = packet;
      if (packet.resumed) resumed++;
      ready.resolve(packet);
      return;
    }
    if (packet.type === 'matchEnded') { group.done = true; return; }
    if (packet.type !== 'frame') {
      const err = Error(packet.code || packet.type);
      errors.push(err);
      ready.reject(err);
      return;
    }
    const s = receiver.accept(packet.state);
    if (!s || !welcome || s.room !== welcome.room || s.round < (seat.round ?? 1)) {
      errors.push(Error('Invalid snapshot ' + JSON.stringify([s?.room, welcome?.room, s?.round, seat.round, packet.state.sid])));
      return;
    }
    const now = performance.now();
    if (previous) {
      const gap = now - previous;
      gaps[Math.min(5000, Math.round(gap))]++;
      samples++;
      maxGap = Math.max(maxGap, gap);
    }
    previous = now;
    frames++;
    const me = s.players.find(p => p.id === welcome.id);
    if (!me) { errors.push(Error('Missing seat')); return; }
    if (!index && s.round !== seat.round) {
      const room = host.rooms.get(s.room);
      if (!room || room.match.map !== host.map || room.options.nav !== (sharedNav ??= room.options.nav))
        errors.push(Error('Map or navigation not reused'));
      if (room && scenes.has(room.match.sceneProps)) errors.push(Error('Shared mutable scenery'));
      if (room) scenes.add(room.match.sceneProps);
      if (s.round === 2 && seat.round === 1) {
        if (me.role === seat.role) errors.push(Error('Side did not rotate'));
        rotations++;
      }
    }
    seat.round = s.round;
    seat.phase = s.phase;
    seat.role = me.role;
    if (ws.readyState === 1 && me.status === 'alive' && !s.winner) {
      ws.send(JSON.stringify(receiver.attach({ type: 'input', seq: ++seq, round: s.round, life: me.life,
        yaw: Math.sin(seq / 20 + index), pitch: .05, forward: Math.sin(seq / 43),
        fire: me.role === 'hunter' ? seq % 25 === 0 : seq % 330 === 0,
        skill: seq % 190 === 0, reload: seq % 233 === 0, throw: seq % 120 === 0 })));
    }
  });
  await once(ws, 'open', { signal: AbortSignal.timeout(5000) });
  const rejoining = !!seat.resumeToken;
  ws.send(JSON.stringify({ type: 'join', mode: 'prophunt', version: arenaProtocol, room: group.room,
    snapshotDelta: 1, ackDelta: 1, propMoves: 1, resumeToken: seat.resumeToken, resumeOnly: rejoining }));
  const alarm = AbortSignal.timeout(5000);
  await Promise.race([ready.promise, once(alarm, 'abort').then(() => { throw Error('No welcome'); })]);
  assert.equal(welcome.resumed, rejoining);
  if (group.room) assert.equal(welcome.room, group.room);
  if (rejoining) assert.equal(welcome.id, seat.id);
  group.room = welcome.room;
  Object.assign(seat, { ws, room: group.room, id: welcome.id, resumeToken: welcome.resumeToken });
  return seat;
}
async function disconnect(seat, leave) {
  const { ws } = seat;
  if (ws.readyState === 3) return;
  const closed = once(ws, 'close', { signal: AbortSignal.timeout(4000) });
  ws.close(leave ? 1000 : 4101, leave ? 'leave' : 'test-drop');
  await closed;
}
async function run(i) {
  while (performance.now() < end && !errors.length) {
    const group = {};
    const seats = [await connect(group, 0), await connect(group, 1)];
    created++;
    const birth = performance.now();
    let next = birth + 13000 + i * 1700, index = 0;
    while (!group.done && performance.now() < end && !errors.length) {
      if (i === groups - 1 && performance.now() - birth >= 90000) break;
      if (performance.now() >= next && seats[index].phase && seats[index].phase !== 'ended') {
        const seat = seats[index];
        await disconnect(seat, false);
        await sleep(260 + 120 * i);
        if (!group.done) await connect(group, index, seat);
        index = 1 - index;
        next = performance.now() + 23000;
      }
      await sleep(250);
    }
    if (group.done) finished++;
    await Promise.all(seats.map(seat => disconnect(seat, true)));
    for (let n = 0; host.rooms.has(group.room) && n < 100; n++) await sleep(25);
    assert.ok(!host.rooms.has(group.room), 'Retired room survived');
    retired++;
  }
}
const interval = setInterval(report, 60000);
try {
  await Promise.all(Array.from({length: groups}, (_, i) => run(i)));
  clearInterval(interval);
  await sleep(300);
  report();
  assert.equal(host.rooms.size, 0);
  assert.equal(clients.size, 0);
  assert.equal(retired, created);
  assert.deepEqual(errors, []);
  assert.ok(resumed && frames && (seconds < 700 || (rotations && finished)));
} finally {
  clearInterval(interval);
  await host.close();
}
