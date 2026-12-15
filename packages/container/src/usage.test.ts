import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { utf8, type Argon2idFn } from '@wrenmi/core';

import { QUANTUM_BYTES, VAULT_WRITE_RESERVE_BYTES, subRegionsFor } from './geometry.js';
import {
  CompactionHeadroomError,
  attachmentCapacityFrom,
  compactVault,
  databaseBytes,
  freelistBytes,
  liveDatabaseBytes,
  usageOf,
  usageOfSlot,
} from './usage.js';
import { loadArgon2id } from './argon2.js';
import { createContainerFile } from './create.js';
import { createVault } from './vault.js';
import { acquireContainerLock } from './lock.js';
import { openCreatedVault, openVault } from './session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));
const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

describe('usageOf', () => {
  it('weighs a database against its own region, not against the container', () => {
    const region = QUANTUM_BYTES * 16;
    const main = subRegionsFor(region).mainBytes;
    const usage = usageOf({ regionBytes: region, dbSize: main / 4 });
    expect(usage.regionBytes).toBe(main);
    expect(usage.fraction).toBeCloseTo(0.25, 6);
    expect(usage.regionBytes).toBeLessThan(region);
  });

  it('calls a vault full while its region still has bytes in it', () => {
    const region = QUANTUM_BYTES;
    const main = subRegionsFor(region).mainBytes;
    expect(usageOf({ regionBytes: region, dbSize: main - VAULT_WRITE_RESERVE_BYTES }).full).toBe(true);
    expect(usageOf({ regionBytes: region, dbSize: main - VAULT_WRITE_RESERVE_BYTES - 1 }).full).toBe(
      false,
    );
    expect(usageOf({ regionBytes: region, dbSize: 0 }).headroomBytes).toBe(
      main - VAULT_WRITE_RESERVE_BYTES,
    );
  });

  it('never reports negative headroom, whatever it is handed', () => {
    const region = QUANTUM_BYTES;
    expect(usageOf({ regionBytes: region, dbSize: 1e12 }).headroomBytes).toBe(0);
    expect(usageOf({ regionBytes: region, dbSize: -1 }).usedBytes).toBe(0);
    expect(usageOf({ regionBytes: 0, dbSize: 0 }).fraction).toBe(0);
    expect(usageOf({ regionBytes: 0, dbSize: 0 }).full).toBe(true);
  });
});

describe.skipIf(!addonBuilt)('databaseBytes, against a real mount', () => {
  let workspace = '';
  let argon2id: Argon2idFn;

  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'usage-'));
    argon2id = await loadArgon2id();
  }, 300_000);

  afterAll(() => {
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('reads the database\'s own length, not the region the mount once reported', async () => {
    const path = join(workspace, 'reopened');
    await createContainerFile(path, randomBytes, { regionBytes: QUANTUM_BYTES * 4 });
    const lock = acquireContainerLock(path);
    if (lock === null) throw new Error('could not lock the container');
    try {
      const created = await createVault({
        path,
        slot: 2,
        password: utf8('a password for one vault'),
        argon2id,
        randomBytes,
      });
      const fresh = await openCreatedVault({ path, created, randomBytes });
      try {
        fresh.db.exec('CREATE TABLE t (a TEXT)');
        for (let i = 0; i < 20; i++) fresh.db.run('INSERT INTO t (a) VALUES (?)', ['x'.repeat(500)]);
      } finally {
        await fresh.close();
      }

      const again = await openVault({
        path,
        password: utf8('a password for one vault'),
        argon2id,
        randomBytes,
      });
      if (again === null) throw new Error('the vault did not reopen');
      try {
        again.db.run('INSERT INTO t (a) VALUES (?)', ['something else']);
        again.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');

        const real = databaseBytes(again.db);
        const region = subRegionsFor(again.geometry.regionBytes).mainBytes;

        expect(real).toBeGreaterThan(0);
        expect(real).toBeLessThan(region / 4);
        expect(real % 4096).toBe(0);

        expect(again.db.status().dbSize).toBe(real);
        expect(usageOfSlot(again.geometry, again.db).full).toBe(false);
      } finally {
        await again.close();
      }
    } finally {
      lock.release();
    }
  }, 300_000);
});

describe('the largest attachment a vault can take', () => {
  const EIGHT_MIB = 8 * 1024 * 1024;

  it('is bounded by the WAL sub-region, not by free database space', () => {
    const capacity = attachmentCapacityFrom({ regionBytes: EIGHT_MIB, dbSize: 64 * 1024 });
    const subRegions = subRegionsFor(EIGHT_MIB);

    expect(subRegions.mainBytes).toBeGreaterThan(5_500_000);
    expect(capacity.databaseHeadroomBytes).toBeGreaterThan(5_000_000);
    expect(capacity.boundBy).toBe('wal');
    expect(capacity.maxBytes).toBeLessThan(2_000_000);
    expect(capacity.maxBytes).toBeLessThan(capacity.databaseHeadroomBytes);
  });

  it('refuses the 2.9 MB standard photograph at that size, which is what was measured', () => {
    const capacity = attachmentCapacityFrom({ regionBytes: EIGHT_MIB, dbSize: 64 * 1024 });
    expect(2_923_469).toBeGreaterThan(capacity.maxBytes);
  });

  it('takes it at a region where the WAL is big enough', () => {
    const capacity = attachmentCapacityFrom({ regionBytes: 16 * 1024 * 1024, dbSize: 64 * 1024 });
    expect(capacity.maxBytes).toBeGreaterThan(2_923_469);
  });

  it('switches to the database bound when the database is nearly full', () => {
    const subRegions = subRegionsFor(EIGHT_MIB);
    const capacity = attachmentCapacityFrom({
      regionBytes: EIGHT_MIB,
      dbSize: subRegions.mainBytes - VAULT_WRITE_RESERVE_BYTES - 100_000,
    });
    expect(capacity.boundBy).toBe('database');
    expect(capacity.maxBytes).toBeLessThan(capacity.walPayloadBytes);
  });

  it('never offers the whole bound, because sealing and SQLite cost something', () => {
    const capacity = attachmentCapacityFrom({ regionBytes: EIGHT_MIB, dbSize: 0 });
    expect(capacity.maxBytes).toBeLessThan(capacity.walPayloadBytes);
  });

  it('answers zero for a region with no room at all', () => {
    expect(attachmentCapacityFrom({ regionBytes: 0, dbSize: 0 }).maxBytes).toBe(0);
  });
});

describe.skipIf(!addonBuilt)('room coming back', () => {
  let workspace = '';
  let argon2id: Argon2idFn;

  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'reclaim-'));
    argon2id = await loadArgon2id();
  }, 300_000);

  afterAll(() => {
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('discounts freed pages, and offers them back through a compaction', async () => {
    const path = join(workspace, 'reclaimed');
    await createContainerFile(path, randomBytes, { regionBytes: QUANTUM_BYTES * 32 });
    const lock = acquireContainerLock(path);
    if (lock === null) throw new Error('could not lock the container');
    try {
      const created = await createVault({
        path,
        slot: 2,
        password: utf8('a password for one vault'),
        argon2id,
        randomBytes,
      });
      const vault = await openCreatedVault({ path, created, randomBytes });
      try {
        vault.db.exec('CREATE TABLE t (a BLOB)');
        for (let i = 0; i < 200; i++) vault.db.run('INSERT INTO t (a) VALUES (?)', [randomBytes(2000)]);
        vault.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');

        const filled = liveDatabaseBytes(vault.db);
        expect(freelistBytes(vault.db)).toBe(0);
        expect(filled).toBe(databaseBytes(vault.db));

        vault.db.run('DELETE FROM t WHERE rowid > 20', []);
        vault.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');

        expect(databaseBytes(vault.db)).toBe(filled);
        expect(liveDatabaseBytes(vault.db)).toBeLessThan(filled);
        expect(freelistBytes(vault.db)).toBeGreaterThan(0);
        expect(usageOfSlot(vault.geometry, vault.db).reclaimableBytes).toBeGreaterThan(0);

        const result = compactVault(vault.geometry, vault.db);
        expect(result.reclaimedBytes).toBeGreaterThan(0);
        expect(result.afterBytes).toBeLessThan(result.beforeBytes);
        expect(freelistBytes(vault.db)).toBe(0);
        expect(usageOfSlot(vault.geometry, vault.db).reclaimableBytes).toBe(0);
      } finally {
        await vault.close();
      }
    } finally {
      lock.release();
    }
  }, 300_000);

  it('refuses to compact a vault whose rewrite would not fit in one transaction', async () => {
    const path = join(workspace, 'too-full-to-compact');
    await createContainerFile(path, randomBytes, { regionBytes: QUANTUM_BYTES * 2 });
    const lock = acquireContainerLock(path);
    if (lock === null) throw new Error('could not lock the container');
    try {
      const created = await createVault({
        path,
        slot: 0,
        password: utf8('a password for one vault'),
        argon2id,
        randomBytes,
      });
      const vault = await openCreatedVault({ path, created, randomBytes });
      try {
        vault.db.exec('CREATE TABLE t (a BLOB)');
        const wal = subRegionsFor(vault.geometry.regionBytes).walBytes;
        while (databaseBytes(vault.db) <= wal) {
          vault.db.run('INSERT INTO t (a) VALUES (?)', [randomBytes(4000)]);
          vault.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        }

        expect(() => compactVault(vault.geometry, vault.db)).toThrow(CompactionHeadroomError);
        expect(databaseBytes(vault.db)).toBeGreaterThan(wal);
      } finally {
        await vault.close();
      }
    } finally {
      lock.release();
    }
  }, 300_000);
});
