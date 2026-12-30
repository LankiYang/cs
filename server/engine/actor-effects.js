// Shared initial state for seats and wave enemies. Mode-specific fields
// (revival, progression, disguise) stay with the mode that owns them.
export const actorState = (id, role, hp) => ({
  id, role, hp, maxHp: hp, life: 1, level: 1, score: 0, status: 'alive',
  disconnectedAt: null, shieldUntil: 0, immuneUntil: 0, readyAt: 0,
});

export const canAct = state => state.status === 'alive' && state.disconnectedAt === null;

// Read before consuming input edges. Bots choose each step, while a
// player holding the key through a cooldown must press it again.
export const skillPressed = actor => actor.bot ? actor.input.skill : actor.edges.skill;

// Timers use the authoritative match clock in seconds. An effect ends exactly
// at its deadline. Mode rules decide who can activate it and how damage scales.
export const shielded = (state, now) => state.shieldUntil > now;
export const immune = (state, now) => state.immuneUntil > now;
export const cooldownSeconds = (state, now) => Math.max(0, Math.ceil(state.readyAt - now));

// The mode chooses a server-owned timer. A rejected effect (e.g. a form
// that doesn't fit) may report feedback but must permit an immediate retry.
export function useCooldown(owner, timer, now, seconds, apply) {
  if (!Number.isFinite(now) || now < owner[timer] || !apply()) return false;
  owner[timer] = now + seconds;
  return true;
}

export function activateShield(state, now, duration, cooldown) {
  return useCooldown(state, 'readyAt', now, cooldown, () => {
    state.shieldUntil = now + duration;
    return true;
  });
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

// Determine the next passive healing command without touching HP. The
// command may still lose its turn to an earlier hit or a new life.
export function regenerationAmount(actor, now, frame, rule) {
  const { state, lastCombat, body } = actor;
  if (frame % rule.intervalFrames !== 0 || !(state.hp < state.maxHp && now - lastCombat > rule.delay)) return 0;
  return Math.hypot(body.vx, body.vz) > rule.movingSpeed ? rule.moving : rule.stationary;
}

// Advancement preserves wounds and the current life. One successful
// action can earn at most the next authored level.
export function advanceLevel(state, stages, progress) {
  const next = stages?.[state.level - 1];
  if (!next || !(progress >= next[0])) return false;
  state.level++;
  state.hp += next[1] - state.maxHp;
  state.maxHp = next[1];
  return true;
}

// The same multiplier drives server motion and the owner's prediction packet.
export function speedScale(a, now) {
  const slow = now < a.slowUntil ? a.slow : 1;
  return a.spec.speed * slow * (1 + 0.025 * (a.state.level - 1));
}

// Only the accepted hit may move a surviving body. A queued hit may have
// been followed by death or conversion before the mode publishes it.
export function applyHitImpulse(victim, hit, attacker, now, head = hit.head) {
  if (!hit.impulse || hit.targetLife !== victim.state.life || victim.state.status !== 'alive') return;
  push(victim, hit.from ?? attacker.body, hit.impulse, head, now);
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
