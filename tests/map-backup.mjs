import test from 'node:test';
import assert from 'node:assert/strict';
import { mapBackupEvictions, mapBackupFor, maxMapBackupBytes } from '../client/map-backup.js';

test('bounded external map storage evicts oldest first, does not double count replacement', () => {
  const rows = [{ key:'b', bytes:25, at:3 }, { key:'a', bytes:30, at:1 }, { key:'c', bytes:35, at:2 }];
  assert.deepEqual(mapBackupEvictions(rows, 'd', 20, 100), ['a']);
  assert.deepEqual(mapBackupEvictions(rows, 'd', 70, 100), ['a', 'c']);
  assert.deepEqual(mapBackupEvictions(rows, 'a', 40, 100), []);
  assert.deepEqual(mapBackupEvictions(rows, 'a', 41, 100), ['c']);
  assert.equal(maxMapBackupBytes, 144 * 1024 * 1024);
});

test('map storage probe is shared and never opens IndexedDB for working or denied Cache API', async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  t.after(() => old ? Object.defineProperty(globalThis, 'indexedDB', old) : delete globalThis.indexedDB);
  let opened=0, puts=0, removed=0;
  Object.defineProperty(globalThis, 'indexedDB', { configurable:true, value:{ open(){opened++;throw Error('denied');} } });
  const url='https://toy.test/__map_cache__/sha256/hash';
  const api = {};
  const cache = { writable:true, put:async()=>{puts++;}, match:async()=>new Response('1'), delete:async()=>{removed++;} };
  const active=await Promise.all(Array.from({length:8},()=>mapBackupFor(api, cache, url)));
  assert.deepEqual(active,Array(8).fill(null));
  assert.equal(puts,1);
  assert.equal(removed,1);
  assert.equal(await mapBackupFor({}, {...cache,writable:false}, url),null);
  for(const name of ['SecurityError','QuotaExceededError','TimeoutError']){
    assert.equal(await mapBackupFor({}, {...cache,put:async()=>{throw new DOMException('blocked',name);}},url),null);
  }
  assert.equal(opened,0);
  Object.defineProperty(globalThis, 'indexedDB', { configurable:true, get(){throw new DOMException('blocked','SecurityError');} });
  assert.equal(await mapBackupFor({}, cache, url),null);
  assert.equal(puts,1);
});
