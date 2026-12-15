// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

function hostHolding(
  path: string | null,
  until: { at: number; then: 'hard' | 'quit' } | null = null,
) {
  let held = path;
  const resume = vi.fn((request: { action: 'state' | 'forget' }) => {
    if (request.action === 'forget') held = null;
    return Promise.resolve({ path: held, until: held === null ? null : until });
  });
  (globalThis as { wrenmi?: unknown }).wrenmi = {
    resume,
    chooseContainer: () => Promise.resolve('/elsewhere/another-file'),
  };
  return resume;
}

async function atDoor(backend: FakeBackend = fakeBackend({ unlocked: false })) {
  render(<App transport={backend} />);
  await screen.findByRole('heading', { name: 'Wrenmi' });
}

describe('the file a soft lock keeps chosen', () => {
  it('arrives already chosen, so only the password is left', async () => {
    hostHolding('/home/someone/private/notes-2019');
    await atDoor();

    expect(await screen.findByText('notes-2019')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Open an existing Journal Vault/ })).toBeNull();
  });

  it('names the file and never the directory it is in', async () => {
    hostHolding('/home/someone/private/notes-2019');
    await atDoor();
    await screen.findByText('notes-2019');
    expect(document.body.textContent ?? '').not.toMatch(/home\/someone\/private/);
  });

  it('never pre-fills the password, and there is nothing to pre-fill it from', async () => {
    hostHolding('/home/someone/notes-2019');
    await atDoor();
    await screen.findByText('notes-2019');
    expect(screen.getByLabelText('Password')).toHaveProperty('value', '');
  });

  it('says nothing more than the file and the password field, unless Wrenmi Journal will close itself', async () => {
    hostHolding('/home/someone/notes-2019', { at: Date.now() + 600_000, then: 'hard' });
    await atDoor();
    await screen.findByText('notes-2019');
    expect(screen.queryByText(/Still chosen from before/)).toBeNull();
    expect(screen.queryByText(/if nobody unlocks it/)).toBeNull();
  });

  it('says when Wrenmi Journal closes itself, if the owner chose that', async () => {
    hostHolding('/home/someone/notes-2019', {
      at: Date.now() + 600_000,
      then: 'quit',
    });
    await atDoor();
    expect(
      await screen.findByText(/Wrenmi Journal will close at .* if it stays locked/),
    ).toBeTruthy();
  });

  it('opens that file when the password is given', async () => {
    const backend = fakeBackend({ unlocked: false });
    hostHolding('/home/someone/notes-2019');
    await atDoor(backend);
    await screen.findByText('notes-2019');

    await userEvent.type(screen.getByLabelText('Password'), 'a passphrase');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    expect(backend.bodyOf('POST', '/vault/unlock')).toEqual({
      path: '/home/someone/notes-2019',
      password: 'a passphrase',
    });
  });

  it('tells the host to forget it when the user asks for a different file', async () => {
    const resume = hostHolding('/home/someone/notes-2019');
    await atDoor();
    await screen.findByText('notes-2019');

    await userEvent.click(screen.getByRole('button', { name: 'Choose a different file' }));
    await screen.findByRole('button', { name: /^Open an existing Journal Vault/ });
    expect(resume).toHaveBeenCalledWith({ action: 'forget' });
    expect(screen.queryByText('notes-2019')).toBeNull();
    expect(screen.queryByText(/Still chosen from before/)).toBeNull();
  });
});

describe('the blank door, which is every other case', () => {
  it('draws the two tiles when the host is holding nothing', async () => {
    hostHolding(null);
    await atDoor();
    expect(await screen.findByRole('button', { name: /^Open an existing Journal Vault/ })).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(screen.queryByText(/Still chosen from before/)).toBeNull();
  });

  it('renders normally on a host with no such facility at all', async () => {
    await atDoor();
    expect(await screen.findByRole('button', { name: 'Open' })).toBeTruthy();
    expect(screen.queryByText(/Still chosen from before/)).toBeNull();
  });

  it('says nothing about a kept file after a container is created', async () => {
    hostHolding(null);
    const backend = fakeBackend({ unlocked: false });
    await atDoor(backend);
    await userEvent.click(await screen.findByRole('button', { name: /^Start a new journal/ }));
    expect(screen.queryByText(/Still chosen from before/)).toBeNull();
  });
});
