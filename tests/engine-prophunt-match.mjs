import assert from 'node:assert/strict';
import test from 'node:test';
import { PropHuntMatch, huntRoles } from '../server/prophunt/match.js';
import { ArenaMatch } from '../server/engine/arena-match.js';
import { projectEntities } from '../server/engine/entity-views.js';
import { loadMap } from '../server/infection/maps.js';
import { tickRate } from '../shared/arena.js';
import { matchModes } from '../shared/match-modes.js';
import { entityForm, huntForms } from '../shared/entity-forms.js';
import { PLAYER_RADIUS } from '../shared/physics.js';
import { Room } from '../server/infection/rooms.js';
import { protocol } from '../shared/infection.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';
import { huntStatus, disguiseAction, huntPrompt } from '../client/prophunt/presentation.js';
import { arenaFrame, arenaTouchActions, localViewer } from '../client/arena/presentation.js';

const map = await loadMap('depot');
const { hideSeconds, searchSeconds } = matchModes.modes.prophunt;
const create = options => new PropHuntMatch({ map, ...options });

function occupied(options) {
  const m = create(options);
  for (const id of m.playerIds) m.link(id, true);
  return m;
}
function input(m, id, fields) {
  const a = m.actors.get(id);
  return m.input(id, { seq: a.lastSeq + 1, round: m.round, life: a.state.life, ...fields });
}
function startSearch(m) {
  m.frames = tickRate * hideSeconds - 1;
  m.step();
  assert.equal(m.state.phase, 'active');
  assert.equal(m.remainingSeconds, searchSeconds);
}
function visible(m, viewer) {
  const { masked } = m.entityViews.scope(m.actors.get(viewer));
  const { players, props } = m.snapshot();
  return projectEntities(players, masked, props);
}
const shot = target => ({
  round: 1, type: 'shot', weapon: 'ak47', damage: 200, id: '2', life: 1, target, targetLife: 1,
});

test('a disguised mover cannot pass through a frozen hunter or push it on the release tick', () => {
  const m = occupied();
  const hunter = m.actors.get('2'), hider = m.actors.get('1');
  Object.assign(hunter.body, { x: 0, y: 0, z: 1 });
  Object.assign(hunter.start, { x: 0, y: 0, z: 1 });
  Object.assign(hider.body, { x: 0, y: 0, z: 2.55 });
  const separation = PLAYER_RADIUS + entityForm(hider.form).depth / 2;
  for (let i = 0; i < 40; i++) {
    input(m, '1', { forward: 1, yaw: 0 });
    m.step();
    assert.ok(hider.body.z - hunter.body.z >= separation - 1e-9);
    assert.equal(hunter.body.z, 1);
  }
  for (let i = 0; i < 12; i++) {
    input(m, '1', { forward: 0 });
    m.step();
  }
  startSearch(m);
  assert.ok(Math.abs(hunter.body.z - 1) < 1e-9);
});

test('private hits combine a lethal and a nonlethal blast without disclosing the targets', () => {
  const m = occupied();
  startSearch(m);
  for (const id of ['1','3']) m.actors.get(id).state.hp = 100;
  m.resolve(m.state.time, [shot('1'), { ...shot('3'), damage: 47 }]);
  const { huntHit } = m.personal('2');
  assert.deepEqual(huntHit, { at: m.state.time, seq: m.serial, kills: 1, damage: 147 });
  assert.equal(m.personal('4').huntHit, undefined);
  assert.equal(m.snapshot().huntHit, undefined);
  m.link('2', false);
  assert.equal(m.personal('2').huntHit, undefined);
});

test('masked listeners hear gunfire and grenades across disguise changes without learning the target', () => {
  const r = new Room('HIDE', { map, mode: 'prophunt' });
  let frame;
  const rx = new SnapshotReceiver();
  const socket = { readyState: 1, bufferedAmount: 0, send: data => { frame = JSON.parse(data); } };
  r.connect(socket, { version: protocol, mode: 'prophunt', snapshotDelta: 1 });
  const m = r.match;
  for (const id of m.playerIds) m.link(id, true);
  r.publish();
  rx.accept(frame.state);
  // A preparation event belongs to a different audience and must not replay.
  m.signal('shot', '2', { life: 1, weapon: 'ak47', shotId: 11 });
  startSearch(m);
  const fire = shotId => m.signal('shot', '2', {
    life: 1, weapon: 'ak47', shotId, origin: [1, 2, 3], hit: '3', target: '3',
  });
  fire(12);
  r.publish();
  const before = rx.accept(frame.state);
  assert.deepEqual(before.events.map(e => e.shotId), [12]);
  fire(13);
  const disguised = [...m.actors.values()].find(a => a.form && a.id !== '1');
  const other = huntForms.find(f => f.id !== disguised.form);
  assert.ok(m.setEntityView(disguised.id, { form: other.id }));
  fire(14);
  for (const kind of ['throw', 'bounce', 'blast'])
    m.signal(kind, kind === 'bounce' ? 0 : '2', { at: [4, 5, 6], target: '3' });
  m.signal('shot', disguised.id, { shotId: 15 });
  m.signal('hit', disguised.id, { by: '2' });
  m.frames += 2;
  r.publish();
  const after = rx.accept(frame.state);
  assert.ok(after.props.some(p => !before.props.some(prev => prev.id === p.id)));
  assert.deepEqual(after.events, [
    ...[13, 14].map(shotId => ({ kind: 'shot', id: '2', life: 1, weapon: 'ak47', shotId })),
    ...['throw', 'bounce', 'blast'].map(kind => ({ kind, id: kind === 'bounce' ? 0 : '2', at: [4, 5, 6] })),
  ].map((event, index) => ({ seq: before.events[0].seq + index + 1, ...event })));
});

test('observer counts and role scores survive hidden seats and a side swap', () => {
  const state = { round: 2, phase: 'warmup', players: [], time: 1, hunt: { hunters: 4, hiders: 3 } };
  const me = localViewer(state, '1', true, [0, 0]);
  const result = arenaFrame({ mode: 'prophunt', state, me, waiting: true, teamOf: () => 'CT' });
  assert.deepEqual(result.snapshot.scores, { CT: 4, T: 3 });
  assert.equal(result.viewer.alive, false);
  const wins = { survivors: 1, infected: 0 };
  assert.match(huntStatus(state, { role: 'hunter' }, false, wins, 2).phase, /猎人 1 : 0 躲藏/);
  assert.match(huntStatus(state, { role: 'hider' }, false, wins, 2).phase, /猎人 1 : 0 躲藏/);
  const actions = arenaTouchActions({ alive: true, warm: true, action: disguiseAction, disguised: true });
  assert.ok(actions.fire.disabled && actions.altFire.disabled && actions.buy.hidden && actions.reload.required);
  assert.equal(actions.inspect.label, '分身');
  const hider = { role: 'hider', form: huntForms[0].id, status: 'alive' };
  assert.match(huntPrompt(state, hider, { formReadyAt: 0, rerolls: 3 }, false, () => 'Q'), /Q 变形 ×3/);
  assert.equal(huntPrompt(state, hider, { formHint: '空间不足' }, true), '空间不足');
});

test('eight bot seats switch sides together and only the owner can see their hidden form', () => {
  for (const round of [1, 2]) {
    const m = create({ round });
    assert.ok(m instanceof ArenaMatch);
    assert.equal(m.actors.size, 8);
    assert.deepEqual(m.snapshot().hunt, { hunters: 2, hiders: 6 });
    for (const [id, a] of m.actors) {
      const hides = !(round === 1 ? ['2','6'] : ['1','5']).includes(id);
      assert.equal(a.bot, true);
      assert.equal(a.state.role, hides ? 'hider' : 'hunter');
      assert.equal(a.spec, huntRoles[a.state.role]);
      assert.equal(a.spec.team, hides ? 'infected' : 'human');
      assert.equal(Boolean(a.kit), !hides);
      if (hides) assert.ok(huntForms.some(f => f.id === m.personal(id).form));
      const view = visible(m, id);
      assert.equal(view.props.length, 0);
      assert.deepEqual(view.players.filter(p => p.role === 'hider').map(p => p.id), hides ? [id] : []);
    }
  }
});

test('the hiding clock freezes hunter movement and buffers no attacks, with fixed weapons', () => {
  const m = occupied(), a = m.actors.get('2'), h = m.actors.get('1');
  const start = { ...a.body };
  assert.equal(m.remainingSeconds, 30);
  assert.equal(m.buy(a.id, 'p90').ok, false);
  assert.equal(m.buy(h.id, 'p90').ok, false);
  assert.equal(m.refund(a.id).ok, false);
  const actions = { jump: true, right: 1, fire: true, alt: true, throw: true, crouch: true };
  assert.ok(input(m, '2', actions));
  assert.ok(input(m, '1', actions));
  const x = h.body.x;
  for (let i = 0; i < 5; i++) m.step();
  assert.notEqual(h.body.x, x);
  assert.ok(h.body.vy > 0);
  for (const key of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'height']) assert.equal(a.body[key], start[key]);
  m.resolve(m.state.time, [shot('1')]);
  assert.equal(h.state.hp, h.state.maxHp);
  assert.ok(input(m, '2', actions));
  m.frames = tickRate * hideSeconds - 2;
  m.step();
  assert.equal(m.state.phase, 'warmup');
  assert.equal(visible(m, '2').props.length, 0);
  assert.ok(input(m, '2', actions));
  m.step();
  assert.equal(m.state.phase, 'active');
  assert.equal(m.remainingSeconds, searchSeconds);
  assert.equal(m.buy('2', 'm4a4').ok, false);
  const view = visible(m, '2');
  assert.equal(view.props.length, 6);
  assert.ok(view.players.every(p => p.role === 'hunter'));
  for (const p of view.props) {
    assert.deepEqual(Object.keys(p), ['id', 'form', 'x', 'y', 'z']);
    assert.equal(m.actors.has(p.id), false);
  }
  assert.equal(a.shots, 0);
  assert.equal(a.body.vx, 0);
  assert.equal(m.grenades.length, 0);
  assert.ok(input(m, '1', actions));
  m.step();
  assert.equal(h.pending, null);
  assert.equal(m.events.some(e => ['swing', 'heavy', 'throw', 'shot'].includes(e.kind)), false);
});

test('reroll edges work in both phases, preserve the cooldown and never change visibility on transfer', () => {
  const m = occupied(), a = m.actors.get('1');
  const initial = a.form;
  assert.ok(input(m, '1', { reload: true }));
  assert.ok(input(m, '1', { reload: false }));
  m.step();
  const own = m.personal('1');
  assert.notEqual(own.form, initial);
  assert.ok(own.formReadyAt > m.state.time);
  assert.ok(input(m, '1', { reload: true }));
  m.step();
  assert.equal(m.personal('1').form, own.form);
  assert.equal(visible(m, '2').props.length, 0);
  m.link('1', false);
  assert.equal(input(m, '1', { reload: true }), false);
  m.resetEntityView(a);
  m.release('1');
  assert.equal(a.bot, true);
  assert.equal(a.form, own.form);
  assert.equal(visible(m, '2').props.length, 0);
  m.link('1', true);
  startSearch(m);
  assert.ok(input(m, '1', { reload: true }));
  m.step();
  assert.notEqual(a.form, own.form);
  const changed = a.form;
  const alias = visible(m, '2').props.find(p => p.form === a.form).id;
  m.relocate(a);
  assert.equal(a.body.height, huntForms.find(f => f.id === changed).height);
  assert.equal(visible(m, '2').props.find(p => p.form === a.form).id, alias);
  // Holding the key through cooldown expiry must not trigger another change.
  while (m.state.time < a.formReadyAt) {
    assert.ok(input(m, '1', { reload: true }));
    m.step();
  }
  assert.equal(a.form, changed);
  assert.ok(input(m, '1', { reload: false }));
  assert.ok(input(m, '1', { reload: true }));
  m.step();
  assert.notEqual(a.form, changed);
  assert.equal(a.rerolls, 0);
});

test('gunfire hits the prop and elimination survives disconnect, bot takeover and a late replacement', () => {
  const facts = [];
  const m = occupied({ onCombat: event => facts.push(event) });
  const a = m.actors.get('2'), h = m.actors.get('1');
  Object.assign(a.body, { x: 0, y: 0, z: 4 });
  Object.assign(h.body, { x: 0, y: 0, z: 1 });
  h.state.hp = 1;
  startSearch(m);
  assert.ok(input(m, '2', { fire: true, pitch: -Math.atan2(1.2, 3) }));
  m.step();
  assert.equal(a.shots, 1);
  assert.deepEqual(facts.map(e => [e.kind, e.id, e.by, e.points]), [['hit', '1', '2', 0], ['eliminate', '1', '2', 1]]);
  assert.deepEqual(m.snapshot().hunt, { hunters: 2, hiders: 5 });
  assert.equal(visible(m, '2').props.length, 5);
  const ammo = a.kit.slots[0].ammo;
  m.link('2', false);
  m.release('2');
  m.link('2', true, 'p90');
  assert.equal(m.personal('2').kit.slots[0].id, 'm4a1');
  assert.equal(m.personal('2').kit.slots[0].ammo, ammo);
  m.link('1', false);
  m.link('1', true);
  assert.equal(h.state.status, 'out');
  m.link('1', false);
  m.resetEntityView(h);
  m.release('1');
  m.link('1', true, 'p90');
  assert.equal(h.state.status, 'out');
  assert.equal(h.kit, null);
  assert.equal(input(m, '1', { jump: true }), false);
  m.resolve(m.state.time, [
    shot('1'), shot('2'), { ...shot('3'), id: '5' }, { ...shot('3'), round: 2 },
    { ...shot('3'), life: 2 }, { ...shot('3'), targetLife: 2 },
  ]);
  assert.equal(facts.length, 2);
  m.resolve(m.state.time, ['3','4','5','7','8'].map(shot));
  m.step();
  assert.equal(m.state.winner, 'survivors');
  assert.equal(a.state.score, 6);
  assert.equal(m.remainingSeconds, 0);
  assert.equal(input(m, '2', { fire: true }), false);
});

test('at 240 seconds only surviving hiders score, once, with no supplies or automatic revival', () => {
  const m = occupied();
  startSearch(m);
  m.resolve(m.state.time, [shot('1')]);
  m.frames = tickRate * (hideSeconds + searchSeconds) - 2;
  m.step();
  assert.equal(m.state.winner, null);
  assert.equal(m.remainingSeconds, 1);
  m.step();
  assert.equal(m.state.phase, 'ended');
  assert.equal(m.state.winner, 'infected');
  assert.equal(m.remainingSeconds, 0);
  m.step();
  assert.equal(m.state.time, 240);
  assert.deepEqual(m.snapshot().drops, []);
  assert.deepEqual(m.state.players.map(p => p.score), [0, 1, 1, 1, 1, 0, 1, 1]);
  assert.equal(m.events.filter(e => e.kind === 'result').length, 1);
});
