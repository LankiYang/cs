import test from 'node:test';
import assert from 'node:assert/strict';
import { GameControls } from '../client/controls.js';
import { fpsInput, scopeGesture, spectatorAction } from '../client/engine/fps-input.js';
import { ShotPrediction, shotKick } from '../client/shot-prediction.js';
import { getWeapon } from '../shared/weapons.js';

test('keyboard and touch share a frame while movement, combat and use remain separately gated', () => {
  const keys = new GameControls({ target: null, storage: null });
  keys.handlers.keydown({ code: 'KeyW' });
  for (const key of ['jump', 'left', 'fire', 'altFire', 'interact', 'reload']) keys.setVirtual(key, true);
  const sample = options => fpsInput(keys, { axes: { forward: 0.6, right: 0.3 } }, {
    yaw: 1, pitch: 1.45, recoil: 0.06, moving: true, combat: true, equipment: true, ...options,
  });
  assert.deepEqual(sample({ combat: false }), {
    yaw: 1, pitch: 1.48, forward: 1, right: -0.7, jump: true, crouch: false, walk: false,
    fire: false, fire2: false, reload: false, interact: true,
  });
  assert.deepEqual(sample({ moving: false, equipment: false, secondary: false }), {
    yaw: 1, pitch: 1.48, forward: 0, right: 0, jump: false, crouch: false, walk: false,
    fire: true, fire2: false, reload: true, interact: false,
  });
  keys.clear();
  assert.equal(sample().fire, false);
  const buffered = sample({ primary: true, pendingAlt: true });
  assert.equal(buffered.fire, true);
  assert.equal(buffered.fire2, true);
  assert.equal(sample({ secondary: false, pendingAlt: true }).fire2, false);
  keys.destroy();
});

test('spectator cycling swallows releases and cannot trigger a shot', () => {
  const moves = [];
  const cycle = direction => moves.push(direction);
  for (const action of ['fire', 'altFire']) {
    assert.equal(spectatorAction(action, true, cycle), true);
    assert.equal(spectatorAction(action, false, cycle), true);
  }
  assert.equal(spectatorAction('interact', true, cycle), false);
  assert.deepEqual(moves, [1, -1]);
});

test('physical hold returns to zero on release, drag and touch cycle on press only', () => {
  const gesture = (source, pressed, level = 1) => scopeGesture(getWeapon('awp'), level, true, source, pressed);
  assert.equal(scopeGesture(getWeapon('ak47'), 0, true, 'Mouse2', true), null);
  assert.deepEqual(gesture('Mouse2', true, 0), { hold: true, level: 1 });
  assert.deepEqual(gesture('Mouse2', false), { hold: true, level: 0 });
  for (const source of ['Virtual:scope:altFire', 'drag-tap']) {
    assert.deepEqual(gesture(source, true), { hold: false, level: 2 });
    assert.deepEqual(gesture(source, false, 2), { hold: false, level: 2 });
    assert.deepEqual(gesture(source, true, 2), { hold: false, level: 0 });
  }
});

test('server cadence consumes a blocked press, numbered commands retry it until dispatch', () => {
  const weapon = getWeapon('ak47');
  for (const serverCadence of [false, true]) {
    const p = new ShotPrediction({ serverCadence });
    for (const gate of ['switching', 'locked', 'reloading']) {
      p.reset();
      assert.equal(p.triggerReady(true, weapon.automatic), true);
      assert.equal(p.weaponReady(weapon, { ammo: 2, [gate]: true }), false);
      assert.equal(p.triggerReady(true, weapon.automatic), !serverCadence);
      assert.equal(p.triggerReady(false), false);
      assert.equal(p.triggerReady(true), true);
      p.reserve(1, 0, weapon.id);
      assert.equal(p.weaponReady(weapon, { ammo: 1 }), false);
      assert.equal(p.weaponReady(weapon, { ammo: 2 }), !serverCadence);
      p.reconcile({ shotAck: 1 });
      assert.equal(p.weaponReady(weapon, { ammo: 1 }), true);
      assert.equal(p.triggerReady(true, weapon.automatic), !serverCadence);
    }
  }
});

test('a chambered shell interrupts reload before local audio and predicts one reservation', () => {
  const weapon = getWeapon('nova');
  for (const serverCadence of [false, true]) {
    const p = new ShotPrediction({ serverCadence }), log = [];
    const audio = {
      cancelReload: () => log.push('cancel'),
      localShot: (id, sound) => log.push([id, sound.team]),
    };
    assert.equal(p.weaponReady(weapon, { ammo: 0, reloading: true }), false);
    assert.equal(p.weaponReady(weapon, { ammo: 1, reloading: true }), true);
    const interrupted = p.predict(11, 100, weapon, {
      audio, reloading: true, sound: { team: 'CT' },
      animate: serverCadence ? id => log.push(id) : undefined,
    });
    assert.equal(interrupted, true);
    assert.deepEqual(log, [...(serverCadence ? ['nova'] : []), 'cancel', ['nova', 'CT']]);
    assert.deepEqual(p.pending, [{ id: 11, at: 100, weapon: 'nova' }]);
    assert.deepEqual(shotKick(weapon, 0.095, 1.47), { recoil: 0.10, pitch: 1.48 });
  }
});

test('melee predicts feedback with no ammunition reservation', () => {
  const p = new ShotPrediction();
  const swings = [];
  const knife = getWeapon('knife');
  assert.equal(p.weaponReady(knife, { ammo: 0, melee: true }), true);
  p.predict(1, 0, knife, {
    melee: true, sound: { heavy: true }, audio: { localShot: (weapon, { heavy }) => swings.push([weapon, heavy]) },
  });
  assert.deepEqual(swings, [['knife', true]]);
  assert.equal(p.triggered, true);
  assert.equal(p.pending.length, 0);
});

test('numbered fire acknowledges before events and replays only later burst shots', () => {
  const p = new ShotPrediction();
  p.reserve(41, 10, 'pistol');
  p.reconcile({ shotAck: 41 });
  for (const index of [undefined, 0, 1, 2, 3]) {
    assert.equal(p.predicted({ shotId: 41, weapon: 'pistol', burstIndex: index }), !(index > 1));
  }
});

test('server cadence matches weapon and input sequence before ack and plays subsequent held shots', () => {
  const p = new ShotPrediction({ serverCadence: true });
  p.reserve(9, 100, 'ak47');
  const shot = { shotId: 9, weapon: 'ak47' };
  assert.equal(p.predicted({ ...shot, shotId: 10 }), false);
  assert.equal(p.predicted({ ...shot, weapon: 'awp' }), false);
  assert.equal(p.predicted(shot), true);
  p.reconcile({ shotAck: 9 });
  assert.equal(p.predicted(shot), false);
  assert.equal(p.triggerReady(true, true), false);
});

test('ack takes precedence over ammo changes and legacy fallback respects life and weapon boundaries', () => {
  const before = { alive: true, ammo: 5, weapon: 'ak47' };
  const remaining = patch => {
    const p = new ShotPrediction();
    for (const id of [1, 2]) p.reserve(id, 10, 'ak47');
    p.reconcile({ ...before, ...patch }, before);
    return p.pending.map(r => r.id);
  };
  assert.deepEqual(remaining({ ammo: 3, shotAck: 1 }), [2]);
  assert.deepEqual(remaining({ ammo: 6, shotAck: 0 }), [1, 2]);
  assert.deepEqual(remaining({ ammo: 4 }), [2]);
  assert.deepEqual(remaining({ ammo: 6 }), []);
  assert.deepEqual(remaining({ weapon: 'pistol', shotAck: 1 }), []);
  assert.deepEqual(remaining({ alive: false, shotAck: 1 }), []);
});

test('reservation lifetime clamps ping compensation and expires at the exact boundary', () => {
  for (const [ping, lifetime] of [[0, 1500], [500, 2000], [2000, 4000]]) {
    const p = new ShotPrediction();
    p.reserve(1, 20, 'awp');
    p.expire(19 + lifetime, ping);
    assert.equal(p.pending.length, 1);
    p.expire(20 + lifetime, ping);
    assert.equal(p.pending.length, 0);
  }
});
