// Exercise real IndexedDB on a disposable loopback origin without downloading a map.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const { chromium, webkit } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const host = createServer(async (req,res) => {
  const file = new URL(req.url, 'http://127.0.0.1').pathname;
  if (file === '/') return res.writeHead(200, {'Content-Type':'text/html'}).end('<!doctype html><title>map fixture</title>');
  if (!['/client/map-backup.js','/shared/sha256.js'].includes(file)) return res.writeHead(404).end();
  res.writeHead(200, {'Content-Type':'text/javascript'});
  res.end(await readFile(new URL('..' + file, import.meta.url)));
});
host.listen(0,'127.0.0.1');
await once(host,'listening');
let browser;
try {
  browser = process.argv.includes('--webkit') ? await webkit.launch() : await chromium.launch({
    executablePath:process.env.CHROME_BIN, args:['--disable-background-networking'],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + host.address().port + '/');
  const result = await page.evaluate(async () => {
    const { mapBackupFor, clearMapBackup, mapBackupGeneration, mapBackupStats } = await import('/client/map-backup.js');
    const { sha256Hex } = await import('/shared/sha256.js');
    const empty = { writable:true, async put(){}, async delete(){}, async match(){} };
    const store = await mapBackupFor({}, empty, location.href);
    const data = new Uint8Array(3000000).fill(34).buffer;
    const digest = await sha256Hex(data);
    const epoch = mapBackupGeneration();
    const bad = digest.replace(/^./, c => c === 'a' ? 'b' : 'a');
    await Promise.all([store.write(digest,data,null,epoch),store.write(bad,data,null,epoch)]);
    const valid = await store.read(digest);
    const corrupt = await store.read(bad);
    const stats = await mapBackupStats();
    await clearMapBackup();
    await store.write(digest,data,null,epoch);
    const controller = new AbortController();
    controller.abort();
    await store.write(digest,data,controller.signal,mapBackupGeneration());
    return { digestOk:await sha256Hex(await valid.arrayBuffer()) === digest,
      rejected:!corrupt, stats, after:await mapBackupStats(), cleared:!(await store.read(digest)) };
  });
  assert.deepEqual(result, {digestOk:true,rejected:true,stats:{count:1,bytes:3000000},
    after:{count:0,bytes:0},cleared:true});
  for (const failure of ['denied','blocked','stalled']) {
    const p=await browser.newPage();
    p.on('pageerror', e=>errors.push(e.message));
    await p.goto(page.url());
    assert.equal(await p.evaluate(async failure=>{
      const {mapBackupFor}=await import('/client/map-backup.js');
      Object.defineProperty(window,'indexedDB',{ get(){
        if(failure==='denied')throw new DOMException('Unavailable','SecurityError');
        return {open(){const req={};if(failure==='blocked')setTimeout(()=>req.onblocked(),0);return req;}};
      } });
      return await mapBackupFor({}, {writable:true, async put(){}, async delete(){}, async match(){}}, location.href);
    },failure),null);
    await p.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS',browser.version(),result,'denied, blocked and stalled storage');
} finally {
  await browser?.close();
  host.closeAllConnections();
  host.close();
}
