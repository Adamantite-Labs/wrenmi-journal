/* global window, atob, Blob -- the evaluated callbacks run in the page, not in Node */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import ts from 'typescript';
import { chromium } from 'playwright-core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const folder = args.find((a) => !a.startsWith('--'));
const jsonAt = args.indexOf('--json');
const jsonOut = jsonAt === -1 ? undefined : args[jsonAt + 1];
if (folder === undefined) {
  console.error('usage: npm run measure:photos -- <folder of photos> [--json <out.json>]');
  process.exit(2);
}

const { QUALITY_PRESETS } = await import(pathToFileURL(join(root, 'packages/api-contract/dist/index.js')).href);
const { capacityFor, regionForContainerSize } = await import(
  pathToFileURL(join(root, 'packages/container/dist/index.js')).href
);

const PHOTO = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif']);
const photos = readdirSync(folder)
  .filter((name) => PHOTO.has(extname(name).toLowerCase()))
  .sort()
  .map((name) => join(folder, name));
if (photos.length === 0) {
  console.error(`no photographs in ${folder}`);
  process.exit(2);
}

const source = readFileSync(join(root, 'packages/ui/src/optimise.ts'), 'utf8');
const module = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome' });
const page = await browser.newPage();
await page.goto('about:blank');
await page.addScriptTag({
  type: 'module',
  content: `${module}\nwindow.__optimise = optimiseImage;`,
});
await page.waitForFunction(() => typeof window.__optimise === 'function');

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heif' };
const presets = Object.entries(QUALITY_PRESETS);
const rows = [];
for (const path of photos) {
  const bytes = readFileSync(path);
  const row = { name: path.slice(folder.length + 1), original: bytes.length, stored: {} };
  for (const [name, preset] of presets) {
    row.stored[name] = await page.evaluate(
      async ({ base64, type, quality, maxEdge }) => {
        const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const blob = new Blob([raw], { type });
        const out = await window.__optimise(blob, { quality, maxEdge });
        return typeof out === 'string' ? raw.length : out.bytes.length;
      },
      { base64: bytes.toString('base64'), type: MIME[extname(path).toLowerCase()], quality: preset.quality, maxEdge: preset.maxEdge },
    );
  }
  rows.push(row);
  process.stdout.write('.');
}
process.stdout.write('\n');
await browser.close();

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const mean = (values) => values.reduce((t, v) => t + v, 0) / values.length;
const kb = (n) => `${(n / 1024).toFixed(0)} KiB`;

const summary = {
  photos: rows.length,
  original: { median: median(rows.map((r) => r.original)), mean: mean(rows.map((r) => r.original)) },
  presets: Object.fromEntries(
    presets.map(([name]) => {
      const stored = rows.map((r) => r.stored[name]);
      const saving = rows.map((r) => 1 - r.stored[name] / r.original);
      return [name, { median: median(stored), mean: mean(stored), medianSaving: median(saving) }];
    }),
  ),
};

console.log(`\n${String(rows.length)} photographs, originals: median ${kb(summary.original.median)}, mean ${kb(summary.original.mean)}`);
for (const [name, s] of Object.entries(summary.presets)) {
  console.log(`  ${name.padEnd(8)} stored median ${kb(s.median).padStart(9)}, mean ${kb(s.mean).padStart(9)}, median saving ${(s.medianSaving * 100).toFixed(0)} %`);
}
console.log('\nPhotographs per journal (mean stored size, three slots):');
for (const mb of [100, 500, 4096]) {
  const usable = capacityFor(regionForContainerSize(mb * 1024 * 1024)).usableBytes;
  const cells = [`originals ${Math.floor(usable / summary.original.mean)}`];
  for (const [name, s] of Object.entries(summary.presets)) cells.push(`${name} ${Math.floor(usable / s.mean)}`);
  console.log(`  ${String(mb).padStart(4)} MB: ${cells.join(', ')}`);
}
if (jsonOut !== undefined) writeFileSync(jsonOut, `${JSON.stringify({ summary, rows }, null, 2)}\n`);
