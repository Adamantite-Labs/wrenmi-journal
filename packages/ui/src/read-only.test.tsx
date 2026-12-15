// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { allowedWhileReading, refusedAction } from './reading-guard.js';

const PAGE = 'https://github.com/someone/journal/releases/latest';

beforeEach(() => {
  (globalThis as { wrenmi?: unknown }).wrenmi = { host: () => Promise.resolve({ version: '1.0.0', releasePage: PAGE }) };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function bodyStateOf(text: string): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('body').insert(0, [paragraph]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

const MONDAY = 'a'.repeat(32);
const writing = () => document.querySelector<HTMLElement>('.editor .ProseMirror')!;
const title = () => screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement;

const writes = (backend: FakeBackend) => backend.calls.filter((c) => c.method !== 'GET' && c.path !== '/vault/lock');

async function journal(
  readOnlyVersions: { thisVersion?: string; needsVersion?: string } = { thisVersion: '1.0.0', needsVersion: '1.2.0' },
): Promise<{ backend: FakeBackend; user: ReturnType<typeof userEvent.setup> }> {
  const backend = fakeBackend({ readOnlyJournal: true, readOnlyVersions });
  backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('it rained'), tags: ['weather'] });
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await user.click(await screen.findByText('Monday'));
  await waitFor(() => expect(title().value).toBe('Monday'));
  return { backend, user };
}

describe('a journal open read-only', () => {
  it('says so where the Reading banner goes, holds reading mode with no way out of it, and sends nothing that writes', async () => {
    const { backend, user } = await journal();
    const bar = screen.getByRole('alert');
    expect(bar.textContent).toMatch(/^Read-only: this version of Wrenmi Journal is out of date/);
    expect(bar.textContent).toContain('This is version 1.0.0; changing it needs version 1.2.0 or newer.');
    await within(bar).findByRole('button', { name: 'Update Wrenmi Journal' });
    expect(within(bar).getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByRole('group', { name: 'Editing' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Enable editing' })).toBeNull();
    await waitFor(() => expect(writing().getAttribute('contenteditable')).toBe('false'));
    expect(title().readOnly).toBe(true);

    const before = writes(backend).length;
    await user.click(title());
    await user.keyboard('typed into the title');
    await user.click(writing());
    await user.keyboard('typed into the writing');
    expect(title().value).toBe('Monday');
    expect(writing().textContent).toBe('it rained');
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(writes(backend).length).toBe(before);
  });

  it('refuses a new entry, and says the journal is read-only rather than offering editing', async () => {
    const { backend, user } = await journal();
    const before = writes(backend).length;
    await user.click(screen.getByRole('button', { name: 'Add New Journal Entry' }));
    const toast = await screen.findByText('This journal is read-only');
    expect(toast.closest('.toast')?.classList.contains('bad')).toBe(true);
    expect(screen.getByText('Adding an entry needs a newer version of Wrenmi Journal, which changed this journal. Update Wrenmi Journal to do this.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enable editing' })).toBeNull();
    expect(writes(backend).length).toBe(before);
  });

  it('says to update to the latest when the newer version did not say which', async () => {
    await journal({ thisVersion: '1.0.0' });
    expect(screen.getByRole('alert').textContent).toContain('Update Wrenmi Journal to the latest version to change it. This is version 1.0.0.');
  });

  it('explains itself once, on unlocking by password, and lets the journal be read after', async () => {
    const backend = fakeBackend({ unlocked: false, readOnlyJournal: true, readOnlyVersions: { thisVersion: '1.0.0', needsVersion: '1.2.0' } });
    backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('it rained'), tags: ['weather'] });
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await user.type(await screen.findByLabelText('Container'), '/somewhere/a-file');
    await user.type(screen.getByLabelText('Password'), 'a passphrase');
    await user.click(screen.getByRole('button', { name: 'Open' }));
    const intro = await screen.findByRole('dialog', { name: 'This version of Wrenmi Journal is out of date' });
    expect(intro.textContent).toContain('Nothing in it has been changed or lost.');
    expect(intro.textContent).toContain('This is version 1.0.0. Update to version 1.2.0 or newer to use it fully again.');
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await user.click(await within(intro).findByRole('button', { name: 'Update Wrenmi Journal' }));
    expect(opened).toHaveBeenCalledExactlyOnceWith(PAGE, '_blank', 'noopener,noreferrer');
    expect(within(intro).getAllByRole('button').map((b) => b.textContent)).toEqual(['Update Wrenmi Journal', 'Continue reading']);
    await user.click(within(intro).getByRole('button', { name: 'Continue reading' }));
    expect(screen.queryByRole('dialog', { name: 'This version of Wrenmi Journal is out of date' })).toBeNull();
    await user.click(await screen.findByText('Monday'));
    await waitFor(() => expect(title().value).toBe('Monday'));
    expect(document.querySelector('.read-only-banner')).not.toBeNull();
  });

  it('opens the download page from the banner', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user } = await journal();
    await user.click(await within(screen.getByRole('alert')).findByRole('button', { name: 'Update Wrenmi Journal' }));
    expect(opened).toHaveBeenCalledExactlyOnceWith(PAGE, '_blank', 'noopener,noreferrer');
  });

  it('offers no update button where there is no page to open', async () => {
    (globalThis as { wrenmi?: unknown }).wrenmi = { host: () => Promise.resolve({ version: '1.0.0' }) };
    await journal();
    expect(within(screen.getByRole('alert')).queryByRole('button')).toBeNull();
  });

  it('does not explain itself again to a journal that was already open', async () => {
    await journal();
    expect(screen.queryByRole('dialog', { name: 'This version of Wrenmi Journal is out of date' })).toBeNull();
  });

  it('stays read-only in Settings, where reading mode would otherwise end', async () => {
    const { user } = await journal();
    await user.click(screen.getByRole('button', { name: /^Settings/ }));
    await screen.findByRole('button', { name: /Back to the journal/ });
    expect(document.querySelector('.read-only-banner')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: /Back to the journal/ }));
    await user.click(await screen.findByText('Monday'));
    await waitFor(() => expect(writing().getAttribute('contenteditable')).toBe('false'));
    expect(document.querySelector('.read-only-banner')).not.toBeNull();
  });

  it('lets through what reads or takes a copy out, and not a preference', () => {
    for (const [method, path] of [
      ['POST', '/vault/export'],
      ['POST', '/vault/export/lock-passphrase'],
      ['POST', '/vault/verify'],
      ['POST', '/markdown/document'],
      ['POST', '/vault/lock'],
      ['GET', '/entries'],
    ] as const) {
      expect(allowedWhileReading(method, path, {}, true), `${method} ${path}`).toBe(true);
    }
    for (const [method, path, body] of [
      ['PATCH', '/settings', {}],
      ['PATCH', '/pins/groups/x', { open: true }],
      ['POST', '/entries', {}],
      ['PUT', '/entries/x/markdown', {}],
      ['POST', '/attachments/replace', {}],
      ['POST', '/vault/rotate-key', {}],
    ] as const) {
      expect(allowedWhileReading(method, path, body, true), `${method} ${path}`).toBe(false);
    }
    expect(allowedWhileReading('PATCH', '/settings', {})).toBe(true);
  });

  it('names what was refused, in a person’s words', () => {
    expect(refusedAction('POST', '/entries')).toBe('Adding an entry');
    expect(refusedAction('PATCH', `/entries/${MONDAY}`)).toBe('Saving changes to an entry');
    expect(refusedAction('PUT', `/entries/${MONDAY}/markdown`)).toBe('Saving changes to an entry');
    expect(refusedAction('PUT', `/entries/${MONDAY}/notebook`)).toBe('Moving an entry');
    expect(refusedAction('DELETE', `/entries/${MONDAY}`)).toBe('Deleting');
    expect(refusedAction('POST', '/attachments')).toBe('Adding a file');
    expect(refusedAction('POST', '/attachments/replace')).toBe('Changing a file');
    expect(refusedAction('PATCH', '/settings')).toBe('Changing settings');
    expect(refusedAction('POST', '/vault/import')).toBe('Importing');
    expect(refusedAction('POST', '/vault/password')).toBe('Changing the password');
    expect(refusedAction('POST', '/api/v1/notebooks')).toBe('Adding a notebook');
    expect(refusedAction('POST', '/something/new')).toBe('That change');
  });
});
