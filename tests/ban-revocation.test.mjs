import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { banMessage, createBanStore, DAY_MS } from '../server/ban-store.js';

const start = Date.now();
const uid = 'toid_revocation_test';
const ipHash = '1234567890abcdef1234';
const memory = () => createBanStore({ filePath: '', persist: false, banDurationMs: 7 * DAY_MS });

test('offline peers cannot restore revoked 30 or 90 day bans, including legacy snapshots', () => {
  for (const days of [30, 90]) {
    const origin = memory();
    const offline = memory();
    origin.recordBan({ uid, ipHash, days, now: start });
    const stale = origin.exportForPeer(start);
    offline.mergeSnapshot(stale, start);
    origin.revoke({ uid, ipHash, now: start + DAY_MS });
    const legacy = origin.exportForPeer(start + DAY_MS);
    delete legacy.corrections;
    const now = start + (days - 1) * DAY_MS;
    assert.equal(offline.mergeSnapshot(legacy, now), true);
    for (const node of [origin, offline]) {
      assert.equal(node.mergeSnapshot(stale, now), false);
      assert.equal(node.checkBan({ uid, now }).banned, false);
      assert.equal(node.checkBan({ ipHash, now }).banned, false);
    }
  }
});

test('a shorter reissue keeps the revocation watermark through bidirectional stale merges', () => {
  const a = memory(), b = memory();
  a.recordBan({ uid, ipHash, days: 90, now: start });
  const stale = a.exportForPeer(start);
  b.mergeSnapshot(stale, start);
  const now = start + DAY_MS;
  a.revoke({ uid, ipHash, now, correction: true });
  const issued = a.recordBan({ uid, ipHash, now });
  assert.ok(issued.uidRecord.issuedAt > now, 'order a same-millisecond reissue after the reversal');
  b.mergeSnapshot(a.exportForPeer(now), now);
  a.mergeSnapshot(b.exportForPeer(now), now);
  for (const node of [a, b]) {
    assert.equal(node.mergeSnapshot(stale, now), false);
    for (const key of [{ uid }, { ipHash }]) {
      const ban = node.checkBan({ ...key, now });
      assert.equal(ban.offenses, 1);
      assert.equal(ban.until, now + 7 * DAY_MS);
    }
    assert.equal(node.checkBan({ uid, ipHash, now: now + 7 * DAY_MS }).banned, false);
  }
});

test('ordinary revocations preserve escalation, corrections only undo the active decision once', () => {
  for (const correction of [undefined, false, 'true', true]) {
    const node = memory();
    node.recordBan({ uid, ipHash, now: start });
    const now = start + DAY_MS;
    const first = node.revoke({ uid, ipHash, correction, now });
    assert.ok(first.removed);
    assert.equal(first.corrected, correction === true);
    const second = node.revoke({ uid, ipHash, correction: true, now: now + 1 });
    assert.deepEqual(second, { removed: false, corrected: false, version: first.version });
    const reissue = node.recordBan({ uid, ipHash, now: now + DAY_MS });
    for (const rec of [reissue.uidRecord, reissue.ipRecord]) {
      assert.equal(rec.offenses, correction === true ? 1 : 2);
      assert.equal(rec.until - rec.issuedAt, (correction === true ? 7 : 30) * DAY_MS);
    }
  }
});

test('an expired ban cannot be corrected or lose a previously valid count', () => {
  const node = memory();
  node.recordBan({ uid, now: start });
  const now = start + 8 * DAY_MS;
  assert.equal(node.revoke({ uid, correction: true, now }).corrected, false);
  assert.equal(node.recordBan({ uid, now }).uidRecord.offenses, 2);
});

test('a correction propagates once to the issuing worker, never a different decision', () => {
  const worker = memory(), gateway = memory(), other = memory();
  worker.recordBan({ uid, now: start });
  other.recordBan({ uid, now: start + 1 });
  gateway.mergeSnapshot(worker.exportForPeer(start), start);
  gateway.revoke({ uid, now: start + 1000, correction: true });
  const snapshot = gateway.exportForPeer(start + 2000);
  for (const node of [worker, other]) {
    node.mergeSnapshot(snapshot, start + 2000);
    assert.equal(node.mergeSnapshot(snapshot, start + 3000), false);
  }
  assert.equal(worker.recordBan({ uid, now: start + DAY_MS }).uidRecord.offenses, 1);
  assert.equal(other.recordBan({ uid, now: start + DAY_MS }).uidRecord.offenses, 2);
});

test('correction rolls a duplicate back to the previous decision across a restart', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-ban-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const open = () => {
    const store = createBanStore({ filePath: join(dir, 'bans.json'), banDurationMs: 7 * DAY_MS });
    t.after(store.close);
    return store;
  };
  const first = open();
  first.recordBan({ uid, now: start });
  first.revoke({ uid, now: start + 1000 });
  first.recordBan({ uid, now: start + DAY_MS });
  const duplicate = first.recordBan({ uid, now: start + DAY_MS + 100, immediatePersist: true });
  assert.equal(duplicate.uidRecord.offenses, 2);
  const second = open();
  second.revoke({ uid, now: start + DAY_MS + 200, correction: true });
  const third = open();
  const next = third.recordBan({ uid, now: start + DAY_MS + 300 });
  assert.equal(next.uidRecord.offenses, 2, 'prior valid count restored with its original time');
  assert.equal(next.uidRecord.until - next.uidRecord.issuedAt, 30 * DAY_MS);
});

test('legacy offense history can be corrected without restoring stale counts', () => {
  const node = memory();
  const legacy = {
    schemaVersion: 1,
    uids: { [uid]: { issuedAt: start, until: start + 30 * DAY_MS, offenses: 2 } },
    offenseHistory: { ['uid:' + uid]: { lastAt: start, count: 2 } },
  };
  node.mergeSnapshot(legacy, start);
  node.revoke({ uid, correction: true, now: start + 1000 });
  node.mergeSnapshot(legacy, start + 2000);
  assert.equal(node.recordBan({ uid, now: start + DAY_MS }).uidRecord.offenses, 2);
});

test('shared network restriction messages never claim the account was banned', () => {
  const remainingSec = 7 * 86400;
  const network = banMessage({ by: 'ip', remainingSec });
  assert.match(network, /网络.*7 天/);
  assert.doesNotMatch(network, /账号|作弊/);
  assert.match(banMessage({ by: 'uid', remainingSec }), /账号.*封禁.*7 天/);
});
