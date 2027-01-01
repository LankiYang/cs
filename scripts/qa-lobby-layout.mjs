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
      PERF_PVE: extra === '1' ? '1' : '0', PERF_PROPHUNT: extra === '0' ? '0' : '1', PERF_CONTROL_PLANE_URL: '',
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
    if (extra === '1') modes.push('pve');
    if (extra !== '0') modes.push('prophunt');
    const sizes = [[568, 320], [320, 568], [1280, 720], [1366, 768]];
    if (extra === 'release') sizes.push([667,375], [844,390], [1024,768,true], [768,1024,true]);
    for (const [width, height, tablet] of sizes) {
      const touch = !!tablet || width < 900;
      const page = await browser.newPage({
        viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: 'reduce',
      });
      await page.route('**/*', r => r.request().url().startsWith(origin + '/') ? r.continue() : r.abort());
      const recommendations = [];
      page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname === '/perf/quick-join.json') recommendations.push(url.searchParams);
      });
      await page.goto(origin + '/perf/');
      await page.waitForSelector('[data-quick-mode=infection]');
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('[data-quick-mode]').count(), modes.length + 1);
      await page.waitForFunction(() => !document.getElementById('quickJoinBtn').disabled);
      const any = recommendations.find(params => params.get('mode') === 'any');
      assert.deepEqual(any?.get('availableModes')?.split(',').sort(), [...modes].sort());
      const pills = page.locator('.command-mode-pills');
      assert.ok(await pills.evaluate(el => el.scrollWidth <= el.clientWidth), 'Mode overflow at ' + width);
      await checkControls(page, '[data-quick-mode], #quickJoinBtn');
      if (touch) {
        const last = page.locator('[data-quick-mode=' + modes.at(-1) + ']');
        await last.tap();
        assert.ok(await last.evaluate(el => el.classList.contains('active')));
        assert.equal(await pills.evaluate(el => el.scrollLeft), 0);
      }
      await page.locator('#openCustomModal:visible, #openCustomFromBar:visible').first().click();
      for (const mode of modes) {
        await page.click('[data-custom-mode=' + mode + ']');
        const panels = page.locator('#customModal .cs-modal-columns, #customMapGrid, .room-settings');
        assert.ok(await panels.evaluateAll(elements => elements.every(el =>
          !el.scrollTop && el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth
        )), mode + ' settings overflow at ' + width);
        await checkControls(page, '#customModal button:visible, #customRoomPassword');
        assert.equal(await page.isVisible('#hunterDifficultyField'), mode === 'prophunt');
        if (mode === 'prophunt') {
          const selected = page.locator('[data-custom-hunter][aria-pressed=true]');
          assert.equal(await selected.innerText(), '标准');
          for (const [level, count, damage] of [['standard',90,10], ['challenge',90,15], ['easy',72,8]]) {
            await page.click('[data-custom-hunter=' + level + ']');
            assert.equal(await selected.getAttribute('data-custom-hunter'), level);
            assert.equal(await page.innerText('#hunterDifficultyNote'), `假物品 ${count} 件 · 打空扣 ${damage} 血`);
          }
          const maps = page.locator('#customMapGrid .cs-map-card:visible');
          assert.deepEqual(await maps.evaluateAll(cards => cards.map(c => c.dataset.map)), ['de_hidedust2']);
          const count = page.locator('#customBotsReadout');
          assert.equal(await count.innerText(), '7');
          await page.click('[data-custom-bots="3"]');
          assert.equal(await count.innerText(), '3');
          await page.click('[data-custom-bots="7"]');
          assert.equal(await count.innerText(), '7');
          assert.ok(await page.isDisabled('#customBotPlus'));
          assert.ok(await page.isHidden('#primaryField'));
          for (let i = 0; i < 7; i++) await page.click('#customBotMinus');
          assert.equal(await count.innerText(), '0');
          assert.match(await page.innerText('#customLaunchSummary'), /至少 2 人/);
          await page.click('[data-custom-mode=defuse]');
          assert.ok(await page.isHidden('#hunterDifficultyField'));
          assert.equal(await count.innerText(), '9');
          await page.click('[data-custom-mode=prophunt]');
          assert.equal(await selected.innerText(), '轻松');
          assert.equal(await count.innerText(), '0');
        }
        if (mode === 'infection') {
          const weapons = page.locator('#primaryChoices button');
          const icons = weapons.locator('img');
          assert.equal(await icons.count(), await weapons.count());
          await icons.evaluateAll(images => Promise.all(images.map(image => image.decode())));
          await page.getByRole('button', { name: 'P90', exact: true }).click();
          assert.equal(await page.locator('#primaryName').textContent(), 'P90');
          assert.equal(await page.locator('#primaryChoices [aria-pressed=true]').getAttribute('data-primary'), 'p90');
          await page.fill('#customRoomPassword', 'local-test');
          assert.equal(await page.locator('#primaryName').textContent(), 'P90');
        }
      }
      if (extra === '1' && width === 1280) {
        // A missing cover or icon must still leave a playable, named choice.
        const missingRadars = [];
        page.on('request', request => {
          if (request.url().includes('/radars/de_pyramid.png')) missingRadars.push(request.url());
        });
        await page.route('**/mode-previews/de_pyramid-sun.webp*', r => r.abort());
        await page.route('**/ui-cs2/p90.svg', r => r.abort());
        await page.goto(origin + '/perf/?mode=infection#custom');
        await page.waitForSelector('#customModeChoices [data-custom-mode=infection].active');
        await page.waitForFunction(() => {
          const image = document.querySelector('#customMapGrid .active img');
          return image?.naturalWidth && image.src.includes('de_pyramid-tile.webp');
        });
        const p90 = page.locator('[data-primary=p90]');
        await p90.locator('img').waitFor({ state: 'detached' });
        assert.equal(await p90.innerText(), 'P90');
        await p90.click();
        assert.equal(await p90.getAttribute('aria-pressed'), 'true');
        assert.deepEqual(missingRadars, []);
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
  await checkLobby('release');
  await checkLobby('1');
} finally {
  await browser.close();
}
