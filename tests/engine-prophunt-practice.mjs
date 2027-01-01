import assert from 'node:assert/strict';
import test from 'node:test';
import { Color, PlaneGeometry, RepeatWrapping, SRGBColorSpace, Texture } from 'three';
import { createHuntPractice } from '../client/prophunt/practice.js';
import { huntForms } from '../shared/entity-forms.js';

function fixture(t, getAsset, sampler) {
  const previous = globalThis.document;
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  const score = {}, target = {}, hud = { after(node) { this.panel = node; } };
  let rendered = 0;
  const canvas = {
    ...sampler,
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData(image) {
      assert.ok(image.data.some(channel => channel > 0));
      this.output = image.data;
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
  const practice = createHuntPractice(hud, getAsset);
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
  return { hud, score, target, step, answer, practice, canvas, draws: () => rendered };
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

test('borrowed map icons use transformed UVs, flipY and linear tint without mutating shared assets', t => {
  const geometry = new PlaneGeometry(1, 1);
  const { position, uv } = geometry.attributes;
  const before = position.array.slice();
  // A single texel for the entire icon. Texture transforms put it in
  // the right column and flipY selects between the green and red rows.
  for (let i = 0; i < uv.count; i++) uv.setXY(i, .05, .0625);
  const map = new Texture({ width: 2, height: 2 });
  map.repeat.set(16, 16);
  map.offset.set(.9, .25);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.colorSpace = SRGBColorSpace;
  const material = { map, color: new Color(.25, 1, 1) };
  const matrix = map.matrix.clone();
  const lookups = [];
  const sources = [];
  const { step, practice, canvas } = fixture(t, id => {
    lookups.push(id);
    return { geometry, material };
  }, {
    drawImage(image) { sources.push(image); },
    getImageData: () => ({ data: new Uint8ClampedArray([
      0, 0, 255, 255, 0, 128, 0, 255,
      0, 0, 255, 255, 128, 0, 0, 255,
    ]) }),
  });
  let disposed = 0;
  geometry.addEventListener('dispose', () => disposed++);
  map.addEventListener('dispose', () => disposed++);
  const center = () => Array.from(canvas.output.slice((80 * 160 + 80) * 4, (80 * 160 + 81) * 4));
  step({ paused: true });
  assert.equal(lookups.length, 0);
  step();
  assert.equal(new Set(lookups).size, 3);
  assert.ok(lookups.every(id => huntForms.some(form => form.id === id)));
  assert.deepEqual(sources, Array(3).fill(map.image));
  const [r, g, b, a] = center();
  assert.ok(r >= 69 && r < 78, 'expected linear red tint, got ' + r);
  assert.deepEqual([g, b, a], [0, 0, 255]);
  step({ active: false });
  map.flipY = false;
  step({ round: 2 });
  const pixel = center();
  assert.ok(pixel[1] > 128);
  assert.deepEqual([pixel[0], pixel[2], pixel[3]], [0, 0, 255]);
  practice.dispose();
  assert.equal(disposed, 0);
  assert.equal(geometry.boundingBox, null);
  assert.deepEqual(position.array, before);
  assert.deepEqual(map.matrix, matrix);
  assert.equal(map.source.version, 0);
  geometry.dispose();
  map.dispose();
});

test('unreadable map images still show a playable procedural practice round', t => {
  const geometry = new PlaneGeometry(), map = new Texture({ width: 2048, height: 1024 });
  const sizes = [];
  const { step, answer, practice, draws, score } = fixture(t, () => ({ geometry, material: { map } }), {
    drawImage(_image, _x, _y, width, height) { sizes.push([width, height]); },
    getImageData() { throw new Error('Canvas is tainted'); },
  });
  step();
  assert.deepEqual(sizes, Array(3).fill([256, 256]));
  assert.equal(draws(), 3);
  practice.pick(answer());
  assert.equal(score.textContent, '1 分　1 连击');
  practice.dispose();
  geometry.dispose();
  map.dispose();
});

test('a vertex-painted prop supplies its own practice icon without an image', t => {
  const geometry = new PlaneGeometry();
  const rgb = geometry.attributes.normal.clone();
  for (let i = 0; i < rgb.count; i++) rgb.setXYZ(i, 0, 0, .5);
  geometry.setAttribute('color', rgb);
  geometry.deleteAttribute('uv');
  const { step, practice, canvas } = fixture(t, () => ({ geometry, material: { vertexColors: true } }));
  step();
  const [r, g, b, a] = canvas.output.slice((80 * 160 + 80) * 4);
  assert.deepEqual([r, g, a], [0, 0, 255]);
  assert.ok(b > 100);
  practice.dispose();
  geometry.dispose();
});
