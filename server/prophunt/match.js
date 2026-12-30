import { ArenaMatch, live } from '../engine/arena-match.js';
import { loadout } from '../engine/arena-combat.js';
import { resolveCombat } from '../engine/combat-events.js';
import { push } from '../engine/actor-effects.js';
import { propOrder } from '../engine/scene-props.js';
import { arenaRules, tickRate } from '../../shared/arena.js';
import { entityForm, huntForms } from '../../shared/entity-forms.js';
import { matchModes } from '../../shared/match-modes.js';
import { createPlayerState, isHullClear } from '../../shared/physics.js';
import { huntBotInput } from './bots.js';
import { setupDisguises, cycleDisguise, revealDisguises } from './disguise.js';

const { capacity, hideSeconds, searchSeconds } = matchModes.modes.prophunt;
const seats = Object.freeze(Array.from({ length: capacity }, (_, i) => String(i + 1)));
const body = { hp: 100, speed: 1, jump: 1, resist: 0, radius: 0.32 };
export const huntRoles = Object.freeze({
  hunter: Object.freeze({
    ...body, name: '猎人', team: 'human', base: 'scout', gun: true, blade: Object.freeze([75, 130]),
  }),
  hider: Object.freeze({ ...body, name: '躲藏者', team: 'infected' }),
});

function seatState(id, round) {
  const role = Number(id) % 2 === round % 2 ? 'hider' : 'hunter';
  const hp = huntRoles[role].hp;
  return {
    id, role, hp, maxHp: hp, life: 1, level: 1, score: 0, status: 'alive',
    disconnectedAt: null, shieldUntil: 0, immuneUntil: 0, readyAt: 0,
  };
}

// Clear control state on handoff, preserving the same life, ammo and disguise.
function transfer(a, bot, disconnectedAt) {
  a.bot = bot;
  a.state.disconnectedAt = disconnectedAt;
  a.input = {};
  a.edges = {};
  a.triggerWasDown = false;
  a.route = a.pending = a.botTarget = a.hunt = null;
  a.huntHit = null;
  a.lastInput = a.lastSeq = -1;
}

export class PropHuntMatch extends ArenaMatch {
  constructor({ round = 1, seed = 1, onCombat, ...options }) {
    const players = seats.map(id => seatState(id, round));
    super({
      ...options, round, seed, catalog: huntRoles, startingMoney: arenaRules.startingMoney, supplyStart: Infinity,
      state: { players, time: 0, phase: 'warmup', winner: null, deadline: hideSeconds, morale: 0 },
    });
    this.playerIds = seats;
    this.seed = seed;
    this.onCombat = onCombat;
    this.botViews = new WeakMap();
    setupDisguises(this);
    for (const a of this.actors.values()) {
      if (a.spec.gun) {
        a.anchored = true;
        a.start = { x: a.body.x, y: a.body.y, z: a.body.z };
      }
    }
  }
  get remainingSeconds() {
    return this.state.winner ? 0 : Math.ceil(this.state.deadline - this.state.time);
  }
  acceptsInput(a, msg) {
    return super.acceptsInput(a, msg) && live(a) && a.state.disconnectedAt === null && !this.state.winner;
  }
  applyInput(a, i) {
    // Strip blocked actions before edge capture so no buffered jump, throw or
    // shot can carry through the countdown, even between simulation ticks.
    if (a.spec.gun && this.state.phase === 'warmup') {
      const { seq, yaw, pitch, slot } = i;
      return super.applyInput(a, { seq, yaw, pitch, slot });
    }
    if (!a.spec.gun) i = { ...i, fire: false, alt: false, throw: false, reload: false, slot: undefined };
    return super.applyInput(a, i);
  }
  buyStatus(a) {
    if (a?.state.role === 'hider') return { buyAllowed: false, buyReason: '躲藏者不能购买武器。' };
    return super.buyStatus(a);
  }
  refund() {
    return { ok: false, message: '躲猫猫模式不支持退款。' };
  }
  link(id, connected, weapon) {
    const a = this.actors.get(id);
    if (!a || this.state.winner) return;
    if (connected && a.bot && a.spec.gun && this.state.phase === 'warmup' && weapon) {
      a.weapon = weapon;
      a.kit = loadout(weapon);
    }
    transfer(a, false, connected ? null : this.state.time);
  }
  release(id) {
    const a = this.actors.get(id);
    if (a && !this.state.winner) transfer(a, true, null);
  }
  resetEntityView(a) {
    // Room retirement normally strips temporary masks. Here the disguise
    // belongs to the seat and must survive the change of controller.
    if (a.state.role !== 'hider' || !a.form) super.resetEntityView(a);
  }
  relocate(a) {
    if (a.state.role !== 'hider') return super.relocate(a);
    // Falling out of bounds must never revert a disguise to a player model.
    const shape = entityForm(a.form) ?? huntForms[0];
    for (const spawn of this.map.spawns) {
      if (!isHullClear(spawn, shape.height, shape)) continue;
      a.body = createPlayerState(spawn);
      if (a.form) a.body.height = shape.height;
      if (this.fitsForm(a, shape)) return;
    }
    throw Error('No safe spawn for disguise');
  }
  prepareBots() {}
  botInput(a, _targets, { nav, world }) {
    if (a.spec.gun && this.state.phase === 'warmup') {
      a.input = {};
      return;
    }
    // botWorlds appends player shapes after scenery. Match the wire order,
    // omitting the registry and any link from an anonymous prop to its actor.
    let view = this.botViews.get(world.items);
    if (!view) {
      view = { items: world.items.slice().sort(propOrder) };
      this.botViews.set(world.items, view);
    }
    huntBotInput(a, {
      nav, world: view, phase: this.state.phase, remaining: this.state.deadline - a.now,
      now: a.now, seed: this.seed,
    });
    if (!a.spec.gun) a.input.fire = a.input.alt = a.input.throw = false;
  }
  resolve(now, commands) {
    if (this.state.phase !== 'active') return;
    for (const c of commands) {
      const a = this.actors.get(c.id), t = this.actors.get(c.target);
      if (c.round !== this.round || !a?.spec.gun || !live(a) || t?.state.role !== 'hider' ||
          this.factions.between(a, t) !== 'hostile') continue;
      const damage = c.type === 'blade' ? a.spec.blade[c.heavy ? 1 : 0] : c.type === 'shot' ? c.damage : 0;
      if (!Number.isSafeInteger(damage) || damage <= 0) continue;
      const result = resolveCombat(a.state, t.state, c, {
        damage, points: 1, weapon: c.weapon || 'knife',
      }, event => {
        const { kind, id, by, damage, head, weapon } = event;
        this.signal(kind, id, { by, damage, head, weapon });
        // Hits on disguised players are filtered from the public event stream.
        // A private receipt confirms the shot without exposing any seat or alias.
        const prev = a.huntHit?.at === now ? a.huntHit : null;
        a.huntHit = {
          seq: this.serial, at: now,
          damage: (prev?.damage ?? 0) + (damage ?? 0),
          kills: (prev?.kills ?? 0) + Number(kind === 'eliminate'),
        };
        this.onCombat?.(event);
      });
      if (result === 'hit' && c.impulse) push(t, c.from ?? a.body, c.impulse, false, now);
    }
  }
  finish(winner) {
    this.state.phase = 'ended';
    this.state.winner = winner;
    if (winner === 'infected') {
      for (const p of this.state.players) if (p.role === 'hider' && p.status === 'alive') p.score++;
    }
    this.signal('result', winner);
  }
  step() {
    if (this.state.winner) return;
    const now = this.state.time = ++this.frames / tickRate;
    if (this.state.phase === 'warmup' && now >= this.state.deadline) {
      this.state.phase = 'active';
      this.state.deadline = now + searchSeconds;
      for (const a of this.actors.values()) a.anchored = false;
      revealDisguises(this);
    }
    // Commit form changes before building any movement or hit colliders.
    for (const a of this.actors.values()) {
      if (!a.spec.gun && live(a) && a.state.disconnectedAt === null && (a.bot ? a.input.skill : a.edges.skill))
        cycleDisguise(this, a, now);
    }
    this.simulate(now);
    if (this.state.phase === 'warmup') {
      // Actor separation can push a stationary hunter even without any input.
      for (const a of this.actors.values()) {
        if (a.spec.gun) Object.assign(a.body, a.start, { vx: 0, vy: 0, vz: 0 });
      }
      return;
    }
    if (!this.state.players.some(p => p.role === 'hider' && p.status === 'alive')) this.finish('survivors');
    else if (now >= this.state.deadline) this.finish('infected');
  }
  snapshot() {
    const view = super.snapshot();
    const hunt = view.hunt = { hunters: 0, hiders: 0 };
    for (const p of view.players) {
      if (p.status === 'alive') hunt[p.role === 'hunter' ? 'hunters' : 'hiders']++;
    }
    return view;
  }
  personal(id) {
    const view = super.personal(id);
    const a = this.actors.get(id);
    if (a?.huntHit && this.state.time - a.huntHit.at < 0.5) view.huntHit = a.huntHit;
    if (a?.state.role === 'hider') {
      view.form = a.form;
      view.formReadyAt = a.formReadyAt ?? 0;
      view.formHintUntil = a.formHintUntil ?? 0;
      view.formHint = view.formHintUntil > this.state.time ? a.formHint : '';
    }
    return view;
  }
}
