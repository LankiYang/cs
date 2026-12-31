import assert from 'node:assert/strict';
import test from 'node:test';
import { PropHuntMatch } from '../server/prophunt/match.js';
import { Room } from '../server/infection/rooms.js';
import { loadMap } from '../server/infection/maps.js';
import { arenaProtocol, tickRate } from '../shared/arena.js';
import { huntHp, huntRules } from '../shared/prophunt.js';
import { matchModes } from '../shared/match-modes.js';

const map = await loadMap('depot');
function connect(room) {
  const socket = { readyState: 1, bufferedAmount: 0, send() {} };
  return room.connect(socket, { version: arenaProtocol, mode: 'prophunt' });
}
function players() {
  const m = new PropHuntMatch({ map });
  for (const id of m.playerIds) m.link(id, true);
  return m;
}
function press(m, id, keys) {
  const a = m.actors.get(id);
  assert.ok(m.input(id, { ...keys, seq: a.lastSeq + 1, life: a.state.life, round: m.round }));
}
function at(m, time) {
  m.frames = Math.round(time * tickRate) - 1;
  m.step();
}

test('custom rooms keep 0–7 bots separate from other modes, waiting only when alone without bots', () => {
  const meta = { modes: ['prophunt'], primaryWeapons: ['ak47'] };
  for (let bots = 0; bots <= 7; bots++) {
    const query = matchModes.createParams('prophunt', meta, { bots, primary: 'ak47' });
    assert.equal(query.get('bots'), String(bots));
    assert.ok(!query.has('team') && !query.has('primary'));
    const room = new Room('TEST', { mode: 'prophunt', map, bots });
    for (let humans = 1; humans <= 8; humans++) {
      connect(room);
      room.advance();
      const playing = Math.min(8, humans + bots);
      const s = room.match.snapshot();
      assert.equal(s.players.length, playing);
      assert.equal(s.hunt.hunters, playing === 1 ? 0 : Math.max(1, Math.round(playing * 0.3)));
      assert.equal(room.directoryEntry().bots, playing - humans);
      assert.equal(room.match.frames === 0, playing === 1);
      assert.equal(!!s.hunt.waiting, playing === 1);
      assert.equal(s.players.filter(p => !p.bot).length, humans);
    }
    assert.equal(room.joinable, false);
  }
});

test('an active-round newcomer observes without replacing the bot, then plays the next round', () => {
  const room = new Room('TEST', { mode: 'prophunt', map, bots: 7 });
  const first = connect(room);
  at(room.match, 60);
  const late = connect(room);
  assert.equal(late.waiting, true);
  assert.equal(room.viewer(late), null);
  assert.ok(room.match.actors.get(late.id).bot);
  assert.equal(room.input(late, { fire: true }), false);
  const hunters = room.match.state.players.filter(p => p.role === 'hunter');
  room.match.finish('infected');
  for (let i = 0; i <= 6 * tickRate; i++) room.advance();
  assert.equal(room.round, 2);
  for (const p of [first, late]) {
    assert.equal(p.waiting, false);
    assert.equal(room.viewer(p).bot, false);
  }
  for (const old of hunters) assert.equal(room.match.actors.get(old.id).state.role, 'hider');
  at(room.match, 60);
  assert.equal(room.joinable, false);
});

test('pure-human room stops on departure and surviving props win when the last hunter leaves', () => {
  const r = new Room('TEST', { mode: 'prophunt', map, bots: 0 });
  const p = connect(r), q = connect(r);
  at(r.match, 55);
  r.disconnect(q, q.socket, true);
  assert.ok(r.match.lobby);
  const back = connect(r);
  assert.equal(r.match.remainingSeconds, 60);
  at(r.match, 60);
  const hunter = [p, back].find(x => r.viewer(x).spec.gun);
  r.disconnect(hunter, hunter.socket, true);
  assert.equal(r.match.state.winner, 'infected');
});

test('a real missed shot downs a hunter for 30 seconds, then a knife miss costs health too', () => {
  const m = players(), a = m.actors.get('2');
  at(m, 60);
  a.state.hp = 1;
  press(m, '2', { fire: true, pitch: 1.4 });
  m.step();
  assert.equal(a.state.status, 'down');
  assert.equal(m.state.winner, null);
  const until = a.state.respawnAt;
  at(m, until - 1 / tickRate);
  assert.equal(a.state.status, 'down');
  at(m, until);
  assert.equal(a.state.life, 2);
  assert.equal(a.state.hp, 100);
  assert.equal(a.kit.slots[0].id, 'm4a1');
  press(m, '2', { slot: 2 });
  m.step();
  at(m, 92);
  press(m, '2', { fire: true, pitch: 1.4 });
  m.step();
  press(m, '2', {});
  for (let i = 0; i < 10; i++) m.step();
  assert.equal(a.state.hp, 100 - huntRules.missDamage);
});

test('stationary disguises lock, move off a decoy, reroll with health and regain the decoy', () => {
  const m = players(), a = m.actors.get('1');
  Object.assign(a.body, { x: 0, y: 0, z: 1, grounded: true });
  at(m, 4);
  assert.ok(m.personal('1').frozen);
  press(m, '1', { skill: true, right: 1 });
  m.step();
  assert.ok(!a.anchored);
  assert.ok(a.pendingClone);
  a.body.x = 2;
  press(m, '1', {});
  m.step();
  assert.ok(m.sceneProps.isBreakable(a.clone));
  const old = a.form;
  a.state.hp = 1;
  press(m, '1', { reload: true });
  m.step();
  assert.notEqual(a.form, old);
  assert.equal(a.state.hp, huntHp[a.form]);
  assert.equal(m.sceneProps.items.length, 0);
  assert.equal(a.rerolls, huntRules.rerolls - 1);
});

test('flash and calls affect nearby hunters, forced switch has its own budget and blindness', () => {
  const m = players(), a = m.actors.get('1'), h = m.actors.get('2');
  Object.assign(a.body, { x: 0, y: 0, z: 1 });
  Object.assign(h.start, { x: 0, y: 0, z: 4 });
  Object.assign(h.body, h.start);
  at(m, 60);
  press(m, '1', { fire: true, alt: true });
  m.step();
  assert.ok(m.personal('2').blind > 0);
  assert.equal(a.flashes, 0);
  assert.ok(h.calls.length);
  assert.equal(m.personal('3').blind, undefined);
  at(m, 179);
  assert.equal(a.flashes, 1);
  const old = a.form;
  at(m, 180);
  assert.notEqual(a.form, old);
  assert.equal(a.rerolls, huntRules.rerolls);
  assert.equal(m.personal('2').blind, 10);
  press(m, '2', { fire: true });
  m.step();
  assert.equal(h.shots, 0);
  at(m, 190);
  assert.equal(m.personal('2').blind, 0);
});

test('scan grenades follow shared projectile physics and disclose no seat or damage', () => {
  const m = players();
  at(m, 60);
  at(m, 180);
  at(m, 240);
  const hunters = [...m.actors.values()].filter(a => a.scans);
  assert.equal(hunters.length, 1);
  const hunter = hunters[0], a = m.actors.get('1');
  Object.assign(hunter.body, { x: 0, y: 0, z: 1 });
  Object.assign(a.body, { x: 0, y: 0, z: -1 });
  const hp = a.state.hp;
  press(m, hunter.id, { throw: true, pitch: -1.4 });
  m.step();
  assert.equal(m.grenades.length, 1);
  assert.equal(hunter.scans, 0);
  for (let i = 0; i < 50; i++) m.step();
  assert.equal(a.state.hp, hp);
  const points = m.personal(hunter.id).markers;
  assert.ok(points.length && points.every(p => p.length === 3 && p.every(Number.isFinite)));
  assert.equal(m.personal('1').markers, undefined);
  at(m, 250);
  assert.equal(m.personal(hunter.id).markers, undefined);
  at(m, 300);
  assert.equal([...m.actors.values()].reduce((n, p) => n + p.scans, 0), 1);
});

test('only the host changes bot settings, which carry to round two without disturbing a search', () => {
  const r = new Room('TEST', { mode: 'prophunt', map });
  const host = connect(r), guest = connect(r);
  assert.equal(r.setBots(guest, 0).ok, false);
  for (const invalid of [8, -1, 1.5, null, '0']) assert.equal(r.setBots(host, invalid).ok, false);
  assert.ok(r.setBots(host, 3, 1000).ok);
  assert.equal(r.match.snapshot().players.length, 5);
  assert.equal(r.setBots(host, 0, 1100).ok, false);
  at(r.match, 60);
  assert.ok(r.setBots(host, 0, 1800).ok);
  assert.equal(r.match.snapshot().players.length, 5);
  r.match.finish('infected');
  for (let i = 0; i <= 6 * tickRate; i++) r.advance();
  assert.equal(r.match.snapshot().players.length, 2);
  r.disconnect(host, host.socket, true);
  assert.ok(r.setBots(guest, 1).ok);
  assert.equal(r.match.snapshot().players.length, 2);
  at(r.match, 60);
  assert.equal(r.setBots(guest, 7, Date.now() + 500).ok, false);
});

test('a hidden player can remain still and only watches allies after elimination', () => {
  const r = new Room('TEST', { mode: 'prophunt', map, afkKickMs: 120000 });
  const p = connect(r);
  at(r.match, 60);
  r.checkAfk(Date.now() + 150000);
  assert.ok(p.socket);
  const m = r.match, hider = r.viewer(p), hunter = m.actors.get('2');
  const ally = [...m.actors.values()].find(a => a !== hider && a.form);
  assert.equal(m.entityViews.canIdentify(hider, ally.id), false);
  hider.state.status = 'out';
  assert.ok(m.entityViews.canIdentify(hider, ally.id));
  assert.equal(m.entityViews.canIdentify(hunter, ally.id), false);
  assert.equal(m.entityViews.canIdentify(null, ally.id), false);
});

test('a hunter can select another spawn during hiding but never teleport during search', () => {
  const m = players(), h = m.actors.get('2'), first = h.start;
  press(m, h.id, { use: true });
  m.step();
  assert.notDeepEqual(h.start, first);
  const next = h.start;
  press(m, h.id, {});
  at(m, 60);
  press(m, h.id, { use: true });
  m.step();
  assert.equal(h.start, next);
});
