import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const available = existsSync(cwd + 'artifacts/performance-maps/maps-v1/de_dust2/compiled/map.json');

// Only the test gateway delays delivery of its first termination signal.
// This makes the short gap between idle retirement and worker exit reproducible.
const runner = `
  import { ChildProcess } from 'node:child_process';
  const kill = ChildProcess.prototype.kill;
  ChildProcess.prototype.kill = function(...args) {
    ChildProcess.prototype.kill = kill;
    if (!process.connected) return kill.apply(this, args);
    process.send('retiring');
    setTimeout(() => kill.apply(this, args), 200);
    return true;
  };
  await import('./server/performance-maps.js');
`;

test('re-entry during idle retirement shares a replacement even on a multi-shard map',
  { skip: !available, timeout: 35000 }, async t => {
    const gateway = spawn(process.execPath, ['--input-type=module', '-e', runner], {
      cwd, stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: '0', PERF_HOST: '127.0.0.1',
        PERF_IDLE_MS: '1000', PERF_MAX_WORKERS: '3', PERF_SHARD_MAPS: 'de_dust2:3',
        PERF_LOGIC_GATEWAY_ONLY: '1', PERF_DISABLE_LOCAL_ASSETS: '1' },
    });
    const exited = once(gateway, 'exit');
    t.after(async () => {
      if (gateway.connected) gateway.disconnect();
      await exited;
    });
    let log = '', origin;
    const signal = AbortSignal.timeout(30000);
    while (!origin) {
      log += (await once(gateway.stdout, 'data', { signal }))[0];
      origin = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    }
    async function enter() {
      const r = await fetch(origin + '/perf/play/de_dust2/private-map.json', { signal });
      const body = await r.json();
      assert.equal(r.status, 200, body.error);
      assert.equal(body.mapId, 'de_dust2');
      return body.mapSignature;
    }
    const first = await enter();
    assert.ok(first);
    const [event] = await once(gateway, 'message', { signal });
    assert.equal(event, 'retiring');
    const signatures = await Promise.all([enter(), enter(), enter()]);
    assert.deepEqual(signatures, [first, first, first]);
    const health = await (await fetch(origin + '/perf/health', { signal })).json();
    assert.equal(health.workers.filter(w => w.id === 'de_dust2').length, 1);
  });
