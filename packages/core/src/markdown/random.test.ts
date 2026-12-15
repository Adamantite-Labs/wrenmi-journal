import { describe, expect, it } from 'vitest';

import {
  nodesEqual,
  normaliseDocument,
  parseMarkdown,
  serializeMarkdown,
  skeleton,
  type Block,
  type Doc,
  type InlineNode,
  type Mark,
} from './index.js';

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TOKENS = [
  'a', 'b', 'word', 'two words', 'é', '日本', '😀', ' ', ' ', '  ', '\t', '\n', '\n', '\n\n', '\n\n\n',
  '*', '**', '***', '_', '__', '~', '~~', '=', '==', '`', '``', '```', '~~~', '\\', '\\*', '\\\n',
  '[', ']', '(', ')', '[[', ']]', '![', '](', '<', '>', '<u>', '</u>', '<br>', '<b>', '&amp;', '&',
  '#', '# ', '## ', '- ', '* ', '+ ', '1. ', '2) ', '- [ ] ', '- [x] ', '> ', '> [!note] ', '|', ' | ',
  '---', '===', '$', '$$', '%%', '^', '[^1]', ':', '"', "'", '!',
  'https://x.example', '<https://x.example>', '[t](https://x.example)', '[[Page]]', '![a](wrenmi:0123456789abcdef0123456789abcdef)',
  '    ', '  - ', '\n- ', '\n1. ', '\n> ', '\n```\n', '\n| a | b |\n| --- | --- |\n| 1 | 2 |\n',
];

function snippet(next: () => number): string {
  const length = 1 + Math.floor(next() * 24);
  let out = '';
  for (let i = 0; i < length; i += 1) out += TOKENS[Math.floor(next() * TOKENS.length)] as string;
  return out;
}

const CASES = 3_000;

describe('random Markdown', () => {
  const next = random(0x5eed);
  const failures: string[] = [];

  it(`keeps every character, reads back the same, and settles (${CASES} snippets)`, () => {
    for (let n = 0; n < CASES; n += 1) {
      const md = snippet(next);
      const first = parseMarkdown(md);
      if (first.frontMatter !== null) continue;
      const written = serializeMarkdown(first.doc);
      const second = parseMarkdown(written);
      const rewritten = serializeMarkdown(second.doc);

      const problems: string[] = [];
      if (skeleton(md) !== skeleton(written)) problems.push('lost characters');
      if (JSON.stringify(second.doc) !== JSON.stringify(first.doc)) problems.push('read back differently');
      if (rewritten !== written) problems.push('not a fixed point');
      if (problems.length > 0) failures.push(`${problems.join(', ')}: ${JSON.stringify(md)} → ${JSON.stringify(written)}`);
    }
    expect(failures.slice(0, 10)).toEqual([]);
  });
});

const WORDS = ['a', 'word', 'Two words', '2 * 3', 'snake_case', '#tag', 'C:\\dir', '[x]', '(y)', '<z>', 'a & b', '$5', '"q"', '…', '😀', '-', '1.', '|', '`', '*', '_', '~~', '=='];
const MARK_SETS: Mark[][] = [
  [],
  [],
  [{ type: 'bold' }],
  [{ type: 'italic' }],
  [{ type: 'bold' }, { type: 'italic' }],
  [{ type: 'strike' }],
  [{ type: 'highlight' }],
  [{ type: 'underline' }],
  [{ type: 'code' }],
  [{ type: 'link', attrs: { href: 'https://x.example/p', title: null } }],
  [{ type: 'link', attrs: { href: 'https://x.example/q', title: 'T' } }, { type: 'bold' }],
];

function inlineContent(next: () => number, breaks: boolean): InlineNode[] {
  const out: InlineNode[] = [];
  const length = Math.floor(next() * 6);
  for (let i = 0; i < length; i += 1) {
    const roll = next();
    if (breaks && roll < 0.08) {
      out.push({ type: 'hardBreak' });
    } else if (roll < 0.12) {
      out.push({ type: 'attachmentImage', attrs: { blobId: '0123456789abcdef0123456789abcdef', alt: next() < 0.5 ? null : 'alt', width: next() < 0.5 ? null : 200 } });
    } else if (roll < 0.15) {
      out.push({ type: 'wikiLink', attrs: { target: 'Page', heading: null, label: null } });
    } else {
      const text = WORDS[Math.floor(next() * WORDS.length)] as string;
      const marks = MARK_SETS[Math.floor(next() * MARK_SETS.length)] as Mark[];
      out.push(marks.length === 0 ? { type: 'text', text } : { type: 'text', text, marks });
      if (next() < 0.5) out.push({ type: 'text', text: ' ' });
    }
  }
  return out;
}

function blocks(next: () => number, depth: number): Block[] {
  const out: Block[] = [];
  const length = 1 + Math.floor(next() * 4);
  for (let i = 0; i < length; i += 1) {
    const roll = next();
    const paragraph = (): Block => ({ type: 'paragraph', content: inlineContent(next, true) });
    if (roll < 0.35 || depth > 2) out.push(paragraph());
    else if (roll < 0.45) out.push({ type: 'heading', attrs: { level: (1 + Math.floor(next() * 6)) as 1 }, content: inlineContent(next, false) });
    else if (roll < 0.55) out.push({ type: 'blockquote', content: blocks(next, depth + 1) });
    else if (roll < 0.65) out.push({ type: 'bulletList', content: [1, 2].map(() => ({ type: 'listItem' as const, content: [paragraph(), ...(next() < 0.3 ? blocks(next, depth + 1) : [])] })) });
    else if (roll < 0.72) out.push({ type: 'orderedList', attrs: { start: 1 + Math.floor(next() * 3) }, content: [1, 2].map(() => ({ type: 'listItem' as const, content: [paragraph()] })) });
    else if (roll < 0.78) out.push({ type: 'taskList', content: [true, false].map((checked) => ({ type: 'taskItem' as const, attrs: { checked }, content: [paragraph()] })) });
    else if (roll < 0.84) out.push({ type: 'codeBlock', attrs: { language: next() < 0.5 ? null : 'js' }, text: WORDS.slice(0, Math.floor(next() * 5)).join('\n') });
    else if (roll < 0.88) out.push({ type: 'horizontalRule' });
    else if (roll < 0.93) out.push({ type: 'callout', attrs: { kind: 'note', title: next() < 0.5 ? null : 'Title', fold: null }, content: blocks(next, depth + 1) });
    else out.push({
      type: 'table',
      content: [0, 1].map((r) => ({
        type: 'tableRow' as const,
        content: [0, 1].map(() => ({ type: r === 0 ? ('tableHeader' as const) : ('tableCell' as const), attrs: { align: null }, content: [{ type: 'paragraph' as const, content: inlineContent(next, true) }] as const })),
      })),
    });
  }
  return out;
}

describe('random documents', () => {
  const next = random(0xd0c);
  it(`keep their words and settle after one trip (${CASES / 3} documents)`, () => {
    const failures: string[] = [];
    for (let n = 0; n < CASES / 3; n += 1) {
      const doc: Doc = { type: 'doc', content: blocks(next, 0) };
      const written = serializeMarkdown(doc);
      const back = parseMarkdown(written);
      const rewritten = serializeMarkdown(back.doc);
      const problems: string[] = [];
      if (Object.keys(back.report.kept).length > 0) problems.push(`kept ${JSON.stringify(back.report.kept)}`);
      if (rewritten !== written) problems.push('not a fixed point');
      if (skeleton(written) !== skeleton(rewritten)) problems.push('lost words');
      if (problems.length > 0) failures.push(`${problems.join(', ')}: ${JSON.stringify(written)}`);
    }
    expect(failures.slice(0, 10)).toEqual([]);
  });

  it('come back identical, apart from the listed normalisations', () => {
    const differ: string[] = [];
    const fresh = random(0xd0c);
    for (let n = 0; n < CASES / 3; n += 1) {
      const doc: Doc = { type: 'doc', content: blocks(fresh, 0) };
      const back = parseMarkdown(serializeMarkdown(doc)).doc;
      if (!nodesEqual(back, normaliseDocument(doc))) differ.push(serializeMarkdown(doc));
    }
    expect(differ.slice(0, 10)).toEqual([]);
  });
});
