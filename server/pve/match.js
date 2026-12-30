import { ArenaMatch, live } from '../engine/arena-match.js';
import { resolveCombat } from '../engine/combat-events.js';
import { push, startLife } from '../engine/actor-effects.js';
import { DamageableObjective } from '../engine/objectives.js';
import { GroupSteering } from '../engine/group-steering.js';
import { assault } from './bots.js';
import { createPlayerState } from '../../shared/physics.js';
import { infectionRoles } from '../../shared/infection.js';
import { arenaRules, tickRate } from '../../shared/arena.js';
import { matchModes } from '../../shared/match-modes.js';
import { pyramid } from './pyramid.js';
import { resolveWaves } from './waves.js';

const capacity = matchModes.modes.pve.capacity;
const seats = Object.freeze(Array.from({ length: capacity }, (_, index) => String(index + 1)));
const { lanes, objectiveAttack } = pyramid;

export function defenderCatalog(available, roster) {
  return resolveWaves(available, roster).catalog;
}

function defenderSpawn(id) {
  const { x, y, z, yaw, spacing } = pyramid.defenderLine;
  return { x: x + (Number(id) - (capacity + 1) / 2) * spacing, y, z, yaw };
}
const actorState = (id, role, hp) => ({
  id, role, hp, maxHp: hp, life: 1, level: 1, score: 0, status: 'alive',
  disconnectedAt: null, shieldUntil: 0, immuneUntil: 0, readyAt: 0,
});

export class PveMatch extends ArenaMatch {
  constructor({ catalog: available = infectionRoles, roster, ...options }) {
    const { catalog, waves } = resolveWaves(available, roster);
    const players = seats.map(id => ({ ...actorState(id, 'scout', 100), hp: 0, status: 'out', life: 0 }));
    super({
      ...options, catalog, startingMoney: arenaRules.startingMoney,
      // Both modes use the same supply schedule, independent of the shorter
      // initial countdown and intermissions in this mode.
      supplyStart: pyramid.supplyStart,
      state: { players, time: 0, phase: 'warmup', winner: null, deadline: pyramid.warmupSeconds, morale: 0 },
    });
    this.playerIds = seats;
    this.onCombat = options.onCombat;
    this.members = new Set();
    this.behavior = Object.freeze({ ...pyramid.behavior, ...options.behavior });
    this.objective = new DamageableObjective(pyramid.objective, objectiveAttack);
    // The objective keeps its original owner even when a defender switches sides.
    this.objectiveFaction = options.objectiveFaction ?? this.factions.ofActor(this.actors.get(seats[0])) ?? catalog.scout.team;
    if (this.behavior.coordinate) {
      this.group = new GroupSteering(body => this.objective.inReach(this.world, body, 0.2), this.factions);
    }
    this.wave = 1;
    this.wavePlan = waves;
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
    for (const a of this.actors.values()) if (a.waveActor && live(a) && this.attacksObjective(a)) count++;
    return count;
  }
  attacksObjective(a) {
    return this.factions.relation(this.factions.ofActor(a), this.objectiveFaction) === 'hostile';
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
    const { hp, speed, spawnSeconds, role, lane } = this.wavePlan[this.wave - 1];
    // A fixed lane still advances the global spawn sequence.
    const { x, y, z } = lanes[lane ?? (this.nextId - capacity - 1) % lanes.length];
    const id = String(this.nextId++);
    const a = {
      id, bot: true, waveActor: true, state: actorState(id, role, hp),
      body: createPlayerState({ x, y, z, yaw: Math.atan2(x - this.objective.x, z - this.objective.z) }),
    };
    this.reset(a);
    a.spec = { ...a.spec, speed };
    // Alpha uses the same melee AI as other waves, without its infection skill.
    if (a.spec.skill) delete a.spec.skill;
    this.actors.set(id, a);
    this.pending--;
    this.nextSpawn = now + spawnSeconds;
  }
  clearStrike(body) {
    return this.objective.clearStrike(this.world, body);
  }
  prepareBots(alive) {
    this.group?.capture(alive);
  }
  botInput(a, targets, { nav, world } = this) {
    if (!a.waveActor || !this.attacksObjective(a)) {
      a.input = {};
      a.botTarget = a.pending = a.route = null;
      return;
    }
    assault(this, a, targets, nav, world);
  }
  resolve(now, commands) {
    if (this.state.phase !== 'active') return;
    // Hits have already passed the shared ray/arc checks. Resolve all attacks
    // from this step before testing victory, even if their shooter also died.
    const attackers = new Set([...this.actors.values()].filter(live));
    for (const c of commands) {
      const a = this.actors.get(c.id), t = this.actors.get(c.target);
      if (!attackers.has(a) || !t || c.round !== this.round || this.factions.between(a, t) !== 'hostile') continue;
      let damage;
      if (a.spec.claw && c.type === 'claw') damage = 12;
      else if (a.spec.blade && c.type === 'blade') damage = c.heavy ? 130 : 75;
      else if (a.spec.gun && c.type === 'shot' && Number.isSafeInteger(c.damage) && c.damage > 0)
        damage = c.damage;
      else continue;
      // PvE repeats the hit fields on elimination without applying damage twice.
      let hit;
      const result = resolveCombat(a.state, t.state, c, {
        damage, points: 1, head: !!c.head, weapon: c.weapon || 'knife',
      }, event => {
        const { kind, id, by, head, weapon, damage } = event;
        if (kind === 'hit') {
          t.lastCombat = now;
          hit = { by, head, weapon, damage };
        } else t.pending = null;
        this.signal(kind, id, hit);
        this.onCombat?.(event);
      });
      if (result === 'hit' && c.impulse) push(t, c.from ?? a.body, c.impulse, c.head, now);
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
      if (!a.waveActor) continue;
      // A wave actor that joins the defenders or becomes neutral leaves the
      // assault without awarding a kill or blocking the next wave.
      if (!live(a) || !this.attacksObjective(a)) {
        this.entityViews.clear(a);
        this.actors.delete(a.id);
      } else if (!a.botTarget && !a.input.breach) this.objective.strike(this.world, a, now);
    }
    if (this.objective.destroyed) return this.finish('objective');
    if (![...this.members].some(id => live(this.actors.get(id)))) return this.finish('wipe');
    if (this.remaining) {
      if (now >= this.state.deadline) this.finish('timeout');
      return;
    }
    if (this.wave === this.waves) return this.finish('cleared');
    this.wave++;
    this.pending = this.wavePlan[this.wave - 1].count;
    this.state.phase = 'warmup';
    this.state.deadline = now + pyramid.intermissionSeconds;
    this.grenades.length = 0;
    for (const id of this.members) this.preparePlayer(this.actors.get(id));
  }
  snapshot() {
    const view = super.snapshot();
    view.players = view.players.filter(p => this.members.has(p.id) || this.actors.get(p.id)?.waveActor);
    view.pve = {
      wave: this.wave, waves: this.waves, reason: this.reason, objective: this.objective.snapshot(),
      remaining: this.remaining,
    };
    return view;
  }
}
