// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { App } from './App.js';
import { fakeBackend } from './fake-backend.js';
import { openJournal, openSettings } from './test-nav.js';

afterEach(cleanup);

function blur(): void {
  fireEvent(window, new Event('blur'));
}

const COVER = 'privacy-overlay';

describe('where the cover starts', () => {
  it('does not cover the password screen, so a container can be dropped on it', async () => {
    render(<App transport={fakeBackend({ unlocked: false })} />);
    await screen.findByRole('button', { name: 'Open' });
    blur();
    expect(screen.queryByTestId(COVER)).toBeNull();
  });

  it('covers an open journal on blur once the vault has asked for it', async () => {
    await openJournal(fakeBackend({ guidance: { coverOnBlur: true } }));
    await waitFor(() => {
      blur();
      expect(screen.getByTestId(COVER)).not.toBeNull();
    });
  });

  it('does not cover a journal nobody has answered for', async () => {
    await openJournal(fakeBackend());
    await screen.findByRole('button', { name: 'Settings' });
    await waitFor(() => {
      blur();
      expect(screen.queryByTestId(COVER)).toBeNull();
    });
  });

  it('covers the settings page too, because that is inside the journal', async () => {
    await openSettings(fakeBackend({ guidance: { coverOnBlur: true } }));
    await waitFor(() => {
      blur();
      expect(screen.getByTestId(COVER)).not.toBeNull();
    });
  });
});

describe('who decides', () => {
  async function openCoverCard(guidance?: { coverOnBlur: boolean }) {
    const backend = fakeBackend(guidance === undefined ? {} : { guidance });
    await openSettings(backend, 'Privacy');
    await screen.findByRole('heading', { name: 'Screen hiding' });
    return backend;
  }

  it('offers the setting under Privacy & locking, off by default', async () => {
    await openCoverCard();
    const box = screen.getByRole('switch', { name: /^Hide journal when I switch apps/ });
    expect((box as HTMLInputElement).checked).toBe(false);
  });

  it('starts covering as soon as it is switched on, without leaving the page', async () => {
    await openCoverCard();
    await userEvent.click(screen.getByRole('switch', { name: /^Hide journal when I switch apps/ }));
    await waitFor(() => {
      blur();
      expect(screen.queryByTestId(COVER)).not.toBeNull();
    });
  });

  it('stops covering as soon as it is switched off again', async () => {
    await openCoverCard({ coverOnBlur: true });
    await userEvent.click(screen.getByRole('switch', { name: /^Hide journal when I switch apps/ }));
    await waitFor(() => {
      blur();
      expect(screen.queryByTestId(COVER)).toBeNull();
    });
  });

  it('writes the choice to the vault rather than holding it in the screen', async () => {
    const backend = await openCoverCard();
    await userEvent.click(screen.getByRole('switch', { name: /^Hide journal when I switch apps/ }));
    await waitFor(() => {
      expect(backend.bodyOf('PATCH', '/settings')).toEqual({ guidance: { coverOnBlur: true } });
    });
    const reply = await backend.request('GET', '/settings');
    expect((reply.body as { guidance: { coverOnBlur: boolean } }).guidance.coverOnBlur).toBe(true);
  });

  it('stops covering again when it is switched back off', async () => {
    await openCoverCard();
    const box = screen.getByRole('switch', { name: /^Hide journal when I switch apps/ });
    await userEvent.click(box);
    await userEvent.click(box);
    await waitFor(() => {
      blur();
      expect(screen.queryByTestId(COVER)).toBeNull();
    });
  });

  it('says what switching it off costs on a host that cannot say it protects the window', async () => {
    await openCoverCard();
    const card = screen.getByRole('region', { name: 'Screen hiding' });
    expect(card.textContent).toContain('Screen-capture exclusion is not supported on this system.');
  });
});
