import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  HybridLogicalClock,
  deriveFromMasterKey,
  documentWithText,
  encodeState,
  textOf,
  documentFrom,
} from '@wrenmi/core';

import { BlobRepository, EntryRepository, ensureVaultId, migrate } from './index.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const ENTRY_COUNT = Number(process.env.WJ_CORPUS_ENTRIES ?? '1000');
const IMAGE_COUNT = Number(process.env.WJ_CORPUS_IMAGES ?? '50');
const IMAGE_BYTES = 40 * 1024;
const SEARCH_BUDGET_MS = 100;

const PASSWORD = new TextEncoder().encode('a corpus test passphrase, long enough');
const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));

let workspace = '';
let containerPath = '';
let release: (() => void) | undefined;
const measured: string[] = [];

const VOCAB: string[] = (
  'mountain harbour lantern archive ferry orchard granite meadow signal timber compass ' +
  'lighthouse quarry thistle beacon cistern furrow bramble anchor kestrel'
).split(' ');

function bodyFor(index: number): string {
  const words: string[] = [];
  for (let i = 0; i < 60; i++) words.push(VOCAB[(index * 7 + i * 13) % VOCAB.length]!);
  if (index % 100 === 0) words.push('peregrine');
  return words.join(' ');
}

function image(seed: number): Uint8Array {
  const out = new Uint8Array(IMAGE_BYTES);
  let x = seed + 1;
  for (let i = 0; i < out.length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x & 0xff;
  }
  return out;
}

function repositories(db: SqlDriver, masterKey: Uint8Array, deviceId: Uint8Array) {
  const vaultId = ensureVaultId(db, randomBytes);
  return {
    entries: new EntryRepository({
      db,
      masterKey,
      vaultId,
      clock: new HybridLogicalClock(deviceId, () => Date.now()),
      randomBytes,
      nowMs: () => Date.now(),
    }),
    blobs: new BlobRepository({
      db,
      blobKey: deriveFromMasterKey(masterKey, 'blob'),
      vaultId,
      randomBytes,
      nowMs: () => Date.now(),
    }),
  };
}

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
  const { acquireContainerLock } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'corpus-'));
  containerPath = join(workspace, 'container');

  const created = createContainer(randomBytes, { regionBytes: 8 * 1024 * 1024 });
  writeFileSync(containerPath, created.bytes);
  measured.push(`container: ${(statSync(containerPath).size / 1024 / 1024).toFixed(1)} MiB`);

  const argon2id = await loadArgon2id();
  const lock = acquireContainerLock(containerPath);
  release = () => lock?.release();
  await createVault({
    path: containerPath,
    slot: 1,
    password: PASSWORD,
    argon2id,
    randomBytes,
  });
}, 600_000);

afterAll(() => {
  release?.();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  if (measured.length > 0) process.stdout.write(`\n${measured.join('\n')}\n`);
});

describe.skipIf(!addonBuilt)('Phase 3 exit criteria', () => {
  it(
    `writes ${String(ENTRY_COUNT)} entries and ${String(IMAGE_COUNT)} images, then reads them back after a real lock and unlock`,
    async () => {
      const { loadArgon2id, openVault } = await import('@wrenmi/container');
      const argon2id = await loadArgon2id();
      const deviceId = randomBytes(16);

      const writeStart = performance.now();
      const opened = await openVault({ path: containerPath, password: PASSWORD, argon2id, randomBytes });
      expect(opened).not.toBeNull();
      const firstDocIds: Uint8Array[] = [];

      try {
        const db = opened!.db as unknown as SqlDriver;
        migrate(db);
        const { entries, blobs } = repositories(db, opened!.session.header.masterKey, deviceId);

        for (let i = 0; i < ENTRY_COUNT; i++) {
          const docId = entries.create({
            title: `Entry ${String(i)}`,
            bodyState: encodeState(documentWithText(bodyFor(i))),
            tags: [VOCAB[i % VOCAB.length]!],
          });
          if (i < 3) firstDocIds.push(docId);
        }

        for (let i = 0; i < IMAGE_COUNT; i++) {
          const stored = blobs.put(image(i), 'image/png');
          blobs.link(firstDocIds[0]!, stored.blobId);
        }
      } finally {
        await opened!.close();
      }
      const writeMs = performance.now() - writeStart;
      measured.push(`write ${String(ENTRY_COUNT)} entries + ${String(IMAGE_COUNT)} images: ${writeMs.toFixed(0)} ms`);

      const unlockStart = performance.now();
      const reopened = await openVault({ path: containerPath, password: PASSWORD, argon2id, randomBytes });
      expect(reopened, 'the vault did not reopen').not.toBeNull();
      const unlockMs = performance.now() - unlockStart;
      measured.push(`unlock: ${unlockMs.toFixed(0)} ms`);

      try {
        const db = reopened!.db as unknown as SqlDriver;
        const { entries, blobs } = repositories(db, reopened!.session.header.masterKey, deviceId);

        const total = Number(db.query('SELECT count(*) FROM entries')[0]?.[0]);
        expect(total).toBe(ENTRY_COUNT);
        const blobCount = Number(db.query('SELECT count(*) FROM blobs')[0]?.[0]);
        expect(blobCount).toBe(IMAGE_COUNT);

        const first = entries.get(firstDocIds[0]!);
        expect(first?.title).toBe('Entry 0');
        expect(textOf(documentFrom(first!.bodyState))).toContain('peregrine');

        for (let i = 0; i < IMAGE_COUNT; i += 17) {
          const expected = image(i);
          const found = blobs.get(blobs.put(expected, 'image/png').blobId);
          expect(found?.bytes).toEqual(expected);
        }

        measured.push(`database: ${(reopened!.session.header.dbSize / 1024 / 1024).toFixed(1)} MiB used`);

        const timings: number[] = [];
        for (const term of ['peregrine', 'lighthouse', 'mountain harbour', 'kestrel', 'quarry']) {
          const started = performance.now();
          const hits = entries.search(term, { limit: 50 });
          timings.push(performance.now() - started);
          expect(hits.length, `"${term}" matched nothing`).toBeGreaterThan(0);
        }
        timings.sort((a, b) => a - b);
        const median = timings[Math.floor(timings.length / 2)]!;
        const worst = timings[timings.length - 1]!;
        measured.push(
          `search over ${String(ENTRY_COUNT)} entries: median ${median.toFixed(1)} ms, worst ${worst.toFixed(1)} ms (budget ${String(SEARCH_BUDGET_MS)} ms)`,
        );

        expect(worst).toBeLessThan(SEARCH_BUDGET_MS);
      } finally {
        await reopened!.close();
      }
    },
    1_800_000,
  );
});
