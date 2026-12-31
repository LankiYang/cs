import assert from 'node:assert/strict';
import test from 'node:test';
import { loadMap } from '../server/infection/maps.js';
import { huntBotInput } from '../server/prophunt/bots.js';
import { PropHuntMatch } from '../server/prophunt/match.js';

const map = await loadMap('depot');
const world = { items: [{ id: 'jar', form: 'streetJar', x: 10, y: 0, z: -8 }] };

function fixture(behavior) {
  const match = new PropHuntMatch({ map, behavior });
  match.state.phase = 'active';
  const hunter = match.actors.get('2');
  Object.assign(hunter.body, { x: 10, y: 0, z: 9, yaw: 0, pitch: 0 });
  hunter.now = 0;
  return { match, hunter };
}

test('Hunter scan cadence and stationary inspection range are local to each match', () => {
  const tuned = fixture({ scanSeconds: 0.5, probeRange: 16 });
  const normal = fixture();
  for (const { match, hunter } of [tuned, normal]) match.botInput(hunter, [], { world });
  assert.equal(tuned.hunter.hunt.scanAt, 0.5);
  assert.ok(tuned.hunter.hunt.seen.has('jar'));
  assert.ok(!tuned.hunter.hunt.lock);
  assert.equal(normal.hunter.hunt.scanAt, 0.19);
  assert.equal(normal.hunter.hunt.lock.id, 'jar');
});

test('Direct hunter input retains the original scan interval and 17 m boundary', () => {
  const { hunter } = fixture();
  const think = now => huntBotInput(hunter, { world, now, phase: 'active', seed: 1 });
  hunter.body.z = 9.01;
  think(0);
  assert.ok(!hunter.hunt.lock);
  hunter.body.z = 9;
  think(0.18);
  assert.ok(!hunter.hunt.lock);
  think(0.19);
  assert.equal(hunter.hunt.lock.id, 'jar');
});
