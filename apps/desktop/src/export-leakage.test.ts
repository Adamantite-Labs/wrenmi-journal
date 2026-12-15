import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { utf8 } from '@wrenmi/core';

import {
  needlesFor,
  scanHost,
  scanTree,
  sharedTempDir,
  type Hit,
  type Needle,
} from './host-scan.js';
import {
  bodyField,
  chooseOnOpen,
  close,
  closeSettings,
  confirmWithPassword,
  launch,
  lock,
  newNotebook,
  openSettings,
  pick,
  ready as appReady,
  root,
  saved,
  titleField,
  unlock,
  until,
  visible,
  type Session,
} from './e2e/harness.js';

const FIXTURE = join(root, 'fixtures', 'attachments', 'yellow-coupe.png');
const WELCOME_PICTURE = readFileSync(join(root, 'packages', 'ui', 'public', 'wrenmi-icon.png'));
const ready = appReady && existsSync(FIXTURE);

const PASSWORD = 'a password for the container this battery makes';

const CONTAINER_BYTES = 160 * 1024 * 1024;

const TITLE_CANARY = `xkt${randomBytes(12).toString('hex')}`;
const BODY_CANARY = `xkb${randomBytes(12).toString('hex')}`;
const NEEDLES: readonly Needle[] = needlesFor({ title: TITLE_CANARY, body: BODY_CANARY });

function imageData(png: Buffer): Buffer {
  const parts: Buffer[] = [];
  for (let at = 8; at + 8 <= png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  return Buffer.concat(parts);
}

const PLANTED = [
  'NIKON CORPORATION',
  'NIKON Z 6_2',
  '6002145',
  '20051133',
  'Bea Wolfram',
  '2024:06:18 14:23:51',
  'WGS-84',
  'urn:c2pa:00000000-0000-4000-8000-000000000001',
];

let session: Session | undefined;
let userDataDir = '';
let containerPath = '';
let exportDir = '';
let startedAt = 0;
let digestBefore = '';

const scanTargets = () => scanHost({ needles: NEEDLES, userDataDir, since: startedAt });

function scanExport(): { hits: Hit[]; filesScanned: number } {
  const hits: Hit[] = [];
  const unreadable: string[] = [];
  const filesScanned = scanTree(exportDir, NEEDLES, hits, unreadable);
  expect(unreadable, 'the export wrote files this test could not read').toEqual([]);
  return { hits, filesScanned };
}

describe.skipIf(!ready)('what an export leaves behind', () => {
  beforeAll(async () => {
    startedAt = Date.now();

    const { loadArgon2id } = await import('@wrenmi/container');
    const { createContainerWithVaults } = await import('@wrenmi/api');

    session = await launch();
    userDataDir = join(session.workspace, 'electron');
    exportDir = join(session.workspace, 'chosen-by-the-user');
    mkdirSync(exportDir);
    containerPath = session.container;

    await createContainerWithVaults({
      path: containerPath,
      vaults: [{ password: utf8(PASSWORD) }],
      argon2id: await loadArgon2id(),
      containerBytes: CONTAINER_BYTES,
    });
    digestBefore = createHash('sha256').update(readFileSync(containerPath)).digest('hex');

    const { page } = session;
    await chooseOnOpen(session, containerPath);
    await unlock(page, PASSWORD);

    await openSettings(page, 'Pictures');
    await pick(page.getByRole('radio', { name: /^Remove metadata/ }));
    await pick(page.getByRole('radio', { name: /^Keep original quality/ }));
    await closeSettings(page);

    await newNotebook(page, 'Export');
    await page.getByRole('button', { name: 'Add New Journal Entry', exact: true }).click();
    await until(async () => (await titleField(page).inputValue()) === 'Untitled', 'a new entry');
    await titleField(page).fill(TITLE_CANARY);
    await bodyField(page).click();
    await page.keyboard.type(BODY_CANARY);

    await page.locator('label', { hasText: 'Add image…' }).locator('input[type="file"]').setInputFiles(FIXTURE);
    const notice = page.getByRole('status').filter({ hasText: /^yellow-coupe\.png/ });
    await visible(notice, 120_000);
    const said = (await notice.textContent()) ?? '';
    if (!said.startsWith('yellow-coupe.png added')) {
      throw new Error(`the photograph did not go in as asked, so this battery proves nothing: ${said}`);
    }

    const picture = bodyField(page).getByRole('img');
    await visible(picture.first(), 60_000);
    await saved(page);
    expect(await picture.count(), 'the save deleted the photograph out of its own entry').toBe(1);

    await chooseOnOpen(session, exportDir);
    await openSettings(page, 'Export');
    await pick(page.getByRole('radio', { name: /^Markdown/ }));
    await pick(page.getByRole('radio', { name: /^Folder/ }));
    await page.getByRole('button', { name: 'Select export folder…' }).click();
    await page.getByRole('button', { name: 'Export as folder' }).click();
    await confirmWithPassword(page, PASSWORD);
    await until(async () => readdirSync(exportDir, { recursive: true }).length > 1, 'the export', 300_000);
    await closeSettings(page);

    await lock(page);
  }, 900_000);

  afterAll(() => close(session));

  it('the scan finds a canary that is really there', () => {
    const inUserData = join(userDataDir, 'planted-by-the-export-leakage-test');
    const inTmp = join(sharedTempDir(), `wrenmi-export-probe-${TITLE_CANARY}`);
    writeFileSync(
      inUserData,
      Buffer.concat([
        Buffer.from(`${TITLE_CANARY}\n`, 'utf8'),
        Buffer.from(BODY_CANARY, 'utf16le'),
      ]),
    );
    writeFileSync(inTmp, Buffer.from(BODY_CANARY, 'utf8'));
    try {
      const { hits } = scanTargets();
      expect(hits.map((hit) => `${hit.label}/${hit.encoding}`).sort()).toEqual([
        'body/utf16le',
        'body/utf8',
        'title/utf8',
      ]);
      expect(hits.some((hit) => hit.path === inUserData)).toBe(true);
      expect(hits.some((hit) => hit.path === inTmp)).toBe(true);
    } finally {
      rmSync(inUserData, { force: true });
      rmSync(inTmp, { force: true });
    }
  });

  it('wrote what the user asked for, into the folder they named', () => {
    const { hits, filesScanned } = scanExport();
    expect(filesScanned, 'the export folder is empty').toBeGreaterThan(0);
    expect(new Set(hits.map((hit) => hit.label))).toEqual(new Set(['title', 'body']));
  });

  it('finds the canary in the exported file and nowhere else on the host', () => {
    const { hits, unreadable, filesScanned, userDataFiles } = scanTargets();

    expect(userDataFiles).toBeGreaterThan(10);
    expect(filesScanned).toBeGreaterThanOrEqual(userDataFiles);

    expect(
      hits.map((hit) => `${hit.label} (${hit.encoding}) in ${hit.path}`),
      'the export left the user’s writing somewhere they did not choose',
    ).toEqual([]);

    const ownUnreadable = unreadable.filter((path) => path.startsWith(userDataDir));
    expect(ownUnreadable, 'the scan could not read files the application itself wrote').toEqual([]);
  });

  it('no GPS, serial or timestamp survives into the exported photograph', () => {
    const has = (bytes: Buffer, text: string): boolean =>
      bytes.includes(Buffer.from(text, 'latin1'));

    const original = readFileSync(FIXTURE);
    for (const planted of PLANTED) {
      expect(
        has(original, planted),
        `the fixture no longer carries ${planted}, so this case asserts nothing`,
      ).toBe(true);
    }

    const attachments = join(exportDir, 'attachments');
    expect(existsSync(attachments), 'the export wrote no attachments directory').toBe(true);
    const all = readdirSync(attachments);
    const written = all.filter((name) => !readFileSync(join(attachments, name)).equals(WELCOME_PICTURE));
    expect(all.length - written.length, 'the welcome picture was not exported').toBe(1);
    expect(written.length, 'no photograph was exported, so this case asserts nothing').toBe(1);

    const exported = readFileSync(join(attachments, written[0]!));
    for (const planted of PLANTED) {
      expect(
        has(exported, planted),
        `an exported photograph still carries ${planted}`,
      ).toBe(false);
    }
    for (const block of ['eXIf', 'iTXt', 'tEXt', 'tIME', 'caBX']) {
      expect(has(exported, block), `the exported photograph still carries a ${block} chunk`).toBe(
        false,
      );
    }

    for (const block of ['IHDR', 'IDAT', 'IEND']) {
      expect(has(exported, block), `the exported photograph has no ${block}`).toBe(true);
    }
    const ihdr = exported.indexOf(Buffer.from('IHDR', 'latin1'));
    expect(exported.readUInt32BE(ihdr + 4)).toBe(1448);
    expect(exported.readUInt32BE(ihdr + 8)).toBe(1086);

    expect(
      imageData(exported).equals(imageData(original)),
      'the photograph was re-encoded, so the scrub is not what removed anything',
    ).toBe(true);
  });

  it('the writing really happened, and the container is what changed', () => {
    const bytes = readFileSync(containerPath);
    expect(createHash('sha256').update(bytes).digest('hex')).not.toBe(digestBefore);

    expect(bytes.includes(Buffer.from(TITLE_CANARY, 'utf8'))).toBe(false);
    expect(bytes.includes(Buffer.from(BODY_CANARY, 'utf8'))).toBe(false);
  });
});
