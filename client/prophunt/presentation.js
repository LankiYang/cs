import { entityForm, huntForms } from '../../shared/entity-forms.js';
import { matchModes } from '../../shared/match-modes.js';

const { hideSeconds, searchSeconds } = matchModes.modes.prophunt;

export const huntLoading = {
  description: '躲进日轮石室的陈设里，或从静物中找出对手。',
  team: '猎人 / 躲藏者',
  equipment: '两局换边',
  wordmark: '随时随地CS',
  tip: '躲藏者可切换伪装。猎人可在躲藏阶段购枪，两局交换身份。',
  summary: '4 对 4 · 两局换边 · 躲藏 ' + hideSeconds + ' 秒，搜寻 ' + searchSeconds + ' 秒',
};

export const disguiseAction = Object.freeze({
  label: '变形', ariaLabel: '切换伪装', kind: 'skill', required: true,
});

export function huntPrompt(state, me, personal, touch, bind) {
  if (!personal || me.status !== 'alive' || state.winner) return '';
  if (me.role === 'hunter') {
    if (state.phase !== 'warmup') return '';
    return (touch ? '点击购买' : bind('buy') + ' 购枪') + ' · 倒计时后出发';
  }
  if (personal.formHint) return personal.formHint;
  const delay = Math.ceil(personal.formReadyAt - state.time);
  if (delay > 0) return '变形冷却 ' + delay + ' 秒';
  const next = huntForms[(huntForms.indexOf(entityForm(me.form)) + 1) % huntForms.length];
  return (touch ? '点击变形' : bind('inspect')) + ' → ' + next.name;
}

export function huntStatus(state, me, waiting, wins, totalRounds) {
  // The persistent teams are named after their first-round jobs on the wire.
  const firstHunters = (me.role === 'hunter') === (state.round === 1);
  const us = firstHunters ? wins.survivors : wins.infected;
  const them = firstHunters ? wins.infected : wins.survivors;
  const stage = state.winner ? '本局结束' : state.phase === 'warmup' ? '躲藏中' : '搜寻中';
  const phase = '第 ' + state.round + '/' + totalRounds + ' 局　' + stage +
    (waiting ? '' : '　我方 ' + us + ' : ' + them);
  let message = '';
  if (state.winner && state.round === totalRounds) {
    const result = us === them ? '双方战平' : us > them ? '我方胜利' : '我方落败';
    message = result + ' · ' + us + ' : ' + them + ' · 即将返回大厅';
  } else if (state.winner) {
    message = (state.winner === 'survivors' ? '猎人获胜' : '躲藏者获胜') + ' · 即将换边';
  } else if (waiting) message = '观战中 · 下局入场';
  else if (me.status === 'out') message = '已被发现 · 本局观战';
  return { phase, message };
}

export const huntPresentation = {
  intro: huntLoading,
  observerRole: 'hunter',
  privateRoster: true,
  preserveFormInput: true,
  weaponPrefix: '猎人 · ',
  snapshot: state => ({ scores: { CT: state.hunt.hunters, T: state.hunt.hiders } }),
  validate: state => !state.hunt && '躲猫猫状态不匹配，请返回大厅重新进入',
  unarmed: me => ({ weapon: entityForm(me.form)?.name ?? '观战', skin: '', hint: '' }),
  action: (me, _spec, _state, playable) => me.role === 'hider' && playable ? disguiseAction : null,
  disguised: me => me.role === 'hider',
  prompt: huntPrompt,
  constrainInput(packet, state, me) {
    if (me.role === 'hunter' && state.phase === 'warmup') {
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
