// Bounds in world metres. The origin is the centre of the bottom face.
// Rendering and authoritative hit queries resolve the same trusted identifier.
const forms = new Map([
  ['crate', Object.freeze({ id: 'crate', width: 0.64, height: 0.8, depth: 0.64 })],
]);

export function entityForm(id) {
  return forms.get(id) ?? null;
}
