import { huntForms, maxSceneProps } from '../../shared/entity-forms.js';
import { MAP } from '../../shared/map-data.js';
import { floorHeight, raycastWorld } from '../../shared/physics.js';
import { navigation } from '../engine/arena-navigation.js';
import { circuit } from './bots.js';

const sites = new WeakMap();
const directions = [{ x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }];
const near = (p, q, r) => (p.x - q.x) ** 2 + (p.z - q.z) ** 2 < r * r;
const ground = { allowSlope: true };
const crossroads = [...circuit,
  { x: 25, y: 2.5, z: -64 }, { x: -39, y: .18, z: -68 }, { x: -2, y: .05, z: -36 },
  // A small row can otherwise seal the two-cell throat behind B or either
  // approach to the long doors, despite clear sightlines at the row itself.
  { x: -52.4, y: .85, z: -77.6 }, { x: -51.6, y: .85, z: -75.2 },
  { x: 16, y: 0, z: -18.4 }, { x: 13.6, y: 0, z: -10.4 },
];
// Keep the main encounter areas stocked even when the street draw
// favours the outskirts. A blocked district yields its quota to the rest.
const districts = [
  { count: 5, inside: p => p.x > 20 && p.z < -60 && p.y > 2 },
  { count: 5, inside: p => p.x < -30 && p.z < -45 },
  { count: 5, inside: p => Math.abs(p.x) < 14 && p.z < -30 && p.z > -39 },
  { count: 2, inside: p => p.x < -30 && p.z >= -40 && p.z < -17 },
];

// Index only reachable streets once per map. Keep the underpass separate
// from the catwalk above it. Slopes and steps too steep in either axis
// for even the narrowest form are poor candidates for floor probes.
function streetIndex(match) {
  const { map } = match;
  if (sites.has(map)) return sites.get(map);
  const nav = match.nav ?? navigation(map);
  const nearest = nav.rawNearest ?? nav.nearest;
  const open = new Set(map.spawns.map(p => nearest(p)).filter(Boolean));
  const cells = new Map();
  for (const node of open) {
    let alongX = false, alongZ = false;
    for (const { b } of node.edges) {
      open.add(b);
      if (Math.abs(b.y - node.y) > .065) continue;
      if (b.x === node.x) alongZ = true;
      if (b.z === node.z) alongX = true;
    }
    if (!alongX || !alongZ) continue;
    const cell = [Math.floor(node.x / 12), Math.floor(node.z / 12), node.y < -1.5].join('/');
    if (!cells.has(cell)) cells.set(cell, []);
    cells.get(cell).push({ node });
  }
  const streets = [...cells.values()];
  const candidates = streets.flat();
  const groups = { streets, districts: districts.map(d => candidates.filter(({ node }) => d.inside(node))) };
  sites.set(map, groups);
  return groups;
}

// A wall, stack or corner on one side, with a clear approach two walkable
// steps out the other side. Only cache probes against immutable map geometry.
function againstWall(p, side) {
  const eye = { x: p.x, y: p.y + .45, z: p.z };
  return raycastWorld(eye, directions[side], 1.65) !== null &&
    raycastWorld(eye, directions[side ^ 1], 2.55) === null;
}

function anchor(node) {
  const x = Math.round(node.x * 100) / 100, z = Math.round(node.z * 100) / 100;
  const y = floorHeight(x, z, node.y + .08, .18);
  if (y === null) return false;
  const p = { x, y, z };
  for (let side = 0; side < directions.length; side++) {
    if (!againstWall(p, side)) continue;
    const { x: dx, z: dz } = directions[side ^ 1];
    const ahead = n => n.edges.find(({ b }) =>
      b.i === n.i + dx && b.j === n.j + dz && Math.abs(b.y - n.y) < .25)?.b;
    const first = ahead(node);
    if (first && ahead(first)) return { ...p, side };
  }
  return false;
}

export function placeScenery(match) {
  if (match.map.key !== 'dust2') return;
  // Independent of shot spread, role assignment and the AI's random stream.
  let seed = (match.seed ^ Math.imul(match.round, 0x9e3779b9)) >>> 0;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  function shuffle(list) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
  // Leave one solid decoy per hider. Stock every disguise equally.
  const copies = Math.floor((maxSceneProps - 6) / huntForms.length);
  const deck = shuffle(Array(copies).fill(huntForms).flat());
  // Include the original spawn pads, even those unsuitable for wide forms.
  const reserved = [...Object.values(MAP.spawns).flat(), ...match.reservedPositions,
    ...Array.from(match.actors.values(), a => a.body)];
  for (const ladder of match.map.ladders) {
    for (const [x,,z] of [ladder.bottom, ladder.top]) reserved.push({ x, z });
  }
  const groups = streetIndex(match);
  const cells = shuffle(groups.streets).map(shuffle);
  const anchors = [];
  function place(p, side) {
    if (reserved.some(q => near(p, q, 2.02)) ||
        crossroads.some(q => Math.abs(p.y - q.y) < 2 && near(p, q, 1.55))) return false;
    // The engine verifies support at nine points and rejects sudden steps.
    const id = match.spawnProp({ ...p, form: deck.at(-1).id }, ground);
    if (!id) return false;
    // A sloping base or centimetre rounding can lift a prop above low cover.
    if (!againstWall(match.sceneProps.items.find(q => q.id === id), side)) {
      match.removeProp(id);
      return false;
    }
    deck.pop();
    return true;
  }
  function draw(cell, count = 1, district) {
    while (deck.length && count > 0 && cell.length) {
      const entry = cell.pop();
      const p = entry.site ??= anchor(entry.node);
      if (!p || anchors.some(q => Math.abs(p.y - q.y) < 2 && near(p, q, 3.6)) || !place(p, p.side)) continue;
      anchors.push(p);
      count--;
      if (random() > (district ? .65 : .42)) continue;
      for (const sign of [-1, 1]) {
        if (!deck.length) break;
        const offset = sign * (.96 + random() * .2);
        const { x, y, z, side } = p;
        const q = { x: side < 2 ? x : x + offset, y, z: side < 2 ? z + offset : z };
        if (!againstWall(q, side) || !place(q, side)) continue;
        if (district?.inside(q)) count--;
      }
    }
  }
  for (const [i, district] of districts.entries()) draw(shuffle(groups.districts[i]), district.count, district);
  // One opportunity per neighbourhood before drawing extras. Adjacent
  // pieces run along the same wall rather than across the street.
  while (deck.length && cells.some(cell => cell.length)) {
    for (const cell of cells) draw(cell);
  }
}
