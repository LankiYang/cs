export function createTimedSignal(parentSignal, timeoutMs, streaming = false, deferred = false) {
  if (!(timeoutMs > 0))
    return { signal: parentSignal, reset: () => {}, cleanup: () => {}, isTimedOut: () => false };
  const controller = new AbortController();
  let timedOut = false,
    idleTimer = null,
    maxTimer = null;
  const makeTimeoutError = () => {
    const err = new Error('资源下载超时，请重试');
    err.name = 'TimeoutError';
    err.code = 'ASSET_TIMEOUT';
    return err;
  };
  const onParentAbort = () =>
    controller.abort(parentSignal.reason || new DOMException('已取消', 'AbortError'));
  const onTimeout = () => {
    if (controller.signal.aborted) return;
    timedOut = true;
    controller.abort(makeTimeoutError());
  };
  const reset = () => {
    if (controller.signal.aborted) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(onTimeout, timeoutMs);
    // Queued transfers start both deadlines only when a slot becomes available.
    if (!maxTimer) maxTimer = setTimeout(onTimeout, streaming ? 45000 : Math.max(Math.round(timeoutMs * 2.5), 18000));
  };
  const cleanup = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (maxTimer) {
      clearTimeout(maxTimer);
      maxTimer = null;
    }
    parentSignal?.removeEventListener('abort', onParentAbort);
  };
  if (parentSignal?.aborted) onParentAbort();
  else {
    parentSignal?.addEventListener('abort', onParentAbort, { once: true });
    if (!deferred) reset();
  }
  return { signal: controller.signal, reset, cleanup, isTimedOut: () => timedOut };
}
