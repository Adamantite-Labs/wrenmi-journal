import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { utf8, type Argon2idFn } from '@wrenmi/core';

import { SEED_ENTRY_COUNT, createContainerWithVaults } from './creation.js';
import { VaultSessionManager, type VaultUsageReport } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const CROWDED = ['passphrase for the feeding journal', 'passphrase two', 'passphrase three'];
const ALONE = 'passphrase for a journal with no company';

const CONTAINER_BYTES = 12 * 1024 * 1024;

let workspace = '';
let crowdedPath = '';
let alonePath = '';
let sessions: VaultSessionManager;
let argon2id: Argon2idFn;

beforeAll(async () => {
  if (!addonBuilt) return;
  const { loadArgon2id } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'uniformity-'));
  crowdedPath = join(workspace, 'crowded');
  alonePath = join(workspace, 'alone');

  argon2id = await loadArgon2id();

  await createContainerWithVaults({
    path: crowdedPath,
    vaults: CROWDED.map((password) => ({ password: utf8(password) })),
    argon2id,
    containerBytes: CONTAINER_BYTES,
  });

  await createContainerWithVaults({
    path: alonePath,
    vaults: [{ password: utf8(ALONE) }],
    argon2id,
    containerBytes: CONTAINER_BYTES,
  });

  sessions = new VaultSessionManager(argon2id);
}, 600_000);

afterAll(async () => {
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

async function readDirectly(
  path: string,
  password: string,
): Promise<{ tables: string[] }> {
  const { acquireContainerLock, openVault } = await import('@wrenmi/container');
  const lock = acquireContainerLock(path);
  if (lock === null) throw new Error('the container was already open');
  const vault = await openVault({ path, password: utf8(password), argon2id, randomBytes });
  if (vault === null) {
    lock.release();
    throw new Error('the password did not open the container');
  }
  try {
    const tables = vault.db
      .query("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
      .map((row) => String(row[0]));
    return { tables };
  } finally {
    await vault.close();
    lock.release();
  }
}

interface Observed {
  readonly status: unknown;
  readonly usage: VaultUsageReport;
  readonly entryCount: number;
}

async function observe(path: string, password: string): Promise<Observed> {
  const handle = await sessions.unlock(path, utf8(password));
  try {
    return {
      status: { status: sessions.isUnlocked ? 'unlocked' : 'locked' },
      usage: await sessions.usage(handle),
      entryCount: sessions.require(handle).list({ limit: 500 }).length,
    };
  } finally {
    await sessions.lock();
  }
}

describe.skipIf(!addonBuilt)('nothing tells you which vault you are in', () => {
  it('answers the status endpoint identically for every vault, crowded or alone', async () => {
    const seen = [
      await observe(crowdedPath, CROWDED[0]!),
      await observe(crowdedPath, CROWDED[1]!),
      await observe(crowdedPath, CROWDED[2]!),
      await observe(alonePath, ALONE),
    ];
    for (const one of seen) expect(one.status).toEqual({ status: 'unlocked' });
  }, 600_000);

  it('gives a vault sharing a container exactly the report a sole occupant gets', async () => {
    const fed = await observe(crowdedPath, CROWDED[1]!);
    const alone = await observe(alonePath, ALONE);

    expect(Object.keys(fed.usage).sort()).toEqual(Object.keys(alone.usage).sort());
    expect(Object.keys(fed.usage.usage).sort()).toEqual(Object.keys(alone.usage.usage).sort());

    expect(fed.usage.usage.regionBytes).toBeGreaterThan(0);
    expect(alone.usage.usage.regionBytes).toBeGreaterThan(0);

    expect(Object.keys(fed.usage)).not.toContain('linkedJournalsFull');
  }, 600_000);

  it('gives every vault the same number of opening entries, not merely the same range', async () => {
    const counts: number[] = [];
    for (const [label, path, password] of [
      ['first', crowdedPath, CROWDED[0]!],
      ['second', crowdedPath, CROWDED[1]!],
      ['third', crowdedPath, CROWDED[2]!],
      ['alone', alonePath, ALONE],
    ] as const) {
      const seen = await observe(path, password);
      expect(seen.entryCount, `${label} vault holds the wrong number of opening entries`).toBe(
        SEED_ENTRY_COUNT,
      );
      counts.push(seen.entryCount);
    }
    expect(counts.length).toBe(4);
    expect(new Set(counts).size).toBe(1);
    expect(counts[0]).toBeGreaterThan(0);
  }, 600_000);

  it('gives every vault in one container the same geometry', async () => {
    const feeding = await observe(crowdedPath, CROWDED[0]!);
    const fed = await observe(crowdedPath, CROWDED[1]!);
    expect(fed.usage.usage.regionBytes).toBe(feeding.usage.usage.regionBytes);
    expect(fed.usage.nextSize.nominalBytes).toBe(feeding.usage.nextSize.nominalBytes);
    expect(fed.usage.nextSize.perVaultBytes).toBe(feeding.usage.nextSize.perVaultBytes);
  }, 600_000);

});

describe.skipIf(!addonBuilt)('what a surrendered password can read', () => {
  it('shows a vault sharing a container the same schema as a sole occupant', async () => {
    const crowded = await readDirectly(crowdedPath, CROWDED[1]!);
    const alone = await readDirectly(alonePath, ALONE);

    expect(crowded.tables.length, 'no tables were read, so this asserted nothing').toBeGreaterThan(
      4,
    );
    expect(crowded.tables).toEqual(alone.tables);
    expect(crowded.tables).not.toContain('feeding');
  }, 600_000);
});

describe.skipIf(!addonBuilt)('what the API is even able to say', () => {
  it('names no slot, no type, and no profile anywhere in a vault report', async () => {
    const report = (await observe(crowdedPath, CROWDED[0]!)).usage;

    const keys: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      for (const [key, nested] of Object.entries(value)) {
        keys.push(key);
        walk(nested);
      }
    };
    walk(report);

    expect(keys.length).toBeGreaterThan(8);
    for (const key of keys) {
      expect(key, `"${key}" must not cross this boundary`).not.toMatch(
        /slot|decoy|epoch|profile|vaultcount|slots/i,
      );
    }
  }, 600_000);

  it('never reports how many vaults the container holds', async () => {
    const crowded = JSON.stringify(await observe(crowdedPath, CROWDED[0]!));
    const alone = JSON.stringify(await observe(alonePath, ALONE));
    for (const json of [crowded, alone]) {
      expect(json).not.toMatch(/"(vaultCount|slotCount|occupied|siblings)"/i);
    }
  }, 600_000);
});
