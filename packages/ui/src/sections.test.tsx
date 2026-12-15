// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { Editor } from '@tiptap/core';
import * as Y from 'yjs';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { labelOf, webAddress } from './SelectionMenu.js';
import { openJournal } from './test-nav.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function body(lines: readonly string[]): string {
  const doc = new Y.Doc();
  const blocks = lines.map((line) => {
    const heading = /^(#{1,3}) (.*)$/.exec(line);
    const el = new Y.XmlElement(heading === null ? 'paragraph' : 'heading');
    if (heading !== null) el.setAttribute('level', String(heading[1]!.length) as unknown as string);
    el.insert(0, [new Y.XmlText(heading === null ? line : heading[2]!)]);
    return el;
  });
  doc.getXmlFragment('body').insert(0, blocks);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

function anchorsOf(backend: FakeBackend, docId: string): (string | null)[] {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Uint8Array.from(atob(backend.row(docId)!.bodyState), (c) => c.charCodeAt(0)));
  return doc
    .getXmlFragment('body')
    .toArray()
    .filter((el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === 'heading')
    .map((el) => (el.getAttribute('anchor') as string | undefined) ?? null);
}

const tree = () => screen.getByRole('list', { name: 'Notebooks and entries' });

async function openEntry(title: string): Promise<{ prose: HTMLElement; editor: Editor }> {
  await userEvent.click(await within(tree()).findByRole('button', { name: new RegExp(`^${title}`) }));
  const prose = await waitFor(() => {
    const found = document.querySelector('.editor-body .ProseMirror');
    if (found === null) throw new Error('no editor yet');
    const ed = (found as unknown as { editor?: Editor }).editor;
    if (ed === undefined || !ed.getText().length) throw new Error('not drawn yet');
    return found as HTMLElement;
  });
  return { prose, editor: (prose as unknown as { editor: Editor }).editor };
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

function select(editor: Editor, words: string): void {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at !== -1 || !node.isText) return at === -1;
    const i = (node.text ?? '').indexOf(words);
    if (i !== -1) at = pos + i;
    return false;
  });
  if (at === -1) throw new Error(`no “${words}” in the writing`);
  editor.chain().focus().setTextSelection({ from: at, to: at + words.length }).run();
}

type Plain = { readonly type: string; readonly attrs?: Record<string, unknown>; readonly content?: Plain[]; readonly marks?: Plain[]; readonly text?: string };
const inlineOf = (editor: Editor): Plain[] => ((editor.getJSON() as Plain).content ?? []).flatMap((b) => b.content ?? []);
const rows = () => within(screen.getByRole('listbox')).getAllByRole('option');

const TODAY = 'a'.repeat(32);
const TRIP = 'b'.repeat(32);
const MONDAY = 'd'.repeat(32);
const LONG_AGO = Date.UTC(2020, 0, 2);

async function journal(): Promise<FakeBackend> {
  const backend = fakeBackend();
  const book = ((await backend.request('POST', '/notebooks', { title: 'Travel', parentId: null })).body as { docId: string }).docId;
  backend.seed({ docId: TODAY, title: 'Today', notebookId: book, bodyState: body(['Writing today.']) });
  backend.seed({
    docId: TRIP,
    title: 'Trip',
    notebookId: book,
    bodyState: body(['# Lisbon', 'First.', '## Day 2', 'Second.', '## Day 3', 'Third.']),
    createdAt: LONG_AGO,
    updatedAt: LONG_AGO,
  });
  backend.seed({ docId: MONDAY, title: 'Monday', notebookId: book, bodyState: body(['A Monday.']) });
  await openJournal(backend);
  return backend;
}

async function saveLink(): Promise<void> {
  await userEvent.click(within(await screen.findByRole('dialog', { name: /link$/ })).getByRole('button', { name: 'Save' }));
}

describe('links to a section', () => {
  it('opening an entry gives its headings nothing; the first edit gives each an anchor', async () => {
    const backend = await journal();
    const { editor } = await openEntry('Trip');
    await new Promise((r) => setTimeout(r, 50));
    expect(anchorsOf(backend, TRIP)).toEqual([null, null, null]);
    expect(editor.getJSON().content?.filter((b) => b.type === 'heading').map((b) => b.attrs?.['anchor'])).toEqual([null, null, null]);

    type(editor, ' More.');
    const anchors = editor.getJSON().content?.filter((b) => b.type === 'heading').map((b) => b.attrs?.['anchor'] as string);
    expect(anchors).toHaveLength(3);
    expect(anchors!.every((a) => /^[0-9a-f]{12}$/.test(a))).toBe(true);
    expect(new Set(anchors).size).toBe(3);
  });

  it('`[[Trip#` lists Trip’s sections, and choosing one links to it, leaving Trip’s dates alone', async () => {
    const backend = await journal();
    const { prose, editor } = await openEntry('Today');
    type(editor, ' [[Trip#');
    await waitFor(() => expect(rows().map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^#Lisbon/),
      expect.stringMatching(/^#Day 2/),
      expect.stringMatching(/^#Day 3/),
    ]));
    type(editor, 'day 3');
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.keyDown(prose, { key: 'Enter' });

    await waitFor(() => expect(inlineOf(editor).find((n) => n.type === 'wrenmiLink')?.attrs?.['anchor']).toMatch(/^[0-9a-f]{12}$/));
    const link = inlineOf(editor).find((n) => n.type === 'wrenmiLink')!;
    expect(link.attrs).toMatchObject({ kind: 'entry', docId: TRIP });
    expect(anchorsOf(backend, TRIP)[2]).toBe(link.attrs?.['anchor']);
    expect(backend.row(TRIP)!.updatedAt).toBe(LONG_AGO);

    await waitFor(() => expect(screen.getByRole('button', { name: /^Trip › Day 3, link to an entry/ })).toBeTruthy());
  });

  it('following it opens the entry at that heading', async () => {
    await journal();
    const { editor } = await openEntry('Today');
    type(editor, ' [[Trip#Day 2');
    await waitFor(() => expect(rows()).toHaveLength(1));
    await userEvent.click(rows()[0]!);
    await userEvent.click(await screen.findByRole('button', { name: /^Trip › Day 2/ }));

    await waitFor(() => {
      const trip = (document.querySelector('.editor-body .ProseMirror') as unknown as { editor: Editor }).editor;
      const { $from } = trip.state.selection;
      expect($from.parent.type.name).toBe('heading');
      expect($from.parent.textContent).toBe('Day 2');
    });
  });

  it('says so when the section has gone, and still opens the entry', async () => {
    const backend = await journal();
    const { editor } = await openEntry('Today');
    type(editor, ' [[Trip#Day 2');
    await waitFor(() => expect(rows()).toHaveLength(1));
    await userEvent.click(rows()[0]!);
    await screen.findByRole('button', { name: /^Trip › Day 2/ });

    backend.seed({ docId: TRIP, title: 'Trip', bodyState: body(['# Lisbon', 'First.']) });
    await userEvent.click(within(tree()).getByRole('button', { name: /^Monday/ }));
    await openEntry('Today');
    const chip = await screen.findByRole('button', { name: /^Trip, link to an entry/ });
    await waitFor(() => expect(document.getElementById(chip.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/no longer there; opens at the top/));
  });

  it('copies a link to the section the cursor is in, from the editor’s menu', async () => {
    await journal();
    const { prose, editor } = await openEntry('Trip');
    select(editor, 'Day 2');
    editor.commands.setTextSelection(editor.state.selection.from);
    const data = new Map<string, string>();
    const exec = vi.spyOn(document, 'execCommand').mockImplementation((command) => {
      if (command !== 'copy') return false;
      const event = new Event('copy') as ClipboardEvent;
      Object.defineProperty(event, 'clipboardData', { value: { setData: (t: string, v: string) => data.set(t, v), getData: (t: string) => data.get(t) ?? '' } });
      document.dispatchEvent(event);
      return true;
    });
    fireEvent.contextMenu(prose, { clientX: 0, clientY: 0 });
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Copy link to this section' }));
    expect(exec).toHaveBeenCalledWith('copy');
    const anchor = ((editor.getJSON() as Plain).content ?? []).find((b) => b.type === 'heading' && b.content?.[0]?.text === 'Day 2')?.attrs?.['anchor'];
    expect(data.get('text/plain')).toBe(`wrenmi:entry/${TRIP}#${String(anchor)}`);
  });
});

describe('what can be done to selected writing', () => {
  it('shows the bar over a selection, and its buttons format the words', async () => {
    await journal();
    const { editor } = await openEntry('Today');
    expect(screen.queryByRole('toolbar', { name: 'Selected text' })).toBeNull();
    select(editor, 'today');
    const bar = await screen.findByRole('toolbar', { name: 'Selected text' });
    await userEvent.click(within(bar).getByRole('button', { name: 'Bold' }));
    await userEvent.click(within(bar).getByRole('button', { name: 'Highlight' }));
    const words = inlineOf(editor).find((n) => n.text === 'today');
    expect(words?.marks?.map((m) => m.type).sort()).toEqual(['bold', 'highlight']);
    expect(within(bar).getByRole('button', { name: 'Bold' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('shows no bar for a selection with no words in it', async () => {
    await journal();
    const { editor } = await openEntry('Trip');
    let end = 0;
    editor.state.doc.forEach((node, offset, i) => {
      if (i === 1) end = offset + node.nodeSize - 1;
    });
    editor.chain().focus().setTextSelection({ from: end, to: end + 2 }).run();
    await new Promise((r) => setTimeout(r, 50));
    expect(editor.state.selection.empty).toBe(false);
    expect(screen.queryByRole('toolbar', { name: 'Selected text' })).toBeNull();
  });

  it('puts the bar away on Escape, and brings it back for the next selection', async () => {
    await journal();
    const { prose, editor } = await openEntry('Today');
    select(editor, 'today');
    await screen.findByRole('toolbar', { name: 'Selected text' });
    fireEvent.keyDown(prose, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Selected text' })).toBeNull());
    select(editor, 'Writing');
    await screen.findByRole('toolbar', { name: 'Selected text' });
  });

  it('makes the selection a web link, taking example.org to mean https://', async () => {
    await journal();
    const { editor } = await openEntry('Today');
    select(editor, 'today');
    await userEvent.click(within(await screen.findByRole('toolbar', { name: 'Selected text' })).getByRole('button', { name: 'Link' }));
    const field = await screen.findByRole('textbox', { name: 'Web address' });
    await userEvent.type(field, 'javascript:alert(1){Enter}');
    expect((await screen.findByRole('alert')).textContent).toMatch(/A web address looks like/);
    await userEvent.clear(field);
    await userEvent.type(field, 'example.org/day{Enter}');
    const words = inlineOf(editor).find((n) => n.text === 'today');
    expect(words?.marks?.find((m) => m.type === 'link')?.attrs?.['href']).toBe('https://example.org/day');
  });

  it('a web link opens from its bar and never from a click in the writing', async () => {
    await journal();
    const { prose, editor } = await openEntry('Today');
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    select(editor, 'today');
    editor.chain().setLink({ href: 'https://example.org' }).run();
    fireEvent.click(prose.querySelector('a')!);
    expect(open).not.toHaveBeenCalled();

    editor.commands.setTextSelection(editor.state.selection.from + 2);
    const bar = await screen.findByRole('toolbar', { name: 'Link' });
    expect(within(bar).getByText('https://example.org')).toBeTruthy();
    await userEvent.click(within(bar).getByRole('button', { name: 'Open' }));
    expect(open).toHaveBeenCalledWith('https://example.org', '_blank', 'noopener,noreferrer');
    await userEvent.click(within(bar).getByRole('button', { name: 'Remove link' }));
    expect(inlineOf(editor).some((n) => n.marks?.some((m) => m.type === 'link'))).toBe(false);
  });

  it('links the selected words to an entry, keeping them as the link’s own, with Ctrl+K', async () => {
    await journal();
    const { prose, editor } = await openEntry('Today');
    select(editor, 'today');
    fireEvent.keyDown(prose, { key: 'k', ctrlKey: true });
    await userEvent.click(await screen.findByRole('radio', { name: /Journal link/ }));
    await userEvent.type(screen.getByRole('combobox', { name: 'Entry or notebook to link to' }), 'Mon{Enter}');
    expect(screen.queryByRole('combobox', { name: 'Section to link to' })).toBeNull();
    await saveLink();
    await waitFor(() =>
      expect(inlineOf(editor).find((n) => n.type === 'wrenmiLink')?.attrs).toEqual({ kind: 'entry', docId: MONDAY, label: 'today', anchor: null, blobId: null }),
    );
    expect(inlineOf(editor).some((n) => n.text?.includes('today') === true)).toBe(false);
  });

  it('takes a copied journal link pasted in either field, and a web address pasted on the journal side', async () => {
    await journal();
    const { editor } = await openEntry('Today');
    select(editor, 'today');
    await userEvent.click(within(await screen.findByRole('toolbar', { name: 'Selected text' })).getByRole('button', { name: 'Link' }));
    await userEvent.click(await screen.findByRole('textbox', { name: 'Web address' }));
    await userEvent.paste(`wrenmi:entry/${MONDAY}`);
    await waitFor(() => expect(screen.getByRole('radio', { name: /Journal link/ })).toHaveProperty('checked', true));
    await within(screen.getByRole('dialog', { name: /link$/ })).findByRole('button', { name: /Monday/ });
    await saveLink();
    await waitFor(() => expect(inlineOf(editor).find((n) => n.type === 'wrenmiLink')?.attrs).toMatchObject({ kind: 'entry', docId: MONDAY, label: 'today' }));

    editor.commands.insertContent(' more');
    select(editor, 'more');
    fireEvent.keyDown(editor.view.dom, { key: 'k', ctrlKey: true });
    await userEvent.click(await screen.findByRole('radio', { name: /Journal link/ }));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Entry or notebook to link to' }));
    await userEvent.paste('https://example.org/day');
    await waitFor(() => expect(screen.getByRole('radio', { name: /Web link/ })).toHaveProperty('checked', true));
    expect(screen.getByRole('textbox', { name: 'Web address' })).toHaveProperty('value', 'https://example.org/day');
    await saveLink();
    await waitFor(() => expect(inlineOf(editor).find((n) => n.text === 'more')?.marks?.find((m) => m.type === 'link')?.attrs?.['href']).toBe('https://example.org/day'));
  });

  it('says so when a pasted journal link goes to nothing here', async () => {
    await journal();
    const { editor } = await openEntry('Today');
    select(editor, 'today');
    fireEvent.keyDown(editor.view.dom, { key: 'k', ctrlKey: true });
    await userEvent.click(await screen.findByRole('radio', { name: /Journal link/ }));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Entry or notebook to link to' }));
    await userEvent.paste(`wrenmi:entry/${'e'.repeat(32)}`);
    expect((await screen.findByRole('alert')).textContent).toBe('Nothing in this journal has that link.');
  });

  it('keeps the link box open when the focus leaves the writing, and its two kinds work', async () => {
    await journal();
    const { editor } = await openEntry('Today');
    select(editor, 'today');
    await userEvent.click(within(await screen.findByRole('toolbar', { name: 'Selected text' })).getByRole('button', { name: 'Link' }));
    await screen.findByRole('textbox', { name: 'Web address' });
    (document.activeElement as HTMLElement | null)?.blur();
    editor.commands.blur();
    await new Promise((r) => setTimeout(r, 20));
    await userEvent.click(screen.getByRole('radio', { name: /Journal link/ }));
    await userEvent.type(await screen.findByRole('combobox', { name: 'Entry or notebook to link to' }), 'Mon{Enter}');
    await saveLink();
    await waitFor(() => expect(inlineOf(editor).find((n) => n.type === 'wrenmiLink')?.attrs).toMatchObject({ docId: MONDAY, label: 'today' }));
  });

  it('closes the link box on a press outside it', async () => {
    await journal();
    const { editor } = await openEntry('Today');
    select(editor, 'today');
    fireEvent.keyDown(editor.view.dom, { key: 'k', ctrlKey: true });
    await screen.findByRole('textbox', { name: 'Web address' });
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Web address' })).toBeNull());
  });

  it('edits a link chip from its right-click: its words alone, then where it goes, and removes it keeping its words', async () => {
    const backend = await journal();
    const { prose, editor } = await openEntry('Today');
    type(editor, ' [[Monday]]');
    const chip = await screen.findByRole('button', { name: /^Monday, link to an entry/ });

    fireEvent.contextMenu(chip, { clientX: 40, clientY: 40 });
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Edit link/ }));
    const words = await screen.findByRole('textbox', { name: 'Words the link shows' });
    expect((words as HTMLInputElement).placeholder).toBe('Monday');
    await userEvent.type(words, 'the start of the week{Enter}');
    await waitFor(() => expect(inlineOf(editor).find((n) => n.type === 'wrenmiLink')?.attrs).toMatchObject({ docId: MONDAY, label: 'the start of the week' }));

    fireEvent.contextMenu(await screen.findByRole('button', { name: /^the start of the week, link/ }), { clientX: 40, clientY: 40 });
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Edit link/ }));
    await userEvent.click(await screen.findByRole('button', { name: /^Change where it goes/ }));
    await userEvent.type(await screen.findByRole('combobox', { name: 'Entry or notebook to link to' }), 'Trip');
    await userEvent.click(await screen.findByRole('option', { name: /^Trip/ }));
    const section = await screen.findByRole('combobox', { name: 'Section to link to' });
    expect(within(section).getAllByRole('option')[0]!.textContent).toBe('Default: start of the entry');
    await userEvent.selectOptions(section, within(section).getByRole('option', { name: /Day 2/ }));
    await saveLink();
    await waitFor(() => expect(anchorsOf(backend, TRIP)[1]).toMatch(/^[0-9a-f]{12}$/), { timeout: 5000 });
    await waitFor(() => expect(inlineOf(editor).find((n) => n.type === 'wrenmiLink')?.attrs).toMatchObject({ docId: TRIP, label: 'the start of the week' }));
    expect(inlineOf(editor).find((n) => n.type === 'wrenmiLink')?.attrs?.['anchor']).toBe(anchorsOf(backend, TRIP)[1]);

    fireEvent.contextMenu(await screen.findByRole('button', { name: /^the start of the week, link/ }), { clientX: 40, clientY: 40 });
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove link' }));
    await waitFor(() => expect(inlineOf(editor).some((n) => n.type === 'wrenmiLink')).toBe(false));
    expect(editor.getText()).toContain('the start of the week');
    void prose;
  });

  it('keeps *Change* when the journal’s links are read again while the box is open', async () => {
    const backend = await journal();
    const { editor } = await openEntry('Today');
    type(editor, ' [[Monday]]');
    const chip = await screen.findByRole('button', { name: /^Monday, link to an entry/ });
    const saves = backend.countOf('PATCH', `/entries/${TODAY}`);
    fireEvent.contextMenu(chip, { clientX: 40, clientY: 40 });
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Edit link/ }));
    await userEvent.click(await screen.findByRole('button', { name: /^Change where it goes/ }));
    await screen.findByRole('combobox', { name: 'Entry or notebook to link to' });
    await waitFor(() => expect(backend.countOf('PATCH', `/entries/${TODAY}`)).toBeGreaterThan(saves), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole('combobox', { name: 'Entry or notebook to link to' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Section to link to' })).toBeNull();
  });

  it('keeps the section list when autosave finishes while the box is open', async () => {
    const backend = await journal();
    const request = backend.request.bind(backend);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(backend, 'request').mockImplementation(async (method, path, sent) => {
      if (method === 'PATCH' && path.includes(TODAY)) await held;
      return request(method, path, sent);
    });
    const { editor } = await openEntry('Today');
    type(editor, ' [[Monday]]');
    const chip = await screen.findByRole('button', { name: /^Monday, link to an entry/ });
    const saves = backend.countOf('PATCH', `/entries/${TODAY}`);
    fireEvent.contextMenu(chip, { clientX: 40, clientY: 40 });
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Edit link/ }));
    await userEvent.click(await screen.findByRole('button', { name: /^Change where it goes/ }));
    await userEvent.type(await screen.findByRole('combobox', { name: 'Entry or notebook to link to' }), 'Trip');
    await userEvent.click(await screen.findByRole('option', { name: /^Trip/ }));
    const section = await screen.findByRole('combobox', { name: 'Section to link to' });
    expect(backend.countOf('PATCH', `/entries/${TODAY}`)).toBe(saves);
    release();
    await waitFor(() => expect(backend.countOf('PATCH', `/entries/${TODAY}`)).toBeGreaterThan(saves), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(section.isConnected).toBe(true);
  });

  it('changes a web link’s words and address from Edit', async () => {
    await journal();
    const { editor } = await openEntry('Today');
    select(editor, 'today');
    editor.chain().setLink({ href: 'https://example.org' }).run();
    editor.commands.setTextSelection(editor.state.selection.from + 2);
    await userEvent.click(within(await screen.findByRole('toolbar', { name: 'Link' })).getByRole('button', { name: 'Edit' }));
    const words = await screen.findByRole('textbox', { name: 'Words the link shows' });
    expect((words as HTMLInputElement).value).toBe('today');
    await userEvent.clear(words);
    await userEvent.type(words, 'this morning');
    const address = screen.getByRole('textbox', { name: 'Web address' });
    await userEvent.clear(address);
    await userEvent.type(address, 'example.com{Enter}');
    const linked = inlineOf(editor).find((n) => n.marks?.some((m) => m.type === 'link'));
    expect(linked?.text).toBe('this morning');
    expect(linked?.marks?.find((m) => m.type === 'link')?.attrs?.['href']).toBe('https://example.com');
  });

  it('offers only Paste, Select all and Attach on right-click with nothing selected', async () => {
    await journal();
    const { prose, editor } = await openEntry('Today');
    editor.commands.setTextSelection(1);
    fireEvent.contextMenu(prose, { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole('menu', { name: 'Writing' });
    expect(Array.from(menu.querySelectorAll('[role^="menuitem"]'), (i) => i.textContent?.replace(/Ctrl\+.*/, '').trim())).toEqual([
      'Paste',
      'Select all',
      'Attach›',
    ]);
    await userEvent.click(within(menu).getByRole('menuitem', { name: /^Select all/ }));
    expect(screen.queryByRole('menu', { name: 'Writing' })).toBeNull();
    const { from, to } = editor.state.selection;
    expect(editor.state.doc.textBetween(from, to)).toBe(editor.state.doc.textContent);
  });

  it('offers Cut, Copy, Paste and the formatting on right-click, and closes on Escape', async () => {
    await journal();
    const { prose, editor } = await openEntry('Today');
    select(editor, 'today');
    fireEvent.contextMenu(prose, { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole('menu', { name: 'Writing' });
    expect(Array.from(menu.querySelectorAll('[role^="menuitem"]'), (i) => i.textContent?.replace(/Ctrl\+.*/, '').trim())).toEqual([
      'Cut',
      'Copy',
      'Paste',
      'Bold',
      'Italic',
      'Underline',
      'Highlight›',
      'More styles›',
      'Link…',
      'Attach›',
    ]);
    await userEvent.click(within(menu).getByRole('menuitemcheckbox', { name: /^Italic/ }));
    expect(inlineOf(editor).find((n) => n.text === 'today')?.marks?.map((m) => m.type)).toEqual(['italic']);

    fireEvent.contextMenu(prose, { clientX: 40, clientY: 40 });
    await userEvent.click(within(await screen.findByRole('menu', { name: 'Writing' })).getByRole('menuitem', { name: /^Attach/ }));
    const attach = screen.getByRole('menu', { name: 'Attach' });
    expect(Array.from(attach.querySelectorAll('[role="menuitem"]'), (i) => i.textContent)).toEqual(['Image…', 'Audio…', 'File…']);
    const picker = screen.getByLabelText('Add file') as HTMLInputElement;
    let opened = false;
    picker.addEventListener('click', () => (opened = true));
    await userEvent.click(within(attach).getByRole('menuitem', { name: 'File…' }));
    expect(opened).toBe(true);
    expect(screen.queryByRole('menu', { name: 'Writing' })).toBeNull();

    fireEvent.contextMenu(prose, { clientX: 40, clientY: 40 });
    const again = await screen.findByRole('menu', { name: 'Writing' });
    await userEvent.click(within(again).getByRole('menuitem', { name: /^More styles/ }));
    const more = screen.getByRole('menu', { name: 'More styles' });
    expect(Array.from(more.querySelectorAll('[role^="menuitem"]'), (i) => i.textContent?.replace(/Ctrl\+.*/, '').trim())).toEqual([
      'Strikethrough',
      'Superscript',
      'Subscript',
      'Code',
      'Formula',
    ]);
    await userEvent.click(within(more).getByRole('menuitemcheckbox', { name: /^Strikethrough/ }));
    expect(inlineOf(editor).find((n) => n.text === 'today')?.marks?.map((m) => m.type)).toEqual(['italic', 'strike']);

    fireEvent.contextMenu(prose, { clientX: 40, clientY: 40 });
    await userEvent.click(within(await screen.findByRole('menu', { name: 'Writing' })).getByRole('menuitem', { name: /^Highlight/ }));
    const colours = screen.getByRole('menu', { name: 'Highlight' });
    expect(within(colours).getAllByRole('menuitemradio').map((b) => b.getAttribute('aria-label'))).toEqual(['Yellow', 'Green', 'Blue', 'Pink', 'Orange']);
    await userEvent.click(within(colours).getByRole('menuitemradio', { name: 'Green' }));
    expect(inlineOf(editor).find((n) => n.text === 'today')?.marks?.find((m) => m.type === 'highlight')?.attrs).toEqual({ colour: 'green' });
    fireEvent.contextMenu(prose, { clientX: 40, clientY: 40 });
    await userEvent.click(within(await screen.findByRole('menu', { name: 'Writing' })).getByRole('menuitem', { name: /^Highlight/ }));
    expect(within(screen.getByRole('menu', { name: 'Highlight' })).getByRole('menuitemradio', { name: 'Green' }).getAttribute('aria-checked')).toBe('true');
    await userEvent.click(within(screen.getByRole('menu', { name: 'Highlight' })).getByRole('menuitemradio', { name: 'Green' }));
    expect(inlineOf(editor).find((n) => n.text === 'today')?.marks?.some((m) => m.type === 'highlight')).toBe(false);

    fireEvent.contextMenu(prose, { clientX: 40, clientY: 40 });
    await screen.findByRole('menu', { name: 'Writing' });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: 'Writing' })).toBeNull());
  });

  it('offers the highlight colours under the bar’s H on hover', async () => {
    await journal();
    const { editor } = await openEntry('Today');
    select(editor, 'today');
    const bar = await screen.findByRole('toolbar', { name: 'Selected text' });
    await userEvent.hover(within(bar).getByRole('button', { name: 'Highlight' }));
    const colours = within(bar).getByRole('group', { name: 'Highlight colours' });
    await userEvent.click(within(colours).getByRole('button', { name: 'Pink' }));
    expect(inlineOf(editor).find((n) => n.text === 'today')?.marks?.find((m) => m.type === 'highlight')?.attrs).toEqual({ colour: 'pink' });
    await userEvent.click(within(bar).getByRole('button', { name: 'Highlight' }));
    await userEvent.click(within(bar).getByRole('button', { name: 'Highlight' }));
    expect(inlineOf(editor).find((n) => n.text === 'today')?.marks?.find((m) => m.type === 'highlight')?.attrs).toEqual({ colour: null });
  });

  it('reads web addresses and link words strictly', () => {
    expect(webAddress('example.org')).toBe('https://example.org');
    expect(webAddress('http://a.test/x')).toBe('http://a.test/x');
    expect(webAddress('mailto:me@example.org')).toBe('mailto:me@example.org');
    expect(webAddress('javascript:alert(1)')).toBeNull();
    expect(webAddress('file:///etc/passwd')).toBeNull();
    expect(webAddress('two words')).toBeNull();
    expect(labelOf('  that   day ')).toBe('that day');
    expect(labelOf('a [b]')).toBeNull();
  });
});
