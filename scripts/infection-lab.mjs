// Bundle the actual round and its dependencies, without relying on import syntax.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const [out] = process.argv.slice(2);
if (!out || !out.endsWith('.html')) throw Error('Specify an output .html path');
const entry = fileURLToPath(new URL('../server/infection-round.js', import.meta.url));
const bundles = await build({
  configFile: false, publicDir: false, logLevel: 'error',
  build: {
    write: false, target: 'es2020',
    lib: { entry, formats: ['iife'], name: 'roundLab' },
  },
});
const output = [bundles].flat().flatMap(bundle => bundle.output);
if (output.length !== 1 || output[0].type !== 'chunk' || output[0].imports.length || output[0].dynamicImports.length)
  throw Error('Expected one self-contained round module');
const script = output[0].code.replace(/<\/script/gi, '<\\/script');
const template = readFileSync(new URL('infection-lab.html', import.meta.url), 'utf8');
writeFileSync(out, template.replace('/* RULES */', () =>
  script + '\nconst { createInfectionRound, infectionRoles, infectionRules } = roundLab;'
));
