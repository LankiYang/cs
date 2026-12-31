// Run with the same local maps, CHROME_BIN and INFECTION_PLAYWRIGHT as qa-infection-lobby.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const { chromium } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });

// Check hit targets before Playwright can scroll a clipped control into view.
async function checkControls(page, selector) {
  const missed = await page.locator(selector).evaluateAll(elements => elements.filter(el => {
    const r = el.getBoundingClientRect();
    return !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }).map(el => el.id || el.textContent.trim()));
  assert.deepEqual(missed, [], selector + ' at ' + JSON.stringify(page.viewportSize()));
}

async function checkLobby(extra) {
  const gateway = spawn(process.execPath, ['server/performance-maps.js'], {
    env: {
      ...process.env, PORT: '0', PERF_HOST: '127.0.0.1', PERF_INFECTION: '1',
      PERF_PVE: extra, PERF_PROPHUNT: extra, PERF_CONTROL_PLANE_URL: '',
      PERF_CLUSTER_CONFIG: '', PERF_CLUSTER_PEERS: '',
      PERF_TOY_JWKS_URL: 'data:application/json,%7B%22keys%22%3A%5B%5D%7D',
    },
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  const exited = once(gateway, 'exit');
  try {
    const signal = AbortSignal.timeout(15000);
    let log = '';
    while (!log.includes('/perf/')) log += (await once(gateway.stdout, 'data', { signal }))[0];
    const origin = log.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const modes = ['defuse', 'deathmatch', 'infection'];
    if (extra === '1') modes.push('pve', 'prophunt');
    for (const [width, height] of [[568, 320], [320, 568], [1280, 720], [1366, 768]]) {
      const touch = width < 900;
      const page = await browser.newPage({
        viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: 'reduce',
      });
      await page.route('**/*', r => r.request().url().startsWith(origin + '/') ? r.continue() : r.abort());
      await page.goto(origin + '/perf/');
      await page.waitForSelector('[data-quick-mode=infection]');
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('[data-quick-mode]').count(), modes.length + 1);
      const pills = page.locator('.command-mode-pills');
      assert.ok(await pills.evaluate(el => el.scrollWidth <= el.clientWidth), 'Mode overflow at ' + width);
      await checkControls(page, '[data-quick-mode], #quickJoinBtn');
      if (touch) {
        const last = page.locator('[data-quick-mode=' + modes.at(-1) + ']');
        await last.tap();
        assert.ok(await last.evaluate(el => el.classList.contains('active')));
        assert.equal(await pills.evaluate(el => el.scrollLeft), 0);
      } else {
        await page.click('#openCustomModal');
        for (const mode of modes) {
          await page.click('[data-custom-mode=' + mode + ']');
          const columns = page.locator('#customModal .cs-modal-columns');
          assert.ok(await columns.evaluate(el => !el.scrollTop && el.scrollHeight <= el.clientHeight),
            mode + ' settings overflow at ' + width);
          await checkControls(page, '#customRoomPassword, #customLaunchBtn, [data-custom-bots]:visible, #primaryChoices button:visible');
        }
      }
      await page.close();
      console.log(modes.length + ' modes', width + 'x' + height, 'ok');
    }
  } finally {
    gateway.kill();
    await exited;
  }
}

try {
  await checkLobby('0');
  await checkLobby('1');
} finally {
  await browser.close();
}
