import { ArenaMatch } from '../infection/match.js';
import { distance, eye, push } from '../infection/combat.js';
import { follow, steer } from '../infection/bot-navigation.js';
import { createPlayerState } from '../../shared/physics.js';
import { infectionRules, tickRate } from '../../shared/infection.js';
import { matchModes } from '../../shared/match-modes.js';
import { pyramid } from './pyramid.js';

const capacity = matchModes.modes.pve.capacity;
const seats = Object.freeze(Array.from({ length: capacity }, (_, index) => String(index + 1)));
const { lanes, waves, objectiveAttack } = pyramid;
const live = (a) => a.state.status === 'alive';
function defenderSpawn(id) {
  const { x, y, z, yaw, spacing } = pyramid.defenderLine;
  return { x: x + (Number(id) - (capacity + 1) / 2) * spacing, y, z, yaw };
}
// A body outside the bot's audience can still stop it physically. React
// only to our own lost progress, never to the hidden position or identity.
function bypassContact(a) {
  const { x, z, grounded } = a.body;
  const progress = a.progress;
  if (!grounded || !progress) {
    a.progress = { x, z, at: a.now, until: 0, side: 1 };
    return;
  }
  if (a.now - progress.at >= 0.4) {
    if (Math.hypot(x - progress.x, z - progress.z) < 0.15) {
      progress.side *= -1;
      progress.until = a.now + 0.4;
    }
    progress.x = x;
    progress.z = z;
    progress.at = a.now;
  }
  if (a.now < progress.until) {
    a.input.right = progress.side;
    a.input.forward = 0.5;
  }
}

const actorState = (id, role, hp) => ({
  id, role, hp, maxHp: hp, life: 1, level: 1, score: 0, status: 'alive',
  disconnectedAt: null, shieldUntil: 0, immuneUntil: 0, readyAt: 0,
});

export class PveMatch extends ArenaMatch {
  constructor(options) {
    const players = seats.map(id => ({ ...actorState(id, 'scout', 100), hp: 0, status: 'out', life: 0 }));
    super({ ...options, state: { players, time: 0, phase: 'warmup', winner: null, deadline: pyramid.warmupSeconds, morale: 0 } });
    this.playerIds = seats;
    this.members = new Set();
    this.objective = { ...pyramid.objective, hp: pyramid.objective.maxHp };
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
    if (this.state.phase === 'warmup')
      Object.assign(a.state, { hp: a.state.maxHp, status: 'alive', life: a.state.life + 1 });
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
    a.money = infectionRules.startingMoney;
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
  botInput(a, targets, { nav, world } = this) {
    const b = a.body;
    const input = a.input = { yaw: b.yaw, pitch: 0 };
    const victim = targets.find(t => world.canIdentify(a, t) && distance(b, t.body) < 2 &&
      !world.blocked(b, t.body) && world.clearLine(eye(b), eye(t.body)));
    a.botTarget = victim?.id;
    if (victim) {
      a.progress = null;
      input.yaw = Math.atan2(b.x - victim.body.x, b.z - victim.body.z);
      input.fire = true;
      return;
    }
    if (distance(b, this.objective) < 1.2 && this.clearStrike(b)) return;
    // Once committed to a detour, don't cut back through a low map wall
    // simply because the last crate cleared the direct eye ray.
    const following = a.route?.layout === world.items && a.route.points.length;
    if (nav && (following || world.blocked(b, this.objective, 0.08) ||
        !world.clearLine(eye(b), { ...this.objective, y: 1 }))) {
      a.progress = null;
      follow(a, nav, this.objective);
    } else {
      a.route = null;
      input.yaw = Math.atan2(b.x - this.objective.x, b.z - this.objective.z);
      steer(b, input, this.objective);
      bypassContact(a);
    }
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
      const hit = { by: a.id, head: !!c.head, weapon: c.weapon || 'knife', damage: Math.min(t.state.hp, damage) };
      t.state.hp -= hit.damage;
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
      else if (distance(a.body, this.objective) <= objectiveAttack.range &&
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
    view.remaining = this.state.winner ? 0 : Math.ceil(this.state.deadline - this.state.time);
    view.pve = {
      wave: this.wave, waves: this.waves, reason: this.reason, objective: { ...this.objective },
      remaining: this.remaining,
    };
    return view;
  }
}
