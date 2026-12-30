import { ArenaMatch, live } from '../engine/arena-match.js';
import { distance } from '../engine/arena-world.js';
import { damageHealth, push, startLife } from '../engine/actor-effects.js';
import { GroupSteering } from '../engine/group-steering.js';
import { assault } from './bots.js';
import { createPlayerState } from '../../shared/physics.js';
import { infectionRoles } from '../../shared/infection.js';
import { arenaRules, tickRate } from '../../shared/arena.js';
import { matchModes } from '../../shared/match-modes.js';
import { pyramid } from './pyramid.js';

const capacity = matchModes.modes.pve.capacity;
const seats = Object.freeze(Array.from({ length: capacity }, (_, index) => String(index + 1)));
const { lanes, waves, objectiveAttack } = pyramid;

// The current wave list only spawns carriers. Do not register or prefetch
// the other mode's boss rig for clients joining this arena.
export function defenderCatalog({ scout, carrier }) {
  if (scout?.base !== 'scout' || carrier?.base !== 'carrier') throw Error('Missing defender or attacker role');
  return Object.freeze({ scout, carrier });
}

const defaultRoles = defenderCatalog(infectionRoles);

function defenderSpawn(id) {
  const { x, y, z, yaw, spacing } = pyramid.defenderLine;
  return { x: x + (Number(id) - (capacity + 1) / 2) * spacing, y, z, yaw };
}
const actorState = (id, role, hp) => ({
  id, role, hp, maxHp: hp, life: 1, level: 1, score: 0, status: 'alive',
  disconnectedAt: null, shieldUntil: 0, immuneUntil: 0, readyAt: 0,
});

export class PveMatch extends ArenaMatch {
  constructor({ catalog = defaultRoles, ...options }) {
    const players = seats.map(id => ({ ...actorState(id, 'scout', 100), hp: 0, status: 'out', life: 0 }));
    super({
      ...options, catalog, startingMoney: arenaRules.startingMoney,
      // Both modes use the same supply schedule, independent of the shorter
      // initial countdown and intermissions in this mode.
      supplyStart: pyramid.supplyStart,
      state: { players, time: 0, phase: 'warmup', winner: null, deadline: pyramid.warmupSeconds, morale: 0 },
    });
    this.playerIds = seats;
    this.members = new Set();
    this.behavior = Object.freeze({ ...pyramid.behavior, ...options.behavior });
    this.objective = { ...pyramid.objective, hp: pyramid.objective.maxHp };
    if (this.behavior.coordinate) {
      this.group = new GroupSteering(body =>
        distance(body, this.objective) < objectiveAttack.range - 0.2 && this.clearStrike(body));
    }
    this.wave = 1;
    this.waves = waves.length;
    this.reason = null;
    this.nextId = capacity + 1;
    this.pending = waves[0].count;
    for (const a of this.actors.values()) a.bot = false;
  }
  get hasOnlineDefender() {
    return this.state.players.some(p => p.status === 'alive' && p.disconnectedAt === null);
  }
  get joinable() {
    return !this.state.winner && (this.state.phase === 'warmup' ||
      (this.wave < this.waves && this.hasOnlineDefender));
  }
  get remainingSeconds() {
    return this.state.winner ? 0 : Math.ceil(this.state.deadline - this.state.time);
  }
  get remaining() {
    let count = this.pending;
    for (const a of this.actors.values()) if (a.bot && live(a)) count++;
    return count;
  }
  acceptsInput(a, msg) {
    return super.acceptsInput(a, msg) && live(a) && a.state.disconnectedAt === null && !this.state.winner;
  }
  refund() {
    return { ok: false, message: '守点模式不支持退款。' };
  }
  get reservedPositions() {
    return [...super.reservedPositions, ...seats.map(defenderSpawn), ...lanes, this.objective];
  }
  preparePlayer(a) {
    a.body = createPlayerState(defenderSpawn(a.id));
    if (this.state.phase === 'warmup') {
      startLife(a.state, a.state.maxHp);
      a.state.status = 'alive';
    }
    this.reset(a);
  }
  link(id, connected, weapon) {
    if (!seats.includes(id) || this.state.winner) return;
    const a = this.actors.get(id);
    if (!this.members.has(id)) {
      if (!connected || !this.joinable) return;
      this.members.add(id);
      if (weapon) a.weapon = weapon;
      this.preparePlayer(a);
    }
    a.state.disconnectedAt = connected ? null : this.state.time;
    a.lastSeq = -1;
    a.input = {};
    a.edges = {};
    a.triggerWasDown = false;
  }
  release(id) {
    // The room can retire its token without changing the final scoreboard.
    if (this.state.winner || !this.members.delete(id)) return;
    const a = this.actors.get(id);
    this.entityViews.clear(a);
    Object.assign(a.state, { hp: 0, status: 'out', score: 0, disconnectedAt: null });
    a.money = this.startingMoney;
    a.weapon = 'ak47';
    a.kit = null;
  }
  spawnEnemy(now) {
    const { hp, speed, spawnSeconds } = waves[this.wave - 1];
    const { x, y, z } = lanes[(this.nextId - capacity - 1) % lanes.length];
    const id = String(this.nextId++);
    const a = {
      id, bot: true, state: actorState(id, 'carrier', hp),
      body: createPlayerState({ x, y, z, yaw: Math.atan2(x - this.objective.x, z - this.objective.z) }),
    };
    this.reset(a);
    a.spec = { ...a.spec, speed };
    this.actors.set(id, a);
    this.pending--;
    this.nextSpawn = now + spawnSeconds;
  }
  // The objective is attacked at its base. A waist-high obstacle can block a
  // strike even when the target is visible from the attacker's eye height.
  clearStrike(body) {
    const atBase = p => ({ x: p.x, y: p.y + objectiveAttack.height, z: p.z });
    return this.world.clearLine(atBase(body), atBase(this.objective));
  }
  prepareBots(alive) {
    this.group?.capture(alive);
  }
  botInput(a, targets, { nav, world } = this) {
    assault(this, a, targets, nav, world);
  }
  resolve(now, commands) {
    if (this.state.phase !== 'active') return;
    // Hits have already passed the shared ray/arc checks. Resolve all attacks
    // from this step before testing victory, even if their shooter also died.
    const attackers = new Set([...this.actors.values()].filter(live));
    for (const c of commands) {
      const a = this.actors.get(c.id), t = this.actors.get(c.target);
      if (!attackers.has(a) || !t || !live(t) || a.bot === t.bot || c.round !== this.round ||
          a.state.life !== c.life || t.state.life !== c.targetLife) continue;
      let damage;
      if (a.bot && c.type === 'claw') damage = 12;
      else if (!a.bot && c.type === 'blade') damage = c.heavy ? 130 : 75;
      else if (!a.bot && c.type === 'shot' && Number.isSafeInteger(c.damage) && c.damage > 0)
        damage = c.damage;
      else continue;
      const hit = { by: a.id, head: !!c.head, weapon: c.weapon || 'knife', damage: damageHealth(t.state, damage) };
      t.lastCombat = now;
      this.signal('hit', t.id, hit);
      if (t.state.hp === 0) {
        t.state.status = 'out';
        t.pending = null;
        a.state.score++;
        this.signal('eliminate', t.id, hit);
      } else if (c.impulse) push(t, c.from ?? a.body, c.impulse, c.head, now);
    }
  }
  finish(reason) {
    this.reason = reason;
    this.state.phase = 'ended';
    this.state.winner = reason === 'cleared' ? 'survivors' : 'infected';
    this.signal('result', this.state.winner);
  }
  step() {
    if (this.state.winner) return;
    // Spectators cannot resume a fight while all living defenders are offline.
    // The room's independent clock expires reservations even while paused.
    if (!this.hasOnlineDefender) {
      if (this.members.size && this.state.phase === 'active' && !this.state.players.some(p => p.status === 'alive'))
        this.finish('wipe');
      return;
    }
    const now = this.state.time = ++this.frames / tickRate;
    if (this.state.phase === 'warmup' && now >= this.state.deadline) {
      this.state.phase = 'active';
      this.state.deadline = now + pyramid.waveSeconds;
      this.nextSpawn = now;
    }
    if (this.state.phase === 'active' && this.pending && now >= this.nextSpawn) this.spawnEnemy(now);
    this.simulate(now);
    if (this.state.phase !== 'active') return;
    for (const a of this.actors.values()) {
      if (!a.bot) continue;
      if (!live(a)) {
        this.entityViews.clear(a);
        this.actors.delete(a.id);
      }
      else if (!a.botTarget && !a.input.breach && distance(a.body, this.objective) <= objectiveAttack.range &&
          now >= (a.nextStrike ?? 0) && this.clearStrike(a.body)) {
        this.objective.hp = Math.max(0, this.objective.hp - objectiveAttack.damage);
        a.nextStrike = now + objectiveAttack.intervalSeconds;
      }
    }
    if (!this.objective.hp) return this.finish('objective');
    if (![...this.members].some(id => live(this.actors.get(id)))) return this.finish('wipe');
    if (this.remaining) {
      if (now >= this.state.deadline) this.finish('timeout');
      return;
    }
    if (this.wave === this.waves) return this.finish('cleared');
    this.wave++;
    this.pending = waves[this.wave - 1].count;
    this.state.phase = 'warmup';
    this.state.deadline = now + pyramid.intermissionSeconds;
    this.grenades.length = 0;
    for (const id of this.members) this.preparePlayer(this.actors.get(id));
  }
  snapshot() {
    const view = super.snapshot();
    view.players = view.players.filter(p => p.bot || this.members.has(p.id));
    view.pve = {
      wave: this.wave, waves: this.waves, reason: this.reason, objective: { ...this.objective },
      remaining: this.remaining,
    };
    return view;
  }
}
