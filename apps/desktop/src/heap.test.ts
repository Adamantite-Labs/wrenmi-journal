import { readFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  FIXTURE_PASSWORD as PASSWORD,
  bodyField,
  close,
  entryRow,
  launch,
  ready,
  unlock,
  visible,
  type Session,
} from './e2e/harness.js';

const CANARY = 'wrenmi-heap-canary-4f8a2c1de6b09357';

let session: Session | undefined;
let strings: string[] = [];
let masterKeyHex = '';
let masterKeyBase64 = '';
let masterKeyLatin1 = '';

describe.skipIf(!ready)('no key material reaches the renderer', () => {
  beforeAll(async () => {
    session = await launch({ fixture: true });
    const container = session.container;

    const { loadArgon2id, openVault, acquireContainerLock } = await import('@wrenmi/container');
    const lock = acquireContainerLock(container);
    const argon2id = await loadArgon2id();
    const vault = await openVault({
      path: container,
      password: new TextEncoder().encode(PASSWORD),
      argon2id,
      randomBytes: (n: number) => randomFillSync(new Uint8Array(n)),
    });
    expect(vault, 'the fixture did not open').not.toBeNull();
    const masterKey = vault!.session.header.masterKey;
    masterKeyHex = Buffer.from(masterKey).toString('hex');
    masterKeyBase64 = Buffer.from(masterKey).toString('base64');
    masterKeyLatin1 = Buffer.from(masterKey).toString('latin1');
    await vault!.close();
    lock?.release();

    const { page, app } = session;
    await unlock(page, PASSWORD);
    await entryRow(page, 'Walk up the hill').click();
    await visible(bodyField(page));

    await page.evaluate((value) => {
      (globalThis as unknown as Record<string, unknown>).__wrenmiHeapCanary = value;
    }, CANARY);

    const snapshotPath = join(session.workspace, 'renderer.heapsnapshot');
    await app.evaluate(async ({ BrowserWindow }, target) => {
      const [window] = BrowserWindow.getAllWindows();
      await window!.webContents.takeHeapSnapshot(target as string);
    }, snapshotPath);

    const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8')) as { strings: string[] };
    strings = snapshot.strings;
  }, 180_000);

  afterAll(() => close(session));

  it('the detector finds a string that is really there (self-check)', () => {
    expect(strings.length).toBeGreaterThan(1000);
    expect(
      strings.some((s) => s.includes(CANARY)),
      'the planted canary was not found, so this file proves nothing about anything else',
    ).toBe(true);
  });

  it('the master key is nowhere in the renderer heap', () => {
    for (const [encoding, needle] of [
      ['hex', masterKeyHex],
      ['base64', masterKeyBase64],
      ['raw bytes', masterKeyLatin1],
    ] as const) {
      expect(needle.length).toBeGreaterThan(0);
      const found = strings.find((s) => s.includes(needle));
      expect(
        found,
        `the master key appears in the renderer heap as ${encoding}`,
      ).toBeUndefined();
    }
  });

  it('no prefix of the master key appears either', () => {
    const prefix = masterKeyHex.slice(0, 16);
    expect(strings.find((s) => s.includes(prefix))).toBeUndefined();
  });
});
