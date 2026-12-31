import test from 'node:test';
import assert from 'node:assert/strict';
import { windowCounters } from '../ops/observation/window.mjs';
import { createAntiCheat } from '../server/anti-cheat.js';

test('observation emits deltas and stops once on expiry, switch removal or evaluation error', () => {
  for (const reason of ['time', 'switch', 'fault']) {
    let now = 100, enabled = true;
    const sent = [];
    const w = windowCounters({ until: 200, clock: () => now, enabled: () => enabled,
      send: delta => sent.push({ ...delta }) });
    w.count('inputs', 20);
    for (let i = 0; i < 6; i++) w.poll();
    assert.deepEqual(sent, [{ workers: 1, inputs: 20 }]);
    w.count('sessions');
    if (reason === 'time') now = 200;
    if (reason === 'switch') enabled = false;
    if (reason === 'fault') w.fail();
    w.poll();
    assert.equal(w.active(), false);
    w.count('inputs');
    w.stop();
    assert.deepEqual(sent[1], reason === 'fault' ? { sessions: 1, errors: 1 } : { sessions: 1 });
    assert.equal(sent.length, 2);
  }
});

test('missing window and failed output leave the worker running with no observation', () => {
  const closed = windowCounters({ until: 0, send: () => assert.fail() });
  assert.equal(closed.active(), false);
  const broken = windowCounters({ until: Date.now() + 12000, send() { throw Error('closed log'); } });
  for (let i = 0; i < 6; i++) broken.poll();
  assert.equal(broken.active(), false);
});

test('the observer cannot read, merge or write the serving ban store or use its kick callback', () => {
  const serving = new Proxy({}, { get() { throw Error('touched serving state'); } });
  const candidate = createAntiCheat({ banStore: serving, onObservation() {} });
  const session = candidate.startSession({ playerId: 'p', onKick() { assert.fail(); } });
  assert.equal(session.onKick, null);
  assert.notEqual(candidate.banStore, serving);
  assert.equal(candidate.banStore.meta().filePath, null);
  assert.equal(candidate.mergeBans({}), false);
  assert.equal(candidate.kickBannedSessions(), 0);
});
