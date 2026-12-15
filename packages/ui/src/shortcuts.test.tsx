// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { DEFAULT_SHORTCUTS } from '@wrenmi/api-contract';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { keyFromEvent, keysOf } from './shortcuts.js';
import { openJournal, openSettings } from './test-nav.js';

afterEach(cleanup);

const press = (key: string, code: string, held: Partial<Record<'ctrl' | 'meta' | 'alt' | 'shift', boolean>> = {}) => ({
  key,
  code,
  ctrlKey: held.ctrl === true,
  metaKey: held.meta === true,
  altKey: held.alt === true,
  shiftKey: held.shift === true,
});

describe('reading a key press', () => {
  it('spells it with Mod for Ctrl, letters upper-case, modifiers in one order', () => {
    expect(keyFromEvent(press('N', 'KeyN', { ctrl: true, shift: true }), false)).toBe('Mod+Shift+N');
    expect(keyFromEvent(press('ArrowDown', 'ArrowDown', { alt: true }), false)).toBe('Alt+ArrowDown');
    expect(keyFromEvent(press('/', 'Slash', { ctrl: true }), false)).toBe('Mod+/');
  });

  it('is ⌘ on macOS, and leaves the desktop its own modifier on each platform', () => {
    expect(keyFromEvent(press('l', 'KeyL', { meta: true }), true)).toBe('Mod+L');
    expect(keyFromEvent(press('l', 'KeyL', { meta: true }), false)).toBeNull();
    expect(keyFromEvent(press('l', 'KeyL', { ctrl: true }), true)).toBeNull();
  });

  it('reads the physical key where the character would mislead', () => {
    expect(keyFromEvent(press('¬', 'KeyL', { alt: true }), true)).toBe('Alt+L');
    expect(keyFromEvent(press('д', 'KeyL', { ctrl: true }), false)).toBe('Mod+L');
    expect(keyFromEvent(press('&', 'Digit7', { ctrl: true, shift: true }), false)).toBe('Mod+Shift+7');
  });

  it('is nothing yet while only a modifier is down', () => {
    expect(keyFromEvent(press('Control', 'ControlLeft', { ctrl: true }), false)).toBeNull();
    expect(keyFromEvent(press('Shift', 'ShiftLeft', { shift: true }), false)).toBeNull();
  });

  it('draws a binding as the keys to press', () => {
    expect(keysOf('Mod+Shift+N', false)).toEqual(['Ctrl', 'Shift', 'N']);
    expect(keysOf('Mod+Shift+N', true)).toEqual(['⌘', '⇧', 'N']);
    expect(keysOf('Alt+ArrowUp', false)).toEqual(['Alt', '↑']);
    expect(keysOf('', false)).toEqual([]);
  });
});

const posts = (backend: FakeBackend, path: string) =>
  backend.calls.filter((call) => call.method === 'POST' && call.path === path).length;

describe('the default keys in an open journal', () => {
  it('Ctrl+L locks, as the Lock button does', async () => {
    const backend = fakeBackend();
    await openJournal(backend);
    await userEvent.keyboard('{Control>}l{/Control}');
    await waitFor(() => expect(posts(backend, '/vault/lock')).toBe(1));
  });

  it('Ctrl+N starts an entry, and Ctrl+, opens Settings', async () => {
    const backend = fakeBackend();
    await openJournal(backend);
    const before = posts(backend, '/entries');
    await userEvent.keyboard('{Control>}n{/Control}');
    await waitFor(() => expect(posts(backend, '/entries')).toBe(before + 1));

    await userEvent.keyboard('{Control>},{/Control}');
    await screen.findByRole('heading', { name: 'Settings', level: 1 });
  });

  it('Ctrl+F opens search with the cursor in it', async () => {
    const backend = fakeBackend();
    await openJournal(backend);
    await userEvent.keyboard('{Control>}f{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Search' });
    expect(document.activeElement).toBe(within(dialog).getByRole('combobox', { name: 'Search' }));
  });

  it('Alt+↓ and Alt+↑ move through the entries in the order the sidebar draws them', async () => {
    const backend = fakeBackend();
    const at = (h: number) => new Date(2026, 9, 1, h).getTime();
    backend.seed({ docId: 'a'.repeat(32), title: 'Newest', createdAt: at(12), updatedAt: at(12) });
    backend.seed({ docId: 'b'.repeat(32), title: 'Middle', createdAt: at(11), updatedAt: at(11) });
    backend.seed({ docId: 'c'.repeat(32), title: 'Oldest', createdAt: at(10), updatedAt: at(10) });
    await openJournal(backend);
    const tree = await screen.findByRole('list', { name: 'Notebooks and entries' });
    await within(tree).findByText('Oldest');
    const current = () => tree.querySelector('[data-entry][aria-current="true"]')?.textContent ?? '';

    await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await waitFor(() => expect(current()).toContain('Newest'));
    await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await waitFor(() => expect(current()).toContain('Middle'));
    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');
    await waitFor(() => expect(current()).toContain('Newest'));
  });

  it('Ctrl+/ lists every key, and Esc closes the list', async () => {
    const backend = fakeBackend();
    await openJournal(backend);
    await userEvent.keyboard('{Control>}/{/Control}');
    const sheet = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(sheet).getByText('Lock')).toBeTruthy();
    expect(within(sheet).getByLabelText('Ctrl+L')).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Change shortcuts' })).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
  });

  it('the same key closes the list it opened', async () => {
    const backend = fakeBackend();
    await openJournal(backend);
    await userEvent.keyboard('{Control>}/{/Control}');
    await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    await userEvent.keyboard('{Control>}/{/Control}');
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
  });
});

describe('changing a key on Settings › General', () => {
  const rowOf = (label: string) => screen.getByRole('listitem', { name: label });

  it('records the next key press, saves it in the vault, and the new key works', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    await userEvent.click(within(rowOf('Lock')).getByRole('button', { name: 'Change the key for Lock' }));
    await userEvent.keyboard('{Control>}{Shift>}k{/Shift}{/Control}');
    await waitFor(() => expect(within(rowOf('Lock')).getByLabelText('Ctrl+Shift+K')).toBeTruthy());
    expect((await backend.request('GET', '/settings')).body).toMatchObject({
      shortcuts: { ...DEFAULT_SHORTCUTS, lock: 'Mod+Shift+K' },
    });

    await userEvent.keyboard('{Control>}l{/Control}');
    expect(posts(backend, '/vault/lock')).toBe(0);
    await userEvent.keyboard('{Control>}{Shift>}k{/Shift}{/Control}');
    await waitFor(() => expect(posts(backend, '/vault/lock')).toBe(1));
  });

  it('refuses a key another action holds, and names that action', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    await userEvent.click(within(rowOf('Search')).getByRole('button', { name: 'Change the key for Search' }));
    await userEvent.keyboard('{Control>}l{/Control}');
    expect((await within(rowOf('Search')).findByRole('alert')).textContent).toMatch(
      /Ctrl\+L is already used for Lock/,
    );
    expect(posts(backend, '/vault/lock')).toBe(0);
    expect(backend.calls.some((call) => call.method === 'PATCH' && call.path === '/settings')).toBe(false);
  });

  it('refuses print and the editor’s keys, and a key with no modifier', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    const change = () =>
      userEvent.click(within(rowOf('Search')).getByRole('button', { name: 'Change the key for Search' }));

    await change();
    await userEvent.keyboard('{Control>}p{/Control}');
    expect((await within(rowOf('Search')).findByRole('alert')).textContent).toMatch(/kept for printing/);

    await change();
    await userEvent.keyboard('{Control>}b{/Control}');
    expect((await within(rowOf('Search')).findByRole('alert')).textContent).toMatch(/kept for bold/);

    await change();
    await userEvent.keyboard('q');
    expect((await within(rowOf('Search')).findByRole('alert')).textContent).toMatch(/can’t be used/);
  });

  it('Esc cancels recording and leaves the key as it was', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    await userEvent.click(within(rowOf('Lock')).getByRole('button', { name: 'Change the key for Lock' }));
    expect(within(rowOf('Lock')).getByText(/Press the new keys/)).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(within(rowOf('Lock')).getByLabelText('Ctrl+L')).toBeTruthy();
  });

  it('removes a key, puts one back, and resets them all', async () => {
    const backend = fakeBackend({ shortcuts: { search: 'F3' } });
    await openSettings(backend, 'Look & feel');
    await userEvent.click(within(rowOf('New notebook')).getByRole('button', { name: 'Remove the key for New notebook' }));
    await waitFor(() => expect(within(rowOf('New notebook')).getByText('No key')).toBeTruthy());

    await userEvent.click(within(rowOf('Search')).getByRole('button', { name: 'Put back the default key for Search' }));
    await waitFor(() => expect(within(rowOf('Search')).getByLabelText('Ctrl+F')).toBeTruthy());

    await userEvent.click(screen.getByRole('button', { name: 'Reset all to defaults' }));
    await waitFor(() => expect(within(rowOf('New notebook')).getByLabelText('Ctrl+Shift+N')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Reset all to defaults' })).toBeNull();
  });

  it('leaves focus where it was when the page opens, and puts it back on the keys after recording', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    const change = within(rowOf('Show keyboard shortcuts')).getByRole('button', {
      name: 'Change the key for Show keyboard shortcuts',
    });
    expect(document.activeElement).not.toBe(change);

    await userEvent.click(change);
    await userEvent.keyboard('{Escape}');
    expect(document.activeElement).toBe(change);
  });

  it('never offers to remove the key that lists the others', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    expect(
      within(rowOf('Show keyboard shortcuts')).queryByRole('button', { name: /Remove/ }),
    ).toBeNull();
  });
});

describe('before a journal is unlocked', () => {
  it('Ctrl+/ lists the default keys, with nowhere to change them', async () => {
    render(<App transport={fakeBackend({ unlocked: false })} />);
    await screen.findByRole('button', { name: 'Open' });
    await userEvent.keyboard('{Control>}/{/Control}');
    const sheet = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(sheet).getByLabelText('Ctrl+Q')).toBeTruthy();
    expect(within(sheet).queryByRole('button', { name: 'Change shortcuts' })).toBeNull();
  });
});
