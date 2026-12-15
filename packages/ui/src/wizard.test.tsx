// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';

afterEach(cleanup);

type User = ReturnType<typeof userEvent.setup>;

const PASSWORD = 'the only password here';

async function openCreation(
  options: Parameters<typeof fakeBackend>[0] = {},
): Promise<{ backend: FakeBackend; user: User }> {
  const backend = fakeBackend({ unlocked: false, ...options });
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await user.click(await screen.findByRole('button', { name: /create a new container/i }));
  await screen.findByRole('heading', { name: /Create Journal Vault/ });
  return { backend, user };
}

const onwards = () => screen.getByRole('button', { name: /^Continue$/ });

const showAll = () => screen.getByRole('button', { name: /^Show( all)?$/ });

const written = () => screen.getByRole('checkbox', { name: /saved (this password|these passwords) somewhere safe/i });

const settled = (words: string | RegExp): Promise<HTMLElement> =>
  screen.findByText(words, undefined, { timeout: 5000 });

async function nameIt(user: User, name = 'backup'): Promise<void> {
  if (screen.queryByPlaceholderText(/where to create it/i) === null) await user.click(onwards());
  await user.type(await screen.findByPlaceholderText(/where to create it/i), name);
  await settled('Ready to save');
}

const railSteps = () => screen.getByRole('list', { name: 'Steps' });

async function toReview(user: User, passwords: readonly string[] = [PASSWORD]): Promise<void> {
  await nameIt(user);
  await user.click(onwards());
  for (let index = 1; index < passwords.length; index++) {
    await user.click(screen.getByRole('button', { name: /add another journal/i }));
  }
  const fields = screen.getAllByLabelText(/^password$/i);
  const confirms = screen.getAllByLabelText(/^confirm password$/i);
  for (const [index, password] of passwords.entries()) {
    await user.type(fields[index]!, password);
    await user.type(confirms[index]!, password);
  }
  await user.click(onwards());
  await screen.findByRole('heading', { name: 'Review' });
}

async function toPasswords(user: User, passwords: readonly string[] = [PASSWORD]): Promise<void> {
  await toReview(user, passwords);
  await user.click(onwards());
  await screen.findByRole('heading', { name: /^Save your passwords?$/ });
}

describe('the steps', () => {
  it('shows where you are in something irreversible, and how much is left', async () => {
    const { user } = await openCreation();
    const steps = screen.getByRole('list', { name: 'Steps' });
    expect(within(steps).getAllByRole('listitem')).toHaveLength(3);
    expect(
      within(steps).getAllByRole('listitem').find((li) => li.getAttribute('aria-current') === 'step')
        ?.textContent,
    ).toMatch(/Journal Vault/);

    await nameIt(user);
    await user.click(onwards());
    await waitFor(() =>
      expect(
        within(steps)
          .getAllByRole('listitem')
          .find((li) => li.getAttribute('aria-current') === 'step')?.textContent,
      ).toMatch(/Journals/),
    );
  });

  it('carries the steps in a bar across the top, not a rail down the side', async () => {
    await openCreation();
    const bar = document.querySelector('.shell-bar');
    expect(bar).not.toBeNull();
    expect(bar?.querySelector('.timeline')).not.toBeNull();
    expect(bar?.querySelector('.app-foot')).toBeNull();
    expect(document.querySelector('.setup-screen > .app-foot')).not.toBeNull();
  });

  it('asks nothing about a threat model, which has nowhere here to be kept', async () => {
    const { backend } = await openCreation();
    const said = document.body.textContent ?? '';
    expect(said).not.toMatch(/what you are protecting against/i);
    expect(said).not.toMatch(/threat model/i);
    expect(backend.countOf('PATCH', '/settings')).toBe(0);
  });

  it('asks the two things it needs in one step, a page each, size first', async () => {
    const { user } = await openCreation();
    expect(screen.getByRole('heading', { name: 'Choose a size' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Save location' })).toBeNull();
    await user.click(onwards());
    expect(await screen.findByRole('heading', { name: 'Save location' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Choose a size' })).toBeNull();
    expect(within(railSteps()).getAllByRole('listitem').find((li) => li.getAttribute('aria-current') === 'step')?.textContent).toMatch(/Journal Vault/);
  });

  it('offers the pages of a step as pills: back to one already passed, never forward', async () => {
    const { user } = await openCreation();
    const parts = () => screen.getByRole('list', { name: /Parts of/ });
    expect(within(parts()).queryAllByRole('button')).toHaveLength(0);
    await nameIt(user);
    await user.click(within(parts()).getByRole('button', { name: '1.1 Choose size' }));
    await screen.findByRole('heading', { name: 'Choose a size' });
    expect(within(parts()).queryAllByRole('button')).toHaveLength(0);
  });

  it('goes back without losing what was typed', async () => {
    const { user } = await openCreation();
    await nameIt(user);
    await user.click(onwards());
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(
      (screen.getByPlaceholderText(/where to create it/i) as HTMLInputElement).value,
    ).toBe('backup');
  });

  it('will not go on from the container step without a file', async () => {
    const { user } = await openCreation();
    expect((onwards() as HTMLButtonElement).disabled).toBe(false);
    await user.click(onwards());
    await screen.findByPlaceholderText(/where to create it/i);
    expect((onwards() as HTMLButtonElement).disabled).toBe(true);
    await nameIt(user);
    expect((onwards() as HTMLButtonElement).disabled).toBe(false);
  });

  it('goes back to any step already visited, in one press', async () => {
    const { user } = await openCreation();
    await toReview(user);

    await user.click(within(railSteps()).getByRole('button', { name: /Journal Vault/ }));
    await screen.findByRole('heading', { name: 'Create Journal Vault' });
    await user.click(onwards());
    expect(
      (screen.getByPlaceholderText(/where to create it/i) as HTMLInputElement).value,
    ).toBe('backup');
  });

  it('offers no step the user has not reached', async () => {
    await openCreation();
    const steps = within(railSteps()).getAllByRole('listitem');
    expect(within(railSteps()).queryAllByRole('button')).toHaveLength(0);
    expect(steps).toHaveLength(3);
  });

  it('offers no jump to the step already on screen', async () => {
    const { user } = await openCreation();
    await nameIt(user);
    await user.click(onwards());
    await screen.findByRole('heading', { name: 'Journals in this Journal Vault' });
    expect(within(railSteps()).queryByRole('button', { name: /Journals/ })).toBeNull();
    expect(within(railSteps()).getByRole('button', { name: /Journal Vault/ })).toBeDefined();
  });

  it('will not carry the user forward past a gate that no longer holds', async () => {
    const { user } = await openCreation();
    await toReview(user);

    await user.click(within(railSteps()).getByRole('button', { name: /Journal Vault/ }));
    await user.click(await screen.findByRole('button', { name: /^Continue$/ }));
    await user.clear(await screen.findByPlaceholderText(/where to create it/i));

    expect(within(railSteps()).queryByRole('button', { name: /Review/ })).toBeNull();
    expect(within(railSteps()).queryByRole('button', { name: /Journals/ })).toBeNull();
    expect((onwards() as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the place a container would go', () => {
  const type = async (user: User, name = 'backup'): Promise<void> => {
    if (screen.queryByPlaceholderText(/where to create it/i) === null) await user.click(onwards());
    await user.type(await screen.findByPlaceholderText(/where to create it/i), name);
  };

  it('says it is checking, and will not go on while it is', async () => {
    const { user } = await openCreation();
    await type(user);
    expect(screen.getByText('Checking this place')).toBeTruthy();
    expect((onwards() as HTMLButtonElement).disabled).toBe(true);
    await settled('Ready to save');
    expect((onwards() as HTMLButtonElement).disabled).toBe(false);
  });

  describe("the card's edge", () => {
    const card = (): Element => document.querySelector('.destination')!;

    it('turns green once the place is checked and works, and not before', async () => {
      const { user } = await openCreation();
      await type(user);
      expect(card().classList.contains('verified')).toBe(false);
      await settled('Ready to save');
      expect(card().classList.contains('verified')).toBe(true);
      expect(card().classList.contains('bad')).toBe(false);
    });

    it('turns red when the place cannot be used', async () => {
      const { user } = await openCreation({ destination: 'exists' });
      await type(user);
      await settled('Cannot save here');
      expect(card().classList.contains('bad')).toBe(true);
      expect(card().classList.contains('verified')).toBe(false);
    });
  });

  it('says a name is taken without saying what the file is', async () => {
    const { user } = await openCreation({ destination: 'exists' });
    await type(user);
    await settled('Cannot save here');
    const detail = await settled(/already exists in this location/i);
    expect(detail.textContent).not.toMatch(/container|journal|wrenmi/i);
    expect((onwards() as HTMLButtonElement).disabled).toBe(true);
  });

  it('names the size the disk is short of, rather than saying only that it is full', async () => {
    const { user } = await openCreation({ destination: 'no-room' });
    await type(user);
    await settled('Cannot save here');
    const detail = await settled(/not enough free disk space/i);
    expect(detail.textContent).toMatch(/\d/);
    expect((onwards() as HTMLButtonElement).disabled).toBe(true);
  });

  it('refuses a drive that cannot hold a file this large', async () => {
    const { user } = await openCreation({ destination: 'too-large' });
    await type(user);
    await settled('Cannot save here');
    expect((onwards() as HTMLButtonElement).disabled).toBe(true);
  });

  it('refuses a folder it cannot write to', async () => {
    const { user } = await openCreation({ destination: 'unwritable' });
    await type(user);
    await settled(/cannot be written to/i);
    expect((onwards() as HTMLButtonElement).disabled).toBe(true);
  });

  it('carries on where the disk would not say how much room it has', async () => {
    const { user } = await openCreation({ destination: 'no-free-space-figure' });
    await type(user);
    await settled('Ready to save');
    expect(document.body.textContent ?? '').toMatch(/did not report/i);
    expect((onwards() as HTMLButtonElement).disabled).toBe(false);
  });

  it('does not block the user when the check itself fails', async () => {
    const { backend, user } = await openCreation();
    backend.failNext('POST', '/vault/destination-check');
    await type(user);
    await settled('Not checked');
    expect((onwards() as HTMLButtonElement).disabled).toBe(false);
  });

  it('asks again when the size changes, not only when the place does', async () => {
    const { backend, user } = await openCreation();
    await type(user);
    await settled('Ready to save');
    const asked = backend.countOf('POST', '/vault/destination-check');

    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('radio', { name: /^simple/i }));
    await waitFor(
      () => expect(backend.countOf('POST', '/vault/destination-check')).toBeGreaterThan(asked),
      { timeout: 5000 },
    );

    const again = backend.countOf('POST', '/vault/destination-check');
    fireEvent.change(screen.getByRole('slider', { name: /journal vault size/i }), { target: { value: '12' } });
    await waitFor(
      () => expect(backend.countOf('POST', '/vault/destination-check')).toBeGreaterThan(again),
      { timeout: 5000 },
    );
  });

  it('shows no card at all before a place is chosen', async () => {
    await openCreation();
    expect(screen.queryByText('Ready to save')).toBeNull();
    expect(screen.queryByText('Cannot save here')).toBeNull();
  });
});

describe('choosing where it goes, through a host dialog', () => {
  const PICKED = '/home/someone/Documents/v22container';

  afterEach(() => {
    delete (globalThis as { wrenmi?: unknown }).wrenmi;
  });

  const withDialog = (returns: string | null = PICKED): void => {
    (globalThis as { wrenmi?: unknown }).wrenmi = {
      chooseNewContainer: () => Promise.resolve(returns),
    };
  };

  it('shows the whole path, not only the file name', async () => {
    withDialog();
    const { user } = await openCreation();
    await user.click(onwards());
    await user.click(screen.getByRole('button', { name: /^Select save location…$/ }));
    const shown = await screen.findByTitle(PICKED, undefined, { timeout: 5000 });
    expect(shown.textContent).toBe(PICKED);
    expect(shown.querySelector('.chosen-name')?.textContent).toBe('v22container');
  });

  it('never says ready for a place it has not looked at yet', async () => {
    withDialog();
    const { user } = await openCreation();

    const seen: string[] = [];
    const note = (): void => {
      const status = document.querySelector('.destination-status')?.textContent?.trim();
      if (status !== undefined && status !== '' && status !== seen[seen.length - 1]) {
        seen.push(status);
      }
    };
    const watcher = new MutationObserver(note);
    watcher.observe(document.body, { childList: true, subtree: true, characterData: true });

    await user.click(onwards());
    await user.click(screen.getByRole('button', { name: /^Select save location…$/ }));
    await settled('Ready to save');
    note();
    watcher.disconnect();

    expect(seen[0]).toBe('Checking this place');
    expect(seen).toEqual(['Checking this place', 'Ready to save']);
  });

  it('checks the place the dialog returned, and reports on it', async () => {
    withDialog();
    const { backend, user } = await openCreation();
    await user.click(onwards());
    await user.click(screen.getByRole('button', { name: /^Select save location…$/ }));
    await settled('Ready to save');
    expect(backend.bodyOf('POST', '/vault/destination-check')).toMatchObject({ path: PICKED });
  });

  it('changes nothing when the dialog is dismissed', async () => {
    withDialog(null);
    const { backend, user } = await openCreation();
    await user.click(onwards());
    await user.click(screen.getByRole('button', { name: /^Select save location…$/ }));
    expect(screen.getByText('Required to continue')).toBeTruthy();
    expect(backend.countOf('POST', '/vault/destination-check')).toBe(0);
    expect((onwards() as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the journals step', () => {
  it('draws every journal as a card, named by its place in the list and nothing else', async () => {
    const { user } = await openCreation();
    await nameIt(user);
    await user.click(onwards());
    await screen.findByRole('heading', { name: 'Journals in this Journal Vault' });

    expect(document.querySelectorAll('fieldset')).toHaveLength(1);
    expect(document.body.textContent ?? '').not.toMatch(/default|primary|main/i);

    await user.click(screen.getByRole('button', { name: /add another journal/i }));
    expect(document.querySelectorAll('fieldset')).toHaveLength(2);
  });

  it('lets any journal but the first be removed, so one always remains', async () => {
    const { user } = await openCreation();
    await nameIt(user);
    await user.click(onwards());
    await screen.findByRole('heading', { name: 'Journals in this Journal Vault' });
    const removers = () => screen.queryAllByRole('button', { name: /remove journal/i });
    expect(removers()).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: /add another journal/i }));
    await user.click(screen.getByRole('button', { name: /add another journal/i }));
    expect(removers()).toHaveLength(2);
    const [first] = document.querySelectorAll('fieldset');
    expect(first!.querySelector('button.remove-journal')).toBeNull();

    await user.click(removers()[0]!);
    expect(document.querySelectorAll('fieldset')).toHaveLength(2);
  });

  describe('the password strength meter', () => {
    const atJournals = async (): Promise<User> => {
      const { user } = await openCreation();
      await nameIt(user);
      await user.click(onwards());
      await screen.findByRole('heading', { name: 'Journals in this Journal Vault' });
      return user;
    };

    it('advises and never refuses, however weak the password is', async () => {
      const user = await atJournals();
      await user.type(screen.getByLabelText(/^password$/i), 'password');
      await user.type(screen.getByLabelText(/^confirm password$/i), 'password');
      await screen.findByText('Very weak');

      expect((onwards() as HTMLButtonElement).disabled).toBe(false);
      const said = document.body.textContent ?? '';
      expect(said).not.toMatch(/too weak|not strong enough|must contain|at least \d+ characters/i);
    });

    it('never sends the password, or anything derived from it, anywhere', async () => {
      const { backend, user } = await openCreation();
      await nameIt(user);
      await user.click(onwards());
      await user.type(await screen.findByLabelText(/^password$/i), 'password');
      await screen.findByText('Very weak');

      const before = backend.calls.length;
      await user.type(screen.getByLabelText(/^password$/i), 'more');
      await waitFor(() => expect(document.querySelector('.strength-time')).not.toBeNull());
      expect(backend.calls.length).toBe(before);
    });

    it('shows nothing at all before anything is typed', async () => {
      await atJournals();
      expect(document.querySelector('.strength')).toBeNull();
    });
  });
});

describe('the review page', () => {
  it('says what will be made, and what to know before it is', async () => {
    const { user } = await openCreation();
    await toReview(user);
    expect(document.body.textContent ?? '').not.toContain(PASSWORD);
    expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
    const note = screen.getAllByRole('note').find((n) => /Before you create it/.test(n.textContent ?? ''));
    expect(note?.textContent).toMatch(/cannot reset lost passwords/);
    expect(document.body.textContent ?? '').not.toMatch(/Pictures/);
  });

  it('lets every line be corrected by going back to the step that set it', async () => {
    const { user } = await openCreation();
    await toReview(user);
    await user.click(within(screen.getByText('File').closest('div')!).getByRole('button'));
    await screen.findByRole('heading', { name: 'Create Journal Vault' });
    expect(
      (screen.getByPlaceholderText(/where to create it/i) as HTMLInputElement).value,
    ).toBe('backup');
  });

  it('sends the size line back to the size page', async () => {
    const { user } = await openCreation();
    await toReview(user);
    await user.click(within(screen.getByText('Size').closest('div')!).getByRole('button'));
    await screen.findByRole('heading', { name: 'Choose a size' });
  });
});

describe('the passwords page, which is the only place a password is ever shown', () => {
  it('does not open with them on screen', async () => {
    const { user } = await openCreation();
    await toPasswords(user);
    expect(document.body.textContent ?? '').not.toContain(PASSWORD);
    expect(showAll()).toBeTruthy();
  });

  it('offers one reveal control for one journal, rather than two for one thing', async () => {
    const { user } = await openCreation();
    await toPasswords(user);
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show' })).toBeTruthy();
  });

  it('says each journal by name, with its password, recovery words and key, one to a line', async () => {
    const { user } = await openCreation();
    await toPasswords(user, [PASSWORD, 'the second journal password']);
    const rows = within(document.querySelector('.password-list')!).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    for (const [index, row] of rows.entries()) {
      expect(row.textContent).toMatch(new RegExp(`^Journal ${String(index + 1)}`));
      for (const term of ['Password', 'Recovery words', 'Security key']) expect(within(row).getByText(term)).toBeTruthy();
    }
    expect(document.body.textContent ?? '').not.toMatch(/hide (it|them) afterwards|format documentation shown next/i);
  });

  it('reveals one at a time, and all at once, when asked', async () => {
    const { user } = await openCreation();
    await toPasswords(user, [PASSWORD, 'the second journal password']);

    await user.click(screen.getByRole('button', { name: 'Show journal 1' }));
    expect(screen.getByRole('button', { name: 'Hide journal 1' }).textContent).toBe('Hide');
    expect(document.body.textContent ?? '').toContain(PASSWORD);
    expect(document.body.textContent ?? '').not.toContain('the second journal password');

    await user.click(screen.getByRole('button', { name: 'Show all' }));
    expect(document.body.textContent ?? '').toContain('the second journal password');

    await user.click(screen.getByRole('button', { name: 'Hide all' }));
    expect(document.body.textContent ?? '').not.toContain(PASSWORD);
  });

  it('forgets a reveal when the window loses focus', async () => {
    const { user } = await openCreation();
    await toPasswords(user);
    await user.click(showAll());
    expect(document.body.textContent ?? '').toContain(PASSWORD);

    window.dispatchEvent(new Event('blur'));
    await waitFor(() => expect(document.body.textContent ?? '').not.toContain(PASSWORD));
  });

  it('forgets a reveal on any navigation away from the step', async () => {
    const { user } = await openCreation();
    await toPasswords(user);
    await user.click(showAll());
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: /^Continue$/ }));
    await screen.findByRole('heading', { name: 'Save your password' });
    expect(document.body.textContent ?? '').not.toContain(PASSWORD);
  });

  it('offers no way to copy a password to the clipboard', async () => {
    const { user } = await openCreation();
    await toPasswords(user);
    await user.click(showAll());
    for (const button of screen.getAllByRole('button')) {
      expect(button.textContent ?? '').not.toMatch(/copy/i);
    }
  });

  it('will not create until the passwords are acknowledged as saved', async () => {
    const { backend, user } = await openCreation();
    await toPasswords(user);
    const create = () => screen.getByRole('button', { name: 'Create Journal Vault' });
    expect((create() as HTMLButtonElement).disabled).toBe(true);

    await user.click(written());
    expect((create() as HTMLButtonElement).disabled).toBe(false);
    expect((backend.calls as { method: string; path: string }[]).filter((c) => c.method === 'POST' && c.path === '/vault/create').length).toBe(0);
  });

  it('names the journals by position only, never by rank', async () => {
    const { user } = await openCreation();
    await toPasswords(user, [PASSWORD, 'the second journal password']);
    const said = document.body.textContent ?? '';
    expect(said).toMatch(/Journal 1/);
    expect(said).toMatch(/Journal 2/);
    for (const word of [/\bdecoy\b/i, /\breal\b/i, /\bprimary\b/i, /\bmain\b/i, /\bspare\b/i]) {
      expect(said, String(word)).not.toMatch(word);
    }
  });
});

describe('while it runs, and afterwards', () => {
  it('offers no cancel during the write, rather than a button that would lie', async () => {
    const { backend, user } = await openCreation({ holdCreation: true });
    backend.reportProgress({ phase: 'writing', fraction: 0.2, vaultCount: 1 });
    await toPasswords(user);
    await user.click(written());
    await user.click(screen.getByRole('button', { name: 'Create Journal Vault' }));

    await screen.findByRole('heading', { name: /Creating your Journal Vault/ });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    backend.finishCreation();
  });

  it('says what comes next rather than implying a journal was opened', async () => {
    const { user } = await openCreation();
    await toPasswords(user);
    await user.click(written());
    await user.click(screen.getByRole('button', { name: 'Create Journal Vault' }));
    await screen.findByRole('heading', { name: /Journal Vault created/i });

    expect(screen.getByRole('button', { name: 'Open Journal' })).toBeTruthy();
    expect(document.body.textContent ?? '').not.toMatch(/\b(?:is|was) (?:now )?open\b/i);
  });

  it('lands on the unlock screen with the new file already chosen', async () => {
    const { user } = await openCreation();
    await toPasswords(user);
    await user.click(written());
    await user.click(screen.getByRole('button', { name: 'Create Journal Vault' }));
    await screen.findByRole('heading', { name: /Journal Vault created/i });
    await user.click(screen.getByRole('button', { name: 'Open Journal' }));

    await screen.findByRole('button', { name: 'Open' });
    expect((screen.getByLabelText('Container') as HTMLInputElement).value).toBe('backup');
    await userEvent.type(screen.getByLabelText('Password'), 'x');
    expect((screen.getByRole('button', { name: 'Open' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
