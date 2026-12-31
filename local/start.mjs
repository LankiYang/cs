import { mapRegistry } from '../shared/map-registry.js';
import { resourceRoot, verifyScene } from '../server/map-resources.js';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasPerf8Maps } from './perf8-maps.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mapRoot = path.join(root, 'artifacts/performance-maps/maps-v1');
const port = Number(process.env.PORT || 3240);
const lan = process.argv.includes('--lan');
const args = process.argv.slice(2);
const preview = args.includes('--preview');
const [mapId, requested] = preview ? args.slice(args.indexOf('--preview') + 1).filter(arg => arg !== '--open') : [];
const scene = preview && mapRegistry.lookup(mapId);
if (preview && (!scene || scene.id !== mapId || lan)) throw Error('仅限本机预览，请使用 maps:list 中的地图 ID');
const mode = preview && (requested || Object.keys(scene.routes)[0]);
const route = preview && mapRegistry.route(mapId, mode);
const defense = mode === 'pve' || process.argv.includes('--pve');
const hunt = mode === 'prophunt' || process.argv.includes('--prophunt');
if (hunt && lan) throw Error('躲猫猫本机预览仅支持回环地址。');
if (defense && lan) throw Error('PvE 本机预览仅支持回环地址。');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('PORT must be between 1 and 65535');
for (const file of [path.join(mapRoot, 'catalog.json'), path.join(root, 'dist/private.html'), path.join(root, 'public/assets/characters-cs2/ct-sas.glb')]) {
  if (!existsSync(file)) {
    console.error('运行资源尚未安装，请先执行 npm run setup:local');
    process.exit(1);
  }
}

if (!hasPerf8Maps(mapRoot)) {
  console.error('Perf8 地图未装齐。请运行 npm run setup:maps 后重启服务。');
  process.exit(1);
}

const base = 'http://127.0.0.1:' + port + '/perf/';
if (scene?.format === 'glb') verifyScene(resourceRoot(), mapId);
const url = preview ? base + 'play/' + route + '/?autostart=1&matchMode=' + mode : hunt ? base + '?mode=prophunt' : defense ? base + '?mode=pve' : base;
async function runningGame() {
  const response = await fetch(base + 'health', { signal: AbortSignal.timeout(1000) });
  if (!response.ok) return false;
  const health = await response.json();
  if (!health.ok || !(health.maps >= 9)) return false;
  if (defense || hunt || preview) {
    const catalog = await fetch(base + 'catalog.json', { signal: AbortSignal.timeout(1000) });
    const { maps } = await catalog.json();
    if (!maps.some(map => preview ? map.id === route : map.modes?.includes(hunt ? 'prophunt' : 'pve')))
      throw Error('当前端口没有启用所选玩法，请先停止旧服务或更换 PORT。');
  }
  return true;
}

function openBrowser() {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
  const browser = spawn(command, [url], { stdio: 'ignore' });
  browser.on('error', () => console.log('请手动打开上面的游戏地址。'));
}
if (!lan && await runningGame().catch(error => {
  if (error.cause?.code === 'ECONNREFUSED') return false;
  throw error;
})) {
  console.log('游戏服务已在运行，' + url);
  if (process.argv.includes('--open')) openBrowser();
  process.exit(0);
}
console.log('网页 CS：' + url);
if (lan) for (const addresses of Object.values(networkInterfaces())) for (const address of addresses || []) {
  if (address.family === 'IPv4' && !address.internal) console.log('同一局域网的朋友可打开：http://' + address.address + ':' + port + '/perf/');
}
const child = spawn(process.execPath, ['server/performance-maps.js'], {
  cwd: root, stdio: 'inherit',
  env: { ...process.env, ...(mode === 'infection' ? { PERF_INFECTION: '1' } : {}), ...(defense || hunt ? { PERF_PVE: '1', PERF_INFECTION: '1' } : {}),
    ...(hunt ? { PERF_PROPHUNT: '1' } : {}), PORT: String(port), PERF_HOST: lan ? '0.0.0.0' : '127.0.0.1', PERF_MAP_ROOT: mapRoot, PERF_GAME_DIST: path.join(root, 'dist') },
});
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stopping = true; child.kill(signal); });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = stopping ? 0 : code ?? (signal ? 1 : 0); });
if (process.argv.includes('--open')) {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try {
      if (await runningGame()) {
        openBrowser();
        break;
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
