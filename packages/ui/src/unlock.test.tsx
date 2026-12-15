// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

async function atUnlock(backend: FakeBackend) {
  render(<App transport={backend} />);
  await screen.findByRole('button', { name: 'Open' });
}

async function attempt(password = 'a passphrase') {
  await userEvent.type(screen.getByLabelText('Container'), '/somewhere/a-file');
  await userEvent.type(screen.getByLabelText('Password'), password);
  await userEvent.click(screen.getByRole('button', { name: 'Open' }));
}

describe('the door', () => {
  it('is one centred column, and not the wizard-shaped shell it used to be', async () => {
    await atUnlock(fakeBackend({ unlocked: false }));
    expect(document.querySelector('.setup-screen')).toBeNull();
    expect(document.querySelector('.timeline')).toBeNull();
    expect(document.querySelector('.door')).not.toBeNull();
  });

  it('makes a claim about where the data is, and none about what an attacker cannot do', async () => {
    await atUnlock(fakeBackend({ unlocked: false }));
    const said = (document.body.textContent ?? '').replace('Secure Digital Journal', '');
    for (const claim of [
      /unbreakable/i,
      /uncrackable/i,
      /\bsecure\b/i,
      /military/i,
      /nobody can/i,
      /impossible/i,
      /guarantee/i,
    ]) {
      expect(said, String(claim)).not.toMatch(claim);
    }
  });

  it('reports no status at all, only the name and build', async () => {
    await atUnlock(fakeBackend({ unlocked: false }));
    const foot = document.querySelector('.app-foot');
    expect(foot?.textContent).toBe('Wrenmi Journal');
    expect(document.body.textContent ?? '').not.toMatch(/Nothing is open/);
  });
});

describe('what it asks for', () => {
  it('will not open until it has both a file and a password', async () => {
    await atUnlock(fakeBackend({ unlocked: false }));
    const open = screen.getByRole('button', { name: 'Open' });
    expect(open).toHaveProperty('disabled', true);

    await userEvent.type(screen.getByLabelText('Container'), '/somewhere/a-file');
    expect(open).toHaveProperty('disabled', true);

    await userEvent.type(screen.getByLabelText('Password'), 'x');
    expect(open).toHaveProperty('disabled', false);
  });

  it('offers a security key as one unticked choice, the same on every door, and never asks for one', async () => {
    for (const backend of [fakeBackend({ unlocked: false }), fakeBackend({ unlocked: false, securityKey: { pinSet: true } })]) {
      await atUnlock(backend);
      await userEvent.type(screen.getByLabelText('Container'), '/somewhere/a-file');
      const choice = screen.getByRole('checkbox', { name: 'Use a security key' }) as HTMLInputElement;
      expect(choice.checked).toBe(false);
      const said = (document.body.textContent ?? '').replace('Use a security key', '');
      expect(said).not.toMatch(/token|security key|yubi|touch|insert|plug/i);
      cleanup();
    }
  });

  it('offers no recents, no favourites and no list of containers', async () => {
    await atUnlock(fakeBackend({ unlocked: false }));
    const said = document.body.textContent ?? '';
    expect(said).not.toMatch(/recent|last opened|remember(ed)? (this )?(container|journal)/i);
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('says nothing about how many journals the file holds', async () => {
    await atUnlock(fakeBackend({ unlocked: false }));
    expect(document.body.textContent ?? '').not.toMatch(/\d+ journals?/);
  });

  it('asks for a password only once there is a file for it to belong to', async () => {
    (globalThis as { wrenmi?: unknown }).wrenmi = {
      chooseContainer: () => Promise.resolve('/home/someone/private/notes-2019'),
      request: () => Promise.resolve({ status: 200, body: { status: 'locked' } }),
    };
    render(<App transport={fakeBackend({ unlocked: false })} />);
    await screen.findByRole('button', { name: /^Open an existing Journal Vault/ });
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: /^Open an existing Journal Vault/ }));

    await screen.findByText('notes-2019');
    expect(document.body.textContent ?? '').not.toMatch(/home\/someone\/private/);
    expect(screen.getByLabelText('Password')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Choose a different file' }));
    await screen.findByRole('button', { name: /^Open an existing Journal Vault/ });
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('picks again from the chosen file itself, and keeps it when the dialog is dismissed', async () => {
    const answers: (string | null)[] = ['/home/someone/private/notes-2019', null, '/home/someone/private/other'];
    (globalThis as { wrenmi?: unknown }).wrenmi = {
      chooseContainer: () => Promise.resolve(answers.shift() ?? null),
      request: () => Promise.resolve({ status: 200, body: { status: 'locked' } }),
    };
    render(<App transport={fakeBackend({ unlocked: false })} />);
    await userEvent.click(await screen.findByRole('button', { name: /^Open an existing Journal Vault/ }));
    const card = await screen.findByRole('button', { name: 'notes-2019' });

    await userEvent.click(card);
    await screen.findByRole('button', { name: 'notes-2019' });
    expect(screen.getByLabelText('Password')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'notes-2019' }));
    await screen.findByRole('button', { name: 'other' });
    expect(screen.queryByText('notes-2019')).toBeNull();
    expect(document.body.textContent ?? '').not.toMatch(/home\/someone\/private/);
  });
});

describe('the wait', () => {

  it('looks identical on the way to a failure as on the way to a journal', async () => {
    const succeeding = fakeBackend({ unlocked: false, holdUnlock: true });
    await atUnlock(succeeding);
    await attempt();
    const onSuccess = (await screen.findByRole('status')).innerHTML;
    succeeding.finishUnlock();

    cleanup();

    const failing = fakeBackend({ unlocked: false, holdUnlock: true, failUnlock: true });
    await atUnlock(failing);
    await attempt('the wrong one');
    const onFailure = (await screen.findByRole('status')).innerHTML;
    failing.finishUnlock();

    expect(onFailure).toBe(onSuccess);
  });

  it('disables what it is waiting on, so a second attempt cannot start mid-derivation', async () => {
    const backend = fakeBackend({ unlocked: false, holdUnlock: true });
    await atUnlock(backend);
    await attempt();
    await screen.findByRole('status');
    expect(screen.getByRole('button', { name: 'Opening…' })).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Password')).toHaveProperty('disabled', true);
    backend.finishUnlock();
  });
});

describe('failing', () => {
  it('gives one message, and it describes nothing', async () => {
    await atUnlock(fakeBackend({ unlocked: false, failUnlock: true }));
    await attempt('the wrong one');

    const said = await screen.findByRole('alert');
    expect(said.textContent).toBe('Did not open.');
    const page = document.body.textContent ?? '';
    for (const tell of [
      /wrong password/i,
      /incorrect/i,
      /no such/i,
      /not a container/i,
      /corrupt/i,
      /truncat/i,
      /try again/i,
    ]) {
      expect(page, String(tell)).not.toMatch(tell);
    }
  });

  it('says a journal a newer version changed needs that version, which only the right password reaches', async () => {
    await atUnlock(fakeBackend({ unlocked: false, newerJournal: true }));
    await attempt();
    const said = await screen.findByRole('alert');
    expect(said.textContent).toBe('This journal was changed by a newer version of Wrenmi Journal. Update Wrenmi Journal to open it.');
  });

  it('keeps the screen usable, so a typo costs a retype and nothing else', async () => {
    await atUnlock(fakeBackend({ unlocked: false, failUnlock: true }));
    await attempt('the wrong one');
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Open' })).toHaveProperty('disabled', false);
  });
});

describe('leaving', () => {
  it('offers a way to make a container, phrased as a file rather than as a first run', async () => {
    await atUnlock(fakeBackend({ unlocked: false }));
    expect(screen.getByRole('button', { name: 'Create a new container…' })).toBeTruthy();
    expect(document.body.textContent ?? '').not.toMatch(/get started|welcome|first time/i);
  });

  it('does not offer to open a backup archive, which has no journal to go into', async () => {
    await atUnlock(fakeBackend({ unlocked: false }));
    expect(document.body.textContent ?? '').not.toMatch(/archive|import|bring another/i);
  });
});

describe('a security key at the door, chosen and never offered', () => {
  const keyDialog = () => screen.findByRole('dialog', { name: 'Open with your security key' });

  it('offers the same choice on every door, and without it consults no key', async () => {
    const backend = fakeBackend({ unlocked: false, securityKey: { pinSet: true } });
    await atUnlock(backend);
    const choice = screen.getByRole('checkbox', { name: 'Use a security key' }) as HTMLInputElement;
    expect(choice.checked).toBe(false);
    await attempt('the password');
    await screen.findByRole('button', { name: 'Lock' });
    expect(backend.bodyOf('POST', '/vault/unlock')).not.toHaveProperty('useKey');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('walks through the key: found, its PIN, then opens, sending the key only when chosen', async () => {
    const backend = fakeBackend({ unlocked: false, securityKey: { pinSet: true } });
    await atUnlock(backend);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use a security key' }));
    await attempt('the password');
    const box = await keyDialog();
    await within(box).findByRole('heading', { name: 'Security key found' });
    const go = within(box).getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await userEvent.type(within(box).getByLabelText(/^Key PIN/), '135790');
    await userEvent.click(go);
    await screen.findByRole('button', { name: 'Lock' });
    expect(backend.bodyOf('POST', '/vault/unlock')).toEqual({
      path: '/somewhere/a-file',
      password: 'the password',
      useKey: true,
      keyPin: '135790',
    });
  });

  it('goes straight to the touch on a key that has no PIN', async () => {
    const backend = fakeBackend({ unlocked: false, securityKey: {} });
    await atUnlock(backend);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use a security key' }));
    await attempt('the password');
    await keyDialog();
    await screen.findByRole('button', { name: 'Lock' });
    expect(backend.bodyOf('POST', '/vault/unlock')).toEqual({ path: expect.any(String), password: 'the password', useKey: true });
  });

  it('lets a key that leaves its PIN to the app open with a touch alone, its PIN optional', async () => {
    const backend = fakeBackend({ unlocked: false, securityKey: { pinSet: true, canSkipPin: true } });
    await atUnlock(backend);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use a security key' }));
    await attempt('the password');
    const box = await keyDialog();
    await within(box).findByLabelText(/^Key PIN/);
    expect(within(box).queryByRole('checkbox')).toBeNull();
    await userEvent.click(within(box).getByRole('button', { name: 'Continue' }));
    await screen.findByRole('button', { name: 'Lock' });
    expect(backend.bodyOf('POST', '/vault/unlock')).toEqual({ path: expect.any(String), password: 'the password', useKey: true });
  });

  it('sends a PIN typed on a key that leaves it to the app', async () => {
    const backend = fakeBackend({ unlocked: false, securityKey: { pinSet: true, canSkipPin: true } });
    await atUnlock(backend);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use a security key' }));
    await attempt('the password');
    const box = await keyDialog();
    const go = within(box).getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    await userEvent.type(await within(box).findByLabelText(/^Key PIN/), '13');
    expect(go.disabled).toBe(true);
    await userEvent.type(within(box).getByLabelText(/^Key PIN/), '5790');
    await userEvent.click(go);
    await screen.findByRole('button', { name: 'Lock' });
    expect(backend.bodyOf('POST', '/vault/unlock')).toEqual({ path: expect.any(String), password: 'the password', useKey: true, keyPin: '135790' });
  });

  it('ticks only once the journal has opened, then shows it', async () => {
    const backend = fakeBackend({ unlocked: false, securityKey: {} });
    await atUnlock(backend);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use a security key' }));
    await attempt('the password');
    const box = await keyDialog();
    await within(box).findByRole('heading', { name: 'Opening your journal…' });
    expect((within(box).getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true);
    await screen.findByRole('button', { name: 'Lock' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('notices a key plugged in while it waits', async () => {
    const options: { unlocked: boolean; securityKey?: { pinSet: boolean } } = { unlocked: false };
    const backend = fakeBackend(options);
    await atUnlock(backend);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use a security key' }));
    await attempt('the password');
    const box = await keyDialog();
    await within(box).findByRole('heading', { name: 'Connect your security key' });
    options.securityKey = { pinSet: true };
    await within(box).findByRole('heading', { name: 'Security key found' }, { timeout: 4000 });
  });

  it('says how to try with the PIN after a touch alone did not open, the same whatever the reason', async () => {
    const backend = fakeBackend({ unlocked: false, securityKey: { pinSet: true, canSkipPin: true }, failUnlock: true });
    await atUnlock(backend);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use a security key' }));
    await attempt('the password');
    await userEvent.click(within(await keyDialog()).getByRole('button', { name: 'Continue' }));
    await screen.findByText(/^Did not open\. If your key opens it with its PIN, enter the PIN and try again/);
  });

  it('keeps the PIN required on a key that always asks for it', async () => {
    const backend = fakeBackend({ unlocked: false, securityKey: { pinSet: true, alwaysUv: true } });
    await atUnlock(backend);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use a security key' }));
    await attempt('the password');
    const box = await keyDialog();
    await within(box).findByLabelText(/^Key PIN/);
    expect((within(box).getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('says when no key is plugged in, and looks again', async () => {
    const backend = fakeBackend({ unlocked: false });
    await atUnlock(backend);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use a security key' }));
    await attempt('the password');
    const box = await keyDialog();
    await within(box).findByRole('heading', { name: 'Connect your security key' });
    const before = backend.countOf('GET', '/keys/present');
    await userEvent.click(within(box).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(backend.countOf('GET', '/keys/present')).toBeGreaterThan(before));
    expect(within(box).queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('stays with the key after a wrong PIN', async () => {
    const backend = fakeBackend({ unlocked: false, securityKey: { pinSet: true }, unlockKeyPin: '135790' });
    await atUnlock(backend);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use a security key' }));
    await attempt('the password');
    const box = await keyDialog();
    await userEvent.type(within(box).getByLabelText(/^Key PIN/), '000000');
    await userEvent.click(within(box).getByRole('button', { name: 'Continue' }));
    await within(box).findByRole('alert');
    within(box).getByLabelText(/^Key PIN/);
    expect(screen.getByRole('dialog', { name: 'Open with your security key' })).toBe(box);
  });

  it('closes on any other failure, and the door says its one sentence', async () => {
    const backend = fakeBackend({ unlocked: false, securityKey: {}, failUnlock: true });
    await atUnlock(backend);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use a security key' }));
    await attempt('the password');
    await screen.findByText('Did not open.');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('recovery words at the door', () => {
  it('opens with the words in place of the password, and asks for a new password before the journal', async () => {
    const backend = fakeBackend({ unlocked: false });
    await atUnlock(backend);
    await userEvent.type(screen.getByLabelText('Container'), '/somewhere/a-file');
    await userEvent.click(screen.getByRole('button', { name: /Use your recovery words/ }));
    expect(screen.queryByLabelText('Password')).toBeNull();
    await userEvent.type(screen.getByLabelText('Recovery words'), '  one two\nthree  ');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));

    await screen.findByRole('heading', { name: 'Choose a new password' });
    expect(backend.bodyOf('POST', '/vault/unlock')).toEqual({ path: '/somewhere/a-file', recoveryWords: 'one two three' });
    expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull();
    const set = screen.getByRole('button', { name: 'Set new password' }) as HTMLButtonElement;
    await userEvent.type(screen.getByLabelText('New password'), 'a fresh one');
    expect(set.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText('Confirm new password'), 'a fresh one');
    await userEvent.click(set);
    await screen.findByRole('heading', { name: 'New recovery words?' });
    expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Keep the ones I have' }));
    await screen.findByRole('button', { name: 'Lock' });
    expect(backend.bodyOf('POST', '/vault/recovery/password')).toEqual({ newPassword: 'a fresh one' });
    expect((backend.calls as { path: string }[]).some((c) => c.path === '/vault/recovery')).toBe(false);
  });

  it('makes new words after a recovery with the new password, shows them, then hands the journal over', async () => {
    const backend = fakeBackend({ unlocked: false });
    await atUnlock(backend);
    await userEvent.type(screen.getByLabelText('Container'), '/somewhere/a-file');
    await userEvent.click(screen.getByRole('button', { name: /Use your recovery words/ }));
    await userEvent.type(screen.getByLabelText('Recovery words'), 'one two three');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByRole('heading', { name: 'Choose a new password' });
    await userEvent.type(screen.getByLabelText('New password'), 'a fresh one');
    await userEvent.type(screen.getByLabelText('Confirm new password'), 'a fresh one');
    await userEvent.click(screen.getByRole('button', { name: 'Set new password' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Make new recovery words' }));

    let shown = await screen.findByRole('dialog', { name: 'Your recovery words' });
    await userEvent.click(within(shown).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Make new recovery words' }));
    shown = await screen.findByRole('dialog', { name: 'Your recovery words' });
    expect((backend.calls as { path: string }[]).some((c) => c.path === '/vault/recovery')).toBe(false);
    await userEvent.click(within(shown).getByRole('button', { name: 'Next' }));
    for (const field of within(shown).getAllByRole('textbox')) {
      const n = /Word (\d+)/.exec(field.closest('label')!.textContent!)![1]!;
      await userEvent.type(field, `word${n}`);
    }
    await userEvent.click(within(shown).getByRole('button', { name: 'Done' }));
    await screen.findByRole('button', { name: 'Lock' });
    expect(backend.bodyOf('POST', '/vault/recovery')).toEqual({ password: 'a fresh one', fromDraft: true });
  });

  it('offers the words on every door, whatever the file, and after a try that did not open, in that line', async () => {
    await atUnlock(fakeBackend({ unlocked: false, failUnlock: true }));
    await userEvent.type(screen.getByLabelText('Container'), '/anything');
    expect(screen.getAllByRole('button', { name: /Use your recovery words/ })).toHaveLength(1);
    await userEvent.type(screen.getByLabelText('Password'), 'not it');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const said = await screen.findByRole('alert');
    expect(said.textContent).toBe('Did not open.');
    const offers = screen.getAllByRole('button', { name: /Use your recovery words/ });
    expect(offers).toHaveLength(1);
    expect(offers[0]!.parentElement).toBe(said.parentElement);
  });

  it('keeps the offer under Open for a journal a newer version changed, which the right password found', async () => {
    await atUnlock(fakeBackend({ unlocked: false, newerJournal: true }));
    await attempt();
    const said = await screen.findByRole('alert');
    expect(said.parentElement!.querySelector('.recovery-offer')).toBeNull();
    expect(screen.getAllByRole('button', { name: /Use your recovery words/ })).toHaveLength(1);
  });
});
