// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';
import type { ImageMetadataDetail, StoredAttachment } from '@wrenmi/api-contract';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openSettings } from './test-nav.js';

afterEach(cleanup);

beforeAll(() => {
  URL.createObjectURL ??= () => 'blob:picture';
  URL.revokeObjectURL ??= () => undefined;
});

const PICTURE = 'a'.repeat(32);

const DETAILS: readonly ImageMetadataDetail[] = [
  { id: 'exif:0:271', group: 'camera', label: 'Camera maker', value: 'TestCam', kind: 'text', edit: 'TestCam' },
  { id: 'exif:exif:36867', group: 'when', label: 'Date taken', value: '14 Jul 2019, 11:32:08', kind: 'date', edit: '2019-07-14 11:32:08' },
  { id: 'gps:location', group: 'location', label: 'Location', value: '51.47797° N, 0.00147° W', kind: 'location', edit: '51.477967, -0.001469' },
  { id: 'exif:exif:37500', group: 'camera', label: 'Maker notes', value: "The camera maker's own data (2 KB)", kind: 'fixed' },
];

function stored(extra: Partial<StoredAttachment> = {}): readonly [string, StoredAttachment] {
  return [
    PICTURE,
    {
      blobId: PICTURE,
      mediaType: 'image/jpeg',
      byteLength: 4_000_000,
      createdAt: 1_756_000_000_000,
      storedAs: 'as-supplied',
      metadata: 'present',
      name: 'Harbour.jpg',
      references: 1,
      ...extra,
    },
  ];
}

function bodyWithPicture(): string {
  const doc = new Y.Doc();
  const image = new Y.XmlElement('attachmentImage');
  image.setAttribute('blobId', PICTURE);
  doc.getXmlFragment('body').insert(0, [image]);
  return btoa(Array.from(Y.encodeStateAsUpdate(doc), (b) => String.fromCharCode(b)).join(''));
}

async function openPictureMenu(backend: FakeBackend) {
  const user = userEvent.setup();
  backend.seed({ docId: 'e'.repeat(32), title: 'Monday', bodyState: bodyWithPicture() });
  render(<App transport={backend} />);
  await user.click(await screen.findByText('Monday'));
  await waitFor(() => expect(document.querySelector('.editor-body .inline-image img')).not.toBeNull());
  fireEvent.contextMenu(document.querySelector<HTMLElement>('.editor-body .inline-image')!, { clientX: 10, clientY: 10 });
  await screen.findByRole('menu', { name: 'Image' });
  return user;
}

const row = (label: string): HTMLElement =>
  screen.getAllByTestId('image-meta-row').find((r) => r.querySelector('.image-meta-label')?.textContent === label)!;

describe("a picture's details, from its own menu", () => {
  it('offers Details… only on a picture that carries some', async () => {
    await openPictureMenu(fakeBackend({ storage: [stored()] }));
    await waitFor(() => expect(screen.queryByText('Working out the savings…')).toBeNull());
    expect(screen.queryByRole('menuitem', { name: 'Details…' })).toBeNull();
  });

  it('shows them grouped, edits one and removes another, and the picture follows the new file', async () => {
    const backend = fakeBackend({ storage: [stored()], imageMetadata: { [PICTURE]: DETAILS } });
    const user = await openPictureMenu(backend);
    await user.click(await screen.findByRole('menuitem', { name: 'Details…' }));

    const dialog = await screen.findByRole('dialog', { name: 'Details' });
    await within(dialog).findByText('TestCam');
    for (const group of ['Camera', 'Dates', 'Location']) expect(within(dialog).getByRole('region', { name: group })).toBeTruthy();
    expect(within(row('Maker notes')).queryByRole('button', { name: /Edit/ })).toBeNull();
    expect(within(row('Maker notes')).getByRole('button', { name: 'Remove Maker notes' })).toBeTruthy();

    await user.click(within(row('Camera maker')).getByRole('button', { name: 'Edit Camera maker' }));
    const field = within(dialog).getByRole('textbox', { name: 'Camera maker' });
    await user.clear(field);
    await user.type(field, 'Other Cam');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await within(dialog).findByText('Other Cam');
    expect(backend.bodyOf('POST', `/attachments/${PICTURE}/metadata`)).toEqual({ id: 'exif:0:271', value: 'Other Cam' });

    await user.click(within(row('Location')).getByRole('button', { name: 'Remove Location' }));
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(within(dialog).queryByText('Location')).toBeNull());

    const posts = backend.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/metadata'));
    expect(posts).toHaveLength(2);
    expect(posts[1]!.path).not.toContain(PICTURE);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull());
    expect(document.querySelector('.editor-body .inline-image img')).not.toBeNull();
  });

  it('says why a value is refused and keeps the field open', async () => {
    const backend = fakeBackend({ storage: [stored()], imageMetadata: { [PICTURE]: DETAILS } });
    const user = await openPictureMenu(backend);
    await user.click(await screen.findByRole('menuitem', { name: 'Details…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Details' });
    await within(dialog).findByText('TestCam');

    await user.click(within(row('Date taken')).getByRole('button', { name: 'Edit Date taken' }));
    const field = within(dialog).getByRole('textbox', { name: 'Date taken' });
    await user.clear(field);
    await user.type(field, 'yesterday');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await within(dialog).findByText('That value is not one this detail can hold.');
    expect(within(dialog).getByRole('textbox', { name: 'Date taken' })).toBeTruthy();
  });
});

describe("a picture's details, from Existing attachments", () => {
  it('opens from the row and stays open while the list follows each change', async () => {
    const backend = fakeBackend({ storage: [stored()], imageMetadata: { [PICTURE]: DETAILS } });
    const user = userEvent.setup();
    await openSettings(backend, 'Storage');
    await user.click(await screen.findByRole('button', { name: 'Manage attachments…' }));
    await screen.findByRole('heading', { name: 'Files', level: 2 });

    await user.click(await screen.findByRole('button', { name: 'Actions for this file' }));
    await user.click(screen.getByRole('menuitem', { name: 'Details…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Details' });
    expect(within(dialog).getByText('Harbour.jpg')).toBeTruthy();
    await within(dialog).findByText('TestCam');

    await user.click(within(row('Camera maker')).getByRole('button', { name: 'Remove Camera maker' }));
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(within(dialog).queryByText('TestCam')).toBeNull());
    await waitFor(() => expect(backend.countOf('GET', '/attachments')).toBeGreaterThan(1));
    expect(screen.getByRole('dialog', { name: 'Details' })).toBe(dialog);
  });
});
