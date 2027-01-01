import assert from 'node:assert/strict';
import test from 'node:test';
import { createHuntPractice } from '../client/prophunt/practice.js';
import { huntForms } from '../shared/entity-forms.js';

function fixture(t) {
  const previous = globalThis.document;
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  const score = {}, target = {}, hud = { after(node) { this.panel = node; } };
  let rendered = 0;
  const canvas = {
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData(image) {
      assert.ok(image.data.some(channel => channel > 0));
      rendered++;
    },
  };
  globalThis.document = {
    createElement: () => ({
      cards: [], firstChild: {}, lastChild: {},
      getContext: () => canvas,
      querySelector: name => name === '.practice-target' ? target : score,
      setAttribute(name, value) { this[name] = value; },
      replaceChildren() {}, blur() {},
      append(button) { this.cards.push(button); },
      remove() { hud.panel = null; },
    }),
  };
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const practice = createHuntPractice(hud);
  function step(options) {
    now += 1000;
    practice.update({ active: true, round: 1, ...options });
  }
  function answer() {
    const names = hud.panel.cards.map(button => button['aria-label']);
    assert.equal(new Set(names).size, 3);
    assert.ok(names.includes(target.textContent));
    return names.indexOf(target.textContent);
  }
  return { hud, score, target, step, answer, practice, draws: () => rendered };
}

test('hunter training uses actual forms, accepts one answer and never scores a paused or hidden input', t => {
  const { hud, score, target, step, answer, practice, draws } = fixture(t);
  step({ active: false });
  step({ paused: true });
  assert.equal(draws(), 0);
  assert.equal(practice.pick(0), false);
  step({ bindings: ['7', '8', '9'] });
  assert.equal(draws(), 3);
  assert.equal(hud.panel.cards[0].firstChild.textContent, '7');
  const first = target.textContent;
  assert.equal(practice.pick(-1), false);
  assert.equal(practice.pick(answer()), true);
  assert.equal(practice.pick(answer()), true);
  assert.equal(score.textContent, '1 分　1 连击');
  step({ paused: true });
  assert.equal(hud.panel.hidden, true);
  assert.equal(practice.pick(answer()), false);
  step({ touch: true });
  assert.notEqual(target.textContent, first);
  assert.equal(hud.panel.cards[0].firstChild.textContent, '');
  hud.panel.cards[answer()].onclick();
  assert.equal(score.textContent, '3 分　2 连击');
  step();
  const wrong = (answer() + 1) % 3;
  practice.pick(wrong);
  assert.equal(score.textContent, '3 分　0 连击');
  assert.equal(hud.panel.cards[answer()].className, 'correct');
  assert.equal(hud.panel.cards[wrong].className, 'missed');
  step({ round: 2 });
  assert.equal(score.textContent, '0 分　0 连击');
  step({ active: false });
  assert.equal(hud.panel, null);
  assert.equal(practice.pick(0), false);
  step();
  practice.dispose();
  assert.equal(hud.panel, null);
  assert.equal(practice.pick(0), false);
});

test('each disguise preview is drawn at most once per warm-up', t => {
  const { practice, answer, step, draws } = fixture(t);
  for (let i = 0; i < 50; i++) {
    step();
    practice.pick(answer());
  }
  assert.ok(draws() <= huntForms.length);
  practice.dispose();
});
