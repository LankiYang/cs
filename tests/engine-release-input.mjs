import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setStoredDeviceType } from '../client/device-profile.js';
import { mountMobileAimSettings, MobileAim } from '../client/mobile-aim.js';

// Exercise the real arena, keyboard, chat, mouse and touch event handlers without
// rendering the video/audio settings or asking a browser to grant pointer lock.
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: '' };
    if (url.endsWith('/client/settings-ui.js')) return { format: 'module', shortCircuit: true, source: `
      export { mountTouchSettings as mountMatchSettings } from './touch-controls.js';
      export function mountSettings() {
        return { element: { hidden: true }, registerTab({ panel }) { document.panel = panel; }, close() {}, dispose() { document.settingsReleased = true; } };
      }
    ` };
    return nextLoad(url, context);
  },
});
const { controls } = await import('../client/arena/input.js');
const { MatchPresentation } = await import('../client/match-presentation.js');
hooks.deregister();

class Surface {
  listeners = new Map();
  children = new Map();
  dataset = {};
  hidden = true;
  firstElementChild = {};
  firstChild = {};
  style = { setProperty() {} };
  classList = { toggle() {}, add() {}, remove() {}, contains() { return false; } };
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
  }
  removeEventListener(type, handler) { this.listeners.get(type)?.delete(handler); }
  emit(type, data = {}) {
    let stopped = false;
    const event = { type, target: this, isTrusted: true, preventDefault() {}, stopPropagation() {},
      stopImmediatePropagation() { stopped = true; }, ...data };
    for (const handler of this.listeners.get(type) || []) {
      handler(event);
      if (stopped) break;
    }
  }
  querySelector(key) {
    if (key === '.pause-card') return null;
    if (!this.children.has(key)) this.children.set(key, new Surface());
    return this.children.get(key);
  }
  querySelectorAll() { return []; }
  append(...nodes) {
    for (const node of nodes) {
      this.children.set('#' + node.id, node);
      node.parent = this;
    }
  }
  getBoundingClientRect() { return { x: 0, y: 0, width: 100, height: 100 }; }
  remove() { this.parent?.children.delete('#' + this.id); }
  replaceChildren() {}
  setAttribute() {}
  after() {}
}

async function match(t, device = 'desktop') {
  const win = new Surface(), doc = new Surface(), body = new Surface();
  const el = id => body.querySelector('#' + id);
  Object.assign(doc, { body, hidden: false, createElement: () => new Surface(), getElementById: el,
    exitPointerLock() { doc.pointerLockElement = null; } });
  Object.assign(win, { document: doc, top: win });
  let input;
  const stop = () => { if (input) { input.stop(); input.chat.dispose(); input = null; } };
  t.after(stop);
  const globals = {
    window: win, document: doc, screen: {}, navigator: { userActivation: { isActive: true } },
    matchMedia: () => new Surface(), innerWidth: 800, innerHeight: 450,
  };
  for (const [key, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => before ? Object.defineProperty(globalThis, key, before) : delete globalThis[key]);
  }
  setStoredDeviceType(device);
  const canvas = el('game-canvas'), sent = [];
  canvas.requestPointerLock = () => { doc.pointerLockElement = canvas; doc.emit('pointerlockchange'); };
  input = controls({
    audio: {}, onMode() {}, toast() {}, unlock() {}, zoomed: () => true,
    buy() { const shop = el('buy-menu'); shop.hidden = !shop.hidden; input.shop(!shop.hidden); },
    send() { sent.push(input.packet(0)); },
  });
  input.start('test');
  input.setRadio(true);
  input.settings.holdToZoom = true;
  input.update({ alive: true, kit: { slot: 0, slots: [{ id: 'awp' }] } });
  el('resume-button').emit('click');
  await new Promise(resolve => setImmediate(resolve));
  const mouse = button => win.emit('mousedown', { target: canvas, button });
  const key = code => win.emit('keydown', { code });
  return { win, doc, input, el, mouse, key, sent, stop };
}

test('final player delta refreshes the result without repeating completion or stealing focus', t => {
  const before = globalThis.document;
  globalThis.document = { baseURI: 'http://localhost/', createElement: () => new Surface() };
  t.after(() => { if (before) globalThis.document = before; else delete globalThis.document; });
  let completed = 0, focused = 0, updates = 0;
  const ui = Object.assign(Object.create(MatchPresentation.prototype), {
    result: new Surface(), element: new Surface(), matchAward: new Surface(),
    swap: new Surface(), roundPanel: new Surface(), onEnd() { completed++; },
  });
  ui.result.querySelector('#match-return-button').focus = () => focused++;
  ui.result.querySelector('.match-winners').replaceChildren = () => updates++;
  const self = { id: 1, teamId: 'A', team: 'CT', kills: 39 };
  const snapshot = { mode: 'deathmatch', players: [self],
    match: { teams: { A: { side: 'CT', score: 40 } }, winnerTeamId: 'A' } };
  ui.showResult(snapshot, self);
  self.kills++;
  ui.showResult(snapshot, self);
  self.x = 20;
  ui.showResult(snapshot, self);
  assert.match(ui.result.querySelector('.match-personal').textContent, /40 击杀/);
  assert.deepEqual([completed, focused, updates], [1, 1, 2]);
});

test('arena blur drops held zoom and fire without losing the lock or changing tap-to-zoom', async t => {
  const { win, doc, input, mouse, key, sent } = await match(t);
  key('KeyW');
  mouse(0);
  mouse(2);
  assert.equal(input.scopeLevel(), 1);
  assert.equal(input.packet(0).fire, true);
  win.emit('blur');
  assert.ok(doc.pointerLockElement);
  assert.equal(sent.at(-1).forward, 0);
  assert.equal(sent.at(-1).fire, false);
  assert.equal(sent.at(-1).alt, false);
  input.settings.holdToZoom = false;
  mouse(2);
  win.emit('blur');
  assert.equal(input.scopeLevel(), 1);
});

test('mouse cancellation in pointer lock releases only the mouse bindings', async t => {
  const { win, input, mouse, key, sent } = await match(t);
  key('KeyW');
  mouse(0);
  mouse(2);
  win.emit('pointercancel', { pointerType: 'mouse' });
  const packet = input.packet(0);
  assert.equal(packet.forward, 1);
  assert.equal(packet.fire, false);
  assert.equal(packet.alt, false);
  assert.deepEqual(sent.at(-1), packet);
});

test('cancelled touch clears held fire and stick even when the browser never delivers pointerup', async t => {
  const { el, input, sent } = await match(t, 'mobile');
  const pad = el('touch-controls');
  const press = (pointerId, dataset) => pad.emit('pointerdown', {
    pointerId, pointerType: 'touch', clientX: 50, clientY: 0,
    target: { closest: () => ({ dataset, hasAttribute: () => false, classList: pad.classList }) },
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    press(1, { touchKind: 'move' });
    press(2, { action: 'fire' });
    assert.equal(input.packet(0).forward, 1);
    assert.equal(input.packet(0).fire, true);
    pad.emit(type, { pointerId: 1 });
    assert.equal(input.packet(0).forward, 0);
    assert.equal(input.packet(0).fire, false);
    assert.equal(sent.at(-1).fire, false);
  }
});

test('touch panels open on a completed tap so WebKit cannot forward the same finger to Resume', async t => {
  const { el, input } = await match(t, 'mobile');
  const pad = el('touch-controls');
  for (const [action, panel] of [['menu', 'pause-menu'], ['buy', 'buy-menu']]) {
    const button = { dataset: { action } };
    const tap = { pointerId: 4, pointerType: 'touch', target: { closest: key => key.startsWith('button') ? button : null },
      preventDefault() { if (this.type === 'pointerdown') assert.fail('WebKit needs an uncancelled tap for click'); } };
    pad.emit('pointerdown', tap);
    pad.emit('pointercancel', tap);
    assert.equal(el(panel).hidden, true);
    pad.emit('pointerdown', tap);
    pad.emit('pointerup', tap);
    assert.equal(el(panel).hidden, true);
    pad.emit('click', { ...tap, pointerType: 'mouse' });
    assert.equal(el(panel).hidden, false);
    assert.equal(input.packet(0).fire, false);
    if (action === 'menu') el('resume-button').emit('click');
  }
});

test('repeated shop, radio and menu transitions leave no held inputs or extra listeners', async t => {
  const { win, doc, key, mouse, input, el, stop } = await match(t);
  const targets = [win, doc, el('game-canvas'), el('resume-button')];
  const count = () => targets.flatMap(node => [...node.listeners.values()]).reduce((n, handlers) => n + handlers.size, 0);
  const before = count();
  for (let i = 0; i < 10; i++) {
    for (const code of ['KeyB', 'KeyU', 'Escape']) {
      mouse(0);
      mouse(2);
      key('KeyW');
      assert.equal(input.packet(0).fire, true);
      assert.equal(input.scopeLevel(), 1);
      key(code);
      if (code === 'KeyB') key('KeyB');
      if (code === 'KeyU') key('Escape');
      if (code === 'Escape') el('resume-button').emit('click');
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(input.packet(0).fire, false);
      assert.equal(input.packet(0).forward, 0);
      assert.equal(input.scopeLevel(), 0);
    }
  }
  assert.equal(count(), before);
  stop();
  assert.equal(count(), 0);
  assert.equal(doc.body.children.has('#mouse-recovery'), false);
  assert.equal(doc.body.children.has('#touch-layout-editor'), false);
  assert.equal(doc.settingsReleased, true);
  assert.equal(el('game-settings').onclick, null);
  assert.equal(el('leave-button').onclick, null);
  assert.equal(el('volume').oninput, null);
  assert.equal(doc.body.children.has('#mouse-outside'), false);
  assert.equal(el('scoreboard').querySelector('.board-heading').children.has('#dismiss-board'), false);
});

test('switching to desktop clears touch toggles with no active fingers', async t => {
  const { el, input } = await match(t, 'mobile');
  const pad = el('touch-controls');
  pad.emit('pointerdown', {
    pointerId: 1, pointerType: 'touch',
    target: { closest: () => ({ dataset: { action: 'crouch' }, hasAttribute: () => true, classList: pad.classList }) },
  });
  pad.emit('pointerup', { pointerId: 1 });
  assert.equal(input.packet(0).crouch, true);
  setStoredDeviceType('desktop');
  assert.equal(input.packet(0).crouch, false);
});

test('device changes stop refreshing disposed touch settings', async t => {
  const { doc, stop } = await match(t);
  const mode = doc.panel.querySelector('#touch-mode');
  setStoredDeviceType('mobile');
  assert.equal(mode.value, 'on');
  stop();
  mode.value = 'disposed';
  setStoredDeviceType('desktop');
  assert.equal(mode.value, 'disposed');
});

test('motion settings keep a single status timer and release it on exit', async t => {
  const active = new Set();
  t.mock.method(globalThis, 'setInterval', fn => { active.add(fn); return fn; });
  t.mock.method(globalThis, 'clearInterval', fn => active.delete(fn));
  const { stop } = await match(t, 'mobile');
  const before = active.size;
  const aim = new MobileAim({ storage: { readJSON: () => ({}) } });
  const ui = { element: new Surface() };
  mountMobileAimSettings(ui, aim);
  mountMobileAimSettings(ui, aim);
  assert.equal(active.size, before + 1);
  aim.dispose();
  assert.equal(active.size, before);
  stop();
  assert.equal(active.size, 0);
});
