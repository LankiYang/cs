import test from 'node:test';
import assert from 'node:assert/strict';
import { createSightProbe } from '../ops/observation/sight.mjs';
import { computeSideVisibleEnemies, maskHiddenEnemy } from '../server/visibility-culling.js';
import { snapshotForSide } from '../server/snapshot-view.js';
import { encodeDeltaSnapshot } from '../shared/snapshot-delta.js';

function fixture() {
  const actor = (id, team, z) => ({ id, team, x: 0, y: 0, z, alive: true, lifeId: 1 });
  const players = [actor('ct', 'CT', 0), actor('t', 'T', 30)];
  return {
    round: { number: 1, phase: 'live' },
    players: new Map(players.map(p => [p.id, p])),
    privateMap: { world: { clearSight: () => true } },
  };
}

function probe(options = {}) {
  const totals = {};
  let elapsed = 0;
  const run = createSightProbe({
    compute: computeSideVisibleEnemies,
    sample: 1,
    clock: () => elapsed += 0.125,
    count(key, n = 1) {
      assert.match(key, /^sight(Rooms|Frames|Enemies|Shown|Hidden|ShownClear|HiddenClear|Unchecked|Us)$/);
      assert.ok(Number.isSafeInteger(n) && n >= 0);
      totals[key] = (totals[key] || 0) + n;
    },
    ...options,
  });
  return { run, totals };
}

test('sight observation keeps separate caches across rooms and compares the two directions per side', () => {
  const a = fixture(), b = fixture();
  const states = [];
  const { run, totals } = probe({
    compute(room, side, now) {
      assert.notEqual(room, a);
      states.push(room._visCache);
      room._visCache ??= { at: now };
      return side === 'CT' ? new Set(['t']) : new Set();
    },
  });
  const served = new Set(['ct']);
  run(a, 'CT', 1000, served);
  run(a, 'T', 1000, served);
  run(b, 'CT', 1067, new Set(['t']));
  assert.deepEqual(states, [undefined, { at: 1000 }, undefined]);
  assert.equal(a._visCache, undefined);
  assert.deepEqual([...served], ['ct']);
  assert.deepEqual(totals, {
    sightRooms: 2, sightFrames: 3, sightEnemies: 3, sightUs: 375,
    sightShown: 1, sightShownClear: 1, sightHidden: 1, sightHiddenClear: 1,
  });
});

test('confirm only divergent living enemies via a living teammate, both rays and smoke', () => {
  const room = fixture();
  const ct = room.players.get('ct'), t = room.players.get('t');
  room.players.set('dead', { ...t, id: 'dead', alive: false });
  room.players.set('friend', { ...ct, id: 'friend', x: 4, crouch: true });
  t.crouch = true;
  let rays = 0;
  room.privateMap.world.clearSight = (from, to, tolerance) => {
    rays++;
    assert.equal(tolerance, 0);
    return from.x === 4 && from.y === 0.95 && to.y === 1.1 * 0.58;
  };
  const { run, totals } = probe({ compute: () => new Set(['t']) });
  run(room, 'CT', 1000, new Set(['t']));
  assert.equal(rays, 0);
  run(room, 'CT', 1067, new Set());
  assert.equal(rays, 4);
  room.grenades = { smokes: [{}], blocksSight: () => true };
  run(room, 'CT', 1134, new Set());
  assert.equal(rays, 4);
  room.privateMap = null;
  run(room, 'CT', 1201, new Set());
  assert.equal(totals.sightEnemies, 4);
  assert.equal(totals.sightShown, 3);
  assert.equal(totals.sightShownClear, 1);
  assert.equal(totals.sightUnchecked, 1);
});

test('crouch replay counts the two late hidden frames without changing real snapshots, deltas or cache', () => {
  const room = fixture();
  room.privateMap.activate = () => assert.fail('observation changed the active world');
  room.privateMap.world.clearSight = (a, b) => (a.y + b.y) / 2 > 1.4;
  const cache = { production: true };
  room._visCache = cache;
  const { run, totals } = probe();
  let last;
  for (let i = 0; i < 9; i++) {
    room.players.get('t').crouch = i > 0 && i < 4;
    const now = 1000 + 67 * i;
    // Recorded baseline for a 201 ms duck followed by a return to clear sight.
    const served = new Set('111110011'[i] === '1' ? ['t'] : []);
    const wire = () => snapshotForSide({ time: now, players: [...room.players.values()] }, 'CT',
      { visibleEnemyIds: served, maskEnemy: maskHiddenEnemy });
    const before = structuredClone(wire());
    const delta = last && encodeDeltaSnapshot(before, last);
    run(room, 'CT', now, served);
    assert.equal(room._visCache, cache);
    assert.deepEqual(cache, { production: true });
    assert.deepEqual(wire(), before);
    if (last) assert.deepEqual(encodeDeltaSnapshot(wire(), last), delta);
    last = before;
  }
  assert.equal(totals.sightFrames, 9);
  assert.equal(totals.sightShown, 2);
  assert.equal(totals.sightShownClear, 2);
  assert.equal(totals.sightHidden, undefined);
});

test('sampling is stable across a room lifetime, disabled and unrestricted views do no work', () => {
  const room = fixture();
  const fail = () => assert.fail('unexpected work');
  const disabled = probe({ sample: 0, compute: fail, clock: fail, count: fail });
  disabled.run(room, 'CT', 1000, new Set());
  const { run, totals } = probe({ sample: 0.5, compute: () => new Set(['t']) });
  run(room, 'CT', 1000, null);
  assert.deepEqual(totals, {});
  for (let i = 0; i < 40; i++) run(room, 'CT', i * 67, new Set(['t']));
  assert.ok(!totals.sightFrames || totals.sightFrames === 40);
  assert.ok(!totals.sightRooms || totals.sightRooms === 1);
});

test('a candidate failure reaches the caller without changing the served view', () => {
  const room = fixture(), served = new Set(['t']);
  const { run } = probe({ compute: () => { throw Error('test failure'); } });
  assert.throws(() => run(room, 'CT', 1000, served), /test failure/);
  assert.equal(room._visCache, undefined);
  assert.deepEqual([...served], ['t']);
});
