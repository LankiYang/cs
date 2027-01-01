import { createHuntPractice } from './practice.js';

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

// Extend the same phase, identity and result slots as the other arena modes.
// The result has no click targets. The room owns the six-second transition.
export function createHuntHUD(hud, phase) {
  const identity = hud.querySelector('#identity');
  const banner = hud.querySelector('#center-message');
  const caption = part('span', 'hunt-stage');
  const track = part('i', 'hunt-progress');
  const recap = part('div', 'hunt-recap');
  const practice = createHuntPractice(hud);
  phase.append(caption, track);
  banner.append(recap);
  let previous, previousProgress;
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
    update(status, input, touch) {
      practice.update({
        round: status.round, active: status.practice, paused: !input.active, touch,
        bindings: status.practice && !touch ? practiceKeys.map(input.bind) : undefined,
      });
      setText(caption, status.phase);
      if (previousProgress !== status.progress) {
        track.style.transform = 'scaleX(' + status.progress / 100 + ')';
        previousProgress = status.progress;
      }
      if (hud.dataset.huntCue !== status.cue) hud.dataset.huntCue = status.cue;
      hud.classList.toggle('hunt-intro', status.intro);
      badge('pin', status.pin);
      badge('call', status.call ? '鸣叫 ' + status.call + 's' : '');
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
      practice.dispose();
      recap.remove();
      banner.classList.remove('hunt-ended');
      hud.classList.remove('hunt-intro');
      delete hud.dataset.huntCue;
    },
  };
}
