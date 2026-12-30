import { readModelGlb, writeModelGlb } from '../model-glb.js';

export function weaponMotion(bytes, id) {
  return createWeaponMotionSlicer(bytes)(id);
}

export function createWeaponMotionSlicer(bytes) {
  const file = readModelGlb(bytes);
  return (id) => sliceMotion(
    bytes,
    file,
    (name) =>
      name.startsWith(id + '/') &&
      /^\w+\/(draw|idle|shoot|shoot2|heavy|reload|reloadEmpty|inspect|throw|throwUnderhand|pullpin|holdHigh|holdMid|holdLow)$/.test(
        name
      )
  );
}

// Slice the project's animation-only, tightly packed float and quantized GLBs once at boot.
// Keep all nodes and original samples. Unrecognized layouts use the full GLB.
export function motionSubset(bytes, include) {
  return sliceMotion(bytes, readModelGlb(bytes), include);
}

function sliceMotion(bytes, file, include) {
  if (!file) return bytes;
  const { doc, data: binary } = file;
  if (
    !Array.isArray(doc.animations) ||
    !Array.isArray(doc.accessors) ||
    doc.meshes ||
    doc.skins ||
    doc.images ||
    doc.extensionsUsed ||
    doc.buffers?.length !== 1 ||
    doc.bufferViews?.length !== 1 ||
    doc.bufferViews[0].byteStride ||
    doc.bufferViews[0].byteOffset
  )
    return bytes;
  const clips = doc.animations.filter((c) => include(c.name));
  if (!clips.length) return bytes;
  const mapping = new Map(),
    parts = [],
    accessors = [];
  let length = 0;
  function retain(index) {
    if (mapping.has(index)) return mapping.get(index);
    const a = doc.accessors[index];
    const components = { SCALAR: 1, VEC3: 3, VEC4: 4 }[a.type];
    const width = a.componentType === 5126 ? 4 : a.componentType === 5122 && a.type === 'VEC4' ? 2 : 0;
    const start = a.byteOffset || 0,
      size = a.count * components * width;
    if (!components || !width || a.sparse || a.bufferView !== 0 || start + size > binary.length) return null;
    const out = accessors.length;
    mapping.set(index, out);
    parts.push(binary.subarray(start, start + size));
    accessors.push({ ...a, byteOffset: length });
    length += size;
    return out;
  }
  // Each slice remaps its own samplers. Never mutate the shared source document.
  const animations = [];
  for (const clip of clips) {
    const samplers = [];
    for (const s of clip.samplers) {
      const input = retain(s.input);
      const output = retain(s.output);
      if (input === null || output === null) return bytes;
      samplers.push({ ...s, input, output });
    }
    animations.push({ ...clip, samplers });
  }
  return writeModelGlb({
    ...doc,
    animations,
    accessors,
    buffers: [{ ...doc.buffers[0], byteLength: length }],
    bufferViews: [{ ...doc.bufferViews[0], byteLength: length }],
  }, parts);
}
