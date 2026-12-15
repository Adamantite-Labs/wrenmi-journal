// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { PIN_WORDS } from './pin-words.js';
import { openJournal, trashByMenu } from './test-nav.js';

afterEach(cleanup);

const tree = () => screen.getByRole('list', { name: 'Notebooks and entries' });
const pinned = () => screen.queryByRole('list', { name: PIN_WORDS.Pinned });

async function seedBook(backend: FakeBackend, title: string, parentId: string | null = null): Promise<string> {
  const reply = await backend.request('POST', '/notebooks', { title, parentId });
  return (reply.body as { docId: string }).docId;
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

function drawn(): string[] {
  const list = screen.getByRole('list', { name: PIN_WORDS.Pinned });
  return [...list.children].map((li) => {
    const group = li.querySelector('.pinned-group-name');
    if (group === null) return li.querySelector('.pinned-name')!.textContent!;
    const names = [...li.querySelectorAll('.pinned-in-group .pinned-name')].map((n) => n.textContent);
    return `${group.querySelector('.pinned-name')!.textContent!}: [${names.join(', ')}]`;
  });
}

async function makeGroup(name: string): Promise<void> {
  fireEvent.contextMenu(screen.getByRole('button', { name: PIN_WORDS.Pinned }));
  await userEvent.click(screen.getByRole('menuitem', { name: 'New group' }));
  await userEvent.type(screen.getByLabelText('Name for the new group'), `${name}{Enter}`);
  await screen.findByRole('button', { name: new RegExp(name) });
}

async function openEntry(title: string): Promise<void> {
  await userEvent.click(await within(tree()).findByRole('button', { name: new RegExp(`^${title}`) }));
  await screen.findByRole('textbox', { name: 'Title' });
}

describe('pinning an entry', () => {
  it('draws no section until something is pinned, and pins and unpins from the entry', async () => {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', notebookId: work });
    await openJournal(backend);
    expect(pinned()).toBeNull();

    await openEntry('Monday');
    expect(screen.getByRole('button', { name: PIN_WORDS.Pin, pressed: false }).title).toBe(PIN_WORDS.TipOff);
    await userEvent.click(screen.getByRole('button', { name: PIN_WORDS.Pin }));
    expect(await within((await screen.findByRole('list', { name: PIN_WORDS.Pinned }))).findByText('Monday')).toBeTruthy();
    expect(backend.countOf('PUT', `/pins/${'a'.repeat(32)}`)).toBe(1);

    expect(document.querySelector('.entry-pin-badge')?.textContent).toBe(PIN_WORDS.Marked);
    expect(screen.queryByRole('button', { name: PIN_WORDS.Pin })).toBeNull();
    expect(screen.queryByRole('button', { name: /remove bookmark/i })).toBeNull();
    const badge = screen.getByRole('button', { name: PIN_WORDS.Marked, pressed: true });
    expect(badge.title).toBe(PIN_WORDS.TipOn);
    await userEvent.click(badge);
    await waitFor(() => expect(pinned()).toBeNull());
    expect(screen.getByRole('button', { name: PIN_WORDS.Pin })).toBeTruthy();
  });

  it('pins from the row’s menu, and unpins from the pinned row’s own', async () => {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: 'b'.repeat(32), title: 'Tuesday', notebookId: work });
    await openJournal(backend);

    fireEvent.contextMenu((await within(tree()).findByText('Tuesday')).closest('li')!);
    await userEvent.click(within(screen.getByRole('menu', { name: 'Tuesday' })).getByRole('menuitem', { name: PIN_WORDS.Pin }));
    const row = await within((await screen.findByRole('list', { name: PIN_WORDS.Pinned }))).findByRole('button', { name: /^Tuesday/ });

    fireEvent.contextMenu((await within(tree()).findByText('Tuesday')).closest('li')!);
    expect(within(screen.getByRole('menu', { name: 'Tuesday' })).getByRole('menuitem', { name: PIN_WORDS.Unpin })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });

    fireEvent.contextMenu(row);
    await userEvent.click(within(screen.getByRole('menu', { name: 'Tuesday' })).getByRole('menuitem', { name: PIN_WORDS.Unpin }));
    await waitFor(() => expect(pinned()).toBeNull());
  });

  it('opens the entry when its pinned row is pressed', async () => {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: 'c'.repeat(32), title: 'Wednesday', notebookId: work });
    await backend.request('PUT', `/pins/${'c'.repeat(32)}`);
    await openJournal(backend);

    await userEvent.click(await within((await screen.findByRole('list', { name: PIN_WORDS.Pinned }))).findByRole('button', { name: /^Wednesday/ }));
    expect(((await screen.findByRole('textbox', { name: 'Title' })) as HTMLInputElement).value).toBe('Wednesday');
  });

  it('leaves the section while the entry is in the trash, and comes back with a restore', async () => {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    backend.seed({ docId: 'd'.repeat(32), title: 'Thursday', notebookId: work });
    await backend.request('PUT', `/pins/${'d'.repeat(32)}`);
    await openJournal(backend);
    await screen.findByRole('list', { name: PIN_WORDS.Pinned });

    await trashByMenu('Thursday');
    await waitFor(() => expect(pinned()).toBeNull());

    await userEvent.click(screen.getByRole('button', { name: 'Trash' }));
    await userEvent.click(await within(screen.getByRole('list', { name: 'Entries in the trash' })).findByRole('button', { name: 'Restore Thursday' }));
    await userEvent.click(screen.getByRole('button', { name: 'Back to the journal' }));
    expect(await within((await screen.findByRole('list', { name: PIN_WORDS.Pinned }))).findByText('Thursday')).toBeTruthy();
  });
});

describe('pinning a notebook', () => {
  it('pins from its menu, and the pinned row opens the tree down to it, three levels in', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const europe = await seedBook(backend, 'Europe', travel);
    await seedBook(backend, 'Lisbon', europe);
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Lisbon' }));
    await userEvent.click(within(screen.getByRole('menu', { name: 'Lisbon' })).getByRole('menuitem', { name: PIN_WORDS.Pin }));
    const row = await within((await screen.findByRole('list', { name: PIN_WORDS.Pinned }))).findByRole('button', { name: /^Lisbon/ });

    await userEvent.click(screen.getByRole('button', { name: 'Collapse Travel' }));
    expect(within(tree()).queryByText('Lisbon')).toBeNull();

    await userEvent.click(row);
    expect(await within(tree()).findByText('Lisbon')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Collapse Travel' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Collapse Europe' })).toBeTruthy();
  });

  it('offers no pin on a shelter, which goes when it is empty', async () => {
    const backend = fakeBackend();
    const gone = await seedBook(backend, 'Went away');
    const made = await backend.request('POST', '/entries', { title: 'Came back alone', notebookId: gone, bodyState: '' });
    await backend.request('DELETE', `/notebooks/${gone}`);
    await backend.request('POST', `/entries/${(made.body as { docId: string }).docId}/restore`);
    await openJournal(backend);

    const shelter = await screen.findByRole('button', { name: 'Actions for Uncategorised' });
    await userEvent.click(shelter);
    expect(within(screen.getByRole('menu', { name: 'Uncategorised' })).queryByRole('menuitem', { name: PIN_WORDS.Pin })).toBeNull();
  });
});

describe('pin groups, one level deep', () => {
  async function journalWithPins(): Promise<FakeBackend> {
    const backend = fakeBackend();
    const work = await seedBook(backend, 'Work');
    for (const [id, title] of [['1', 'Monday'], ['2', 'Tuesday'], ['3', 'Wednesday']] as const) {
      backend.seed({ docId: id.repeat(32), title, notebookId: work });
    }
    await backend.request('PUT', `/pins/${'1'.repeat(32)}`);
    await openJournal(backend);
    await screen.findByRole('list', { name: PIN_WORDS.Pinned });
    return backend;
  }

  it('makes a group from the heading, and pins into it from a row’s *Pin to*', async () => {
    await journalWithPins();
    await makeGroup('Important pins');

    fireEvent.contextMenu((await within(tree()).findByText('Tuesday')).closest('li')!);
    const menu = screen.getByRole('menu', { name: 'Tuesday' });
    await userEvent.click(within(menu).getByRole('menuitem', { name: PIN_WORDS.PinTo }));
    await userEvent.click(within(screen.getByRole('menu', { name: PIN_WORDS.PinTo })).getByRole('menuitem', { name: 'Important pins' }));

    await waitFor(() => expect(drawn()).toEqual(['Monday', 'Important pins: [Tuesday]']));
  });

  it('offers the groups beside the entry’s Pin button once there are any, and not before', async () => {
    await journalWithPins();
    await openEntry('Wednesday');
    expect(screen.queryByRole('button', { name: PIN_WORDS.PinTo })).toBeNull();

    await makeGroup('By Thursday');
    await userEvent.click(screen.getByRole('button', { name: PIN_WORDS.PinTo }));
    await userEvent.click(within(screen.getByRole('menu', { name: PIN_WORDS.PinTo })).getByRole('menuitem', { name: 'By Thursday' }));

    await waitFor(() => expect(drawn()).toEqual(['Monday', 'By Thursday: [Wednesday]']));
    expect(document.querySelector('.entry-pin-badge')?.textContent).toBe(`${PIN_WORDS.Marked} in By Thursday`);
    expect(screen.getByRole('button', { name: `${PIN_WORDS.Marked} in By Thursday`, pressed: true })).toBeTruthy();
    expect(screen.queryByRole('button', { name: PIN_WORDS.PinTo })).toBeNull();
  });

  it('moves a pin up and down, into a group and out, from its menu', async () => {
    const backend = await journalWithPins();
    await backend.request('PUT', `/pins/${'2'.repeat(32)}`);
    await makeGroup('Later');
    expect(drawn()).toEqual(['Monday', 'Tuesday', 'Later: []']);

    const menuOf = (title: string) => {
      fireEvent.contextMenu(within(screen.getByRole('list', { name: PIN_WORDS.Pinned })).getByRole('button', { name: new RegExp(`^${title}`) }));
      return screen.getByRole('menu', { name: title });
    };
    await userEvent.click(within(menuOf('Tuesday')).getByRole('menuitem', { name: 'Move up' }));
    await waitFor(() => expect(drawn()).toEqual(['Tuesday', 'Monday', 'Later: []']));
    expect(within(menuOf('Tuesday')).queryByRole('menuitem', { name: 'Move up' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });

    await userEvent.click(within(menuOf('Monday')).getByRole('menuitem', { name: 'Move to group' }));
    await userEvent.click(within(screen.getByRole('menu', { name: 'Move to group' })).getByRole('menuitem', { name: 'Later' }));
    await waitFor(() => expect(drawn()).toEqual(['Tuesday', 'Later: [Monday]']));

    await userEvent.click(within(menuOf('Monday')).getByRole('menuitem', { name: 'Move to group' }));
    await userEvent.click(within(screen.getByRole('menu', { name: 'Move to group' })).getByRole('menuitem', { name: 'Out of the group' }));
    await waitFor(() => expect(drawn()).toEqual(['Tuesday', 'Later: []', 'Monday']));
  });

  it('drags a pin into a group, and a group above a pin', async () => {
    const backend = await journalWithPins();
    await backend.request('PUT', `/pins/${'2'.repeat(32)}`);
    await makeGroup('Later');

    const list = () => screen.getByRole('list', { name: PIN_WORDS.Pinned });
    drag(within(list()).getByRole('button', { name: /^Tuesday/ }), list().querySelector('.pinned-group-head')!);
    await waitFor(() => expect(drawn()).toEqual(['Monday', 'Later: [Tuesday]']));

    drag(within(list()).getByRole('button', { name: /^Later/ }), within(list()).getByRole('button', { name: /^Monday/ }).closest('li')!);
    await waitFor(() => expect(drawn()).toEqual(['Later: [Tuesday]', 'Monday']));
  });

  it('renames and folds a group, and deleting it keeps its pins, loose, where it was', async () => {
    const backend = await journalWithPins();
    await makeGroup('Later');
    fireEvent.contextMenu((await within(tree()).findByText('Tuesday')).closest('li')!);
    await userEvent.click(within(screen.getByRole('menu', { name: 'Tuesday' })).getByRole('menuitem', { name: PIN_WORDS.PinTo }));
    await userEvent.click(within(screen.getByRole('menu', { name: PIN_WORDS.PinTo })).getByRole('menuitem', { name: 'Later' }));
    await waitFor(() => expect(drawn()).toEqual(['Monday', 'Later: [Tuesday]']));

    fireEvent.contextMenu(within(tree()).getByText('Tuesday').closest('li')!);
    expect(within(screen.getByRole('menu', { name: 'Tuesday' })).queryByRole('menuitem', { name: PIN_WORDS.PinTo })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });

    const head = () => screen.getByRole('list', { name: PIN_WORDS.Pinned }).querySelector('.pinned-group-head') as HTMLElement;
    fireEvent.contextMenu(head());
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const field = screen.getByLabelText('New name for Later');
    await userEvent.clear(field);
    await userEvent.type(field, 'Soon{Enter}');
    const group = await screen.findByRole('button', { name: /Soon/ });

    await userEvent.click(group);
    await waitFor(() => expect(screen.getByRole('button', { name: /Soon/ }).getAttribute('aria-expanded')).toBe('false'));
    const stored = (await backend.request('GET', '/pins')).body as { items: { type: string; open?: boolean }[] };
    expect(stored.items.find((item) => item.type === 'group')?.open).toBe(false);

    fireEvent.contextMenu(head());
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete group' }));
    await waitFor(() => expect(drawn()).toEqual(['Monday', 'Tuesday']));
  });

  it('makes a group from the heading’s +, without a right-click', async () => {
    await journalWithPins();
    await userEvent.click(screen.getByRole('button', { name: 'Add a group' }));
    await userEvent.type(screen.getByLabelText('Name for the new group'), 'Soon{Enter}');
    await waitFor(() => expect(drawn()).toEqual(['Monday', 'Soon: []']));
  });

  it('draws no section for groups alone: only a pinned entry or notebook brings it', async () => {
    await journalWithPins();
    await makeGroup('Later');
    fireEvent.contextMenu(within(screen.getByRole('list', { name: PIN_WORDS.Pinned })).getByRole('button', { name: /^Monday/ }));
    await userEvent.click(within(screen.getByRole('menu', { name: 'Monday' })).getByRole('menuitem', { name: PIN_WORDS.Unpin }));
    await waitFor(() => expect(pinned()).toBeNull());
    expect(screen.queryByRole('button', { name: 'Add a group' })).toBeNull();

    fireEvent.contextMenu((await within(tree()).findByText('Wednesday')).closest('li')!);
    await userEvent.click(within(screen.getByRole('menu', { name: 'Wednesday' })).getByRole('menuitem', { name: PIN_WORDS.PinTo }));
    await userEvent.click(within(screen.getByRole('menu', { name: PIN_WORDS.PinTo })).getByRole('menuitem', { name: 'Later' }));
    await waitFor(() => expect(drawn()).toEqual(['Later: [Wednesday]']));
  });

  it('colours a loose pin, and a group with every pin in it, from the tags’ list', async () => {
    await journalWithPins();
    await makeGroup('Later');
    fireEvent.contextMenu((await within(tree()).findByText('Tuesday')).closest('li')!);
    await userEvent.click(within(screen.getByRole('menu', { name: 'Tuesday' })).getByRole('menuitem', { name: PIN_WORDS.PinTo }));
    await userEvent.click(within(screen.getByRole('menu', { name: PIN_WORDS.PinTo })).getByRole('menuitem', { name: 'Later' }));
    await waitFor(() => expect(drawn()).toEqual(['Monday', 'Later: [Tuesday]']));
    const list = () => screen.getByRole('list', { name: PIN_WORDS.Pinned });
    const rowOf = (title: string) => within(list()).getByRole('button', { name: new RegExp(`^${title}`) });
    const choose = async (menuName: string, item: string, colour: string) => {
      await userEvent.click(within(screen.getByRole('menu', { name: menuName })).getByRole('menuitem', { name: item }));
      await userEvent.click(within(screen.getByRole('menu', { name: item })).getByRole('menuitemradio', { name: colour }));
    };

    fireEvent.contextMenu(rowOf('Monday'));
    await choose('Monday', 'Change colour to', 'Fern');
    await waitFor(() => expect(rowOf('Monday').closest('li')?.getAttribute('data-colour')).toBe('fern'));

    fireEvent.contextMenu(list().querySelector('.pinned-group-head')!);
    await choose('Later', 'Change colour to', 'Amethyst');
    await waitFor(() => expect(list().querySelector('.pinned-group')?.getAttribute('data-colour')).toBe('amethyst'));

    fireEvent.contextMenu(rowOf('Tuesday'));
    const menu = screen.getByRole('menu', { name: 'Tuesday' });
    expect(within(menu).queryByRole('menuitem', { name: 'Change colour to' })).toBeNull();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Change group colour to' }));
    expect(
      within(screen.getByRole('menu', { name: 'Change group colour to' })).getByRole('menuitemradio', { name: 'Amethyst' }).getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.keyDown(document, { key: 'Escape' });

    await openEntry('Tuesday');
    expect(document.querySelector('.entry-pin-badge')?.getAttribute('data-colour')).toBe('amethyst');

    fireEvent.contextMenu(rowOf('Monday'));
    await choose('Monday', 'Change colour to', 'No colour');
    await waitFor(() => expect(rowOf('Monday').closest('li')?.hasAttribute('data-colour')).toBe(false));
  });

  it('says why a group name is refused, and keeps the field', async () => {
    await journalWithPins();
    await makeGroup('Later');
    fireEvent.contextMenu(screen.getByRole('button', { name: PIN_WORDS.Pinned }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'New group' }));
    await userEvent.type(screen.getByLabelText('Name for the new group'), 'later{Enter}');
    expect(await screen.findByText(/a group of that name already/)).toBeTruthy();
    expect(screen.getByLabelText('Name for the new group')).toBeTruthy();
  });
});

