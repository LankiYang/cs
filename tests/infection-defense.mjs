import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { createPlayerState } from '../shared/physics.js';
import { loadMap, maps } from '../server/infection/maps.js';
import { navigation, think } from '../server/infection/bots.js';
import { clearLine, distance, eye } from '../server/engine/arena-world.js';
import { follow } from '../server/engine/arena-navigation.js';
import { InfectionMatch } from '../server/infection/match.js';

const root = fileURLToPath(new URL('../resources/', import.meta.url));
const skip = !existsSync(root + maps.pyramid.file);

test('pyramid bot routes with real collision and movement', { skip }, async (t) => {
  const map = await loadMap('pyramid', root);
  const nav = navigation(map);
  const cage = nav.posts.find((p) => p.id === 'cage');
  const match = (seed = 197807) => new InfectionMatch({ map, nav, seed });
  const crew = (m) => [...m.actors.values()];
  const atSlot = (a) => assert.ok(distance(a.body, a.order.slot) < 1.3, a.id + ' ' + a.order.post.id);
  const underGate = (a) =>
    a.body.crouch && Math.abs(a.body.x - 25.3) < 0.3 && Math.abs(a.body.z - 7.65) < 0.5;
  function active() {
    const m = match();
    for (const a of crew(m)) m.link(a.id, true);
    for (let i = 0; i < 450; i++) m.step();
    // Park everyone except the test participants far from the chosen approach.
    for (const a of crew(m)) a.body = createPlayerState({ x: -15, y: 0, z: -22 });
    return m;
  }
  await t.test('infected climb the crates and jump from the bridge to either rear pad', () => {
    for (const x of [-9.4, 2.7]) {
      for (const bridge of [false, true]) {
        const m = active();
        for (const a of crew(m)) a.body = createPlayerState({ x: 15, y: 0, z: 39 });
        const target = crew(m).find((a) => a.kit);
        target.body = createPlayerState({ x, y: 6.975, z: -25.7 });
        const bot = crew(m).find((a) => a.spec.base === (bridge ? 'alpha' : 'carrier'));
        bot.bot = true;
        bot.body = createPlayerState(bridge ? { x: 0, y: 6.975, z: -20 } : { x: -6, y: 0, z: -9 });
        let crossed = false;
        for (let i = 0; i < (bridge ? 120 : 600) && target.kit; i++) {
          m.step();
          if (bot.body.y > 7.1 && bot.body.z < -22.5 && bot.body.z > -24.3) crossed = true;
        }
        assert.ok(crossed && bot.body.y >= 6.9 && target.spec.claw, `pad ${x}, bridge ${bridge}`);
      }
    }
  });
  await t.test('a solo alpha climbs from spawn without another bot pushing it onto the next box', () => {
    const m = active();
    for (const a of crew(m)) a.body = createPlayerState({ x: 15, y: 0, z: 39 });
    const bot = crew(m).find(a => a.spec.base === 'alpha');
    const target = crew(m).find(a => a.kit);
    bot.bot = true;
    bot.body = createPlayerState(map.spawns[0]);
    target.body = createPlayerState({ x: -9.4, y: 6.975, z: -25.7 });
    for (let i = 0; i < 360 && target.kit; i++) m.step();
    assert.ok(target.spec.claw && bot.body.y >= 6.9);
  });
  await t.test('a fall below an authored jump invalidates the route only after landing', () => {
    const goal = { x: -9.4, y: 6.975, z: -25.7 };
    const body = createPlayerState({ x: -6, y: 0, z: -9 });
    const points = nav.path(body, goal);
    const index = points.findIndex(p => p.kind === 'hop' && p.y > 3);
    assert.ok(index > 0);
    const a = { body, input: { yaw: 0 }, now: 1, route: { goal, points, index, last: 1, replan: 2, best: Infinity } };
    body.grounded = false;
    assert.ok(follow(a, nav, goal));
    body.grounded = true;
    assert.equal(follow(a, nav, goal), false);
    assert.equal(a.route, null);
    assert.ok(follow(a, nav, goal));
    assert.ok(a.route.points[0].y < 1);
  });
  await t.test('infected clear both rear pads and the low gate against sustained M249 fire', () => {
    for (const [goal, x, y, z] of [
      [{ x: -9.4, y: 6.975, z: -25.7 }, -6, 0, -9],
      [{ x: 2.7, y: 6.975, z: -25.7 }, -6, 0, -9],
      [cage.slots[1], 21, -1.375, 5],
    ]) {
      const m = new InfectionMatch({ map, nav, seed: 1, count: 7 });
      for (const a of crew(m)) m.link(a.id, true, 'm249');
      m.frames = 449;
      m.step();
      const target = crew(m).find(a => a.kit);
      const alpha = crew(m).find(a => a.spec.claw);
      m.resolve(m.state.time, crew(m).filter(a => a.kit && a !== target).map(a => ({
        round: 1, type: 'claw', id: alpha.id, life: alpha.state.life, target: a.id, targetLife: a.state.life,
      })));
      target.body = createPlayerState(goal);
      const attackers = crew(m).filter(a => a.spec.claw);
      assert.equal(attackers.length, 6);
      for (const [j, bot] of attackers.entries()) {
        const [dx, dz] = [[0, 0], [-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1]][j];
        bot.bot = true;
        bot.body = createPlayerState({ x: x + dx * 0.85, y: y + 0.02, z: z + dz * 0.85 });
      }
      let shots = 0;
      for (let seq = 1; seq <= 600 && target.kit; seq++) {
        const from = eye(target.body);
        const aim = attackers.filter(a => a.state.status === 'alive')
          .sort((a, b) => distance(from, a.body) - distance(from, b.body))
          .map(({ body: b }) => ({ x: b.x, y: b.y + b.height * 0.66, z: b.z }))
          .find(p => clearLine(from, p));
        const gun = target.kit.slots[0], ammo = gun.ammo;
        m.input(target.id, {
          round: 1, life: target.state.life, seq, fire: !!aim && ammo > 0, reload: !ammo,
          yaw: aim ? Math.atan2(from.x - aim.x, from.z - aim.z) : 0,
          pitch: aim ? Math.atan2(aim.y - from.y, Math.hypot(from.x - aim.x, from.z - aim.z)) : 0,
        });
        m.step();
        if (gun.ammo < ammo) shots++;
      }
      assert.ok(shots > 10 && target.spec.claw, JSON.stringify({ goal, shots }));
    }
  });
  await t.test('warmup distributes unique positions, climbs and crawls before infection', () => {
    const m = match(),
      bots = crew(m),
      ducked = new Set();
    let ladder = false;
    for (let i = 0; i < 449; i++) {
      m.step();
      for (const a of bots) {
        if (underGate(a)) ducked.add(a);
        if (a.body.ladderId) ladder = true;
      }
    }
    assert.equal(m.state.phase, 'warmup');
    assert.equal(new Set(bots.map((a) => a.order.slot)).size, 16);
    assert.equal(new Set(bots.map((a) => a.order.post)).size, 6);
    assert.ok(ladder);
    for (const a of bots) {
      atSlot(a);
      if (a.order.post === cage) {
        assert.ok(ducked.has(a));
        assert.ok(!a.body.crouch);
      }
    }
    const a = bots[0];
    m.link(a.id, true);
    assert.equal(a.order, null);
    assert.equal(a.route, null);
  });
  await t.test('pursuit switches to a much closer exposed player instead of chasing a distant lock', () => {
    const m = active();
    const bot = crew(m).find((a) => a.spec.base === 'carrier');
    const [far, near] = crew(m).filter((a) => a.kit);
    const onBridge = (x) => createPlayerState({ x, y: 6.975, z: -20 });
    bot.body = onBridge(-5);
    far.body = onBridge(6);
    near.body = onBridge(-1);
    bot.focus = far.id;
    bot.focusUntil = bot.now + 3;
    think(bot, [far, near], nav, 'active', []);
    assert.equal(bot.focus, near.id);
  });
  await t.test('small squads share posts and get a longer response to bot origins', () => {
    const m = new InfectionMatch({ map, nav, count: 10, seed: 197807 });
    m.step();
    const orders = crew(m).map((a) => a.order);
    assert.equal(new Set(orders.map((o) => o.slot)).size, 10);
    const paired = orders.filter((o) => orders.filter((other) => o.post === other.post).length >= 2);
    assert.ok(paired.length >= 8);
    while (m.state.phase === 'warmup') m.step();
    const origins = crew(m).filter((a) => a.spec.claw);
    assert.ok(origins.length);
    for (const a of origins) assert.equal(a.ready, m.state.time + 1.6);
  });
  await t.test('only initial infected bots delay their opening strike', () => {
    const bots = match(),
      players = active();
    for (let i = 0; i < 450; i++) bots.step();
    const origins = crew(bots).filter((a) => a.spec.claw);
    assert.equal(origins.length, 2);
    for (const a of origins) assert.equal(a.ready, bots.state.time + 1.1);
    for (const a of crew(players).filter((a) => a.spec.claw)) assert.equal(a.ready, 0);
    for (let i = 0; i < 33; i++) bots.step();
    assert.equal(bots.state.morale, 0);
  });
  await t.test('orders vary by seed and hazards stay in their own room', () => {
    const first = match();
    const orders = (m) => {
      m.step();
      return crew(m).map((a) => a.order.post.id);
    };
    const plan = orders(first);
    assert.deepEqual(orders(match()), plan);
    assert.notDeepEqual(orders(match(395614)), plan);
    first.defenses.blocked.set(cage, 9);
    assert.ok(orders(match()).includes('cage'));
  });
  await t.test('breach sends both guards out through the gate to other posts', () => {
    const m = active();
    const enemy = crew(m).find((a) => a.spec.base === 'alpha');
    const friends = crew(m)
      .filter((a) => a.kit)
      .slice(0, 2);
    enemy.body = createPlayerState(cage.slots.at(-1));
    for (const [j, a] of friends.entries()) {
      a.bot = true;
      a.order = { post: cage, slot: cage.slots[j] };
      a.body = createPlayerState(a.order.slot);
    }
    const ducked = new Set();
    for (let i = 0; i < 449; i++) {
      m.step();
      if (i === 12) enemy.body = createPlayerState({ x: -20, y: 0, z: -30 });
      for (const a of friends) {
        if (underGate(a)) ducked.add(a);
        if (i >= 12 && i < 270) assert.notEqual(a.order?.post, cage);
        if (i === 100) assert.ok(a.body.x < 24.7 && !a.body.crouch);
      }
    }
    assert.equal(ducked.size, 2);
    for (const a of friends) {
      assert.notEqual(a.order.post, cage);
      atSlot(a);
    }
  });
  for (const [id, spawn, limit] of [
    ['cage', [21, -1.375, 5], 150],
    ['crates', [-12, 0, -8], 300],
  ]) {
    await t.test('carrier reaches and infects a stationary target at ' + id, () => {
      const m = active();
      const enemy = crew(m).find((a) => a.spec.base === 'carrier');
      const target = crew(m).find((a) => a.kit);
      const [x, y, z] = spawn;
      enemy.body = createPlayerState({ x, y, z });
      enemy.bot = true;
      target.body = createPlayerState(nav.posts.find((p) => p.id === id).slots[1]);
      let ducked = false;
      for (let i = 0; i < limit && target.kit; i++) {
        m.step();
        if (underGate(enemy)) ducked = true;
      }
      if (id === 'cage') assert.ok(ducked);
      assert.ok(target.spec.claw);
    });
  }
});
