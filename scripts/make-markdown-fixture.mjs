#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { markdown } = await import(join(ROOT, 'packages', 'core', 'dist', 'index.js'));

const source = readFileSync(join(ROOT, 'fixtures', 'markdown', 'kitchen-sink.md'), 'utf8');
const { state, report } = markdown.markdownToState(source, { footnotes: true, noteId: (label) => label.padStart(12, '0') }, 0);

const out = {
  note: 'Written by scripts/make-markdown-fixture.mjs from kitchen-sink.md. Do not edit by hand.',
  state: Buffer.from(state).toString('base64'),
  report,
};
writeFileSync(join(ROOT, 'fixtures', 'markdown', 'kitchen-sink.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(`kitchen-sink.json: ${report.blocks} blocks, kept ${JSON.stringify(report.kept)}`);
