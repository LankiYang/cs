import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import test from 'node:test';
import { WebSocket } from 'ws';
import { launch } from '../server/infection/host.js';
import { protocol } from '../shared/infection.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const crate = { form: 'crate', x: -5.276, y: 0, z: -9.123 };
const second = { ...crate, x: -3.276, z: -7.123, hp: 10 };

test('Pyramid sockets mix scene and player crates across ACKs, resume and reveal', { timeout: 45000 }, async t => {
  const host = await launch({ port: 0, mode: 'pve', key: 'pyramid' });
  const sockets = new Set();
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await host.close();
  });

  async function connect(fields) {
    const ws = new WebSocket('ws://127.0.0.1:' + host.port + '/ws');
    sockets.add(ws);
    const signal = AbortSignal.timeout(15000);
    const inbox = on(ws, 'message', { signal, close: ['close'] });
    const send = msg => ws.send(JSON.stringify(msg));
    const receiver = new SnapshotReceiver(ackSid => send({ type: 'snapAck', ackSid }));
    async function next(accept) {
      for (;;) {
        const { value, done } = await inbox.next();
        assert.ok(!done, 'socket closed before expected message');
        const packet = JSON.parse(value[0]);
        const state = packet.type === 'frame' ? receiver.accept(packet.state) : null;
        if (accept(packet, state)) return { packet, state };
        assert.notEqual(packet.type, 'error', packet.code);
      }
    }
    await once(ws, 'open', { signal });
    send({ type: 'join', mode: 'pve', version: protocol, snapshotDelta: 1, ackDelta: 1, ...fields });
    const { packet: welcome } = await next(msg => msg.type === 'welcome');
    assert.equal(welcome.ackDelta, 1);
    return { ws, welcome, send, next };
  }

  const owner = await connect({ props: [crate] });
  const { id, room } = owner.welcome;
  const arena = host.rooms.get(room);
  const { match, peers } = arena;
  const viewer = await connect({ room, existing: true });
  const player = state => state?.players.find(p => p.id === id);
  // Mutate immediately after a delta, away from the periodic full snapshot.
  const delta = (msg, state) => msg.state?.type === 'snapshotDelta' && state && (arena.published + 1) % 45 !== 0;
  const before = await viewer.next(delta);
  const { reportId } = player(before.state);
  assert.ok(reportId);
  assert.ok(!Object.hasOwn(before.state, 'props'));

  // Both viewers see ordinary arena state plus the same anonymous scene objects.
  const a = match.spawnProp(crate);
  assert.match(a, uuid);
  assert.equal(match.spawnProp(crate), false);
  assert.equal(match.spawnProp({ ...second, y: -20 }), false);
  const first = await viewer.next((_, state) => state?.props?.length);
  assert.equal(first.packet.state.type, 'snapshotDelta');
  const box = { id: a, form: 'crate', x: -5.28, y: 0, z: -9.12 };
  assert.deepEqual(first.packet.state.props, [box]);
  assert.equal(player(first.state).reportId, reportId);
  assert.deepEqual((await owner.next((_, state) => state?.props?.length)).state.props, [box]);

  // Wait for an ACK of the addition before checking omission and later deletion.
  const stable = await viewer.next((msg, state) => delta(msg, state) && msg.state.baseSid >= first.packet.state.sid);
  assert.ok(!Object.hasOwn(stable.packet.state, 'props'));
  assert.deepEqual(stable.state.props, [box]);
  for (const command of [
    { type: 'spawnProp', ...second },
    { type: 'damageProp', id: a, amount: 10000 },
    { type: 'removeProp', id: a },
  ]) {
    viewer.send(command);
    await viewer.next(msg => msg.type === 'error' && msg.code === 'UNKNOWN_MESSAGE');
  }
  assert.deepEqual((await viewer.next(delta)).state.props, [box]);

  const b = match.spawnProp(second);
  assert.match(b, uuid);
  assert.notEqual(a, b);
  assert.equal(match.setEntityView(id, { form: 'crate' }), true);
  const own = await owner.next((_, state) => player(state)?.form === 'crate');
  const scene = [box, { id: b, form: 'crate', x: -3.28, y: 0, z: -7.12 }];
  scene.sort((l, r) => l.id.localeCompare(r.id));
  assert.deepEqual(own.state.props, scene);
  assert.equal(player(own.state).reportId, reportId);
  const mixed = await viewer.next((_, state) => state && !player(state));
  assert.equal(mixed.packet.state.type, 'snapshot');
  const alias = mixed.state.props.find(p => p.id !== a && p.id !== b)?.id;
  assert.match(alias, uuid);
  assert.notEqual(alias, reportId);
  const { x, y, z } = player(own.state);
  const expected = [...scene, { id: alias, form: 'crate', x, y, z }].sort((l, r) => l.id.localeCompare(r.id));
  function checkMixed({ packet, state }) {
    assert.equal(player(state), undefined);
    assert.ok(!JSON.stringify(packet).includes(reportId));
    assert.deepEqual(state.props, expected);
    // JSON key order is observable even when parsed objects compare equal.
    for (const prop of state.props) assert.deepEqual(Object.keys(prop), Object.keys(state.props[0]));
  }
  checkMixed(mixed);

  const { resumeToken } = viewer.welcome;
  const closed = once(peers.get(resumeToken).socket, 'close');
  viewer.ws.terminate();
  await closed;
  const back = await connect({ room, existing: true, resumeOnly: true, resumeToken });
  assert.equal(back.welcome.resumed, true);
  assert.equal(back.welcome.id, viewer.welcome.id);
  const resumed = await back.next(msg => msg.type === 'frame');
  assert.equal(resumed.packet.state.type, 'snapshot');
  checkMixed(resumed);
  assert.equal(match.damageProp(b, 9), false);
  checkMixed(await back.next(delta));
  assert.equal(match.damageProp(b, 1), true);
  const broken = await back.next((_, state) => state?.props?.length === 2);
  assert.equal(broken.packet.state.type, 'snapshotDelta');
  assert.deepEqual(broken.packet.state.props, expected.filter(p => p.id !== b));
  assert.equal(player(broken.state), undefined);

  assert.equal(match.setEntityView(id, {}), true);
  const visible = await back.next((_, state) => player(state));
  assert.equal(visible.packet.state.type, 'snapshot');
  assert.equal(player(visible.state).reportId, reportId);
  assert.equal(player(visible.state).form, undefined);
  assert.deepEqual(visible.state.props, [box]);
  await back.next(delta);
  assert.equal(match.removeProp(a), true);
  const empty = await back.next((_, state) => state && !Object.hasOwn(state, 'props'));
  assert.equal(empty.packet.state.type, 'snapshotDelta');
  assert.ok(empty.packet.state._del.includes('props'));
  assert.equal(player(empty.state).reportId, reportId);
});
