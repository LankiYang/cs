import { entityForm } from '../../shared/entity-forms.js';
import { huntView } from './view.js';
import { matchModes } from '../../shared/match-modes.js';
import { huntRules as rules } from '../../shared/prophunt.js';
import { createHuntHUD } from './hud.js';

const { hideSeconds, searchSeconds } = matchModes.modes.prophunt;

export const huntLoading = {
  description: '混进沙城街巷的杂物堆，或从油桶和木箱中找出对手。',
  team: '猎人 / 躲藏者',
  equipment: '两局轮换',
  wordmark: '随时随地CS',
  tip: '躲藏者可变形、放分身。猎人开枪或挥刀打空都会扣血。',
  summary: '最多 8 人 · 两局轮换 · 躲藏 ' + hideSeconds + ' 秒，搜寻 ' + searchSeconds + ' 秒',
};

export const disguiseAction = Object.freeze({
  label: '分身', ariaLabel: '放置分身', kind: 'skill', required: true,
});

// Snapshots carry hundredths of a second. Round the interval to the same
// precision before showing whole seconds, including on the exact ready tick.
const delay = (at, now) => at > now ? Math.ceil(Math.round((at - now) * 100) / 100) : 0;

export function huntControls(data, state) {
  if (!data) return null;
  return {
    ...data, waiting: !!state.hunt?.waiting,
    formDelay: data.rerolls ? delay(data.formReadyAt, state.time) : 0,
    flashDelay: data.flashes ? delay(data.flashReady, state.time) : 0,
    callDelay: delay(data.callReady, state.time),
    autoCall: data.nextCall < state.time + state.remaining ? delay(data.nextCall, state.time) : 0,
  };
}

export function huntPrompt(state, me, personal, touch, bind, watching, canCycle) {
  if (state.hunt?.waiting || !personal || me.status !== 'alive' || state.winner) return '';
  const warm = state.phase === 'warmup';
  const approach = delay(rules.switchAt, state.time);
  const call = delay(personal.nextCall, state.time);
  const key = (action, label) => touch ? label : bind(action) + ' ' + label;
  if (me.role === 'hunter') {
    const missDamage = personal.missDamage ?? rules.missDamage;
    if (personal.blind > 0) return '';
    if (warm) {
      if (state.remaining <= 5) return '准备出发　' + state.remaining;
      if (state.time < 8) return '你是猎人 · 倒计时结束后出发';
      // Fit the four tips between the role introduction and final countdown.
      const tip = Math.floor((state.time - 8) * 4 / (hideSeconds - 8 - 5));
      if (tip === 1) return '仔细辨认 · 打空一次扣 ' + missDamage + ' 点生命';
      if (tip === 2) return '每 ' + rules.tauntEvery + ' 秒自动鸣叫 · 靠近听声辨位';
      return key('interact', '换出发点') + (tip === 3 ? ' · 和队友分路搜寻' : ' · 留意会移动的物品');
    }
    if (personal.miss) return '打空　−' + personal.miss.lost + ' 生命';
    if (personal.calls?.length) {
      const { x, z } = personal.calls.at(-1);
      const angle = Math.atan2(x - me.x, me.z - z) + me.yaw;
      return ['前方', '右侧', '后方', '左侧'][(Math.round(angle * 2 / Math.PI) + 4) % 4] + '有声响';
    }
    if (approach && approach <= 5) return '全员换形倒计时　' + approach;
    const scan = delay(personal.scanUntil, state.time);
    if (scan) return '扫描中 · 标记不分真假　' + scan + 's';
    if (state.time < hideSeconds + 4) return '开始搜寻 · 打空扣 ' + missDamage + ' 点生命';
    return personal.scans && !touch ? key('utility', '投掷扫描雷') + ' ×' + personal.scans : '';
  }
  if (personal.frozen && watching) {
    const back = key('secondary', '回自己');
    return touch ? '' : key('primary', '下一位') + '　' + back + '　' + key('interact', '解锁返回');
  }
  if (warm && state.remaining <= 5) return '猎人即将出发　' + state.remaining;
  if (!warm && approach && approach <= 8) return '即将自动换形　' + approach;
  if (personal.placing) return (personal.frozen ? key('interact', '解锁后移开') : '移开') + '留下分身 · ' + key('inspect', '取消');
  if (personal.formHint) return personal.formHint;
  if (!warm && call && call < state.remaining && call <= 6) return '即将自动鸣叫　' + call;
  if (!warm && state.time < hideSeconds + 4) return '猎人出发 · 闪光可掩护撤离';
  if (!warm && state.time >= rules.switchAt && state.time < rules.switchAt + rules.blindSeconds)
    return '猎人视野恢复前转移　' + delay(rules.switchAt + rules.blindSeconds, state.time);
  const remaining = delay(personal.formReadyAt, state.time);
  if (remaining && personal.rerolls) return '变形冷却 ' + remaining + ' 秒';
  if (touch && personal.frozen) return '';
  if (personal.frozen)
    return key('interact', '解锁后可移动') + (canCycle ? '　·　' + key('primary', '观战队友') : '');
  if (warm && state.time < 7 && state.remaining > 5 && !touch)
    return '你是躲藏者　' + key('reload', '变形') + ' / ' + key('inspect', '分身') + ' / ' + key('interact', '锁定');
  if (warm && state.time >= 8 && state.time < 12 && personal.rerolls)
    return '准备期优先换到新体型 · 小巧易藏，大件耐打';
  if (touch) {
    if (warm && state.time < 8) return '你是躲藏者 · 混入同类物品中';
    if (warm && state.time < 15) return '跳起也能锁定 · 解锁后才能移动';
    return '';
  }
  const actions = [];
  if (personal.rerolls) actions.push(key('reload', '变形 ×' + personal.rerolls));
  if (!personal.clone) actions.push(key('inspect', '分身'));
  actions.push(key('interact', '锁定'));
  if (!warm) {
    if (personal.flashes) actions.push(key('fire', '闪光 ×' + personal.flashes));
    actions.push(key('altFire', '鸣叫'));
  }
  return actions.join('  ·  ');
}

export function huntStatus(state, me, waiting, wins, totalRounds, personal) {
  const warm = state.phase === 'warmup';
  const stage = state.winner ? '本局结束' : state.hunt?.waiting ? '等待中' : warm ? '躲藏中' : '搜寻中';
  const phase = '第 ' + state.round + '/' + totalRounds + ' 局　' + stage +
    '　猎人 ' + wins.survivors + ' : ' + wins.infected + ' 躲藏';
  let message = '';
  if (state.winner) {
    message = state.winner === 'survivors' ? '猎人获胜' : '躲藏者获胜';
    if (!waiting && personal?.results?.length) message = '本局' + message;
    else message += state.round === totalRounds ? ' · 即将返回大厅' : ' · 即将轮换';
  } else if (waiting) message = '观战中 · 下局入场';
  else if (state.hunt?.waiting) message = '等待第二名玩家加入';
  else if (me.status === 'out') message = '已被发现 · 本局观战';
  else if (me.down) message = '打空耗尽生命 · ' + me.down + ' 秒后复活';
  const playing = !waiting && !state.hunt?.waiting && me.status === 'alive' && !state.winner;
  const hider = playing && me.role === 'hider';
  const cue = !playing ? '' : personal?.miss ? 'miss' : personal?.calls?.length ? 'sound'
    : ((warm && state.remaining <= 5) || (!warm && state.time < rules.switchAt && state.time >= rules.switchAt - 8)
      || (hider && personal?.nextCall > state.time && personal.nextCall - state.time <= 6)) ? 'alert' : '';
  return {
    phase, message, cue, stage, round: state.round, totalRounds,
    wins, counts: state.hunt, warmHunter: playing && me.role === 'hunter' && warm,
    form: hider ? entityForm(me.form) : null,
    rerolls: hider ? personal?.rerolls : undefined,
    progress: state.winner ? 0 : Math.ceil((state.remaining ?? 0) / (warm ? hideSeconds : searchSeconds) * 100),
    canWatch: !!(hider && personal?.frozen),
    pin: hider && personal?.frozen ? '已锁定' : '',
    practice: playing && me.role === 'hunter' && warm && state.remaining > 3,
    call: hider && !warm && personal?.nextCall < state.time + state.remaining ? delay(personal.nextCall, state.time) : 0,
    intro: playing && warm && state.time < 7 && !state.hunt?.waiting,
    results: !waiting && state.winner ? personal?.results : null,
  };
}

export const huntPresentation = {
  intro: huntLoading,
  createView: huntView,
  createHUD: createHuntHUD,
  controls: huntControls,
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
  constrainInput(packet, state, me, data) {
    if (state.hunt?.waiting || (me.role === 'hunter' && (state.phase === 'warmup' || data?.blind > 0))) {
      Object.assign(packet, { forward: 0, right: 0, jump: false, crouch: false, fire: false, alt: false, throw: false });
    }
  },
  privateHit: personal => personal?.huntHit,
  feed: { eliminate: '找到' },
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
