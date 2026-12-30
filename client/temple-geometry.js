import { BoxGeometry, Color, CylinderGeometry, Float32BufferAttribute, TorusGeometry } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const gold = 0xe6b663, shadow = 0x58342b, blue = 0x1b4159, glaze = 0x309e9b;
const quarter = Math.PI / 2;

// Normalized dimensions make every outline follow the same base and extents
// as its authoritative hull. All ornament is baked into one indexed mesh.
export function templeGeometry({ id, width, height, depth }) {
  const parts = [];
  function part(geometry, color, x, y, z) {
    const c = new Color(color);
    const colors = new Float32BufferAttribute(new Float32Array(geometry.attributes.position.count * 3), 3);
    for (let i = 0; i < colors.count; i++) colors.setXYZ(i, c.r, c.g, c.b);
    geometry.setAttribute('color', colors);
    parts.push(geometry.translate(x, y, z));
  }
  function box(w, h, d, y, color, x = 0, z = 0, tilt = 0) {
    part(new BoxGeometry(w, h, d).rotateZ(tilt), color, x, y, z);
  }
  function disc(x, y, z, radius, color, side = false) {
    const g = new CylinderGeometry(radius, radius, 0.024, 16);
    part(side ? g.rotateZ(quarter) : g.rotateX(quarter), color, x, y, z);
  }
  if (id === 'templeJar') {
    // Two bronze loop handles, dark mouth, flared lip and painted shoulder.
    const clay = 0xbf623e;
    const rings = [
      [0, .31], [.055, .33, shadow], [.09, .32, gold], [.25, .46, clay],
      [.29, .478, blue], [.32, .488, gold], [.46, .5, clay], [.56, .488, 0xd8824e],
      [.60, .475, gold], [.69, .426, glaze], [.72, .40, blue],
      [.81, .257, clay], [.904, .257, blue], [.93, .305, gold], [1, .305, 0x934731],
    ];
    for (let i = 1; i < rings.length; i++) {
      const [y, r, color] = rings[i], [base, foot] = rings[i - 1];
      part(new CylinderGeometry(r, foot, y - base, 16, 1, i !== 1),
        color, 0, (y + base) / 2, 0);
    }
    part(new CylinderGeometry(.305, .305, .004, 16), 0x391e1a, 0, .996, 0);
    for (const sign of [-1, 1])
      part(new TorusGeometry(.092, .027, 6, 12).scale(1, 1.1, 1), gold, sign * .362, .788, 0);
  } else if (id === 'sunPlinth') {
    // Sandstone cornice, faience inset and four sun reliefs.
    box(1, .09, 1, .045, 0x967250);
    box(.93, .055, .93, .1175, 0xd7b681);
    box(.85, .05, .85, .17, blue);
    box(.78, .58, .78, .485, 0xba9163);
    box(.85, .04, .85, .795, gold);
    box(.91, .085, .91, .8575, glaze);
    box(.96, .035, .96, .9175, blue);
    box(1, .065, 1, .9675, 0xe1bf8d);
    for (const s of [-1, 1]) {
      box(.34, .50, .025, .487, blue, 0, s * .39);
      box(.025, .50, .34, .487, blue, s * .39);
      for (const [radius, offset, color] of [[.129, .408, gold], [.094, .424, 0xcd5630]]) {
        disc(0, .56, s * offset, radius, color);
        disc(s * offset, .56, 0, radius, color, true);
      }
      for (const h of [.32, .37]) {
        box(.24, .022, .022, h, glaze, 0, s * .412);
        box(.022, .022, .24, h, glaze, s * .412);
      }
    }
  } else if (id === 'lotusChest') {
    // Cedar coffer with contrasting lid, gold-edge straps and lotus inlay.
    box(.96, .12, .96, .06, shadow);
    box(.94, .545, .91, .3925, 0x90482f);
    box(.98, .05, .97, .69, gold);
    box(1, .115, 1, .7725, blue);
    box(.94, .12, .93, .89, glaze);
    box(.84, .05, .84, .975, gold);
    for (const s of [-1, 1]) {
      box(.078, .80, .976, .45, blue, s * .34);
      box(.038, .83, .99, .46, gold, s * .34);
      box(.18, .22, .04, .718, gold, 0, s * .478);
      box(.084, .31, .025, .373, gold, 0, s * .465);
      for (const sign of [-1, 1])
        box(.081, .268, .029, .356, glaze, sign * .106, s * .468, -sign * .58);
      box(.31, .04, .033, .207, gold, 0, s * .47);
    }
  } else throw Error('Unknown temple form');
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return geometry.scale(width, height, depth);
}
