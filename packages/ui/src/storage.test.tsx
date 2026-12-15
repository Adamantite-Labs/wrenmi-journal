// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';
import type { StoredAttachment } from '@wrenmi/api-contract';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { breakdown } from './Storage.js';
import { openSettings, goTo } from './test-nav.js';

beforeEach(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

const MB = 1024 * 1024;

function file(id: string, mediaType: string, byteLength: number) {
  const item: StoredAttachment = {
    blobId: id,
    mediaType,
    byteLength,
    createdAt: 1_756_000_000_000,
    storedAs: 'as-supplied',
    metadata: 'unknown',
    name: null,
    references: 1,
  };
  return [id, item] as const;
}

const STORED = [
  file('a'.repeat(32), 'image/jpeg', 4 * MB),
  file('b'.repeat(32), 'image/png', 2 * MB),
  file('c'.repeat(32), 'audio/mpeg', 3 * MB),
  file('d'.repeat(32), 'application/pdf', 1 * MB),
];

const usage = { usedBytes: 20 * MB, regionBytes: 100 * MB, headroomBytes: 78 * MB, fraction: 0.2, warn: false, full: false };

function words(text: string): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('body').insert(0, [paragraph]);
  return btoa(Array.from(Y.encodeStateAsUpdate(doc), (b) => String.fromCharCode(b)).join(''));
}

async function withHistory(backend: FakeBackend): Promise<void> {
  backend.seed({ docId: '1'.repeat(32), title: 'Light', bodyState: words('short') });
  backend.seed({ docId: '2'.repeat(32), title: 'Heavy', bodyState: words('a much longer body of words '.repeat(40)) });
  for (const [id, times] of [['1'.repeat(32), 1], ['2'.repeat(32), 3]] as const) {
    for (let i = 0; i < times; i++) {
      await backend.request('PATCH', `/entries/${id}`, { title: `edit ${String(i)}`, startsSession: true });
    }
  }
}

describe('weighing this journal by kind', () => {
  it('sums the attachments by kind and leaves the rest to entries', () => {
    const weighed = breakdown({
      ...usage,
      attachments: STORED.map(([, a]) => a),
      historyBytes: 2 * MB,
      trashBytes: 1 * MB,
    });
    expect(weighed.kinds).toEqual({ images: 6 * MB, audio: 3 * MB, files: 1 * MB, history: 2 * MB, trash: 1 * MB, entries: 7 * MB });
    expect(weighed.freeBytes).toBe(78 * MB);
  });

  it('counts each file at what it takes, so its share of the pages is not charged to entries (2026-11-04)', () => {
    const files = STORED.map(([, a]) => ({ ...a, storedBytes: Math.round(a.byteLength * 1.06) }));
    const weighed = breakdown({ ...usage, attachments: files, historyBytes: 0, trashBytes: 0 });
    const plain = breakdown({ ...usage, attachments: STORED.map(([, a]) => a), historyBytes: 0, trashBytes: 0 });
    expect(weighed.kinds.images).toBe(Math.round(4 * MB * 1.06) + Math.round(2 * MB * 1.06));
    expect(weighed.kinds.entries).toBeLessThan(plain.kinds.entries);
  });

  it('never adds up to more than is used, and entries never fall below zero', () => {
    const weighed = breakdown({
      ...usage,
      usedBytes: 5 * MB,
      attachments: STORED.map(([, a]) => a),
      historyBytes: 0,
      trashBytes: 0,
    });
    const total = Object.values(weighed.kinds).reduce((sum, n) => sum + n, 0);
    expect(total).toBeLessThanOrEqual(5 * MB);
    expect(weighed.kinds.entries).toBeGreaterThanOrEqual(0);
  });
});

describe('the Storage page', () => {
  it('says how full this journal is, by kind, and that the file keeps its size', async () => {
    await openSettings(fakeBackend({ storage: [...STORED], usage }), 'Storage');
    const legend = await screen.findByRole('list', { name: 'What takes the room in this journal' });
    for (const kind of ['Images', 'Audio', 'Files', 'Entries', 'Free']) expect(within(legend).getByText(kind)).toBeTruthy();
    expect(screen.getByText(/The container file does not shrink/)).toBeTruthy();
    expect(within(legend).queryByRole('button', { name: /Entries/ })).toBeNull();
  });

  it('opens Existing attachments filtered to the kind pressed', async () => {
    const user = userEvent.setup();
    await openSettings(fakeBackend({ storage: [...STORED], usage }), 'Storage');
    const legend = await screen.findByRole('list', { name: 'What takes the room in this journal' });
    await user.click(within(legend).getByRole('button', { name: /Audio/ }));
    await screen.findByRole('heading', { name: 'Files', level: 2 });
    expect((screen.getByRole('combobox', { name: /Filter/ }) as HTMLSelectElement).value).toBe('audio');
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(1));

    await user.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name: 'Storage' }));
    await user.click(within(await screen.findByRole('list', { name: 'What takes the room in this journal' })).getByRole('button', { name: /Files/ }));
    await waitFor(() => expect((screen.getByRole('combobox', { name: /Filter/ }) as HTMLSelectElement).value).toBe('files'));
  });

  it('opens the heaviest histories from History, and clears one only after asking', async () => {
    const user = userEvent.setup();
    const backend = fakeBackend({ usage });
    await withHistory(backend);
    await openSettings(backend, 'Storage');
    const legend = await screen.findByRole('list', { name: 'What takes the room in this journal' });
    await user.click(within(legend).getByRole('button', { name: /History/ }));

    const list = await screen.findByRole('list', { name: 'Entries by the room their history takes' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => within(row).getAllByRole('button')[0]!.textContent)).toEqual(['edit 2', 'edit 0']);

    await user.click(within(rows[0]!).getByRole('button', { name: 'Clear history…' }));
    expect(backend.countOf('DELETE', '/versions')).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1));
    expect(backend.calls.some((c) => c.method === 'DELETE' && c.path.endsWith(`/entries/${'2'.repeat(32)}/versions`))).toBe(true);
  });

  it('keeps the size of the container, and its kept previous copy, on the Storage page', async () => {
    await openSettings(fakeBackend({ usage }), 'Storage');
    expect(await screen.findByRole('region', { name: 'Journal size' })).toBeTruthy();
  });

  it('leaves the preferences for adding files on Attachments', async () => {
    await openSettings(fakeBackend(), 'Pictures');
    expect(await screen.findByRole('region', { name: 'Image metadata' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Journal size' })).toBeNull();
  });
});

describe('one press from the journal', () => {
  it('opens Storage from the sidebar’s usage line', async () => {
    const user = userEvent.setup();
    render(<App transport={fakeBackend({ usage })} />);
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    await user.click(await screen.findByRole('button', { name: /This journal is 20% full/ }));
    expect(await screen.findByRole('heading', { name: 'Storage', level: 2 })).toBeTruthy();
  });
});

describe('Make the container bigger… opens the resize', () => {
  it('keeps one action at the top of the Storage page, and the resize in its own section', async () => {
    await openSettings(fakeBackend({ usage }), 'Storage');
    await screen.findByRole('button', { name: 'Free up space…' });
    expect(screen.queryByRole('button', { name: /Make room|See what takes space/ })).toBeNull();
    const size = screen.getByRole('region', { name: 'Journal size' });
    expect(within(size).getByRole('button', { name: 'Make the container bigger…' })).toBeTruthy();
  });

  it('from the bar across the journal, and only that once', async () => {
    const user = userEvent.setup();
    render(<App transport={fakeBackend({ usage: { ...usage, fraction: 0.75, warn: true } })} />);
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    const bar = await screen.findByRole('status', { name: 'How full this journal is' });
    await user.click(within(bar).getByRole('button', { name: 'Make the container bigger…' }));
    expect(await screen.findByRole('slider', { name: 'New container size' })).toBeTruthy();
    await waitFor(() => expect(document.getElementById('set-journal-size')?.classList.contains('attention')).toBe(true));

    await user.click(screen.getByRole('button', { name: 'Back to the journal' }));
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Settings', level: 1 });
    await goTo('Storage');
    await screen.findByRole('heading', { name: 'Storage', level: 2 });
    expect(screen.queryByRole('slider', { name: 'New container size' })).toBeNull();
  });
});
