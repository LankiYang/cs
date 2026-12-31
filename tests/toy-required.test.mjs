import test from 'node:test';
import assert from 'node:assert/strict';
import { WEAPONS } from '../shared/weapons.js';
import { STARTER_SKINS } from '../shared/progression.js';
import { getSkin } from '../shared/skins.js';
import { UTILITY_ASSETS } from '../shared/utility-assets.js';
import { checkToyFiles, checkToyGloves, checkToyPackage, requiredToyAssets, starterIds } from '../scripts/toy-required.mjs';
import { listGloveBundleAssets } from '../shared/gloves.js';

test('Toy production checks the complete glove sets, including the handwrap model', () => {
  const files = listGloveBundleAssets();
  const rt = { bundledAssets: [...files.previews, ...files.textures], bundledZstAssets: files.models, bundledGzAssets: [] };
  checkToyGloves(rt);
  for (const file of [...files.models,...files.textures,...files.previews]) {
    assert.throws(() => checkToyGloves({ ...rt, bundledAssets: rt.bundledAssets.filter(x=>x!==file),
      bundledZstAssets: rt.bundledZstAssets.filter(x=>x!==file) }), /glove asset not bundled/);
  }
});

function manifest() {
  return { bundledAssets: [], bundledGzAssets: [], bundledZstAssets: [...requiredToyAssets()] };
}

test('Toy reserves each stock gun, both starter knives, equipment and their animations', () => {
  const assets = requiredToyAssets();
  const guns = Object.keys(WEAPONS).filter(id => id !== 'knife');
  assert.ok(guns.length >= 34);
  for (const weapon of guns) {
    const skin = getSkin(STARTER_SKINS[weapon]);
    assert.equal(skin.weapon, weapon);
    assert.equal(skin.condition, 'Vanilla');
    assert.ok(starterIds.includes(skin.id));
  }
  for (const id of ['default-ct-vanilla', 'default-t-vanilla']) assert.ok(starterIds.includes(id));
  for (const item of [...starterIds.map(getSkin), ...Object.values(UTILITY_ASSETS)]) {
    assert.ok(assets.has(item.model));
    if (item.animation) assert.ok(assets.has(item.animation.model));
  }
  assert.ok(assets.has('assets/viewmodel/animations.glb'));
});

test('Toy rejects missing GLBs and missing companion animations even when previews exist', () => {
  for (const path of [getSkin('bizon-vanilla').model, getSkin('aug-vanilla').animation.model]) {
    const runtime = manifest();
    runtime.bundledAssets.push(getSkin('bizon-vanilla').preview);
    runtime.bundledZstAssets = runtime.bundledZstAssets.filter(file => file !== path);
    assert.throws(() => checkToyPackage(runtime, 100), /not bundled/);
    runtime.bundledGzAssets.push(path);
    checkToyPackage(runtime, 100);
  }
});

test('Toy checks the physical desktop and mobile manifests and compressed assets before zipping', () => {
  const runtime = {
    assetManifestName: 'asset-manifest-12345678.json',
    assetManifestMobileName: 'asset-manifest-mobile-87654321.json',
    bundledAssets: ['assets/asset-manifest-12345678.json', 'assets/asset-manifest-mobile-87654321.json'],
    bundledGzAssets: ['assets/one.glb'], bundledZstAssets: ['assets/two.glb'],
  };
  const files = new Set([...runtime.bundledAssets, 'assets/one.glb.gz', 'assets/two.glb.zst.glb']);
  checkToyFiles(runtime, path => files.has(path));
  for (const missing of files) {
    assert.throws(() => checkToyFiles(runtime, path => path !== missing && files.has(path)),
      error => error.message.endsWith(missing));
  }
  for (const field of ['assetManifestName', 'assetManifestMobileName'])
    assert.throws(() => checkToyFiles({...runtime, [field]: 'stale.json'}, () => true), /manifest not bundled/);
});

test('Toy ceiling is decimal 148 MB and a smaller explicit budget is respected', () => {
  checkToyPackage(manifest(), 148_000_000);
  assert.throws(() => checkToyPackage(manifest(), 148_000_001, 155_000_000), /too large/);
  assert.throws(() => checkToyPackage(manifest(), 137_000_001, 137_000_000), /too large/);
});
