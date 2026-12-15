// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { LinkQuestion } from './LinkQuestion.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openSettings, tagUnderGoTo } from './test-nav.js';
import type { WebPageAnswer } from './transport.js';

const PDF = new TextEncoder().encode('%PDF-1.7 the page');
let asked: string[];

function host(answer: WebPageAnswer): void {
  asked = [];
  (globalThis as { wrenmi?: unknown }).wrenmi = {
    webPage: ({ address }: { address: string }) => {
      asked.push(address);
      return Promise.resolve(answer);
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

async function openEntry(backend: FakeBackend) {
  backend.seed({ docId: 'a'.repeat(32), title: 'Reading list' });
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await screen.findByRole('button', { name: 'Add New Journal Entry' });
  await user.click(await within(screen.getByRole('list', { name: 'Notebooks and entries' })).findByText('Reading list'));
  await screen.findByRole('textbox', { name: 'Entry text' });
  return user;
}

const pdfUploads = (backend: FakeBackend): number =>
  backend.countOf('POST', '/attachments') > 0 && (backend.bodyOf('POST', '/attachments') as { mediaType?: string }).mediaType === 'application/pdf'
    ? backend.countOf('POST', '/attachments')
    : 0;

describe('a web page, kept on an entry as a PDF', () => {
  it('asks the host for the page by its address and keeps the PDF as a file card', async () => {
    host({ ok: true, url: 'https://news.example/rivers', title: 'Rivers of the north', name: 'Rivers of the north.pdf', pdf: PDF });
    const backend = fakeBackend();
    const user = await openEntry(backend);
    await user.click(screen.getByRole('button', { name: 'Attach' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Attach to this entry' })).getByRole('button', { name: 'Web page' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a web page' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Address' }), 'news.example/rivers');
    expect(within(dialog).getByText('news.example')).toBeTruthy();
    expect(asked).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Add page' }));

    await waitFor(() => expect(asked).toEqual(['https://news.example/rivers']));
    expect(await screen.findByRole('group', { name: 'File: Rivers of the north.pdf' })).toBeTruthy();
    expect(pdfUploads(backend)).toBe(1);
    expect(screen.queryByRole('dialog', { name: 'Add a web page' })).toBeNull();
    expect((backend.bodyOf('POST', '/attachments') as { source?: unknown }).source).toEqual({ kind: 'web', address: 'https://news.example/rivers' });
    const card = screen.getByRole('group', { name: 'File: Rivers of the north.pdf' });
    expect(await within(card).findByText('From web')).toBeTruthy();
    await user.click(within(card).getByRole('button', { name: /news\.example/ }));
    expect(within(await screen.findByRole('dialog', { name: 'Open this link?' })).getByText('https://news.example/rivers')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(within(card).getByRole('button', { name: 'More for Rivers of the north.pdf' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Open web page…' }));
    const question = await screen.findByRole('dialog', { name: 'Open this link?' });
    expect(within(question).getByText('https://news.example/rivers')).toBeTruthy();
    expect(within(question).queryByRole('checkbox')).toBeNull();
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
  });

  it('says why a page could not be kept, and keeps nothing', async () => {
    host({ ok: false, reason: 'script' });
    const backend = fakeBackend();
    const user = await openEntry(backend);
    await user.click(screen.getByRole('button', { name: 'Attach' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Attach to this entry' })).getByRole('button', { name: 'Web page' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a web page' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Address' }), 'https://app.example/');
    await user.click(within(dialog).getByRole('button', { name: 'Add page' }));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/JavaScript/);
    expect(pdfUploads(backend)).toBe(0);
    expect(screen.queryByRole('group', { name: /^File: / })).toBeNull();
  });

  it('asks the host for nothing that is not an https address', async () => {
    host({ ok: false, reason: 'address' });
    const backend = fakeBackend();
    const user = await openEntry(backend);
    await user.click(screen.getByRole('button', { name: 'Attach' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Attach to this entry' })).getByRole('button', { name: 'Web page' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a web page' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Address' }), 'http://plain.example/');
    await user.click(within(dialog).getByRole('button', { name: 'Add page' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(asked).toEqual([]);
  });

  it('is not offered where the host cannot fetch a page', async () => {
    const backend = fakeBackend();
    await openEntry(backend);
    expect(screen.getByLabelText('Add file')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Attach' }));
    const panel = screen.getByRole('dialog', { name: 'Attach to this entry' });
    expect(within(panel).getAllByRole('button').map((tile) => tile.textContent)).toEqual(['Image', 'Audio', 'File']);
  });
});

describe('the question before a web link leaves', () => {
  it('opens only on Open link, and Don’t ask again goes with it', async () => {
    const answers: { open: boolean; stopAsking: boolean }[] = [];
    const user = userEvent.setup();
    render(<LinkQuestion href="https://x.example/a?b=c" onAnswer={(a) => answers.push(a)} />);
    expect(screen.getByText('https://x.example/a?b=c')).toBeTruthy();
    await user.click(screen.getByRole('checkbox', { name: /Don.t ask again/ }));
    await user.click(screen.getByRole('button', { name: 'Open link' }));
    await user.keyboard('{Escape}');
    expect(answers).toEqual([
      { open: true, stopAsking: true },
      { open: false, stopAsking: false },
    ]);
  });

  it('is a setting under Privacy & locking, on by default, kept in the vault', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Privacy');
    const toggle = await screen.findByRole('switch', { name: /Ask before opening web links/ });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    await userEvent.setup().click(toggle);
    await waitFor(() =>
      expect((backend.bodyOf('PATCH', '/settings') as { guidance?: { askBeforeOpeningLinks?: boolean } } | undefined)?.guidance?.askBeforeOpeningLinks).toBe(false),
    );
  });
});

describe('a description and tags on any file', () => {
  it('are added from the file’s menu, shown on its card, and saved with the file', async () => {
    const backend = fakeBackend();
    const stored = await backend.request('POST', '/attachments', { mediaType: 'application/pdf', data: btoa('%PDF-1.7 x'), name: 'Receipt.pdf' });
    const blobId = (stored.body as { blobId: string }).blobId;
    backend.seed({ docId: 'b'.repeat(32), title: 'Tax year', bodyState: bodyWithFile(blobId, 'Receipt.pdf') });
    backend.seed({ docId: 'c'.repeat(32), title: 'Holiday' , tags: ['travel'] });
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    await user.click(await within(screen.getByRole('list', { name: 'Notebooks and entries' })).findByText('Tax year'));
    const card = await screen.findByRole('group', { name: 'File: Receipt.pdf' });

    await user.click(within(card).getByRole('button', { name: 'More for Receipt.pdf' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Name and description…' }));
    const describing = await screen.findByRole('dialog', { name: 'Name and description' });
    expect((within(describing).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Receipt.pdf');
    await user.type(within(describing).getByRole('textbox', { name: 'Description (optional)' }), 'The March one, paid by card.');
    await user.click(within(describing).getByRole('button', { name: 'Save' }));
    expect(await within(card).findByText('The March one, paid by card.')).toBeTruthy();
    expect(backend.bodyOf('PUT', `/attachments/${blobId}/details`)).toEqual({ description: 'The March one, paid by card.' });

    await user.click(within(card).getByRole('button', { name: 'More for Receipt.pdf' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await user.click(screen.getByRole('menuitem', { name: 'Tags…' }));
    const tagging = await screen.findByRole('dialog', { name: 'Tags' });
    await user.type(within(tagging).getByRole('textbox'), 'taxes{Enter}');
    await user.click(within(tagging).getByRole('button', { name: 'Save' }));
    expect(await within(within(card).getByLabelText('Tags')).findByText('taxes')).toBeTruthy();
    expect(backend.bodyOf('PUT', `/attachments/${blobId}/details`)).toEqual({ tags: ['taxes'] });

    const entryTags = within(screen.getByRole('list', { name: 'Tags on this entry' }));
    const borrowed = await entryTags.findByRole('button', { name: 'Remove tag taxes from Receipt.pdf' });
    await user.click(borrowed);
    await waitFor(() => expect(backend.bodyOf('PUT', `/attachments/${blobId}/details`)).toEqual({ tags: [] }));
    await waitFor(() => expect(entryTags.queryByRole('button', { name: /Remove tag taxes/ })).toBeNull());
    expect(within(card).queryByLabelText('Tags')).toBeNull();
  });

  it('opens with the tags its files carry, and finds the entry by them in the sidebar', async () => {
    const backend = fakeBackend();
    const stored = await backend.request('POST', '/attachments', { mediaType: 'application/pdf', data: btoa('%PDF-1.7 y'), name: 'Ticket.pdf' });
    const blobId = (stored.body as { blobId: string }).blobId;
    await backend.request('PUT', `/attachments/${blobId}/details`, { tags: ['travel'] });
    backend.seed({ docId: 'd'.repeat(32), title: 'Lisbon', bodyState: bodyWithFile(blobId, 'Ticket.pdf') });
    backend.seed({ docId: 'e'.repeat(32), title: 'Groceries' });
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    await user.click(await within(screen.getByRole('list', { name: 'Notebooks and entries' })).findByText('Lisbon'));
    expect(
      await within(screen.getByRole('list', { name: 'Tags on this entry' })).findByRole('button', { name: 'Remove tag travel from Ticket.pdf' }),
    ).toBeTruthy();
    const listed = await backend.request('GET', '/entries?tag=travel');
    expect((listed.body as { entries: { title: string }[] }).entries.map((e) => e.title)).toEqual(['Lisbon']);
    expect(((await backend.request('GET', '/entries/tags')).body as { tags: string[] }).tags).toContain('travel');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const search = await screen.findByRole('dialog', { name: 'Search' });
    await user.type(within(search).getByRole('combobox', { name: 'Search' }), 'travel');
    const goTo = await within(search).findByRole('group', { name: 'Go to' });
    await waitFor(() => expect(within(goTo).getByRole('option').textContent).toContain('1 entry'));
    await user.click(within(goTo).getByRole('option'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull());
    fireEvent.contextMenu(within(screen.getByRole('list', { name: 'Tags on this entry' })).getByText('travel'));
    await user.click(await screen.findByRole('menuitem', { name: 'Show entries with this tag' }));
    const byTag = await screen.findByRole('dialog', { name: 'Search' });
    const found = await within(byTag).findByRole('group', { name: 'Entries' });
    await waitFor(() => expect(within(found).getByText('Lisbon')).toBeTruthy());
    expect(within(found).queryByText('Groceries')).toBeNull();
    await user.click(within(byTag).getByRole('button', { name: 'Close search' }));

    await user.click(await screen.findByRole('button', { name: 'Remove tag travel from Ticket.pdf' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove tag travel from Ticket.pdf' })).toBeNull());
  });
});

function bodyWithFile(blobId: string, name: string): string {
  const doc = new Y.Doc();
  const node = new Y.XmlElement('attachmentFile');
  node.setAttribute('blobId', blobId);
  node.setAttribute('name', name);
  const line = new Y.XmlElement('paragraph');
  line.insert(0, [node]);
  doc.getXmlFragment('body').insert(0, [line]);
  const bytes = Y.encodeStateAsUpdate(doc);
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
}

describe('the sidebar follows a tag change at once (2026-11-04)', () => {
  it('saves an entry’s own tag as soon as it is added, without waiting for the autosave', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'f'.repeat(32), title: 'Harbour walk' });
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    await user.click(await within(screen.getByRole('list', { name: 'Notebooks and entries' })).findByText('Harbour walk'));
    await screen.findByRole('textbox', { name: 'Entry text' });
    const before = backend.countOf('PATCH', `/entries/${'f'.repeat(32)}`);
    await user.type(screen.getByRole('textbox', { name: 'Tags' }), 'coast{Enter}');
    await waitFor(() => expect(backend.countOf('PATCH', `/entries/${'f'.repeat(32)}`)).toBeGreaterThan(before));
    expect((await tagUnderGoTo('coast')).textContent).toContain('coast');
  });
});

