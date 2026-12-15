#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { appText, buildCopyReview, interfaceFiles, readAreas, readExclusions, uncovered } from '../apps/desktop/src/catalogue/copy-review.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build', 'screen-catalogue');
const copy = join(root, 'apps', 'desktop', 'src', 'catalogue', 'copy');

if (!existsSync(join(out, 'strings.json'))) {
  console.error('copy-review: no catalogue in build/screen-catalogue; run npm run catalogue first');
  process.exit(1);
}

const areas = readAreas(copy);
const captured = JSON.parse(readFileSync(join(out, 'strings.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
const missing = uncovered(areas, captured, readExclusions(copy), appText(interfaceFiles(root)));

writeFileSync(join(out, 'copy-review.json'), `${JSON.stringify(buildCopyReview(areas, manifest.states, missing, new Date().toISOString()), null, 2)}\n`);
console.log(`copy-review: build/screen-catalogue/copy-review.json written`);
if (missing.length > 0) {
  console.error(`copy-review: ${missing.length} captured strings are in no description:`);
  for (const m of missing) console.error(`  ${JSON.stringify(m.text)}  (${m.states.slice(0, 3).join(', ')}${m.states.length > 3 ? ', …' : ''})`);
  process.exit(1);
}
