// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import Collaboration from '@tiptap/extension-collaboration';
import StarterKit from '@tiptap/starter-kit';
import * as Y from 'yjs';

import { NOTES_MAP } from '@wrenmi/api-contract';

import { DIALECT_EXTENSIONS } from './dialect-nodes.js';
import { EntryNotes, addNote, changeNote, cleanNote, deleteNote, dropNoteTags, numberedNotes, placedNoteCount, syncNoteTags } from './notes.js';

// An editor left open can fire a timer after the test environment is gone.
const made: Editor[] = [];
afterEach(() => {
  cleanup();
  for (const ed of made.splice(0)) ed.destroy();
});

function editor(text: string): { ed: Editor; doc: Y.Doc } {
  const doc = new Y.Doc();
  const ed = new Editor({
    extensions: [StarterKit.configure({ undoRedo: false }), Collaboration.configure({ document: doc, field: 'body' }), ...DIALECT_EXTENSIONS],
  });
  made.push(ed);
  ed.commands.setContent(`<p>${text}</p>`);
  return { ed, doc };
}

const words = (text: string) => [{ type: 'paragraph', content: [{ type: 'text', text }] }];

function select(ed: Editor, word: string): void {
  const at = ed.state.doc.textContent.indexOf(word) + 1;
  ed.commands.setTextSelection({ from: at, to: at + word.length });
}

describe('a note on selected words', () => {
  it('puts its place just after them and keeps its words beside the body', () => {
    const { ed, doc } = editor('Rome in spring.');
    select(ed, 'Rome');
    expect(addNote(ed, words('The night train.'))).toBe(true);
    const body = doc.getXmlFragment('body').toJSON();
    expect(body).toMatch(/^<paragraph>Rome<noteref id="[0-9a-f]{12}"><\/noteref> in spring\.<\/paragraph>/);
    expect([...doc.getMap(NOTES_MAP).values()]).toEqual([{ content: words('The night train.'), at: expect.any(Number) }]);
    expect(placedNoteCount(doc)).toBe(1);
  });

  it('numbers notes by where their places come, renumbering when one is added before', () => {
    const { ed, doc } = editor('Rome in spring.');
    select(ed, 'spring');
    addNote(ed, words('second'));
    select(ed, 'Rome');
    addNote(ed, words('first'));
    const notes = numberedNotes(ed.state, doc);
    expect(notes.map((n) => [n.number, n.content[0]?.content?.[0]?.text])).toEqual([
      [1, 'first'],
      [2, 'second'],
    ]);
    const drawn = ed.view.dom.querySelectorAll('sup.note-ref');
    expect(Array.from(drawn, (el) => el.getAttribute('data-n'))).toEqual(['1', '2']);
  });

  it('keeps a note whose place was deleted, after the others, and lists it as such', () => {
    const { ed, doc } = editor('Rome in spring.');
    select(ed, 'Rome');
    addNote(ed, words('kept'));
    ed.commands.setContent('<p>Something else.</p>');
    const notes = numberedNotes(ed.state, doc);
    expect(notes.map((n) => [n.number, n.placed])).toEqual([[1, false]]);
    render(<EntryNotes editor={ed} docId={'d'.repeat(32)} readOnly={false} onLink={() => undefined} />);
    const list = screen.getByRole('region', { name: 'Notes' });
    expect(within(list).getByText('On text since removed')).toBeTruthy();
    expect(within(list).queryByRole('button', { name: /Back to note/ })).toBeNull();
  });

  it('deletes a note and every place of it', () => {
    const { ed, doc } = editor('Rome in spring.');
    select(ed, 'Rome');
    addNote(ed, words('gone'));
    const [note] = numberedNotes(ed.state, doc);
    render(<EntryNotes editor={ed} docId={'d'.repeat(32)} readOnly={false} onLink={() => undefined} />);
    act(() => deleteNote(ed, note!.id));
    expect(doc.getMap(NOTES_MAP).size).toBe(0);
    expect(doc.getXmlFragment('body').toJSON()).not.toContain('noteref');
    expect(screen.queryByRole('region', { name: 'Notes' })).toBeNull();
  });

  it('offers no editing while reading', () => {
    const { ed } = editor('Rome in spring.');
    select(ed, 'Rome');
    addNote(ed, words('read only'));
    render(<EntryNotes editor={ed} docId={'d'.repeat(32)} readOnly onLink={() => undefined} />);
    expect(screen.queryByRole('button', { name: 'Edit note 1' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to note 1 in the text' })).toBeTruthy();
  });
});

describe('a note’s tags on the entry', () => {
  it('puts a note’s tag on the entry, and takes it off with the last note carrying it', () => {
    const { ed, doc } = editor('Rome in spring.');
    select(ed, 'Rome');
    addNote(ed, words('one'), ['travel']);
    expect(syncNoteTags(doc, ['mine'])).toEqual(['mine', 'travel']);
    const [note] = numberedNotes(ed.state, doc);
    changeNote(ed, note!.id, words('one'), []);
    expect(syncNoteTags(doc, ['mine', 'travel'])).toEqual(['mine']);
  });

  it('never takes off a tag the entry had on its own', () => {
    const { ed, doc } = editor('Rome in spring.');
    select(ed, 'Rome');
    addNote(ed, words('one'), ['travel']);
    expect(syncNoteTags(doc, ['travel'])).toBeNull();
    const [note] = numberedNotes(ed.state, doc);
    deleteNote(ed, note!.id);
    expect(syncNoteTags(doc, ['travel'])).toBeNull();
  });

  it('takes a tag off every note when it is taken off the entry', () => {
    const { ed, doc } = editor('Rome in spring.');
    select(ed, 'Rome');
    addNote(ed, words('one'), ['travel', 'food']);
    select(ed, 'spring');
    addNote(ed, words('two'), ['travel']);
    const tags = syncNoteTags(doc, [])!;
    expect(tags).toEqual(['travel', 'food']);
    dropNoteTags(doc, ['travel']);
    expect(numberedNotes(ed.state, doc).map((n) => n.tags)).toEqual([['food'], []]);
    expect(syncNoteTags(doc, ['food'])).toBeNull();
  });

  it('shows a note’s tags under it in the list', () => {
    const { ed } = editor('Rome in spring.');
    select(ed, 'Rome');
    addNote(ed, words('one'), ['travel']);
    render(<EntryNotes editor={ed} docId={'d'.repeat(32)} readOnly={false} onLink={() => undefined} />);
    expect(within(screen.getByRole('list', { name: 'Tags on note 1' })).getByText('travel')).toBeTruthy();
  });
});

describe('what a note may hold', () => {
  it('keeps words, marks, lists and a web link, and drops anything else', () => {
    expect(
      cleanNote([
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'see ', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'map', marks: [{ type: 'link', attrs: { href: 'https://x.org', target: '_blank' } }] },
            { type: 'text', text: 'bad', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
            { type: 'image', attrs: { src: 'x' } },
          ],
        },
        { type: 'heading', content: [{ type: 'text', text: 'no' }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] }] },
        { type: 'paragraph' },
      ]),
    ).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'see ', marks: [{ type: 'bold' }] },
          { type: 'text', text: 'map', marks: [{ type: 'link', attrs: { href: 'https://x.org', title: null } }] },
          { type: 'text', text: 'bad' },
        ],
      },
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] }] },
    ]);
  });

  it('keeps a link to an entry, made by the link box, and drops one that names nothing', () => {
    const entry = 'a'.repeat(32);
    expect(
      cleanNote([
        {
          type: 'paragraph',
          content: [
            { type: 'wrenmiLink', attrs: { kind: 'entry', docId: entry, blobId: null, label: 'the trip', anchor: null } },
            { type: 'wrenmiLink', attrs: { kind: 'entry', docId: 'nope' } },
          ],
        },
      ]),
    ).toEqual([{ type: 'paragraph', content: [{ type: 'wrenmiLink', attrs: { kind: 'entry', docId: entry, blobId: null, label: 'the trip', anchor: null } }] }]);
  });

  it('is no note when nothing but empty lines is left', () => {
    expect(cleanNote([{ type: 'paragraph' }, { type: 'paragraph', content: [] }])).toBeNull();
  });
});
