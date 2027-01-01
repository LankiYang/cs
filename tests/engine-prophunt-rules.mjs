import assert from 'node:assert/strict';
import test from 'node:test';
import { PropHuntMatch } from '../server/prophunt/match.js';
import { Room } from '../server/infection/rooms.js';
import { loadMap } from '../server/infection/maps.js';
import { arenaProtocol, tickRate } from '../shared/arena.js';
import { huntHp, huntRules } from '../shared/prophunt.js';
import { huntPreset, matchModes } from '../shared/match-modes.js';
import { huntControls, huntPresentation, huntPrompt, huntStatus } from '../client/prophunt/presentation.js';
import { recapLines } from '../client/prophunt/hud.js';
import { arenaTouchActions } from '../client/arena/presentation.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';

const map = await loadMap('depot');
const { hideSeconds } = matchModes.modes.prophunt;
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
  at(room.match, hideSeconds);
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
  at(room.match, hideSeconds);
  assert.equal(room.joinable, false);
});

test('pure-human room stops on departure and surviving props win when the last hunter leaves', () => {
  const r = new Room('TEST', { mode: 'prophunt', map, bots: 0 });
  const p = connect(r), q = connect(r);
  at(r.match, hideSeconds - 5);
  const actor = r.viewer(p);
  actor.rerolls = 0;
  actor.anchored = true;
  const life = actor.state.life;
  r.disconnect(q, q.socket, true);
  assert.ok(r.match.lobby);
  assert.equal(r.match.state.time, 0);
  assert.equal(actor.rerolls, huntRules.rerolls);
  assert.equal(actor.anchored, false);
  assert.ok(actor.state.life > life);
  assert.equal(r.input(p, { life, round: 1, seq: 6, reload: true }), false);
  const back = connect(r);
  assert.equal(r.match.remainingSeconds, hideSeconds);
  at(r.match, hideSeconds);
  const hunter = [p, back].find(x => r.viewer(x).spec.gun);
  r.disconnect(hunter, hunter.socket, true);
  assert.equal(r.match.state.winner, 'infected');
});

test('30 seconds of hiding precede a 210-second search with a midpoint switch and two late scans', () => {
  const m = players(), h = m.actors.get('2').state;
  assert.match(huntPresentation.loading, /躲藏 30 秒，搜寻 210 秒/);
  assert.equal(m.remainingSeconds, 30);
  at(m, 15);
  assert.equal(huntStatus(m.snapshot(), h, false, {}, 2).progress, 50);
  assert.match(huntPrompt(m.snapshot(), h, m.personal(h.id), true), /打空一次扣 10/);
  at(m, 18);
  assert.match(huntPrompt(m.snapshot(), h, m.personal(h.id), true), /每 45 秒自动鸣叫/);
  at(m, 23);
  assert.match(huntPrompt(m.snapshot(), h, m.personal(h.id), true), /分路搜寻/);
  at(m, 25);
  assert.match(huntPrompt(m.snapshot(), h, m.personal(h.id), true), /准备出发.*5/);
  at(m, 30);
  assert.equal(m.state.phase, 'active');
  assert.equal(m.state.deadline, 240);
  assert.equal(m.remainingSeconds, 210);
  assert.equal(m.personal('1').nextCall, 75);
  assert.equal(huntRules.switchAt, 135);
  assert.deepEqual(huntRules.scanAt, [150, 195]);
  assert.match(huntPrompt(m.snapshot(), h, m.personal(h.id), true), /开始搜寻.*扣 10/);
  at(m, 75);
  assert.equal(m.personal('1').nextCall, 120);
  at(m, 120);
  assert.equal(m.personal('1').nextCall, 165);
  at(m, 135);
  assert.equal(huntStatus(m.snapshot(), h, false, {}, 2).progress, 50);
  assert.equal(m.personal(h.id).blind, 10);
  for (const [i, remaining] of [90, 45].entries()) {
    at(m, m.state.deadline - remaining);
    assert.equal(m.remainingSeconds, remaining);
    assert.equal([...m.actors.values()].reduce((n, a) => n + a.scans, 0), i + 1);
  }
});

test('hunter presets survive a side swap, control real shots and match both HUD prompts', () => {
  const meta = { modes: ['prophunt'] };
  for (const [id, damage] of [['easy', 8], ['standard', 10], ['challenge', 15]]) {
    const query = matchModes.createParams('prophunt', meta, { hunterDifficulty: id });
    assert.equal(huntPreset(query.get('hunterDifficulty')).id, id);
    const room = new Room('TEST', { mode: 'prophunt', map, hunterDifficulty: id });
    for (const round of [1, 2]) {
      if (round === 2) room.start();
      const m = room.match;
      for (const seat of m.playerIds) m.link(seat, true);
      const a = [...m.actors.values()].find(a => a.spec.gun);
      assert.equal(room.directoryEntry().hunterDifficulty, id);
      for (const time of [15, hideSeconds]) {
        at(m, time);
        assert.ok(huntPrompt(m.snapshot(), a.state, m.personal(a.id), true).includes('扣 ' + damage));
      }
      press(m, a.id, { fire: true, pitch: 1.4 });
      m.step();
      assert.equal(a.state.hp, 100 - damage);
      assert.equal(m.personal(a.id).miss.lost, damage);
    }
  }
  for (const hunterDifficulty of [undefined, 'constructor', ['easy'], { missDamage: 0 }, 99]) {
    assert.equal(huntPreset(hunterDifficulty).id, 'standard');
    assert.ok(!matchModes.createParams('prophunt', meta, { hunterDifficulty }).has('hunterDifficulty'));
  }
  assert.ok(!matchModes.createParams('defuse', {}, { hunterDifficulty: 'easy' }).has('hunterDifficulty'));
});

test('each missed round costs 10 HP, downing a full-health hunter only on the tenth shot', () => {
  const m = players(), a = m.actors.get('2');
  at(m, hideSeconds);
  for (let shot = 1; shot <= 10; shot++) {
    press(m, a.id, { fire: true, pitch: 1.4 });
    m.step();
    assert.equal(a.shots, shot);
    assert.equal(a.state.hp, 100 - 10 * shot);
    assert.equal(m.personal(a.id).miss.lost, 10);
    assert.equal(a.state.status, shot < 10 ? 'alive' : 'down');
    if (shot === 10) break;
    press(m, a.id, {});
    at(m, hideSeconds + shot);
  }
  assert.equal(a.state.respawnAt, m.state.time + 30);
});

test('a lethal miss costs 30 seconds, then light and heavy slashes and pistol misses cost 10 HP each', () => {
  const m = players(), a = m.actors.get('2');
  at(m, hideSeconds);
  a.state.hp = 1;
  press(m, '2', { fire: true, pitch: 1.4 });
  m.step();
  assert.equal(a.state.status, 'down');
  assert.equal(m.personal(a.id).miss.lost, 1);
  assert.equal(m.personal('1').miss, undefined);
  assert.equal(m.state.winner, null);
  const until = a.state.respawnAt;
  at(m, until - 1 / tickRate);
  assert.equal(a.state.status, 'down');
  at(m, until);
  assert.equal(a.state.life, 2);
  assert.equal(m.personal(a.id).miss, undefined);
  assert.equal(a.state.hp, 100);
  assert.equal(a.kit.slots[0].id, 'm4a1');
  press(m, '2', { slot: 2 });
  m.step();
  at(m, until + 2);
  press(m, '2', { fire: true, pitch: 1.4 });
  m.step();
  press(m, '2', {});
  for (let i = 0; i < 10; i++) m.step();
  assert.equal(a.state.hp, 100 - huntRules.missDamage);
  assert.equal(m.personal(a.id).miss.lost, huntRules.missDamage);
  assert.match(huntPrompt(m.state, a.state, m.personal(a.id), true), /打空.*10/);
  at(m, m.state.time + 1);
  assert.equal(m.personal(a.id).miss, undefined);
  press(m, a.id, { alt: true, pitch: 1.4 });
  m.step();
  press(m, a.id, {});
  for (let i = 0; i < 15; i++) m.step();
  assert.equal(a.state.hp, 80);
  assert.equal(m.personal(a.id).miss.lost, 10);
  press(m, a.id, { slot: 1 });
  m.step();
  at(m, m.state.time + 2);
  assert.equal(a.kit.slots[a.kit.slot].id, 'deagle');
  press(m, a.id, { fire: true, pitch: 1.4 });
  m.step();
  assert.equal(a.state.hp, 70);
  assert.equal(m.personal(a.id).miss.lost, 10);
  m.finish('infected');
  assert.equal(m.roundSummary(a.id).misses, 4);
});

test('decoy placement rejects reserved pads early, can be cancelled, and rechecks an occupied base', () => {
  const m = players(), a = m.actors.get('1');
  Object.assign(a.body, m.map.spawns[0], { grounded: true });
  press(m, '1', { skill: true });
  m.step();
  assert.equal(m.personal('1').clone, false);
  assert.match(m.personal('1').formHint, /平地/);
  press(m, '1', {});
  Object.assign(a.body, { x: 0, y: 0, z: 1, grounded: true });
  press(m, '1', { skill: true });
  m.step();
  const pending = m.personal('1');
  assert.ok(pending.placing);
  const inspect = arenaTouchActions({ hunt: pending, alive: true, disguised: true }).inspect;
  assert.equal(inspect.disabled, false);
  assert.equal(inspect.label, '取消');
  press(m, '1', {});
  press(m, '1', { skill: true });
  m.step();
  assert.equal(m.personal('1').clone, false);
  assert.match(m.personal('1').formHint, /取消/);
  press(m, '1', {});
  press(m, '1', { skill: true });
  m.step();
  assert.ok(a.pendingClone);
  a.body.x = 2;
  Object.assign(m.actors.get('3').body, { x: 0, y: 0, z: 1 });
  m.step();
  assert.equal(m.personal('1').clone, false);
  assert.equal(m.sceneProps.items.length, 0);
});

test('rounded snapshots never add a second to disguise, call, flash or scan labels', () => {
  const m = players();
  const me = m.actors.get('1').state;
  const hunter = m.actors.get('2').state;
  assert.equal(huntPresentation.feed?.eliminate, '找到');
  for (let tick = 0; tick < tickRate; tick++) {
    const start = hideSeconds + 8 + tick / tickRate;
    const personal = { formReadyAt: start + 2, rerolls: 2, flashReady: start + 1, flashes: 1,
      callReady: start + 3, scanUntil: start + 5 };
    for (const elapsed of [0, 1, 2, 3]) {
      at(m, start + elapsed);
      const snapshot = m.snapshot();
      const controls = huntControls(personal, snapshot);
      assert.equal(controls.formDelay, Math.max(0, 2 - elapsed));
      assert.equal(controls.flashDelay, Math.max(0, 1 - elapsed));
      assert.equal(controls.callDelay, Math.max(0, 3 - elapsed));
      const actions = arenaTouchActions({ hunt: controls, alive: true, disguised: true });
      assert.equal(actions.reload.disabled, elapsed < 2);
      assert.equal(actions.reload.kind === 'cooldown', elapsed < 2);
      assert.equal(actions.altFire.kind === 'cooldown', elapsed < 3);
      assert.equal(actions.fire.kind === 'cooldown', elapsed < 1);
      assert.equal(actions.reload.label, elapsed < 2 ? '变形 ' + (2 - elapsed) + 's' : '变形 ×2');
      if (elapsed < 2) assert.equal(huntPrompt(snapshot, me, personal, true), '变形冷却 ' + (2 - elapsed) + ' 秒');
      assert.equal(huntPrompt(snapshot, hunter, personal, true), '扫描中 · 标记不分真假　' + (5 - elapsed) + 's');
    }
  }
});

test('mobile labels respect server cooldowns and use only the local call schedule', () => {
  const m = players(), a = m.actors.get('1');
  at(m, hideSeconds + 5);
  press(m, '1', { fire: true, alt: true, reload: true });
  m.step();
  const data = m.personal('1');
  assert.equal(m.personal('2').nextCall, undefined);
  const controls = huntControls(data, m.state);
  assert.equal(controls.callDelay, 3);
  assert.equal(controls.formDelay, 2);
  const actions = arenaTouchActions({ hunt: controls, alive: true, disguised: true });
  assert.ok(actions.altFire.disabled && actions.reload.disabled);
  at(m, hideSeconds + 9);
  assert.equal(huntControls(m.personal('1'), m.state).callDelay, 0);
  at(m, hideSeconds + huntRules.tauntEvery);
  assert.match(huntPrompt(m.snapshot(), a.state, m.personal('1'), true), /自动鸣叫/);
  at(m, huntRules.switchAt - 5);
  assert.match(huntPrompt(m.state, a.state, m.personal('1'), true), /自动换形/);
});

test('private recaps follow a session across reconnect, not a spectator or a reused seat', () => {
  const r = new Room('TEST', { mode: 'prophunt', map });
  const p = connect(r), q = connect(r);
  at(r.match, hideSeconds);
  const late = connect(r);
  r.match.finish('infected');
  r.advance();
  assert.equal(p.results.length, 1);
  assert.equal(p.results[0].won, true);
  assert.equal(q.results[0].won, false);
  assert.equal(late.results, undefined);
  r.disconnect(p, p.socket);
  let last;
  const resumed = r.connect({ readyState: 1, bufferedAmount: 0, send(s) { last = JSON.parse(s); } },
    { version: arenaProtocol, mode: 'prophunt', resumeToken: p.secret });
  assert.equal(p, resumed);
  r.publish();
  assert.deepEqual(last.me.results, p.results);
  assert.equal(last.state.results, undefined);
  r.disconnect(q, q.socket, true);
  const newcomer = connect(r);
  assert.equal(newcomer.id, q.id);
  assert.equal(newcomer.results, undefined);
  for (let i = 0; i < 6 * tickRate; i++) r.advance();
  r.publish();
  assert.equal(last.me.results, undefined);
  r.match.finish('survivors');
  r.advance();
  r.publish();
  assert.equal(p.results.length, 2);
  assert.equal(late.results.length, 1);
  assert.equal(newcomer.results.length, 1);
  assert.equal(newcomer.results[0].round, 2);
  assert.deepEqual(recapLines(last.me.results).map(line => line.role), ['躲藏者', '猎人']);
  assert.deepEqual(last.me.results.map(line => line.won), [true, true]);
  assert.equal(huntStatus(r.match.state, r.viewer(p).state, true, r.wins, 2, last.me).results, null);
});

test('blind hunters and late spectators receive no disguise positions, then recover across delta frames', () => {
  const r = new Room('TEST', { mode: 'prophunt', map });
  const receive = () => {
    const receiver = new SnapshotReceiver();
    const target = {};
    target.peer = r.connect({ readyState: 1, bufferedAmount: 0, send(s) {
      const msg = JSON.parse(s);
      if (msg.type !== 'frame') return;
      target.me = msg.me;
      target.state = receiver.accept(msg.state);
    } }, { version: arenaProtocol, mode: 'prophunt', snapshotDelta: 1 });
    return target;
  };
  const hider = receive(), hunter = receive();
  at(r.match, hideSeconds);
  const late = receive();
  r.publish();
  assert.ok(hunter.state.props.length > 0 && late.state.props.length > 0);
  r.viewer(hunter.peer).blindUntil = hideSeconds + 5;
  at(r.match, hideSeconds + 2);
  r.publish();
  assert.equal(hunter.state.props.length, 0);
  assert.ok(late.state.props.length > 0);
  at(r.match, huntRules.switchAt);
  r.publish();
  assert.equal(hunter.state.hunt.concealed, 10);
  assert.equal(hunter.state.props.length, 0);
  assert.equal(late.state.props.length, 0);
  assert.equal(late.me, null);
  assert.ok(hider.state.props.length > 0);
  at(r.match, huntRules.switchAt + huntRules.blindSeconds);
  r.publish();
  assert.equal(late.state.hunt.concealed, undefined);
  assert.ok(hunter.state.props.length > 0 && late.state.props.length > 0);
});

test('stationary disguises can lock, unlock to leave a decoy, reroll with health and regain the decoy', () => {
  const m = players(), a = m.actors.get('1');
  Object.assign(a.body, { x: 0, y: 0, z: 1, grounded: true });
  at(m, 4);
  assert.equal(m.personal('1').frozen, false);
  press(m, '1', { use: true });
  press(m, '1', {});
  m.step();
  assert.ok(m.personal('1').frozen);
  press(m, '1', { use: true, skill: true, right: 1 });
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

test('a movement timeout does not spend another disguise or cancel a pending clone', () => {
  for (const key of ['reload', 'skill']) {
    const m = players(), a = m.actors.get('1');
    Object.assign(a.body, { x: 0, y: 0, z: 1, grounded: true });
    const count = () => key === 'reload' ? huntRules.rerolls - a.rerolls : Number(!!a.pendingClone);
    press(m, '1', { [key]: true });
    m.step();
    assert.equal(count(), 1);
    at(m, 3);
    press(m, '1', { [key]: true });
    m.step();
    assert.equal(count(), 1, key);
    press(m, '1', {});
    press(m, '1', { [key]: true });
    press(m, '1', {});
    m.step();
    assert.equal(count(), key === 'reload' ? 2 : 0);
  }
});

test('holding a hunter action through missing packets cannot redeploy or spend another scan', () => {
  const m = players(), h = m.actors.get('2');
  press(m, '2', { use: true });
  const start = { ...h.start };
  at(m, 1);
  press(m, '2', { use: true });
  assert.deepEqual(h.start, start);
  at(m, hideSeconds);
  h.scans = 2;
  press(m, '2', { throw: true });
  m.step();
  assert.equal(h.scans, 1);
  at(m, hideSeconds + 3);
  press(m, '2', { throw: true });
  m.step();
  assert.equal(h.scans, 1);
  press(m, '2', {});
  press(m, '2', { throw: true });
  m.step();
  assert.equal(h.scans, 0);
});

test('a simultaneous flash blocks scanning and shooting regardless of seat order', () => {
  for (const id of ['1', '3']) {
    const m = players(), h = m.actors.get('2');
    at(m, hideSeconds);
    Object.assign(m.actors.get(id).body, { x: 0, y: 0, z: 1 });
    Object.assign(h.body, { x: 0, y: 0, z: 4 });
    h.scans = 1;
    press(m, '2', { throw: true, fire: true });
    press(m, id, { fire: true });
    m.step();
    assert.ok(m.personal('2').blind > 0);
    assert.equal(h.shots, 0);
    assert.equal(h.scans, 1, id);
    assert.equal(m.grenades.length, 0);
  }
});

test('flash and calls affect nearby hunters, forced switch has its own budget and blindness', () => {
  const m = players(), a = m.actors.get('1'), h = m.actors.get('2');
  Object.assign(a.body, { x: 0, y: 0, z: 1 });
  Object.assign(h.start, { x: 0, y: 0, z: 4 });
  Object.assign(h.body, h.start);
  at(m, hideSeconds);
  press(m, '1', { fire: true, alt: true });
  m.step();
  assert.ok(m.personal('2').blind > 0);
  assert.equal(a.flashes, 0);
  assert.ok(h.calls.length);
  assert.equal(m.personal('3').blind, undefined);
  at(m, huntRules.switchAt - 1);
  assert.equal(a.flashes, 1);
  const old = a.form;
  at(m, huntRules.switchAt);
  assert.notEqual(a.form, old);
  assert.equal(a.rerolls, huntRules.rerolls);
  assert.equal(m.personal('2').blind, 10);
  press(m, '2', { fire: true });
  m.step();
  assert.equal(h.shots, 0);
  at(m, huntRules.switchAt + huntRules.blindSeconds);
  assert.equal(m.personal('2').blind, 0);
});

test('scan grenades follow shared projectile physics and disclose no seat or damage', () => {
  const m = players();
  at(m, hideSeconds);
  at(m, huntRules.switchAt);
  at(m, huntRules.scanAt[0]);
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
  at(m, huntRules.scanAt[0] + 10);
  assert.equal(m.personal(hunter.id).markers, undefined);
  at(m, huntRules.scanAt[1]);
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
  at(r.match, hideSeconds);
  assert.ok(r.setBots(host, 0, 1800).ok);
  assert.equal(r.match.snapshot().players.length, 5);
  r.match.finish('infected');
  for (let i = 0; i <= 6 * tickRate; i++) r.advance();
  assert.equal(r.match.snapshot().players.length, 2);
  r.disconnect(host, host.socket, true);
  assert.ok(r.setBots(guest, 1).ok);
  assert.equal(r.match.snapshot().players.length, 2);
  at(r.match, hideSeconds);
  assert.equal(r.setBots(guest, 7, Date.now() + 500).ok, false);
});

test('a still but unlocked player can remain hidden and watches allies after elimination', () => {
  const r = new Room('TEST', { mode: 'prophunt', map, afkKickMs: 120000 });
  const p = connect(r);
  at(r.match, hideSeconds);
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
  at(m, hideSeconds);
  press(m, h.id, { use: true });
  m.step();
  assert.equal(h.start, next);
});
