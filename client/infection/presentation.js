import { infectionRules } from '../../shared/infection.js';
import { defenseSnapshot } from '../pve/presentation.js';
import { getWeapon } from '../../shared/weapons.js';

// A seat reserved for next round may still be occupied by a hidden bot.
// The observer needs a camera fallback, not that bot's identity or pose.
export function localViewer(state, id, waiting, center) {
  const player = state.players.find(p => p.id === id);
  if (player || !waiting) return player;
  return {
    id, status: 'out', role: state.hunt ? 'hunter' : 'scout', life: 0, hp: 0, maxHp: 100,
    x: center[0], y: 0, z: center[1], height: 1.8, yaw: 0, pitch: 0,
  };
}

// Convert one server update to the common HUD, observer and radar shapes.
// Only the local player gets private kit information.
export function infectionFrame({ mode = 'infection', state, me, kit, waiting, room, teamOf }) {
  const slot = kit?.slots[kit.slot],
    now = state.time;
  const viewer = {
    ...me,
    waiting,
    team: teamOf(me),
    health: me.hp,
    maxHealth: me.maxHp,
    alive: !waiting && me.status === 'alive',
    inventory: kit?.slots.map((s) => s.id) || [],
    weapon: slot?.id || 'knife',
    slot: kit ? kit.slot + 1 : 3,
    ammo: slot?.ammo,
    reserve: slot?.reserve,
    utilityCounts: { hegrenade: kit?.grenades || 0 },
    reloadRemaining: Math.max(0, (kit?.reload || 0) - now),
  };
  const scores = { CT: 0, T: 0 };
  const players = state.players.map((p) => {
    const team = teamOf(p);
    if (p.status !== 'out') scores[team]++;
    return {
      ...p,
      lifeId: p.life,
      team,
      alive: p.status === 'alive',
      crouch: p.height < 1.6,
      spawnProtectionRemaining: p.immune ? 1 : 0,
      name: '#' + p.id,
    };
  });
  return {
    viewer,
    snapshot: {
      room,
      players,
      ...(state.props ? { props: state.props } : {}),
      grenades: (state.grenades || []).map(([x, y, z, id, vx, vy, vz], i) => ({
        id: id ?? 'legacy-' + i,
        weapon: 'hegrenade',
        x,
        y,
        z,
        vx,
        vy,
        vz,
      })),
      mode,
      tick: state.tick,
      time: now * 1000,
      round: { phase: state.phase, number: state.round },
      ...(mode === 'pve' ? defenseSnapshot(state, scores) : mode === 'prophunt'
        ? { scores: { CT: state.hunt.hunters, T: state.hunt.hiders } } : { scores }),
    },
  };
}

const shield = Object.freeze({ label: '护盾', ariaLabel: '开启护盾', kind: 'skill', required: true });
const transform = Object.freeze({ label: '变身', ariaLabel: '变身守卫', kind: 'skill', required: true });

export function infectionSkill(skill, phase, playable) {
  if (!playable || phase === 'warmup') return null;
  if (skill === 'shield') return shield;
  if (skill === 'transform' && phase === 'finale') return transform;
  return null;
}

export function infectionTouchActions({ kit, weapon, alive, canCycle, warm, action, near, disguised }) {
  const slot = { hidden: !kit };
  return {
    buy: { hidden: !alive, disabled: !warm },
    inspect: action || { hidden: !kit },
    utility: { ...slot, label: '雷 ×' + (kit?.grenades || 0), disabled: !kit?.grenades || warm },
    interact: { hidden: !near },
    altFire: { hidden: alive ? weapon !== 'knife' && !(getWeapon(weapon).zoomFovs?.length > 1) : !canCycle },
    reload: { hidden: weapon === 'knife' },
    primary: slot,
    secondary: slot,
    knife: slot,
    bomb: { hidden: true },
    fire: alive && !kit ? { label: '轻击' } : undefined,
    ...(disguised && alive && {
      buy: { hidden: true }, fire: { hidden: true }, altFire: { hidden: true }, reload: { hidden: true },
    }),
  };
}

const utilityEvents = { throw: 'grenade_thrown', bounce: 'grenade_bounce', blast: 'explosion' };
export function infectionUtilityEvent(event) {
  if (!Object.hasOwn(utilityEvents, event.kind) || !event.at) return null;
  const [x, y, z] = event.at;
  return { type: utilityEvents[event.kind], weapon: 'hegrenade', shooterId: event.id, origin: { x, y, z } };
}

// These are delivered in error envelopes but do not end the match.
export function handleInfectionNotice({ code, message }, shop, notice) {
  if (['BUY_REJECTED', 'REFUND_REJECTED', 'BUY_RATE'].includes(code)) {
    shop.result({ ok: false, message });
  } else if (code !== 'AFK_WARNING') return false;
  notice(message);
  return true;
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
