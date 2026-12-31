// Run the full suite with the optional real-map fixtures enabled. Missing maps
// should fail this profile before Node silently skips their nested tests.
import { spawnSync } from 'node:child_process';
import { accessSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { syncPerf8Maps } from '../local/perf8-maps.mjs';

const root = resolve('artifacts/performance-maps/maps-v1');
await syncPerf8Maps({ root, cache: resolve('.downloads'), check: true });
const mirage = join(root, 'de_mirage');
for (const id of ['de_mirage', 'de_nuke']) {
  const file = join(root, id, 'compiled/map.json');
  if (JSON.parse(readFileSync(file, 'utf8')).id !== id) throw Error('Unexpected map in ' + file);
}
const catalog = JSON.parse(readFileSync(join(root, 'catalog.json'), 'utf8'));
for (const asset of ['Pyramid.glb', 'points.json'])
  accessSync(join('resources/infection/LostCities/Pyramid2/preview', asset));
console.log(`Real maps · Node ${process.version} · ${process.platform}/${process.arch} · ${catalog.maps.length} maps`);

// Serve the same freshly built documents to the gateway and syntax checks.
// A stale dist/ or legacy client-dist/ must not affect the result.
const dir = mkdtempSync(join(tmpdir(), 'cs-test-maps-'));
try {
  await build({ build: { outDir: dir, emptyOutDir: false, copyPublicDir: false }, logLevel: 'warn' });
  const env = {
    ...process.env, PERF_MAP_ROOT: root, PERF_GAME_DIST: dir,
    DUSTII_LAYOUT_MAP_ROOT: root, DUSTII_MIRAGE_DIRECTORY: mirage, DUSTII_PRIVATE_MAP_DIRECTORY: mirage,
    // Local room tests don't need to prefetch the platform's public key set.
    PERF_TOY_JWKS_URL: 'data:application/json,%7B%22keys%22%3A%5B%5D%7D',
  };
  const args = process.env.npm_execpath ? [process.env.npm_execpath, 'test'] : ['--test', '--test-concurrency=4', 'tests/*.mjs'];
  const result = spawnSync(process.execPath, args, { env, stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
