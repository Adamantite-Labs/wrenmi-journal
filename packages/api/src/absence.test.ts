import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { utf8, type Argon2idFn } from '@wrenmi/core';
import {
  QUANTUM_BYTES,
  SLOT_COUNT,
  acquireContainerLock,
  loadArgon2id,
  openVault,
  type ContainerLock,
} from '@wrenmi/container';
import { SCHEMA_VERSION, migrate } from '@wrenmi/db';

import { createContainerWithVaults } from './creation.js';
import { loadDeviceIdentity } from './device-identity.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const ONE = 'the journal its owner uses';
const OTHER = 'the journal its owner does not';

let workspace = '';
let argon2id: Argon2idFn;
let path = '';
let lock: ContainerLock | null = null;

let tables: Record<string, number> = {};
let devices = 0;
let schemaVersion = 0;

describe.skipIf(!addonBuilt)('what an unwritten-in vault holds', () => {
  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'absence-'));
    argon2id = await loadArgon2id();
    const device = loadDeviceIdentity(join(workspace, 'device'));
    path = join(workspace, 'container');

    await createContainerWithVaults({
      path,
      vaults: [{ password: utf8(ONE) }, { password: utf8(OTHER) }],
      containerBytes: QUANTUM_BYTES * 2 * SLOT_COUNT + 65536,
      argon2id,
      deviceId: device.bytes,
    });

    lock = acquireContainerLock(path);
    if (lock === null) throw new Error('could not lock the container');

    const vault = await openVault({ path, password: utf8(OTHER), argon2id, randomBytes });
    if (vault === null) throw new Error('the vault did not open');
    try {
      migrate(vault.db);
      const names = vault.db
        .query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .map((row) => String(row[0]));
      tables = Object.fromEntries(
        names.map((name) => [
          name,
          Number(vault.db.query(`SELECT count(*) FROM "${name}"`)[0]?.[0] ?? -1),
        ]),
      );
      devices = Number(
        vault.db.query('SELECT count(DISTINCT hlc_device_id) FROM entries')[0]?.[0] ?? -1,
      );
      schemaVersion = Number(vault.db.query('PRAGMA user_version')[0]?.[0] ?? -1);
    } finally {
      await vault.close();
    }
    console.log(`  untouched vault: ${JSON.stringify(tables)}`);
  }, 900_000);

  afterAll(() => {
    lock?.release();
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('read anything at all, so the assertions below are not vacuous', () => {
    expect(Object.keys(tables).length).toBeGreaterThan(4);
    expect(schemaVersion).toBe(SCHEMA_VERSION);
  });

  it('holds no table that names another vault, because there is no longer one', () => {
    expect(Object.keys(tables)).not.toContain('feeding');
  });

  it('claims one device, which is what a vault its owner uses claims too', () => {
    expect(devices).toBeLessThanOrEqual(1);
  });

  it('holds only the welcome picture, and no trashed or purged entries', () => {
    expect(tables['blobs']).toBe(1);
    expect(tables['entry_blobs']).toBe(1);
    expect(tables['blob_chunks']).toBe(1);
  });

  it('indexes what it holds, so search works for whoever is handed it', () => {
    expect(tables['entries_fts']).toBe(tables['entries']);
  });
});
