import { TEAM_LOADOUTS, WEAPONS } from './weapons.js';

const tunedArsenals = {
  ak47: [180, 1],
  m4a4: [180, 1],
  p90: [250, 0.85],
  bizon: [320, 0.85],
  m249: [300, 1.15],
  negev: [450, 1.15],
  awp: [35, 2.5],
  nova: [48, 1.8],
  deagle: [56, 0.65],
};
// The arena shop follows the same team weapon catalogue as the normal
// room. Keep the mode's tuned reserve and impulse values where they exist, and
// fill the remaining team weapons from their authored magazine/reserve data.
for (const id of new Set(Object.values(TEAM_LOADOUTS).flatMap((groups) => Object.values(groups).flat()))) {
  if (!tunedArsenals[id] && WEAPONS[id])
    tunedArsenals[id] = [WEAPONS[id].reserve ?? WEAPONS[id].magazine * 3, 1];
}
export const arsenals = Object.freeze(tunedArsenals);
export const arenaPrimaries = Object.freeze(Object.keys(arsenals).filter(id => WEAPONS[id].slot === 1));
export const arenaPrimary = id => arenaPrimaries.includes(id) ? id : 'ak47';

export function arenaShopWeapons(team) {
  const groups = TEAM_LOADOUTS[team] || TEAM_LOADOUTS.T;
  return {
    pistols: [...groups.pistols],
    mid: [...groups.mid],
    rifles: [...groups.rifles],
  };
}
