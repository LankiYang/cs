import { arenaPrimary } from '../../shared/arena-weapons.js';
import { preferences } from '../persistence.js';

// The entry page and the runtime must agree before any map requests resolve.
export function initialArenaWeapon(rule, params) {
  return rule.fixedPrimary ?? arenaPrimary(
    params.get('primary') || preferences.readJSON('duskrain.map-graphics.v1')?.primary
  );
}

export function arenaLoadingStep(step, label) {
  const screen = document.getElementById('loading-screen');
  const steps = screen.querySelectorAll('[data-load-step]');
  steps.forEach((el, i) => el.classList.toggle('active', i === step));
  document.getElementById('load-label').textContent = label;
  document.getElementById('load-percent').textContent = (step + 1) + ' / ' + steps.length;
  document.getElementById('load-fill').style.width = ((step + 1) * 100) / steps.length + '%';
}
