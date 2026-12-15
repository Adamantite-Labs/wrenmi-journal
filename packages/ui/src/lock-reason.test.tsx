// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

import { App, lockNotice } from './App.js';
import { fakeBackend } from './fake-backend.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

function hostReporting(trigger: string | null, afterMs: number | null) {
  const lastLock = vi.fn(() => {
    const answer = { trigger: pending, afterMs: pendingAfter };
    pending = null;
    pendingAfter = null;
    return Promise.resolve(answer);
  });
  let pending: string | null = trigger;
  let pendingAfter: number | null = afterMs;
  (globalThis as { wrenmi?: unknown }).wrenmi = { lastLock };
  return lastLock;
}

describe('what the unlock screen is told', () => {
  it('says the journal locked, and names the idle deadline that fired', () => {
    const said = lockNotice({ trigger: 'idle', afterMs: 30 * 60_000 });
    expect(said?.text).toBe('Journal locked');
    expect(said?.detail).toBe('Locked after 30 minutes of inactivity.');
    expect(said?.transient).toBe(true);
    expect(said?.failed).toBeUndefined();
  });

  it('distinguishes the blur deadline from the idle one', () => {
    const said = lockNotice({ trigger: 'blur', afterMs: 60_000 });
    expect(said?.detail).toBe('Locked after 1 minute in another app.');
    expect(said?.detail).not.toBe(lockNotice({ trigger: 'idle', afterMs: 60_000 })?.detail);
  });

  it('says what happened for the two triggers that have no deadline', () => {
    expect(lockNotice({ trigger: 'suspend', afterMs: null })?.detail).toMatch(/sleep/);
    expect(lockNotice({ trigger: 'screen-lock', afterMs: null })?.detail).toMatch(/screen locked/);
  });

  it('can be closed at once, without waiting the ten seconds', async () => {
    hostReporting('idle', 60_000);
    render(<App transport={fakeBackend({ unlocked: false })} />);
    await screen.findByText('Journal locked');
    screen.getByRole('button', { name: 'Dismiss' }).click();
    await vi.waitFor(() => expect(screen.queryByText('Journal locked')).toBeNull());
  });

  it('says only that it locked when the user pressed Lock, and nothing when nothing did', () => {
    const own = lockNotice({ trigger: 'user', afterMs: null });
    expect(own).toEqual({ text: 'Journal locked', transient: true });
    expect(lockNotice({ trigger: null, afterMs: null })).toBeUndefined();
    expect(lockNotice(undefined)).toBeUndefined();
  });

  it('floats it over the unlock screen the reload lands on, and takes it away after ten seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      hostReporting('idle', 5 * 60_000);
      render(<App transport={fakeBackend({ unlocked: false })} />);
      const toast = (await screen.findByText('Journal locked')).closest('.toast') as HTMLElement;
      expect(toast.textContent).toContain('Locked after 5 minutes of inactivity.');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(screen.queryByText('Journal locked')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks once, and not at all when the vault is already open', async () => {
    const lastLock = hostReporting('idle', 300_000);
    render(<App transport={fakeBackend()} />);
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    expect(lastLock).not.toHaveBeenCalled();

    cleanup();
    render(<App transport={fakeBackend({ unlocked: false })} />);
    await screen.findByText('Journal locked');
    expect(lastLock).toHaveBeenCalledTimes(1);
  });

  it('renders normally on a host that has no such facility at all', async () => {
    render(<App transport={fakeBackend({ unlocked: false })} />);
    expect(await screen.findByRole('button', { name: 'Open' })).toBeTruthy();
    expect(screen.queryByText('Journal locked')).toBeNull();
  });
});
