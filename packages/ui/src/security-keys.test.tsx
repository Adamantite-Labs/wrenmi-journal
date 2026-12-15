// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { JournalKeysProvider } from './JournalKeys.js';
import { WorkModal } from './WorkModal.js';
import { openSettings } from './test-nav.js';

afterEach(cleanup);

async function openKeys(backend: FakeBackend): Promise<HTMLElement> {
  await openSettings(backend, 'Keys & recovery');
  return screen.findByRole('region', { name: 'Security keys' });
}

const dialogNamed = (name: string): HTMLElement => screen.getByRole('dialog', { name });

async function stepsToPassword(group: HTMLElement, options: { pin?: string } = {}): Promise<HTMLElement> {
  await userEvent.click(within(group).getByRole('button', { name: /^Add (a security|another) key$/ }));
  const box = dialogNamed('Add a security key');
  await within(box).findByRole('heading', { name: 'Security key found' });
  if (options.pin !== undefined) await userEvent.type(within(box).getByLabelText(/^Key PIN/), options.pin);
  await userEvent.click(within(box).getByRole('button', { name: 'Continue' }));
  await screen.findByText(/The key is ready/);
  return dialogNamed('Add a security key');
}

async function typeBack(shown: HTMLElement, last: string): Promise<void> {
  await userEvent.click(within(shown).getByRole('button', { name: 'Next' }));
  for (const field of within(shown).getAllByRole('textbox')) {
    const n = /Word (\d+)/.exec(field.closest('label')!.textContent!)![1]!;
    await userEvent.type(field, `word${n}`);
  }
  await userEvent.click(within(shown).getByRole('button', { name: last }));
}

const written = (backend: FakeBackend, path: string): number =>
  (backend.calls as { method: string; path: string }[]).filter((c) => c.method === 'POST' && c.path === path).length;

const listed = (group: HTMLElement): number =>
  within(group).queryByRole('list', { name: 'Your security keys' }) === null
    ? 0
    : within(within(group).getByRole('list', { name: 'Your security keys' })).getAllByRole('listitem').length;

describe('security keys', () => {
  it('starts by finding the key, says when none is plugged in, and looks again on request', async () => {
    const backend = fakeBackend();
    const group = await openKeys(backend);
    await userEvent.click(within(group).getByRole('button', { name: /^Add (a security|another) key$/ }));
    const box = dialogNamed('Add a security key');
    await within(box).findByRole('heading', { name: 'Connect your security key' });
    expect(within(box).queryByRole('button', { name: 'Continue' })).toBeNull();
    const before = backend.countOf('GET', '/vault/keys');
    await userEvent.click(within(box).getByRole('button', { name: 'Check again' }));
    expect(backend.countOf('GET', '/vault/keys')).toBeGreaterThan(before);
  });

  it('adds the key plugged in with the password, and lists it', async () => {
    const backend = fakeBackend({ securityKey: {} });
    const group = await openKeys(backend);
    expect(listed(group)).toBe(0);
    const box = await stepsToPassword(group);
    expect(within(box).queryByLabelText(/^Key PIN/)).toBeNull();
    await userEvent.click(within(box).getByRole('radio', { name: /^No way back/ }));
    await userEvent.click(within(box).getByRole('checkbox', { name: 'Losing this key loses this journal' }));
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Add key' }));

    await screen.findByRole('list', { name: 'Your security keys' });
    expect(listed(group)).toBe(1);
    expect(backend.bodyOf('POST', '/vault/keys')).toEqual({ password: 'mine' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("asks a key's PIN when it has one, and sends it", async () => {
    const backend = fakeBackend({ securityKey: { pinSet: true } });
    const group = await openKeys(backend);
    await userEvent.click(within(group).getByRole('button', { name: /^Add (a security|another) key$/ }));
    const options = dialogNamed('Add a security key');
    await within(options).findByRole('heading', { name: 'Security key found' });
    expect((within(options).getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(within(options).getByLabelText(/^Key PIN/), '135790');
    await userEvent.click(within(options).getByRole('button', { name: 'Continue' }));
    await screen.findByText(/The key is ready/);
    expect(backend.bodyOf('POST', '/vault/keys/prepare')).toEqual({ keyPin: '135790' });
    const box = dialogNamed('Add a security key');
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Add key' }));
    await typeBack(await screen.findByRole('dialog', { name: 'Your recovery words' }), 'Add key');
    await screen.findByRole('list', { name: 'Your security keys' });
    expect(backend.bodyOf('POST', '/vault/keys')).toEqual({ password: 'mine', keyPin: '135790' });
  });

  it("offers no choice about the key's PIN: the key's own setting decides", async () => {
    for (const securityKey of [{ pinSet: true }, { pinSet: true, alwaysUv: true }]) {
      const group = await openKeys(fakeBackend({ securityKey }));
      await userEvent.click(within(group).getByRole('button', { name: /^Add (a security|another) key$/ }));
      const box = dialogNamed('Add a security key');
      await within(box).findByRole('heading', { name: 'Security key found' });
      expect(within(box).queryByRole('checkbox')).toBeNull();
      expect(within(box).getByLabelText(/^Key PIN/)).toBeTruthy();
      cleanup();
    }
  });

  it('asks nothing about a PIN for a key that has none', async () => {
    const group = await openKeys(fakeBackend({ securityKey: {} }));
    const box = await stepsToPassword(group);
    expect(within(box).getAllByRole('radio').map((c) => c.closest('label')?.querySelector('.choice-label')?.textContent)).toEqual([
      'Make recovery words',
      'Add a second key next',
      'No way back',
    ]);
    expect(within(box).queryByLabelText(/^Key PIN/)).toBeNull();
  });

  it('asks with a first key what is left if it is lost, words by default, made before the key', async () => {
    const backend = fakeBackend({ securityKey: {} });
    const group = await openKeys(backend);
    const box = await stepsToPassword(group);
    expect(within(box).getByRole('group', { name: 'If this key is lost' })).toBeTruthy();
    const words = within(box).getByRole('radio', { name: /^Make recovery words/ }) as HTMLInputElement;
    expect(words.checked).toBe(true);
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Add key' }));
    const shown = await screen.findByRole('dialog', { name: 'Your recovery words' });
    expect(within(shown).getAllByRole('listitem')).toHaveLength(24);
    expect(written(backend, '/vault/recovery') + written(backend, '/vault/keys')).toBe(0);
    await typeBack(shown, 'Add key');
    await within(group).findByRole('list', { name: 'Your security keys' });
    const order = (backend.calls as { method: string; path: string }[]).filter((c) => c.method === 'POST' && (c.path === '/vault/recovery' || c.path === '/vault/keys')).map((c) => c.path);
    expect(order).toEqual(['/vault/recovery', '/vault/keys']);
    expect(backend.bodyOf('POST', '/vault/recovery')).toEqual({ password: 'mine', fromDraft: true });
  });

  it('goes back from the words to what is left if the key is lost, the key still ready and nothing written', async () => {
    const backend = fakeBackend({ securityKey: {} });
    const group = await openKeys(backend);
    let box = await stepsToPassword(group);
    await userEvent.type(within(box).getByLabelText(/^Name/), 'Office');
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Add key' }));
    const shown = await screen.findByRole('dialog', { name: 'Your recovery words' });
    expect(within(shown).queryByRole('button', { name: 'Cancel' })).toBeNull();
    await userEvent.click(within(shown).getByRole('button', { name: 'Choose another way' }));

    box = await screen.findByRole('dialog', { name: 'Add a security key' });
    expect((within(box).getByRole('radio', { name: /^Add a second key next/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(box).getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Office');
    expect(written(backend, '/vault/recovery') + written(backend, '/vault/keys')).toBe(0);
    expect(written(backend, '/vault/recovery/draft/discard')).toBe(1);
    expect(backend.countOf('POST', '/vault/keys/prepare')).toBe(1);

    await userEvent.click(within(box).getByRole('radio', { name: /^No way back/ }));
    await userEvent.click(within(box).getByRole('checkbox', { name: 'Losing this key loses this journal' }));
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Add key' }));
    await within(group).findByText('If you lose this key, this journal cannot be opened.');
    expect(written(backend, '/vault/recovery')).toBe(0);
  });

  it('leaves a first key and its words by the close button, writing neither', async () => {
    const backend = fakeBackend({ securityKey: {} });
    const group = await openKeys(backend);
    const box = await stepsToPassword(group);
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Add key' }));
    const shown = await screen.findByRole('dialog', { name: 'Your recovery words' });
    await userEvent.click(within(shown).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(written(backend, '/vault/recovery') + written(backend, '/vault/keys')).toBe(0);
    expect(written(backend, '/vault/recovery/draft/discard')).toBe(1);
    expect(listed(group)).toBe(0);
  });

  it('does not offer recovery words with a key when the journal has them, or has a key already', async () => {
    const withWords = await openKeys(fakeBackend({ securityKey: {}, recoveryWords: true }));
    await userEvent.click(within(withWords).getByRole('button', { name: 'Add a security key' }));
    const setup = dialogNamed('Add a security key');
    await within(setup).findByRole('heading', { name: 'Security key found' });
    await userEvent.click(within(setup).getByRole('button', { name: 'Continue' }));
    await screen.findByText(/The key is ready/);
    expect(within(dialogNamed('Add a security key')).queryByRole('group', { name: 'If this key is lost' })).toBeNull();
    cleanup();

    const withKey = await openKeys(fakeBackend({ securityKey: {}, securityKeys: [1_700_000_000_000] }));
    await userEvent.click(within(withKey).getByRole('button', { name: 'Add another key' }));
    const confirm = await screen.findByRole('dialog', { name: 'Add another key' });
    expect(within(confirm).queryByRole('group', { name: 'If this key is lost' })).toBeNull();
  });

  it('stays in the modal when the key refuses, and adds nothing', async () => {
    const backend = fakeBackend({ securityKey: { refuse: 'KEY_NOT_TOUCHED' } });
    const group = await openKeys(backend);
    await userEvent.click(within(group).getByRole('button', { name: /^Add (a security|another) key$/ }));
    const box = dialogNamed('Add a security key');
    await userEvent.click(await within(box).findByRole('button', { name: 'Continue' }));
    await within(box).findByRole('alert');
    expect(within(box).queryByLabelText(/^Journal password/)).toBeNull();
    expect(within(box).queryByLabelText(/^Key PIN/)).toBeNull();
    const before = backend.countOf('POST', '/vault/keys/prepare');
    await userEvent.click(within(box).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(backend.countOf('POST', '/vault/keys/prepare')).toBe(before + 1));
    expect(listed(group)).toBe(0);
  });

  it('stays in the password step when the password is wrong, and adds nothing', async () => {
    const backend = fakeBackend({ securityKey: {} });
    const group = await openKeys(backend);
    const box = await stepsToPassword(group);
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'wrong');
    await userEvent.click(within(box).getByRole('button', { name: 'Add key' }));
    await within(box).findByRole('alert');
    expect(screen.getByRole('dialog', { name: 'Add a security key' })).toBe(box);
    expect(listed(group)).toBe(0);
  });

  it('names a key when it is added, renames it, and lists each by its name', async () => {
    const backend = fakeBackend({ securityKey: {} });
    const group = await openKeys(backend);
    const box = await stepsToPassword(group);
    await userEvent.type(within(box).getByLabelText(/^Name/), 'Office');
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Add key' }));
    await typeBack(await screen.findByRole('dialog', { name: 'Your recovery words' }), 'Add key');
    const list = await within(group).findByRole('list', { name: 'Your security keys' });
    expect(backend.bodyOf('POST', '/vault/keys')).toEqual({ password: 'mine', name: 'Office' });
    expect(within(list).getByText('Office')).toBeTruthy();

    await userEvent.click(within(list).getByRole('button', { name: 'Rename' }));
    const named = dialogNamed('Rename this key');
    await userEvent.clear(within(named).getByLabelText(/^Name/));
    await userEvent.type(within(named).getByLabelText(/^Name/), 'Safe at home');
    await userEvent.click(within(named).getByRole('button', { name: 'Save' }));
    await within(list).findByText('Safe at home');
    expect(backend.bodyOf('POST', '/vault/keys/name')).toEqual({ id: 0, name: 'Safe at home' });
  });

  it('removes a key with the password', async () => {
    const backend = fakeBackend({ securityKey: {}, securityKeys: [Date.UTC(2026, 9, 1)] });
    const group = await openKeys(backend);
    expect(listed(group)).toBe(1);
    await userEvent.click(within(group).getByRole('button', { name: 'Remove' }));
    const box = screen.getByRole('dialog', { name: 'Remove this security key' });
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Remove key' }));
    await screen.findByText(/^No security keys\./);
    expect(backend.bodyOf('POST', '/vault/keys/remove')).toEqual({ password: 'mine', id: 0 });
  });

  it("asks one key's PIN and touch up front to remove a key, saying any one of them will do", async () => {
    const backend = fakeBackend({ securityKey: { pinSet: true }, securityKeys: [Date.UTC(2026, 9, 1)] });
    const group = await openKeys(backend);
    await userEvent.click(within(group).getByRole('button', { name: 'Remove' }));
    const box = screen.getByRole('dialog', { name: 'Remove this security key' });
    expect(within(box).getByText(/plug in any one of this journal’s keys/)).toBeTruthy();
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.type(within(box).getByLabelText(/^Key PIN/), '135790');
    await userEvent.click(within(box).getByRole('button', { name: 'Remove key' }));
    await screen.findByText(/^Security key removed/);
    expect(backend.bodyOf('POST', '/vault/keys/remove')).toEqual({ password: 'mine', id: 0, keyPin: '135790' });
  });

  it('switches a key to a touch alone with the password and its PIN, on a key that allows it', async () => {
    const backend = fakeBackend({ securityKey: { pinSet: true, canSkipPin: true }, securityKeys: [Date.UTC(2026, 9, 1)] });
    const group = await openKeys(backend);
    await userEvent.click(within(group).getByRole('checkbox', { name: /^Open with a touch alone/ }));
    const box = dialogNamed('Open with a touch alone');
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.type(within(box).getByLabelText(/^Key PIN/), '135790');
    await userEvent.click(within(box).getByRole('button', { name: 'Change' }));
    await screen.findByText('This key now opens with a touch alone');
    expect(backend.bodyOf('POST', '/vault/keys/touch-only')).toEqual({ password: 'mine', id: 0, touchOnly: true, keyPin: '135790' });
    expect((within(group).getByRole('checkbox', { name: /^Open with a touch alone/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('does not offer a touch alone on a key that always asks for its PIN, and says why', async () => {
    const group = await openKeys(fakeBackend({ securityKey: { pinSet: true, alwaysUv: true }, securityKeys: [Date.UTC(2026, 9, 1)] }));
    expect((within(group).getByRole('checkbox', { name: /^Open with a touch alone/ }) as HTMLInputElement).disabled).toBe(true);
    expect(within(group).getByText(/Your key always asks for its PIN/)).toBeTruthy();
  });

  it('adds another key in the order it can work: a key of the journal confirms, then the new one is plugged in', async () => {
    const backend = fakeBackend({ securityKey: { pinSet: true, alreadyAdded: true, swappedAfterConfirm: true }, securityKeys: [Date.UTC(2026, 9, 1)] });
    const group = await openKeys(backend);
    await userEvent.click(within(group).getByRole('button', { name: 'Add another key' }));
    const confirm = await screen.findByRole('dialog', { name: 'Add another key' });
    await within(confirm).findByText(/Step 1 of 2/);
    await userEvent.type(within(confirm).getByLabelText(/^Name for the new key/), 'Safe at home');
    await userEvent.type(within(confirm).getByLabelText(/^Journal password/), 'mine');
    await userEvent.type(within(confirm).getByLabelText(/^Key PIN/), '1234');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Continue' }));
    expect(backend.countOf('POST', '/vault/keys/prepare')).toBe(0);

    const next = await screen.findByRole('dialog', { name: 'Add another key' });
    await within(next).findByText(/Step 2 of 2 · Unplug the key you just used/);
    await within(next).findByRole('heading', { name: 'Security key found' });
    await userEvent.type(within(next).getByLabelText(/^Key PIN/), '5678');
    await userEvent.click(within(next).getByRole('button', { name: 'Continue' }));
    await screen.findByText('Security key added');
    expect(listed(group)).toBe(2);
    expect(within(group).getByText('Safe at home')).toBeTruthy();
  });

  it('says to plug in the new key while the one that confirmed is still in, before any PIN or touch', async () => {
    const backend = fakeBackend({ securityKey: { pinSet: true, alreadyAdded: true }, securityKeys: [Date.UTC(2026, 9, 1)] });
    const group = await openKeys(backend);
    await userEvent.click(within(group).getByRole('button', { name: 'Add another key' }));
    const confirm = await screen.findByRole('dialog', { name: 'Add another key' });
    await userEvent.type(within(confirm).getByLabelText(/^Journal password/), 'mine');
    await userEvent.type(within(confirm).getByLabelText(/^Key PIN/), '1234');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Continue' }));
    const next = await screen.findByRole('dialog', { name: 'Add another key' });
    await within(next).findByText(/This key is already one of this journal’s keys/);
    expect(within(next).getByText(/Step 2 of 2 · Unplug the key you just used/)).toBeTruthy();
    expect(within(next).queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(within(next).queryByLabelText(/^Key PIN/)).toBeNull();
    expect(backend.countOf('POST', '/vault/keys')).toBe(0);
  });

  it('says to touch the key on the progress screen while the key waits for it, and nowhere else', async () => {
    const backend = fakeBackend({ unlocked: true, securityKey: { pinSet: true }, securityKeys: [Date.UTC(2026, 9, 1)], keyWaiting: true });
    const work = { title: 'Changing your password', lead: 'Working.', steps: ['One', 'Two'], step: 0, ifInterrupted: 'Nothing.' };
    render(
      <JournalKeysProvider transport={backend}>
        <WorkModal work={work} />
      </JournalKeysProvider>,
    );
    const dialog = screen.getByRole('alertdialog');
    await within(dialog).findByRole('heading', { name: 'Now touch your key' }, { timeout: 3000 });
    cleanup();

    await openKeys(fakeBackend({ securityKey: { pinSet: true }, securityKeys: [Date.UTC(2026, 9, 1)], keyWaiting: true }));
    await new Promise((done) => setTimeout(done, 700));
    expect(screen.queryByRole('heading', { name: 'Now touch your key' })).toBeNull();
  });

  it('confirms the password and the key last, and writes nothing when they do not answer', async () => {
    const reach = async (backend: FakeBackend): Promise<HTMLElement> => {
      await openSettings(backend, 'Keys & recovery');
      await userEvent.click(within(await screen.findByRole('region', { name: 'Recovery words' })).getByRole('button', { name: 'Make recovery words' }));
      await typeBack(await screen.findByRole('dialog', { name: 'Your recovery words' }), 'Next');
      const box = dialogNamed('Make recovery words');
      await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
      await userEvent.type(within(box).getByLabelText(/^Key PIN/), '135790');
      await userEvent.click(within(box).getByRole('button', { name: 'Keep the words' }));
      return box;
    };
    const refused = fakeBackend({ securityKey: { pinSet: true }, securityKeys: [Date.UTC(2026, 9, 1)], resizeRefuses: true });
    const box = await reach(refused);
    await within(box).findByText('That password did not open this journal.');
    expect(written(refused, '/vault/recovery')).toBe(0);
    cleanup();

    const backend = fakeBackend({ securityKey: { pinSet: true }, securityKeys: [Date.UTC(2026, 9, 1)] });
    await reach(backend);
    await waitFor(() => expect(written(backend, '/vault/recovery')).toBe(1));
    expect(backend.countOf('POST', '/vault/verify-password')).toBe(1);
    expect(backend.bodyOf('POST', '/vault/recovery')).toEqual({ password: 'mine', keyPin: '135790', fromDraft: true });
  });

  it('keeps the words typed back with a first key even when the key is then refused, and says so', async () => {
    const backend = fakeBackend({ securityKey: {} });
    const group = await openKeys(backend);
    const box = await stepsToPassword(group);
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'in use');
    await userEvent.click(within(box).getByRole('button', { name: 'Add key' }));
    await typeBack(await screen.findByRole('dialog', { name: 'Your recovery words' }), 'Add key');
    await screen.findByText('Security key not added');
    expect(screen.getByText(/Your recovery words are kept\./)).toBeTruthy();
    expect(listed(group)).toBe(0);
  });

  it('adds a first key with no way back only once that is ticked, and makes no words', async () => {
    const backend = fakeBackend({ securityKey: {} });
    const group = await openKeys(backend);
    const box = await stepsToPassword(group);
    await userEvent.click(within(box).getByRole('radio', { name: /^No way back/ }));
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    const add = within(box).getByRole('button', { name: 'Add key' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    await userEvent.click(within(box).getByRole('checkbox', { name: 'Losing this key loses this journal' }));
    expect(add.disabled).toBe(false);
    await userEvent.click(add);
    await within(group).findByText('If you lose this key, this journal cannot be opened.');
    expect(backend.countOf('POST', '/vault/recovery')).toBe(0);
    expect(within(group).getByText('If you lose this key, this journal cannot be opened.').closest('p')!.classList.contains('standing-warning')).toBe(true);
  });

  it('goes straight on to a second key when that was chosen with the first', async () => {
    const backend = fakeBackend({ securityKey: {} });
    const group = await openKeys(backend);
    const box = await stepsToPassword(group);
    await userEvent.click(within(box).getByRole('radio', { name: /^Add a second key next/ }));
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Add key' }));
    const next = await screen.findByRole('dialog', { name: 'Add a second key' });
    await within(next).findByRole('heading', { name: 'Security key found' });
    expect(backend.countOf('POST', '/vault/recovery')).toBe(0);
    expect(listed(group)).toBe(1);
    await userEvent.click(within(next).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(listed(group)).toBe(2));
    expect(backend.countOf('POST', '/vault/verify-password')).toBe(0);
  });

  it('says so when the second key is left, and offers recovery words under the warning, the add button once', async () => {
    const backend = fakeBackend({ securityKey: {} });
    const group = await openKeys(backend);
    const box = await stepsToPassword(group);
    await userEvent.click(within(box).getByRole('radio', { name: /^Add a second key next/ }));
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Add key' }));
    const next = await screen.findByRole('dialog', { name: 'Add a second key' });
    await within(next).findByRole('heading', { name: 'Security key found' });
    await userEvent.click(within(next).getByRole('button', { name: 'Close' }));

    await screen.findByText('One key added. No second key yet.');
    await within(group).findByText('If you lose this key, this journal cannot be opened.');
    expect(within(group).queryByRole('button', { name: 'Add a second key' })).toBeNull();
    expect(within(group).getAllByRole('button', { name: 'Add another key' })).toHaveLength(1);

    await userEvent.click(within(group).getByRole('button', { name: 'Make recovery words' }));
    await screen.findByRole('dialog', { name: 'Your recovery words' });
    expect(written(backend, '/vault/recovery/draft')).toBe(1);
  });

  it('says how the ways in stand, by the risk of being locked out', async () => {
    const cases: { keys: number[]; words: boolean; keyLine: string; keyTone: string; wordLine: string; wordTone: string }[] = [
      { keys: [], words: false, keyLine: 'No security keys. Your password alone opens this journal.', keyTone: 'plain', wordLine: 'If you forget your password, this journal cannot be opened.', wordTone: 'notice' },
      { keys: [], words: true, keyLine: 'No security keys. Your password alone opens this journal.', keyTone: 'plain', wordLine: 'This journal has recovery words.', wordTone: 'good' },
      { keys: [1], words: false, keyLine: 'If you lose this key, this journal cannot be opened.', keyTone: 'warning', wordLine: 'No recovery words.', wordTone: 'plain' },
      { keys: [1], words: true, keyLine: 'One key. If it is lost, your recovery words open this journal.', keyTone: 'good', wordLine: 'This journal has recovery words.', wordTone: 'good' },
      { keys: [1, 2], words: false, keyLine: '2 keys. Any one of them opens this journal with your password.', keyTone: 'good', wordLine: 'No recovery words.', wordTone: 'plain' },
    ];
    for (const one of cases) {
      const backend = fakeBackend({ securityKey: {}, securityKeys: one.keys, recoveryWords: one.words });
      const group = await openKeys(backend);
      const words = await screen.findByRole('region', { name: 'Recovery words' });
      const keyLine = await within(group).findByText(one.keyLine);
      expect(keyLine.closest('p')!.className).toContain(`standing-${one.keyTone}`);
      const wordLine = await within(words).findByText(one.wordLine);
      expect(wordLine.closest('p')!.className).toContain(`standing-${one.wordTone}`);
      expect(keyLine.closest('p')!.querySelector('.status-tick') !== null).toBe(one.keyTone === 'good');
      cleanup();
    }
  });

  it('warns, without a tick, when removing a key leaves one key and no words', async () => {
    const LEFT = 'One key will be left and no recovery words: if it is lost, this journal cannot be opened.';
    const backend = fakeBackend({ securityKey: {}, securityKeys: [1, 2] });
    const group = await openKeys(backend);
    await userEvent.click(within(group).getAllByRole('button', { name: 'Remove' })[0]!);
    const box = dialogNamed('Remove this security key');
    expect(within(box).getByText(LEFT)).toBeTruthy();
    expect(within(box).queryByRole('checkbox')).toBeNull();
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    expect((within(box).getByRole('button', { name: 'Remove key' }) as HTMLButtonElement).disabled).toBe(false);
    cleanup();

    for (const options of [{ securityKeys: [1, 2], recoveryWords: true }, { securityKeys: [1] }]) {
      const other = await openKeys(fakeBackend({ securityKey: {}, ...options }));
      await userEvent.click(within(other).getAllByRole('button', { name: 'Remove' })[0]!);
      expect(within(dialogNamed('Remove this security key')).queryByText(LEFT)).toBeNull();
      cleanup();
    }
  });

  it('allows three keys and no more', async () => {
    const backend = fakeBackend({ securityKey: {}, securityKeys: [1, 2, 3] });
    const group = await openKeys(backend);
    expect(listed(group)).toBe(3);
    expect((within(group).getByRole('button', { name: /^Add (a security|another) key$/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("asks a plugged-in key's PIN on a password change when the journal has keys", async () => {
    const backend = fakeBackend({ securityKey: { pinSet: true }, securityKeys: [1] });
    await openSettings(backend, 'Password & locking');
    await screen.findByRole('region', { name: 'Password' });
    const password = screen.getByRole('region', { name: 'Password' });
    expect(within(password).queryByLabelText(/^Key PIN/)).toBeNull();
    await userEvent.type(within(password).getByLabelText(/^New password/), 'a new one');
    await userEvent.type(within(password).getByLabelText(/^Confirm new password/), 'a new one');
    await userEvent.click(within(password).getByRole('button', { name: 'Change password' }));
    const box = dialogNamed('Change your password');
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'old one');
    await userEvent.type(await within(box).findByLabelText(/^Key PIN/), '135790');
    await userEvent.click(within(box).getByRole('button', { name: 'Change password' }));
    await waitFor(() => expect(backend.countOf('POST', '/vault/password')).toBe(1));
    expect(backend.bodyOf('POST', '/vault/password')).toMatchObject({ keyPin: '135790' });
  });

  it('says before a password change that only the key used stays, names the keys, and warns when no recovery words are left', async () => {
    for (const recoveryWords of [true, false]) {
      await openSettings(fakeBackend({ securityKey: { pinSet: true }, securityKeys: [1, 2], keyNames: { 0: 'Office' }, recoveryWords }), 'Password & locking');
      const password = await screen.findByRole('region', { name: 'Password' });
      await userEvent.type(within(password).getByLabelText(/^New password/), 'a new one');
      await userEvent.type(within(password).getByLabelText(/^Confirm new password/), 'a new one');
      await userEvent.click(within(password).getByRole('button', { name: 'Change password' }));
      const box = dialogNamed('Change your password');
      expect(within(box).getByText(/Only the key you use now stays\. Your other key will be removed/).textContent).toMatch(/keys: Office, the one added /);
      expect(within(box).queryByText(/has no recovery words/) === null).toBe(recoveryWords);
      cleanup();
    }
  });

  it('asks no PIN on a password change when the journal has no keys', async () => {
    await openSettings(fakeBackend({ securityKey: { pinSet: true } }), 'Password & locking');
    await screen.findByRole('region', { name: 'Password' });
    const password = screen.getByRole('region', { name: 'Password' });
    expect(within(password).queryByLabelText(/^Key PIN/)).toBeNull();
  });
});

describe('recovery words', () => {
  async function openWords(backend: FakeBackend): Promise<HTMLElement> {
    await openSettings(backend, 'Keys & recovery');
    return screen.findByRole('region', { name: 'Recovery words' });
  }

  it('shows new words first, in order, has three typed back, then keeps them with the password', async () => {
    const backend = fakeBackend();
    const group = await openWords(backend);
    await userEvent.click(within(group).getByRole('button', { name: 'Make recovery words' }));
    const shown = await screen.findByRole('dialog', { name: 'Your recovery words' });
    const list = within(shown).getByRole('list', { name: 'Recovery words, in order' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(24);
    expect(within(shown).getByRole('button', { name: 'Copy all' })).toBeTruthy();
    expect(written(backend, '/vault/recovery')).toBe(0);
    await typeBack(shown, 'Next');
    const box = dialogNamed('Make recovery words');
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Keep the words' }));
    await within(group).findByRole('button', { name: 'Replace recovery words' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(backend.bodyOf('POST', '/vault/recovery')).toEqual({ password: 'mine', fromDraft: true });
  });

  it('can be left at any step before the password, and then nothing changes', async () => {
    const backend = fakeBackend({ recoveryWords: true });
    const group = await openWords(backend);
    await userEvent.click(within(group).getByRole('button', { name: 'Replace recovery words' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Your recovery words' })).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(within(group).getByRole('button', { name: 'Replace recovery words' }));
    const shown = await screen.findByRole('dialog', { name: 'Your recovery words' });
    await userEvent.click(within(shown).getByRole('button', { name: 'Next' }));
    await userEvent.type(within(shown).getAllByRole('textbox')[0]!, '{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(within(group).getByRole('button', { name: 'Replace recovery words' }));
    await typeBack(await screen.findByRole('dialog', { name: 'Your recovery words' }), 'Next');
    await userEvent.click(within(dialogNamed('Replace recovery words')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    expect(written(backend, '/vault/recovery')).toBe(0);
    expect(written(backend, '/vault/recovery/draft/discard')).toBe(3);
    expect(within(group).getByText('This journal has recovery words.')).toBeTruthy();
  });

  it('says what replacing them does to copies made before, and keeps Remove quieter than Replace', async () => {
    const group = await openWords(fakeBackend({ recoveryWords: true }));
    expect(within(group).getByText('Using them asks for a new password and removes the security keys.')).toBeTruthy();
    expect(within(group).getByRole('button', { name: 'Remove' }).className).toBe('link quiet-danger');
    await userEvent.click(within(group).getByRole('button', { name: 'Replace recovery words' }));
    await typeBack(await screen.findByRole('dialog', { name: 'Your recovery words' }), 'Next');
    const box = dialogNamed('Replace recovery words');
    expect(within(box).getByText('The old words stop opening this file. Copies and backups of it made before now still open with them.')).toBeTruthy();
  });

  it('warns, without a tick, when removing them leaves one key as the only other way in', async () => {
    const group = await openWords(fakeBackend({ securityKey: {}, securityKeys: [1], recoveryWords: true }));
    await userEvent.click(within(group).getByRole('button', { name: 'Remove' }));
    const box = await screen.findByRole('dialog', { name: 'Remove recovery words' });
    expect(within(box).getByText(/^Your one security key will be the only other way in/)).toBeTruthy();
    expect(within(box).queryByRole('checkbox')).toBeNull();
  });

  it('removes them with the password', async () => {
    const backend = fakeBackend({ recoveryWords: true });
    const group = await openWords(backend);
    await userEvent.click(within(group).getByRole('button', { name: 'Remove' }));
    const box = screen.getByRole('dialog', { name: 'Remove recovery words' });
    await userEvent.type(within(box).getByLabelText(/^Journal password/), 'mine');
    await userEvent.click(within(box).getByRole('button', { name: 'Remove words' }));
    await within(group).findByRole('button', { name: 'Make recovery words' });
    expect(backend.countOf('POST', '/vault/recovery/remove')).toBe(1);
  });
});
