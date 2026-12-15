import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HybridLogicalClock, documentWithText, encodeState, utf8, type Argon2idFn } from '@wrenmi/core';
import {
  QUANTUM_BYTES,
  SLOT_COUNT,
  SLOT_FLAGS,
  acquireContainerLock,
  loadArgon2id,
  openVault,
  rotateMasterKey,
  type ContainerLock,
} from '@wrenmi/container';
import {
  EntryRepository,
  ensureVaultId,
  migrate,
  reencryptUnderNewMasterKey,
  type SqlDriver,
} from '@wrenmi/db';

import { createContainerWithVaults } from './creation.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const PASSWORD = 'the vault whose rotation is about to be interrupted';
const TITLES = ['first entry', 'second entry', 'third entry'];

let workspace = '';
let path = '';
let argon2id: Argon2idFn;
let lock: ContainerLock | null = null;
let expectedTitles: string[] = [];

function repositoryFor(vault: NonNullable<Awaited<ReturnType<typeof openVault>>>): EntryRepository {
  return new EntryRepository({
    db: vault.db,
    masterKey: vault.session.header.masterKey,
    vaultId: ensureVaultId(vault.db, randomBytes),
    clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
    randomBytes,
    nowMs: () => Date.now(),
  });
}

describe.skipIf(!addonBuilt)('a rotation interrupted after its records moved', () => {
  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'rotcrash-'));
    argon2id = await loadArgon2id();
    path = join(workspace, 'container');
    await createContainerWithVaults({
      path,
      vaults: [{ password: utf8(PASSWORD) }],
      containerBytes: QUANTUM_BYTES * 4 * SLOT_COUNT + 65536,
      argon2id,
    });
    lock = acquireContainerLock(path);
    if (lock === null) throw new Error('could not lock the container');

    const vault = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    if (vault === null) throw new Error('the vault did not open');
    try {
      migrate(vault.db);
      const repo = repositoryFor(vault);
      for (const title of TITLES) {
        repo.create({ title, bodyState: encodeState(documentWithText('something worth keeping')) });
      }
      expectedTitles = repo.list({ limit: 500 }).map((entry) => entry.title).sort();
      for (const title of TITLES) expect(expectedTitles).toContain(title);
    } finally {
      await vault.close();
    }
  }, 900_000);

  afterAll(() => {
    lock?.release();
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('survives the crash, and the next unlock finishes what was started', async () => {
    let epoch = 0;
    {
      const before = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
      epoch = before!.session.header.keyEpoch;
      expect(repositoryFor(before!).list({ limit: 500 }).map((e) => e.title).sort()).toEqual(
        expectedTitles,
      );
      await before!.close();
    }

    let interrupted = false;
    try {
      await rotateMasterKey({
        path,
        password: utf8(PASSWORD),
        argon2id,
        randomBytes,
        reencrypt: (slot, keys) => {
          const db = slot as unknown as SqlDriver;
          reencryptUnderNewMasterKey({
            db,
            vaultId: ensureVaultId(db, randomBytes),
            oldMasterKey: keys.oldMasterKey,
            newMasterKey: keys.newMasterKey,
            keyEpoch: epoch + 1,
            randomBytes,
          });
          throw new Error('simulated power cut, after step 3 committed');
        },
      });
    } catch {
      interrupted = true;
    }
    expect(interrupted).toBe(true);

    const after = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    expect(after).not.toBeNull();
    try {
      expect(after!.session.header.keyEpoch).toBe(epoch + 1);
      expect(after!.session.header.flags & SLOT_FLAGS.rotationPending).toBe(0);

      const titles = repositoryFor(after!)
        .list({ limit: 500 })
        .map((entry) => entry.title)
        .sort();
      expect(titles).toEqual(expectedTitles);
    } finally {
      await after!.close();
    }
  }, 900_000);

  it('stays readable on the unlock after that, under the key it settled on', async () => {
    const vault = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    expect(vault).not.toBeNull();
    try {
      expect(repositoryFor(vault!).list({ limit: 500 }).map((e) => e.title).sort()).toEqual(
        expectedTitles,
      );
    } finally {
      await vault!.close();
    }
  }, 600_000);
});
