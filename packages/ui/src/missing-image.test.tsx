// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openSettings } from './test-nav.js';

const inEditor = () =>
  within(document.querySelector<HTMLElement>('.editor-body') ?? document.createElement('div'));

afterEach(cleanup);

const toBase64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function bodyWithImage(text: string, blobId: string): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  const image = new Y.XmlElement('attachmentImage');
  image.setAttribute('blobId', blobId);
  doc.getXmlFragment('body').insert(0, [paragraph, image]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

const MISSING = 'f'.repeat(32);

async function openEntryWithMissingImage(backend: FakeBackend) {
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await screen.findByRole('button', { name: 'Add New Journal Entry' });
  await user.click(await screen.findByText('Monday'));
  return user;
}

describe('an entry whose photograph is not here', () => {
  it('says the photograph is missing rather than loading for ever', async () => {
    const backend = fakeBackend();
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Monday',
      bodyState: bodyWithImage('it rained', MISSING),
    });
    await openEntryWithMissingImage(backend);

    expect(await screen.findByText(/Image missing/i)).toBeTruthy();
  });

  it('offers both ways out: put one back, or accept it is gone', async () => {
    const backend = fakeBackend();
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Monday',
      bodyState: bodyWithImage('it rained', MISSING),
    });
    await openEntryWithMissingImage(backend);
    await screen.findByText(/Image missing/i);

    expect(screen.getByRole('button', { name: /Remove it/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Choose an image/i })).toBeTruthy();
  });

  it('leaves the writing alone — the entry is the part that matters', async () => {
    const backend = fakeBackend();
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Monday',
      bodyState: bodyWithImage('it rained and then it stopped', MISSING),
    });
    await openEntryWithMissingImage(backend);

    await screen.findByText(/Image missing/i);
    expect(inEditor().getByText(/it rained and then it stopped/)).toBeTruthy();
  });
});

describe('the list of everything missing', () => {
  async function openAttachments(backend: FakeBackend) {
    const user = userEvent.setup();
    await openSettings(backend, 'Storage');
    await screen.findByRole('heading', { name: 'Space used' });
    await screen.findByText(/stored in this journal|does not contain any images/);
    const manage = screen.queryByRole('button', { name: 'Manage attachments…' });
    if (manage === null) return user;
    await user.click(manage);
    await screen.findByRole('heading', { name: 'Files', level: 2 });
    return user;
  }

  it('gathers them in one place, because an import leaves them in batches', async () => {
    const backend = fakeBackend();
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Monday',
      bodyState: bodyWithImage('it rained', MISSING),
    });
    backend.seed({
      docId: 'b'.repeat(32),
      title: 'Tuesday',
      bodyState: bodyWithImage('it stopped', 'e'.repeat(32)),
    });
    await openAttachments(backend);

    const heading = await screen.findByText(/2 images are missing/i);
    const card = within(heading.closest('article') as HTMLElement);
    expect(card.getByText('Monday')).toBeTruthy();
    expect(card.getByText('Tuesday')).toBeTruthy();
  });

  it('names every entry showing the gap, not a count', async () => {
    const backend = fakeBackend();
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Monday',
      bodyState: bodyWithImage('it rained', MISSING),
    });
    backend.seed({
      docId: 'b'.repeat(32),
      title: 'Tuesday',
      bodyState: bodyWithImage('it stopped', MISSING),
    });
    await openAttachments(backend);

    const heading = await screen.findByText(/One image is missing/i);
    const card = within(heading.closest('article') as HTMLElement);
    expect(card.getByRole('button', { name: 'Monday' })).toBeTruthy();
    expect(card.getByRole('button', { name: 'Tuesday' })).toBeTruthy();
  });

  it('offers to fill the gap from here, not only inside the entry', async () => {
    const backend = fakeBackend();
    backend.seed({
      docId: 'a'.repeat(32),
      title: 'Monday',
      bodyState: bodyWithImage('it rained', MISSING),
    });
    await openAttachments(backend);

    const heading = await screen.findByText(/One image is missing/i);
    const card = within(heading.closest('article') as HTMLElement);
    expect(card.getByRole('button', { name: /Choose an image/i })).toBeTruthy();
  });

  it('opens an entry it names', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', bodyState: bodyWithImage('it rained', MISSING) });
    const user = userEvent.setup();
    await openAttachments(backend);
    const heading = await screen.findByText(/One image is missing/i);
    await user.click(within(heading.closest('article') as HTMLElement).getByRole('button', { name: 'Monday' }));
    expect(((await screen.findByRole('textbox', { name: 'Title' })) as HTMLInputElement).value).toBe('Monday');
  });

  it('hides when asked, until the journal is locked', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', bodyState: bodyWithImage('it rained', MISSING) });
    const user = userEvent.setup();
    await openAttachments(backend);

    const heading = await screen.findByText(/One image is missing/i);
    await user.click(within(heading.closest('article') as HTMLElement).getByRole('button', { name: 'Hide this notice' }));
    expect(screen.queryByText(/One image is missing/i)).toBeNull();
  });

  it('says nothing at all when nothing is missing', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', bodyState: '' });
    await openAttachments(backend);

    expect(screen.queryByText(/images are missing/i)).toBeNull();
    expect(screen.queryByText(/One image is missing/i)).toBeNull();
    expect(screen.queryByText(/refers? to (is|are) missing/i)).toBeNull();
  });
});
