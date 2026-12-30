import test from 'node:test';
import assert from 'node:assert/strict';
import { WeaponShop } from '../client/shop.js';

test('reusing a shop panel after teardown sends exactly one request and clears the old order', () => {
  const panel = new EventTarget();
  panel.querySelectorAll = () => [];
  const parts = new Map();
  panel.querySelector = selector => {
    if (!parts.has(selector)) parts.set(selector, new EventTarget());
    return parts.get(selector);
  };
  panel.matches = () => false;
  panel.closest = selector => selector === '[data-buy]' ? { dataset: { buy: 'ak47' } } : null;
  const calls = [];
  const mount = id => new WeaponShop(panel, {
    buy: gun => calls.push([id, gun]),
    close: () => calls.push([id, 'close']),
    request: gun => calls.push([id, 'request', gun]),
  });
  const click = () => panel.dispatchEvent(new Event('click'));
  const first = mount(1);
  click();
  assert.equal(first.queue.pending.length, 1);
  first.dispose();
  assert.equal(first.queue.pending.length, 0);
  assert.equal(first.queue.timer, null);
  const second = mount(2);
  first.dispose();
  first.result({ ok: false, message: 'old order' });
  assert.notEqual(panel.querySelector('#shop-result').textContent, 'old order');
  panel.querySelector('#request-weapon').value = 'p90';
  panel.querySelector('#request-weapon-button').dispatchEvent(new Event('click'));
  panel.querySelector('#close-buy').dispatchEvent(new Event('click'));
  panel.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Digit4' }));
  assert.equal(first.category, null);
  assert.equal(second.category, 'rifles');
  click();
  second.dispose();
  click();
  assert.deepEqual(calls, [[1, 'ak47'], [2, 'request', 'p90'], [2, 'close'], [2, 'ak47']]);
});
