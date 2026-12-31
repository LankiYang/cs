import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import lock from '../config/perf8-maps.json' with { type: 'json' };
import { PERFORMANCE_MAPS } from '../shared/performance-map-pool.js';
import { encodeCompactNavAudit } from '../shared/compact-nav-audit.js';

const run = promisify(execFile);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const files = { perf8: 'render/map.p8b', mesh: 'render/map.mgp', physics: 'compiled/physics.vidx' };
const navPath = 'compiled/nav-audit.json';
const manifest = 'compact-manifest.json';
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

// Upstream glTF sources belong to authoring workspaces only.
export const baseMapExcludes = ['--exclude=*/render', '--exclude=*/render/*', '--exclude=*/render-manifest.json*'];

export function hasBaseMaps(root) {
  return existsSync(path.join(root, 'catalog.json')) && PERFORMANCE_MAPS.every(({ id }) =>
    ['READY.json', 'navigation-audit.json', 'compiled/nav.json', 'compiled/map.json',
      'compiled/physics.f32', 'compiled/physics-mask.u8', 'compiled/physics-groups.json',
      'entity-collision-policy.json']
      .every(file => existsSync(path.join(root, id, file))));
}

function manifestFor(id, pin) {
  const { mesh, physics, perf8, totalBrBytes, totalGzBytes } = pin;
  return { schemaVersion: 3, id, mesh: { path: files.mesh, ...mesh },
    physics: { path: files.physics, ...physics }, totalBrBytes, totalGzBytes,
    perf8: { path: files.perf8, ...perf8 } };
}

function manifestMatches(data, id, pin) {
  return isDeepStrictEqual(data, manifestFor(id, pin));
}

// Startup stays offline. setup:maps and maps:check also verify every digest.
export function hasPerf8Maps(root) {
  try {
    return hasBaseMaps(root) && PERFORMANCE_MAPS.every(({ id }) => {
      const dir = path.join(root, id), pin = lock.maps[id];
      return manifestMatches(readJson(path.join(dir, manifest)), id, pin) &&
        Object.entries({ ...files, navAudit: navPath }).every(([key, file]) =>
          statSync(path.join(dir, file)).size === pin[key].bytes);
    });
  } catch { return false; }
}

function matchesBytes(data, pin) {
  return data.length === pin.bytes && sha(data) === pin.sha256;
}

async function matches(file, pin) {
  try {
    return (await stat(file)).size === pin.bytes && matchesBytes(await readFile(file), pin);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function fetchPinned(source, relative, target, pin) {
  if (await matches(target, pin)) return;
  const temp = target + '.' + randomUUID() + '.part';
  try {
    if (source.startsWith('https://')) {
      const url = new URL(relative, source.endsWith('/') ? source : source + '/');
      url.searchParams.set('v', pin.sha256);
      await run('curl', ['--proto', '=https', '-fsSL', '--compressed', '--connect-timeout', '15',
        '--max-time', '600', '--retry', '3', '--max-filesize', String(pin.bytes), '-o', temp, url.href]);
    } else {
      await copyFile(path.join(source, relative), temp);
    }
    if (!await matches(temp, pin)) throw Error('文件长度或 SHA-256 不符');
    await rename(temp, target);
    console.log('Perf8: ' + relative);
  } catch (error) {
    throw Error('Perf8 ' + relative + ' 获取失败：' + error.message, { cause: error });
  } finally {
    await rm(temp, { force: true });
  }
}

// Download and validate everything before replacing files. Publish manifests last.
async function activate(root, changes) {
  if (!changes.length) return;
  const stage = await mkdtemp(path.join(root, '.perf8-'));
  const undo = [];
  let cleanup = true;
  try {
    for (const [i, { source, bytes }] of changes.entries()) {
      const next = path.join(stage, 'new-' + i);
      if (source) await copyFile(source, next);
      else if (bytes) await writeFile(next, bytes);
    }
    for (const [i, { target, source, bytes }] of changes.entries()) {
      await mkdir(path.dirname(target), { recursive: true });
      const backup = path.join(stage, 'old-' + i);
      if (existsSync(target)) {
        if (!(await stat(target)).isFile()) throw Error('不是普通文件：' + target);
        await rename(target, backup);
        undo.push(() => rename(backup, target));
      }
      if (source || bytes) {
        await rename(path.join(stage, 'new-' + i), target);
        undo.push(() => rm(target, { force: true }));
      }
    }
  } catch (error) {
    try { for (const restore of undo.reverse()) await restore(); }
    catch (rollback) {
      cleanup = false;
      throw new AggregateError([error, rollback], '还原失败，保留了备份：' + stage);
    }
    throw error;
  } finally {
    if (cleanup) await rm(stage, { recursive: true, force: true });
  }
}

export async function syncPerf8Maps({ root, cache, downloadOnly = false, check = false, keep = false,
  source = process.env.PERF8_MAP_SOURCE || lock.baseURL }) {
  if (!downloadOnly && !hasBaseMaps(root)) throw Error('基础地图缺失，请运行 npm run setup:maps');
  const changes = [], manifests = [], pending = [];
  const cacheDir = path.join(cache, 'perf8');
  for (const { id } of PERFORMANCE_MAPS) {
    const dir = path.join(root, id), pin = lock.maps[id];
    const next = manifestFor(id, pin);
    if (!downloadOnly) {
      const ready = readJson(path.join(dir, 'READY.json'));
      if (ready.id !== id || ready.gameplaySha256 !== pin.sourceSha256 ||
          ready.gameplayHashes?.['physics.f32'] !== pin.physicsSha256) {
        throw Error('基础地图版本不匹配：' + id);
      }
    }
    for (const [key, file] of Object.entries({ ...files, navAudit: navPath })) {
      const entry = pin[key], target = path.join(dir, file);
      if (!downloadOnly) {
        // The local gateway prefers compressed sidecars even when the raw file exists.
        for (const [extension, decode] of [['.br', brotliDecompressSync], ['.gz', gunzipSync]]) {
          const sidecar = target + extension;
          if (!existsSync(sidecar)) continue;
          let valid = false;
          try { valid = matchesBytes(decode(await readFile(sidecar), { maxOutputLength: entry.bytes }), entry); }
          catch (error) { if (error.syscall) throw error; }
          if (!valid) {
            if (check) throw Error('压缩副本校验失败：' + sidecar);
            changes.push({ target: sidecar });
          }
        }
        if (await matches(target, entry)) continue;
        if (check) throw Error('地图文件缺失或校验失败：' + target);
      }
      if (key === 'navAudit') {
        if (downloadOnly) continue;
        const audit = encodeCompactNavAudit(readJson(path.join(dir, 'compiled/nav.json')),
          readJson(path.join(dir, 'navigation-audit.json')));
        const bytes = Buffer.from(JSON.stringify(audit));
        if (!matchesBytes(bytes, entry)) throw Error('导航数据版本不匹配：' + id);
        changes.push({ target, bytes });
      } else {
        const cached = path.join(cacheDir, entry.sha256);
        pending.push(() => fetchPinned(source, id + '/' + file, cached, entry));
        changes.push({ target, source: cached });
      }
    }
    if (downloadOnly) continue;
    const target = path.join(dir, manifest);
    let current;
    try { current = readJson(target); }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    if (!manifestMatches(current, id, pin)) {
      if (check) throw Error('地图清单不匹配：' + target);
      manifests.push({ target, bytes: JSON.stringify(next, null, 2) + '\n' });
    }
  }
  if (pending.length) {
    await mkdir(cacheDir, { recursive: true });
    // Keep two transfers in flight and leave completed downloads available for retries.
    let failure;
    const worker = async () => {
      while (!failure && pending.length) {
        const job = pending.shift();
        try { await job(); }
        catch (error) { failure ??= error; }
      }
    };
    await Promise.all([worker(), worker()]);
    if (failure) throw failure;
  }
  if (!downloadOnly && !check) {
    await activate(root, changes.concat(manifests));
    if (!keep) {
      for (const change of changes) {
        if (change.source) await rm(change.source, { force: true });
      }
    }
  }
  console.log('Perf8 ' + lock.release + '：' + PERFORMANCE_MAPS.length + ' 张地图' +
    (downloadOnly ? '的渲染和碰撞包已缓存' : '的渲染、备用网格、碰撞及导航校验通过'));
}
