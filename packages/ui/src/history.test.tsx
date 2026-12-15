// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { changesLine, dayGroup, levelWith } from './EntryHistory.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { call } from './transport.js';
import { openSettings } from './test-nav.js';

afterEach(cleanup);

const inEditor = () => within(document.querySelector<HTMLElement>('.editor-body') ?? document.createElement('div'));

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function bodyStateOf(text: string): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('body').insert(0, [paragraph]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

const MONDAY = 'a'.repeat(32);

async function openHistory(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(screen.getByRole('button', { name: 'History' })).toHaveProperty('disabled', false));
  await user.click(screen.getByRole('button', { name: 'History' }));
}

async function openMonday(backend: FakeBackend) {
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await user.click(await screen.findByText('Monday'));
  await waitFor(() => expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Monday'));
  return user;
}

async function write(user: ReturnType<typeof userEvent.setup>, after: string, typed: string, backend: FakeBackend) {
  const before = backend.countOf('PATCH', `/entries/${MONDAY}`);
  await user.click(inEditor().getByText(after, { exact: false }));
  await user.keyboard(typed);
  await waitFor(() => expect(backend.countOf('PATCH', `/entries/${MONDAY}`)).toBeGreaterThan(before), { timeout: 3_000 });
}

describe('the editor says when a writing session begins', () => {
  it('on the first save after the entry is opened, and not on the saves after it', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('it rained') });
    const user = await openMonday(backend);

    await write(user, 'it rained', ' all day', backend);
    expect(backend.bodyOf('PATCH', `/entries/${MONDAY}`)).toMatchObject({ startsSession: true });

    await write(user, 'all day', ' long', backend);
    expect(backend.bodyOf('PATCH', `/entries/${MONDAY}`)).not.toHaveProperty('startsSession');
  });
});

describe('the history window', () => {
  async function withOneVersion() {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('it rained') });
    const user = await openMonday(backend);
    await write(user, 'it rained', ' all day', backend);
    await openHistory(user);
    const dialog = await screen.findByRole('dialog', { name: 'Earlier versions' });
    return { backend, user, dialog };
  }

  it('lists the version kept before the session, and compares it with the entry now', async () => {
    const { dialog } = await withOneVersion();
    const versions = within(dialog).getByRole('list', { name: 'Versions' });
    expect(within(versions).getAllByRole('button')).toHaveLength(1);
    expect(within(versions).getByText(/Before you wrote/)).toBeTruthy();

    const was = await within(dialog).findByRole('group', { name: "This version's text" });
    const now = within(dialog).getByRole('group', { name: "The entry's text now" });
    expect(within(dialog).getByRole('heading', { name: 'This version' })).toBeTruthy();
    expect(within(dialog).getByText('Current version')).toBeTruthy();
    expect(was.textContent).toContain('it rained');
    expect(was.querySelector('mark.removed')?.textContent).toBe('it rained');
    expect(now.querySelector('mark.added')?.textContent).toContain('all day');
    expect(was.textContent).not.toContain('all day');
    expect(within(versions).getByRole('heading', { name: /^(Today|Earlier)$/ })).toBeTruthy();
  });

  it('is looked at and not changed in reading mode, and says how to change it', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('it rained') });
    const user = await openMonday(backend);
    await write(user, 'it rained', ' all day', backend);
    await user.click(within(screen.getByRole('group', { name: 'Editing' })).getByRole('button', { name: 'Reading' }));
    await openHistory(user);
    const dialog = await screen.findByRole('dialog', { name: 'Earlier versions' });

    expect(within(dialog).getByRole('note').textContent).toMatch(/Reading mode is on\. You can look at versions but not restore or remove them\./);
    await within(dialog).findByRole('group', { name: "This version's text" });
    for (const name of ['Restore this version', 'Forget this version', 'Forget all earlier versions']) {
      expect((within(dialog).getByRole('button', { name }) as HTMLButtonElement).disabled, name).toBe(true);
    }
  });

  it('restores a version into the open entry, and keeps what it replaced', async () => {
    const { backend, user, dialog } = await withOneVersion();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Restore this version' })).toHaveProperty('disabled', false));
    await user.click(within(dialog).getByRole('button', { name: 'Restore this version' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Earlier versions' })).toBeNull());
    await waitFor(() => expect(inEditor().getByText('it rained')).toBeTruthy());
    expect(inEditor().queryByText(/all day/)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'History' }));
    const again = await screen.findByRole('dialog', { name: 'Earlier versions' });
    expect(within(within(again).getByRole('list', { name: 'Versions' })).getAllByRole('button')).toHaveLength(2);
    expect(within(again).getByText(/Before a restore/)).toBeTruthy();
    expect(backend.countOf('POST', '/restore')).toBe(1);
  });

  it('forgets this entry’s versions only after asking', async () => {
    const { backend, user, dialog } = await withOneVersion();
    await user.click(within(dialog).getByRole('button', { name: 'Forget all earlier versions' }));
    expect(backend.countOf('DELETE', '/versions')).toBe(0);
    await user.click(within(dialog).getByRole('button', { name: 'Forget them' }));
    await waitFor(() => expect(within(dialog).getByText('No earlier versions of this entry are kept.')).toBeTruthy());
    expect(backend.countOf('DELETE', `/entries/${MONDAY}/versions`)).toBe(1);
  });

  it('says on each version what the session after it changed', async () => {
    const { dialog } = await withOneVersion();
    const versions = within(dialog).getByRole('list', { name: 'Versions' });
    expect(within(versions).getByText(/^Changed after it: /)).toBeTruthy();
  });

  it('forgets one version on its own, only after asking, and keeps the others', async () => {
    const { backend, user, dialog } = await withOneVersion();
    await user.click(within(dialog).getByRole('button', { name: 'Forget this version' }));
    expect(backend.countOf('DELETE', '/versions')).toBe(0);
    expect(within(dialog).getByRole('group', { name: 'Forget this version' })).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Forget it' }));
    await waitFor(() => expect(within(dialog).getByText('No earlier versions of this entry are kept.')).toBeTruthy());
    expect(backend.countOf('DELETE', `/entries/${MONDAY}/versions/`)).toBe(1);
  });

  it('is greyed out, saying why, until a version is kept', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('untouched') });
    const user = await openMonday(backend);
    const history = screen.getByRole('button', { name: 'History' });
    await waitFor(() => expect(history).toHaveProperty('disabled', true));
    expect(history.parentElement?.getAttribute('title')).toBe('No earlier versions yet');

    await write(user, 'untouched', ' now', backend);
    await waitFor(() => expect(screen.getByRole('button', { name: 'History' })).toHaveProperty('disabled', false));
    expect(screen.getByRole('button', { name: 'History' }).parentElement?.hasAttribute('title')).toBe(false);
  });

  it('is not drawn while the journal keeps no versions', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('it rained') });
    await call(backend, 'PATCH', '/settings', { writing: { keepVersions: false } });
    await openMonday(backend);
    await screen.findByRole('button', { name: 'Copy link' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'History' })).toBeNull());
  });
});

describe('the setting, beside the journal’s size', () => {
  it('is on by default, and switching it off is saved', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Versions');
    const keep = await screen.findByRole('switch', { name: /Keep earlier versions/ });
    expect(keep).toHaveProperty('checked', true);
    await userEvent.click(keep);
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ writing: { keepVersions: false } }));
    expect(screen.getByText(/When off:/, { selector: 'strong' }).parentElement?.textContent).toContain('No new versions are kept');
  });

  it('weighs what is kept, and forgets it all only after asking', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('one') });
    await backend.request('PATCH', `/entries/${MONDAY}`, { bodyState: bodyStateOf('two'), startsSession: true });
    await openSettings(backend, 'Versions');
    expect(await screen.findByText(/Earlier versions use .* \(1 version\)/)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Forget all earlier versions' }));
    expect(backend.countOf('DELETE', '/entries/versions')).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: 'Forget them' }));
    expect(await screen.findByText('No earlier versions are kept.')).toBeTruthy();
    expect(backend.countOf('DELETE', '/entries/versions')).toBe(1);
  });
});

describe('the two sides scrolling together', () => {
  it('keeps shared lines level, and slides evenly between them', () => {
    const from = [0, 100, 1_000];
    const to = [0, 300, 1_200];
    expect(levelWith(0, from, to)).toBe(0);
    expect(levelWith(100, from, to)).toBe(300);
    expect(levelWith(50, from, to)).toBe(150);
    expect(levelWith(550, from, to)).toBe(750);
    expect(levelWith(100, [0, 100, 100, 1_000], [0, 300, 320, 1_200])).toBe(320);
  });
});

describe('the list, by day', () => {
  it('puts a version kept today under Today, and one kept before under Earlier', () => {
    const now = new Date(2026, 10, 23, 15, 0).getTime();
    expect(dayGroup(new Date(2026, 10, 23, 0, 5).getTime(), now)).toBe('Today');
    expect(dayGroup(new Date(2026, 10, 22, 23, 55).getTime(), now)).toBe('Earlier');
  });
});

describe('a version’s line', () => {
  it('names each field that moved, with both sides, and the icon, and says when nothing visible did', () => {
    expect(
      changesLine({
        words: false,
        icon: true,
        fields: [
          { fieldId: 'a'.repeat(32), name: 'Done', type: 'yesno', before: false, after: true },
          { fieldId: 'b'.repeat(32), name: 'Mood', type: 'text', before: null, after: 'calm' },
          { fieldId: 'c'.repeat(32), name: null, type: null, before: 3, after: null },
        ],
      }),
    ).toBe('Changed after it: Done: no → yes, Mood: empty → calm, a field no longer in this journal: 3 → empty and more');
    expect(changesLine({ words: false, icon: true, fields: [] })).toBe('Changed after it: the icon');
    expect(changesLine({ words: false, icon: false, fields: [] })).toBe('Nothing you can see changed after it');
    expect(changesLine(undefined)).toBeNull();
  });

  const NONE = { link: 0, picture: 0, file: 0, recording: 0 };
  const text = (over: Record<string, unknown>) => ({ words: 0, added: NONE, removed: NONE, formatting: false, ...over });

  it('quotes one short change, counts the words of a longer one, and names what came or went', () => {
    expect(changesLine({ words: true, icon: false, fields: [], text: text({ quote: { kind: 'added', text: '!!!' } }) })).toBe(
      'Changed after it: added “!!!”',
    );
    expect(changesLine({ words: true, icon: false, fields: [], text: text({ quote: { kind: 'removed', text: 'very' }, words: 1 }) })).toBe(
      'Changed after it: removed “very”',
    );
    expect(changesLine({ words: true, icon: false, fields: [], text: text({ words: 2 }) })).toBe('Changed after it: 2 words');
    expect(changesLine({ words: true, icon: false, fields: [], text: text({ words: 0, added: { ...NONE, link: 1 } }) })).toBe(
      'Changed after it: added a link',
    );
    expect(changesLine({ words: true, icon: false, fields: [], text: text({ removed: { ...NONE, picture: 2 } }) })).toBe(
      'Changed after it: removed 2 pictures',
    );
    expect(changesLine({ words: true, icon: false, fields: [], text: text({ formatting: true }) })).toBe('Changed after it: the formatting');
    expect(changesLine({ words: true, title: true, icon: false, fields: [], text: text({}) })).toBe('Changed after it: the title');
    expect(changesLine({ words: true, icon: false, fields: [], text: text({ words: null }) })).toBe('Changed after it: the words');
    expect(
      changesLine({ words: true, title: true, icon: true, fields: [], text: text({ words: 5, added: { ...NONE, file: 1 } }) }),
    ).toBe('Changed after it: the title, 5 words, added a file and more');
  });
});
