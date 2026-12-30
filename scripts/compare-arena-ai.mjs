// Keep input files and the comparison self-contained, including on an offline machine.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';

const [before, after, output] = process.argv.slice(2);
assert.ok(before && after && output?.endsWith('.html'),
  'Usage: node scripts/compare-arena-ai.mjs before.json after.json report.html');
const files = [before, after];
const runs = await Promise.all(files.map(async file => ({
  ...JSON.parse(await readFile(file, 'utf8')), name: basename(file, '.json'),
})));
const scenario = r => [r.lane, r.kind, r.boxes, r.addAt, r.removeAt, r.track[0]];
const conditions = r => [r.seed, r.tickRate, r.maxTicks, r.order, r.objective, r.routes.map(scenario)];
assert.deepEqual(conditions(runs[0]), conditions(runs[1]), 'Benchmark settings or scenarios differ');
const template = await readFile(new URL('./arena-ai-report.html', import.meta.url), 'utf8');
const data = JSON.stringify(runs).replaceAll('<', '\\u003c');
await writeFile(output, template.replace('/*RUNS*/null', () => data));
for (const { name, routes } of runs) {
  const count = routes.filter(r => r.hit !== null).length;
  const stalled = routes.filter(r => r.stalled).length;
  const blocked = routes.reduce((sum, r) => sum + r.blockedHits, 0);
  console.log(name, { completed: count, total: routes.length, stalled, blockedHits: blocked });
}
