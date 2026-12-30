import { createDefenseHUD } from './hud.js';
import { matchModes } from '../../shared/match-modes.js';

// Before the first snapshot the server's wave count is unknown.
export const defenseLoading = {
  description: '守住据点，击退来袭的怪物。',
  team: '防守小队',
  capacityPrefix: '1–',
  tip: '跟随菱形标记找到据点。每波开战前可更换武器。',
  summary: '1–' + matchModes.modes.pve.capacity + ' 人合作 · 守住据点，击退进攻',
};

export function defenseSnapshot(state, scores) {
  return { objective: state.pve.objective, scores: { CT: scores.CT, T: state.pve.remaining } };
}

const defeats = {
  objective: '据点已被摧毁',
  wipe: '防守小队全员倒下',
  timeout: '未能在时限内消灭全部敌人',
};

// All counters come from the current frame, including enemies yet to spawn.
// Rejoining midway must not depend on receiving previous wave events.
export function defenseStatus(state, player, waiting) {
  const { wave, waves, remaining, objective, reason } = state.pve;
  const hp = Math.max(0, Math.ceil(objective.hp));
  const ratio = Math.min(1, hp / objective.maxHp);
  const won = state.winner === 'survivors';
  const result = state.winner
    ? (won ? '守卫成功 · 已击退全部进攻' : '守卫失败 · ' + (defeats[reason] || '据点失守'))
    : '';
  const phase = '第 ' + wave + '/' + waves + ' 波';
  const message = result || (waiting || player.status === 'out'
    ? wave < waves ? '观战中 · 下一波准备时入场' : '观战中 · 最后一波'
    : state.phase === 'warmup' ? '准备防守 · ' + state.remaining + ' 秒后开战' : '');
  return { phase, message, hp, ratio, remaining, result, objective };
}

export const defensePresentation = {
  intro: defenseLoading,
  snapshot: defenseSnapshot,
  validate: state => !state.pve && '守点状态不匹配，请返回大厅重新进入',
  createHUD: createDefenseHUD,
  unarmed: () => ({ weapon: '观战', skin: '', hint: '近战' }),
  loading: defenseLoading.summary,
  teams: { CT: '守卫', T: '剩余敌人' },
  headers: ['玩家', '身份', '距据点', '生命', '状态', '击杀'],
  unavailable: '当前无法购买枪械',
  eliminated: '你已阵亡',
  status: defenseStatus,
  buyEndsAt: state => state.time + state.remaining,
  identity: player => '守卫 #' + player.id + '　击杀 ' + player.score,
  boardValue(player, state) {
    const { x, z } = state.pve.objective;
    return Math.round(Math.hypot(player.x - x, player.z - z)) + ' m';
  },
  confirmation(e, id) {
    if (e.kind !== 'eliminate' || e.by !== id || e.id === id || e.id == null) return null;
    return { title: e.head ? '爆头击杀' : '击杀', victim: '#' + e.id };
  },
};
