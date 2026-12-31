import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';

const hash = buf => createHash('sha256').update(buf).digest('hex');
const gunName = sha => 'assets/optimized/' + sha + '.zst.glb';

export function gunVariant(prep) {
  const raw = zlib.zstdDecompressSync(prep.wireBuf);
  if (raw.toString('ascii',0,4) !== 'glTF' || raw.readUInt32LE(8) !== raw.length ||
      raw.length !== prep.decodedBytes || hash(raw) !== prep.decodedSha256) {
    throw Error('Invalid optimized gun: ' + prep.clean);
  }
  return [prep.wireBuf.length, hash(prep.wireBuf)];
}

// Check the staged directory too, so an incomplete mirror fails before rollout.
export function verifyCdnMap(root, id) {
  const dir = path.join(root, 'maps', id);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'compact-manifest.json')));
  for (const [key, file] of [['mesh','render/map.mgp'],['perf8','render/map.p8b'],['physics','compiled/physics.vidx']]) {
    const meta = manifest[key];
    const buf = fs.readFileSync(path.join(dir, file));
    if (meta?.path !== file || meta.bytes !== buf.length || meta.sha256 !== hash(buf)) {
      throw Error('CDN map manifest mismatch: ' + id + '/' + file);
    }
  }
}

// Check what this exact client will request, even when the mirror has a
// perfectly consistent manifest from a different release.
export function verifyToyMap(id, entry, read, {bundled = false} = {}) {
  if (!/^[a-z0-9_-]+$/.test(id)) throw Error('Invalid Toy map: ' + id);
  let count = 0;
  function check(file, url, meta) {
    const src = new URL(url, 'https://maps.local');
    const expected = '/perf/maps/' + id + '/' + file.replace(/^compiled\//, '');
    const version = src.searchParams.get('v');
    const data = read(file);
    if (src.pathname !== expected || !data?.length || version !== hash(data) ||
        (meta && (meta.sha256 !== version || meta.bytes !== data.length))) {
      throw Error('Toy map mismatch: ' + id + '/' + file);
    }
    count++;
  }
  for (const [key, file] of [
    ['metadataUrl', 'compiled/map.json'], ['navUrl', 'compiled/nav.json'],
    ['maskUrl', 'compiled/physics-mask.u8'], ['groupsUrl', 'compiled/physics-groups.json'],
    ['policyUrl', 'entity-collision-policy.json'],
  ]) check(file, entry[key]);
  check('compiled/physics.vidx', entry.compactPhysics?.url, entry.compactPhysics);
  if (!bundled || !entry.perf8Render) check('render/map.mgp', entry.compactRender?.url, entry.compactRender);
  if (entry.perf8Render) check('render/map.p8b', entry.perf8Render.url, entry.perf8Render);
  return count;
}

export function verifyToyCdn(root, runtime, offline) {
  let guns = 0, maps = 0, mapFiles = 0;
  for (const [rel, [size, sha]] of Object.entries(runtime.cdnGunMeta || {})) {
    if (!/^assets\/weapons\/[\w./-]+\.glb$/.test(rel) || rel.includes('..') || !/^[a-f0-9]{64}$/.test(sha))
      throw Error('Invalid Toy gun entry: ' + rel);
    const original = fs.statSync(path.join(root, rel));
    const wire = fs.readFileSync(path.join(root, gunName(sha)));
    if (!original.isFile() || !original.size || wire.length !== size || hash(wire) !== sha)
      throw Error('Toy CDN gun mismatch: ' + rel);
    guns++;
  }
  for (const [id, entry] of Object.entries(offline.maps)) {
    if (runtime.bundledMaps.includes(id)) continue;
    mapFiles += verifyToyMap(id, entry, file => fs.readFileSync(path.join(root, 'maps', id, file)));
    maps++;
  }
  return {guns, maps, mapFiles};
}

export function buildDelivery(root, mapIds, gunMeta, variants) {
  for (const id of mapIds) verifyCdnMap(root, id);
  const stats = { guns:0, originalBytes:0, optimizedBytes:0, gzipFiles:0, gzipBytes:0, versionedUrls:0 };
  const files = new Set();
  for (const [rel, [size, sha]] of Object.entries(gunMeta)) {
    const wire = variants.get(rel).wireBuf;
    if (wire.length !== size || hash(wire) !== sha) throw Error('CDN gun mismatch: ' + rel);
    const target = path.join(root, gunName(sha));
    fs.mkdirSync(path.dirname(target), {recursive:true});
    fs.writeFileSync(target, wire);
    files.add(target);
    stats.guns++;
    stats.originalBytes += fs.statSync(path.join(root, rel)).size;
  }
  for (const file of files) stats.optimizedBytes += fs.statSync(file).size;

  // Trust only exact URLs for this release. A stale or invented ?v= must revalidate.
  const rules = [
    'map_hash_bucket_size 512;',
    'map_hash_max_size 8192;',
    'map $request_uri $cs2_cdn_cache_key {',
    '    ~^/(?<cs2_cdn_root_path>(?:assets|maps)/.+)$ /cs2-cdn/$cs2_cdn_root_path;',
    '    default $request_uri;',
    '}',
    'map $cs2_cdn_cache_key $cs2_cdn_cache {',
    '    default "no-cache";',
  ];
  const seen = new Map();
  for (const name of fs.readdirSync(root, {recursive:true}).sort()) {
    const rel = name.split(path.sep).join('/');
    if (!/^(assets|maps)\/[\w./-]+$/.test(rel) || rel.endsWith('.gz')) continue;
    const file = path.join(root, name);
    if (!fs.statSync(file).isFile()) continue;
    const data = fs.readFileSync(file);
    const sha = hash(data);
    const version = rel.startsWith('maps/') ? sha : sha.slice(0,12);
    rules.push('    "/cs2-cdn/' + rel + '?v=' + version + '" "public, max-age=31536000, immutable";');
    stats.versionedUrls++;
    if (data.length < 256 || !/^(maps\/|assets\/weapons\/.*\.glb$)/.test(rel) || rel.endsWith('.zst.glb')) continue;
    // Map aliases have identical bytes. Compress each unique payload once.
    const output = file + '.gz';
    if (seen.has(sha)) {
      fs.copyFileSync(seen.get(sha), output);
    } else {
      const gz = zlib.gzipSync(data, {level:6});
      if (gz.length >= data.length) continue;
      fs.writeFileSync(output, gz);
      seen.set(sha, output);
    }
    stats.gzipFiles++;
    stats.gzipBytes += fs.statSync(output).size;
  }
  rules.push('}', '');
  fs.writeFileSync(path.join(root, '..', 'cdn-cache.conf'), rules.join('\n'));
  return {...stats, optimizedFiles:files.size};
}
