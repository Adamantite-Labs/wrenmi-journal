import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ui = join(here, '..', 'packages', 'ui', 'src');
const css = readFileSync(join(ui, 'styles.css'), 'utf8');

const CONTAINERS = ['.trash-entry', '.trash-book'];

const ROOTS = ['.trash-tree'];

const RENDERERS = ['TrashTree.tsx'];

const INDENTED = [
  '.tree-book',
  '.tree-entry',
  '.trash-book',
  '.trash-entry',
  '.trash-path',
  '.move-list button',
  '.delete-contents li',
];

const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(([, selector, body]) => ({
  selector: (selector ?? '').replace(/\s+/gu, ' '),
  body: body ?? '',
}));

const problems = [];

for (const container of CONTAINERS) {
  const shown = rules.some(
    (rule) =>
      rule.selector.includes(container) &&
      rule.selector.includes('.row-actions') &&
      /opacity:\s*1\s*;/u.test(rule.body),
  );
  if (!shown) {
    problems.push(
      `${container} holds a .row-actions strip and no rule makes it visible. ` +
        'The buttons will be in the DOM, pass every test, and be invisible on screen.',
    );
  }
}

for (const root of ROOTS) {
  const styled = rules.some(
    (rule) => rule.selector.includes(`${root} .trash`) && !rule.selector.includes('.danger'),
  );
  if (!styled) {
    problems.push(
      `${root} holds .trash buttons and nothing styles them. ` +
        'They will render as default browser buttons in a 320px column.',
    );
  }
}

for (const row of INDENTED) {
  const indents = rules.some(
    (rule) => rule.selector.includes(row) && /var\(--depth/u.test(rule.body),
  );
  if (!indents) {
    problems.push(
      `${row} is rendered with a --depth and no rule reads it. ` +
        'The nesting will be in the markup and flat on the screen.',
    );
  }
}

const journalColumns = [...css.matchAll(/@media[^{]*\{[\s\S]*?\n\}|\.journal\s*\{[^}]*\}/gu)]
  .map((match) => match[0])
  .flatMap((block) =>
    [...block.matchAll(/\.journal\s*\{([^}]*)\}/gu)].map((rule) => ({
      block,
      declaration: /grid-template-columns:\s*([^;]+);/u.exec(rule[1] ?? '')?.[1]?.trim(),
    })),
  )
  .filter((found) => found.declaration !== undefined);

if (journalColumns.length === 0) {
  problems.push('nothing gives .journal any columns, which cannot be right.');
}

for (const { block, declaration } of journalColumns) {
  const tracks = (declaration ?? '').replace(/\([^()]*\)/gu, '()').split(/\s+/u).filter(Boolean);
  const hidesGrip = /\.rail-grip\s*\{[^}]*display:\s*none/u.test(block);
  if (tracks.length === 3) continue;
  if (tracks.length === 1 && hidesGrip) continue;
  problems.push(
    `.journal is given ${String(tracks.length)} column track(s) by "${declaration ?? ''}" ` +
      'and it has three children: the sidebar, the drag handle and the writing. ' +
      'Give it three, or give it one and hide .rail-grip in the same block — ' +
      'otherwise the writing pane wraps underneath the sidebar.',
  );
}

const rendering = readdirSync(ui)
  .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
  .filter((file) => readFileSync(join(ui, file), 'utf8').includes('className="row-actions"'))
  .sort();

if (rendering.join(',') !== [...RENDERERS].sort().join(',')) {
  problems.push(
    `the components rendering a .row-actions strip are now [${rendering.join(', ')}], ` +
      `not [${RENDERERS.join(', ')}]. Add the new one's row class to CONTAINERS above, ` +
      'and give it a rule in styles.css, or its actions will be invisible.',
  );
}

if (problems.length > 0) {
  console.error('verify-row-styles: FAILED\n');
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    '\nMarkup that the stylesheet does not honour passes every test and fails ' +
      'the only user.',
  );
  process.exit(1);
}

console.log(
  `verify-row-styles: ${String(CONTAINERS.length)} row containers can show their actions, ` +
    `${String(ROOTS.length)} lists style them, ${String(INDENTED.length)} row kinds indent, ` +
    `and ${String(journalColumns.length)} rules give the journal its columns.`,
);
