// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { NEEDS_KEY_PIN, PasswordConfirm, refusalOf } from './PasswordConfirm.js';
import { ApiCallError } from './transport.js';

afterEach(cleanup);

describe("the password modal and a key's PIN", () => {
  it('asks no PIN until told to, then keeps the password and runs the act again with both', async () => {
    const calls: [string, string | undefined][] = [];
    render(
      <PasswordConfirm
        title="Save a copy"
        lead={<p>Confirm to continue.</p>}
        confirmLabel="Save"
        busyLabel="Saving…"
        onConfirm={(password, keyPin) => {
          calls.push([password, keyPin]);
          return Promise.resolve(calls.length === 1 ? NEEDS_KEY_PIN : null);
        }}
        onCancel={() => undefined}
      />,
    );
    expect(screen.queryByLabelText(/^Key PIN/)).toBeNull();
    await userEvent.type(screen.getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    const pin = await screen.findByLabelText(/^Key PIN/);
    expect((screen.getByLabelText(/^Journal password/) as HTMLInputElement).value).toBe('mine');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(pin, '135790');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(calls).toEqual([
      ['mine', undefined],
      ['mine', '135790'],
    ]);
  });

  it('says a refused PIN under the PIN, marks only that field, and keeps the password', async () => {
    let tries = 0;
    render(
      <PasswordConfirm
        title="Reset this journal"
        lead={<p>Confirm to continue.</p>}
        confirmLabel="Reset"
        busyLabel="Resetting…"
        onConfirm={() => {
          tries += 1;
          return Promise.resolve(tries === 1 ? NEEDS_KEY_PIN : refusalOf(new ApiCallError(401, 'KEY_PIN_INVALID')));
        }}
        onCancel={() => undefined}
      />,
    );
    const password = screen.getByLabelText(/^Journal password/) as HTMLInputElement;
    await userEvent.type(password, 'mine');
    await userEvent.click(screen.getByRole('button', { name: 'Reset' }));
    const pin = (await screen.findByLabelText(/^Key PIN/)) as HTMLInputElement;
    await userEvent.type(pin, '0000');
    await userEvent.click(screen.getByRole('button', { name: 'Reset' }));

    const said = await screen.findByText('The key did not accept that PIN.');
    expect(pin.getAttribute('aria-invalid')).toBe('true');
    expect(password.getAttribute('aria-invalid')).toBe('false');
    expect(password.value).toBe('mine');
    expect(pin.value).toBe('');
    expect(pin.closest('label')!.nextElementSibling).toBe(said.closest('p'));
  });

  it('says a wrong password under the password, and empties only that field', async () => {
    render(
      <PasswordConfirm
        title="Save a copy"
        lead={<p>Confirm to continue.</p>}
        confirmLabel="Save"
        busyLabel="Saving…"
        onConfirm={() => Promise.resolve(refusalOf(new ApiCallError(401, 'INVALID_CREDENTIALS')))}
        onCancel={() => undefined}
      />,
    );
    const password = screen.getByLabelText(/^Journal password/) as HTMLInputElement;
    await userEvent.type(password, 'not it');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const said = await screen.findByText(/did not open this journal/);
    expect(password.getAttribute('aria-invalid')).toBe('true');
    expect(password.value).toBe('');
    expect(password.closest('label')!.nextElementSibling).toBe(said.closest('p'));
  });
});
