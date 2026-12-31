// Only imported in the temporary worker tree built by build.mjs.
import { createAntiCheat as createCandidate } from './candidate-ac.js';
import { computeSideVisibleEnemies as compute } from './candidate-sight.js';
import { computeSideVisibleEnemies as serve } from './visibility-culling.js';
import { windowCounters } from './window.mjs';
import { comparePolicy } from './compare.mjs';
import { createSightProbe } from './sight.mjs';

const counters = windowCounters();
const check = createSightProbe({ compute, count: counters.count });
export const closeObservation = counters.stop;

export function compare(live) {
  try {
    return comparePolicy({ live, createCandidate, ...counters });
  } catch {
    counters.fail();
    return live;
  }
}

export function computeSideVisibleEnemies(room, side, now) {
  const served = serve(room, side, now);
  if (counters.active()) {
    try { check(room, side, now, served); } catch { counters.fail(); }
  }
  return served;
}
