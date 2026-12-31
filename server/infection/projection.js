import { projectEntities } from '../engine/entity-views.js';
import { SnapshotBatch } from '../engine/snapshot-batch.js';

// New event kinds are private until their payload has been reviewed. In a
// restricted view never forward trajectories, impact points or spatial audio
// from the canonical stream. Even an unmasked shot can end on a hidden target.
const publicActions = new Set([
  'hit', 'down', 'eliminate', 'infect', 'origin', 'respawn', 'evolve', 'transform',
  'left', 'shield', 'pickup', 'reload', 'swing', 'heavy',
]);

function projectEvents(events, visible, hunt) {
  const result = [];
  for (const { seq, kind, id, by, damage, head, weapon, item, life, shotId, at } of events) {
    if (kind === 'drop' || kind === 'finale' || kind === 'result') {
      result.push({ seq, kind });
    } else if (hunt && kind === 'shot' && visible.has(id)) {
      // Play the visible gun's animation and audio. Never copy an impact or trajectory.
      result.push({ seq, kind, id, life, weapon, shotId });
    } else if (hunt && ((kind === 'bounce' && id === 0) ||
        ((kind === 'throw' || kind === 'blast') && visible.has(id)))) {
      // Only hunters have grenades. The position belongs to the public projectile.
      if (Array.isArray(at) && at.length === 3 && at.every(Number.isFinite))
        result.push({ seq, kind, id, at });
    } else if (publicActions.has(kind) && visible.has(id) && (by == null || visible.has(by))) {
      result.push({ seq, kind, id, by, damage, head, weapon, item });
    }
  }
  return result;
}

// This adapter knows the arena wire schema. The simulation, security observers
// and pose history keep the complete frame. No mutation of an earlier baseline.
export function arenaBatch(current, events, masked, projectiles, concealed = 0) {
  if (!masked?.size) return new SnapshotBatch(current, events);
  const { players, props } = projectEntities(current.players, masked, current.props);
  const visible = new Set(players.map(p => p.id));
  const { type, room, tick, round, time, phase, winner, remaining, morale, drops, pve } = current;
  const grenades = current.grenades.filter((_, index) => visible.has(projectiles[index]?.ownerId));
  const state = {
    type, room, tick, round, time, phase, winner, remaining, morale, drops, grenades, players, props,
  };
  if (current.hunt) {
    const { hunters, hiders } = current.hunt;
    state.hunt = { hunters, hiders, ...(current.hunt.waiting && { waiting: true }) };
    // A seeker cannot compare the static object list with the search frame.
    if (concealed > 0) {
      state.hunt.concealed = Math.ceil(concealed);
      state.props = [];
    } else if (phase === 'warmup' && !players.some(p => p.role === 'hider')) state.props = [];
  }
  if (pve) {
    const { wave, waves, reason, remaining, objective: { x, y, z, hp, maxHp } } = pve;
    state.pve = { wave, waves, reason, remaining, objective: { x, y, z, hp, maxHp } };
  }
  return new SnapshotBatch(state, projectEvents(events, visible, current.hunt));
}
