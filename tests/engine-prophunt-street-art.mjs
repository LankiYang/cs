import assert from 'node:assert/strict';
import test from 'node:test';
import { streetGeometry, streetTexture } from '../client/street-geometry.js';
import { huntForms } from '../shared/entity-forms.js';

test('street finishes regenerate identically after disposal and use one mipmapped 128px image', () => {
  const original = streetTexture();
  original.dispose();
  const restored = streetTexture();
  assert.equal(restored.image.width, 128);
  assert.equal(restored.image.height, 128);
  assert.equal(restored.generateMipmaps, true);
  assert.deepEqual(restored.image.data, original.image.data);
  restored.dispose();
});

test('every prop triangle stays inside one finish with a filtering margin', () => {
  const strips = [[0, 48], [48, 80], [80, 112], [112, 128]];
  const accent = { oilDrum: 1, basket: 2, tireStack: 3 };
  for (const form of huntForms) {
    const { id } = form;
    const mesh = streetGeometry(form);
    const { uv, normal, color } = mesh.attributes;
    const used = new Set();
    assert.ok(color.array.every(Number.isFinite) && uv.array.every(Number.isFinite), id);
    for (let i = 0; i < normal.count; i++) {
      const length = Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i));
      assert.ok(Math.abs(1 - length) < 1e-5, id);
    }
    for (let i = 0; i < mesh.index.count; i += 3) {
      const rows = [0, 1, 2].map(k => uv.getY(mesh.index.getX(i + k)) * 128);
      const band = strips.findIndex(([lo, hi]) => rows.every(y => y > lo + 1 && y < hi - 1));
      assert.notEqual(band, -1, id);
      used.add(band);
    }
    assert.deepEqual(used, new Set([0, accent[id] ?? 0]), id);
    mesh.dispose();
  }
});
