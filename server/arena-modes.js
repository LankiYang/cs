import { huntPreset, matchModes } from '../shared/match-modes.js';
import { normalizeWinTarget } from '../shared/match-rules.js';
import { InfectionMatch } from './infection/match.js';
import { resolveRoster } from './infection-round.js';
import { PveMatch, defenderCatalog } from './pve/match.js';
import { PropHuntMatch, huntRoles } from './prophunt/match.js';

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
  ['prophunt', {
    Match: PropHuntMatch,
    botLimit: matchModes.modes.prophunt.botLimit,
    roomOptions: join => ({ hunterDifficulty: huntPreset(join.hunterDifficulty).id }),
    roleCatalog: () => huntRoles,
    nextRound: match => ({
      shuffleSeats: true,
      hunterSide: match?.hunterSide == null ? undefined : 1 - match.hunterSide,
      previousHunters: match?.state.players.filter(p => p.role === 'hunter' && p.status !== 'idle').map(p => p.id),
    }),
    mapKey: 'dust2',
    loadMap: async () => (await import('./prophunt/dust-map.js')).loadDustMap(),
    rounds: () => 2,
    seats: match => [...match.actors.keys()],
    canJoin: (match, lastRound) => !lastRound || match.state.phase === 'warmup',
    waitsForRound: match => match.state.phase !== 'warmup',
    release: (match, id) => match.release(id),
    directory: (match, humans) => ({
      bots: Math.min(match.botLimit, match.playerIds.length - humans),
      hunterDifficulty: match.preset.id,
    }),
    allowStill: (match, actor) => !actor.spec.gun || match.state.phase === 'warmup',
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
