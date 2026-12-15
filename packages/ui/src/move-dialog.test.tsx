// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openJournal } from './test-nav.js';

afterEach(cleanup);

const tree = () => screen.getByRole('list', { name: 'Notebooks and entries' });

async function seedBook(backend: FakeBackend, title: string, parentId: string | null = null): Promise<string> {
  const reply = await backend.request('POST', '/notebooks', { title, parentId });
  return (reply.body as { docId: string }).docId;
}

async function moveFromMenu(name: string): Promise<HTMLElement> {
  fireEvent.contextMenu((await within(tree()).findByText(name)).closest('.tree-book, li')!);
  await userEvent.click(screen.getByRole('menuitem', { name: 'Move to…' }));
  return screen.getByRole('dialog', { name: `Move “${name}”` });
}

describe('the move dialog', () => {
  it('offers no place inside what is moving, and says why', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    await seedBook(backend, 'Europe', travel);
    await seedBook(backend, 'Work');
    await openJournal(backend);

    const dialog = await moveFromMenu('Travel');
    const list = within(dialog).getByRole('listbox', { name: 'Move to another notebook' });

    const itself = within(list).getByRole('option', { name: /^Travel/ });
    expect(itself.hasAttribute('disabled')).toBe(true);
    expect(itself.textContent).toContain('Being moved');
    const child = within(list).getByRole('option', { name: /Europe, inside Travel/ });
    expect(child.hasAttribute('disabled')).toBe(true);
    expect(child.textContent).toContain('Inside a notebook being moved');
    expect(within(list).getByRole('option', { name: /Top level/ }).hasAttribute('disabled')).toBe(true);
    expect(within(list).getByRole('option', { name: /Work/ }).hasAttribute('disabled')).toBe(false);
    expect(within(dialog).getByRole('button', { name: 'Move' }).hasAttribute('disabled')).toBe(true);
  });

  it('shows the chosen place as it will be, then moves there', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const work = await seedBook(backend, 'Work');
    await seedBook(backend, 'Clients', work);
    backend.seed({ docId: 'a'.repeat(32), title: 'Standup', notebookId: work });
    await openJournal(backend);

    const dialog = await moveFromMenu('Travel');
    await userEvent.click(within(dialog).getByRole('option', { name: /^Work/ }));

    const after = within(dialog).getByRole('region', { name: 'After the move' });
    expect(after.textContent).toContain('Work');
    const rows = within(after).getAllByRole('listitem').map((li) => li.textContent);
    expect(rows).toEqual(['TravelNew', 'Clients', 'Standup']);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Move to Work' }));
    await waitFor(() => expect(backend.bodyOf('PATCH', `/notebooks/${travel}`)).toEqual({ parentId: work }));
    expect(screen.queryByRole('dialog', { name: 'Move “Travel”' })).toBeNull();
  });

  it('moves a notebook to the top level, which an entry cannot go to', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const europe = await seedBook(backend, 'Europe', travel);
    backend.seed({ docId: 'b'.repeat(32), title: 'Packing', notebookId: travel });
    await openJournal(backend);

    const dialog = await moveFromMenu('Europe');
    await userEvent.click(within(dialog).getByRole('option', { name: /Top level/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move to the top level' }));
    await waitFor(() => expect(backend.bodyOf('PATCH', `/notebooks/${europe}`)).toEqual({ parentId: null }));

    const forEntry = await moveFromMenu('Packing');
    expect(within(forEntry).queryByRole('option', { name: /Top level/ })).toBeNull();
  });

  it('puts a move back from the toast', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: 'c'.repeat(32), title: 'Flights', notebookId: travel });
    await openJournal(backend);

    const dialog = await moveFromMenu('Flights');
    await userEvent.click(within(dialog).getByRole('option', { name: /Work/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move to Work' }));
    await waitFor(() => expect(backend.bodyOf('PUT', `/entries/${'c'.repeat(32)}/notebook`)).toEqual({ notebookId: work }));

    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(backend.bodyOf('PUT', `/entries/${'c'.repeat(32)}/notebook`)).toEqual({ notebookId: travel }));
  });

  it('closes on Cancel and moves nothing', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Travel');
    await seedBook(backend, 'Work');
    await openJournal(backend);

    const dialog = await moveFromMenu('Travel');
    await userEvent.click(within(dialog).getByRole('option', { name: /Work/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Move “Travel”' })).toBeNull();
    expect(backend.countOf('PATCH', '/notebooks/')).toBe(0);
  });
});
