import { huntForms, maxSceneProps } from '../../shared/entity-forms.js';
import { huntPreset } from '../../shared/match-modes.js';
import { MAP } from '../../shared/map-data.js';
import { floorHeight, raycastWorld } from '../../shared/physics.js';
import { navigation } from '../engine/arena-navigation.js';
import { circuit } from './bots.js';

const sites = new WeakMap();
const tiers = Map.groupBy(huntForms, form => form.hp);
const directions = [{ x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }];
const near = (p, q, r) => (p.x - q.x) ** 2 + (p.z - q.z) ** 2 < r * r;
const ground = { allowSlope: true };
const crossroads = [...circuit,
  { x: 25, y: 2.5, z: -64 }, { x: -39, y: .18, z: -68 }, { x: -2, y: .05, z: -36 },
  // A small row can otherwise seal the two-cell throat behind B or either
  // approach to the long doors, despite clear sightlines at the row itself.
  { x: -52.4, y: .85, z: -77.6 }, { x: -51.6, y: .85, z: -75.2 },
  // Keep the narrow ledge beside B's oil drums open to the approach.
  { x: -44.8, y: .83, z: -66.4 },
  { x: 16, y: 0, z: -18.4 }, { x: 13.6, y: 0, z: -10.4 },
  // Two separate items can close both mouths of the alley south of B.
  { x: -44, y: .05, z: -46.4 }, { x: -37.6, y: .05, z: -46.4 },
];
// Keep the main encounter areas stocked even when the street draw
// favours the outskirts. A blocked district yields its quota to the rest.
const districts = [
  { count: 5, inside: p => p.x > 20 && p.z < -60 && p.y > 2 },
  { count: 5, inside: p => p.x < -30 && p.z < -45 },
  { count: 5, inside: p => Math.abs(p.x) < 14 && p.z < -30 && p.z > -39 },
  { count: 2, inside: p => p.x < -30 && p.z >= -40 && p.z < -17 },
  { count: 1, inside: p => p.x > 33 && p.z < -25 },
  { count: 1, inside: p => p.y < -1.5 && p.z < -45 },
  { count: 1, inside: p => p.z > 9 && p.x < 0 },
];

// Approximate centres of existing groups, in world metres. These are hints
// for finding nearby streets, never positions at which to spawn a prop.
const landmarks = [
  { forms: ['grainSack'], centres: [[22, 2.4, -69], [33, 3, -72]] },
  { forms: ['cementBags'], centres: [[-23.8, -1, -63]] },
  { forms: ['basket'], centres: [[9, 2.4, -69], [14, 2.4, -65], [19, 2.4, -62]] },
  { forms: ['oilDrum'], centres: [
    [6, 0, -12], [-5.5, 0, -14], [3.5, .2, -2], [21, 0, -20.5],
    [-46.5, .8, -67.5], [-45, .8, -70.5], [-34.5, 0, -60], [-40, 3.3, 5],
  ] },
  { forms: ['streetJar', 'clayPot'], centres: [[-25, 3.3, 5]] },
  { forms: ['planter'], centres: [[-9.6, 0, 5.5]] },
  { forms: ['marketFruit'], centres: [[-28, 3.3, 5], [19, .2, 10]] },
  { forms: ['trashBag'], centres: [[-37.3, .2, 1.8]] },
  { forms: ['wasteBin'], centres: [[20.5, 0, -28.2]] },
  { forms: ['tireStack'], centres: [[-32.5, 3.3, 6.5], [9.3, 0, 15.8]] },
];
const market = ['streetJar', 'clayPot', 'planter', 'basket', 'marketFruit', 'campCooler', 'parcelStack'];
const cargo = ['oilDrum', 'supplyCrate', 'timberCrate', 'cementBags', 'grainSack', 'cableReel', 'parcelStack'];
const workshop = ['waterTank', 'gasCylinder', 'paintPail', 'cableReel', 'oilDrum', 'tireStack'];
const street = ['acUnit', 'wasteBin', 'trashBag', 'streetHydrant', 'tireStack', 'gasCylinder', 'waterTank'];
function theme(p) {
  if (p.z > 4 || (p.y > 2 && p.x < 20 && p.z < -60)) return market;
  if (p.y < -1.5 || (p.x < -30 && p.z >= -45)) return workshop;
  if (p.z < -60 || (p.x < -30 && p.z < -45)) return cargo;
  return street;
}

function beside(p, centre) {
  // Stop short of the stack itself, but reject a wall between streets.
  const x = centre.x - p.x, z = centre.z - p.z, d = Math.hypot(x, z);
  const eye = { x: p.x, y: p.y + .35, z: p.z };
  return d > .85 && d < 2.85 && raycastWorld(eye, { x, y: 0, z }, d - .8) === null;
}

function alongWall({ x, y, z, side }, offset) {
  return { x: side < 2 ? x : x + offset, y, z: side < 2 ? z + offset : z, side };
}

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
  const groups = {
    streets,
    districts: districts.map(d => candidates.filter(({ node }) => d.inside(node))),
    nearby: landmarks.flatMap(({ forms, centres }) => centres.map(([x, y, z]) => {
      const centre = { x, y, z };
      const entries = candidates.filter(({ node }) => Math.abs(node.y - y) < .55 && near(node, centre, 3));
      return { forms, centre, entries };
    })),
  };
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
  // Leave one solid decoy per hider. Rotate the extra copies within each
  // HP tier before placement, so a blocked landmark cannot skew the mix.
  const count = Math.min((match.preset ?? huntPreset()).scenery, maxSceneProps - 6);
  const perTier = count / tiers.size;
  const deck = shuffle([...tiers.values()].flatMap(forms => {
    const copies = Math.floor(perTier / forms.length);
    const extra = shuffle(forms).slice(0, perTier % forms.length);
    return [...Array(copies).fill(forms).flat(), ...extra];
  }));
  // Include the original spawn pads, even those unsuitable for wide forms.
  const reserved = [...Object.values(MAP.spawns).flat(), ...match.reservedPositions,
    ...Array.from(match.actors.values(), a => a.body)];
  for (const ladder of match.map.ladders) {
    for (const [x,,z] of [ladder.bottom, ladder.top]) reserved.push({ x, z });
  }
  const groups = streetIndex(match);
  const cells = shuffle(groups.streets).map(shuffle);
  const anchors = [];
  function place(p, preferred) {
    if (reserved.some(q => near(p, q, 2.02)) ||
        crossroads.some(q => Math.abs(p.y - q.y) < 2 && near(p, q, 1.55))) return false;
    // A miss (-1) draws the top of the same shuffled deck. Failed
    // placements consume nothing, including the last copy of a form.
    if (!preferred && random() < .55) preferred = theme(p);
    const index = preferred ? deck.findLastIndex(f => preferred.includes(f.id)) : -1;
    const form = deck.at(index).id;
    // The engine verifies support at nine points and rejects sudden steps.
    const id = match.spawnProp({ ...p, form }, ground);
    if (!id) return false;
    // A sloping base or centimetre rounding can lift a prop above low cover.
    if (!againstWall(match.sceneProps.items.find(q => q.id === id), p.side)) {
      match.removeProp(id);
      return false;
    }
    deck.splice(index, 1);
    return form;
  }
  function draw(cell, { count = 1, district, local } = {}) {
    while (deck.length && count > 0 && cell.length) {
      const entry = cell.pop();
      const site = entry.site ??= anchor(entry.node);
      if (!site) continue;
      // Vary even a landmark with only one suitable navigation cell.
      const p = local ? alongWall(site, (random() - .5) * .7) : site;
      if (local && !beside(p, local.centre)) continue;
      if (anchors.some(q => Math.abs(p.y - q.y) < 2 && near(p, q, 3.6))) continue;
      const form = place(p, local?.forms);
      if (!form) continue;
      anchors.push(p);
      count--;
      if (local || random() > (district ? .65 : .42)) continue;
      for (const sign of [-1, 1]) {
        if (!deck.length) break;
        const offset = sign * (.96 + random() * .2);
        const q = alongWall(p, offset);
        const repeat = form !== 'streetHydrant' && random() < .45;
        if (!againstWall(q, q.side) || !place(q, repeat ? [form] : null)) continue;
        if (district?.inside(q)) count--;
      }
    }
  }
  // Rotate the selected landmarks. Allow one match per group and count it
  // towards the district quota so the busy sites don't crowd out the rest.
  for (const local of shuffle(groups.nearby)) {
    if (random() < .55 && deck.some(f => local.forms.includes(f.id))) draw(shuffle(local.entries), { local });
  }
  for (const [i, district] of districts.entries()) {
    const count = district.count - match.sceneProps.items.filter(district.inside).length;
    draw(shuffle(groups.districts[i]), { count, district });
  }
  // One opportunity per neighbourhood before drawing extras. Adjacent
  // pieces run along the same wall rather than across the street.
  while (deck.length && cells.some(cell => cell.length)) {
    for (const cell of cells) draw(cell);
  }
}
