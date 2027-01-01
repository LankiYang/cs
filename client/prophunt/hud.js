import { createHuntPractice } from './practice.js';
import { huntRules } from '../../shared/prophunt.js';

const practiceKeys = ['primary', 'secondary', 'knife'];

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function part(tag, name, value = '') {
  const element = document.createElement(tag);
  element.className = name;
  element.textContent = value;
  return element;
}

export function recapLines(results) {
  return results.map(row => ({
    round: '第 ' + row.round + ' 局',
    role: row.role === 'hunter' ? '猎人' : '躲藏者',
    detail: row.role === 'hunter' ? '找到 ' + row.found + ' 人　打空 ' + row.misses + ' 次'
      : '藏身 ' + row.seconds + ' 秒　' + (row.survived ? '存活' : '出局'),
    won: row.won,
  }));
}

const sizes = { 25: '小型', 50: '中型', 100: '大型' };

// Move the existing health counter with the identity while disguised. The
// shared HUD remains the only writer of HP, damage tint and health ratio.
function mountDisguise(hud, identity) {
  const health = hud.querySelector('#health');
  const home = health.parentNode;
  const next = health.nextSibling;
  const bar = part('div', 'hunt-strip');
  const life = part('span', 'hunt-life');
  const pin = part('span', 'hunt-pin');
  const max = part('span', 'hunt-max');
  const tier = part('span', 'hunt-size');
  const call = part('span', 'hunt-call');
  const supply = part('span', 'hunt-rolls');
  const count = part('b', 'hunt-count');
  const ticks = Array.from({ length: huntRules.rerolls }, () => part('i', ''));
  life.append(max);
  supply.append(part('span', '', '变形'), count, ...ticks);
  identity.before(bar);
  identity.before(pin);
  bar.append(life, identity, tier, supply, call);
  let equipped = false, left;
  function equip(value) {
    if (value === equipped) return;
    equipped = value;
    hud.classList.toggle('hunt-equipped', value);
    if (value) life.prepend(health);
    else home.insertBefore(health, next);
  }
  return {
    update({ form, rerolls, call: seconds, pin: label }, watching) {
      equip(!!form && !watching);
      setText(pin, equipped ? label : '');
      if (!equipped) return;
      setText(tier, sizes[form.hp] ?? '');
      setText(max, '/ ' + form.hp);
      setText(call, seconds ? '自动鸣叫 ' + seconds + 's' : '');
      if (rerolls !== left) {
        left = rerolls;
        setText(count, String(left ?? 0));
        ticks.forEach((tick, i) => tick.classList.toggle('full', i < left));
      }
    },
    dispose() {
      equip(false);
      bar.before(identity);
      bar.remove();
      pin.remove();
    },
  };
}

// Extend the same phase, identity and result slots as the other arena modes.
// The result has no click targets. The room owns the six-second transition.
export function createHuntHUD(hud, phase, world) {
  const identity = hud.querySelector('#identity');
  const banner = hud.querySelector('#center-message');
  const caption = part('span', 'hunt-stage');
  const round = part('span', 'hunt-round-number');
  const score = part('span', 'hunt-score');
  const track = part('i', 'hunt-progress');
  const recap = part('div', 'hunt-recap');
  const practice = createHuntPractice(hud, id => world?.userData?.streetAssets?.get(id));
  const disguise = mountDisguise(hud, identity);
  phase.append(round, score, caption, track);
  banner.append(recap);
  let previous, previousProgress, hunters, hiders;
  function badge(name, text) {
    if (text) {
      if (identity.dataset[name] !== text) identity.dataset[name] = text;
    } else if (identity.dataset[name]) delete identity.dataset[name];
  }
  return {
    action(action, source) {
      const index = practiceKeys.indexOf(action);
      return index >= 0 && !source.startsWith('Virtual:') && practice.pick(index);
    },
    update(status, input, touch, watching) {
      practice.update({
        round: status.round, active: status.practice, paused: !input.active, touch,
        bindings: status.practice && !touch ? practiceKeys.map(input.bind) : undefined,
      });
      disguise.update(status, watching);
      setText(round, '第 ' + status.round + '/' + status.totalRounds + ' 局');
      setText(caption, status.stage);
      setText(score, status.wins.survivors + ' : ' + status.wins.infected);
      // Render one pip per active player in the minimal scoreboard.
      if (status.counts && (hunters !== status.counts.hunters || hiders !== status.counts.hiders)) {
        hunters = status.counts.hunters;
        hiders = status.counts.hiders;
        hud.style.setProperty('--hunt-hunters', String(hunters));
        hud.style.setProperty('--hunt-hiders', String(hiders));
      }
      if (previousProgress !== status.progress) {
        track.style.transform = 'scaleX(' + status.progress / 100 + ')';
        previousProgress = status.progress;
      }
      if (hud.dataset.huntCue !== status.cue) hud.dataset.huntCue = status.cue;
      hud.classList.toggle('hunt-intro', status.intro);
      hud.classList.toggle('hunt-warm-hunter', !!status.warmHunter);
      hud.classList.toggle('hunt-watching', !!watching);
      badge('pin', status.pin);
      badge('form', status.form?.name);
      badge('call', status.call && !watching ? '鸣叫 ' + status.call + 's' : '');
      const key = status.results?.length ? status.round : null;
      if (previous !== key) {
        previous = key;
        recap.replaceChildren();
        banner.classList.toggle('hunt-ended', !!key);
        if (key) {
          for (const row of recapLines(status.results)) {
            const line = part('div', 'hunt-round');
            line.append(part('span', '', row.round), part('b', '', row.role), part('span', '', row.detail),
              part('b', row.won ? 'won' : 'lost', row.won ? '胜' : '负'));
            recap.append(line);
          }
          const wins = status.results.filter(row => row.won).length;
          const summary = '参战 ' + status.results.length + ' 局　' + wins + ' 胜 ' + (status.results.length - wins) + ' 负';
          const next = status.round === status.totalRounds ? '即将返回大厅' : '准备下一局';
          recap.append(part('div', 'hunt-total', summary + '　·　' + next));
        }
      }
      return status.phase;
    },
    dispose() {
      disguise.dispose();
      practice.dispose();
      recap.remove();
      banner.classList.remove('hunt-ended');
      hud.classList.remove('hunt-intro', 'hunt-warm-hunter', 'hunt-watching');
      if (hunters !== undefined) {
        hud.style.removeProperty('--hunt-hunters');
        hud.style.removeProperty('--hunt-hiders');
      }
      delete hud.dataset.huntCue;
    },
  };
}
