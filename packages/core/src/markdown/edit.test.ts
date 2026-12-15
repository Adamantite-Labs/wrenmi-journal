import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { bodyFragment, documentFrom, encodeState, mergeStates, newDocument, type DocumentState } from '../crdt/document.js';

import { documentOf, markdownToState, parseMarkdown, serializeMarkdown, skeleton, stateToMarkdown, withMarkdownOf } from './index.js';

function identities(state: DocumentState): string[] {
  return bodyFragment(documentFrom(state))
    .toArray()
    .map((child) => {
      const id = (child as Y.XmlElement)._item?.id;
      return id === undefined ? '?' : `${id.client}:${id.clock}`;
    });
}

const markdownOf = (state: DocumentState): string => stateToMarkdown(state).markdown;

const NOTE = ['# Lisbon', '', 'The first paragraph.', '', '- one', '- two', '', 'The last paragraph.', ''].join('\n');

describe('withMarkdownOf', () => {
  it('writes nothing when the text is the entry as written', () => {
    const { state } = markdownToState(NOTE);
    const edit = withMarkdownOf(state, markdownOf(state));
    expect(edit.changed).toBe(false);
    expect(edit.state).toBe(state);
  });

  it('writes nothing for a change only the listed normalisations make', () => {
    const { state } = markdownToState(NOTE);
    const restyled = NOTE.replace('- one\n- two', '* one\n* two').replace('The last paragraph.', 'The last paragraph.   ');
    expect(withMarkdownOf(state, restyled).changed).toBe(false);
  });

  it('replaces only the block that changed', () => {
    const { state } = markdownToState(NOTE);
    const before = identities(state);
    const edit = withMarkdownOf(state, NOTE.replace('The first paragraph.', 'The first paragraph, edited.'));
    expect(edit).toMatchObject({ changed: true, removed: 1, inserted: 1 });
    const after = identities(edit.state);
    expect(after).toHaveLength(before.length);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after.slice(2)).toEqual(before.slice(2));
    expect(markdownOf(edit.state)).toContain('The first paragraph, edited.');
  });

  it('inserts and removes where the text says, keeping every other block', () => {
    const { state } = markdownToState(NOTE);
    const before = identities(state);
    const edited = ['A new opening line.', '', '# Lisbon', '', '- one', '- two', '', 'The last paragraph.', ''].join('\n');
    const edit = withMarkdownOf(state, edited);
    expect(edit).toMatchObject({ changed: true, removed: 1, inserted: 1 });
    const after = identities(edit.state);
    expect(after.slice(1)).toEqual([before[0], before[2], before[3]]);
    expect(markdownOf(edit.state)).toBe(edited);
  });

  it('an edit here and an edit on another device to a different block both survive the merge', () => {
    const { state: base } = markdownToState(NOTE);
    const here = withMarkdownOf(base, NOTE.replace('The first paragraph.', 'Edited here.')).state;

    const there = documentFrom(base);
    const last = bodyFragment(there).get(3) as Y.XmlElement;
    (last.get(0) as Y.XmlText).insert(0, 'Edited there. ');
    const merged = mergeStates(here, encodeState(there));

    const text = markdownOf(merged);
    expect(text).toContain('Edited here.');
    expect(text).toContain('Edited there. The last paragraph.');
    expect(text).not.toContain('The first paragraph.');
    expect(text.match(/Lisbon/g)).toHaveLength(1);
  });

  it('leaves a kept-as-written block and an element it has no name for exactly as they were', () => {
    const { state } = markdownToState(['<div>raw html</div>', '', 'Text.', ''].join('\n'));
    const doc = documentFrom(state);
    const strange = new Y.XmlElement('mention');
    strange.insert(0, [new Y.XmlText('@someone')]);
    bodyFragment(doc).push([strange]);
    const withStrange = encodeState(doc);
    const before = identities(withStrange);

    const text = markdownOf(withStrange);
    expect(text).toContain('@someone');
    const edit = withMarkdownOf(withStrange, text.replace('Text.', 'Different text.'));
    const after = identities(edit.state);
    expect(after[0]).toBe(before[0]);
    expect(after[2]).toBe(before[2]);
    expect((bodyFragment(documentFrom(edit.state)).get(2) as Y.XmlElement).nodeName).toBe('mention');
  });

  it("leaves the editor's empty last line where it is", () => {
    const doc = newDocument();
    const fragment = bodyFragment(doc);
    fragment.push([new Y.XmlElement('paragraph'), new Y.XmlElement('paragraph')]);
    (fragment.get(0) as Y.XmlElement).insert(0, [new Y.XmlText('Only line.')]);
    const state = encodeState(doc);
    const before = identities(state);

    const edit = withMarkdownOf(state, 'Only line.\n\nA second.\n');
    const after = identities(edit.state);
    expect(after[0]).toBe(before[0]);
    expect(after[2]).toBe(before[1]);
    expect(edit.inserted).toBe(1);
    expect(edit.removed).toBe(0);
  });

  it('does not take front matter out of the text: what was typed stays in the entry', () => {
    const { state } = markdownToState('Body.\n');
    const typed = '---\ntitle: Not a title\n---\n\nBody.\n';
    const edit = withMarkdownOf(state, typed);
    expect(skeleton(markdownOf(edit.state))).toBe(skeleton(typed));
    expect(markdownOf(edit.state)).toContain('title: Not a title');
  });

  it('empties an entry, and fills an empty one', () => {
    const { state } = markdownToState(NOTE);
    const emptied = withMarkdownOf(state, '');
    expect(emptied.changed).toBe(true);
    expect(markdownOf(emptied.state)).toBe('');
    const filled = withMarkdownOf(emptied.state, NOTE);
    expect(markdownOf(filled.state)).toBe(NOTE);
  });
});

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

const BLOCKS = [
  'A paragraph.', 'Another one, with **bold** and *italic*.', '# Heading', '## Smaller', '- a\n- b', '1. one\n2. two',
  '- [ ] task\n- [x] done', '> quoted', '> [!note] Title\n> inside', '```js\ncode()\n```', '---', '| a | b |\n| --- | --- |\n| 1 | 2 |',
  '<div>html</div>', '$$\nx^2\n$$', 'line one\nline two', '![](wrenmi:0123456789abcdef0123456789abcdef)', '[[Page]]', '==marked==',
  'Text with a footnote[^1].', '[^1]: The note.', '',
];

function note(next: () => number): string[] {
  const length = Math.floor(next() * 9);
  return Array.from({ length }, () => BLOCKS[Math.floor(next() * BLOCKS.length)] as string);
}

function edited(blocks: readonly string[], next: () => number): string[] {
  const out = [...blocks];
  const edits = 1 + Math.floor(next() * 3);
  for (let k = 0; k < edits; k += 1) {
    const at = Math.floor(next() * (out.length + 1));
    const choice = next();
    if (choice < 0.35 || out.length === 0) out.splice(at, 0, BLOCKS[Math.floor(next() * BLOCKS.length)] as string);
    else if (choice < 0.65) out.splice(Math.min(at, out.length - 1), 1);
    else out[Math.min(at, out.length - 1)] = `${out[Math.min(at, out.length - 1)] ?? ''} changed`;
  }
  return out;
}

const join = (blocks: readonly string[]): string => (blocks.length === 0 ? '' : `${blocks.join('\n\n')}\n`);

describe('withMarkdownOf on random notes', () => {
  const CASES = 1_000;
  it(`keeps every character, settles, and never touches what matched (${CASES} edits)`, () => {
    const next = random(0xed17);
    const failures: string[] = [];
    for (let n = 0; n < CASES; n += 1) {
      const base = join(note(next));
      const text = join(edited(base === '' ? [] : base.replace(/\n$/, '').split('\n\n'), next));
      if (parseMarkdown(text).frontMatter !== null || parseMarkdown(base).frontMatter !== null) continue;
      const { state } = markdownToState(base);
      const edit = withMarkdownOf(state, text);
      const result = markdownOf(edit.state);
      const problems: string[] = [];
      if (skeleton(result) !== skeleton(text)) problems.push('characters differ');
      if (withMarkdownOf(edit.state, text).changed) problems.push('applying it again changed something');
      if (withMarkdownOf(edit.state, result).changed) problems.push('its own text changed something');
      const original = identities(state);
      const kept = original.length - edit.removed;
      const survivors = identities(edit.state).filter((id) => original.includes(id)).length;
      if (survivors !== kept) problems.push(`${survivors} elements survived, ${kept} expected`);
      if (problems.length > 0) failures.push(`${problems.join(', ')}: ${JSON.stringify(base)} → ${JSON.stringify(text)}`);
    }
    expect(failures.slice(0, 5)).toEqual([]);
  });

  it('agrees with reading the text afresh, block for block, where nothing was kept by its source', () => {
    const next = random(0xb10c);
    for (let n = 0; n < 500; n += 1) {
      const base = join(note(next).filter((b) => !b.startsWith('<') && !b.includes('$$') && !b.includes('[^')));
      const text = join(edited(base === '' ? [] : base.replace(/\n$/, '').split('\n\n'), next).filter((b) => !b.startsWith('<') && !b.includes('$$') && !b.includes('[^')));
      if (parseMarkdown(text).frontMatter !== null) continue;
      const result = documentOf(documentFrom(withMarkdownOf(markdownToState(base).state, text).state)).doc;
      expect(serializeMarkdown(result)).toBe(serializeMarkdown(parseMarkdown(text).doc));
    }
  });
});
