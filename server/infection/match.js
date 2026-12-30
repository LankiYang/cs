import { ArenaMatch, live } from '../engine/arena-match.js';
import { createInfectionRound, infectionRules as rules } from '../infection-round.js';
import { infectionRoles, tickRate } from '../../shared/infection.js';
import { loadout } from '../engine/arena-combat.js';
import { push } from '../engine/actor-effects.js';
import { defenses, think } from './bots.js';

const dt = 1 / tickRate;

export class InfectionMatch extends ArenaMatch {
  constructor({ count = 16, seed = 1, round = 1, catalog = infectionRoles, roster = {}, ...options }) {
    const ids = Array.from({ length: count }, (_, i) => String(i + 1));
    const game = createInfectionRound({ ids, seed, round, catalog, roster, protection: 1.6 });
    super({
      ...options, seed, round, catalog, state: game.snapshot(),
      startingMoney: rules.startingMoney, supplyStart: rules.warmup,
    });
    this.game = game;
    this.defenses = defenses(this.nav, seed, this.world);
    this.links = [];
  }
  reset(a) {
    super.reset(a);
    Object.assign(a, {
      aimSway: this.state.players.length <= 12 ? 0.038 : 0.047,
      order: null, retryAt: 0, failed: null, retreatUntil: 0,
      focus: null, botItems: null, focusUntil: 0, thinkAt: 0,
    });
  }
  get remainingSeconds() {
    const { phase, time, deadline } = this.state;
    return Math.ceil((phase === 'warmup' ? rules.warmup : deadline) - time);
  }
  refund() {
    return { ok: false, message: '生化对抗开战后不能出售或退还武器。' };
  }
  prepareBots(alive, now) {
    if (this.frames % 4 === 1) this.defenses?.update(alive, now);
  }
  afterCombat(a, now, queue) {
    if (a.spec.claw && a.state.hp < a.state.maxHp && now - a.lastCombat > 4 && this.frames % 6 === 0)
      queue(a, null, 'heal', { amount: Math.hypot(a.body.vx, a.body.vz) > 0.3 ? 10 : 30 });
  }
  botInput(a, targets, { nav, world } = this) {
    think(a, targets, nav, this.state.phase, this.drops.boxes, world);
  }
  link(id, connected, weapon) {
    const a = this.actors.get(id);
    if (!a) return;
    a.bot = false;
    a.order = a.route = null;
    a.input = {};
    a.edges = {};
    a.triggerWasDown = false;
    a.lastSeq = -1;
    if (connected && this.state.phase === 'warmup' && weapon && a.weapon !== weapon) {
      a.weapon = weapon;
      a.kit = loadout(weapon);
    }
    this.links.push({ round: this.round, id, type: connected ? 'reconnect' : 'disconnect' });
  }
  resolve(now, commands) {
    const changes = this.game.step(now, commands);
    if (!commands.length && now === this.state.time && !changes.length) return;
    this.state = this.game.snapshot();
    for (const state of this.state.players) {
      const a = this.actors.get(state.id),
        prior = a.state;
      a.state = state;
      if (prior.life !== state.life) {
        this.reset(a);
        if (prior.status === 'down') this.relocate(a);
      }
      if (!live(a)) {
        a.pending = null;
        a.picking = null;
        a.input = {};
      }
    }
    for (const e of changes) {
      // Nearby defenders need a moment to react when a teammate turns.
      // Keep movement and shield available. No delay on human inputs or later infections.
      if (e.kind === 'origin') {
        const origin = this.actors.get(e.id);
        // Small squads have fewer guns to cover a teammate during the first split.
        if (origin.bot) origin.ready = now + (this.actors.size <= 12 ? 1.6 : 1.1);
      }
      this.signal(e.kind, e.id, { by: e.by, damage: e.damage, head: e.head, weapon: e.weapon });
      if (e.kind === 'hit') {
        const victim = this.actors.get(e.id);
        victim.lastCombat = now;
        const hit = commands.find((c) => c.target === e.id && c.id === e.by && !c.applied);
        if (hit) hit.applied = true;
        if (hit?.impulse && live(victim))
          push(victim, hit.from ?? this.actors.get(e.by).body, hit.impulse, hit.head, now);
      }
    }
  }
  step() {
    if (this.state.phase === 'ended') return;
    const now = ++this.frames * dt;
    this.resolve(now, this.links.splice(0));
    this.simulate(now);
  }
}
