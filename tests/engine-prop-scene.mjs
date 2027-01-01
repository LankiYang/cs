import assert from 'node:assert/strict';
import test from 'node:test';
import { initArenaPhysics } from '../shared/arena-physics.js';
import { createPlayerState } from '../shared/physics.js';
import { protocol } from '../shared/infection.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';
import { Room } from '../server/infection/rooms.js';
import { maxSceneProps } from '../server/engine/scene-props.js';
import { pyramid } from '../server/pve/pyramid.js';

const map = {
  key: 'test', ladders: [], spawns: [{ x: 5, y: 0.02, z: 5 }],
  boxes: [[0, -0.5, 0, 64, 1, 64], [2, 1, 0, 1, 2, 1]],
};
initArenaPhysics(map);
const crate = (x, z, hp) => ({ form: 'crate', x, y: 0, z, hp });
const arena = (sceneProps, mode = 'pve') => new Room('COVER', { mode, map, sceneProps });

test('scene validation reserves spawns, defender seats, the objective and lanes, even in an empty room', () => {
  const m = arena().match;
  for (const point of [...map.spawns, ...pyramid.lanes, pyramid.objective, { x: -4.65, y: 0, z: -4 }]) {
    assert.equal(m.spawnProp(crate(point.x, point.z)), false);
  }
  for (const bad of [null, {}, { ...crate(0, 0), form: 'unknown' }, { ...crate(0, 0), y: 1 },
    crate(Infinity, 0), crate(NaN, 0), crate('1', 0), crate(31.8, 0), crate(1.3, 0),
    crate(1, 0, -1), crate(1, 0, NaN), crate(1, 0, 1.5)]) {
    assert.equal(m.spawnProp(bad), false);
  }
  assert.ok(!Object.hasOwn(m.snapshot(), 'props'));
  m.link('1', true);
  Object.assign(m.actors.get('1').body, { x: 0, z: 3 });
  assert.equal(m.spawnProp(crate(0, 3)), false);
  assert.ok(m.spawnProp(crate(0, 0)));
  assert.equal(m.spawnProp(crate(0.63, 0)), false);
  assert.ok(m.spawnProp(crate(0.64, 0)));
  assert.throws(() => arena([crate(1, 1), crate(1, 1)]), /index 1/);
});

test('slope support still rejects ledges, steps, walls, holes and occupied pads', () => {
  // The 3 cm lip is within the rise limit but has no continuous slope.
  initArenaPhysics({ ...map, boxes: [...map.boxes,
    [-4.3, 0.015, 0, 0.35, 0.03, 1],
    [-8, 0.015, 0.29, 0.12, 0.03, 0.12],
  ] });
  try {
    const m = arena().match;
    const ground = { allowSlope: true };
    for (const [x, z] of [[-4, 0], [-8, 0], [31.8, 0], [1.3, 0], [5, 5]]) {
      assert.equal(m.spawnProp(crate(x, z, 1), ground), false, `at ${x},${z}`);
    }
    assert.ok(m.spawnProp(crate(0, 0, 1), ground));
    assert.equal(m.spawnProp(crate(0, 0, 1), ground), false);
  } finally {
    initArenaPhysics(map);
  }
});

test('per-round IDs, immutable visibility and private durability isolate rooms sharing a map and layout', () => {
  const source = { ...crate(0, 0, 10), owner: 'private' };
  const a = arena([source]), b = arena([source], 'infection');
  const m = a.match, list = m.snapshot().props;
  const [{ id }] = list;
  assert.deepEqual(list, [{ id, form: 'crate', x: 0, y: 0, z: 0 }]);
  assert.ok(Object.isFrozen(list) && Object.isFrozen(list[0]));
  assert.notEqual(b.match.snapshot().props[0].id, id);
  assert.equal(b.match.damageProp(id, 100), false);
  for (const amount of [0, -10, Infinity, '10', NaN, 9]) assert.equal(m.damageProp(id, amount), false);
  assert.equal(m.snapshot().props, list);
  assert.equal(m.damageProp(id, 1), true);
  assert.equal(m.damageProp(id, 1), false);
  assert.equal(m.removeProp(id), false);
  assert.equal(m.snapshot().props, undefined);
  assert.equal(list.length, 1);
  assert.equal(b.match.snapshot().props.length, 1);
  a.start();
  const next = a.match.snapshot().props[0];
  assert.notEqual(next.id, id);
  assert.equal(a.match.damageProp(next.id, 9), false);
  assert.equal(a.match.damageProp(next.id, 1), true);
});

test('an indestructible scene is bounded and an explicitly freed slot can be reused', () => {
  const m = arena().match;
  for (let i = 0; i < maxSceneProps; i++) assert.ok(m.spawnProp(crate(i % 8, 10 + (i >> 3))));
  assert.equal(m.spawnProp(crate(8, 9)), false);
  const { id } = m.sceneProps.items[0];
  assert.equal(m.damageProp(id, Number.MAX_VALUE), false);
  assert.ok(m.removeProp(id));
  assert.ok(m.spawnProp(crate(8, 9)));
});

test('opposing disguises and a pinned player never interpenetrate, even on the first frame of contact', () => {
  for (const pinned of [false, true]) {
    const m = arena().match;
    const actors = [];
    for (const [i, z] of [0, -1.72, 1.72].entries()) {
      if (i === 2 && pinned) break;
      const id = String(i + 1);
      m.link(id, true);
      const a = m.actors.get(id);
      a.body = createPlayerState({ x: 0, y: 0.02, z });
      if (i) assert.ok(m.setEntityView(id, { form: 'crate' }));
      actors.push(a);
    }
    if (pinned) assert.ok(m.spawnProp(crate(0, 0.85)));
    const [player, left, right] = actors;
    for (let tick = 0; tick < 35; tick++) {
      for (const a of actors) assert.ok(m.input(a.id, {
        seq: tick, life: a.state.life, round: m.round, forward: a === left ? -1 : a === right ? 1 : 0,
      }));
      m.step();
      assert.ok(player.body.z - left.body.z >= 0.62 - 1e-6);
      assert.ok((right?.body.z ?? 0.85) - player.body.z >= 0.62 - 1e-6);
    }
    const before = m.entityViews.scope(null).key;
    assert.equal(m.setEntityView(player.id, { form: 'crate' }), false);
    assert.equal(m.entityViews.scope(null).key, before);
  }
});

test('a broken crate stops the entire first shot and a later shot reaches the PvE target', () => {
  const m = arena().match;
  m.link('1', true, 'ak47');
  while (m.state.phase === 'warmup') m.step();
  const a = m.actors.get('1'), bot = [...m.actors.values()].find(actor => actor.bot);
  a.body = createPlayerState({ x: -3, z: 0, y: 0.0001 });
  bot.body = createPlayerState({ x: -3, z: -6, y: 0.0001 });
  assert.ok(m.spawnProp(crate(-3, -3.2, 1)));
  const step = fire => {
    assert.ok(m.input(a.id, { seq: m.frames, round: m.round, life: a.state.life, pitch: -0.095, crouch: true, fire }));
    m.step();
  };
  m.step();
  step(false);
  const hp = bot.state.hp;
  step(true);
  assert.equal(m.sceneProps.items.length, 0);
  assert.equal(bot.state.hp, hp);
  for (let i = 0; i < 7; i++) step(false);
  step(true);
  assert.ok(bot.state.hp < hp);
});

function connect(room, propMoves) {
  const inbox = [];
  const peer = room.connect({ readyState: 1, bufferedAmount: 0, send: text => inbox.push(JSON.parse(text)) },
    { version: protocol, snapshotDelta: 1, ackDelta: 1, propMoves });
  const receiver = new SnapshotReceiver();
  return { peer, read(ack = true) {
    const wire = inbox.at(-1).state;
    const state = receiver.accept(wire);
    assert.ok(state);
    if (ack) room.acknowledge(peer, wire.sid);
    return { wire, state };
  } };
}

test('prop moves use the named ACK, preserve old clients and replace the list on membership changes', () => {
  const room = arena([crate(0, 0)]), m = room.match;
  const { peer } = connect(room), current = connect(room, 1), legacy = connect(room);
  const actor = m.actors.get(peer.id);
  assert.ok(m.setEntityView(actor.id, { form: 'crate' }));
  room.publish(1000);
  const first = current.read();
  legacy.read();
  const index = first.state.props.findIndex(p => p.x !== 0);
  const start = actor.body.x;
  for (let i = 1; i <= 2; i++) {
    actor.body.x = start + i;
    room.publish(1000 + i * 70);
    const { wire, state } = current.read(false);
    const old = legacy.read();
    assert.equal(wire.baseSid, first.wire.sid);
    assert.equal(wire.props, undefined);
    assert.equal(wire.propMoves[0][0], index);
    assert.deepEqual(old.wire.props, state.props);
    assert.equal(state.props[index].x, Math.round((start + i) * 100) / 100);
    assert.equal(first.state.props[index].x, start);
  }
  actor.body.x = start;
  room.publish(1210);
  assert.deepEqual(current.read().state.props, first.state.props);
  assert.ok(m.removeProp(m.sceneProps.items[0].id));
  assert.ok(m.spawnProp(crate(0, 0)));
  room.publish(1280);
  const replaced = current.read();
  assert.deepEqual(replaced.wire.props, replaced.state.props);
  assert.equal(replaced.wire.propMoves, undefined);
});

test('rounding across zero never sends an empty movement patch', () => {
  const room = arena([crate(-3, -3)]), m = room.match;
  const { peer } = connect(room), current = connect(room, 1);
  const actor = m.actors.get(peer.id);
  assert.ok(m.setEntityView(actor.id, { form: 'crate' }));
  actor.body.x = -0.001;
  room.publish(1000);
  const first = current.read();
  actor.body.x = 0.001;
  room.publish(1070);
  const next = current.read();
  assert.equal(next.wire.propMoves, undefined);
  assert.deepEqual(next.state.props, first.state.props);
});

test('invalid movement patches cannot corrupt an ACK base and request a full frame', () => {
  for (const propMoves of [[], 'bad', [null], [[0, 0, 0]], [[0, 0, 0, NaN]], [[1, 2, 3, 4]],
    [[-1, 0, 0, 0]], [[0, 2, 3, 4], [0, 3, 4, 5]]]) {
    const acks = [], receiver = new SnapshotReceiver(id => acks.push(id));
    const first = { type: 'snapshot', sid: 1, props: [{ ...crate(0, 0), id: 'a' }], players: [] };
    receiver.accept(first, 0);
    const packet = { type: 'snapshotDelta', baseSid: 1, propMoves };
    assert.equal(receiver.accept(packet, 10), null);
    assert.equal(receiver.accept({ ...packet, sid: 2 }, 50), null);
    assert.equal(receiver.current, first);
    assert.deepEqual(acks, [1, 0]);
    assert.equal(receiver.accept({ ...first, sid: 3 }, 100).sid, 3);
  }
});
