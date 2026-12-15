// @vitest-environment jsdom
import { dateText } from './dates.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openSettings } from './test-nav.js';

afterEach(cleanup);

beforeAll(() => {
  URL.createObjectURL ??= () => 'blob:picture';
  URL.revokeObjectURL ??= () => undefined;
});

const toBase64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function bodyWith(text: string, blobIds: readonly string[] = []): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  const pictures = blobIds.map((blobId) => {
    const image = new Y.XmlElement('attachmentImage');
    image.setAttribute('blobId', blobId);
    return image;
  });
  doc.getXmlFragment('body').insert(0, [paragraph, ...pictures]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

async function storePicture(backend: FakeBackend): Promise<string> {
  const reply = await backend.request('POST', '/attachments', { mediaType: 'image/png', data: 'AAAA' });
  return (reply.body as { blobId: string }).blobId;
}

const tree = () => screen.getByRole('list', { name: 'Notebooks and entries', hidden: true });
const cardOf = (title: string) =>
  within(tree()).getByText(title).closest('.tree-entry') as HTMLElement;

const at = (y: number, m: number, d: number, h: number) => new Date(y, m, d, h).getTime();

async function openJournal(backend: FakeBackend) {
  render(<App transport={backend} />);
  await screen.findByRole('button', { name: 'Add New Journal Entry' });
}

describe('an entry card in the sidebar', () => {
  it('draws a day once, with its month and year, over every entry of that day', async () => {
    const backend = fakeBackend();
    const morning = at(2026, 8, 26, 9);
    const evening = at(2026, 8, 26, 20);
    const earlier = at(2025, 7, 20, 12);
    backend.seed({ docId: 'a'.repeat(32), title: 'Evening', createdAt: evening, updatedAt: evening });
    backend.seed({ docId: 'b'.repeat(32), title: 'Morning', createdAt: morning, updatedAt: morning });
    backend.seed({ docId: 'c'.repeat(32), title: 'Last year', createdAt: earlier, updatedAt: earlier });

    await openJournal(backend);
    await within(tree()).findByText('Evening');

    const days = (title: string) => cardOf(title).querySelector('.card-day')?.textContent ?? null;
    expect(days('Evening')).toBe('26');
    expect(days('Morning')).toBeNull();
    expect(days('Last year')).toBe('20');
    expect(cardOf('Evening').querySelector('.card-year')?.textContent).toBe('2026');
    expect(cardOf('Last year').querySelector('.card-year')?.textContent).toBe('2025');
    expect(cardOf('Morning').querySelector('.when .sr-only')?.textContent).toMatch(/2026/);
  });

  it('shows the body under the title, and the first picture beside it', async () => {
    const backend = fakeBackend();
    const first = await storePicture(backend);
    const second = await storePicture(backend);
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Monday',
      bodyState: bodyWith('Walked around the city.', [first, second]),
      tags: ['daily', 'notes'],
    });

    await openJournal(backend);
    await within(tree()).findByText('Monday');
    const card = cardOf('Monday');
    expect(card.querySelector('.card-excerpt')?.textContent).toBe('Walked around the city.');
    expect(card.querySelector('.card-thumb')?.getAttribute('data-thumbnail')).toBe(first);
    expect(card.querySelectorAll('.card-tag')).toHaveLength(0);
  });

  it('draws no picture for an entry that has none', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Words only', bodyState: bodyWith('Nothing to see.') });
    await openJournal(backend);
    await within(tree()).findByText('Words only');
    expect(cardOf('Words only').querySelector('.card-thumb')).toBeNull();
  });
});

describe('choosing and removing the thumbnail', () => {
  async function openWithTwoPictures() {
    const backend = fakeBackend();
    const first = await storePicture(backend);
    const second = await storePicture(backend);
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Monday',
      bodyState: bodyWith('A day with two pictures.', [first, second]),
    });
    const user = userEvent.setup();
    await openJournal(backend);
    await user.click(await within(tree()).findByText('Monday'));
    await waitFor(() => expect(document.querySelectorAll('.editor-body .inline-image img')).toHaveLength(2));
    return { backend, user, first, second };
  }

  it('makes a picture the thumbnail from its right-click menu', async () => {
    const { backend, user, second } = await openWithTwoPictures();

    const pictures = document.querySelectorAll<HTMLElement>('.editor-body .inline-image');
    fireEvent.contextMenu(pictures[1] as HTMLElement, { clientX: 10, clientY: 10 });
    await user.click(await screen.findByRole('menuitem', { name: "Make this the entry's thumbnail" }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(cardOf('Monday').querySelector('.card-thumb')?.getAttribute('data-thumbnail')).toBe(second),
    );
    expect(document.querySelectorAll('.editor-body .inline-image img')).toHaveLength(2);

    fireEvent.contextMenu(pictures[1] as HTMLElement, { clientX: 10, clientY: 10 });
    expect(await screen.findByRole('menuitem', { name: 'Remove thumbnail image' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: "Make this the entry's thumbnail" })).toBeNull();
    expect(backend.countOf('PATCH', '/entries/')).toBeGreaterThan(0);
  });

  it('removes the thumbnail from the picture itself, when it is the only one', async () => {
    const backend = fakeBackend();
    const only = await storePicture(backend);
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Monday',
      bodyState: bodyWith('A day with one picture.', [only]),
    });
    const user = userEvent.setup();
    await openJournal(backend);
    await user.click(await within(tree()).findByText('Monday'));
    await waitFor(() => expect(document.querySelectorAll('.editor-body .inline-image img')).toHaveLength(1));

    const picture = document.querySelector<HTMLElement>('.editor-body .inline-image') as HTMLElement;
    fireEvent.contextMenu(picture, { clientX: 10, clientY: 10 });
    await user.click(await screen.findByRole('menuitem', { name: 'Remove thumbnail image' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(cardOf('Monday').querySelector('.card-thumb')).toBeNull());
    expect(document.querySelectorAll('.editor-body .inline-image img')).toHaveLength(1);

    fireEvent.contextMenu(picture, { clientX: 10, clientY: 10 });
    expect(await screen.findByRole('menuitem', { name: "Make this the entry's thumbnail" })).toBeTruthy();
  });

  it('takes the thumbnail away and leaves the picture in the entry', async () => {
    const { user } = await openWithTwoPictures();

    await user.click(screen.getByRole('button', { name: 'Remove thumbnail image' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(cardOf('Monday').querySelector('.card-thumb')).toBeNull());
    expect(document.querySelectorAll('.editor-body .inline-image img')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Remove thumbnail image' })).toBeNull();
  });
});

describe('the compact layout', () => {
  it('draws the title, then the date and time on one line under it, and nothing else', async () => {
    const backend = fakeBackend({ view: { entryLayout: 'compact' } });
    const picture = await storePicture(backend);
    const morning = at(2026, 8, 5, 9);
    const evening = at(2026, 8, 5, 20);
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Evening',
      bodyState: bodyWith('Words that stay in the entry.', [picture]),
      tags: ['hiking'],
      createdAt: evening,
      updatedAt: evening,
    });
    backend.seed({ docId: 'b'.repeat(32), title: 'Morning', createdAt: morning, updatedAt: morning });

    await openJournal(backend);
    await within(tree()).findByText('Evening');
    const card = cardOf('Evening');
    expect(card.classList.contains('compact')).toBe(true);
    expect(card.querySelector('.card-meta .card-line')?.textContent).toBe(dateText(morning));
    expect(cardOf('Morning').querySelector('.card-meta .card-line')?.textContent).toBe(dateText(morning));
    expect(card.querySelector('.card-date')).toBeNull();
    expect(card.querySelector('.card-excerpt')).toBeNull();
    expect(card.querySelector('.card-thumb')).toBeNull();
    expect(card.querySelector('.card-tag')).toBeNull();
    expect(card.querySelector('.when')?.textContent).toMatch(/8:00|20:00/);
  });

  it('is chosen in Entry list, and the sidebar behind Settings changes at once', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', bodyState: bodyWith('Some words.') });
    const user = userEvent.setup();
    await openSettings(backend, 'Look & feel');

    const detailed = screen.getByRole('radio', { name: /Detailed/ });
    expect(detailed).toHaveProperty('checked', true);
    expect(cardOf('Monday').querySelector('.card-excerpt')).not.toBeNull();

    await user.click(screen.getByRole('radio', { name: /Compact/ }));
    await waitFor(() => expect(cardOf('Monday').classList.contains('compact')).toBe(true));
    expect(cardOf('Monday').querySelector('.card-excerpt')).toBeNull();
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ view: { entryLayout: 'compact' } });
  });
});
