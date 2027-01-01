import * as T from 'three';
import { supplies } from '../../shared/arena.js';
import { arenaFrame, arenaInteraction } from './presentation.js';

const $ = id => document.getElementById(id);
const text = (id, value) => {
  const node = $(id);
  if (node.textContent !== String(value)) node.textContent = value;
};

// This adapter owns only the extra round elements. HUD, radar, observation
// and the renderer are shared services supplied by the match session.
export function mountArenaHUD({ display, modeLabel, mode, presentation, world, observation }) {
  const banner = (msg) => {
    display.messageTitle.textContent = msg;
    $('center-message').hidden = !msg;
  };
  const { teams, headers } = presentation;
  document.querySelector('.ct-score small').textContent = teams.CT;
  document.querySelector('.t-score small').textContent = teams.T;
  document.querySelector('#scoreboard h2').textContent = modeLabel;
  document
    .querySelectorAll('#scoreboard th')
    .forEach((el, i) => (el.textContent = headers[i]));
  const phase = document.createElement('div');
  phase.id = 'phase';
  const identity = document.createElement('div');
  identity.id = 'identity';
  $('hud').append(phase, identity);
  const overlay = presentation.createHUD?.($('hud'), phase, world, T);

  function render({ state, me, meData, waiting, wins, totalRounds, config, room, ping, teamOf, touch, input, radar, sync }) {
    const spec = config.catalog[me.role],
      kit = meData?.kit,
      slot = kit?.slots[kit.slot],
      now = state.time;
    const warm = state.phase === 'warmup';
    text('location', config.map.name);
    text(
      'round-time',
      Math.floor(state.remaining / 60) + ':' + String(state.remaining % 60).padStart(2, '0')
    );
    const status = presentation.status(state, me, waiting, wins, totalRounds, meData);
    const { viewer, snapshot } = arenaFrame({ presentation, mode, state, me, kit, waiting, room, teamOf });
    const { players } = snapshot;
    if (status.canWatch) viewer.canWatch = true;
    $('hud').classList.toggle('is-dead', !viewer.alive);
    $('hud').classList.toggle('melee-only', !kit);
    display.updateFrame(snapshot, viewer, {
      modeLabel,
      boardLabel: config.map.name + ' · ' + room + ' 号房',
      ping,
      labels: kit ? {
        skin: state.hunt ? '扫描 × ' + meData.scans : '手雷 × ' + kit.grenades,
        hint: slot.id === 'knife' ? '轻击 / 重击' : input.bind('reload') + ' 换弹',
      } : presentation.unarmed(me, spec, meData),
    });
    sync(viewer, snapshot);
    const watching = players.find((p) => p.id === observation.targetId);
    const phaseText = overlay ? overlay.update(status, input, touch, watching) : status.phase;
    if (!overlay) text('phase', phaseText);
    text(
      'identity',
      watching
        ? '观战 #' + watching.id + '　' + (viewer.alive ? presentation.unarmed(watching).weapon : config.catalog[watching.role].name)
        : waiting
          ? '观战席'
          : presentation.identity(me, spec)
    );
    const canCycle = observation.candidates(viewer, snapshot).length > (viewer.alive ? 0 : 1);
    if (!$('scoreboard').hidden) {
      const boardValue = p => presentation.boardValue(p, state);
      display.updateScoreboard(snapshot, viewer, null, {
        description: phaseText,
        teams,
        key: players.map((p) => [p.role, p.hp, boardValue(p), p.score, p.status, p.down]),
        cells: (p) => [
          config.catalog[p.role].name,
          boardValue(p),
          p.hp,
          p.status === 'alive' ? '存活' : p.down ? p.down + ' 秒' : '淘汰',
          p.score,
        ],
      });
    }
    $('radar').hidden = waiting;
    radar.supplies = state.drops;
    const alive = viewer.alive;
    banner(status.message);
    const side = spec.base ?? me.role;
    if ($('hud').dataset.side !== side) $('hud').dataset.side = side;
    $('round-time').classList.toggle('danger', !warm && state.remaining <= 20);
    const { prompt, skill, near, disguised } = arenaInteraction({
      presentation, state, me, spec, meData, kit, alive, waiting, touch, bind: input.bind, watching, canCycle,
    });
    $('interact-prompt').hidden = !prompt;
    text('interact-text', prompt);
    display.interactTrack.hidden = !meData?.pickup;
    if (meData?.pickup)
      display.interactFill.style.width =
        Math.max(0, Math.min(100, (1 - (meData.pickup - now) / supplies.hold) * 100)) + '%';
    return {
      kit,
      alive,
      canCycle,
      watching: !!watching,
      warm,
      winner: state.winner,
      action: skill,
      disguised,
      hunt: state.hunt ? presentation.controls?.(meData, state) ?? meData : null,
      near,
    };
  }

  return {
    render,
    action: overlay?.action,
    locate: overlay?.locate,
    finish: overlay?.finish,
    dispose() {
      overlay?.dispose();
      phase.remove();
      identity.remove();
    },
  };
}
