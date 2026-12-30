import { infectionRules } from '../../shared/infection.js';

const shield = Object.freeze({ label: '护盾', ariaLabel: '开启护盾', kind: 'skill', required: true });
const transform = Object.freeze({ label: '变身', ariaLabel: '变身守卫', kind: 'skill', required: true });

export function infectionSkill(skill, phase, playable) {
  if (!playable || phase === 'warmup') return null;
  if (skill === 'shield') return shield;
  if (skill === 'transform' && phase === 'finale') return transform;
  return null;
}

// Keep temporary downs and permanent eliminations distinct from native kill stats.
export function infectionConfirmation(e, id) {
  if (e.by !== id || e.id === id || e.id == null) return null;
  const victim = '#' + e.id;
  if (e.kind === 'infect') return { title: '感染成功', victim };
  if (e.kind === 'down') return { title: e.head ? '爆头击倒' : '击倒', victim, headshot: !!e.head };
  if (e.kind === 'eliminate') return { title: '永久淘汰', victim };
  return null;
}

function infectionStatus(state, me, waiting, wins, totalRounds) {
  const warm = state.phase === 'warmup';
  const stage = warm ? '准备阶段' : state.phase === 'finale' ? '最后防线'
    : '士气 +' + Math.round(state.morale * infectionRules.moraleStep * 100) + '%';
  const phase = '第 ' + state.round + (totalRounds ? '/' + totalRounds : '') +
    ' 局　' + stage + '　' + wins.survivors + ' : ' + wins.infected;
  let message = '';
  if (state.winner && state.round === totalRounds) {
    const result = wins.survivors === wins.infected ? '双方战平' : wins.survivors > wins.infected ? '人类获胜' : '感染者获胜';
    message = result + ' · ' + wins.survivors + ' : ' + wins.infected + (wins.draw ? ' · ' + wins.draw + ' 平' : '') + ' · 即将返回大厅';
  } else if (warm && !waiting) message = '感染倒计时　' + state.remaining;
  else if (state.winner)
    message = { survivors: '幸存方获胜', infected: '感染方获胜', draw: '平局' }[state.winner] + ' · 即将换局';
  else if (waiting) message = '观战中 · ' + (totalRounds && state.round >= totalRounds ? '本场终局' : '下局入场');
  else if (me.status === 'down') message = me.down + ' 秒后复活';
  else if (me.status === 'out') message = '本局已淘汰';
  return { phase, message };
}

export const infectionPresentation = {
  intro: {
    description: '占领高台，守住通道。最后三名队员可变身守卫。',
    team: '随机感染',
    tip: '枪击可以暂时击倒感染者，近战可永久淘汰。',
  },
  action: (me, spec, state, playable) => infectionSkill(spec.skill, state.phase, playable),
  unarmed(me, spec, personal) {
    const cooldown = me.shield ? '护盾生效' : personal?.cooldown ? '冷却 ' + personal.cooldown + ' 秒' : '近战';
    return { weapon: spec.claw ? '感染利爪' : '守卫双刃', skin: cooldown, hint: cooldown };
  },
  record: (progress, event, fields) => progress.recordInfectionEvent(event, fields),
  events: ['origin', 'infect', 'transform', 'evolve', 'finale'],
  feed: {
    origin: '初始感染', infect: '感染', down: '击倒', respawn: '复活', evolve: '进化',
    transform: '变身守卫', shield: '开启护盾',
  },
  noticeTone: e => e.kind === 'infect' ? 124 : 600,
  onEvent(e, { id, tone, notice }) {
    if (e.kind === 'finale') {
      notice('最后防线 · 队员可主动变身守卫');
      tone(710, 0.55);
    }
    if (e.id !== id || !['origin', 'infect', 'transform', 'evolve', 'shield'].includes(e.kind)) return;
    const flash = document.getElementById('pulse');
    flash.style.setProperty('--tint', e.kind === 'transform' ? '#ffbd3e' : e.kind === 'shield' ? '#42dfff' : '#ea472b');
    flash.getAnimations?.().forEach(x => x.cancel());
    flash.animate?.([{ opacity: 0 }, { opacity: 0.89, offset: 0.14 }, { opacity: 0 }], { duration: 670 });
    tone(e.kind === 'transform' ? 1140 : 174, 0.62, 0.16);
  },
  afterNotice(e, display) {
    if (e.kind === 'infect') display.damage();
  },
  localNotice(e, roleName) {
    if (e.kind === 'infect') return '被 #' + e.by + ' 感染 · 你已成为' + roleName;
    if (e.kind === 'origin') return '初始感染 · ' + roleName;
    if (e.kind === 'transform') return '守卫觉醒 · 双刃可永久淘汰感染者';
    if (e.kind === 'down') return '被击倒 · ' + infectionRules.respawn + ' 秒后复活';
  },
  loading: '空位自动补齐 · 开战后加入下回合入场',
  teams: { CT: '人类', T: '感染' },
  headers: ['玩家', '身份', '等级', '生命', '状态', '得分'],
  unavailable: '感染者不能购买枪械',
  eliminated: '已被淘汰 · 本回合无法复活',
  status: infectionStatus,
  buyEndsAt: () => infectionRules.warmup,
  identity: (player, spec) => spec.name + '　Lv.' + player.level + '　' + player.score + ' 分',
  boardValue: player => player.level,
  confirmation: infectionConfirmation,
};
