// A failed bootstrap stays on the same page. Navigation must not be needed
// to reclaim its UI. The fixture uses the normal game build and local host.
import assert from 'node:assert/strict';
import { launch } from '../server/infection/host.js';
import { useMatchBuild } from './qa-match-page.mjs';

const { chromium } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ['--enable-unsafe-swiftshader'],
});
const hunt = process.argv.includes('--prophunt');
const mode = hunt ? 'prophunt' : 'infection';
let host;
try {
  host = await launch({ port: 0, mode });
  const origin = 'http://127.0.0.1:' + host.port;
  const page = await browser.newPage({ viewport: {width: 844, height: 390}, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.fallback() : route.abort());
  await useMatchBuild(page, origin);
  const cdp = await page.context().newCDPSession(page);
  const config = Promise.withResolvers();
  await page.route(origin + '/config', async route => {
    await config.promise;
    await route.fulfill({ status: 503, body: 'Offline test' });
  });
  await page.goto(origin + '/play.html?map=' + (hunt ? 'de_hidedust2' : 'de_pyramid') + '&matchMode=' + mode + '&autostart=1');
  // Dispose all automation handles. A selector handle or logged Error can
  // otherwise keep the entire failed round reachable from the debugger.
  await (await page.waitForFunction(() => !!document.getElementById('pause-device-row'))).dispose();
  const count = await page.evaluate(hunt => {
    document.querySelector('[data-pause-settings-tab=crosshair]').click();
    if (document.querySelector('#settings-menu').hidden) throw Error('Settings did not open');
    const targets = ['#crosshair svg', '#crosshair-preview-reticle svg', '#pause-device-row',
      '#touch-controls', '#dismiss-board', '#mouse-recovery', '#settings-menu', '#phase', '#identity',
      '#touch-layout-editor'];
    if (hunt) targets.push('.hunt-progress', '.hunt-recap', '#hunt-blind', '.hunt-strip', '.hunt-life', '.hunt-rolls');
    window.teardownTargets = targets.map(name => [name, new WeakRef(document.querySelector(name))]);
    return targets.length;
  }, hunt);
  config.resolve();
  await (await page.waitForFunction(() => !document.getElementById('loading-error').hidden)).dispose();
  await cdp.send('Runtime.discardConsoleEntries');
  let retained;
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.waitForTimeout(350);
    await cdp.send('HeapProfiler.collectGarbage');
    retained = await page.evaluate(() => window.teardownTargets.filter(([, ref]) => ref.deref()).map(([name]) => name));
    if (!retained.length) break;
  }
  assert.deepEqual(retained, []);
  assert.equal(host.rooms.size, 0);
  assert.deepEqual(errors, []);
  console.log(mode, 'HTTP 503 after opening settings. All', count, 'UI objects collected on the error page, no active rooms.');
} finally {
  await browser.close();
  await host?.close();
}
