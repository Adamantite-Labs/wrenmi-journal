import { describe, expect, it } from 'vitest';

import { bodyFragment, documentFrom, encodeState, newDocument, withBodyOf } from '../crdt/document.js';
import { entryToDocx } from '../document/docx.js';
import { entryToHtml } from '../document/html.js';
import type { DocumentInput } from '../document/model.js';
import { entryToOdt } from '../document/odt.js';
import { entryChanges } from '../history/changes.js';

import {
  NOTES_MAP,
  NOTE_TAGS_KEY,
  documentOf,
  markdownToState,
  noteContentOf,
  notesIn,
  notesOf,
  notesTextOf,
  parseMarkdown,
  retagNotes,
  stateToMarkdown,
  withMarkdownOf,
  writeFragment,
  type Block,
} from './index.js';

let next = 0;
const fresh = (): string => (++next).toString(16).padStart(12, 'a');
const READ = { footnotes: true, noteId: () => fresh() };

const NOTE = `Rome in spring.[^a] The Forum at dawn.[^b]

[^a]: We took the *night* train.

[^b]: See [the map](https://example.com/map).
    It was cold.
`;

describe('reading footnotes as notes', () => {
  it('gives each definition a note and each place its id, the definitions taken out of the body', () => {
    const parsed = parseMarkdown(NOTE, READ);
    expect(parsed.doc.content).toHaveLength(1);
    const paragraph = parsed.doc.content[0] as Extract<Block, { type: 'paragraph' }>;
    const places = paragraph.content.filter((n) => n.type === 'noteRef');
    expect(places).toHaveLength(2);
    expect(parsed.notes.map((n) => n.id)).toEqual(places.map((n) => (n as { attrs: { id: string } }).attrs.id));
    expect(parsed.notes[0]!.content).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: 'We took the ' }, { type: 'text', text: 'night', marks: [{ type: 'italic' }] }, { type: 'text', text: ' train.' }] },
    ]);
    expect(parsed.report.kept).toEqual({});
  });

  it('keeps a footnote as written when asked not to read them, as a paste is', () => {
    const parsed = parseMarkdown(NOTE);
    expect(parsed.notes).toEqual([]);
    expect(parsed.report.kept.footnote).toBeGreaterThan(0);
  });

  it('keeps as written a definition holding more than a note may, and the place naming it', () => {
    const parsed = parseMarkdown('A picture.[^p]\n\n[^p]: ![a coupe](https://example.com/c.png)\n', READ);
    expect(parsed.notes).toEqual([]);
    expect(parsed.report.kept.footnote).toBe(2);
  });

  it('keeps a place with no definition as written', () => {
    const parsed = parseMarkdown('Nothing here.[^gone]\n\nA note.[^1]\n\n[^1]: Yes.\n', READ);
    expect(parsed.notes).toHaveLength(1);
    expect(parsed.report.kept.footnote).toBe(1);
  });
});

describe('writing notes as footnotes', () => {
  it('numbers them by their places and writes them at the end, read back the same', () => {
    const { state } = markdownToState(NOTE, READ, 1000);
    const written = stateToMarkdown(state).markdown;
    expect(written).toBe('Rome in spring.[^1] The Forum at dawn.[^2]\n\n[^1]: We took the *night* train.\n\n[^2]: See [the map](https://example.com/map).\n    It was cold.\n');
    const again = markdownToState(written, READ, 1000);
    expect(stateToMarkdown(again.state).markdown).toBe(written);
  });

  it('leaves notes and their places out when asked, for comparing words', () => {
    const { state } = markdownToState(NOTE, READ);
    expect(stateToMarkdown(state, { notes: false }).markdown).toBe('Rome in spring. The Forum at dawn.\n');
  });

  it('writes a note whose place has gone after the rest, so it is not lost', () => {
    const { state } = markdownToState(NOTE, READ, 1000);
    const doc = documentFrom(state);
    const fragment = bodyFragment(doc);
    doc.transact(() => {
      fragment.delete(0, fragment.length);
      writeFragment(fragment, parseMarkdown('The Forum at dawn.[^b]\n\n[^b]: x\n', { footnotes: true, noteId: () => [...notesIn(doc).keys()][1]! }).doc);
    });
    const notes = notesOf(encodeState(doc));
    expect(notes.map((n) => [n.number, n.placed])).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(stateToMarkdown(encodeState(doc)).markdown).toContain('[^2]: We took the *night* train.');
  });

  it('gives a note’s words to search', () => {
    const { state } = markdownToState(NOTE, READ);
    expect(notesTextOf(documentFrom(state))).toBe('We took the night train.\n\nSee the map.\nIt was cold.');
  });
});

describe('the Markdown view', () => {
  const ids = (state: Uint8Array): string[] => [...notesIn(documentFrom(state)).keys()].sort();

  it('keeps each note by its number, and writes nothing for text that changed nothing', () => {
    const { state } = markdownToState(NOTE, READ, 1000);
    const shown = stateToMarkdown(state).markdown;
    const edit = withMarkdownOf(state, shown, { noteId: fresh });
    expect(edit.changed).toBe(false);
  });

  it('changes a note’s words in place, keeping its id', () => {
    const { state } = markdownToState(NOTE, READ, 1000);
    const shown = stateToMarkdown(state).markdown.replace('*night* train', 'sleeper');
    const edit = withMarkdownOf(state, shown, { noteId: fresh });
    expect(edit.changed).toBe(true);
    expect(ids(edit.state)).toEqual(ids(state));
    expect(stateToMarkdown(edit.state).markdown).toContain('[^1]: We took the sleeper.');
  });

  it('deletes a note whose definition was taken out, and adds one newly written', () => {
    const { state } = markdownToState(NOTE, READ, 1000);
    const shown = stateToMarkdown(state).markdown.replace('\n[^2]: See [the map](https://example.com/map).\n    It was cold.\n', '\n[^3]: A new one.\n').replace('dawn.[^2]', 'dawn.[^3]');
    const edit = withMarkdownOf(state, shown, { noteId: fresh });
    const after = notesOf(edit.state);
    expect(after).toHaveLength(2);
    expect(after[0]!.id).toBe(notesOf(state)[0]!.id);
    expect(after[1]!.id).not.toBe(notesOf(state)[1]!.id);
  });
});

describe('a note’s writing', () => {
  it('takes the editor’s own JSON, a link’s extra attributes dropped', () => {
    expect(
      noteContentOf([{ type: 'paragraph', content: [{ type: 'text', text: 'map', marks: [{ type: 'link', attrs: { href: 'https://x.org', target: '_blank', rel: 'noopener', class: null } }] }] }]),
    ).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'map', marks: [{ type: 'link', attrs: { href: 'https://x.org', title: null } }] }] }]);
  });

  it('keeps a link to an entry, and writes it back out as Markdown that reads as the same note', () => {
    const entry = 'b'.repeat(32);
    const content = noteContentOf([
      { type: 'paragraph', content: [{ type: 'text', text: 'See ' }, { type: 'wrenmiLink', attrs: { kind: 'entry', docId: entry, blobId: null, label: 'the trip', anchor: null } }] },
    ]);
    expect(content).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'See ' }, { type: 'wrenmiLink', attrs: { kind: 'entry', docId: entry, label: 'the trip' } }] }]);
    const doc = newDocument();
    doc.transact(() => {
      writeFragment(bodyFragment(doc), parseMarkdown('Words.[^1]\n\n[^1]: x\n', { footnotes: true, noteId: () => '0123456789ab' }).doc);
      doc.getMap(NOTES_MAP).set('0123456789ab', { content, at: 1 });
    });
    const written = stateToMarkdown(encodeState(doc)).markdown;
    expect(written).toBe(`Words.[^1]\n\n[^1]: See [the trip](wrenmi:entry/${entry})\n`);
    expect(parseMarkdown(written, READ).notes[0]!.content).toEqual(content);
  });

  it('writes a link to a file in a note as its words, a note holding no file', () => {
    expect(noteContentOf([{ type: 'paragraph', content: [{ type: 'wrenmiLink', attrs: { kind: 'file', blobId: 'c'.repeat(32), label: 'Budget.csv' } }] }])).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: 'Budget.csv' }] },
    ]);
  });

  it('refuses a picture, a file, a heading and a link that is not to the web or mail', () => {
    expect(noteContentOf([{ type: 'paragraph', content: [{ type: 'attachmentImage', attrs: { blobId: 'a'.repeat(32) } }] }])).toBeNull();
    expect(noteContentOf([{ type: 'heading', attrs: { level: 1 }, content: [] }])).toBeNull();
    expect(noteContentOf([{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] }])).toBeNull();
  });

  it('is not read from a map entry that holds something else', () => {
    const doc = newDocument();
    doc.getMap(NOTES_MAP).set('0123456789ab', { content: [{ type: 'attachmentFile' }], at: 1 });
    doc.getMap(NOTES_MAP).set('not an id', { content: [], at: 1 });
    expect(notesIn(doc).size).toBe(0);
  });
});

describe('a note’s tags', () => {
  it('are kept when the Markdown view rewrites the note, Markdown having no way to say them', () => {
    const { state } = markdownToState(NOTE, READ, 1000);
    const doc = documentFrom(state);
    const [id] = [...notesIn(doc).keys()];
    doc.getMap(NOTES_MAP).set(id!, { ...(doc.getMap(NOTES_MAP).get(id!) as object), tags: ['travel'] });
    const shown = stateToMarkdown(encodeState(doc)).markdown.replace('*night* train', 'sleeper');
    const edit = withMarkdownOf(encodeState(doc), shown, { noteId: fresh });
    expect(notesIn(documentFrom(edit.state)).get(id!)?.tags).toEqual(['travel']);
  });

  it('are renamed and taken away with the entry’s, case ignored, merging into a tag already there', () => {
    const doc = newDocument();
    doc.getMap(NOTES_MAP).set('0123456789ab', { content: [], at: 1, tags: ['Trips', 'travel'] });
    doc.getMap('entry').set(NOTE_TAGS_KEY, ['Trips']);
    expect(retagNotes(doc, 'trips', 'travel')).toBe(true);
    expect(notesIn(doc).get('0123456789ab')?.tags).toEqual(['travel']);
    expect(doc.getMap('entry').get(NOTE_TAGS_KEY)).toEqual(['travel']);
    expect(retagNotes(doc, 'travel', null)).toBe(true);
    expect(notesIn(doc).get('0123456789ab')?.tags).toBeUndefined();
    expect(doc.getMap('entry').has(NOTE_TAGS_KEY)).toBe(false);
    expect(retagNotes(doc, 'travel', null)).toBe(false);
  });
});

describe('history', () => {
  it('says a note changed, and not the words', () => {
    const before = markdownToState(NOTE, READ, 1000).state;
    const doc = documentFrom(before);
    const [id] = [...notesIn(doc).keys()];
    doc.getMap(NOTES_MAP).set(id!, { content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Changed.' }] }], at: 1000 });
    const changes = entryChanges({ title: 'T', bodyState: before }, { title: 'T', bodyState: encodeState(doc) });
    expect(changes.notes).toBe(true);
    expect(changes.words).toBe(false);
  });

  it('brings a version’s notes back with its body', () => {
    const version = markdownToState(NOTE, READ, 1000).state;
    const now = markdownToState('Something else.\n', READ).state;
    const restored = withBodyOf(now, version);
    expect(stateToMarkdown(restored).markdown).toBe(stateToMarkdown(version).markdown);
  });
});

describe('documents', () => {
  const { state } = markdownToState(NOTE, READ, 1000);
  const numbered = notesOf(state);
  const input: DocumentInput = {
    title: 'Rome',
    doc: documentOf(documentFrom(state)).doc,
    pictures: new Map(),
    embeds: new Map(),
    linkTitles: new Map(),
    notes: new Map(numbered.map((n) => [n.id, { number: n.number, content: n.content }])),
  };
  const text = (files: readonly { path: string; bytes: Uint8Array }[], path: string): string =>
    new TextDecoder().decode(files.find((f) => f.path === path)!.bytes);

  it('HTML numbers each place and lists the notes at the end, each linking back', () => {
    const html = entryToHtml(input);
    expect(html).toContain('<sup class="note-ref"><a href="#note-1" id="ref-1">[1]</a></sup>');
    expect(html).toMatch(/<section class="notes"><h2>Notes<\/h2><ol><li id="note-1"><a class="back" href="#ref-1">↑<\/a><p>We took the <em>night<\/em> train\.<\/p><\/li>/);
    expect(html).toContain('<a href="https://example.com/map">the map</a>');
  });

  it('HTML writes neither the places nor the list when the notes were left out', () => {
    const html = entryToHtml({ ...input, notes: undefined as never });
    expect(html).not.toContain('<sup class="note-ref"');
    expect(html).not.toContain('<section class="notes"');
  });

  it('Word gets its own footnotes, with the links they hold', () => {
    const files = entryToDocx(input);
    expect(text(files, 'word/document.xml')).toContain('<w:footnoteReference w:id="1"/>');
    const footnotes = text(files, 'word/footnotes.xml');
    expect(footnotes).toContain('<w:footnote w:id="2">');
    expect(footnotes).toContain('night');
    expect(text(files, 'word/_rels/footnotes.xml.rels')).toContain('https://example.com/map');
    expect(text(files, '[Content_Types].xml')).toContain('/word/footnotes.xml');
  });

  it('Word has no footnotes part for an entry without notes', () => {
    const files = entryToDocx({ ...input, notes: new Map() });
    expect(files.some((f) => f.path === 'word/footnotes.xml')).toBe(false);
  });

  it('OpenDocument gets its own footnotes', () => {
    const content = text(entryToOdt(input), 'content.xml');
    expect(content).toContain('<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body>');
    expect(content).toContain('It was cold.');
  });
});
