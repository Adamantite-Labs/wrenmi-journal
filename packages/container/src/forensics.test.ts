import { randomFillSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { SLOT_COUNT } from '@wrenmi/core';

import {
  FILE_HEADER_BYTES,
  REGION_ALIGNMENT,
  SLOT_META_BYTES,
  containerSizeFor,
  deriveGeometry,
  subRegionsFor,
} from './geometry.js';
import { diffImages, regionsOf, snapshotContainer, summarise, type ContainerDiff } from './forensics.js';

const here = dirname(fileURLToPath(import.meta.url));
const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const REGION_BYTES = 64 * REGION_ALIGNMENT;
const SIZE = containerSizeFor(REGION_BYTES) + 1234;

let workspace = '';
let file = '';
let round = 0;

beforeEach(() => {
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  if (workspace === '') workspace = mkdtempSync(join(scratch, 'forensics-'));
  round += 1;
  file = join(workspace, `container-${String(round)}.bin`);
  writeFileSync(file, random(SIZE));
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

function plant(at: number, length: number): void {
  const bytes = readFileSync(file);
  for (let i = 0; i < length; i++) bytes[at + i] = bytes[at + i]! ^ 0xff;
  writeFileSync(file, bytes);
}

async function afterEditing(edit: () => void): Promise<ContainerDiff> {
  const before = await snapshotContainer(file, join(workspace, `before-${String(round)}.bin`));
  edit();
  const after = await snapshotContainer(file, join(workspace, `after-${String(round)}.bin`));
  return diffImages(before, after);
}

const geometry = deriveGeometry(SIZE);
const sub = subRegionsFor(REGION_BYTES);
const dbOffsetOf = (slot: number): number =>
  geometry.slots[slot]!.offset + SLOT_META_BYTES;
const walOffsetOf = (slot: number): number => dbOffsetOf(slot) + sub.mainBytes;

describe('the region map', () => {
  it('covers the whole file with no gap and no overlap', () => {
    const regions = regionsOf(geometry);
    expect(regions[0]!.from).toBe(0);
    expect(regions[regions.length - 1]!.to).toBe(SIZE);
    for (let i = 1; i < regions.length; i++) {
      expect(regions[i]!.from).toBe(regions[i - 1]!.to);
    }
    expect(regions.filter((region) => region.slot !== undefined)).toHaveLength(SLOT_COUNT * 6);
  });

  it('names a file too short to hold a slot rather than failing on it', () => {
    const regions = regionsOf(deriveGeometry(40));
    expect(regions.every((region) => region.to <= 40)).toBe(true);
    expect(regions[regions.length - 1]!.to).toBe(40);
  });
});

describe('what the differ finds', () => {
  it('reports a container that did not change as identical', async () => {
    const diff = await afterEditing(() => undefined);
    expect(diff.identical).toBe(true);
    expect(diff.ranges).toHaveLength(0);
    expect(diff.slotsTouched).toEqual([]);
    expect(summarise(diff)).toEqual(['byte-identical']);
  });

  it('finds a single flipped byte and names its slot and sub-region', async () => {
    const at = dbOffsetOf(2) + 3 * REGION_ALIGNMENT + 17;
    const diff = await afterEditing(() => {
      plant(at, 1);
    });

    expect(diff.differingBytes).toBe(1);
    expect(diff.ranges).toHaveLength(1);
    const [range] = diff.ranges;
    expect(range!.region.kind).toBe('slot-db');
    expect(range!.region.slot).toBe(2);
    expect(range!.firstDifference).toBe(at);
    expect(range!.lastDifference).toBe(at);
    expect(range!.from).toBe(at - (at % REGION_ALIGNMENT));
    expect(range!.to).toBe(range!.from + REGION_ALIGNMENT);
    expect(diff.slotsTouched).toEqual([2]);
    expect(diff.sizeDelta).toBe(0);
  });

  it('coalesces adjacent changed pages into one extent', async () => {
    const at = dbOffsetOf(2);
    const diff = await afterEditing(() => {
      plant(at, 3 * REGION_ALIGNMENT);
    });

    expect(diff.ranges).toHaveLength(1);
    expect(diff.ranges[0]!.to - diff.ranges[0]!.from).toBe(3 * REGION_ALIGNMENT);
    expect(diff.ranges[0]!.differingBytes).toBe(3 * REGION_ALIGNMENT);
  });

  it('keeps two separated edits apart rather than spanning the gap', async () => {
    const first = dbOffsetOf(1);
    const second = dbOffsetOf(1) + 10 * REGION_ALIGNMENT;
    const diff = await afterEditing(() => {
      plant(first, 8);
      plant(second, 8);
    });

    expect(diff.ranges).toHaveLength(2);
    expect(diff.ranges[0]!.firstDifference).toBe(first);
    expect(diff.ranges[1]!.firstDifference).toBe(second);
    expect(diff.slotsTouched).toEqual([1]);
  });

  it('names no region that a changed run of pages only passes over', async () => {
    const diff = await afterEditing(() => {
      plant(0, 1);
      plant(REGION_ALIGNMENT, 1);
    });

    expect(diff.ranges.map((range) => range.region.name)).toEqual(['file salt', 'slot 0 metadata (second copy)']);
    expect(diff.ranges.map((range) => range.differingBytes)).toEqual([1, 1]);
    expect(diff.ranges[1]!.firstDifference).toBe(REGION_ALIGNMENT);
  });

  it('splits an extent that crosses a sub-region boundary, counting each side', async () => {
    const boundary = walOffsetOf(0);
    const diff = await afterEditing(() => {
      plant(boundary - REGION_ALIGNMENT, 2 * REGION_ALIGNMENT);
    });

    expect(diff.ranges).toHaveLength(2);
    expect(diff.ranges[0]!.region.kind).toBe('slot-db');
    expect(diff.ranges[1]!.region.kind).toBe('slot-wal');
    expect(diff.ranges[0]!.to).toBe(boundary);
    expect(diff.ranges[1]!.from).toBe(boundary);
    expect(diff.ranges[0]!.differingBytes).toBe(REGION_ALIGNMENT);
    expect(diff.ranges[1]!.differingBytes).toBe(REGION_ALIGNMENT);
    expect(diff.differingBytes).toBe(2 * REGION_ALIGNMENT);
    expect(diff.slotsTouched).toEqual([0]);
  });

  it('splits an extent that crosses a slot boundary', async () => {
    const boundary = geometry.slots[2]!.offset;
    const diff = await afterEditing(() => {
      plant(boundary - 4, 8);
    });

    expect(diff.slotsTouched).toEqual([1, 2]);
    expect(diff.ranges.map((range) => range.region.slot)).toEqual([1, 2]);
    expect(diff.ranges[1]!.region.kind).toBe('slot-meta');
  });

  it('attributes a change to a slot\'s second metadata copy to that slot', async () => {
    const diff = await afterEditing(() => {
      plant(geometry.slots[1]!.mirrorOffset + 600, 4);
    });

    expect(diff.ranges.map((range) => range.region.kind)).toEqual(['slot-meta']);
    expect(diff.slotsTouched).toEqual([1]);
  });

  it('names the file header and the tail, which belong to no slot', async () => {
    const diff = await afterEditing(() => {
      plant(0, 4);
      plant(1000, 4);
      plant(geometry.tailOffset + 2, 4);
    });

    expect(diff.ranges.map((range) => range.region.kind)).toEqual([
      'file-salt',
      'file-header',
      'tail',
    ]);
    expect(diff.slotsTouched).toEqual([]);
  });

  it("attributes a change to the end of the file header to the last slot's key records", async () => {
    const diff = await afterEditing(() => {
      plant(FILE_HEADER_BYTES - 100, 4);
    });
    expect(diff.ranges.map((range) => range.region.kind)).toEqual(['slot-meta']);
    expect(diff.slotsTouched).toEqual([SLOT_COUNT - 1]);
  });

  it('reports a container that grew as appended rather than as a write', async () => {
    const diff = await afterEditing(() => {
      const bytes = readFileSync(file);
      writeFileSync(file, Buffer.concat([bytes, Buffer.from(random(9999))]));
    });

    expect(diff.sizeDelta).toBe(9999);
    expect(diff.ranges).toHaveLength(1);
    expect(diff.ranges[0]!.region.kind).toBe('appended');
    expect(diff.ranges[0]!.from).toBe(SIZE);
    expect(diff.identical).toBe(false);
  });

  it('compares a truncated container over the length the two share', async () => {
    const at = dbOffsetOf(0) + 8;
    const diff = await afterEditing(() => {
      plant(at, 4);
      writeFileSync(file, readFileSync(file).subarray(0, SIZE - 5000));
    });

    expect(diff.sizeDelta).toBe(-5000);
    expect(diff.ranges.map((range) => range.region.kind)).toEqual(['slot-db']);
    expect(diff.ranges[0]!.firstDifference).toBe(at);
  });
});

describe('the differ against randomised edits', () => {
  const ROUNDS = Number(process.env['WJ_FORENSICS_ROUNDS'] ?? '200');
  const pick = (n: number): number => Math.floor(Math.random() * n);

  it(`recovers exactly the planted pages over ${String(ROUNDS)} rounds`, async () => {
    let plantedTotal = 0;
    let emptyRounds = 0;

    for (let round = 0; round < ROUNDS; round++) {
      const regionBytes = (8 + pick(24)) * REGION_ALIGNMENT;
      const size = containerSizeFor(regionBytes) + pick(9000);
      const shape = deriveGeometry(size);
      const pages = Math.floor(size / REGION_ALIGNMENT);

      const target = join(workspace, `random-${String(round)}.bin`);
      writeFileSync(target, random(size));
      const before = await snapshotContainer(target, join(workspace, `random-before-${String(round)}.bin`));

      const original = readFileSync(target);
      const bytes = Buffer.from(original);
      for (let i = 0, wanted = pick(6); i < wanted; i++) {
        const at = pick(pages) * REGION_ALIGNMENT;
        const width = Math.max(1, pick(Math.min(REGION_ALIGNMENT, size - at)));
        for (let j = 0; j < width; j++) bytes[at + j] = bytes[at + j]! ^ 0xff;
      }
      writeFileSync(target, bytes);
      // Two edits of one page can cancel out, so a page counts as planted only if it differs.
      const planted = new Set<number>();
      for (let at = 0; at < size; at += REGION_ALIGNMENT) {
        const end = at + REGION_ALIGNMENT;
        if (!original.subarray(at, end).equals(bytes.subarray(at, end))) planted.add(at);
      }
      plantedTotal += planted.size;
      if (planted.size === 0) emptyRounds += 1;

      const diff = await diffImages(before, await snapshotContainer(target, join(workspace, `random-after-${String(round)}.bin`)));

      const reported = new Set<number>();
      for (const range of diff.ranges) {
        for (let at = range.from - (range.from % REGION_ALIGNMENT); at < range.to; at += REGION_ALIGNMENT) {
          reported.add(at);
        }
      }
      expect([...reported].sort((a, b) => a - b)).toEqual([...planted].sort((a, b) => a - b));
      expect(diff.sizeDelta).toBe(0);
      expect(diff.identical).toBe(planted.size === 0);

      const map = regionsOf(shape);
      for (const range of diff.ranges) {
        const owner = map.find(
          (region) => range.firstDifference >= region.from && range.firstDifference < region.to,
        );
        expect(owner?.name).toBe(range.region.name);
        expect(range.differingBytes).toBeGreaterThan(0);
        expect(range.from).toBeGreaterThanOrEqual(owner!.from);
        expect(range.to).toBeLessThanOrEqual(owner!.to);
      }
    }

    expect(plantedTotal).toBeGreaterThan(ROUNDS);
    expect(emptyRounds).toBeLessThan(ROUNDS);
  }, 300_000);
});
