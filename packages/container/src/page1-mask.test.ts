import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ascii, hkdfSha512, type Argon2idFn } from '@wrenmi/core';

import { createContainer } from './create.js';
import { QUANTUM_BYTES, deriveGeometry } from './geometry.js';
import { acquireContainerLock } from './lock.js';
import { openCreatedVault, openVault } from './session.js';
import { createVault } from './vault.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));
const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const argon2id: Argon2idFn = async (password, salt, params) =>
  Promise.resolve(
    hkdfSha512(Uint8Array.from([...password, ...salt]), ascii(`stub/${String(params.m)}`), params.dkLen),
  );

const CLEAR = Buffer.from([0x10, 0x00, 0x02, 0x02, 0x50, 0x40, 0x20, 0x20]);
const SLOTS = [0, 1, 2];
const password = (slot: number): Uint8Array => ascii(`journal in slot ${String(slot)}`);

let workspace = '';
let path = '';

const headerBytes = (bytes: Buffer, slot: number): Buffer => {
  const g = deriveGeometry(bytes.length).slots[slot]!;
  const at = g.offset + g.subRegions.metaBytes + 16;
  return bytes.subarray(at, at + 8);
};

async function entries(at: string, slot: number): Promise<number> {
  const lock = acquireContainerLock(at);
  try {
    const vault = await openVault({ path: at, password: password(slot), argon2id, randomBytes: random });
    if (vault === null) throw new Error('did not open');
    try {
      expect(vault.db.query('PRAGMA integrity_check')[0]?.[0]).toBe('ok');
      return Number(vault.db.query('SELECT count(*) FROM entries')[0]?.[0]);
    } finally {
      await vault.close();
    }
  } finally {
    lock?.release();
  }
}

beforeAll(async () => {
  if (!addonBuilt) return;
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'page1-'));
  path = join(workspace, 'container.bin');
  writeFileSync(path, createContainer(random, { regionBytes: QUANTUM_BYTES * 2 }).bytes);
  const lock = acquireContainerLock(path);
  try {
    for (const slot of SLOTS) {
      const created = await createVault({ path, slot, password: password(slot), argon2id, randomBytes: random });
      const vault = await openCreatedVault({ path, created, randomBytes: random });
      vault.db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
      for (let i = 0; i < 12; i++) vault.db.run('INSERT INTO entries(body) VALUES (?)', ['x'.repeat(900)]);
      await vault.close();
    }
  } finally {
    lock?.release();
  }
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('page 1\'s clear bytes', () => {
  it('are not the SQLite constants in any occupied slot, and differ between journals', () => {
    const bytes = readFileSync(path);
    const seen = SLOTS.map((slot) => headerBytes(bytes, slot));
    for (const [i, value] of seen.entries()) {
      expect(value.equals(CLEAR), `slot ${String(SLOTS[i])} shows page 1's header in clear`).toBe(false);
    }
    expect(new Set(seen.map((v) => v.toString('hex'))).size).toBe(SLOTS.length);
  });

  it('are put behind the mask the first time a journal written before the mask is opened', async () => {
    const legacy = join(workspace, 'legacy.bin');
    const bytes = Buffer.from(readFileSync(path));
    for (const slot of SLOTS) CLEAR.copy(headerBytes(bytes, slot));
    writeFileSync(legacy, bytes);

    expect(await entries(legacy, 1)).toBe(12);
    const after = readFileSync(legacy);
    expect(headerBytes(after, 1).equals(CLEAR), 'opening did not mask it').toBe(false);
    expect(headerBytes(after, 0).equals(CLEAR)).toBe(true);
    expect(headerBytes(after, 2).equals(CLEAR)).toBe(true);
  });

  it('do not decide whether a journal opens: garbage there, as a torn page 1 leaves, still opens', async () => {
    const torn = join(workspace, 'torn.bin');
    const bytes = Buffer.from(readFileSync(path));
    randomFillSync(headerBytes(bytes, 2));
    writeFileSync(torn, bytes);
    expect(await entries(torn, 2)).toBe(12);
  });
});
