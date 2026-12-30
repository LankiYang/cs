import { infectionPresentation } from '../infection/presentation.js';
import { defensePresentation } from '../pve/presentation.js';
import { huntPresentation } from '../prophunt/presentation.js';

// Resolve once per match. Mode state belongs to the current round or its
// mounted HUD, never to a mutable singleton shared by successive sessions.
const presentations = new Map([
  ['infection', infectionPresentation],
  ['pve', defensePresentation],
  ['prophunt', huntPresentation],
]);

export function arenaPresentation(mode) {
  const view = presentations.get(mode);
  if (!view) throw Error('该玩法暂不支持当前客户端');
  return view;
}

export const exclusiveEvents = new Set([...presentations.values()].flatMap(p => p.events ?? []));
