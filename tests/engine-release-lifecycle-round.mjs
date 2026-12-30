import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { getEventListeners } from 'node:events';
import { PerspectiveCamera, Scene } from 'three';
import { disposePhysics } from '../shared/physics.js';

// Only replace the interactive controls and bundler-only imports. The round,
// crosshair, HUD, scene, asset jobs and cancellation signals run together.
const hooks = registerHooks({
  load(url, context, next) {
    const substitute = source => ({ format: 'module', shortCircuit: true, source });
    if (url.endsWith('.css') || url.endsWith('?worker&inline')) return substitute('export default null;');
    if (url.endsWith('/arena/input.js'))
      return substitute('export function controls() {return {settings: {}, stop() {}, chat: {dispose() {}}};}');
    if (url.endsWith('/client/shop.js'))
      return substitute('export class WeaponShop {constructor(container) {this.container=container;} dispose(){this.container.removed++;} cancel(){}}');
    return next(url, context);
  },
});
const { createArenaRound } = await import('../client/arena/round.js');
hooks.deregister();

function fixture(t) {
  const byId = new Map();
  const node = () => ({
    ownerDocument: document, style: {}, children: [], removed: 0,
    classList: { remove() {} }, setAttribute() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }),
    get firstElementChild() { return this.children[0]; },
    get childElementCount() { return this.children.length; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    querySelector: node, querySelectorAll: () => [], getContext: () => ({ fillRect() {} }),
    remove() { this.removed++; },
  });
  const element = id => {
    if (!byId.has(id)) byId.set(id, node());
    return byId.get(id);
  };
  const win = new EventTarget();
  const location = new URL('https://room.invalid/play/');
  const document = {
    defaultView: win, baseURI: location.href, getElementById: element,
    querySelector: node, querySelectorAll: () => [], createElement: node, createElementNS: node,
  };
  document.body = node();
  const globals = { location, document, window: win, innerWidth: 640, innerHeight: 480, devicePixelRatio: 1 };
  const originals = Object.getOwnPropertyDescriptors(globalThis);
  t.after(() => {
    for (const key of Object.keys(globals)) {
      if (originals[key]) Object.defineProperty(globalThis, key, originals[key]);
      else delete globalThis[key];
    }
    disposePhysics();
  });
  Object.assign(globalThis, globals);
  const entry = new AbortController(), world = new Scene(), gunCamera = new PerspectiveCamera();
  const audio = { stopAll: t.mock.fn() };
  const round = createArenaRound({
    mode: 'infection', world, camera: new PerspectiveCamera(), gunScene: new Scene(), gunCamera,
    renderer: { capabilities: { maxTextureSize: 2048 }, domElement: node(), shadowMap: {}, setDrawingBufferSize() {} },
    remotePlayers: { clear() {} }, observation: { reset() {} }, prediction: { reset() {} },
    display: { reset() {} }, scope: { update() {} }, audio, music: { stop() {} },
    weapon: 'ak47', roomCode: 'TEST', entry: entry.signal, failMatch: () => entry.abort(),
  });
  const svg = element('crosshair').firstElementChild;
  const config = {
    map: { key: 'test', name: 'test', radar: { rows: ['1'] }, boxes: [[0, 0, 0, 1, 1, 1]], ladders: [] },
    models: {}, catalog: {},
  };
  function assertClosed() {
    assert.equal(round.playing, false);
    assert.equal(round.message({ type: 'welcome' }), false);
    assert.equal(round.updateView(0, 0), false);
    assert.equal(getEventListeners(entry.signal, 'abort').length, 0);
    assert.equal(getEventListeners(win, 'resize').length, 0);
    assert.equal(svg.removed, 1);
    assert.equal(element('buy-menu').removed, 1);
    assert.equal(world.children.length + gunCamera.children.length, 0);
    assert.equal(audio.stopAll.mock.callCount(), 1);
  }
  return { round, entry, config, element, assertClosed };
}

test('disposing during config parsing suppresses a late result without ending the caller session', async t => {
  const { round, entry, config, assertClosed } = fixture(t);
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  const fetcher = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, json() { started.resolve(); return gate.promise; },
  }));
  const ready = round.prepare();
  await started.promise;
  round.dispose();
  gate.resolve(config);
  await ready;
  await round.prepare();
  assert.equal(fetcher.mock.callCount(), 1);
  assert.equal(fetcher.mock.calls[0].arguments[1].signal.aborted, true);
  assert.equal(entry.signal.aborted, false);
  assertClosed();
});

test('a failed map cancels parallel role downloads and leaves the error screen usable', async t => {
  const { round, entry, config, element, assertClosed } = fixture(t);
  delete config.map.boxes;
  const pending = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url.pathname.endsWith('/config')) return Response.json(config);
    if (url.pathname.endsWith('/arena.glb')) return new Response(null, { status: 503 });
    pending.push(signal);
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  await assert.rejects(round.prepare(), /HTTP 503/);
  assert.equal(pending.length, 2);
  assert.ok(pending.every(signal => signal.aborted));
  assert.equal(entry.signal.aborted, false);
  round.stop('加载失败');
  round.dispose();
  assert.equal(element('loading-error-text').textContent, '加载失败');
  assert.equal(typeof element('back-load').onclick, 'function');
  assert.equal(typeof element('retry-load').onclick, 'function');
  assertClosed();
});

test('a repeated prepare shares one scene and parent abort closes it exactly once', async t => {
  const { round, entry, config, assertClosed } = fixture(t);
  const fetcher = t.mock.method(globalThis, 'fetch', async url =>
    url.pathname.endsWith('/config') ? Response.json(config) : new Response(null, { status: 404 }));
  t.mock.method(console, 'warn', () => {});
  await Promise.all([round.prepare(), round.prepare()]);
  assert.equal(fetcher.mock.callCount(), 3);
  assert.equal(round.playing, true);
  assert.equal(getEventListeners(window, 'resize').length, 2);
  entry.abort();
  assertClosed();
  round.dispose();
  assertClosed();
});
