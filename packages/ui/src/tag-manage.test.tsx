// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { applyTagChange, foldTag } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openJournal } from './test-nav.js';
import { TagsSettings, sayCarriers, sayTagOn } from './TagsSettings.js';

afterEach(cleanup);

const MONDAY = 'a'.repeat(32);
const tree = () => screen.getByRole('list', { name: 'Notebooks and entries' });
const onEntry = () => screen.getByRole('list', { name: 'Tags on this entry' });
const entryChip = (tag: string) => within(onEntry()).getByText(tag).closest('li')!;
const items = (menu: HTMLElement) => within(menu).getAllByRole('menuitem').map((item) => item.textContent);

async function openMonday(backend: FakeBackend): Promise<void> {
  await openJournal(backend);
  await userEvent.click(await within(tree()).findByText('Monday'));
  await screen.findByRole('list', { name: 'Tags on this entry' });
}

async function menuOn(tag: string): Promise<HTMLElement> {
  fireEvent.contextMenu(entryChip(tag));
  return screen.findByRole('menu', { name: tag });
}

function bodyWithFile(blobId: string, name: string): string {
  const doc = new Y.Doc();
  const node = new Y.XmlElement('attachmentFile');
  node.setAttribute('blobId', blobId);
  node.setAttribute('name', name);
  const line = new Y.XmlElement('paragraph');
  line.insert(0, [node]);
  doc.getXmlFragment('body').insert(0, [line]);
  return btoa(Array.from(Y.encodeStateAsUpdate(doc), (b) => String.fromCharCode(b)).join(''));
}

async function withFileTag(backend: FakeBackend): Promise<string> {
  const stored = await backend.request('POST', '/attachments', { mediaType: 'application/pdf', data: btoa('%PDF-1.7 y'), name: 'Ticket.pdf' });
  const blobId = (stored.body as { blobId: string }).blobId;
  await backend.request('PUT', `/attachments/${blobId}/details`, { tags: ['trips'] });
  backend.seed({ docId: MONDAY, title: 'Monday', tags: ['work'], bodyState: bodyWithFile(blobId, 'Ticket.pdf') });
  return blobId;
}

describe('the words', () => {
  it('says what carries a tag on the Tags page, and what a delete touches', () => {
    expect(sayCarriers({ live: 3, trashed: 0, files: 0 })).toBe('3 entries');
    expect(sayCarriers({ live: 1, trashed: 2, files: 1 })).toBe('1 entry · 2 in the trash · 1 file');
    expect(sayCarriers({ live: 0, trashed: 1, files: 0 })).toBe('In the trash only (1 entry)');
    expect(sayTagOn({ live: 2, trashed: 1, files: 0 })).toBe('It is on 2 entries and 1 in the trash.');
    expect(sayTagOn({ live: 0, trashed: 2, files: 0 })).toBe('It is on 2 entries in the trash.');
    expect(sayTagOn({ live: 1, trashed: 0, files: 2 })).toBe('It is on 1 entry and 2 files.');
  });

  it('folds a tag the way the vault does, and puts an entry’s tags through a change', () => {
    expect(foldTag('  Travel ')).toBe(foldTag('travel'));
    const tags = ['travel', 'work'];
    expect(applyTagChange(tags, { from: 'Travel', to: 'trips' })).toEqual(['trips', 'work']);
    expect(applyTagChange(tags, { from: 'travel', to: 'Work' })).toEqual(['Work']);
    expect(applyTagChange(tags, { from: 'travel', to: null })).toEqual(['work']);
  });
});

describe('a tag’s menu in an entry', () => {
  it('offers what concerns this entry, and the way to manage the tag', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['travel'] });
    await openMonday(backend);

    const menu = await menuOn('travel');
    expect(items(menu)).toEqual(['Remove from this entry', 'Show entries with this tag', 'Manage tags…']);
    expect(document.activeElement).toBe(within(menu).getAllByRole('menuitem')[0]);
  });

  it('takes the tag off this entry only', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['travel', 'work'] });
    backend.seed({ docId: 'b'.repeat(32), title: 'Tuesday', tags: ['travel'] });
    await openMonday(backend);

    await menuOn('travel');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove from this entry' }));

    await waitFor(() => expect(within(onEntry()).queryByText('travel')).toBeNull());
    await waitFor(() => expect(backend.row(MONDAY)?.tags).toEqual(['work']));
    expect(backend.row('b'.repeat(32))?.tags).toEqual(['travel']);
    expect(backend.countOf('POST', '/entries/tags/delete')).toBe(0);
  });

  it('says a file’s tag comes off the file, and can make it the entry’s own', async () => {
    const backend = fakeBackend();
    const blobId = await withFileTag(backend);
    await openMonday(backend);

    const menu = await menuOn('trips');
    expect(items(menu)).toEqual(['Remove from Ticket.pdf', 'Also tag this entry', 'Show entries with this tag', 'Manage tags…']);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Also tag this entry' }));
    await waitFor(() => expect(backend.row(MONDAY)?.tags).toEqual(['work', 'trips']));
    expect(backend.countOf('PUT', `/attachments/${blobId}/details`)).toBe(1);
  });

  it('takes a file’s tag off the file it is on', async () => {
    const backend = fakeBackend();
    const blobId = await withFileTag(backend);
    await openMonday(backend);

    await menuOn('trips');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove from Ticket.pdf' }));
    await waitFor(() => expect(backend.bodyOf('PUT', `/attachments/${blobId}/details`)).toEqual({ tags: [] }));
    expect(backend.row(MONDAY)?.tags).toEqual(['work']);
  });

  it('opens search filtered by the tag, and leaves the sidebar as it was', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['travel'] });
    backend.seed({ docId: 'b'.repeat(32), title: 'Tuesday', tags: ['work'] });
    await openMonday(backend);

    await menuOn('travel');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Show entries with this tag' }));
    const search = await screen.findByRole('dialog', { name: 'Search' });
    expect((within(search).getByRole('combobox', { name: 'Search' }) as HTMLInputElement).value).toBe('');
    const filters = within(search).getByRole('group', { name: 'Filters' });
    expect(within(filters).getByRole('button', { name: 'Clear the tags filter' })).toBeTruthy();
    expect(within(filters).getByText('travel')).toBeTruthy();
    const found = await within(search).findByRole('group', { name: 'Entries' });
    await waitFor(() => expect(within(found).getByText('Monday')).toBeTruthy());
    expect(within(found).queryByText('Tuesday')).toBeNull();
    expect(within(screen.getByRole('list', { name: 'Notebooks and entries' })).getByText('Tuesday')).toBeTruthy();
  });

  it('goes to Settings › Tags found to that tag', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['travel', 'work'] });
    await openMonday(backend);

    await menuOn('travel');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Manage tags…' }));
    expect(await screen.findByRole('heading', { name: 'Tags', level: 2 })).toBeTruthy();
    expect((screen.getByRole('searchbox', { name: 'Find a tag' }) as HTMLInputElement).value).toBe('travel');
    const list = await screen.findByRole('list', { name: 'Tags' });
    await waitFor(() => expect(within(list).getAllByTestId('tag-name').map((tag) => tag.textContent)).toEqual(['travel']));
  });

  it('while the entry is being read, offers only what changes nothing on it: searching by the tag, and managing tags', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['travel'] });
    await openMonday(backend);
    await userEvent.click(screen.getByRole('button', { name: /^Reading/ }));

    fireEvent.contextMenu(entryChip('travel'));
    expect(items(await screen.findByRole('menu', { name: 'travel' }))).toEqual(['Show entries with this tag', 'Manage tags…']);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Show entries with this tag' }));
    expect(await screen.findByRole('dialog', { name: 'Search' })).toBeTruthy();
    expect(backend.row(MONDAY)?.tags).toEqual(['travel']);
  });

});

describe('Settings › Tags', () => {
  async function page(backend: FakeBackend, onOpenEntry = vi.fn()) {
    render(<TagsSettings transport={backend} onOpenEntry={onOpenEntry} />);
    return screen.findByRole('list', { name: 'Tags' });
  }
  const rows = (list: HTMLElement) => within(list).getAllByRole('listitem').filter((item) => item.parentElement === list);
  const rowOf = (list: HTMLElement, tag: string) => rows(list).find((item) => within(item).queryByTestId('tag-name')?.textContent === tag)!;

  it('lists every tag in name order, numbers as numbers, with what carries it, the trash-only ones too', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['tag-10', 'Walks'] });
    backend.seed({ docId: 'b'.repeat(32), title: 'Tuesday', tags: ['tag-2', 'walks'] });
    backend.seed({ docId: 'c'.repeat(32), title: 'Old', tags: ['gone'], deletedAt: Date.now() });
    const list = await page(backend);

    expect(rows(list).map((row) => within(row).getByTestId('tag-name').textContent)).toEqual(['gone', 'tag-2', 'tag-10', 'Walks']);
    expect(within(rowOf(list, 'Walks')).getByText('2 entries')).toBeTruthy();
    expect(within(rowOf(list, 'gone')).getByText('In the trash only (1 entry)')).toBeTruthy();
    expect(within(rowOf(list, 'gone')).queryByRole('button', { name: 'Entries tagged gone' })).toBeNull();
  });

  it('finds a tag by part of its name, and sorts by most used', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['alpha', 'beta'] });
    backend.seed({ docId: 'b'.repeat(32), title: 'Tuesday', tags: ['beta'] });
    const list = await page(backend);

    await userEvent.selectOptions(screen.getByRole('combobox'), 'most');
    expect(rows(list).map((row) => within(row).getByTestId('tag-name').textContent)).toEqual(['beta', 'alpha']);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Find a tag' }), 'ALP');
    expect(rows(list).map((row) => within(row).getByTestId('tag-name').textContent)).toEqual(['alpha']);
  });

  it('lists the entries a tag is on, and opens one', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['travel'] });
    const opened = vi.fn();
    const list = await page(backend, opened);

    await userEvent.click(within(rowOf(list, 'travel')).getByRole('button', { name: 'Entries tagged travel' }));
    const entries = await screen.findByRole('list', { name: 'Entries tagged travel' });
    await userEvent.click(within(entries).getByRole('button', { name: 'Monday' }));
    expect(opened).toHaveBeenCalledWith(MONDAY);
  });

  it('renames in place, and asks before a merge', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['trips', 'travel'] });
    const list = await page(backend);

    await userEvent.click(within(rowOf(list, 'trips')).getByRole('button', { name: 'Rename trips' }));
    const field = screen.getByRole('textbox', { name: 'New name for the tag trips' });
    await userEvent.clear(field);
    await userEvent.type(field, 'journeys{Enter}');
    await waitFor(() => expect(backend.bodyOf('POST', '/entries/tags/rename')).toEqual({ from: 'trips', to: 'journeys' }));

    await waitFor(() => expect(rowOf(list, 'journeys')).toBeTruthy());
    await userEvent.click(within(rowOf(list, 'journeys')).getByRole('button', { name: 'Rename journeys' }));
    const again = screen.getByRole('textbox', { name: 'New name for the tag journeys' });
    await userEvent.clear(again);
    await userEvent.type(again, 'travel{Enter}');
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Merge journeys into travel' })).getByRole('button', { name: 'Merge tags' }));
    await waitFor(() => expect(backend.bodyOf('POST', '/entries/tags/rename')).toEqual({ from: 'journeys', to: 'travel' }));
    await waitFor(() => expect(rows(list)).toHaveLength(1));
  });

  it('gives a colour and takes it away', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['travel'] });
    const list = await page(backend);

    await userEvent.click(within(rowOf(list, 'travel')).getByRole('button', { name: 'Colour of travel' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Fern' }));
    await waitFor(() => expect(within(rowOf(list, 'travel')).getByTestId('tag-name').getAttribute('data-colour')).toBe('fern'));
    await userEvent.click(within(rowOf(list, 'travel')).getByRole('button', { name: 'Colour of travel' }));
    await userEvent.click(screen.getByRole('radio', { name: 'No colour' }));
    await waitFor(() => expect(within(rowOf(list, 'travel')).getByTestId('tag-name').getAttribute('data-colour')).toBeNull());
  });

  it('deletes for good after saying what it touches, the trash included', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['travel', 'work'] });
    backend.seed({ docId: 'c'.repeat(32), title: 'Old', tags: ['travel'], deletedAt: Date.now() });
    const list = await page(backend);

    await userEvent.click(within(rowOf(list, 'travel')).getByRole('button', { name: 'Delete travel' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete the tag travel' });
    expect(within(dialog).getByText('It is on 1 entry and 1 in the trash.')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete tag' }));

    await waitFor(() => expect(rows(list).map((row) => within(row).getByTestId('tag-name').textContent)).toEqual(['work']));
    expect(backend.row('c'.repeat(32))?.tags).toEqual([]);
  });

  it('closes the merge question on Escape and keeps both', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', tags: ['trips', 'travel'] });
    const list = await page(backend);

    await userEvent.click(within(rowOf(list, 'trips')).getByRole('button', { name: 'Rename trips' }));
    const field = screen.getByRole('textbox', { name: 'New name for the tag trips' });
    await userEvent.clear(field);
    await userEvent.type(field, 'travel{Enter}');
    const merge = await screen.findByRole('dialog', { name: 'Merge trips into travel' });
    expect(document.activeElement).toBe(within(merge).getByRole('button', { name: 'Cancel' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(backend.countOf('POST', '/entries/tags/rename')).toBe(0);
  });

  it('says there are none, and how one is made', async () => {
    await page(fakeBackend()).catch(() => undefined);
    expect(await screen.findByText('No tags yet.')).toBeTruthy();
    expect(screen.getByText(/Add one by typing it on an entry/)).toBeTruthy();
  });
});
