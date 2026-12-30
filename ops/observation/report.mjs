// Input: journalctl -q -u <gateway> --since <start> -o cat --no-pager.
// Accept only the known numeric counters. Never echo arbitrary journal lines.
import { createInterface } from 'node:readline';
const totals = Object.fromEntries([
  'workers', 'sessions', 'verified', 'defuse', 'deathmatch', 'infection', 'inputs', 'shots',
  'liveRejects', 'candidateRejects', 'rejectDiff', 'rateChecks', 'rateDiff', 'rewindChecks',
  'rewindDiff', 'signals', 'reviewOnly', 'liveActions', 'wouldAccount', 'wouldSession',
  'syncKicks', 'ended', 'both', 'liveOnly', 'candidateOnly', 'neither', 'sightRooms',
  'sightFrames', 'sightEnemies', 'sightShown', 'sightHidden', 'sightShownClear',
  'sightHiddenClear', 'sightUnchecked', 'sightUs', 'importErrors', 'errors',
].map(k => [k, 0]));
const prefix = 'CS2-OBS-V2 ';
let reports = 0, malformed = 0;
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.startsWith(prefix)) continue;
  try {
    const metrics = Object.entries(JSON.parse(line.slice(prefix.length)));
    if (!metrics.length || !metrics.every(([key, n]) =>
      Object.hasOwn(totals, key) && Number.isSafeInteger(n) && n >= 0)) throw Error('Bad counters');
    for (const [key, n] of metrics) totals[key] += n;
    reports++;
  } catch { malformed++; }
}
console.log(JSON.stringify({
  reports, malformed, ...totals,
  meanUsPerSide: totals.sightFrames ? Math.round(totals.sightUs / totals.sightFrames) : null,
}, null, 2));
if (malformed || totals.errors || totals.importErrors) process.exitCode = 1;
