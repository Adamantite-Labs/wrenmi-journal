import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import ts from 'typescript';

export interface Text {
  readonly say: string;
  readonly shows: string;
}

export interface Group {
  readonly group: string;
  readonly shows: string;
  readonly oneAtATime: readonly Text[];
}

export type Item = Text | Group;

export interface Section {
  readonly section: string;
  readonly texts?: readonly Item[];
  readonly choices?: readonly { readonly choice: string; readonly texts: readonly Item[] }[];
}

export interface Screen {
  readonly screen: string;
  readonly howToGetThere: string;
  readonly states: readonly string[];
  readonly sections: readonly Section[];
}

export interface Area {
  readonly area: string;
  readonly screens: readonly Screen[];
}

export interface Captured {
  readonly text: string;
  readonly states: readonly string[];
  readonly sources: readonly string[];
}

export interface ShotState {
  readonly id: string;
  readonly what: string;
  readonly images: readonly string[];
}

export interface Exclusion {
  readonly text: string;
  readonly why: string;
}

const HOW_TO_READ = [
  'Every piece of text in Wrenmi Journal, grouped by area, then screen, then the part of the screen it is in.',
  '“say” is the text exactly as it is now. “shows” is when, where and why it appears.',
  'Words in [square brackets] are filled in by the app: a name, a number, a date.',
  'A “group” lists text of which only one shows at a time, such as the levels of a rating.',
  '“Read out by screen readers” marks text that is not on screen but is spoken to people who use one, and usually shown on hover too.',
  'The words journal and container are used everywhere and are changed in one place; comment on them once, under “wordsUsedEverywhere”.',
  'Write comments in “editorNotes”. Pictures of each screen are in the images folder next to this file.',
];

const WORDS = [
  { say: 'journal', shows: 'Everywhere. The product’s word for one password-protected collection of entries. Also “journals”, “a journal”, “Journal”.' },
  { say: 'container', shows: 'Everywhere. The single encrypted file that holds one or more journals. Also “a container”, “Container”.' },
];

export function readAreas(dir: string): Area[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json') && name !== 'not-app-text.json')
    .sort()
    .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as Area);
}

export function readExclusions(dir: string): Exclusion[] {
  return JSON.parse(readFileSync(join(dir, 'not-app-text.json'), 'utf8')) as Exclusion[];
}

const isGroup = (item: Item): item is Group => 'oneAtATime' in item;

export function says(areas: readonly Area[]): string[] {
  const out: string[] = [];
  const add = (items: readonly Item[] | undefined): void => {
    for (const item of items ?? []) {
      if (isGroup(item)) for (const t of item.oneAtATime) out.push(t.say);
      else out.push(item.say);
    }
  };
  for (const area of areas)
    for (const screen of area.screens)
      for (const section of screen.sections) {
        add(section.texts);
        for (const choice of section.choices ?? []) add(choice.texts);
      }
  return out;
}

const norm = (text: string): string =>
  text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const fold = (text: string): string => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').toLowerCase();

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function coverer(all: readonly string[]): (text: string) => boolean {
  const plain = all.map((say) => norm(say));
  const fixed = all.map((say) => norm(say).split(/\[[^\]]*\]/));
  const patterns = fixed
    .filter((parts) => parts.length > 1 && parts.join('').replace(/[^\p{L}]/gu, '').length >= 3)
    .map((parts) => new RegExp(`^${parts.map(escape).join('.+?')}$`));
  return (text) => {
    const t = norm(text);
    return plain.some((say) => say.includes(t)) || fixed.some((parts) => parts.some((p) => p.includes(t))) || patterns.some((p) => p.test(t));
  };
}

const NUMBER = '\u0000';

function counted(node: ts.Expression): boolean {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'String';
}

export function appText(files: readonly string[]): (text: string) => boolean {
  const pieces = new Set<string>();
  const patterns: RegExp[] = [];
  const worded = (parts: readonly string[]): boolean => parts.some((p) => /\p{L}{4}/u.test(p)) && parts.some((p) => p.includes(' '));
  const pattern = (parts: readonly string[]): void => {
    if (parts.length < 2 || !worded(parts)) return;
    const body = parts.map((p, i) => (i === 0 ? '' : p.startsWith(NUMBER) ? '\\d[\\d,.]*' : '(?:(?!\\. ).)+?') + escape(fold(p.replace(NUMBER, '')))).join('');
    patterns.push(new RegExp(`^${body}$`, 's'));
  };
  const parts = (node: ts.Node): string[] => {
    if (ts.isParenthesizedExpression(node)) return parts(node.expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isTemplateExpression(node)) {
      const out = [node.head.text];
      for (const span of node.templateSpans) out.push((counted(span.expression) ? NUMBER : '') + span.literal.text);
      return out;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = parts(node.left);
      const right = parts(node.right);
      return [...left.slice(0, -1), `${left.at(-1) ?? ''}${right[0] ?? ''}`, ...right.slice(1)];
    }
    return ['', ''];
  };
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node: ts.Node): void => {
      if (ts.isJsxText(node)) {
        const text = norm(node.text);
        if (text !== '') pieces.add(text);
      } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        pieces.add(norm(node.text));
      } else if (ts.isTemplateExpression(node)) {
        pattern(parts(node));
      } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && !(ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken)) {
        const whole = parts(node);
        if (whole.length === 1) pieces.add(norm(whole[0] ?? ''));
        else pattern(whole);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return (text) => {
    const t = norm(text);
    return pieces.has(t) || patterns.some((p) => p.test(t));
  };
}

export function interfaceFiles(root: string): string[] {
  const ui = join(root, 'packages', 'ui', 'src');
  return [
    ...readdirSync(ui)
      .filter((name) => /\.tsx?$/.test(name) && !name.includes('.test.') && !name.endsWith('.d.ts') && !['fake-backend.ts', 'test-setup.ts', 'test-nav.tsx', 'password-dictionaries.ts'].includes(name))
      .map((name) => join(ui, name)),
    join(root, 'packages', 'container', 'src', 'creation-plan.ts'),
  ];
}

export function uncovered(areas: readonly Area[], captured: readonly Captured[], excluded: readonly Exclusion[], isApp: (text: string) => boolean): Captured[] {
  const covered = coverer(says(areas));
  const skip = new Set(excluded.map((e) => norm(e.text)));
  return captured.filter((c) => /\p{L}/u.test(c.text) && isApp(c.text) && !skip.has(norm(c.text)) && !covered(c.text));
}

export function buildCopyReview(areas: readonly Area[], shots: readonly ShotState[], missing: readonly Captured[], generated: string): unknown {
  const byId = new Map(shots.map((s) => [s.id, s]));
  const screenOf = new Map<string, string>();
  for (const area of areas) for (const screen of area.screens) for (const id of screen.states) screenOf.set(id, screen.screen);
  const withNotes = (items: readonly Item[] | undefined): unknown[] | undefined =>
    items?.map((item) =>
      isGroup(item)
        ? { group: item.group, shows: item.shows, oneAtATime: item.oneAtATime.map((t) => ({ say: t.say, shows: t.shows, editorNotes: '' })) }
        : { say: item.say, shows: item.shows, editorNotes: '' },
    );
  return {
    title: 'Wrenmi Journal: every piece of text, by screen',
    generated,
    howToRead: HOW_TO_READ,
    wordsUsedEverywhere: WORDS.map((w) => ({ ...w, editorNotes: '' })),
    areas: areas.map((area) => ({
      area: area.area,
      screens: area.screens.map((screen) => {
        const pictures = screen.states
          .map((id) => byId.get(id))
          .filter((s): s is ShotState => s !== undefined)
          .map((s) => ({
            of: s.what,
            light: s.images.find((i) => i.includes('--light--1440')) ?? s.images[0],
            dark: s.images.find((i) => i.includes('--dark--1440')) ?? s.images[1],
          }));
        return {
          screen: screen.screen,
          howToGetThere: screen.howToGetThere,
          ...(pictures.length > 0 ? { pictures } : { pictures: 'None: this screen cannot be reached by the automated run.' }),
          sections: screen.sections.map((section) => ({
            section: section.section,
            ...(section.texts === undefined ? {} : { texts: withNotes(section.texts) }),
            ...(section.choices === undefined ? {} : { choices: section.choices.map((c) => ({ choice: c.choice, texts: withNotes(c.texts) })) }),
          })),
        };
      }),
    })),
    notYetDescribed:
      missing.length === 0
        ? []
        : missing.map((m) => ({ say: m.text, seenOn: [...new Set(m.states.map((id) => screenOf.get(id) ?? id))], editorNotes: '' })),
  };
}
