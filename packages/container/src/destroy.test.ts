import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { utf8, type Argon2idFn } from '@wrenmi/core';

import { createContainer } from './create.js';
import { KEY_RECORD_BLOCKS, deriveGeometry, keyRecordOffset } from './geometry.js';
import { destroyVault } from './destroy.js';
import { acquireContainerLock, type ContainerLock } from './lock.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));
const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const PASSWORD = 'destroy-this-vault-test-password';
const OTHER = 'the-neighbouring-vault-password';

let workspace = '';
let argon2id: Argon2idFn;

beforeAll(async () => {
  if (!addonBuilt) return;
  const { loadArgon2id } = await import('./argon2.js');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'destroy-'));
  argon2id = await loadArgon2id();
}, 300_000);

afterAll(() => {
  held?.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

function entropy(bytes: Uint8Array): number {
  const counts = new Array<number>(256).fill(0);
  for (const b of bytes) counts[b] = (counts[b] ?? 0) + 1;
  let h = 0;
  for (const c of counts) {
    if (c === 0) continue;
    const p = c / bytes.length;
    h -= p * Math.log2(p);
  }
  return h;
}

let held: ContainerLock | null = null;

function hold(path: string): void {
  held?.release();
  held = acquireContainerLock(path);
  if (held === null) throw new Error('could not lock the container');
}

async function twoVaults(name: string): Promise<{ path: string; slot0: number; slot1: number }> {
  const { createVault } = await import('./vault.js');
  const path = join(workspace, name);
  writeFileSync(path, createContainer(randomBytes, { regionBytes: 512 * 1024, tailBytes: 77 }).bytes);
  await createVault({ path, slot: 0, password: utf8(PASSWORD), argon2id, randomBytes });
  await createVault({ path, slot: 1, password: utf8(OTHER), argon2id, randomBytes });
  hold(path);
  return { path, slot0: 0, slot1: 1 };
}

function regionOf(path: string, slot: number): Uint8Array {
  const file = readFileSync(path);
  const geometry = deriveGeometry(file.length);
  const g = geometry.slots[slot]!;
  return new Uint8Array(file.subarray(g.offset, g.offset + g.regionBytes));
}

describe.skipIf(!addonBuilt)('destroying a vault', () => {
  it('overwrites every part of the region the vault used', async () => {
    const { path } = await twoVaults('holds-nothing');
    const { openVault } = await import('./session.js');

    {
      const opened = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
      expect(opened, 'the vault did not open, so this case proves nothing').not.toBeNull();
      opened!.db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT)');
      for (let i = 0; i < 200; i++) {
        opened!.db.exec(`INSERT INTO notes(body) VALUES('entry number ${String(i)}')`);
      }
      await opened!.close();
    }

    const before = regionOf(path, 0);

    await destroyVault({
      path,
      slot: 0,
      password: utf8(PASSWORD),
      argon2id,
      randomBytes,
    });

    const after = regionOf(path, 0);
    expect(after.length).toBe(before.length);

    let same = 0;
    for (let i = 0; i < before.length; i++) if (before[i] === after[i]) same += 1;
    const sameFraction = same / before.length;
    expect(sameFraction).toBeLessThan(0.01);

    let longestIdentical = 0;
    let run = 0;
    for (let i = 0; i < before.length; i++) {
      run = before[i] === after[i] ? run + 1 : 0;
      if (run > longestIdentical) longestIdentical = run;
    }
    expect(longestIdentical).toBeLessThan(64);
  }, 300_000);

  it('an interruption leaves the old password useless, not the old content readable', async () => {
    const { path } = await twoVaults('interrupted');
    const { openVault } = await import('./session.js');
    const { createVault } = await import('./vault.js');

    {
      const opened = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
      opened!.db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT)');
      for (let i = 0; i < 200; i++) {
        opened!.db.exec(`INSERT INTO notes(body) VALUES('entry number ${String(i)}')`);
      }
      await opened!.close();
    }

    const NEW_PASSWORD = 'the-password-chosen-during-the-destroy';

    await createVault({
      path,
      slot: 0,
      password: utf8(NEW_PASSWORD),
      argon2id,
      randomBytes,
    });

    expect(await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes })).toBeNull();

    const opened = await openVault({ path, password: utf8(NEW_PASSWORD), argon2id, randomBytes });
    expect(opened).not.toBeNull();

    const notes = opened!.db.query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='notes'",
    );
    expect(notes).toHaveLength(0);
    await opened!.close();
  }, 300_000);

  it('leaves a slot that looks like one made and barely used', async () => {
    const { path } = await twoVaults('looks-new');
    const { createVault } = await import('./vault.js');

    const fresh = join(workspace, 'genuinely-new');
    writeFileSync(fresh, createContainer(randomBytes, { regionBytes: 512 * 1024, tailBytes: 77 }).bytes);
    await createVault({ path: fresh, slot: 0, password: utf8(PASSWORD), argon2id, randomBytes });

    await destroyVault({
      path,
      slot: 0,
      password: utf8(PASSWORD),
      argon2id,
      randomBytes,
    });

    const destroyed = regionOf(path, 0);
    const made = regionOf(fresh, 0);
    expect(destroyed.length).toBe(made.length);
    expect(Math.abs(entropy(destroyed) - entropy(made))).toBeLessThan(0.01);
    expect(entropy(destroyed)).toBeGreaterThan(7.9);
    let longestZeroRun = 0;
    let run = 0;
    for (const b of destroyed) {
      run = b === 0 ? run + 1 : 0;
      if (run > longestZeroRun) longestZeroRun = run;
    }
    expect(longestZeroRun).toBeLessThan(4096);
  }, 300_000);

  it('opens afterwards with the same password, which is the cover story', async () => {
    const { path } = await twoVaults('same-password');
    const { openVault } = await import('./session.js');

    await destroyVault({
      path,
      slot: 0,
      password: utf8(PASSWORD),
      argon2id,
      randomBytes,
    });

    const opened = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    expect(opened).not.toBeNull();
    const tables = opened!.db.query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='notes'",
    );
    expect(tables).toHaveLength(0);
    await opened!.close();
  }, 300_000);

  it('leaves the neighbouring vault untouched', async () => {
    const { path } = await twoVaults('neighbour');
    const before = regionOf(path, 1);
    const { openVault } = await import('./session.js');

    await destroyVault({
      path,
      slot: 0,
      password: utf8(PASSWORD),
      argon2id,
      randomBytes,
    });

    expect(Buffer.from(regionOf(path, 1)).equals(Buffer.from(before))).toBe(true);
    const neighbour = await openVault({ path, password: utf8(OTHER), argon2id, randomBytes });
    expect(neighbour).not.toBeNull();
    await neighbour!.close();
  }, 300_000);

  it('does not open with the destroyed vault s old keys', async () => {
    const { path } = await twoVaults('new-identity');
    const { openVault } = await import('./session.js');

    const before = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    const oldMasterKey = Buffer.from(before!.session.header.masterKey).toString('hex');
    await before!.close();

    await destroyVault({
      path,
      slot: 0,
      password: utf8(PASSWORD),
      argon2id,
      randomBytes,
    });

    const after = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    expect(Buffer.from(after!.session.header.masterKey).toString('hex')).not.toBe(oldMasterKey);
    await after!.close();
  }, 300_000);
});

function mirrorOf(path: string, slot: number): Uint8Array {
  const file = readFileSync(path);
  const g = deriveGeometry(file.length).slots[slot]!;
  return new Uint8Array(file.subarray(g.mirrorOffset, g.mirrorOffset + 4096));
}

function outside(path: string, slot: number): Buffer {
  const file = readFileSync(path);
  const g = deriveGeometry(file.length).slots[slot]!;
  const records = keyRecordOffset(slot, 0);
  const recordsEnd = keyRecordOffset(slot, KEY_RECORD_BLOCKS - 1) + 4096;
  return Buffer.concat([
    file.subarray(0, g.mirrorOffset),
    file.subarray(g.mirrorOffset + 4096, records),
    file.subarray(recordsEnd, g.offset),
    file.subarray(g.offset + g.regionBytes),
  ]);
}

function sameFraction(a: Uint8Array, b: Uint8Array): number {
  let same = 0;
  for (let i = 0; i < a.length; i++) if (a[i] === b[i]) same += 1;
  return same / a.length;
}

describe.skipIf(!addonBuilt)('erasing a vault completely', () => {
  async function written(name: string): Promise<string> {
    const { path } = await twoVaults(name);
    const { openVault } = await import('./session.js');
    const opened = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    expect(opened, 'the vault did not open, so this case proves nothing').not.toBeNull();
    opened!.db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT)');
    for (let i = 0; i < 200; i++) opened!.db.exec(`INSERT INTO notes(body) VALUES('entry number ${String(i)}')`);
    await opened!.close();
    return path;
  }

  it('leaves a password that opens nothing, new fill across the slot and both its key copies, and the neighbour as it was', async () => {
    const path = await written('erased');
    const { eraseVault } = await import('./destroy.js');
    const { openVault } = await import('./session.js');
    const region = regionOf(path, 0);
    const mirror = mirrorOf(path, 0);
    const rest = outside(path, 0);

    await eraseVault({ path, slot: 0, randomBytes });

    expect(await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes })).toBeNull();
    expect(sameFraction(region, regionOf(path, 0))).toBeLessThan(0.01);
    expect(sameFraction(mirror, mirrorOf(path, 0))).toBeLessThan(0.02);
    expect(outside(path, 0).equals(rest)).toBe(true);
    const neighbour = await openVault({ path, password: utf8(OTHER), argon2id, randomBytes });
    expect(neighbour).not.toBeNull();
    await neighbour!.close();
  }, 300_000);

  it('leaves the slot as random as one never used', async () => {
    const path = await written('as-unused');
    const { eraseVault } = await import('./destroy.js');
    await eraseVault({ path, slot: 0, randomBytes });
    const erased = regionOf(path, 0);
    const neverUsed = regionOf(path, 2);
    expect(entropy(erased)).toBeGreaterThan(7.99);
    expect(Math.abs(entropy(erased) - entropy(neverUsed))).toBeLessThan(0.01);
  }, 300_000);

  it('cut after its first key copy, has not happened: the vault opens whole, and erasing again finishes it', async () => {
    const path = await written('cut');
    const { eraseVault } = await import('./destroy.js');
    const { openVault } = await import('./session.js');
    const { open } = await import('node:fs/promises');
    const file = await open(path, 'r+');
    const g = deriveGeometry((await file.stat()).size).slots[0]!;
    await file.write(randomBytes(4096), 0, 4096, g.mirrorOffset);
    await file.close();

    const opened = await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes });
    expect(opened, 'an erase that never finished took the vault with it').not.toBeNull();
    expect(opened!.db.query('SELECT COUNT(*) FROM notes')).toEqual([[200]]);
    await opened!.close();

    await eraseVault({ path, slot: 0, randomBytes });
    expect(await openVault({ path, password: utf8(PASSWORD), argon2id, randomBytes })).toBeNull();
  }, 300_000);
});
