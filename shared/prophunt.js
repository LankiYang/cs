import { huntForms } from './entity-forms.js';
import { EQUIPMENT } from './equipment.js';
import { huntPreset, matchModes } from './match-modes.js';

// Snapshot time starts at the beginning of hiding. Schedule events from hunter release.
const { hideSeconds } = matchModes.modes.prophunt;
// Only player-facing constants live here. Timers and all action effects are server-owned.
export const huntRules = Object.freeze({
  rerolls: 3, flashSeconds: 3, flashRadius: EQUIPMENT.flashbang.radius, scanRadius: 12, scanSeconds: 5,
  missDamage: huntPreset().missDamage, respawnSeconds: 30, switchAt: hideSeconds + 120, blindSeconds: 10,
  tauntEvery: 60, callCooldown: 3, flashCooldown: 1,
  scanAt: Object.freeze([hideSeconds + 180, hideSeconds + 240]),
});
export const huntHp = Object.freeze(Object.fromEntries(huntForms.map(({ id, hp }) => [id, hp])));
