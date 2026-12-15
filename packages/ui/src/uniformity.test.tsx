// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { App } from './App.js';
import { searchByTag } from './test-nav.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

const FORBIDDEN = [
  /\bdecoy\b/i,
  /\breal journal\b/i,
  /\breal vault\b/i,
  /\bfake\b/i,
  /\bdummy\b/i,
  /\bprimary\b/i,
  /\bmain journal\b/i,
  /\bhidden\b/i,
  /\bplausible deniability\b/i,
];

const visibleText = (): string => document.body.textContent ?? '';

function attributeSoup(): string {
  const parts: string[] = [];
  for (const element of Array.from(document.querySelectorAll('*'))) {
    for (const attribute of Array.from(element.attributes)) {
      parts.push(attribute.value);
      if (attribute.name.startsWith('data-')) parts.push(attribute.name);
    }
  }
  return parts.join(' ');
}

function assertUniform(where: string): void {
  const text = visibleText();
  const attributes = attributeSoup();
  for (const forbidden of FORBIDDEN) {
    expect(text, `${where}: visible text matched ${String(forbidden)}`).not.toMatch(forbidden);
    expect(attributes, `${where}: an attribute matched ${String(forbidden)}`).not.toMatch(forbidden);
  }
}

const user = () => userEvent.setup();

async function seeded(): Promise<FakeBackend> {
  const backend = fakeBackend({ unlocked: false });
  backend.seed({ docId: '1'.repeat(32), title: 'A day out', tags: ['travel'] });
  backend.seed({ docId: '2'.repeat(32), title: 'Groceries', tags: ['errands'] });
  backend.seed({ docId: '3'.repeat(32), title: 'Old thing', tags: [], deletedAt: 5 });
  return backend;
}

describe('no screen says which kind of journal this is', () => {
  it('holds through the unlock screen', async () => {
    render(<App transport={await seeded()} />);
    await screen.findByRole('button', { name: 'Open' });
    assertUniform('the unlock screen');
  });

  it('holds through the journal, an open entry, and the trash', async () => {
    const backend = await seeded();
    render(<App transport={backend} />);
    await screen.findByRole('button', { name: 'Open' });

    const acting = user();
    await (await acting).type(screen.getByLabelText('Container'), '/somewhere/backup');
    await (await acting).type(screen.getByLabelText('Password'), 'a passphrase');
    await (await acting).click(screen.getByRole('button', { name: 'Open' }));

    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    assertUniform('the journal');

    await (await acting).click(screen.getByRole('button', { name: /^A day out/ }));
    await screen.findByPlaceholderText('Title');
    assertUniform('an open entry');

    const byTag = await searchByTag('travel');
    assertUniform('search by a tag');
    await (await acting).click(within(byTag).getByRole('button', { name: 'Close search' }));

    await (await acting).click(screen.getByRole('button', { name: 'Trash' }));
    await screen.findByText('Old thing');
    assertUniform('the trash');
  });

  it('holds in every state of the usage panel, including the resize warning', async () => {
    const backend = fakeBackend({ usage: { fraction: 0.82, warn: true } });
    render(<App transport={backend} />);
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    assertUniform('the usage panel, warning');

    const acting = await user();
    const panel = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.usage');
      if (found === null) throw new Error('no usage panel yet');
      return found;
    });
    await acting.click(await within(panel).findByRole('button', { name: /Make the container bigger/ }));
    const slider = await screen.findByRole('slider', { name: /New container size/ });
    assertUniform('the resize confirmation');
    fireEvent.change(slider, { target: { value: '1' } });
    await screen.findByText(/the same increase/);
    assertUniform('the resize summary');
  });

  it('holds when a journal is full, which is the most alarming wording there is', async () => {
    const backend = fakeBackend({
      usage: { fraction: 1, warn: true, full: true, headroomBytes: 0, headroomTextEntries: 0 },
    });
    render(<App transport={backend} />);
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    await screen.findAllByText(/This journal is full/);
    await screen.findByRole('alert', { name: 'How full this journal is' });
    assertUniform('a full journal');
  });
});

describe('the checks themselves', () => {
  it('would fail if a badge were added as a class rather than as words', () => {
    document.body.innerHTML = '<div><span class="decoy-badge">Journal</span></div>';
    expect(visibleText()).not.toMatch(/\bdecoy\b/i);
    expect(() => assertUniform('a planted badge')).toThrow(/attribute matched/);
  });

  it('would fail if the word were merely written on screen', () => {
    document.body.innerHTML = '<p>This is a decoy journal.</p>';
    expect(() => assertUniform('planted text')).toThrow(/visible text matched/);
  });
});
