import { entityForm } from '../../shared/entity-forms.js';
import { huntView } from './view.js';
import { matchModes } from '../../shared/match-modes.js';

const { hideSeconds, searchSeconds } = matchModes.modes.prophunt;

export const huntLoading = {
  description: '混进沙城街巷的杂物堆，或从油桶和木箱中找出对手。',
  team: '猎人 / 躲藏者',
  equipment: '两局轮换',
  wordmark: '随时随地CS',
  tip: '躲藏者可变形、放分身。猎人打空扣血，小心辨认。',
  summary: '最多 8 人 · 两局轮换 · 躲藏 ' + hideSeconds + ' 秒，搜寻 ' + searchSeconds + ' 秒',
};

export const disguiseAction = Object.freeze({
  label: '分身', ariaLabel: '放置分身', kind: 'skill', required: true,
});

export function huntPrompt(state, me, personal, touch, bind) {
  if (state.hunt?.waiting || !personal || me.status !== 'alive' || state.winner) return '';
  if (me.role === 'hunter') {
    if (state.phase === 'warmup') return (touch ? '点击换点' : bind('interact') + ' 换出发点') + ' · 打空扣血';
    if (personal.calls?.length) {
      const { x, z } = personal.calls.at(-1);
      const angle = Math.atan2(x - me.x, me.z - z) + me.yaw;
      return ['前方', '右侧', '后方', '左侧'][(Math.round(angle * 2 / Math.PI) + 4) % 4] + '有声响';
    }
    return personal.scans ? (touch ? '点击扫描' : bind('utility') + ' 扫描附近物品') : '';
  }
  if (personal.formHint) return personal.formHint;
  const delay = Math.ceil(personal.formReadyAt - state.time);
  if (delay > 0) return '变形冷却 ' + delay + ' 秒';
  if (touch) return personal.frozen ? '已固定 · 移动解除' : '';
  return bind('reload') + ' 变形 ×' + personal.rerolls + ' · ' + bind('inspect') +
    ' 分身 · ' + (personal.frozen ? '移动解锁' : bind('interact') + ' 固定') +
    (state.phase === 'warmup' ? '' : ' · 左键闪光 / 右键鸣叫');
}

export function huntStatus(state, me, waiting, wins, totalRounds) {
  const stage = state.winner ? '本局结束' : state.phase === 'warmup' ? '躲藏中' : '搜寻中';
  const phase = '第 ' + state.round + '/' + totalRounds + ' 局　' + stage +
    '　猎人 ' + wins.survivors + ' : ' + wins.infected + ' 躲藏';
  let message = '';
  if (state.winner) {
    message = (state.winner === 'survivors' ? '猎人获胜' : '躲藏者获胜') +
      (state.round === totalRounds ? ' · 即将返回大厅' : ' · 即将轮换');
  } else if (waiting) message = '观战中 · 下局入场';
  else if (state.hunt?.waiting) message = '等待第二名玩家加入';
  else if (me.status === 'out') message = '已被发现 · 本局观战';
  else if (me.down) message = me.down + ' 秒后复活';
  return { phase, message };
}

export const huntPresentation = {
  intro: huntLoading,
  createView: huntView,
  observerRole: 'hunter',
  privateRoster: true,
  preserveFormInput: true,
  weaponPrefix: '猎人 · ',
  snapshot: (state, _scores, me) => {
    const view = { scores: { CT: state.hunt.hunters, T: state.hunt.hiders } };
    if (me?.role === 'hider' && me.status === 'out') {
      // Allied observers receive teammate poses. Render their props, never human models.
      view.props = [...(state.props || []), ...state.players.filter(p => p.form && p.status === 'alive')];
    }
    return view;
  },
  validate: state => !state.hunt && '躲猫猫状态不匹配，请返回大厅重新进入',
  unarmed: me => ({ weapon: entityForm(me.form)?.name ?? '观战', skin: '', hint: '' }),
  action: (me, _spec, _state, playable) => me.role === 'hider' && playable ? disguiseAction : null,
  disguised: me => me.role === 'hider',
  prompt: huntPrompt,
  constrainInput(packet, state, me, data) {
    if (state.hunt?.waiting || (me.role === 'hunter' && (state.phase === 'warmup' || data?.blind > 0))) {
      Object.assign(packet, { forward: 0, right: 0, jump: false, crouch: false, fire: false, alt: false, throw: false });
    }
  },
  privateHit: personal => personal?.huntHit,
  killLabel: '找到躲藏者',
  loading: huntLoading.summary,
  teams: { CT: '猎人', T: '躲藏者' },
  headers: ['玩家', '身份', '伪装', '生命', '状态', '得分'],
  unavailable: '躲藏者不能购买武器',
  eliminated: '你被猎人发现了',
  status: huntStatus,
  buyEndsAt: state => state.time + state.remaining,
  identity: (player, spec) => spec.name + '　' +
    (player.form ? entityForm(player.form)?.name : '找到 ' + player.score + ' 人'),
  boardValue: player => entityForm(player.form)?.name || '—',
  confirmation: () => null,
};
