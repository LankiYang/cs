import test from 'node:test';
import assert from 'node:assert/strict';
import { createAntiCheat } from '../server/anti-cheat.js';
import { comparePolicy } from '../ops/observation/compare.mjs';

function fixture(overrides = {}) {
  const peers = new Map(), counts = {}, faults = [];
  const live = {
    enforceMode: 'soft', banStore: {},
    startSession(info) { peers.set(info.playerId, info); return info; },
    endSession(id) { return peers.delete(id); },
    checkBan() { return { banned: true }; },
    mergeBans() { peers.get('p').onKick({ reason: 'sync' }); return true; },
    onInput() {}, observeRoomEvents() {}, updateClientSignals() {}, observeViewTime() {}, observeShotFlood() {},
    maxAllowedRewindMsFor() { return 140; },
    checkShotRateAndJump() { return { allow: true }; },
    evaluateShot() { return { allow: true }; },
    ...overrides.live,
  };
  const ac = comparePolicy({
    live, createCandidate: overrides.createCandidate || createAntiCheat,
    active: overrides.active || (() => true),
    fail: overrides.fail || (() => faults.push(1)),
    count: overrides.count || ((key, n = 1) => { counts[key] = (counts[key] || 0) + n; }),
  });
  return { live, peers, counts, faults, ac };
}

test('real candidate recommends account or session action without kicks, live bans or telemetry', () => {
  let candidate, options, kicked = 0;
  const { ac, counts, faults, live } = fixture({
    createCandidate(opts) { options = opts; return candidate = createAntiCheat(opts); },
  });
  assert.equal(options.banFile, '');
  assert.equal(options.persistBans, false);
  assert.equal(options.onBanIssued, undefined);
  assert.equal(options.banStore, undefined);
  assert.equal(ac.banStore, live.banStore);
  for (const verifiedUid of ['real-uid', 'other-user']) {
    const p = { id: 'p', lifeId: 1, alive: true, team: 'T', weapon: 'ak47', name: 'private' };
    const real = ac.startSession({ playerId: p.id, uid: 'real-uid', verifiedUid, name: p.name,
      ipHash: 'hidden-ip', banIpHash: 'hidden-net', onKick() { kicked++; } });
    assert.equal(real.uid, 'real-uid');
    const side = candidate.getSession(p.id);
    assert.equal(side.verified, verifiedUid === 'real-uid');
    assert.equal(side.onKick, null);
    assert.doesNotMatch(JSON.stringify(side), /real-uid|other-user|private|hidden-/);
    ac.onInput(p, { seq: 1, yaw: 0, pitch: 0, forward: 0, right: 0 }, null, 7000);
    const result = ac.evaluateShot(p, { seq: 2, yaw: 0.6, pitch: 0 }, null, 7033);
    assert.deepEqual(result, { allow: true });
    ac.confirmShotHit(result.shot, p, { id: 'v', team: 'CT' }, { weapon: 'ak47' }, 7034);
    ac.onInput(p, { seq: 3, yaw: 0, pitch: 0, forward: 0, right: 0 }, null, 7066);
    // Same synthetic server fixture as the enforcement regression suite.
    const yaws = [0, 0.28, -0.15, 0.42, 0.05, 0.35, -0.22, 0.48, 0.10, 0.40];
    yaws.forEach((yaw, i) => ac.onInput(p, { seq: i + 10, yaw, pitch: 0.02, fire: true,
      forward: Math.cos(yaw), right: Math.sin(yaw) }, null, 10000 + i * 33));
    assert.equal(side.kicked, false);
    assert.equal(ac.endSession(p.id), true);
    assert.equal(candidate.summary().activeSessions, 0);
  }
  assert.equal(kicked, 0);
  assert.equal(candidate.summary().counters.bansIssued, 0);
  assert.equal(candidate.banStore.meta().totalActive, 0);
  assert.equal(counts.sessions, 2);
  assert.equal(counts.verified, 1);
  assert.equal(counts.wouldAccount, 1);
  assert.equal(counts.wouldSession, 1);
  assert.equal(counts.candidateOnly, 2);
  assert.equal(counts.shots, 2);
  assert.ok(counts.signals > 0);
  assert.deepEqual(faults, []);
});

test('session pairing de-duplicates proposals, isolates sync kicks and preserves live callback results', () => {
  let propose;
  const { ac, peers, counts, faults } = fixture({ createCandidate(opts) {
    propose = opts.onObservation;
    return { startSession() {}, endSession() {} };
  } });
  const fired = [];
  for (const kind of ['liveOnly', 'candidateOnly', 'both', 'neither', 'sync']) {
    ac.startSession({ playerId: 'p', onKick: info => fired.push(info.reason) });
    if (kind === 'liveOnly' || kind === 'both') peers.get('p').onKick({ reason: kind });
    if (kind === 'sync') assert.equal(ac.mergeBans({}), true);
    if (kind === 'both' || kind === 'candidateOnly') {
      for (let i = 0; i < 2; i++) propose({ playerId: 'p', scope: 'session' });
    }
    ac.endSession('p');
  }
  assert.deepEqual(fired, ['liveOnly', 'both', 'sync']);
  assert.deepEqual(counts, { sessions: 5, ended: 5, liveOnly: 1, candidateOnly: 1, both: 1, neither: 1,
    syncKicks: 1, liveActions: 2, wouldSession: 2 });
  assert.deepEqual(faults, []);
});

test('candidate cannot steer shots, rewind, join checks or mutate live player and event data', () => {
  const seen = [];
  const { ac, counts, faults } = fixture({
    live: { evaluateShot(p, input) { return input.seq === 1 ? { allow: false, reason: 'old' } : { allow: true }; } },
    createCandidate: () => ({
      onInput(p, i, raw) { seen.push(p, i, raw); p.weapon = 'other'; i.moves[0].yaw++; },
      evaluateShot(p, i, c) { seen.push(p, i, c); return { allow: i.seq === 1, shot: {} }; },
      checkShotRateAndJump() { return { allow: false }; },
      maxAllowedRewindMsFor() { return 30; },
      observeRoomEvents(room, events) { seen.push(...room.players.values(), ...events); events[0].credited = false; },
    }),
  });
  const p = { id: 'p', weapon: 'ak47', playerUid: 'secret' };
  const packet = { seq: 1, moves: [{ yaw: 0, key: 'secret' }] };
  const cmd = { receivedAt: 10, socket: 'secret' };
  ac.onInput(p, packet, 'secret', 10);
  assert.deepEqual(ac.evaluateShot(p, packet, cmd, 10), { allow: false, reason: 'old' });
  assert.deepEqual(ac.evaluateShot(p, { seq: 2 }, cmd, 11), { allow: true });
  assert.deepEqual(ac.checkShotRateAndJump(p, packet, 10), { allow: true });
  assert.deepEqual(ac.checkBan({}), { banned: true });
  assert.equal(ac.maxAllowedRewindMsFor(p.id, 60), 140);
  const kill = { type: 'kill', victimId: 'p', credited: true, victimName: 'secret' };
  ac.observeRoomEvents({ players: new Map([['p', p]]) }, [kill]);
  assert.equal(kill.credited, true);
  assert.equal(packet.moves[0].yaw, 0);
  assert.equal(p.weapon, 'ak47');
  assert.doesNotMatch(JSON.stringify(seen), /secret/);
  assert.deepEqual(counts, { inputs: 1, shots: 2, liveRejects: 1, candidateRejects: 1, rejectDiff: 2,
    rateChecks: 1, rateDiff: 1, rewindChecks: 1, rewindDiff: 1 });
  assert.deepEqual(faults, []);
});

test('sidecar faults including queued post-shot callbacks cannot interrupt live settlement', () => {
  for (const fault of ['constructor', 'count', 'input', 'settle', 'after']) {
    let failures = 0, liveCalls = 0;
    const crash = () => { throw Error('sidecar'); };
    const { ac } = fixture({
      live: { onInput() { liveCalls++; } },
      fail() { failures++; crash(); },
      ...(fault === 'count' ? { count: crash } : {}),
      createCandidate() {
        if (fault === 'constructor') crash();
        return {
          evaluateShot: () => ({ allow: true, shot: {}, afterFire: fault === 'after' ? crash : () => {} }),
          onInput: crash, confirmShotHit: fault === 'settle' ? crash : () => {},
        };
      },
    });
    const result = ac.evaluateShot({ id: 'p' }, { seq: 1 });
    if (result.shot) ac.confirmShotHit(result.shot, {}, {}, {});
    result.afterFire?.();
    for (let i = 0; i < 5; i++) ac.onInput({}, {});
    assert.equal(liveCalls, 5);
    assert.equal(failures, 1);
  }
});

test('an inactive observer stays off even for delayed callbacks; live errors still propagate', () => {
  let active = true, calls = 0;
  const { ac, faults } = fixture({
    active: () => active, createCandidate: () => ({
      evaluateShot: () => ({ allow: true, shot: {}, afterFire() { calls++; } }),
      confirmShotHit() { calls++; }, onInput() { calls++; },
    }),
    live: { onInput() { throw Error('live'); } },
  });
  const result = ac.evaluateShot({}, {});
  active = false;
  ac.confirmShotHit(result.shot, {}, {}, {});
  result.afterFire();
  assert.throws(() => ac.onInput({}, {}), /live/);
  assert.equal(calls, 0);
  assert.deepEqual(faults, []);
});
