import { describe, expect, it } from 'vitest';

import { bodyFragment, documentFrom, encodeState, newDocument, withFieldValues } from '../crdt/document.js';
import * as markdown from '../markdown/index.js';

import { hex, type ExportEntry, type ExportPayload } from './model.js';
import { onlyNotebook } from './notebook.js';

const id = (fill: number): Uint8Array => new Uint8Array(16).fill(fill);

function body(blocks: markdown.Block[]): Uint8Array {
  const doc = newDocument();
  markdown.writeFragment(bodyFragment(doc), { type: 'doc', content: blocks });
  return encodeState(doc);
}

const text = (t: string): markdown.InlineNode => ({ type: 'text', text: t });
const link = (to: Uint8Array, label?: string): markdown.InlineNode => ({
  type: 'wrenmiLink',
  attrs: { kind: 'entry', docId: hex(to), ...(label === undefined ? {} : { label }) },
});

function entry(fill: number, notebook: Uint8Array | null, over: Partial<ExportEntry> = {}): ExportEntry {
  return {
    docId: id(fill),
    title: `Entry ${String(fill)}`,
    text: '',
    bodyState: body([{ type: 'paragraph', content: [text('words')] }]),
    tags: [],
    createdAt: 1,
    updatedAt: 2,
    deletedAt: null,
    attachments: [],
    notebookId: notebook,
    ...over,
  };
}

const KITCHEN = id(1);
const TILES = id(2);
const GARDEN = id(3);
const FIELD = id(0x40);

function journal(): ExportPayload {
  const linked = body([
    {
      type: 'paragraph',
      content: [text('See '), link(id(0x11)), text(', '), link(id(0x31), 'the roses'), text(' and '), link(id(0x32)), text('.')],
    },
    { type: 'entryEmbed', attrs: { docId: hex(id(0x31)) } },
    { type: 'entryEmbed', attrs: { docId: hex(id(0x12)) } },
  ]);
  return {
    notebooks: [
      { docId: KITCHEN, title: 'Kitchen', parentId: null, icon: 'lucide:cooking-pot' },
      { docId: TILES, title: 'Tiles', parentId: KITCHEN },
      { docId: GARDEN, title: 'Garden', parentId: null },
    ],
    entries: [
      entry(0x10, KITCHEN, { title: 'Plan', bodyState: withFieldValues(linked, { [hex(FIELD)]: 'quote' })!, attachments: [id(0xa1)] }),
      entry(0x11, KITCHEN, { title: 'Budget' }),
      entry(0x12, TILES, { title: 'Grout', deletedAt: 5 }),
      entry(0x31, GARDEN, { title: 'Roses', attachments: [id(0xa2)] }),
      entry(0x32, null, { title: 'Loose' }),
    ],
    attachments: [
      { id: id(0xa1), mediaType: 'image/png', byteLength: 10 },
      { id: id(0xa2), mediaType: 'image/png', byteLength: 20 },
    ],
    fields: [
      { fieldId: FIELD, name: 'Stage', type: 'text', options: [], scope: { kind: 'notebooks', notebookIds: [hex(KITCHEN), hex(GARDEN)] } },
      { fieldId: id(0x41), name: 'Unused', type: 'text', options: [], scope: { kind: 'all' } },
    ],
    pins: [
      { kind: 'pin', id: id(0x11) },
      { kind: 'pin', id: id(0x31) },
      { kind: 'group', name: 'Mixed', ids: [KITCHEN, GARDEN] },
      { kind: 'group', name: 'Outside', ids: [GARDEN] },
    ],
    exportedAt: 9,
  };
}

describe('one notebook out', () => {
  it('carries the notebook at the top, the notebooks inside it and their entries, trash included, and nothing else', () => {
    const out = onlyNotebook(journal(), KITCHEN)!;
    expect(out.payload.notebooks.map((n) => [n.title, n.parentId === null ? null : hex(n.parentId)])).toEqual([
      ['Kitchen', null],
      ['Tiles', hex(KITCHEN)],
    ]);
    expect(out.payload.notebooks[0]!.icon).toBe('lucide:cooking-pot');
    expect(out.payload.entries.map((e) => e.title)).toEqual(['Plan', 'Budget', 'Grout']);
    expect(out.payload.attachments.map((a) => hex(a.id))).toEqual([hex(id(0xa1))]);
  });

  it('takes only the fields its entries use, scoped to the notebooks it carries, and only its own pins', () => {
    const { payload } = onlyNotebook(journal(), KITCHEN)!;
    expect(payload.fields).toEqual([
      { fieldId: FIELD, name: 'Stage', type: 'text', options: [], scope: { kind: 'notebooks', notebookIds: [hex(KITCHEN)] } },
    ]);
    expect(payload.pins).toEqual([
      { kind: 'pin', id: id(0x11) },
      { kind: 'group', name: 'Mixed', ids: [KITCHEN] },
    ]);
  });

  it('writes a link or an embed to outside it as its words, counted, and keeps the links that stay inside', () => {
    const out = onlyNotebook(journal(), KITCHEN)!;
    expect(out.linksOut).toBe(3);
    const plan = out.payload.entries.find((e) => e.title === 'Plan')!;
    const read = markdown.readFragment(bodyFragment(documentFrom(plan.bodyState))).doc.content;
    const words = (read[0] as markdown.Paragraph).content;
    expect(words.filter((n) => n.type === 'wrenmiLink')).toEqual([link(id(0x11))]);
    expect(markdown.stateToMarkdown(plan.bodyState).markdown).toContain('the roses and Loose.');
    expect(read[1]).toEqual({ type: 'paragraph', content: [text('Roses')] });
    expect(read[2]).toEqual({ type: 'entryEmbed', attrs: { docId: hex(id(0x12)) } });
    expect(documentFrom(plan.bodyState).getMap('fields').get(hex(FIELD))).toBe('quote');
  });

  it('carries an entry with nothing to rewrite as it was stored', () => {
    const whole = journal();
    const out = onlyNotebook(whole, KITCHEN)!;
    expect(out.payload.entries[1]).toBe(whole.entries[1]);
  });

  it('a notebook inside another comes out at the top of its own export', () => {
    const out = onlyNotebook(journal(), TILES)!;
    expect(out.payload.notebooks).toEqual([{ docId: TILES, title: 'Tiles', parentId: null }]);
    expect(out.payload.entries.map((e) => e.title)).toEqual(['Grout']);
  });

  it('is null for a notebook the journal does not have', () => {
    expect(onlyNotebook(journal(), id(0x99))).toBeNull();
  });
});
