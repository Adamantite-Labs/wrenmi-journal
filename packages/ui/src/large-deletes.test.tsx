// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { sayDissolve, sweptBy } from './App.js';
import { BATCH, inBatches } from './batches.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openBranch, openJournal } from './test-nav.js';
import type { Transport } from './transport.js';

afterEach(cleanup);

async function seedBook(backend: FakeBackend, title: string, parentId: string | null = null): Promise<string> {
  const reply = await backend.request('POST', '/notebooks', { title, parentId });
  return (reply.body as { docId: string }).docId;
}

const id = (n: number) => n.toString(16).padStart(32, '0');

function holdingBatches(backend: FakeBackend): { transport: Transport; release: () => void } {
  let waiting: (() => void)[] = [];
  return {
    transport: {
      request: (method, path, body) =>
        path === '/trash/empty'
          ? new Promise<void>((go) => waiting.push(go)).then(() => backend.request(method, path, body))
          : backend.request(method, path, body),
    },
    release: () => {
      const now = waiting;
      waiting = [];
      for (const go of now) go();
    },
  };
}

describe('a large delete says it is working', () => {
  it('empties a large trash a batch at a time, counting, and lets go when it is done', async () => {
    const backend = fakeBackend();
    const home = await seedBook(backend, 'Home');
    for (let n = 1; n <= 450; n += 1) {
      backend.seed({ docId: id(n), title: `Entry ${String(n)}`, notebookId: home, deletedAt: 1 });
    }
    const { transport, release } = holdingBatches(backend);
    await openJournal(transport);
    await userEvent.click(screen.getByRole('button', { name: 'Trash' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Empty trash' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete forever' }));

    const modal = await screen.findByRole('alertdialog', { name: 'Emptying the trash' });
    const bar = within(modal).getByRole('progressbar');
    expect(bar.getAttribute('aria-valuetext')).toBe('0 of 450');
    release();
    await waitFor(() => expect(bar.getAttribute('aria-valuetext')).toBe('200 of 450'));
    release();
    await waitFor(() => expect(bar.getAttribute('aria-valuetext')).toBe('400 of 450'));
    release();

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByText('Deleted 450 entries for good.')).toBeTruthy();
    expect(backend.countOf('POST', '/trash/empty')).toBe(3);
    expect(backend.row(id(450))!.purgedAt).not.toBeNull();
  });

  it('shows nothing for a small one, which is over before a modal could be read', async () => {
    const backend = fakeBackend();
    const home = await seedBook(backend, 'Home');
    backend.seed({ docId: id(1), title: 'Only', notebookId: home, deletedAt: 1 });
    await openJournal(backend);
    await userEvent.click(screen.getByRole('button', { name: 'Trash' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Empty trash' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete forever' }));
    expect(await screen.findByText('Deleted 1 entry for good.')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('asks until done, summing, and stops on a refusal rather than looping', async () => {
    const answers = [
      { count: BATCH, done: false },
      { count: 7, done: true },
    ];
    const seen: number[] = [];
    expect(await inBatches(() => Promise.resolve(answers.shift()!), (n) => seen.push(n))).toBe(BATCH + 7);
    expect(seen).toEqual([BATCH, BATCH + 7]);
    let asked = 0;
    await inBatches(() => {
      asked += 1;
      return Promise.resolve({ count: 0, done: false });
    }, () => undefined);
    expect(asked).toBe(3);
    await expect(inBatches(() => Promise.reject(new Error('locked')), () => undefined)).rejects.toThrow('locked');
  });

  it('counts what Delete forever on a notebook will destroy, through the notebooks under it', () => {
    const trashed = [
      { docId: 'a', parentId: null },
      { docId: 'b', parentId: 'a' },
      { docId: 'c', parentId: 'b' },
      { docId: 'd', parentId: null },
    ];
    const entries = [{ notebookId: 'a' }, { notebookId: 'c' }, { notebookId: 'c' }, { notebookId: 'd' }, { notebookId: null }];
    expect(sweptBy('a', trashed, entries)).toBe(3);
    expect(sweptBy('d', trashed, entries)).toBe(1);
  });
});

describe('a large restore says it is working', () => {
  it('holds a modal over a large notebook coming back, in one request, and lets go when it is back', async () => {
    const backend = fakeBackend();
    const book = await seedBook(backend, 'Trips');
    for (let n = 1; n <= 250; n += 1) backend.seed({ docId: id(n), title: `Day ${String(n)}`, notebookId: book });
    await backend.request('DELETE', `/notebooks/${book}`);
    let release = (): void => undefined;
    const held = new Promise<void>((go) => {
      release = go;
    });
    const transport: Transport = {
      request: (method, path, body) =>
        path === `/notebooks/${book}/restore`
          ? held.then(() => backend.request(method, path, body))
          : backend.request(method, path, body),
    };
    await openJournal(transport);
    await userEvent.click(screen.getByRole('button', { name: 'Trash' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Restore Trips and everything in it' }));

    expect(await screen.findByRole('alertdialog', { name: 'Restoring from the trash' })).toBeTruthy();
    release();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(backend.countOf('POST', `/notebooks/${book}/restore`)).toBe(1);
    expect(backend.row(id(250))!.deletedAt).toBeNull();
  });
});

describe('removing a notebook, keeping what is in it', () => {
  it('asks, naming what moves and where, then moves it and takes the notebook away', async () => {
    const backend = fakeBackend();
    const dated = await seedBook(backend, 'Imported from Joplin 26 Oct 2026, 12:40:05');
    const recipes = await seedBook(backend, 'Recipes', dated);
    backend.seed({ docId: id(1), title: 'Soup', notebookId: recipes });
    backend.seed({ docId: id(2), title: 'Loose note', notebookId: dated });
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Imported from Joplin 26 Oct 2026, 12:40:05' }));
    await userEvent.click(within(await openBranch('More')).getByRole('menuitem', { name: 'Unpack notebook' }));
    const asking = await screen.findByRole('dialog', { name: 'Unpack Imported from Joplin 26 Oct 2026, 12:40:05' });
    expect(within(asking).getByText('1 notebook moves to the top level. 1 entry that sits directly in it goes to “Uncategorised”.')).toBeTruthy();
    await userEvent.click(within(asking).getByRole('button', { name: 'Unpack' }));

    await waitFor(() => expect(backend.countOf('POST', `/notebooks/${dated}/dissolve`)).toBe(1));
    expect(await screen.findByRole('button', { name: 'Actions for Recipes' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Actions for Imported from Joplin 26 Oct 2026, 12:40:05' })).toBeNull();
    expect(backend.row(id(1))!.deletedAt).toBeNull();
    expect(backend.row(id(2))!.deletedAt).toBeNull();
  });

  it('sends nothing on Cancel', async () => {
    const backend = fakeBackend();
    const book = await seedBook(backend, 'Wrapper');
    backend.seed({ docId: id(1), title: 'Inside', notebookId: book });
    await openJournal(backend);
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Wrapper' }));
    await userEvent.click(within(await openBranch('More')).getByRole('menuitem', { name: 'Unpack notebook' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(backend.countOf('POST', `/notebooks/${book}/dissolve`)).toBe(0);
  });

  it('says where things go, nested or at the top', () => {
    const contents = (direct: number, children: number) => ({
      directEntries: direct,
      totalEntries: direct,
      descendants: Array.from({ length: children }, (_, at) => ({ docId: String(at), title: '', depth: 1, entries: 0 })),
    });
    expect(sayDissolve(contents(2, 1), 'Travel')).toBe('1 notebook and 2 entries move into “Travel”.');
    expect(sayDissolve(contents(0, 0), null)).toBe('It is empty.');
    expect(sayDissolve(contents(1, 0), null)).toBe('1 entry that sits directly in it goes to “Uncategorised”.');
  });
});
