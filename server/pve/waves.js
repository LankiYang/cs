import { infectionRoles } from '../../shared/infection.js';
import { pyramid } from './pyramid.js';

const fields = new Set(['count', 'hp', 'speed', 'spawnSeconds', 'role', 'lane']);

// Use the same validation for host model registration and direct simulations.
// Waves refer to server catalog entries, never to inline role definitions.
export function resolveWaves(available, roster = {}) {
  if (!roster || typeof roster !== 'object' || Array.isArray(roster) ||
      Object.keys(roster).some(key => key !== 'waves')) throw Error('Invalid PvE roster');
  const { waves = pyramid.waves } = roster;
  if (!Array.isArray(waves) || !waves.length) throw Error('Expected PvE waves');
  if (available.scout?.base !== 'scout') throw Error('Missing defender role');
  const catalog = { scout: available.scout };
  const plan = Array.from(waves, (wave, index) => {
    const { count, hp, speed, spawnSeconds, role = 'carrier', lane } = wave ?? {};
    if (!Number.isSafeInteger(count) || count <= 0 || !Number.isSafeInteger(hp) || hp <= 0 ||
        !Number.isFinite(speed) || speed <= 0 || !Number.isFinite(spawnSeconds) || spawnSeconds <= 0 ||
        (lane !== undefined && (!Number.isInteger(lane) || lane < 0 || lane >= pyramid.lanes.length)) ||
        Object.keys(wave).some(key => !fields.has(key))) throw Error('Invalid PvE wave ' + (index + 1));
    const spec = typeof role === 'string' && Object.hasOwn(available, role) && available[role];
    if (!spec || !/^[a-z][a-z0-9_]+$/.test(role) || !['carrier', 'alpha'].includes(spec.base) ||
        spec.team !== 'infected' || !Array.isArray(spec.claw) || spec.claw.length !== 2 ||
        !spec.claw.every(d => Number.isFinite(d) && d > 0) || spec.gun || spec.blade ||
        (infectionRoles[role] && spec.base !== role))
      throw Error('Invalid attacker role in wave ' + (index + 1));
    catalog[role] = spec;
    return Object.freeze({ count, hp, speed, spawnSeconds, role, lane });
  });
  return { catalog: Object.freeze(catalog), waves: Object.freeze(plan) };
}
