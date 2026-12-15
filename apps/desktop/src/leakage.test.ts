import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  FIXTURE_PASSWORD as PASSWORD,
  close,
  launch,
  lock,
  newEntry,
  newNotebook,
  openEntry,
  ready,
  unlock,
  type Session,
} from './e2e/harness.js';
import { needlesFor, scanHost, sharedTempDir, type Needle } from './host-scan.js';

const TITLE_CANARY = `wjt${randomBytes(12).toString('hex')}`;
const BODY_CANARY = `wjb${randomBytes(12).toString('hex')}`;

let session: Session | undefined;
let userDataDir = '';
let startedAt = 0;
let digestBefore = '';

const NEEDLES: readonly Needle[] = needlesFor({ title: TITLE_CANARY, body: BODY_CANARY });

const scanTargets = () => scanHost({ needles: NEEDLES, userDataDir, since: startedAt });

describe.skipIf(!ready)('client state leakage', () => {
  beforeAll(async () => {
    startedAt = Date.now();

    session = await launch({ fixture: true });
    userDataDir = join(session.workspace, 'electron');
    digestBefore = createHash('sha256').update(readFileSync(session.container)).digest('hex');
    const { page } = session;

    await unlock(page, PASSWORD);

    await newNotebook(page, 'Leakage');
    await newEntry(page, { title: TITLE_CANARY, body: BODY_CANARY });
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Search' }).click();
    const search = page.getByRole('dialog', { name: 'Search' });
    await search.getByRole('combobox', { name: 'Search' }).fill(BODY_CANARY);
    await search.getByRole('option').filter({ hasText: TITLE_CANARY }).waitFor();
    await page.keyboard.press('Enter');
    await search.waitFor({ state: 'detached' });
    await openEntry(page, TITLE_CANARY);

    await lock(page);
  }, 300_000);

  afterAll(() => close(session));

  it('the scan finds a canary that is really there', () => {
    const inUserData = join(userDataDir, 'planted-by-the-leakage-test');
    const inTmp = join(sharedTempDir(), `wrenmi-leakage-probe-${TITLE_CANARY}`);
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

  it('finds nothing the user wrote anywhere on the host', () => {
    const { hits, unreadable, filesScanned, userDataFiles } = scanTargets();

    expect(userDataFiles).toBeGreaterThan(10);
    expect(filesScanned).toBeGreaterThanOrEqual(userDataFiles);

    expect(
      hits.map((hit) => `${hit.label} (${hit.encoding}) in ${hit.path}`),
      'something the user wrote is on the host outside the container',
    ).toEqual([]);

    const ownUnreadable = unreadable.filter((path) => path.startsWith(userDataDir));
    expect(ownUnreadable, 'the scan could not read files the application itself wrote').toEqual([]);
  });

  it('says which of the places exist on this machine, rather than covering none quietly', () => {
    const { targets } = scanTargets();

    for (const target of targets) {
      if (!target.existed) continue;
      expect(
        target.refused,
        `${target.path} exists but this run is not allowed to read it` +
          (process.platform === 'darwin'
            ? ': give the terminal or editor running the suite Full Disk Access ' +
              '(System Settings › Privacy & Security › Full Disk Access), then run it again. See docs/TESTING.md.'
            : ''),
      ).toBe(false);
      expect(target.files, `${target.path} exists but nothing was read from it`).toBeGreaterThan(0);
    }

    expect(targets.length).toBeGreaterThan(0);
  });

  it('the writing really happened, and the container is what changed', () => {
    const container = session!.container;
    const bytes = readFileSync(container);
    expect(createHash('sha256').update(bytes).digest('hex')).not.toBe(digestBefore);

    expect(bytes.includes(Buffer.from(TITLE_CANARY, 'utf8'))).toBe(false);
    expect(bytes.includes(Buffer.from(BODY_CANARY, 'utf8'))).toBe(false);
  });
});
