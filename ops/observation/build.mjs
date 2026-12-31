// Build an observation-only overlay for the reviewed baseline. The running
// gateway stays in place. Never copy a developer's runtime files to a node.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const base = '217313280ea2165f86770b9be7845c4ed1fbb73b';
const out = resolve(process.argv[2]);
mkdirSync(out);
const checks = new Map();
const read = path => readFileSync(resolve(root, path), 'utf8');
function original(path) {
  const text = execFileSync('git', ['show', base + ':server/' + path], { cwd: root, encoding: 'utf8' });
  checks.set(path, createHash('sha256').update(text).digest('hex'));
  return text;
}
function write(name, text) {
  const path = resolve(out, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { flag: 'wx' });
}
function replace(text, from, to) {
  if (text.split(from).length !== 2) throw Error('Worker contract changed near ' + from);
  return text.replace(from, () => to);
}
const overlay = (path, text) => write('overlay/' + path, text);
for (const name of ['window', 'probe', 'compare', 'sight'])
  overlay(name + '.mjs', read('ops/observation/' + name + '.mjs'));
for (const name of ['anti-cheat.js', 'ban-store.js', 'visibility-culling.js']) original(name);
overlay('candidate-ac.js', replace(read('server/anti-cheat.js'), "'./ban-store.js'", "'./candidate-store.js'"));
overlay('candidate-store.js', read('server/ban-store.js'));
overlay('candidate-sight.js', read('server/visibility-culling.js'));

// These four files only add settlement callbacks. Require a new review if
// any gameplay source has changed since the shot evidence patch.
for (const name of ['game.js', 'infection/combat.js', 'infection/match.js', 'infection/rooms.js']) {
  original(name);
  const source = read('server/' + name);
  const reviewed = execFileSync('git', ['show', 'f1d9eaa808b68ef4eeb52b4f71ad996adb3c5b73:server/' + name], { cwd: root, encoding: 'utf8' });
  if (source !== reviewed) throw Error('Unexpected changes in ' + name);
  overlay(name, source);
}
let telemetry = replace(original('worker-telemetry.js'), 'const antiCheat = createAntiCheat({', 'const live = createAntiCheat({');
telemetry = replace(telemetry, '  function syncBans(', '  const antiCheat = compare(live);\n  function syncBans(');
telemetry = replace(telemetry, '  async function closeTelemetry() {', '  async function closeTelemetry() {\n    closeObservation();');
overlay('worker-telemetry.js', "import { compare, closeObservation } from './probe.mjs';\n" + telemetry);
let index = replace(original('index.js'), 'antiCheat.startSession({', 'antiCheat.startSession({\n            verifiedUid: socket.verifiedUid,');
index = replace(index, 'import { computeSideVisibleEnemies, maskHiddenEnemy }', "import { computeSideVisibleEnemies } from './probe.mjs';\nimport { maskHiddenEnemy }");
overlay('index.js', index);
const host = original('infection/host.js');
overlay('infection/host.js', replace(host, 'peer = room.connect(socket, join, {', 'peer = room.connect(socket, join, {\n            verifiedUid,'));

// A disabled/expired window or import failure selects the untouched live
// implementation. No effect on existing processes, traffic routing or rooms.
function select(prefix, file, symbol, fallback) {
  return `let selected;
  try {
    const {deadline} = await import('${prefix}/window.mjs');
    if (deadline()) selected = (await import('${prefix}/${file}')).${symbol};
  } catch { console.error('CS2-OBS-V2 {"importErrors":1}'); }
  const runSelected = selected || ${fallback};`;
}
const entry = original('private-map-server.js');
write('entry/private-map-server.js', replace(entry, "const {startGameServer}=await import('./index.js');",
  select('../server-observe-v2', 'index.js', 'startGameServer', "(await import('./index.js')).startGameServer") + '\nconst startGameServer = runSelected;'));
write('entry/infection/host.js', replace(host, '  const host = await launch({',
  '  ' + select('../../server-observe-v2', 'infection/host.js', 'launch', 'launch') + '\n  const host = await runSelected({'));
write('baseline.sha256', Array.from(checks, ([name, hash]) => hash + '  server/' + name + '\n').join(''));
