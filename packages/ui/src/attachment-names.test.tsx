// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';
import type { StoredAttachment } from '@wrenmi/api-contract';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { arrange } from './ManageAttachments.js';
import { openSettings } from './test-nav.js';

beforeEach(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

function file(id: string, mediaType: string, name: string | null, extra: Partial<StoredAttachment> = {}) {
  return [
    id,
    {
      blobId: id,
      mediaType,
      byteLength: 10_000,
      createdAt: 1_756_000_000_000,
      storedAs: 'as-supplied',
      metadata: 'unsupported',
      name,
      details: { description: null, tags: [] as string[], source: null } as StoredAttachment['details'],
      references: 1,
      ...extra,
    },
  ] as const;
}

const PDF = 'a'.repeat(32);
const SHEET = 'b'.repeat(32);
const DECK = 'c'.repeat(32);
const PICTURE = 'd'.repeat(32);
const ZIP = 'e'.repeat(32);
const UNNAMED = 'f'.repeat(32);

const LISTED = [
  file(PDF, 'application/pdf', 'Receipt March.pdf'),
  file(SHEET, 'text/csv', 'Budget 2026.csv'),
  file(DECK, 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'Talk.pptx'),
  file(PICTURE, 'image/jpeg', 'Harbour at dawn', { metadata: 'present' }),
  file(ZIP, 'application/zip', 'Old receipts.zip'),
  file(UNNAMED, 'application/octet-stream', null),
];

describe('finding attachments by name and kind', () => {
  const all = LISTED.map(([, item]) => item);
  const ids = (found: readonly StoredAttachment[]) => found.map((a) => a.blobId).sort();

  it('finds by description, tag or web address too, and filters web pages by where they came from', () => {
    const said = (id: string, details: StoredAttachment['details']): StoredAttachment => ({ ...LISTED.find(([key]) => key === id)![1], details });
    const files = [
      said(PDF, { description: 'Paid by card', tags: ['taxes'], source: null }),
      said(SHEET, { description: null, tags: [], source: { kind: 'web', address: 'https://news.example/rivers', savedAt: 1 } }),
      ...all.filter((a) => a.blobId !== PDF && a.blobId !== SHEET),
    ];
    expect(ids(arrange(files, 'all', 'largest', 'by card'))).toEqual([PDF]);
    expect(ids(arrange(files, 'all', 'largest', 'TAXES'))).toEqual([PDF]);
    expect(ids(arrange(files, 'all', 'largest', 'news.example'))).toEqual([SHEET]);
    expect(ids(arrange(files, 'web', 'largest'))).toEqual([SHEET]);
    expect(ids(arrange(files, 'all', 'largest', '', 'taxes'))).toEqual([PDF]);
    expect(ids(arrange(files, 'web', 'largest', '', 'taxes'))).toEqual([]);
  });

  it('finds by part of a name, in any case, and never a file with no name', () => {
    expect(ids(arrange(all, 'all', 'largest', 'RECEIPT'))).toEqual([PDF, ZIP].sort());
    expect(ids(arrange(all, 'all', 'largest', '  '))).toHaveLength(all.length);
  });

  it("filters by kind, the others being other files", () => {
    expect(ids(arrange(all, 'pdf', 'largest'))).toEqual([PDF]);
    expect(ids(arrange(all, 'spreadsheet', 'largest'))).toEqual([SHEET]);
    expect(ids(arrange(all, 'presentation', 'largest'))).toEqual([DECK]);
    expect(ids(arrange(all, 'archive', 'largest'))).toEqual([ZIP]);
    expect(ids(arrange(all, 'photos', 'largest'))).toEqual([PICTURE]);
    expect(ids(arrange(all, 'other', 'largest'))).toEqual([UNNAMED]);
    expect(ids(arrange(all, 'archive', 'largest', 'receipt'))).toEqual([ZIP]);
  });
});

async function openManage(backend: FakeBackend) {
  const user = userEvent.setup();
  await openSettings(backend, 'Storage');
  await screen.findByText(/stored in this journal/);
  await user.click(await screen.findByRole('button', { name: 'Manage attachments…' }));
  await screen.findByRole('heading', { name: 'Files', level: 2 });
  return user;
}

const rows = () => within(document.querySelector<HTMLElement>('.manage-attachments ul.attachment-list') ?? document.body);

describe('Existing attachments, by name', () => {
  it('shows each file by its name, and by its kind where it has none', async () => {
    await openManage(fakeBackend({ storage: [...LISTED] }));
    expect(await screen.findByText('Receipt March.pdf')).toBeTruthy();
    expect(screen.getByText('Harbour at dawn')).toBeTruthy();
    expect(document.querySelector('.attachment-name.unnamed')?.textContent).toBe('File');
  });

  it('narrows the list by a name typed into Find, and by a kind', async () => {
    const user = await openManage(fakeBackend({ storage: [...LISTED] }));
    await user.type(await screen.findByRole('searchbox', { name: 'Find attachments by name' }), 'receipt');
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(2));
    await user.selectOptions(screen.getByRole('combobox', { name: /Filter/ }), 'PDFs');
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(1));
    expect(screen.getByText('Receipt March.pdf')).toBeTruthy();
  });

  it('renames a file from its row, and the list shows the new name', async () => {
    const backend = fakeBackend({ storage: [file(PDF, 'application/pdf', 'Receipt March.pdf')] });
    const user = await openManage(backend);
    await user.click(await screen.findByRole('button', { name: 'Actions for this file' }));
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
    await user.click(screen.getByRole('menuitem', { name: 'Name and description…' }));
    const field = within(await screen.findByRole('dialog', { name: 'Name and description' })).getByRole('textbox', { name: 'Name' });
    expect((field as HTMLInputElement).value).toBe('Receipt March.pdf');
    await user.clear(field);
    await user.type(field, 'Tax receipt{Enter}');

    expect(await screen.findByText('Tax receipt')).toBeTruthy();
    expect(backend.bodyOf('PUT', `/attachments/${PDF}/name`)).toEqual({ name: 'Tax receipt' });
  });

  it('writes nothing for Escape, or for the name it already has', async () => {
    const backend = fakeBackend({ storage: [file(PDF, 'application/pdf', 'Receipt March.pdf')] });
    const user = await openManage(backend);
    const actions = await screen.findByRole('button', { name: 'Actions for this file' });
    const naming = async () => {
      await user.click(actions);
      await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
      await user.click(screen.getByRole('menuitem', { name: 'Name and description…' }));
      return within(await screen.findByRole('dialog', { name: 'Name and description' })).getByRole('textbox', { name: 'Name' });
    };
    await user.type(await naming(), ' again{Escape}');
    await user.type(await naming(), '{Enter}');
    expect(backend.countOf('PUT', '/name')).toBe(0);
    expect(rows().getByText('Receipt March.pdf')).toBeTruthy();
  });
});

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function bodyWithTwice(blobId: string, nodeName: string): string {
  const doc = new Y.Doc();
  const lines = [0, 1].map(() => {
    const node = new Y.XmlElement('attachmentFile');
    node.setAttribute('blobId', blobId);
    node.setAttribute('name', nodeName);
    const line = new Y.XmlElement('paragraph');
    line.insert(0, [node]);
    return line;
  });
  doc.getXmlFragment('body').insert(0, lines);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

describe('a file card, by the file\'s name', () => {
  async function openEntry(backend: FakeBackend, nodeName: string, ownName?: string) {
    const made = await backend.request('POST', '/attachments', {
      mediaType: 'application/pdf',
      data: btoa('%PDF-1.7 a receipt'),
      ...(ownName === undefined ? {} : { name: ownName }),
    });
    const blobId = (made.body as { blobId: string }).blobId;
    backend.seed({ docId: '1'.repeat(32), title: 'Tax year', bodyState: bodyWithTwice(blobId, nodeName) });
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    await user.click(await within(screen.getByRole('list', { name: 'Notebooks and entries' })).findByText('Tax year'));
    return { user, blobId };
  }
  const cardNames = () => [...document.querySelectorAll('.editor-body .file-card-name')].map((n) => n.textContent);

  it("shows the file's own name over the one its node was given", async () => {
    await openEntry(fakeBackend(), 'scan_0042.pdf', 'Receipt March.pdf');
    await waitFor(() => expect(cardNames()).toEqual(['Receipt March.pdf', 'Receipt March.pdf']));
  });

  it("falls back to the node's name for a file with none of its own", async () => {
    await openEntry(fakeBackend(), 'scan_0042.pdf');
    await waitFor(() => expect(cardNames()).toEqual(['scan_0042.pdf', 'scan_0042.pdf']));
  });

  it('renames from one card, and every card of that file takes the name at once', async () => {
    const backend = fakeBackend();
    const { user, blobId } = await openEntry(backend, 'scan_0042.pdf', 'Receipt March.pdf');
    await waitFor(() => expect(cardNames()).toEqual(['Receipt March.pdf', 'Receipt March.pdf']));

    await user.click(screen.getAllByRole('button', { name: 'More for Receipt March.pdf' })[0]!);
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
    await user.click(screen.getByRole('menuitem', { name: 'Name and description…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Name and description' });
    const field = within(dialog).getByRole('textbox', { name: 'Name' });
    await user.clear(field);
    await user.type(field, 'Tax receipt{Enter}');

    await waitFor(() => expect(cardNames()).toEqual(['Tax receipt', 'Tax receipt']));
    expect(backend.bodyOf('PUT', `/attachments/${blobId}/name`)).toEqual({ name: 'Tax receipt' });
  });
});
