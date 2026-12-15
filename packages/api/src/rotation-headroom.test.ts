import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HybridLogicalClock, documentWithText, encodeState, utf8, type Argon2idFn } from '@wrenmi/core';
import {
  NO_MASTER_KEY_RECORDS,
  QUANTUM_BYTES,
  RotationHeadroomError,
  SLOT_COUNT,
  SLOT_FLAGS,
  acquireContainerLock,
  diffImages,
  openVault,
  loadArgon2id,
  rotateMasterKey,
  rotationHeadroomOf,
  snapshotContainer,
  subRegionsFor,
  summarise,
  walPayloadBytes,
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
const PASSWORD = 'the vault that is about to get too big to rotate';
const BATCH = 10;

let workspace = '';
let images = '';
let path = '';
let argon2id: Argon2idFn;
let lock: ContainerLock | null = null;
let empty: ReturnType<typeof rotationHeadroomOf> | undefined;

async function fill(count: number): Promise<ReturnType<typeof rotationHeadroomOf>> {
  const vault = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
  if (vault === null) throw new Error('the vault did not open');
  try {
    migrate(vault.db);
    const repo = new EntryRepository({
      db: vault.db,
      masterKey: vault.session.header.masterKey,
      vaultId: ensureVaultId(vault.db, randomBytes),
      clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
      randomBytes,
      nowMs: () => Date.now(),
    });
    for (let i = 0; i < count; i++) {
      repo.create({
        title: `entry ${String(i)} of ${String(count)}`,
        bodyState: encodeState(
          documentWithText('a paragraph of ordinary journal text, about this long, give or take a clause'),
        ),
      });
    }
    return rotationHeadroomOf(vault.geometry, vault.db);
  } finally {
    await vault.close();
  }
}

describe.skipIf(!addonBuilt)('a vault too full to rotate', () => {
  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'rotation-'));
    images = join(workspace, 'images');
    mkdirSync(images);
    argon2id = await loadArgon2id();
    path = join(workspace, 'container');

    await createContainerWithVaults({
      path,
      vaults: [{ password: utf8(PASSWORD) }],
      containerBytes: QUANTUM_BYTES * SLOT_COUNT + 65536,
      argon2id,
    });
    lock = acquireContainerLock(path);
    if (lock === null) throw new Error('could not lock the container');

    empty = await fill(0);
  }, 600_000);

  afterAll(() => {
    lock?.release();
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('leaves a container at the floor with a measured, and bounded, room to rotate', () => {
    if (empty === undefined) throw new Error('the empty measurement did not run');
    const spare = empty.walCapacityBytes - empty.databaseBytes;
    console.log(
      `  at the 8.4 MB floor: an empty vault weighs ${String(empty.databaseBytes)} bytes against a ` +
        `${String(empty.walCapacityBytes)}-byte ceiling — ${String(spare)} bytes of room, ` +
        `about ${String(Math.max(0, Math.floor(spare / 4096)))} pages`,
    );
    expect(empty.databaseBytes).toBeGreaterThan(0);
    expect(empty.walCapacityBytes).toBeGreaterThan(0);
    expect(spare).toBeGreaterThan(0);
    expect(spare).toBeLessThan(256 * 1024);
  });

  it('is the WAL sub-region that bounds it, not the database one', async () => {
    const measured = await fill(BATCH);
    const vault = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    if (vault === null) throw new Error('the vault did not open');
    const sub = subRegionsFor(vault.geometry.regionBytes);
    await vault.close();

    expect(measured.walCapacityBytes).toBe(walPayloadBytes(sub.walBytes));
    expect(measured.walCapacityBytes).toBeLessThan(sub.mainBytes);

    const threshold = measured.walCapacityBytes / sub.mainBytes;
    console.log(
      `  rotatable while the database is under ${String(measured.walCapacityBytes)} bytes — ` +
        `${(threshold * 100).toFixed(1)} % of the ${String(sub.mainBytes)}-byte database sub-region`,
    );
    expect(threshold).toBeGreaterThan(0.25);
    expect(threshold).toBeLessThan(0.35);
  }, 600_000);

  it('rotates while it still fits, and says how close it is', async () => {
    const solo = join(workspace, 'solo');
    mkdirSync(solo, { recursive: true });
    const soloPath = join(solo, 'container');
    const password = 'a vault with room to spare';
    await createContainerWithVaults({
      path: soloPath,
      vaults: [{ password: utf8(password) }],
      containerBytes: QUANTUM_BYTES * 2 * SLOT_COUNT + 65536,
      argon2id,
    });
    const soloLock = acquireContainerLock(soloPath);
    if (soloLock === null) throw new Error('could not lock the second container');
    try {
      const vault = await openVault({ path: soloPath, password: utf8(password), argon2id, randomBytes });
      if (vault === null) throw new Error('the vault did not open');
      let measured;
      try {
        migrate(vault.db);
        const repo = new EntryRepository({
          db: vault.db,
          masterKey: vault.session.header.masterKey,
          vaultId: ensureVaultId(vault.db, randomBytes),
          clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
          randomBytes,
          nowMs: () => Date.now(),
        });
        repo.create({
          title: 'one entry',
          bodyState: encodeState(documentWithText('enough to make the database real')),
        });
        measured = rotationHeadroomOf(vault.geometry, vault.db);
      } finally {
        await vault.close();
      }

      expect(measured.databaseBytes).toBeGreaterThan(0);
      expect(measured.canRotate).toBe(true);
      console.log(
        `  ${String(measured.databaseBytes)} of ${String(measured.walCapacityBytes)} bytes ` +
          `(${(measured.fraction * 100).toFixed(1)} % of what one transaction can rewrite)`,
      );

      const rotated = await rotateMasterKey({
        path: soloPath,
        password: utf8(password),
        argon2id,
        randomBytes,
        reencrypt: NO_MASTER_KEY_RECORDS,
      });
      expect(rotated).not.toBeNull();
      expect(rotated!.keyEpoch).toBeGreaterThan(0);
    } finally {
      soloLock.release();
    }
  }, 900_000);

  it('refuses before writing anything once it no longer fits', async () => {
    let measured = await fill(0);
    let batches = 0;
    while (measured.canRotate && batches < 60) {
      measured = await fill(BATCH);
      batches += 1;
    }
    console.log(
      `  ${String(batches * BATCH)} further entries were needed to cross the line: ` +
        `${String(measured.databaseBytes)} of ${String(measured.walCapacityBytes)} bytes, ` +
        `short by ${String(measured.shortfallBytes)}`,
    );
    expect(measured.canRotate).toBe(false);
    expect(measured.shortfallBytes).toBeGreaterThan(0);

    const before = await snapshotContainer(path, join(images, 'before.bin'));

    let thrown: unknown;
    try {
      await rotateMasterKey({
        path,
        password: utf8(PASSWORD),
        argon2id,
        randomBytes,
        reencrypt: NO_MASTER_KEY_RECORDS,
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(RotationHeadroomError);
    const error = thrown as RotationHeadroomError;
    expect(error.headroom.shortfallBytes).toBeGreaterThan(0);
    expect(error.message).toContain('too full to rotate');
    expect(error.message).not.toContain('disk is full');

    const diff = await diffImages(before, await snapshotContainer(path, join(images, 'after.bin')));
    console.log(`  the refusal moved: ${summarise(diff).join('; ')}`);
    expect(diff.sizeDelta).toBe(0);
    expect(diff.identical).toBe(true);
    expect(diff.ranges).toEqual([]);
  }, 1_800_000);

  it('leaves the vault openable and unflagged after the refusal', async () => {
    const vault = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    expect(vault).not.toBeNull();
    try {
      expect(vault!.session.header.flags & SLOT_FLAGS.rotationPending).toBe(0);
      const repo = new EntryRepository({
        db: vault!.db,
        masterKey: vault!.session.header.masterKey,
        vaultId: ensureVaultId(vault!.db, randomBytes),
        clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
        randomBytes,
        nowMs: () => Date.now(),
      });
      expect(repo.list({ limit: 10_000 }).length).toBeGreaterThan(0);
    } finally {
      await vault!.close();
    }
  }, 600_000);

  it('rotates a floor-sized vault with its records resealed', async () => {
    const floor = join(workspace, 'floor');
    mkdirSync(floor, { recursive: true });
    const floorPath = join(floor, 'container');
    const password = 'a vault at the smallest size this product offers';
    await createContainerWithVaults({
      path: floorPath,
      vaults: [{ password: utf8(password) }],
      containerBytes: QUANTUM_BYTES * SLOT_COUNT + 65536,
      argon2id,
    });
    const floorLock = acquireContainerLock(floorPath);
    if (floorLock === null) throw new Error('could not lock the floor container');
    try {
      const vault = await openVault({ path: floorPath, password: utf8(password), argon2id, randomBytes });
      if (vault === null) throw new Error('the vault did not open');
      let measured;
      let epoch = 0;
      let written = 0;
      try {
        migrate(vault.db);
        const repo = new EntryRepository({
          db: vault.db,
          masterKey: vault.session.header.masterKey,
          vaultId: ensureVaultId(vault.db, randomBytes),
          clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
          randomBytes,
          nowMs: () => Date.now(),
        });
        repo.create({
          title: 'the entry that has to survive the rotation',
          bodyState: encodeState(documentWithText('written before the key changed')),
        });
        written = repo.list({ limit: 100 }).length;
        epoch = vault.session.header.keyEpoch;
        measured = rotationHeadroomOf(vault.geometry, vault.db);
      } finally {
        await vault.close();
      }

      expect(written).toBeGreaterThan(0);
      expect(measured.canRotate).toBe(true);

      const rotated = await rotateMasterKey({
        path: floorPath,
        password: utf8(password),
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
        },
      });
      expect(rotated).not.toBeNull();
      expect(rotated!.keyEpoch).toBe(epoch + 1);

      const after = await openVault({ path: floorPath, password: utf8(password), argon2id, randomBytes });
      expect(after).not.toBeNull();
      try {
        expect(after!.session.header.keyEpoch).toBe(epoch + 1);
        expect(after!.session.header.flags & SLOT_FLAGS.rotationPending).toBe(0);
        const repo = new EntryRepository({
          db: after!.db,
          masterKey: after!.session.header.masterKey,
          vaultId: ensureVaultId(after!.db, randomBytes),
          clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
          randomBytes,
          nowMs: () => Date.now(),
        });
        expect(repo.list({ limit: 100 })).toHaveLength(written);
      } finally {
        await after!.close();
      }
    } finally {
      floorLock.release();
    }
  }, 900_000);
});