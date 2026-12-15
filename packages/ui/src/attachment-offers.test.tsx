// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';
import type { StoredAttachment } from '@wrenmi/api-contract';

vi.mock('./optimise.js', async (actual) => ({
  ...(await actual<typeof import('./optimise.js')>()),
  optimiseImage: vi.fn(async (file: Blob) => {
    const bytes = new Uint8Array(Math.floor(file.size * 0.6));
    return { bytes, mediaType: 'image/jpeg', width: 10, height: 10 };
  }),
}));

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openSettings } from './test-nav.js';
import { PRESETS } from './optimise-stored.js';
import {
  OFFICE_SCRUB_LIMIT,
  PRESET_SPENT,
  SAVING_FLOOR,
  metadataOffer,
  presetsMet,
  worthSaving,
} from './attachment-offers.js';
import * as optimise from './optimise.js';

afterEach(cleanup);

beforeAll(() => {
  URL.createObjectURL ??= () => 'blob:picture';
  URL.revokeObjectURL ??= () => undefined;
});

const PICTURE = 'a'.repeat(32);

function stored(extra: Partial<StoredAttachment> = {}): readonly [string, StoredAttachment] {
  return [
    PICTURE,
    {
      blobId: PICTURE,
      mediaType: 'image/jpeg',
      byteLength: 1_000,
      createdAt: 1_756_000_000_000,
      storedAs: 'as-supplied',
      metadata: 'present',
      name: null,
      references: 1,
      ...extra,
    },
  ];
}

describe('the rules', () => {
  it('meets a preset and every gentler one, in the order the menus show them', () => {
    expect(presetsMet('high')).toEqual(['high']);
    expect(presetsMet('balanced')).toEqual(['high', 'balanced']);
    expect(presetsMet('maximum')).toEqual([...PRESETS]);
    for (const none of ['as-supplied', 'custom', 'unknown'] as const) expect(presetsMet(none)).toEqual([]);
  });

  it('counts a saving only past both floors', () => {
    const big = 10_000_000;
    expect(worthSaving(big, big * 0.9)).toBe(true);
    expect(worthSaving(big, big * (1 - SAVING_FLOOR.fraction / 2))).toBe(false);
    expect(worthSaving(3_000, 2_000)).toBe(false);
    expect(worthSaving(100_000, 100_000)).toBe(false);
  });

  it('offers a scrub where details are left, spends it where none are, and leaves out what it cannot rewrite', () => {
    expect(metadataOffer({ metadata: 'present', mediaType: 'image/jpeg' })).toBe('offer');
    expect(metadataOffer({ metadata: 'clean', mediaType: 'image/jpeg' })).toBe('none-left');
    expect(metadataOffer({ metadata: 'unreadable', mediaType: 'audio/mpeg' })).toBe('unreadable');
    expect(metadataOffer({ metadata: 'unsupported', mediaType: 'application/pdf' })).toBe('absent');
    expect(metadataOffer({ metadata: 'unknown', mediaType: 'audio/mp4' })).toBe('offer');
    expect(metadataOffer({ metadata: 'unknown', mediaType: 'image/heic' })).toBe('absent');
    expect(metadataOffer({ metadata: 'unknown', mediaType: 'application/pdf' })).toBe('absent');
  });
});

describe("an office document's details", () => {
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  it('offers the scrub on an office document, even one stored before it was measured', () => {
    expect(metadataOffer({ metadata: 'unknown', mediaType: DOCX })).toBe('offer');
    expect(metadataOffer({ metadata: 'unknown', mediaType: 'application/vnd.oasis.opendocument.spreadsheet' })).toBe('offer');
    expect(metadataOffer({ metadata: 'unknown', mediaType: 'application/msword' })).toBe('absent');
  });

  it('says beside the offer, and after it, that comments and tracked changes stay', async () => {
    const backend = fakeBackend({ storage: [stored({ mediaType: DOCX, byteLength: 2_000_000, name: 'Contract.docx' })] });
    const user = await openManage(backend);
    const offer = within(await rowMenu(user)).getByRole('menuitem', { name: /Remove metadata/ });
    expect(offer.textContent).toContain(OFFICE_SCRUB_LIMIT);
    await user.click(offer);
    await screen.findByText(/Metadata removed from 1 file/);
    expect(screen.getByText(new RegExp(OFFICE_SCRUB_LIMIT))).toBeTruthy();
  });
});

async function openManage(backend: FakeBackend) {
  const user = userEvent.setup();
  await openSettings(backend, 'Storage');
  await screen.findByText(/stored in this journal/);
  await user.click(await screen.findByRole('button', { name: 'Manage attachments…' }));
  await screen.findByRole('heading', { name: 'Files', level: 2 });
  return user;
}

async function rowMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Actions for this file' }));
  const menu = screen.getByRole('menu', { name: 'Actions for this file' });
  await user.click(within(menu).getByRole('menuitem', { name: 'Edit' }));
  return menu;
}

async function barOffers(user: ReturnType<typeof userEvent.setup>): Promise<string[]> {
  const edit = screen.queryByRole('button', { name: 'Edit selected' });
  if (edit === null) return [];
  await user.click(edit);
  return screen.getAllByRole('menuitem').map((item) => item.textContent ?? '');
}

describe('Existing attachments, through the repeat', () => {
  it('does not offer Maximum saving again once a picture is stored at it', async () => {
    const backend = fakeBackend({ storage: [stored({ byteLength: 4_000_000 })] });
    const user = await openManage(backend);

    await user.click(within(await rowMenu(user)).getByRole('menuitem', { name: 'Reduce file size…' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Reduce file size' })).getByRole('button', { name: /Maximum saving/ }));
    await screen.findByText(/1 attachment reduced in size/);
    expect(backend.countOf('POST', '/attachments/replace')).toBe(1);

    const menu = await rowMenu(user);
    expect(within(menu).queryByRole('menuitem', { name: 'Reduce file size…' })).toBeNull();
    expect(within(menu).queryByText(PRESET_SPENT)).toBeNull();

    await user.keyboard('{Escape}');
    await user.keyboard('{Escape}');
    await user.click(screen.getAllByRole('checkbox')[0]!);
    expect((await barOffers(user)).filter((label) => /High quality|Balanced|Maximum saving/.test(label))).toEqual([]);
    expect(backend.countOf('POST', '/attachments/replace')).toBe(1);
  });

  it('still offers a stronger preset to a picture stored at a gentler one', async () => {
    const user = await openManage(fakeBackend({ storage: [stored({ byteLength: 4_000_000, storedAs: 'high' })] }));
    await user.click(within(await rowMenu(user)).getByRole('menuitem', { name: 'Reduce file size…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reduce file size' });
    expect(within(dialog).queryByRole('button', { name: /High quality/ })).toBeNull();
    expect((within(dialog).getByRole('button', { name: /Balanced/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(dialog).getByRole('button', { name: /Maximum saving/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('does not offer Remove metadata again once it has removed it', async () => {
    const backend = fakeBackend({ storage: [stored({ byteLength: 4_000_000 })] });
    const user = await openManage(backend);

    await user.click(within(await rowMenu(user)).getByRole('menuitem', { name: 'Remove metadata' }));
    await screen.findByText(/Metadata removed from 1 file/);

    const again = within(await rowMenu(user)).getByRole('menuitem', { name: /Remove metadata/ });
    expect((again as HTMLButtonElement).disabled).toBe(true);
    expect(again.textContent).toContain('Nothing left to remove');

    await user.keyboard('{Escape}');
    await user.keyboard('{Escape}');
    await user.click(screen.getAllByRole('checkbox')[0]!);
    expect((await barOffers(user)).filter((label) => label.startsWith('Remove metadata'))).toEqual([]);
    expect(backend.countOf('POST', '/attachments/scrub')).toBe(1);
  });

  it('records a scrub that found nothing, so it is not offered a second time', async () => {
    const backend = fakeBackend({ storage: [stored({ byteLength: 2_000, metadata: 'unknown' })] });
    const user = await openManage(backend);

    await user.click(within(await rowMenu(user)).getByRole('menuitem', { name: 'Remove metadata' }));
    await screen.findByText(/1 had none to remove/);
    const again = within(await rowMenu(user)).getByRole('menuitem', { name: /Remove metadata/ });
    expect((again as HTMLButtonElement).disabled).toBe(true);
  });

  it('says a file it could not read cannot be cleaned, instead of offering again', async () => {
    const user = await openManage(
      fakeBackend({ storage: [stored({ mediaType: 'audio/mpeg', metadata: 'unreadable', byteLength: 3_000_000 })] }),
    );
    const item = within(await rowMenu(user)).getByRole('menuitem', { name: /Remove metadata/ });
    expect((item as HTMLButtonElement).disabled).toBe(true);
    expect(item.textContent).toContain('This file could not be read');
  });
});

function bodyWithPicture(copies = 1): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText('the harbour')]);
  const images = Array.from({ length: copies }, () => {
    const image = new Y.XmlElement('attachmentImage');
    image.setAttribute('blobId', PICTURE);
    return image;
  });
  doc.getXmlFragment('body').insert(0, [paragraph, ...images]);
  return btoa(Array.from(Y.encodeStateAsUpdate(doc), (b) => String.fromCharCode(b)).join(''));
}

function storedIds(backend: FakeBackend): string[] {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Uint8Array.from(atob(backend.row('e'.repeat(32))?.bodyState ?? ''), (c) => c.charCodeAt(0)));
  return [...doc.getXmlFragment('body').toString().matchAll(/blobId="([0-9a-f]{32})"/g)].map((m) => m[1]!);
}

async function reduceToMaximum(user: ReturnType<typeof userEvent.setup>, backend: FakeBackend) {
  await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Reduce file size…' }));
  await user.click(await within(await screen.findByRole('dialog', { name: 'Reduce file size' })).findByRole('button', { name: /Maximum saving/ }));
  await waitFor(() => expect(backend.countOf('POST', '/attachments/replace')).toBe(1));
  await screen.findByText(/^Saved /);
}

async function openPictureMenu(backend: FakeBackend, copies = 1) {
  const user = userEvent.setup();
  backend.seed({ docId: 'e'.repeat(32), title: 'Monday', bodyState: bodyWithPicture(copies) });
  render(<App transport={backend} />);
  await user.click(await screen.findByText('Monday'));
  await waitFor(() => expect(document.querySelector('.editor-body .inline-image img')).not.toBeNull());
  const picture = document.querySelector<HTMLElement>('.editor-body .inline-image')!;
  fireEvent.contextMenu(picture, { clientX: 10, clientY: 10 });
  await waitFor(() => expect(screen.queryByText('Working out the savings…')).toBeNull());
  return user;
}

describe('a picture made smaller is never saved back under its old id', () => {
  it('is not taken back by an undo', async () => {
    const backend = fakeBackend({ storage: [stored({ byteLength: 4_000_000 })] });
    const user = await openPictureMenu(backend);
    await reduceToMaximum(user, backend);
    const now = storedIds(backend);
    expect(now).toHaveLength(1);
    expect(now[0]).not.toBe(PICTURE);

    document.querySelector<HTMLElement>('.editor-body .ProseMirror')!.focus();
    await user.keyboard('{Control>}z{/Control}');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(backend.countOf('PATCH', '/entries/')).toBeGreaterThan(0));
    expect(storedIds(backend)).toEqual(now);
  });

  it('moves every copy of it in the open entry, not only the one pressed', async () => {
    const backend = fakeBackend({ storage: [stored({ byteLength: 4_000_000 })] });
    const user = await openPictureMenu(backend, 2);
    await reduceToMaximum(user, backend);
    await user.type(document.querySelector<HTMLElement>('.editor-body .ProseMirror')!, ' more');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(backend.countOf('PATCH', '/entries/')).toBeGreaterThan(0));
    const ids = storedIds(backend);
    expect(ids).toHaveLength(2);
    expect(ids.includes(PICTURE)).toBe(false);
    expect(new Set(ids).size).toBe(1);
  });
});

describe('a picture in reading mode', () => {
  it('has no handles to resize it by', async () => {
    const backend = fakeBackend({ storage: [stored()] });
    const user = userEvent.setup();
    backend.seed({ docId: 'e'.repeat(32), title: 'Monday', bodyState: bodyWithPicture() });
    render(<App transport={backend} />);
    await user.click(await screen.findByText('Monday'));
    await waitFor(() => expect(document.querySelector('.editor-body .inline-image img')).not.toBeNull());
    const editor = () => (document.querySelector('.editor-body .ProseMirror') as unknown as { editor: { commands: { setNodeSelection: (at: number) => boolean }; state: { doc: { descendants: (f: (n: { type: { name: string } }, at: number) => void) => void } } } }).editor;
    const selectPicture = (): void => {
      let at = -1;
      editor().state.doc.descendants((node, pos) => {
        if (node.type.name === 'attachmentImage') at = pos;
      });
      act(() => void editor().commands.setNodeSelection(at));
    };

    selectPicture();
    expect(await screen.findByRole('slider', { name: 'Width on the page' })).toBeTruthy();

    await user.click(within(screen.getByRole('group', { name: 'Editing' })).getByRole('button', { name: 'Reading' }));
    selectPicture();
    await waitFor(() => expect(screen.queryByRole('slider', { name: 'Width on the page' })).toBeNull());
    expect(document.querySelector('.image-handle')).toBeNull();
  });
});

describe("the picture's own menu in an entry, through the repeat", () => {
  it('leaves out every preset a picture stored at Maximum saving has met, without encoding it', async () => {
    const backend = fakeBackend({ storage: [stored({ byteLength: 4_000_000, storedAs: 'maximum' })] });
    vi.mocked(optimise.optimiseImage).mockClear();
    const user = await openPictureMenu(backend);

    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Reduce file size…' })).toBeNull());
    expect(screen.getByRole('menuitem', { name: 'Replace…' })).toBeTruthy();
    expect(screen.queryByText(PRESET_SPENT)).toBeNull();
    expect(optimise.optimiseImage).not.toHaveBeenCalled();
  });

  it('applies Maximum saving once, and the menu opened again offers it no more', async () => {
    const backend = fakeBackend({ storage: [stored({ byteLength: 4_000_000 })] });
    const user = await openPictureMenu(backend);

    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Reduce file size…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reduce file size' });
    expect(within(dialog).getByText('This cannot be undone.')).toBeTruthy();
    await user.click(await within(dialog).findByRole('button', { name: /Maximum saving/ }));
    await waitFor(() => expect(backend.countOf('POST', '/attachments/replace')).toBe(1));
    await screen.findByText(/^Saved /);

    await waitFor(() => {
      if (document.querySelector('.image-menu') === null) {
        const picture = document.querySelector<HTMLElement>('.editor-body .inline-image')!;
        fireEvent.contextMenu(picture, { clientX: 10, clientY: 10 });
      }
      expect(document.querySelector('.image-menu')).not.toBeNull();
    });
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Reduce file size…' })).toBeNull());
  });

  it('reads a saving under the floor as none', async () => {
    const user = await openPictureMenu(fakeBackend({ storage: [stored({ byteLength: 6_000 })] }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Reduce file size…' })).toBeNull());
    expect(screen.getByRole('menuitem', { name: 'Replace…' })).toBeTruthy();
  });
});
