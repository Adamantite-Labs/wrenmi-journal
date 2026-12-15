// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend } from './fake-backend.js';
import { RECOVERY_CARD } from './recovery-card.js';
import { openSettings } from './test-nav.js';

afterEach(cleanup);

async function openRecovery() {
  await openSettings(fakeBackend(), 'Backup');
  await screen.findByRole('heading', { name: 'Without Wrenmi Journal' });
}

describe('the recovery card', () => {
  it('is reachable from the journal, without a password or a network', async () => {
    await openRecovery();
    await screen.findByText('View format documentation');
    await screen.findByText(/Wrenmi Journal uses a documented file format/i);
  });

  it('carries the constants somebody reconstructing the format cannot guess', async () => {
    await openRecovery();
    const card = (await screen.findByText(/WRENMI JOURNAL: OPENING A CONTAINER/)).textContent ?? '';

    expect(card).toContain('floor(max(0, file_size - 65536) / 3)');
    for (const label of ['wrenmi/kek/v1', 'wrenmi/auth-wrap/v1', 'wrenmi/db/v1',
      'wrenmi/record/v1', 'wrenmi/blob/v1']) {
      expect(card).toContain(label);
    }
    expect(card).toContain('WJSLOT02');
    expect(card).toContain('second encryption layer');
  });

  it('copies the whole card with one button, folded or not, and leaves it on the clipboard', async () => {
    await openRecovery();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const copied = new Map<string, string>();
    const original = document.execCommand;
    document.execCommand = vi.fn((command: string) => {
      if (command !== 'copy') return false;
      const event = new Event('copy', { cancelable: true }) as ClipboardEvent;
      Object.defineProperty(event, 'clipboardData', {
        value: { setData: (type: string, value: string) => copied.set(type, value) },
      });
      document.dispatchEvent(event);
      return true;
    });
    try {
      await userEvent.click(screen.getByRole('button', { name: 'Copy format documentation' }));
      expect(copied.get('text/plain')).toBe(RECOVERY_CARD);
      expect(writeText).not.toHaveBeenCalled();
      expect(await screen.findByText('Copied.')).toBeTruthy();
      expect(screen.queryByText(/30 seconds/)).toBeNull();
    } finally {
      document.execCommand = original;
    }
  });

  describe('saving it as a text file (2026-09-25)', () => {
    function desktopSaving(outcome: 'saved' | 'cancelled' | 'refused' | 'failed') {
      const sent: string[] = [];
      (globalThis as { wrenmi?: unknown }).wrenmi = {
        saveFormatDocument: (text: string) => {
          sent.push(text);
          return Promise.resolve(outcome);
        },
      };
      return sent;
    }
    afterEach(() => {
      delete (globalThis as { wrenmi?: unknown }).wrenmi;
    });

    it('is offered only where a desktop can write it', async () => {
      await openRecovery();
      expect(screen.queryByRole('button', { name: 'Save as text file…' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Copy format documentation' })).toBeTruthy();
    });

    it('sends the whole card, and says when it is saved', async () => {
      const sent = desktopSaving('saved');
      await openRecovery();
      await userEvent.click(screen.getByRole('button', { name: 'Save as text file…' }));
      expect(sent).toEqual([RECOVERY_CARD]);
      expect(await screen.findByText('Saved.')).toBeTruthy();
    });

    it('says nothing when the user cancels the dialog', async () => {
      desktopSaving('cancelled');
      await openRecovery();
      await userEvent.click(screen.getByRole('button', { name: 'Save as text file…' }));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('says so when it could not be written, and where to go next', async () => {
      desktopSaving('failed');
      await openRecovery();
      await userEvent.click(screen.getByRole('button', { name: 'Save as text file…' }));
      expect(await screen.findByText(/could not be saved there\. Try another place/)).toBeTruthy();
    });
  });
});
