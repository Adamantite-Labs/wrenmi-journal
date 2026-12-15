import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { utf8, type Argon2idFn } from '@wrenmi/core';
import { QUANTUM_BYTES, SLOT_COUNT, acquireContainerLock, loadArgon2id, openVault } from '@wrenmi/container';
import { SCHEMA_VERSION, floorsOf, MIGRATIONS, migrate } from '@wrenmi/db';

import { createContainerWithVaults } from './creation.js';
import { ApiFailure } from './router.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));
const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const PASSWORD = 'a journal from the future';

let workspace = '';
let argon2id: Argon2idFn;
let path = '';

async function journalState(): Promise<string> {
  const lock = acquireContainerLock(path);
  if (lock === null) throw new Error('could not lock the container');
  try {
    const vault = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    if (vault === null) throw new Error('the vault did not open');
    try {
      const floors = vault.db
        .query("SELECT key, value FROM meta WHERE key IN ('read_floor', 'write_floor') ORDER BY key")
        .map((row) => `${String(row[0])}=${new TextDecoder().decode(row[1] as Uint8Array)}`);
      const tables = vault.db.query("SELECT count(*) FROM sqlite_master")[0]?.[0];
      return `${String(vault.db.query('PRAGMA user_version')[0]?.[0])} ${floors.join(' ')} ${String(tables)}`;
    } finally {
      await vault.close();
    }
  } finally {
    lock.release();
  }
}

async function asNewerBuildLeftIt(floors: { read: number; write: number }): Promise<void> {
  const lock = acquireContainerLock(path);
  if (lock === null) throw new Error('could not lock the container');
  try {
    const vault = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    if (vault === null) throw new Error('the vault did not open');
    try {
      if (Number(vault.db.query('PRAGMA user_version')[0]?.[0]) <= SCHEMA_VERSION) migrate(vault.db);
      const put = (key: string, value: number) =>
        vault.db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [key, new TextEncoder().encode(String(value))]);
      put('read_floor', floors.read);
      put('write_floor', floors.write);
      vault.db.exec(`PRAGMA user_version = ${String(SCHEMA_VERSION + 1)}`);
    } finally {
      await vault.close();
    }
  } finally {
    lock.release();
  }
}

async function unlock(): Promise<unknown> {
  const sessions = new VaultSessionManager(argon2id);
  try {
    await sessions.unlock(path, utf8(PASSWORD));
    const readOnly = sessions.isReadOnly;
    await sessions.lock();
    return readOnly ? 'opened read-only' : 'opened';
  } catch (error) {
    return error;
  }
}

describe.skipIf(!addonBuilt)('a journal a newer build changed', () => {
  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'newer-'));
    argon2id = await loadArgon2id();
    path = join(workspace, 'container');
    await createContainerWithVaults({
      path,
      vaults: [{ password: utf8(PASSWORD) }],
      containerBytes: QUANTUM_BYTES * 2 * SLOT_COUNT + 65536,
      argon2id,
    });
  }, 900_000);

  afterAll(() => {
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('refuses it with NEWER_JOURNAL, after the right password only, and changes nothing in it', async () => {
    await asNewerBuildLeftIt({ read: SCHEMA_VERSION + 1, write: SCHEMA_VERSION + 1 });
    const before = await journalState();
    const refused = await unlock();
    expect(refused).toBeInstanceOf(ApiFailure);
    expect((refused as ApiFailure).status).toBe(409);
    expect((refused as ApiFailure).code).toBe('NEWER_JOURNAL');
    expect(await journalState()).toBe(before);
    expect(before.startsWith(`${String(SCHEMA_VERSION + 1)} `)).toBe(true);

    const sessions = new VaultSessionManager(argon2id);
    const wrong = await sessions.unlock(path, utf8('not this one')).catch((error: unknown) => error);
    expect((wrong as ApiFailure).code).toBe('INVALID_CREDENTIALS');
  }, 900_000);

  it('opens it read-only when it may be read and not written, and changes nothing in it', async () => {
    await asNewerBuildLeftIt({ read: 1, write: SCHEMA_VERSION + 1 });
    const before = await journalState();
    expect(await unlock()).toBe('opened read-only');
    expect(await journalState()).toBe(before);
  }, 900_000);

  it('opens it when everything the newer build added leaves this one unaffected', async () => {
    await asNewerBuildLeftIt(floorsOf(MIGRATIONS, SCHEMA_VERSION));
    expect(await unlock()).toBe('opened');
  }, 900_000);
});
