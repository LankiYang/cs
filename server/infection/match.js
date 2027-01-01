import { ArenaMatch, live } from '../engine/arena-match.js';
import { createInfectionRound, infectionRules as rules } from '../infection-round.js';
import { infectionRoles, tickRate } from '../../shared/infection.js';
import { loadout } from '../engine/arena-combat.js';
import { applyHitImpulse, regenerationAmount } from '../engine/actor-effects.js';
import { botDefaults, defenses, think } from './bots.js';
import { GroupSteering } from '../engine/group-steering.js';

const dt = 1 / tickRate;
const regeneration = { delay: 4, intervalFrames: 6, movingSpeed: 0.3, moving: 10, stationary: 30 };

export class InfectionMatch extends ArenaMatch {
  static botDefaults = botDefaults;

  constructor({ count = 16, seed = 1, round = 1, catalog = infectionRoles, roster = {}, onCombat, ...options }) {
    const ids = Array.from({ length: count }, (_, i) => String(i + 1));
    // Pair each hit with the accepted command in event order. An older life
    // may have sent a rejected command for the same pair during this step.
    const hits = [];
    const game = createInfectionRound({
      ids, seed, round, catalog, roster, protection: 1.6, factions: options.factions,
      onCombat(event, hit) {
        if (hit) hits.push(hit);
        onCombat?.(event);
      },
    });
    super({
      ...options, seed, round, catalog, state: game.snapshot(),
      startingMoney: rules.startingMoney, supplyStart: rules.warmup,
    });
    this.game = game;
    this.hits = hits;
    this.defenses = defenses(this.nav, seed, this.world, this.customFactions ? this.factions : null);
    this.group = new GroupSteering(null, this.factions);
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
    // Mask or allegiance changes can force a decision before thinkAt.
    this.group.capture(alive);
  }
  afterCombat(a, now, queue) {
    if (!a.spec.claw) return;
    const amount = regenerationAmount(a, now, this.frames, regeneration);
    if (amount) queue(a, null, 'heal', { amount });
  }
  botInput(a, targets, { nav, world } = this) {
    // A held command is already spaced. Scale only fresh movement decisions.
    const previous = a.input;
    think(a, targets, nav, this.state.phase, this.drops.boxes, world, this.customFactions, this.behavior);
    if (a.spec.claw && previous !== a.input) this.group.spacePassage(a, world);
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
    let hitIndex = 0;
    for (const [index, e] of changes.entries()) {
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
        const hit = this.hits[hitIndex++];
        if (hit?.confirmGunHit && e.weapon === hit.weapon && victim.state.life === hit.targetLife && e.damage > 0) {
          const next = changes[index + 1];
          const killed = next?.kind === 'down' && next.by === e.by && next.id === e.id && next.weapon === e.weapon;
          hit.confirmGunHit(victim, e, killed);
        }
        applyHitImpulse(victim, hit, this.actors.get(e.by), now);
      }
    }
    this.hits.length = 0;
  }
  step() {
    if (this.state.phase === 'ended') return;
    const now = ++this.frames * dt;
    this.resolve(now, this.links.splice(0));
    this.simulate(now);
  }
}
