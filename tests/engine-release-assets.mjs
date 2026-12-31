import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { releaseProfile, restoreToyOverlay, syncAsset, validateLock } from '../scripts/fetch-assets.mjs';

const file = (path, body) => ({ path: 'assets/' + path, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') });
const legacy = { schemaVersion: 1, version: 'v1', files: [file('model.glb', 'old')] };
const startup = ['asset-manifest.json', 'asset-manifest-mobile.json'];
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'asset-revisions-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = (name, bytes) => writeFile(join(root, name), bytes);
  const contents = JSON.stringify({ files: [file('model.glb', 'new')] });
  const revisions = { schemaVersion: 1, version: 'candidate', baseVersion: legacy.version, files: startup.map(name => file(name, contents)) };
  const resolve = options => releaseProfile(legacy, revisions, { root, ...options });
  return { root, put, contents, revisions, resolve };
}

test('a partial install never silently replaces unlocked media with an older copy', async t => {
  const { put, resolve } = await fixture(t);
  assert.equal((await resolve()).name, 'legacy');
  await put('model.glb', 'old');
  assert.equal((await resolve()).name, 'legacy');
  await put('model.glb', 'new');
  await assert.rejects(resolve(), /Refusing to overwrite/);
  assert.equal((await resolve({ profile: 'legacy' })).name, 'legacy');
  await assert.rejects(resolve({ profile: 'toy', check: true }), /startup manifest/);
  await assert.rejects(resolve({ profile: 'unknown' }), /profile/);
});

test('Toy startup inventories must match both pins and cannot bless mixed files', async t => {
  const { root, put, contents, revisions, resolve } = await fixture(t);
  await put(startup[0], contents);
  await put(startup[1], contents.replace('model', 'other'));
  await assert.rejects(resolve({check: true}), /startup manifest/);
  await put(startup[1], contents);
  await assert.rejects(resolve(), /check-only/);
  const { name, locks: [lock] } = await resolve({ check: true });
  assert.equal(name, 'candidate');
  assert.equal(lock.baseURL, undefined);
  const entry = lock.files.find(f => f.path === 'assets/model.glb');
  await put('model.glb', 'old');
  await assert.rejects(syncAsset(entry, {root,check:true}), /modified/);
  await put('model.glb', 'new');
  assert.equal((await syncAsset(entry, {root,check:true})).status, 'skipped');
  revisions.files.push(file('model.glb', 'bad'));
  await assert.rejects(resolve({ check: true }), /Conflicting/);
  revisions.baseVersion = 'v0';
  await assert.rejects(resolve({ check: true }), /base asset lock/);
});

test('the offline release is pinned to the repository base inventory', async () => {
  const read = async name => JSON.parse(await readFile(new URL('../config/' + name, import.meta.url)));
  const pins = validateLock(await read('assets-toy-revisions.json'));
  assert.equal(pins.baseVersion, (await read('assets-lock.json')).version);
  for (const path of startup) assert.ok(pins.files.some(f => f.path === 'assets/' + path));
});

test('Git supplies the 34 Toy additions and can restore all three generated files offline', async t => {
  const { root, put } = await fixture(t);
  const pins = JSON.parse(await readFile(new URL('../config/assets-toy-revisions.json', import.meta.url)));
  const additions = pins.files.filter(file => /^assets\/(gloves|cases)\//.test(file.path));
  assert.equal(additions.length, 34);
  for (const entry of additions) await syncAsset(entry, { check: true });
  await put(startup[0], 'old');
  const bad = structuredClone(pins);
  bad.files.find(f => f.path.endsWith('de_dust2_1_png.png')).bytes++;
  await assert.rejects(restoreToyOverlay(bad, { root }), /Invalid repository overlay/);
  assert.equal(await readFile(join(root, startup[0]), 'utf8'), 'old');
  assert.equal(await restoreToyOverlay(pins, { root }), 3);
  assert.equal(await restoreToyOverlay(pins, { root }), 0);
  for (const name of [...startup, 'valve-dust2/de_dust2_1_png.png']) {
    await syncAsset(pins.files.find(f => f.path === 'assets/' + name), { root, check: true });
  }
});
