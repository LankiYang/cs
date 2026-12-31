import { sha256Hex } from '../shared/sha256.js';

// A few WebViews acknowledge Cache.put but cannot read even the just-written key.
// Only use IndexedDB after a successful, unreadable probe on an external Toy map.
// Permission denials, quota errors and timeouts are not permission to retry writes.
const name = 'dust2-map-backup-v1';
const probes = new WeakMap();
const maxFile = 48 * 1024 * 1024;
export const maxMapBackupBytes = 144 * 1024 * 1024;
let opening, generation = 0;

function openDatabase() {
  if (opening) return opening;
  opening = new Promise(resolve => {
    let request, done = false;
    const finish = value => {
      if (done) { value?.close(); return; }
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 1200);
    try {
      request = globalThis.indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        if (done) { request.transaction.abort(); return; }
        request.result.createObjectStore('index');
        request.result.createObjectStore('files');
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = null; };
        db.onclose = () => { opening = null; };
        finish(db);
      };
      request.onerror = request.onblocked = () => finish(null);
    } catch { finish(null); }
  });
  return opening;
}

// Keep metadata separate so inspection and eviction never read map bodies.
async function transaction(mode, start) {
  const db = await openDatabase();
  if (!db) return;
  return new Promise(resolve => {
    let tx, result;
    const finish = value => { clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => {
      try { tx?.abort(); } catch {}
      finish();
    }, 2500);
    try {
      tx = db.transaction(['index', 'files'], mode);
      tx.oncomplete = () => finish(result?.result);
      tx.onabort = () => finish();
      result = start(tx.objectStore('index'), tx.objectStore('files'));
    } catch {
      try { tx?.abort(); } catch {}
      finish();
    }
  });
}

export function mapBackupEvictions(rows, key, bytes, limit = maxMapBackupBytes) {
  const others = rows.filter(row => row.key !== key).sort((a,b) => a.at - b.at);
  let total = others.reduce((n, row) => n + row.bytes, bytes);
  const stale = [];
  for (const row of others) {
    if (total <= limit) break;
    stale.push(row.key);
    total -= row.bytes;
  }
  return stale;
}

const store = {
  async read(key) {
    const data = await transaction('readonly', (_, files) => files.get(key));
    if (data === undefined) return;
    if (!(data instanceof ArrayBuffer) || data.byteLength > maxFile || await sha256Hex(data) !== key) {
      await transaction('readwrite', (index, files) => { index.delete(key); files.delete(key); });
      return;
    }
    return new Response(data, { headers: { 'content-length': String(data.byteLength),
      'x-dust2-bytes': String(data.byteLength), 'x-dust2-sha256': key } });
  },
  async write(key, data, signal, epoch) {
    if (data.byteLength > maxFile || signal?.aborted || generation !== epoch) return;
    // Concurrent writers share a single readwrite transaction queue. Evict
    // and put atomically so a failed write cannot remove a previous map.
    await transaction('readwrite', (index, files) => {
      const list = index.getAll();
      list.onsuccess = () => {
        if (generation !== epoch || signal?.aborted) return;
        for (const old of mapBackupEvictions(list.result, key, data.byteLength)) {
          index.delete(old);
          files.delete(old);
        }
        files.put(data, key);
        index.put({ key, at: Date.now(), bytes: data.byteLength }, key);
      };
    });
  },
};

export const mapBackupGeneration = () => generation;
export async function mapBackupFor(storage, cache, url) {
  if (!storage || cache?.writable !== true) return null;
  try { if (!globalThis.indexedDB) return null; } catch { return null; }
  if (!probes.has(storage)) probes.set(storage, (async () => {
    const key = new URL('/__map_cache__/probe-' + Math.random().toString(36).slice(2), url).href;
    try {
      await cache.put(key, new Response('1'));
      const hit = await cache.match(key);
      if (cache.writable) await cache.delete(key);
      if (hit || !cache.writable) return null;
      return await openDatabase() ? store : null;
    } catch { return null; }
  })());
  return probes.get(storage);
}

export async function mapBackupStats() {
  if (!opening && !globalThis.__CS2_STATIC_RUNTIME__) return { count: 0, bytes: 0 };
  const list = await transaction('readonly', index => index.getAll());
  return { count: list?.length || 0, bytes: list?.reduce((n, row) => n + row.bytes, 0) || 0 };
}

export function clearMapBackup() {
  generation++;
  if (!opening && !globalThis.__CS2_STATIC_RUNTIME__) return;
  return transaction('readwrite', (index, files) => { index.clear(); files.clear(); });
}
