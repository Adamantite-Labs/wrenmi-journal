import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';

import {
  FIXTURE_PASSWORD as PASSWORD,
  bodyField,
  close,
  entryRow,
  gone,
  keepScreenOnFailure,
  launch,
  newNotebook,
  openSettings,
  closeSettings,
  pick,
  ready,
  root,
  saved,
  titleField,
  unlock,
  until,
  visible,
  type Session,
  trashEntry,
} from './e2e/harness.js';

let s: Session | undefined;
const page = (): Page => s!.page;

async function roomForEntries(): Promise<number> {
  const text = (await page().getByText(/room for about [\d,]+ more entr/).first().textContent()) ?? '';
  const match = /room for about ([\d,]+) more entr/.exec(text);
  if (match === null) throw new Error(`the usage panel said something else: ${text}`);
  return Number(match[1]?.replaceAll(',', '') ?? '0');
}

async function roomUntil(predicate: (room: number) => boolean, why: string): Promise<number> {
  let last = await roomForEntries();
  await until(async () => predicate((last = await roomForEntries())), why).catch(() => {
    throw new Error(`${why} (it stayed at ${String(last)})`);
  });
  return last;
}

async function startEntry(title: string): Promise<void> {
  await page().getByRole('button', { name: 'Add New Journal Entry', exact: true }).click();
  await until(async () => (await titleField(page()).inputValue()) === 'Untitled', 'a new entry');
  await titleField(page()).fill(title);
}

async function addPhotograph(
  name: string,
  file: { mimeType: string; buffer: Buffer } = { mimeType: 'image/png', buffer: randomBytes(30_000) },
): Promise<void> {
  const dismiss = page().getByRole('button', { name: 'Dismiss', exact: true });
  if ((await dismiss.count()) > 0) await dismiss.first().click();
  await page()
    .locator('label', { hasText: 'Add image…' })
    .locator('input[type="file"]')
    .setInputFiles({ name, ...file });
  const notice = page().getByRole('status').filter({ hasText: name });
  await visible(notice);
  const said = (await notice.textContent()) ?? '';
  if (said.includes(`${name} not added`)) {
    throw new Error(`the vault refused the photograph, so this case proves nothing: ${said}`);
  }
}

describe.skipIf(!ready)('the room the panel reports', () => {
  beforeAll(async () => {
    s = await launch({ fixture: true });
    await unlock(page(), PASSWORD);
    await newNotebook(page(), 'Pictures');
  }, 300_000);
  afterAll(() => close(s));
  beforeEach(() => keepScreenOnFailure(() => s));

  it('falls when a photograph is added and comes back when it is deleted', async () => {
    const before = await roomForEntries();
    expect(before).toBeGreaterThan(0);

    await startEntry('One photograph');
    await addPhotograph('photograph.png');
    const withPhoto = await roomUntil((room) => room < before, 'the panel did not notice a photograph being added');
    await saved(page());
    await page().getByRole('button', { name: 'Close', exact: true }).click();

    await trashEntry(page(), 'One photograph');
    await gone(entryRow(page(), 'One photograph'));
    await page().getByRole('button', { name: 'Trash', exact: true }).click();
    const trash = page().getByRole('list', { name: 'Entries in the trash' });
    await trash.getByRole('button', { name: 'Delete One photograph forever' }).click();
    await page().getByRole('alertdialog').getByRole('button', { name: 'Delete forever', exact: true }).click();
    await gone(trash.getByRole('button', { name: 'Delete One photograph forever' }));

    const after = await roomUntil(
      (room) => room > withPhoto,
      'the room did not come back after the photograph was deleted for good',
    );
    expect(after).toBeGreaterThan(withPhoto);
    await page().getByRole('button', { name: 'Journal', exact: true }).click();
  }, 300_000);

  it('gives the room back when the photograph is removed from the entry', async () => {
    const before = await roomForEntries();
    await startEntry('A picture I changed my mind about');
    await addPhotograph('second.png');
    const withPhoto = await roomUntil((room) => room < before, 'the panel did not notice the photograph');
    await saved(page());

    const body = bodyField(page());
    await body.click();
    await body.press('ControlOrMeta+a');
    await body.press('Backspace');
    await body.pressSequentially('I took the picture out again.');

    const after = await roomUntil(
      (room) => room > withPhoto,
      'the room did not come back after the photograph was removed from the entry',
    );
    expect(after).toBeGreaterThan(withPhoto);
  }, 300_000);

  it('resizes a picture on the page without touching what it costs', async () => {
    const jpeg = await s!.app.evaluate(
      ({ nativeImage }, from) =>
        nativeImage.createFromPath(from).resize({ width: 320 }).toJPEG(60).toString('base64'),
      join(root, 'fixtures', 'attachments', 'yellow-coupe.png'),
    );
    await startEntry('A picture, resized');
    await addPhotograph('wide.jpg', { mimeType: 'image/jpeg', buffer: Buffer.from(jpeg, 'base64') });
    const picture = bodyField(page()).getByRole('img').first();
    await visible(picture);
    await saved(page());
    const costBefore = await roomForEntries();

    await picture.hover();
    const edge = page().getByRole('slider', { name: 'Width on the page' });
    await visible(edge);
    const before = (await picture.boundingBox())!.width;
    const grip = (await edge.boundingBox())!;
    await page().mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page().mouse.down();
    await page().mouse.move(grip.x - 200, grip.y + grip.height / 2, { steps: 8 });
    await page().mouse.up();
    await until(async () => (await picture.boundingBox())!.width < before, 'the picture to get narrower');

    await saved(page());
    expect(await roomForEntries(), 'resizing a picture changed what it costs').toBe(costBefore);
  }, 300_000);

  it('deletes a photograph from Files, and the entry loses it too', async () => {
    await startEntry('A photograph to remove');
    await addPhotograph('removable.png');
    await visible(bodyField(page()).getByRole('img').first());
    await saved(page());
    const withPhoto = await roomForEntries();

    await openSettings(page(), 'Storage');
    await page()
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Files', exact: true })
      .click();
    const box = page().getByRole('checkbox').first();
    await visible(box);
    await pick(box);
    await page().getByRole('button', { name: 'Delete', exact: true }).click();
    await visible(page().getByText(/Removed from 1 entry/));
    await closeSettings(page());

    const after = await roomUntil((room) => room > withPhoto, 'the room did not come back after deleting the photograph');
    expect(after).toBeGreaterThan(withPhoto);
  }, 300_000);
});
