import { infectionRoles, infectionRules } from '../shared/infection.js';
import { activateShield, healHealth, immune, shielded, startLife } from './engine/actor-effects.js';
import { resolveCombat } from './engine/combat-events.js';
import { defaultFactions } from './engine/factions.js';
// Isolated simulation. Only the authoritative game loop may enqueue resolved hits.
// Commands are in server order, in seconds since the round was created.
export { infectionRoles, infectionRules };
const R = infectionRules;

const active = (p) => p.status === 'alive';
const finaleSize = (n) => (n < 8 ? 0 : n === 8 ? 1 : n < 15 ? 2 : 3);

// A slot can be a single profile or a mix. Choose at spawn using server-owned data.
export function resolveRoster(catalog, roster) {
  const types = { scout: 'scout', guardian: 'guardian', carrier: 'carrier', alpha: 'alpha' };
  for (const base of Object.keys(roster))
    if (!Object.hasOwn(types, base)) throw new RangeError('Unknown slot ' + base);
  for (const [base, value] of Object.entries({ ...types, ...roster })) {
    const ids = [value].flat();
    if (
      !ids.length ||
      ids.some((id) => typeof id !== 'string' || !Object.hasOwn(catalog, id) || catalog[id].base !== base)
    )
      throw new RangeError('Role mismatch ' + base);
    types[base] = ids;
  }
  return types;
}
export function createInfectionRound({
  ids,
  round,
  seed,
  catalog = infectionRoles,
  roster = {},
  protection = 0,
  factions = defaultFactions,
  onCombat,
}) {
  const types = resolveRoster(catalog, roster);
  const select = (base, index) => types[base][((seed >>> 0) + index) % types[base].length];
  const faction = p => factions.factionOf(p, catalog[p.role]);
  const isHuman = (p) => catalog[p.role].team === 'human';
  if (
    !Array.isArray(ids) ||
    ids.length < 4 ||
    ids.length > 16 ||
    new Set(ids).size !== ids.length ||
    !ids.every((id) => typeof id === 'string' && id.length)
  ) {
    throw new RangeError('Expected 4–16 unique seat IDs');
  }
  if (!Number.isSafeInteger(round) || round < 1 || !Number.isSafeInteger(seed)) {
    throw new RangeError('Missing round or server seed');
  }
  const seats = new Map(
    ids.map((id, index) => {
      const role = select('scout', index),
        initial = catalog[role];
      return [
        id,
        {
          id,
          role,
          status: 'alive',
          hp: initial.hp,
          maxHp: initial.hp,
          life: 1,
          score: 0,
          respawnAt: null,
          disconnectedAt: null,
          shieldUntil: 0,
          readyAt: 0,
          infections: 0,
          level: 1,
          immuneUntil: 0,
        },
      ];
    })
  );
  const players = [...seats.values()];
  const threshold = finaleSize(players.length);
  const deadline = R.warmup + R.duration;
  let phase = 'warmup',
    time = 0,
    winner = null,
    morale = 0,
    serial = 0,
    events = [];
  const emit = (kind, id, by, details) => events.push({ round, seq: ++serial, time, kind, id, by, ...details });
  function change(p, base) {
    const role = select(base, players.indexOf(p)),
      hp = catalog[role].hp;
    p.role = role;
    startLife(p, hp);
  }
  function start() {
    phase = 'active';
    const pool = players.filter(active);
    let state = seed >>> 0;
    for (let i = 0; i < (players.length >= 12 ? 2 : 1) && pool.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const [p] = pool.splice(Math.floor((state / 4294967296) * pool.length), 1);
      change(p, i ? 'carrier' : 'alpha');
      emit('origin', p.id);
    }
  }
  function settle() {
    const humans = players.filter((p) => isHuman(p) && active(p)).length;
    const infected = players.some((p) => !isHuman(p) && p.status !== 'out');
    if (!humans || !infected || time >= deadline) {
      winner = humans ? 'survivors' : infected ? 'infected' : 'draw';
      phase = 'ended';
      emit('result', winner);
    } else if (phase === 'active' && humans <= threshold) {
      phase = 'finale';
      emit('finale');
    }
  }
  function expire(p) {
    Object.assign(p, { hp: 0, status: 'out', respawnAt: null, shieldUntil: 0 });
  }
  function updateTimers() {
    for (const p of players) {
      if (p.status === 'out') continue;
      if (p.disconnectedAt !== null && time >= p.disconnectedAt + R.grace) {
        expire(p);
        emit('left', p.id);
      } else if (p.respawnAt !== null && time >= p.respawnAt) {
        startLife(p, p.maxHp, time + protection);
        p.respawnAt = null;
        p.status = 'alive';
        emit('respawn', p.id);
      }
    }
    if (phase === 'warmup' && time >= R.warmup) start();
  }
  // Claws have no damage or weapon fields in the original round protocol.
  function publishCombat(event, hit) {
    const { kind, id, by, attack, damage, head, weapon } = event;
    if (attack === 'claw') emit(kind, id, by);
    else emit(kind, id, by, kind === 'hit' ? { damage, head, weapon } : { head, weapon });
    onCombat?.(event, hit);
  }
  function infect(attacker, target) {
    change(target, 'carrier');
    attacker.infections++;
    morale = Math.min(morale + 1, R.moraleLimit);
  }
  function apply(a) {
    if (a?.round !== round) return;
    const p = seats.get(a.id);
    if (!p || p.status === 'out') return;
    if (a.type === 'disconnect') {
      p.disconnectedAt ??= time;
      return;
    }
    if (a.type === 'reconnect') {
      p.disconnectedAt = null;
      return;
    }
    if (phase === 'warmup' || !active(p) || p.disconnectedAt !== null || p.life !== a.life) return;
    if (a.type === 'transform' && phase === 'finale' && catalog[p.role].skill === 'transform') {
      change(p, 'guardian');
      emit('transform', p.id);
      return;
    }
    if (a.type === 'shield' && catalog[p.role].skill === 'shield') {
      if (activateShield(p, time, R.shieldDuration, R.shieldCooldown)) emit('shield', p.id);
      return;
    }
    if (a.type === 'attack') {
      p.immuneUntil = 0;
      return;
    }
    if (a.type === 'heal' && !isHuman(p)) {
      healHealth(p, a.amount);
      return;
    }
    const t = seats.get(a.target);
    if (!t || immune(t, time) || factions.relation(faction(p), faction(t)) !== 'hostile') return;
    if (!isHuman(p)) {
      if (a.type !== 'claw') return;
      if (catalog[t.role].gun) {
        if (!resolveCombat(p, t, a, { infect, points: 2, weapon: 'knife' }, publishCombat)) return;
        const upgrade = catalog[p.role].evolution?.[p.level - 1];
        if (upgrade && p.infections >= upgrade[0]) {
          p.level++;
          p.hp += upgrade[1] - p.maxHp;
          p.maxHp = upgrade[1];
          emit('evolve', p.id);
        }
      } else {
        resolveCombat(p, t, a, {
          damage: catalog[p.role].claw[a.heavy ? 1 : 0], points: 2, weapon: 'knife',
        }, publishCombat);
      }
      return;
    }
    const melee = a.type === 'blade';
    if (
      !melee &&
      (a.type !== 'shot' ||
        !catalog[p.role].gun ||
        !Number.isSafeInteger(a.damage) ||
        a.damage < 1 ||
        a.damage > 1000)
    )
      return;
    const damage = melee
      ? catalog[p.role].blade[a.heavy ? 1 : 0]
      : Math.round(a.damage * (1 + morale * R.moraleStep) * (shielded(t, time) ? 0.3 : 1));
    resolveCombat(p, t, a, {
      damage, points: melee ? 3 : 1, respawnAt: melee ? null : time + R.respawn,
      head: !melee && !!a.head, weapon: melee ? 'knife' : a.weapon,
    }, publishCombat);
  }
  function snapshot() {
    return {
      round,
      time,
      phase,
      winner,
      threshold,
      morale,
      deadline,
      seq: serial,
      players: players.map((p) => ({ ...p })),
    };
  }
  function step(now, commands = []) {
    if (!Number.isFinite(now) || now < time || !Array.isArray(commands)) throw new RangeError('Invalid tick');
    if (phase === 'ended') return [];
    events = [];
    // Catch up missed timer boundaries before admitting this tick's hits.
    while (time < now) {
      let next = Math.min(now, deadline);
      if (phase === 'warmup') next = Math.min(next, R.warmup);
      for (const p of players) {
        if (p.status === 'out') continue;
        if (p.respawnAt !== null) next = Math.min(next, p.respawnAt);
        if (p.disconnectedAt !== null) next = Math.min(next, p.disconnectedAt + R.grace);
      }
      time = next;
      updateTimers();
      if (phase !== 'warmup' && (time < now || time >= deadline)) settle();
      if (phase === 'ended') return events;
    }
    for (const cmd of commands) apply(cmd);
    if (phase !== 'warmup') settle();
    return events;
  }
  return { step, snapshot };
}
