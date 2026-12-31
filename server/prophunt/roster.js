import { actorState } from '../engine/actor-effects.js';
import { prepareDisguise } from './disguise.js';
import { clearClone } from './abilities.js';

// Keep transport seats stable. During hiding a human takes over a bot before
// growing the playing roster. After release new seats wait for the next round.
export function syncRoster(match) {
  const all = [...match.actors.values()];
  const humans = all.filter(a => !a.bot);
  const wanted = Math.min(all.length, match.botLimit + humans.length);
  const bots = all.filter(a => a.bot).sort((a,b) => Number(a.state.status === 'idle') - Number(b.state.status === 'idle'));
  const active = new Set([...humans, ...bots.slice(0, match.botLimit)]);
  const count = wanted > 1 ? Math.max(1, Math.round(wanted * .3)) : 0;
  const ordered = [...active].sort((a,b) => match.priority.indexOf(a.id) - match.priority.indexOf(b.id));
  const hunters = new Set(ordered.slice(0, count));
  for (const a of all) {
    const role = hunters.has(a) ? 'hunter' : 'hider';
    if (!active.has(a)) {
      if (a.state.status !== 'idle') {
        clearClone(match, a);
        match.entityViews.clear(a);
        a.state.status = 'idle';
      }
      continue;
    }
    if (role === a.state.role && a.state.status !== 'idle') continue;
    clearClone(match, a);
    match.entityViews.clear(a);
    const { life, disconnectedAt } = a.state;
    Object.assign(a.state, actorState(a.id, role, 100), { life: life + 1, disconnectedAt });
    match.reset(a);
    match.relocate(a);
    match.prepareSeat(a);
    if (role === 'hider') prepareDisguise(match, a);
  }
  match.lobby = wanted < 2;
  if (match.lobby) {
    match.frames = match.state.time = 0;
    match.poseHistory.clear();
    for (const a of humans) {
      a.input = {};
      a.edges = {};
      a.formReadyAt = a.formHintUntil = a.stillAt = 0;
      clearClone(match, a);
    }
  }
}
