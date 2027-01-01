import assert from 'node:assert/strict';
import test from 'node:test';
import { loadMap } from '../server/infection/maps.js';
import { cycleDisguise, revealDisguises } from '../server/prophunt/disguise.js';
import { huntBotInput } from '../server/prophunt/bots.js';
import { PropHuntMatch } from '../server/prophunt/match.js';
import { huntForms } from '../shared/entity-forms.js';
import { huntHp, huntRules } from '../shared/prophunt.js';

const map = await loadMap('depot');
function pair(draw = 0) {
  const m = new PropHuntMatch({ map, bots: 0 });
  m.roll = () => draw;
  m.link('1', true);
  m.link('2', true);
  return { m, a: m.actors.get('1') };
}

test('opening draws split evenly and three legal rerolls cover all sizes without repeating a prop', () => {
  const counts = { 25: 0, 50: 0, 100: 0 };
  for (const [i, first] of huntForms.entries()) {
    const { m, a } = pair((i + .5) / huntForms.length);
    assert.equal(a.form, first.id);
    assert.equal(a.state.hp, first.hp);
    counts[a.state.hp]++;
    const draws = [a.form];
    assert.equal(a.rerolls, 3);
    for (const now of [1, 3, 5]) {
      a.state.hp = 1;
      assert.ok(cycleDisguise(m, a, now));
      assert.ok(!draws.includes(a.form));
      assert.notEqual(huntHp[draws.at(-1)], a.state.maxHp);
      assert.equal(a.state.hp, huntHp[a.form]);
      draws.push(a.form);
      assert.equal(a.formReadyAt, now + 2);
      assert.equal(cycleDisguise(m, a, now + 1.99), false);
      assert.equal(a.rerolls, 4 - draws.length);
    }
    assert.equal(new Set(draws.slice(0, 3).map(id => huntHp[id])).size, 3);
    assert.equal(cycleDisguise(m, a, 7), false);
  }
  assert.deepEqual(counts, { 25: 7, 50: 7, 100: 7 });
});

test('a cramped hiding spot only records successful draws and can fall back to the same size', () => {
  const { m, a } = pair();
  const fits = m.fitsForm.bind(m);
  const tried = new Set();
  let allowed = null;
  m.fitsForm = (actor, form) => {
    tried.add(form.id);
    return form.id === allowed && fits(actor, form);
  };
  assert.equal(cycleDisguise(m, a, 1), false);
  assert.equal(tried.size, huntForms.length - 1);
  assert.equal(a.rerolls, 3);
  assert.equal(a.formReadyAt, 0);
  tried.clear();
  allowed = 'basket';
  assert.ok(cycleDisguise(m, a, 1));
  assert.equal(a.form, allowed);
  assert.ok(huntForms.every(f => f.hp === 25 || tried.has(f.id)));
  m.fitsForm = fits;
  assert.ok(cycleDisguise(m, a, 3));
  assert.equal(a.state.maxHp, 100);
  assert.ok(cycleDisguise(m, a, 5));
  assert.equal(a.state.maxHp, 50);
});

test('the same hider keeps draws across disconnect and bot control, then starts fresh on lobby reset', () => {
  const { m, a } = pair();
  m.setBots(1);
  assert.ok(cycleDisguise(m, a, 1));
  const life = a.state.life;
  m.link(a.id, false);
  m.release(a.id);
  assert.ok(a.bot);
  m.link(a.id, true);
  assert.equal(a.state.life, life);
  assert.equal(a.rerolls, 2);
  assert.equal(cycleDisguise(m, a, 2), false);
  assert.ok(cycleDisguise(m, a, 3));
  assert.equal(a.state.maxHp, 50);
  m.setBots(0);
  m.release('2');
  assert.ok(m.lobby);
  assert.ok(a.state.life > life);
  m.link('2', true);
  assert.equal(a.rerolls, 3);
  assert.equal(a.state.maxHp, 25);
  assert.ok(cycleDisguise(m, a, 1));
  assert.equal(a.form, 'oilDrum');
});

function woundedHider(hp) {
  const { m, a } = pair(1.5 / huntForms.length);
  m.state.phase = 'active';
  revealDisguises(m);
  assert.equal(a.state.maxHp, 100);
  a.state.hp = hp;
  function change(id, now, forced = false) {
    const index = form => huntForms.findIndex(f => f.id === form);
    const offset = (index(id) - index(a.form) + huntForms.length) % huntForms.length;
    m.roll = () => (offset - .5) / (huntForms.length - 1);
    assert.ok(cycleDisguise(m, a, now, forced));
    assert.equal(a.form, id);
  }
  return { m, a, change };
}

test('shrinking does not expose a resting bot, but a real hit still starts a retreat', () => {
  const { m, a, change } = woundedHider(100);
  const think = now => huntBotInput(a, { phase: 'active', nav: {}, now, seed: 27 });
  think(60);
  a.hunt.walkAt = 95;
  change('basket', 60.1);
  think(60.1);
  assert.equal(a.state.hp, 25);
  assert.equal(a.hunt.walkAt, 95);
  const h = m.actors.get('2');
  m.resolve(60.2, [{ type: 'shot', round: m.round, id: h.id, life: h.state.life,
    target: a.id, targetLife: a.state.life, damage: 5, weapon: 'm4a1' }]);
  think(60.3);
  assert.equal(a.state.hp, 20);
  assert.ok(a.hunt.fleeing && a.hunt.walkAt < 61);
});

test('search rerolls round wounds down and never refill the budget', () => {
  const { a, change } = woundedHider(39);
  change('acUnit', 31);
  assert.deepEqual([a.state.hp, a.state.maxHp], [19, 50]);
  change('basket', 33);
  assert.deepEqual([a.state.hp, a.state.maxHp], [9, 25]);
  change('acUnit', 35);
  assert.deepEqual([a.state.hp, a.state.maxHp], [18, 50]);
  assert.equal(a.rerolls, 0);
});

test('the one HP minimum survives reconnect without healing through smaller forms', () => {
  for (const hp of [1, 2, 3]) {
    const { m, a, change } = woundedHider(hp);
    change('streetJar', 31);
    assert.deepEqual([a.state.hp, a.state.maxHp], [1, 25]);
    m.link(a.id, false);
    m.link(a.id, true);
    if (hp === 1) {
      change('acUnit', 33);
      assert.deepEqual([a.state.hp, a.state.maxHp], [1, 50]);
    }
    change('oilDrum', 35);
    assert.deepEqual([a.state.hp, a.state.maxHp], [hp, 100]);
  }
});

test('the forced refill clears any previous one HP minimum', () => {
  const { a, change } = woundedHider(1);
  change('streetJar', 31);
  change('acUnit', huntRules.switchAt, true);
  assert.deepEqual([a.state.hp, a.state.maxHp], [50, 50]);
  change('oilDrum', huntRules.switchAt + 2);
  assert.deepEqual([a.state.hp, a.state.maxHp], [100, 100]);
});

test('the forced switch bypasses cooldown, restores HP on success and leaves failed attempts intact', () => {
  const { m, a } = pair();
  m.state.phase = 'active';
  revealDisguises(m);
  const now = huntRules.switchAt;
  a.rerolls = 0;
  a.formReadyAt = now + 1;
  a.state.hp = 1;
  const fits = m.fitsForm.bind(m);
  m.fitsForm = () => false;
  assert.equal(cycleDisguise(m, a, now, true), false);
  assert.equal(a.formReadyAt, now + 1);
  assert.equal(a.state.hp, 1);
  m.fitsForm = (actor, form) => form.id === 'acUnit' && fits(actor, form);
  assert.ok(cycleDisguise(m, a, now, true));
  assert.equal(a.form, 'acUnit');
  assert.equal(a.state.hp, 50);
  assert.equal(a.rerolls, 0);
  assert.equal(a.formReadyAt, now + 2);
});
