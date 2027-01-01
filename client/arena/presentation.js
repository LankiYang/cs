import { arenaPresentation } from './modes.js';
import { supplies } from '../../shared/arena.js';
import { getWeapon } from '../../shared/weapons.js';

// A seat reserved for next round may still be occupied by a hidden bot.
// The observer needs a camera fallback, not that bot's identity or pose.
export function localViewer(state, id, waiting, center, observerRole = 'scout') {
  const player = state.players.find(p => p.id === id);
  if (player || !waiting) return player;
  return {
    id, status: 'out', role: observerRole, life: 0, hp: 0, maxHp: 100,
    x: center[0], y: 0, z: center[1], height: 1.8, yaw: 0, pitch: 0,
  };
}

// Convert one server update to the common HUD, observer and radar shapes.
// Only the local player gets private kit information.
export function arenaFrame({ mode, presentation = mode && arenaPresentation(mode), state, me, kit, waiting, room, teamOf }) {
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
      ...(presentation?.snapshot?.(state, scores, me) ?? { scores }),
    },
  };
}

export function arenaTouchActions({ kit, weapon, alive, canCycle, watching, warm, action, near, disguised, hunt }) {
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
    ...(hunt && {
      buy: { hidden: true },
      interact: { hidden: !kit || !warm, label: '换点' },
      utility: { hidden: !kit, label: '扫描 ×' + hunt.scans, disabled: !hunt.scans || warm || !!hunt.blind },
    }),
    ...(disguised && alive && {
      buy: { hidden: true },
      fire: { label: hunt?.flashDelay ? '闪光 ' + hunt.flashDelay + 's' : '闪光 ×' + (hunt?.flashes ?? 0),
        shortLabel: '闪光', badge: hunt?.flashDelay ? undefined : hunt?.flashes,
        ariaLabel: '释放闪光', kind: hunt?.flashDelay ? 'cooldown' : undefined,
        disabled: warm || !hunt?.flashes || !!hunt?.flashDelay },
      altFire: { label: hunt?.callDelay ? '鸣叫 ' + hunt.callDelay + 's' : '鸣叫',
        badge: hunt?.autoCall && !hunt.callDelay ? hunt.autoCall + 's' : undefined,
        ariaLabel: hunt?.autoCall && !hunt.callDelay ? '鸣叫，' + hunt.autoCall + ' 秒后自动鸣叫' : undefined,
        kind: hunt?.callDelay ? 'cooldown' : undefined, disabled: warm || !!hunt?.callDelay },
      reload: { label: hunt?.formDelay ? '变形 ' + hunt.formDelay + 's' : '变形 ×' + (hunt?.rerolls ?? 0),
        shortLabel: '变形', badge: hunt?.formDelay ? undefined : hunt?.rerolls,
        kind: hunt?.formDelay ? 'cooldown' : undefined, disabled: !hunt?.rerolls || !!hunt?.formDelay, required: true },
      interact: { label: hunt?.frozen ? '解锁' : '锁定', required: true },
      ...(hunt?.frozen && canCycle && {
        primary: { label: watching ? '下一位' : '观战', ariaLabel: '观战队友', required: true },
        secondary: { label: '回自己', ariaLabel: '返回自己视角', hidden: !watching, required: watching },
      }),
      ...(watching && { fire: { hidden: true }, altFire: { hidden: true }, reload: { hidden: true } }),
      inspect: { ...action, ...(hunt?.placing && { label: '取消', ariaLabel: '取消分身' }),
        hidden: !!watching, disabled: !!hunt?.waiting || (!!hunt?.clone && !hunt?.placing) },
    }),
  };
}

const utilityEvents = { throw: 'grenade_thrown', bounce: 'grenade_bounce', blast: 'explosion' };
export function arenaUtilityEvent(event) {
  if (!Object.hasOwn(utilityEvents, event.kind) || !event.at) return null;
  const [x, y, z] = event.at;
  return { type: utilityEvents[event.kind], weapon: 'hegrenade', shooterId: event.id, origin: { x, y, z } };
}

// These are delivered in error envelopes but do not end the match.
export function handleArenaNotice({ code, message }, shop, notice) {
  if (['BUY_REJECTED', 'REFUND_REJECTED', 'BUY_RATE'].includes(code)) {
    shop.result({ ok: false, message });
  } else if (code !== 'AFK_WARNING') return false;
  notice(message);
  return true;
}

const items = { grenade: '手雷', ammo: '备用弹药', power: '强化弹药' };
export const itemName = (key) => items[key] || key.toUpperCase();

export function arenaInteraction({ presentation, state, me, spec, meData, kit, alive, waiting, touch, bind, watching, canCycle }) {
  const warm = state.phase === 'warmup';
  const now = state.time;
  const nearest = state.drops.reduce(
    (min, d) => Math.min(min, Math.hypot(d.x - me.x, d.z - me.z)),
    Infinity
  );
  const supply = !waiting && kit && Number.isFinite(nearest) ? '补给 ' + Math.ceil(nearest) + ' m' : '';
  const near =
    kit && state.drops.find((b) => Math.hypot(me.x - b.x, me.y - b.y, me.z - b.z) < supplies.range);
  const disguised = !!presentation.disguised?.(me);
  const skill = presentation.action?.(me, spec, state, alive && !state.winner);
  const hint =
    !alive || warm || state.winner
      ? ''
      : me.ladder
        ? '沿梯攀爬 · 跳跃脱离'
        : meData?.pickup
          ? '拾取中…'
          : me.immune
            ? '复活保护 · 攻击后解除'
            : near
              ? (touch ? '按住拾取 ' : '按住 ' + bind('interact') + ' 拾取 ') + itemName(near.type)
              : skill && !meData?.cooldown
                ? (touch ? '' : bind('inspect') + '  ') + skill.ariaLabel
                : kit?.power > now
                  ? '强化弹药 ' + Math.ceil(kit.power - now) + 's'
                  : '';
  const prompt = presentation.prompt?.(state, me, meData, touch, bind, watching, canCycle) ?? (hint || supply);
  return { prompt, skill, near, disguised };
}
