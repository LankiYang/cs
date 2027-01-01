import test from 'node:test';
import assert from 'node:assert/strict';
import { infectionSkill } from '../client/infection/presentation.js';
import { arenaFrame, arenaTouchActions } from '../client/arena/presentation.js';
import { bindTouchActions } from '../client/touch-actions.js';

function button(action, textContent, slot, layoutId = action, aria = null) {
  return {
    textContent,
    dataset: { action, slot, layoutId },
    hidden: false,
    disabled: false,
    getAttribute: () => aria,
    setAttribute: (_, v) => {
      aria = v;
    },
    removeAttribute: () => {
      aria = null;
    },
    classList: {
      toggle(_, selected) {
        this.selected = selected;
      },
    },
  };
}
const kit = {
  slot: 0,
  slots: [{ id: 'ak47', ammo: 8, reserve: 76 }, { id: 'glock' }, { id: 'knife' }],
  reload: 9,
  grenades: 2,
};
const base = {
  alive: true,
  combat: true,
  moving: true,
  equipment: true,
  slot: 1,
  slots: [1, 2, 3, 4],
  weapon: 'ak47',
};

test('mode frame keeps local equipment private, converts time once and counts respawning opponents', () => {
  const me = { id: 1, hp: 81, maxHp: 100, status: 'alive', role: 'human' };
  const state = {
    time: 8.5,
    phase: 'finale',
    round: 2,
    players: [me, { id: 2, status: 'down', role: 'ghost' }, { id: 3, status: 'out', role: 'ghost' }],
  };
  const options = {
    mode: 'infection',
    state,
    me,
    kit,
    room: '814255',
    waiting: false,
    teamOf: (p) => (p.role === 'human' ? 'CT' : 'T'),
  };
  const { viewer, snapshot } = arenaFrame(options);
  assert.deepEqual(snapshot.scores, { CT: 1, T: 1 });
  assert.equal(snapshot.room, options.room);
  assert.equal(snapshot.time, 8500);
  assert.equal(snapshot.round.number, 2);
  assert.deepEqual(viewer.inventory, ['ak47', 'glock', 'knife']);
  assert.equal(viewer.reloadRemaining, 0.5);
  assert.equal(viewer.ammo, 8);
  assert.equal(viewer.health, 81);
  assert.equal(
    snapshot.players.some((p) => 'ammo' in p || 'inventory' in p),
    false
  );
  assert.equal('team' in me, false);
  const waiting = arenaFrame({ ...options, waiting: true, kit: null }).viewer;
  assert.equal(waiting.alive, false);
  assert.deepEqual(waiting.inventory, []);
});

test('temporary skills follow role, phase and life, then restore inspect without leaking UI state', () => {
  const inspect = button('inspect', '检视', null, 'inspect', '检视武器');
  const primary = button('primary', '主枪', 1),
    utility = button('utility', '道具', 4);
  const fire = button('fire', '开火'),
    left = button('fire', '开火', null, 'fireLeft');
  const render = bindTouchActions([inspect, primary, utility, fire, left]);
  const action = infectionSkill('shield', 'active', true);
  assert.equal(infectionSkill('shield', 'warmup', true), null);
  assert.equal(infectionSkill('shield', 'active', false), null);
  assert.equal(infectionSkill('transform', 'active', true), null);
  assert.equal(infectionSkill('transform', 'finale', true).label, '变身');
  const transformed = { ...base, slot: 3, slots: [], equipment: false, weapon: 'knife' };
  transformed.actions = arenaTouchActions({ ...transformed, action });
  assert.equal(render(transformed), true);
  assert.equal(render(transformed), false, 'no layout re-measure for a repeated state');
  assert.equal(inspect.dataset.actionKind, 'skill');
  assert.equal(inspect.getAttribute('aria-label'), '开启护盾');
  assert.equal(inspect.textContent, '护盾');
  assert.equal(primary.hidden, true);
  assert.equal(utility.hidden, true);
  assert.deepEqual([left.textContent, fire.textContent], ['轻击', '轻击']);
  assert.equal(render({ ...base, actions: arenaTouchActions({ ...base, kit }) }), true);
  assert.equal(inspect.dataset.actionKind, undefined);
  assert.equal(inspect.getAttribute('aria-label'), '检视武器');
  assert.equal(inspect.textContent, '检视');
  assert.equal(primary.hidden, false);
  assert.equal(utility.textContent, '雷 ×2');
  assert.equal(utility.disabled, false);
  render({ ...base, actions: arenaTouchActions({ ...base, kit: { ...kit, grenades: 0 } }) });
  assert.equal(utility.disabled, true);
  render(base);
  assert.equal(utility.textContent, '道具');
  assert.equal(utility.disabled, false);
  assert.deepEqual([left.textContent, fire.textContent], ['开火', '开火']);
});

test('hunt counters distinguish auto-call from cooldown and clear on a weapon swap', () => {
  const alt = button('altFire', '开镜'), reload = button('reload', '换弹'), fire = button('fire', '开火');
  const render = bindTouchActions([alt, reload, fire]);
  const disguise = hunt => render({ ...base, actions: arenaTouchActions({ ...base, disguised: true, hunt }) });
  disguise({ autoCall: 60, rerolls: 2, flashes: 1 });
  assert.equal(alt.dataset.actionBadge, '60s');
  assert.equal(reload.dataset.actionBadge, '2');
  assert.equal(reload.getAttribute('aria-label'), '变形 ×2');
  assert.equal(fire.dataset.actionBadge, '1');
  disguise({ autoCall: 58, callDelay: 2, formDelay: 1, rerolls: 1, flashes: 0 });
  assert.equal(alt.dataset.actionBadge, undefined);
  assert.equal(alt.textContent, '鸣叫 2s');
  assert.equal(reload.textContent, '变形 1s');
  assert.equal(fire.dataset.actionBadge, '0');
  render(base);
  for (const key of [alt, reload, fire]) assert.equal(key.dataset.actionBadge, undefined);
  assert.equal(reload.textContent, '换弹');
  assert.equal(reload.getAttribute('aria-label'), null);
});

test('common controls preserve spectator, burst mode, defuse, utility and locked slot restrictions', () => {
  const fire = button('fire', '开火'),
    alt = button('altFire', '开镜');
  const use = button('interact', '拾取'),
    inspect = button('inspect', '检视'),
    bomb = button('bomb', 'C4', 5);
  const render = bindTouchActions([fire, alt, use, inspect, bomb]);
  const observing = { ...base, spectator: true, combat: false, equipment: false, alive: false };
  render({ ...observing, canCycle: true, canTakeBot: true });
  assert.deepEqual([alt.textContent, fire.textContent, use.textContent], ['上一位', '下一位', '控制人机']);
  assert.equal(alt.disabled || fire.disabled || use.disabled, false);
  render({
    ...observing,
    canCycle: false,
    actions: { fire: { disabled: false }, inspect: { disabled: false } },
  });
  assert.equal(alt.disabled && fire.disabled && inspect.disabled, true);
  render({ ...base, combat: false, burstWeapon: true, planted: true });
  assert.equal(alt.disabled, false);
  assert.equal(alt.textContent, '切模式');
  assert.equal(fire.disabled, true);
  assert.equal(bomb.disabled, true);
  assert.equal(use.textContent, '拆包');
  render({ ...base, slot: 4 });
  assert.equal(fire.textContent, '投掷');
  assert.equal(alt.disabled, true);
  render({ ...base, slot: 5, slots: [...base.slots, 5], hasBomb: true });
  assert.equal(bomb.disabled, false);
  assert.equal(bomb.classList.selected, true);
  assert.equal(fire.textContent, '下包');
  assert.equal(use.textContent, '下包');
  render({ ...base, weapon: 'revolver' });
  assert.equal(alt.textContent, '扳锤');
  assert.equal(use.textContent, '拾取');
});

test('Infection retains the round clock, morale, waiting and final score messages', async () => {
  const { infectionPresentation: view } = await import('../client/infection/presentation.js');
  const wins = { survivors: 3, infected: 1, draw: 1 };
  const player = { status: 'down', down: 4, level: 2 };
  const state = { round: 5, phase: 'active', morale: 2, time: 18, remaining: 177 };
  assert.equal(view.buyEndsAt(state), 15);
  assert.equal(view.boardValue(player, state), 2);
  assert.deepEqual(view.status(state, player, false, wins, 5), {
    phase: '第 5/5 局　士气 +24%　3 : 1', message: '4 秒后复活',
  });
  assert.equal(view.status(state, player, true, wins, 5).message, '观战中 · 本场终局');
  const end = { ...state, phase: 'ended', winner: 'survivors' };
  assert.equal(view.status(end, player, false, wins, 5).message, '人类获胜 · 3 : 1 · 1 平 · 即将返回大厅');
});
