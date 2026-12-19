// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { sayFiles } from './TrashPane.js';
import { buildTrashTree } from './TrashTree.js';
import { openJournal, trashByMenu } from './test-nav.js';

afterEach(cleanup);

const trash = () => screen.getByRole('list', { name: 'Entries in the trash' });

async function seedBook(
  backend: FakeBackend,
  title: string,
  parentId: string | null = null,
): Promise<string> {
  const reply = await backend.request('POST', '/notebooks', { title, parentId });
  return (reply.body as { docId: string }).docId;
}

const book = (
  docId: string,
  title: string,
  parentId: string | null = null,
  role: 'uncategorised' | null = null,
) => ({
  docId,
  title,
  parentId,
  createdAt: 0,
  updatedAt: 0,
  role,
});

const entry = (docId: string, title: string, notebookId: string | null) => ({
  docId,
  title,
  excerpt: '',
  thumbnail: null,
  tags: [],
  createdAt: 0,
  updatedAt: 0,
  notebookId,
});

const goToTrash = () => userEvent.click(screen.getByRole('button', { name: 'Trash' }));

describe('the shape of the trash', () => {
  it('draws a live notebook only when something under it is deleted', () => {
    const live = [book('nb-1', 'Travel'), book('nb-2', 'Work'), book('nb-3', 'Ideas', 'nb-1')];
    const { roots } = buildTrashTree(live, [], [entry('e-1', 'Packing', 'nb-3')]);

    expect(roots.map((n) => n.notebook.title)).toEqual(['Travel']);
    expect(roots[0]?.trashed).toBe(false);
    expect(roots[0]?.children.map((c) => c.notebook.title)).toEqual(['Ideas']);
    expect(roots[0]?.children[0]?.entries.map((e) => e.title)).toEqual(['Packing']);
  });

  it('draws a trashed notebook under the live one it came out of', () => {
    const { roots } = buildTrashTree([book('nb-1', 'Travel')], [book('nb-2', 'Ideas', 'nb-1')], []);
    expect(roots[0]?.trashed).toBe(false);
    expect(roots[0]?.children[0]?.trashed).toBe(true);
  });

  it('keeps an entry whose notebook is in neither list, rather than dropping it', () => {
    const { roots, loose } = buildTrashTree([], [], [entry('e-1', 'Older', 'nb-gone')]);
    expect(roots).toEqual([]);
    expect(loose.map((e) => e.title)).toEqual(['Older']);
  });

  it('shows the structure on screen, saying which rows are not in the trash', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const ideas = await seedBook(backend, 'Ideas', travel);
    backend.seed({ docId: 'a'.repeat(32), title: 'Packing list', notebookId: ideas });
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ideas' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete notebook' }));
    await goToTrash();

    expect(await within(trash()).findByText('Travel')).toBeTruthy();
    expect(within(trash()).getByText(/not in the trash/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Restore Travel/ })).toBeNull();
    expect(within(trash()).getByText('Ideas')).toBeTruthy();
    expect(within(trash()).getByText('Packing list')).toBeTruthy();
    expect(within(trash()).queryByText('Journal')).toBeNull();
  });
});

describe('getting things back', () => {
  it('keeps the journal on screen when the trash answers late', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Thrown away' });
    backend.seed({ docId: 'b'.repeat(32), title: 'Still here' });
    let held: (() => void) | null = null;
    let holding = false;
    const slow: typeof backend = Object.assign(Object.create(backend) as typeof backend, {
      request: async (method: string, path: string, body?: unknown) => {
        const reply = await backend.request(method, path, body);
        if (holding && method === 'GET' && path.includes('deleted=true') && !path.startsWith('/notebooks')) {
          await new Promise<void>((release) => (held = release));
        }
        return reply;
      },
    });
    await openJournal(slow);

    await trashByMenu('Thrown away');
    await goToTrash();
    holding = true;
    await userEvent.click(await within(trash()).findByRole('button', { name: 'Restore Thrown away' }));
    await waitFor(() => expect(held).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Library' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Notebooks' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Trash' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Journal' }));
    await screen.findByRole('button', { name: /^Still here/ });

    held!();
    await new Promise((settle) => setTimeout(settle, 50));
    expect(screen.getByRole('button', { name: /^Still here/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Thrown away/ })).toBeTruthy();
  });

  it('restores a notebook and what its delete took', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const ideas = await seedBook(backend, 'Ideas', travel);
    backend.seed({ docId: 'a'.repeat(32), title: 'Packing list', notebookId: ideas });
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete notebook' }));
    await goToTrash();

    await userEvent.click(
      await within(trash()).findByRole('button', {
        name: 'Restore Travel and everything in it',
      }),
    );

    await waitFor(() => {
      expect(backend.countOf('POST', `/notebooks/${travel}/restore`)).toBe(1);
    });
    expect(backend.row('a'.repeat(32))!.deletedAt).toBeNull();
  });

  it('leaves alone an entry the user trashed on its own', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'Swept', notebookId: travel });
    backend.seed({ docId: 'b'.repeat(32), title: 'Mine', notebookId: travel });
    await openJournal(backend);

    await trashByMenu('Mine');

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete notebook' }));
    await goToTrash();
    await userEvent.click(
      await within(trash()).findByRole('button', {
        name: 'Restore Travel and everything in it',
      }),
    );

    await waitFor(() => expect(backend.row('a'.repeat(32))!.deletedAt).toBeNull());
    expect(backend.row('b'.repeat(32))!.deletedAt).not.toBeNull();
  });

  it('restores one entry on its own', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', notebookId: travel });
    await openJournal(backend);

    await trashByMenu('Monday');
    await goToTrash();
    await userEvent.click(await within(trash()).findByRole('button', { name: 'Restore Monday' }));

    await waitFor(() => expect(backend.row('a'.repeat(32))!.deletedAt).toBeNull());
  });
});

describe('emptying it means it', () => {
  it('asks before destroying a notebook, and says it takes the contents', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'Packing list', notebookId: travel });
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete notebook' }));
    await goToTrash();

    await userEvent.click(
      await within(trash()).findByRole('button', {
        name: 'Delete Travel and everything in it forever',
      }),
    );
    const asked = await screen.findByRole('alertdialog', { name: 'Delete Travel forever' });
    within(asked).getByRole('heading', { name: 'Delete “Travel” and everything in it forever?' });
    await within(asked).findByText(/^Frees about/);

    await userEvent.click(within(asked).getByRole('button', { name: 'Delete forever' }));
    await waitFor(() => {
      expect(backend.countOf('POST', `/notebooks/${travel}/purge`)).toBe(1);
    });
    expect(backend.row('a'.repeat(32))!.purgedAt).not.toBeNull();
  });
});

describe('the trash is not a second editor', () => {
  it('offers only restoring and destroying on a trashed notebook', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'Packing list', notebookId: travel });
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete notebook' }));
    await goToTrash();

    await within(trash()).findByText('Travel');
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Travel' }));
    const menu = screen.getByRole('menu', { name: 'Travel' });
    expect(within(menu).getByRole('menuitem', { name: 'Restore, with everything in it' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Delete forever' })).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: 'Rename' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: /New/ })).toBeNull();
  });

  it('offers no way to write a new entry or notebook from inside the trash', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', notebookId: travel });
    await openJournal(backend);
    await goToTrash();

    expect(screen.queryByRole('button', { name: 'Add New Journal Entry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add New Notebook' })).toBeNull();
  });
});

describe('settings opened from the trash', () => {
  it('goes back to the journal, not the trash, however settings is left', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Thrown away' });
    backend.seed({ docId: 'b'.repeat(32), title: 'Still here' });
    await openJournal(backend);
    await trashByMenu('Thrown away');

    const ways = [
      () => userEvent.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name: 'Journal' })),
      () => userEvent.click(screen.getByRole('button', { name: 'Back to the journal' })),
      () => userEvent.keyboard('{Escape}'),
    ];
    for (const leave of ways) {
      await goToTrash();
      await within(trash()).findByRole('button', { name: 'Restore Thrown away' });
      await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
      await screen.findByRole('heading', { name: 'Settings', level: 1 });
      await leave();
      await screen.findByRole('button', { name: /^Still here/ });
      expect(screen.queryByRole('list', { name: 'Entries in the trash' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Trash' })).toBeTruthy();
    }
  });
});

describe('restoring by right-click', () => {
  const rightClick = (on: HTMLElement) => fireEvent.contextMenu(on);

  it('restores a whole notebook from a right-click', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'Packing list', notebookId: travel });
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete notebook' }));
    await goToTrash();

    rightClick((await within(trash()).findByText('Travel')).closest('.trash-book')!);
    await userEvent.click(
      screen.getByRole('menuitem', { name: 'Restore, with everything in it' }),
    );

    await waitFor(() => {
      expect(backend.countOf('POST', `/notebooks/${travel}/restore`)).toBe(1);
    });
    expect(backend.row('a'.repeat(32))!.deletedAt).toBeNull();
  });

  it('restores one entry from a right-click, and its notebook comes with it', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'Packing list', notebookId: travel });
    await openJournal(backend);

    await trashByMenu('Packing list');
    await goToTrash();

    rightClick((await within(trash()).findByText('Packing list')).closest('.trash-entry')!);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Restore' }));

    await waitFor(() => expect(backend.row('a'.repeat(32))!.deletedAt).toBeNull());
  });

  it('closes on Escape without restoring anything', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', notebookId: travel });
    await openJournal(backend);

    await trashByMenu('Monday');
    await goToTrash();

    rightClick((await within(trash()).findByText('Monday')).closest('.trash-entry')!);
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(backend.row('a'.repeat(32))!.deletedAt).not.toBeNull();
  });

  it('gives a path heading no menu, because it is not in the trash', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const ideas = await seedBook(backend, 'Ideas', travel);
    backend.seed({ docId: 'a'.repeat(32), title: 'Packing list', notebookId: ideas });
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ideas' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete notebook' }));
    await goToTrash();

    rightClick(await within(trash()).findByText('Travel'));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('Empty trash', () => {
  async function seedTrash() {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const home = await seedBook(backend, 'Home');
    backend.seed({ docId: 'a'.repeat(32), title: 'Packing list', notebookId: travel });
    backend.seed({ docId: 'b'.repeat(32), title: 'Monday', notebookId: home });
    backend.seed({ docId: 'c'.repeat(32), title: 'Tuesday', notebookId: home });
    await openJournal(backend);

    await trashByMenu('Monday');
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete notebook' }));
    await goToTrash();
    await within(trash()).findByText('Monday');
    return backend;
  }

  it('asks first, naming what goes, and sends nothing on Cancel', async () => {
    const backend = await seedTrash();

    await userEvent.click(screen.getByRole('button', { name: 'Empty trash' }));
    expect(screen.getByText(/Delete 2 entries and 1 notebook for good\?/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(backend.countOf('POST', '/trash/empty')).toBe(0);
    expect(screen.queryByText(/for good\?/)).toBeNull();
    expect(within(trash()).getByText('Monday')).toBeTruthy();
  });

  it('empties the trash on Delete forever, and says what went', async () => {
    const backend = await seedTrash();

    await userEvent.click(screen.getByRole('button', { name: 'Empty trash' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete forever' }));

    await waitFor(() => expect(backend.countOf('POST', '/trash/empty')).toBe(1));
    expect(await screen.findByText('Deleted 2 entries and 1 notebook for good.')).toBeTruthy();
    expect(await within(trash()).findByText('Trash is empty.')).toBeTruthy();
    expect(backend.row('a'.repeat(32))!.purgedAt).not.toBeNull();
    expect(backend.row('b'.repeat(32))!.purgedAt).not.toBeNull();
    expect(backend.row('c'.repeat(32))!.deletedAt).toBeNull();
    expect((screen.getByRole('button', { name: 'Empty trash' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('is there but cannot be pressed when the trash is empty', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', notebookId: await seedBook(backend, 'Home') });
    await openJournal(backend);
    await goToTrash();
    await within(trash()).findByText('Trash is empty.');
    expect((screen.getByRole('button', { name: 'Empty trash' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('what delete forever says about files', () => {
  it('names the files that go and the ones another entry keeps, and says nothing when there are none', () => {
    expect(sayFiles({ files: 10, keptFiles: 0 }, false)).toBe('Also deletes 10 files only this entry shows.');
    expect(sayFiles({ files: 1, keptFiles: 2 }, true)).toBe('Also deletes 1 file only these entries show. 2 files other entries show are kept.');
    expect(sayFiles({ files: 0, keptFiles: 1 }, false)).toBe('1 file other entries show is kept.');
    expect(sayFiles({ files: 0, keptFiles: 0 }, false)).toBeNull();
  });
});

describe('picking several in the trash', () => {
  const rowOf = async (title: string) =>
    within(await screen.findByRole('list', { name: 'Entries in the trash' })).findByRole('button', { name: new RegExp(`^${title}`) });

  async function threeInTheTrash(): Promise<FakeBackend> {
    const backend = fakeBackend();
    for (const [n, title] of ['Monday', 'Tuesday', 'Wednesday'].entries()) {
      backend.seed({ docId: String(n + 1).repeat(32), title, deletedAt: Date.now() });
    }
    await openJournal(backend);
    await userEvent.click(screen.getByRole('button', { name: 'Trash' }));
    return backend;
  }

  it('picks with Ctrl and Shift, and deletes the lot forever from one right-click', async () => {
    const backend = await threeInTheTrash();
    const user = userEvent.setup();
    await user.click(await rowOf('Monday'));
    await user.keyboard('{Shift>}');
    await user.click(await rowOf('Tuesday'));
    await user.keyboard('{/Shift}');
    expect((await rowOf('Monday')).getAttribute('aria-selected')).toBe('true');
    expect((await rowOf('Tuesday')).getAttribute('aria-selected')).toBe('true');
    expect((await rowOf('Wednesday')).getAttribute('aria-selected')).toBeNull();

    fireEvent.contextMenu(await rowOf('Tuesday'));
    await user.click(within(screen.getByRole('menu', { name: '2 items' })).getByRole('menuitem', { name: 'Delete 2 items forever' }));
    const asked = await screen.findByRole('alertdialog', { name: 'Delete 2 items forever' });
    await within(asked).findByText(/^Frees about/);
    expect(backend.countOf('DELETE', 'permanent=true')).toBe(0);
    await user.click(within(asked).getByRole('button', { name: 'Delete forever' }));

    await waitFor(() => expect(backend.row('1'.repeat(32))!.purgedAt).not.toBeNull());
    expect(backend.row('2'.repeat(32))!.purgedAt).not.toBeNull();
    expect(backend.row('3'.repeat(32))!.purgedAt).toBeNull();
  });

  it('restores everything picked with Ctrl, and a plain click lets go of a pick', async () => {
    const backend = await threeInTheTrash();
    const user = userEvent.setup();
    await user.keyboard('{Control>}');
    await user.click(await rowOf('Monday'));
    await user.click(await rowOf('Wednesday'));
    await user.keyboard('{/Control}');
    fireEvent.contextMenu(await rowOf('Monday'));
    await user.click(screen.getByRole('menuitem', { name: 'Restore 2 items' }));
    await waitFor(() => expect(backend.row('1'.repeat(32))!.deletedAt).toBeNull());
    expect(backend.row('3'.repeat(32))!.deletedAt).toBeNull();
    expect(backend.row('2'.repeat(32))!.deletedAt).not.toBeNull();

    await user.keyboard('{Control>}');
    await user.click(await rowOf('Tuesday'));
    await user.keyboard('{/Control}');
    expect((await rowOf('Tuesday')).getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Escape}');
    expect((await rowOf('Tuesday')).getAttribute('aria-selected')).toBeNull();
  });
});
