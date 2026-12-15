// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { roomLevel, roomWords } from './RoomBar.js';

beforeEach(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

const at = (fraction: number, full = false) => ({ fraction, warn: fraction >= 0.7, full });
const bar = () => screen.queryByRole('status', { name: 'How full this journal is' }) ?? screen.queryByRole('alert', { name: 'How full this journal is' });

async function open(backend: FakeBackend) {
  backend.seed({ docId: '1'.repeat(32), title: 'Receipts' });
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await screen.findByRole('button', { name: 'Add New Journal Entry' });
  return user;
}

async function addFile(user: ReturnType<typeof userEvent.setup>, backend: FakeBackend) {
  void backend;
  await user.click(await within(screen.getByRole('list', { name: 'Notebooks and entries' })).findByText('Receipts'));
  await user.upload(await screen.findByLabelText('Add file'), new File(['a,b\n'], 'Budget.csv', { type: 'text/csv' }));
}

describe('the levels and the words', () => {
  it('speaks in three steps: past the warning, nearly full, full', () => {
    expect(roomLevel(at(0.5))).toBe(0);
    expect(roomLevel(at(0.7))).toBe(1);
    expect(roomLevel(at(0.92))).toBe(2);
    expect(roomLevel(at(0.99, true))).toBe(3);
  });

  it('says *now* when a write took the journal there, and never names the container', () => {
    expect(roomWords(1, 72, true).title).toBe('This journal is now 72% full.');
    expect(roomWords(2, 93, false).title).toBe('This journal is nearly full: 93%.');
    for (const level of [1, 2, 3] as const) {
      const words = roomWords(level, 95, true);
      expect(`${words.title} ${words.detail}`).not.toMatch(/container/i);
    }
  });
});

describe('the bar across the top', () => {
  it('is not there while the journal has room', async () => {
    await open(fakeBackend({ usage: at(0.4) }));
    await screen.findByText(/This journal is 40% full/);
    expect(bar()).toBeNull();
  });

  it('says how full this journal is past the warning, with the two ways out a press away', async () => {
    const user = await open(fakeBackend({ usage: at(0.75) }));
    await waitFor(() => expect(bar()).not.toBeNull());
    expect(bar()!.textContent).toContain('This journal is 75% full.');

    await user.click(within(bar()!).getByRole('button', { name: 'Make the container bigger…' }));
    expect(await screen.findByRole('slider', { name: 'New container size' })).toBeTruthy();
  });

  it('opens the review of what can be freed from Free up space', async () => {
    const user = await open(fakeBackend({ usage: at(0.75) }));
    await waitFor(() => expect(bar()).not.toBeNull());
    await user.click(within(bar()!).getByRole('button', { name: 'Free up space…' }));
    expect(await screen.findByRole('dialog', { name: 'Free up space' })).toBeTruthy();
  });

  it('never leaves a nearly full journal at a dead end: with nothing to free, it offers the bigger container', async () => {
    const user = await open(fakeBackend({ usage: at(0.93) }));
    await waitFor(() => expect(bar()).not.toBeNull());
    await user.click(within(bar()!).getByRole('button', { name: 'Free up space…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Free up space' });
    await within(dialog).findByText(/Nothing here can be freed/);
    expect(within(dialog).queryByRole('list', { name: 'Steps' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Make the container bigger…' }));
    expect(screen.queryByRole('dialog', { name: 'Free up space' })).toBeNull();
    expect(await screen.findByRole('slider', { name: 'New container size' })).toBeTruthy();
  });

  it('stays away once dismissed, and comes back saying *now* when a write takes the journal to the next level', async () => {
    const backend = fakeBackend({ usage: at(0.75) });
    const user = await open(backend);
    await waitFor(() => expect(bar()).not.toBeNull());
    await user.click(screen.getByRole('button', { name: 'Dismiss until it is fuller' }));
    expect(bar()).toBeNull();

    backend.setUsage(at(0.8));
    await addFile(user, backend);
    await screen.findByText(/This journal is 80% full/);
    expect(bar()).toBeNull();

    backend.setUsage(at(0.93));
    await user.upload(screen.getByLabelText('Add file'), new File(['c,d\n'], 'More.csv', { type: 'text/csv' }));
    await waitFor(() => expect(bar()?.textContent).toContain('This journal is now nearly full: 93%.'));
    expect(screen.getByRole('alert', { name: 'How full this journal is' })).toBeTruthy();
  });

  it('says plainly when the journal is full', async () => {
    await open(fakeBackend({ usage: at(0.99, true) }));
    await waitFor(() => expect(bar()?.textContent).toContain('This journal is full.'));
  });
});

describe('a file refused for want of room', () => {
  it('says what to do next, not only that it did not fit', async () => {
    const backend = fakeBackend({ usage: { ...at(0.5), maxAttachmentBytes: 3 } });
    const user = await open(backend);
    await addFile(user, backend);
    const refused = await screen.findByText('Budget.csv not added');
    const notice = refused.closest('[role="status"], [role="alert"], .toast') as HTMLElement;
    await user.click(within(notice).getByRole('button', { name: 'Free up space…' }));
    expect(await screen.findByRole('dialog', { name: 'Free up space' })).toBeTruthy();
  });
});
