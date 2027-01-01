import assert from 'node:assert/strict';
import test from 'node:test';
import { Room } from '../server/infection/rooms.js';
import { loadMap } from '../server/infection/maps.js';
import { arenaProtocol, tickRate } from '../shared/arena.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';

const map = await loadMap('depot');

function connect(room) {
  const receiver = new SnapshotReceiver();
  const client = {};
  client.peer = room.connect({ readyState: 1, bufferedAmount: 0, send(text) {
    const packet = JSON.parse(text);
    if (packet.type !== 'frame') return;
    client.me = packet.me;
    client.wire = packet.state;
    client.state = receiver.accept(packet.state);
    assert.ok(client.state);
    room.acknowledge(client.peer, packet.state.sid);
  } }, { version: arenaProtocol, mode: 'prophunt', snapshotDelta: 1, ackDelta: 1, propMoves: 1 });
  return client;
}

const hiders = client => client.state.players.filter(p => p.role === 'hider');
function toggle(room, client) {
  const actor = room.viewer(client.peer);
  for (const use of [true, false]) {
    assert.ok(room.input(client.peer, {
      round: room.round, life: actor.state.life, seq: actor.lastSeq + 1, use,
    }));
  }
  room.advance();
  room.publish();
}

test('a lock admits allied cameras through release, without changing the hunter or waiting audience', () => {
  const room = new Room('TEST', { mode: 'prophunt', map });
  const self = connect(room), hunter = connect(room);
  room.publish();
  assert.deepEqual(hiders(self).map(p => p.id), [self.peer.id]);
  assert.deepEqual(hiders(hunter), []);
  toggle(room, self);
  assert.equal(self.me.frozen, true);
  assert.equal(self.wire.type, 'snapshot');
  const team = hiders(self);
  assert.equal(team.length, 6);
  for (const p of team) {
    assert.equal(p.status, 'alive');
    assert.ok(p.form && [p.x, p.y, p.z, p.height, p.pitch, p.yaw].every(Number.isFinite));
    assert.equal(p.kit, undefined);
    assert.equal(p.resumeToken, undefined);
  }
  assert.deepEqual(hiders(hunter), []);
  assert.deepEqual(hunter.state.props, []);

  const match = room.match;
  match.frames = match.state.deadline * tickRate - 1;
  room.advance();
  const late = connect(room);
  room.publish();
  assert.equal(self.state.phase, 'active');
  assert.equal(self.me.frozen, true);
  assert.equal(hiders(self).length, 6);
  assert.equal(self.state.props?.length ?? 0, match.sceneProps.items.length);
  assert.equal(late.me, null);
  for (const other of [hunter, late]) {
    assert.deepEqual(hiders(other), []);
    assert.equal(other.state.props.length, match.sceneProps.items.length + 6);
    assert.ok(!JSON.stringify(other.state).includes(self.peer.reportId));
  }

  const lockedEpoch = self.state.viewEpoch;
  toggle(room, self);
  assert.equal(self.me.frozen, false);
  assert.equal(self.wire.type, 'snapshot');
  assert.ok(self.state.viewEpoch > lockedEpoch);
  assert.deepEqual(hiders(self).map(p => p.id), [self.peer.id]);
  assert.equal(self.state.props.length, match.sceneProps.items.length + 5);
  room.advance();
  room.publish();
  assert.equal(self.wire.type, 'snapshotDelta');
  assert.deepEqual(hiders(self).map(p => p.id), [self.peer.id]);
  assert.deepEqual(hiders(hunter), []);
  assert.deepEqual(hiders(late), []);
});

test('a locked viewer loses eliminated targets and never grants reciprocal visibility', () => {
  const room = new Room('TEST', { mode: 'prophunt', map });
  const self = connect(room);
  const allied = [connect(room), connect(room), connect(room)].find(c => room.viewer(c.peer).form);
  toggle(room, self);
  assert.ok(hiders(self).some(p => p.id === allied.peer.id));
  assert.deepEqual(hiders(allied).map(p => p.id), [allied.peer.id]);
  room.viewer(allied.peer).state.status = 'out';
  room.publish();
  assert.ok(!hiders(self).some(p => p.id === allied.peer.id));
  assert.ok(hiders(allied).some(p => p.id === self.peer.id));
  toggle(room, self);
  assert.deepEqual(hiders(self).map(p => p.id), [self.peer.id]);
});
