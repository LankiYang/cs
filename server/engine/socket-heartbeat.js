// Each host keeps its own cadence and join deadline. Gateways and hosts that
// measure latency through snapshot ACKs can omit the socket RTT callback.
export function socketHeartbeat(socket, onRtt) {
  let alive = true, sentAt = null, stopped = false;
  function pong() {
    alive = true;
    if (sentAt !== null) {
      onRtt(performance.now() - sentAt);
      sentAt = null;
    }
  }
  function stop() {
    stopped = true;
    socket.off('pong', pong);
  }
  socket.on('pong', pong);
  socket.once('close', stop);
  return () => {
    if (stopped) return;
    if (!alive) {
      stop();
      return socket.terminate();
    }
    alive = false;
    // Allow a close handshake to finish, without queuing another ping.
    if (socket.readyState !== undefined && socket.readyState !== 1) return;
    if (onRtt) sentAt = performance.now();
    socket.ping();
  };
}

// Allow a final notification to leave the send queue. A client that has
// already closed must not keep either callback (and the socket) alive.
export function closeAfterNotice(socket, code, reason, forceAfterMs) {
  const close = setTimeout(() => socket.close(code, reason), 40);
  const force = forceAfterMs ? setTimeout(() => socket.terminate(), forceAfterMs) : null;
  close.unref?.();
  force?.unref?.();
  socket.once?.('close', () => {
    clearTimeout(close);
    clearTimeout(force);
  });
}
