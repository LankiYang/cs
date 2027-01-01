import { fitsAmongActors, separateActors } from './actor-physics.js';
import { defaultFactions } from './factions.js';
import { ArenaWorld, spawnFor } from './arena-world.js';
import { botWorlds } from './bot-worlds.js';
import { EntityViews } from './entity-views.js';
import { SceneProps, roundToHundredth as fixed } from './scene-props.js';
import { entityForm } from '../../shared/entity-forms.js';
import { stepRole } from '../../shared/arena-physics.js';
import { packMovementState } from '../../shared/movement-commands.js';
import { tickTime } from '../../shared/snapshot-view.js';
import { PlayerTimeline } from '../../shared/player-timeline.js';
import { arsenals } from '../../shared/arena-weapons.js';
import { tickRate } from '../../shared/arena.js';
import { canTeamUseWeapon, normalizeWeapon, WEAPONS } from '../../shared/weapons.js';
import { createPlayerState, isHullClear } from '../../shared/physics.js';
import { shotPose, loadout, selectWeapon, combat, Drops, arenaUtility } from './arena-combat.js';
import { cooldownSeconds, immune, shielded, skillPressed, speedScale } from './actor-effects.js';

const dt = 1 / tickRate;

export const live = (a) => a.state.status === 'alive';
const clamp = (n, limit) => (Number.isFinite(n) ? Math.max(-limit, Math.min(limit, n)) : 0);

// Shared by arena modes. Input, movement, weapon simulation and snapshots run
// here. Each mode owns its roster, round clock, bot decisions and resolution.
export class ArenaMatch {
  static botDefaults = Object.freeze({});

  // Only the server sets tactics. Resolve before loading a map and also for
  // directly constructed simulations, using the same mode-specific keys.
  static resolveBehavior(overrides = {}) {
    if (!overrides || typeof overrides !== 'object' ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(overrides))) {
      throw Error('Expected bot behavior settings');
    }
    const settings = { ...this.botDefaults };
    for (const [key, value] of Object.entries(overrides)) {
      if (!Object.hasOwn(settings, key)) throw Error('Unknown bot behavior setting: ' + key);
      const valid = typeof settings[key] === 'boolean'
        ? typeof value === 'boolean'
        : Number.isFinite(value) && (key.endsWith('Seconds') ? value > 0 : value >= 0);
      if (!valid) throw Error('Invalid bot behavior setting: ' + key);
      settings[key] = value;
    }
    return Object.freeze(settings);
  }

  constructor({
    map,
    state,
    behavior,
    seed = 1,
    round = 1,
    catalog,
    factions = defaultFactions,
    startingMoney,
    supplyStart,
    nav,
    weapon = 'ak47',
  }) {
    this.behavior = new.target.resolveBehavior(behavior);
    this.map = map;
    this.catalog = catalog;
    this.factions = factions;
    // Standard modes keep their existing bot reaction interval. A custom
    // membership rule can change during a life, even with no visibility masks.
    this.customFactions = factions !== defaultFactions;
    this.startingMoney = startingMoney;
    // Seed only the spread sampler. Bot choices and role selection keep their own streams.
    let spreadSeed = (seed ^ 0x531cb7a9) >>> 0;
    const random = () => (spreadSeed = (Math.imul(1664525, spreadSeed) + 1013904223) >>> 0) / 4294967296;
    this.frames = 0;
    this.poseHistory = new PlayerTimeline();
    this.entityViews = new EntityViews();
    this.sceneProps = new SceneProps();
    this.world = new ArenaWorld(this.sceneProps, this.entityViews);
    this.botWorlds = botWorlds(nav, this.world);
    this.nav = this.botWorlds.nav;
    this.round = round;
    this.events = [];
    this.serial = 0;
    this.utility = arenaUtility(() => Math.round(tickTime(this.frames, tickRate)), this.signal, this.sceneProps, factions);
    this.grenades = this.utility.simulation.projectiles;
    this.drops = new Drops(supplyStart, map.spawns, seed);
    this.state = state;
    this.actors = new Map(
      this.state.players.map((state, i) => {
        const id = state.id;
        const a = {
          state,
          id,
          bot: true,
          random,
          body: createPlayerState(map.spawns[(i + (seed >>> 0)) % map.spawns.length]),
          weapon,
        };
        this.reset(a);
        return [id, a];
      })
    );
  }
  // Mode capability, never an input field or a client-selected target.
  get reservedPositions() { return this.map.spawns; }
  spawnProp(spec, groundOptions) {
    return this.sceneProps.spawn(spec, this.actors.values(), this.reservedPositions, groundOptions);
  }
  removeProp(id) { return this.sceneProps.remove(id); }
  damageProp(id, amount) { return this.sceneProps.damage(id, amount); }

  fitsForm(actor, shape) {
    return fitsAmongActors(actor, shape, [...this.actors.values()].filter(live), this.sceneProps.items);
  }
  setEntityView(id, options) {
    const actor = this.actors.get(id);
    if (!actor) throw Error('Unknown actor');
    const next = entityForm(options?.form);
    if ((next || options?.form == null) && (actor.form ?? null) !== (options?.form ?? null) &&
        !this.fitsForm(actor, next)) return false;
    return this.entityViews.set(actor, options);
  }
  // A forced retirement can hand the actor back to a bot. If a standing
  // body no longer fits, use the mode's safe spawn instead of clipping.
  resetEntityView(a) {
    const transformed = !!a.form;
    this.entityViews.clear(a);
    if (transformed && (!isHullClear(a.body) || !this.fitsForm(a, null))) this.relocate(a);
  }
  reset(a) {
    a.spec = this.catalog[a.state.role];
    this.resetEntityView(a);
    const money = Number.isFinite(a.money) ? a.money : this.startingMoney;
    const pistol = a.kit?.slots?.[1]?.id || 'deagle';
    Object.assign(a, {
      input: {},
      edges: {},
      held: null,
      throwUntil: 0,
      kit: a.spec.gun ? loadout(a.weapon, pistol) : null,
      money,
      now: this.state.time,
      lastCombat: this.state.time,
      ready: 0,
      pending: null,
      slowUntil: 0,
      slow: 1,
      shots: 0,
      triggerWasDown: false,
      picking: null,
      route: null,
      botTarget: null,
      nextHop: 0,
      lastInput: -1,
      lastSeq: -1,
    });
  }
  // A temporary change of allegiance can start and end between snapshots.
  // Track each simulated step as well as explicit pose captures.
  trackFaction(a) {
    const team = this.factions.ofActor(a);
    if (!Object.hasOwn(a, 'lastFaction')) a.factionRevision = 0;
    else if (a.lastFaction !== team) {
      a.factionRevision++;
      a.factionSince = tickTime(this.frames, tickRate);
    }
    a.lastFaction = team;
  }
  recordPoses() {
    const time = tickTime(this.frames, tickRate);
    // Round position exactly as in the public frame. Keep live actor state full precision.
    const poses = Array.from(this.actors.values(), a => {
      if (this.customFactions) this.trackFaction(a);
      return shotPose(a, this.factions);
    });
    for (const p of poses) {
      p.x = fixed(p.x);
      p.y = fixed(p.y);
      p.z = fixed(p.z);
    }
    this.poseHistory.push(time, poses);
    return time;
  }
  input(id, msg, viewTime = null) {
    const a = this.actors.get(id);
    if (!this.acceptsInput(a, msg)) return false;
    return this.applyInput(a, this.normalizeInput(msg, viewTime));
  }
  acceptsInput(a, msg) {
    return a && !a.bot && msg?.round === this.round && msg.life === a.state.life &&
      Number.isSafeInteger(msg.seq) && msg.seq > a.lastSeq;
  }
  normalizeInput(msg, viewTime) {
    const i = {
      seq: msg.seq,
      viewTime,
      zoomLevel: msg.zoomLevel === 2 ? 2 : 1,
      yaw: clamp(msg.yaw, Math.PI * 2),
      pitch: clamp(msg.pitch, 1.48),
      forward: clamp(msg.forward, 1),
      right: clamp(msg.right, 1),
    };
    for (const k of ['jump', 'crouch', 'walk', 'fire', 'alt', 'use', 'skill', 'throw', 'reload'])
      i[k] = msg[k] === true;
    if (Number.isInteger(msg.slot) && msg.slot >= 0 && msg.slot < 3) i.slot = msg.slot;
    return i;
  }
  applyInput(a, i) {
    a.lastSeq = i.seq;
    a.lastInput = this.frames;
    // Preserve a press and release that both arrive between two simulation steps.
    for (const key of ['jump', 'fire', 'alt', 'skill', 'throw', 'reload'])
      if (i[key] && !a.input[key]) a.edges[key] = true;
    // Only the first simulated tick of a press can acknowledge its local preview.
    if (i.fire && !a.input.fire && a.edges.shotId == null) {
      a.edges.shotId = i.seq;
      a.edges.viewTime = i.viewTime;
    }
    if (i.slot !== undefined) a.edges.slot = i.slot;
    a.input = i;
    return true;
  }
  buyStatus(a) {
    if (!a?.state || this.state.phase !== 'warmup')
      return { buyAllowed: false, buyReason: '开战后不能购买或更换武器。' };
    if (!live(a)) return { buyAllowed: false, buyReason: '存活时才可以购买。' };
    if (!a.spec.gun) return { buyAllowed: false, buyReason: '感染者不能购买枪械。' };
    return { buyAllowed: true, buyReason: '' };
  }
  buy(id, rawWeapon) {
    const a = this.actors.get(id);
    const available = this.buyStatus(a);
    if (!available.buyAllowed) return { ok: false, message: available.buyReason };
    if (typeof rawWeapon !== 'string') return { ok: false, message: '无效的购买物品。' };
    const weapon = normalizeWeapon(rawWeapon), gun = WEAPONS[weapon];
    const team = a.spec.team === 'human' ? 'CT' : 'T';
    if (!gun || !Object.hasOwn(arsenals, weapon) || ![1, 2].includes(gun.slot) || !canTeamUseWeapon(team, weapon))
      return { ok: false, message: '该枪械不在当前阵营的购买清单中。' };
    const current = a.kit?.slots[gun.slot - 1];
    if (!current || current.id === weapon) return { ok: false, message: '已经装备这把武器。' };
    if (a.money < gun.price) return { ok: false, message: '余额不足。' };
    const primary = gun.slot === 1 ? weapon : a.kit.slots[0].id;
    const pistol = gun.slot === 2 ? weapon : a.kit.slots[1].id;
    const kit = loadout(primary, pistol);
    kit.slot = gun.slot - 1;
    a.kit = kit;
    if (gun.slot === 1) a.weapon = weapon;
    a.money -= gun.price;
    a.ready = Math.max(a.ready, this.state.time + 0.25);
    this.signal('buy', a.id, { weapon, money: a.money });
    return { ok: true, weapon, slot: gun.slot, money: a.money };
  }
  signal = (kind, id, data = {}) => {
    const event = { seq: ++this.serial, kind, id, ...data };
    this.entityViews.record(event, this.actors);
    this.events.push(event);
    if (this.events.length > 128) this.events.shift();
  };
  relocate(a) {
    const peers = [...this.actors.values()]
      .filter((q) => q !== a && live(q))
      .map((q) => ({ ...q.body, team: this.factions.ofActor(q) }));
    a.body = createPlayerState(spawnFor(this.map.spawns, peers, this.factions.ofActor(a), this.factions));
    if (a.form) this.entityViews.clear(a);
  }
  simulate(now) {
    const { phase } = this.state;
    if (phase === 'ended') return;
    const fighting = phase !== 'warmup';
    if (fighting) this.drops.step(now, this.signal);
    const alive = [...this.actors.values()].filter(live);
    if (this.customFactions) for (const a of alive) this.trackFaction(a);
    // All movers start from the same tick. Only the simulation knows which
    // colliders are actors. Ignore the controlled body's own box.
    const scenery = this.sceneProps.items;
    let props = scenery;
    for (const a of alive) if (a.form) {
      if (props === scenery) props = scenery.slice();
      const { x, y, z } = a.body;
      props.push({ id: a.id, form: a.form, x, y, z });
    }
    this.prepareBots(alive, now);
    const commands = [];
    const queue = (a, t, type, extra = {}) =>
      commands.push({
        round: this.round,
        id: a.id,
        life: a.state.life,
        type,
        target: t?.id,
        targetLife: t?.state.life,
        ...extra,
      });
    for (const a of alive) {
      a.now = now;
      if (a.bot) {
        const foes = alive.filter(t => this.factions.between(a, t) === 'hostile');
        // A wind-up cannot follow a hidden target or a former enemy.
        if (a.pending && a.botTarget && (!this.entityViews.canIdentify(a, a.botTarget) ||
            (this.customFactions && !foes.some(t => t.id === a.botTarget)))) a.pending = null;
        this.botInput(a, foes, this.botWorlds.forViewer(a, this.frames));
      } else if (this.frames - a.lastInput > 12 || a.state.disconnectedAt !== null) a.input = {};
      const skill = skillPressed(a);
      if (!a.bot) {
        a.held = a.input;
        // Held fire repeats. A held throw or skill must not consume the next charge.
        a.input = { ...a.input, throw: false, skill: false, ...a.edges };
        a.edges = {};
      }
      const { body: b, input: i, spec } = a;
      const scale = speedScale(a, now);
      stepRole(b, { ...i, speedScale: scale }, spec.jump, a.form,
        a.form ? props.filter(p => p.id !== a.id) : props, a.anchored);
      if (b.outOfWorld || b.y < -8) this.relocate(a);
      if (skill && spec.skill && fighting) queue(a, null, spec.skill);
    }
    separateActors(alive, scenery);
    const release = () => {
      for (const a of alive)
        if (a.held) {
          a.input = a.held;
          a.held = null;
        }
    };
    if (!fighting) {
      for (const a of alive) {
        if (!a.bot && a.state.disconnectedAt === null && a.input.slot !== undefined) selectWeapon(a);
      }
      release();
      return;
    }
    // Skills resolve before hit queries. An old-life action cannot survive a transformation.
    if (commands.length) this.resolve(now, commands.splice(0));
    for (const a of alive) {
      if (a.state.disconnectedAt !== null) continue;
      this.drops.pickup(a, this.signal, this.sceneProps.items);
      combat(a, alive, queue, this.signal, this.utility.simulation, this.poseHistory, this.sceneProps, this.factions);
      this.afterCombat?.(a, now, queue);
    }
    release();
    this.utility.step(dt, this.actors, queue);
    if (commands.length) this.resolve(now, commands);
  }
  snapshot() {
    const { phase, winner, time, morale } = this.state;
    return {
      round: this.round,
      time: fixed(time),
      phase,
      winner,
      remaining: this.remainingSeconds,
      morale,
      events: this.events.slice(),
      drops: this.drops.boxes,
      ...(this.sceneProps.items.length && { props: this.sceneProps.items }),
      // Older clients only unpack the leading three position fields.
      grenades: this.grenades.map((g) => [fixed(g.x),fixed(g.y),fixed(g.z),g.id,fixed(g.vx),fixed(g.vy),fixed(g.vz)]),
      players: Array.from(this.actors.values(), (a) => {
        const { id, state: s, body: b } = a;
        return {
          id,
          bot: a.bot,
          ...(a.form ? { form: a.form } : {}),
          life: s.life,
          role: s.role,
          hp: Math.ceil(s.hp),
          maxHp: s.maxHp,
          status: s.status,
          score: s.score,
          level: s.level,
          down: s.respawnAt ? Math.ceil(s.respawnAt - time) : 0,
          shield: shielded(s, time),
          immune: immune(s, time),
          x: fixed(b.x),
          y: fixed(b.y),
          z: fixed(b.z),
          yaw: fixed(b.yaw),
          pitch: fixed(b.pitch),
          height: b.height,
          ladder: !!b.ladderId,
          ground: b.grounded,
          moving: Math.hypot(b.vx, b.vz) > 0.35,
          quiet: !!a.input.walk || b.height < 1.6,
          weapon: a.kit?.slots[a.kit.slot].id ?? null,
          ...(a.throwUntil > time ? { throwUntil: fixed(a.throwUntil) } : {}),
          // Publish one end time, never magazine contents or reserve counts.
          ...(a.kit?.reload > time ? {reloadUntil:fixed(a.kit.reload)} : {}),
        };
      }),
    };
  }
  personal(id) {
    const a = this.actors.get(id);
    if (!a) return null;
    const buy = this.buyStatus(a);
    return {
      kit: a.kit,
      money: a.money,
      buyAllowed: buy.buyAllowed,
      buyReason: buy.buyReason,
      refundable: [],
      readyAt: a.ready,
      cooldown: cooldownSeconds(a.state, this.state.time),
      pickup: a.picking?.at,
      seq: a.lastSeq,
      move: packMovementState(a.body),
      speedScale: speedScale(a, this.state.time),
    };
  }
}
