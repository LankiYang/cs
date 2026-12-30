// Timers use the authoritative match clock in seconds. An effect ends exactly
// at its deadline. Mode rules decide who can activate it and how damage scales.
export const shielded = (state, now) => state.shieldUntil > now;
export const immune = (state, now) => state.immuneUntil > now;
export const cooldownSeconds = (state, now) => Math.max(0, Math.ceil(state.readyAt - now));

export function activateShield(state, now, duration, cooldown) {
  if (now < state.readyAt) return false;
  state.shieldUntil = now + duration;
  state.readyAt = now + cooldown;
  return true;
}

// Life changes cancel protection and restore health but do not refresh a
// spent ability. The caller owns the role, spawn, status and score.
export function startLife(state, maxHp, immuneUntil = 0) {
  state.life++;
  state.hp = state.maxHp = maxHp;
  state.shieldUntil = 0;
  state.immuneUntil = immuneUntil;
}

// Account for actual lost health, never overkill. Kill credit and the choice
// between revival, transformation and elimination belong to the mode.
export function damageHealth(state, amount) {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const lost = Math.min(state.hp, amount);
  state.hp -= lost;
  return lost;
}

export function healHealth(state, amount) {
  if (!Number.isFinite(amount) || amount <= 0 || state.hp <= 0) return;
  state.hp = Math.min(state.maxHp, state.hp + amount);
}

// The same multiplier drives server motion and the owner's prediction packet.
export function speedScale(a, now) {
  const slow = now < a.slowUntil ? a.slow : 1;
  return a.spec.speed * slow * (1 + 0.025 * (a.state.level - 1));
}

export function push(victim, source, force, head, now) {
  const t = victim.body;
  const strength = shielded(victim.state, now) ? 0.2 : 1 - victim.spec.resist;
  const x = t.x - source.x, z = t.z - source.z;
  const inv = 1 / (Math.sqrt(x * x + z * z) || 1);
  const power = force * strength * (t.grounded ? 4.1 : 1.7);
  t.vx += x * inv * power;
  t.vz += z * inv * power;
  const scale = Math.max(1, Math.hypot(t.vx, t.vz) / 9);
  t.vx /= scale;
  t.vz /= scale;
  victim.slowUntil = Math.max(victim.slowUntil, now + (head ? 0.28 : 0.17) * strength);
  victim.slow = 1 - (head ? 0.56 : 0.37) * strength;
}
