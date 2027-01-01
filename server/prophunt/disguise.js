import { matchModes } from '../../shared/match-modes.js';
import { huntRules } from '../../shared/prophunt.js';
import { clearClone } from './abilities.js';
import { placeScenery } from './dust-scenery.js';
import { useCooldown } from '../engine/actor-effects.js';
import { entityForm, huntForms } from '../../shared/entity-forms.js';
import { createPlayerState, isHullClear, supportedFootY } from '../../shared/physics.js';

const hidden = () => false;
const cooldown = 2;
const sizes = Map.groupBy(huntForms, form => form.hp);
const sizeWeight = huntForms.length / sizes.size;

// Split each size's equal share among its own forms, even if its catalogue grows.
// Keep one roll in catalogue order so existing round seeds still reproduce.
function openingForm(match) {
  let draw = (match.roll?.() ?? 0) * huntForms.length;
  for (const form of huntForms) {
    draw -= sizeWeight / sizes.get(form.hp).length;
    if (draw < 0) return form;
  }
  return huntForms.at(-1);
}

function setFormHealth(a, form, keepWounds = false) {
  // A survival minimum of 1/25 must not turn 1/100 into 4/100 on a return draw.
  const { hp, maxHp } = a.unclampedHealth ?? a.state;
  const remaining = keepWounds ? Math.floor(hp * form.hp / maxHp) : form.hp;
  a.unclampedHealth = remaining === 0 ? { hp, maxHp } : null;
  a.state.hp = Math.max(1, remaining);
  a.state.maxHp = form.hp;
}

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
  const first = openingForm(match);
  const options = { form: first.id, visibleTo: hidden };
  // Tied to the seat's life. Control transfers keep these draws, a new life starts fresh.
  a.hideDraws = [first];
  setFormHealth(a, first);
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

function drawWhileHiding(match, a, current) {
  const history = a.hideDraws ?? [current];
  const seen = new Set(history.map(form => form.hp));
  const unseen = [], other = [], otherUsed = [], same = [], sameUsed = [];
  for (const form of huntForms) {
    if (form === current) continue;
    const used = history.includes(form);
    if (!seen.has(form.hp)) unseen.push(form);
    else if (form.hp !== current.hp) (used ? otherUsed : other).push(form);
    else (used ? sameUsed : same).push(form);
  }
  // Exhaust legal alternatives in each group before repeating a size or item.
  for (const pool of [unseen, other, otherUsed, same, sameUsed]) {
    while (pool.length) {
      const pick = Math.floor((match.roll?.() ?? 0) * pool.length);
      const [next] = pool.splice(pick, 1);
      if (tryForm(match, a, next, hidden)) {
        a.hideDraws = [...history, next];
        return next;
      }
    }
  }
}

function drawForm(match, a, index, phase, forced) {
  if (phase === 'warmup' && !forced) return drawWhileHiding(match, a, huntForms[index]);
  const offset = 1 + Math.floor((match.roll?.() ?? 0) * (huntForms.length - 1));
  const next = huntForms[(index + offset) % huntForms.length];
  const visibleTo = phase === 'warmup' ? hidden : null;
  if (tryForm(match, a, next, visibleTo)) return next;
  if (forced) return huntForms.find(f => f.id !== a.form && f !== next && tryForm(match, a, f, visibleTo));
}

export function cycleDisguise(match, a, now, forced = false) {
  if (a?.state.role !== 'hider' || a.state.status !== 'alive') return false;
  const { phase } = match.state;
  if (phase !== 'warmup' && phase !== 'active') return false;
  if (!forced && a.rerolls === 0) return false;
  const previousReady = a.formReadyAt;
  if (forced) a.formReadyAt = 0;
  const changed = useCooldown(a, 'formReadyAt', now, cooldown, () => {
    const index = huntForms.findIndex(form => form.id === a.form);
    if (index < 0) return false;
    const next = drawForm(match, a, index, phase, forced);
    if (next) {
      if (!forced && Number.isInteger(a.rerolls)) a.rerolls--;
      setFormHealth(a, next, phase === 'active' && !forced);
      clearClone(match, a);
    }
    a.formHintUntil = now + 1.5;
    a.formHint = next ? '已变成' + next.name : '空间不足，移到空处再变形';
    return !!next;
  });
  if (forced && !changed) a.formReadyAt = previousReady;
  return changed;
}
