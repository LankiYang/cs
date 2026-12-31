import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Source-only checkouts can still exercise the rules and procedural props.
// With an installed or explicitly selected map set, missing files must fail.
export const dustTests = process.env.PERF_MAP_ROOT || existsSync(resolve('artifacts/performance-maps/maps-v1/de_dust2'))
  ? {} : { skip: 'Install the optional Perf.8 maps with npm run setup:maps' };
