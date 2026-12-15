// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend } from './fake-backend.js';
import { openJournal, openSettings } from './test-nav.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

function placeChosen(): void {
  (globalThis as { wrenmi?: unknown }).wrenmi = {
    chooseBackupFile: () => Promise.resolve({ path: '/tmp/copies/backup', bytes: 1024 * 1024 }),
    copyContainer: () => Promise.resolve('saved'),
  };
}

async function choose(): Promise<void> {
  await userEvent.click(within(card()).getByRole('button', { name: 'Select backup location…' }));
  await within(card()).findByRole('button', { name: 'Save backup' }, { timeout: 3000 });
}

const card = (): HTMLElement => screen.getByRole('heading', { name: 'Back up this container' }).closest('article')!;

describe('a backup checks the journal first', () => {
  it('has no separate health check, and goes from a healthy check straight to the password', async () => {
    placeChosen();
    await openSettings(fakeBackend(), 'Backup');
    await choose();
    expect(screen.queryByRole('heading', { name: 'Check this journal for damage' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
    await userEvent.click(within(card()).getByRole('button', { name: 'Save backup' }));
    expect(await screen.findByRole('dialog', { name: 'Save backup' }, { timeout: 3000 })).toBeTruthy();
  });

  it('says what a check found, in plain words, before anything is copied, and lets the person go on', async () => {
    placeChosen();
    await openSettings(
      fakeBackend({
        verifyProblems: [
          { kind: 'attachment-chunk', id: 'aa', entries: ['bb'], detail: 'chunk 3 of 5: invalid tag' },
          { kind: 'attachment-chunk', id: 'aa', entries: ['bb'], detail: 'chunk 4 of 5: invalid tag' },
          { kind: 'entry-title', id: 'cc', detail: 'invalid tag' },
        ],
      }),
      'Backup',
    );
    await choose();
    await userEvent.click(within(card()).getByRole('button', { name: 'Save backup' }));
    const alert = await within(card()).findByRole('alert', {}, { timeout: 3000 });
    expect(alert.textContent).toContain('found 3 problems');
    expect(alert.textContent).toContain('An attached file could not be read. (2)');
    expect(alert.textContent).toContain('An entry could not be read.');
    expect(alert.textContent).not.toContain('invalid tag');
    expect(alert.textContent).toContain('Keep every backup you already have.');
    expect(screen.queryByRole('dialog', { name: 'Save backup' })).toBeNull();

    await userEvent.click(within(card()).getByRole('button', { name: 'Back up anyway' }));
    expect(await screen.findByRole('dialog', { name: 'Save backup' })).toBeTruthy();
  });

  it('lists the last three backups by date and time, newest first', async () => {
    const day = 86_400_000;
    const now = Date.now();
    const sha = 'ab12cd34ef56'.padEnd(64, '0');
    await openSettings(
      fakeBackend({
        backup: { lastAt: now - day },
        backupRecent: [
          { at: now - day, fingerprint: sha },
          { at: now - 5 * day, fingerprint: null },
          { at: now - 9 * day, fingerprint: null },
        ],
      }),
      'Backup',
    );
    const table = await screen.findByRole('table', { name: 'Recent backups' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(within(rows[0]!).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Date', 'Time', 'Fingerprint']);
    const newest = within(rows[1]!).getAllByRole('cell')[2]!;
    expect(newest.textContent).toBe('ab12cd34ef56');
    expect(newest.getAttribute('title')).toBe(`SHA-256 ${sha}`);
    expect(within(rows[2]!).getAllByRole('cell')[2]!.textContent).toBe('—');
  });

  it('shows no table before the first backup', async () => {
    await openSettings(fakeBackend(), 'Backup');
    await screen.findByText('Not backed up yet.');
    expect(screen.queryByRole('table', { name: 'Recent backups' })).toBeNull();
  });

  it('shows when the last backup was, and turns the reminder off and on', async () => {
    const backend = fakeBackend({ backup: { lastAt: Date.now() - 3 * 86_400_000 } });
    await openSettings(backend, 'Backup');
    expect((await screen.findByText('Last backed up 3 days ago.')).textContent).toBeTruthy();
    const reminder = screen.getByRole('switch', { name: /Remind me to back up/ });
    expect((reminder as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByRole('spinbutton', { name: 'Days between backups' })).toBeNull();
    await userEvent.click(reminder);
    expect(((await screen.findByRole('spinbutton', { name: 'Days between backups' })) as HTMLInputElement).value).toBe('30');
    await userEvent.click(screen.getByRole('switch', { name: /Remind me to back up/ }));
    expect(screen.queryByRole('spinbutton', { name: 'Days between backups' })).toBeNull();
  });
});

describe('the reminder to back up', () => {
  it('says so once after unlock when the last backup is older than its days, and leads to Backup', async () => {
    await openJournal(fakeBackend({ backup: { lastAt: Date.now() - 40 * 86_400_000, reminderDays: 30 } }));
    const toast = (await screen.findByText('Time to back up')).closest('.toast') as HTMLElement;
    expect(toast.textContent).toContain('The last backup was 40 days ago.');
    await userEvent.click(within(toast).getByRole('button', { name: 'Back up…' }));
    expect(await screen.findByRole('heading', { name: 'Back up this container' })).toBeTruthy();
  });

  it('says nothing when the reminder is off, as it is until turned on, or the last backup is recent', async () => {
    await openJournal(fakeBackend({ backup: { lastAt: Date.now() - 400 * 86_400_000 } }));
    await screen.findAllByRole('heading');
    expect(screen.queryByText('Time to back up')).toBeNull();
    cleanup();
    await openJournal(fakeBackend({ backup: { lastAt: Date.now() - 86_400_000, reminderDays: 30 } }));
    await screen.findAllByRole('heading');
    expect(screen.queryByText('Time to back up')).toBeNull();
  });
});

describe('what opens this journal, in Long-term access', () => {
  const ways = async (): Promise<string[]> => {
    const list = (await screen.findByText(/opens with:/)).nextElementSibling as HTMLElement;
    return [...list.querySelectorAll('strong')].map((b) => b.textContent ?? '');
  };

  it('names the password alone when there is nothing else', async () => {
    await openSettings(fakeBackend(), 'Backup');
    expect(await ways()).toEqual(['Its password']);
  });

  it('names each key with the password, and the recovery words on their own', async () => {
    await openSettings(
      fakeBackend({ securityKeys: [1_700_000_000_000, 1_700_100_000_000], keyNames: { 0: 'Office' }, touchOnlyKeys: [1], recoveryWords: true }),
      'Backup',
    );
    expect(await ways()).toEqual(['Its password and one of its security keys', 'Office', 'Security key', 'Its recovery words']);
    expect(screen.getByText(/a touch alone/)).toBeTruthy();
  });
});
