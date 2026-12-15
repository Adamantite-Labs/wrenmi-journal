#!/usr/bin/env node
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { COVERAGE } from '../apps/desktop/src/catalogue/coverage.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ui = join(root, 'packages', 'ui', 'src');
const run = readFileSync(join(root, 'apps', 'desktop', 'src', 'catalogue', 'catalogue.test.ts'), 'utf8');

const ids = new Set([
  ...[...run.matchAll(/\b(?:state|menuState|dialogState|settingsDialog|catalogue\.skip)\(\s*'([a-z0-9-]+)'/g)].map((m) => m[1]),
  ...[...run.matchAll(/\['(entry-[a-z0-9-]+)',/g)].map((m) => m[1]),
  ...[...run.matchAll(/:\s*'(settings-[a-z0-9-]+)',/g)].map((m) => m[1]),
]);

const MARKERS = /role="(?:dialog|alertdialog|menu)"|<Toast\b|className="scrim"/;

const files = readdirSync(ui).filter((name) => name.endsWith('.tsx') && !name.includes('.test.'));
const problems = [];
for (const file of files) {
  const entry = COVERAGE[file];
  if (entry === undefined) {
    problems.push(`${file} is not classified in coverage.mjs: list the catalogue states that show it, or say what it is part of`);
    continue;
  }
  if ('part' in entry) {
    if (MARKERS.test(readFileSync(join(ui, file), 'utf8'))) {
      problems.push(`${file} draws a dialog, a menu, a toast or a scrim, so it needs states of its own, not "part"`);
    }
    if (typeof entry.part !== 'string' || entry.part.trim() === '') problems.push(`${file} is a part of nothing said`);
    continue;
  }
  if (!Array.isArray(entry.states) || entry.states.length === 0) {
    problems.push(`${file} lists no states`);
    continue;
  }
  for (const id of entry.states) {
    if (!ids.has(id)) problems.push(`${file} names the state "${id}", which catalogue.test.ts does not capture or list`);
  }
}
for (const file of Object.keys(COVERAGE)) {
  if (!files.includes(file)) problems.push(`coverage.mjs classifies ${file}, which is not in packages/ui/src`);
}

if (problems.length > 0) {
  console.error(`verify-catalogue: ${String(problems.length)} problem(s):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`verify-catalogue: ${String(files.length)} component files classified; ${String(ids.size)} states in the run.`);
