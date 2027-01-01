import assert from 'node:assert/strict';
import test from 'node:test';
import { loadMap } from '../server/infection/maps.js';
import { PropHuntMatch } from '../server/prophunt/match.js';
import { huntRules } from '../shared/prophunt.js';

const map = await loadMap('depot');
const jar = (id, x, z) => ({ id, x, y: 0, z, form: 'streetJar' });

function setup() {
  const match = new PropHuntMatch({ map });
  match.state.phase = 'active';
  const hunters = [...match.actors.values()].filter(a => a.spec.gun);
  for (const a of hunters) Object.assign(a.body, { x: 10, y: 0, z: 9, yaw: 0, pitch: 0 });
  function think(actor, now, ...items) {
    actor.now = now;
    match.botInput(actor, [], { world: { items } });
    actor.body.yaw = actor.input.yaw;
    actor.body.pitch = actor.input.pitch;
    return actor.input;
  }
  return { think, hunters, match };
}

test('Hunters share visual checks only within the current round and recheck motion after respawn', () => {
  const { hunters: [a, b], think, match } = setup();
  const front = jar('anonymous', 10, 3);
  think(a, 1, front);
  assert.ok(think(a, 1.5, front).fire);
  a.shots++;
  a.state.hp -= huntRules.missDamage;
  assert.ok(!think(a, 1.54, front).fire);
  think(b, 2, front);
  assert.ok(!b.hunt.lock);
  const another = setup();
  another.think(another.hunters[0], 2, front);
  assert.ok(another.hunters[0].hunt.lock);
  a.state.life++;
  a.state.hp = 100;
  match.prepareSeat(a);
  think(a, 132, front);
  assert.ok(!a.hunt.lock);
  think(a, 132.2, { ...front, x: 10.25 });
  assert.ok(a.hunt.lock?.moving);
});

test('A wounded hunter conserves health, responds to a coarse call, and still needs line of sight', () => {
  const { hunters: [a], think } = setup();
  a.state.hp = 30;
  const distant = jar('far', 10, 0), nearby = jar('near', 12, 5);
  think(a, 1, nearby, distant);
  assert.ok(!a.hunt.lock);
  a.calls = [{ at: 1.2, x: 12, z: 4 }];
  think(a, 1.25, nearby, distant);
  assert.equal(a.hunt.lock?.id, 'near');
  // A prop in front now fully covers the candidate. The call does not
  // authorize blind fire, and a rear prop cannot be acquired either.
  assert.ok(!think(a, 1.7, jar('cover', 11.6, 5.8), nearby, distant).fire);
  assert.ok(!think(a, 2.3, jar('rear', 10, 12)).fire);
  assert.ok(!a.hunt.lock);
});

test('Movement extrapolation never uses a zero-duration sample', () => {
  const { hunters: [a, b], think } = setup();
  const front = jar('sample', 10, 3);
  think(a, 1, front);
  a.shots++;
  a.state.hp -= huntRules.missDamage;
  think(a, 1.2, front);
  const input = think(b, 1.2, { ...front, x: 10.3 });
  assert.ok(b.hunt.lock?.moving);
  assert.equal(input.yaw, Math.atan2(10 - 10.3, 6));
});
