// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

const note = (): Element | null => document.querySelector('.kept-copies');
const asked = (backend: FakeBackend): number => backend.countOf('POST', '/vault/kept-copies');

async function atTheDoorWith(backend: FakeBackend, path: string): Promise<void> {
  render(<App transport={backend} />);
  await screen.findByRole('button', { name: 'Open' });
  await userEvent.type(screen.getByLabelText('Container'), path);
}

describe('a folder that keeps earlier versions of the file', () => {
  it('is said under the file before any password is typed, as a note with nothing to press', async () => {
    const backend = fakeBackend({ unlocked: false, keptBy: 'syncthing' });
    await atTheDoorWith(backend, '/synced/a-file');
    await waitFor(() => expect(note()).not.toBeNull());

    expect(note()!.getAttribute('data-kept-by')).toBe('syncthing');
    expect(note()!.getAttribute('role')).toBe('note');
    expect(note()!.querySelector('button, a, input')).toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(backend.bodyOf('POST', '/vault/kept-copies')).toEqual({ path: '/synced/a-file' });
    expect(backend.countOf('POST', '/vault/unlock')).toBe(0);
  });

  it('is not said of an ordinary folder', async () => {
    const backend = fakeBackend({ unlocked: false });
    await atTheDoorWith(backend, '/plain/a-file');
    await waitFor(() => expect(asked(backend)).toBeGreaterThan(0));
    expect(note()).toBeNull();
  });

  it('is said where a new one is about to be saved, and leaves the place usable', async () => {
    const backend = fakeBackend({ unlocked: false, keptBy: 'dropbox' });
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await user.click(await screen.findByRole('button', { name: /create a new container/i }));
    await screen.findByRole('heading', { name: /Create Journal Vault/ });
    if (screen.queryByPlaceholderText(/where to create it/i) === null) {
      await user.click(screen.getByRole('button', { name: /^Continue$/ }));
    }
    await user.type(await screen.findByPlaceholderText(/where to create it/i), '/synced/new-file');

    await waitFor(() => expect(note()).not.toBeNull());
    expect(note()!.getAttribute('data-kept-by')).toBe('dropbox');
    await screen.findByText('Ready to save', undefined, { timeout: 5000 });
    expect((screen.getByRole('button', { name: /^Continue$/ }) as HTMLButtonElement).disabled).toBe(false);
  });
});
