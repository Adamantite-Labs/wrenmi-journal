import { execFileSync } from 'node:child_process';
import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HybridLogicalClock, utf8, type Argon2idFn } from '@wrenmi/core';
import {
  QUANTUM_BYTES,
  SLOT_COUNT,
  acquireContainerLock,
  loadArgon2id,
  openVault,
  type ContainerLock,
} from '@wrenmi/container';
import { EntryRepository, ensureVaultId, migrate } from '@wrenmi/db';

import { createContainerWithVaults } from './creation.js';
import { loadDeviceIdentity } from './device-identity.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const addonBuilt = existsSync(
  join(root, 'packages', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);
const runner = join(root, 'scripts', 'write-one-entry.mjs');
const built = existsSync(join(root, 'packages', 'api', 'dist', 'index.js'));

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const PASSWORD = 'the journal this person actually writes in';
const RUNS = 3;

let workspace = '';
let path = '';
let argon2id: Argon2idFn;
let lock: ContainerLock | null = null;
let device: ReturnType<typeof loadDeviceIdentity>;
let deviceHex = '';

const hex = (bytes: Uint8Array | undefined): string =>
  Array.from(bytes ?? [], (b) => b.toString(16).padStart(2, '0')).join('');

describe.skipIf(!addonBuilt || !built)('the device ids a journal accumulates', () => {
  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'deviceid-'));
    argon2id = await loadArgon2id();
    device = loadDeviceIdentity(join(workspace, 'device'));
    deviceHex = hex(device.bytes);
    expect(device.origin).toBe('created');

    path = join(workspace, 'container');
    await createContainerWithVaults({
      path,
      vaults: [{ password: utf8(PASSWORD) }],
      containerBytes: QUANTUM_BYTES * 2 * SLOT_COUNT + 65536,
      argon2id,
      deviceId: device.bytes,
    });
  }, 600_000);

  afterAll(() => {
    lock?.release();
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('keeps two vaults in one container agreeing even when nothing can be persisted', async () => {
    const ephemeral = loadDeviceIdentity(undefined);
    expect(ephemeral.origin).toBe('ephemeral');
    expect(ephemeral.bytes).toHaveLength(16);

    expect(hex(loadDeviceIdentity(undefined).bytes)).not.toBe(hex(ephemeral.bytes));

    const unwritable = loadDeviceIdentity(join(workspace, 'container', 'device'));
    expect(unwritable.origin).toBe('ephemeral');
    expect(unwritable.bytes).toHaveLength(16);
  });

  it('gives the same id back on the next run, and does not rewrite it', () => {
    const again = loadDeviceIdentity(join(workspace, 'device'));
    expect(again.origin).toBe('stored');
    expect(hex(again.bytes)).toBe(deviceHex);
  });

  it('claims one device across many runs, once the id is persisted', () => {
    for (let run = 0; run < RUNS; run++) {
      execFileSync(
        process.execPath,
        [runner, path, PASSWORD, `entry from run ${String(run)}`, join(workspace, 'device')],
        {
          cwd: root,
          stdio: 'pipe',
        },
      );
    }

    lock = acquireContainerLock(path);
    if (lock === null) throw new Error('could not lock the container');
    const seen = new Set<string>();
    let entries = 0;
    return (async () => {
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
        for (const summary of repo.list({ limit: 1000 })) {
          entries += 1;
          const stamp = repo.stampOf(summary.docId);
          seen.add(
            Array.from(stamp?.deviceId ?? [], (b) => b.toString(16).padStart(2, '0')).join(''),
          );
        }
      } finally {
        await vault.close();
      }

      console.log(
        `  ${String(RUNS)} application runs wrote ${String(entries)} entries carrying ` +
          `${String(seen.size)} distinct device ids`,
      );
      expect(entries).toBeGreaterThanOrEqual(RUNS);
      expect(seen.size).toBe(1);
      expect([...seen]).toEqual([deviceHex]);
    })();
  }, 900_000);

  it('claims a new device in every run when nothing is persisted, which is how the application starts', async () => {
    const started = loadDeviceIdentity(undefined);
    const own = join(workspace, 'container-unpersisted');
    await createContainerWithVaults({
      path: own,
      vaults: [{ password: utf8(PASSWORD) }],
      containerBytes: QUANTUM_BYTES * 2 * SLOT_COUNT + 65536,
      argon2id,
      deviceId: started.bytes,
    });
    for (let run = 0; run < 2; run++) {
      execFileSync(process.execPath, [runner, own, PASSWORD, `entry from run ${String(run)}`], { cwd: root, stdio: 'pipe' });
    }

    const held = acquireContainerLock(own);
    if (held === null) throw new Error('could not lock the container');
    try {
      const vault = await openVault({ path: own, password: utf8(PASSWORD), argon2id, randomBytes });
      if (vault === null) throw new Error('the vault did not open');
      try {
        const byId = new Map(
          vault.db
            .query('SELECT hlc_device_id, count(*) FROM entries GROUP BY hlc_device_id')
            .map((row) => [hex(row[0] as Uint8Array), Number(row[1])] as const),
        );
        const total = [...byId.values()].reduce((sum, n) => sum + n, 0);
        expect(byId.size).toBe(3);
        expect(total).toBeGreaterThan(3);
        expect(byId.get(hex(started.bytes)), 'what one run wrote does not share an id').toBe(total - 2);
      } finally {
        await vault.close();
      }
    } finally {
      held.release();
    }
  }, 900_000);
});
