import { matchModes } from '../../shared/match-modes.js';
import { huntHp, huntRules } from '../../shared/prophunt.js';
import { clearClone } from './abilities.js';
import { placeScenery } from './dust-scenery.js';
import { useCooldown } from '../engine/actor-effects.js';
import { entityForm, huntForms } from '../../shared/entity-forms.js';
import { createPlayerState, isHullClear, supportedFootY } from '../../shared/physics.js';

const hidden = () => false;
const cooldown = 2;

export function prepareDisguise(match, a) {
  // Some player spawns sit against a stair riser. Prefer a free pad with
  // space for every form, without changing spawn data for other modes.
  const fits = () => huntForms.every(shape =>
    isHullClear(a.body, shape.height, shape) && match.fitsForm(a, shape));
  if (!fits()) {
    const original = a.body;
    for (const spawn of match.pads?.hider ?? match.map.spawns) {
      a.body = createPlayerState(spawn);
      if (fits()) break;
      a.body = original;
    }
  }
  a.formReadyAt = a.formHintUntil = 0;
  a.formHint = '';
  const options = { form: huntForms[Math.floor((match.roll?.() ?? 0) * huntForms.length)].id, visibleTo: hidden };
  a.state.maxHp = a.state.hp = huntHp[options.form];
  Object.assign(a, { rerolls: huntRules.rerolls, flashes: 1, flashReady: 0,
    nextCall: huntRules.tauntEvery + matchModes.modes.prophunt.hideSeconds, callReady: 0 });
  if (!match.setEntityView(a.id, options)) {
    match.relocate(a);
    if (!match.setEntityView(a.id, options)) throw Error('No valid disguise spawn');
  }
}

export function setupDisguises(match) {
  for (const a of match.actors.values()) {
    if (a.state.role !== 'hider' || a.state.status !== 'alive') continue;
    prepareDisguise(match, a);
  }
  placeScenery(match);
}

export function revealDisguises(match) {
  for (const a of match.actors.values()) {
    if (a.state.role === 'hider' && a.state.status === 'alive' && a.form)
      match.setEntityView(a.id, { form: a.form });
  }
}

function tryForm(match, a, form, visibleTo) {
  const options = { form: form.id, visibleTo };
  if (match.setEntityView(a.id, options)) return true;
  // An uneven street may require a few millimetres of vertical clearance
  // for a wider base. Never nudge through a wall, a ceiling or another prop.
  const b = a.body;
  if (a.anchored || !b?.grounded || !match.fitsForm(a, form) || isHullClear(b, form.height, form)) return false;
  const foot = supportedFootY(b, form.height, form, .04);
  if (foot === null || foot <= b.y || !isHullClear({ ...b, y: foot }, b.height, entityForm(a.form))) return false;
  const before = b.y;
  b.y = foot;
  if (match.setEntityView(a.id, options)) return true;
  b.y = before;
  return false;
}

export function cycleDisguise(match, a, now, forced = false) {
  if (a?.state.role !== 'hider' || a.state.status !== 'alive') return false;
  const { phase } = match.state;
  if (phase !== 'warmup' && phase !== 'active') return false;
  if (!forced && a.rerolls === 0) return false;
  if (forced) a.formReadyAt = 0;
  return useCooldown(a, 'formReadyAt', now, cooldown, () => {
    const index = huntForms.findIndex(form => form.id === a.form);
    if (index < 0) return false;
    const offset = 1 + Math.floor((match.roll?.() ?? 0) * (huntForms.length - 1));
    let next = huntForms[(index + offset) % huntForms.length];
    const visibleTo = phase === 'warmup' ? hidden : null;
    let changed = tryForm(match, a, next, visibleTo);
    if (!changed && (forced || phase === 'warmup')) {
      // A passing teammate can block a single wide prop at spawn. Draw
      // without replacement and validate every candidate at the same feet.
      const remaining = huntForms.filter(f => f.id !== a.form && f !== next);
      while (remaining.length && !changed) {
        const pick = forced ? 0 : Math.floor((match.roll?.() ?? 0) * remaining.length);
        next = remaining.splice(pick, 1)[0];
        changed = tryForm(match, a, next, visibleTo);
      }
    }
    if (changed) {
      if (!forced && Number.isInteger(a.rerolls)) a.rerolls--;
      a.state.maxHp = a.state.hp = huntHp[next.id];
      clearClone(match, a);
    }
    a.formHintUntil = now + 1.5;
    a.formHint = changed ? '已变成' + next.name : '空间不足，移到空处再变形';
    return changed;
  });
}
