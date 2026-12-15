// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { MATCH_CLOSE, MATCH_OPEN } from '@wrenmi/api-contract';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { SEARCH_PAGE, Snippet, asTyped, dateRange } from './SearchModal.js';
import { openJournal } from './test-nav.js';

afterEach(cleanup);

const toBase64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function bodyWith(text: string, blobIds: readonly string[] = []): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  const pictures = blobIds.map((blobId) => {
    const image = new Y.XmlElement('attachmentImage');
    image.setAttribute('blobId', blobId);
    return image;
  });
  doc.getXmlFragment('body').insert(0, [paragraph, ...pictures]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

const DAY = 86_400_000;
const now = Date.now();
const id = (n: number) => n.toString(16).padStart(32, 'e');

function pools(backend: FakeBackend): void {
  backend.seed({
    docId: id(1),
    title: 'A long call',
    bodyState: bodyWith('We talked about a villa with a pool next summer.'),
    tags: ['thinking'],
    createdAt: now - DAY,
    updatedAt: now - DAY,
  });
  backend.seed({
    docId: id(2),
    title: 'The pool',
    bodyState: bodyWith('Cold water at first, then lovely.'),
    tags: ['health', 'outside'],
    createdAt: now - 20 * DAY,
    updatedAt: now - 2 * DAY,
  });
  backend.seed({
    docId: id(3),
    title: 'Steady progress',
    bodyState: bodyWith('A run, breakfast, and a swim in the pool.', ['f'.repeat(32)]),
    tags: ['health', 'pool'],
    createdAt: now - 3 * DAY,
    updatedAt: now - 3 * DAY,
  });
  backend.seed({ docId: id(4), title: 'Shopping', bodyState: bodyWith('Bread and milk.'), createdAt: now - 4 * DAY, updatedAt: now - 4 * DAY });
}

const dialog = () => screen.getByRole('dialog', { name: 'Search' });
const field = () => within(dialog()).getByRole('combobox', { name: 'Search' });
const results = () => within(dialog()).getByRole('listbox', { name: 'Results' });
const entryTitles = () =>
  within(within(results()).getByRole('group', { name: 'Entries' }))
    .queryAllByRole('option')
    .map((option) => option.querySelector('.search-row-title')?.textContent ?? option.textContent ?? '');
const active = () => within(results()).getAllByRole('option').find((option) => option.getAttribute('aria-selected') === 'true');

async function openSearch(backend: FakeBackend): Promise<void> {
  await openJournal(backend);
  await userEvent.click(screen.getByRole('button', { name: 'Search' }));
  await screen.findByRole('dialog', { name: 'Search' });
}

describe('opening search', () => {
  it('opens from the sidebar with the cursor in it, and Esc closes it and gives focus back', async () => {
    await openSearch(fakeBackend());
    expect(document.activeElement).toBe(field());
    expect(within(dialog()).getByText(/Type to search titles and text/)).toBeTruthy();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Search' }));
  });

  it('stays open on a click outside it, and closes from its ×', async () => {
    const backend = fakeBackend();
    pools(backend);
    await openSearch(backend);
    await userEvent.type(field(), 'pool');
    const scrim = dialog().parentElement!;
    await userEvent.click(scrim);
    expect(screen.getByRole('dialog', { name: 'Search' })).toBeTruthy();
    expect(field()).toHaveProperty('value', 'pool');

    await userEvent.click(within(dialog()).getByRole('button', { name: 'Close search' }));
    expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull();
  });

  it('remembers nothing: opened again, the words and the filters are gone', async () => {
    const backend = fakeBackend();
    pools(backend);
    await openSearch(backend);
    await userEvent.type(field(), 'pool');
    await userEvent.click(within(dialog()).getByRole('button', { name: /^Attachments/ }));
    await userEvent.click(within(dialog()).getByRole('checkbox', { name: 'Pictures' }));
    await userEvent.keyboard('{Escape}');
    await userEvent.keyboard('{Escape}');

    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(field()).toHaveProperty('value', '');
    expect(within(dialog()).getByRole('button', { name: /^Attachments/ })).toBeTruthy();
    expect(within(dialog()).queryByRole('button', { name: 'Clear the attachments filter' })).toBeNull();
  });

  it('keeps the keys of the page behind it from acting while it is open', async () => {
    const backend = fakeBackend();
    await openSearch(backend);
    const before = backend.calls.filter((call) => call.method === 'POST' && call.path === '/entries').length;
    await userEvent.keyboard('{Control>}n{/Control}');
    expect(backend.calls.filter((call) => call.method === 'POST' && call.path === '/entries')).toHaveLength(before);
    expect(screen.getByRole('dialog', { name: 'Search' })).toBeTruthy();
  });
});

describe('finding entries', () => {
  it('ranks the entry named for the word first, marks the words, and opens one with Enter', async () => {
    const backend = fakeBackend();
    pools(backend);
    await openSearch(backend);
    await userEvent.type(field(), 'poo');

    await waitFor(() => expect(entryTitles()).toEqual(['The pool', 'A long call', 'Steady progress']));
    expect(within(results()).getByText('3 entries')).toBeTruthy();
    const row = within(results()).getAllByRole('option').find((one) => one.textContent?.includes('A long call'));
    expect(row?.querySelector('mark')?.textContent).toBe('pool');

    expect(active()?.textContent).toContain('Tag');
    await userEvent.keyboard('{ArrowDown}');
    expect(active()?.textContent).toContain('The pool');
    await userEvent.keyboard('{Enter}');

    expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Title' })).toHaveProperty('value', 'The pool'));
  });

  it('lists notebooks and tags by name under Go to, and a tag on one entry opens it, the sidebar unfiltered', async () => {
    const backend = fakeBackend();
    pools(backend);
    await openSearch(backend);
    await userEvent.type(field(), 'pool');
    const goTo = await within(results()).findByRole('group', { name: 'Go to' });
    const tag = within(goTo).getByRole('option');
    await waitFor(() => expect(tag.textContent).toContain('1 entry'));
    expect(tag.textContent).toContain('Open entry');

    await userEvent.click(tag);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Title' })).toHaveProperty('value', 'Steady progress'));
    expect(screen.queryByRole('group', { name: 'Tag filter' })).toBeNull();
  });

  it('narrows the search to a tag on more than one entry, each a result, and keeps the window open', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: id(1), title: 'Lap one', bodyState: bodyWith('Cold.'), tags: ['swimming'], createdAt: now, updatedAt: now });
    backend.seed({ docId: id(2), title: 'Lap two', bodyState: bodyWith('Warmer.'), tags: ['swimming'], createdAt: now, updatedAt: now });
    await openSearch(backend);
    await userEvent.type(field(), 'swimming');
    const goTo = await within(results()).findByRole('group', { name: 'Go to' });
    const tag = within(goTo).getByRole('option');
    await waitFor(() => expect(tag.textContent).toContain('2 entries'));
    expect(tag.textContent).toContain('Show entries');

    await userEvent.click(tag);
    expect(screen.getByRole('dialog', { name: 'Search' })).toBeTruthy();
    expect(field()).toHaveProperty('value', '');
    await within(results()).findByText('Lap one');
    expect(within(results()).getByText('Lap two')).toBeTruthy();
    expect(within(dialog()).getByRole('button', { name: /swimming/ })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Tag filter' })).toBeNull();
  });

  it('says so when nothing matches, and how to see more when a filter is on', async () => {
    const backend = fakeBackend();
    pools(backend);
    await openSearch(backend);
    await userEvent.type(field(), 'zebra');
    expect(await within(results()).findByText('No entries match.')).toBeTruthy();

    await userEvent.click(within(dialog()).getByRole('button', { name: /^Attachments/ }));
    await userEvent.click(within(dialog()).getByRole('checkbox', { name: 'Pictures' }));
    expect(await within(results()).findByText(/Remove a filter to see more/)).toBeTruthy();
  });
});

describe('where each entry lives', () => {
  it('shows the whole path to an entry, with the notebook it is directly in underlined', async () => {
    const backend = fakeBackend();
    const travel = (await backend.request('POST', '/notebooks', { title: 'Travel', parentId: null })).body as { docId: string };
    const portugal = (await backend.request('POST', '/notebooks', { title: 'Portugal', parentId: travel.docId })).body as { docId: string };
    backend.seed({ docId: id(7), title: 'Lisbon', bodyState: bodyWith('Tram up the hill.'), notebookId: portugal.docId });
    await openSearch(backend);
    await userEvent.type(field(), 'tram');

    const row = (await within(results()).findAllByRole('option')).find((one) => one.textContent?.includes('Lisbon'))!;
    const crumbs = [...row.querySelectorAll('.crumb-name')].map((crumb) => crumb.textContent);
    expect(crumbs).toEqual(['Travel', 'Portugal']);
    const parent = row.querySelector('[aria-current="location"]');
    expect(parent?.textContent).toBe('Portugal');
    expect(parent?.classList.contains('parent')).toBe(true);
  });
});

describe('filters', () => {
  it('narrow by every tag chosen, and work without any words, newest first', async () => {
    const backend = fakeBackend();
    pools(backend);
    await openSearch(backend);
    await userEvent.click(within(dialog()).getByRole('button', { name: /^Tags/ }));
    await userEvent.click(within(dialog()).getByRole('checkbox', { name: 'health' }));
    await waitFor(() => expect(entryTitles()).toEqual(['Steady progress', 'The pool']));
    expect(within(results()).getByText('2 entries, newest first')).toBeTruthy();

    await userEvent.click(within(dialog()).getByRole('checkbox', { name: 'outside' }));
    await waitFor(() => expect(entryTitles()).toEqual(['The pool']));

    await userEvent.keyboard('{Escape}');
    expect(within(dialog()).queryByRole('checkbox', { name: 'health' })).toBeNull();
    expect(document.activeElement).toBe(field());
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Clear the tags filter' }));
    await waitFor(() => expect(within(results()).queryByRole('group', { name: 'Entries' })).toBeNull());
  });

  it('take a date range over the created date, or the edited one when asked', async () => {
    const backend = fakeBackend();
    pools(backend);
    await openSearch(backend);
    await userEvent.click(within(dialog()).getByRole('button', { name: /^Date/ }));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Last 7 days' }));
    await waitFor(() => expect(entryTitles()).toEqual(['A long call', 'Steady progress', 'Shopping']));
    expect(within(dialog()).getByRole('button', { name: /Created: last 7 days/ })).toBeTruthy();

    await userEvent.click(within(dialog()).getByRole('button', { name: /^Created: last 7 days/ }));
    await userEvent.click(within(dialog()).getByRole('radio', { name: 'Last edited' }));
    await waitFor(() => expect(entryTitles()).toEqual(['A long call', 'The pool', 'Steady progress', 'Shopping']));
    expect(within(dialog()).getByRole('button', { name: /Edited: last 7 days/ })).toBeTruthy();
  });

  it('keep to one notebook and the notebooks inside it, and to entries with the attachments chosen', async () => {
    const backend = fakeBackend();
    pools(backend);
    const made = await backend.request('POST', '/notebooks', { title: 'Swims', parentId: null });
    const swims = (made.body as { docId: string }).docId;
    const inner = await backend.request('POST', '/notebooks', { title: 'Lidos', parentId: swims });
    backend.seed({ docId: id(9), title: 'Lido morning', bodyState: bodyWith('Lengths before work.'), notebookId: (inner.body as { docId: string }).docId });
    await openSearch(backend);

    const chip = within(dialog()).getByRole('button', { name: /^Notebook/ });
    await userEvent.click(chip);
    const menu = within(dialog()).getByRole('group', { name: 'Notebook' });
    expect(chip.parentElement?.contains(menu)).toBe(true);
    expect(within(menu).getByRole('button', { name: 'All notebooks' })).toBeTruthy();
    await userEvent.click(within(menu).getByRole('button', { name: 'Swims' }));
    await waitFor(() => expect(entryTitles()).toEqual(['Lido morning']));

    await userEvent.click(within(dialog()).getByRole('button', { name: 'Clear the notebook filter' }));
    await userEvent.click(within(dialog()).getByRole('button', { name: /^Attachments/ }));
    await userEvent.click(within(dialog()).getByRole('checkbox', { name: 'Pictures' }));
    await waitFor(() => expect(entryTitles()).toEqual(['Steady progress']));
    expect(within(dialog()).getByRole('button', { name: /^Pictures/ })).toBeTruthy();
  });
});

describe('a long list', () => {
  it(`brings ${String(SEARCH_PAGE)} at a time, says the total, and ↓ past the last brings the next`, async () => {
    const backend = fakeBackend();
    for (let n = 0; n < SEARCH_PAGE + 3; n++) {
      backend.seed({ docId: id(100 + n), title: `Swim ${String(n)}`, createdAt: now - n * 60_000, updatedAt: now - n * 60_000 });
    }
    await openSearch(backend);
    await userEvent.type(field(), 'swim');
    await waitFor(() => expect(entryTitles()).toHaveLength(SEARCH_PAGE + 1));
    expect(within(results()).getByText(`${String(SEARCH_PAGE + 3)} entries`)).toBeTruthy();
    expect(within(results()).getByText('Show more — 3 entries left')).toBeTruthy();

    for (let n = 0; n < SEARCH_PAGE; n++) await userEvent.keyboard('{ArrowDown}');
    await waitFor(() => expect(entryTitles()).toHaveLength(SEARCH_PAGE + 3));
    expect(within(results()).queryByText(/Show more/)).toBeNull();
  });
});

describe('the parts', () => {
  it('marks a snippet between the markers, and draws everything else as text', () => {
    render(<Snippet text={`<b>not bold</b> a ${MATCH_OPEN}pool${MATCH_CLOSE} [and] brackets`} />);
    expect(document.querySelector('mark')?.textContent).toBe('pool');
    expect(document.querySelector('b')).toBeNull();
    expect(document.body.textContent).toContain('<b>not bold</b>');
    expect(document.body.textContent).toContain('[and] brackets');
  });

  it('lets the word being typed match the start of a word, but not inside an open quote', () => {
    expect(asTyped('poo')).toBe('poo*');
    expect(asTyped('the pool ')).toBe('the pool*');
    expect(asTyped('"the poo')).toBe('"the poo');
    expect(asTyped('"the pool"')).toBe('"the pool"');
    expect(asTyped('   ')).toBe('');
  });

  it('turns a date choice into a range, the last chosen day included whole', () => {
    const noon = new Date(2026, 9, 22, 12).getTime();
    expect(dateRange('any', noon)).toBeNull();
    expect(dateRange('today', noon)).toEqual({ from: new Date(2026, 9, 22).getTime() });
    expect(dateRange('week', noon)).toEqual({ from: new Date(2026, 9, 16).getTime() });
    expect(dateRange('year', noon)).toEqual({ from: new Date(2026, 0, 1).getTime() });
    expect(dateRange('custom', noon, '2026-10-01', '2026-10-03')).toEqual({
      from: new Date(2026, 9, 1).getTime(),
      to: new Date(2026, 9, 4).getTime(),
    });
  });
});
