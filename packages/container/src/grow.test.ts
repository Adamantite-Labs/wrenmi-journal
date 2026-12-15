import { randomFillSync } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import {
  QUANTUM_BYTES,
  SLOT_COUNT,
  deriveGeometry,
  subRegionsFor,
  type ContainerGeometry,
} from './geometry.js';
import { growContainer, movesFor, sizeAfterGrowth, sweepResizeLeftovers } from './grow.js';
import { acquireContainerLock, type ContainerLock } from './lock.js';
import { newSlotHeader, type SlotHeader } from './slot-header.js';
import type { SlotSizes } from './vfs.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const EMPTY: SlotSizes = { dbSize: 0, walSize: 0, journalSize: 0 };

let workspace = '';
let containerFile = '';
let geometry: ContainerGeometry;
let lock: ContainerLock | null = null;

const vaults = new Map<number, { header: SlotHeader; sizes: SlotSizes }>();

beforeEach(() => {
  if (!addonBuilt) return;
  lock?.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'grow-'));
  containerFile = join(workspace, 'container.bin');
  const created = createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 999 });
  geometry = created.geometry;
  writeFileSync(containerFile, created.bytes);
  vaults.clear();
  lock = acquireContainerLock(containerFile);
});

afterAll(() => {
  lock?.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

async function seed(slot: number, rows: number): Promise<void> {
  const { withMountedSlot } = await import('./vfs.js');
  const header = newSlotHeader(random, random(32), Date.now());
  const { sizes } = await withMountedSlot(
    { path: containerFile, slot: geometry.slots[slot]!, header, sizes: EMPTY },
    (db) => {
      db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
      db.exec('BEGIN');
      for (let i = 0; i < rows; i++) {
        db.exec(`INSERT INTO entries(body) VALUES('slot ${String(slot)} row ${String(i)}')`);
      }
      db.exec('COMMIT');
    },
  );
  vaults.set(slot, { header, sizes });
}

async function verify(slot: number, rows: number): Promise<void> {
  const { withMountedSlot } = await import('./vfs.js');
  const vault = vaults.get(slot)!;
  const current = deriveGeometry(statSync(containerFile).size);
  const { result } = await withMountedSlot(
    { path: containerFile, slot: current.slots[slot]!, header: vault.header, sizes: vault.sizes },
    (db) => ({
      count: db.query('SELECT count(*) FROM entries')[0]?.[0],
      last: db.query('SELECT body FROM entries ORDER BY id DESC LIMIT 1')[0]?.[0],
      integrity: db.query('PRAGMA integrity_check')[0]?.[0],
    }),
  );
  expect(result).toEqual({
    count: rows,
    last: `slot ${String(slot)} row ${String(rows - 1)}`,
    integrity: 'ok',
  });
}

describe('the move plan', () => {
  it('never overwrites a block another move has yet to read', () => {
    const before = deriveGeometry(65536 + SLOT_COUNT * QUANTUM_BYTES + 999);
    const after = deriveGeometry(65536 + SLOT_COUNT * QUANTUM_BYTES * 2 + 999);
    const moves = movesFor(before, after);

    const written: { from: number; to: number }[] = [];
    for (const move of moves) {
      expect(move.to).toBeGreaterThanOrEqual(move.from);
      for (const range of written) {
        const overlaps = move.from < range.to && move.from + move.bytes > range.from;
        expect(overlaps, `move from ${String(move.from)} reads bytes already written`).toBe(false);
      }
      written.push({ from: move.to, to: move.to + move.bytes });
    }
    expect(moves.length).toBeGreaterThan(0);
  });

  it('projects the grown size without touching a file', () => {
    const size = 65536 + SLOT_COUNT * QUANTUM_BYTES + 999;
    expect(sizeAfterGrowth(size, 1)).toBe(65536 + SLOT_COUNT * QUANTUM_BYTES * 2 + 999);
    expect(deriveGeometry(sizeAfterGrowth(size, 3)).regionBytes).toBe(QUANTUM_BYTES * 4);
  });
});

describe.skipIf(!addonBuilt)('growing a container', () => {
  it('keeps every vault readable, not just the one that ran out of room', async () => {
    await seed(0, 40);
    await seed(2, 120);

    const { before, after, addedBytes } = await growContainer(containerFile, {
      randomBytes: random,
    });
    expect(after.regionBytes).toBe(before.regionBytes + QUANTUM_BYTES);
    expect(addedBytes).toBe(QUANTUM_BYTES * SLOT_COUNT);
    expect(statSync(containerFile).size).toBe(sizeAfterGrowth(before.fileSize, 1));

    await verify(0, 40);
    await verify(2, 120);
  });

  it('survives repeated growth', async () => {
    await seed(2, 60);
    for (let i = 0; i < 3; i++) {
      await growContainer(containerFile, { randomBytes: random });
    }
    expect(deriveGeometry(statSync(containerFile).size).regionBytes).toBe(QUANTUM_BYTES * 4);
    await verify(2, 60);
  });

  it('adds several quanta in one pass', async () => {
    await seed(1, 30);
    const { after } = await growContainer(containerFile, { steps: 4, randomBytes: random });
    expect(after.regionBytes).toBe(QUANTUM_BYTES * 5);
    await verify(1, 30);
  });

  it('leaves no run of zeroes anywhere in the grown file', async () => {
    await seed(2, 50);
    await growContainer(containerFile, { randomBytes: random });

    const bytes = readFileSync(containerFile);
    const zeroes = Buffer.alloc(4096);
    expect(bytes.includes(zeroes)).toBe(false);
  });

  it('tells nothing about which vault grew', async () => {
    await seed(1, 90);
    const { after } = await growContainer(containerFile, { randomBytes: random });

    const sub = subRegionsFor(after.regionBytes);
    const bytes = readFileSync(containerFile);
    const sizes = new Set(after.slots.map((slot) => slot.regionBytes));
    expect(sizes.size).toBe(1);

    const gainedFrom = subRegionsFor(after.regionBytes - QUANTUM_BYTES).mainBytes;
    const spans = after.slots.map((slot) =>
      bytes.subarray(slot.offset + sub.metaBytes + gainedFrom, slot.offset + sub.metaBytes + sub.mainBytes),
    );
    for (const span of spans) {
      expect(entropy(span)).toBeGreaterThan(7.9);
    }
  });

  it('refuses a non-positive number of steps', async () => {
    await expect(growContainer(containerFile, { steps: 0, randomBytes: random })).rejects.toThrow(
      /positive integer/,
    );
  });

  it('grows to a region that is no whole number of quanta away, and every vault is readable', async () => {
    await seed(0, 40);
    await seed(2, 120);
    const regionBytes = QUANTUM_BYTES * 2 + 37 * 4096;
    const { after } = await growContainer(containerFile, { regionBytes, randomBytes: random });
    expect(after.regionBytes).toBe(regionBytes);
    expect(after.tailBytes).toBe(999);
    await verify(0, 40);
    await verify(2, 120);
    expect(readFileSync(containerFile).includes(Buffer.alloc(4096))).toBe(false);
  });

  it('refuses a region less than a quantum larger, one that is not whole blocks, and steps with a region', async () => {
    const before = readFileSync(containerFile);
    for (const regionBytes of [QUANTUM_BYTES, QUANTUM_BYTES * 2 - 4096, QUANTUM_BYTES * 2 + 1, QUANTUM_BYTES / 2]) {
      await expect(growContainer(containerFile, { regionBytes, randomBytes: random })).rejects.toThrow(/grows by at least/);
    }
    await expect(growContainer(containerFile, { steps: 1, regionBytes: QUANTUM_BYTES * 2, randomBytes: random })).rejects.toThrow(
      /not both/,
    );
    expect(readFileSync(containerFile).equals(before)).toBe(true);
    expect(readdirSync(workspace)).toEqual(['container.bin']);
  });
});

describe('keeping the previous container', () => {
  it('keeps nothing unless it is asked to', async () => {
    const result = await growContainer(containerFile, { randomBytes: random });
    expect(result.previousPath).toBeUndefined();
    expect(existsSync(`${containerFile}.previous`)).toBe(false);
    expect(readdirSync(workspace)).toEqual(['container.bin']);
  });

  it('keeps the container exactly as it was, byte for byte', async () => {
    const before = readFileSync(containerFile);
    const result = await growContainer(containerFile, { randomBytes: random, keepPrevious: true });

    expect(result.previousPath).toBe(`${containerFile}.previous`);
    const kept = readFileSync(`${containerFile}.previous`);
    expect(Buffer.compare(kept, before)).toBe(0);
    expect(statSync(containerFile).size).toBeGreaterThan(kept.length);
  });

  it('replaces the copy rather than accumulating a dated chain', async () => {
    await growContainer(containerFile, { randomBytes: random, keepPrevious: true });
    const afterFirst = readFileSync(containerFile);
    await growContainer(containerFile, { randomBytes: random, keepPrevious: true });

    const beside = readdirSync(workspace).sort();
    expect(beside).toEqual(['container.bin', 'container.bin.previous']);
    expect(Buffer.compare(readFileSync(`${containerFile}.previous`), afterFirst)).toBe(0);
  });

  it('is not mistaken for the wreckage of an interrupted resize', async () => {
    await growContainer(containerFile, { randomBytes: random, keepPrevious: true });
    expect(await sweepResizeLeftovers(containerFile)).toEqual([]);
    expect(existsSync(`${containerFile}.previous`)).toBe(true);
  });
});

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
