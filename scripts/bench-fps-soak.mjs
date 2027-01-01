// Accelerated dedicated-room soak. Includes serialization and local decoding,
// excludes WebSocket scheduling and rendering. No network connections.
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import { Room } from '../server/infection/rooms.js';
import { navigation } from '../server/engine/arena-navigation.js';
import { loadMap } from '../server/infection/maps.js';
import { loadDustMap } from '../server/prophunt/dust-map.js';
import { arenaProtocol, tickRate, snapshotTicks } from '../shared/arena.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';
import { maxSceneProps } from '../shared/entity-forms.js';

const { values } = parseArgs({ options: {
  rooms: { type: 'string', default: '4' },
  seconds: { type: 'string', default: '1800' },
  mode: { type: 'string', default: 'infection' },
  clients: { type: 'string', default: '2' },
  reconnect: { type: 'boolean', default: false },
} });
const { mode } = values;
assert.ok(mode === 'infection' || mode === 'prophunt');
const hunt = mode === 'prophunt';
const capacity = hunt ? 8 : 16;
const clientsPerRoom = Number(values.clients);
assert.ok(Number.isSafeInteger(clientsPerRoom) && clientsPerRoom >= 1 && clientsPerRoom <= capacity);
const rooms = Number(values.rooms), seconds = Number(values.seconds);
assert.ok(Number.isSafeInteger(rooms) && rooms >= 1 && rooms <= 16);
assert.ok(Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= 3600);
const map = hunt ? loadDustMap() : await loadMap('pyramid', fileURLToPath(new URL('../resources/', import.meta.url)));
const nav = navigation(map);
const elapsed = new Float64Array(tickRate * seconds);
const start = performance.now();
let bytes = 0, packets = 0, expected = 0, rounds = 0, sessions = 0, overBudget = 0;
let resumes = 0, closed = 0;
const worst = [];

// Alternate ACK and ordered clients. The remaining seats are occupied by bots.
// Send acknowledgements after publish, when the frame is in the server buffer.
function open(index) {
  const code = String(100000 + index);
  const room = new Room(code, { map, nav, mode, winTarget: 5, afkKickMs: 0 });
  const clients = Array.from({ length: clientsPerRoom }, (_, i) => {
    const ackDelta = 1 - (i % 2);
    let receiver = new SnapshotReceiver();
    const socket = {
      readyState: 1, bufferedAmount: 0,
      send(data) {
        const message = JSON.parse(data);
        if (message.type === 'welcome') {
          assert.equal(message.resumed, resuming);
          return;
        }
        assert.equal(message.type, 'frame');
        const state = receiver.accept(message.state);
        if (!state) console.error('Rejected snapshot', { frame: room.frame, seat: peer.id, previous: receiver.sid,
          sid: message.state.sid, base: message.state.baseSid, moves: message.state.propMoves?.length });
        assert.equal(state?.room, code);
        assert.equal(state.round, room.round);
        if (hunt) {
          assert.ok(state.hunt && state.players.length <= capacity);
          const self = state.players.find(p => p.id === peer.id);
          assert.ok(self);
          if (self.role === 'hunter') {
            assert.ok(state.players.every(p => p.role === 'hunter'));
            if (state.phase === 'warmup') assert.equal(state.props.length, 0);
          }
          assert.ok(state.props.length <= maxSceneProps + capacity);
        } else assert.equal(state.players.length, capacity);
        assert.ok(receiver.history.size <= 30);
        bytes += Buffer.byteLength(data);
        packets++;
      },
    };
    let resuming = false;
    const join = { version: arenaProtocol, snapshotDelta: 1, ackDelta, propMoves: 1 };
    const peer = room.connect(socket, join);
    function reconnect() {
      const actor = room.viewer(peer);
      const life = actor.state.life;
      room.disconnect(peer, socket, false);
      assert.ok(room.lifetime.held.has(peer.secret));
      receiver = new SnapshotReceiver();
      resuming = true;
      assert.equal(room.connect(socket, { ...join, resumeToken: peer.secret, resumeOnly: true }), peer);
      assert.equal(room.viewer(peer), actor);
      assert.equal(actor.state.life, life);
      assert.ok(!room.lifetime.held.has(peer.secret));
      resumes++;
    }
    return { get receiver() { return receiver; }, peer, reconnect };
  });
  sessions++;
  rounds++;
  return { room, clients };
}

function close({ room, clients }) {
  for (const { peer } of clients) room.disconnect(peer, peer.socket, true);
  assert.equal(room.peers.size, 0);
  assert.equal(room.lifetime.held.size, 0);
  room.dispose('shutdown');
  closed++;
}

const active = Array.from({ length: rooms }, (_, i) => open(i));
const samples = [];
for (let step = 1; step <= elapsed.length; step++) {
  const before = performance.now();
  for (let i = 0; i < rooms; i++) {
    const { room, clients } = active[i];
    const round = room.round;
    if (values.reconnect && (step + i * tickRate) % (tickRate * 31) === 0 && !room.match.state.winner)
      clients[Math.floor((step + i * tickRate) / (tickRate * 31)) % clients.length].reconnect();
    room.advance();
    if (room.round !== round) rounds++;
    if (room.frame % snapshotTicks === 0) {
      // The snapshot cadence restarts at zero when a session ends on an odd tick.
      expected += clients.length;
      room.publish();
      assert.equal(packets, expected);
      for (const { receiver, peer } of clients) {
        if (receiver.sid) room.acknowledge(peer, receiver.sid);
        assert.ok(peer.views.size <= 8);
      }
    }
    if (room.complete && room.frame >= room.restart) {
      close(active[i]);
      active[i] = open(i);
    }
  }
  elapsed[step - 1] = performance.now() - before;
  const ms = elapsed[step - 1];
  if (ms > 1000 / tickRate) overBudget++;
  if (worst.length < 5 || ms > worst.at(-1).ms) {
    worst.push({ step, ms, phases: active.map(({ room }) => room.match.state.phase + ':' + room.match.frames) });
    worst.sort((a, b) => b.ms - a.ms);
    if (worst.length > 5) worst.pop();
  }
  if (step % (tickRate * 60) === 0 || step === elapsed.length) {
    await setImmediate();
    global.gc?.();
    const { heapUsed, rss, arrayBuffers } = process.memoryUsage();
    samples.push({ second: step / tickRate, heapUsed, rss, arrayBuffers, rounds, packets, closed, resumes });
  }
}
for (const group of active) close(group);
active.length = 0;
await setImmediate();
global.gc?.();
const afterClose = process.memoryUsage();
assert.equal(closed, sessions);
assert.equal(packets, expected);
elapsed.sort();
const at = q => +elapsed[Math.ceil(elapsed.length * q) - 1].toFixed(3);
console.log(JSON.stringify({
  mode, rooms, clientsPerRoom, seconds, wallSeconds: (performance.now() - start) / 1000, ticks: elapsed.length,
  sessions, closed, resumes, rounds, packets, worst, afterClose, payloadMbps: bytes * 8 / seconds / 1e6,
  p50: at(.50), p95: at(.95), p99: at(.99), max: at(1), overBudget,
  forcedGC: !!global.gc, samples,
}));
