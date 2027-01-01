import { huntForms } from './entity-forms.js';
import { EQUIPMENT } from './equipment.js';
import { huntPreset, matchModes } from './match-modes.js';

// Snapshots include hiding time. Switch halfway through search and issue scans by time left.
const { hideSeconds, searchSeconds } = matchModes.modes.prophunt;
const roundEnd = hideSeconds + searchSeconds;
// Only player-facing constants live here. Timers and all action effects are server-owned.
export const huntRules = Object.freeze({
  rerolls: 3, flashSeconds: 3, flashRadius: EQUIPMENT.flashbang.radius, scanRadius: 12, scanSeconds: 5,
  missDamage: huntPreset().missDamage, respawnSeconds: 30, switchAt: hideSeconds + searchSeconds / 2, blindSeconds: 10,
  tauntEvery: 45, callCooldown: 3, flashCooldown: 1,
  scanAt: Object.freeze([roundEnd - 90, roundEnd - 45]),
});
export const huntHp = Object.freeze(Object.fromEntries(huntForms.map(({ id, hp }) => [id, hp])));
