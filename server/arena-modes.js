import { matchModes } from '../shared/match-modes.js';
import { normalizeWinTarget } from '../shared/match-rules.js';
import { InfectionMatch } from './infection/match.js';
import { resolveRoster } from './infection-round.js';
import { PveMatch, defenderCatalog } from './pve/match.js';

// The host chooses the implementation once, before accepting connections.
// Seat IDs remain stable even when a match spawns or removes additional actors.
const modes = new Map([
  ['infection', {
    Match: InfectionMatch,
    roleCatalog(catalog, roster) {
      resolveRoster(catalog, roster);
      return catalog;
    },
    rounds: target => normalizeWinTarget('infection', target),
    seats: match => [...match.actors.keys()],
    canJoin: (match, lastRound) => !lastRound || match.state.phase === 'warmup',
    waitsForRound: match => match.state.phase !== 'warmup',
    release(match, id, kicked) {
      if (match.state.phase === 'warmup' || kicked) {
        match.link(id, true);
        match.actors.get(id).bot = true;
      }
    },
    directory: (match, humans, rounds) => ({ bots: match.actors.size - humans, winTarget: rounds }),
  }],
  ['pve', {
    Match: PveMatch,
    roleCatalog: defenderCatalog,
    mapKey: 'pyramid',
    rounds: () => 1,
    seats: match => match.playerIds,
    canJoin: match => match.joinable,
    // The simulation keeps late arrivals spectating until the next wave.
    waitsForRound: () => false,
    release: (match, id) => match.release(id),
    directory: match => ({ bots: 0, wave: match.wave, waves: match.waves }),
  }],
]);

export function arenaMode(id) {
  if (matchModes.modes[id]?.runtime !== 'arena' || !modes.has(id)) throw Error('Unsupported arena mode');
  return modes.get(id);
}
