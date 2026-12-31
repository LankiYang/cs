// WebSocket gateway + workers. Build from one Git tree, never a working-copy tarball.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePackedPhysics } from '../client/compact-map-codec.js';
import lock from '../config/perf8-maps.json' with { type: 'json' };
import { syncPerf8Maps } from '../local/perf8-maps.mjs';
import { verifyScene } from '../server/map-resources.js';
import { PERFORMANCE_MAPS } from '../shared/performance-map-pool.js';
import { noticeText, releaseNotices } from './release-notices.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const mapDir = 'artifacts/performance-maps/maps-v1';
const sources = [
  'package.json', 'package-lock.json', 'server', 'shared', 'client/compact-map-codec.js',
  'scripts/maps/transport-schema.mjs', 'scripts/maps/navigation-movement.mjs',
  'scripts/maps/load-private-physics.mjs', 'scripts/maps/mode-ui/room-directory.js',
  'scripts/maps/mode-ui/origin-failover.js', 'scripts/maps/mode-ui/recent-players.js',
  'config/perf8-maps.json', 'config/assets-lock.json', 'resources/maps/de_pyramid',
  'LICENSE.md', 'THIRD-PARTY-NOTICES.md', 'docs/licenses', 'docs/assets-sources',
];
const cli = (bin, args, cwd = repo) => execFileSync(bin, args,
  { cwd, encoding: 'utf8', env: { ...process.env, COPYFILE_DISABLE: '1' } }).trim();
const git = (...args) => cli('git', args);
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function copy(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}

export function verifyLogicMap(dir, id, pin) {
  const ready = json(join(dir, 'READY.json'));
  const compiled = join(dir, 'compiled');
  const meta = json(join(compiled, 'map.json'));
  if (ready.id !== id || meta.id !== id || ready.gameplaySha256 !== pin.sourceSha256 ||
      meta.sourceSha256 !== pin.sourceSha256) throw Error('地图来源版本不匹配 ' + id);
  const packed = readFileSync(join(compiled, 'physics.vidx'));
  if (sha(packed) !== pin.physics.sha256 || sha(Buffer.from(decodePackedPhysics(packed))) !== pin.physicsSha256 ||
      ready.gameplayHashes?.['physics.f32'] !== pin.physicsSha256) throw Error('碰撞数据不匹配 ' + id);
  for (const file of ['map.json', 'nav.json', 'physics-groups.json', 'physics-mask.u8', 'entity-collision-policy.json']) {
    const target = join(file === 'entity-collision-policy.json' ? dir : compiled, file);
    if (sha(readFileSync(target)) !== ready.gameplayHashes[file]) throw Error('玩法数据不匹配 ' + id + '/' + file);
  }
  const audit = json(join(dir, 'navigation-audit.json'));
  if (audit.schemaVersion !== 2 || audit.map !== id || audit.sourceSha256 !== pin.sourceSha256 ||
      audit.physicsSha256 !== pin.physicsSha256 || audit.navigationSha256 !== ready.gameplayHashes['nav.json'] ||
      audit.maskSha256 !== ready.gameplayHashes['physics-mask.u8'] ||
      audit.policySha256 !== ready.gameplayHashes['entity-collision-policy.json'] ||
      !audit.spawnSiteRoutesPassed || sha(readFileSync(join(compiled, 'nav-audit.json'))) !== pin.navAudit.sha256)
    throw Error('地图导航或出生点验证失败 ' + id);
}

function inventory(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const rel = prefix + entry.name;
    if (entry.isDirectory()) return inventory(join(dir, entry.name), rel + '/');
    if (!entry.isFile() || /[\r\n]/.test(rel)) throw Error('非普通文件 ' + rel);
    return [rel];
  }).sort();
}

async function build(args) {
  const name = args[0]?.match(/^--candidate=([a-z0-9][a-z0-9_-]{0,48})$/i)?.[1];
  if (!name || args.length !== 1) throw Error('用法：npm run build:logic -- --candidate=<批次>');
  if (git('status', '--porcelain')) throw Error('工作区有修改，请先核对提交再制作可追溯的服务端归档');
  const commit = git('rev-parse', 'HEAD');
  const output = join(repo, 'output', name, 'deploy');
  const root = resolve(repo, process.env.PERF_MAP_ROOT || mapDir);
  await syncPerf8Maps({ root, cache: join(repo, '.downloads'), check: true });
  mkdirSync(output, { recursive: true });
  const temp = mkdtempSync(join(output, '.logic-'));
  const stage = join(temp, 'tree');
  try {
    mkdirSync(stage);
    const archive = join(temp, 'source.tar');
    git('archive', '-o', archive, commit, '--', ...sources);
    cli('tar', ['-xf', archive, '-C', stage]);
    verifyScene(join(stage, 'resources'), 'de_pyramid', { logicOnly: true });
    const target = join(stage, mapDir);
    copy(join(root, 'catalog.json'), join(target, 'catalog.json'));
    const ids = PERFORMANCE_MAPS.map(({ id }) => id);
    const catalog = json(join(target, 'catalog.json')).maps;
    if (catalog.length !== ids.length || ids.some(id =>
      catalog.find(m => m.id === id)?.gameplaySha256 !== lock.maps[id].sourceSha256))
      throw Error('地图目录与发行清单不匹配');
    for (const id of ids) {
      const src = join(root, id), dest = join(target, id);
      for (const file of ['READY.json', 'compact-manifest.json', 'entity-collision-policy.json',
        'navigation-audit.json', 'compiled/map.json', 'compiled/nav.json', 'compiled/nav-audit.json',
        'compiled/physics.vidx', 'compiled/physics-mask.u8', 'compiled/physics-groups.json']) {
        copy(join(src, file), join(dest, file));
      }
      const breakables = 'flat-breakables.json';
      if (existsSync(join(src, breakables))) copy(join(src, breakables), join(dest, breakables));
      verifyLogicMap(dest, id, lock.maps[id]);
    }
    const info = { commit, entry: 'server/performance-maps.js', transport: 'WebSocket',
      maps: [...ids, 'de_pyramid'], aliases: { de_hidedust2: 'de_dust2' },
      dependencies: json(join(stage, 'package.json')).dependencies };
    writeFileSync(join(stage, 'logic-release.json'), JSON.stringify(info, null, 2) + '\n');
    writeFileSync(join(stage, 'NOTICE.txt'), noticeText(releaseNotices()));
    const files = inventory(stage);
    const sums = files.map(f => sha(readFileSync(join(stage, f))) + '  ' + f);
    writeFileSync(join(stage, 'SHA256SUMS'), sums.join('\n') + '\n');
    const file = 'logic-' + commit.slice(0, 12) + '.tar.gz';
    cli('tar', ['-czf', join(temp, file), '-C', stage, '.']);
    const bytes = readFileSync(join(temp, file));
    renameSync(join(temp, file), join(output, file));
    console.log(JSON.stringify({ ...info, file, files: files.length + 1, bytes: bytes.length, sha256: sha(bytes) }, null, 2));
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await build(process.argv.slice(2));
