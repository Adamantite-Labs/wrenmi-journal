import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acquireContainerLock,
  deriveGeometry,
  diffImages,
  loadArgon2id,
  openVault,
  planContainerSize,
  readerFor,
  snapshotContainer,
  unlockContainer,
} from '@wrenmi/container';
import { keptCopiesAt } from '@wrenmi/api';
import { MIGRATIONS, SCHEMA_VERSION, floorsOf } from '@wrenmi/db';

import {
  END_OF_TEXT,
  STEP,
  throughReview,
  bodyField,
  bodyText,
  chooseOnOpen,
  chooseManyOnOpen,
  chooseOnSave,
  close,
  closeSettings,
  covered,
  confirmWithPassword,
  entryRow,
  fromMenu,
  trashEntry,
  gone,
  keepScreenOnFailure,
  launch,
  lock,
  recoveryOffer,
  stopLookingAtOffer,
  newEntry,
  notebookRow,
  openEntry,
  openSettings,
  pick,
  ready,
  root,
  saved,
  saysNothingAboutWhichJournal,
  titleField,
  tree,
  unlock,
  visible,
  type Session,
} from './harness.js';

let s: Session;
let made = '';

const FIRST = 'a lantern over the quiet harbour 2026';
const SECOND = 'seven copper kettles on a winter shelf';
const RENEWED = 'the tide came in under a paper moon';
const VERSION = (JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8')) as { version: string }).version;

function withExif(jpeg: Buffer): Buffer {
  const be16 = (v: number): number[] => [v >> 8, v & 0xff];
  const be32 = (v: number): number[] => [(v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
  const text = (t: string): number[] => [...Buffer.from(t, 'latin1')];
  const make = [...text('Harbour Cam'), 0];
  const entry = (tag: number, type: number, count: number, value: number[]): number[] => [...be16(tag), ...be16(type), ...be32(count), ...value];
  const ifd0 = 8;
  const makeAt = ifd0 + 2 + 2 * 12 + 4;
  const gps = makeAt + make.length;
  const latAt = gps + 2 + 4 * 12 + 4;
  const lonAt = latAt + 24;
  const rationals = (...pairs: [number, number][]): number[] => pairs.flatMap(([n, d]) => [...be32(n), ...be32(d)]);
  const tiff = [
    ...text('MM'), ...be16(42), ...be32(ifd0),
    ...be16(2), ...entry(0x010f, 2, make.length, be32(makeAt)), ...entry(0x8825, 4, 1, be32(gps)), ...be32(0),
    ...make,
    ...be16(4),
    ...entry(1, 2, 2, [...text('N'), 0, 0, 0]), ...entry(2, 5, 3, be32(latAt)),
    ...entry(3, 2, 2, [...text('W'), 0, 0, 0]), ...entry(4, 5, 3, be32(lonAt)),
    ...be32(0),
    ...rationals([51, 1], [28, 1], [4068, 100]),
    ...rationals([0, 1], [0, 1], [529, 100]),
  ];
  const app1 = [...text('Exif\0\0'), ...tiff];
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, ...be16(app1.length + 2), ...app1]), jpeg.subarray(2)]);
}

async function switchTo(password: string): Promise<void> {
  await lock(s.page);
  await unlock(s.page, password);
}

const PICK_IMPORT = /^Select (a )?(different )?files?( to import)?…$/;

describe.skipIf(!ready)('a container from creation to destruction', () => {
  beforeAll(async () => {
    s = await launch();
    made = join(s.home, 'notes');
  }, STEP);
  afterAll(() => close(s));
  beforeEach(() => keepScreenOnFailure(() => s));

  it('creates a container with two journals, and opens each by its own password', async () => {
    await chooseOnSave(s, made);
    await chooseOnOpen(s, made);
    await s.page.getByRole('button', { name: /^Start a new journal/ }).click();
    const slider = s.page.getByRole('slider', { name: 'Journal Vault size' });
    await slider.fill('0');
    expect(await s.page.getByRole('radio', { name: /^Custom/ }).isChecked()).toBe(true);
    await s.page.getByRole('button', { name: 'Continue', exact: true }).click();
    // A folder Syncthing shares is known by the marker it leaves. A Mac lists no folder, so it sees none.
    const shared = join(s.home, '.stfolder');
    mkdirSync(shared);
    try {
      await s.page.getByRole('button', { name: 'Select save location…' }).click();
      const kept = await keptCopiesAt(made);
      if (process.platform !== 'darwin') expect(kept).not.toBeNull();
      if (kept !== null) {
        const note = s.page.locator('[data-kept-by]');
        await visible(note);
        expect(await note.getAttribute('data-kept-by')).toBe(kept);
        expect(await note.getAttribute('role')).toBe('note');
      }
    } finally {
      rmSync(shared, { recursive: true, force: true });
    }
    await s.page.getByRole('button', { name: 'Continue', exact: true }).click();

    await s.page.getByRole('textbox', { name: /^Password/ }).fill(FIRST);
    await s.page.getByRole('textbox', { name: /^Confirm password/ }).fill(FIRST);
    await s.page.getByRole('button', { name: /^\+? ?Add another journal/ }).click();
    await s.page.getByRole('textbox', { name: /^Password/ }).last().fill(SECOND);
    await s.page.getByRole('textbox', { name: /^Confirm password/ }).last().fill(SECOND);
    await s.page.getByRole('button', { name: 'Continue', exact: true }).click();

    await visible(s.page.getByRole('heading', { name: 'Review' }));
    await visible(s.page.getByText('Before you create it'));
    await s.page.getByRole('button', { name: 'Continue', exact: true }).click();

    await pick(s.page.getByRole('checkbox', { name: /^I have saved/ }));
    const startedAt = Date.now();
    await s.page.getByRole('button', { name: 'Create Journal Vault' }).click();
    await visible(s.page.getByRole('progressbar').or(s.page.getByRole('heading', { name: 'Journal Vault created' })).first());
    await visible(s.page.getByRole('heading', { name: 'Journal Vault created' }), 300_000);
    const endedAt = Date.now();
    await s.page.getByRole('button', { name: 'Open Journal' }).click();

    expect(readdirSync(s.home)).toEqual(['notes']);
    const length = statSync(made).size;
    expect(length).toBeGreaterThan(0.95 * 100 * 1024 * 1024 - 3 * 4096);
    expect(length).toBeLessThan(1.05 * 100 * 1024 * 1024 + 3 * 4096);

    const bytes = readFileSync(made);
    const argon2id = await loadArgon2id();
    const opened = async (password: string) => {
      const found = await unlockContainer({ read: readerFor(bytes), fileSize: bytes.length, password: new TextEncoder().encode(password), argon2id });
      if (found === null) throw new Error('the journal did not open');
      return found;
    };
    const first = await opened(FIRST);
    const second = await opened(SECOND);
    expect(first.header.createdAt).toBeGreaterThanOrEqual(startedAt);
    expect(first.header.createdAt).toBeLessThanOrEqual(endedAt);
    expect(second.header.createdAt, 'both journals record the one instant the container was made').toBe(first.header.createdAt);

    await unlock(s.page, FIRST, { offer: 'leave' });
    await visible(recoveryOffer(s.page));
    await recoveryOffer(s.page).getByRole('button', { name: 'Not now' }).click();
    await recoveryOffer(s.page).waitFor({ state: 'detached' });
    stopLookingAtOffer(s.page);
    await saysNothingAboutWhichJournal(s.page);
    await switchTo(SECOND);
    await saysNothingAboutWhichJournal(s.page);
  }, 600_000);

  it('starts each journal with the welcome entries: the picture drawn, a link followed, a checklist ticked', async () => {
    await visible(entryRow(s.page, 'Welcome to Wrenmi Journal'));
    await openEntry(s.page, 'Welcome to Wrenmi Journal');
    const picture = bodyField(s.page).getByRole('img', { name: /^Wrenmi Journal/ });
    await visible(picture);
    await expect.poll(() => picture.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth)).toBe(256);

    await bodyField(s.page).getByRole('button', { name: /^Your password and recovery words, link to an entry$/ }).click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Your password and recovery words');

    await openEntry(s.page, 'Finding your way around');
    const box = bodyField(s.page).getByRole('checkbox').nth(1);
    expect(await box.isChecked()).toBe(false);
    await box.check();
    await expect.poll(() => box.isChecked()).toBe(true);

    await lock(s.page);
    await unlock(s.page, FIRST, { offer: 'leave' });
    expect(await recoveryOffer(s.page).count()).toBe(0);
    stopLookingAtOffer(s.page);
    await switchTo(SECOND);
  }, STEP);

  it('keeps each journal\'s writing to itself, and confines each write to its own slot', async () => {
    const before = await snapshotContainer(made, join(s.workspace, 'before.bin'));
    await newEntry(s.page, { title: 'Second journal only', body: 'Nobody in the first can read this.' });
    const after = await snapshotContainer(made, join(s.workspace, 'after.bin'));
    const diff = await diffImages(before, after);
    expect(diff.ranges.length, 'the application wrote nothing to the container').toBeGreaterThan(0);
    expect(diff.sizeDelta).toBe(0);
    expect(diff.slotsTouched).toHaveLength(1);
    expect(diff.ranges.every((range) => range.region.slot === diff.slotsTouched[0])).toBe(true);

    await switchTo(FIRST);
    await expect.poll(() => entryRow(s.page, 'Second journal only').count()).toBe(0);
    await newEntry(s.page, { title: 'First journal only', body: 'And this stays here.' });
    await switchTo(SECOND);
    await visible(entryRow(s.page, 'Second journal only'));
    expect(await entryRow(s.page, 'First journal only').count()).toBe(0);
  }, STEP);

  it('changes no byte of the file in a session that only read: an entry opened, a search, a lock', async () => {
    await lock(s.page);
    const before = readFileSync(made);
    const dated = statSync(made, { bigint: true }).mtimeNs;

    await unlock(s.page, SECOND);
    await openEntry(s.page, 'Second journal only');
    await s.page.getByRole('button', { name: 'Search' }).click();
    const search = s.page.getByRole('dialog', { name: 'Search' });
    await search.getByRole('combobox', { name: 'Search' }).fill('Nobody');
    await visible(search.getByRole('group', { name: 'Entries' }).getByRole('option').filter({ hasText: 'Second journal only' }));
    await s.page.keyboard.press('Escape');
    await search.waitFor({ state: 'detached' });
    await lock(s.page);

    expect(readFileSync(made).equals(before), 'a session that only read changed the file').toBe(true);
    expect(statSync(made, { bigint: true }).mtimeNs, 'the lock did not move the file’s date').toBeGreaterThan(dated);
    await unlock(s.page, SECOND);
  }, STEP);

  it('says under the file, before any password, that its folder keeps earlier versions, and nothing once it does not', async () => {
    const note = s.page.locator('[data-kept-by]');
    // What this machine's own folders say decides what is expected; the marker is the only thing added.
    const shows = async (kept: Awaited<ReturnType<typeof keptCopiesAt>>): Promise<string | null> => {
      await visible(s.page.getByRole('button', { name: 'Open', exact: true }));
      if (kept === null) {
        await s.page.waitForTimeout(1_500);
        expect(await note.count()).toBe(0);
        return null;
      }
      await visible(note);
      expect(await note.getAttribute('data-kept-by')).toBe(kept);
      expect(await note.getAttribute('role')).toBe('note');
      expect(await note.locator('button, a, input').count()).toBe(0);
      return note.textContent();
    };

    await lock(s.page);
    await shows(await keptCopiesAt(made));

    const shared = join(s.home, '.stfolder');
    mkdirSync(shared);
    try {
      const kept = await keptCopiesAt(made);
      if (process.platform !== 'darwin') expect(kept).not.toBeNull();
      await unlock(s.page, FIRST);
      await lock(s.page);
      const said = await shows(kept);

      await unlock(s.page, SECOND);
      await lock(s.page);
      expect(await shows(kept), 'the note is about the folder, whichever journal was open').toBe(said);
    } finally {
      rmSync(shared, { recursive: true, force: true });
    }
    await unlock(s.page, SECOND);
  }, STEP);

  it('adds a picture to an entry, keeps it across a lock, and lists it with the attachments', async () => {
    await openSettings(s.page, 'Pictures');
    expect(await s.page.getByRole('radio', { name: /^Remove metadata/ }).isChecked()).toBe(true);
    expect(await s.page.getByRole('region', { name: 'Size' }).getByRole('radio', { name: /^Maximum saving/ }).isChecked()).toBe(true);
    await s.page.getByRole('radio', { name: /^Keep metadata/ }).check();
    await expect.poll(() => s.page.getByRole('radio', { name: /^Keep metadata/ }).isChecked()).toBe(true);
    await closeSettings(s.page);
    const small = join(s.workspace, 'coupe.png');
    const scaled = await s.app.evaluate(
      ({ nativeImage }, from) =>
        nativeImage.createFromPath(from).resize({ width: 480 }).toPNG().toString('base64'),
      join(root, 'fixtures', 'attachments', 'yellow-coupe.png'),
    );
    writeFileSync(small, Buffer.from(scaled, 'base64'));
    await openEntry(s.page, 'Second journal only');
    await bodyField(s.page).click();
    await s.page.locator('label', { hasText: 'Add image…' }).locator('input[type="file"]').setInputFiles(small);
    await visible(s.page.getByRole('status').filter({ hasText: /^coupe\.png added/ }));
    for (const name of ['Copy link', 'Save', 'Close']) {
      expect(await covered(s.page.getByRole('button', { name, exact: true })), `${name} is under the toast`).toBe(false);
    }
    const picture = bodyField(s.page).getByRole('img').first();
    await visible(picture, 60_000);
    await s.page.getByRole('button', { name: 'Save', exact: true, disabled: true }).waitFor();
    await s.page.getByRole('button', { name: 'Close', exact: true }).click();
    await gone(bodyField(s.page));

    await switchTo(SECOND);
    await openEntry(s.page, 'Second journal only');
    await visible(picture, 60_000);
    await expect
      .poll(() => picture.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth))
      .toBeGreaterThan(0);
    const thumbnail = entryRow(s.page, 'Second journal only').locator('img');
    await expect
      .poll(() => thumbnail.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth), {
        timeout: 30_000,
      })
      .toBeGreaterThan(0);

    const widthOf = async () => (await picture.boundingBox())?.width ?? 0;
    const before = await widthOf();
    await picture.hover();
    const handle = s.page.getByRole('slider', { name: 'Width on the page' });
    await handle.focus();
    await handle.press('Home');
    await expect.poll(widthOf).toBeLessThan(before);
    const narrowed = await widthOf();
    await s.page.getByRole('button', { name: 'Save', exact: true, disabled: true }).waitFor();
    await s.page.getByRole('button', { name: 'Close', exact: true }).click();
    await openEntry(s.page, 'Second journal only');
    await visible(picture, 60_000);
    await expect.poll(async () => Math.round(await widthOf())).toBe(Math.round(narrowed));

    await picture.click();
    const viewer = s.page.getByRole('dialog', { name: 'coupe.png' });
    await visible(viewer.getByRole('img'));
    await viewer.getByRole('button', { name: 'Close', exact: true }).click();
    await gone(viewer);

    await openSettings(s.page, 'Storage');
    await s.page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Files', exact: true })
      .click();
    await visible(s.page.getByRole('checkbox').first());

    await s.page.getByRole('button', { name: 'Actions for this file' }).first().click();
    await s.page.getByRole('menu', { name: 'Actions for this file' }).getByRole('menuitem', { name: 'Preview' }).click();
    const shown = s.page.getByRole('dialog', { name: /^Preview: / }).getByRole('img');
    await visible(shown);
    await expect.poll(() => shown.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth)).toBeGreaterThan(0);
    await s.page.keyboard.press('Escape');
    await gone(s.page.getByRole('dialog', { name: /^Preview: / }));
    await visible(s.page.getByRole('heading', { name: 'Files', level: 2 }).first());

    const actions = s.page.getByRole('button', { name: 'Actions for this file' }).first();
    const fileMenu = s.page.getByRole('menu', { name: 'Actions for this file' });
    const editMenu = async () => {
      await actions.click();
      await fileMenu.getByRole('menuitem', { name: 'Edit' }).click();
    };
    await editMenu();
    await fileMenu.getByRole('menuitem', { name: 'Reduce file size…' }).click();
    await s.page.getByRole('dialog', { name: 'Reduce file size' }).getByRole('button', { name: /Maximum saving/ }).click();
    await visible(s.page.getByText(/1 attachment reduced in size/), 120_000);
    await editMenu();
    await visible(fileMenu.getByRole('menuitem', { name: 'Name and description…' }));
    expect(await fileMenu.getByRole('menuitem', { name: 'Reduce file size…' }).count()).toBe(0);
    const scrub = fileMenu.getByRole('menuitem', { name: /Remove metadata/ });
    if (!(await scrub.isDisabled())) {
      await scrub.click();
      await visible(s.page.getByText(/Metadata removed from|had none to remove/), 60_000);
      await editMenu();
    }
    expect(await scrub.isDisabled()).toBe(true);
    await actions.click();
    await gone(fileMenu);

    await visible(s.page.getByTestId('attachment-name').filter({ hasText: 'coupe.png' }).first());
    await editMenu();
    await fileMenu.getByRole('menuitem', { name: 'Name and description…' }).click();
    const naming = s.page.getByRole('dialog', { name: 'Name and description' }).getByRole('textbox', { name: 'Name' });
    await naming.fill('Yellow coupe');
    await naming.press('Enter');
    await visible(s.page.getByTestId('attachment-name').filter({ hasText: 'Yellow coupe' }));
    const find = s.page.getByRole('searchbox', { name: 'Find attachments by name' });
    await find.fill('yellow');
    await expect.poll(() => s.page.getByRole('checkbox').count()).toBe(1);
    await find.fill('no such name');
    await expect.poll(() => s.page.getByRole('checkbox').count()).toBe(0);
    await find.fill('');
    await closeSettings(s.page);

    await openEntry(s.page, 'Second journal only');
    await visible(picture, 60_000);
    await picture.click({ button: 'right' });
    await s.page.getByRole('menu', { name: 'Image' }).getByRole('menuitem', { name: 'Edit' }).click();
    const edit = s.page.getByRole('menu', { name: 'Edit' });
    await expect.poll(() => edit.getByRole('menuitem', { name: 'Reduce file size…' }).count(), { timeout: 60_000 }).toBe(0);
    await visible(edit.getByRole('menuitem', { name: 'Replace…' }));
    await s.page.keyboard.press('Escape');
    await s.page.getByRole('button', { name: 'Close', exact: true }).click();
  }, STEP);

  it("reads a photograph's details, changes one and removes another, from its menu and from its row", async () => {
    const photo = join(s.workspace, 'harbour.jpg');
    const jpeg = await s.app.evaluate(
      ({ nativeImage }, from) => nativeImage.createFromPath(from).resize({ width: 320 }).toJPEG(85).toString('base64'),
      join(root, 'fixtures', 'attachments', 'yellow-coupe.png'),
    );
    writeFileSync(photo, withExif(Buffer.from(jpeg, 'base64')));
    await openEntry(s.page, 'Second journal only');
    await bodyField(s.page).focus();
    await s.page.keyboard.press(END_OF_TEXT);
    await s.page.locator('label', { hasText: 'Add image…' }).locator('input[type="file"]').setInputFiles(photo);
    const picture = bodyField(s.page).getByRole('img', { name: 'harbour.jpg', exact: true });
    await visible(picture, 60_000);
    await s.page.getByRole('button', { name: 'Save', exact: true, disabled: true }).waitFor();

    await picture.click({ button: 'right' });
    await s.page.getByRole('menuitem', { name: 'Details…' }).click();
    const dialog = s.page.getByRole('dialog', { name: 'Details' });
    await visible(dialog.getByText('Harbour Cam'));
    await visible(dialog.getByText('51.47797° N, 0.00147° W'));

    await dialog.getByRole('button', { name: 'Edit Camera maker' }).click();
    await dialog.getByRole('textbox', { name: 'Camera maker' }).fill('Renamed Cam');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await visible(dialog.getByText('Renamed Cam'));
    await dialog.getByRole('button', { name: 'Remove Location' }).click();
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
    await gone(dialog.getByText('51.47797° N, 0.00147° W'));
    await dialog.getByRole('button', { name: 'Close' }).click();
    await gone(dialog);
    await expect.poll(() => picture.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth)).toBeGreaterThan(0);
    await s.page.getByRole('button', { name: 'Save', exact: true, disabled: true }).waitFor();
    await s.page.getByRole('button', { name: 'Close', exact: true }).click();

    await openSettings(s.page, 'Storage');
    await s.page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Files', exact: true }).click();
    const row = s.page.getByRole('listitem').filter({ has: s.page.getByTestId('attachment-name').filter({ hasText: 'harbour.jpg' }) });
    await row.getByRole('button', { name: 'Actions for this file' }).click();
    await s.page.getByRole('menu', { name: 'Actions for this file' }).getByRole('menuitem', { name: 'Details…' }).click();
    await visible(dialog.getByText('Renamed Cam'));
    expect(await dialog.getByText('Location', { exact: true }).count()).toBe(0);
    await dialog.getByRole('button', { name: 'Remove Camera maker' }).click();
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
    await gone(dialog.getByText('Renamed Cam'));
    await dialog.getByRole('button', { name: 'Close' }).click();
    await gone(dialog);
    await closeSettings(s.page);
  }, STEP);

  it('moves a journal\'s writing into the other with a transfer file', async () => {
    await openEntry(s.page, 'Second journal only');
    await s.page.getByRole('button', { name: 'As written' }).click();
    await s.page.getByRole('textbox', { name: 'Entry text as Markdown' }).click();
    await s.page.keyboard.press(END_OF_TEXT);
    await s.page.keyboard.type('\n\n## Carried over\n\n- [x] the formatting');
    await saved(s.page);
    await s.page.getByRole('button', { name: 'Formatted' }).click();
    await visible(bodyField(s.page));

    const transfer = join(s.workspace, 'moving');
    await chooseOnSave(s, transfer);
    await openSettings(s.page, 'Export');
    await s.page.getByRole('button', { name: /^Select where to save the transfer file/ }).click();
    await s.page.getByRole('button', { name: 'Create transfer file' }).click();
    await confirmWithPassword(s.page, SECOND);
    await expect.poll(() => readdirSync(s.workspace).some((f) => f.startsWith('moving')), { timeout: 60_000 }).toBe(true);
    const file = join(s.workspace, readdirSync(s.workspace).find((f) => f.startsWith('moving'))!);

    await closeSettings(s.page);
    await switchTo(FIRST);
    await chooseOnOpen(s, file);
    await openSettings(s.page, 'Import');
    await s.page.getByRole('button', { name: 'Select file to import…' }).click();
    const filePassword = s.page.getByRole('textbox', { name: /^Password for this file/ });
    await filePassword.fill(SECOND);
    await filePassword.press('Enter');
    const review = s.page.getByRole('dialog', { name: 'Review import' });
    await visible(review, 60_000);
    await throughReview(review);
    await gone(review, 60_000);
    await closeSettings(s.page).catch(() => undefined);
    await visible(entryRow(s.page, 'Second journal only'), 60_000);
    await visible(tree(s.page).getByRole('button', { name: /^Imported / }));
    await openEntry(s.page, 'Second journal only');
    await visible(bodyField(s.page).getByRole('heading', { name: 'Carried over', level: 2 }));
    expect(await bodyField(s.page).getByRole('checkbox').isChecked()).toBe(true);
    await visible(bodyField(s.page).getByRole('img').first(), 60_000);
    await chooseOnOpen(s, made);
  }, STEP);

  it('changes a password and replaces the keys: only the new password opens the journal', async () => {
    await openSettings(s.page, 'Password & locking');
    await s.page.getByRole('textbox', { name: /^New password/ }).fill(RENEWED);
    await s.page.getByRole('textbox', { name: /^Confirm new password/ }).fill(RENEWED);
    await s.page.getByRole('button', { name: 'Change password', exact: true }).click();
    const confirm = s.page.getByRole('dialog', { name: 'Change your password' });
    await confirm.getByRole('textbox', { name: /^Journal password/ }).fill(FIRST);
    await confirm.getByRole('button', { name: 'Change password', exact: true }).click();
    await visible(s.page.getByRole('heading', { name: 'Open your journal' }), 300_000);
    expect(await s.page.getByText(/keys were not replaced/i).count()).toBe(0);

    const bytes = readFileSync(made);
    const renewed = await unlockContainer({ read: readerFor(bytes), fileSize: bytes.length, password: new TextEncoder().encode(RENEWED), argon2id: await loadArgon2id() });
    expect(renewed, 'the new password does not open the journal').not.toBeNull();

    await unlock(s.page, RENEWED);
    await visible(entryRow(s.page, 'First journal only'));
    await lock(s.page);
    await s.page.getByRole('textbox', { name: /^Password/ }).fill(FIRST);
    await s.page.getByRole('button', { name: 'Open', exact: true }).click();
    await s.page.waitForTimeout(5_000);
    expect(await s.page.getByRole('button', { name: 'Lock', exact: true }).count()).toBe(0);
    await unlock(s.page, SECOND);
    await visible(entryRow(s.page, 'Second journal only'));
  }, 600_000);

  it('grows the container, and every journal still opens', async () => {
    const size = statSync(made).size;
    await openSettings(s.page, 'Storage');
    await s.page.getByRole('button', { name: 'Make the container bigger…' }).click();
    // Past the size where added images stop being made as small as they can be, the summary says so.
    const slider = s.page.getByRole('slider', { name: 'New container size' });
    await slider.fill('9');
    await visible(s.page.getByRole('heading', { name: 'About 750 MB' }));
    await visible(s.page.getByTestId('images-follow-size'));
    await slider.fill('7');
    await visible(s.page.getByRole('heading', { name: 'About 500 MB' }));
    await gone(s.page.getByTestId('images-follow-size'));
    await s.page.getByRole('button', { name: 'Increase size…' }).click();

    await confirmWithPassword(s.page, RENEWED);
    await visible(s.page.getByRole('dialog').getByRole('alert'));
    expect(statSync(made).size).toBe(size);
    await s.app.evaluate(({ dialog }) => {
      const asked: string[] = [];
      (globalThis as { asked?: string[] }).asked = asked;
      dialog.showMessageBox = ((...args: unknown[]) => {
        const options = args[args.length - 1] as { message: string };
        asked.push(options.message);
        return Promise.resolve({ response: 0, checkboxChecked: false });
      }) as typeof dialog.showMessageBox;
    });
    await confirmWithPassword(s.page, SECOND);
    await visible(s.page.getByRole('alertdialog', { name: /^Increasing the container size/ }));
    await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await expect
      .poll(() => s.app.evaluate(() => (globalThis as { asked?: string[] }).asked ?? []))
      .toEqual(['Wrenmi Journal is still working']);
    await visible(s.page.getByRole('heading', { name: 'Open your journal' }), 300_000);
    expect(await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    expect(statSync(made).size).toBeGreaterThan(size);
    expect(readdirSync(s.home)).toEqual(['notes']);

    // The grown file has a length a new container of that size is given.
    const drawn = new Set<number>();
    for (let draw = 0; draw < 0x1_0000; draw++) {
      drawn.add(planContainerSize(() => Uint8Array.of(draw >> 8, draw & 0xff), { containerBytes: 500 * 1024 * 1024 }).regionBytes);
    }
    const grown = deriveGeometry(statSync(made).size);
    expect(drawn.has(grown.regionBytes), `a region of ${String(grown.regionBytes)} bytes is none a new 500 MB container draws`).toBe(true);
    expect(grown.tailBytes).toBe(deriveGeometry(size).tailBytes);

    await unlock(s.page, RENEWED);
    await visible(entryRow(s.page, 'First journal only'));
    await switchTo(SECOND);
    await visible(entryRow(s.page, 'Second journal only'));
  }, 600_000);

  it('brings a Day One export in, with its pictures and details, and undoes it', async () => {
    await chooseOnOpen(s, join(root, 'fixtures', 'markdown', 'dayone', 'selected-entries-with-media.zip'));
    await openSettings(s.page, 'Import');
    await s.page.getByRole('radio', { name: /^Wrenmi Journal/ }).check();
    await s.page.getByRole('button', { name: PICK_IMPORT }).click();
    await visible(s.page.getByText(/This is a Day One export\. Choose Day One under Import from/), 60_000);
    const review = s.page.getByRole('dialog', { name: 'Review import' });
    expect(await review.count()).toBe(0);
    await s.page.getByRole('radio', { name: /^Day One/ }).check();
    await visible(s.page.getByText('Day One export'), 60_000);
    await visible(review, 60_000);
    await review.getByRole('button', { name: 'Next: fields' }).click();
    const fields = review.getByRole('region', { name: 'Fields' });
    await visible(fields.getByRole('combobox', { name: 'Where Time zone goes' }));
    expect(await fields.getByRole('combobox', { name: 'Where Time zone goes' }).inputValue()).toBe('new');
    await fields.getByRole('combobox', { name: 'Where Device goes' }).selectOption('leave');
    await throughReview(review);
    await gone(review, 60_000);
    await closeSettings(s.page).catch(() => undefined);

    await openEntry(s.page, 'title of the journal goes here (with image)');
    await visible(bodyField(s.page).locator('img[src]').first(), 60_000);
    const values = s.page.getByRole('list', { name: 'Fields' });
    await visible(values.getByRole('button', { name: 'Time zone: Europe/London' }));
    expect(await values.getByRole('button', { name: /^Device/ }).count()).toBe(0);
    expect(await bodyText(s.page)).toContain('body of the journal here');
    await visible(tree(s.page).getByRole('button', { name: 'Journal 2 entries', exact: true }));

    await openSettings(s.page, 'Import');
    const runs = s.page.getByRole('list', { name: 'Recent imports' });
    const undo = async (): Promise<void> => {
      await runs.getByRole('button', { name: 'Undo this import' }).first().click();
      await runs.getByRole('button', { name: 'Delete and undo' }).click();
      await visible(s.page.getByText('Import undone'));
    };
    await undo();
    await visible(runs.getByText(/^Undone /));

    await s.page.getByRole('radio', { name: /^Day One/ }).check();
    await chooseOnOpen(s, join(root, 'fixtures', 'markdown', 'dayone', 'selected-entries-with-media.zip'));
    await s.page.getByRole('button', { name: PICK_IMPORT }).click();
    await visible(review, 60_000);
    await expect.poll(() => review.getByText(/\d+ already here/).count()).toBe(0);
    await throughReview(review);
    await gone(review, 60_000);
    await visible(s.page.getByText('Import complete'));
    await undo();

    await s.page.getByRole('button', { name: 'Clear recent imports info' }).click();
    await gone(runs);
    await closeSettings(s.page);
    await gone(entryRow(s.page, 'title of the journal goes here (with image)'));
    await gone(entryRow(s.page, 'Another title goes here'));
    await expect.poll(() => tree(s.page).getByRole('button', { name: /^Imported / }).count()).toBe(0);
    await s.page.getByRole('button', { name: 'Trash', exact: true }).click();
    await gone(s.page.getByText('Another title goes here'));
    await s.page.getByRole('button', { name: 'Back to the journal', exact: true }).click();
    await chooseOnOpen(s, made);
  }, STEP);

  it('brings an Obsidian vault in from a locked ZIP: its folders, links and bookmarks, then undoes it', async () => {
    await chooseOnOpen(s, join(root, 'fixtures', 'markdown', 'obsidian', 'vault-locked-password1.zip'));
    await openSettings(s.page, 'Import');
    await s.page.getByRole('radio', { name: /^Obsidian/ }).check();
    await s.page.getByRole('button', { name: PICK_IMPORT }).click();
    await visible(s.page.getByText('ZIP protected with a passphrase', { exact: true }), 60_000);
    const review = s.page.getByRole('dialog', { name: 'Review import' });
    await s.page.getByLabel('Passphrase for this ZIP').fill('password2');
    await s.page.keyboard.press('Enter');
    await visible(s.page.getByText('Wrong passphrase'), 60_000);
    expect(await review.count()).toBe(0);
    await s.page.getByLabel('Passphrase for this ZIP').fill('password1');
    await s.page.keyboard.press('Enter');
    await visible(review, 60_000);
    await throughReview(review);
    await gone(review, 60_000);
    await closeSettings(s.page).catch(() => undefined);

    const pinned = s.page.getByRole('list', { name: 'Bookmarks' });
    await visible(pinned.getByRole('button', { name: /^a note here/ }), 60_000);
    await visible(pinned.getByRole('button', { name: /^another folder/ }));
    await pinned.getByRole('button', { name: /^a note here/ }).click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('a note here');
    await bodyField(s.page).getByRole('button', { name: 'somethingInteresting, link to an entry' }).click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('somethingInteresting');
    expect(await bodyText(s.page)).toContain('this should be bold!');

    await openEntry(s.page, 'entry that references whole content of other wiki');
    const embed = bodyField(s.page).getByRole('group', { name: 'Embedded entry: a note here' });
    await visible(embed, 60_000);
    await visible(embed.getByText(/obsidian note with some wikilink content/));
    expect(await embed.getByRole('textbox').getAttribute('aria-readonly')).toBe('true');
    await embed.getByRole('button', { name: 'Open to edit' }).click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('a note here');

    await openSettings(s.page, 'Import');
    const runs = s.page.getByRole('list', { name: 'Recent imports' });
    await runs.getByRole('button', { name: 'Undo this import' }).first().click();
    await runs.getByRole('button', { name: 'Delete and undo' }).click();
    await visible(s.page.getByText('Import undone'));
    await s.page.getByRole('button', { name: 'Clear recent imports info' }).click();
    await gone(runs);
    await closeSettings(s.page);
    await gone(pinned);
    await expect.poll(() => tree(s.page).getByRole('button', { name: /^Imported / }).count()).toBe(0);
    await chooseOnOpen(s, made);
  }, STEP);

  it('brings plain Markdown in by that name, takes one notebook out as Markdown, and brings it back whole', async () => {
    const plain = join(s.workspace, 'plain-notes');
    mkdirSync(join(plain, 'Trips'), { recursive: true });
    writeFileSync(join(plain, 'Trips', 'Lisbon.md'), 'Tram 28, then [[Porto]].\n');
    writeFileSync(join(plain, 'Porto.md'), '<div style="color: #2a2320">Ribeira</div>\n\nBridges over the Douro. #douro #8f3d26\n');
    const review = s.page.getByRole('dialog', { name: 'Review import' });
    const imported = /^Imported from Markdown /;
    const actions = tree(s.page).getByRole('button', { name: /^Actions for Imported from Markdown / });
    const undoAll = async (): Promise<void> => {
      await openSettings(s.page, 'Import');
      const runs = s.page.getByRole('list', { name: 'Recent imports' });
      await runs.getByRole('button', { name: 'Undo this import' }).first().click();
      await runs.getByRole('button', { name: 'Delete and undo' }).click();
      await visible(s.page.getByText('Import undone'));
      await s.page.getByRole('button', { name: 'Clear recent imports info' }).click();
      await gone(runs);
      await closeSettings(s.page);
      await expect.poll(() => tree(s.page).getByRole('button', { name: imported }).count()).toBe(0);
    };

    await chooseOnOpen(s, plain);
    await openSettings(s.page, 'Import');
    await s.page.getByRole('radio', { name: /^Markdown/ }).check();
    await s.page.getByRole('button', { name: 'Select folder to import…' }).click();
    await visible(review, 60_000);
    await review.getByRole('button', { name: 'Next: tags' }).click();
    await visible(review.getByRole('checkbox', { name: /^douro/ }));
    expect(await review.getByRole('checkbox', { name: /^2a2320/ }).count()).toBe(0);
    await review.getByRole('button', { name: 'Leave it out' }).click();
    expect(await review.getByRole('checkbox', { name: /^8f3d26/ }).isChecked()).toBe(false);
    await throughReview(review);
    await gone(review, 60_000);
    await closeSettings(s.page).catch(() => undefined);
    await visible(tree(s.page).getByRole('button', { name: imported }), 60_000);
    await visible(notebookRow(s.page, 'Trips'));
    await openEntry(s.page, 'Porto');
    const portoTags = s.page.getByRole('list', { name: 'Tags on this entry' });
    await visible(portoTags.getByText('douro', { exact: true }));
    expect(await portoTags.getByText('8f3d26', { exact: true }).count()).toBe(0);
    await openEntry(s.page, 'Lisbon');
    await bodyField(s.page).getByRole('button', { name: 'Porto, link to an entry' }).click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Porto');

    const out = join(s.workspace, 'one-notebook');
    mkdirSync(out);
    await chooseOnOpen(s, out);
    await actions.click();
    await fromMenu(s.page, 'More', 'Export this notebook…');
    const dialog = s.page.getByRole('dialog', { name: /^Export Imported from Markdown / });
    await visible(dialog);
    await pick(dialog.getByRole('radio', { name: /^Markdown/ }));
    await pick(dialog.getByRole('radio', { name: /^Folder/ }));
    await dialog.getByRole('button', { name: 'Select export folder…' }).click();
    await dialog.getByRole('button', { name: 'Export as folder' }).click();
    const confirm = s.page.getByRole('dialog', { name: 'Export your data' });
    await confirm.getByRole('textbox', { name: /password/i }).fill(SECOND);
    await confirm.getByRole('button').filter({ hasNotText: /^(Cancel|Show password)$/ }).last().click();
    await visible(dialog.getByRole('status').filter({ hasText: /^Written: / }), 60_000);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await gone(dialog);
    expect(readdirSync(join(out, 'entries')).filter((f) => f.endsWith('.md'))).toHaveLength(2);

    await undoAll();
    await chooseOnOpen(s, out);
    await openSettings(s.page, 'Import');
    await s.page.getByRole('radio', { name: /^Markdown/ }).check();
    await s.page.getByRole('button', { name: /^Select (a different )?folder( to import)?…$/ }).click();
    await visible(review, 60_000);
    await throughReview(review);
    await gone(review, 60_000);
    await closeSettings(s.page).catch(() => undefined);
    await visible(notebookRow(s.page, 'Trips'), 60_000);
    await openEntry(s.page, 'Lisbon');
    await bodyField(s.page).getByRole('button', { name: 'Porto, link to an entry' }).click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Porto');
    await undoAll();

    await chooseManyOnOpen(s, [join(plain, 'Trips', 'Lisbon.md'), join(plain, 'Porto.md')]);
    await openSettings(s.page, 'Import');
    await s.page.getByRole('radio', { name: /^Markdown/ }).check();
    await s.page.getByRole('button', { name: PICK_IMPORT }).click();
    await visible(review, 60_000);
    await throughReview(review);
    await gone(review, 60_000);
    await closeSettings(s.page).catch(() => undefined);
    await openEntry(s.page, 'Lisbon');
    await bodyField(s.page).getByRole('button', { name: 'Porto, link to an entry' }).click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Porto');
    await undoAll();
    await chooseOnOpen(s, made);
  }, STEP);

  it('brings Joplin in from its export file, then from its own folder, which connects what the export left waiting', async () => {
    const joplin = (...parts: string[]): string => join(root, 'fixtures', 'markdown', 'joplin', 'e2ee-on', ...parts);
    const review = s.page.getByRole('dialog', { name: 'Review import' });
    await chooseOnOpen(s, joplin('export.jex'));
    await openSettings(s.page, 'Import');
    await s.page.getByRole('radio', { name: /^Joplin/ }).check();
    await s.page.getByRole('button', { name: PICK_IMPORT }).click();
    await visible(s.page.getByText('Joplin export or profile'), 60_000);
    await visible(review, 60_000);
    await throughReview(review);
    await gone(review, 60_000);
    await closeSettings(s.page).catch(() => undefined);

    await visible(tree(s.page).getByRole('button', { name: /^😘 Folder notebook with emoji/ }), 60_000);
    await openEntry(s.page, 'a new note here');
    await visible(bodyField(s.page).getByRole('img', { name: 'Screenshot 2026-10-26 at 09.36.10.png' }), 60_000);
    await visible(s.page.getByRole('list', { name: 'Fields' }).getByRole('button', { name: 'Place: 51.4769, -0.0005' }));
    await visible(bodyField(s.page).getByRole('button', { name: /^Joplin entry not imported yet/ }));
    await visible(s.page.getByRole('note', { name: 'Links not imported yet' }).getByText(/joplin:\/\/x-callback-url\/openNote\?id=5cf8de0cf1984453b6eadcdf3fc13244/));
    await openEntry(s.page, '5. Joplin Privacy Policy');
    await visible(s.page.getByRole('list', { name: 'Tags on this entry' }).getByText('onetag', { exact: true }));

    await chooseOnOpen(s, joplin('profile'));
    await openSettings(s.page, 'Import');
    await s.page.getByRole('radio', { name: /^Joplin/ }).check();
    await s.page.getByRole('button', { name: 'Select folder to import…' }).click();
    await visible(review, 60_000);
    await visible(review.getByText(/Left in Joplin: 1 file no note shows, 4 earlier versions of notes\./));
    await throughReview(review);
    await gone(review, 60_000);
    await closeSettings(s.page).catch(() => undefined);

    await openEntry(s.page, 'a new note here');
    await bodyField(s.page).getByRole('button', { name: /^1\. Welcome to Joplin!, link to an entry/ }).click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('1. Welcome to Joplin!');

    await openSettings(s.page, 'Import');
    const runs = s.page.getByRole('list', { name: 'Recent imports' });
    for (let i = 0; i < 2; i += 1) {
      await runs.getByRole('button', { name: 'Undo this import' }).first().click();
      await runs.getByRole('button', { name: 'Delete and undo' }).click();
      await visible(s.page.getByText('Import undone'));
      await gone(s.page.getByText('Import undone'), 60_000).catch(() => undefined);
    }
    await s.page.getByRole('button', { name: 'Clear recent imports info' }).click();
    await gone(runs);
    await closeSettings(s.page);
    await gone(entryRow(s.page, 'a new note here'));
    await expect.poll(() => tree(s.page).getByRole('button', { name: /^Imported / }).count()).toBe(0);
    await s.page.getByRole('button', { name: 'Trash', exact: true }).click();
    await gone(s.page.getByText('to trash', { exact: true }));
    await s.page.getByRole('button', { name: 'Back to the journal', exact: true }).click();
    await chooseOnOpen(s, made);
  }, STEP);

  it('brings pages saved by Joplin’s clipper as their articles, with their pictures and where they came from, then undoes it', async () => {
    await chooseOnOpen(s, join(root, 'fixtures', 'markdown', 'joplin', 'clips', 'clips.jex'));
    const review = s.page.getByRole('dialog', { name: 'Review import' });
    await openSettings(s.page, 'Import');
    await s.page.getByRole('radio', { name: /^Joplin/ }).check();
    await s.page.getByRole('button', { name: PICK_IMPORT }).click();
    await visible(review, 60_000);
    await visible(review.getByText(/2 saved web pages’ menus, styles and page layout/));
    await throughReview(review);
    await gone(review, 60_000);
    await closeSettings(s.page).catch(() => undefined);

    await entryRow(s.page, 'Harbour ferry to run all winter with cheaper morning tickets').click();
    await expect.poll(() => titleField(s.page).inputValue(), { timeout: 60_000 }).toMatch(/^Harbour ferry to run all winter/);
    const body = bodyField(s.page);
    await visible(body.getByRole('heading', { name: 'Harbour ferry to run all winter with cheaper morning tickets', level: 1 }), 60_000);
    await visible(body.getByRole('link', { name: 'the Gazette reports, external' }));
    expect(await bodyText(s.page)).not.toMatch(/<div|<span|Accessibility Help/);
    const picture = body.getByRole('img').first();
    await visible(picture, 60_000);
    await picture.click({ button: 'right' });
    await visible(s.page.getByRole('menuitem', { name: 'View original source (online)' }));
    await s.page.keyboard.press('Escape');

    await openSettings(s.page, 'Import');
    const runs = s.page.getByRole('list', { name: 'Recent imports' });
    await runs.getByRole('button', { name: 'Undo this import' }).first().click();
    await runs.getByRole('button', { name: 'Delete and undo' }).click();
    await visible(s.page.getByText('Import undone'));
    await s.page.getByRole('button', { name: 'Clear recent imports info' }).click();
    await gone(runs);
    await closeSettings(s.page);
    await expect.poll(() => tree(s.page).getByRole('button', { name: /^Imported / }).count()).toBe(0);
    await s.page.getByRole('button', { name: 'Trash', exact: true }).click();
    await gone(s.page.getByText('to trash', { exact: true }));
    await s.page.getByRole('button', { name: 'Back to the journal', exact: true }).click();
    await chooseOnOpen(s, made);
  }, STEP);

  it('brings Joplin’s encrypted sync folder in from a ZIP, with Joplin’s own password, then undoes it', async () => {
    await openSettings(s.page, 'Import');
    await s.page.getByRole('radio', { name: /^Joplin/ }).check();

    const where = s.page.getByRole('region', { name: 'Where to find it' });
    await expect.poll(() => where.getByRole('listitem').first().textContent()).toMatch(/^Joplin on this computer\./);
    await s.app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = (options: unknown) => {
        (globalThis as { asked?: unknown }).asked = options;
        return Promise.resolve({ canceled: true, filePaths: [] });
      };
    });
    await s.page.getByRole('button', { name: /^Select folder to import…$/ }).click();
    type Asked = { asked?: { title: string; defaultPath?: string } };
    await expect.poll(() => s.app.evaluate(() => (globalThis as Asked).asked !== undefined)).toBe(true);
    const asked = await s.app.evaluate(() => (globalThis as Asked).asked);
    const joplin = join(homedir(), '.config', 'joplin-desktop');
    expect(asked?.title).toBe('Choose Joplin’s folder');
    expect(asked?.defaultPath).toBe(existsSync(joplin) ? joplin : process.platform === 'darwin' ? homedir() : undefined);

    await chooseOnOpen(s, join(root, 'fixtures', 'markdown', 'joplin', 'e2ee-on', 'sync.zip'));
    await s.page.getByRole('button', { name: PICK_IMPORT }).click();
    await visible(s.page.getByText('Joplin sync folder · encrypted', { exact: true }), 60_000);
    await visible(s.page.getByText('Needs your Joplin password', { exact: true }));
    const review = s.page.getByRole('dialog', { name: 'Review import' });
    await s.page.getByLabel('Joplin encryption password').fill('password2');
    await s.page.keyboard.press('Enter');
    await visible(s.page.getByText('Wrong password', { exact: true }), 60_000);
    expect(await review.count()).toBe(0);
    await s.page.getByLabel('Joplin encryption password').fill('password1');
    await s.page.keyboard.press('Enter');
    await visible(review, 60_000);
    await throughReview(review);
    await gone(review, 60_000);
    await closeSettings(s.page).catch(() => undefined);

    await visible(tree(s.page).getByRole('button', { name: /^👋 Welcome!/ }), 60_000);
    await openEntry(s.page, 'a new note here');
    await visible(bodyField(s.page).getByRole('img', { name: 'Screenshot 2026-10-26 at 09.36.10.png' }), 60_000);
    await openEntry(s.page, '1. Welcome to Joplin!');
    await expect.poll(() => bodyField(s.page).locator('img[src]').count(), { timeout: 60_000 }).toBeGreaterThan(0);

    await openSettings(s.page, 'Import');
    const runs = s.page.getByRole('list', { name: 'Recent imports' });
    await runs.getByRole('button', { name: 'Undo this import' }).first().click();
    await runs.getByRole('button', { name: 'Delete and undo' }).click();
    await visible(s.page.getByText('Import undone'));
    await s.page.getByRole('button', { name: 'Clear recent imports info' }).click();
    await gone(runs);
    await closeSettings(s.page);
    await gone(entryRow(s.page, 'a new note here'));
    await expect.poll(() => tree(s.page).getByRole('button', { name: /^Imported / }).count()).toBe(0);
    await chooseOnOpen(s, made);
  }, STEP);

  it('connects Day One links across journals imported apart, and imports several ZIPs as one', async () => {
    const zip = (name: string): string => join(root, 'fixtures', 'markdown', 'dayone', name);
    const food = zip('food-links-to-therapy.zip');
    const therapy = zip('therapy-links-to-food.zip');
    const review = s.page.getByRole('dialog', { name: 'Review import' });
    const runs = s.page.getByRole('list', { name: 'Recent imports' });
    const bring = async (): Promise<void> => {
      await openSettings(s.page, 'Import');
      await s.page.getByRole('radio', { name: /^Day One/ }).check();
      await s.page.getByRole('button', { name: PICK_IMPORT }).click();
      await visible(review, 60_000);
      await throughReview(review);
      await gone(review, 60_000);
    };
    const chip = (name: RegExp) => bodyField(s.page).getByRole('button', { name });

    await chooseOnOpen(s, food);
    await bring();
    await closeSettings(s.page).catch(() => undefined);
    await openEntry(s.page, 'Food entry that has some links');
    await visible(chip(/^Day One entry not imported yet, link to an entry/));
    await visible(chip(/^Day One journal not imported yet, link to a notebook/));
    const note = s.page.getByRole('note', { name: 'Links not imported yet' });
    await visible(note);
    await visible(note.getByText('https://dayone.me/journals/105459909551', { exact: true }));

    await chip(/^Day One entry not imported yet/).click({ button: 'right' });
    await s.page.getByRole('menuitem', { name: 'Keep as Day One address' }).click();
    await gone(chip(/^Day One entry not imported yet/));
    await visible(bodyField(s.page).getByText('https://dayone.me/journals/105459909551/2D3749BD4248559880FC91C8493C6376'));
    await visible(note.getByText(/^1 link here points/));
    await s.page.keyboard.press('ControlOrMeta+z');
    await visible(chip(/^Day One entry not imported yet/));
    await visible(note.getByText(/^2 links here point/));

    await chip(/^Day One journal not imported yet/).click({ button: 'right' });
    await s.page.getByRole('menuitem', { name: 'Import from Day One…' }).click();
    await visible(s.page.getByRole('heading', { name: 'Import', level: 2 }));
    expect(await s.page.getByRole('radio', { name: /^Day One/ }).isChecked()).toBe(true);
    await visible(s.page.getByRole('list', { name: 'Waiting for' }).getByText(/links? from Food entry that has some links/));

    await chooseOnOpen(s, therapy);
    await s.page.getByRole('button', { name: PICK_IMPORT }).click();
    await visible(review, 60_000);
    await throughReview(review);
    await gone(review, 60_000);
    await visible(s.page.getByText(/1 link connected/));
    await gone(s.page.getByRole('list', { name: 'Waiting for' }));
    await closeSettings(s.page).catch(() => undefined);
    await openEntry(s.page, 'Food entry that has some links');
    await visible(chip(/^Therapy entry that has some links, link to an entry/));
    await visible(chip(/^Therapy, link to a notebook/));
    await gone(note);

    const undoAll = async (): Promise<void> => {
      await openSettings(s.page, 'Import');
      const undoable = runs.getByRole('button', { name: 'Undo this import' });
      for (let left = await undoable.count(); left > 0; left--) {
        await undoable.first().click();
        await runs.getByRole('button', { name: 'Delete and undo' }).click();
        await expect.poll(() => undoable.count(), { timeout: 60_000 }).toBe(left - 1);
      }
      await s.page.getByRole('button', { name: 'Clear recent imports info' }).click();
      await gone(runs);
    };
    await undoAll();
    await chooseManyOnOpen(s, [food, therapy]);
    await bring();
    await visible(runs);
    expect(await runs.getByRole('listitem').count()).toBe(1);
    await closeSettings(s.page).catch(() => undefined);
    await openEntry(s.page, 'Therapy entry that has some links');
    await visible(chip(/^Food entry that has some links, link to an entry/));
    await undoAll();
    await closeSettings(s.page);
    await chooseOnOpen(s, made);
  }, STEP);

  it('empties the trash, and the picture an emptied entry held leaves the attachments', async () => {
    const pictures = async (): Promise<number> => {
      await openSettings(s.page, 'Storage');
      await s.page
        .getByRole('navigation', { name: 'Settings sections' })
        .getByRole('button', { name: 'Files', exact: true })
        .click();
      await visible(s.page.getByRole('heading', { name: 'Files', level: 2 }).first());
      await expect.poll(() => s.page.getByText('Loading…').count(), { timeout: 30_000 }).toBe(0);
      const count = await s.page.getByRole('checkbox').count();
      await closeSettings(s.page);
      return count;
    };
    const before = await pictures();

    const tiny = join(s.workspace, 'tiny.png');
    const scaled = await s.app.evaluate(
      ({ nativeImage }, from) =>
        nativeImage.createFromPath(from).resize({ width: 64 }).toPNG().toString('base64'),
      join(root, 'fixtures', 'attachments', 'yellow-coupe.png'),
    );
    writeFileSync(tiny, Buffer.from(scaled, 'base64'));
    await newEntry(s.page, { title: 'Into the trash', body: 'with a picture' });
    await bodyField(s.page).click();
    await s.page.locator('label', { hasText: 'Add image…' }).locator('input[type="file"]').setInputFiles(tiny);
    await visible(bodyField(s.page).getByRole('img').first(), 60_000);
    await s.page.getByRole('button', { name: 'Save', exact: true, disabled: true }).waitFor();
    await s.page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(pictures, { timeout: 30_000 }).toBe(before + 1);

    await trashEntry(s.page, 'Into the trash');
    await gone(entryRow(s.page, 'Into the trash'));
    await s.page.getByRole('button', { name: 'Trash', exact: true }).click();
    const trash = s.page.getByRole('list', { name: 'Entries in the trash' });
    await visible(trash.getByText('Into the trash'));

    await s.page.getByRole('button', { name: 'Empty trash', exact: true }).click();
    await visible(s.page.getByText(/Delete 1 entry for good\?/));
    await s.page.getByRole('group', { name: 'Empty trash' }).getByRole('button', { name: 'Delete forever' }).click();
    await visible(s.page.getByText('Deleted 1 entry for good.'));
    await visible(trash.getByText('Trash is empty.'));
    expect(await s.page.getByRole('button', { name: 'Empty trash', exact: true }).isDisabled()).toBe(true);
    await s.page.getByRole('button', { name: 'Back to the journal', exact: true }).click();

    expect(await pictures()).toBe(before);

    // The journal's own database keeps no row of what was deleted, and its search index is set to drop the words.
    await lock(s.page);
    const held = acquireContainerLock(made);
    if (held === null) throw new Error('the container is held');
    try {
      const vault = await openVault({
        path: made,
        password: new TextEncoder().encode(SECOND),
        argon2id: await loadArgon2id(),
        randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
      });
      if (vault === null) throw new Error('the journal did not open');
      try {
        const one = (sql: string): unknown => vault.db.query(sql)[0]?.[0];
        expect(one('SELECT count(*) FROM entries WHERE deleted_at IS NOT NULL OR purged_at IS NOT NULL')).toBe(0);
        expect(one('SELECT count(*) FROM notebooks WHERE purged_at IS NOT NULL')).toBe(0);
        expect(one("SELECT v FROM entries_fts_config WHERE k = 'secure-delete'")).toBe(1);
      } finally {
        await vault.close();
      }
    } finally {
      held.release();
    }
    await unlock(s.page, SECOND);
  }, STEP);

  it('resets one journal: it opens empty, and the other journal is whole', async () => {
    await openSettings(s.page, 'Maintenance');
    await s.page.getByRole('button', { name: 'Reset or delete journal…' }).click();
    const page = s.page.getByRole('region', { name: 'Reset or delete this journal' });
    expect(await page.getByRole('radio', { name: /^Reset this journal/ }).isChecked()).toBe(true);
    await page.getByRole('button', { name: 'Reset journal…' }).click();
    const asked = s.page.getByRole('dialog', { name: 'Reset this journal' });
    await asked.getByRole('textbox', { name: /^Journal password/ }).fill(SECOND);
    await asked.getByRole('textbox', { name: 'Type RESET JOURNAL to confirm' }).fill('RESET JOURNAL');
    await asked.getByRole('button', { name: 'Reset journal' }).click();
    await visible(s.page.getByRole('heading', { name: 'Open your journal' }), 300_000);

    await unlock(s.page, SECOND);
    await expect.poll(() => entryRow(s.page, 'Second journal only').count()).toBe(0);
    await saysNothingAboutWhichJournal(s.page);
    await switchTo(RENEWED);
    await visible(entryRow(s.page, 'First journal only'));
    await visible(entryRow(s.page, 'Second journal only'));
  }, 600_000);

  it('refuses a journal a newer version changed, or opens it read-only, writes nothing to it, and still exports', async () => {
    await lock(s.page);
    const argon2id = await loadArgon2id();
    const inJournal = async <T,>(password: string, run: (db: { run: (sql: string, p: unknown[]) => unknown; exec: (sql: string) => void; query: (sql: string) => unknown[][] }) => T): Promise<T> => {
      const held = acquireContainerLock(made);
      if (held === null) throw new Error('the container is held');
      try {
        const vault = await openVault({ path: made, password: new TextEncoder().encode(password), argon2id, randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)) });
        if (vault === null) throw new Error('the journal did not open');
        try {
          return run(vault.db as never);
        } finally {
          await vault.close();
        }
      } finally {
        held.release();
      }
    };
    const leaveAt = (password: string, version: number, floors: { read: number; write: number }, by?: string): Promise<void> =>
      inJournal(password, (db) => {
        for (const [key, value] of [['read_floor', floors.read], ['write_floor', floors.write]] as const) {
          db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [key, new TextEncoder().encode(String(value))]);
        }
        if (by !== undefined) db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', ['write_floor_by', new TextEncoder().encode(by)]);
        db.exec(`PRAGMA user_version = ${String(version)}`);
      });
    const everything = (password: string): Promise<string> =>
      inJournal(password, (db) => {
        const out: string[] = [`v${String(db.query('PRAGMA user_version')[0]?.[0])}`];
        for (const [name, sql] of db.query('SELECT name, sql FROM sqlite_master ORDER BY type, name') as [string, string | null][]) {
          out.push(`${name}:${String(sql)}`);
          if (sql === null || !/^CREATE TABLE/i.test(sql)) continue;
          out.push(
            ...db
              .query(`SELECT * FROM "${name}"`)
              .map((row) => row.map((v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : String(v))).join('|'))
              .sort(),
          );
        }
        return out.join('\n');
      });

    await leaveAt(SECOND, SCHEMA_VERSION + 1, { read: SCHEMA_VERSION + 1, write: SCHEMA_VERSION + 1 });

    const field = s.page.getByRole('textbox', { name: /^Password/ });
    const attempt = async (password: string): Promise<void> => {
      const choose = s.page.getByRole('button', { name: /^Open an existing Journal Vault/ });
      await choose.or(field).first().waitFor({ state: 'visible', timeout: 30_000 });
      if (await choose.isVisible()) await choose.click();
      await field.fill(password);
      await s.page.getByRole('button', { name: 'Open', exact: true }).click();
    };
    await attempt(SECOND);
    await visible(s.page.getByRole('alert').filter({ hasText: 'This journal was changed by a newer version of Wrenmi Journal. Update Wrenmi Journal to open it.' }), 60_000);
    await attempt('not any journal in here');
    await visible(s.page.getByRole('alert').filter({ hasText: /^Did not open\.$/ }), 60_000);

    await leaveAt(SECOND, SCHEMA_VERSION + 1, floorsOf(MIGRATIONS, SCHEMA_VERSION));
    await attempt(SECOND);
    await visible(s.page.getByRole('button', { name: 'Lock', exact: true }), 60_000);
    await expect.poll(() => s.page.getByRole('alert').filter({ hasText: /^Read-only:/ }).count()).toBe(0);
    await lock(s.page);

    await leaveAt(RENEWED, SCHEMA_VERSION + 1, { read: 1, write: SCHEMA_VERSION + 1 }, '99.0.0');
    const before = await everything(RENEWED);
    const dated = statSync(made, { bigint: true }).mtimeNs;
    await attempt(RENEWED);
    const intro = s.page.getByRole('dialog', { name: 'This version of Wrenmi Journal is out of date' });
    await visible(intro, 60_000);
    await visible(intro.getByText(`This is version ${VERSION}. Update to version 99.0.0 or newer to use it fully again.`));
    await s.app.evaluate(({ shell }) => {
      const pages: string[] = [];
      (globalThis as { updatePages?: string[] }).updatePages = pages;
      shell.openExternal = (url: string) => {
        pages.push(url);
        return Promise.resolve();
      };
    });
    const pages = () => s.app.evaluate(() => [...((globalThis as { updatePages?: string[] }).updatePages ?? [])]);
    const page = 'https://github.com/Adamantite-Labs/wrenmi-journal/releases/latest';
    await intro.getByRole('button', { name: 'Update Wrenmi Journal' }).click();
    await expect.poll(pages).toEqual([page]);
    expect(await intro.getByRole('button').allTextContents()).toEqual(['Update Wrenmi Journal', 'Continue reading']);
    await intro.getByRole('button', { name: 'Continue reading' }).click();
    await expect.poll(() => intro.count()).toBe(0);
    const bar = s.page.getByRole('alert').filter({ hasText: 'Read-only: this version of Wrenmi Journal is out of date' });
    await openEntry(s.page, 'First journal only');
    await visible(bar, 60_000);
    await visible(bar.getByText(`This is version ${VERSION}; changing it needs version 99.0.0 or newer.`));
    await bar.getByRole('button', { name: 'Update Wrenmi Journal' }).click();
    await expect.poll(pages).toEqual([page, page]);
    expect(await bar.getByRole('button').allTextContents()).toEqual(['Update Wrenmi Journal']);
    await expect.poll(() => bodyField(s.page).getAttribute('contenteditable')).toBe('false');
    await s.page.getByRole('button', { name: 'Add New Journal Entry' }).click();
    await visible(s.page.getByText('This journal is read-only'));
    expect(await entryRow(s.page, 'Untitled').count()).toBe(0);

    const out = join(s.workspace, 'from-read-only');
    await chooseOnSave(s, out);
    await openSettings(s.page, 'Export');
    await visible(bar);
    await s.page.getByRole('button', { name: /^Select where to save the transfer file/ }).click();
    await s.page.getByRole('button', { name: 'Create transfer file' }).click();
    await confirmWithPassword(s.page, RENEWED);
    await expect.poll(() => readdirSync(s.workspace).some((f) => f.startsWith('from-read-only')), { timeout: 60_000 }).toBe(true);
    await closeSettings(s.page);
    await lock(s.page);
    await expect.poll(() => statSync(made, { bigint: true }).mtimeNs > dated).toBe(true);
    expect(await everything(RENEWED)).toBe(before);

    await leaveAt(RENEWED, SCHEMA_VERSION, floorsOf(MIGRATIONS, SCHEMA_VERSION));
    await unlock(s.page, RENEWED);
    await expect.poll(() => s.page.getByRole('alert').filter({ hasText: /^Read-only:/ }).count()).toBe(0);
  }, 600_000);

  it('deletes one journal completely: its password opens nothing, only its slot changed, all of it, and the other journal is whole', async () => {
    await switchTo(SECOND);
    const before = await snapshotContainer(made, join(s.workspace, 'before-erase.bin'));
    await openSettings(s.page, 'Maintenance');
    await s.page.getByRole('button', { name: 'Reset or delete journal…' }).click();
    const page = s.page.getByRole('region', { name: 'Reset or delete this journal' });
    await page.getByRole('radio', { name: /^Delete this journal completely/ }).check();
    await page.getByRole('button', { name: 'Delete journal…' }).click();
    const asked = s.page.getByRole('dialog', { name: 'Delete this journal completely' });
    await asked.getByRole('textbox', { name: /^Journal password/ }).fill(SECOND);
    await asked.getByRole('textbox', { name: 'Type DELETE JOURNAL to confirm' }).fill('DELETE JOURNAL');
    await asked.getByRole('button', { name: 'Delete journal' }).click();
    await visible(s.page.getByRole('heading', { name: 'Open your journal' }), 300_000);
    await visible(s.page.getByText('The password no longer opens anything.', { exact: false }));

    const after = await snapshotContainer(made, join(s.workspace, 'after-erase.bin'));
    const diff = await diffImages(before, after);
    expect(diff.sizeDelta).toBe(0);
    expect(diff.slotsTouched).toHaveLength(1);
    expect(diff.ranges.every((range) => range.region.slot === diff.slotsTouched[0])).toBe(true);
    expect(diff.differingBytes).toBeGreaterThan(before.geometry.regionBytes * 0.99);

    const field = s.page.getByRole('textbox', { name: /^Password/ });
    const choose = s.page.getByRole('button', { name: /^Open an existing Journal Vault/ });
    await choose.or(field).first().waitFor({ state: 'visible', timeout: 30_000 });
    if (await choose.isVisible()) await choose.click();
    await field.fill(SECOND);
    await s.page.getByRole('button', { name: 'Open', exact: true }).click();
    await visible(s.page.getByRole('alert').filter({ hasText: /^Did not open\.$/ }), 60_000);

    await unlock(s.page, RENEWED);
    await visible(entryRow(s.page, 'First journal only'));
  }, 600_000);
});

describe.skipIf(!ready)('a container that cannot be made says why', () => {
  let t: Session;
  beforeAll(async () => {
    t = await launch();
  }, STEP);
  afterAll(() => close(t));
  beforeEach(() => keepScreenOnFailure(() => t));

  it('names the cause, and saves the details without the path', async () => {
    const folder = join(t.home, 'gone');
    mkdirSync(folder);
    await chooseOnSave(t, join(folder, 'notes'));
    await t.page.getByRole('button', { name: /^Start a new journal/ }).click();
    await t.page.getByRole('slider', { name: 'Journal Vault size' }).fill('0');
    await t.page.getByRole('button', { name: 'Continue', exact: true }).click();
    await t.page.getByRole('button', { name: 'Select save location…' }).click();
    await visible(t.page.getByText('Ready to save'));
    await t.page.getByRole('button', { name: 'Continue', exact: true }).click();
    await t.page.getByRole('textbox', { name: /^Password/ }).fill(FIRST);
    await t.page.getByRole('textbox', { name: /^Confirm password/ }).fill(FIRST);
    await t.page.getByRole('button', { name: 'Continue', exact: true }).click();
    await t.page.getByRole('button', { name: 'Continue', exact: true }).click();
    await pick(t.page.getByRole('checkbox', { name: /^I have saved/ }));
    rmSync(folder, { recursive: true });
    await t.page.getByRole('button', { name: 'Create Journal Vault' }).click();
    const alert = t.page.getByRole('alert').filter({ hasText: /could not be created/ });
    await visible(alert.getByText(/That folder is not there any more/), 120_000);

    const details = join(t.workspace, 'details.txt');
    await chooseOnSave(t, details);
    await alert.getByRole('button', { name: 'Save details…' }).click();
    await visible(alert.getByText('Details saved.'));
    const text = readFileSync(details, 'utf8');
    expect(text).toMatch(/POST \/vault\/create {2}FOLDER_MISSING/);
    expect(text).not.toContain(t.home);
    expect(text).not.toContain('gone');
  }, 600_000);
});

describe.skipIf(!ready)("the start screen says when Chromium's sandbox is off", () => {
  const notice = (t: Session) => t.page.getByRole('note').filter({ hasText: 'One layer of protection is off' });

  it('says so on a launch without it, and nothing on a launch with it', async () => {
    const without = await launch({ sandbox: false });
    try {
      await visible(notice(without));
    } finally {
      await close(without);
    }
    const withIt = await launch();
    try {
      await visible(withIt.page.getByRole('button', { name: /^Start a new journal/ }));
      const facts = await withIt.page.evaluate(() =>
        (globalThis as unknown as { wrenmi: { host: () => Promise<{ sandboxOff: boolean }> } }).wrenmi.host(),
      );
      expect(facts.sandboxOff).toBe(false);
      expect(await notice(withIt).count()).toBe(0);
    } finally {
      await close(withIt);
    }
  }, STEP);
});

describe.skipIf(!ready)('check for updates, from the start screen', () => {
  it('asks only when pressed, once each time, and answers from a local release server', async () => {
    const heard: { url: string; headers: IncomingHttpHeaders }[] = [];
    let answer = { status: 200, body: '' };
    const releases = createServer((request, response) => {
      heard.push({ url: request.url ?? '', headers: request.headers });
      response.writeHead(answer.status, { 'content-type': 'application/json', 'set-cookie': 'seen=1' });
      response.end(answer.body);
    });
    await new Promise<void>((resolve) => releases.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${String((releases.address() as AddressInfo).port)}`;
    const t = await launch({ env: { WRENMI_TEST_RELEASES: 'someone/journal' } });
    try {
      await t.app.evaluate(({ session, shell }, to) => {
        session.fromPartition('wrenmi-updates', { cache: false }).protocol.handle('https', async (request) => {
          const url = new URL(request.url);
          const got = await fetch(`${to}/${url.host}${url.pathname}${url.search}`, { headers: Object.fromEntries(request.headers) });
          return new Response(await got.text(), { status: got.status, headers: { 'set-cookie': got.headers.get('set-cookie') ?? '' } });
        });
        const opened: string[] = [];
        (globalThis as { opened?: string[] }).opened = opened;
        shell.openExternal = (url: string) => {
          opened.push(url);
          return Promise.resolve();
        };
      }, base);
      const opened = () => t.app.evaluate(() => [...((globalThis as { opened?: string[] }).opened ?? [])]);
      const check = t.page.getByRole('button', { name: 'Check for updates' });
      await visible(check);
      await visible(t.page.getByText(`Wrenmi Journal · v${VERSION}`));
      expect(heard).toEqual([]);

      answer = { status: 200, body: JSON.stringify({ tag_name: `v${VERSION}` }) };
      await check.click();
      await visible(t.page.getByText('You have the latest version.'));
      expect(heard.map((h) => h.url)).toEqual(['/api.github.com/repos/someone/journal/releases/latest']);

      answer = { status: 200, body: JSON.stringify({ tag_name: 'v98.1.2', html_url: 'https://evil.example/' }) };
      await check.click();
      await visible(t.page.getByText(`Version 98.1.2 is available. You have ${VERSION}.`));
      expect(await opened()).toEqual([]);
      await t.page.getByRole('button', { name: 'Open download page' }).click();
      await expect.poll(opened).toEqual(['https://github.com/someone/journal/releases/latest']);
      await t.page.getByRole('button', { name: 'Copy link' }).click();
      await visible(t.page.getByText('Link copied.'));

      answer = { status: 403, body: '{}' };
      await check.click();
      await visible(t.page.getByText('Could not check.'));

      expect(heard).toHaveLength(3);
      for (const { headers } of heard) {
        expect(headers.cookie).toBeUndefined();
        expect(headers.referer).toBeUndefined();
      }
      const agent = await t.app.evaluate(({ session }) => session.fromPartition('wrenmi-updates', { cache: false }).getUserAgent());
      expect(agent).toContain('Chrome/');
      expect(agent).not.toMatch(/wrenmi|electron|wrenmi/i);
    } finally {
      await close(t);
      await new Promise<void>((resolve) => releases.close(() => resolve()));
    }
  }, STEP);
});
