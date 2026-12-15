#!/usr/bin/env node

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOpenApiDocument } from '../packages/api-contract/dist/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = join(ROOT, 'packages', 'api-contract', 'openapi.json');
const CHECK = process.argv.includes('--check');

const generated = `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`;

const normalise = (text) => text.replace(/\r\n/g, '\n');

if (!CHECK) {
  writeFileSync(TARGET, generated);
  console.log(`wrote ${TARGET}`);
  process.exit(0);
}

if (!existsSync(TARGET)) {
  console.error('openapi.json is missing. Run: npm run openapi');
  process.exit(1);
}

if (normalise(readFileSync(TARGET, 'utf8')) !== normalise(generated)) {
  console.error(
    'openapi.json is out of date with the Zod schemas.\n' +
      'The schemas are the source of truth — run `npm run openapi` and commit the result.',
  );
  process.exit(1);
}

console.log('openapi.json is in sync with the schemas.');
