import test from 'node:test';
import assert from 'node:assert/strict';
import { RemotePlayers } from '../client/remote-players.js';
import { ShadowBatch } from '../client/actor-shadows.js';
import { AimAssist } from '../shared/aim-assist.js';
import { PlayerTimeline } from '../shared/player-timeline.js';
import { rewindShotTargets } from '../server/shot-targets.js';
import { maskHiddenEnemy } from '../server/visibility-culling.js';

const enemy = {
  id: 2, team: 'T', alive: true, lifeId: 12, health: 100,
  x: .2, y: 0, z: -10, yaw: 0, pitch: 0, crouch: false,
};

test('15 Hz visibility changes reach actors, shadows and aim assist on the first render frame', () => {
  const remote = new RemotePlayers();
  const aim = new AimAssist();
  const shadows = new ShadowBatch();
  const origin = { x: 0, y: 1.2, z: 0 };
  const actor = { group: { parent: {}, position: enemy, rotation: { y: 0 } } };
  const players = [enemy, maskHiddenEnemy(enemy), { ...enemy, x: -.15 }, maskHiddenEnemy(enemy)];
  for (const [i, player] of players.entries()) {
    const at = 67 * i;
    remote.push({ time: 1000 + at, players: [player] }, at);
    for (const dt of [0, 8, 16, 33, 60]) {
      const now = at + dt;
      const poses = remote.sample(now);
      const visible = player.visible !== false;
      assert.equal(poses[0].visible !== false, visible);
      assert.equal(poses[0].x, player.x);
      assert.equal(poses[0].y, player.y);
      actor.occluded = poses[0].visible === false;
      // An occluded actor still has its last visible transform in the scene.
      if (!actor.occluded) actor.group.position = poses[0];
      shadows.fill([actor], null, origin, 20);
      assert.equal(shadows.count > 0, visible);
      aim.step({
        now, dt: 1 / 60, yaw: 0, pitch: 0, origin, players: poses, weapon: { slot: 1 },
        self: { id: 1, team: 'CT', alive: true }, active: true, intent: true,
        snapshotAge: dt, visible: () => true,
      });
      assert.equal(aim.targetId, visible ? player.id : null);
    }
  }
});

test('a burst containing a hidden interval never brings back a pre-cover pose', () => {
  for (const gap of [[maskHiddenEnemy(enemy)], []]) {
    const remote = new RemotePlayers();
    const teammate = { ...enemy, id: 3, team: 'CT' };
    const states = [[enemy], gap, [{ ...enemy, x: 1 }], [{ ...enemy, x: 2, health: 50 }]];
    for (const [i, state] of states.entries()) {
      remote.push({ time: 1000 + 20 * i, players: [...state, { ...teammate, x: i }] }, i * 20);
    }
    for (const now of [60, 80, 90, 100, 110, 120, 130, 140]) {
      const [target, ally] = remote.sample(now);
      assert.equal(target.health, 50);
      assert.equal(target.x, Math.max(1, 1 + (now - 120) / 20));
      assert.equal(ally.x, Math.max(0, (now - 80) / 20));
    }
  }
});

test('a new life, a new team and departures take effect even while rendering older frames', () => {
  for (const state of [{ lifeId: 13 }, { team: 'CT' }, { alive: false }]) {
    const remote = new RemotePlayers();
    remote.push({ time: 1000, players: [enemy] }, 0);
    const next = { ...enemy, ...state, x: 2 };
    remote.push({ time: 1067, players: [next] }, 67);
    const [pose] = remote.sample(67);
    assert.deepEqual(pose, next);
    remote.push({ time: 1134, players: [] }, 134);
    assert.deepEqual(remote.sample(134), []);
  }
});

test('standard jitter never rewinds a pose and agrees with shot history until a reset', () => {
  const remote = new RemotePlayers();
  const history = new PlayerTimeline();
  let latest;
  const push = (time, now, x) => {
    latest = [{ ...enemy, x }];
    history.push(time, latest);
    remote.push({ time, players: latest }, now);
  };
  push(1000, 0, 1);
  push(1067, 60, 2);
  assert.equal(remote.sample(199)[0].x, 2);
  push(1134, 200, 3);
  for (const now of [200, 201, 210, 232, 260, 280]) {
    const before = remote.viewTime;
    const [pose] = remote.sample(now);
    assert.ok(remote.viewTime >= before && remote.viewTime <= 1134);
    const [rewound] = rewindShotTargets(history, latest, remote.viewTime, 1134 + now - 200).players;
    assert.equal(pose.x, rewound.x);
    assert.equal(remote.reference, null);
  }
  remote.push({ time: 1067, players: [enemy] }, 290);
  assert.equal(remote.sample(291)[0].x, 3);
  remote.clear();
  assert.deepEqual(remote.sample(292), []);
  remote.push({ time: 50, players: [enemy] }, 293);
  assert.equal(remote.sample(293)[0].x, enemy.x);
  assert.equal(remote.viewTime, 50);
});
