import { arenaMode } from '../arena-modes.js';
import { say } from '../team-social.js';
import { afkLimits, initAfkState, resetAfkState, isActiveInputMessage, advanceAfk } from '../afk.js';
import { closeAfterNotice } from '../engine/socket-heartbeat.js';
import { RoomLifetime } from '../room-lifecycle.js';
import { SnapshotChannel } from '../engine/snapshot-channel.js';
import { randomUUID, randomInt } from 'node:crypto';
import { arenaBatch } from './projection.js';
import { sentViewTime, tickTime } from '../../shared/snapshot-view.js';
import { arenaPrimary } from '../../shared/arena-weapons.js';
import { tickRate, snapshotTicks, arenaProtocol, arenaRadio, arenaRules } from '../../shared/arena.js';
import { CLIENT_BUILD, RULES_VERSION, ASSET_VERSION } from '../../shared/online-build.js';

// The transport authenticates a seat with a random resume key. The game never receives a client-selected ID.
export class Room {
  constructor(
    key,
    {
      mode = 'infection',
      winTarget,
      password = '',
      antiCheat = null,
      telemetry = null,
      afkKickMs = Math.max(0, Number(process.env.DUST2_AFK_KICK_MS ?? 120000)),
      afkWarnMs = null,
      ...options
    }
  ) {
    this.key = key;
    this.mode = mode;
    this.rules = arenaMode(mode);
    this.totalRounds = this.rules.rounds(winTarget);
    this.password = password;
    this.antiCheat = antiCheat;
    this.telemetry = telemetry;
    this.afk = afkLimits(afkKickMs, afkWarnMs);
    this.afkLastCheck = 0;
    this.options = { ...options, behavior: this.rules.Match.resolveBehavior(options.behavior) };
    if (this.rules.botLimit != null && (!Number.isInteger(options.bots) || options.bots < 0 || options.bots > this.rules.botLimit))
      this.options.bots = this.rules.botLimit;
    this.peers = new Map();
    this.round = 0;
    this.frame = 0;
    this.lifetime = new RoomLifetime({
      clock: () => Math.round((this.frame * 1000) / tickRate),
      paddingMs: 2000,
      onExpire: (peer) => this.release(peer),
    });
    this.wins = { survivors: 0, infected: 0, draw: 0 };
    this.restart = null;
    this.start();
  }
  resetStream(peer) {
    peer.views.clear();
    peer.stream?.reset();
    peer.full = true;
    peer.round = this.round;
    peer.eventCursor = peer.confirmedEvent = this.match.serial;
  }
  acknowledge(peer, ackSid) {
    if (!peer.socket || !peer.stream.usesAck || this.peers.get(peer.secret) !== peer) return;
    const confirmed = peer.stream.acknowledge(ackSid, Date.now());
    if (confirmed) {
      peer.confirmedEvent = confirmed.marker;
      if (confirmed.rtt !== null) this.telemetry?.recordServerRtt(peer.securityId, confirmed.rtt);
    }
    if (ackSid === 0) peer.eventCursor = peer.confirmedEvent;
  }
  hasValidResumeToken(token, playerUid = null) {
    this.lifetime.prune();
    const peer = this.peers.get(token);
    if (!peer) return false;
    return !peer.playerUid || (typeof playerUid === 'string' && peer.playerUid === playerUid.trim());
  }
  securityId(peer) {
    return peer.reportId || this.key + ':' + peer.id;
  }
  securityPlayer(peer) {
    const actor = this.match.actors.get(peer.id);
    const body = actor?.body;
    const kit = actor?.kit;
    return {
      id: this.securityId(peer),
      lifeId: this.round + ':' + actor?.state?.life,
      team: actor?.spec?.team,
      bot: Boolean(actor?.bot),
      alive: actor?.state?.status === 'alive',
      weapon: kit?.slots?.[kit.slot]?.id || (actor?.spec?.gun ? actor.weapon : 'knife'),
      x: body?.x || 0,
      y: body?.y || 0,
      z: body?.z || 0,
      vx: body?.vx || 0,
      vy: body?.vy || 0,
      vz: body?.vz || 0,
      yaw: body?.yaw || 0,
      pitch: body?.pitch || 0,
      crouch: Boolean(body && body.height < 1.6),
      grounded: Boolean(body?.grounded),
    };
  }
  startSecurity(peer, context = {}) {
    if (!this.antiCheat && !this.telemetry) return;
    peer.securityId = this.securityId(peer);
    peer.securityFinished = false;
    const common = {
      playerId: peer.securityId,
      uid: peer.playerUid || null,
      ip: context.ipHash || '',
      banIpHash: context.banIpHash || '',
      name: '#' + peer.id,
      room: this.key,
      mode: this.mode,
      transport: context.transport === 'udp' ? 'udp' : 'ws',
      touchMode: peer.touchMode,
    };
    this.telemetry?.startSession(common);
    const socket = peer.socket;
    this.antiCheat?.startSession({
      ...common,
      verifiedUid: context.verifiedUid,
      ipHash: context.ipHash || '',
      onKick: ({ message }) => {
        if (peer.socket !== socket) return;
        peer.securityKicked = true;
        if (socket?.readyState === 1) {
          socket.send(JSON.stringify({ type: 'error', code: 'ANTICHEAT_KICK', message }));
          closeAfterNotice(socket, 1008, 'Anti-cheat');
        }
      },
    });
  }
  checkAfk(wallNow = Date.now()) {
    if (!this.afk.kickMs || (this.afk.kickMs >= 5000 && wallNow - this.afkLastCheck < 1000)) return;
    this.afkLastCheck = wallNow;
    for (const peer of this.peers.values()) {
      const socket = peer.socket;
      if (socket?.readyState !== 1) continue;
      const actor = this.match.actors.get(peer.id);
      const playing = !peer.waiting && actor?.state.status === 'alive' && this.match.state.phase !== 'ended' &&
        !this.rules.allowStill?.(this.match, actor);
      const kicked = advanceAfk(peer, wallNow, this.afk, playing, (code, message) =>
        socket.send(JSON.stringify({ type: 'error', code, message })));
      if (!kicked) continue;
      this.disconnect(peer, socket, true);
      closeAfterNotice(socket, 1000, 'AFK');
    }
  }
  finishSecurity(peer, reason = 'disconnect') {
    if (!peer.securityId || peer.securityFinished) return;
    peer.securityFinished = true;
    this.telemetry?.finishSession(peer.securityId, reason);
    this.antiCheat?.endSession(peer.securityId);
  }
  securityEvents(events) {
    if ((!this.antiCheat && !this.telemetry) || !Array.isArray(events) || !events.length) return;
    // Network recovery can replay up to 128 events. Observers consume each once per round.
    if (events.at(-1).seq <= this.securityCursor) return;
    const players = new Map();
    const identities = new Map();
    const eventId = (id) => identities.get(id) || 'bot:' + id;
    for (const peer of this.peers.values()) {
      if (!peer.waiting && peer.socket) {
        players.set(peer.securityId, this.securityPlayer(peer));
        identities.set(peer.id, peer.securityId);
      }
    }
    const mapped = [];
    for (const event of events) {
      if (event.seq <= this.securityCursor) continue;
      this.securityCursor = event.seq;
      const actor = event.by ? this.match.actors.get(event.by) : this.match.actors.get(event.id);
      const source = event.kind === 'shot' ? event.id : event.by;
      const actorId = source ? eventId(source) : null;
      const victimId = event.id ? eventId(event.id) : null;
      if (event.kind === 'shot' && actorId) {
        mapped.push({
          type: 'shot',
          shooterId: actorId,
          aim: { yaw: actor?.body?.yaw || 0, pitch: actor?.body?.pitch || 0 },
        });
      } else if (event.kind === 'hit' && actorId && victimId) {
        mapped.push({
          type: 'hit',
          shooterId: actorId,
          targetId: victimId,
          damage: event.damage,
          weapon: event.weapon || actor?.kit?.slots?.[actor.kit.slot]?.id || 'knife',
          headshot: Boolean(event.head),
        });
      } else if (['down', 'eliminate', 'infect'].includes(event.kind) && actorId && victimId) {
        mapped.push({
          type: 'kill',
          killerId: actorId,
          victimId,
          weapon: event.weapon || actor?.kit?.slots?.[actor.kit.slot]?.id || 'knife',
          headshot: Boolean(event.head),
        });
      }
    }
    if (!mapped.length) return;
    this.telemetry?.observeRoomEvents({ players }, mapped);
    this.antiCheat?.observeRoomEvents({ players }, mapped, Date.now());
  }
  viewer(peer) {
    return peer.waiting ? null : this.match.actors.get(peer.id);
  }
  chat(peer, { channel, text }) {
    const actor = this.match.actors.get(peer.id);
    if (!actor || peer.waiting || !arenaRadio.includes(text))
      return { ok: false, message: '请在入场后使用快捷指令' };
    const team = actor.spec.team === 'human' ? 'CT' : 'T';
    const speaker = { id: peer.id, name: '#' + peer.id, team, alive: actor.state.status === 'alive', chatRate: peer.chatRate };
    // Resolve recipients at send time. Never put team radio in the public snapshot.
    const result = say({
      players: new Map([[peer.id, speaker]]),
      clock: Date.now,
      emit: (type, event) => {
        const packet = JSON.stringify({ type, ...event });
        for (const recipient of this.peers.values()) {
          if (recipient.waiting || recipient.socket?.readyState !== 1) continue;
          const other = this.viewer(recipient);
          if (!this.match.entityViews.canIdentify(other, peer.id)) continue;
          if (!other || (event.audienceTeam && this.match.factions.between(actor, other) !== 'ally')) continue;
          recipient.socket.send(packet);
        }
      },
    }, peer.id, text, channel);
    peer.chatRate = speaker.chatRate;
    return result;
  }
  holdsSeat(token) {
    this.lifetime.prune();
    return this.peers.has(token);
  }
  get complete() {
    return this.round >= this.totalRounds && Boolean(this.match.state.winner);
  }
  get joinable() {
    return !this.complete && this.peers.size < this.seatIds.length &&
      this.rules.canJoin(this.match, this.round >= this.totalRounds);
  }
  directoryEntry() {
    const capacity = this.seatIds.length;
    const humans = [...this.peers.values()].filter((p) => p.socket).length;
    return {
      code: this.key,
      mode: this.mode,
      humans,
      capacity,
      ...this.rules.directory(this.match, humans, this.totalRounds),
      locked: Boolean(this.password),
      joinable: this.joinable,
      phase: this.complete ? 'matchEnded' : this.match.state.phase,
      round: this.round,
    };
  }
  start() {
    const { sceneProps = [], ...options } = this.options;
    const match = new this.rules.Match({ ...options,
      ...this.rules.nextRound?.(this.match), seed: randomInt(0x100000000), round: this.round + 1 });
    for (const [index, spec] of sceneProps.entries()) {
      if (!match.spawnProp(spec)) throw Error('Invalid scene prop at index ' + index);
    }
    this.match = match;
    this.round++;
    this.seatIds = this.rules.seats(this.match);
    this.restart = null;
    this.published = 0;
    this.securityCursor = 0;
    for (const peer of this.peers.values()) {
      this.resetStream(peer);
      if (!peer.socket) {
        peer.waiting = true;
        continue;
      }
      peer.waiting = false;
      this.match.link(peer.id, true, peer.weapon);
    }
  }
  connect(socket, join, context = {}) {
    if (join.mode !== undefined && join.mode !== this.mode) throw Error('房间玩法不匹配');
    if (join.version !== arenaProtocol) throw Error('客户端版本不匹配');
    const weapon = arenaPrimary(join.weapon);
    this.lifetime.prune();
    let peer = this.peers.get(join.resumeToken);
    const resumed = Boolean(peer);
    if (resumed && !this.hasValidResumeToken(join.resumeToken, join.playerUid))
      throw Error('席位与账号不匹配');
    if (!resumed && join.resumeOnly === true) throw Error('席位已释放，请重新加入房间。');
    if (peer?.socket) throw Error('该席位仍在线');
    if (!peer) {
      if (!this.joinable) throw Error('房间已满或当前阶段不能加入');
      const occupied = new Set([...this.peers.values()].map((p) => p.id));
      const id = this.seatIds.find((k) => !occupied.has(k));
      if (!id) throw Error('房间人数已满，请换房');
      const playerUid = typeof join.playerUid === 'string' && /^[A-Za-z0-9._:@-]{1,128}$/.test(join.playerUid.trim())
        ? join.playerUid.trim()
        : null;
      peer = {
        id,
        reportId: randomUUID(),
        secret: randomUUID(),
        weapon,
        playerUid,
        touchMode: join.touchMode === 1,
        buyAt: -Infinity,
        waiting: this.rules.waitsForRound(this.match),
      };
      this.peers.set(peer.secret, peer);
    }
    if (resumed) {
      if (typeof join.playerUid === 'string' && /^[A-Za-z0-9._:@-]{1,128}$/.test(join.playerUid.trim()))
        peer.playerUid = join.playerUid.trim();
      peer.touchMode = join.touchMode === 1;
    }
    if (this.match.state.phase === 'warmup') peer.waiting = false;
    peer.securityKicked = false;
    // Attribute events between publications before this seat gains a new session.
    if (this.lifetime.empty) this.securityCursor = this.match.serial;
    else this.securityEvents(this.match.events);
    peer.socket = socket;
    initAfkState(peer, Date.now());
    peer.views = new Map();
    peer.stream = new SnapshotChannel(join);
    peer.propMoves = peer.stream.usesAck && join.propMoves === 1;
    this.resetStream(peer);
    this.lifetime.joined(peer.secret);
    if (!peer.waiting) this.match.link(peer.id, true, peer.weapon);
    this.startSecurity(peer, context);
    socket.send(
      JSON.stringify({
        type: 'welcome',
        radio: true,
        mode: this.mode,
        clientBuild: CLIENT_BUILD,
        rulesVersion: RULES_VERSION,
        assetVersion: ASSET_VERSION,
        ackDelta: peer.stream.usesAck ? 1 : 0,
        ...(peer.propMoves && { propMoves: 1 }),
        id: peer.id,
        resumeToken: peer.secret,
        reconnectGraceMs: arenaRules.grace * 1000,
        resumed,
        room: this.key,
        locked: Boolean(this.password),
        capacity: this.seatIds.length,
        tickRate,
        snapshotRate: tickRate / snapshotTicks,
        movementProtocol: 1,
        shotProtocol: 1,
        version: arenaProtocol,
      })
    );
    return peer;
  }
  // Map insertion order preserves the host through a short disconnect.
  // Only the owner gets settings, never disclose a masked host's seat ID.
  setBots(peer, bots, now = Date.now()) {
    const limit = this.rules.botLimit;
    if (limit == null || !peer?.socket || this.peers.values().next().value !== peer)
      return { ok: false, message: '只有房主可以设置人机数量' };
    if (!Number.isInteger(bots) || bots < 0 || bots > limit)
      return { ok: false, message: '人机数量超出范围' };
    if (now - (peer.setBotsAt ?? -Infinity) < 250) return { ok: false, message: '设置过于频繁' };
    if (this.match.state.phase !== 'warmup' && this.round >= this.totalRounds)
      return { ok: false, message: '末局已开始' };
    this.match.setBots(bots);
    peer.setBotsAt = now;
    this.options.bots = bots;
    return { ok: true, message: this.match.state.phase === 'warmup' ? '人机数量已更新' : '人机数量将在下局更新' };
  }
  release(peer) {
    if (peer.socket || this.peers.get(peer.secret) !== peer) return;
    this.peers.delete(peer.secret);
    if (!peer.waiting) {
      this.match.resetEntityView(this.match.actors.get(peer.id));
      this.rules.release(this.match, peer.id, peer.afkKicked);
    }
  }
  detach(peer, reason) {
    this.finishSecurity(peer, reason);
    peer.socket = null;
    peer.stream = null;
    peer.views.clear();
  }
  // A stopped or failed host will never advance reservations again. Do not
  // invoke match logic here, since a simulation failure can trigger disposal.
  dispose(reason) {
    if (reason === 'shutdown') this.securityEvents(this.match.events);
    for (const peer of this.peers.values()) this.detach(peer, reason);
    this.peers.clear();
    this.lifetime.held.clear();
  }
  disconnect(peer, socket, left = false) {
    if (peer.socket !== socket || this.peers.get(peer.secret) !== peer) return;
    this.securityEvents(this.match.events);
    if (peer.securityKicked) left = true;
    const reason = peer.afkKicked ? 'afk_kick' : peer.securityKicked ? 'ac_kick' : left ? 'normal' : 'disconnect';
    this.detach(peer, reason);
    if (!peer.waiting) this.match.link(peer.id, false);
    if (left) this.release(peer);
    else this.lifetime.reserve(peer.secret, peer, arenaRules.grace * 1000);
    if (![...this.peers.values()].some((p) => p.socket)) this.lifetime.vacant();
  }
  input(peer, msg) {
    if (peer.waiting || !peer.socket || this.peers.get(peer.secret) !== peer) return false;
    // Only use a frame sent to this seat during this life. A client never
    // supplies a timestamp, an enemy position or an amount of compensation.
    const receivedAt = Date.now();
    const viewTime = sentViewTime(peer.views, msg, snapshotTicks);
    const player = this.securityPlayer(peer);
    const actor = this.match.actors.get(peer.id);
    if (!this.match.acceptsInput(actor, msg)) {
      this.telemetry?.recordInput(peer.securityId, msg, false, player.alive, receivedAt);
      return false;
    }
    const input = this.match.normalizeInput(msg, viewTime);
    this.antiCheat?.onInput(player, input, msg, receivedAt);
    if (viewTime !== null) {
      // Both values are round-relative milliseconds. The last argument is the wall clock for evidence.
      this.antiCheat?.observeViewTime(peer.securityId, {
        viewTime, receivedAt: tickTime(this.match.frames, tickRate), maxAllowedRewindMs: 200,
      }, receivedAt);
    }
    if (input.fire && !actor.input.fire && actor.spec.gun && player.alive && this.match.state.phase !== 'warmup') {
      const last = Array.isArray(msg.moves) ? msg.moves.at(-1) : null;
      const shot = { ...input, seq: msg.seq, shotId: msg.seq };
      if (Number.isFinite(last?.yaw) && Math.abs(last.yaw) <= 2 * Math.PI && Number.isFinite(last.pitch))
        shot.moves = [last];
      const check = this.antiCheat?.evaluateShot(player, shot, { receivedAt }, receivedAt);
      if (check && !check.allow) {
        input.fire = false;
        this.telemetry?.recordShotRejected(peer.securityId, check.reason, receivedAt);
      } else if (check?.shot && actor.edges.shotId == null) {
        // A press is not a discharge. This edge is consumed on the next tick,
        // never replicated, and never inherited by held fire or a later life.
        actor.edges.confirmGunHit = (victim, event, killed) => {
          this.antiCheat.confirmShotHit(check.shot, this.securityPlayer(peer), {
            ...victim.body, id: victim.id, bot: victim.bot, team: victim.spec.team,
          }, { weapon: event.weapon, headshot: event.head, killed });
        };
      }
    }
    const accepted = this.match.applyInput(actor, input);
    this.telemetry?.recordInput(peer.securityId, input, accepted, player.alive, receivedAt);
    // Infection slots are zero-based. Map its secondary actions to the common controls.
    const active = isActiveInputMessage(peer, {
      ...input, slot: input.slot === undefined ? 0 : input.slot + 1,
      fire2: input.alt, interact: input.use || input.skill || input.throw,
    });
    if (accepted && active) resetAfkState(peer, receivedAt);
    return accepted;
  }
  buy(peer, weapon) {
    if (!peer || this.peers.get(peer.secret) !== peer || peer.waiting)
      return { ok: false, message: '当前席位还不能购买武器。' };
    const now = (this.frame * 1000) / tickRate;
    if (now - peer.buyAt < 250) return { ok: false, code: 'BUY_RATE', message: '购买操作过于频繁。' };
    peer.buyAt = now;
    resetAfkState(peer, Date.now());
    const result = this.match.buy(peer.id, weapon);
    if (result.ok && result.slot === 1) peer.weapon = result.weapon;
    return result;
  }
  refund(peer, weapon) {
    if (!peer || this.peers.get(peer.secret) !== peer || peer.waiting)
      return { ok: false, message: '当前席位还不能退还武器。' };
    return this.match.refund(peer.id, weapon);
  }
  // Manual stepping for simulations uses the same phases as the worker.
  tick() {
    this.advance();
    if (this.frame % snapshotTicks === 0) this.publish();
  }
  advance() {
    this.frame++;
    if (this.restart !== null && this.frame >= this.restart) {
      if (this.complete) return;
      this.start();
    }
    // Return an expired warmup seat to its bot before advancing the round.
    this.lifetime.prune();
    this.match.step();
    this.checkAfk();
    if (this.frame % tickRate === 0) {
      for (const peer of this.peers.values()) {
        if (peer.socket) this.telemetry?.samplePlayerSpeed(this.securityPlayer(peer));
      }
    }
    if (this.match.state.winner && this.restart === null) {
      const winner = this.match.state.winner;
      this.wins[this.rules.winningSide?.(winner, this.round) ?? winner]++;
      // Per-session recap, never keyed by a slot that a newcomer may inherit.
      if (this.match.roundSummary) for (const peer of this.peers.values()) {
        if (peer.waiting) continue;
        const result = this.match.roundSummary(peer.id);
        if (result) (peer.results ??= []).push(result);
      }
      this.restart = this.frame + tickRate * 6;
    }
  }
  publish(now = Date.now()) {
    // Keep the simulation running during the grace period, without building
    // public snapshots or attributing offline events to a returning player.
    if (this.lifetime.empty) {
      this.securityCursor = this.match.serial;
      return;
    }
    this.published++;
    const current = { ...this.match.snapshot(), type: 'snapshot', room: this.key, tick: this.match.frames };
    for (const peer of this.peers.values()) {
      if (!peer.waiting && peer.socket) {
        const player = current.players.find(p => p.id === peer.id);
        if (player && !player.bot) player.reportId = peer.reportId;
      }
    }
    const time = this.match.recordPoses();
    const events = current.events;
    this.securityEvents(events);
    current.events = [];
    // Private ammo and inventory stay outside the shared public snapshot.
    current.drops = current.drops.slice();
    let publicBatch;
    for (const peer of this.peers.values()) {
      const socket = peer.socket;
      if (!socket || socket.readyState !== 1) continue;
      if (peer.round !== this.round) this.resetStream(peer);
      if (socket.bufferedAmount > 128 * 1024 || socket.gatewayBufferedBytes > 128 * 1024) {
        if (socket.bufferedAmount > 512 * 1024) socket.terminate();
        peer.full = true;
        continue;
      }
      const viewer = this.viewer(peer);
      const { key, masked } = this.match.entityViews.scope(viewer);
      if (peer.scope !== undefined && peer.scope !== key) {
        // In a masked stream eventsFor checks the audience at emission. Keep
        // new-scope events already emitted after e.g. a disguise change this
        // tick. Public streams have no such filter, so discard their backlog.
        const cursor = peer.eventCursor;
        this.resetStream(peer);
        if (masked) peer.eventCursor = peer.confirmedEvent = cursor;
        peer.viewEpoch = (peer.viewEpoch ?? 0) + 1;
      }
      peer.scope = key;
      // Public matches keep one shared patch cache. Restricted views can
      // have identical current masks but different historical permissions.
      const batch = masked
        ? arenaBatch(current, this.match.entityViews.eventsFor(events, viewer, key), masked, this.match.grenades,
          this.match.concealSeconds?.(viewer))
        : (publicBatch ??= arenaBatch(current, events));
      const state = batch.encode(peer, now, peer.full || this.published % 45 === 0, this.match.serial);
      if (!state) continue;
      socket.send(
        JSON.stringify({
          type: 'frame',
          state,
          me: peer.waiting ? null : this.match.personal(peer.id, peer.results),
          ...(this.rules.botLimit != null && this.peers.values().next().value === peer &&
            { desiredBots: this.options.bots }),
          totalRounds: this.totalRounds,
          wins: this.wins,
          waiting: peer.waiting,
        })
      );
      if (!peer.waiting) {
        peer.views.set(current.tick, {
          round: current.round,
          life: this.match.actors.get(peer.id).state.life,
          time,
        });
        // Eight 15 Hz frames cover network jitter. The hit query separately caps rewind at 200 ms.
        if (peer.views.size > 8) peer.views.delete(peer.views.keys().next().value);
      }
      peer.eventCursor = this.match.serial;
      peer.full = false;
    }
  }
}
