import { huntForms } from './entity-forms.js';

// Only player-facing constants live here. Timers and all action effects are server-owned.
export const huntRules = Object.freeze({
  rerolls: 3, flashSeconds: 3, flashRadius: 12, scanRadius: 12, scanSeconds: 5,
  missDamage: 3, respawnSeconds: 30, switchAt: 180, blindSeconds: 10,
  autoFreeze: 3, tauntEvery: 60, callCooldown: 3, flashCooldown: 1, scanAt: Object.freeze([240, 300]),
});
export const huntHp = Object.freeze(Object.fromEntries(huntForms.map(({ id, hp }) => [id, hp])));
