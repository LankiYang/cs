import { workerTelemetry } from '../worker-telemetry.js';
import { closeRoomServer, leftMatch, retireVacantRoom } from '../room-lifecycle.js';
import { createRoomLoop } from '../room-loop.js';
import { socketHeartbeat } from '../engine/socket-heartbeat.js';
import { newRoomCode, roomPassword, roomAdmissionError } from '../room-access.js';
import { createWeaponMotionSlicer } from './motion.js';
import { assetSender } from './assets.js';
import { clusterIpHash, banMessage } from '../ban-store.js';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';

import { loadMap } from './maps.js';
import { publicMapConfig } from '../engine/arena-maps.js';
import { navigation } from '../engine/arena-navigation.js';
import { Room } from './rooms.js';
import { arenaMode } from '../arena-modes.js';
import { arsenals } from '../../shared/arena-weapons.js';
import { tickRate, snapshotTicks, arenaProtocol as protocol } from '../../shared/arena.js';
import { infectionRoles } from '../../shared/infection.js';
import { actorFile, resourceRoot, verifyScene } from '../map-resources.js';
import { mapRegistry } from '../../shared/map-registry.js';
import { registerRoleModels } from '../role-models.js';
import { CLIENT_BUILD, RULES_VERSION, ASSET_VERSION, compatibilityError } from '../../shared/online-build.js';

const base = fileURLToPath(new URL('../../', import.meta.url));
// shared/physics.js has one global collision world per JS worker.
let running = false;
export async function launch(options) {
  if (running) throw Error('Use a separate process for each arena map');
  running = true;
  try {
    const host = await createHost(options);
    let closing;
    return {
      ...host,
      close() {
        if (closing) return closing;
        closing = host.close();
        running = false;
        return closing;
      },
    };
  } catch (error) {
    running = false;
    throw error;
  }
}
async function createHost({
  port = 39731,
  mode = 'infection',
  root = resourceRoot(),
  key,
  maxRooms = 4,
  catalog: availableRoles = infectionRoles,
  roster: configuredRoster = {},
  behavior: configuredBehavior,
  registry,
  sceneProps,
} = {}) {
  const rules = arenaMode(mode);
  key ??= rules.mapKey ?? 'pyramid';
  const behavior = rules.Match.resolveBehavior(configuredBehavior);
  if (rules.mapKey && rules.mapKey !== key) throw Error('Unsupported arena map');
  // Rooms created later must use the same roster that selected the model files.
  const roster = structuredClone(configuredRoster);
  const catalog = rules.roleCatalog(availableRoles, roster);
  const rooms = new Map(),
    files = new Map();
  const scene = mapRegistry.maps.find(m => m.key === key);
  if (scene?.format === 'glb' && !registry) verifyScene(root, scene.id, { logicOnly: process.env.INFECTION_LOGIC_ONLY === '1' });
  let map;
  try {
    map = rules.loadMap && !registry ? await rules.loadMap() : await loadMap(key, root, registry);
  } catch (err) {
    if (err.code !== 'ENOENT' || key !== 'pyramid') throw err;
    if (process.env.DUSTII_PRIVATE_MAP_ID || rules.mapKey) throw err;
    console.warn('金字塔资源缺失，使用训练仓');
    map = await loadMap('depot', root);
  }
  const nav = navigation(map);
  const prefix = process.env.DUSTII_PRIVATE_MAP_ID;
  const gear = new Map();
  if (process.env.INFECTION_LOGIC_ONLY !== '1') {
    if (map.asset) files.set('/arena.glb', ['model/gltf-binary', map.asset]);
    const models = await registerRoleModels(files, catalog, (role, view) =>
      readFile(actorFile(root, role, view))
    );
    const clientMap = publicMapConfig(map, nav.radar);
    if (map.clientAssets) Object.assign(clientMap, map.clientAssets(prefix, files));
    files.set('/config', [
      'application/json',
      JSON.stringify({
        mode,
        catalog,
        models,
        map: clientMap,
      }),
    ]);
    for (const [key, value] of [
      ['squad', 'characters-cs2/ct-sas.glb'],
      ['stances', 'characters-cs2/animations.glb'],
    ]) gear.set(key, value);
    // Only selected weapons download their motion. Optional weapons already
    // have separate files. Keep the fallback when external assets are absent.
    const common = await readFile(resolve(base, 'public/assets/viewmodel/animations.glb')).catch(() => null);
    if (common) {
      const slice = createWeaponMotionSlicer(common);
      for (const key of new Set([...Object.keys(arsenals), 'knife', 'hegrenade']))
        files.set('/gear/' + (key === 'knife' ? 'dual' : key) + '-motion', [
          'model/gltf-binary',
          slice(key),
        ]);
    }
  }
  const mapId = process.env.DUSTII_PRIVATE_MAP_ID || (map.key.startsWith('de_') ? map.key : 'de_' + map.key);
  const { telemetry, antiCheat, hashIp, emitTelemetryEvent, syncBans, closeTelemetry } = workerTelemetry(mapId);
  let draining = false;
  const beginDrain = () => { draining = true; };
  const sendAsset = assetSender();
  const http = createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    // Standalone simulation tests use the same public files as /perf/assets/.
    if (!prefix && /^\/assets\/asset-manifest(?:-mobile)?\.json$/.test(path)) {
      return sendAsset(
        req,
        res,
        path,
        'application/json',
        () => readFile(resolve(base, 'public' + path)),
        'no-cache'
      );
    }
    if (!prefix && /^\/assets\/audio\/music\/(?:manifest\.json|optional\/[\w-]+\/[\w.-]+\.mp3)$/.test(path)) {
      return sendAsset(
        req,
        res,
        path,
        path.endsWith('.json') ? 'application/json' : 'audio/mpeg',
        () => readFile(resolve(base, 'public' + path)),
        'private, max-age=900'
      );
    }
    if (!prefix && path === '/download-config.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          schemaVersion: 1,
          assetBaseURL: null,
          mapBaseURL: null,
          fallbackToGameServer: false,
        })
      );
    }
    if (
      !prefix &&
      /^\/assets\/(?:gloves|weapons|characters-cs2\/arms|viewmodel)\/(?:[\w-]+\/)*[\w.-]+\.(?:glb|webp|png|jpg)$/.test(
        path
      )
    ) {
      const ext = path.split('.').pop();
      return sendAsset(
        req,
        res,
        path,
        ext === 'glb' ? 'model/gltf-binary' : 'image/' + ext,
        () => readFile(resolve(base, 'public' + path)),
        'private, max-age=900'
      );
    }
    if (/^\/assets\/ui-cs2\/[a-zA-Z0-9_-]+\.svg$/.test(path)) {
      return sendAsset(
        req,
        res,
        path,
        'image/svg+xml',
        () => readFile(resolve(base, 'public' + path)),
        'private, max-age=900'
      );
    }
    if (
      /^\/assets\/audio\/(?:cs2\/(?:manifest\.json|[\w.-]+\.(?:mp3|wav|ogg))|footstep_concrete_00[0-4]\.ogg)$/.test(
        path
      )
    ) {
      const mime = path.endsWith('.json')
        ? 'application/json'
        : path.endsWith('.ogg')
          ? 'audio/ogg'
          : path.endsWith('.wav')
            ? 'audio/wav'
            : 'audio/mpeg';
      return sendAsset(
        req,
        res,
        path,
        mime,
        () => readFile(resolve(base, 'public' + path)),
        'private, max-age=900'
      );
    }
    if (path.startsWith('/gear/') && gear.has(path.slice(6))) {
      return sendAsset(
        req,
        res,
        path,
        'model/gltf-binary',
        () => readFile(resolve(base, 'public/assets', gear.get(path.slice(6)))),
        'private, max-age=900'
      );
    }
    if (path === '/room-directory.json' || path === '/internal-rooms.json') {
      const rows = [...rooms.values()].map((room) => room.directoryEntry());
      if (draining) for (const row of rows) row.joinable = false;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(
        JSON.stringify(
          path === '/room-directory.json'
            ? rows.filter((row) => row.humans)
            : {
                rooms: [...rooms.keys()],
                totalRooms: rooms.size,
                net: telemetry.liveNetworkSnapshot(),
                maxRooms,
                humans: rows.reduce((n, r) => n + r.humans, 0),
                bots: rows.reduce((n, r) => n + r.bots, 0),
              }
        )
      );
    }
    if (path === '/internal/ac-bans-sync') return syncBans(req, res);
    const file = files.get(path);
    if (path === '/ready' || path === '/health') {
      const status = { ok: true, ready: !draining, draining, rooms: rooms.size };
      res.writeHead(path === '/ready' && draining ? 503 : 200, {
        'Content-Type': 'application/json', 'Cache-Control': 'no-store',
      });
      return res.end(JSON.stringify(path === '/ready' ? status :
        { ...status, protocol, map: map.key, antiCheat: antiCheat.summary() }));
    }
    if (!file) {
      res.writeHead(404);
      return res.end();
    }
    return sendAsset(
      req,
      res,
      path,
      file[0],
      typeof file[1] === 'function' ? file[1] : () => file[1],
      file[0] === 'model/gltf-binary' ? 'private, max-age=120' : 'no-store'
    );
  });
  const wss = new WebSocketServer({
    server: http,
    path: '/ws',
    maxPayload: 1024,
    perMessageDeflate: false,
    verifyClient: ({ origin, req }) =>
      !origin ||
      origin === 'http://' + req.headers.host ||
      (process.env.DUSTII_PRIVATE_MAP_ID && req.headers['x-cs2-gateway'] === '1'),
  });
  wss.on('connection', (socket, request) => {
    let room,
      peer,
      rate = 0,
      epoch = performance.now();
    const gateway = request.headers['x-cs2-gateway'] === '1' && !!process.env.DUSTII_PRIVATE_MAP_ID;
    const timeout = setTimeout(() => socket.close(4000, '加入超时'), 30000);
    socket.heartbeat = socketHeartbeat(socket);
    socket.on('error', () => socket.terminate());
    socket.on('close', (code, reason) => {
      clearTimeout(timeout);
      if (!peer) return;
      room.disconnect(peer, socket, leftMatch(code, reason));
      retireVacantRoom(rooms, room.key, room);
    });
    socket.on('message', (bytes, binary) => {
      if (socket.readyState !== 1) return;
      if (binary) return socket.close(4000, '仅接受 JSON');
      const now = performance.now();
      if (now - epoch >= 1000) {
        epoch = now;
        rate = 0;
      }
      if (++rate > 100) return socket.close(4000, '输入过于频繁');
      try {
        const msg = JSON.parse(bytes.toString());
        if (!peer) {
          if (msg?.type !== 'join' || msg.version !== protocol || msg.mode !== mode)
            throw Error('无效模式或版本');
          if (draining) {
            return socket.send(JSON.stringify({
              type: 'error', code: 'SERVER_DRAINING', message: '服务器正在下线维护，请从大厅进入其他可用节点。',
            }));
          }
          const incompatible = compatibilityError(msg);
          if (incompatible) {
            socket.send(JSON.stringify({ type: 'error', code: 'INCOMPATIBLE_CLIENT', message: incompatible }));
            return;
          }
          const verifiedUid = gateway && typeof request?.headers?.['x-cs2-verified-uid'] === 'string'
            ? request.headers['x-cs2-verified-uid'].trim().slice(0, 128)
            : '';
          const join = verifiedUid ? { ...msg, playerUid: verifiedUid } : msg;
          const rawRemoteIp = request?.socket?.remoteAddress || '';
          const banIpHeader = gateway && /^[a-f0-9]{20}$/.test(request.headers['x-cs2-ban-ip-hash'])
            ? request.headers['x-cs2-ban-ip-hash'].slice(0, 24)
            : '';
          const ban = antiCheat.checkBan({
            uid: typeof join.playerUid === 'string' ? join.playerUid.trim().slice(0, 128) : null,
            ipHash: banIpHeader || null,
            rawIp: banIpHeader ? null : rawRemoteIp,
          });
          if (ban.banned) {
            socket.send(JSON.stringify({
              type: 'error',
              code: 'ANTICHEAT_BANNED',
              message: banMessage(ban),
            }));
            return;
          }
          const code = typeof join.room === 'string' ? join.room.trim().toUpperCase() : '';
          const password = roomPassword(join.password);
          const existing = Boolean(join.existing || code || join.resumeToken);
          room = existing ? rooms.get(code) : undefined;
          const admission = roomAdmissionError(room, { ...join, existing, password });
          if (admission) {
            // Preserve the existing wire code for older infection clients.
            if (admission.code === 'ROOM_UNAVAILABLE') admission.code = 'ROOM_FULL';
            return socket.send(JSON.stringify(admission));
          }
          if (!room) {
            if (rooms.size >= maxRooms) {
              socket.send(JSON.stringify({ type: 'error', code: 'SERVER_FULL',
                message: '当前服务器房间数已达上限，请返回大厅加入已有房间或重新匹配。' }));
              return socket.close(4000, '服务器当前房间数量已达上限');
            }
            room = new Room(newRoomCode(rooms), {
              mode, map, nav, catalog, roster, behavior, sceneProps, password, winTarget: join.winTarget,
              ...rules.roomOptions?.(join),
              ...(rules.botLimit != null && { bots: join.bots }), antiCheat, telemetry,
            });
          }
          const clientIpHash = gateway && /^[a-f0-9]{12}$/.test(request.headers['x-cs2-client-ip-hash'])
            ? request.headers['x-cs2-client-ip-hash'].slice(0, 16)
            : hashIp(rawRemoteIp);
          const banIpHash = banIpHeader || clusterIpHash(rawRemoteIp);
          peer = room.connect(socket, join, {
            verifiedUid,
            ipHash: clientIpHash,
            banIpHash,
            transport: gateway && request?.headers?.['x-cs2-transport'] === 'udp' ? 'udp' : 'ws',
          });
          emitTelemetryEvent({
            t: Math.floor(Date.now() / 1000), k: 'enc', r: room.key, pid: peer.reportId,
            uid: peer.playerUid || 'anon', auth: verifiedUid ? 'toy_jwt' : 'none',
            iph: clientIpHash, biph: banIpHash, nm: '#' + peer.id, m: mapId, md: mode,
          });
          rooms.set(room.key, room);
          clearTimeout(timeout);
        } else {
          if (peer.socket !== socket || peer.securityKicked) return;
          if (msg?.ackSid !== undefined) room.acknowledge(peer, msg.ackSid);
          if (msg?.type === 'ping' && Number.isFinite(msg.time)) {
            telemetry.recordClientPing(peer.securityId, { rtt: msg.rtt, fps: msg.fps });
            socket.send(JSON.stringify({ type: 'pong', time: msg.time }));
          } else if (msg?.type === 'snapAck') {
            // The acknowledgement was handled above. Keep the message type
            // explicit so the shared protocol does not classify it as unknown.
          }
          else if (msg?.type === '_bp') {
            if (gateway && Number.isFinite(msg.b)) socket.gatewayBufferedBytes = Math.max(0, msg.b);
          }
          else if (msg?.type === 'input') room.input(peer, msg);
          else if (msg?.type === 'setBots' && rules.botLimit != null) {
            socket.send(JSON.stringify({ type: 'botsUpdated', ...room.setBots(peer, msg.bots) }));
          }
          else if (msg?.type === 'chat') {
            const result = room.chat(peer, msg);
            if (!result.ok) socket.send(JSON.stringify({ type: 'error', code: 'CHAT_REJECTED', message: result.message }));
          }
          else if (msg?.type === 'buy') {
            if (typeof msg.weapon !== 'string') throw Error('无效的购买物品。');
            const result = room.buy(peer, msg.weapon);
            if (!result.ok) socket.send(JSON.stringify({ type: 'error', code: result.code || 'BUY_REJECTED', message: result.message }));
            else socket.send(JSON.stringify({ type: 'purchase', ...result }));
          } else if (msg?.type === 'refund') {
            const result = room.refund(peer, msg.weapon);
            socket.send(JSON.stringify(result.ok ? { type: 'refund', ...result } : { type: 'error', code: 'REFUND_REJECTED', message: result.message }));
          } else if (msg?.type) socket.send(JSON.stringify({ type: 'error', code: 'UNKNOWN_MESSAGE', message: '不支持的消息类型。' }));
        }
      } catch (e) {
        socket.close(
          e.message === '该席位仍在线' ? 4010 : 4000,
          e instanceof SyntaxError ? 'JSON 格式错误' : e.message.slice(0, 36)
        );
      }
    });
  });
  let ping = 0;
  const timer = createRoomLoop({
    rooms,
    tickRate,
    snapshotRate: tickRate / snapshotTicks,
    maxSteps: 3,
    beforePoll(now) {
      if (now >= ping) {
        ping = now + 5000;
        for (const socket of wss.clients) socket.heartbeat();
      }
    },
    // Actors still advance during the grace period, even when the room is empty.
    active: (room, key, wall) => {
      if (!room.complete || room.restart === null || room.frame < room.restart)
        return !retireVacantRoom(rooms, key, room, wall);
      rooms.delete(key);
      for (const peer of [...room.peers.values()]) {
        const { socket } = peer;
        if (socket) {
          if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'matchEnded', wins: room.wins }));
          room.disconnect(peer, socket, true);
          if (socket.readyState === 1 || socket.readyState === 0) socket.close(1000, '本场已结束');
        } else {
          room.release(peer);
        }
      }
      room.lifetime.held.clear();
      return false;
    },
    advance: (room) => room.advance(),
    publish: (room, wall) => room.publish(wall),
    onError(err, room, key) {
      console.error('暂停异常房间', key, err);
      rooms.delete(key);
      for (const p of room.peers.values()) p.socket?.close(1011, '房间重置');
      room.dispose('simulation_error');
    },
  }).start();
  async function close() {
    clearInterval(timer);
    for (const room of rooms.values()) room.dispose('shutdown');
    rooms.clear();
    await Promise.all([closeRoomServer(http, wss), closeTelemetry()]);
  }
  await new Promise((ok, fail) => {
    wss.once('error', fail);
    http.listen(port, '127.0.0.1', () => {
      wss.off('error', fail);
      ok();
    });
  }).catch(async (e) => {
    await close();
    throw e;
  });
  return { port: http.address().port, rooms, close, map, beginDrain };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = await launch({
    port: Number(process.env.PORT ?? process.env.INFECTION_PORT ?? 39731),
    maxRooms: Number(process.env.DUST2_PRIVATE_MAX_ROOMS || 4),
    key: process.env.INFECTION_MAP || undefined,
    mode: process.env.ARENA_MODE || 'infection',
  });
  // Install before announcing readiness. A second drain must leave existing matches running.
  process.on('SIGUSR2', host.beginDrain);
  if (process.env.DUSTII_PRIVATE_MAP_ID)
    console.log(
      JSON.stringify({
        service: 'dust2-private-game',
        mapId: process.env.DUSTII_PRIVATE_MAP_ID,
        port: host.port,
      })
    );
  else console.log(host.map.name, 'http://127.0.0.1:' + host.port);
  process.once('SIGTERM', host.close);
  process.once('SIGINT', host.close);
}
