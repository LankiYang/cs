import { ArenaMatch, live } from '../engine/arena-match.js';
import { huntRules as rules } from '../../shared/prophunt.js';
import { syncRoster } from './roster.js';
import { clearClone, syncDestroyedClone, blind, disguiseActions, scan, scanMarkers } from './abilities.js';
import { resolveCombat } from '../engine/combat-events.js';
import { actorState, applyHitImpulse, canAct, startLife, damageHealth } from '../engine/actor-effects.js';
import { propOrder } from '../engine/scene-props.js';
import { arenaRules, tickRate } from '../../shared/arena.js';
import { entityForm, huntForms } from '../../shared/entity-forms.js';
import { huntPreset, matchModes } from '../../shared/match-modes.js';
import { createPlayerState, isHullClear, supportedFootY } from '../../shared/physics.js';
import { huntBotDefaults, huntBotInput, planEscape } from './bots.js';
import { setupDisguises, cycleDisguise, revealDisguises } from './disguise.js';

const { capacity, hideSeconds, searchSeconds, fixedPrimary } = matchModes.modes.prophunt;
const seats = Object.freeze(Array.from({ length: capacity }, (_, i) => String(i + 1)));
const body = { hp: 100, speed: 1, jump: 1, resist: 0, radius: 0.32 };
export const huntRoles = Object.freeze({
  hunter: Object.freeze({
    ...body, name: '猎人', team: 'human', base: 'scout', gun: true, missDamage: rules.missDamage, blade: Object.freeze([75, 130]),
  }),
  hider: Object.freeze({ ...body, watchTeam: true, name: '躲藏者', team: 'infected' }),
});

function seatState(id, priority) {
  const role = priority.indexOf(id) < Math.round(capacity * .3) ? 'hunter' : 'hider';
  return actorState(id, role, huntRoles[role].hp);
}

// Clear control state on handoff, preserving the same life, ammo and disguise.
function transfer(a, bot, disconnectedAt) {
  if (!a.spec.gun && bot) a.anchored = false;
  a.bot = bot;
  a.state.disconnectedAt = disconnectedAt;
  a.input = {};
  a.edges = {};
  a.triggerWasDown = false;
  a.route = a.pending = a.botTarget = a.hunt = null;
  a.huntHit = null;
  a.miss = null;
  a.huntButtons = null;
  a.changeNext = a.toggleFreeze = false;
  a.lastInput = a.lastSeq = -1;
}

export class PropHuntMatch extends ArenaMatch {
  static botDefaults = huntBotDefaults;

  constructor({ round = 1, seed = 1, onCombat, bots, hunterDifficulty, previousHunters = [], ...options }) {
    // Give the first two arrivals opposing jobs in both rounds. Vary the other
    // hunter among the remaining seats so the same friends do not always sit out.
    const priority = round % 2 ? ['2','6','4','8','1','5','3','7'] : ['1','5','3','7','2','6','4','8'];
    if (options.shuffleSeats) {
      let n = seed >>> 0;
      for (let i = priority.length - 1; i > 1; i--) {
        n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
        const j = 1 + Math.floor((n / 4294967296) * i);
        [priority[i], priority[j]] = [priority[j], priority[i]];
      }
      const other = round % 2 ? '1' : '2';
      priority.push(...priority.splice(priority.indexOf(other), 1));
    }
    priority.sort((a,b) => Number(previousHunters.includes(a)) - Number(previousHunters.includes(b)));
    const players = seats.map(id => seatState(id, priority));
    const preset = huntPreset(hunterDifficulty);
    const catalog = preset === huntPreset() ? huntRoles : {
      ...huntRoles, hunter: { ...huntRoles.hunter, missDamage: preset.missDamage },
    };
    super({
      ...options, round, seed, weapon: fixedPrimary, catalog, startingMoney: arenaRules.startingMoney, supplyStart: Infinity,
      state: { players, time: 0, phase: 'warmup', winner: null, deadline: hideSeconds, morale: 0 },
    });
    // Reuse grenade flight, bounce and visibility. This mode has no damaging grenades.
    this.utility.simulation.onExplosion = center => {
      this.scan = { center, until: this.state.time + rules.scanSeconds };
    };
    this.preset = preset;
    this.playerIds = seats;
    this.seed = seed;
    this.priority = priority;
    this.botLimit = Number.isInteger(bots) && bots >= 0 && bots < capacity ? bots : capacity;
    let random = (seed ^ Math.imul(round, 0x85ebca6b)) >>> 0;
    this.roll = () => (random = (Math.imul(random, 1664525) + 1013904223) >>> 0) / 4294967296;
    this.onCombat = onCombat;
    this.botViews = new WeakMap();
    // Only the two hunters share cleared sightings, for this round alone.
    this.inspected = new Map();
    // Keep frozen hunters out of the third-person camera at spawn. Swap ends
    // on rotation. Both sides always retain the same set of safe spawn pads.
    if (this.map.spawnGroups) {
      const side = this.hunterSide = options.hunterSide ?? ((seed + round) & 1);
      this.pads = { hunter: this.map.spawnGroups[side], hider: this.map.spawnGroups[1 - side] };
      const next = { hunter: seed >>> 0, hider: seed >>> 0 };
      for (const a of this.actors.values()) {
        const role = a.state.role, pads = this.pads[role];
        a.body = createPlayerState(pads[next[role]++ % pads.length]);
      }
    }
    setupDisguises(this);
    for (const a of this.actors.values()) this.prepareSeat(a);
    if (this.botLimit < capacity) syncRoster(this);
  }
  hunterStart(a) {
    const b = a.body;
    // The hunter stays frozen during setup. Snap its feet to the actual
    // support once so resetting velocity each tick cannot hold it in midair.
    const y = supportedFootY(b, b.height, null, .08);
    if (y !== null) {
      b.y = y;
      b.grounded = true;
    }
    a.start = { x: b.x, y: b.y, z: b.z };
  }
  prepareSeat(a) {
    a.huntButtons = null;
    a.changeNext = a.toggleFreeze = false;
    a.hunt = null;
    a.anchored = a.spec.gun === true && this.state.phase === 'warmup';
    a.blindUntil = a.scans = 0;
    a.miss = null;
    a.calls = [];
    a.deployAt = 0;
    if (a.spec.gun) {
      a.kit.grenades = 0;
      this.hunterStart(a);
    }
  }
  get remainingSeconds() {
    return this.state.winner ? 0 : Math.ceil(this.state.deadline - this.state.time);
  }
  acceptsInput(a, msg) {
    return !this.lobby && super.acceptsInput(a, msg) && canAct(a.state) && !this.state.winner;
  }
  applyInput(a, i) {
    // Movement is cleared after 12 silent ticks. Only a new packet can
    // release a one-shot button, even if its cooldown elapsed in the gap.
    const previous = a.huntButtons;
    a.huntButtons = i;
    // Strip blocked actions before edge capture so no buffered jump, throw or
    // shot can carry through the countdown, even between simulation ticks.
    if (a.spec.gun && (this.state.phase === 'warmup' || a.blindUntil > this.state.time)) {
      if (this.state.phase === 'warmup' && i.use && !previous?.use && this.state.time >= a.deployAt) {
        a.deployAt = this.state.time + 0.4;
        const points = this.pads?.hunter ?? this.map.spawns;
        const start = points.findIndex(p => p.x === a.start.x && p.z === a.start.z);
        for (let offset = 1; offset < points.length; offset++) {
          const p = points[(start + offset) % points.length];
          const previous = a.body;
          a.body = createPlayerState(p);
          if (this.fitsForm(a, null)) {
            this.hunterStart(a);
            break;
          }
          a.body = previous;
        }
      }
      const { seq, yaw, pitch, slot, use } = i;
      return super.applyInput(a, { seq, yaw, pitch, slot, use });
    }
    if (a.spec.gun) {
      if (i.throw && !previous?.throw) a.edges.throw = true;
      if (i.throw) i = { ...i, throw: false };
    } else {
      if (i.use && !previous?.use) a.toggleFreeze = !a.toggleFreeze;
      if (i.fire && !previous?.fire) a.edges.flash = true;
      if (i.alt && !previous?.alt) a.edges.call = true;
      if (i.reload && !previous?.reload) a.edges.reload = true;
      if (i.skill && !previous?.skill) a.edges.skill = true;
      i = { ...i, fire: false, alt: false, reload: false, skill: false, throw: false, slot: undefined };
    }
    return super.applyInput(a, i);
  }
  buyStatus(a) {
    if (a?.state.role === 'hider') return { buyAllowed: false, buyReason: '躲藏者不能购买武器。' };
    return { buyAllowed: false, buyReason: '猎人统一配发 M4A1-S。' };
  }
  refund() {
    return { ok: false, message: '躲猫猫模式不支持退款。' };
  }
  setBots(limit) {
    if (this.state.phase !== 'warmup') return false;
    if (this.botLimit !== limit) {
      this.botLimit = limit;
      syncRoster(this);
    }
    return true;
  }
  link(id, connected) {
    const a = this.actors.get(id);
    if (!a || this.state.winner) return;
    transfer(a, false, connected ? null : this.state.time);
    if (this.state.phase === 'warmup' && this.botLimit < capacity) syncRoster(this);
  }
  release(id) {
    const a = this.actors.get(id);
    if (!a || this.state.winner) return;
    transfer(a, true, null);
    if (this.state.phase === 'warmup') syncRoster(this);
    else if ([...this.actors.values()].filter(p => p.bot && p.state.status !== 'idle').length > this.botLimit) {
      a.state.status = 'out';
      a.state.respawnAt = 0;
      clearClone(this, a);
      if (a.spec.gun && !this.state.players.some(p => p.role === 'hunter' && ['alive','down'].includes(p.status)))
        this.finish('infected');
    }
  }
  resetEntityView(a) {
    // Room retirement normally strips temporary masks. Here the disguise
    // belongs to the seat and must survive the change of controller.
    if (a.state.role !== 'hider' || !a.form) super.resetEntityView(a);
  }
  relocate(a) {
    if (this.pads && this.state.phase === 'warmup') {
      // A roster change may turn a waiting seat into either role.
      const shape = entityForm(a.form);
      for (const p of this.pads[a.state.role]) {
        a.body = createPlayerState(p);
        if (shape) a.body.height = shape.height;
        if (this.fitsForm(a, shape)) return;
      }
    }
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
    if (a.spec.gun && (this.state.phase === 'warmup' || a.blindUntil > this.state.time)) {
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
    if (a.spec.gun && !a.hunt) {
      // Hunters often start on adjacent pads. Split the sweep using the public
      // hunter roster only, including when a bot takes over a player's seat.
      a.patrolStep = this.state.players.find(p => p.role === 'hunter' && p.status !== 'idle')?.id === a.id ? 1 : -1;
    }
    huntBotInput(a, {
      nav, world: view, phase: this.state.phase, remaining: this.state.deadline - a.now,
      now: a.now, seed: this.seed, behavior: this.behavior, inspected: a.spec.gun ? this.inspected : null,
    });
    if (!a.spec.gun) {
      a.input.fire = a.input.alt = a.input.throw = false;
      a.changeNext = a.input.skill;
      a.input.skill = false;
    } else if (a.scans && a.hunt?.lock) scan(this, a, a.now);
  }
  resolve(now, commands) {
    if (this.state.phase !== 'active') return;
    for (const c of commands) {
      const a = this.actors.get(c.id), t = this.actors.get(c.target);
      if (c.type === 'miss' && c.round === this.round && a?.spec.gun && live(a) && c.life === a.state.life) {
        const lost = damageHealth(a.state, a.spec.missDamage);
        a.misses = (a.misses ?? 0) + 1;
        a.miss = { at: now, lost };
        if (!a.state.hp) {
          a.state.status = 'down';
          a.state.respawnAt = now + rules.respawnSeconds;
          a.blindUntil = 0;
          a.pending = null;
        }
        continue;
      }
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
      if (result === 'eliminate') {
        t.foundAt = now;
        t.anchored = false;
        clearClone(this, t);
      }
      if (result === 'hit') {
        if (t.hunt) t.hunt.hit = true;
        if (!t.anchored) applyHitImpulse(t, c, a, now, false);
      }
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
    if (this.state.winner || this.lobby) return;
    const now = this.state.time = ++this.frames / tickRate;
    if (this.state.phase === 'warmup' && now >= this.state.deadline) {
      this.state.phase = 'active';
      this.state.deadline = now + searchSeconds;
      for (const a of this.actors.values()) if (a.spec.gun) a.anchored = false;
      revealDisguises(this);
    }
    const released = this.state.phase === 'active';
    const switchNow = !this.switched && now >= rules.switchAt;
    if (switchNow) this.switched = true;
    if (rules.scanAt.includes(now)) {
      const hunters = [...this.actors.values()].filter(a => a.spec.gun && canAct(a.state));
      if (hunters.length) hunters[Math.floor(this.roll() * hunters.length)].scans++;
    }
    const hunters = [];
    if (released && !this.concealSeconds(null)) {
      for (const h of this.actors.values()) if (h.spec.gun && canAct(h.state)) hunters.push(h.body);
    }
    for (const a of this.actors.values()) {
      if (a.state.status === 'down' && a.state.respawnAt <= now) {
        startLife(a.state, 100);
        a.state.status = 'alive';
        a.state.respawnAt = 0;
        this.reset(a);
        this.relocate(a);
        this.prepareSeat(a);
        if (this.switched && now < rules.switchAt + rules.blindSeconds)
          blind(a, rules.switchAt + rules.blindSeconds);
      }
      if (!live(a)) continue;
      if (a.spec.gun) {
        if (a.calls.length) a.calls = a.calls.filter(call => now - call.at < 1.5);
        if (switchNow) blind(a, rules.switchAt + rules.blindSeconds);
      } else {
        if (this.frames === (rules.switchAt - 1) * tickRate) a.flashes++;
        if (switchNow) {
          clearClone(this, a);
          if (a.bot) a.edges.skill = false;
          cycleDisguise(this, a, now, true);
          a.hunt = null;
        } else if (canAct(a.state) && (a.bot ? a.changeNext : a.edges.reload)) cycleDisguise(this, a, now);
        if (a.bot && hunters.length) planEscape(a, hunters, this.sceneProps.items, now);
        if (canAct(a.state)) disguiseActions(this, a, now, released);
        if (a.bot) a.edges.skill = a.edges.flash = false;
      }
    }
    // Resolve every flash before any hunter can spend a scan on this tick.
    if (released) for (const a of this.actors.values()) {
      if (a.spec.gun && a.edges.throw && a.scans && canAct(a.state) && now >= a.blindUntil) scan(this, a, now);
    }
    // A shot can destroy a decoy on its placement tick, before the next snapshot.
    const beforeCombat = this.sceneProps.items;
    this.simulate(now);
    if (beforeCombat !== this.sceneProps.items) {
      for (const a of this.actors.values()) syncDestroyedClone(this, a);
    }
    if (this.state.phase === 'warmup') {
      // Actor separation can push a stationary hunter even without any input.
      for (const a of this.actors.values()) {
        if (a.spec.gun && live(a)) Object.assign(a.body, a.start, { vx: 0, vy: 0, vz: 0 });
      }
      return;
    }
    if (!this.state.players.some(p => p.role === 'hider' && p.status === 'alive')) this.finish('survivors');
    else if (now >= this.state.deadline) this.finish('infected');
  }
  snapshot() {
    const view = super.snapshot();
    view.players = view.players.filter(p => p.status !== 'idle');
    const hunt = view.hunt = { hunters: 0, hiders: 0 };
    for (const p of view.players) {
      if (p.status === 'alive') hunt[p.role === 'hunter' ? 'hunters' : 'hiders']++;
    }
    if (this.lobby) hunt.waiting = true;
    return view;
  }
  // Spectators waiting for a seat and downed hunters share the global
  // blackout. A flash only conceals props from the hunter who was hit.
  concealSeconds(viewer) {
    if (this.state.phase !== 'active' || viewer?.state.role === 'hider') return 0;
    const until = this.switched ? rules.switchAt + rules.blindSeconds : 0;
    return Math.max(0, Math.max(until, viewer?.blindUntil || 0) - this.state.time);
  }
  roundSummary(id) {
    const a = this.actors.get(id);
    if (!this.state.winner || !a || a.bot || a.state.status === 'idle') return null;
    const won = (this.state.winner === 'survivors') === !!a.spec.gun;
    const stats = a.spec.gun ? { found: a.state.score, misses: a.misses ?? 0 }
      : { survived: live(a), seconds: Math.min(searchSeconds, Math.max(0,
        Math.floor((a.foundAt ?? this.state.time) - hideSeconds))) };
    return { round: this.round, role: a.state.role, won, ...stats };
  }
  personal(id, results) {
    const view = super.personal(id);
    const a = this.actors.get(id);
    if (!a) return view;
    if (a.spec.gun) {
      view.blind = this.concealSeconds(a);
      if (a.spec.missDamage !== rules.missDamage) view.missDamage = a.spec.missDamage;
      view.scans = a.scans;
      if (a.miss && this.state.time - a.miss.at < 0.8) view.miss = a.miss;
      if (!view.blind && live(a)) {
        if (a.calls.length) view.calls = a.calls;
        if (this.scan?.until > this.state.time) {
          view.markers = scanMarkers(this);
          view.scanUntil = this.scan.until;
        }
      }
    }
    if (this.state.winner === 'infected') {
      view.markers = [...this.actors.values()].filter(p => p.form && live(p))
        .map(p => [p.body.x, p.body.y + p.body.height / 2, p.body.z]);
    }
    if (a.huntHit && this.state.time - a.huntHit.at < 0.5) view.huntHit = a.huntHit;
    if (this.state.winner && results?.length) view.results = results;
    if (a.state.role === 'hider') {
      view.form = a.form;
      view.rerolls = a.rerolls;
      view.frozen = a.anchored;
      view.flashes = a.flashes;
      view.clone = !!(a.clone || a.pendingClone);
      if (a.pendingClone) view.placing = true;
      if (this.state.phase === 'active') {
        view.nextCall = a.nextCall;
        if (a.callReady > this.state.time) view.callReady = a.callReady;
        if (a.flashReady > this.state.time) view.flashReady = a.flashReady;
      }
      view.formReadyAt = a.formReadyAt ?? 0;
      view.formHintUntil = a.formHintUntil ?? 0;
      view.formHint = view.formHintUntil > this.state.time ? a.formHint : '';
    }
    return view;
  }
}
