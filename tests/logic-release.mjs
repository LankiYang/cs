import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import lock from '../config/perf8-maps.json' with { type: 'json' };
import { verifyLogicMap } from '../scripts/build-logic-release.mjs';
import { dustTests } from './fixtures/dust-hunt.mjs';

test('logic release uses packed physics only and refuses mismatched collision, navigation or spawn evidence', dustTests, t => {
  const id = 'de_dust2';
  const src = resolve(process.env.PERF_MAP_ROOT || 'artifacts/performance-maps/maps-v1', id);
  const copy = mkdtempSync(join(tmpdir(), 'logic-map-'));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  for (const file of ['READY.json', 'entity-collision-policy.json', 'navigation-audit.json',
    'compiled/map.json', 'compiled/physics.vidx', 'compiled/physics-mask.u8', 'compiled/physics-groups.json',
    'compiled/nav.json', 'compiled/nav-audit.json']) cpSync(join(src, file), join(copy, file));
  const verify = () => verifyLogicMap(copy, id, lock.maps[id]);
  verify();
  for (const [file, error] of [['compiled/physics.vidx', /碰撞/], ['compiled/nav.json', /玩法/],
    ['compiled/nav-audit.json', /导航/], ['entity-collision-policy.json', /玩法/]]) {
    writeFileSync(join(copy, file), 'stale');
    assert.throws(verify, error);
    cpSync(join(src, file), join(copy, file));
  }
  const file = join(copy, 'navigation-audit.json');
  const audit = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...audit, spawnSiteRoutesPassed: false }));
  assert.throws(verify, /出生点/);
});
