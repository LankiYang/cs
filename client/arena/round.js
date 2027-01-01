import { unpackMovementState } from '../../shared/movement-commands.js';
import { MovementPrediction } from '../movement-prediction.js';
import { stepRole } from '../../shared/arena-physics.js';
import { raycastWorld } from '../../shared/physics.js';
import { replaceRoomUrl } from '../room-history.js';
import WeaponWorker from '../remote-weapon-worker.js?worker&inline';
import { RemoteWeaponGeometry } from '../remote-weapon-geometry.js';
import { parseMatchRoute, lobbyHref, getStaticRuntime } from '../../shared/static-runtime.js';
import { copyRoomInvite } from '../room-access.js';
import { mountArenaHUD } from './hud.js';
import { handleArenaNotice, itemName, localViewer, arenaUtilityEvent } from './presentation.js';
import { arenaLoadingStep } from './loading.js';
import { arenaPresentation, exclusiveEvents } from './modes.js';
import { matchModes } from '../../shared/match-modes.js';
import { mapRegistry } from '../../shared/map-registry.js';
import { hydrateHomeImages } from '../image-asset-url.js';
import { shotKick, decayKick } from '../shot-prediction.js';
import { aimPitch, eyePosition, accuracyForShot } from '../../shared/aim.js';
import { mobileDevice } from '../device-profile.js';
import { getWeapon } from '../../shared/weapons.js';
import { cs2FovToVertical } from '../../shared/cs2-settings.js';
import { normalizeFlatScale, renderPixelRatio } from '../../shared/render-quality.js';
import { feedback } from './feedback.js';
import { preferences } from '../persistence.js';
import { Crosshair } from '../crosshair.js';
import { shopControls } from '../engine/shop-controls.js';
import { upgradeSelect } from '../tactical-select.js';
import { WeaponShop } from '../shop.js';
import { readLocalEquipment } from '../toy-cloud-progress.js';
import * as T from 'three';
import { arenaShopWeapons } from '../../shared/arena-weapons.js';
import { tickRate } from '../../shared/arena.js';
import { actors, arena, prepareAssets } from './visuals.js';
import { controls } from './input.js';
import './styles.css';
import { arenaConfigPath, arenaLink } from '../match-runtime.js';

const backToLobby = () => location.replace(lobbyHref());
const retryLoad = () => location.reload();

export function createArenaRound({
  mode,
  world,
  camera,
  gunScene,
  gunCamera,
  renderer,
  display,
  remotePlayers,
  observation,
  prediction,
  scope,
  audio,
  music,
  toyProgress,
  weapon,
  entry,
  snapshots,
  sendPacket,
  canSend,
  roomCode,
  recordPlayers,
  onUntrusted,
  leaveMatch,
  failMatch,
}) {
  const presentation = arenaPresentation(mode);
  const $ = (id) => document.getElementById(id);
  let touch = mobileDevice();
  const text = (id, value) => {
    if ($(id).textContent !== String(value)) $(id).textContent = value;
  };
  let sight,
    radar,
    config,
    models,
    room,
    id,
    state,
    me,
    meData,
    waiting,
    playing = false;
  let primaryPendingUntil = 0;
  let renderedView = null,
    lastEvent = 0, lastPrivateHit = 0;
  let seq = 0,
    life = '',
    lastFrame = 0,
    connected = false;

  const crosshair = new Crosshair($('crosshair'), {
    settings: preferences.readJSON('dust2.cs-settings.v1').crosshair,
    getViewport: () => ({ width: innerWidth, height: innerHeight }),
  });

  const route = parseMatchRoute(location.href);
  const mapId = route?.mapId || globalThis.__DUST2_PRIVATE_MAP__?.mapId;
  room = roomCode;
  const sound = feedback(weapon, audio, music);
  const { tone, unlock } = sound;
  // Keep sources alive until their actors have detached. A failed parallel
  // boot or an explicit dispose can also cancel just this round's work.
  const lifetime = new AbortController();
  let disposed = false, preparing, inviteHandler;
  function dispose() {
    if (disposed) return;
    disposed = true;
    playing = connected = false;
    entry.removeEventListener('abort', dispose);
    hostControl?.dispose();
    modeView?.dispose();
    modeHUD?.dispose();
    models?.dispose();
    models = null;
    lifetime.abort();
    window.removeEventListener('resize', resize);
    crosshair.dispose();
    for (const id of ['cancel-load', 'back-load']) {
      if ($(id).onclick === leave) $(id).onclick = backToLobby;
    }
    for (const id of ['invite-button', 'pause-invite']) {
      if (inviteHandler && $(id).onclick === inviteHandler) $(id).onclick = null;
    }
    inviteHandler = null;
    shop.dispose();
    $('buy-menu').hidden = true;
    input.stop();
    input.chat.dispose();
    sound.dispose();
    remotePlayers.clear();
    prediction.reset();
    observation.reset();
    movement.reset();
    predictedBody = sight = radar = config = null;
    renderedView = roster = spectator = null;
    state = me = meData = null;
  }
  function leave() {
    leaveMatch();
    backToLobby();
  }
  $('cancel-load').onclick = $('back-load').onclick = leave;
  $('retry-load').onclick = retryLoad;
  $('loading-screen').hidden = false;
  hydrateHomeImages();

  const time = () => performance.now() / 1000;
  const notice = (message) => display.toast(message);
  const localEquipment = readLocalEquipment();
  const shopPlayer = () => {
    const kit = meData?.kit;
    const team = me ? teamOf(me) : 'CT';
    return {
      id,
      team,
      alive: Boolean(me && !waiting && me.status === 'alive'),
      money: meData?.money || 0,
      buyAllowed: meData?.buyAllowed === true,
      buyReason: meData?.buyReason || '',
      inventory: kit?.slots.map((slot) => slot.id) || [],
      utilityCounts: {},
      armor: 0,
      helmet: false,
      defuseKit: false,
      refundable: [],
      skins: localEquipment.skins,
      shopWeapons: arenaShopWeapons(team),
    };
  };
  const shop = new WeaponShop($('buy-menu'), {
    buy: (weapon) => sendPacket({ type: 'buy', weapon }),
    refund: (weapon) => sendPacket({ type: 'refund', weapon }),
    request: () => notice(modeLabel + '不支持给队友发枪'),
    donate: () => notice(modeLabel + '不支持给队友发枪'),
    close: () => buyMenu.toggle(),
  });
  const buyMenu = shopControls(shop, $('pause-menu'), {
    canOpen() {
      if (!connected || !me || waiting) return false;
      if (config?.catalog?.[me.role]?.gun !== true) {
        notice(presentation.unavailable);
        return false;
      }
      if (meData?.buyAllowed === true) return true;
      notice(meData?.buyReason || '开战后不能购买或更换武器');
      return false;
    },
    snapshot: () => ({
      player: shopPlayer(), mode,
      round: { buyEndsAt: presentation.buyEndsAt(state) * 1000 },
      time: state.time * 1000,
    }),
    enter: () => input.shop(true),
    resume: () => input.shop(false),
  });
  const modeLabel = matchModes.labels[mode];
  const botLimit = matchModes.modes[mode].botLimit;
  let hostControl, shownBots;
  if (botLimit != null) {
    const select = $('host-bots');
    while (select.options.length > botLimit + 1) select.remove(select.options.length - 1);
    hostControl = upgradeSelect(select, {
      variant: 'stepper', compact: true,
      presets: [['0', '纯真人'], ['3', '3 名人机'], [String(botLimit), '自动补满']],
    });
    $('host-bots-apply').addEventListener('click', () => {
      if (connected && canSend()) sendPacket({ type: 'setBots', bots: Number(select.value) });
    }, { signal: lifetime.signal });
  }
  const modeView = presentation.createView?.({ world, camera, tone, T });
  const modeHUD = mountArenaHUD({ display, modeLabel, mode, presentation, world, observation });
  const teamOf = (p) => (config.catalog[p.role].team === 'human' ? 'CT' : 'T');

  let recoil = 0,
    zoomResume = 0;
  function applyKick(weapon) {
    ({ recoil, pitch: input.angles.pitch } = shotKick(weapon, recoil, input.angles.pitch));
    if (weapon.unzoomsAfterShot) zoomResume = time() + weapon.fireInterval;
  }
  function zoomed() {
    return (
      getWeapon(me?.weapon)?.zoomFovs?.length > 1 &&
      !(me.throwUntil > state.time) &&
      time() >= zoomResume &&
      !(meData?.kit?.reload > state.time)
    );
  }
  // Only the fixed 30 Hz send advances physics. Button edges also send immediately.
  let predictedBody, movedAt = 0;
  const movement = new MovementPrediction((body, move) =>
    stepRole(body, { ...move, speedScale: meData.speedScale }, config.catalog[me.role].jump,
      me.form, state.props, meData.frozen), 1 / tickRate
  );
  function send(fixedStep = false) {
    if (!connected || !me || waiting || state?.hunt?.waiting || me.status !== 'alive' || !canSend()) return;
    const packet = snapshots.attach(input.packet(recoil));
    presentation.constrainInput?.(packet, state, me, meData);
    if (getWeapon(me.weapon).zoomFovs?.length > 1 && !zoomed()) packet.alt = false;
    sendPacket({
      type: 'input',
      seq: ++seq,
      round: state.round,
      life: me.life,
      ...renderedView,
      ...packet,
    });
    if (fixedStep === true && predictedBody && time() - lastFrame < 0.3 && movement.history.length < 9) {
      movement.step(predictedBody, packet, true, seq);
      movedAt = time();
    }
    if (!prediction.triggerReady(packet.fire)) return;
    const kit = meData?.kit, slot = kit?.slots[kit.slot];
    if (!slot?.ammo || !['active', 'finale'].includes(state.phase) || time() - lastFrame > 1.5) return;
    const w = getWeapon(slot.id), reloading = kit.reload > state.time;
    if (!prediction.weaponReady(w, {
      ammo: slot.ammo, reloading,
      switching: packet.slot != null && packet.slot !== kit.slot,
      locked: packet.reload || packet.throw || meData.readyAt > state.time || slot.readyAt > state.time || meData.pickup,
    })) return;
    prediction.predict(seq, performance.now(), w, {
      reloading, audio, animate: weapon => models.fire(weapon), sound: { team: teamOf(me), shooterId: id },
    });
    applyKick(w);
  }

  let spectator,
    roster,
    ping,
    nextPing = 0;
  const input = controls({
    toast: notice,
    onUntrusted,
    sendPacket,
    audio,
    music: sound.music,
    onVideo: resize,
    modeAction: modeHUD.action,
    cycle(direction) {
      if (!spectator || (spectator.alive && !spectator.canWatch)) return;
      if (!direction) observation.targetId = null;
      else observation.cycle(spectator, roster, direction);
      return observation.targetId != null;
    },
    raycast: (...args) => (sight ? sight(...args) : 0),
    send,
    unlock,
    zoomed,
    crosshair,
    buy: buyMenu.toggle,
    onMode: (enabled) => {
      touch = enabled;
    },
    inspect: () => models?.inspect(),
    leave,
  });

  let pixelBudget = 2350000;
  function resize() {
    if (disposed || !renderer) return;
    const { brightness, mobileClarity, flatRenderScale } = input.settings;
    const w = innerWidth,
      h = innerHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    const base = renderPixelRatio({
      width: w,
      height: h,
      dpr: devicePixelRatio,
      mobile: touch,
      quality: 'high',
      clarity: mobileClarity,
    });
    const ratio = Math.min(
      base * normalizeFlatScale(flatRenderScale),
      touch ? 1.25 : 1.6,
      Math.sqrt(pixelBudget / (w * h)),
      renderer.capabilities.maxTextureSize / Math.max(w, h)
    );
    const canvas = renderer.domElement;
    if (canvas.width !== Math.floor(w * ratio) || canvas.height !== Math.floor(h * ratio))
      renderer.setDrawingBufferSize(w, h, ratio);
    canvas.style.filter = brightness === 100 ? 'none' : 'brightness(' + brightness + '%)';
    text('cs-render-dimensions', canvas.width + ' × ' + canvas.height);
    camera.updateProjectionMatrix();
  }
  const labels = { eliminate: '终结', left: '退出', pickup: '获得补给', ...presentation.feed };
  function event(e, listener) {
    if (exclusiveEvents.has(e.kind) && !presentation.events?.includes(e.kind)) return;
    const localShot = e.kind === 'shot' && e.id === id && me.life === e.life && !waiting;
    const predicted = localShot && prediction.predicted(e);
    models.event(e, id, time(), predicted);
    if (predicted) return;
    if (localShot && e.weapon === me.weapon) applyKick(getWeapon(e.weapon));
    const utility = arenaUtilityEvent(e);
    if (utility) {
      models.utilityEvent(utility);
      audio.utilityEvent(
        utility,
        {
          x: listener.x,
          y: listener.y,
          z: listener.z,
          yaw: listener === me ? input.angles.yaw : listener.yaw,
        },
        listener.id
      );
      return;
    }
    if (waiting && !['shot', 'swing', 'heavy'].includes(e.kind)) return;
    if (e.kind === 'hit') {
      if (e.by === id) {
        display.hit(e.head, e.damage);
        audio.hit({ headshot: e.head, weapon: e.weapon || me.weapon });
      }
      if (e.id === id) {
        display.damage();
        tone(97, 0.14);
      }
    }
    if (e.kind === 'shot' || e.kind === 'swing' || e.kind === 'heavy') {
      const a = state.players.find((p) => p.id === e.id);
      if (a && me) {
        audio.shotAt(
          e.kind === 'shot' ? e.weapon || a.weapon || 'ak47' : 'knife',
          a, listener, listener === me ? input.angles.yaw : listener.yaw,
          { range: 45, remote: e.id !== listener.id, heavy: e.kind === 'heavy', team: teamOf(a), shooterId: e.id }
        );
      }
    }
    if (e.kind === 'reload' && e.id === id)
      audio.weaponReload(e.weapon || me.weapon, { empty: meData?.kit?.empty });
    if (e.kind === 'result') {
      const team = config.catalog[me.role].team;
      const won = state.winner === team || (state.winner === 'survivors' && team === 'human');
      presentation.record?.(toyProgress, e, { id, waiting, won });
      tone(won ? 830 : 145, 0.82, 0.15);
    } else if (e.by === id) {
      presentation.record?.(toyProgress, e, { id, waiting });
    }
    presentation.onEvent?.(e, { id, tone, notice });
    if (e.kind === 'drop') {
      notice('补给已投放 · 查看雷达金色标记');
      tone(991, 0.35);
    }
    const confirmation = presentation.confirmation(e, id);
    if (confirmation) {
      display.showKillConfirmation(confirmation);
      audio.kill({ headshot: !!e.head });
    }
    if (labels[e.kind]) {
      const row = display.feedRow(id, e.by, e.id);
      for (const part of [e.by && '#' + e.by, labels[e.kind], '#' + e.id]) {
        if (!part) continue;
        const label = document.createElement('span');
        label.textContent = part;
        row.append(label);
      }
      display.appendFeed(row, 3800);
      if (e.id === id) {
        const roleName = config.catalog[me.role].name;
        notice(presentation.localNotice?.(e, roleName) ?? (e.kind === 'eliminate'
          ? presentation.eliminated : e.item ? '获得 ' + itemName(e.item) : labels[e.kind]));
        tone(presentation.noticeTone?.(e) ?? 600, 0.36, 0.12);
        presentation.afterNotice?.(e, display);
      }
    }
  }
  function radarLayer({ step, left, top, rows }) {
    // Render once. The common radar projects the bitmap, markers and view angle.
    const image = document.createElement('canvas');
    const side = Math.max(rows.length, rows[0].length);
    image.width = image.height = side * 4;
    const ctx = image.getContext('2d');
    rows.forEach((row, y) =>
      [...row].forEach((height, x) => {
        if (height === '0') return;
        const v = 32 + Number(height) * 9;
        ctx.fillStyle = 'rgb(' + v + ',' + (v + 5) + ',' + (v + 7) + ')';
        ctx.fillRect(x * 4, y * 4, 4, 4);
      })
    );
    return {
      image,
      map: { metersPerSourceUnit: 1, overview: { size: side, scale: step, pos_x: left, pos_y: -top } },
    };
  }
  function syncRoster(viewer, snapshot) {
    models.sync(snapshot);
    remotePlayers.push(snapshot, performance.now());
    spectator = viewer;
    const own = snapshot.players.find(p => p.id === id);
    if (!presentation.privateRoster && !waiting && own?.reportId) {
      recordPlayers(snapshot, room, own.reportId, mode, !roster);
    }
    roster = snapshot;
    observation.update(spectator, roster, performance.now());
  }
  function hud(wins, totalRounds) {
    const controls = modeHUD.render({
      state, me, meData, waiting, wins, totalRounds, config, room, ping,
      teamOf, touch, input, radar, sync: syncRoster,
    });
    buyMenu.refresh();
    input.update(controls);
  }
  function stop(msg) {
    failMatch();
    $('loading-screen').hidden = false;
    $('loading-error').hidden = false;
    $('loading-spinner').hidden = true;
    document.body.classList.remove('playing');
    $('crosshair').hidden = true;
    display.reset();
    $('hud').hidden = true;
    scope.update({ weapon: {} });

    $('match-password-prompt')?.remove();
    text('loading-error-text', msg);
  }
  function message(msg) {
    if (disposed) return false;
    if (msg.type === 'pong' && Number.isFinite(msg.time)) {
      ping = Math.max(0, Math.round(performance.now() - msg.time));
      return;
    }
    if (msg.type === 'botsUpdated') {
      notice(msg.message);
      return true;
    }
    if (msg.type === 'chat') return input.chat.receive(msg);
    if (msg.type === 'error' && msg.code === 'CHAT_REJECTED') {
      notice(msg.message);
      return true;
    }
    if (msg.type === 'error') return handleArenaNotice(msg, shop, notice);
    if (msg.type === 'purchase') {
      shop.result(msg);
      notice('已购买 ' + getWeapon(msg.weapon).name + ' · 剩余 $' + msg.money);
      return;
    }
    if (msg.type === 'welcome') {
      input.setRadio(msg.radio === true);
      ping = null;
      nextPing = 0;
      room = msg.room;
      const invite = arenaLink(location.href, mode, room, route?.isStaticPlay ? mapId : null);
      replaceRoomUrl(invite.href);
      inviteHandler = () => copyRoomInvite(invite, room, display);
      $('invite-button').onclick = $('pause-invite').onclick = inviteHandler;
      if (!$('loading-screen').hidden) {
        // An expired invite or a password challenge must not start loading
        // equipment that will be discarded before the seat is confirmed.
        const primary = models.preload(weapon);
        if (primary && matchModes.modes[mode].fixedPrimary) {
          primaryPendingUntil = performance.now() + 2000;
          primary.then(() => { primaryPendingUntil = 0; });
        }
        models.preload('deagle');
        models.preload('knife');
      }
      id = msg.id;

      return;
    }
    if (msg.type !== 'frame') return;
    const next = snapshots.accept(msg.state);
    if (!next) return false;
    const mismatch = presentation.validate?.(next);
    if (mismatch) return stop(mismatch);
    connected = true;

    lastFrame = time();
    const prev = state;
    state = next;
    if (!prev) models.prewarm();
    if (lastFrame >= nextPing && canSend()) {
      nextPing = lastFrame + 2;
      sendPacket(snapshots.attach({ type: 'ping', time: performance.now(), rtt: ping }));
    }
    const newRound = !prev || prev.round !== state.round;
    if (newRound || prev.viewEpoch !== state.viewEpoch) {
      if (newRound) {
        shop.cancel();
        lastEvent = 0;
        lastPrivateHit = 0;
        models.reset();
        sound.reset();
      } else {
        // Another entity changing its audience must not re-equip our weapon.
        models.resetView();
        sound.resetView();
      }
      remotePlayers.clear();
      renderedView = null;
      if (newRound || !spectator?.canWatch) observation.reset();
      // Clearing a live chat must also restore the controls it suspended.
      input.chat.close();
      input.chat.reset();
      display.reset();
    }
    if (
      !msg.waiting &&
      state.phase === 'warmup' &&
      state.remaining <= 5 &&
      state.remaining !== prev?.remaining
    )
      tone(830 + (5 - state.remaining) * 90, 0.23, 0.15);
    if (hostControl) {
      const warm = state.phase === 'warmup';
      $('host-bot-controls').hidden = msg.desiredBots == null || (!warm && state.round >= msg.totalRounds);
      if (shownBots !== msg.desiredBots) {
        shownBots = msg.desiredBots;
        $('host-bots').value = String(shownBots);
      }
      text('host-bots-status', warm ? '最多 8 人 · 设为 0 时等待第二名玩家' : '下局生效 · 已设 ' + shownBots + ' 名人机');
    }
    waiting = msg.waiting;
    meData = msg.me;
    const previousForm = me?.form;
    me = localViewer(state, id, waiting, config.map.center, presentation.observerRole);
    if (!me) return stop('当前视角已失效，请重新进入房间');
    if (state.phase !== 'warmup' || waiting || !meData?.buyAllowed || prev?.round !== state.round)
      buyMenu.invalidate();
    // A disguise change invalidates the old hull's movement history, but it
    // must not release a held key, reset aim or cancel a touch joystick.
    const key = [state.round, id, me.life, waiting, presentation.preserveFormInput ? null : me.form].join('/');
    const movementState = unpackMovementState(meData?.move);
    if (waiting || me.status !== 'alive' || !movementState) predictedBody = null;
    else if (!predictedBody || key !== life || previousForm !== me.form || meData.frozen) {
      predictedBody = { ...movementState, lifeId: me.life };
      movement.reset(predictedBody);
      movedAt = 0;
    } else {
      movement.reconcile(predictedBody, { movementAck: meData.seq, movementState });
    }
    if (key !== life) {
      renderedView = null;
      remotePlayers.clear();
      prediction.reset();
      recoil = zoomResume = 0;
      input.angles.yaw = me.yaw;
      input.angles.pitch = me.pitch;
      life = key;
      input.reset({ keepPointer: true });
      camera.position.set(me.x, me.y + me.height - 0.17, me.z);
    }
    prediction.expire(performance.now());
    modeView?.frame(state, me, meData);
    hud(msg.wins, msg.totalRounds);
    // A welcome confirms the seat, but only a valid frame has the actual
    // role, equipment and spectator state to show under the entry menu.
    // Keep accepting snapshots during a slow join. Only a player actually
    // carrying the fixed starter needs that model before the first draw.
    if (!$('loading-screen').hidden) {
      if (!waiting && me.status === 'alive' && me.weapon === weapon &&
          !presentation.disguised?.(me) && performance.now() < primaryPendingUntil) {
        text('load-label', '正在准备 ' + weapon.toUpperCase());
      } else {
        $('loading-screen').hidden = true;
        $('hud').hidden = false;
        document.body.classList.add('playing');
        input.start(`房间 ${room} · ${config.map.name} · ${modeLabel}`);
      }
    }
    const hit = presentation.privateHit?.(meData);
    if (hit?.seq > lastPrivateHit) {
      lastPrivateHit = hit.seq;
      display.hit(false, hit.damage);
      audio.hit({ headshot: false, weapon: me.weapon });
      if (hit.kills) {
        display.showKillConfirmation({ title: presentation.killLabel, victim: '', combo: hit.kills });
        audio.kill({ headshot: false });
      }
    }
    const listener = observedPlayer();
    sound.update(state, me, listener === me ? input.angles.yaw : listener.yaw, teamOf, waiting, listener);
    for (const e of state.events || []) {
      if (e.seq <= lastEvent) continue;
      lastEvent = e.seq;
      event(e, listener);
    }
    prediction.reconcile({ shotAck: meData?.seq });
    return true;
  }
  function disconnected() {
    if (disposed) return;
    predictedBody = null;
    renderedView = null;
    remotePlayers.clear();
    connected = false;
    shop.cancel();
    prediction.reset();
    input.reset({ keepPointer: true });
  }
  function observedPlayer(players = roster.players) {
    return observation.targetId == null ? me : players.find((p) => p.id === observation.targetId) || me;
  }
  function updateView(now, dt) {
    if (disposed) return false;
    const t = now / 1000;
    if (!me) {
      const [x, z] = config.map.center;
      camera.position.set(x + 8, 6.4, z + 9.8);
      camera.lookAt(x - 6, 5.3, z - 28);
      camera.fov = 72;
      camera.updateProjectionMatrix();
      return false;
    }
    // Render, aim assistance and the server's hit query use the same pose.
    // Predict only the local body. Remote players and spectators retain server poses.
    const players = remotePlayers.samplePoses(performance.now(), roster.players);
    const target = observedPlayer(players);
    const observer = waiting || me.status !== 'alive' || target.id !== id;
    const local = !observer && connected && predictedBody && t - lastFrame < 0.3;
    const pose = local ? { ...predictedBody, ...movement.render(predictedBody, (t - movedAt) * tickRate, dt) } : target;
    const eye = eyePosition({ ...pose, form: target.form, crouch: pose.height < 1.6 });
    const dest = new T.Vector3(eye.x, eye.y, eye.z);
    recoil = decayKick(recoil, dt);
    input.motion(dt, !observer && connected, {
      players,
      self: { alive: !observer, id, team: teamOf(me) },
      origin: eye,
      snapshotAge: Math.max(0, (t - lastFrame) * 1000),
      recoil,
    });
    if (local || target.form || dest.distanceToSquared(camera.position) > 5) camera.position.copy(dest);
    else camera.position.lerp(dest, 1 - Math.exp(-dt * 23));
    camera.rotation.set(
      observer ? target.pitch : aimPitch(input.angles.pitch, recoil),
      observer ? target.yaw : input.angles.yaw,
      0,
      'YXZ'
    );
    modeView?.follow(pose, target, me, players);
    if (!waiting && spectator && roster) {
      display.radarFrame(
        roster,
        spectator,
        {
          id: target.id,
          x: camera.position.x,
          y: target.y,
          z: camera.position.z,
          yaw: camera.rotation.y,
        },
        performance.now(),
        false,
        input.settings.radarRotate !== false,
        radar
      );
    }
    const zoomLevel = observer ? 0 : input.scopeLevel();
    const aim = zoomLevel > 0;
    const gun = getWeapon(target.weapon);
    const fov = cs2FovToVertical(gun.zoomFovs?.[zoomLevel] || 90);
    const targetFov =
      !aim && camera.aspect < 1
        ? Math.min(
            98,
            Math.max(
              fov,
              (2 * Math.atan(Math.tan((32 * Math.PI) / 180) / Math.max(0.35, camera.aspect)) * 180) / Math.PI
            )
          )
        : fov;
    camera.fov = T.MathUtils.lerp(camera.fov, targetFov, Math.min(1, dt / 0.05));
    const stance = { grounded: target.ground, crouch: !target.form && target.height < 1.6, vx: target.moving ? 5 : 0 };
    scope.update({
      weapon: gun,
      zoomLevel,
      accuracy: accuracyForShot(gun, stance, zoomLevel).total,
      verticalFov: camera.fov,
    });
    $('crosshair').hidden = observer || aim || !!me.form;
    camera.updateProjectionMatrix();
    modeHUD.locate?.(camera, aim);
    crosshair.update({
      alive: !observer,
      scoped: aim,
      zoomStyle: gun.zoomStyle,
      spread: target.moving ? 1 : 0,
      recoilY: recoil * innerHeight,
    });
    const showWeapon = models.update(
      { ...state, players },
      target,
      dt,
      t,
      aim,
      observer ? 0 : Math.max(0, (meData?.kit?.reload || 0) - state.time),
      !!meData?.kit?.empty
    );
    renderedView = observer || !connected ? null : remotePlayers.reference;
    return showWeapon;
  }
  async function load() {
    const { signal } = lifetime;
    const response = await fetch(new URL(arenaConfigPath(mode, getStaticRuntime()), location.href), { signal });
    if (signal.aborted) return;
    if (!response.ok) throw Error('HTTP ' + response.status);
    const data = await response.json();
    if (signal.aborted) return;
    const record = mapRegistry.lookup(mapId);
    if ((data.mode && data.mode !== mode) || (record &&
        (record.key !== data.map?.key || (record.format === 'perf8') !== !!data.map?.perf8)))
      throw Error('房间玩法与资源不一致，请返回大厅重新选择');
    config = data;
    radar = radarLayer(config.map.radar);
    document.title = config.map.name + ' · ' + modeLabel;
    arenaLoadingStep(1, '正在准备场景与武器');
    resize();
    window.addEventListener('resize', resize);
    const [lighting, sources] = await Promise.all([
      arena(world, renderer, config.map, touch, signal, (label, progress) => {
        if (signal.aborted) return;
        const percent = progress?.total && Math.round(progress.bytes / progress.total * 100);
        text('load-label', progress?.phase === 'map-download' && percent
          ? '正在载入' + config.map.name + ' · ' + percent + '%' : '正在准备场景与武器');
      }),
      prepareAssets(config.models, signal),
    ]);
    if (signal.aborted) return;
    sight = raycastWorld;
    const weaponGeometry = new RemoteWeaponGeometry(() => new WeaponWorker());
    models = actors(world, camera, config.catalog, sources, touch, weaponGeometry, gunScene, gunCamera, lighting);

    playing = true;
    crosshair.refreshLayout();
    // Fixed primaries depend on the assigned role. Hiders can enter without a rifle.
    if (!room && !matchModes.modes[mode].fixedPrimary) await models.preload(weapon);
    if (signal.aborted) return;
    arenaLoadingStep(2, '正在加入房间');
  }
  if (entry.aborted) dispose();
  else entry.addEventListener('abort', dispose, { once: true });
  return {
    prepare() {
      if (disposed) return Promise.resolve();
      return preparing ??= load().catch(error => {
        if (disposed) return;
        dispose();
        throw error;
      });
    },
    showResult(wins) {
      if (modeHUD?.finish) modeHUD.finish(wins, route?.isStaticPlay ? mapId : null, lobbyHref());
      else location.replace(lobbyHref());
    },
    waitingForServer() {
      if (!disposed && !connected) text('load-label', '正在等待地图服务就绪…');
    },
    suspendGraphics() {
      if (disposed) return;
      shop.cancel();
      predictedBody = null;
      input.suspend();
    },
    restoreGraphics(reduce) {
      if (disposed) return;
      if (reduce) pixelBudget = 691200;
      resize();
      world.traverse(o => { if (o.shadow) o.shadow.needsUpdate = true; });
    },
    message,
    disconnected,
    updateView,
    get playing() {
      return playing;
    },
    send,
    dispose,
    stop,
    get touch() {
      return touch;
    },
  };
}
