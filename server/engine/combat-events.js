import { damageHealth } from './actor-effects.js';

// Only modes admit attacks and choose damage, score and the fate of a victim.
// PvE admits shooters at tick start, so an admitted shooter can already be out.
// Capture both lives before conversion. Only hit debits HP and only the outcome
// earns points. The publishing callback projects these facts onto the mode's wire format.
export function resolveCombat(attacker, target, command, policy, publish) {
  if (target.status !== 'alive' || target.life !== command.targetLife || attacker.life !== command.life) return;
  const { damage, points, respawnAt, infect, weapon, head = false } = policy;
  const credit = {
    round: command.round, by: attacker.id, byLife: attacker.life, id: target.id, life: target.life,
    attack: command.type, weapon, head,
  };
  let outcome;
  if (infect) {
    infect(attacker, target);
    outcome = 'infect';
  } else {
    const actual = damageHealth(target, damage);
    publish({ ...credit, kind: 'hit', damage: actual, points: 0 }, command);
    if (target.hp) return 'hit';
    target.shieldUntil = 0;
    if (respawnAt != null) {
      target.status = 'down';
      target.respawnAt = respawnAt;
      outcome = 'down';
    } else {
      target.status = 'out';
      outcome = 'eliminate';
    }
  }
  attacker.score += points;
  publish({ ...credit, kind: outcome, points });
  return outcome;
}
