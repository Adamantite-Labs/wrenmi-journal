// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';

interface Asked {
  saved: unknown[];
  savedAll: unknown[];
  viewer: { action: string; [key: string]: unknown }[];
  closed: (() => void) | null;
  link: ((address: string) => void) | null;
  state: ((state: { page: number; pages: number; kept: number }) => void) | null;
  opened: string[];
}
let asked: Asked;

function host(): void {
  asked = { saved: [], savedAll: [], viewer: [], closed: null, link: null, state: null, opened: [] };
  window.open = ((url: string) => {
    asked.opened.push(url);
    return null;
  }) as typeof window.open;
  (globalThis as { wrenmi?: unknown }).wrenmi = {
    saveAttachment: (request: unknown) => {
      asked.saved.push(request);
      return Promise.resolve({ outcome: 'written', files: 1, bytes: 10 });
    },
    saveAttachments: (request: unknown) => {
      asked.savedAll.push(request);
      return Promise.resolve({ outcome: 'written', files: 3, bytes: 30 });
    },
    pdfView: (request: { action: string }) => {
      asked.viewer.push(request);
      if (request.action === 'choose') return Promise.resolve({ outcome: 'choosing', pages: 3 });
      if (request.action === 'keep') return Promise.resolve({ outcome: 'kept', pdf: new TextEncoder().encode('%PDF-1.7 kept'), kept: 1, of: 3 });
      return Promise.resolve(request.action === 'open' ? { outcome: 'shown' } : { outcome: 'done' });
    },
    onPdfViewClosed: (listener: () => void) => {
      asked.closed = listener;
      return () => {
        asked.closed = null;
      };
    },
    onPdfViewLink: (listener: (address: string) => void) => {
      asked.link = listener;
      return () => {
        asked.link = null;
      };
    },
    onPdfViewState: (listener: (state: { page: number; pages: number; kept: number }) => void) => {
      asked.state = listener;
      return () => {
        asked.state = null;
      };
    },
  };
}

beforeEach(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

async function store(backend: FakeBackend, mediaType: string, text: string): Promise<string> {
  const reply = await backend.request('POST', '/attachments', { mediaType, data: btoa(text) });
  return (reply.body as { blobId: string }).blobId;
}

function bodyWith(files: readonly { blobId: string; name: string; kind?: string }[]): string {
  const doc = new Y.Doc();
  const words = new Y.XmlElement('paragraph');
  words.insert(0, [new Y.XmlText('The receipts.')]);
  const lines = files.map(({ blobId, name, kind }) => {
    const node = new Y.XmlElement(kind ?? 'attachmentFile');
    node.setAttribute('blobId', blobId);
    node.setAttribute(kind === 'attachmentImage' ? 'alt' : 'name', name);
    const line = new Y.XmlElement('paragraph');
    line.insert(0, [node]);
    return line;
  });
  doc.getXmlFragment('body').insert(0, [words, ...lines]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

async function openEntry(backend: FakeBackend) {
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await screen.findByRole('button', { name: 'Add New Journal Entry' });
  await user.click(await within(screen.getByRole('list', { name: 'Notebooks and entries' })).findByText('Tax year'));
  return user;
}

async function twoFiles(backend: FakeBackend) {
  const pdf = await store(backend, 'application/pdf', '%PDF-1.7 a receipt');
  const csv = await store(backend, 'text/csv', 'a,b\n1,2\n');
  backend.seed({
    docId: 'a'.repeat(32),
    title: 'Tax year',
    bodyState: bodyWith([
      { blobId: pdf, name: 'Receipt.pdf' },
      { blobId: csv, name: 'Budget.csv' },
    ]),
  });
  return { pdf, csv };
}

describe('a file kept on an entry', () => {
  it('shows its name, kind and size, and reads none of its bytes to do it', async () => {
    host();
    const backend = fakeBackend();
    const { pdf, csv } = await twoFiles(backend);
    await openEntry(backend);
    const card = await screen.findByRole('group', { name: 'File: Receipt.pdf' });
    await waitFor(() => expect(within(card).getByText(/PDF document · /)).toBeTruthy());
    expect(within(await screen.findByRole('group', { name: 'File: Budget.csv' })).getByText(/CSV spreadsheet · /)).toBeTruthy();
    expect(card.querySelector('[data-kind="pdf"]')?.textContent).toBe('PDF');
    expect(await screen.findByRole('group', { name: 'File: Budget.csv' })).toBeTruthy();
    expect(backend.countOf('GET', `/attachments/${pdf}/about`)).toBeGreaterThan(0);
    expect(backend.calls.filter((c) => c.method === 'GET' && (c.path === `/attachments/${pdf}` || c.path === `/attachments/${csv}`))).toEqual([]);
  });

  it('offers a PDF’s preview only where the host has a viewer of its own, and nothing else’s but text', async () => {
    host();
    const backend = fakeBackend();
    await twoFiles(backend);
    const zip = await store(backend, 'application/zip', 'PK\u0003\u0004');
    backend.seed({ docId: 'b'.repeat(32), title: 'Archive', bodyState: bodyWith([{ blobId: zip, name: 'Photos.zip' }]) });
    const user = await openEntry(backend);
    await user.click(await screen.findByRole('button', { name: 'More for Budget.csv' }));
    expect(screen.getByRole('menuitem', { name: 'Preview' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Download spreadsheet…' })).toBeTruthy();
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(screen.queryByRole('menuitem', { name: 'Choose pages…' })).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(within(screen.getByRole('list', { name: 'Notebooks and entries' })).getByText('Archive'));
    await user.click(await screen.findByRole('button', { name: 'More for Photos.zip' }));
    expect(screen.queryByRole('menuitem', { name: 'Preview' })).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(within(screen.getByRole('list', { name: 'Notebooks and entries' })).getByText('Tax year'));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'More for Receipt.pdf' }));
    expect(await screen.findByRole('menuitem', { name: 'Preview' })).toBeTruthy();

    cleanup();
    delete (globalThis as { wrenmi?: unknown }).wrenmi;
    const bare = fakeBackend();
    await twoFiles(bare);
    const again = await openEntry(bare);
    await again.click(await screen.findByRole('button', { name: 'More for Receipt.pdf' }));
    const menu = await screen.findByRole('menu', { name: 'File' });
    expect(within(menu).queryByRole('menuitem', { name: 'Preview' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: 'Download PDF…' })).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: 'Remove from entry' })).toBeTruthy();
  });

  it('previews in the host’s viewer, kept over its frame, hidden under a question, and closed every way', async () => {
    host();
    const backend = fakeBackend();
    const { pdf } = await twoFiles(backend);
    const user = await openEntry(backend);
    await user.click(await screen.findByRole('button', { name: 'More for Receipt.pdf' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    const panel = await screen.findByRole('dialog', { name: 'Preview: Receipt.pdf' });
    await waitFor(() => expect(asked.viewer[0]).toMatchObject({ action: 'open', blobId: pdf, bounds: expect.any(Object) as object }));
    expect(backend.calls.filter((c) => c.method === 'GET' && c.path === `/attachments/${pdf}`)).toEqual([]);

    await user.click(within(panel).getByRole('button', { name: 'Zoom in' }));
    await waitFor(() => expect(asked.viewer.some((r) => r.action === 'zoom' && r['factor'] === 1.25)).toBe(true));

    await user.click(within(panel).getByRole('button', { name: 'Download PDF…' }));
    await screen.findByRole('dialog', { name: 'Download without encryption' });
    await waitFor(() => expect(asked.viewer.at(-1)).toEqual({ action: 'visible', visible: false }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(asked.viewer.at(-1)).toEqual({ action: 'visible', visible: true }));
    expect(asked.saved).toEqual([]);

    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Preview: Receipt.pdf' })).toBeNull());
    expect(asked.viewer.at(-1)).toEqual({ action: 'close' });

    await user.click(screen.getByRole('button', { name: 'More for Receipt.pdf' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    await screen.findByRole('dialog', { name: 'Preview: Receipt.pdf' });
    await waitFor(() => expect(asked.closed).not.toBeNull());
    asked.closed?.();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Preview: Receipt.pdf' })).toBeNull());
  });

  it('hides the viewer under the privacy cover', async () => {
    host();
    const backend = fakeBackend({ guidance: { coverOnBlur: true } });
    await twoFiles(backend);
    const user = await openEntry(backend);
    await user.click(await screen.findByRole('button', { name: 'More for Receipt.pdf' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    await screen.findByRole('dialog', { name: 'Preview: Receipt.pdf' });
    await waitFor(() => expect(asked.viewer.some((r) => r.action === 'open')).toBe(true));
    fireEvent.blur(window);
    await waitFor(() => expect(asked.viewer.at(-1)).toEqual({ action: 'visible', visible: false }));
    fireEvent.focus(window);
    await waitFor(() => expect(asked.viewer.at(-1)).toEqual({ action: 'visible', visible: true }));
  });

  it('saves a copy only after saying it will not be encrypted, and asks no more once told not to', async () => {
    host();
    const backend = fakeBackend();
    const { csv } = await twoFiles(backend);
    const user = await openEntry(backend);
    await user.click(await screen.findByRole('button', { name: 'More for Budget.csv' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Download spreadsheet…' }));
    const question = await screen.findByRole('dialog', { name: 'Download without encryption' });
    expect(asked.saved).toEqual([]);
    await user.click(within(question).getByRole('checkbox', { name: /Don.t show this again/ }));
    await user.click(within(question).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(asked.saved).toEqual([{ blobId: csv, name: 'Budget.csv' }]));
    expect(await screen.findByText('Downloaded')).toBeTruthy();
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ documentExport: { ask: false } }));

    await user.click(screen.getByRole('button', { name: 'More for Budget.csv' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Download spreadsheet…' }));
    await waitFor(() => expect(asked.saved).toHaveLength(2));
    expect(screen.queryByRole('dialog', { name: 'Download without encryption' })).toBeNull();
  });

  it('saves every file the entry shows at once — pictures and audio too — into a folder named after it', async () => {
    host();
    const backend = fakeBackend();
    const pdf = await store(backend, 'application/pdf', '%PDF-1.7');
    const photo = await store(backend, 'image/png', 'png');
    const clip = await store(backend, 'audio/mpeg', 'mp3');
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Tax year',
      bodyState: bodyWith([
        { blobId: pdf, name: 'Receipt.pdf' },
        { blobId: photo, name: 'Shop front', kind: 'attachmentImage' },
        { blobId: clip, name: 'Voice note', kind: 'attachmentAudio' },
      ]),
    });
    const user = await openEntry(backend);
    await user.click(await screen.findByRole('button', { name: 'Download attachments…' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Download without encryption' })).getByRole('button', { name: 'Download' }));
    await waitFor(() =>
      expect(asked.savedAll).toEqual([
        {
          title: 'Tax year',
          files: [
            { blobId: pdf, name: 'Receipt.pdf' },
            { blobId: photo, name: 'Shop front' },
            { blobId: clip, name: 'Voice note' },
          ],
        },
      ]),
    );
    expect(await screen.findByText('3 files downloaded')).toBeTruthy();
  });

  it('offers no *Download attachments…* on an entry with none', async () => {
    host();
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Tax year', bodyState: bodyWith([]) });
    await openEntry(backend);
    await screen.findByRole('textbox', { name: 'Entry text' });
    expect(screen.queryByRole('button', { name: 'Download attachments…' })).toBeNull();
  });

  it('adds any file from the toolbar as a card under its own name', async () => {
    host();
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Tax year', bodyState: bodyWith([]) });
    const user = await openEntry(backend);
    await screen.findByRole('textbox', { name: 'Entry text' });
    await user.upload(screen.getByLabelText('Add file'), new File(['a,b\n'], 'Budget 2026.csv', { type: 'text/csv' }));
    expect(await screen.findByRole('group', { name: 'File: Budget 2026.csv' })).toBeTruthy();
    expect(backend.bodyOf('POST', '/attachments')).toMatchObject({ mediaType: 'text/csv' });
  });
});

describe('a file in reading mode', () => {
  it('is previewed and downloaded, and its name, words, pages and place are not changed', async () => {
    host();
    const backend = fakeBackend();
    await twoFiles(backend);
    const user = await openEntry(backend);
    await user.click(within(screen.getByRole('group', { name: 'Editing' })).getByRole('button', { name: 'Reading' }));
    await user.click(await screen.findByRole('button', { name: 'More for Receipt.pdf' }));
    const menu = await screen.findByRole('menu', { name: 'File' });
    await waitFor(() => expect((within(menu).getByRole('menuitem', { name: 'Edit' }) as HTMLButtonElement).disabled).toBe(true));
    expect(within(menu).queryByRole('menuitem', { name: 'Name and description…' })).toBeNull();
    for (const name of ['Remove from entry']) {
      expect((within(menu).getByRole('menuitem', { name }) as HTMLButtonElement).disabled, name).toBe(true);
    }
    for (const name of ['Copy link', 'Preview', 'Download PDF…']) {
      expect((within(menu).getByRole('menuitem', { name }) as HTMLButtonElement).disabled, name).toBe(false);
    }
    await user.click(within(menu).getByRole('menuitem', { name: 'Preview' }));
    const panel = await screen.findByRole('dialog', { name: 'Preview: Receipt.pdf' });
    const choosePages = await within(panel).findByRole('button', { name: 'Choose pages…' });
    expect((choosePages as HTMLButtonElement).disabled).toBe(true);
    expect((within(panel).getByRole('button', { name: 'Download PDF…' }) as HTMLButtonElement).disabled).toBe(false);
    expect(asked.viewer.some((request) => request.action === 'choose')).toBe(false);
  });
});

describe('a link pressed in a PDF', () => {
  it('is asked about with its address in full, the viewer hidden meanwhile, and opened only on Open link', async () => {
    host();
    const backend = fakeBackend();
    await twoFiles(backend);
    const user = await openEntry(backend);
    await user.click(await screen.findByRole('button', { name: 'More for Receipt.pdf' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    await screen.findByRole('dialog', { name: 'Preview: Receipt.pdf' });
    await waitFor(() => expect(asked.link).not.toBeNull());

    act(() => asked.link?.('https://example.org/the-source'));
    const question = await screen.findByRole('dialog', { name: 'Open this link?' });
    expect(within(question).getByText('https://example.org/the-source')).toBeTruthy();
    expect(within(question).queryByRole('checkbox')).toBeNull();
    await waitFor(() => expect(asked.viewer.at(-1)).toEqual({ action: 'visible', visible: false }));
    act(() => asked.link?.('https://example.org/another'));
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(asked.opened).toEqual([]);
    await waitFor(() => expect(asked.viewer.at(-1)).toEqual({ action: 'visible', visible: true }));
    expect(screen.queryByRole('dialog', { name: 'Open this link?' })).toBeNull();

    act(() => asked.link?.('https://example.org/the-source'));
    await user.click(within(await screen.findByRole('dialog', { name: 'Open this link?' })).getByRole('button', { name: 'Open link' }));
    expect(asked.opened).toEqual(['https://example.org/the-source']);
  });
});

describe('choosing which pages of a PDF to keep', () => {
  it('chooses in the viewer, and stores the kept pages in place of the file everywhere it is shown', async () => {
    host();
    const backend = fakeBackend();
    const { pdf } = await twoFiles(backend);
    const user = await openEntry(backend);
    await user.click(await screen.findByRole('button', { name: 'More for Receipt.pdf' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Choose pages…' }));
    const panel = await screen.findByRole('dialog', { name: 'Preview: Receipt.pdf' });
    await waitFor(() => expect(asked.viewer).toContainEqual({ action: 'choose', on: true }));
    await user.click(await within(panel).findByRole('button', { name: 'Keep selected pages' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Preview: Receipt.pdf' })).toBeNull());
    expect(backend.bodyOf('POST', '/attachments/replace')).toEqual({
      blobId: pdf,
      mediaType: 'application/pdf',
      data: btoa('%PDF-1.7 kept'),
      storedAs: 'as-supplied',
    });
    expect(await screen.findByRole('group', { name: 'File: Receipt.pdf' })).toBeTruthy();
  });

  it('says how many pages are kept, and keeps or leaves out every one from its bar', async () => {
    host();
    const backend = fakeBackend();
    await twoFiles(backend);
    const user = await openEntry(backend);
    await user.click(await screen.findByRole('button', { name: 'More for Receipt.pdf' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    const panel = await screen.findByRole('dialog', { name: 'Preview: Receipt.pdf' });
    act(() => asked.state?.({ page: 2, pages: 3, kept: 3 }));
    expect(within(panel).getByText(/^3 pages · /)).toBeTruthy();
    expect((within(panel).getByRole('textbox', { name: 'Page number' }) as HTMLInputElement).value).toBe('2');
    await user.click(within(panel).getByRole('button', { name: 'Next page' }));
    expect(asked.viewer.at(-1)).toEqual({ action: 'page', to: 3 });
    const field = within(panel).getByRole('textbox', { name: 'Page number' });
    await user.click(field);
    await user.keyboard('1{Enter}');
    expect(asked.viewer.at(-1)).toEqual({ action: 'page', to: 1 });

    await user.click(within(panel).getByRole('button', { name: 'Choose pages…' }));
    const bar = await within(panel).findByRole('toolbar', { name: 'Choose pages' });
    expect(within(bar).getByRole('status').textContent).toBe('3 of 3 pages kept');
    act(() => asked.state?.({ page: 1, pages: 3, kept: 2 }));
    expect(within(bar).getByRole('status').textContent).toBe('2 of 3 pages kept');
    await user.click(within(bar).getByRole('button', { name: 'Leave out all' }));
    expect(asked.viewer.at(-1)).toEqual({ action: 'all', kept: false });
    await user.click(within(bar).getByRole('button', { name: 'Keep all' }));
    expect(asked.viewer.at(-1)).toEqual({ action: 'all', kept: true });
  });

  it('can be left without changing anything', async () => {
    host();
    const backend = fakeBackend();
    await twoFiles(backend);
    const user = await openEntry(backend);
    await user.click(await screen.findByRole('button', { name: 'More for Receipt.pdf' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    const panel = await screen.findByRole('dialog', { name: 'Preview: Receipt.pdf' });
    await user.click(await within(panel).findByRole('button', { name: 'Choose pages…' }));
    await user.click(await within(panel).findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(asked.viewer.at(-1)).toEqual({ action: 'choose', on: false }));
    expect(backend.countOf('POST', '/attachments/replace')).toBe(0);
    expect(within(panel).getByRole('button', { name: 'Choose pages…' })).toBeTruthy();
  });
});

describe('the card (redrawn 2026-11-11)', () => {
  it('draws a tile by kind, and offers Preview only where it can be done safely', async () => {
    host();
    const backend = fakeBackend();
    const pdf = await store(backend, 'application/pdf', '%PDF-1.7 a receipt');
    const sheet = await store(backend, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'cells');
    const unknown = await store(backend, 'application/octet-stream', 'bytes');
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Tax year',
      bodyState: bodyWith([
        { blobId: pdf, name: 'receipt.pdf' },
        { blobId: sheet, name: 'budget.xlsx' },
        { blobId: unknown, name: 'archive_data' },
      ]),
    });
    await openEntry(backend);
    const card = async (name: string) => screen.findByRole('group', { name: `File: ${name}` });

    const receipt = await card('receipt.pdf');
    await within(receipt).findByText(/PDF document/);
    expect(receipt.querySelector('.file-tile')?.textContent).toBe('PDF');
    expect(within(receipt).getByRole('button', { name: 'Preview receipt.pdf' })).toBeTruthy();
    expect(within(receipt).getByRole('button', { name: /^Download PDF: receipt\.pdf$/ })).toBeTruthy();

    const budget = await card('budget.xlsx');
    await within(budget).findByText(/Excel spreadsheet/);
    expect(budget.querySelector('.file-tile')?.getAttribute('data-kind')).toBe('spreadsheet');
    expect(within(budget).queryByRole('button', { name: /^Preview/ })).toBeNull();
    await userEvent.click(within(budget).getByRole('button', { name: /^Download spreadsheet: budget\.xlsx$/ }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Download without encryption' })).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(asked.saved).toEqual([{ blobId: sheet, name: 'budget.xlsx' }]));

    const other = await card('archive_data');
    await within(other).findByText(/^File ·/);
    expect(other.querySelector('.file-tile')?.textContent).toBe('?');
  });
});
