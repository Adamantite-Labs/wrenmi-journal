// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import type { ImportPreviewResponse, ImportRunSummary } from '@wrenmi/api-contract';

import { dateTime } from './format.js';
import { Import } from './Import.js';
import type { Transport, TransportReply } from './transport.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

const user = () => userEvent.setup();

const MB = 1024 * 1024;
const id = (n: number): string => n.toString(16).padStart(2, '0').repeat(16);
const TRAVEL = id(0xa1);
const EUROPE = id(0xa2);
const IDEAS = id(0xa3);
const LISBON = id(0x01);
const PORTO = id(0x02);
const TOKYO = id(0x03);
const OLD = id(0x04);
const LOOSE = id(0x05);
const P1 = 'c1'.repeat(16);
const P2 = 'c2'.repeat(16);
const P3 = 'c3'.repeat(16);
const P4 = 'c4'.repeat(16);

const PREVIEW: ImportPreviewResponse = {
  reviewId: 'ee'.repeat(16),
  fields: [],
  tags: [],
  notebooks: [
    { id: TRAVEL, title: 'Travel', parentId: null },
    { id: EUROPE, title: 'Europe', parentId: TRAVEL },
    { id: IDEAS, title: 'Ideas', parentId: null },
  ],
  entries: [
    { id: LISBON, title: 'Lisbon', notebookId: EUROPE, byteLength: 2_000, alreadyHere: false, changed: false, hereTitle: null, updatedAt: 1_700_000_000_000, hereUpdatedAt: null, trashed: false },
    { id: PORTO, title: 'Porto', notebookId: EUROPE, byteLength: 2_000, alreadyHere: false, changed: false, hereTitle: null, updatedAt: 1_700_000_000_000, hereUpdatedAt: null, trashed: false },
    { id: TOKYO, title: 'Tokyo', notebookId: TRAVEL, byteLength: 2_000, alreadyHere: false, changed: false, hereTitle: null, updatedAt: 1_700_000_000_000, hereUpdatedAt: null, trashed: false },
    { id: OLD, title: 'Old', notebookId: TRAVEL, byteLength: 2_000, alreadyHere: true, changed: false, hereTitle: null, updatedAt: 1_700_000_000_000, hereUpdatedAt: null, trashed: false },
    { id: LOOSE, title: 'Loose', notebookId: null, byteLength: 2_000, alreadyHere: false, changed: false, hereTitle: null, updatedAt: 1_700_000_000_000, hereUpdatedAt: null, trashed: true },
  ],
  attachments: [
    { id: P1, mediaType: 'image/jpeg', byteLength: 3 * MB, state: 'new', entries: [LISBON], fills: false },
    { id: P2, mediaType: 'image/png', byteLength: 2 * MB, state: 'new', entries: [PORTO], fills: false },
    { id: P3, mediaType: 'image/jpeg', byteLength: MB, state: 'already-here', entries: [TOKYO], fills: false },
    { id: P4, mediaType: 'image/jpeg', byteLength: 0, state: 'missing', entries: [LISBON], fills: false },
  ],
  room: {
    usedBytes: 0,
    ceilingBytes: 40 * MB,
    regionBytes: 50 * MB,
    rotationBytes: 15 * MB,
    notebookBytes: 512,
  },
};

type Preview = ImportPreviewResponse;

function spyTransport(
  over: Partial<Preview> = {},
  failWith?: TransportReply,
  identified: { kind: string; needsPassword: boolean; app?: string | null; accepted?: boolean } = {
    kind: 'json',
    needsPassword: false,
  },
  importReply?: TransportReply,
  runs: ImportRunSummary[] = [],
  waiting: unknown[] = [],
) {
  const sent: string[] = [];
  const bodies = new Map<string, unknown>();
  const transport: Transport = {
    request(method: string, path: string, body?: unknown): Promise<TransportReply> {
      if (path.endsWith('/identify')) {
        const app = { archive: 'wrenmi', json: 'wrenmi', 'locked-zip': 'wrenmi', dayone: 'dayone' }[identified.kind] ?? null;
        bodies.set(path, body);
        return Promise.resolve({ status: 200, body: { app, accepted: true, ...identified } });
      }
      if (path === '/vault/import/waiting') return Promise.resolve({ status: 200, body: { journals: waiting } });
      if (path === '/vault/import/runs') {
        if (method === 'DELETE') {
          sent.push(`DELETE ${path}`);
          runs = [];
          return Promise.resolve({ status: 204, body: null });
        }
        return Promise.resolve({ status: 200, body: { runs } });
      }
      if (path.includes('/review/') && path.includes('/attachments/')) {
        return Promise.resolve({ status: 200, body: { mediaType: 'image/jpeg', data: '' } });
      }
      sent.push(path);
      bodies.set(path, body);
      if (failWith !== undefined) return Promise.resolve(failWith);
      if (path.endsWith('/preview')) {
        return Promise.resolve({ status: 200, body: { ...PREVIEW, ...over } });
      }
      if (path.endsWith('/review/close')) return Promise.resolve({ status: 204, body: null });
      if (importReply !== undefined) return Promise.resolve(importReply);
      return Promise.resolve({
        status: 200,
        body: {
          entriesWritten: 4,
          entriesReplaced: 1,
          entriesCopied: 0,
          notebookTitle: 'Imported 23 Sep 2026, 14:05',
          notebooksCreated: 3,
          entriesSkipped: 1,
          attachmentsWritten: 2,
          attachmentsMissing: 1,
          attachmentsWithoutRoom: 0,
          fillAfter: 0.12,
          losesRotation: false,
        },
      });
    },
  };
  return { transport, sent, bodies };
}

function withFile(path: string | null, ...more: string[]): void {
  (globalThis as { wrenmi?: unknown }).wrenmi = {
    chooseArchive: () => Promise.resolve(path),
    chooseImports: () => Promise.resolve(path === null ? null : [path, ...more]),
  };
}

function show(transport: Transport): void {
  render(<Import transport={transport} onImported={() => undefined} />);
}

async function from(name: RegExp): Promise<void> {
  await user().click(screen.getByRole('radio', { name }));
}

async function pickAndPreview(): Promise<HTMLElement> {
  await user().click(screen.getByRole('button', { name: /^select file to import/i }));
  return await screen.findByRole('dialog', { name: 'Review import' });
}

function rowNames(review: HTMLElement): string[] {
  return [...review.querySelectorAll('.import-tree-name')].map((n) => n.textContent ?? '');
}

async function openNotebook(review: HTMLElement, title: string): Promise<void> {
  await user().click(within(review).getByRole('button', { name: `Open ${title}` }));
}

async function importFrom(review: HTMLElement): Promise<void> {
  await user().click(within(review).getByRole('button', { name: 'Next: images' }));
  await user().click(within(review).getByRole('button', { name: /^import$/i }));
}

describe('the import screen', () => {

  it('offers no way to import without previewing first', async () => {
    withFile('/tmp/export');
    const { transport, sent } = spyTransport();
    show(transport);

    expect(screen.queryByRole('button', { name: /^import$/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /preview/i })).toBeNull();
    const review = await pickAndPreview();
    expect(document.activeElement).toBe(review);
    expect(within(review).queryByRole('button', { name: /^import$/i })).toBeNull();
    await user().click(within(review).getByRole('button', { name: 'Next: images' }));
    within(review).getByRole('button', { name: /^import$/i });
    expect(sent).toEqual(['/vault/import/preview']);
  });

  it('forgets the file and writes nothing when the review is cancelled', async () => {
    withFile('/tmp/export');
    const { transport, sent } = spyTransport();
    show(transport);
    const review = await pickAndPreview();
    await user().click(within(review).getByRole('button', { name: /^cancel$/i }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('No file selected')).toBeTruthy();
    expect(sent).toEqual(['/vault/import/preview', '/vault/import/review/close']);
  });

  it('shows the tree closed, and opens it notebook by notebook', async () => {
    withFile('/tmp/export');
    show(spyTransport().transport);
    const review = await pickAndPreview();

    expect(rowNames(review)).toEqual(['Travel', 'Ideas', 'Loose']);
    await openNotebook(review, 'Travel');
    expect(rowNames(review)).toEqual(['Travel', 'Europe', 'Tokyo', 'Old', 'Ideas', 'Loose']);
    await openNotebook(review, 'Europe');
    expect(rowNames(review)).toEqual(['Travel', 'Europe', 'Lisbon', 'Porto', 'Tokyo', 'Old', 'Ideas', 'Loose']);
    expect(within(review).getByText('In the trash')).toBeTruthy();
  });

  it('shows an entry already here in green, with no box to tick', async () => {
    withFile('/tmp/export');
    show(spyTransport().transport);
    const review = await pickAndPreview();
    await openNotebook(review, 'Travel');

    const old = within(review).getByText('Old').closest('.import-tree-row')!;
    expect(old.querySelector('input[type="checkbox"]')).toBeNull();
    expect(old.textContent).toMatch(/Already here/);
    expect(within(review).queryByRole('checkbox', { name: 'Old' })).toBeNull();
  });

  it('starts with everything ticked, and a notebook box that says what is under it', async () => {
    withFile('/tmp/export');
    show(spyTransport().transport);
    const review = await pickAndPreview();
    await openNotebook(review, 'Travel');
    await openNotebook(review, 'Europe');

    const box = (name: string) => within(review).getByRole('checkbox', { name }) as HTMLInputElement;
    for (const name of ['Travel', 'Europe', 'Lisbon', 'Porto', 'Tokyo', 'Ideas', 'Loose']) {
      expect(box(name).checked, name).toBe(true);
    }

    await user().click(box('Lisbon'));
    expect(box('Europe').indeterminate).toBe(true);
    expect(box('Travel').indeterminate).toBe(true);

    await user().click(box('Travel'));
    await user().click(box('Travel'));
    expect(box('Travel').checked).toBe(false);
    for (const name of ['Europe', 'Lisbon', 'Porto', 'Tokyo']) expect(box(name).checked, name).toBe(false);
  });

  it('imports what was left ticked, and the images those entries show', async () => {
    withFile('/tmp/export');
    const { transport, bodies } = spyTransport();
    show(transport);
    const review = await pickAndPreview();
    await openNotebook(review, 'Travel');
    await openNotebook(review, 'Europe');
    await user().click(within(review).getByRole('checkbox', { name: 'Porto' }));
    await importFrom(review);

    await screen.findByText('Imported 23 Sep 2026, 14:05');
    expect(bodies.get('/vault/import')).toEqual({
      reviewId: PREVIEW.reviewId,
      entries: [LISBON, TOKYO, LOOSE],
      notebooks: [IDEAS],
      attachments: [P1],
      replace: [],
      copy: [],
    });
  });

  it('asks about the tags this journal does not have, and leaves out the colour codes in one go', async () => {
    withFile('/tmp/export');
    const { transport, bodies } = spyTransport({
      tags: [
        { name: 'cars', entries: 3, noise: false },
        { name: '2a2320', entries: 2, noise: true },
        { name: '0e1a14', entries: 1, noise: true },
        { name: '2024', entries: 1, noise: true },
      ],
    });
    show(transport);
    const review = await pickAndPreview();
    await user().click(within(review).getByRole('button', { name: 'Next: tags' }));

    expect(within(review).getByText('Step 2 of 3 · Tags')).toBeTruthy();
    const box = (name: string) => within(review).getByRole('checkbox', { name: new RegExp(`^${name}`) }) as HTMLInputElement;
    for (const name of ['cars', '2a2320', '0e1a14', '2024']) expect(box(name).checked, name).toBe(true);
    expect(within(review).getByText(/3 look like a colour code or a number/)).toBeTruthy();

    await user().click(within(review).getByRole('button', { name: 'Leave them out' }));
    for (const name of ['2a2320', '0e1a14', '2024']) expect(box(name).checked, name).toBe(false);
    expect(box('cars').checked).toBe(true);
    await user().click(box('2024'));
    expect(within(review).getByRole('button', { name: 'Leave them out' })).toBeTruthy();
    await user().click(box('2024'));
    expect(within(review).getByText(/3 tags are left out/)).toBeTruthy();

    await importFrom(review);
    await screen.findByText('Imported 23 Sep 2026, 14:05');
    expect((bodies.get('/vault/import') as { leaveOutTags: string[] }).leaveOutTags.sort()).toEqual(['0e1a14', '2024', '2a2320']);
  });

  it('sends no tags to leave out when every new tag is kept, and shows no step when there are none', async () => {
    withFile('/tmp/export');
    const { transport, bodies } = spyTransport({ tags: [{ name: 'cars', entries: 1, noise: false }] });
    show(transport);
    const review = await pickAndPreview();
    await user().click(within(review).getByRole('button', { name: 'Next: tags' }));
    expect(within(review).queryByRole('note')).toBeNull();
    await importFrom(review);
    await screen.findByText('Imported 23 Sep 2026, 14:05');
    expect(bodies.get('/vault/import')).not.toHaveProperty('leaveOutTags');
  });

  it('lists only the images of the entries chosen, and says which are already here or missing', async () => {
    withFile('/tmp/export');
    show(spyTransport().transport);
    const review = await pickAndPreview();
    await openNotebook(review, 'Travel');
    await openNotebook(review, 'Europe');
    await user().click(within(review).getByRole('checkbox', { name: 'Porto' }));
    await user().click(within(review).getByRole('button', { name: 'Next: images' }));

    expect(within(review).getByText('Step 2 of 2 · Images')).toBeTruthy();
    const rows = [...review.querySelectorAll('.import-pictures li')];
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.querySelector('input') !== null)).toEqual([true, false, false]);
    expect(rows[1]!.textContent).toMatch(/Not in the export/);
    expect(rows[2]!.textContent).toMatch(/Already here/);
    const here = rows.find((r) => /Already here/.test(r.textContent ?? ''))!;
    expect(here.querySelector('input')).toBeNull();
    expect(rows.some((r) => /Not in the export/.test(r.textContent ?? ''))).toBe(true);
    await user().click(within(review).getByRole('button', { name: 'Back' }));
    expect((within(review).getByRole('checkbox', { name: 'Porto' }) as HTMLInputElement).checked).toBe(false);
  });

  it('says when the choice does not fit, keeps Import off, and turns it on once it does', async () => {
    withFile('/tmp/export');
    show(spyTransport({ room: { ...PREVIEW.room, ceilingBytes: 4 * MB } }).transport);
    const review = await pickAndPreview();
    await user().click(within(review).getByRole('button', { name: 'Next: images' }));

    expect(within(review).getByText(/too much\. Leave some out to continue/)).toBeTruthy();
    const importButton = within(review).getByRole('button', { name: /^import$/i });
    expect(importButton.hasAttribute('disabled')).toBe(true);

    const boxes = [...review.querySelectorAll('.import-pictures li input')] as HTMLInputElement[];
    await user().click(boxes[1]!);
    expect(within(review).getByText(/^Fits\./)).toBeTruthy();
    expect(importButton.hasAttribute('disabled')).toBe(false);
  });

  it('says when the import costs this vault its key rotation', async () => {
    withFile('/tmp/export');
    show(spyTransport({ room: { ...PREVIEW.room, rotationBytes: 2 * MB } }).transport);
    const review = await pickAndPreview();
    const warned = within(review).getByText(/too full to replace its master key/i);
    expect(warned.textContent).toMatch(/if its password leaked/i);
  });

  it('selects all again after none, on a re-run whose notebooks hold nothing new', async () => {
    withFile('/tmp/export');
    const rerun = { ...PREVIEW, entries: PREVIEW.entries.map((e) => ({ ...e, alreadyHere: true })) };
    const { transport, bodies } = spyTransport(rerun);
    show(transport);
    const review = await pickAndPreview();
    const boxes = () => [...review.querySelectorAll('.import-tree input[type="checkbox"]')] as HTMLInputElement[];
    expect(boxes().length).toBeGreaterThan(0);
    expect(boxes().every((b) => b.checked)).toBe(true);
    await user().click(within(review).getByRole('button', { name: 'Select none' }));
    expect(boxes().some((b) => b.checked)).toBe(false);
    await user().click(within(review).getByRole('button', { name: 'Select all' }));
    expect(boxes().every((b) => b.checked)).toBe(true);
    await importFrom(review);
    await screen.findByText('Imported 23 Sep 2026, 14:05');
    expect((bodies.get('/vault/import') as { notebooks: string[] }).notebooks.length).toBeGreaterThan(0);
  });

  it('selects all images again after none', async () => {
    withFile('/tmp/export');
    show(spyTransport().transport);
    const review = await pickAndPreview();
    await user().click(within(review).getByRole('button', { name: 'Next: images' }));
    const boxes = () => [...review.querySelectorAll('.import-pictures li input')] as HTMLInputElement[];
    expect(boxes().length).toBeGreaterThan(0);
    await user().click(within(review).getByRole('button', { name: 'Select none' }));
    expect(boxes().some((b) => b.checked)).toBe(false);
    await user().click(within(review).getByRole('button', { name: 'Select all' }));
    expect(boxes().every((b) => b.checked)).toBe(true);
  });

  it('shows the images of entries already here on a re-run, and sends none of them', async () => {
    withFile('/tmp/export');
    const rerun = {
      ...PREVIEW,
      entries: PREVIEW.entries.map((e) => ({ ...e, alreadyHere: true })),
      attachments: PREVIEW.attachments.map((a) => ({ ...a, state: 'already-here' as const })),
    };
    const { transport, bodies } = spyTransport(rerun);
    show(transport);
    const review = await pickAndPreview();
    await user().click(within(review).getByRole('button', { name: 'Next: images' }));

    expect(within(review).queryByText(/show no images/)).toBeNull();
    expect(within(review).getByText(/4 images in this import, including those already here/)).toBeTruthy();
    const rows = [...review.querySelectorAll('.import-pictures li')];
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => /Already here/.test(r.textContent ?? '') && r.querySelector('input') === null)).toBe(true);
    await user().click(within(review).getByRole('button', { name: /^import$/i }));
    await screen.findByText('Imported 23 Sep 2026, 14:05');
    expect(bodies.get('/vault/import')).toMatchObject({ attachments: [] });
  });

  it('has nothing to import when nothing is ticked', async () => {
    withFile('/tmp/export');
    show(spyTransport({ attachments: [] }).transport);
    const review = await pickAndPreview();
    await user().click(within(review).getByRole('button', { name: 'Select none' }));
    expect(within(review).queryByRole('button', { name: 'Next: images' })).toBeNull();
    expect(within(review).getByRole('button', { name: /^import$/i }).hasAttribute('disabled')).toBe(true);
  });

  describe('an entry here whose copy in the file differs', () => {
    const NEIGHBOUR = id(0x06);
    const FRIDAY = id(0x07);
    const changed = {
      ...PREVIEW,
      entries: [
        ...PREVIEW.entries,
        {
          id: NEIGHBOUR,
          title: 'Saw the new neighbour again',
          notebookId: EUROPE,
          byteLength: 2_000,
          alreadyHere: false,
          changed: true,
          hereTitle: 'Saw the new neighbour',
          updatedAt: new Date(2026, 8, 23, 14, 5).getTime(),
          hereUpdatedAt: new Date(2026, 8, 20, 9, 12).getTime(),
          trashed: false,
        },
        {
          id: FRIDAY,
          title: 'Friday',
          notebookId: null,
          byteLength: 2_000,
          alreadyHere: false,
          changed: true,
          hereTitle: null,
          updatedAt: new Date(2026, 8, 18, 8, 0).getTime(),
          hereUpdatedAt: new Date(2026, 8, 21, 17, 30).getTime(),
          trashed: false,
        },
      ],
    };

    it('says it differs, opens the tree onto it, and keeps the newest version by default', async () => {
      withFile('/tmp/export');
      show(spyTransport(changed).transport);
      const review = await pickAndPreview();

      expect(within(review).getByText(/2 entries have different versions/)).toBeTruthy();
      const row = within(review).getByText('Saw the new neighbour again').closest('.import-tree-row')!;
      expect(row.textContent).toMatch(/titled “Saw the new neighbour”/);
      expect(row.textContent).toContain(
        `Imported version is newer · edited ${dateTime(new Date(2026, 8, 23, 14, 5).getTime())}`,
      );
      expect(row.textContent).toContain(`Current version: edited ${dateTime(new Date(2026, 8, 20, 9, 12).getTime())}`);
      expect(row.querySelector('input[type="checkbox"]')).toBeNull();
      const choice = within(review).getByRole('combobox', { name: 'What to do with Saw the new neighbour again' });
      expect((choice as HTMLSelectElement).value).toBe('replace');
      expect(
        (within(review).getByRole('combobox', { name: 'What to do with Friday' }) as HTMLSelectElement).value,
      ).toBe('keep');
      expect((review.querySelector('.import-changed select') as HTMLSelectElement).value).toBe('newest');
      expect(within(review).getByText('Friday').closest('.import-tree-row')!.textContent).toContain(
        `Imported version is older · edited ${dateTime(new Date(2026, 8, 18, 8, 0).getTime())}Current version: edited ${dateTime(new Date(2026, 8, 21, 17, 30).getTime())}`,
      );
    });

    it('sends each entry\'s choice', async () => {
      withFile('/tmp/export');
      const { transport, bodies } = spyTransport(changed);
      show(transport);
      const review = await pickAndPreview();
      await user().selectOptions(
        within(review).getByRole('combobox', { name: 'What to do with Saw the new neighbour again' }),
        'replace',
      );
      await user().selectOptions(within(review).getByRole('combobox', { name: 'What to do with Friday' }), 'copy');
      await importFrom(review);

      await screen.findByText('Imported 23 Sep 2026, 14:05');
      expect(bodies.get('/vault/import')).toMatchObject({ replace: [NEIGHBOUR], copy: [FRIDAY] });
      expect(screen.getByText(/1 replaced with the imported version/)).toBeTruthy();
    });

    it('chooses for all of them at once', async () => {
      withFile('/tmp/export');
      const { transport, bodies } = spyTransport(changed);
      show(transport);
      const review = await pickAndPreview();
      const all = review.querySelector('.import-changed select') as HTMLSelectElement;
      await user().selectOptions(all, 'copy');
      for (const name of ['Saw the new neighbour again', 'Friday']) {
        expect((within(review).getByRole('combobox', { name: `What to do with ${name}` }) as HTMLSelectElement).value).toBe('copy');
      }
      await user().selectOptions(within(review).getByRole('combobox', { name: 'What to do with Friday' }), 'keep');
      expect(all.value).toBe('');
      await importFrom(review);
      await screen.findByText('Imported 23 Sep 2026, 14:05');
      expect(bodies.get('/vault/import')).toMatchObject({ replace: [], copy: [NEIGHBOUR] });
    });

    it('keeps the newest version of each, and colours which is which', async () => {
      withFile('/tmp/export');
      const { transport, bodies } = spyTransport(changed);
      show(transport);
      const review = await pickAndPreview();
      const all = review.querySelector('.import-changed select') as HTMLSelectElement;
      await user().selectOptions(all, 'copy');
      await user().selectOptions(all, 'newest');
      const choice = (name: string) =>
        (within(review).getByRole('combobox', { name: `What to do with ${name}` }) as HTMLSelectElement).value;
      expect(choice('Saw the new neighbour again')).toBe('replace');
      expect(choice('Friday')).toBe('keep');
      expect(all.value).toBe('newest');
      expect(within(review).getByText('Imported version is newer').className).toMatch(/newer/);
      expect(within(review).getByText('Imported version is older').className).toMatch(/older/);
      await user().selectOptions(within(review).getByRole('combobox', { name: 'What to do with Friday' }), 'replace');
      expect(all.value).toBe('replace');
      await importFrom(review);
      await screen.findByText('Imported 23 Sep 2026, 14:05');
      expect(bodies.get('/vault/import')).toMatchObject({ replace: [NEIGHBOUR, FRIDAY], copy: [] });
    });
  });

  it('says so, and asks for the file again, when the review has closed under it', async () => {
    withFile('/tmp/export');
    const gone = { status: 409, body: { error: { code: 'IMPORT_REVIEW_GONE', message: 'closed' } } };
    show(spyTransport({}, undefined, undefined, gone).transport);
    const review = await pickAndPreview();
    await importFrom(review);

    const toast = (await screen.findByText('Import failed')).closest('.toast') as HTMLElement;
    expect(toast.className).toMatch(/bad/);
    expect(toast.textContent).toMatch(/0 entries were imported - The review closed before the import ran\. Choose the file again/);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('No file selected')).toBeTruthy();
  });

  it('says why in a red toast when the choice no longer fits, and keeps the review open to change it', async () => {
    withFile('/tmp/export');
    const full = { status: 409, body: { error: { code: 'IMPORT_TOO_LARGE', message: 'no room' } } };
    show(spyTransport({}, undefined, undefined, full).transport);
    await importFrom(await pickAndPreview());

    const toast = (await screen.findByText('Import failed')).closest('.toast') as HTMLElement;
    expect(toast.textContent).toMatch(/0 entries were imported - What you selected no longer fits in this journal/);
    expect(screen.getByRole('dialog', { name: 'Review import' })).toBeTruthy();
  });

  it('says a Markdown export cannot be imported, and why', async () => {
    withFile('/tmp/export');
    const { transport } = spyTransport(
      {},
      { status: 400, body: { error: { code: 'NOT_AN_EXPORT', message: 'no journal.json' } } },
    );
    show(transport);
    await user().click(screen.getByRole('button', { name: /^select file to import/i }));

    const card = (await screen.findByText('Cannot import this file')).closest('.destination')!;
    expect(card.className).toMatch(/bad/);
    expect(card.textContent).toMatch(/not a Wrenmi Journal transfer file or JSON export/i);
    expect(card.textContent).toMatch(/For a Wrenmi Journal Markdown export, choose Markdown/i);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('names what was chosen, and asks for a password only when it needs one', async () => {
    withFile('/tmp/export');
    show(spyTransport().transport);
    await user().click(screen.getByRole('button', { name: /^select file to import/i }));
    expect(await screen.findByText('Wrenmi Journal JSON export')).toBeTruthy();
    expect(screen.queryByLabelText('Password for this file')).toBeNull();
    expect(screen.getByText(/nothing is added to this journal until you review/i)).toBeTruthy();
  });

  it('sends a Markdown export to Markdown on the card, before anything is typed or previewed', async () => {
    withFile('/tmp/export');
    const { transport, sent } = spyTransport({}, undefined, { kind: 'markdown', needsPassword: false });
    show(transport);
    await user().click(screen.getByRole('button', { name: /^select file to import/i }));
    const card = (await screen.findByText('Cannot import this file')).closest('.destination')!;
    expect(card.className).toMatch(/bad/);
    expect(card.textContent).toMatch(/Choose Markdown under Import from/);
    expect(screen.queryByLabelText('Password for this file')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it('refuses a file that is not an export at all', async () => {
    withFile('/tmp/holiday.jpg');
    show(spyTransport({}, undefined, { kind: 'unknown', needsPassword: false }).transport);
    await user().click(screen.getByRole('button', { name: /^select file to import/i }));
    const card = (await screen.findByText('Cannot import this file')).closest('.destination')!;
    expect(card.textContent).toMatch(/not a file Wrenmi Journal recognises/);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks for the archive password, and opens the review only once it is given', async () => {
    withFile('/tmp/export');
    const { transport, sent } = spyTransport({}, undefined, { kind: 'archive', needsPassword: true });
    show(transport);
    await user().click(screen.getByRole('button', { name: /^select file to import/i }));
    expect(await screen.findByText('Wrenmi Journal transfer file · encrypted')).toBeTruthy();
    expect(screen.getByText('Needs its password')).toBeTruthy();

    const field = screen.getByLabelText('Password for this file');
    await user().type(field, '{Enter}');
    expect(sent).toHaveLength(0);

    await user().type(field, 'old password{Enter}');
    await screen.findByRole('dialog', { name: 'Review import' });
    expect(sent).toEqual(['/vault/import/preview']);
  });

  it('turns the card and the field red on a wrong password, and opens nothing', async () => {
    withFile('/tmp/export');
    show(
      spyTransport(
        {},
        { status: 400, body: { error: { code: 'ARCHIVE_DID_NOT_OPEN', message: 'did not open' } } },
        { kind: 'archive', needsPassword: true },
      ).transport,
    );
    await user().click(screen.getByRole('button', { name: /^select file to import/i }));
    const field = await screen.findByLabelText('Password for this file');
    expect(field.getAttribute('aria-invalid')).toBe('false');
    await user().type(field, 'wrong{Enter}');

    const status = await screen.findByText('Wrong password, or this file is damaged');
    expect(status.closest('.destination')!.className).toMatch(/bad/);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says a wrong ZIP passphrase is not the journal password', async () => {
    withFile('/tmp/export.zip');
    show(
      spyTransport(
        {},
        { status: 400, body: { error: { code: 'IMPORT_PASSPHRASE_WRONG', message: 'no' } } },
        { kind: 'locked-zip', needsPassword: true },
      ).transport,
    );
    await user().click(screen.getByRole('button', { name: /^select file to import/i }));
    await user().type(await screen.findByLabelText('Passphrase for this ZIP'), 'wrong{Enter}');

    const card = (await screen.findByText('Wrong passphrase')).closest('.destination')!;
    expect(card.textContent).toMatch(/not this journal’s password/);
  });

  it('does not tell the user to delete the export afterwards', async () => {
    withFile('/tmp/export');
    show(spyTransport().transport);
    await importFrom(await pickAndPreview());
    await screen.findByText('Import complete');
    expect(screen.queryByText(/still on this disk|still where it was/i)).toBeNull();
  });

  it('takes the toast away after thirty seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      withFile('/tmp/export');
      show(spyTransport().transport);
      await importFrom(await pickAndPreview());
      await screen.findByText('Import complete');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(29_000);
      });
      expect(screen.getByText('Import complete')).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(screen.queryByText('Import complete')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Day One', () => {
  it('names a Day One export and opens it with no password asked', async () => {
    const { transport, sent } = spyTransport({ source: 'dayone' }, undefined, { kind: 'dayone', needsPassword: false });
    withFile('/exports/dayone.zip');
    render(<Import transport={transport} onImported={() => {}} />);
    await from(/^Day One/);
    await user().click(screen.getByRole('button', { name: /^Select files? to import…/ }));
    await screen.findByText('Day One export');
    await screen.findByRole('dialog', { name: 'Review import' });
    expect(sent).toEqual(['/vault/import/preview']);
    expect(screen.queryByLabelText(/^Password for this file/)).toBeNull();
  });

  it('says in the review what was converted fully, what was kept as written, and what cannot come in', async () => {
    const entries = PREVIEW.entries.map((e, i) =>
      i === 0
        ? { ...e, kept: { html: 2, footnote: 1 }, unsupported: { video: 1, audio: 0, pdf: 2 } }
        : { ...e, kept: {}, unsupported: { video: 0, audio: 0, pdf: 0 } },
    );
    const { transport } = spyTransport({ source: 'dayone', entries }, undefined, { kind: 'dayone', needsPassword: false });
    withFile('/exports/dayone.zip');
    render(<Import transport={transport} onImported={() => {}} />);
    await from(/^Day One/);
    await user().click(screen.getByRole('button', { name: /^Select files? to import…/ }));
    const report = await screen.findByRole('note', { name: 'Formatting report' });
    expect(report.textContent).toContain('4 entries converted fully');
    expect(report.textContent).toContain('1 with parts kept exactly as written (2 HTML blocks, 1 footnote)');
    expect(report.textContent).toContain('1 video, 2 PDFs');
  });

  it('offers how to combine two journals under Wrenmi Journal only: it says nothing true about Day One', async () => {
    show(spyTransport().transport);
    expect(screen.getByText('How to combine two journals')).toBeTruthy();
    await from(/^Day One/);
    expect(screen.queryByText('How to combine two journals')).toBeNull();
  });

  it('says nothing about formatting for a Wrenmi Journal export', async () => {
    const { transport } = spyTransport();
    withFile('/exports/journal.zip');
    render(<Import transport={transport} onImported={() => {}} />);
    await user().click(screen.getByRole('button', { name: /^Select files? to import…/ }));
    await screen.findByRole('dialog', { name: 'Review import' });
    expect(screen.queryByRole('note', { name: 'Formatting report' })).toBeNull();
  });
});

describe('choosing where the import comes from', () => {
  it('starts on Wrenmi Journal, and lists only what can be chosen: Markdown by its own name, beside Obsidian', () => {
    show(spyTransport().transport);
    const group = screen.getByRole('radiogroup', { name: 'Import from' });
    expect((within(group).getByRole('radio', { name: /^Wrenmi Journal/ }) as HTMLInputElement).checked).toBe(true);
    const names = within(group).getAllByRole('radio').map((r) => (r as HTMLInputElement).value);
    expect(names).toEqual(['wrenmi', 'dayone', 'markdown', 'obsidian', 'joplin']);
    for (const radio of within(group).getAllByRole('radio')) expect((radio as HTMLInputElement).disabled).toBe(false);
  });

  it('says where to find each source’s data, easiest first, and opens the folder chooser on Joplin’s', async () => {
    const asked: unknown[] = [];
    (globalThis as { wrenmi?: unknown }).wrenmi = {
      chooseImportFolder: (startAt?: string) => {
        asked.push(startAt);
        return Promise.resolve(null);
      },
    };
    show(spyTransport().transport);
    await from(/^Joplin/);
    const where = screen.getByRole('region', { name: 'Where to find it' });
    const routes = within(where).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(routes[0]).toMatch(/^Joplin on this computer\..*No password\.$/);
    expect(routes.at(-1)).toMatch(/Asks for your Joplin password/);

    await user().click(screen.getByRole('button', { name: /^Select folder to import/ }));
    await from(/^Obsidian/);
    await user().click(screen.getByRole('button', { name: /^Select folder to import/ }));
    expect(asked).toEqual(['joplin', undefined]);
  });

  it('says so in the review when the file is a version Wrenmi Journal has not been checked against', async () => {
    const { transport } = spyTransport(
      { source: 'dayone', unchecked: { format: 'Day One’s JSON export', version: '2.0' } },
      undefined,
      { kind: 'dayone', needsPassword: false, app: 'dayone' },
    );
    withFile('/exports/Journal.zip');
    show(transport);
    await from(/^Day One/);
    await user().click(screen.getByRole('button', { name: /^Select files? to import…/ }));
    const review = await screen.findByRole('dialog', { name: 'Review import' });
    expect(within(review).getByRole('note', { name: 'Version not checked' }).textContent).toMatch(/version 2\.0/);
  });

  it('offers a JEX file or Joplin’s own folder, and says what stays in Joplin, encrypted items first', async () => {
    const { transport, bodies } = spyTransport(
      {
        source: 'joplin',
        joplinLeftOut: { encrypted: 2, unused: 1, files: 0, revisions: 4, pages: 0, emptyTags: 3 },
        entries: [{ ...PREVIEW.entries[0]!, kept: { html: 1 } }],
      },
      undefined,
      { kind: 'joplin', needsPassword: false, app: 'joplin' },
    );
    (globalThis as { wrenmi?: unknown }).wrenmi = {
      chooseArchive: () => Promise.resolve('/exports/notes.jex'),
      chooseImportFolder: () => Promise.resolve('/home/someone/.config/joplin-desktop'),
    };
    show(transport);
    await from(/^Joplin/);
    await user().click(screen.getByRole('button', { name: 'Select folder to import…' }));
    const report = await screen.findByRole('note', { name: 'Formatting report' });
    expect(within(report).getByText(/2 items Joplin still holds encrypted were skipped/)).toBeTruthy();
    expect(within(report).getByText(/Left in Joplin: 1 file no note shows, 4 earlier versions of notes, 3 tags on no note\./)).toBeTruthy();
    expect(bodies.get('/vault/import/preview')).toMatchObject({ app: 'joplin', source: '/home/someone/.config/joplin-desktop' });
  });

  it('asks Joplin’s own password for its encrypted sync folder, says it is not kept, and says a wrong one is wrong', async () => {
    const { transport, bodies } = spyTransport(
      {},
      { status: 401, body: { error: { code: 'IMPORT_PASSPHRASE_WRONG', message: 'no' } } },
      { kind: 'joplin-encrypted', needsPassword: true, app: 'joplin' },
    );
    (globalThis as { wrenmi?: unknown }).wrenmi = { chooseImportFolder: () => Promise.resolve('/sync/joplin') };
    show(transport);
    await from(/^Joplin/);
    await user().click(screen.getByRole('button', { name: 'Select folder to import…' }));
    expect(await screen.findByText('Joplin sync folder · encrypted', { exact: true })).toBeTruthy();
    const field = screen.getByLabelText('Joplin encryption password');
    expect(screen.getByText(/used only for this import and is not kept/)).toBeTruthy();
    await user().type(field, 'password2{Enter}');
    expect(await screen.findByText('Wrong password', { exact: true })).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(bodies.get('/vault/import/preview')).toMatchObject({ app: 'joplin', source: '/sync/joplin', password: 'password2' });
  });

  it('says why Joplin’s folder was refused in its own words, never the server’s', async () => {
    const { transport } = spyTransport(
      {},
      { status: 400, body: { error: { code: 'NOT_AN_EXPORT', message: 'Joplin seems to be open, or was not closed properly. Quit Joplin, then choose its folder again' } } },
      { kind: 'joplin', needsPassword: false, app: 'joplin' },
    );
    (globalThis as { wrenmi?: unknown }).wrenmi = { chooseImportFolder: () => Promise.resolve('/home/someone/.config/joplin-desktop') };
    show(transport);
    await from(/^Joplin/);
    await user().click(screen.getByRole('button', { name: 'Select folder to import…' }));
    const card = (await screen.findByText('Cannot import this file')).closest('.destination')!;
    expect(card.textContent).toContain('Joplin seems to be open. Quit Joplin, then choose its folder again.');
    expect(card.textContent).not.toMatch(/Markdown export cannot be imported/);
  });

  it('gives every Joplin user a way in when an older Joplin encrypted their sync folder', async () => {
    const { transport } = spyTransport(
      {},
      { status: 400, body: { error: { code: 'NOT_AN_EXPORT', message: 'this Joplin data was encrypted by an older Joplin, which this build does not read yet' } } },
      { kind: 'joplin-encrypted', needsPassword: true, app: 'joplin' },
    );
    (globalThis as { wrenmi?: unknown }).wrenmi = { chooseImportFolder: () => Promise.resolve('/sync/joplin') };
    show(transport);
    await from(/^Joplin/);
    await user().click(screen.getByRole('button', { name: 'Select folder to import…' }));
    await user().type(await screen.findByLabelText('Joplin encryption password'), 'password1{Enter}');
    const card = (await screen.findByText('Cannot import this file')).closest('.destination')!;
    expect(card.textContent).toMatch(/choose its own folder \(\.config\/joplin-desktop\) or a JEX export instead/);
    expect(card.textContent).toMatch(/install Joplin, connect it to this sync folder/);
  });

  it('sends Joplin’s Markdown export to Markdown, by name, before anything is read', async () => {
    const { transport, sent } = spyTransport(undefined, undefined, { kind: 'markdown', needsPassword: false, app: null });
    (globalThis as { wrenmi?: unknown }).wrenmi = { chooseImportFolder: () => Promise.resolve('/exports/joplin-md') };
    show(transport);
    await from(/^Joplin/);
    await user().click(screen.getByRole('button', { name: 'Select folder to import…' }));
    const card = (await screen.findByText('Cannot import this file')).closest('.destination')!;
    expect(card.textContent).toMatch(/Joplin’s Markdown export\. Choose Markdown under Import from/);
    expect(sent).toHaveLength(0);
  });

  it('offers a folder for Obsidian, asks a locked ZIP’s passphrase without calling it Wrenmi Journal’s, and says what stays behind', async () => {
    const { transport, sent } = spyTransport(
      {
        source: 'obsidian',
        leftOut: { settings: 3, canvas: 1, other: 0, bookmarks: 2, embeds: 1 },
        entries: [{ ...PREVIEW.entries[0]!, kept: { math: 1 } }],
      },
      undefined,
      { kind: 'locked-zip', needsPassword: true, app: null },
    );
    (globalThis as { wrenmi?: unknown }).wrenmi = {
      chooseArchive: () => Promise.resolve('/vaults/notes.zip'),
      chooseImportFolder: () => Promise.resolve('/vaults/notes'),
    };
    show(transport);
    expect(screen.queryByRole('button', { name: 'Select folder to import…' })).toBeNull();
    await from(/^Obsidian/);
    expect(screen.getByRole('button', { name: 'Select folder to import…' })).toBeTruthy();

    await user().click(screen.getByRole('button', { name: 'Select file to import…' }));
    expect(await screen.findByText('ZIP protected with a passphrase', { exact: true })).toBeTruthy();
    expect(screen.queryByText(/Wrenmi Journal generated/)).toBeNull();
    await user().type(screen.getByLabelText('Passphrase for this ZIP'), 'password1{Enter}');
    const report = await screen.findByRole('note', { name: 'Formatting report' });
    expect(within(report).getByText(/1 note embedded mid-sentence becomes a link/)).toBeTruthy();
    expect(within(report).getByText(/Left in the Obsidian vault: 1 Canvas file, 3 Obsidian settings files, 2 bookmarks that name nothing brought in\./)).toBeTruthy();
    expect(sent.some((p) => p.endsWith('/preview'))).toBe(true);
  });

  it('brings Markdown files chosen themselves into one review as Markdown, and names what stays in the folder', async () => {
    withFile('/notes/Groceries.md', '/notes/Plans.md');
    const { transport, bodies } = spyTransport(
      { source: 'markdown', leftOut: { settings: 0, canvas: 1, other: 2, bookmarks: 0, embeds: 0 } },
      undefined,
      { kind: 'markdown', needsPassword: false, app: 'markdown' },
    );
    show(transport);
    await from(/^Markdown/);
    expect(screen.getByRole('button', { name: 'Select folder to import…' })).toBeTruthy();
    await user().click(screen.getByRole('button', { name: /^Select files to import…/ }));
    const report = await screen.findByRole('note', { name: 'Formatting report' });
    expect(within(report).getByText(/^Left in the folder: 1 Canvas file, 2 other files\.$/)).toBeTruthy();
    expect(within(report).queryByText(/Obsidian/)).toBeNull();
    expect(bodies.get('/vault/import/preview')).toMatchObject({ app: 'markdown', source: '/notes/Groceries.md', more: ['/notes/Plans.md'] });
  });

  it('names a Day One export chosen as Wrenmi Journal, previews nothing, and opens it once Day One is chosen', async () => {
    withFile('/exports/dayone.zip');
    const { transport, sent, bodies } = spyTransport({ source: 'dayone' }, undefined, { kind: 'dayone', needsPassword: false });
    show(transport);
    await user().click(screen.getByRole('button', { name: /^select file to import/i }));
    const card = (await screen.findByText('Cannot import this file')).closest('.destination')!;
    expect(card.textContent).toMatch(/This is a Day One export\. Choose Day One under Import from/);
    expect(sent).toHaveLength(0);

    await from(/^Day One/);
    await screen.findByRole('dialog', { name: 'Review import' });
    expect(sent).toEqual(['/vault/import/preview']);
    expect(bodies.get('/vault/import/preview')).toMatchObject({ app: 'dayone', source: '/exports/dayone.zip' });
    expect(bodies.get('/vault/import/identify')).toMatchObject({ app: 'dayone' });
  });

  it('brings several Day One ZIPs chosen at once into one review, naming them on the card', async () => {
    withFile('/exports/Food.zip', '/exports/Therapy.zip');
    const { transport, sent, bodies } = spyTransport({ source: 'dayone' }, undefined, { kind: 'dayone', needsPassword: false });
    show(transport);
    await from(/^Day One/);
    await user().click(screen.getByRole('button', { name: 'Select files to import…' }));
    await screen.findByRole('dialog', { name: 'Review import' });
    expect(sent).toEqual(['/vault/import/preview']);
    expect(bodies.get('/vault/import/preview')).toMatchObject({
      app: 'dayone',
      source: '/exports/Food.zip',
      more: ['/exports/Therapy.zip'],
    });
  });

  it('names the one file of several that cannot come in, and previews nothing', async () => {
    withFile('/exports/Food.zip', '/exports/journal.zip');
    const { transport, sent } = spyTransport();
    transport.request = ((original) => (method: string, path: string, body?: unknown) =>
      path.endsWith('/identify') && (body as { source: string }).source === '/exports/Food.zip'
        ? Promise.resolve({ status: 200, body: { kind: 'dayone', needsPassword: false, app: 'dayone', accepted: true } })
        : original(method, path, body))(transport.request.bind(transport));
    show(transport);
    await from(/^Day One/);
    await user().click(screen.getByRole('button', { name: 'Select files to import…' }));
    const card = (await screen.findByText('Cannot import this file')).closest('.destination')!;
    expect(card.textContent).toContain('journal.zip and 1 more file');
    expect(card.textContent).toMatch(/This is a Wrenmi Journal export/);
    expect(sent).toHaveLength(0);
  });

  it('says a file is past every bound before anything is typed', async () => {
    withFile('/exports/huge.zip');
    const { transport, sent } = spyTransport({}, undefined, { kind: 'too-large', needsPassword: false, app: null });
    show(transport);
    await user().click(screen.getByRole('button', { name: /^select file to import/i }));
    const card = (await screen.findByText('Cannot import this file')).closest('.destination')!;
    expect(card.textContent).toMatch(/larger than any export/);
    expect(sent).toHaveLength(0);
  });

  it('says so in its own words when the server finds the file out of bounds', async () => {
    withFile('/exports/journal.zip');
    show(
      spyTransport(
        {},
        { status: 400, body: { error: { code: 'IMPORT_OUT_OF_BOUNDS', message: 'entry 3 says it was created in 275760' } } },
      ).transport,
    );
    await user().click(screen.getByRole('button', { name: /^select file to import/i }));
    const card = (await screen.findByText('Cannot import this file')).closest('.destination')!;
    expect(card.textContent).toMatch(/beyond what any export holds, so nothing was read from it/);
    expect(card.textContent).not.toMatch(/275760/);
  });
});

describe('Waiting for', () => {
  it('lists the Day One journals links are waiting for, under Day One only, with the address to copy', async () => {
    const waiting = [
      { journal: '105459909551', address: 'https://dayone.me/journals/105459909551', links: 2, from: ['Food entry that has some links'] },
    ];
    const { transport } = spyTransport({}, undefined, undefined, undefined, [], waiting);
    show(transport);
    expect(screen.queryByRole('list', { name: 'Waiting for' })).toBeNull();
    await from(/^Day One/);
    const list = await screen.findByRole('list', { name: 'Waiting for' });
    expect(list.textContent).toContain('Day One journal 105459909551');
    expect(list.textContent).toContain('2 links from Food entry that has some links');
    expect(list.textContent).toContain('https://dayone.me/journals/105459909551');
    expect(within(list).getByRole('button', { name: 'Copy address' })).toBeTruthy();
  });

  it('connects a journal already imported to the notebook the person chooses, since Day One cannot say which', async () => {
    let waiting: unknown[] = [
      { journal: '100876645452', address: 'https://dayone.me/journals/100876645452', links: 2, from: ['Memories'] },
    ];
    const connects: unknown[] = [];
    const inner = spyTransport().transport;
    const transport: Transport = {
      request(method: string, path: string, body?: unknown): Promise<TransportReply> {
        if (path === '/vault/import/waiting') return Promise.resolve({ status: 200, body: { journals: waiting } });
        if (path === '/notebooks') {
          return Promise.resolve({
            status: 200,
            body: {
              notebooks: [
                { docId: 'b'.repeat(32), title: 'Therapy', parentId: 'a'.repeat(32) },
                { docId: 'a'.repeat(32), title: 'Imported from Day One', parentId: null },
              ],
            },
          });
        }
        if (path === '/vault/import/waiting/connect') {
          connects.push(body);
          waiting = [];
          return Promise.resolve({ status: 200, body: { linksConnected: 2 } });
        }
        return inner.request(method, path, body);
      },
    };
    show(transport);
    await from(/^Day One/);
    const list = await screen.findByRole('list', { name: 'Waiting for' });
    await user().click(within(list).getByRole('button', { name: 'Already imported…' }));
    const picker = within(list).getByRole('combobox', { name: 'The notebook this journal became' });
    await vi.waitFor(() => expect(within(picker).getAllByRole('option').map((o) => o.textContent?.trim())).toEqual([
      'Choose a notebook…',
      'Imported from Day One',
      'Therapy',
    ]));
    expect((within(list).getByRole('button', { name: 'Connect' }) as HTMLButtonElement).disabled).toBe(true);
    await user().selectOptions(picker, 'b'.repeat(32));
    await user().click(within(list).getByRole('button', { name: 'Connect' }));
    expect(connects).toEqual([{ journal: '100876645452', notebookId: 'b'.repeat(32) }]);
    expect((await screen.findByRole('status')).textContent).toBe('2 links connected.');
    await vi.waitFor(() => expect(screen.queryByRole('list', { name: 'Waiting for' })?.children.length ?? 0).toBe(0));
  });

  it('shows nothing when nothing is waiting', async () => {
    show(spyTransport().transport);
    await from(/^Day One/);
    await act(() => Promise.resolve());
    expect(screen.queryByRole('list', { name: 'Waiting for' })).toBeNull();
  });
});

describe('Undo this import', () => {
  const RUN: ImportRunSummary = {
    runId: 'ab'.repeat(16),
    finishedAt: 1_761_200_000_000,
    source: 'dayone',
    notebookTitle: 'Imported 23 Oct 2026, 09:05:00',
    created: 4,
    replaced: 1,
    left: 5,
    undoneAt: null,
  };

  it('lists each import, and undoes one only once the permanent delete is confirmed', async () => {
    const { transport, sent } = spyTransport({}, undefined, undefined, { status: 200, body: { deleted: 4, restored: 1, untouched: 0, done: true } }, [RUN]);
    const onImported = vi.fn();
    render(<Import transport={transport} onImported={onImported} />);
    const list = await screen.findByRole('list', { name: 'Recent imports' });
    expect(list.textContent).toContain('Day One export');
    expect(list.textContent).toContain('4 added, 1 replaced');
    expect(screen.getByText(/cleared when it locks/)).toBeTruthy();

    await user().click(within(list).getByRole('button', { name: 'Undo this import' }));
    const ask = within(list).getByRole('group', { name: 'Confirm undo' });
    expect(ask.textContent).toContain('Delete 4 entries for good and put back 1, with the notebooks it made?');
    await user().click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(sent).toEqual([]);

    await user().click(within(list).getByRole('button', { name: 'Undo this import' }));
    await user().click(within(list).getByRole('button', { name: 'Delete and undo' }));
    expect(sent).toEqual([`/vault/import/runs/${RUN.runId}/undo`]);
    expect((await screen.findByText('Import undone')).closest('[role]')?.textContent ?? document.body.textContent).toMatch(
      /4 deleted for good, 1 put back as they were/,
    );
    expect(onImported).toHaveBeenCalled();
  });

  it('offers no undo once everything an import added has been deleted since', async () => {
    const { transport, sent } = spyTransport({}, undefined, undefined, undefined, [{ ...RUN, left: 0 }]);
    render(<Import transport={transport} onImported={() => {}} />);
    const list = await screen.findByRole('list', { name: 'Recent imports' });
    expect(list.textContent).toContain('Nothing left to undo');
    expect(within(list).queryByRole('button', { name: 'Undo this import' })).toBeNull();
    expect(sent).toEqual([]);
  });

  it('says how many have gone since, and asks about only what is left', async () => {
    const { transport } = spyTransport({}, undefined, undefined, undefined, [{ ...RUN, left: 2 }]);
    render(<Import transport={transport} onImported={() => {}} />);
    const list = await screen.findByRole('list', { name: 'Recent imports' });
    expect(list.textContent).toContain('3 deleted since');
    await user().click(within(list).getByRole('button', { name: 'Undo this import' }));
    expect(within(list).getByRole('group', { name: 'Confirm undo' }).textContent).toContain('Undo the 2 entries still here');
  });

  it('clears the list on request, and changes nothing else', async () => {
    const { transport, sent } = spyTransport({}, undefined, undefined, undefined, [RUN]);
    render(<Import transport={transport} onImported={() => {}} />);
    await screen.findByRole('list', { name: 'Recent imports' });
    await user().click(screen.getByRole('button', { name: 'Clear recent imports info' }));
    expect(sent).toEqual(['DELETE /vault/import/runs']);
    await vi.waitFor(() => expect(screen.queryByRole('list', { name: 'Recent imports' })).toBeNull());
  });

  it('shows nothing when there has been no import', async () => {
    const { transport } = spyTransport();
    render(<Import transport={transport} onImported={() => {}} />);
    await act(() => Promise.resolve());
    expect(screen.queryByRole('list', { name: 'Recent imports' })).toBeNull();
  });
});
