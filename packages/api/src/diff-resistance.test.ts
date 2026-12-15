import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HybridLogicalClock, documentWithText, encodeState, utf8, type Argon2idFn } from '@wrenmi/core';
import {
  QUANTUM_BYTES,
  REGION_ALIGNMENT,
  SLOT_COUNT,
  acquireContainerLock,
  deriveGeometry,
  loadArgon2id,
  openVault,
  subRegionsFor,
  usageOfSlot,
  writeAt,
  type ContainerLock,
} from '@wrenmi/container';
import { EntryRepository, ensureVaultId, migrate } from '@wrenmi/db';

import { createContainerWithVaults } from './creation.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const J = 64;
const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const NEIGHBOUR = 'the vault that is about to be written over';
const WRITER = 'the vault performing the commit';
const ENTRIES = 120;

let workspace = '';
let path = '';
let argon2id: Argon2idFn;
let lock: ContainerLock | null = null;

describe.skipIf(!addonBuilt)('writing random pages into another slot', () => {
  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'diffres-'));
    argon2id = await loadArgon2id();
    path = join(workspace, 'container');

    await createContainerWithVaults({
      path,
      vaults: [{ password: utf8(WRITER) }, { password: utf8(NEIGHBOUR) }],
      containerBytes: QUANTUM_BYTES * 2 * SLOT_COUNT + 65536,
      argon2id,
    });
    lock = acquireContainerLock(path);
    if (lock === null) throw new Error('could not lock the container');

    const vault = await openVault({ path, password: utf8(NEIGHBOUR), argon2id, randomBytes });
    if (vault === null) throw new Error('the neighbour did not open');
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
      for (let i = 0; i < ENTRIES; i++) {
        repo.create({
          title: `entry ${String(i)}`,
          bodyState: encodeState(documentWithText('an ordinary paragraph of journal text, about this long')),
        });
      }
    } finally {
      await vault.close();
    }
  }, 600_000);

  afterAll(() => {
    lock?.release();
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('cannot tell which pages of another slot are free', () => {
    const real = deriveGeometry(statSync(path).size);
    const sub = subRegionsFor(real.regionBytes);
    for (const slot of real.slots) {
      expect(subRegionsFor(slot.regionBytes)).toEqual(sub);
      expect(slot.regionBytes).toBe(real.regionBytes);
    }

    const deadFraction = sub.journalBytes / real.regionBytes;
    console.log(
      `  provably-free-to-anyone space: the journal sub-region only, ` +
        `${String(sub.journalBytes)} of ${String(real.regionBytes)} bytes ` +
        `(${(deadFraction * 100).toFixed(1)} %), at a fixed offset`,
    );
    expect(deadFraction).toBeGreaterThan(0);
    expect(deadFraction).toBeLessThan(0.1);
  });

  it('destroys the neighbouring vault when it writes J random pages into it', async () => {
    const real = deriveGeometry(statSync(path).size);

    const located = await openVault({ path, password: utf8(NEIGHBOUR), argon2id, randomBytes });
    if (located === null) throw new Error('the neighbour did not open');
    const neighbourSlot = located.session.slot;
    const usage = usageOfSlot(located.geometry, located.db);
    await located.close();

    const slot = real.slots[neighbourSlot]!;
    const sub = subRegionsFor(slot.regionBytes);
    const dbFrom = slot.offset + sub.metaBytes;
    const pages = Math.floor(sub.mainBytes / REGION_ALIGNMENT);
    const live = Math.ceil(usage.usedBytes / REGION_ALIGNMENT);
    console.log(
      `  neighbour holds ${String(ENTRIES)} entries in ${String(live)} of ${String(pages)} pages ` +
        `(${(usage.fraction * 100).toFixed(1)} % of its region); ` +
        `chance all ${String(J)} random pages miss it: ` +
        `${(((pages - live) / pages) ** J).toExponential(1)}`,
    );
    expect(live).toBeGreaterThan(0);
    expect(usage.fraction).toBeGreaterThan(0.1);

    for (let i = 0; i < J; i++) {
      const page = Math.floor(Math.random() * pages);
      await writeAt(path, dbFrom + page * REGION_ALIGNMENT, randomBytes(REGION_ALIGNMENT));
    }

    let readable = 0;
    let failure = '';
    try {
      const vault = await openVault({ path, password: utf8(NEIGHBOUR), argon2id, randomBytes });
      if (vault === null) throw new Error('the neighbour no longer opens at all');
      try {
        const repo = new EntryRepository({
          db: vault.db,
          masterKey: vault.session.header.masterKey,
          vaultId: ensureVaultId(vault.db, randomBytes),
          clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
          randomBytes,
          nowMs: () => Date.now(),
        });
        readable = repo.list({ limit: 10_000 }).length;
      } finally {
        await vault.close();
      }
    } catch (error) {
      failure = String(error);
    }

    console.log(
      `  after ${String(J)} random pages written into an occupied slot: ` +
        `${String(readable)} of ${String(ENTRIES)} entries readable${failure === '' ? '' : `, ${failure}`}`,
    );

    expect(readable, 'the neighbouring vault survived intact').toBeLessThan(
      ENTRIES,
    );
  }, 600_000);
});
