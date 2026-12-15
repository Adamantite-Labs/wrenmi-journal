import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UI = join(ROOT, 'packages', 'ui', 'src');

const SKIPPED = /\.test\.|^terms\.ts$|^recovery-card\.ts$|^fake-backend\.ts$|^password-dictionaries\.ts$|^test-/u;

const WORD = /(?<!system )\b(?:[aA] )?(?:journals?|Journals?|containers?|Containers?)\b/u;
const VAULT = /(?<!\bObsidian )\bvaults?\b/iu;
const DEFECTS = /\bjournal (?:file|container)\b/iu;

const SHOWN_ATTRIBUTES = new Set([
  'aria-label',
  'aria-description',
  'aria-valuetext',
  'title',
  'placeholder',
  'alt',
  'label',
  'summary',
  'detail',
  'hint',
  'heading',
  'description',
]);

const MACHINE_CALLS =
  /^(?:call|querySelector|querySelectorAll|require|import|getElementById|addEventListener|removeEventListener|setFailed|ascii)$/u;

function readTerms() {
  const source = readFileSync(join(UI, 'terms.ts'), 'utf8');
  const file = ts.createSourceFile('terms.ts', source, ts.ScriptTarget.Latest, true);
  const terms = {};
  const visit = (node) => {
    if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.initializer)) {
      terms[node.name.getText()] = node.initializer.text;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return terms;
}

function shown(node) {
  if (ts.isJsxText(node)) return /\S/u.test(node.text);
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isLiteralTypeNode(parent)) {
    return false;
  }
  if ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name === node) {
    return false;
  }
  if (ts.isJsxAttribute(parent)) return SHOWN_ATTRIBUTES.has(parent.name.getText());
  let owner = parent;
  while (
    owner &&
    (ts.isTemplateSpan(owner) ||
      ts.isTemplateExpression(owner) ||
      ts.isBinaryExpression(owner) ||
      ts.isParenthesizedExpression(owner))
  ) {
    owner = owner.parent;
  }
  if (owner && (ts.isCallExpression(owner) || ts.isNewExpression(owner))) {
    const callee = owner.expression.getText();
    if (MACHINE_CALLS.test(callee.split('.').pop() ?? '') || /Error$/u.test(callee) || /^console\./u.test(callee)) {
      return false;
    }
  }
  const text = node.text;
  return /\s/u.test(text.trim()) || /^[A-Z][a-z]+$/u.test(text);
}

const isLiteral = (node) =>
  ts.isStringLiteral(node) ||
  ts.isNoSubstitutionTemplateLiteral(node) ||
  ts.isTemplateHead(node) ||
  ts.isTemplateMiddle(node) ||
  ts.isTemplateTail(node) ||
  ts.isJsxText(node);

const terms = readTerms();
const APP_NAME = new RegExp(`\\b(?:${terms.App}|${terms.Name})\\b`, 'u');
const problems = [];
let scanned = 0;

for (const name of readdirSync(UI).filter((file) => /\.tsx?$/u.test(file) && !SKIPPED.test(file))) {
  const source = readFileSync(join(UI, name), 'utf8');
  const kind = name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, kind);
  const at = (node) => `${name}:${String(file.getLineAndCharacterOfPosition(node.getStart()).line + 1)}`;

  const visit = (node) => {
    if (isLiteral(node) && shown(node)) {
      scanned++;
      const text = node.text.replace(/\s+/gu, ' ').trim();
      const spelled = WORD.exec(text);
      if (spelled) {
        problems.push(`${at(node)} spells out “${spelled[0]}” — use T from terms.ts: “${text.slice(0, 80)}”`);
      }
      const named = APP_NAME.exec(text);
      if (named) {
        problems.push(`${at(node)} spells out the app's name “${named[0]}” — use T.App: “${text.slice(0, 80)}”`);
      }
      if (VAULT.test(text)) {
        problems.push(`${at(node)} says “vault”, the internal name: “${text.slice(0, 80)}”`);
      }
    }
    if (ts.isTemplateExpression(node) || ts.isJsxElement(node)) {
      const assembled = node
        .getText()
        .replace(/\$?\{T\.(\w+)\}/gu, (_, key) => terms[key] ?? key)
        .replace(/\s+/gu, ' ');
      const hit = DEFECTS.exec(assembled);
      if (hit && !problems.some((p) => p.startsWith(at(node)))) {
        problems.push(`${at(node)} says “${hit[0]}” — the file is the container, never the journal`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}

const main = readFileSync(join(ROOT, 'apps', 'desktop', 'src', 'main.ts'), 'utf8');
const titles = [...main.matchAll(/title:\s*'([^']*)'/gu)].map((match) => match[1] ?? '');
const known = new RegExp(
  `\\b(?:${[terms.container, terms.journal].map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|')})s?\\b`,
  'iu',
);
const eitherEver = /\b(?:container|journal|vault)s?\b/iu;
for (const title of titles) {
  if (eitherEver.test(title) && !known.test(title)) {
    problems.push(
      `apps/desktop/src/main.ts: dialog title “${title}” does not use terms.ts's words ` +
        `(“${terms.container}”, “${terms.journal}”)`,
    );
  }
}

const common = readFileSync(join(ROOT, 'packages', 'api-contract', 'src', 'common.ts'), 'utf8');
const appName = /export const APP_NAME = '([^']*)'/u.exec(common)?.[1];
const anAppName = /export const AN_APP_NAME = '([^']*)'/u.exec(common)?.[1];
if (appName !== terms.App || anAppName !== terms.aApp) {
  problems.push(`packages/api-contract/src/common.ts: APP_NAME/AN_APP_NAME “${String(appName)}”/“${String(anAppName)}” do not match T.App/T.aApp`);
}
const hardening = readFileSync(join(ROOT, 'apps', 'desktop', 'src', 'hardening.ts'), 'utf8');
const windowTitle = /export const WINDOW_TITLE = '([^']*)'/u.exec(hardening)?.[1];
if (windowTitle !== terms.App) {
  problems.push(`apps/desktop/src/hardening.ts: WINDOW_TITLE “${String(windowTitle)}” is not T.App “${terms.App}”`);
}
for (const [index, line] of main.split('\n').entries()) {
  if (/^\s*(?:\*|\/\/|\/\*)/u.test(line)) continue;
  const named = new RegExp(`'[^']*\\b(?:${terms.App}|${terms.Name})\\b[^']*'`, 'u').exec(line);
  if (named) problems.push(`apps/desktop/src/main.ts:${String(index + 1)} spells out the app's name — use WINDOW_TITLE: ${named[0]}`);
}

if (problems.length > 0) {
  console.error('verify-terms: FAILED\n');
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    '\nThe container is the file; a journal is what one password opens. Both words come ' +
      'from packages/ui/src/terms.ts so the distinction is made once and a rename is one edit.',
  );
  process.exit(1);
}

console.log(
  `verify-terms: ${String(scanned)} on-screen strings take “${terms.container}” and ` +
    `“${terms.journal}” from terms.ts; ${String(titles.length)} dialog titles agree.`,
);
