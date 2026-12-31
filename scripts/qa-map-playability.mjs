// Offline smoke check using the server's collision world, one map at a time.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { mapRegistry } from '../shared/map-registry.js';
import { MAP } from '../shared/map-data.js';
import { createPlayerState, stepPlayer, isHullClear, disposePhysics } from '../shared/physics.js';
import { loadPrivateMapRuntime } from '../server/private-map-runtime.js';
import { loadMap } from '../server/infection/maps.js';
import { navigation } from '../server/engine/arena-navigation.js';
import { resourceRoot, verifyScene } from '../server/map-resources.js';
import { probeNavEdge } from './maps/navigation-movement.mjs';

function clear(p) {
  return p.grounded && !p.outOfWorld && isHullClear({ ...p, y: p.y + .004 });
}
function settled(point) {
  if (![point.x, point.y, point.z].every(Number.isFinite)) throw Error('Invalid spawn coordinates');
  const p = createPlayerState(point);
  for (let i = 0; i < 60; i++) stepPlayer(p, {}, 1 / 30);
  return p;
}
function canLeave(start) {
  for (let i = 0; i < 12; i++) {
    const p = { ...start, yaw: start.yaw + i * Math.PI / 6 };
    for (let tick = 0; tick < 24; tick++) {
      stepPlayer(p, { forward: 1, yaw: p.yaw }, 1 / 30);
      if (p.outOfWorld || p.y < start.y - 1.5) break;
      if (Math.hypot(p.x - start.x, p.z - start.z) >= 1 && clear(p)) return true;
    }
  }
  return false;
}

const ids = process.argv.slice(2);
// Each production worker owns exactly one physics world and one MAP signature.
if (ids.length !== 1) {
  for (const id of ids.length ? ids : mapRegistry.maps.map(m => m.id)) {
    const child = spawnSync(process.execPath, [process.argv[1], id], { stdio: 'inherit' });
    if (child.error) throw child.error;
    if (child.status !== 0) process.exitCode = 1;
  }
} else {
  const [id] = ids;
  const scene = mapRegistry.lookup(id);
  if (scene?.id !== id) throw Error('Unknown map ' + id);
  const issues = [], edges = new Map();
  let spawns = 0, routes = 0;
  function check(point, label) {
    spawns++;
    const p = settled(point);
    if (!clear(p) || Math.abs(p.y - point.y) > 1.5 || !canLeave(p))
      issues.push({ label, point, reason: 'spawn' });
    return p;
  }
  if (scene.format === 'perf8') {
    const { graph, plans } = loadPrivateMapRuntime(resolve('artifacts/performance-maps/maps-v1', id), { id });
    for (const team of ['T', 'CT']) {
      if (!MAP.spawns[team]?.length) throw Error(id + ' missing ' + team);
      for (const [index, point] of MAP.spawns[team].entries()) {
        const label = team + index;
        const p = check(point, label);
        const anchor = graph.nearest(p);
        if (!anchor || !probeNavEdge(p, anchor).passed) issues.push({ label, reason: 'spawn-to-nav' });
        for (const site of ['A', 'B']) {
          const path = graph.route(p, graph.map.sites[site]);
          if (!path?.length) { issues.push({ label, site, reason: 'disconnected' }); continue; }
          routes++;
          for (let i = 1; i < path.length; i++) {
            const a = path[i - 1], b = path[i], key = a.id + '>' + b.id;
            if (plans.get(key)?.mode !== 'scripted-jump') edges.set(key, [a, b]);
          }
        }
      }
    }
    for (const [key, pair] of edges) {
      if (!probeNavEdge(...pair).passed) issues.push({ key, reason: 'movement' });
    }
  } else {
    verifyScene(resourceRoot(), id);
    const map = await loadMap(scene.key, resourceRoot());
    const nav = navigation(map);
    if (!nav.posts.length) throw Error(id + ' missing defense posts');
    for (const [index, point] of map.spawns.entries()) {
      const start = nav.nearest(check(point, index));
      for (const post of nav.posts) {
        if (!post.slots.some(slot => Number.isFinite(nav.dist(start, slot))))
          issues.push({ index, post: post.id, reason: 'disconnected' });
        else routes++;
      }
    }
  }
  console.log(JSON.stringify({ id, spawns, routes, edges: edges.size, issues }));
  if (issues.length) process.exitCode = 1;
  disposePhysics();
}
