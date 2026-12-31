#!/usr/bin/env node
// Verify the exact growth ZIP and staged mirror without running any packaged code.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync, zstdDecompressSync} from 'node:zlib';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {checkToyFiles, checkToyPackage, checkToyGloves} from './toy-required.mjs';
import {ZIP_TARGET} from './toy-skin-zip.mjs';
import {collectOptionalAssets} from './cdn/build-release.mjs';
import {verifyToyCdn, verifyToyMap} from './cdn/delivery.mjs';

const [, , zip, cdn] = process.argv;
if (!zip || !cdn) throw Error('Usage: node scripts/verify-toy-release.mjs <growth.zip> <cdn-bundle>');
const archive = fs.readFileSync(zip);
if (archive.length > ZIP_TARGET) throw Error('Growth ZIP exceeds budget');
const files = unzipSync(archive);
const sha = data => createHash('sha256').update(data).digest('hex');
function read(name) {
  const data = files[name.replace(/^\.\//, '')];
  if (!data?.length) throw Error('Missing ZIP file: ' + name);
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}
function checkName(name, data) {
  const hash = name.match(/-([a-f0-9]{8})\.\w+$/)?.[1];
  if (hash !== sha(data).slice(0, 8)) throw Error('Content hash mismatch: ' + name);
}
function json(name) {
  const bytes = read(name);
  checkName(name, bytes);
  return JSON.parse(bytes);
}
function readCdn(name) {
  if (!/^assets\/[\w./-]+$/.test(name) || name.includes('..')) throw Error('Invalid asset name: ' + name);
  return fs.readFileSync(path.join(cdn, name));
}
for (const name of ['LICENSE.md', 'NOTICE.txt', 'THIRD-PARTY-NOTICES.md']) read(name);
const runtimeFile = read('index.html').toString().match(/runtime-config-[a-f0-9]{8}\.js/)?.[0];
if (!runtimeFile || !read('play.html').toString().includes(runtimeFile)) throw Error('Mismatched Toy entry points');
const source = read(runtimeFile);
checkName(runtimeFile, source);
const rt = JSON.parse(source.toString().split('__CS2_STATIC_RUNTIME__=')[1].trim().replace(/;$/, ''));
const offline = json(rt.offlineMapsPath);
json(rt.catalogPath);
checkToyFiles(rt, name => read(name).length);
checkToyGloves(rt);
checkToyPackage(rt, archive.length, ZIP_TARGET);
const external = verifyToyCdn(cdn, rt, offline);
let mapFiles = 0;
for (const id of rt.bundledMaps) {
  const entry = offline.maps[id];
  mapFiles += verifyToyMap(id, entry, file => {
    const rel = 'maps/' + id + '/' + file;
    if (rt.bundledMapsZst) return zstdDecompressSync(read(rel + '.zst.glb'));
    return gunzipSync(read(rel + (file.endsWith('.json') ? '.gz' : '.glb.gz')));
  }, {bundled:true});
  if (entry.perf8Render) {
    const [size, digest] = rt.bundledPerf8Meta[id];
    if (entry.perf8Render.sha256 !== digest || entry.perf8Render.bytes !== size) throw Error('Perf8 mismatch: ' + id);
  }
}
if (rt.prophuntConfigPath) {
  const {map:{perf8}} = json(rt.prophuntConfigPath);
  for (const key of ['perf8Render', 'compactPhysics']) {
    const original = offline.maps[perf8.id]?.[key];
    if (!original || !rt.bundledMaps.includes(perf8.id) || original.sha256 !== perf8[key]?.sha256 ||
        original.bytes !== perf8[key].bytes) throw Error('Hunt map mismatch: ' + key);
  }
}
const bundled = new Map();
for (const [names, suffix] of [[rt.bundledAssets,''],[rt.bundledGzAssets,'.gz'],[rt.bundledZstAssets,'.zst.glb']]) {
  for (const name of names) {
    const wire = read(name + suffix);
    const data = suffix === '' ? wire : suffix === '.gz' ? gunzipSync(wire) : zstdDecompressSync(wire);
    const pair = [data.length, sha(data)];
    if (rt.bundledAssetMeta[name]) {
      const [length, digest] = rt.bundledAssetMeta[name];
      if (length !== pair[0] || digest !== pair[1]) throw Error('Bundled asset mismatch: ' + name);
    } else if (name.startsWith('assets/asset-manifest-') || name.startsWith('assets/infection/')) {
      checkName(name, data);
    } else if (!data.equals(readCdn(name))) throw Error('Unmodified asset differs from mirror: ' + name);
    bundled.set(name, pair);
  }
}
if (rt.infectionConfigPath) {
  const {map, models} = json(rt.infectionConfigPath);
  for (const name of [map.arenaPath, ...Object.values(models).flatMap(m => [m.rig, m.third])]) {
    if (!bundled.has(name)) throw Error('Missing infection asset: ' + name);
  }
}
const references = new Set();
const manifests = [rt.assetManifestName, rt.assetManifestMobileName].map(name => json('assets/' + name).files);
const optional = await collectOptionalAssets(cdn);
for (const items of [...manifests, optional]) {
  for (const {path:name, bytes, sha256} of items) {
    const [want, expected] = rt.bundledAssetMeta[name] || [bytes, sha256];
    const data = bundled.has(name) ? null : readCdn(name);
    const [length, digest] = bundled.get(name) || [data.length, sha(data)];
    if (length !== want || digest !== expected) throw Error('Asset mismatch: ' + name);
    references.add(name);
  }
}
let gzipFiles = 0;
for (const name of fs.readdirSync(cdn, {recursive:true})) {
  if (!name.endsWith('.gz')) continue;
  const data = gunzipSync(fs.readFileSync(path.join(cdn, name)));
  if (!data.equals(fs.readFileSync(path.join(cdn, name.slice(0, -3))))) throw Error('Stale gzip mirror: ' + name);
  gzipFiles++;
}
console.log(JSON.stringify({
  ok:true, zipBytes:archive.length, zipSha256:sha(archive), zipFiles:Object.keys(files).length,
  bundledMaps:rt.bundledMaps, mapFiles, external, gzipFiles, bundledAssets:bundled.size,
  manifests:manifests.map(m=>m.length), optional:optional.length, uniqueReferences:references.size,
}, null, 2));
