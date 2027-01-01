import assert from 'node:assert/strict';
import test from 'node:test';
import { dustTests } from './fixtures/dust-hunt.mjs';
import { huntForms, maxSceneProps } from '../shared/entity-forms.js';
import { navigation } from '../server/engine/arena-navigation.js';
import { loadDustMap } from '../server/prophunt/dust-map.js';
import { PropHuntMatch } from '../server/prophunt/match.js';

const map = dustTests.skip ? null : loadDustMap();
const nav = map && navigation(map);
const options = { map, nav, shuffleSeats: true };
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function checkStock(items) {
  assert.equal(items.length, 90);
  assert.equal(maxSceneProps - items.length, 6);
  const counts = Map.groupBy(items, p => p.form);
  assert.equal(counts.size, huntForms.length);
  for (const hp of [25, 50, 100]) {
    const tier = huntForms.filter(form => form.hp === hp);
    const copies = tier.map(form => counts.get(form.id)?.length).sort();
    assert.deepEqual(copies, [4, 4, 4, 4, 4, 5, 5], '30 pieces at ' + hp + ' HP');
  }
}

test('Dust II rotates matches near existing scenery and favours local stock across the map', dustTests, () => {
  const layouts = [];
  for (let seed = 0; seed < 16; seed++) for (const round of [1, 2]) {
    const { items } = new PropHuntMatch({ ...options, seed, round }).sceneProps;
    checkStock(items);
    layouts.push(items);
  }
  for (const { id } of huntForms) {
    const counts = new Set(layouts.map(items => items.filter(p => p.form === id).length));
    assert.deepEqual(counts, new Set([4, 5]), 'rotate the extra copies for ' + id);
  }

  // Independent samples on the same floor, including clustered and isolated
  // scenery. A preferred neighbourhood must still offer different hiding spots.
  for (const [x, y, z, ...forms] of [
    [21.8, 2.44, -70.3, 'grainSack'], [14, 2.44, -65, 'basket'],
    [-23.8, -1, -63, 'cementBags'], [-9.6, 0, 5.5, 'planter'],
    [-37.3, .2, 1.8, 'trashBag'], [33, 3, -72, 'grainSack'],
    [-46.2, .82, -67.7, 'oilDrum'], [3.6, .2, -1.7, 'oilDrum'],
    [-25, 3.25, 4.4, 'clayPot', 'streetJar'], [-32.5, 3.24, 6.6, 'tireStack'],
    [19.1, .2, 9.9, 'marketFruit'], [20.3, 0, -29.2, 'wasteBin'],
  ]) {
    const matches = layouts.map(items => items.filter(p =>
      Math.abs(p.y - y) < .6 && distance(p, { x, z }) <= 3 && forms.includes(p.form)));
    const hits = matches.filter(list => list.length).length;
    assert.ok(hits >= 6 && hits < layouts.length, [x, z, hits].join('/'));
    assert.ok(new Set(matches.flat().map(p => [p.x, p.z].join('/'))).size >= 5);
  }

  const paired = layouts.map(items => items.filter(p => items.some(q => q !== p &&
    p.form === q.form && Math.abs(p.y - q.y) < .5 && distance(p, q) < 1.4)).length);
  const average = paired.reduce((sum, n) => sum + n, 0) / layouts.length;
  assert.ok(average > 9 && average < 30, 'keep a mixture of matching rows and loose items');

  const all = layouts.flat();
  function checkArea(inside, forms) {
    const items = all.filter(inside);
    const matching = items.filter(p => forms.includes(p.form));
    assert.ok(matching.length > items.length / 2 && matching.length < items.length * .9, forms.join('/'));
  }
  checkArea(p => p.z > 4,
    ['basket', 'marketFruit', 'streetJar', 'clayPot', 'planter', 'campCooler', 'parcelStack']);
  checkArea(p => (p.x > 20 && p.y > 2 && p.z < -60) || (p.x < -30 && p.z < -45),
    ['timberCrate', 'supplyCrate', 'oilDrum', 'cementBags', 'grainSack', 'parcelStack', 'cableReel']);
  checkArea(p => p.y < -1.5,
    ['gasCylinder', 'oilDrum', 'tireStack', 'waterTank', 'paintPail', 'cableReel']);
  checkArea(p => p.x > 20 && p.y > -1.5 && p.z >= -55 && p.z <= 0,
    ['acUnit', 'streetHydrant', 'wasteBin', 'trashBag', 'waterTank', 'gasCylinder', 'tireStack']);
});

test('reserving a preferred corner sends its stock elsewhere and leaves the B alley open', dustTests, () => {
  const corner = { x: 14, y: 2.44, z: -65 };
  const pads = [corner, ...[[1.7, 0], [-1.7, 0], [0, 1.7], [0, -1.7]].map(([dx, dz]) =>
    ({ x: corner.x + dx, y: corner.y, z: corner.z + dz }))];
  class WithReservedCorner extends PropHuntMatch {
    get reservedPositions() { return [...super.reservedPositions, ...pads]; }
  }
  for (const round of [1, 2]) {
    const m = new WithReservedCorner({ ...options, seed: 22, round });
    checkStock(m.sceneProps.items);
    const baseline = new PropHuntMatch({ ...options, seed: 22, round });
    const forms = m => m.sceneProps.items.map(p => p.form).sort();
    assert.deepEqual(forms(m), forms(baseline));
    assert.ok(m.sceneProps.items.every(p => pads.every(q => distance(p, q) > 2)));
    for (const x of [-44, -37.6]) {
      const entrance = { x, y: .05, z: -46.4 };
      assert.ok(!m.world.blocked(entrance, entrance, .08));
    }
  }
});
