// Three real browser contexts. Only fast-forward the local simulation between checks.
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { launch } from '../server/infection/host.js';
import { useMatchBuild } from './qa-match-page.mjs';
import { matchModes } from '../shared/match-modes.js';
import { huntRules } from '../shared/prophunt.js';

const { hideSeconds } = matchModes.modes.prophunt;

const { chromium, webkit } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const browser = process.argv.includes('--webkit') ? await webkit.launch() : await chromium.launch({
  executablePath: process.env.CHROME_BIN, args: ['--enable-unsafe-swiftshader'],
});
const pages = [], errors = [];
let host;
const evidence = process.env.PROPHUNT_EVIDENCE;
const mobileViewport = process.argv.includes('--portrait') ? { width: 375, height: 667 }
  : process.argv.includes('--compact') ? { width: 568, height: 320 } : { width: 844, height: 390 };
async function screenshot(page, name) {
  if (evidence) await page.screenshot({ path: evidence + '/' + name + '.jpg', quality: 88 });
}
async function practice(page, touch) {
  await page.waitForSelector('#hunt-practice:visible');
  const prompt = await page.locator('.practice-target').textContent();
  const buttons = page.locator('#hunt-practice button');
  const answers = await buttons.evaluateAll(items => items.map(b => b.getAttribute('aria-label')));
  assert.equal(new Set(answers).size, 3);
  const index = answers.indexOf(prompt);
  assert.notEqual(index, -1);
  if (touch) await buttons.nth(index).tap();
  else await page.keyboard.press('Digit' + (index + 1));
  await page.waitForSelector('.practice-score:has-text("1 连击")');
}
async function watch(page, actor, touch) {
  const press = async (key, action) => touch ? page.tap('#touch-controls [data-action="' + action + '"]') : page.keyboard.press(key);
  const pin = '#identity[data-pin="已锁定"]';
  await press('KeyE', 'interact');
  await page.waitForSelector(pin);
  const spot = () => [actor.body.x, actor.body.y, actor.body.z];
  const before = spot();
  if (!touch) await page.keyboard.down('KeyW');
  const rerolls = actor.rerolls;
  await press('Digit1', 'primary');
  if (!touch) await page.keyboard.down('KeyR');
  await page.waitForSelector(pin + ':has-text("观战 #")');
  const first = await page.locator(pin).innerText();
  await press('Digit1', 'primary');
  await page.waitForFunction(old => document.querySelector('#identity')?.innerText !== old, first);
  await screenshot(page, 'watch-' + (touch ? 'touch' : 'desktop'));
  await press('Digit2', 'secondary');
  await page.waitForSelector(pin + ':has-text("躲藏者")');
  if (!touch) {
    await page.keyboard.up('KeyW');
    await page.waitForTimeout(150);
    await page.keyboard.up('KeyR');
    assert.equal(actor.rerolls, rerolls, 'returning to self consumed a held transformation');
  }
  assert.ok(actor.anchored);
  assert.deepEqual(spot(), before);
  await press('Digit1', 'primary');
  await page.waitForSelector(pin + ':has-text("观战 #")');
  await press('KeyE', 'interact');
  await page.waitForSelector('#identity:not([data-pin]):has-text("躲藏者")');
  assert.ok(!actor.anchored);
}
async function join(url, touch) {
  const page = await browser.newPage({
    viewport: touch ? mobileViewport : { width: 1152, height: 648 },
    isMobile: touch, hasTouch: touch,
  });
  pages.push(page);
  page.setDefaultTimeout(11000);
  page.on('pageerror', error => errors.push(error.message));
  const loaded = new Set();
  page.on('response', r => {
    if (r.status() >= 400) errors.push(r.status() + ' ' + r.url());
    if (r.ok()) loaded.add(new URL(r.url()).pathname);
  });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
  await useMatchBuild(page, new URL(url).origin);
  await page.goto(url);
  if (touch) await page.tap('#resume-button');
  else await page.click('#resume-button');
  await page.waitForSelector('#identity:not(:empty)');
  assert.ok(loaded.has('/maps/de_dust2/render/map.p8b'), 'Expected the shared Perf.8 Dust2 map');
  assert.ok(![...loaded].some(path => path.includes('arena.glb')));
  console.log(await page.locator('#identity').innerText(), await page.locator('#phase').innerText());
  return page;
}
async function until(room, ready) {
  const limit = room.frame + 12500;
  // Real clients continue sending 30 Hz inputs while the test skips ahead.
  // Drain sockets between slices so the host never sees a synthetic burst.
  while (!ready() && room.frame < limit) {
    room.advance();
    if (room.frame % 120 === 0 && !ready()) await setImmediate();
  }
  assert(ready(), 'Room did not advance to the expected stage');
  room.publish();
}
try {
  host = await launch({ mode: 'prophunt', port: 0 });
  const pc = await join('http://127.0.0.1:' + host.port +
    '/play.html?map=de_hidedust2&matchMode=prophunt&autostart=1', false);
  await pc.keyboard.press('Escape');
  await pc.waitForSelector('#host-bot-controls:visible');
  await screenshot(pc, 'host-settings');
  await pc.click('#host-bot-controls [aria-label="减少"]');
  await pc.click('#host-bots-apply');
  await waitFor(() => [...host.rooms.values()][0].match.botLimit === 6);
  await pc.waitForTimeout(600);
  assert.equal([...host.rooms.values()][0].match.botLimit, 6);
  await pc.click('#host-bot-controls [aria-label="增加"]');
  await pc.click('#host-bots-apply');
  await waitFor(() => [...host.rooms.values()][0].match.botLimit === 7);
  assert.equal([...host.rooms.values()][0].match.botLimit, 7);
  await pc.click('#resume-button');
  await pc.keyboard.down('ShiftLeft');
  const first = await pc.locator('#identity').innerText();
  await pc.keyboard.press('KeyR', { delay: 120 });
  await pc.waitForFunction(old => document.querySelector('#identity').innerText !== old, first);
  await pc.waitForTimeout(180);
  assert.ok([...host.rooms.values()][0].match.actors.get('1').input.walk, 'transform released held walk');
  await pc.keyboard.up('ShiftLeft');
  const mobile = await join(pc.url(), true);
  assert.equal(host.rooms.size, 1);
  const [room] = host.rooms.values();
  assert.equal(room.peers.size, 2);
  await screenshot(pc, 'hide-desktop');
  await practice(mobile, true);
  await screenshot(mobile, 'hunter-touch');
  await watch(pc, room.match.actors.get('1'), false);
  await until(room, () => room.match.state.time >= hideSeconds - 5);
  await mobile.waitForSelector('#interact-text:has-text("准备出发")');
  await until(room, () => room.match.state.phase === 'active');
  await mobile.waitForSelector('#phase:has-text("搜寻中")');
  assert.equal(await mobile.locator('#hunt-practice').count(), 0);
  await screenshot(mobile, 'seek-touch');
  const late = await join(pc.url(), false);
  await late.waitForSelector('#center-message:has-text("下局入场")');
  assert.ok([...room.peers.values()][2].waiting);
  await screenshot(late, 'late-spectator');
  await until(room, () => room.match.state.winner);
  await pc.waitForSelector('#phase:has-text("本局结束")');
  await pc.waitForSelector('#center-message .hunt-round');
  await screenshot(pc, 'round-end');
  assert.equal(await late.locator('.hunt-round').count(), 0);
  await until(room, () => room.round === 2);
  assert.equal([...room.peers.values()][2].waiting, false);
  await late.waitForSelector('#center-message', { state: 'hidden' });
  assert.ok(await late.isHidden('#host-bot-controls'));
  await pc.waitForSelector('#identity:has-text("猎人")');
  await mobile.waitForSelector('#identity:has-text("躲藏者")');
  const second = await mobile.locator('#identity').innerText();
  await mobile.tap('#touch-controls [data-action="reload"]');
  await mobile.waitForFunction(old => document.querySelector('#identity').innerText !== old, second);
  const reroll = mobile.locator('#touch-controls [data-action="reload"]');
  const cooldown = await reroll.evaluate(el => ({
    label: el.textContent, disabled: el.disabled, opacity: Number(getComputedStyle(el).opacity),
  }));
  assert.match(cooldown.label, /^变形 [12]s$/);
  assert.ok(cooldown.disabled && cooldown.opacity >= .7, 'Countdown must stay legible during the cooldown');
  assert.ok(await mobile.isVisible('#touch-controls [data-action="fire"]'));
  await screenshot(mobile, 'hide-touch');
  await watch(mobile, room.match.actors.get('2'), true);
  const from = room.match.actors.get('1').start;
  await pc.bringToFront();
  await practice(pc, false);
  await screenshot(pc, 'hunter-desktop');
  await pc.keyboard.press('KeyE', { delay: 100 });
  await pc.waitForTimeout(200);
  assert.notDeepEqual(room.match.actors.get('1').start, from);
  await pc.keyboard.press('KeyB');
  assert.equal(await pc.isVisible('#buy-menu'), false);
  await mobile.tap('#touch-controls [data-action="interact"]');
  await mobile.tap('#touch-controls [data-action="primary"]');
  await mobile.waitForSelector('#identity:has-text("观战 #")');
  await mobile.tap('#touch-controls [data-action="chatTeam"]');
  await mobile.waitForSelector('.chat-form:visible');
  await until(room, () => room.match.state.phase === 'active');
  await pc.waitForSelector('#buy-menu', { state: 'hidden' });
  await pc.waitForSelector('#phase:has-text("搜寻中")');
  await screenshot(pc, 'seek-desktop');
  await mobile.waitForSelector('.chat-form', { state: 'hidden' });
  await mobile.waitForSelector('#touch-controls:visible');
  await mobile.tap('#touch-controls [data-action="secondary"]');
  await mobile.waitForSelector('#identity[data-pin]:has-text("躲藏者")');
  await mobile.tap('#touch-controls [data-action="interact"]');
  await mobile.waitForSelector('#identity:not([data-pin])');
  await mobile.waitForSelector('#identity[data-call]');
  await screenshot(mobile, 'active-hider');
  await until(room, () => room.match.state.time >= hideSeconds + huntRules.tauntEvery - 5 || room.complete);
  if (room.match.actors.get('2').state.status === 'alive' && !room.complete) {
    await mobile.waitForSelector('#interact-text:has-text("鸣叫")');
    await screenshot(mobile, 'sound-warning');
  }
  await until(room, () => room.match.state.time >= huntRules.switchAt || room.complete);
  if (!room.complete) {
    await pc.waitForSelector('#hunt-blind:visible');
    await screenshot(pc, 'switch');
    await until(room, () => room.match.state.time >= huntRules.switchAt + huntRules.blindSeconds + 1 || room.complete);
    await pc.waitForSelector('#hunt-blind', { state: 'hidden' });
  }
  await until(room, () => room.complete);
  await mobile.waitForSelector('#phase:has-text("本局结束")');
  for (const page of [pc, mobile, late]) {
    const count = page === late ? 1 : 2;
    await page.locator('.hunt-round').nth(count - 1).waitFor();
    assert.equal(await page.locator('.hunt-round').count(), count);
    assert.equal(await page.locator('.hunt-recap').evaluate(node =>
      node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().bottom < innerHeight), true);
  }
  await screenshot(pc, 'result-desktop');
  await screenshot(mobile, 'result-touch');
  assert.equal(room.wins.survivors + room.wins.infected, 2);
  assert.deepEqual(errors, []);
  console.log('Two rounds, keyboard and touch, both sides, fixed weapons, no page or HTTP errors', room.wins);
} catch (error) {
  console.log(errors.slice(0, 5));
  for (const room of host?.rooms.values() ?? []) for (const { id } of room.peers.values()) {
    const { form, formHintUntil, seq, move } = room.match.personal(id);
    console.log({ id, form, formHintUntil, seq, position: move.slice(0, 3) });
  }
  for (const [i, page] of pages.entries()) {
    console.log((await page.locator('body').innerText()).slice(0, 480));
    await screenshot(page, 'error-' + i);
  }
  throw error;
} finally {
  await browser.close();
  await host?.close();
}

async function waitFor(ready) {
  const deadline = Date.now() + 3000;
  while (!ready() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(ready(), 'host setting was not applied');
}
