import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['apps/desktop/src/e2e', 'apps/desktop/src/catalogue'];

const LIBRARY = new Map([
  ['cm-editor', "CodeMirror's own root, asserted to prove its constructed stylesheet applied under the CSP"],
  ['textLayer', "pdf.js's text layer, asserted absent: the isolated viewer draws none"],
  ['annotationLayer', "pdf.js's annotation layer, asserted absent for the same reason"],
  ['pdf-link', "the link layer of the PDF viewer (apps/desktop/src/pdf-viewer.ts), a page of its own outside packages/ui"],
]);

const CALL = /\b(?:locator|querySelector(?:All)?)\(\s*(['"`])((?:(?!\1).)*)\1/g;

const problems = [];
let selectors = 0;

for (const dir of DIRS) {
  for (const name of readdirSync(join(ROOT, dir))) {
    if (!/\.(ts|mts|mjs)$/.test(name)) continue;
    const file = join(dir, name);
    const lines = readFileSync(join(ROOT, file), 'utf8').split('\n');
    lines.forEach((line, i) => {
      for (const [, , selector] of line.matchAll(CALL)) {
        selectors += 1;
        const bare = selector.replace(/\[[^\]]*\]/g, '').replace(/"[^"]*"|'[^']*'/g, '');
        for (const [, cls] of bare.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) {
          if (LIBRARY.has(cls)) continue;
          problems.push(
            `${file}:${String(i + 1)} finds an element by the class .${cls} (${selector}). ` +
              'Use its role and accessible name, or a purpose-named data-testid where it has none.',
          );
        }
      }
    });
  }
}

if (selectors === 0) {
  problems.push('No locator was read at all, so this check would pass vacuously. Has the battery moved?');
}

if (problems.length > 0) {
  console.error(`verify-locators: ${String(problems.length)} locator(s) tied to the stylesheet:\n`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

console.log(
  `verify-locators: ${String(selectors)} selectors in the journeys and the catalogue, none tied to a style class.`,
);
