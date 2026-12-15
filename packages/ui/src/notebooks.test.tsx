// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import {
  buildTree,
  newEntryGoesIn,
  newNotebookGoesIn,
  notebookChoices,
  rangeBetween,
  rowsInDrawnOrder,
  trailOf,
  unpackRows,
} from './NotebookTree.js';
import { openBranch, openJournal } from './test-nav.js';
import { MAX_NOTEBOOK_DEPTH } from '@wrenmi/api-contract';

afterEach(cleanup);

const tree = () => screen.getByRole('list', { name: 'Notebooks and entries' });

async function seedBook(
  backend: FakeBackend,
  title: string,
  parentId: string | null = null,
): Promise<string> {
  const reply = await backend.request('POST', '/notebooks', { title, parentId });
  return (reply.body as { docId: string }).docId;
}

async function seedChain(backend: FakeBackend, levels: number): Promise<string[]> {
  const ids: string[] = [];
  for (let level = 1; level <= levels; level += 1) {
    ids.push(await seedBook(backend, `Level ${String(level)}`, ids.at(-1) ?? null));
  }
  return ids;
}

function drag(from: HTMLElement, to: HTMLElement): void {
  const store = new Map<string, string>();
  const dataTransfer = {
    setData: (type: string, value: string) => store.set(type, value),
    getData: (type: string) => store.get(type) ?? '',
    set dropEffect(_v: string) {},
    set effectAllowed(_v: string) {},
  };
  fireEvent.dragStart(from, { dataTransfer });
  fireEvent.dragOver(to, { dataTransfer });
  fireEvent.drop(to, { dataTransfer });
}

describe('the tree the sidebar draws', () => {
  it('nests notebooks, and puts an entry under the one it is in', async () => {
    const backend = fakeBackend();
    const personal = await seedBook(backend, 'Personal');
    const daily = await seedBook(backend, 'Daily notes', personal);
    backend.seed({ docId: 'a'.repeat(32), title: 'Odds and ends', notebookId: daily });

    await openJournal(backend);

    expect(await within(tree()).findByText('Personal')).toBeTruthy();
    expect(within(tree()).getByText('Daily notes')).toBeTruthy();
    expect(within(tree()).getByText('Odds and ends')).toBeTruthy();
  });

  it('shows an empty notebook, so something can be put in it', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Archive');
    await openJournal(backend);
    expect(await within(tree()).findByText('Archive')).toBeTruthy();
  });

  it('lists an entry in no notebook at the top, under no invented heading', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'b'.repeat(32), title: 'Older thing', notebookId: null });
    await openJournal(backend);

    expect(await within(tree()).findByText('Older thing')).toBeTruthy();
    expect(screen.queryByText(/unfiled/i)).toBeNull();
    expect(screen.queryByText(/no notebook/i)).toBeNull();
  });

  it('counts only the entries directly in a notebook, and nothing else', async () => {
    const backend = fakeBackend();
    const personal = await seedBook(backend, 'Personal');
    const travel = await seedBook(backend, 'Travel', personal);
    backend.seed({ docId: 'c'.repeat(32), title: 'One', notebookId: travel });
    backend.seed({ docId: 'd'.repeat(32), title: 'Two', notebookId: travel });

    await openJournal(backend);
    await within(tree()).findByText('Travel');
    const rowOf = (name: string) =>
      within(tree()).getByText(name).closest('.tree-book') as HTMLElement;
    expect(rowOf('Travel').querySelector('.tree-count')?.textContent).toBe('2 entries');
    expect(rowOf('Personal').querySelector('.tree-count')).toBeNull();
    expect(tree().textContent ?? '').not.toMatch(/\(\s*\d+\s*\)/);
  });
});

const openEntryIn = (notebookId: string | null) => ({
  docId: 'x',
  title: '',
  excerpt: '',
  thumbnail: null,
  tags: [],
  createdAt: 0,
  updatedAt: 0,
  notebookId,
});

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

describe('where a new thing goes', () => {
  const tworoots = [book('nb-1', 'Alpha'), book('nb-2', 'Beta')];

  it('is the selected notebook, before anything else', () => {
    expect(newEntryGoesIn('nb-1', undefined, tworoots)).toBe('nb-1');
    expect(newEntryGoesIn('nb-1', openEntryIn('nb-2'), tworoots)).toBe('nb-1');
  });

  it("is the open entry's notebook when nothing is selected", () => {
    expect(newEntryGoesIn(null, openEntryIn('nb-2'), tworoots)).toBe('nb-2');
  });

  it('falls back to the first notebook rather than to no notebook', () => {
    expect(newEntryGoesIn(null, undefined, tworoots)).toBe('nb-1');
    expect(newEntryGoesIn(null, undefined, [...tworoots].reverse())).toBe('nb-1');
  });

  it('has no answer only when there are no notebooks at all', () => {
    expect(newEntryGoesIn(null, undefined, [])).toBeNull();
  });

  it('puts a new notebook at the top when nothing is selected', () => {
    expect(newNotebookGoesIn(null, undefined, tworoots)).toBeNull();
    expect(newNotebookGoesIn('nb-1', undefined, tworoots)).toBe('nb-1');
    expect(newNotebookGoesIn(null, openEntryIn('nb-2'), tworoots)).toBe('nb-2');
  });

  it('puts a new entry in the notebook the user selected', async () => {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Work'));
    await userEvent.click(screen.getByRole('button', { name: 'Add New Journal Entry' }));

    await waitFor(() => {
      expect(backend.bodyOf('POST', '/entries')).toMatchObject({ notebookId: work });
    });
    expect(backend.countOf('PUT', '/notebook')).toBe(0);
  });

  it('puts a new entry beside the one already open, when nothing is selected', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'e'.repeat(32), title: 'Packing list', notebookId: travel });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Packing list'));
    await userEvent.click(screen.getByRole('button', { name: 'Add New Journal Entry' }));

    await waitFor(() => {
      expect(backend.bodyOf('POST', '/entries')).toMatchObject({ notebookId: travel });
    });
  });

  it('offers to write, and says what is missing, when there are no notebooks', async () => {
    const backend = fakeBackend({ noNotebooks: true });
    await openJournal(backend);

    await screen.findByRole('button', { name: 'Add New Notebook' });
    await waitFor(() => expect(within(tree()).getByText('Nothing here yet.')).toBeTruthy());

    await userEvent.click(screen.getByRole('button', { name: 'Add New Journal Entry' }));
    const said = await screen.findByRole('alert');
    expect(said.textContent).toMatch(/Create a notebook to save this entry/);
    expect(screen.getByLabelText('Name for the new notebook')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
  });

  it('makes the notebook and the entry together, carrying the title over', async () => {
    const backend = fakeBackend({ noNotebooks: true });
    await openJournal(backend);
    await screen.findByRole('button', { name: 'Add New Notebook' });

    await userEvent.click(screen.getByRole('button', { name: 'Add New Journal Entry' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), 'The first morning');
    await userEvent.type(
      screen.getByLabelText('Name for the new notebook'),
      'Mornings{Enter}',
    );

    await waitFor(() => expect(within(tree()).getByText('Mornings')).toBeTruthy());
    await waitFor(() => {
      expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'The first morning');
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('makes a notebook where the user is standing', async () => {
    const backend = fakeBackend();
    const personal = await seedBook(backend, 'Personal');
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Personal'));
    await userEvent.click(screen.getByRole('button', { name: 'Add New Notebook' }));
    await userEvent.type(screen.getByLabelText('Name for the new notebook'), 'Daily notes{Enter}');

    await waitFor(() => {
      expect(backend.bodyOf('POST', '/notebooks')).toEqual({
        title: 'Daily notes',
        parentId: personal,
      });
    });
  });

  it('makes a top-level notebook from the header, whatever is selected', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Personal');
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Personal'));
    await userEvent.click(screen.getByRole('button', { name: 'Add a notebook at the top level' }));
    await userEvent.type(screen.getByLabelText('Name for the new notebook'), 'Archive{Enter}');

    await waitFor(() => {
      expect(backend.bodyOf('POST', '/notebooks')).toEqual({ title: 'Archive', parentId: null });
    });
  });

  it('offers the same from a right-click on the Notebooks header', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Personal');
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Personal'));
    const header = screen.getByText('Notebooks', { selector: '.shelf-label' }).closest('h2')!;
    fireEvent.contextMenu(header);
    const menu = screen.getByRole('menu', { name: 'Notebooks' });
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Add new notebook' }));
    expect(screen.queryByRole('menu', { name: 'Notebooks' })).toBeNull();

    await userEvent.type(screen.getByLabelText('Name for the new notebook'), 'Archive{Enter}');
    await waitFor(() => {
      expect(backend.bodyOf('POST', '/notebooks')).toEqual({ title: 'Archive', parentId: null });
    });
  });

  it('closes the header menu on Escape without making anything', async () => {
    const backend = fakeBackend();
    await openJournal(backend);
    fireEvent.contextMenu(
      screen.getByText('Notebooks', { selector: '.shelf-label' }).closest('h2')!,
    );
    expect(screen.getByRole('menu', { name: 'Notebooks' })).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Notebooks' })).toBeNull();
    expect(screen.queryByLabelText('Name for the new notebook')).toBeNull();
  });
});

describe('the two selected states are two different things', () => {

  it('marks the open entry and the selected notebook differently', async () => {
    const backend = fakeBackend();
    const alpha = await seedBook(backend, 'Alpha');
    backend.seed({ docId: 'a'.repeat(32), title: 'Bills', notebookId: alpha });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Alpha'));
    await userEvent.click(within(tree()).getByText('Bills'));

    const book = within(tree()).getByText('Alpha').closest('.tree-book');
    const entry = within(tree()).getByText('Bills').closest('.tree-entry');
    expect(book?.classList.contains('on')).toBe(true);
    expect(entry?.classList.contains('on')).toBe(true);
    expect(within(book as HTMLElement).getByRole('button', { name: /^Alpha/ }).getAttribute('aria-current')).toBe('true');
    expect(within(entry as HTMLElement).getByRole('button', { name: /^Bills/ }).getAttribute('aria-current')).toBe('true');
    expect(tree().textContent).not.toContain('new entries go here');
  });

  it('lets a notebook be unselected by pressing it again', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Alpha');
    await openJournal(backend);

    const row = await within(tree()).findByText('Alpha');
    const button = () => within(tree()).getByRole('button', { name: /^Alpha/ });
    await userEvent.click(row);
    expect(button().getAttribute('aria-current')).toBe('true');
    await userEvent.click(within(tree()).getByText('Alpha'));
    expect(button().getAttribute('aria-current')).toBeNull();
  });
});

describe('moving things by dragging', () => {
  it('puts a dragged entry into the notebook it was dropped on', async () => {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: 'f'.repeat(32), title: 'Loose note' });
    await openJournal(backend);

    const entry = await within(tree()).findByText('Loose note');
    const target = within(tree()).getByText('Work');
    drag(entry.closest('button')!, target.closest('.tree-book')!);

    await waitFor(() => {
      expect(backend.bodyOf('PUT', '/notebook')).toEqual({ notebookId: work });
    });
  });

  it('moves a notebook under another one', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Ideas');
    const travel = await seedBook(backend, 'Travel');
    await openJournal(backend);

    const ideas = await within(tree()).findByText('Ideas');
    const target = within(tree()).getByText('Travel');
    drag(ideas.closest('button')!, target.closest('.tree-book')!);

    await waitFor(() => {
      expect(backend.bodyOf('PATCH', '/notebooks')).toEqual({ parentId: travel });
    });
  });

  function dragAt(from: HTMLElement, to: HTMLElement, clientY: number): void {
    const store = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => store.set(type, value),
      getData: (type: string) => store.get(type) ?? '',
      set dropEffect(_v: string) {},
      set effectAllowed(_v: string) {},
    };
    to.getBoundingClientRect = () => ({ top: 100, bottom: 140, height: 40, left: 0, right: 300, width: 300, x: 0, y: 100, toJSON: () => ({}) });
    const at = (event: Event): Event => Object.defineProperty(event, 'clientY', { value: clientY });
    fireEvent.dragStart(from, { dataTransfer });
    fireEvent(to, at(createEvent.dragOver(to, { dataTransfer })));
    fireEvent(to, at(createEvent.drop(to, { dataTransfer })));
  }

  const drawnBooks = () => [...tree().querySelectorAll('.tree-book .tree-label')].map((label) => label.textContent);

  it('puts a notebook above another from the top edge of its row, and keeps that order', async () => {
    const backend = fakeBackend();
    const another = await seedBook(backend, 'Another notebook');
    const zebra = await seedBook(backend, 'Zebra');
    await openJournal(backend);
    await within(tree()).findByText('Zebra');
    expect(drawnBooks()).toEqual(['Another notebook', 'Journal', 'Zebra']);

    const row = within(tree()).getByText('Another notebook').closest<HTMLElement>('.tree-book')!;
    dragAt(within(tree()).getByText('Zebra').closest('button')!, row, 102);

    await waitFor(() => expect(drawnBooks()).toEqual(['Zebra', 'Another notebook', 'Journal']));
    expect(backend.bodyOf('POST', `/notebooks/${zebra}/place`)).toMatchObject({ parentId: null, order: [zebra, another, expect.any(String)] });
    expect(backend.countOf('PATCH', '/notebooks')).toBe(0);
  });

  it('puts a notebook below another from its bottom edge, and inside it from its middle', async () => {
    const backend = fakeBackend();
    const another = await seedBook(backend, 'Another notebook');
    await seedBook(backend, 'Zebra');
    await openJournal(backend);
    await within(tree()).findByText('Zebra');

    const journal = () => within(tree()).getByText('Journal').closest<HTMLElement>('.tree-book')!;
    dragAt(within(tree()).getByText('Another notebook').closest('button')!, journal(), 138);
    await waitFor(() => expect(backend.countOf('POST', `/notebooks/${another}/place`)).toBe(1));
    expect(backend.bodyOf('POST', `/notebooks/${another}/place`)).toMatchObject({ parentId: null });
    await waitFor(() => expect(drawnBooks()).toEqual(['Journal', 'Another notebook', 'Zebra']));
    expect(backend.countOf('PATCH', '/notebooks')).toBe(0);

    dragAt(within(tree()).getByText('Zebra').closest('button')!, within(tree()).getByText('Another notebook').closest<HTMLElement>('.tree-book')!, 120);
    await waitFor(() => expect(backend.bodyOf('PATCH', '/notebooks')).toEqual({ parentId: another }));
  });

  it('moves a notebook back out to the top of the tree', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    await seedBook(backend, 'Ideas', travel);
    await openJournal(backend);

    const ideas = await within(tree()).findByText('Ideas');
    drag(ideas.closest('button')!, tree());

    await waitFor(() => {
      expect(backend.bodyOf('PATCH', '/notebooks')).toEqual({ parentId: null });
    });
  });

  it('does nothing at all when an entry is dropped on the top of the tree', async () => {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: 'f'.repeat(32), title: 'Stays put', notebookId: work });
    await openJournal(backend);

    const entry = await within(tree()).findByText('Stays put');
    drag(entry.closest('button')!, tree());

    await waitFor(() => expect(within(tree()).getByText('Stays put')).toBeTruthy());
    expect(backend.countOf('PUT', '/notebook')).toBe(0);
    expect(backend.row('f'.repeat(32))!.notebookId).toBe(work);
  });

  it('says why, in words, when the tree refuses a drop', async () => {
    const backend = fakeBackend();
    await seedChain(backend, MAX_NOTEBOOK_DEPTH);
    const other = await seedBook(backend, 'Other');
    await seedBook(backend, 'OtherChild', other);

    await openJournal(backend);
    const dragged = await within(tree()).findByText('Other');
    const onto = within(tree()).getByText(`Level ${String(MAX_NOTEBOOK_DEPTH)}`);
    drag(dragged.closest('button')!, onto.closest('.tree-book')!);

    expect(await screen.findByText(/10 levels deep/i)).toBeTruthy();
  });

  it('says a notebook cannot go inside its own', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    await seedBook(backend, 'Ideas', travel);

    await openJournal(backend);
    const parent = await within(tree()).findByText('Travel');
    const child = within(tree()).getByText('Ideas');
    drag(parent.closest('button')!, child.closest('.tree-book')!);

    expect(await screen.findByText(/cannot be put inside itself/i)).toBeTruthy();
  });
});

describe('the row menu', () => {
  it('opens on a right-click, with six rows and the makes under New', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Work');
    await openJournal(backend);

    fireEvent.contextMenu((await within(tree()).findByText('Work')).closest('.tree-book')!);

    const menu = screen.getByRole('menu', { name: 'Work' });
    const rows = Array.from(menu.querySelectorAll(':scope > [role="menuitem"], :scope > .menu-branch > [role="menuitem"]'), (row) =>
      row.textContent?.replace('›', '').trim(),
    );
    expect(rows).toEqual(['New', 'Rename', 'Move to…', 'Bookmark', 'More', 'Delete notebook']);
    const made = await openBranch('New');
    expect(within(made).getByRole('menuitem', { name: 'Notebook inside' })).toBeTruthy();
    expect(within(made).getByRole('menuitem', { name: 'Journal entry here' })).toBeTruthy();
    const more = await openBranch('More');
    expect(Array.from(more.querySelectorAll('[role="menuitem"]'), (row) => row.textContent)).toEqual([
      'Add icon…',
      'Copy link to notebook',
      'Export this notebook…',
      'Unpack notebook',
    ]);
    expect(screen.queryByRole('menu', { name: 'New' })).toBeNull();
  });

  it('opens from a button too, because a right-click is not a keyboard', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Work');
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Work' }));
    expect(screen.getByRole('menu', { name: 'Work' })).toBeTruthy();
  });

  it('closes on Escape without doing anything', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Work');
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Work' }));
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(backend.countOf('PATCH', '/notebooks')).toBe(0);
  });

  it('renames in place, on the row, keeping the name it had', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Work');
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Work' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));

    const field = screen.getByLabelText('New name for Work');
    expect((field as HTMLInputElement).value).toBe('Work');
    await userEvent.clear(field);
    await userEvent.type(field, 'Work notes{Enter}');

    await waitFor(() => {
      expect(backend.bodyOf('PATCH', '/notebooks')).toEqual({ title: 'Work notes' });
    });
  });

  it('sends nothing when a rename is abandoned', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Work');
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Work' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    await userEvent.type(screen.getByLabelText('New name for Work'), '{Escape}');

    await waitFor(() => expect(screen.queryByLabelText('New name for Work')).toBeNull());
    expect(backend.countOf('PATCH', '/notebooks')).toBe(0);
  });

  it('makes a notebook inside the one the menu belongs to', async () => {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Work' }));
    await userEvent.click(within(await openBranch('New')).getByRole('menuitem', { name: 'Notebook inside' }));
    await userEvent.type(screen.getByLabelText('Name for the new notebook'), 'Reviews{Enter}');

    await waitFor(() => {
      expect(backend.bodyOf('POST', '/notebooks')).toEqual({ title: 'Reviews', parentId: work });
    });
  });

  it('makes an entry in the notebook pointed at, not the one selected', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Selected');
    const other = await seedBook(backend, 'Pointed at');
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Selected'));
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Pointed at' }));
    await userEvent.click(within(await openBranch('New')).getByRole('menuitem', { name: 'Journal entry here' }));

    await waitFor(() => {
      expect(backend.bodyOf('POST', '/entries')).toMatchObject({ notebookId: other });
    });
  });

  it('an entry row answers a right-click too', async () => {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: 'c'.repeat(32), title: 'Monday', notebookId: work });
    await openJournal(backend);

    fireEvent.contextMenu((await within(tree()).findByText('Monday')).closest('li')!);

    const menu = screen.getByRole('menu', { name: 'Monday' });
    expect(within(menu).getByRole('menuitem', { name: 'Move to trash' })).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: 'Rename' })).toBeNull();

    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Move to trash' }));
    await waitFor(() => {
      expect(backend.countOf('DELETE', `/entries/${'c'.repeat(32)}`)).toBe(1);
    });
  });
});

describe('where the open entry lives', () => {
  it('builds the trail from the top down, and nothing for an entry with no notebook', () => {
    const travel = book('nb-1', 'Travel');
    const ideas = book('nb-2', 'Ideas', 'nb-1');
    const europe = book('nb-3', 'Europe', 'nb-2');
    expect(trailOf([travel, ideas, europe], 'nb-3').map((n) => n.title)).toEqual([
      'Travel',
      'Ideas',
      'Europe',
    ]);
    expect(trailOf([travel, ideas, europe], null)).toEqual([]);
    expect(trailOf([travel], 'nb-9')).toEqual([]);
  });

  it('lists every notebook at every level, in tree order, with its path', () => {
    const choices = notebookChoices([
      book('nb-3', 'Europe', 'nb-2'),
      book('nb-2', 'Ideas', 'nb-1'),
      book('nb-1', 'Travel'),
      book('nb-4', 'Work'),
    ]);
    expect(choices.map((c) => [c.notebook.title, c.depth])).toEqual([
      ['Travel', 0],
      ['Ideas', 1],
      ['Europe', 2],
      ['Work', 0],
    ]);
    expect(choices[2]?.path).toEqual(['Travel', 'Ideas', 'Europe']);
  });

  it('draws the trail above the open entry', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const ideas = await seedBook(backend, 'Ideas', travel);
    backend.seed({ docId: 'a'.repeat(32), title: 'Packing list', notebookId: ideas });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Packing list'));

    const trail = await screen.findByRole('navigation', { name: 'Notebook' });
    expect(trail.textContent).toContain('Travel');
    expect(trail.textContent).toContain('Ideas');
    const parent = trail.querySelector('[aria-current="location"]');
    expect(parent?.textContent).toBe('Ideas');
    expect(parent?.classList.contains('parent')).toBe(true);
    expect(trail.querySelectorAll('[aria-current]')).toHaveLength(1);
  });

  it('moves the open entry to a notebook chosen from every level', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const ideas = await seedBook(backend, 'Ideas', travel);
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: 'a'.repeat(32), title: 'Packing list', notebookId: work });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Packing list'));
    await userEvent.click(await screen.findByRole('button', { name: 'Move to another notebook' }));

    const list = screen.getByRole('listbox', { name: 'Move to another notebook' });
    await userEvent.click(within(list).getByRole('option', { name: /Ideas, inside Travel/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Move to Ideas' }));

    await waitFor(() => {
      expect(backend.bodyOf('PUT', '/notebook')).toEqual({ notebookId: ideas });
    });
  });

  it('finds a notebook by a search that keeps its parents, and moves there on Enter', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const ideas = await seedBook(backend, 'Ideas', travel);
    await seedBook(backend, 'Work');
    backend.seed({ docId: 'a'.repeat(32), title: 'Packing list', notebookId: travel });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Packing list'));
    await userEvent.click(await screen.findByRole('button', { name: 'Move to another notebook' }));
    const panel = screen.getByRole('dialog', { name: 'Move “Packing list”' });
    await userEvent.type(within(panel).getByRole('searchbox', { name: 'Search notebooks' }), 'ide');
    const names = within(within(panel).getByRole('listbox')).getAllByRole('option').map((o) => o.textContent);
    expect(names).toEqual([expect.stringContaining('Travel'), expect.stringContaining('Ideas')]);
    await userEvent.keyboard('{Enter}');
    expect(within(panel).getByRole('option', { name: /Ideas, inside Travel/ }).getAttribute('aria-selected')).toBe('true');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(backend.bodyOf('PUT', '/notebook')).toEqual({ notebookId: ideas }));
  });

  it('makes a new notebook from the panel and moves the entry into it', async () => {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: 'a'.repeat(32), title: 'Notes', notebookId: work });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Notes'));
    await userEvent.click(await screen.findByRole('button', { name: 'Move to another notebook' }));
    await userEvent.click(screen.getByRole('button', { name: 'New notebook…' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Name for the new notebook' }), 'Someday{Enter}');
    await waitFor(() => expect(backend.bodyOf('POST', '/notebooks')).toEqual({ title: 'Someday', parentId: null }));
    const made = (await waitFor(() => {
      const id = (backend.bodyOf('PUT', '/notebook') as { notebookId?: string } | undefined)?.notebookId;
      expect(id).toBeDefined();
      return id;
    }))!;
    expect(made).not.toBe(work);
  });

  it('marks where the entry already is rather than leaving it out', async () => {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: 'a'.repeat(32), title: 'Notes', notebookId: work });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Notes'));
    await userEvent.click(await screen.findByRole('button', { name: 'Move to another notebook' }));

    const list = screen.getByRole('listbox', { name: 'Move to another notebook' });
    const here = within(list).getByRole('option', { name: /Work/ });
    expect(here.hasAttribute('disabled')).toBe(true);
    expect(here.textContent).toContain('Already here');
  });
});

describe('deleting a notebook', () => {
  it('goes without a question when the notebook is empty', async () => {
    const backend = fakeBackend();
    const spare = await seedBook(backend, 'Spare');
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Spare' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));

    await waitFor(() => expect(backend.countOf('DELETE', `/notebooks/${spare}`)).toBe(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks first when there is something in it, and names what goes', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const ideas = await seedBook(backend, 'Ideas', travel);
    const europe = await seedBook(backend, 'Europe', ideas);
    backend.seed({ docId: 'a'.repeat(32), title: 'Direct', notebookId: travel });
    backend.seed({ docId: 'b'.repeat(32), title: 'In Ideas', notebookId: ideas });
    backend.seed({ docId: 'c'.repeat(32), title: 'In Europe', notebookId: europe });
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));

    const dialog = await screen.findByRole('dialog', { name: 'Delete Travel' });
    expect(within(dialog).getByText(/3 journal entries and 2 notebooks inside it/)).toBeTruthy();
    const rows = within(dialog)
      .getAllByRole('listitem')
      .map((li) => ({
        name: li.querySelector('.delete-child')?.textContent,
        count: li.querySelector('.delete-count')?.textContent,
        depth: li.style.getPropertyValue('--depth'),
      }));
    expect(rows).toEqual([
      { name: 'Travel', count: '(1 journal entry)', depth: '0' },
      { name: 'Ideas', count: '(1 journal entry)', depth: '1' },
      { name: 'Europe', count: '(1 journal entry)', depth: '2' },
    ]);
    expect(backend.countOf('DELETE', '/notebooks')).toBe(0);
  });

  it('keeps everything when the question is declined', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'Direct', notebookId: travel });
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(backend.countOf('DELETE', '/notebooks')).toBe(0);
    expect(within(tree()).getByText('Travel')).toBeTruthy();
  });

  it('takes the notebook and what is in it once the question is answered', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'Direct', notebookId: travel });
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete notebook' }));

    await waitFor(() => expect(backend.countOf('DELETE', `/notebooks/${travel}`)).toBe(1));
    await waitFor(() => expect(within(tree()).queryByText('Travel')).toBeNull());
    expect(backend.row('a'.repeat(32))!.deletedAt).not.toBeNull();
  });

  it('says the numbers in the question and nowhere else', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'One', notebookId: travel });
    backend.seed({ docId: 'b'.repeat(32), title: 'Two', notebookId: travel });
    await openJournal(backend);

    await within(tree()).findByText('Travel');
    expect(tree().textContent ?? '').not.toMatch(/\(\s*\d+\s*\)/);

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete notebook' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent ?? '').toContain('2 journal entries');
    expect(tree().textContent ?? '').not.toMatch(/\(\s*\d+\s*\)/);
  });
});

describe('the notebook orphans land in', () => {
  async function orphan(backend: FakeBackend, title = 'Came back alone') {
    const book = await seedBook(backend, 'Went away');
    const made = await backend.request('POST', '/entries', {
      title,
      notebookId: book,
      bodyState: '',
    });
    const entry = (made.body as { docId: string }).docId;
    await backend.request('DELETE', `/notebooks/${book}`);
    await backend.request('POST', `/entries/${entry}/restore`);
    return { book, entry };
  }

  it('draws the restored entry under a notebook rather than loose', async () => {
    const backend = fakeBackend();
    await orphan(backend);
    await openJournal(backend);

    const loose = await within(tree()).findByText('Came back alone');
    expect(within(tree()).getByText('Uncategorised')).toBeTruthy();
    expect(loose.closest('ul')?.closest('li')?.textContent).toContain('Uncategorised');
  });

  it('is not drawn at all while it is empty', async () => {
    const backend = fakeBackend();
    const { entry } = await orphan(backend);
    const books = await backend.request('GET', '/notebooks');
    const loose = (books.body as { notebooks: { docId: string; role: string | null }[] }).notebooks
      .find((n) => n.role === 'uncategorised');
    const elsewhere = await seedBook(backend, 'Somewhere else');
    await backend.request('PUT', `/entries/${entry}/notebook`, { notebookId: elsewhere });

    await openJournal(backend);
    expect(await within(tree()).findByText('Somewhere else')).toBeTruthy();
    expect(loose).toBeDefined();
    expect(within(tree()).queryByText('Uncategorised')).toBeNull();

    await userEvent.click(await within(tree()).findByText('Came back alone'));
    await userEvent.click(await screen.findByRole('button', { name: 'Move to another notebook' }));
    const list = screen.getByRole('listbox', { name: 'Move to another notebook' });
    expect(within(list).getByRole('option', { name: /Somewhere else/ })).toBeTruthy();
    expect(within(list).queryByRole('option', { name: /Uncategorised/ })).toBeNull();
  });

  it('gives the entry a trail and a way to move it', async () => {
    const backend = fakeBackend();
    await orphan(backend);
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Came back alone'));
    const trail = await screen.findByRole('navigation', { name: 'Notebook' });
    expect(trail.textContent).toContain('Uncategorised');
    expect(screen.getByRole('button', { name: 'Move to another notebook' })).toBeTruthy();
  });

  it('its menu offers only the delete — no rename, and nothing that makes', async () => {
    const backend = fakeBackend();
    await orphan(backend);
    await openJournal(backend);

    fireEvent.contextMenu(
      (await within(tree()).findByText('Uncategorised')).closest('.tree-book')!,
    );
    const menu = screen.getByRole('menu', { name: 'Uncategorised' });
    expect(within(menu).getByRole('menuitem', { name: 'Delete notebook' })).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: 'Rename' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: /^New/ })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: /^More/ })).toBeNull();
  });

  it('its row cannot be selected, so it can never be where the next thing goes', async () => {
    const backend = fakeBackend();
    await orphan(backend);
    await openJournal(backend);

    const row = (await within(tree()).findByText('Uncategorised')).closest(
      '.tree-book',
    ) as HTMLElement;
    expect(within(row).queryByRole('button', { name: /^Uncategorised/ })).toBeNull();
    expect(row.textContent).not.toContain('new entries go here');
    expect(row.querySelector('.sr-only')?.textContent).toContain('nowhere else to go');

    expect(within(row).getByRole('button', { name: 'Collapse Uncategorised' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Actions for Uncategorised' })).toBeTruthy();
  });

  it('is never where a new entry or a new notebook goes, by any of the three steps', () => {
    const loose = book('nb-1', 'Uncategorised', null, 'uncategorised');
    const work = book('nb-2', 'Work');
    const all = [loose, work];

    expect(newEntryGoesIn(null, undefined, all)).toBe('nb-2');
    expect(newEntryGoesIn('nb-1', undefined, all)).toBe('nb-2');
    expect(newEntryGoesIn(null, openEntryIn('nb-1'), all)).toBe('nb-2');

    expect(newNotebookGoesIn('nb-1', undefined, all)).toBeNull();
    expect(newNotebookGoesIn(null, openEntryIn('nb-1'), all)).toBeNull();

    expect(newEntryGoesIn(null, undefined, [loose])).toBeNull();
    expect(newEntryGoesIn('nb-1', undefined, [loose])).toBeNull();
  });

  it('offers to write in a vault that holds only the shelter, and says why it cannot yet', async () => {
    const backend = fakeBackend({ noNotebooks: true });
    const book = await seedBook(backend, 'Only one');
    const made = await backend.request('POST', '/entries', {
      title: 'Alone',
      notebookId: book,
      bodyState: '',
    });
    const entry = (made.body as { docId: string }).docId;
    await backend.request('DELETE', `/notebooks/${book}`);
    await backend.request('POST', `/entries/${entry}/restore`);

    await openJournal(backend);
    expect(await within(tree()).findByText('Uncategorised')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: /Add New Journal Entry/ }));
    const said = await screen.findByRole('alert');
    expect(said.textContent).toMatch(/has none that can hold one/);
    expect(screen.getByRole('button', { name: /Add New Notebook/ })).toBeTruthy();
  });

  it('the backend refuses the three writes, as well as the interface withholding them', async () => {
    const backend = fakeBackend();
    await orphan(backend);
    const listed = await backend.request('GET', '/notebooks');
    const loose = (
      listed.body as { notebooks: { docId: string; role: string | null }[] }
    ).notebooks.find((n) => n.role === 'uncategorised')!;

    expect((await backend.request('PATCH', `/notebooks/${loose.docId}`, { title: 'Holidays' })).status).toBe(409);
    expect(
      (await backend.request('POST', '/notebooks', { title: 'Inside it', parentId: loose.docId }))
        .status,
    ).toBe(409);
    expect(
      (
        await backend.request('POST', '/entries', {
          title: 'Started here',
          notebookId: loose.docId,
          bodyState: '',
        })
      ).status,
    ).toBe(409);
  });

  it('an entry may still be moved into it, which is not the same as making one', async () => {
    const backend = fakeBackend();
    await orphan(backend);
    const listed = await backend.request('GET', '/notebooks');
    const loose = (
      listed.body as { notebooks: { docId: string; role: string | null }[] }
    ).notebooks.find((n) => n.role === 'uncategorised')!;

    const work = await seedBook(backend, 'Work');
    const made = await backend.request('POST', '/entries', {
      title: 'Written elsewhere',
      notebookId: work,
      bodyState: '',
    });
    const id = (made.body as { docId: string }).docId;

    const moved = await backend.request('PUT', `/entries/${id}/notebook`, {
      notebookId: loose.docId,
    });
    expect(moved.status).toBe(200);
  });

  it('everything inside it is ordinary — renamed, moved, trashed', async () => {
    const backend = fakeBackend();
    const { entry } = await orphan(backend, 'Rescued');
    const elsewhere = await seedBook(backend, 'Work');

    expect(
      (await backend.request('PATCH', `/entries/${entry}`, { title: 'Renamed' })).status,
    ).toBe(200);
    expect(
      (await backend.request('PUT', `/entries/${entry}/notebook`, { notebookId: elsewhere }))
        .status,
    ).toBe(200);
    expect((await backend.request('DELETE', `/entries/${entry}`)).status).toBe(200);
  });
});

describe('selecting more than one', () => {
  const row = (docId: string, notebookId: string | null) => ({
    docId,
    title: docId,
    excerpt: '',
    thumbnail: null,
    tags: [],
    createdAt: 0,
    updatedAt: 0,
    notebookId,
  });

  it('lists rows in the order they are drawn, not the order they arrived', () => {
    const travel = book('nb-1', 'Travel');
    const ideas = book('nb-2', 'Ideas', 'nb-1');
    const work = book('nb-3', 'Work');
    const entries = [row('e-1', 'nb-2'), row('e-2', 'nb-1'), row('e-3', 'nb-3')];
    const { roots, loose } = buildTree([travel, ideas, work], entries);

    expect(rowsInDrawnOrder(roots, loose, new Set()).map((one) => one.docId)).toEqual([
      'nb-1',
      'nb-2',
      'e-1',
      'e-2',
      'nb-3',
      'e-3',
    ]);
  });

  it('gives a collapsed notebook its own row and none of its contents', () => {
    const travel = book('nb-1', 'Travel');
    const ideas = book('nb-2', 'Ideas', 'nb-1');
    const { roots, loose } = buildTree([travel, ideas], [row('e-1', 'nb-2')]);

    expect(rowsInDrawnOrder(roots, loose, new Set(['nb-1'])).map((one) => one.docId)).toEqual([
      'nb-1',
    ]);
  });

  it('passes over a shelter’s own row and takes what is inside it', () => {
    const shelter = book('nb-1', 'Uncategorised', null, 'uncategorised');
    const { roots, loose } = buildTree([shelter], [row('e-1', 'nb-1')]);

    expect(rowsInDrawnOrder(roots, loose, new Set()).map((one) => one.docId)).toEqual(['e-1']);
  });

  it('takes the range between two rows, whichever was clicked first', () => {
    const rows = [row('a', null), row('b', null), row('c', null), row('d', null)].map((one) => ({
      kind: 'entry' as const,
      docId: one.docId,
    }));
    expect(rangeBetween(rows, 'b', 'd').map((one) => one.docId)).toEqual(['b', 'c', 'd']);
    expect(rangeBetween(rows, 'd', 'b').map((one) => one.docId)).toEqual(['b', 'c', 'd']);
  });

  it('falls back to the one row when the anchor is no longer on screen', () => {
    const rows = [
      { kind: 'entry' as const, docId: 'b' },
      { kind: 'entry' as const, docId: 'c' },
    ];
    expect(rangeBetween(rows, 'gone', 'c').map((one) => one.docId)).toEqual(['c']);
    expect(rangeBetween(rows, 'b', 'gone')).toEqual([]);
  });

  async function aTreeToSelectIn() {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: '1'.repeat(32), title: 'Packing', notebookId: travel });
    backend.seed({ docId: '2'.repeat(32), title: 'Flights', notebookId: travel });
    backend.seed({ docId: '3'.repeat(32), title: 'Monday', notebookId: work });
    backend.seed({ docId: '4'.repeat(32), title: 'Tuesday', notebookId: work });
    await openJournal(backend);
    await within(tree()).findByText('Packing');
    return backend;
  }

  const clickHolding = (key: 'shiftKey' | 'ctrlKey', el: HTMLElement) =>
    fireEvent.click(el, { [key]: true, bubbles: true });

  const markedNames = () =>
    [...tree().querySelectorAll('.marked')].map(
      (el) => el.querySelector('.tree-label, .entry-title')?.textContent,
    );

  it('shift-click takes everything between the two rows', async () => {
    await aTreeToSelectIn();
    await userEvent.click(within(tree()).getByText('Packing'));
    clickHolding('shiftKey', within(tree()).getByText('Monday'));

    expect(markedNames()).toEqual(['Packing', 'Work', 'Tuesday', 'Monday']);
  });

  it('ctrl-click picks rows out one at a time, and unpicks them', async () => {
    await aTreeToSelectIn();

    clickHolding('ctrlKey', within(tree()).getByText('Packing'));
    clickHolding('ctrlKey', within(tree()).getByText('Tuesday'));
    expect(markedNames()).toEqual(['Packing', 'Tuesday']);

    clickHolding('ctrlKey', within(tree()).getByText('Packing'));
    expect(markedNames()).toEqual(['Tuesday']);
  });

  it('a plain click clears the selection and does what it always did', async () => {
    await aTreeToSelectIn();

    await userEvent.click(within(tree()).getByText('Packing'));
    clickHolding('shiftKey', within(tree()).getByText('Monday'));
    expect(markedNames().length).toBeGreaterThan(1);

    await userEvent.click(within(tree()).getByText('Tuesday'));
    expect(markedNames()).toEqual([]);
    expect(await screen.findByLabelText('Title')).toBeTruthy();
  });

  it('Escape gives the selection back', async () => {
    await aTreeToSelectIn();

    await userEvent.click(within(tree()).getByText('Packing'));
    clickHolding('shiftKey', within(tree()).getByText('Monday'));
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(markedNames()).toEqual([]));
  });

  it('a menu opened on a marked row is about the selection, not the row', async () => {
    await aTreeToSelectIn();
    await userEvent.click(within(tree()).getByText('Packing'));
    clickHolding('shiftKey', within(tree()).getByText('Monday'));

    fireEvent.contextMenu(within(tree()).getByText('Tuesday').closest('li')!);
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Move 4 things to the trash' })).toBeTruthy();
    expect(
      within(menu).getByRole('menuitem', { name: 'Move 4 things to another notebook…' }),
    ).toBeTruthy();
  });

  it('a menu opened on a row outside the selection is about that row', async () => {
    await aTreeToSelectIn();
    await userEvent.click(within(tree()).getByText('Packing'));
    clickHolding('shiftKey', within(tree()).getByText('Monday'));

    fireEvent.contextMenu(within(tree()).getByText('Flights').closest('li')!);
    const menu = screen.getByRole('menu', { name: 'Flights' });
    expect(within(menu).getByRole('menuitem', { name: 'Move to trash' })).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: /Move 4/ })).toBeNull();
  });

  it('trashes a selection of entries without a question, and all of them', async () => {
    const backend = await aTreeToSelectIn();
    clickHolding('ctrlKey', within(tree()).getByText('Tuesday'));
    clickHolding('ctrlKey', within(tree()).getByText('Monday'));

    fireEvent.contextMenu(within(tree()).getByText('Monday').closest('li')!);
    await userEvent.click(
      screen.getByRole('menuitem', { name: 'Move 2 journal entries to the trash' }),
    );

    await waitFor(() => {
      expect(backend.countOf('DELETE', `/entries/${'3'.repeat(32)}`)).toBe(1);
      expect(backend.countOf('DELETE', `/entries/${'4'.repeat(32)}`)).toBe(1);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks once for a selection that holds a notebook, and names the whole of it', async () => {
    const backend = await aTreeToSelectIn();
    await userEvent.click(within(tree()).getByText('Packing'));
    clickHolding('shiftKey', within(tree()).getByText('Monday'));

    fireEvent.contextMenu(within(tree()).getByText('Tuesday').closest('li')!);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move 4 things to the trash' }));

    const dialog = await screen.findByRole('dialog', { name: 'Move these to the trash' });
    expect(within(dialog).getByText(/3 journal entries and 1 notebook/)).toBeTruthy();
    expect(within(dialog).getByText(/1 journal entry you selected/)).toBeTruthy();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete all' }));
    await waitFor(() => {
      expect(backend.countOf('DELETE', '/notebooks/')).toBe(1);
      expect(backend.countOf('DELETE', '/entries/')).toBe(1);
    });
  });

  it('moves a whole selection into one notebook', async () => {
    const backend = await aTreeToSelectIn();
    clickHolding('ctrlKey', within(tree()).getByText('Tuesday'));
    clickHolding('ctrlKey', within(tree()).getByText('Monday'));

    fireEvent.contextMenu(within(tree()).getByText('Monday').closest('li')!);
    await userEvent.click(
      screen.getByRole('menuitem', { name: 'Move 2 journal entries to another notebook…' }),
    );
    const list = screen.getByRole('listbox', { name: 'Move to another notebook' });
    await userEvent.click(within(list).getByRole('option', { name: /Travel/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Move to Travel' }));

    await waitFor(() => {
      expect(backend.countOf('PUT', `/entries/${'3'.repeat(32)}/notebook`)).toBe(1);
      expect(backend.countOf('PUT', `/entries/${'4'.repeat(32)}/notebook`)).toBe(1);
    });
    await waitFor(() => expect(markedNames()).toEqual([]));
  });

  it('a drag of one marked row carries the whole selection', async () => {
    const backend = await aTreeToSelectIn();
    clickHolding('ctrlKey', within(tree()).getByText('Tuesday'));
    clickHolding('ctrlKey', within(tree()).getByText('Monday'));

    drag(
      within(tree()).getByText('Monday').closest('button')!,
      within(tree()).getByText('Travel').closest('.tree-book')!,
    );

    await waitFor(() => {
      expect(backend.countOf('PUT', `/entries/${'3'.repeat(32)}/notebook`)).toBe(1);
      expect(backend.countOf('PUT', `/entries/${'4'.repeat(32)}/notebook`)).toBe(1);
    });
  });

  it('reads a drag payload of one row or of many, and ignores anything else', () => {
    expect(unpackRows('entry:aa')).toEqual([{ kind: 'entry', docId: 'aa' }]);
    expect(unpackRows('entry:aa;notebook:bb')).toEqual([
      { kind: 'entry', docId: 'aa' },
      { kind: 'notebook', docId: 'bb' },
    ]);
    expect(unpackRows('')).toEqual([]);
    expect(unpackRows('text/plain;something')).toEqual([]);
    expect(unpackRows('entry:aa;rubbish')).toEqual([{ kind: 'entry', docId: 'aa' }]);
  });
});

describe('the bottom of the tree is not offered', () => {
  it('offers a notebook inside one at the ninth level', async () => {
    const backend = fakeBackend();
    await seedChain(backend, MAX_NOTEBOOK_DEPTH - 1);
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Level 9' }));
    expect(within(await openBranch('New')).getByRole('menuitem', { name: 'Notebook inside' })).toBeTruthy();
  });

  it('offers none inside one at the tenth', async () => {
    const backend = fakeBackend();
    await seedChain(backend, MAX_NOTEBOOK_DEPTH);
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Level 10' }));
    const made = await openBranch('New');
    expect(within(made).queryByRole('menuitem', { name: 'Notebook inside' })).toBeNull();
    expect(within(made).getByRole('menuitem', { name: 'Journal entry here' })).toBeTruthy();
  });

  it('takes away the foot of the sidebar’s notebook button at the tenth level', async () => {
    const backend = fakeBackend();
    await seedChain(backend, MAX_NOTEBOOK_DEPTH);
    await openJournal(backend);

    expect(screen.getByRole('button', { name: 'Add New Notebook' })).toBeTruthy();
    await userEvent.click(await within(tree()).findByText('Level 10'));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Add New Notebook' })).toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Add a notebook at the top level' })).toBeTruthy();
  });
});

describe('ten levels, each indented, in half steps past the fourth', () => {
  const indentOf = (row: HTMLElement): string =>
    row.closest('li')!.style.getPropertyValue('--depth');

  it('draws the tenth level, each level further in than its parent', async () => {
    const backend = fakeBackend();
    const ids = await seedChain(backend, MAX_NOTEBOOK_DEPTH);
    backend.seed({ docId: 'd'.repeat(32), title: 'At the bottom', notebookId: ids.at(-1)! });
    await openJournal(backend);

    const indents = [];
    for (let level = 1; level <= MAX_NOTEBOOK_DEPTH; level += 1) {
      indents.push(indentOf(await within(tree()).findByText(`Level ${String(level)}`)));
    }
    expect(indents).toEqual(['0', '1', '2', '3', '3.5', '4', '4.5', '5', '5.5', '6']);
    expect(indentOf(within(tree()).getByText('At the bottom'))).toBe('6.5');
  });

  it('lists all ten to move to, each with its whole path', () => {
    const id = (at: number) => String(at).padStart(32, '0');
    const notebooks = Array.from({ length: MAX_NOTEBOOK_DEPTH }, (_, at) =>
      book(id(at), `Level ${String(at + 1)}`, at === 0 ? null : id(at - 1)),
    );
    const choices = notebookChoices(notebooks);
    expect(choices.map((c) => c.depth)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(choices.at(-1)!.path).toHaveLength(MAX_NOTEBOOK_DEPTH);
    expect(trailOf(notebooks, notebooks.at(-1)!.docId)).toHaveLength(MAX_NOTEBOOK_DEPTH);
  });
});
