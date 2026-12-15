// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openSettings } from './test-nav.js';
import type { Transport } from './transport.js';

afterEach(cleanup);

function holdingKeys(backend: FakeBackend): { transport: Transport; release: () => void } {
  let release = (): void => undefined;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  return {
    transport: {
      request: (method, path, body) =>
        path === '/vault/rotate-key'
          ? gate.then(() => backend.request(method, path, body))
          : backend.request(method, path, body),
    },
    release: () => release(),
  };
}

async function changePassword(transport: Transport) {
  await openSettings(transport, 'Password & locking');
  await userEvent.type(await screen.findByLabelText(/^New password$/), 'the password from now on');
  await userEvent.type(screen.getByLabelText(/^Confirm new password/), 'the password from now on');
  await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
  const box = screen.getByRole('dialog', { name: 'Change your password' });
  await userEvent.type(within(box).getByLabelText(/^Journal password/), 'the one I have');
  await userEvent.click(within(box).getByRole('button', { name: 'Change password' }));
}

describe('keep Wrenmi Journal open', () => {
  it('says what is happening, step by step, and asks for the app to stay open', async () => {
    const { transport, release } = holdingKeys(fakeBackend());
    await changePassword(transport);

    const modal = await screen.findByRole('alertdialog', { name: 'Changing your password' });
    await waitFor(() =>
      expect(within(modal).getByRole('progressbar').getAttribute('aria-valuetext')).toMatch(
        /^Step 2 of 3: Re-encrypting your journal with new keys/,
      ),
    );
    const steps = within(modal).getAllByRole('listitem');
    expect(steps.map((step) => step.className)).toEqual(['done', 'now', 'later']);
    expect(within(modal).getByText('Keep Wrenmi Journal open until this finishes.')).toBeTruthy();
    expect(within(modal).getByText(/finishes or undoes the change the next time you unlock/)).toBeTruthy();
    expect(within(modal).queryByRole('button')).toBeNull();

    release();
    await screen.findByRole('button', { name: 'Open' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('goes away without a trace when the password is refused at the first step', async () => {
    const backend = fakeBackend();
    backend.failNext('POST', '/vault/password');
    await changePassword(backend);
    await screen.findByText(/could not be changed/);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Password & locking', level: 2 })).toBeTruthy();
  });
});

describe('how a password change ends', () => {
  it('lands on the unlock screen with a green notice, and no line under the field', async () => {
    await changePassword(fakeBackend());
    const title = await screen.findByText('Password updated');
    const toast = title.closest('.toast') as HTMLElement;
    expect(toast.classList.contains('good')).toBe(true);
    expect(toast.textContent).not.toMatch(/somebody took|no longer opens/i);
    expect(document.querySelector('main.door p.notice, main.door p.failed')).toBeNull();
  });

  it('is red when the keys could not be replaced, and stays until it is closed', async () => {
    await changePassword(fakeBackend({ rotate: 'error' }));
    const title = await screen.findByText('Password updated, but the keys were not replaced');
    const toast = title.closest('.toast') as HTMLElement;
    expect(toast.classList.contains('bad')).toBe(true);

    await userEvent.click(within(toast).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Password updated, but the keys were not replaced')).toBeNull();
  });
});
