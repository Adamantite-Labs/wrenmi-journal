// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { kindChange, renamedFor } from './ReplaceFile.js';

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function willChoose(file: File): void {
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementationOnce(function (this: HTMLInputElement) {
    Object.defineProperty(this, 'files', { value: [file] });
    this.dispatchEvent(new Event('change'));
  });
}

async function store(backend: FakeBackend, mediaType: string, text: string): Promise<string> {
  const reply = await backend.request('POST', '/attachments', { mediaType, data: btoa(text) });
  return (reply.body as { blobId: string }).blobId;
}

function bodyWith(files: readonly { blobId: string; name: string }[]): string {
  const doc = new Y.Doc();
  const lines = files.map(({ blobId, name }) => {
    const node = new Y.XmlElement('attachmentFile');
    node.setAttribute('blobId', blobId);
    node.setAttribute('name', name);
    const line = new Y.XmlElement('paragraph');
    line.insert(0, [node]);
    return line;
  });
  doc.getXmlFragment('body').insert(0, lines);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

function shows(bodyState: string): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Uint8Array.from(atob(bodyState), (c) => c.charCodeAt(0)));
  return doc.getXmlFragment('body').toString();
}

async function entryWith(backend: FakeBackend) {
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
  backend.seed({ docId: 'b'.repeat(32), title: 'Budget, again', bodyState: bodyWith([{ blobId: csv, name: 'Budget.csv' }]) });
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await screen.findByRole('button', { name: 'Add New Journal Entry' });
  await user.click(await within(screen.getByRole('list', { name: 'Notebooks and entries' })).findByText('Tax year'));
  return { user, pdf, csv };
}

async function openReplace(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('button', { name: `More for ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Replace…' }));
  return screen.findByRole('dialog', { name: 'Replace' });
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
  vi.restoreAllMocks();
});

describe('Replace… on a file card', () => {
  it('puts the edited spreadsheet in its place, in every entry, with its name kept', async () => {
    const backend = fakeBackend();
    const { user, csv } = await entryWith(backend);
    const dialog = await openReplace(user, 'Budget.csv');
    expect(within(dialog).getByText(/cannot be undone/)).toBeTruthy();

    willChoose(new File(['a,b\n1,3\n'], 'Budget (edited).csv', { type: 'text/csv' }));
    await user.click(within(dialog).getByRole('button', { name: 'Choose file…' }));
    const current = await within(dialog).findByRole('group', { name: 'Current file: Budget.csv' });
    await waitFor(() => expect(current.textContent).toMatch(/Added /));
    const fresh = within(dialog).getByRole('group', { name: 'New file: Budget (edited).csv' });
    expect(fresh.textContent).toMatch(/8 bytes/);
    expect(fresh.textContent).toMatch(/Modified /);
    expect(backend.countOf('POST', '/attachments/replace')).toBe(0);
    await user.click(within(dialog).getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Replace' })).toBeNull());

    expect(backend.bodyOf('POST', '/attachments/replace')).toMatchObject({ blobId: csv, mediaType: 'text/csv', metadataPolicy: 'keep' });
    const toast = (await screen.findAllByRole('status')).find((one) => one.classList.contains('toast'))!;
    expect(toast.className).toContain('good');
    expect(toast.textContent).toContain('File replaced');
    expect(toast.textContent).toContain('Now holds Budget (edited).csv (8 bytes), in 2 entries.');
    expect(await screen.findAllByRole('group', { name: 'File: Budget.csv' })).toHaveLength(1);
    expect(backend.countOf('PUT', '/name')).toBe(0);
    const other = shows(backend.row('b'.repeat(32))!.bodyState);
    expect(other).not.toContain(csv);
    expect(other).toMatch(/blobId="d{24}/);
  });

  it('asks first when the kind changes, and stores nothing on Cancel', async () => {
    const backend = fakeBackend();
    const { user } = await entryWith(backend);
    let dialog = await openReplace(user, 'Receipt.pdf');
    willChoose(new File(['PK'], 'Accounts.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    await user.click(within(dialog).getByRole('button', { name: 'Choose file…' }));
    expect((await within(dialog).findByRole('note')).textContent).toBe(
      'This is a PDF, and Accounts.xlsx is a spreadsheet. It will be called Receipt.xlsx.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(backend.countOf('POST', '/attachments/replace')).toBe(0);

    dialog = await openReplace(user, 'Receipt.pdf');
    willChoose(new File(['PK'], 'Accounts.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    await user.click(within(dialog).getByRole('button', { name: 'Choose file…' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Replace' }));
    expect(await screen.findByRole('group', { name: 'File: Receipt.xlsx' })).toBeTruthy();
  });

  it('takes the extension off when the new file has none, so the card says what it holds', async () => {
    const backend = fakeBackend();
    const { user } = await entryWith(backend);
    const dialog = await openReplace(user, 'Budget.csv');
    willChoose(new File([new Uint8Array(2048)], 'exportPDFSwrenmi'));
    await user.click(within(dialog).getByRole('button', { name: 'Choose file…' }));
    expect((await within(dialog).findByRole('note')).textContent).toBe(
      'This is a spreadsheet, and exportPDFSwrenmi is a file. It will be called Budget.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Replace' }));
    const card = await screen.findByRole('group', { name: 'File: Budget' });
    expect(within(card).queryByText(/spreadsheet/i)).toBeNull();
    const toast = (await screen.findAllByRole('status')).find((one) => one.classList.contains('toast'))!;
    expect(toast.textContent).toContain('Now holds exportPDFSwrenmi (2.0 KB)');
    expect(toast.textContent).toContain('Renamed Budget');
  });

  it('says in red why nothing was replaced, and leaves the file as it was', async () => {
    const backend = fakeBackend();
    const { user, csv } = await entryWith(backend);
    const dialog = await openReplace(user, 'Budget.csv');
    backend.failNext('POST', '/attachments/replace');
    willChoose(new File(['x'], 'Budget.csv', { type: 'text/csv' }));
    await user.click(within(dialog).getByRole('button', { name: 'Choose file…' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Replace' }));
    const toast = (await screen.findAllByRole('status')).find((one) => one.classList.contains('toast'))!;
    expect(toast.className).toContain('bad');
    expect(toast.textContent).toContain('File not replaced');
    expect(toast.textContent).toContain('could not store it (INTERNAL). Nothing was changed.');
    expect(screen.getByRole('dialog', { name: 'Replace' })).toBeTruthy();
    expect(shows(backend.row('b'.repeat(32))!.bodyState)).toContain(csv);
  });

  it('says a folder cannot be used, before asking anything', async () => {
    const backend = fakeBackend();
    const { user } = await entryWith(backend);
    const dialog = await openReplace(user, 'Receipt.pdf');
    const folder = new File([], 'exportPDFSwrenmi');
    vi.spyOn(folder, 'slice').mockImplementation(() => {
      throw new DOMException('A requested file or directory could not be found', 'NotReadableError');
    });
    willChoose(folder);
    await user.click(within(dialog).getByRole('button', { name: 'Choose file…' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'exportPDFSwrenmi could not be read. If it is a folder, choose a file inside it.',
    );
    expect(within(dialog).queryByRole('group', { name: /^New file/ })).toBeNull();
    expect(backend.countOf('POST', '/attachments/replace')).toBe(0);
  });

  it('says a file too large for any place at once, and never reads it', async () => {
    const backend = fakeBackend();
    const { user } = await entryWith(backend);
    const dialog = await openReplace(user, 'Receipt.pdf');
    const huge = new File(['x'], 'catalogue');
    Object.defineProperty(huge, 'size', { value: 300 * 1024 * 1024 });
    const read = vi.spyOn(huge, 'arrayBuffer');
    willChoose(huge);
    await user.click(within(dialog).getByRole('button', { name: 'Choose file…' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('catalogue is 300 MB. Wrenmi Journal keeps files up to 30.0 MB.');
    expect(read).not.toHaveBeenCalled();
    expect(backend.countOf('POST', '/attachments/replace')).toBe(0);
  });

  it('says how much room the journal has when the file does not fit it now', async () => {
    const backend = fakeBackend();
    backend.setUsage({ maxAttachmentBytes: 1024 * 1024 });
    const { user } = await entryWith(backend);
    const dialog = await openReplace(user, 'Budget.csv');
    willChoose(new File([new Uint8Array(2 * 1024 * 1024)], 'Budget.csv', { type: 'text/csv' }));
    await user.click(within(dialog).getByRole('button', { name: 'Choose file…' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Budget.csv is 2.0 MB, and this journal has room for 1.0 MB right now. Free up space in Settings › Storage, or choose a smaller file.',
    );
    expect(backend.countOf('POST', '/attachments/replace')).toBe(0);
  });

  it('removes metadata from the replacement when the journal asks, as for any file added', async () => {
    const backend = fakeBackend();
    await backend.request('PATCH', '/settings', { attachmentMetadataPolicy: 'ask' });
    const { user } = await entryWith(backend);
    const dialog = await openReplace(user, 'Budget.csv');
    willChoose(new File(['x'], 'Budget.csv', { type: 'text/csv' }));
    await user.click(within(dialog).getByRole('button', { name: 'Choose file…' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(backend.countOf('POST', '/attachments/replace')).toBe(1));
    expect(backend.bodyOf('POST', '/attachments/replace')).toMatchObject({ metadataPolicy: 'remove' });
  });
});

describe('what Replace… decides', () => {
  it('keeps the name, changing only an extension that changed', () => {
    expect(renamedFor('Receipt.pdf', 'scan.xlsx')).toBe('Receipt.xlsx');
    expect(renamedFor('Budget.csv', 'Budget (2).CSV')).toBeNull();
    expect(renamedFor('Attachment', 'scan.pdf')).toBe('Attachment.pdf');
    expect(renamedFor('Budget.xlsx', 'export')).toBe('Budget');
    expect(renamedFor('Notes', 'export')).toBeNull();
  });

  it('calls a change of kind one only when the kinds differ', () => {
    const csv = new File([''], 'b.csv', { type: 'text/csv' });
    expect(kindChange({ mediaType: 'text/csv', name: 'a.csv' }, csv)).toBeNull();
    expect(kindChange({ mediaType: 'application/pdf', name: 'a.pdf' }, csv)).toEqual({ from: 'PDF', to: 'spreadsheet' });
  });
});
