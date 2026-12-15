// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { PasswordInput } from './PasswordInput.js';

afterEach(cleanup);

function Field() {
  return (
    <label>
      Journal password
      <PasswordInput defaultValue="a secret" />
    </label>
  );
}

describe('a password field with an eye', () => {
  it('starts hidden, shows on the eye, and hides on it again', async () => {
    render(<Field />);
    const field = screen.getByLabelText('Journal password') as HTMLInputElement;
    expect(field.type).toBe('password');

    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(field.type).toBe('text');
    const eye = screen.getByRole('button', { name: 'Hide password' });
    expect(eye.getAttribute('aria-pressed')).toBe('true');

    await userEvent.click(eye);
    expect(field.type).toBe('password');
  });

  it('is never spellchecked or autocorrected, shown or hidden', async () => {
    render(<Field />);
    const field = screen.getByLabelText('Journal password') as HTMLInputElement;
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(field.getAttribute('spellcheck')).toBe('false');
    expect(field.getAttribute('autocorrect')).toBe('off');
    expect(field.getAttribute('autocapitalize')).toBe('off');
  });

  it('opens hidden again, and does not submit the form it is in', async () => {
    let sent = 0;
    const { unmount } = render(
      <form onSubmit={(e) => { e.preventDefault(); sent += 1; }}>
        <Field />
      </form>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(sent).toBe(0);
    unmount();
    render(<Field />);
    expect((screen.getByLabelText('Journal password') as HTMLInputElement).type).toBe('password');
  });
});
