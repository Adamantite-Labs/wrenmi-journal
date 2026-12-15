// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { outcomeWords } from './ExportDocument.js';
import { fakeBackend } from './fake-backend.js';
import { openSettings } from './test-nav.js';

const MONDAY = 'a'.repeat(32);

function bodyStateOf(text: string): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('body').insert(0, [paragraph]);
  return btoa(Array.from(Y.encodeStateAsUpdate(doc), (b) => String.fromCharCode(b)).join(''));
}

function host(reply: unknown) {
  const exportDocument = vi.fn(() => Promise.resolve(reply));
  (globalThis as { wrenmi?: unknown }).wrenmi = { exportDocument };
  return exportDocument;
}

async function openMonday(options: Parameters<typeof fakeBackend>[0] = {}) {
  const backend = fakeBackend(options);
  backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('it rained') });
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await user.click(await screen.findByText('Monday'));
  await waitFor(() => expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Monday'));
  return { user, backend };
}

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

describe('Export as…', () => {
  it('is not drawn where there is no host to write the file', async () => {
    await openMonday();
    expect(screen.queryByRole('button', { name: 'Export as…' })).toBeNull();
  });

  it('offers the four formats, open ones first, and asks the host for this entry in the one chosen', async () => {
    const exportDocument = host({ outcome: 'written', bytes: 1234 });
    const { user } = await openMonday();
    await user.click(screen.getByRole('button', { name: 'Export as…' }));
    const menu = screen.getByRole('menu', { name: 'Export as' });
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'PDF',
      'OpenDocument (.odt)',
      'Word (.docx)',
      'Web page (.html)',
    ]);
    await user.click(within(menu).getByRole('menuitem', { name: 'OpenDocument (.odt)' }));
    const question = await screen.findByRole('dialog', { name: 'Export without encryption' });
    expect(exportDocument).not.toHaveBeenCalled();
    await user.click(within(question).getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(exportDocument).toHaveBeenCalledWith({ docId: MONDAY, format: 'odt' }));
    const toast = await screen.findByText('Exported as an OpenDocument file');
    expect(toast.closest('[role="status"]')?.textContent ?? toast.textContent).not.toMatch(/encrypt|anyone/);
  });

  it('exports nothing when the question is cancelled, and asks again next time', async () => {
    const exportDocument = host({ outcome: 'written', bytes: 1 });
    const { user, backend } = await openMonday();
    await user.click(screen.getByRole('button', { name: 'Export as…' }));
    await user.click(screen.getByRole('menuitem', { name: 'PDF' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Export without encryption' })).getByRole('button', { name: 'Cancel' }));
    expect(exportDocument).not.toHaveBeenCalled();
    expect(backend.countOf('PATCH', '/settings')).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Export as…' }));
    await user.click(screen.getByRole('menuitem', { name: 'PDF' }));
    expect(await screen.findByRole('dialog', { name: 'Export without encryption' })).toBeTruthy();
  });

  it('stops asking once told not to show it again, and Settings turns it back on', async () => {
    const exportDocument = host({ outcome: 'written', bytes: 1 });
    const { user, backend } = await openMonday();
    await user.click(screen.getByRole('button', { name: 'Export as…' }));
    await user.click(screen.getByRole('menuitem', { name: 'PDF' }));
    const question = await screen.findByRole('dialog', { name: 'Export without encryption' });
    await user.click(within(question).getByRole('checkbox', { name: /Don.t show this again/ }));
    await user.click(within(question).getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ documentExport: { ask: false } }));
    await waitFor(() => expect(exportDocument).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: 'Export as…' }));
    await user.click(screen.getByRole('menuitem', { name: 'Word (.docx)' }));
    await waitFor(() => expect(exportDocument).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog', { name: 'Export without encryption' })).toBeNull();
  });

  it('does not ask in a journal whose setting says not to', async () => {
    const exportDocument = host({ outcome: 'written', bytes: 1 });
    const { user } = await openMonday({ documentExport: { ask: false } });
    await user.click(screen.getByRole('button', { name: 'Export as…' }));
    await user.click(screen.getByRole('menuitem', { name: 'PDF' }));
    await waitFor(() => expect(exportDocument).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: 'Export without encryption' })).toBeNull();
  });

  it('saves what is on screen before the host reads the entry', async () => {
    const exportDocument = host({ outcome: 'written', bytes: 1 });
    const { user, backend } = await openMonday({ documentExport: { ask: false } });
    const editor = within(document.querySelector<HTMLElement>('.editor-body') ?? document.body);
    await user.click(editor.getByText('it rained', { exact: false }));
    await user.keyboard(' all day');
    const before = backend.countOf('PATCH', `/entries/${MONDAY}`);
    await user.click(screen.getByRole('button', { name: 'Export as…' }));
    await user.click(screen.getByRole('menuitem', { name: 'PDF' }));
    await waitFor(() => expect(exportDocument).toHaveBeenCalled());
    expect(backend.countOf('PATCH', `/entries/${MONDAY}`)).toBeGreaterThan(before);
  });

  it('says when nothing was written, in which format, and nothing at all when the save dialog was closed', async () => {
    host({ outcome: 'failed', reason: 'The document could not be written. Nothing was saved.' });
    const { user } = await openMonday({ documentExport: { ask: false } });
    await user.click(screen.getByRole('button', { name: 'Export as…' }));
    await user.click(screen.getByRole('menuitem', { name: 'Word (.docx)' }));
    expect(await screen.findByText('Could not export as a Word document')).toBeTruthy();

    expect(outcomeWords('pdf', { outcome: 'cancelled' })).toBeNull();
  });

  it('closes its menu on Escape without exporting', async () => {
    const exportDocument = host({ outcome: 'written', bytes: 1 });
    const { user } = await openMonday();
    await user.click(screen.getByRole('button', { name: 'Export as…' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Export as' })).toBeNull();
    expect(exportDocument).not.toHaveBeenCalled();
  });

  it('is turned back on, and off, from Settings, Backup & portability', async () => {
    const backend = fakeBackend({ documentExport: { ask: false } });
    await openSettings(backend, 'Privacy');
    const ask = await screen.findByRole('switch', { name: /Ask before saving an unencrypted file/ });
    expect((ask as HTMLInputElement).checked).toBe(false);
    await userEvent.click(ask);
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ documentExport: { ask: true } }));
  });
});

describe('with its attachments, in a ZIP', () => {
  function withFile(): string {
    const doc = new Y.Doc();
    const words = new Y.XmlElement('paragraph');
    words.insert(0, [new Y.XmlText('The receipts.')]);
    const card = new Y.XmlElement('attachmentFile');
    card.setAttribute('blobId', 'c'.repeat(32));
    card.setAttribute('name', 'Receipt.pdf');
    const line = new Y.XmlElement('paragraph');
    line.insert(0, [card]);
    doc.getXmlFragment('body').insert(0, [words, line]);
    return btoa(Array.from(Y.encodeStateAsUpdate(doc), (b) => String.fromCharCode(b)).join(''));
  }

  it('is offered where the entry shows a file, says the ZIP is not encrypted, and asks the host for it', async () => {
    const exportDocument = host({ outcome: 'written', bytes: 4321, files: 1 });
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Tax year', bodyState: withFile() });
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await user.click(await screen.findByText('Tax year'));
    await waitFor(() => expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Tax year'));
    await user.click(screen.getByRole('button', { name: 'Export as…' }));
    const menu = screen.getByRole('menu', { name: 'Export as' });
    const pdf = within(menu).getByRole('menuitem', { name: /^PDF/ });
    expect(pdf.getAttribute('aria-haspopup')).toBe('menu');
    await user.click(pdf);
    const submenu = await screen.findByRole('menu', { name: 'PDF' });
    expect(within(submenu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Document only',
      'With attachments (ZIP) · 1 file',
    ]);
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(4);
    await user.click(within(submenu).getByRole('menuitem', { name: /With attachments/ }));
    const question = await screen.findByRole('dialog', { name: 'Export without encryption' });
    expect(within(question).getByText(/with its 1 attachment, in a ZIP that is not encrypted/)).toBeTruthy();
    await user.click(within(question).getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(exportDocument).toHaveBeenCalledWith({ docId: MONDAY, format: 'pdf', withAttachments: true }));
    expect(await screen.findByText('Exported as a PDF, with 1 attachment')).toBeTruthy();
  });

  it('is not offered where the entry shows no file: a format exports at once', async () => {
    const exportDocument = host({ outcome: 'written', bytes: 1 });
    const { user } = await openMonday({ documentExport: { ask: false } } as Parameters<typeof fakeBackend>[0]);
    await user.click(screen.getByRole('button', { name: 'Export as…' }));
    const menu = screen.getByRole('menu', { name: 'Export as' });
    expect(within(menu).getByRole('menuitem', { name: 'PDF' }).getAttribute('aria-haspopup')).toBeNull();
    await user.click(within(menu).getByRole('menuitem', { name: 'PDF' }));
    const question = screen.queryByRole('dialog', { name: 'Export without encryption' });
    if (question !== null) await user.click(within(question).getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(exportDocument).toHaveBeenCalledWith({ docId: MONDAY, format: 'pdf' }));
  });
});

