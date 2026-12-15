// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import type { StoredAttachment } from '@wrenmi/api-contract';

import { linkText, parseLink } from './entry-link.js';
import { fakeBackend } from './fake-backend.js';
import { goTo, openJournal } from './test-nav.js';

afterEach(cleanup);

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

const HERE = 'a'.repeat(32);
const THERE = 'b'.repeat(32);
const SHEET = 'c'.repeat(32);
const PHOTO = 'd'.repeat(32);

function stored(blobId: string, mediaType: string, name: string): readonly [string, StoredAttachment] {
  return [
    blobId,
    {
      blobId,
      mediaType,
      byteLength: 40_000,
      createdAt: 1_756_000_000_000,
      storedAs: 'as-supplied',
      metadata: 'unknown',
      name,
      references: 1,
    },
  ];
}

function body(...nodes: readonly { name: string; attrs: Record<string, string> }[]): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [
    new Y.XmlText('see '),
    ...nodes.map(({ name, attrs }) => {
      const element = new Y.XmlElement(name);
      for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
      return element;
    }),
  ]);
  doc.getXmlFragment('body').insert(0, [paragraph]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

const fileLink = (blobId: string, entry: string) => ({ name: 'wrenmiLink', attrs: { kind: 'file', blobId, docId: entry } });
const tree = () => screen.getByRole('list', { name: 'Notebooks and entries' });

let copied: Map<string, string>;
beforeEach(() => {
  copied = new Map();
  document.execCommand = vi.fn((command: string) => {
    if (command !== 'copy') return false;
    const event = new Event('copy', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: { setData: (type: string, value: string) => copied.set(type, value) },
    });
    document.dispatchEvent(event);
    return true;
  });
});
beforeAll(() => {
  URL.createObjectURL ??= () => 'blob:preview';
  URL.revokeObjectURL ??= () => undefined;
});

describe('the link text', () => {
  it('names the file, and after it the entry it was copied from: nothing but two random ids', () => {
    const target = { kind: 'file' as const, docId: SHEET, entry: THERE };
    expect(linkText(target)).toBe(`wrenmi:file/${SHEET}#${THERE}`);
    expect(parseLink(linkText(target))).toEqual(target);
    expect(parseLink(`wrenmi:file/${SHEET}`)).toEqual({ kind: 'file', docId: SHEET });
  });

  it('refuses anything that is not exactly one', () => {
    for (const text of [
      `wrenmi:file/${SHEET.slice(1)}`,
      `wrenmi:file/${SHEET}#${'e'.repeat(12)}`,
      `wrenmi:file/${SHEET}#${THERE} and more`,
      `wrenmi:files/${SHEET}`,
    ]) {
      expect(parseLink(text), text).toBeNull();
    }
  });
});

describe('a link to a file in an entry', () => {
  it('becomes a chip when pasted, carrying the file’s name', async () => {
    const backend = fakeBackend({ storage: [stored(SHEET, 'application/vnd.ms-excel', 'Budget.xls')] });
    backend.seed({ docId: HERE, title: 'Monday' });
    await openJournal(backend);
    await userEvent.click(await within(tree()).findByText('Monday'));
    const prose = await waitFor(() => {
      const found = document.querySelector('.ProseMirror');
      if (found === null) throw new Error('no editor yet');
      return found;
    });
    fireEvent.paste(prose, {
      clipboardData: { files: [], types: ['text/plain'], getData: (type: string) => (type === 'text/plain' ? `wrenmi:file/${SHEET}#${THERE}` : '') },
    });
    expect(await screen.findByRole('button', { name: 'Budget.xls, link to a file' })).toBeTruthy();
  });

  it('is taken by the link box when pasted there, and placed over the words', async () => {
    const backend = fakeBackend({ storage: [stored(SHEET, 'application/vnd.ms-excel', 'Budget.xls')] });
    backend.seed({ docId: HERE, title: 'Monday', bodyState: body() });
    backend.seed({ docId: THERE, title: 'Accounts' });
    await openJournal(backend);
    await userEvent.click(await within(tree()).findByText('Monday'));
    const editor = await waitFor(() => {
      const found = document.querySelector('.ProseMirror') as unknown as { editor?: import('@tiptap/core').Editor } | null;
      if (found?.editor === undefined) throw new Error('no editor yet');
      return found.editor;
    });
    editor.chain().focus().setTextSelection({ from: 1, to: 4 }).run();
    fireEvent.keyDown(editor.view.dom, { key: 'k', ctrlKey: true });
    await userEvent.click(await screen.findByRole('textbox', { name: 'Web address' }));
    await userEvent.paste(`wrenmi:file/${SHEET}#${THERE}`);
    expect(await screen.findByRole('button', { name: 'Change where it goes: Budget.xls' })).toBeTruthy();
    await userEvent.click(within(screen.getByRole('dialog', { name: /link$/ })).getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'see, link to a file' })).toBeTruthy();
  });

  it('shows the file it goes to, and its kind, when the link is edited; Save keeps it and changes the words', async () => {
    const backend = fakeBackend({ storage: [stored(SHEET, 'application/vnd.ms-excel', 'Budget.xls'), stored(PHOTO, 'application/x-unheard-of', 'blob.bin')] });
    backend.seed({ docId: HERE, title: 'Monday', bodyState: body(fileLink(SHEET, THERE), fileLink(PHOTO, THERE)) });
    backend.seed({ docId: THERE, title: 'Accounts' });
    await openJournal(backend);
    await userEvent.click(await within(tree()).findByText('Monday'));

    fireEvent.contextMenu(await screen.findByRole('button', { name: 'Budget.xls, link to a file' }), { clientX: 40, clientY: 40 });
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Edit link/ }));
    const target = await screen.findByRole('button', { name: 'Change where it goes: Budget.xls' });
    expect(target.textContent).toContain('Excel spreadsheet');
    expect(screen.queryByRole('combobox', { name: 'Entry or notebook to link to' })).toBeNull();
    await userEvent.type(screen.getByRole('textbox', { name: 'Words the link shows' }), 'the budget');
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Edit link' })).getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'the budget, link to a file' });

    fireEvent.contextMenu(await screen.findByRole('button', { name: 'blob.bin, link to a file' }), { clientX: 40, clientY: 40 });
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Edit link/ }));
    expect((await screen.findByRole('button', { name: 'Change where it goes: blob.bin' })).textContent).toContain('Attachment');
  });

  it('says so when the file is not in this journal, and says nothing more', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: HERE, title: 'Monday', bodyState: body(fileLink(SHEET, THERE)) });
    await openJournal(backend);
    await userEvent.click(await within(tree()).findByText('Monday'));
    const chip = await screen.findByRole('button', { name: /^Missing file, link to a file$/ });
    expect(chip.getAttribute('aria-disabled')).toBe('true');
  });

  it('opens the entry it was copied from, at the file, which glows', async () => {
    const backend = fakeBackend({ storage: [stored(SHEET, 'application/vnd.ms-excel', 'Budget.xls')] });
    backend.seed({ docId: HERE, title: 'Monday', bodyState: body(fileLink(SHEET, THERE)) });
    backend.seed({ docId: THERE, title: 'Accounts', bodyState: body({ name: 'attachmentFile', attrs: { blobId: SHEET, name: 'Budget.xls' } }) });
    await openJournal(backend);
    await userEvent.click(await within(tree()).findByText('Monday'));
    await userEvent.click(await screen.findByRole('button', { name: 'Budget.xls, link to a file' }));
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Accounts'));
    expect(within(await screen.findByTestId('link-arrived')).getByRole('group', { name: 'File: Budget.xls' })).toBeTruthy();
  });

  it('opens the file’s preview when that entry no longer shows it', async () => {
    const backend = fakeBackend({ storage: [stored(PHOTO, 'image/jpeg', 'Harbour.jpg')] });
    backend.seed({ docId: HERE, title: 'Monday', bodyState: body(fileLink(PHOTO, THERE)) });
    backend.seed({ docId: THERE, title: 'Accounts' });
    await openJournal(backend);
    await userEvent.click(await within(tree()).findByText('Monday'));
    await userEvent.click(await screen.findByRole('button', { name: 'Harbour.jpg, link to a file' }));
    const dialog = await screen.findByRole('dialog', { name: 'Preview: Harbour.jpg' });
    expect(await within(dialog).findByRole('img', { name: 'Harbour.jpg' })).toBeTruthy();
  });
});

describe('copying a file’s link', () => {
  it('from a file in an entry: names the entry, and says so', async () => {
    const backend = fakeBackend({ storage: [stored(SHEET, 'application/vnd.ms-excel', 'Budget.xls')] });
    backend.seed({ docId: THERE, title: 'Accounts', bodyState: body({ name: 'attachmentFile', attrs: { blobId: SHEET, name: 'Budget.xls' } }) });
    await openJournal(backend);
    await userEvent.click(await within(tree()).findByText('Accounts'));
    const card = await screen.findByRole('group', { name: 'File: Budget.xls' });
    fireEvent.contextMenu(card);
    await userEvent.click(within(await screen.findByRole('menu', { name: 'File' })).getByRole('menuitem', { name: 'Copy link' }));
    expect(copied.get('text/plain')).toBe(`wrenmi:file/${SHEET}#${THERE}`);
    expect(await screen.findByText('Link to the file copied. Paste it into any entry in this journal.')).toBeTruthy();
  });

  it('from Settings › Storage › Files: the file alone', async () => {
    const backend = fakeBackend({ storage: [stored(SHEET, 'application/vnd.ms-excel', 'Budget.xls')] });
    await openJournal(backend);
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Settings', level: 1 });
    await goTo('Files');
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for this file' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Copy link' }));
    expect(copied.get('text/plain')).toBe(`wrenmi:file/${SHEET}`);
    expect(await screen.findByText('Link to the file copied. Paste it into any entry in this journal.')).toBeTruthy();
  });
});
