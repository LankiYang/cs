// Some WebViews expose CacheStorage but reject individual operations, or
// never settle them. A native operation cannot be cancelled. Bound our wait
// and stop issuing more calls on that page instead of stalling every file.
const guarded = new WeakMap();
const CACHE_WAIT_MS = 3000;

function guard(storage) {
  const opening = new Map();
  let readFailure, writeFailure;
  async function run(operation, write = false) {
    if (readFailure) throw readFailure;
    if (write && writeFailure) throw writeFailure;
    let timer;
    try {
      const pending = operation();
      return await Promise.race([pending, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new DOMException('缓存响应超时', 'TimeoutError')), CACHE_WAIT_MS);
      })]);
    } catch (error) {
      if (['SecurityError', 'NotAllowedError', 'TimeoutError'].includes(error?.name)) {
        if (write) writeFailure = error;
        else readFailure = error;
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  const wrap = cache => ({
    get writable() { return !readFailure && !writeFailure; },
    match: key => run(() => cache.match(key)).catch(() => undefined),
    keys: () => run(() => cache.keys()).catch(() => []),
    put: (key, value) => run(() => cache.put(key, value), true),
    delete: key => run(() => cache.delete(key), true),
  });
  return {
    open(name) {
      if (opening.has(name)) return opening.get(name);
      const pending = run(() => storage.open(name)).then(wrap).finally(() => {
        if (opening.get(name) === pending) opening.delete(name);
      });
      opening.set(name, pending);
      return pending;
    },
    keys: () => run(() => storage.keys()).catch(() => []),
    delete(name) {
      opening.delete(name);
      return run(() => storage.delete(name), true);
    },
  };
}

export function getCacheStorage() {
  try {
    const storage = globalThis.caches;
    if (!storage) return null;
    if (!guarded.has(storage)) guarded.set(storage, guard(storage));
    return guarded.get(storage);
  }
  catch { return null; }
}
