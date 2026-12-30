import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { readFileOrCompressed } from '../scripts/maps/load-private-physics.mjs';
import { loadPrivateMapRuntime } from '../server/private-map-runtime.js';
import { computeSideVisibleEnemies, VISIBILITY_GRACE_MS } from '../server/visibility-culling.js';
import { eyePosition } from '../shared/aim.js';

function duel(clearSight, distance = 30) {
  const actor = { alive: true, x: 0, y: 0, z: 0, vx: 0, vz: 0, lifeId: 1, crouch: false };
  const ct = { ...actor, id: 'ct', team: 'CT' };
  const t = { ...actor, id: 't', team: 'T', z: distance };
  const room = {
    mode: 'deathmatch',
    round: { number: 1, phase: 'live' },
    privateMap: { world: { clearSight } },
    players: new Map([[ct.id, ct], [t.id, t]]),
  };
  return { room, ct, t, sees: (time) => computeSideVisibleEnemies(room, 'CT', time).has(t.id) };
}

test('peek after a small move or stance change restores vision on the same snapshot', () => {
  for (const actor of ['ct', 't']) {
    const pair = duel((a, b) => (a.y + b.y) / 2 > 1.4);
    pair[actor].crouch = true;
    assert.equal(pair.sees(1000), false);
    pair[actor].crouch = false;
    assert.equal(pair.sees(1067), true);
    const corner = duel((a, b) => a.x + b.x > 0);
    assert.equal(corner.sees(1000), false);
    corner[actor].x = 0.1;
    assert.equal(corner.sees(1067), true);
  }
});

test('expiring grace forces one fresh test before hiding, without prolonging true occlusion', () => {
  for (const reopened of [false, true]) {
    let open = true;
    let rays = 0;
    const { sees } = duel(() => { rays++; return open; });
    assert.equal(sees(0), true);
    open = false;
    assert.equal(sees(67), true);
    const afterBlock = rays;
    assert.equal(sees(VISIBILITY_GRACE_MS), true);
    assert.equal(rays, afterBlock, 'static blocked rays should still be cached');
    open = reopened;
    assert.equal(sees(VISIBILITY_GRACE_MS + 1), reopened);
    assert.ok(rays > afterBlock);
    const afterConfirmation = rays;
    assert.equal(sees(VISIBILITY_GRACE_MS + 68), reopened);
    if (!reopened) assert.equal(rays, afterConfirmation, 'negative caching resumes after hiding');
  }
});

test('fresh actor lives and breakable collisions invalidate sight even at identical positions', () => {
  for (const change of ['viewer', 'target', 'collision']) {
    let open = false;
    let collision = 'intact';
    const { ct, t, room, sees } = duel(() => open);
    room.mapBreakables = { collisionKey: () => collision };
    assert.equal(sees(1000), false);
    open = true;
    if (change === 'viewer') ct.lifeId++;
    if (change === 'target') t.lifeId++;
    if (change === 'collision') collision = 'broken';
    assert.equal(sees(1067), true, change);
    open = false;
    t.lifeId++;
    assert.equal(sees(1067), false, 'no cross-team or grace reuse across respawn');
  }
});

test('a moving pair can skip one distant check but must recheck after turning or stopping', () => {
  for (const [speed, expected] of [[3, false], [-3, true], [0, true], [6, true]]) {
    let open = false;
    // Velocity projections are clear locally. Only the long ray crosses the wall.
    const { t, sees } = duel((a, b) => Math.abs(a.z - b.z) < 2 || open);
    t.vx = 3;
    assert.equal(sees(1000), false);
    t.x += 0.2;
    t.vx = speed;
    open = true;
    assert.equal(sees(1067), expected);
    assert.equal(sees(1134), true);
  }
});

test('crossing into shoulder probe range retests vision without exposing distant shoulders', () => {
  const { t, sees } = duel((a, b) => Math.abs(a.z - b.z) < 2 || b.x > 0.4, 24.1);
  t.vz = -3;
  assert.equal(sees(1000), false);
  t.z = 23.9;
  assert.equal(sees(1067), true);
  t.z = 24.1;
  assert.equal(sees(1067 + VISIBILITY_GRACE_MS + 1), false);
});

test('smoke hides an exposed target and clearing it cannot revive pre-smoke occlusion', () => {
  let open = false;
  const { room, sees } = duel(() => open);
  const smokes = [];
  room.grenades = { smokes, blocksSight: () => smokes.length > 0 };
  assert.equal(sees(1000), false);
  smokes.push({});
  open = true;
  assert.equal(sees(1067), false);
  smokes.pop();
  assert.equal(sees(1134), true);
  smokes.push({});
  assert.equal(sees(1134 + VISIBILITY_GRACE_MS + 1), false);
});

const dust = resolve(process.env.PERF_MAP_ROOT || 'artifacts/performance-maps/maps-v1', 'de_dust2');
test('Dust2 sight stays continuous after a brief crouch and a 25 cm corner peek', {
  skip: !existsSync(resolve(dust, 'compiled')),
}, () => {
  const map = loadPrivateMapRuntime(dust, { id: 'de_dust2' });
  const { standPoints } = JSON.parse(readFileOrCompressed(resolve(dust, 'navigation-audit.json')));
  const point = (id) => standPoints.find((p) => p.id === id);
  for (const [a, b, duck] of [[1, 269, true], [17, 356, false]]) {
    const { room, ct, t } = duel();
    room.mode = 'defuse';
    room.privateMap = map;
    Object.assign(ct, point(a));
    Object.assign(t, point(b));
    room.players = new Map([[ct.id, ct], [t.id, t]]);
    const x = t.x;
    for (let frame = 0; frame < 9; frame++) {
      const behind = frame > 0 && frame < 4;
      t.crouch = duck && behind;
      if (!duck) {
        t.x = behind ? x - 0.25 : x;
        t.vx = frame === 1 ? -0.25 / 0.067 : frame === 4 ? 0.25 / 0.067 : 0;
      }
      const head = { x: t.x, y: t.y + (t.crouch ? 0.94 : 1.64), z: t.z };
      assert.equal(map.world.clearSight(eyePosition(ct), head, 0), !behind, 'fixture crosses the wall');
      const now = 1000 + 67 * frame;
      assert.ok(computeSideVisibleEnemies(room, 'CT', now).has(t.id), `CT ${a} frame ${frame}`);
      assert.ok(computeSideVisibleEnemies(room, 'T', now).has(ct.id), `T ${b} frame ${frame}`);
    }
  }
});
