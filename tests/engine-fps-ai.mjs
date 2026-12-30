import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { arenaProtocol } from '../shared/arena.js';
import { arenaMode } from '../server/arena-modes.js';
import { launch } from '../server/infection/host.js';
import { Room } from '../server/infection/rooms.js';
import { loadMap } from '../server/infection/maps.js';

test('invalid bot settings fail at startup, including settings meant for another mode', async () => {
  for (const [mode, behavior] of [
    ['infection', { scanSeconds: 1 }], ['infection', { thinkSeconds: 0 }],
    ['prophunt', { probeRange: NaN }], ['prophunt', { scanSeconds: Infinity }],
    ['pve', { breach: 1 }], ['pve', { pursuitRange: -1 }], ['pve', { coordinate: 'false' }],
    ['pve', null], ['pve', []], ['pve', Object.create({ breach: false })],
  ]) {
    await assert.rejects(launch({ mode, port: 0, behavior }), /bot behavior/);
  }
});

test('arena rooms retain a server-side copy across restarts without changing other rooms', async () => {
  const map = await loadMap('depot');
  for (const [mode, key, value] of [
    ['infection', 'shieldRange', 5], ['pve', 'pursuitRange', 0], ['prophunt', 'scanSeconds', 0.6],
  ]) {
    const behavior = { [key]: value };
    const room = new Room('FIRST', { mode, map, behavior });
    behavior[key] = 99;
    room.start();
    assert.equal(room.match.behavior[key], value);
    assert.ok(Object.isFrozen(room.match.behavior));
    const other = new Room('OTHER', { mode, map });
    assert.deepEqual(other.match.behavior, arenaMode(mode).Match.botDefaults);
    assert.notEqual(other.match.behavior[key], value);
  }
});

test('host options reach a real multiplayer room and stay private even if join supplies overrides',
  { timeout: 30000 }, async t => {
    const behavior = { pursuitRange: 2, coordinate: false };
    const starting = launch({ port: 0, mode: 'pve', behavior });
    behavior.pursuitRange = 9;
    const host = await starting;
    const ws = new WebSocket('ws://127.0.0.1:' + host.port + '/ws');
    t.after(async () => { ws.terminate(); await host.close(); });
    const signal = AbortSignal.timeout(10000);
    await once(ws, 'open', { signal });
    const first = once(ws, 'message', { signal });
    ws.send(JSON.stringify({
      type: 'join', version: arenaProtocol, mode: 'pve',
      behavior: { pursuitRange: 99, coordinate: true },
    }));
    const [data] = await first;
    const welcome = JSON.parse(data);
    assert.equal(welcome.type, 'welcome');
    assert.equal(welcome.behavior, undefined);
    const room = host.rooms.get(welcome.room);
    assert.equal(room.match.behavior.pursuitRange, 2);
    assert.equal(room.match.group, undefined);
    assert.equal(room.match.behavior.breach, true);
  });
