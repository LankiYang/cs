import assert from 'node:assert/strict';
import test from 'node:test';
import { Box3, Vector3 } from 'three';
import { eye } from '../server/engine/arena-world.js';
import { formContact, rayHitActor } from '../server/engine/hit-shapes.js';
import { propContact, propPoint } from '../server/engine/prop-contact.js';
import { loadMap } from '../server/infection/maps.js';
import { arenaBatch } from '../server/infection/projection.js';
import { PropHuntMatch } from '../server/prophunt/match.js';
import { tickRate } from '../shared/arena.js';
import { huntForms } from '../shared/entity-forms.js';
import { matchModes } from '../shared/match-modes.js';
import { propCollision } from '../shared/prop-collision.js';
import { huntRules } from '../shared/prophunt.js';

const map = await loadMap('depot');
const hp = {
  streetJar: 25, basket: 25, clayPot: 25, paintPail: 25, marketFruit: 25, campCooler: 25,
  acUnit: 50, supplyCrate: 50, gasCylinder: 50, cableReel: 50, parcelStack: 50, streetHydrant: 50,
  oilDrum: 100, tireStack: 100, timberCrate: 100, wasteBin: 100, cementBags: 100, waterTank: 100,
  planter: 25, trashBag: 50, grainSack: 100,
};

test('the disguise pool offers seven distinct choices per health tier', () => {
  assert.deepEqual(huntForms.map(f => f.id).sort(), Object.keys(hp).sort());
  for (const tier of [25, 50, 100]) assert.equal(huntForms.filter(f => f.hp === tier).length, 7);
});

function checkContact({ id, width, height, depth }) {
  const item = { x: 0, y: 0, z: 0, form: id };
  const actor = { body: item, form: id };
  const center = new Vector3(0, height / 2, 0);
  const collision = propCollision([item]);
  // Probe the three faces and the empty air one millimetre beyond each silhouette.
  for (const [axis, extent, side, edge] of [
    ['x', width / 2, 'z', depth / 2],
    ['y', height / 2, 'x', width / 2],
    ['z', depth / 2, 'y', height / 2],
  ]) {
    const inward = new Vector3();
    inward[axis] = -1;
    const origin = center.clone().addScaledVector(inward, -extent - 1);
    const surface = origin.clone().add(inward);
    assert.ok(Math.abs(rayHitActor(origin, inward, item).distance - 1) < 1e-6);
    assert.ok(Math.abs(propContact([item], origin, inward, 2).distance - 1) < 1e-6);
    assert.ok(formContact(actor, origin).distanceTo(surface) < 1e-6);
    assert.ok(propPoint(item, origin).distanceTo(surface) < 1e-6);
    const probe = new Box3(surface, surface.clone().addScalar(.01));
    assert.equal(collision.blocked(probe), false);
    assert.equal(collision.blocked(probe.translate(inward.clone().multiplyScalar(.001))), true);
    origin[side] += edge + .001;
    assert.equal(rayHitActor(origin, inward, item), null);
    assert.equal(propContact([item], origin, inward, 2), null);
  }
}

for (const [index, shape] of huntForms.entries()) {
  test(shape.id + ' shares gun, melee and movement boundaries with its decoy', () => checkContact(shape));

  test(shape.id + ' stays anonymous through a scan, clone destruction, reroll and real shot', () => {
    const m = new PropHuntMatch({ map, bots: 0 });
    m.roll = () => (index + .5) / huntForms.length;
    m.link('1', true);
    m.link('2', true);
    const a = m.actors.get('1'), h = m.actors.get('2');
    function tick(actor, keys) {
      assert.ok(m.input(actor.id, { ...keys, seq: actor.lastSeq + 1, round: m.round, life: actor.state.life }));
      m.step();
    }
    const frame = viewer => arenaBatch(m.snapshot(), m.events, m.entityViews.scope(viewer).masked, m.grenades);
    const fire = () => tick(h, { fire: true, pitch: -Math.atan2(eye(h.body).y - a.body.height / 2, 3) });
    function checkLife(form, health = hp[form.id]) {
      assert.equal(m.personal(a.id).form, form.id);
      assert.equal(a.state.hp, health);
      assert.equal(a.state.maxHp, hp[form.id]);
      assert.equal(a.body.height, form.height);
    }
    checkLife(shape);
    // Place three identical-looking objects in a row: scenery, decoy and owner.
    Object.assign(a.body, { x: 0, y: 0, z: 1, grounded: true });
    Object.assign(h.start, { x: 0, y: 0, z: 4 });
    Object.assign(h.body, h.start);
    const scenery = m.spawnProp({ form: a.form, x: -2, y: 0, z: 1 });
    assert.ok(scenery);
    tick(a, { skill: true });
    a.body.x = 2;
    tick(a, {});
    assert.ok(m.sceneProps.isBreakable(a.clone));
    assert.deepEqual(frame(h).state.props, []);
    m.frames = matchModes.modes.prophunt.hideSeconds * tickRate - 1;
    m.step();
    const { props, players } = frame(h).state;
    assert.deepEqual(players.map(p => p.id), [h.id]);
    assert.deepEqual(frame(null).state.props, props);
    assert.equal(new Set(props.map(p => p.id)).size, 3);
    assert.deepEqual(props.map(({ id, ...p }) => p).sort((p, q) => p.x - q.x),
      [-2, 0, 2].map(x => ({ x, y: 0, z: 1, form: shape.id })));
    const alias = props.find(p => p.x === 2).id;
    assert.ok(!m.actors.has(alias));
    m.scan = { center: { x: 0, y: 0, z: 1 }, until: m.state.time + huntRules.scanSeconds };
    assert.deepEqual(m.personal(h.id).markers, [-2, 0, 2].map(x => [x, Math.round(shape.height * 5) / 10, 1]));
    fire();
    assert.equal(a.clone, null, 'clear the destroyed decoy before sending the hit frame');
    assert.equal(m.personal(a.id).clone, false);
    assert.doesNotMatch(m.personal(a.id).formHint, /已留下分身|分身已放置/);
    assert.equal(h.state.hp, 100 - huntRules.missDamage);
    assert.equal(m.personal(h.id).huntHit, undefined);
    checkLife(shape);
    tick(h, {});
    assert.equal(m.personal(a.id).clone, false);
    assert.deepEqual(frame(h).state.props.map(p => p.id).sort(), [alias, scenery].sort());

    // Retain enough health to exercise both lethal and non-lethal hits after changing.
    a.state.hp = hp[shape.id] - 1;
    const next = huntForms[(index + 1) % huntForms.length];
    const health = Math.floor(a.state.hp * hp[next.id] / hp[shape.id]);
    m.roll = () => 0;
    tick(a, { reload: true });
    checkLife(next, health);
    assert.equal(a.rerolls, huntRules.rerolls - 1);
    const changed = frame(h).state.props.find(p => p.x === 2);
    assert.notEqual(changed.id, alias);
    assert.equal(changed.form, a.form);
    for (let i = 0; i < tickRate; i++) m.step();
    h.body.x = 2;
    fire();
    const hit = m.personal(h.id).huntHit;
    assert.ok(hit.damage > 0);
    assert.equal(hit.damage, health - a.state.hp);
    assert.equal(hit.kills, Number(a.state.status === 'out'));
    assert.equal(h.state.hp, 100 - huntRules.missDamage);
    assert.deepEqual(Object.keys(hit).sort(), ['at', 'damage', 'kills', 'seq']);
    assert.ok(frame(null).events.every(e => e.id !== a.id && e.by !== a.id));
  });
}
