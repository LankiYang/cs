import test from 'node:test';
import assert from 'node:assert/strict';
import { createAntiCheat } from '../server/anti-cheat.js';
import { GameRoom } from '../server/game.js';
import { Room } from '../server/infection/rooms.js';
import { loadMap } from '../server/infection/maps.js';
import { protocol } from '../shared/infection.js';
import { createPlayerState, initPhysics } from '../shared/physics.js';

const input = (seq, yaw = 0, fire = false) => ({ seq, forward: 0, right: 0, yaw, pitch: 0, fire });
const antiCheat = records => createAntiCheat({
  mapId: 'test', persistBans: false, enforceMode: 'soft', emitEvent: record => records.push(record),
});

for (const mode of ['deathmatch', 'defuse']) {
  test(mode + ': burning damage in the same snapshot cannot turn a missed shot into a hit', () => {
    initPhysics([-200,0,-200,200,0,200,200,0,-200,-200,0,-200,-200,0,200,200,0,200]);
    const records = [], ac = antiCheat(records);
    let now = 100_000;
    const room = new GameRoom('TEST', { mode, bots: 0, clock: () => now, antiCheat: ac });
    const shooter = room.addHuman({}, { name: 'Shooter', team: 'T' });
    const target = room.addHuman({}, { name: 'Target', team: 'CT' });
    Object.assign(shooter, { x: 0, y: 0, z: 0, weapon: 'ak47', protectionUntil: 0, nextShotAt: 0 });
    Object.assign(target, { x: 0, y: 0, z: -5, protectionUntil: 0 });
    room.giveWeapon(shooter, 'ak47');
    ac.startSession({ playerId: shooter.id, uid: 'test_shooter', mode });
    for (const seq of [1, 4]) {
      room.events.length = 0;
      ac.onInput(shooter, input(seq), null, now);
      now += 33;
      room.fire(shooter, input(seq + 1, 1.5, true));
      room.burnPlayers({ ownerId: shooter.id, weapon: 'molotov', team: shooter.team, cells: [target] }, { damage: 4 });
      const events = room.snapshot().events;
      assert.equal(events.find(e => e.type === 'shot').hitId, null);
      assert.deepEqual(events.filter(e => e.type === 'hit').map(e => e.weapon), ['molotov']);
      ac.observeRoomEvents(room, events, now);
      ac.onInput(shooter, input(seq + 2), null, now + 33);
      now += 15_000;
    }
    assert.deepEqual(records.filter(e => e.rule === 'PSILENT_VSPIKE').map(e => e.val.hit), [false, false]);
    assert.equal(ac.getSession(shooter.id).kicked, false);
  });
}

for (const queued of [false, true]) {
  test('a multi-pellet shot is confirmed once before a snapshot, queued = ' + queued, () => {
    initPhysics([-200,0,-200,200,0,200,200,0,-200,-200,0,-200,-200,0,200,200,0,200]);
    const records = [], ac = antiCheat(records);
    const room = new GameRoom('TEST', { mode: 'deathmatch', bots: 0, clock: () => queued ? 100_099 : 100_033, antiCheat: ac });
    const shooter = room.addHuman({}, { name: 'Shooter', team: 'T' });
    const target = room.addHuman({}, { name: 'Target', team: 'CT' });
    room.giveWeapon(shooter, 'nova');
    Object.assign(shooter, { x: 0, y: 0, z: 0, weapon: 'nova', grounded: true, nextShotAt: 0 });
    Object.assign(target, { x: 0, y: 0, z: -1, health: 1, protectionUntil: 0 });
    ac.startSession({ playerId: shooter.id, uid: 'test_shooter' });
    ac.onInput(shooter, input(1, 0.4), null, 100_000);
    if (queued) ac.onInput(shooter, input(3, 0.4), null, 100_066);
    room.fire(shooter, input(2, 0, true), { receivedAt: 100_033, input: input(2, 0, true) });
    if (!queued) ac.onInput(shooter, input(3, 0.4), null, 100_066);
    const hits = room.events.find(e => e.type === 'shot').pellets.filter(p => p.hitId === target.id);
    assert.ok(hits.length > 1);
    assert.equal(room.events.filter(e => e.type === 'hit').length, 1);
    assert.equal(target.alive, false);
    assert.deepEqual(records.filter(e => e.rule === 'PSILENT_VSPIKE').map(e => [e.val.hit, e.val.killed]), [[true, true]]);
  });
}

test('confirmation cannot cross a shot, weapon, player life or reconnected session', () => {
  const ac = antiCheat([]);
  const p = { id: 'p', weapon: 'ak47', alive: true, lifeId: 1 };
  const target = { id: 'other' };
  ac.startSession({ playerId: p.id });
  ac.onInput(p, input(1), null, 100_000);
  const first = ac.evaluateShot(p, input(2, 0.5, true), null, 100_033).shot;
  const second = ac.evaluateShot(p, input(3, 0.6, true), null, 100_066).shot;
  ac.confirmShotHit(first, p, target, { weapon: 'ak47' }, 100_067);
  assert.equal(first.hit, true);
  assert.equal(second.hit, false);
  ac.confirmShotHit(second, p, target, { weapon: 'hegrenade' }, 100_068);
  ac.confirmShotHit(second, p, p, { weapon: 'ak47' }, 100_068);
  ac.confirmShotHit(second, p, { ...target, bot: true }, { weapon: 'ak47' }, 100_068);
  ac.confirmShotHit(second, { ...p, lifeId: 2 }, target, { weapon: 'ak47' }, 100_068);
  assert.equal(second.hit, false);
  ac.onInput({ ...p, lifeId: 2 }, input(4), null, 100_069);
  assert.equal(ac.getSession(p.id).pendingShots.length, 0);
  ac.startSession({ playerId: p.id });
  ac.onInput(p, input(5), null, 100_070);
  ac.confirmShotHit(second, p, target, { weapon: 'ak47' }, 100_071);
  assert.equal(second.hit, false);
});

test('infection attributes only the confirmed discharge, not a press cancelled by cooldown', async t => {
  let now = 100_000;
  t.mock.method(Date, 'now', () => now);
  const records = [], ac = antiCheat(records);
  const map = await loadMap('depot', 'resources/infection');
  const room = new Room('TEST', { map, count: 4, antiCheat: ac });
  const peers = Array.from({ length: 4 }, () => room.connect(
    { readyState: 1, bufferedAmount: 0, send() {} }, { version: protocol, weapon: 'ak47' }
  ));
  while (room.match.state.phase === 'warmup') room.match.step();
  const players = [...room.match.actors.values()];
  const shooter = players.find(a => a.kit), target = players.find(a => !a.kit);
  const peer = peers.find(p => p.id === shooter.id);
  const send = i => room.input(peer, { ...i, round: room.round, life: shooter.state.life });
  for (const a of players) a.body = createPlayerState({ x: -10, z: 0, y: 0.02 });
  shooter.body = createPlayerState({ x: 10, z: 4, y: 0.02 });
  target.body = createPlayerState({ x: 10, z: -2, y: 0.02 });
  for (const seq of [1, 4]) {
    send(input(seq, 0.4));
    now += 33;
    if (seq === 4) shooter.ready = room.match.state.time + 1;
    send(input(seq + 1, 0, true));
    room.match.step();
    now += 33;
    send(input(seq + 2, 0.4));
    now += 15_000;
  }
  assert.equal(shooter.shots, 1);
  assert.ok(room.match.events.some(e => e.kind === 'hit' && e.by === shooter.id && e.id === target.id));
  assert.deepEqual(records.filter(e => e.rule === 'PSILENT_VSPIKE').map(e => e.val.hit), [true, false]);
});

test('fixed crosshair, radial approach and a single repeated target are not automatic tracking', () => {
  for (const [baseline, vx, vz, targets] of [[0, 4, 0, 2], [0.04, 0, 4, 2], [0.04, 4, 0, 1]]) {
    const records = [], ac = antiCheat(records);
    const shooter = { id: 'shooter', x: 0, y: 0, z: 0, alive: true, weapon: 'ak47' };
    ac.startSession({ playerId: shooter.id });
    for (let i = 0; i < 30; i++) {
      const now = 10_000 + i * 500;
      const target = { id: 'target' + (i % targets), x: 0, y: 0, z: -7, vx, vz };
      ac.onInput(shooter, input(2 * i + 1, baseline), null, now);
      const { shot } = ac.evaluateShot(shooter, input(2 * i + 2, 0, true), null, now + 33);
      ac.confirmShotHit(shot, shooter, target, { weapon: 'ak47', headshot: true, killed: true }, now + 33);
      assert.equal(shot.killed, true);
    }
    assert.equal(records.some(e => e.rule === 'ROBOTIC_AIM_LOCK'), false);
  }
});
