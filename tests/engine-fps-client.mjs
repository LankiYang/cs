import test from 'node:test';
import assert from 'node:assert/strict';
import { matchModes } from '../shared/match-modes.js';
import { arenaPresentation } from '../client/arena/modes.js';
import { arenaFrame, arenaInteraction, arenaTouchActions, localViewer } from '../client/arena/presentation.js';
import { mountArenaHUD } from '../client/arena/hud.js';
import { shopControls } from '../client/engine/shop-controls.js';

test('only arena modes have arena views, and infection progress stays with its owner', () => {
  const receipts = [];
  const progress = { recordInfectionEvent: (e, fields) => receipts.push([e, fields]) };
  const result = { kind: 'result' }, fields = { id: 1, won: true, waiting: false };
  for (const [id, definition] of Object.entries(matchModes.modes)) {
    if (definition.runtime !== 'arena') {
      assert.throws(() => arenaPresentation(id));
      continue;
    }
    const view = arenaPresentation(id);
    assert.ok(view.intro.tip);
    assert.equal(view.headers.length, 6);
    assert.equal(!!view.privateRoster, id === 'prophunt');
    assert.equal(!!view.record, id === 'infection');
    view.record?.(progress, result, fields);
  }
  assert.deepEqual(receipts, [[result, fields]]);
  assert.throws(() => arenaPresentation('unregistered'));
});

test('one frame adapter keeps team counts, objective totals and concealed seats independent', () => {
  const state = {
    time: 2, round: 1, phase: 'active',
    players: [{ id: 1, status: 'alive' }, { id: 2, status: 'down' }],
    pve: { remaining: 7, objective: { hp: 80 } },
    hunt: { hunters: 3, hiders: 4 },
  };
  for (const [mode, CT, T, role] of [
    ['infection', 1, 1, 'scout'], ['pve', 1, 7, 'scout'], ['prophunt', 3, 4, 'hunter'],
  ]) {
    const view = arenaPresentation(mode);
    const me = localViewer(state, 3, true, [4, 6], view.observerRole);
    assert.equal(me.role, role);
    const { viewer, snapshot } = arenaFrame({
      mode, me, waiting: true, state, teamOf: p => p.id === 2 ? 'T' : 'CT',
    });
    assert.equal(snapshot.mode, mode);
    assert.deepEqual(snapshot.scores, { CT, T });
    assert.equal(snapshot.objective, mode === 'pve' ? state.pve.objective : undefined);
    assert.equal(viewer.alive, false);
    assert.ok(!snapshot.players.some(p => p.id === me.id));
  }
});

test('interaction priority respects pickup, life, match phase, bindings and touch controls', () => {
  const args = {
    presentation: arenaPresentation('infection'), state: { time: 4, phase: 'finale', drops: [] },
    me: { x: 0, y: 0, z: 0, status: 'alive' }, spec: { skill: 'transform' },
    meData: {}, kit: {}, alive: true, bind: key => key === 'interact' ? 'X' : 'V',
  };
  assert.equal(arenaInteraction(args).prompt, 'V  变身守卫');
  assert.equal(arenaInteraction({ ...args, touch: true }).prompt, '变身守卫');
  args.state.drops.push({ x: 1, y: 0, z: 0, type: 'ammo' });
  assert.equal(arenaInteraction(args).prompt, '按住 X 拾取 备用弹药');
  assert.equal(arenaInteraction({ ...args, touch: true }).prompt, '按住拾取 备用弹药');
  args.meData.pickup = 4.4;
  assert.equal(arenaInteraction(args).prompt, '拾取中…');
  args.alive = false;
  args.waiting = true;
  assert.equal(arenaInteraction(args).prompt, '');
  assert.equal(arenaInteraction(args).skill, null);
});

test('only a hunting player is held for hiding time, a disguised player gets ability controls', () => {
  const presentation = arenaPresentation('prophunt');
  const state = { phase: 'warmup', drops: [], time: 0 };
  const packet = { forward: 1, right: 1, fire: true, yaw: 2 };
  const hunter = { role: 'hunter' }, hider = { role: 'hider', status: 'alive' };
  const frozen = { ...packet };
  presentation.constrainInput(frozen, state, hunter);
  assert.equal(frozen.fire, false);
  assert.equal(frozen.forward, 0);
  assert.equal(frozen.yaw, 2);
  const free = { ...packet };
  presentation.constrainInput(free, state, hider);
  presentation.constrainInput(free, { phase: 'active' }, hunter);
  assert.deepEqual(free, packet);
  const { skill, disguised } = arenaInteraction({ presentation, state, me: hider, alive: true, touch: true });
  const buttons = arenaTouchActions({ action: skill, disguised, alive: true, weapon: 'knife' });
  assert.equal(buttons.inspect.label, '分身');
  assert.equal(buttons.fire.disabled, true);
  assert.equal(buttons.altFire.label, '鸣叫');
  assert.equal(buttons.buy.hidden, true);
});

test('repeated arena HUD mounts release their nodes and leave shared controls intact', t => {
  function element(id) {
    return {
      id, children: [], dataset: {}, style: {}, classList: { toggle() {}, remove() {} },
      get nextSibling() {
        const children = this.parentNode.children;
        return children[children.indexOf(this) + 1] ?? null;
      },
      insertBefore(node, next) {
        node.remove();
        node.parentNode = this;
        this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, node);
      },
      before(node) { this.parentNode.insertBefore(node, this); },
      append(...nodes) { for (const node of nodes) this.insertBefore(node, null); },
      replaceChildren(...nodes) {
        while (this.children.length) this.children[0].remove();
        this.append(...nodes);
      },
      prepend(node) { this.insertBefore(node, this.children[0]); },
      remove() {
        if (!this.parentNode) return;
        const children = this.parentNode.children;
        children.splice(children.indexOf(this), 1);
        this.parentNode = null;
      },
      querySelector(selector) {
        if (selector === '#' + this.id) return this;
        for (const child of this.children) {
          const found = child.querySelector(selector);
          if (found) return found;
        }
      },
    };
  }
  const parent = element('hud'), shared = element('shared'), banner = element('center-message');
  const health = element('health'), armor = element('armor');
  shared.append(health, armor);
  parent.append(shared, banner);
  const original = globalThis.document;
  t.after(() => {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
  globalThis.document = {
    querySelector: () => ({}), querySelectorAll: () => [],
    getElementById: id => id === 'hud' ? parent : undefined,
    createElement: () => element(),
  };
  for (const mode of ['infection', 'prophunt', 'infection']) {
    const hud = mountArenaHUD({ mode, presentation: arenaPresentation(mode) });
    assert.ok(parent.querySelector('#phase'));
    assert.ok(parent.querySelector('#identity'));
    assert.equal(banner.children.length, mode === 'prophunt' ? 1 : 0);
    hud.dispose();
    assert.deepEqual(banner.children, []);
    assert.deepEqual(parent.children, [shared, banner]);
    assert.deepEqual(shared.children, [health, armor]);
  }
  // A player can leave the room while still disguised, without a role swap.
  parent.append(element('identity'));
  const view = arenaPresentation('prophunt');
  const overlay = view.createHUD(parent, element('phase'));
  const status = view.status({ phase: 'warmup', time: 3, round: 1, remaining: 27 },
    { role: 'hider', status: 'alive', form: 'basket' }, false, { survivors: 0, infected: 0 }, 2, { rerolls: 3 });
  overlay.update(status, {}, true);
  assert.equal(health.parentNode.className, 'hunt-life');
  overlay.dispose();
  assert.deepEqual(shared.children, [health, armor]);
  assert.deepEqual(parent.children.map(node => node.id), ['shared', 'center-message', 'identity']);
});

test('shop restores input once, preserving pending orders only on deliberate close', () => {
  const events = [], pause = { hidden: false };
  let allowed = false;
  const panel = {
    hidden: true,
    querySelector: id => ({ focus: () => events.push('focus ' + id) }),
  };
  const menu = shopControls({
    container: panel, cancel: () => events.push('cancel'), update: data => events.push(data),
  }, pause, {
    canOpen: () => allowed, enter: () => events.push('enter'), resume: () => events.push('resume'),
    opened: () => events.push('opened'), snapshot: opening => opening ? 'opening' : 'refresh',
  });
  menu.toggle();
  menu.refresh();
  assert.equal(pause.hidden, false);
  assert.deepEqual(events, []);
  allowed = true;
  menu.toggle();
  assert.equal(pause.hidden, true);
  assert.equal(panel.hidden, false);
  menu.refresh();
  menu.toggle();
  assert.deepEqual(events, ['enter', 'opening', 'opened', 'focus #close-buy', 'refresh', 'resume']);
  menu.toggle();
  events.length = 0;
  allowed = false;
  menu.invalidate();
  menu.invalidate();
  menu.refresh();
  assert.equal(panel.hidden, true);
  assert.deepEqual(events, ['cancel', 'resume']);
});
