// Each host keeps its own cadence and join deadline. Gateways and hosts that
// measure latency through snapshot ACKs can omit the socket RTT callback.
export function socketHeartbeat(socket, onRtt) {
  let alive = true, sentAt = null;
  socket.on('pong', () => {
    alive = true;
    if (sentAt !== null) {
      onRtt(performance.now() - sentAt);
      sentAt = null;
    }
  });
  return () => {
    if (!alive) return socket.terminate();
    alive = false;
    if (onRtt) sentAt = performance.now();
    socket.ping();
  };
}
