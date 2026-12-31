import test from 'node:test';
import assert from 'node:assert/strict';
import { activateShield, actorState, advanceLevel, applyHitImpulse, canAct } from '../server/engine/actor-effects.js';
import { createInfectionRound } from '../server/infection-round.js';
import { InfectionMatch } from '../server/infection/match.js';
import { cycleDisguise } from '../server/prophunt/disguise.js';
import { huntForms } from '../shared/entity-forms.js';

test('A blocked form change costs nothing and its clock is independent of the shield', () => {
  const state = actorState('1', 'hider', 100);
  const actor = { state, form: huntForms[0].id, formReadyAt: 0 };
  let fits = false, attempts = 0;
  const match = {
    state: { phase: 'warmup' },
    setEntityView() { attempts++; return fits; },
  };
  assert.ok(canAct(state));
  assert.ok(activateShield(state, 3, 4, 24));
  assert.equal(cycleDisguise(match, actor, NaN), false);
  assert.equal(attempts, 0);
  assert.equal(cycleDisguise(match, actor, 3), false);
  const alternatives = huntForms.length - 1;
  assert.equal(attempts, alternatives, 'each other form is checked once when the entire spawn is blocked');
  assert.equal(actor.formReadyAt, 0);
  assert.equal(actor.formHintUntil, 4.5);
  fits = true;
  assert.ok(cycleDisguise(match, actor, 3));
  assert.equal(attempts, alternatives + 1, 'a successful retry stops at the first legal form');
  assert.equal(actor.formReadyAt, 5);
  match.state.phase = 'active';
  assert.equal(cycleDisguise(match, actor, 4.999), false);
  assert.equal(attempts, alternatives + 1, 'no collision checks while on cooldown');
  assert.ok(cycleDisguise(match, actor, 5));
  assert.equal(state.readyAt, 27);
  assert.equal(state.shieldUntil, 7);
  match.state.phase = 'ended';
  assert.equal(cycleDisguise(match, actor, 7), false);
  assert.equal(attempts, alternatives + 2);
});

test('Revival retains the shield cost, only a current-life attack can break immunity', () => {
  const game = createInfectionRound({ ids: ['1','2','3','4'], round: 1, seed: 1, protection: 1.6 });
  game.step(15);
  const players = game.snapshot().players;
  const alpha = players.find(p => p.role === 'alpha');
  const scout = players.find(p => p.role === 'scout');
  const current = () => game.snapshot().players.find(p => p.id === alpha.id);
  const self = (type, actor) => ({ id: actor.id, round: 1, life: actor.life, type });
  const shot = () => ({ ...self('shot', scout), target: alpha.id, targetLife: current().life, damage: 1000 });
  game.step(16, [self('shield', alpha)]);
  game.step(20, Array(7).fill(shot()));
  assert.equal(current().status, 'down');
  game.step(25);
  const revived = current();
  assert.deepEqual([revived.life, revived.immuneUntil, revived.readyAt], [alpha.life + 1, 26.6, 40]);
  assert.deepEqual(game.step(25, [self('attack', alpha), self('shield', revived), shot()]), []);
  assert.equal(current().immuneUntil, 26.6);
  assert.equal(game.step(25, [self('attack', revived), shot()])[0].damage, 1000);
  assert.equal(current().immuneUntil, 0);
  assert.deepEqual(game.step(39.999, [self('shield', revived)]), []);
  assert.deepEqual(game.step(40, [self('shield', revived), shot()]).map(e => [e.kind, e.damage]),
    [['shield', undefined], ['hit', 300]]);
});

test('Regeneration queues after four full seconds on the next six-frame boundary', () => {
  const a = { id: '2', spec: { claw: [1, 2] }, state: actorState('2', 'carrier', 300), lastCombat: 5, body: { vx: .3, vz: 0 } };
  a.state.hp = 123;
  const commands = [];
  const tick = (frames, now) => InfectionMatch.prototype.afterCombat.call({ frames }, a, now,
    (actor, target, type, data) => commands.push([actor.id, target, type, data.amount]));
  tick(270, 9);
  tick(271, 9.01);
  tick(276, 9.2);
  a.body.vx += .0001;
  tick(282, 9.4);
  assert.equal(a.state.hp, 123);
  a.state.hp = 300;
  tick(288, 9.6);
  assert.deepEqual(commands, [['2', null, 'heal', 30], ['2', null, 'heal', 10]]);
});

test('A level preserves wounds, while a stale or lethal impulse cannot slow the next life', () => {
  const state = actorState('1', 'carrier', 200);
  const victim = { state, body: { x: 1, z: 0, vx: 0, vz: 0, grounded: true }, slowUntil: 0, spec: { resist: 0 } };
  const stages = [[2, 300], [4, 500]];
  state.hp -= 32;
  assert.equal(advanceLevel(state, stages, 1), false);
  assert.ok(advanceLevel(state, stages, 4));
  assert.deepEqual([state.life, state.level, state.hp, state.maxHp], [1, 2, 268, 300]);
  const hit = { targetLife: 1, impulse: 1, head: true, from: { x: 0, z: 0 } };
  state.status = 'out';
  applyHitImpulse(victim, hit, null, 10);
  state.life++;
  state.status = 'alive';
  applyHitImpulse(victim, hit, null, 11);
  assert.deepEqual([victim.body.vx, victim.slowUntil], [0, 0]);
  applyHitImpulse(victim, { ...hit, targetLife: 2 }, null, 12, false);
  assert.deepEqual([victim.body.vx, victim.slowUntil], [4.1, 12.17]);
});
