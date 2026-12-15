import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { utf8 } from '@wrenmi/core';

import { needlesFor, scanHost, scanTree, sharedTempDir, type Hit, type Needle } from './host-scan.js';
import {
  bodyField,
  chooseOnOpen,
  close,
  closeSettings,
  gone,
  launch,
  lock,
  openEntry,
  openSettings,
  ready,
  throughReview,
  unlock,
  visible,
  type Session,
} from './e2e/harness.js';

const PASSWORD = 'a password for the container this battery imports into';
const CONTAINER_BYTES = 32 * 1024 * 1024;

const TITLE_CANARY = `xit${randomBytes(12).toString('hex')}`;
const BODY_CANARY = `xib${randomBytes(12).toString('hex')}`;
const NEEDLES: readonly Needle[] = needlesFor({ title: TITLE_CANARY, body: BODY_CANARY });

const WEB_PICTURE = 'https://pictures.example.invalid/beacon.png';

let session: Session | undefined;
let userDataDir = '';
let containerPath = '';
let sourceDir = '';
let startedAt = 0;
let digestBefore = '';

const scanTargets = () => scanHost({ needles: NEEDLES, userDataDir, since: startedAt });

async function requestsMade(): Promise<string[]> {
  return session!.app.evaluate(() => (globalThis as unknown as { __wrenmiRequests: string[] }).__wrenmiRequests);
}

describe.skipIf(!ready)('what an import leaves behind, and what it asks for', () => {
  beforeAll(async () => {
    startedAt = Date.now();
    const { loadArgon2id } = await import('@wrenmi/container');
    const { createContainerWithVaults } = await import('@wrenmi/api');

    session = await launch();
    userDataDir = join(session.workspace, 'electron');
    containerPath = session.container;
    sourceDir = join(session.workspace, 'my-obsidian-vault');
    mkdirSync(join(sourceDir, 'Diary'), { recursive: true });
    writeFileSync(
      join(sourceDir, 'Diary', `${TITLE_CANARY}.md`),
      `---\ntags: [private]\n---\n\nWhat I wrote: ${BODY_CANARY}.\n\n![a picture on the web](${WEB_PICTURE})\n`,
    );

    await createContainerWithVaults({
      path: containerPath,
      vaults: [{ password: utf8(PASSWORD) }],
      argon2id: await loadArgon2id(),
      containerBytes: CONTAINER_BYTES,
    });
    digestBefore = createHash('sha256').update(readFileSync(containerPath)).digest('hex');

    await session.app.evaluate(({ app, session: sessions }) => {
      const seen: string[] = [];
      (globalThis as unknown as { __wrenmiRequests: string[] }).__wrenmiRequests = seen;
      const watch = (target: Electron.Session): void => {
        const note = (details: { url: string }): void => {
          if (!/^(app|devtools|chrome|chrome-extension|data|blob):/i.test(details.url)) seen.push(details.url);
        };
        target.webRequest.onCompleted(note);
        target.webRequest.onErrorOccurred(note);
      };
      watch(sessions.defaultSession);
      watch(sessions.fromPartition('wrenmi-ephemeral'));
      app.on('session-created', watch);
    });

    const { page } = session;
    await chooseOnOpen(session, containerPath);
    await unlock(page, PASSWORD);

    await chooseOnOpen(session, sourceDir);
    await openSettings(page, 'Import');
    await page.getByRole('radio', { name: /^Obsidian/ }).check();
    await page.getByRole('button', { name: 'Select folder to import…' }).click();
    const review = page.getByRole('dialog', { name: 'Review import' });
    await visible(review, 120_000);
    await throughReview(review);
    await gone(review, 120_000);
    await closeSettings(page).catch(() => undefined);

    await openEntry(page, TITLE_CANARY);
    await visible(bodyField(page).locator('.web-picture'), 60_000);
    await visible(bodyField(page).getByText(BODY_CANARY, { exact: false }));

    await lock(page);
  }, 900_000);

  afterAll(() => close(session));

  it('the scan finds a canary that is really there', () => {
    const inUserData = join(userDataDir, 'planted-by-the-import-leakage-test');
    const inTmp = join(sharedTempDir(), `wrenmi-import-probe-${TITLE_CANARY}`);
    writeFileSync(inUserData, Buffer.concat([Buffer.from(`${TITLE_CANARY}\n`, 'utf8'), Buffer.from(BODY_CANARY, 'utf16le')]));
    writeFileSync(inTmp, Buffer.from(BODY_CANARY, 'utf8'));
    try {
      const { hits } = scanTargets();
      expect(hits.map((hit) => `${hit.label}/${hit.encoding}`).sort()).toEqual(['body/utf16le', 'body/utf8', 'title/utf8']);
      expect(hits.some((hit) => hit.path === inUserData)).toBe(true);
      expect(hits.some((hit) => hit.path === inTmp)).toBe(true);
    } finally {
      rmSync(inUserData, { force: true });
      rmSync(inTmp, { force: true });
    }
  });

  it('the canary is in the source the person chose', () => {
    const hits: Hit[] = [];
    const unreadable: string[] = [];
    expect(scanTree(sourceDir, NEEDLES, hits, unreadable)).toBeGreaterThan(0);
    expect(new Set(hits.map((hit) => hit.label))).toEqual(new Set(['body']));
    expect(hits.some((hit) => hit.path.endsWith(`${TITLE_CANARY}.md`))).toBe(true);
  });

  it('finds the canary nowhere else on the host', () => {
    const { hits, unreadable, filesScanned, userDataFiles } = scanTargets();
    expect(userDataFiles).toBeGreaterThan(10);
    expect(filesScanned).toBeGreaterThanOrEqual(userDataFiles);
    expect(
      hits.map((hit) => `${hit.label} (${hit.encoding}) in ${hit.path}`),
      'the import left the person’s writing somewhere they did not choose',
    ).toEqual([]);
    expect(unreadable.filter((path) => path.startsWith(userDataDir)), 'the scan could not read files the application wrote').toEqual([]);
  });

  it('the import really happened, into the container, and in nothing there in the clear', () => {
    const bytes = readFileSync(containerPath);
    expect(createHash('sha256').update(bytes).digest('hex')).not.toBe(digestBefore);
    expect(bytes.includes(Buffer.from(TITLE_CANARY, 'utf8'))).toBe(false);
    expect(bytes.includes(Buffer.from(BODY_CANARY, 'utf8'))).toBe(false);
  });

  it('asked nothing of the network: not while importing, and not when the entry was drawn', async () => {
    expect(existsSync(sourceDir)).toBe(true);
    const during = await requestsMade();

    const probe = 'http://127.0.0.1:9/wrenmi-import-leakage-probe';
    await session!.app.evaluate(async ({ session: sessions }, url) => {
      await sessions.defaultSession.fetch(url).catch(() => undefined);
    }, probe);
    await expect.poll(requestsMade, { timeout: 10_000 }).toContain(probe);

    expect(during, 'an import made a request').toEqual([]);
  });
});
