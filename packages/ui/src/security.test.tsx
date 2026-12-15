// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { goTo, openSettings } from './test-nav.js';

afterEach(cleanup);

async function openPassword(backend: FakeBackend) {
  await openSettings(backend, 'Password & locking');
  await screen.findByRole('heading', { name: 'Password & locking', level: 2 });
}

async function onKeys() {
  if (screen.queryByRole('heading', { name: 'Re-encryption', level: 3 }) !== null) return;
  await goTo('Maintenance');
  await screen.findByRole('heading', { name: 'Re-encryption', level: 3 });
}

async function openAdvancedPage(backend: FakeBackend) {
  await openSettings(backend, 'Maintenance');
  await screen.findByRole('heading', { name: 'Reset or delete this journal' });
}

function dialog(name: string): HTMLElement {
  return screen.getByRole('dialog', { name });
}

async function type(label: RegExp, value: string, scope?: HTMLElement) {
  const field = scope === undefined ? await screen.findByLabelText(label) : within(scope).getByLabelText(label);
  await userEvent.type(field, value);
}

async function rotateWith(password: string) {
  await onKeys();
  await userEvent.click(await screen.findByRole('button', { name: 'Replace encryption keys…' }));
  await type(/^Journal password/, password, dialog('Replace encryption keys'));
  await userEvent.click(within(dialog('Replace encryption keys')).getByRole('button', { name: 'Replace keys' }));
}

describe('password and encryption', () => {
  it('leads with one card that does both, and offers only the key replacement apart, under Advanced', async () => {
    await openPassword(fakeBackend());
    await screen.findByRole('heading', { name: 'Password', level: 3 });
    expect(screen.queryByRole('button', { name: 'Replace encryption keys…' })).toBeNull();
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    await userEvent.click(within(rail).getByRole('button', { name: 'Advanced' }));
    expect(within(rail).getByRole('link', { name: 'Re-encryption' })).toBeTruthy();
    await onKeys();
    expect(screen.getByText('Changing your password replaces the encryption keys too.')).toBeTruthy();
    expect(screen.getByText('Only needed if replacing them did not finish when you changed your password.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Replace encryption keys…' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Change password only/ })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says, before rotating, that rotating alone locks nobody out, and what to use instead', async () => {
    await openPassword(fakeBackend());
    await onKeys();
    await userEvent.click(await screen.findByRole('button', { name: 'Replace encryption keys…' }));
    const box = dialog('Replace encryption keys');
    expect(within(box).getByText(/This alone does not lock anybody out/)).toBeTruthy();
    expect(within(box).getByText(/If somebody may know your password, use\s+instead/)).toBeTruthy();
    expect(within(box).getByText(/journal locks when this starts, even if the password is wrong/)).toBeTruthy();
    expect(within(box).getByLabelText(/^Journal password/)).toBeTruthy();
  });

  it('repeats it on the way out, where the user decides they are finished', async () => {
    await openPassword(fakeBackend());
    await rotateWith('the one I have');
    await screen.findByText(/if somebody may know that password, change it as well/i);
  });

  describe('changing your password: both, in the right order', () => {
    async function changeBoth(current: string, replacement = 'the password I want from now on') {
      await type(/^New password$/, replacement);
      await type(/^Confirm new password/, replacement);
      await userEvent.click(await screen.findByRole('button', { name: 'Change password' }));
      const box = dialog('Change your password');
      await type(/^Journal password/, current, box);
      await userEvent.click(within(box).getByRole('button', { name: 'Change password' }));
    }

    it('runs the password change first and the rotation second', async () => {
      const backend = fakeBackend();
      await openPassword(backend);
      await changeBoth('the one I have');

      await screen.findByText('Password updated');
      const paths = backend.calls
        .filter((c) => c.path === '/vault/password' || c.path === '/vault/rotate-key')
        .map((c) => c.path);
      expect(paths).toEqual(['/vault/password', '/vault/rotate-key']);
    });

    it('rotates with the new password, not the one that has just stopped working', async () => {
      const backend = fakeBackend();
      await openPassword(backend);
      await changeBoth('the one I have', 'the replacement');

      await screen.findByText('Password updated');
      expect(backend.bodyOf('POST', '/vault/rotate-key')).toEqual({ password: 'the replacement' });
    });

    it('says both halves when the password changed and the keys could not be replaced', async () => {
      const backend = fakeBackend({ rotate: 'no-headroom' });
      await openPassword(backend);
      await changeBoth('the one I have');

      const said = (await screen.findByText('Password changed')).closest('.toast') as HTMLElement;
      expect(said.classList.contains('warn')).toBe(true);
      expect(said.textContent).toMatch(/keys not replaced/i);
      expect(said.textContent).toMatch(/Maintenance/);
      await screen.findByRole('button', { name: 'Add New Journal Entry', hidden: true });
    });

    it('tidies up and replaces the keys in the same change when that makes room', async () => {
      const backend = fakeBackend({ rotate: 'room-after-tidy', usage: { reclaimableBytes: 4_000_000 } });
      await openPassword(backend);
      await changeBoth('the one I have');

      await screen.findByText('Password updated');
      const paths = backend.calls
        .filter((c) => ['/vault/password', '/vault/rotate-key', '/vault/compact'].includes(c.path))
        .map((c) => c.path);
      expect(paths).toEqual(['/vault/password', '/vault/rotate-key', '/vault/compact', '/vault/rotate-key']);
    });

    it('changes nothing, and attempts nothing else, when the current password is wrong', async () => {
      const backend = fakeBackend({ passwordChange: 'wrong' });
      await openPassword(backend);
      await changeBoth('not this journal’s');

      await within(dialog('Change your password')).findByText(/Nothing has been changed/);
      expect(screen.queryByText(/different journal|another vault|slot/i)).toBeNull();
      expect(backend.calls.some((c) => c.path === '/vault/rotate-key')).toBe(false);
    });

    it('will not send a new password that was typed differently twice', async () => {
      const backend = fakeBackend();
      await openPassword(backend);

      await type(/^New password$/, 'the one I want');
      await type(/^Confirm new password/, 'the one I typed');

      await screen.findByText(/do not match/i);
      const submit = await screen.findByRole('button', { name: 'Change password' });
      expect((submit as HTMLButtonElement).disabled).toBe(true);
      expect(backend.calls.some((c) => c.path === '/vault/password')).toBe(false);
    });
  });

  it('will not change the password until the new one has been typed twice (2026-10-19)', async () => {
    const backend = fakeBackend();
    await openPassword(backend);
    await type(/^New password$/, 'the one I want{Enter}');
    const submit = await screen.findByRole('button', { name: 'Change password' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    expect(backend.calls.some((c) => c.path === '/vault/password')).toBe(false);
    await type(/^Confirm new password/, 'the one I want');
    expect((submit as HTMLButtonElement).disabled).toBe(false);
  });

  it('says only "Password updated" when the password and keys both changed (2026-10-19)', async () => {
    await openPassword(fakeBackend());
    await type(/^New password$/, 'the replacement');
    await type(/^Confirm new password/, 'the replacement');
    await userEvent.click(await screen.findByRole('button', { name: 'Change password' }));
    const box = dialog('Change your password');
    await type(/^Journal password/, 'the one I have', box);
    await userEvent.click(within(box).getByRole('button', { name: 'Change password' }));
    await screen.findByText('Password updated');
    expect(screen.queryByText(/somebody took|no longer opens anything/i)).toBeNull();
  });

  it('closes the confirmation without doing anything when cancelled', async () => {
    const backend = fakeBackend();
    await openPassword(backend);
    await onKeys();
    await userEvent.click(await screen.findByRole('button', { name: 'Replace encryption keys…' }));
    await userEvent.click(within(dialog('Replace encryption keys')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(backend.calls.some((c) => c.path === '/vault/rotate-key')).toBe(false);
  });

  it('rotates the keys, and lands on the password screen saying the password did not change', async () => {
    await openPassword(fakeBackend());
    await rotateWith('the one I have');
    await screen.findByText('Encryption keys replaced');
    await screen.findByText(/Unlock it with the same password/);
  });

  it('keeps the user in their journal when the rotation is refused for room, after trying a tidy-up', async () => {
    const backend = fakeBackend({ rotate: 'no-headroom' });
    await openPassword(backend);
    await rotateWith('the one I have');

    await screen.findByText(/Not enough spare room to replace the keys, even after tidying up/);
    await screen.findByRole('button', { name: 'Add New Journal Entry', hidden: true });
    expect(backend.calls.filter((c) => c.path === '/vault/compact')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Tidy up/ })).toBeNull();
  });

  it('tidies up and tries once more when that makes room for the keys', async () => {
    const backend = fakeBackend({ rotate: 'room-after-tidy', usage: { reclaimableBytes: 4_000_000 } });
    await openPassword(backend);
    await rotateWith('the one I have');

    await screen.findByText('Encryption keys replaced');
    const paths = backend.calls.filter((c) => c.path === '/vault/rotate-key' || c.path === '/vault/compact').map((c) => c.path);
    expect(paths).toEqual(['/vault/rotate-key', '/vault/compact', '/vault/rotate-key']);
  });

  it('sends the user to the password screen when the rotation password is wrong', async () => {
    await openPassword(fakeBackend({ rotate: 'wrong' }));
    await rotateWith('not the right one');
    await screen.findByText(/did not open this journal, so nothing was changed/);
  });
});

describe('deleting a journal', () => {
  const user = () => userEvent.setup();
  const page = (): HTMLElement => screen.getByRole('region', { name: 'Reset or delete this journal' });
  const ask = (): HTMLButtonElement => within(page()).getByRole('button', { name: /^(Reset|Delete) journal…$/ }) as HTMLButtonElement;
  const modal = (): HTMLElement => screen.getByRole('dialog', { name: /^(Reset this journal|Delete this journal completely)$/ });
  const go = (): HTMLButtonElement => within(modal()).getByRole('button', { name: /^(Reset|Delete) journal$/ }) as HTMLButtonElement;

  async function openPage(backend: FakeBackend) {
    await openAdvancedPage(backend);
    await (await user()).click(screen.getByRole('button', { name: 'Reset or delete journal…' }));
    await screen.findByRole('region', { name: 'Reset or delete this journal' });
  }

  async function confirm(password = 'the password') {
    await (await user()).click(ask());
    const words = ask().textContent === 'Delete journal…' ? 'DELETE JOURNAL' : 'RESET JOURNAL';
    await (await user()).type(within(modal()).getByLabelText(/^Journal password/), password);
    await (await user()).type(within(modal()).getByLabelText(`Type ${words} to confirm`), words);
    await (await user()).click(go());
  }

  it("asks a plugged-in key's PIN for a reset when the journal has keys, and sends it", async () => {
    const backend = fakeBackend({ unlocked: true, securityKey: { pinSet: true }, securityKeys: [1] });
    await openPage(backend);
    await (await user()).click(ask());
    await (await user()).type(within(modal()).getByLabelText(/^Journal password/), 'the password');
    await (await user()).type(within(modal()).getByLabelText('Type RESET JOURNAL to confirm'), 'RESET JOURNAL');
    expect(go().disabled).toBe(true);
    await (await user()).type(within(modal()).getByLabelText(/^Key PIN/), '135790');
    await (await user()).click(go());
    await waitFor(() => expect(backend.countOf('POST', '/vault/destroy')).toBe(1));
    expect(backend.bodyOf('POST', '/vault/destroy')).toMatchObject({ keyPin: '135790' });
  });

  it("asks the key's PIN up front to delete completely, as opening the journal does", async () => {
    await openPage(fakeBackend({ unlocked: true, securityKey: { pinSet: true }, securityKeys: [1] }));
    await (await user()).click(within(page()).getByRole('radio', { name: /Delete this journal completely/ }));
    await (await user()).click(ask());
    expect(await within(modal()).findByLabelText(/^Key PIN/)).toBeTruthy();
  });

  it('asks no PIN where the key opens the journal with a touch alone, only the touch', async () => {
    const backend = fakeBackend({ unlocked: true, securityKey: { pinSet: true, canSkipPin: true }, securityKeys: [1], touchOnlyKeys: [0] });
    await openPage(backend);
    await (await user()).click(ask());
    await within(modal()).findByLabelText(/^Journal password/);
    expect(within(modal()).queryByLabelText(/^Key PIN/)).toBeNull();
  });

  it('sits alone under Danger zone, last, and opens nothing until asked', async () => {
    await openAdvancedPage(fakeBackend({ unlocked: true }));
    const zone = screen.getByRole('region', { name: 'Delete journal' });
    expect(within(zone).getByRole('heading', { name: 'Reset or delete this journal' })).toBeTruthy();
    expect(within(zone).getByText('This cannot be undone.')).toBeTruthy();
    expect(within(zone).getByText(/The container file is not touched/)).toBeTruthy();
    const regions = screen.getAllByRole('region').filter((r) => r.closest('.settings-section') !== null);
    expect(regions[regions.length - 1]).toBe(zone);
    expect(screen.queryByRole('region', { name: 'Reset or delete this journal' })).toBeNull();
  });

  it('chooses on a page of its own, Reset first, and asks nothing until its button is pressed', async () => {
    await openPage(fakeBackend({ unlocked: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const choices = within(page()).getAllByRole('radio') as HTMLInputElement[];
    expect(choices.map((c) => c.closest('label')?.querySelector('strong')?.textContent)).toEqual([
      'Reset this journal',
      'Delete this journal completely',
    ]);
    expect(choices.map((c) => c.checked)).toEqual([true, false]);
    expect(within(page()).queryByLabelText(/^Journal password/)).toBeNull();
    expect(within(page()).queryByLabelText(/^Type .* to confirm$/)).toBeNull();
    expect(ask().textContent).toBe('Reset journal…');
  });

  it('asks in the password modal every other serious act uses, in red, with the word', async () => {
    await openPage(fakeBackend({ unlocked: true }));
    await (await user()).click(ask());
    const box = modal();
    expect(box.classList.contains('password-confirm')).toBe(true);
    expect(box.classList.contains('danger')).toBe(true);
    expect(document.activeElement).toBe(within(box).getByLabelText(/^Journal password/));
    expect(go().className).toMatch(/danger/);
  });

  it('needs the password and the word, and refuses to enable on either alone', async () => {
    const backend = fakeBackend({ unlocked: true });
    await openPage(backend);
    await (await user()).click(ask());
    expect(go().disabled).toBe(true);
    await (await user()).type(within(modal()).getByLabelText(/^Journal password/), 'the password');
    expect(go().disabled).toBe(true);
    await (await user()).type(within(modal()).getByLabelText('Type RESET JOURNAL to confirm'), 'DELETE JOURNAL');
    expect(go().disabled).toBe(true);
    await (await user()).clear(within(modal()).getByLabelText('Type RESET JOURNAL to confirm'));
    await (await user()).type(within(modal()).getByLabelText('Type RESET JOURNAL to confirm'), 'RESET JOURNAL');
    expect(go().disabled).toBe(false);
    await (await user()).clear(within(modal()).getByLabelText(/^Journal password/));
    expect(go().disabled).toBe(true);
    expect(backend.countOf('POST', '/vault/destroy')).toBe(0);
  });

  it('will not accept a word that is nearly right', async () => {
    await openPage(fakeBackend({ unlocked: true }));
    await (await user()).click(ask());
    await (await user()).type(within(modal()).getByLabelText(/^Journal password/), 'the password');
    const phrase = within(modal()).getByLabelText('Type RESET JOURNAL to confirm');
    for (const nearly of ['reset journal', 'RESET JOURNAL ', 'RESET', 'DELETE']) {
      await (await user()).clear(phrase);
      await (await user()).type(phrase, nearly);
      expect(go().disabled, `"${nearly}" was accepted`).toBe(true);
    }
  });

  it('resets and keeps the password by default, and says so on the way out', async () => {
    const backend = fakeBackend({ unlocked: true });
    await openPage(backend);
    await confirm();
    const sent = backend.bodyOf('POST', '/vault/destroy') as { newPassword?: string; erase?: true };
    expect(sent).toMatchObject({ phrase: 'RESET JOURNAL', acknowledged: true });
    expect(sent.newPassword).toBeUndefined();
    expect(sent.erase).toBeUndefined();
    await screen.findByRole('button', { name: 'Open' });
    await screen.findByText(/opens with the same password as before/);
  });

  it('keeps the password on a reset, offering no other: a new one is changed afterwards', async () => {
    await openPage(fakeBackend({ unlocked: true }));
    expect(within(page()).queryByRole('checkbox')).toBeNull();
    expect(within(page()).queryByLabelText(/^New password/)).toBeNull();
  });

  it('deletes completely when chosen: no new password offered or sent, and says the password opens nothing', async () => {
    const backend = fakeBackend({ unlocked: true });
    await openPage(backend);
    await (await user()).click(within(page()).getByRole('radio', { name: /Delete this journal completely/ }));
    expect(within(page()).getByText(/the password will open nothing afterwards/)).toBeTruthy();
    expect(within(page()).queryByText(/elsewhere|backups|snapshots/)).toBeNull();
    expect(ask().textContent).toBe('Delete journal…');
    await confirm();
    const sent = backend.bodyOf('POST', '/vault/destroy') as { newPassword?: string; erase?: true };
    expect(sent).toMatchObject({ erase: true, phrase: 'DELETE JOURNAL', acknowledged: true });
    expect(sent.newPassword).toBeUndefined();
    await screen.findByRole('button', { name: 'Open' });
    await screen.findByText(/The password no longer opens anything/);
  });

  it('stays in the journal when it is refused, because nothing was erased', async () => {
    const backend = fakeBackend({ unlocked: true, destroyRefuses: true });
    await openPage(backend);
    await (await user()).click(within(page()).getByRole('radio', { name: /Delete this journal completely/ }));
    await confirm('wrong');
    await screen.findByText(/Nothing was erased/);
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    expect((within(modal()).getByLabelText(/^Journal password/) as HTMLInputElement).value).toBe('');
  });

  it('goes back to Maintenance on Cancel, having sent nothing', async () => {
    const backend = fakeBackend({ unlocked: true });
    await openPage(backend);
    await (await user()).click(within(page()).getByRole('button', { name: 'Cancel' }));
    await screen.findByRole('region', { name: 'Delete journal' });
    expect(backend.countOf('POST', '/vault/destroy')).toBe(0);
  });
});
