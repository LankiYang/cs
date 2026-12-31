import { STARTER_SKINS, STARTER_KNIFE_IDS } from '../shared/progression.js';
import { getSkin } from '../shared/skins.js';
import { UTILITY_ASSETS } from '../shared/utility-assets.js';
import { AGENT_ASSETS } from '../shared/agent-assets.js';
import { AGENT_ARM_ASSETS } from '../shared/agent-arm-assets.js';
import { DEFAULT_AGENT_IDS } from '../shared/agents.js';
import { listGloveBundleAssets } from '../shared/gloves.js';

export const MAX_TOY_BYTES = 148_000_000;
export const starterIds = [...new Set([...Object.values(STARTER_SKINS), ...STARTER_KNIFE_IDS])];

// Standalone servers retain manual entry. Toy takes identity and room from the lobby.
export function toyMatchShell(html) {
  const shell = html.replace(/<!-- STANDALONE_ONLY -->[\s\S]*?<!-- \/STANDALONE_ONLY -->/g, '');
  if (!shell.includes('data-operator-slot') || /id=["'](?:nickname|room-code|join-button)["']|STANDALONE_ONLY/.test(shell)) {
    throw new Error('Unexpected Toy match entry markup. Rebuild private.html and check standalone controls.');
  }
  return shell;
}

export function requiredToyAssets() {
  const assets = new Set(['assets/viewmodel/animations.glb']);
  function add(asset, id) {
    if (!asset?.model || (asset.animation && !asset.animation.model)) {
      throw new Error('Missing required Toy model or animation: ' + id);
    }
    assets.add(asset.model);
    if (asset.animation) assets.add(asset.animation.model);
  }
  for (const id of starterIds) add(getSkin(id), id);
  for (const [id, item] of Object.entries(UTILITY_ASSETS)) add(item, id);
  for (const id of Object.values(DEFAULT_AGENT_IDS)) {
    add(AGENT_ASSETS[id], id);
    add(AGENT_ARM_ASSETS[id], id);
  }
  return assets;
}

// A bundled entry bypasses CDN fallback. Check the actual wire files before
// making a ZIP, including both manifests even on single-device test builds.
export function checkToyFiles(runtime, hasFile) {
  for (const mode of ['infection', 'prophunt']) {
    const path = runtime[mode + 'ConfigPath'];
    if (path && !hasFile(path)) throw Error('Toy arena config not bundled: ' + mode);
  }
  if (runtime.prophuntConfigPath) {
    if (!runtime.bundledPerf8Maps?.includes('de_dust2') || !runtime.bundledMaps?.includes('de_dust2'))
      throw Error('Toy Hunt requires bundled Perf8 Dust II');
    const suffix = runtime.bundledMapsZst ? '.zst.glb' : '.glb.gz';
    for (const name of ['render/map.p8b', 'compiled/physics.vidx']) {
      if (!hasFile('maps/de_dust2/' + name + suffix)) throw Error('Toy Hunt shared map missing ' + name);
    }
  }
  for (const name of [runtime.assetManifestName, runtime.assetManifestMobileName]) {
    if (!name || !runtime.bundledAssets.includes('assets/' + name))
      throw new Error('Toy startup manifest not bundled: ' + name);
  }
  for (const [paths, suffix] of [
    [runtime.bundledAssets, ''], [runtime.bundledGzAssets, '.gz'], [runtime.bundledZstAssets, '.zst.glb'],
  ]) {
    for (const rel of paths) {
      if (!hasFile(rel + suffix)) throw new Error('Missing or empty Toy file: ' + rel + suffix);
    }
  }
}

// Enforce the current packaging policy when producing a ZIP. Older clients
// can still be exercised against new servers with their original selection.
export function checkToyGloves(runtime) {
  const gloves = listGloveBundleAssets();
  const bundled = new Set([...runtime.bundledAssets, ...runtime.bundledGzAssets, ...runtime.bundledZstAssets]);
  for (const name of [...gloves.models, ...gloves.textures, ...gloves.previews]) {
    if (!bundled.has(name)) throw Error('Toy glove asset not bundled: ' + name);
  }
}

export function checkToyPackage(runtime, bytes, limit = MAX_TOY_BYTES) {
  const cap = Math.min(limit, MAX_TOY_BYTES);
  if (bytes > cap) throw new Error('Toy package too large: ' + bytes + ' > ' + cap + ' bytes');
  const bundled = new Set([...runtime.bundledAssets, ...runtime.bundledGzAssets, ...runtime.bundledZstAssets]);
  for (const file of requiredToyAssets()) {
    if (!bundled.has(file)) throw new Error('Required Toy asset not bundled: ' + file);
  }
}
