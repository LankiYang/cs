import test from 'node:test';
import assert from 'node:assert/strict';
import { InfectionMatch } from '../server/infection/match.js';
import { loadMap } from '../server/infection/maps.js';
import { createPlayerState } from '../shared/physics.js';

const map = await loadMap('depot');
const pos = x => createPlayerState({ x, z: 0, y: 0.015 });
function fixture() {
  const match = new InfectionMatch({ map, seed: 197807 });
  const [a, b, c, d] = match.actors.values();
  [a, b, c, d].forEach((actor, i) => { actor.body = pos([0, 1, -2, 2][i]); });
  return { match, a, b, c, d, view: match.botWorlds.forViewer };
}

test('Anonymous obstacles are shared only within an audience and sampled at 5 Hz', () => {
  const { match, a, b, c, d, view } = fixture();
  let permit = true;
  assert.ok(match.setEntityView(b.id, { form: 'crate', visibleTo: x => x !== c && permit }));
  const one = view(a, 1);
  assert.equal(one, view(d, 1));
  assert.equal(one.world.canIdentify(a, b), false);
  assert.equal(one.world.blocked(a.body, d.body), true);
  assert.deepEqual(Object.keys(one.world.items[0]).sort(), ['form', 'id', 'x', 'y', 'z']);
  assert.notEqual(one.world.items[0].id, b.id);
  assert.equal(view(c, 1).world.items.length, 0);
  assert.equal(view(b, 1).world.items.length, 0);
  b.body.z = 1.1;
  assert.equal(view(a, 6), one);
  assert.notEqual(view(a, 7), one);
  permit = false;
  assert.equal(view(a, 8).world.items.length, 0);
  permit = true;
  assert.equal(view(a, 9).world.items.length, 1);
  assert.ok(match.setEntityView(b.id, {}));
  assert.equal(view(a, 10).world.items.length, 0);
  assert.ok(view(a, 10).world.canIdentify(a, b));
});

test('Swapping live disguises invalidates the obstacle cache even at equal count', () => {
  const { match, a, b, c, view } = fixture();
  for (const t of [b, c]) assert.ok(match.setEntityView(t.id, { form: 'crate' }));
  c.state = { ...c.state, status: 'down' };
  assert.equal(view(a, 1).world.items[0].x, 1);
  c.state = { ...c.state, status: 'alive' };
  b.state = { ...b.state, status: 'down' };
  assert.equal(view(a, 2).world.items[0].x, -2);
});

test('Masking and removing a target from foes in the same tick cancels held aim', () => {
  const { match, a, b, c, view } = fixture();
  a.now = 0;
  match.botInput(a, [b, c], view(a, 1));
  assert.equal(a.botTarget, b.id);
  assert.ok(match.setEntityView(b.id, { visibleTo: () => false }));
  a.now = 1 / 30;
  match.botInput(a, [c], view(a, 2));
  assert.equal(a.botTarget, c.id);
});

test('Depot shot events change direction, cease and resume as identities change', () => {
  const match = new InfectionMatch({ map, seed: 197807 });
  const all = [...match.actors.values()];
  for (const actor of all) match.link(actor.id, true);
  for (let i = 0; i < 450; i++) match.step();
  const [b, c] = all.filter(x => x.spec.claw);
  const a = all.find(x => x.kit);
  a.body = pos(0);
  b.body = pos(1.8);
  c.body = pos(-2.3);
  a.bot = true;
  function fire() {
    a.ready = 0;
    const shots = a.shots;
    match.step();
    const event = match.events.filter(e => e.kind === 'shot' && e.id === a.id).at(-1);
    return [a.botTarget, a.shots - shots, a.shots === shots ? 0 : Math.sign(event.end.x - event.origin.x)];
  }
  assert.deepEqual(fire(), [b.id, 1, 1]);
  assert.ok(match.setEntityView(b.id, { visibleTo: () => false }));
  assert.deepEqual(fire(), [c.id, 1, -1]);
  assert.ok(match.setEntityView(c.id, { form: 'crate' }));
  assert.deepEqual(fire(), [undefined, 0, 0]);
  assert.ok(match.setEntityView(b.id, {}));
  assert.deepEqual(fire(), [b.id, 1, 1]);
  assert.ok(match.setEntityView(b.id, { form: 'crate' }));
  assert.deepEqual(fire(), [undefined, 0, 0]);
  assert.ok(match.setEntityView(c.id, {}));
  assert.deepEqual(fire(), [c.id, 1, -1]);
});
