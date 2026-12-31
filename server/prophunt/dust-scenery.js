import { huntForms } from '../../shared/entity-forms.js';

// Each district has a quota and rows of [x, floor y, z, length = 1, axis = 'x'].
// Rows run along walls, one metre between centres. Heights identify the
// intended level, especially where the catwalk crosses the CT underpass.
// SceneProps still verifies the floor and all four corners for every prop.
const districts = [
  [6, // A site and rear wall
    [30.4,3.27,-77.2,2], [26.8,3.27,-74.6], [27.2,2.45,-65.8],
    [23.6,2.46,-62.2,2], [30.2,2.46,-66.2], [28.4,2.44,-60.8]],
  [6, // B site and tunnel exit
    [-38.6,0.19,-70.8], [-35.8,0,-58.4,3,'z'], [-47,0.01,-48],
    [-50.2,0.03,-47.8], [-39.4,0,-46.2], [-43.2,0.07,-41.4]],
  [5, // Short A and CT underpass
    [19.2,2.44,-69,2], [12.2,2.43,-65.8,2,'z'], [11,2.44,-49.2,2],
    [12.4,2.44,-56.4], [7.2,-3.16,-52.4]],
  [5, // Long A
    [40.4,0,-42.4,2,'z'], [40.2,0.01,-39], [26,0.01,-30.4,2],
    [28.2,0.01,-30.2,3], [41.2,-0.01,-45.2]],
  [5, // Long doors
    [18.4,0.01,-26.4,3], [19,0,-20.8,2], [14,0.04,-27.6,2,'z'], [13.2,0.05,-20.6]],
  [5, // Outside long
    [13.8,0.04,-15.6,3,'z'], [18.4,0.02,-12.4,3,'z'], [16.8,0.03,-7.6],
    [14.2,0.04,-12.2,3,'z']],
  [6, // Mid and catwalk
    [-5.2,0,-35.8,2,'z'], [8,0.01,-34.8,3], [2.8,0,-34.4,3],
    [11,0.02,-37,2], [-5.2,0.01,-33]],
  [5, // Tunnels
    [-45.4,0.82,-17,2], [-39.8,0.82,-17,2], [-48,0.82,-14.4],
    [-30,0.82,-31.8], [-38.2,0.82,-14.4], [-31.8,0.82,-29.8], [-46.2,0.82,-30.8]],
  [5, // B courtyard
    [-37,0.21,-12.2,3], [-33.6,0.21,-10.6,3,'z'], [-40.4,0.21,2.6,3],
    [-32.4,0.21,-3.6,2,'z'], [-45.2,0.21,2.2]],
  [6, // Outside mid and T spawn
    [-32.2,3.26,7.4,3], [-14,3.26,26.6,2], [-40.4,3.26,26.6,2],
    [-6.6,0.01,14.8,2], [4,0.21,5,2], [4,0.21,-4.2,2,'z']],
];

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
  // 54 static props leave room for every hider's decoy.
  const deck = shuffle(Array(6).fill(huntForms).flat());
  const reserved = [...new Set([...match.map.spawns, ...match.reservedPositions])];
  for (const actor of match.actors.values()) reserved.push(actor.body);
  function place(p) {
    if (reserved.some(q => Math.hypot(p.x - q.x, p.z - q.z) < 2.02)) return false;
    if (!match.spawnProp({ ...p, form: deck.at(-1).id })) return false;
    deck.pop();
    return true;
  }
  const spare = [];
  for (const [quota, ...rows] of districts) {
    let remaining = quota;
    for (const [x, y, z, length = 1, axis] of shuffle(rows)) {
      const backwards = random() < 0.5;
      for (let i = 0; i < length; i++) {
        const step = backwards ? length - i - 1 : i;
        const p = { x: x + (axis === 'z' ? 0 : step), y, z: z + (axis === 'z' ? step : 0) };
        if (!remaining) spare.push(p);
        else if (place(p)) remaining--;
      }
    }
  }
  // If all local alternatives are blocked, try unused sites elsewhere.
  if (deck.length) for (const p of shuffle(spare)) {
    place(p);
    if (!deck.length) break;
  }
}
