// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { Editor } from '@tiptap/core';
import * as Y from 'yjs';

import type { LinkCandidate } from './entry-link.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { nearestNamed, suggestionsFor } from './link-suggest.js';
import { openJournal } from './test-nav.js';

afterEach(cleanup);

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function body(paragraphs: readonly string[], embed?: string): string {
  const doc = new Y.Doc();
  const blocks: Y.XmlElement[] = paragraphs.map((text) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(text)]);
    return p;
  });
  if (embed !== undefined) {
    const e = new Y.XmlElement('entryEmbed');
    e.setAttribute('docId', embed);
    blocks.push(e);
  }
  doc.getXmlFragment('body').insert(0, blocks);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

async function seedBook(backend: FakeBackend, title: string, parentId: string | null = null): Promise<string> {
  return ((await backend.request('POST', '/notebooks', { title, parentId })).body as { docId: string }).docId;
}

const tree = () => screen.getByRole('list', { name: 'Notebooks and entries' });

async function openEntry(title: string): Promise<{ prose: HTMLElement; editor: Editor }> {
  await userEvent.click(await within(tree()).findByRole('button', { name: new RegExp(`^${title}`) }));
  const prose = await waitFor(() => {
    const found = document.querySelector('.editor-body .ProseMirror');
    if (found === null) throw new Error('no editor yet');
    return found as HTMLElement;
  });
  const editor = (prose as unknown as { editor?: Editor }).editor;
  if (editor === undefined) throw new Error('no editor on the writing surface');
  return { prose, editor };
}

function type(editor: Editor, text: string): void {
  editor.commands.focus('end');
  for (const ch of text) {
    const { view } = editor;
    const { from, to } = view.state.selection;
    const handled = view.someProp('handleTextInput', (f) => f(view, from, to, ch, () => view.state.tr.insertText(ch, from, to)));
    if (handled !== true) view.dispatch(view.state.tr.insertText(ch, from, to));
  }
}

const suggestions = () => screen.queryByRole('listbox');
type Plain = { readonly type: string; readonly attrs?: Record<string, unknown>; readonly content?: Plain[] };
const blocksOf = (editor: Editor): Plain[] => (editor.getJSON() as Plain).content ?? [];
const inlineOf = (editor: Editor): Plain[] => blocksOf(editor).flatMap((b) => b.content ?? []);
const rows = () => within(screen.getByRole('listbox')).getAllByRole('option');

describe('ranking what a `[[` suggests', () => {
  const c = (title: string, path: string[] = [], kind: 'entry' | 'notebook' = 'entry'): LinkCandidate => ({
    kind,
    docId: `${title}:${path.join('/')}`.padEnd(32, '0'),
    title,
    path,
    trail: kind === 'notebook' ? [...path, title] : path,
  });

  it('puts the exact title first, then those beginning with it, then a word beginning with it, then any containing it', () => {
    const all = [c('Big gorillas'), c('Gorilla trek'), c('Mountaingorilla'), c('gorilla'), c('Lions')];
    expect(suggestionsFor(all, 'gorilla').map((x) => x.title)).toEqual(['gorilla', 'Gorilla trek', 'Big gorillas', 'Mountaingorilla']);
  });

  it('shows every thing that shares a name, each with its place, entries first and the shortest path first', () => {
    const all = [c('gorilla', ['notebook2']), c('gorilla', [], 'notebook'), c('gorilla', ['notebook1'])];
    expect(suggestionsFor(all, 'gor').map((x) => [x.kind, x.path.join('/')])).toEqual([
      ['entry', 'notebook1'],
      ['entry', 'notebook2'],
      ['notebook', ''],
    ]);
  });

  it('matches a query with a slash against the whole path', () => {
    const all = [c('gorilla', ['notebook1']), c('gorilla', ['notebook2'])];
    expect(suggestionsFor(all, 'notebook2/gor').map((x) => x.path[0])).toEqual(['notebook2']);
  });

  it('shows no more than eight', () => {
    expect(suggestionsFor(Array.from({ length: 20 }, (_, i) => c(`Day ${String(i)}`)), 'day')).toHaveLength(8);
  });

  describe('nearest first', () => {
    const here = ['Worldbuilding', 'A', 'Characters'];
    const all = [
      c('Ash', ['Diary']),
      c('Ashes', ['Worldbuilding', 'B']),
      c('Ashford', ['Worldbuilding', 'A', 'Places']),
      c('Asha', ['Worldbuilding', 'A', 'Characters']),
      c('Ashlands', ['Worldbuilding', 'A', 'Characters', 'Minor']),
    ];

    it('puts its own notebook and those inside it first, then its project, then out to the whole journal', () => {
      expect(suggestionsFor(all, 'ash', 8, here).map((x) => x.title)).toEqual(['Ash', 'Asha', 'Ashlands', 'Ashford', 'Ashes']);
      expect(suggestionsFor(all, '', 8, here).map((x) => x.title)).toEqual(['Asha', 'Ashlands', 'Ashford', 'Ashes', 'Ash']);
    });

    it('hides nothing: a title typed whole is first wherever it is, and the rest still come after the near', () => {
      expect(suggestionsFor(all, 'ashes', 8, here).map((x) => x.title)).toEqual(['Ashes']);
      expect(suggestionsFor(all, 'ash', 8, here)[0]?.title).toBe('Ash');
      expect(suggestionsFor(all, 'ash', 8, here)).toHaveLength(all.length);
    });

    it('means the nearest by a name several things share, and none when two are as near', () => {
      const twins = [c('Gorilla', ['Worldbuilding', 'B']), c('Gorilla', ['Worldbuilding', 'A', 'Places'])];
      expect(nearestNamed(twins, 'gorilla', here)?.path).toEqual(['Worldbuilding', 'A', 'Places']);
      expect(nearestNamed(twins, 'gorilla', ['Worldbuilding', 'C'])).toBeNull();
      expect(nearestNamed([twins[0]!], 'gorilla', [])?.path).toEqual(['Worldbuilding', 'B']);
    });
  });
});

describe('`[[` in the editor', () => {
  async function journal(extra: (backend: FakeBackend) => void = () => undefined): Promise<FakeBackend> {
    const backend = fakeBackend();
    extra(backend);
    const one = await seedBook(backend, 'notebook1');
    const two = await seedBook(backend, 'notebook2');
    backend.seed({ docId: 'a'.repeat(32), title: 'Today', notebookId: one });
    backend.seed({ docId: 'b'.repeat(32), title: 'gorilla', notebookId: one });
    backend.seed({ docId: 'c'.repeat(32), title: 'gorilla', notebookId: two });
    await seedBook(backend, 'gorilla');
    await openJournal(backend);
    return backend;
  }

  it('suggests as it is typed, all three gorillas with their places, and Tab takes the one picked', async () => {
    await journal();
    const { prose, editor } = await openEntry('Today');
    type(editor, '[[gor');
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^gorillanotebook1/),
      expect.stringMatching(/^gorillanotebook2/),
      expect.stringMatching(/^gorilla, notebook$/),
    ]);
    fireEvent.keyDown(prose, { key: 'ArrowDown' });
    fireEvent.keyDown(prose, { key: 'ArrowDown' });
    await waitFor(() => expect(rows()[1]!.getAttribute('aria-selected')).toBe('true'));
    fireEvent.keyDown(prose, { key: 'Tab' });

    await waitFor(() => expect(suggestions()).toBeNull());
    const link = inlineOf(editor).find((n) => n.type === 'wrenmiLink');
    expect(link?.attrs).toEqual({ kind: 'entry', docId: 'c'.repeat(32), label: null, anchor: null, blobId: null });
    expect(editor.getText()).not.toContain('[[');
  });

  it('takes a suggestion clicked, and Tab with none picked takes the first', async () => {
    await journal();
    const { prose, editor } = await openEntry('Today');
    type(editor, '[[gorilla');
    await waitFor(() => expect(rows()).toHaveLength(3));
    await userEvent.click(rows()[2]!);
    expect(inlineOf(editor).find((n) => n.type === 'wrenmiLink')?.attrs).toMatchObject({ kind: 'notebook' });

    type(editor, '[[goril');
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.keyDown(prose, { key: 'Tab' });
    await waitFor(() =>
      expect(inlineOf(editor).filter((n) => n.type === 'wrenmiLink').map((n) => n.attrs?.['docId'])).toContain('b'.repeat(32)),
    );
  });

  it('puts the list away on Escape, and keeps what was typed', async () => {
    await journal();
    const { prose, editor } = await openEntry('Today');
    type(editor, '[[gor');
    await waitFor(() => expect(suggestions()).not.toBeNull());
    fireEvent.keyDown(prose, { key: 'Escape' });
    await waitFor(() => expect(suggestions()).toBeNull());
    expect(editor.getText()).toContain('[[gor');
  });

  it('links by id when the closed brackets name exactly one thing', async () => {
    await journal((backend) => backend.seed({ docId: 'd'.repeat(32), title: 'Monday' }));
    const { editor } = await openEntry('Today');
    type(editor, '[[Mon');
    await waitFor(() => expect(rows()).toHaveLength(1));
    type(editor, 'day]]');
    await waitFor(() =>
      expect(inlineOf(editor).find((n) => n.type === 'wrenmiLink')?.attrs).toEqual({ kind: 'entry', docId: 'd'.repeat(32), label: null, anchor: null, blobId: null }),
    );
  });

  it('shows the words after `|` in place of the title, typed by hand or chosen from the list', async () => {
    await journal((backend) => backend.seed({ docId: 'd'.repeat(32), title: 'Monday' }));
    const { prose, editor } = await openEntry('Today');
    type(editor, '[[Mon');
    await waitFor(() => expect(rows()).toHaveLength(1));
    type(editor, 'day|that day]]');
    expect(await screen.findByRole('button', { name: 'that day, link to an entry' })).toBeTruthy();
    expect(inlineOf(editor).find((n) => n.type === 'wrenmiLink')?.attrs).toEqual({ kind: 'entry', docId: 'd'.repeat(32), label: 'that day', anchor: null, blobId: null });

    type(editor, ' [[gor|my ape');
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.keyDown(prose, { key: 'Tab' });
    expect(await screen.findByRole('button', { name: 'my ape, link to an entry' })).toBeTruthy();
  });

  it('leaves a link to nothing yet dashed, and Ctrl+click writes that entry beside this one and opens it', async () => {
    const backend = await journal();
    const { editor } = await openEntry('Today');
    type(editor, '[[A note that does not exist');
    await waitFor(() => expect(screen.getByText(/Nothing called “A note that does not exist” yet/)).toBeTruthy());
    type(editor, ']]');
    const chip = await screen.findByRole('button', { name: 'A note that does not exist, not written yet' });

    await userEvent.click(chip);
    expect(backend.countOf('POST', '/entries')).toBe(0);

    fireEvent.click(chip, { ctrlKey: true });
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('A note that does not exist'));
    const listed = (await backend.request('GET', '/entries')).body as { entries: { docId: string; title: string; notebookId: string | null }[] };
    const made = listed.entries.find((e) => e.title === 'A note that does not exist')!;
    expect(made.notebookId).toBe(backend.row('a'.repeat(32))!.notebookId);
    await waitFor(() => expect(backend.row('a'.repeat(32))!.bodyState).not.toBe(''));
    const stored = new Y.Doc();
    Y.applyUpdate(stored, Uint8Array.from(atob(backend.row('a'.repeat(32))!.bodyState), (ch) => ch.charCodeAt(0)));
    expect(stored.getXmlFragment('body').toString()).toContain(`docId="${made.docId}"`);
  });

  it('connects a link held by name as soon as something has that name', async () => {
    const backend = fakeBackend();
    const doc = new Y.Doc();
    const p = new Y.XmlElement('paragraph');
    const wiki = new Y.XmlElement('wikiLink');
    wiki.setAttribute('target', 'Rome');
    p.insert(0, [new Y.XmlText('see '), wiki]);
    doc.getXmlFragment('body').insert(0, [p]);
    backend.seed({ docId: 'e'.repeat(32), title: 'Plans', bodyState: toBase64(Y.encodeStateAsUpdate(doc)) });
    await openJournal(backend);
    await openEntry('Plans');
    expect(await screen.findByRole('button', { name: 'Rome, not written yet' })).toBeTruthy();
    cleanup();

    backend.seed({ docId: 'f'.repeat(32), title: 'rome' });
    await openJournal(backend);
    await openEntry('Plans');
    expect(await screen.findByRole('button', { name: 'Rome, link to an entry' })).toBeTruthy();
  });

  it('links a name two things share to the one in the same notebook, when typed whole', async () => {
    await journal();
    const { editor } = await openEntry('Today');
    type(editor, '[[gor');
    await waitFor(() => expect(rows()).toHaveLength(3));
    type(editor, 'illa]]');
    await waitFor(() =>
      expect(inlineOf(editor).find((n) => n.type === 'wrenmiLink')?.attrs).toEqual({ kind: 'entry', docId: 'b'.repeat(32), label: null, anchor: null, blobId: null }),
    );
  });

  it('`![[` offers entries only, and puts in an embedded entry', async () => {
    await journal();
    const { prose, editor } = await openEntry('Today');
    type(editor, '![[gor');
    await waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.keyDown(prose, { key: 'Enter' });
    await waitFor(() => expect(blocksOf(editor).some((n) => n.type === 'entryEmbed')).toBe(true));
    expect(blocksOf(editor).find((n) => n.type === 'entryEmbed')?.attrs).toEqual({ docId: 'b'.repeat(32) });
  });
});

describe('an embedded entry', () => {
  it('shows the other entry’s writing as it is now, read-only, and opens it to edit', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'b'.repeat(32), title: 'Source', bodyState: body(['The first version.']) });
    backend.seed({ docId: 'a'.repeat(32), title: 'Host', bodyState: body(['Above.'], 'b'.repeat(32)) });
    await backend.request('PATCH', `/entries/${'b'.repeat(32)}`, { bodyState: body(['The edited version.']) });
    await openJournal(backend);
    await openEntry('Host');

    const embed = await screen.findByRole('group', { name: 'Embedded entry: Source' });
    expect(await within(embed).findByText('The edited version.')).toBeTruthy();
    const text = within(embed).getByRole('textbox', { name: 'Text of Source' });
    expect(text.getAttribute('aria-readonly')).toBe('true');
    expect(text.getAttribute('contenteditable')).toBe('false');

    await userEvent.click(within(embed).getByRole('button', { name: 'Open to edit' }));
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Source'));
  });

  it('draws an embed inside an embedded entry as a link, so no chain of embeds can loop', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Alpha', bodyState: body(['In Alpha.'], 'b'.repeat(32)) });
    backend.seed({ docId: 'b'.repeat(32), title: 'Beta', bodyState: body(['In Beta.'], 'a'.repeat(32)) });
    await openJournal(backend);
    await openEntry('Alpha');
    const outer = await screen.findByRole('group', { name: 'Embedded entry: Beta' });
    expect(await within(outer).findByText('In Beta.')).toBeTruthy();
    const inner = await within(outer).findByRole('group', { name: 'Embedded entry: Alpha' });
    expect(inner.classList.contains('as-link')).toBe(true);
    expect(within(inner).queryByText('In Alpha.')).toBeNull();
  });

  it('says so when what it shows is in the trash, or gone', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'b'.repeat(32), title: 'Binned', bodyState: body(['Secret.']) });
    backend.seed({ docId: 'a'.repeat(32), title: 'Host', bodyState: body(['Above.'], 'b'.repeat(32)) });
    backend.seed({ docId: 'c'.repeat(32), title: 'Other', bodyState: body(['Above.'], '9'.repeat(32)) });
    await backend.request('DELETE', `/entries/${'b'.repeat(32)}`);
    await openJournal(backend);
    await openEntry('Host');
    expect(await screen.findByText(/This entry is in the trash, so its writing is not shown/)).toBeTruthy();
    expect(screen.queryByText('Secret.')).toBeNull();
    await openEntry('Other');
    expect(await screen.findByText(/The entry shown here was deleted/)).toBeTruthy();
  });
});
