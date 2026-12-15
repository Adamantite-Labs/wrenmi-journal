import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { acquireContainerLock, type ContainerLock } from './lock.js';
import { QUANTUM_BYTES, SLOT_COUNT, subRegionsFor, type ContainerGeometry } from './geometry.js';
import { newSlotHeader, type SlotHeader } from './slot-header.js';
import type { SlotSizes } from './vfs.js';

const addonBuilt = existsSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'Release', 'wrenmi_vfs.node'),
);

const CANARY = 'CANARY-MUST-NOT-APPEAR-IN-THE-CONTAINER';

const EMPTY: SlotSizes = { dbSize: 0, walSize: 0, journalSize: 0 };

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

let workspace = '';

const containers: { path: string; geometry: ContainerGeometry; lock: ContainerLock | null }[] = [];

function at(index: number): { path: string; slot: ContainerGeometry['slots'][number] } {
  while (containers.length <= Math.floor(index / SLOT_COUNT)) {
    const path = join(workspace, `container-${String(containers.length)}.bin`);
    const created = createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 4321 });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);
    expect(lock).not.toBeNull();
    containers.push({ path, geometry: created.geometry, lock });
  }
  const container = containers[Math.floor(index / SLOT_COUNT)]!;
  return { path: container.path, slot: container.geometry.slots[index % SLOT_COUNT]! };
}

const UNUSED_SLOT = 7;

beforeAll(() => {
  if (!addonBuilt) return;
  const scratch = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'sqlcipher-'));
});

afterAll(() => {
  for (const container of containers) container.lock?.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

function headerFor(): SlotHeader {
  return newSlotHeader(random, random(32), Date.now());
}

function regionBytes(slot: number): Buffer {
  const { path, slot: g } = at(slot);
  return readFileSync(path).subarray(g.offset, g.offset + g.regionBytes);
}

function databaseBytes(slot: number): Buffer {
  const { path, slot: g } = at(slot);
  const sub = subRegionsFor(g.regionBytes);
  const from = g.offset + sub.metaBytes;
  return readFileSync(path).subarray(from, from + sub.mainBytes);
}

function walBytes(slot: number): Buffer {
  const { path, slot: g } = at(slot);
  const sub = subRegionsFor(g.regionBytes);
  const from = g.offset + sub.metaBytes + sub.mainBytes;
  return readFileSync(path).subarray(from, from + sub.walBytes);
}

function entropy(bytes: Uint8Array): number {
  const counts = new Array<number>(256).fill(0);
  for (const b of bytes) counts[b]!++;
  let h = 0;
  for (const count of counts) {
    if (count === 0) continue;
    const p = count / bytes.length;
    h -= p * Math.log2(p);
  }
  return h;
}

async function seed(slot: number, header: SlotHeader): Promise<SlotSizes> {
  const { withMountedSlot } = await import('./vfs.js');
  const { sizes } = await withMountedSlot(
    { ...at(slot), header, sizes: EMPTY },
    (db) => {
      db.exec('CREATE TABLE secrets(body TEXT)');
      db.exec(`INSERT INTO secrets VALUES('${CANARY}')`);
    },
  );
  return sizes;
}

describe.skipIf(!addonBuilt)('the cipher stacks over the container VFS', () => {
  it('opens through the chain and reports the SQLCipher codec', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    const { result } = await withMountedSlot(
      { ...at(0), header: headerFor(), sizes: EMPTY },
      (db) => ({
        cipher: db.query('PRAGMA cipher')[0]?.[0],
        pageSize: db.query('PRAGMA page_size')[0]?.[0],
        integrity: db.query('PRAGMA integrity_check')[0]?.[0],
      }),
    );
    expect(result).toEqual({ cipher: 'sqlcipher', pageSize: 4096, integrity: 'ok' });
  });

  it('keeps the key out of the reach of the container VFS beneath it', async () => {
    const header = headerFor();
    await seed(1, header);

    const region = regionBytes(1);
    expect(region.includes(CANARY)).toBe(false);
    expect(region.includes('secrets')).toBe(false);
    expect(region.includes('SQLite format 3')).toBe(false);
    expect(region.includes('CREATE TABLE')).toBe(false);
  });

  it('encrypts the WAL, not only the main database', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    const header = headerFor();
    const live = await withMountedSlot(
      { ...at(2), header, sizes: EMPTY },
      (db) => {
        db.exec('CREATE TABLE secrets(body TEXT)');
        db.exec(`INSERT INTO secrets VALUES('${CANARY}')`);
        const status = db.status();
        return {
          walSize: status.walSize,
          wal: Buffer.from(walBytes(2).subarray(0, status.walSize)),
          main: Buffer.from(databaseBytes(2).subarray(0, status.dbSize)),
        };
      },
    );

    expect(live.result.walSize).toBeGreaterThan(0);
    expect(live.result.wal.includes(CANARY)).toBe(false);
    expect(live.result.main.includes(CANARY)).toBe(false);
  });

  it('leaves an occupied slot indistinguishable from unused random fill', async () => {
    const header = headerFor();
    const sizes = await seed(3, header);

    const occupied = entropy(databaseBytes(3).subarray(0, sizes.dbSize));
    const unused = entropy(databaseBytes(UNUSED_SLOT).subarray(0, sizes.dbSize));
    expect(sizes.dbSize).toBeGreaterThanOrEqual(4096);
    expect(occupied).toBeGreaterThan(7.9);
    expect(Math.abs(occupied - unused)).toBeLessThan(0.05);
  });

  it('reads the data back with the same key', async () => {
    const { withMountedSlot } = await import('./vfs.js');
    const header = headerFor();
    const sizes = await seed(4, header);

    const { result } = await withMountedSlot(
      { ...at(4), header, sizes },
      (db) => db.query('SELECT body FROM secrets')[0]?.[0],
    );
    expect(result).toBe(CANARY);
  });

  it('refuses a wrong key rather than returning anything', async () => {
    const { mountSlot } = await import('./vfs.js');
    const header = headerFor();
    const sizes = await seed(5, header);

    const wrong: SlotHeader = { ...header, masterKey: random(32) };
    expect(() =>
      mountSlot({ ...at(5), header: wrong, sizes }),
    ).toThrow(/did not open with this key/);
  });

  it('takes the cipher salt from the sealed header, not from the database region', async () => {
    const { mountSlot } = await import('./vfs.js');
    const header = headerFor();
    const sizes = await seed(6, header);

    expect(Buffer.from(header.dbKeySalt).equals(databaseBytes(6).subarray(0, 16))).toBe(true);

    const tampered: SlotHeader = { ...header, dbKeySalt: random(16) };
    expect(() =>
      mountSlot({ ...at(6), header: tampered, sizes }),
    ).toThrow(/did not open with this key/);
  });

  it('gives every slot its own salt, so occupancy cannot be read off the file', async () => {
    const prefixes = [1, 2, 3, 4, 5, 6].map((slot) =>
      databaseBytes(slot).subarray(0, 16).toString('hex'),
    );
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
});
