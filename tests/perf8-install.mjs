import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { PERFORMANCE_MAPS } from '../shared/performance-map-pool.js';
import { encodeCompactNavAudit } from '../shared/compact-nav-audit.js';
import { baseMapExcludes } from '../local/perf8-maps.mjs';
import lock from '../config/perf8-maps.json' with { type: 'json' };

const run = promisify(execFile);

test('fresh base extraction keeps gameplay and radars without any authoring renders', async t => {
  const temp = await mkdtemp(path.join(tmpdir(), 'cs-base-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  for (const dir of ['src/de_dust2/render', 'src/de_dust2/compiled', 'src/radars', 'out'])
    await mkdir(path.join(temp, dir), { recursive: true });
  for (const file of ['de_dust2/render/map.gltf', 'de_dust2/render/map.bin.gz', 'de_dust2/render/prop-123.webp',
    'de_dust2/render-manifest.json', 'de_dust2/compiled/physics.f32', 'radars/de_dust2.png'])
    await writeFile(path.join(temp, 'src', file), 'fixture');
  await run('tar', ['-czf', 'base.tgz', '-C', 'src', 'de_dust2', 'radars'], { cwd: temp });
  await run('tar', ['-xzf', 'base.tgz', ...baseMapExcludes, '-C', 'out'], { cwd: temp });
  assert.deepEqual(await readdir(path.join(temp, 'out/de_dust2')), ['compiled']);
  for (const file of ['de_dust2/compiled/physics.f32','radars/de_dust2.png'])
    assert.ok(existsSync(path.join(temp, 'out', file)));
});
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pin = bytes => ({ bytes: bytes.length, sha256: hash(bytes) });
const paths = { perf8: 'render/map.p8b', mesh: 'render/map.mgp', physics: 'compiled/physics.vidx' };

test('every playable standard map pins Perf8, fallback, collision and audit', () => {
  assert.deepEqual(Object.keys(lock.maps).sort(), PERFORMANCE_MAPS.map(m => m.id).sort());
  for (const map of Object.values(lock.maps)) {
    for (const key of [...Object.keys(paths), 'navAudit']) {
      assert.ok(map[key].bytes > 0);
      assert.match(map[key].sha256, /^[a-f0-9]{64}$/);
    }
  }
});

// Exercise the CLI without real maps, remote requests, npm dependencies or a media archive.
test('an old base marker cannot skip an upgrade, or expose a partial one', async t => {
  const temp = await mkdtemp(path.join(tmpdir(), 'perf8-install-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'artifacts/performance-maps/maps-v1');
  const mirror = path.join(temp, 'mirror');
  const cache = path.join(temp, '.downloads');
  const fixture = structuredClone(lock);
  const save = async (name, bytes) => {
    await mkdir(path.dirname(name), { recursive: true });
    await writeFile(name, bytes);
  };
  for (const name of ['local/install.mjs', 'local/repository-assets.mjs', 'local/perf8-maps.mjs',
    'shared/performance-map-pool.js', 'shared/compact-nav-audit.js']) {
    await mkdir(path.dirname(path.join(temp, name)), { recursive: true });
    await copyFile(new URL('../' + name, import.meta.url), path.join(temp, name));
  }
  await save(path.join(temp, 'package.json'), '{"type":"module"}');
  await save(path.join(root, 'catalog.json'), '{}');
  await save(path.join(cache, 'maps-v1.tgz.installed.json'), JSON.stringify({
    sha256: '88ebc7f9cc72436171eb34ff8e4bdcf40a365c9476478ca9f39395f9bed60ba8'
  }));
  for (const [id, item] of Object.entries(fixture.maps)) {
    const dir = path.join(root, id);
    const audit = { standPoints: [] };
    await save(path.join(dir, 'READY.json'), JSON.stringify({ id, gameplaySha256: item.sourceSha256,
      gameplayHashes: { 'physics.f32': item.physicsSha256 } }));
    await save(path.join(dir, 'compiled/nav.json'), '[]');
    await save(path.join(dir, 'navigation-audit.json'), JSON.stringify(audit));
    item.navAudit = pin(JSON.stringify(encodeCompactNavAudit([], audit)));
    for (const [key, file] of Object.entries(paths)) {
      const bytes = id + ':' + key;
      item[key] = pin(bytes);
      await save(path.join(mirror, id, file), bytes);
    }
    for (const file of ['compiled/map.json', 'compiled/physics.f32', 'compiled/physics-mask.u8',
      'compiled/physics-groups.json', 'entity-collision-policy.json']) await save(path.join(dir, file), 'base');
  }
  await save(path.join(temp, 'config/perf8-maps.json'), JSON.stringify(fixture));
  const cli = (...args) => run(process.execPath, ['local/install.mjs', '--maps-only', '--no-build', ...args],
    { cwd: temp, env: { ...process.env, PERF8_MAP_SOURCE: mirror } });
  const first = path.join(root, 'de_dust2/render/map.p8b');
  const last = path.join(mirror, 'de_vertigo/compiled/physics.vidx');
  const manifest = path.join(root, 'de_dust2/compact-manifest.json');
  await save(first, 'old');
  await save(last, 'invalid');
  await assert.rejects(cli(), /SHA-256/);
  assert.equal(await readFile(first, 'utf8'), 'old');
  assert.ok(!existsSync(manifest));
  assert.ok(!(await readdir(path.join(cache, 'perf8'))).some(name => name.endsWith('.part')));
  await save(last, 'de_vertigo:physics');
  // A failed swap after a good file was replaced must restore the old installation.
  const obstruction = path.join(root, 'de_vertigo/compiled/physics.vidx');
  await mkdir(obstruction);
  await assert.rejects(cli(), /不是普通文件/);
  assert.equal(await readFile(first, 'utf8'), 'old');
  assert.ok(!existsSync(manifest));
  await rm(obstruction, { recursive: true });
  await cli('--keep-downloads');
  await cli('--check-maps');
  const data = JSON.parse(await readFile(manifest, 'utf8'));
  assert.deepEqual((await readdir(path.join(root, 'de_vertigo/render'))).sort(), ['map.mgp', 'map.p8b']);
  assert.equal(data.schemaVersion, 3);
  assert.equal(data.totalBrBytes, fixture.maps.de_dust2.totalBrBytes);
  const original = await readFile(manifest, 'utf8');
  await save(manifest, JSON.stringify({ ...data, schemaVersion: 2 }));
  await assert.rejects(cli('--check-maps'), /清单/);
  await cli('--keep-downloads');
  assert.equal(await readFile(manifest, 'utf8'), original);
  assert.equal(data.perf8.path, paths.perf8);
  assert.equal(data.physics.path, paths.physics);
  assert.equal(data.mesh.path, paths.mesh);
  await rm(mirror, { recursive: true });
  await save(first, 'de_dust2:PERF8');
  await save(first + '.gz', gzipSync('stale'));
  await assert.rejects(cli('--check-maps'), /压缩副本/);
  await rm(first + '.gz');
  await assert.rejects(cli('--check-maps'), /校验失败/);
  await save(first + '.gz', gzipSync('stale'));
  await cli();
  assert.ok(!existsSync(first + '.gz'));
  assert.equal(await readFile(first, 'utf8'), 'de_dust2:perf8');
  await rm(path.join(cache, 'perf8'), { recursive: true });
  await rm(manifest);
  await cli();
  await cli('--check-maps');
  assert.ok(!existsSync(path.join(temp, 'public')));
});
