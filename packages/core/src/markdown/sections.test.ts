import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { bodyFragment, documentFrom } from '../crdt/document.js';

import {
  markdownToState,
  parseMarkdown,
  sectionsOf,
  serializeMarkdown,
  stateToMarkdown,
  withAnchoredSections,
  withMarkdownOf,
  type InlineNode,
} from './index.js';

let seed = 7;
const random = (n: number): Uint8Array =>
  Uint8Array.from({ length: n }, () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed & 0xff;
  });
const id = 'fedcba9876543210fedcba9876543210';
const NOTE = ['# Lisbon', '', 'First.', '', '## Day 2', '', 'Second.', '', '> ## Inside a quote', ''].join('\n');

function anchorsIn(state: Uint8Array): (string | null)[] {
  const out: (string | null)[] = [];
  const walk = (node: Y.XmlFragment | Y.XmlElement): void => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === 'heading') out.push((child.getAttribute('anchor') as string | undefined) ?? null);
      else walk(child);
    }
  };
  walk(bodyFragment(documentFrom(state)));
  return out;
}

describe('sections', () => {
  it('lists every heading in order, inside a quote too, without an anchor until one is given', () => {
    const { state } = markdownToState(NOTE);
    expect(sectionsOf(state)).toEqual([
      { anchor: null, level: 1, text: 'Lisbon' },
      { anchor: null, level: 2, text: 'Day 2' },
      { anchor: null, level: 2, text: 'Inside a quote' },
    ]);
  });

  it('gives each heading a random anchor of its own, never one made from its words', () => {
    const { state } = markdownToState(NOTE);
    const first = withAnchoredSections(state, random);
    const second = withAnchoredSections(markdownToState(NOTE).state, random);
    expect(first.changed).toBe(true);
    const anchors = first.sections.map((s) => s.anchor);
    expect(anchors.every((a) => a !== null && /^[0-9a-f]{12}$/.test(a))).toBe(true);
    expect(new Set(anchors).size).toBe(3);
    expect(second.sections.map((s) => s.anchor)).not.toEqual(anchors);
    expect(sectionsOf(first.state).map((s) => s.anchor)).toEqual(anchors);
  });

  it('writes nothing when every heading has an anchor already, and keeps the first of two that share one', () => {
    const stamped = withAnchoredSections(markdownToState(NOTE).state, random);
    expect(withAnchoredSections(stamped.state, random).changed).toBe(false);

    const ydoc = documentFrom(stamped.state);
    const fragment = bodyFragment(ydoc);
    const copy = new Y.XmlElement('heading');
    copy.setAttribute('level', '2');
    copy.setAttribute('anchor', stamped.sections[1]!.anchor!);
    copy.insert(0, [new Y.XmlText('Day 2 again')]);
    fragment.insert(fragment.length, [copy]);
    const fixed = withAnchoredSections(Y.encodeStateAsUpdate(ydoc), random);
    expect(fixed.changed).toBe(true);
    expect(fixed.sections[1]!.anchor).toBe(stamped.sections[1]!.anchor);
    expect(fixed.sections[3]!.anchor).not.toBe(stamped.sections[1]!.anchor);
  });

  it('keeps a heading’s anchor when it is renamed in the Markdown view, and an untouched one’s', () => {
    const stamped = withAnchoredSections(markdownToState(NOTE).state, random).state;
    const before = anchorsIn(stamped);
    const edited = withMarkdownOf(stamped, stateToMarkdown(stamped).markdown.replace('## Day 2', '## The second day'));
    expect(edited.changed).toBe(true);
    expect(anchorsIn(edited.state)).toEqual(before);
    expect(sectionsOf(edited.state)[1]).toEqual({ anchor: before[1], level: 2, text: 'The second day' });
  });

  it('drops an anchor a peer wrote that is not one', () => {
    const ydoc = new Y.Doc();
    const heading = new Y.XmlElement('heading');
    heading.setAttribute('level', '1');
    heading.setAttribute('anchor', '<script>');
    heading.insert(0, [new Y.XmlText('Odd')]);
    bodyFragment(ydoc).insert(0, [heading]);
    expect(sectionsOf(Y.encodeStateAsUpdate(ydoc))).toEqual([{ anchor: null, level: 1, text: 'Odd' }]);
  });
});

describe('a link to a section, written out and read back', () => {
  const anchor = '0123456789ab';
  const linkIn = (markdown: string) =>
    (parseMarkdown(markdown).doc.content[0] as unknown as { content: InlineNode[] }).content.find((n) => n.type === 'wrenmiLink');

  it('reads `wrenmi:entry/<id>#<anchor>`, with words of its own or without, and writes it back', () => {
    expect(linkIn(`<wrenmi:entry/${id}#${anchor}>`)?.attrs).toEqual({ kind: 'entry', docId: id, anchor });
    expect(linkIn(`[day two](wrenmi:entry/${id}#${anchor})`)?.attrs).toEqual({ kind: 'entry', docId: id, label: 'day two', anchor });
    for (const text of [`<wrenmi:entry/${id}#${anchor}>`, `[day two](wrenmi:entry/${id}#${anchor})`]) {
      expect(serializeMarkdown(parseMarkdown(text).doc)).toBe(`${text}\n`);
    }
  });

  it('writes `[[Title#Section]]` in an export, by the section’s words now, and `[[Title]]` once it has gone', () => {
    const { doc } = parseMarkdown(`[day two](wrenmi:entry/${id}#${anchor}) and <wrenmi:entry/${id}#${anchor}>`);
    expect(serializeMarkdown(doc, { linkTitle: () => 'Lisbon', linkSection: () => 'Day 2' })).toBe(
      '[[Lisbon#Day 2|day two]] and [[Lisbon#Day 2]]\n',
    );
    expect(serializeMarkdown(doc, { linkTitle: () => 'Lisbon', linkSection: () => null })).toBe('[[Lisbon|day two]] and [[Lisbon]]\n');
    expect(serializeMarkdown(doc, { linkTitle: () => 'Lisbon', linkSection: () => 'A | B' })).toBe('[[Lisbon|day two]] and [[Lisbon]]\n');
  });

  it('keeps a section on a link through the entry’s stored document', () => {
    const { state } = markdownToState(`See <wrenmi:entry/${id}#${anchor}>.`);
    expect(stateToMarkdown(state).markdown).toBe(`See <wrenmi:entry/${id}#${anchor}>.\n`);
  });

  it('does not read a section on a notebook, which has none', () => {
    expect(parseMarkdown(`<wrenmi:notebook/${id}#${anchor}>`).report.kept).toEqual({ link: 1 });
  });
});
