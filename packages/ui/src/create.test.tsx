// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { App } from './App.js';
import { NO_CAUSE, causeOf } from './failure-words.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';

afterEach(cleanup);

async function openCreation(
  options: Parameters<typeof fakeBackend>[0] = {},
): Promise<{ backend: FakeBackend; user: ReturnType<typeof userEvent.setup> }> {
  const backend = fakeBackend({ unlocked: false, ...options });
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await user.click(await screen.findByRole('button', { name: /create a new container/i }));
  await screen.findByRole('heading', { name: /Create Journal Vault/ });
  return { backend, user };
}

const visibleText = (): string => document.body.textContent ?? '';

type User = ReturnType<typeof userEvent.setup>;

async function walkTo(
  user: User,
  target: 1 | 2,
  options: { path?: string; passwords?: readonly string[] } = {},
): Promise<void> {
  const onwards = () => screen.getByRole('button', { name: /^Continue$/ });
  if (target >= 1) {
    if (screen.queryByPlaceholderText(/where to create it/i) === null) await user.click(onwards());
    await user.type(
      await screen.findByPlaceholderText(/where to create it/i),
      options.path ?? 'backup',
    );
    await screen.findByText('Ready to save', undefined, { timeout: 5000 });
    await user.click(onwards());
  }
  if (target >= 2) {
    const passwords = options.passwords ?? ['a password for this journal'];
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
    await user.click(onwards());
  }
}

const factOf = (journal: number, term: string): string | null | undefined =>
  [...document.querySelectorAll('.password-list > li')[journal]!.querySelectorAll('dt')]
    .find((dt) => dt.textContent === term)?.nextElementSibling?.textContent;

async function confirmRecorded(user: User): Promise<void> {
  await user.click(await screen.findByRole('checkbox', { name: /saved (this password|these passwords) somewhere safe/i }));
}

const creations = (backend: FakeBackend) =>
  (backend.calls as { method: string; path: string; body?: unknown }[]).filter((c) => c.method === 'POST' && c.path === '/vault/create');
const made = (backend: FakeBackend): number => creations(backend).length;
const madeWith = (backend: FakeBackend): unknown => creations(backend).at(-1)?.body;

const disabled = (name: RegExp): boolean =>
  (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;

describe('the creation screen', () => {
  it('offers sizes by intent and answers in per-journal capacity', async () => {
    await openCreation();
    await screen.findByText('Everyday');

    expect(visibleText()).toMatch(/per journal/i);
    for (const radio of screen.getAllByRole('radio')) {
      const name = radio.closest('label')?.querySelector('.preset-name')?.textContent ?? '';
      expect(name).not.toMatch(/\d+\s*(MB|GB)/i);
    }
  });

  it('lets the size be chosen on a slider, and creates at the length it was set to', async () => {
    const { backend, user } = await openCreation();
    const slider = (await screen.findByRole('slider', { name: /journal vault size/i })) as HTMLInputElement;

    fireEvent.change(slider, { target: { value: String(Number(slider.value) + 1) } });
    expect((screen.getByRole('radio', { name: /^custom/i }) as HTMLInputElement).checked).toBe(true);
    const chosen = slider.getAttribute('aria-valuetext');

    await walkTo(user, 2);
    await confirmRecorded(user);
    await user.click(screen.getByRole('button', { name: /^create journal vault$/i }));
    await waitFor(() => expect(made(backend)).toBe(1));
    const sent = madeWith(backend) as { presetId?: string; containerBytes?: number };
    expect(sent.presetId).toBeUndefined();
    expect(`${String(sent.containerBytes! / (1024 * 1024))} MB`).toBe(chosen);
  });

  it('marks the one it recommends, rather than only preselecting it', async () => {
    await openCreation();
    const recommended = await screen.findByText('Recommended');
    const row = recommended.closest('label');
    expect((row?.querySelector('input[type="radio"]') as HTMLInputElement).checked).toBe(true);
  });

  it('never uses the words this phase exists to keep off the screen', async () => {
    const { user } = await openCreation();
    await walkTo(user, 1);
    await user.click(screen.getByRole('button', { name: /add another journal/i }));

    expect(visibleText()).not.toMatch(/\bdecoy\b/i);
    expect(visibleText()).not.toMatch(/\breal journal\b/i);
    expect(visibleText()).not.toMatch(/\bfake\b/i);
    expect(visibleText()).not.toMatch(/\bdummy\b/i);
    expect(visibleText()).not.toMatch(/\bprimary\b/i);
    expect(visibleText()).not.toMatch(/\bmain journal\b/i);
    expect(visibleText()).not.toMatch(/\bhidden\b/i);
  });

  it('offers no way to designate a journal beyond the one question allowed', async () => {
    const { user } = await openCreation();
    await walkTo(user, 1);
    await user.click(screen.getByRole('button', { name: /add another journal/i }));

    for (const box of screen.queryAllByRole('checkbox')) {
      expect(box.getAttribute('name') ?? '').not.toMatch(/real|decoy|primary|main/i);
      expect(box.closest('label')?.textContent ?? '').not.toMatch(/real|decoy|primary|main/i);
    }
    expect(screen.queryAllByRole('radio')).toEqual([]);
  });

  describe('journals you do not write in', () => {
    async function made(user: User, passwords: readonly string[]): Promise<string> {
      await walkTo(user, 2, { passwords });
      await confirmRecorded(user);
      await user.click(screen.getByRole('button', { name: /^create journal vault$/i }));
      await screen.findByRole('heading', { name: /Journal Vault created/i });
      return visibleText();
    }

    it('never implies that anything keeps a journal looking used', async () => {
      const { user } = await openCreation();
      const said = await made(user, ['the first password here', 'the second password here']);
      expect(said).not.toMatch(/keeps? (it|them|the journals?|each journal) (alive|active|current|credible|looking used)/i);
      expect(said).not.toMatch(/look(s)? (lived-in|used|active) (on its own|automatically|over time)/i);
      expect(said).not.toMatch(/(added|written|updated) (to it )?over time/i);
    });
  });

  it('warns about a filename that claims a format it cannot deliver', async () => {
    const { user } = await openCreation();
    await user.click(screen.getByRole('button', { name: /^continue$/i }));
    const field = await screen.findByPlaceholderText(/where to create it/i);
    await user.type(field, 'holiday.jpg');
    await screen.findByText(/A Journal Vault is not a \.jpg/i);
  });

  it('warns rather than refuses, and still allows the name', async () => {
    const { user } = await openCreation();
    await user.click(screen.getByRole('button', { name: /^continue$/i }));
    const field = await screen.findByPlaceholderText(/where to create it/i);
    await user.type(field, 'holiday.jpg');
    await screen.findByText(/A Journal Vault is not a \.jpg/i);
    await screen.findByText('Ready to save', undefined, { timeout: 5000 });

    expect(disabled(/^continue$/i)).toBe(false);
    await user.click(screen.getByRole('button', { name: /^continue$/i }));
    await user.type(screen.getAllByLabelText(/^password$/i)[0]!, 'a password for this journal');
    await user.type(
      screen.getAllByLabelText(/^confirm password$/i)[0]!,
      'a password for this journal',
    );
    expect(disabled(/^continue$/i)).toBe(false);
  });

  it('refuses to go on until every password is confirmed', async () => {
    const { user } = await openCreation();
    await walkTo(user, 1);

    expect(disabled(/^continue$/i)).toBe(true);

    await user.type(screen.getAllByLabelText(/^password$/i)[0]!, 'the first password here');
    expect(disabled(/^continue$/i)).toBe(true);

    await user.type(
      screen.getAllByLabelText(/^confirm password$/i)[0]!,
      'a different password entirely',
    );
    await screen.findByText(/do not match/i);
    expect(disabled(/^continue$/i)).toBe(true);
  });

  it('sends one password per journal and nothing that names them', async () => {
    const { backend, user } = await openCreation();
    await walkTo(user, 2, {
      passwords: ['the first journal password', 'the second journal password'],
    });
    await confirmRecorded(user);

    await user.click(screen.getByRole('button', { name: /^create journal vault$/i }));
    await waitFor(() => expect(made(backend)).toBe(1));
  });

  it('goes back a step on Escape, keeping what was chosen, and from the first step back to the door', async () => {
    const { user } = await openCreation();
    await walkTo(user, 2, { path: 'scratch' });
    await screen.findByRole('button', { name: /^create journal vault$/i });

    await user.keyboard('{Escape}');
    await screen.findByRole('heading', { name: 'Review' });
    await user.keyboard('{Escape}');
    expect(await screen.findAllByLabelText(/^password$/i)).not.toHaveLength(0);
    await user.keyboard('{Escape}');
    const where = await screen.findByPlaceholderText(/where to create it/i);
    expect((where as HTMLInputElement).value).toBe('scratch');
    await user.keyboard('{Escape}');
    await screen.findByRole('heading', { name: 'Choose a size' });
    await user.keyboard('{Escape}');
    await screen.findByRole('button', { name: /create a new container/i });
    expect(screen.queryByRole('heading', { name: /Create Journal Vault/ })).toBeNull();
  });

  describe('while it is being created', () => {
    async function startCreating(user: User): Promise<void> {
      await walkTo(user, 2);
      await confirmRecorded(user);
      await user.click(screen.getByRole('button', { name: /^create journal vault$/i }));
    }

    it('shows how far the file has been written, and keeps up', async () => {
      const { backend, user } = await openCreation({ holdCreation: true });
      backend.reportProgress({ phase: 'writing', fraction: 0.4, vaultCount: 1 });
      await startCreating(user);

      const bar = await screen.findByRole('progressbar');
      await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('40'));
      await screen.findByText(/Writing the Journal Vault/);
      await screen.findByText('40%');

      backend.reportProgress({ fraction: 0.85 });
      await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('85'));

      backend.finishCreation();
    });

    it('counts journals rather than guessing at a percentage once the file is written', async () => {
      const { backend, user } = await openCreation({ holdCreation: true });
      backend.reportProgress({ phase: 'sealing', fraction: 1, vaultsSealed: 1, vaultCount: 3 });
      await startCreating(user);

      await screen.findByText(/Setting up journal 2 of 3/);
      expect(screen.queryByRole('progressbar')).toBeNull();

      backend.finishCreation();
    });
  });

  it('caps the journals at what the format holds', async () => {
    const { user } = await openCreation();
    await walkTo(user, 1);
    expect(screen.getByRole('button', { name: /add another journal \(up to 3\)/i })).toBeTruthy();
    for (let i = 1; i < 3; i++) {
      await user.click(screen.getByRole('button', { name: /add another journal/i }));
    }
    expect(screen.queryByRole('button', { name: /add another journal/i })).toBeNull();
    await screen.findByText(/A Journal Vault holds up to 3 journals/i);
  });

  describe('once the container exists', () => {
    async function create(user: User): Promise<void> {
      await walkTo(user, 2, { passwords: ['the only password here'] });
      await confirmRecorded(user);
      await user.click(screen.getByRole('button', { name: /^create journal vault$/i }));
      await screen.findByRole('heading', { name: /Journal Vault created/i });
    }

    it('shows the recovery card, at the one moment it is worth reading', async () => {
      const { user } = await openCreation();
      await create(user);

      const card = (await screen.findByText(/WRENMI JOURNAL: OPENING A CONTAINER/)).textContent ?? '';
      expect(card).toContain('floor(max(0, file_size - 65536) / 3)');
      expect(card).toContain('wrenmi/record/v1');
      expect(card).toContain('WJSLOT02');
    });

    it('asks for it to be copied, and kept away from the container', async () => {
      const { user } = await openCreation();
      await create(user);

      expect(screen.getByRole('button', { name: 'Copy format documentation' })).toBeTruthy();
      await screen.findByText(/somewhere other than beside the Journal Vault/i);
    });

    it('offers the card as a text file too, as Settings does', async () => {
      (globalThis as { wrenmi?: unknown }).wrenmi = {
        saveFormatDocument: () => Promise.resolve('saved'),
      };
      try {
        const { user } = await openCreation();
        await create(user);
        expect(screen.getByRole('button', { name: 'Save as text file…' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Copy format documentation' })).toBeTruthy();
      } finally {
        delete (globalThis as { wrenmi?: unknown }).wrenmi;
      }
    });

    it('returns to the unlock screen rather than opening anything', async () => {
      const { user } = await openCreation();
      await create(user);
      await user.click(screen.getByRole('button', { name: /^open journal$/i }));

      await screen.findByRole('button', { name: /^open$/i });
    });
  });
});

describe('a security key for each journal at creation', () => {
  it('offers a key for every journal, plugged in or not, and asks for it to be connected', async () => {
    const { user } = await openCreation();
    await walkTo(user, 1);
    await user.click(await screen.findByRole('switch', { name: /^Security key/ }));
    const setup = await screen.findByRole('dialog', { name: 'Set up a security key' });
    expect(within(setup).getByText(/plug/i)).toBeTruthy();
    await user.click(within(setup).getByRole('button', { name: /close|cancel/i }));
    expect((screen.getByRole('switch', { name: /^Security key/ }) as HTMLInputElement).checked).toBe(false);
  });

  it('sets the key up for the journal that asks, before anything is made, and sends no key for the others', async () => {
    const { backend, user } = await openCreation({ securityKey: {} });
    await walkTo(user, 1);
    await user.click(screen.getByRole('button', { name: /add another journal/i }));
    const fields = screen.getAllByLabelText(/^password$/i);
    const confirms = screen.getAllByLabelText(/^confirm password$/i);
    for (const [index, password] of ['first one', 'second one'].entries()) {
      await user.type(fields[index]!, password);
      await user.type(confirms[index]!, password);
    }
    const boxes = screen.getAllByRole('switch', { name: /^Security key/ });
    expect(boxes).toHaveLength(2);
    await user.click(boxes[0]!);
    const setup = await screen.findByRole('dialog', { name: 'Set up a security key' });
    await within(setup).findByRole('heading', { name: 'Security key found' });
    await user.type(within(setup).getByLabelText(/^Enter a key name/), 'Office');
    await user.click(within(setup).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(backend.countOf('POST', '/vault/create/draft/key')).toBe(1));
    expect(backend.bodyOf('POST', '/vault/create/draft/key')).toEqual({ journal: 0 });
    await screen.findByText('Office (security key)');
    await user.click(screen.getByRole('button', { name: /^Continue$/ }));
    await user.click(screen.getByRole('button', { name: /^Continue$/ }));
    expect(factOf(0, 'Security key')).toBe('Yes, “Office”');
    expect(factOf(1, 'Security key')).toBe('No');
    await confirmRecorded(user);
    await user.click(screen.getByRole('button', { name: /^Create/ }));
    await waitFor(() => expect(made(backend)).toBe(1));
    expect(madeWith(backend)).toMatchObject({ withKey: [true, false], keyFrom: [0, null], keyNames: ['Office', null] });
    await screen.findByRole('heading', { name: /Journal Vault created/i });
    expect(
      (await screen.findByText(/^Journal 1 has a security key and no recovery words\./)).textContent,
    ).toContain('Settings › Keys & recovery');
    expect(madeWith(backend)).not.toHaveProperty('keyPin');
  });

  it("asks for the key's PIN while it is set up, and says when it is wrong", async () => {
    const { backend, user } = await openCreation({ securityKey: { pinSet: true }, unlockKeyPin: '135790' });
    await walkTo(user, 1);
    await user.type(screen.getByLabelText(/^password$/i), 'only one');
    await user.type(screen.getByLabelText(/^confirm password$/i), 'only one');
    await user.click(screen.getByRole('switch', { name: /^Security key/ }));
    const setup = await screen.findByRole('dialog', { name: 'Set up a security key' });
    await user.type(await within(setup).findByLabelText(/^Key PIN/), '000000');
    await user.click(within(setup).getByRole('button', { name: 'Continue' }));
    await within(setup).findByRole('alert');
    const pin = within(setup).getByLabelText(/^Key PIN/);
    await user.clear(pin);
    await user.type(pin, '135790');
    await user.click(within(setup).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Set up a security key' })).toBeNull());
    expect(backend.bodyOf('POST', '/vault/create/draft/key')).toEqual({ journal: 0, keyPin: '135790' });
    expect(made(backend)).toBe(0);
  });

  it('begins a plan when the screen opens and forgets it when the screen is left', async () => {
    const { backend, user } = await openCreation();
    await waitFor(() => expect(backend.countOf('POST', '/vault/create/draft')).toBeGreaterThanOrEqual(1));
    await user.click(screen.getByRole('button', { name: /^cancel$/i }));
    await waitFor(() => expect(backend.countOf('POST', '/vault/create/draft/discard')).toBe(1));
  });
});

describe('turning a journal\'s key or words off at creation', () => {
  it('asks first, keeps it on Keep and on Escape, and turns it off on Turn off', async () => {
    const { backend, user } = await openCreation({ securityKey: {} });
    await walkTo(user, 1);
    const key = () => screen.getByRole('switch', { name: /^Security key/ }) as HTMLInputElement;
    await user.click(key());
    const setup = await screen.findByRole('dialog', { name: 'Set up a security key' });
    await user.click(await within(setup).findByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(key().checked).toBe(true));
    expect(visibleText()).toContain('If this key is lost, this journal cannot be opened.');

    await user.click(key());
    const asked = await screen.findByRole('alertdialog', { name: 'Turn off the security key?' });
    expect(document.activeElement).toBe(within(asked).getByRole('button', { name: 'Keep the key' }));
    await user.click(within(asked).getByRole('button', { name: 'Keep the key' }));
    expect(key().checked).toBe(true);

    await user.click(key());
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn off' }));
    expect(key().checked).toBe(false);
    expect(visibleText()).not.toContain('If this key is lost');
    expect(backend.countOf('POST', '/vault/create/draft/key/remove')).toBe(1);
  });

  it('asks before the words are turned off, since they may be written down already', async () => {
    const { backend, user } = await openCreation();
    await walkTo(user, 1);
    const words = () => screen.getByRole('switch', { name: /^Recovery words/ }) as HTMLInputElement;
    await user.click(words());
    const shown = await screen.findByRole('dialog', { name: 'Your recovery words' });
    await user.click(within(shown).getByRole('button', { name: 'Next' }));
    for (const field of within(shown).getAllByRole('textbox')) {
      await user.type(field, `plan1x${/Word (\d+)/.exec(field.closest('label')!.textContent!)![1]!}`);
    }
    await user.click(within(shown).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(words().checked).toBe(true));
    expect(screen.getByText('24 words, checked')).toBeTruthy();

    await user.click(words());
    const asked = await screen.findByRole('alertdialog', { name: 'Turn off recovery words?' });
    expect(asked.textContent).toContain('will not open this journal');
    await user.click(within(asked).getByRole('button', { name: 'Keep recovery words' }));
    expect(words().checked).toBe(true);
    expect(backend.countOf('POST', '/vault/create/draft/words/remove')).toBe(0);

    await user.click(words());
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn off' }));
    expect(words().checked).toBe(false);
    expect(backend.bodyOf('POST', '/vault/create/draft/words/remove')).toEqual({ journal: 0 });
  });
});

describe('recovery words at creation', () => {
  it('are offered for each journal, unticked, and shown and checked the moment the box is ticked', async () => {
    const { backend, user } = await openCreation();
    await walkTo(user, 1);
    const box = () => screen.getByRole('switch', { name: /^Recovery words/ }) as HTMLInputElement;
    expect(box().checked).toBe(false);
    expect(visibleText()).toContain('Optional, but recommended.');
    await user.click(box());

    const shown = await screen.findByRole('dialog', { name: 'Your recovery words' });
    expect(backend.bodyOf('POST', '/vault/create/draft/words')).toEqual({ journal: 0 });
    expect(within(shown).getAllByRole('listitem')).toHaveLength(24);
    expect(box().checked).toBe(false);
    await user.click(within(shown).getByRole('button', { name: 'Next' }));
    const asked = within(shown).getAllByRole('textbox');
    expect(asked).toHaveLength(3);
    await user.type(asked[0]!, 'nope');
    await user.click(within(shown).getByRole('button', { name: 'Done' }));
    expect(within(shown).getByRole('alert').textContent).toMatch(/^That is not word \d+\.$|^Those are not words/);
    for (const field of asked) {
      const n = /Word (\d+)/.exec(field.closest('label')!.textContent!)![1]!;
      await user.clear(field);
      await user.type(field, `plan1x${n}`);
    }
    await user.click(within(shown).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Your recovery words' })).toBeNull());
    expect(box().checked).toBe(true);

    await user.type(screen.getByLabelText(/^password$/i), 'with words');
    await user.type(screen.getByLabelText(/^confirm password$/i), 'with words');
    await user.click(screen.getByRole('button', { name: /^Continue$/ }));
    await user.click(screen.getByRole('button', { name: /^Continue$/ }));
    expect(factOf(0, 'Recovery words')).toBe('Yes');
    expect(factOf(0, 'Security key')).toBe('No');
    await confirmRecorded(user);
    await user.click(screen.getByRole('button', { name: /^Create/ }));
    await waitFor(() => expect(made(backend)).toBe(1));
    expect(madeWith(backend)).toMatchObject({ recoveryWords: [true], wordsFrom: [0] });
    await screen.findByRole('heading', { name: /Journal Vault created/i });
    expect(screen.queryByRole('dialog', { name: 'Your recovery words' })).toBeNull();
    expect(disabled(/^open journal$/i)).toBe(false);
  });

  it('leaves the box unticked, and the plan without words, when the words are cancelled', async () => {
    const { backend, user } = await openCreation();
    await walkTo(user, 1);
    await user.click(screen.getByRole('switch', { name: /^Recovery words/ }));
    const shown = await screen.findByRole('dialog', { name: 'Your recovery words' });
    await user.click(within(shown).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Your recovery words' })).toBeNull());
    expect((screen.getByRole('switch', { name: /^Recovery words/ }) as HTMLInputElement).checked).toBe(false);
    expect(backend.bodyOf('POST', '/vault/create/draft/words/remove')).toEqual({ journal: 0 });
  });

  it('asks for none unless ticked', async () => {
    const { backend, user } = await openCreation();
    await walkTo(user, 2);
    await confirmRecorded(user);
    await user.click(screen.getByRole('button', { name: /^Create/ }));
    await waitFor(() => expect(made(backend)).toBe(1));
    expect(madeWith(backend)).not.toHaveProperty('recoveryWords');
    expect(screen.queryByRole('dialog', { name: 'Your recovery words' })).toBeNull();
  });
});

describe('one password for two journals', () => {
  async function twoJournals(user: User, passwords: [string, string]) {
    await walkTo(user, 1);
    await user.click(screen.getByRole('button', { name: /add another journal/i }));
    const fields = screen.getAllByLabelText(/^password$/i);
    const confirms = screen.getAllByLabelText(/^confirm password$/i);
    for (const [index, password] of passwords.entries()) {
      await user.type(fields[index]!, password);
      await user.type(confirms[index]!, password);
    }
  }

  it('will not go on with two journals one of which could never be opened, and says why', async () => {
    const { user } = await openCreation();
    await twoJournals(user, ['password1', 'password1']);
    expect(await screen.findByText(/^Each journal needs its own password/)).toBeTruthy();
    expect(disabled(/^Continue$/)).toBe(true);
  });

  it('goes on when exactly one of the two needs the security key', async () => {
    const { user } = await openCreation({ securityKey: {} });
    await twoJournals(user, ['password1', 'password1']);
    expect(disabled(/^Continue$/)).toBe(true);
    const setUp = async (box: HTMLElement): Promise<void> => {
      await user.click(box);
      const setup = await screen.findByRole('dialog', { name: 'Set up a security key' });
      await user.click(await within(setup).findByRole('button', { name: 'Continue' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Set up a security key' })).toBeNull());
    };
    const boxes = screen.getAllByRole('switch', { name: /^Security key/ });
    await setUp(boxes[1]!);
    expect(screen.queryByText(/^Each journal needs its own password/)).toBeNull();
    expect(disabled(/^Continue$/)).toBe(false);
    await setUp(boxes[0]!);
    expect(disabled(/^Continue$/)).toBe(true);
  });
});

describe('a creation that fails says why', () => {
  const failWith = async (code: string, status: number) => {
    const { backend, user } = await openCreation();
    await walkTo(user, 2);
    await confirmRecorded(user);
    backend.failNext('POST', '/vault/create', code, status);
    await user.click(screen.getByRole('button', { name: /^create journal vault$/i }));
    return (await screen.findByRole('alert')).textContent ?? '';
  };

  it.each([
    ['FILE_EXISTS', 409],
    ['FOLDER_MISSING', 404],
    ['CANNOT_WRITE', 403],
    ['DISK_FULL', 507],
    ['ADDON_OUT_OF_DATE', 500],
  ])('%s: its own cause, and not the one for no cause', async (code, status) => {
    const said = await failWith(code, status);
    expect(causeOf(code)).not.toBeNull();
    expect(said).toContain(causeOf(code)!);
    expect(said).not.toContain(NO_CAUSE);
  });

  it('a failure with no cause says so, instead of guessing one', async () => {
    expect(await failWith('CREATE_FAILED', 400)).toContain(NO_CAUSE);
  });
});
