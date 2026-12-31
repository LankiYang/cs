import { matchModes } from '../../shared/match-modes.js';
import { huntHp, huntRules } from '../../shared/prophunt.js';
import { clearClone } from './abilities.js';
import { useCooldown } from '../engine/actor-effects.js';
import { huntForms } from '../../shared/entity-forms.js';
import { createPlayerState, isHullClear } from '../../shared/physics.js';

const hidden = () => false;
const cooldown = 2;

// Ground-level pockets around the column bases and gallery edges. Keep off
// the stairs, ladders, stacked-crate jumps, narrow crossings and spawn pads.
// Each pair is [x, z]. SceneProps validates actual corner support after jitter.
const pyramidPockets = [
  [[-24.9,-25.8], [-19.2,-25.9], [-11.8,-25.4], [-25,-18.1], [-13,-19.3], [-20.1,-16.6]],
  [[-12.2,-30.4], [-7.2,-29.9], [3.4,-29.9], [6.6,-25], [12.7,-25.9], [22.9,-25.2], [19.1,-22.3]],
  [[-7.1,-23.9], [-3.48,-21.95], [1.48,-19.08], [9.94,-19.5], [12.73,-14.6]],
  [[-15.1,-8.9], [-15.1,-4.8], [-10.6,-4.27], [0.72,-4.27], [5.29,-2.4], [12.89,-8.27]],
  [[-14.92,2.7], [-14.47,7.38], [-8.99,7.82], [-6.99,1.34], [1.09,1.42], [3.78,7.69], [12.84,5.4]],
  [[-32.8,-18.32], [-31.32,-16.32], [-35.08,-10.92], [-32.81,-5.77], [-28.43,-3.7], [-33.93,1.52]],
  [[-33.69,4.41], [-28.12,5.78], [-35.65,9.13], [-26.71,9.08], [-34.89,13.89], [-26.34,13.28]],
  [[13.29,19.54], [17.23,15.4], [19.69,15.77], [25.44,15.2], [25.36,24.1], [20.39,24.72], [13.74,24.5]],
  [[-19.97,33.36], [-14.31,31.65], [-9.86,34.4], [-2.16,31.89], [2,34.1], [12.46,35.59]],
  [[-19.89,39.9], [-13.2,40.96], [-9.77,37.8], [-5.18,40.83], [3.79,37.66], [12.46,37.96], [16.65,40.76]],
];

function placeScenery(match) {
  if (match.map.key !== 'pyramid') return;
  // Local sequence, independent from weapon spread and AI. Shuffle the
  // whole selection so the shape of a neighbour gives no clue to its owner.
  let seed = (match.seed ^ Math.imul(match.round, 0x9e3779b9)) >>> 0;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  function shuffle(list) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
  const deck = shuffle(pyramidPockets.flatMap(() => huntForms));
  const reserved = [...match.map.spawns, ...match.reservedPositions, ...Array.from(match.actors.values(), a => a.body)];
  const groups = pyramidPockets.map(shuffle);
  const extra = [];
  for (const group of groups) extra.push(...group.splice(2));
  for (const [cx, cz] of [...groups.flat(), ...shuffle(extra)]) {
    const x = cx + (random() - 0.5) * 0.36, z = cz + (random() - 0.5) * 0.36;
    if (reserved.some(p => Math.hypot(x - p.x, z - p.z) < 2)) continue;
    if (match.spawnProp({ form: deck.at(-1).id, x, y: 0, z })) deck.pop();
    if (!deck.length) break;
  }
}

export function prepareDisguise(match, a) {
  // Some player spawns sit against a stair riser. Prefer a free pad with
  // space for every form, without changing spawn data for other modes.
  const fits = () => huntForms.every(shape =>
    isHullClear(a.body, shape.height, shape) && match.fitsForm(a, shape));
  if (!fits()) {
    const original = a.body;
    for (const spawn of match.map.spawns) {
      a.body = createPlayerState(spawn);
      if (fits()) break;
      a.body = original;
    }
  }
  a.formReadyAt = a.formHintUntil = 0;
  a.formHint = '';
  const options = { form: huntForms[Math.floor((match.roll?.() ?? 0) * huntForms.length)].id, visibleTo: hidden };
  a.state.maxHp = a.state.hp = huntHp[options.form];
  Object.assign(a, { rerolls: huntRules.rerolls, flashes: 1, flashReady: 0, stillAt: 0,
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
    let changed = match.setEntityView(a.id, { form: next.id, visibleTo });
    if (forced && !changed) {
      for (const candidate of huntForms) if (candidate.id !== a.form &&
          match.setEntityView(a.id, { form: candidate.id, visibleTo })) {
        next = candidate;
        changed = true;
        break;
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
