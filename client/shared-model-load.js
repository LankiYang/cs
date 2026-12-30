import { disposeModelSource } from './resource-lifecycle.js';
import { downloadSessionSignal } from './loading.js';

// A room, an equipment preview and a later room can request the same source.
// Keep work alive until the last caller or the owning download session leaves.
export function sharedModelLoad(pending, key, signal, load, onProgress) {
  signal?.throwIfAborted();
  let job = pending.get(key);
  if (!job) {
    const controller = new AbortController();
    const session = downloadSessionSignal();
    job = { controller, callers: new Set() };
    pending.set(key, job);
    const progress = value => {
      for (const caller of job.callers) caller.onProgress?.(value);
    };
    const finish = (method, value) => {
      session.removeEventListener('abort', cancel);
      if (pending.get(key) === job) pending.delete(key);
      for (const caller of job.callers) {
        caller.signal?.removeEventListener('abort', caller.abort);
        caller[method](value);
      }
      job.callers.clear();
    };
    const cancel = () => {
      finish('reject', session.reason || new DOMException('已取消', 'AbortError'));
      controller.abort(session.reason);
    };
    session.addEventListener('abort', cancel, { once: true });
    job.detach = () => session.removeEventListener('abort', cancel);
    Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return load(controller.signal, progress);
    }).then(value => finish('resolve', value), error => finish('reject', error));
  }
  return new Promise((resolve, reject) => {
    const caller = { signal, resolve, reject, onProgress };
    caller.abort = () => {
      job.callers.delete(caller);
      if (!job.callers.size) {
        job.detach();
        pending.delete(key);
        job.controller.abort(signal.reason);
      }
      reject(signal.reason);
    };
    job.callers.add(caller);
    signal?.addEventListener('abort', caller.abort, { once: true });
  });
}

// GLTF parsing itself can outlive the fetch signal. Only the unshared result
// of a cancelled parse is ours to free, before publishing it to a cache.
export function checkModelSource(scene, signal) {
  if (signal?.aborted) {
    disposeModelSource(scene);
    signal.throwIfAborted();
  }
}
