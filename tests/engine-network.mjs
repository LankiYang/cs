import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import test from 'node:test';
import { WebSocket } from 'ws';
import { launch } from '../server/infection/host.js';
import { protocol } from '../shared/infection.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';

test('arena sockets project anonymous props through ACK deltas, resume and reveal', { timeout: 45000 }, async t => {
  const host = await launch({ port: 0, mode: 'pve', key: 'pyramid' });
  const sockets = new Set();
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await host.close();
  });

  async function connect(fields = {}) {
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

  const owner = await connect({ form: 'crate' });
  const { id, room: code } = owner.welcome;
  const room = host.rooms.get(code);
  const observer = await connect({ room: code, existing: true });
  const player = state => state?.players.find(p => p.id === id);
  // Neither a join field nor an unrecognized command grants a mode capability.
  owner.send({ type: 'setEntityView', id, form: 'crate' });
  await owner.next(msg => msg.type === 'error' && msg.code === 'UNKNOWN_MESSAGE');
  const before = await observer.next((_, state) => player(state));
  const { reportId } = player(before.state);
  assert.ok(reportId);
  assert.equal(player(before.state).form, undefined);
  const masked = (packet, state) => state?.props?.length === 1;
  function checkProp({ packet, state }) {
    assert.equal(player(state), undefined);
    assert.ok(!JSON.stringify(packet).includes(reportId));
    assert.ok(state.players.some(p => p.id === observer.welcome.id));
    assert.equal(state.props.length, 1);
    const [prop] = state.props;
    assert.deepEqual(Object.keys(prop).sort(), ['form', 'id', 'x', 'y', 'z']);
    assert.equal(prop.form, 'crate');
    assert.ok(prop.id && prop.id !== id && prop.id !== reportId);
    assert.ok([prop.x, prop.y, prop.z].every(Number.isFinite));
    return prop;
  }

  room.match.setEntityView(id, { form: 'crate' });
  const own = await owner.next((_, state) => player(state)?.form === 'crate');
  assert.equal(player(own.state).reportId, reportId);
  assert.ok(!own.state.props?.length);
  const first = await observer.next(masked);
  assert.equal(first.packet.state.type, 'snapshot');
  const prop = checkProp(first);
  // Move the authoritative body so a successful delta must carry a changed prop.
  room.match.actors.get(id).body.x += 0.25;
  const moved = await observer.next((msg, state) =>
    msg.state?.type === 'snapshotDelta' && state?.props?.[0]?.x !== prop.x);
  assert.equal(checkProp(moved).id, prop.id);
  assert.ok(moved.packet.state.props);

  const { resumeToken } = observer.welcome;
  const closed = once(room.peers.get(resumeToken).socket, 'close');
  observer.ws.terminate();
  await closed;
  const back = await connect({ room: code, existing: true, resumeOnly: true, resumeToken });
  assert.equal(back.welcome.resumed, true);
  assert.equal(back.welcome.id, observer.welcome.id);
  const resumed = await back.next(msg => msg.type === 'frame');
  assert.equal(resumed.packet.state.type, 'snapshot');
  checkProp(resumed);
  room.match.setEntityView(id, {});
  const revealed = await back.next((_, state) => player(state));
  assert.equal(revealed.packet.state.type, 'snapshot');
  assert.equal(player(revealed.state).reportId, reportId);
  assert.equal(player(revealed.state).form, undefined);
  assert.ok(!revealed.state.props?.length);
});
