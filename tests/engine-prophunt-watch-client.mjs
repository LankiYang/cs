import assert from 'node:assert/strict';
import test from 'node:test';
import { MatchView } from '../client/match-view.js';
import { visibleDisguises } from '../client/prophunt/view.js';
import { huntStatus } from '../client/prophunt/presentation.js';
import { arenaTouchActions } from '../client/arena/presentation.js';
import { GameControls } from '../client/controls.js';

const self = { id: '1', status: 'alive', alive: true, form: 'oilDrum', role: 'hider', team: 'T', x: 5, y: 1, z: -3 };
const ally = { ...self, id: '2', form: 'streetJar', x: 4 };
const third = { ...ally, id: '3', x: 8 };
const hunter = { ...self, id: '4', role: 'hunter', team: 'CT', form: null };
const out = { ...ally, id: '5', alive: false, status: 'out' };
const snapshot = { mode: 'prophunt', players: [self, hunter, out, ally, third] };

test('locked hiders opt in to living allied views and return locally on target loss or unlock', () => {
  const view = new MatchView();
  const status = (me, frozen, winner) => huntStatus(
    { round: 1, remaining: 12, phase: 'warmup', time: 18, winner },
    me, false, { survivors: 0, infected: 0 }, 2, { frozen });
  const viewer = { ...self, canWatch: status(self, true).canWatch };
  assert.ok(viewer.canWatch);
  assert.ok(!status(self, false).canWatch && !status(hunter, true).canWatch && !status(self, true, 'infected').canWatch);
  for (const mode of ['infection', 'defuse', 'deathmatch', 'pve']) {
    assert.deepEqual(view.candidates(viewer, { ...snapshot, mode }), []);
  }
  view.update(viewer, snapshot, 100);
  assert.equal(view.targetId, null);
  view.cycle(viewer, snapshot);
  assert.equal(view.targetId, ally.id);
  view.update(viewer, snapshot, 140);
  assert.equal(view.targetId, ally.id);
  view.cycle(viewer, snapshot, -1);
  assert.equal(view.targetId, third.id);
  view.update(viewer, { ...snapshot, players: [self, hunter, ally] }, 220);
  assert.equal(view.targetId, null);
  view.cycle(viewer, snapshot);
  view.update(self, snapshot, 290);
  assert.equal(view.targetId, null);
  assert.equal(view.deathPose, null);
});

test('ally camera and disguise share one sampled position, even when the local body is in view', () => {
  const pose = { ...ally, x: 3.52 };
  const poses = [{ ...self, x: 5.12 }, pose, hunter, third, out];
  const visible = visibleDisguises(poses, self, ally, pose, true);
  assert.deepEqual(visible.map(p => p.id), [self.id, ally.id, third.id]);
  assert.equal(visible[0].x, self.x);
  assert.equal(visible[1].x, pose.x);
  assert.deepEqual(visibleDisguises(poses, self, ally, pose, false), [self, third]);
  assert.equal(visibleDisguises(poses, self, self, { ...self, y: 1.7 }, true)[0].y, 1.7);
});

test('watching preserves unlock and return controls while suppressing disguise skills', () => {
  const args = { disguised: true, alive: true, canCycle: true, hunt: { frozen: true }, weapon: 'knife' };
  const locked = arenaTouchActions(args);
  assert.equal(locked.interact.label, '解锁');
  assert.equal(locked.primary.label, '观战');
  assert.equal(locked.secondary.hidden, true);
  const controls = arenaTouchActions({ ...args, watching: true });
  assert.equal(controls.secondary.hidden, false);
  assert.equal(controls.primary.label, '下一位');
  for (const key of ['fire', 'altFire', 'reload', 'inspect']) assert.equal(controls[key].hidden, true);
  assert.ok(arenaTouchActions({ ...args, canCycle: false }).primary.hidden);
  const keys = new GameControls({ storage: null });
  keys.setVirtual('reload', true);
  keys.setVirtual('interact', true);
  keys.cancelActions(new Set(['reload']));
  assert.ok(!keys.down('reload') && !keys.consume('reload'));
  assert.ok(keys.down('interact'));
  keys.destroy();
});
