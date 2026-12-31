#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repositoryAssets } from '../local/repository-assets.mjs';
import { SKINS } from '../shared/skins.js';
import { packagedSkinAssets } from '../shared/packaged-skin-assets.js';
import { packagedAgentAssets } from '../shared/packaged-agent-assets.js';
import { packagedMusicAssets } from '../shared/packaged-music-assets.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_ROOT = path.join(PROJECT_ROOT, 'public', 'assets');
const DEFAULT_LOCK = path.join(PROJECT_ROOT, 'config', 'assets-lock.json');
const TOY_REVISIONS = path.join(PROJECT_ROOT, 'config', 'assets-toy-revisions.json');
const TOY_OVERLAY = path.join(PROJECT_ROOT, 'resources', 'toy-overlay', 'assets');
const STARTUP_MANIFESTS = ['assets/asset-manifest.json', 'assets/asset-manifest-mobile.json'];

// The original CDN release and the map gateway publish complementary inventories.
// Operators may still supply one complete mirror with --base-url.
export function releaseAssetLocks(baseLock) {
  validateLock(baseLock);
  const extras = [...packagedSkinAssets(SKINS), ...packagedAgentAssets(), ...packagedMusicAssets()];
  const onGateway = new Map(extras.map(file => [file.path, file]));
  for (const file of repositoryAssets) onGateway.delete(file);
  return [
    { ...baseLock, files: baseLock.files.filter(file => !onGateway.has(file.path) && !repositoryAssets.includes(file.path)) },
    { schemaVersion: 1, baseURL: 'https://cs2.duskrain.cn/perf/', files: [...onGateway.values()] },
  ];
}

export function validateAssetPath(value) {
  if (typeof value !== 'string' || !value.startsWith('assets/')) throw new Error(`Asset path must start with assets/: ${value}`);
  const parts = value.slice(7).split('/');
  if (!parts.length || parts.some(part => !/^[A-Za-z0-9_.-]+$/.test(part) || part === '.' || part === '..' || part.endsWith('.') || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part))) {
    throw new Error(`Unsafe asset path: ${value}`);
  }
  return parts;
}

export function validateLock(lock) {
  if (!lock || lock.schemaVersion !== 1 || !Array.isArray(lock.files)) throw new Error('Unsupported assets lock file');
  const names = new Set();
  for (const entry of lock.files) {
    validateAssetPath(entry.path);
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || !/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error(`Invalid size/hash: ${entry.path}`);
    if (names.has(entry.path.toLowerCase())) throw new Error(`Duplicate asset path: ${entry.path}`);
    names.add(entry.path.toLowerCase());
  }
  return lock;
}

async function optionalStat(target) {
  try { return await lstat(target); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// Reject symlinks/junctions before reading, creating, or replacing a target.
// Checking every ancestor also prevents public/ or assets/ from redirecting writes.
export async function assetDestination(root, assetPath, { create = false } = {}) {
  const parts = validateAssetPath(assetPath);
  const absoluteRoot = path.resolve(root);
  const target = path.resolve(absoluteRoot, ...parts);
  if (!target.startsWith(absoluteRoot + path.sep)) throw new Error(`Asset escapes root: ${assetPath}`);
  const parsed = path.parse(target);
  let current = parsed.root;
  const segments = target.slice(parsed.root.length).split(path.sep);
  for (let index = 0; index < segments.length; index++) {
    current = path.join(current, segments[index]);
    const final = index === segments.length - 1;
    let status = await optionalStat(current);
    if (!status && !final && create) {
      try { await mkdir(current); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      status = await lstat(current);
    }
    if (status?.isSymbolicLink()) throw new Error(`Symlink/junction is not allowed in asset path: ${current}`);
    if (status && !(final ? status.isFile() : status.isDirectory())) throw new Error(`Unexpected file type in asset path: ${current}`);
  }
  const rootStatus = await optionalStat(absoluteRoot);
  if (rootStatus) {
    const resolvedRoot = await realpath(absoluteRoot);
    const parentStatus = await optionalStat(path.dirname(target));
    if (parentStatus) {
      const relative = path.relative(resolvedRoot, await realpath(path.dirname(target)));
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error(`Asset escapes real root: ${assetPath}`);
    }
  }
  return target;
}

async function matchesFile(target, entry) {
  const status = await optionalStat(target);
  if (!status || status.size !== entry.bytes) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(target)) hash.update(chunk);
  return hash.digest('hex') === entry.sha256;
}

function downloadURL(baseURL, entry) {
  const base = new URL(baseURL);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error('Asset mirror must be an HTTP(S) URL without credentials, query, or fragment');
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  const url = new URL(entry.path, base);
  url.searchParams.set('v', entry.sha256);
  return url;
}

// These three files are generated or replaced by legacy installs. Keep their
// pinned originals outside public/ and restore only by explicit request.
export async function restoreToyOverlay(revisions, { root = DEFAULT_ROOT, source = TOY_OVERLAY } = {}) {
  validateLock(revisions);
  const files = [];
  for (const name of [...STARTUP_MANIFESTS, 'assets/valve-dust2/de_dust2_1_png.png']) {
    const entry = revisions.files.find(file => file.path === name);
    const src = await assetDestination(source, name);
    if (!entry || !await matchesFile(src, entry)) throw Error('Invalid repository overlay: ' + name);
    const target = await assetDestination(root, name);
    if (!await matchesFile(target, entry)) files.push({ entry, src });
  }
  for (const { entry, src } of files) {
    await syncAsset(entry, { root, localSource: src });
  }
  return files.length;
}

// The Toy release was built from a separate media bundle. Its startup manifests
// are themselves pinned. Never use unverified local data as a source of hashes.
export async function releaseProfile(baseLock, revisions, { root = DEFAULT_ROOT, profile = 'auto', check = false } = {}) {
  if (!['auto', 'legacy', 'toy'].includes(profile)) throw Error('Expected asset profile auto, legacy or toy');
  const locks = releaseAssetLocks(baseLock);
  if (profile === 'legacy') return { name: 'legacy', locks };
  validateLock(revisions);
  if (revisions.baseVersion !== baseLock.version) throw Error('Toy revisions require the matching base asset lock');
  const pins = new Map(revisions.files.map(entry => [entry.path, entry]));
  const manifests = [];
  for (const name of STARTUP_MANIFESTS) {
    const pin = pins.get(name);
    if (!pin) throw Error('Missing Toy manifest pin: ' + name);
    const target = await assetDestination(root, name);
    if ((await optionalStat(target))?.size !== pin.bytes) continue;
    const bytes = await readFile(target);
    if (createHash('sha256').update(bytes).digest('hex') === pin.sha256) manifests.push(JSON.parse(bytes));
  }
  if (profile === 'auto' && !manifests.length) {
    // Even without either manifest, individual Toy files or local edits might
    // still be present. Preflight before the first write, including missing files.
    if (!check) for (const { files } of locks) for (const file of files) {
      const target = await assetDestination(root, file.path);
      if (await optionalStat(target) && !await matchesFile(target, file))
        throw Error('Refusing to overwrite unrecognized media: ' + file.path + '. Use --profile legacy to explicitly restore the old release.');
    }
    return { name: 'legacy', locks };
  }
  if (!check) throw Error('Toy assets are check-only. Use assets:check or explicitly choose --profile legacy to restore the old release.');
  if (manifests.length !== STARTUP_MANIFESTS.length) throw Error('Missing or modified Toy startup manifest');
  for (const manifest of manifests) {
    validateLock({ schemaVersion: 1, files: manifest.files });
    for (const entry of manifest.files) {
      const previous = pins.get(entry.path);
      if (previous && (previous.bytes !== entry.bytes || previous.sha256 !== entry.sha256))
        throw Error('Conflicting Toy entries: ' + entry.path);
      pins.set(entry.path, entry);
    }
  }
  const files = new Map(locks.flatMap(lock => lock.files).map(entry => [entry.path, entry]));
  for (const [key, pin] of pins) files.set(key, pin);
  const lock = validateLock({ schemaVersion: 1, version: revisions.version, files: [...files.values()] });
  return { name: revisions.version, locks: [lock] };
}

export async function syncAsset(entry, { root = DEFAULT_ROOT, baseURL, check = false, fetchImpl = fetch, localSource, timeoutMs = 120_000 } = {}) {
  validateLock({ schemaVersion: 1, files: [entry] });
  let target = await assetDestination(root, entry.path);
  if (await matchesFile(target, entry)) return { path: entry.path, status: 'skipped', bytes: entry.bytes };
  if (check) throw new Error(`Missing or modified asset: ${entry.path}`);
  const url = localSource ? null : downloadURL(baseURL, entry);
  target = await assetDestination(root, entry.path, { create: true });
  const temporary = `${target}.${randomUUID()}.part`;
  let handle;
  try {
    const response = localSource ? { ok: true, body: createReadStream(localSource) } : await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} downloading ${entry.path}`);
    handle = await open(temporary, 'wx');
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > entry.bytes) throw new Error(`Size mismatch for ${entry.path}: expected ${entry.bytes}, received more`);
      hash.update(chunk);
      let offset = 0;
      while (offset < chunk.length) {
        const written = await handle.write(chunk, offset, chunk.length - offset);
        if (!written.bytesWritten) throw new Error(`Could not write ${entry.path}`);
        offset += written.bytesWritten;
      }
    }
    if (bytes !== entry.bytes || hash.digest('hex') !== entry.sha256) throw new Error(`Size/SHA-256 mismatch for ${entry.path}`);
    await handle.sync();
    await handle.close();
    handle = null;
    await assetDestination(root, entry.path);
    await rename(temporary, target);
    return { path: entry.path, status: 'downloaded', bytes };
  } finally {
    await handle?.close().catch(() => {});
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export async function syncAssets(lock, { concurrency = 4, onProgress = () => {}, ...options } = {}) {
  validateLock(lock); // Validate the whole manifest before making any changes.
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('Concurrency must be between 1 and 16');
  const result = { total: lock.files.length, totalBytes: lock.files.reduce((sum, entry) => sum + entry.bytes, 0), downloaded: 0, skipped: 0, errors: [] };
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, lock.files.length) }, async () => {
    while (next < lock.files.length) {
      const entry = lock.files[next++];
      try {
        const status = await syncAsset(entry, { baseURL: lock.baseURL, ...options });
        result[status.status]++;
        onProgress(status, result);
      } catch (error) {
        const failure = { path: entry.path, message: error.message };
        result.errors.push(failure);
        onProgress({ ...failure, status: 'error' }, result);
      }
    }
  }));
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  const options = {};
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--check') options.check = true;
    else if (args[index] === '--profile' && args[index + 1]) options.profile = args[++index];
    else if (args[index] === '--base-url' && args[index + 1]) options.baseURL = args[++index];
    else if (args[index] === '--help' || args[index] === '-h') {
      console.log('Usage: node scripts/fetch-assets.mjs [--check] [--profile auto|legacy|toy] [--base-url https://mirror.example/dust2/]\nDefault restores legacy assets. --profile toy replaces both manifests and the Dust2 image from Git, then verifies all Toy assets offline.\n--check verifies local files without downloading or changing anything.');
      return;
    } else throw new Error(`Unknown or incomplete option: ${args[index]}`);
  }
  const base = JSON.parse(await readFile(DEFAULT_LOCK, 'utf8'));
  const revisions = JSON.parse(await readFile(TOY_REVISIONS, 'utf8'));
  if (options.profile === 'toy' && !options.check) {
    if (options.baseURL) throw Error('Toy overlay is local. Omit --base-url.');
    if (revisions.baseVersion !== base.version) throw Error('Toy revisions require the matching base asset lock');
    console.log('Restored Toy overlay files: ' + await restoreToyOverlay(revisions));
    options.check = true;
  }
  const { name, locks } = await releaseProfile(base, revisions, options);
  console.log('Asset profile: ' + name);
  for (const lock of locks) {
    const bytes = lock.files.reduce((sum, asset) => sum + asset.bytes, 0);
    console.log(`${options.check ? 'Checking' : 'Restoring'} ${lock.files.length} locked assets (${(bytes / 1048576).toFixed(1)} MiB).`);
    let reported = 0;
    const result = await syncAssets(lock, { ...options, onProgress(status, progress) {
      if (status.status === 'error') console.error(`${status.path}: ${status.message}`);
      const completed = progress.downloaded + progress.skipped + progress.errors.length;
      if (completed - reported >= 25 || completed === progress.total) {
        console.log(`${completed}/${progress.total} — downloaded ${progress.downloaded}, verified ${progress.skipped}, failed ${progress.errors.length}`);
        reported = completed;
      }
    } });
    if (result.errors.length) process.exitCode = 1;
  }
  if (!process.exitCode) console.log('Assets verified. Ready for npm run build and npm start.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
