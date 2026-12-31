import { existsSync, readFileSync } from 'node:fs';

const marker = new URL('./observe-until', import.meta.url);
export function deadline() {
  try {
    const until = Number(readFileSync(marker, 'utf8'));
    const left = until - Date.now();
    return Number.isSafeInteger(until) && left > 0 && left <= 86400000 ? until : 0;
  } catch { return 0; }
}

// No player data or individual event payloads enter the log. Every line is
// a delta, so short-lived map workers can be summed with long-running ones.
export function windowCounters({
  until = deadline(), enabled = () => existsSync(marker), clock = Date.now,
  send = (counts) => process.stderr.write('CS2-OBS-V2 ' + JSON.stringify(counts) + '\n'),
} = {}) {
  let counters = Object.create(null);
  let running = !!until && clock() < until;
  let timer, ticks = 0;
  function count(key, amount = 1) {
    if (running) counters[key] = (counters[key] || 0) + amount;
  }
  function flush() {
    if (!Object.keys(counters).length) return;
    const delta = counters;
    counters = Object.create(null);
    try { send(delta); } catch { stop(); }
  }
  function stop() {
    if (!running) return;
    running = false;
    clearInterval(timer);
    process.removeListener('exit', stop);
    flush();
  }
  function fail() {
    count('errors');
    stop();
  }
  function poll() {
    if (!running) return;
    try {
      if (clock() >= until || !enabled()) return stop();
      if (++ticks % 6 === 0) flush();
    } catch { fail(); }
  }
  if (running) {
    count('workers');
    timer = setInterval(poll, 5000);
    timer.unref();
    process.once('exit', stop);
  }
  return { active: () => running, count, poll, fail, stop };
}
