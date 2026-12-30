import test from 'node:test';
import assert from 'node:assert/strict';
import { arenaLink, matchRuntime } from '../client/match-runtime.js';
import { MatchView } from '../client/match-view.js';
import { infectionFrame } from '../client/infection/presentation.js';
import { defenseStatus, defenseLoading, defensePresentation } from '../client/pve/presentation.js';
import { encodeDeltaSnapshot, applyDeltaSnapshot } from '../shared/snapshot-delta.js';
import { parseMatchRoute } from '../shared/static-runtime.js';
import { consumeDirectoryJoin } from '../scripts/maps/mode-ui/room-directory.js';

test('runtime selection validates dedicated maps before creating a transport', () => {
  assert.equal(matchRuntime('pve', 'de_pvepyramid'), 'arena');
  assert.equal(matchRuntime('infection', 'de_pyramid'), 'arena');
  assert.equal(matchRuntime('defuse', 'de_dust2'), 'standard');
  assert.equal(matchRuntime('deathmatch', 'de_mirage', true), 'standard');
  assert.equal(matchRuntime(), 'standard');
  for (const pair of [['pve', 'de_pyramid'], ['infection', 'de_pvepyramid'],
    ['defuse', 'de_pvepyramid'], ['pve', 'de_nuke'], ['unknown', 'de_dust2']])
    assert.throws(() => matchRuntime(...pair));
  assert.throws(() => matchRuntime('pve', 'de_pvepyramid', true));
});

test('a defense invitation joins the same map, a replay creates a fresh defense room', () => {
  for (const [url, staticId] of [
    ['http://localhost/perf/play/de_pvepyramid/?locked=1&node=test', null],
    ['https://game.test/play.html?map=de_pvepyramid&room=OLD123', 'de_pvepyramid'],
  ]) {
    const invite = arenaLink(url, 'pve', 'AA9876', staticId);
    assert.equal(parseMatchRoute(invite).mapId, 'de_pvepyramid');
    assert.equal(invite.searchParams.has('locked'), false);
    const replay = arenaLink(invite.href, 'pve', null, staticId);
    const target = consumeDirectoryJoin(invite, () => {});
    assert.equal(target.code, 'AA9876');
    assert.equal(target.mode, 'pve');
    assert.equal(parseMatchRoute(replay).mapId, 'de_pvepyramid');
    assert.equal(replay.searchParams.get('matchMode'), 'pve');
    assert.equal(replay.searchParams.get('autostart'), '1');
    assert.equal(replay.searchParams.has('room'), false);
    assert.equal(replay.searchParams.has('join'), false);
  }
});

const defender = { id: '1', role: 'scout', status: 'alive', hp: 100, maxHp: 100 };
const state = {
  room: 'AA9876', phase: 'active', time: 1, remaining: 64,
  players: [defender, { ...defender, id: '2' }, { ...defender, id: '5', role: 'carrier' }],
  pve: { wave: 1, waves: 3, remaining: 6, objective: { x: 1, y: 2, z: 3, hp: 85, maxHp: 100 } },
};

test('defense HUD shows the full wave count and a dead defender watches only teammates', () => {
  const me = { ...defender, status: 'out' };
  const { viewer, snapshot } = infectionFrame({
    mode: 'pve', state: { ...state, players: [me, ...state.players.slice(1)] },
    me, waiting: false, teamOf: p => p.role === 'scout' ? 'CT' : 'T',
  });
  assert.equal(snapshot.mode, 'pve');
  assert.deepEqual(snapshot.scores, { CT: 1, T: 6 });
  assert.deepEqual(snapshot.objective, state.pve.objective);
  assert.deepEqual(new MatchView().candidates(viewer, snapshot).map(p => p.id), ['2']);
  assert.match(defenseStatus(state, me).message, /下一波/);
});

test('defense state survives delta updates and reconnects without replaying wave events', () => {
  const next = { ...state, phase: 'warmup', remaining: 7, time: 40,
    pve: { ...state.pve, wave: 2, remaining: 8, objective: { ...state.pve.objective, hp: 23 } } };
  const restored = applyDeltaSnapshot(encodeDeltaSnapshot(next, state), state);
  const status = defenseStatus(restored, defender);
  assert.deepEqual(status, defenseStatus(next, defender));
  assert.equal(status.ratio, 0.23);
  assert.equal(status.remaining, 8);
  assert.match(status.phase, /2\/3/);
  assert.match(status.message, /7 秒/);
  for (const [reason, text] of [['cleared', /成功/], ['objective', /摧毁/], ['wipe', /全员/], ['timeout', /时限/]]) {
    const ended = { ...next, phase: 'ended', winner: reason === 'cleared' ? 'survivors' : 'infected',
      pve: { ...next.pve, reason } };
    assert.match(defenseStatus(ended, defender, true).message, text);
  }
});

test('Defense loading keeps the wave count open until the first frame, including custom finales', () => {
  for (const label of Object.values(defenseLoading)) assert.doesNotMatch(label, /[三3]\s*波/);
  for (const waves of [1, 5]) {
    const final = { ...state, pve: { ...state.pve, wave: waves, waves } };
    const status = defensePresentation.status(final, defender, true);
    assert.equal(status.phase, '第 ' + waves + '/' + waves + ' 波');
    assert.equal(status.message, '观战中 · 最后一波');
    assert.equal(status.objective, final.pve.objective);
  }
});

test('Defense intermission uses the wave clock, current objective and defender kill count', () => {
  const next = { ...state, phase: 'warmup', remaining: 6, time: 102.5,
    pve: { ...state.pve, wave: 4, waves: 5 } };
  assert.equal(defensePresentation.buyEndsAt(next), 108.5);
  assert.equal(defensePresentation.status(next, defender).phase, '第 4/5 波');
  assert.match(defensePresentation.status(next, defender, true).message, /下一波/);
  assert.equal(defensePresentation.boardValue({ x: 4, z: 7 }, next), '5 m');
  assert.equal(defensePresentation.identity({ ...defender, score: 10 }), '守卫 #1　击杀 10');
  assert.deepEqual(defensePresentation.teams, { CT: '守卫', T: '剩余敌人' });
  const kill = { id: '7', by: '1', kind: 'eliminate', head: true };
  assert.deepEqual(defensePresentation.confirmation(kill, '1'), { title: '爆头击杀', victim: '#7' });
  assert.equal(defensePresentation.confirmation(kill, '2'), null);
});
