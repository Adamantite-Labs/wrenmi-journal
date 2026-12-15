// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { trashByMenu } from './test-nav.js';

const inEditor = () =>
  within(document.querySelector<HTMLElement>('.editor-body') ?? document.createElement('div'));

afterEach(cleanup);

function bodyStateOf(text: string): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('body').insert(0, [paragraph]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

function textOf(bodyState: string): string {
  if (bodyState === '') return '';
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Uint8Array.from(atob(bodyState), (c) => c.charCodeAt(0)));
  return doc.getXmlFragment('body').toString().replace(/<[^>]*>/g, '');
}

const toBase64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

const settle = (ms = 700): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function openJournal(backend: FakeBackend) {
  render(<App transport={backend} />);
  await screen.findByRole('button', { name: 'Add New Journal Entry' });
}

async function openEntry(user: ReturnType<typeof userEvent.setup>, title: string) {
  await user.click(await screen.findByText(title));
  await waitFor(() => {
    expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', title);
  });
}

describe('opening an entry', () => {
  it('does not write again and again once an entry is open', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', bodyState: bodyStateOf('alpha') });
    const user = userEvent.setup();

    await openJournal(backend);
    await openEntry(user, 'Monday');

    await user.click(inEditor().getByText('alpha'));
    await user.keyboard(' X');
    await settle(1500);
    const settled = backend.countOf('PATCH', '/entries/');

    expect(settled).toBeLessThanOrEqual(3);

    await settle(1500);
    expect(backend.countOf('PATCH', '/entries/')).toBe(settled);
  });

  it('does not write one entry\'s body into another', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', bodyState: bodyStateOf('alpha') });
    backend.seed({ docId: 'b'.repeat(32), title: 'Tuesday', bodyState: bodyStateOf('beta') });
    const user = userEvent.setup();

    await openJournal(backend);
    await openEntry(user, 'Monday');
    await user.click(inEditor().getByText('alpha'));
    await user.keyboard(' X');
    await settle();

    await openEntry(user, 'Tuesday');
    await settle();

    expect(textOf(backend.row('b'.repeat(32))!.bodyState)).toBe('beta');
    expect(textOf(backend.row('a'.repeat(32))!.bodyState)).toContain('alpha');
  });

  it('keeps each entry\'s body on screen when switching between them', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', bodyState: bodyStateOf('alpha') });
    backend.seed({ docId: 'b'.repeat(32), title: 'Tuesday', bodyState: bodyStateOf('beta') });
    const user = userEvent.setup();

    await openJournal(backend);
    await openEntry(user, 'Monday');
    await waitFor(() => expect(inEditor().getByText('alpha')).toBeDefined());

    await openEntry(user, 'Tuesday');
    await waitFor(() => expect(inEditor().getByText('beta')).toBeDefined());
    expect(inEditor().queryByText('alpha')).toBeNull();
  });
});

describe('saving an entry', () => {
  it('offers to save after the body changes, not only the title', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', bodyState: bodyStateOf('alpha') });
    const user = userEvent.setup();

    await openJournal(backend);
    await openEntry(user, 'Monday');

    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('status').textContent).toBe('');
    expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && /^Last edited \S/u.test(el.textContent))).toBeTruthy();

    await user.click(inEditor().getByText('alpha'));
    await user.keyboard(' and more');

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false),
    );
  });

  it('saves a change to the tags at once (2026-11-04)', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday' });
    const user = userEvent.setup();

    await openJournal(backend);
    await openEntry(user, 'Monday');

    await user.type(screen.getByRole('textbox', { name: 'Tags' }), 'work{Enter}');
    await waitFor(() => expect((backend.bodyOf('PATCH', `/entries/${'a'.repeat(32)}`) as { tags?: string[] }).tags).toEqual(['work']));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true));
  });

  it('persists the title and tags when saved', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday' });
    const user = userEvent.setup();

    await openJournal(backend);
    await openEntry(user, 'Monday');

    await user.clear(screen.getByPlaceholderText('Title'));
    await user.type(screen.getByPlaceholderText('Title'), 'Rewritten');
    await user.type(screen.getByRole('textbox', { name: 'Tags' }), 'work, ideas{Enter}');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      const row = backend.row('a'.repeat(32))!;
      expect(row.title).toBe('Rewritten');
      expect(row.tags).toEqual(['work', 'ideas']);
    });
  });

  it('persists an edited body without being asked', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', bodyState: bodyStateOf('alpha') });
    const user = userEvent.setup();

    await openJournal(backend);
    await openEntry(user, 'Monday');

    await user.click(inEditor().getByText('alpha'));
    await user.keyboard(' and more');
    await settle();

    await waitFor(() =>
      expect(textOf(backend.row('a'.repeat(32))!.bodyState)).toContain('and more'),
    );
  });
});

describe('an entry that cannot be rendered', () => {
  function legacyTextBody(text: string): string {
    const doc = new Y.Doc();
    doc.getText('body').insert(0, text);
    return toBase64(Y.encodeStateAsUpdate(doc));
  }

  it('does not take the whole application down with it', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Readable', bodyState: bodyStateOf('fine') });
    backend.seed({ docId: 'b'.repeat(32), title: 'Broken', bodyState: legacyTextBody('boom') });
    const user = userEvent.setup();

    await openJournal(backend);
    await user.click(await screen.findByText('Broken'));

    await waitFor(() => expect(screen.getByText('This entry could not be opened.')).toBeDefined());
    expect(screen.getByRole('button', { name: 'Add New Journal Entry' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Lock' })).toBeDefined();
    expect(screen.getByText('Readable')).toBeDefined();
  });

  it('shows no stack trace, no path, and nothing from the entry', async () => {
    const backend = fakeBackend();
    backend.seed({
      docId: 'b'.repeat(32),
      title: 'Broken',
      bodyState: legacyTextBody('a private sentence from the journal'),
    });
    const user = userEvent.setup();

    await openJournal(backend);
    await user.click(await screen.findByText('Broken'));
    await waitFor(() => expect(screen.getByText('This entry could not be opened.')).toBeDefined());

    const said = document.body.textContent ?? '';
    expect(said).not.toContain('a private sentence from the journal');
    expect(said).not.toMatch(/\bat .*\.tsx?:\d+/);
    expect(said).not.toMatch(/\/(home|Users|tmp)\//);
  });

  it('recovers when another entry is opened', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Readable', bodyState: bodyStateOf('fine') });
    backend.seed({ docId: 'b'.repeat(32), title: 'Broken', bodyState: legacyTextBody('boom') });
    const user = userEvent.setup();

    await openJournal(backend);
    await user.click(await screen.findByText('Broken'));
    await waitFor(() => expect(screen.getByText('This entry could not be opened.')).toBeDefined());

    await user.click(screen.getByText('Readable'));
    await waitFor(() => expect(inEditor().getByText('fine')).toBeDefined());
    expect(screen.queryByText('This entry could not be opened.')).toBeNull();
  });
});

describe('the entry lifecycle', () => {
  it('creates an entry and opens it', async () => {
    const backend = fakeBackend();
    const user = userEvent.setup();

    await openJournal(backend);
    const tree = await screen.findByRole('list', { name: 'Notebooks and entries' });
    expect(await within(tree).findByText('Journal')).toBeDefined();
    expect(tree.querySelectorAll('.tree-entry')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Add New Journal Entry' }));

    await waitFor(() => {
      expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Untitled');
    });
  });

  it('does not claim the journal is empty before the list has answered', async () => {
    const backend = fakeBackend({ slowRequests: true });
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday' });

    await openJournal(backend);
    expect(screen.queryByText('Nothing here yet.')).toBeNull();
    await screen.findByText('Monday');
  });

  it('moves an entry to the trash and restores it', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday' });
    const user = userEvent.setup();

    await openJournal(backend);
    await screen.findByText('Monday');
    await trashByMenu('Monday');

    await waitFor(() => expect(screen.queryByText('Monday')).toBeNull());
    expect(backend.row('a'.repeat(32))!.deletedAt).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Trash' }));
    await waitFor(() => expect(screen.getByText('Monday')).toBeDefined());

    await user.click(
      await within(await screen.findByRole('list', { name: /entries/i })).findByTitle('Restore'),
    );
    await waitFor(() => expect(screen.getByText('Trash is empty.')).toBeDefined());
    expect(backend.row('a'.repeat(32))!.deletedAt).toBeNull();
  });

  it('deletes an entry from the trash for good, once it is confirmed', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', bodyState: bodyStateOf('alpha') });
    const user = userEvent.setup();

    await openJournal(backend);
    await trashByMenu('Monday');
    await user.click(screen.getByRole('button', { name: 'Trash' }));
    await screen.findByText('Monday');

    await user.click(
      await within(await screen.findByRole('list', { name: /entries/i })).findByTitle('Delete forever'),
    );
    expect(backend.countOf('DELETE', 'permanent=true')).toBe(0);
    await screen.findByText(/Delete .Monday. forever/);

    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(backend.countOf('DELETE', 'permanent=true')).toBe(0);
    expect(backend.row('a'.repeat(32))!.bodyState).not.toBe('');

    await user.click(
      await within(await screen.findByRole('list', { name: /entries/i })).findByTitle('Delete forever'),
    );
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete forever' }));

    await waitFor(() => expect(screen.getByText('Trash is empty.')).toBeDefined());
    const row = backend.row('a'.repeat(32))!;
    expect(row.purgedAt).not.toBeNull();
    expect(row.title).toBe('');
    expect(row.bodyState).toBe('');
  });

  it('opens an entry in the trash read-only, so nothing can write one back', async () => {
    const docId = 'a'.repeat(32);
    const backend = fakeBackend();
    backend.seed({ docId, title: 'Monday', bodyState: bodyStateOf('alpha') });
    const user = userEvent.setup();

    await openJournal(backend);
    await trashByMenu('Monday');
    await user.click(screen.getByRole('button', { name: 'Trash' }));

    const list = await screen.findByRole('list', { name: /entries/i });
    await user.click(await within(list).findByRole('button', { name: /^Monday/ }));

    const reader = await screen.findByRole('article', { name: 'Monday, in the trash' });
    const body = await within(reader).findByRole('textbox', { name: 'Text of Monday' });
    await within(reader).findByText('alpha');
    expect(body.getAttribute('aria-readonly')).toBe('true');
    expect(body.getAttribute('contenteditable')).toBe('false');
    expect(screen.queryByPlaceholderText('Title')).toBeNull();

    const before = backend.calls.length;
    const writes = () => backend.calls.slice(before).filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
    await user.click(body);
    await user.keyboard('typed into the trash');
    fireEvent.contextMenu(body);
    await settle(1200);
    expect(writes()).toEqual([]);
    expect(backend.row(docId)!.deletedAt).not.toBeNull();

    await user.click(within(reader).getByRole('button', { name: 'Delete forever' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete forever' }));
    await settle(1200);

    const purged = backend.row(docId)!;
    expect(purged.purgedAt).not.toBeNull();
    expect(purged.title).toBe('');
    expect(screen.queryByRole('article', { name: 'Monday, in the trash' })).toBeNull();
  });

  it('restores an entry from the read-only view, and Back to the journal leaves the trash', async () => {
    const docId = 'b'.repeat(32);
    const backend = fakeBackend();
    backend.seed({ docId, title: 'Tuesday', bodyState: bodyStateOf('beta'), deletedAt: Date.now() });
    const user = userEvent.setup();

    await openJournal(backend);
    await user.click(screen.getByRole('button', { name: 'Trash' }));
    await screen.findByRole('heading', { name: 'Choose an entry to read it' });
    const list = await screen.findByRole('list', { name: /entries/i });
    await user.click(await within(list).findByRole('button', { name: /^Tuesday/ }));
    const reader = await screen.findByRole('article', { name: 'Tuesday, in the trash' });
    await user.click(within(reader).getByRole('button', { name: 'Restore' }));
    await settle(600);
    expect(backend.row(docId)!.deletedAt).toBeNull();
    await screen.findByRole('heading', { name: 'Trash is empty' });

    await user.click(screen.getByRole('button', { name: 'Back to the journal' }));
    expect(screen.queryByRole('region', { name: 'Trash' })).toBeNull();
    await screen.findByText('Tuesday');
  });

  it('offers a permanent delete only from the trash', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday' });

    await openJournal(backend);
    const list = await screen.findByRole('list', { name: /entries/i });
    await screen.findByText('Monday');
    expect(within(list).queryByTitle('Delete forever')).toBeNull();
    fireEvent.contextMenu(within(list).getByText('Monday'));
    expect(screen.getByRole('menuitem', { name: 'Move to trash' })).toBeDefined();
  });

  it('locks the vault and returns to the unlock screen', async () => {
    const backend = fakeBackend();
    const user = userEvent.setup();

    await openJournal(backend);
    await user.click(screen.getByRole('button', { name: 'Lock' }));

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Open your journal' })).toBeDefined(),
    );
  });
});

describe('the unlock screen', () => {
  it('does not offer to open until both fields are filled', async () => {
    const backend = fakeBackend({ unlocked: false });
    const user = userEvent.setup();

    render(<App transport={backend} />);
    const open = await screen.findByRole('button', { name: 'Open' });
    expect(open).toHaveProperty('disabled', true);

    await user.type(screen.getByPlaceholderText('path to your container'), '/tmp/v');
    expect(open).toHaveProperty('disabled', true);

    await user.type(screen.getByLabelText(/Password/), 'passphrase');
    expect(open).toHaveProperty('disabled', false);
  });

  it('says nothing about why an unlock failed', async () => {
    const backend = fakeBackend({ unlocked: false });
    const failing = { ...backend, request: () => Promise.resolve({ status: 401, body: {} }) };
    const user = userEvent.setup();

    render(<App transport={failing} />);
    await user.type(await screen.findByPlaceholderText('path to your container'), '/tmp/v');
    await user.type(screen.getByLabelText(/Password/), 'wrong');
    await user.click(screen.getByRole('button', { name: 'Open' }));

    await waitFor(() => expect(screen.getByText('Did not open.')).toBeDefined());
  });
});

describe('undo', () => {
  it('brings back a body that was selected and deleted', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Walk up the hill', bodyState: bodyStateOf('Rained the whole way.') });
    const user = userEvent.setup();
    render(<App transport={backend} />);

    await user.click(await screen.findByRole('button', { name: /^walk up the hill/i }));
    const body = await screen.findByRole('textbox', { name: '' }).catch(() => null);
    const editor = body ?? document.querySelector('.ProseMirror');
    expect(editor).not.toBeNull();

    await waitFor(() => expect(editor!.textContent).toContain('Rained the whole way'));

    (editor as HTMLElement).focus();
    await user.keyboard('{Control>}a{/Control}');
    await user.keyboard('{Backspace}');
    await waitFor(() => expect(editor!.textContent).not.toContain('Rained the whole way'));

    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => expect(editor!.textContent).toContain('Rained the whole way'));
  });
});
