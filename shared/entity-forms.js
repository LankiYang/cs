// Bounds in world metres. The origin is the centre of the bottom face.
// Rendering and authoritative hit queries resolve the same trusted identifier.
export const huntForms = Object.freeze([
  Object.freeze({ id: 'templeJar', name: '釉陶罐', width: 0.62, height: 0.86, depth: 0.62 }),
  Object.freeze({ id: 'sunPlinth', name: '日轮石座', width: 0.76, height: 1.04, depth: 0.76 }),
  Object.freeze({ id: 'lotusChest', name: '莲纹宝匣', width: 0.94, height: 0.64, depth: 0.68 }),
]);

const forms = new Map([
  ['crate', Object.freeze({ id: 'crate', width: 0.64, height: 0.8, depth: 0.64 })],
  ...huntForms.map(form => [form.id, form]),
]);

export function entityForm(id) {
  return forms.get(id) ?? null;
}
