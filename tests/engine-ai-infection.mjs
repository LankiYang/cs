import assert from 'node:assert/strict';
import test from 'node:test';
import { defenses, think } from '../server/infection/bots.js';
import { ArenaWorld } from '../server/engine/arena-world.js';
import { SceneProps } from '../server/engine/scene-props.js';
import { EntityViews } from '../server/engine/entity-views.js';
import { loadMap } from '../server/infection/maps.js';

await loadMap('depot');

const point = (x, z = 0) => ({ x, y: 0, z });
const actor = (id, x, infected = false) => ({
  id, bot: true, now: 0, thinkAt: 0, nextHop: 1,
  spec: { claw: infected },
  body: { ...point(x), yaw: 0, height: 1.8, grounded: true },
  kit: infected ? null : { slots: [{ ammo: 30, reserve: 60 }] },
});
const world = () => new ArenaWorld(new SceneProps(), new EntityViews());
const detour = { path: (from, goal) => [point(from.x, 2), goal] };

test('infection stops held fire and forgets pursuit immediately when a target is masked', () => {
  for (const infected of [true, false]) {
    const a = actor(1, 0, infected), t = actor(2, 1, !infected);
    const w = world();
    think(a, [t], detour, 'active', [], w);
    assert.equal(a.input.fire, true);
    if (infected) assert.equal(a.focus, t.id);
    assert.ok(w.entityViews.set(t, infected ? { form: 'crate' } : { visibleTo: viewer => viewer !== a }));
    a.now += 1 / 30;
    assert.ok(a.now < a.thinkAt);
    think(a, [t], detour, 'active', [], w);
    assert.ok(!a.input.fire && !a.input.forward && !a.input.alt);
    assert.equal(a.focus, null);
    assert.equal(a.focusUntil, 0);
    assert.equal(a.route, null);
  }
});

test('infection redirects a cached route to the next identifiable target without reading masked positions', () => {
  const a = actor(1, 0, true), near = actor(2, 3), far = actor(3, 10);
  const w = world();
  w.clearLine = () => false;
  think(a, [near, far], detour, 'active', [], w);
  assert.equal(a.route.goal, near.body);
  w.entityViews.set(near, { visibleTo: () => false });
  Object.defineProperty(near, 'body', { get: () => assert.fail('masked position read') });
  a.now += 1 / 30;
  think(a, [near, far], detour, 'active', [], w);
  assert.equal(a.focus, far.id);
  assert.equal(a.route.goal, far.body);
});

test('infection distinguishes eye clearance from walking clearance and responds to scene changes', () => {
  const a = actor(1, 0, true), t = actor(2, 2);
  const w = world();
  think(a, [t], detour, 'active', [], w);
  assert.equal(a.route, null);
  assert.equal(a.input.fire, true);
  const id = w.sceneProps.spawn({ form: 'crate', ...point(1) }, [], []);
  assert.ok(id);
  a.now += 1 / 30;
  think(a, [t], detour, 'active', [], w);
  assert.equal(a.route.goal, t.body);
  assert.equal(a.input.yaw, Math.PI);
  assert.equal(a.input.fire, false);
  assert.ok(w.sceneProps.remove(id));
  a.now += 1 / 30;
  think(a, [t], detour, 'active', [], w);
  assert.equal(a.route, null);
  assert.equal(a.input.yaw, -Math.PI / 2);
  assert.equal(a.input.fire, true);
  const scout = actor(3, 0);
  w.clearLine = () => false;
  think(scout, [actor(4, 2, true)], detour, 'active', [point(1)], w);
  assert.equal(scout.input.fire, false);
  assert.ok(!scout.input.use);
});

test('infection breaches respect scene cover and each defender’s audience, including escape direction', () => {
  const start = { slots: [point(0), point(0, 1)] };
  const left = { slots: [point(-10)] }, right = { slots: [point(10)] };
  const nav = { posts: [start, left, right], nearest: p => p, dist: () => 0 };
  const a = actor(1, 0), b = actor(2, 0), enemy = actor(3, 1, true), masked = actor(4, -1, true);
  a.order = { post: start, slot: start.slots[0] };
  b.order = { post: start, slot: start.slots[1] };
  const w = world();
  w.entityViews.set(enemy, { visibleTo: viewer => viewer !== b });
  assert.ok(w.entityViews.set(masked, { form: 'crate' }));
  Object.defineProperty(masked, 'body', { get: () => assert.fail('anonymous threat read') });
  const plan = defenses(nav, 197807, w);
  const alive = [a, b, enemy, masked];
  w.clearLine = () => false;
  plan.update(alive, 1);
  assert.equal(a.order.post, start);
  w.clearLine = () => true;
  plan.update(alive, 2);
  assert.equal(a.order.post, left);
  assert.equal(a.retreatUntil, 6);
  assert.equal(b.order.post, start);
  assert.ok(!b.retreatUntil);
  w.entityViews.clear(enemy);
  plan.update(alive, 3);
  assert.equal(b.order.post, right);
  assert.equal(b.retreatUntil, 7);
});

test('infection preserves previous reports and explicit hazards across audience changes', () => {
  const post = { slots: [point(0)] };
  const nav = { posts: [post], nearest: p => p, dist: () => 0 };
  const a = actor(1, 0), enemy = actor(2, 1, true);
  const w = world();
  const plan = defenses(nav, 197807, w);
  const alive = [a, enemy];
  plan.update(alive, 1);
  assert.equal(plan.blocked.get(post), 10);
  w.entityViews.set(enemy, { visibleTo: () => false });
  plan.update(alive, 9);
  assert.ok(!a.order);
  plan.update(alive, 10);
  assert.equal(a.order.post, post);
  plan.blocked.set(post, 15);
  plan.update(alive, 11);
  assert.ok(!a.order);
  w.entityViews.clear(enemy);
  plan.update([a], 14);
  assert.ok(!a.order);
  plan.update([a], 15);
  assert.equal(a.order.post, post);
});
