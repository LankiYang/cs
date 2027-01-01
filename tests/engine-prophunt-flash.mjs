import assert from 'node:assert/strict';
import test from 'node:test';
import { entityForm } from '../shared/entity-forms.js';
import { disposePhysics, floorHeight, isHullClear, STAND_HEIGHT } from '../shared/physics.js';
import { disguiseActions } from '../server/prophunt/abilities.js';
import { clearLine, eye } from '../server/engine/arena-world.js';
import { loadDustMap } from '../server/prophunt/dust-map.js';
import { dustTests } from './fixtures/dust-hunt.mjs';

function hunter(z) {
  return { spec: { gun: true }, state: { status: 'alive' }, body: { x: 0, y: 0, z, height: STAND_HEIGHT } };
}

function flash(targets, items = [], form = 'basket', position = {}) {
  const actor = {
    form, body: { x: 0, y: 0, z: 0, height: entityForm(form).height, ...position },
    spec: {}, state: { status: 'alive' }, edges: { flash: true }, flashes: 1, flashReady: 0,
  };
  disguiseActions({ actors: [actor, ...targets], sceneProps: { items } }, actor, 40, true);
  assert.equal(actor.flashes, 0);
  assert.equal(actor.blindUntil, undefined);
  return actor;
}

test('an unobstructed flash lasts three seconds out to 30 m and only affects live hunters', () => {
  const near = hunter(3), mid = hunter(20), edge = hunter(30), far = hunter(30.01);
  const down = hunter(1), ally = hunter(1);
  down.state.status = 'down';
  ally.spec.gun = false;
  flash([near, mid, edge, far, down, ally]);
  for (const target of [near, mid, edge]) assert.equal(target.blindUntil, 43);
  for (const target of [far, down, ally]) assert.equal(target.blindUntil, undefined);
});

test('an exposed rim or side can flash past nearby clutter, but solid cover blocks it', () => {
  const top = hunter(20), side = hunter(20), hidden = hunter(20);
  const low = [{ x: 0, y: 0, z: 1, form: 'basket' }];
  const narrow = [{ x: 0, y: 0, z: 1, form: 'clayPot' }];
  const tall = [{ x: 0, y: 0, z: 1, form: 'timberCrate' }];
  const basket = flash([top], low);
  const ac = flash([side], narrow, 'acUnit');
  flash([hidden], tall);
  assert.equal(clearLine(eye(basket.body), eye(top.body), low), false);
  assert.equal(clearLine(eye(ac.body), eye(side.body), narrow), false);
  assert.equal(top.blindUntil, 43);
  assert.equal(side.blindUntil, 43);
  assert.equal(hidden.blindUntil, undefined);
});

test('Dust II long A allows a 24 m flash while a closer hunter behind the wall is safe', dustTests, t => {
  loadDustMap();
  t.after(disposePhysics);
  function street(x, z) {
    const y = floorHeight(x, z, 1.5, 10);
    assert.notEqual(y, null);
    assert.ok(isHullClear({ x, y, z }));
    return { x, y, z };
  }
  const open = hunter(-50), cover = hunter(-33);
  Object.assign(open.body, street(36, -50));
  Object.assign(cover.body, street(20, -33));
  flash([open, cover], [], 'basket', street(36, -26));
  assert.equal(open.blindUntil, 43);
  assert.equal(cover.blindUntil, undefined);
});
