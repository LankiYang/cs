import { distance, eye } from './arena-world.js';

// Short-range interception for objective runners. A nearby melee threat takes
// precedence. A lead of less than switchMargin is not worth changing targets.
// Keep only timing and an ID on the actor, never a reference to a hidden body.
export function intercept(a, targets, world, goal, policy) {
  const { body, now } = a;
  const goalDistance = distance(body, goal);
  const pursuing = a.pursueUntil > now;
  const canChase = goalDistance > policy.commitRange &&
    (pursuing || now >= (a.pursueAfter ?? 0));
  let best, bestScore = Infinity;
  for (const t of targets) {
    if (!world.canIdentify(a, t)) continue;
    const d = distance(body, t.body);
    const melee = d < policy.meleeRange;
    if (!melee && (!canChase || d > policy.pursuitRange ||
        Math.abs(body.y - t.body.y) > 0.4 || distance(t.body, goal) >= goalDistance)) continue;
    const score = d - (a.botTarget === t.id ? policy.switchMargin : 0);
    if (best && (best.melee !== melee ? !melee :
        score > bestScore || (score === bestScore && t.id > best.target.id))) continue;
    if (world.blocked(body, t.body) || !world.clearLine(eye(body), eye(t.body))) continue;
    // An eye ray can pass above a low wall. Never chase through its base.
    if (!melee && !world.clearLine({ ...body, y: body.y + 0.4 }, { ...t.body, y: t.body.y + 0.4 })) continue;
    best = { target: t, melee };
    bestScore = score;
  }
  if (best && !best.melee && !pursuing) {
    // Changing target cannot renew a pursuit and indefinitely delay the goal.
    a.pursueUntil = now + policy.pursuitSeconds;
    a.pursueAfter = a.pursueUntil + policy.recoverySeconds;
  }
  a.botTarget = best?.target.id;
  return best;
}
