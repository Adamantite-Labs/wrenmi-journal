// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { byEntrySort } from './NotebookTree.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openJournal, tagUnderGoTo } from './test-nav.js';

afterEach(cleanup);

const id = (n: number): string => String(n).repeat(32).slice(0, 32);

async function seedBook(backend: FakeBackend, title: string): Promise<string> {
  const reply = await backend.request('POST', '/notebooks', { title, parentId: null });
  return (reply.body as { docId: string }).docId;
}

function threeEntries(backend: FakeBackend): void {
  backend.seed({ docId: id(1), title: 'Beta', createdAt: 1_000, updatedAt: 9_000 });
  backend.seed({ docId: id(2), title: 'Alpha', createdAt: 2_000, updatedAt: 8_000 });
  backend.seed({ docId: id(3), title: 'Gamma', createdAt: 3_000, updatedAt: 7_000 });
}

function drawn(): string[] {
  const tree = screen.getByRole('list', { name: 'Notebooks and entries' });
  return within(tree)
    .getAllByRole('button')
    .map((b) => b.querySelector('.entry-title')?.textContent)
    .filter((t): t is string => typeof t === 'string');
}

async function chooseOrder(label: string): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: /^Sort entries:/ }));
  await userEvent.click(await screen.findByRole('menuitemradio', { name: label }));
}

describe('the default order', () => {
  it('is created, newest first — not last edited', async () => {
    const backend = fakeBackend();
    threeEntries(backend);
    await openJournal(backend);

    await waitFor(() => expect(drawn()).toEqual(['Gamma', 'Alpha', 'Beta']));
  });

  it('is what a vault says when it has been told otherwise', async () => {
    const backend = fakeBackend({ view: { entrySort: 'name-asc' } });
    threeEntries(backend);
    await openJournal(backend);

    await waitFor(() => expect(drawn()).toEqual(['Alpha', 'Beta', 'Gamma']));
  });
});

describe('the six orders', () => {
  const cases: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['Created, newest first', ['Gamma', 'Alpha', 'Beta']],
    ['Created, oldest first', ['Beta', 'Alpha', 'Gamma']],
    ['Last edited, newest first', ['Beta', 'Alpha', 'Gamma']],
    ['Last edited, oldest first', ['Gamma', 'Alpha', 'Beta']],
    ['Name, A to Z', ['Alpha', 'Beta', 'Gamma']],
    ['Name, Z to A', ['Gamma', 'Beta', 'Alpha']],
  ];

  for (const [label, order] of cases) {
    it(`draws ${label.toLowerCase()}`, async () => {
      const backend = fakeBackend();
      threeEntries(backend);
      await openJournal(backend);
      await waitFor(() => expect(drawn()).toHaveLength(3));

      await chooseOrder(label);
      await waitFor(() => expect(drawn()).toEqual([...order]));
    });
  }

  it('records the choice in the vault, so the next unlock keeps it', async () => {
    const backend = fakeBackend();
    threeEntries(backend);
    await openJournal(backend);
    await waitFor(() => expect(drawn()).toHaveLength(3));

    await chooseOrder('Name, A to Z');
    await waitFor(() =>
      expect(backend.bodyOf('PATCH', '/settings')).toEqual({ view: { entrySort: 'name-asc' } }),
    );
  });

  it('sorts an untitled entry by the word the row actually shows', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: id(1), title: 'Alpha', createdAt: 1_000, updatedAt: 1_000 });
    backend.seed({ docId: id(2), title: '', createdAt: 2_000, updatedAt: 2_000 });
    backend.seed({ docId: id(3), title: 'Zebra', createdAt: 3_000, updatedAt: 3_000 });
    await openJournal(backend);
    await waitFor(() => expect(drawn()).toHaveLength(3));

    await chooseOrder('Name, A to Z');
    await waitFor(() => expect(drawn()).toEqual(['Alpha', 'Untitled', 'Zebra']));
  });

  it('is a total order, so nothing swaps places between renders', () => {
    const a = { docId: 'a', title: 'x', excerpt: '', thumbnail: null, createdAt: 5, updatedAt: 5, tags: [], notebookId: null };
    const b = { ...a, docId: 'b' };
    for (const sort of ['created-desc', 'created-asc', 'edited-desc', 'edited-asc', 'name-asc', 'name-desc'] as const) {
      const compare = byEntrySort(sort);
      expect(compare(a, b)).not.toBe(0);
      expect(Math.sign(compare(a, b))).toBe(-Math.sign(compare(b, a)));
    }
  });
});

describe('what the order does not touch', () => {
  it('leaves notebooks in name order, whichever order the entries are in', async () => {
    const backend = fakeBackend();
    const zed = await seedBook(backend, 'Zed');
    const abel = await seedBook(backend, 'Abel');
    backend.seed({ docId: id(1), title: 'apple', notebookId: abel, createdAt: 1, updatedAt: 1 });
    backend.seed({ docId: id(2), title: 'banana', notebookId: abel, createdAt: 2, updatedAt: 2 });
    backend.seed({ docId: id(3), title: 'cherry', notebookId: zed, createdAt: 3, updatedAt: 3 });
    backend.seed({ docId: id(4), title: 'date', notebookId: zed, createdAt: 4, updatedAt: 4 });
    await openJournal(backend);

    const names = (): string[] => {
      const tree = screen.getByRole('list', { name: 'Notebooks and entries' });
      return within(tree)
        .getAllByRole('button')
        .map((b) => b.querySelector('.tree-label')?.textContent)
        .filter((t): t is string => t === 'Abel' || t === 'Zed');
    };

    await waitFor(() => expect(drawn()).toEqual(['banana', 'apple', 'date', 'cherry']));
    expect(names()).toEqual(['Abel', 'Zed']);

    await chooseOrder('Created, oldest first');
    await waitFor(() => expect(drawn()).toEqual(['apple', 'banana', 'cherry', 'date']));
    expect(names()).toEqual(['Abel', 'Zed']);
  });
});

describe('the whole journal is in the sidebar', () => {
  it('asks for the list without a limit, so nothing is silently left out', async () => {
    const backend = fakeBackend();
    for (let n = 0; n < 60; n += 1) {
      backend.seed({ docId: String(n).padStart(32, '0'), title: `Entry ${n}`, createdAt: n, updatedAt: n });
    }
    await openJournal(backend);

    await waitFor(() => expect(drawn()).toHaveLength(60));
    const asked = backend.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/entries'));
    expect(asked.every((c) => !c.path.includes('limit='))).toBe(true);
  });
});

describe('a save moves one row rather than re-reading the journal', () => {
  it('does not ask for the list again after an autosave', async () => {
    const backend = fakeBackend();
    threeEntries(backend);
    await openJournal(backend);
    await waitFor(() => expect(drawn()).toHaveLength(3));

    await userEvent.click(await screen.findByRole('button', { name: /^Alpha/ }));
    await waitFor(() => {
      expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Alpha');
    });
    const listedSoFar = backend.calls.filter(
      (c) => c.method === 'GET' && c.path.startsWith('/entries?') === false && c.path === '/entries',
    ).length;

    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), '!');
    await waitFor(() => expect(backend.row(id(2))?.title).toBe('Alpha!'));

    expect(
      backend.calls.filter((c) => c.method === 'GET' && c.path === '/entries').length,
    ).toBe(listedSoFar);
  });

  it('still moves the row the save changed, under the order in force', async () => {
    const backend = fakeBackend({ view: { entrySort: 'name-asc' } });
    threeEntries(backend);
    await openJournal(backend);
    await waitFor(() => expect(drawn()).toEqual(['Alpha', 'Beta', 'Gamma']));

    await userEvent.click(await screen.findByRole('button', { name: /^Alpha/ }));
    await waitFor(() => {
      expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Alpha');
    });
    await userEvent.clear(screen.getByRole('textbox', { name: 'Title' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), 'Zulu');

    await waitFor(() => expect(drawn()).toEqual(['Beta', 'Gamma', 'Zulu']));
  });

  it('still puts a tag added in the editor on the sidebar', async () => {
    const backend = fakeBackend();
    threeEntries(backend);
    await openJournal(backend);
    await waitFor(() => expect(drawn()).toHaveLength(3));

    await userEvent.click(await screen.findByRole('button', { name: /^Alpha/ }));
    await waitFor(() => {
      expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Alpha');
    });
    await userEvent.type(screen.getByRole('textbox', { name: 'Tags' }), 'garden{Enter}');
    await waitFor(() => expect(backend.row(id(2))?.tags).toEqual(['garden']));

    expect((await tagUnderGoTo('garden')).textContent).toContain('garden');
  });
});
