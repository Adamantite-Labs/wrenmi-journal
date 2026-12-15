// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { fakeBackend } from './fake-backend.js';
import { openJournal } from './test-nav.js';
import { RECOVERY_OFFER_TITLE, RecoveryWordsOffer } from './RecoveryWordsOffer.js';

afterEach(cleanup);

const offer = () => screen.queryByRole('dialog', { name: RECOVERY_OFFER_TITLE });
const notYetOffered = { guidance: { recoveryWordsOffered: false } };

async function opened(backend: ReturnType<typeof fakeBackend>): Promise<void> {
  await openJournal(backend);
  await waitFor(() => expect(document.querySelector('[data-opening-checked]')).not.toBeNull());
}

describe('the one-time offer of recovery words', () => {
  it('asks a journal without words once, and Not now keeps it from asking again', async () => {
    const backend = fakeBackend(notYetOffered);
    await opened(backend);
    const dialog = offer()!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('A forgotten password cannot be reset.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Not now' }));
    expect(offer()).toBeNull();
    await waitFor(() =>
      expect(backend.bodyOf('PATCH', '/settings')).toEqual({ guidance: { recoveryWordsOffered: true } }),
    );

    cleanup();
    await opened(backend);
    expect(offer()).toBeNull();
  });

  it('leads to Recovery words in Settings, and does not ask again', async () => {
    const backend = fakeBackend(notYetOffered);
    await opened(backend);
    await userEvent.click(within(offer()!).getByRole('button', { name: 'Create recovery words' }));
    expect(await screen.findByRole('button', { name: /Make recovery words/ })).toBeTruthy();
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ guidance: { recoveryWordsOffered: true } });

    cleanup();
    await opened(backend);
    expect(offer()).toBeNull();
  });

  it('answers Escape as Not now', async () => {
    let later = 0;
    render(<RecoveryWordsOffer onMake={() => undefined} onLater={() => (later += 1)} />);
    await userEvent.keyboard('{Escape}');
    expect(later).toBe(1);
  });

  it('asks nothing of a journal that has words, one already asked, or one opened read-only', async () => {
    await opened(fakeBackend({ ...notYetOffered, recoveryWords: true }));
    expect(offer()).toBeNull();
    cleanup();
    await opened(fakeBackend());
    expect(offer()).toBeNull();
    cleanup();
    await opened(fakeBackend({ ...notYetOffered, readOnlyJournal: true }));
    expect(offer()).toBeNull();
  });
});
