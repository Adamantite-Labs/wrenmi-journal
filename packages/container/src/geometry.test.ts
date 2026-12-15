import { describe, expect, it } from 'vitest';

import {
  FILE_HEADER_BYTES,
  INITIAL_REGION_BYTES,
  MAX_TAIL_BYTES,
  QUANTUM_BYTES,
  REGION_ALIGNMENT,
  SLOT_COUNT,
  SLOT_META_BYTES,
  WAL_FILE_HEADER_BYTES,
  WAL_FRAME_BYTES,
  WAL_TRANSACTION_HEADROOM_BYTES,
  FILE_SALT_BYTES,
  containerSizeFor,
  deriveGeometry,
  metadataMirrorOffset,
  regionAfterGrowth,
  subRegionsFor,
  walCheckpointPages,
} from './geometry.js';

describe('the second copy of each slot\'s metadata', () => {
  it('sits in its own aligned 4 KiB block in the file header, clear of the salt', () => {
    const offsets = Array.from({ length: SLOT_COUNT }, (_, i) => metadataMirrorOffset(i));
    for (const offset of offsets) {
      expect(offset % REGION_ALIGNMENT).toBe(0);
      expect(offset).toBeGreaterThanOrEqual(FILE_SALT_BYTES);
      expect(offset + SLOT_META_BYTES).toBeLessThanOrEqual(FILE_HEADER_BYTES);
    }
    expect(new Set(offsets.map((o) => Math.floor(o / REGION_ALIGNMENT))).size).toBe(SLOT_COUNT);
    expect(Math.min(...offsets)).toBeGreaterThanOrEqual(REGION_ALIGNMENT);
  });

  it('does not move when the container grows', () => {
    const small = deriveGeometry(containerSizeFor(QUANTUM_BYTES * 2));
    const large = deriveGeometry(containerSizeFor(QUANTUM_BYTES * 40) + 999);
    expect(large.slots.map((s) => s.mirrorOffset)).toEqual(small.slots.map((s) => s.mirrorOffset));
  });

  it('is a different block from the first copy at every size, the first slot included', () => {
    for (const size of [containerSizeFor(QUANTUM_BYTES), containerSizeFor(QUANTUM_BYTES * 9) + 77]) {
      for (const slot of deriveGeometry(size).slots) {
        expect(Math.abs(slot.offset - slot.mirrorOffset)).toBeGreaterThanOrEqual(SLOT_META_BYTES);
      }
    }
  });
});

describe('derivation from length alone', () => {
  it('places the first slot after the 64 KiB header', () => {
    const g = deriveGeometry(containerSizeFor(QUANTUM_BYTES));
    expect(g.slots[0]?.offset).toBe(FILE_HEADER_BYTES);
    expect(g.slots).toHaveLength(SLOT_COUNT);
  });

  it('gives every slot the same region size', () => {
    const g = deriveGeometry(containerSizeFor(QUANTUM_BYTES) + 1234);
    expect(new Set(g.slots.map((s) => s.regionBytes)).size).toBe(1);
  });

  it('lays slots out contiguously', () => {
    const g = deriveGeometry(containerSizeFor(QUANTUM_BYTES * 3));
    for (let i = 1; i < g.slots.length; i++) {
      expect(g.slots[i]!.offset).toBe(g.slots[i - 1]!.offset + g.regionBytes);
    }
    expect(g.tailOffset).toBe(g.slots[SLOT_COUNT - 1]!.offset + g.regionBytes);
  });

  it('round-trips the size it was built for', () => {
    for (const steps of [0, 1, 2, 7, 40]) {
      const region = regionAfterGrowth(INITIAL_REGION_BYTES, steps);
      expect(deriveGeometry(containerSizeFor(region)).regionBytes).toBe(region);
    }
  });
});

describe('every file size is a valid container size', () => {
  const sizes = [
    0, 1, 31, 32, 65535, 65536, 65537,
    containerSizeFor(QUANTUM_BYTES) - 1,
    containerSizeFor(QUANTUM_BYTES),
    containerSizeFor(QUANTUM_BYTES) + 1,
    containerSizeFor(QUANTUM_BYTES) + MAX_TAIL_BYTES,
    1_000_003, 4_194_304, 123_456_789,
  ];

  it.each(sizes.map((s) => [s] as const))('derives a geometry for %i bytes', (size) => {
    expect(() => deriveGeometry(size)).not.toThrow();
  });

  it('never produces a tail outside 0..MAX_TAIL_BYTES, at any size', () => {
    for (let size = 0; size < 400_000; size += 997) {
      const g = deriveGeometry(size);
      expect(g.tailBytes).toBeGreaterThanOrEqual(0);
      expect(g.tailBytes).toBeLessThanOrEqual(MAX_TAIL_BYTES);
    }
    for (const size of [123_456_789, 987_654_321, containerSizeFor(QUANTUM_BYTES * 100) + MAX_TAIL_BYTES]) {
      expect(deriveGeometry(size).tailBytes).toBeLessThanOrEqual(MAX_TAIL_BYTES);
    }
  });

  it('keeps R for the longest tail and loses it one byte later', () => {
    for (const region of [QUANTUM_BYTES * 2, QUANTUM_BYTES * 8, 4 * 1024 * 1024]) {
      const base = containerSizeFor(region);
      expect(deriveGeometry(base + MAX_TAIL_BYTES).regionBytes).toBe(region);
      expect(deriveGeometry(base + MAX_TAIL_BYTES + 1).regionBytes).toBeGreaterThan(region);
    }
  });

  it('always aligns the region to 4096', () => {
    for (let size = 65536; size < 900_000; size += 3571) {
      expect(deriveGeometry(size).regionBytes % REGION_ALIGNMENT).toBe(0);
    }
  });

  it('never lets the slots plus tail exceed the file', () => {
    for (let size = 0; size < 900_000; size += 2003) {
      const g = deriveGeometry(size);
      expect(g.tailOffset + g.tailBytes).toBe(Math.max(size, g.tailOffset));
      if (size >= FILE_HEADER_BYTES) expect(g.tailOffset).toBeLessThanOrEqual(size);
    }
  });

  it('reports a too-small file as unusable without refusing to describe it', () => {
    const tiny = deriveGeometry(40);
    expect(tiny.usable).toBe(false);
    expect(tiny.regionBytes).toBe(0);
    expect(tiny.slots).toHaveLength(SLOT_COUNT);
    expect(deriveGeometry(containerSizeFor(QUANTUM_BYTES)).usable).toBe(true);
  });

  it('rejects only a nonsensical length', () => {
    expect(() => deriveGeometry(-1)).toThrow(/non-negative/);
    expect(() => deriveGeometry(1.5)).toThrow(/non-negative integer/);
  });
});

describe('sub-regions', () => {
  it('accounts for every byte of the region', () => {
    for (const region of [QUANTUM_BYTES, QUANTUM_BYTES * 8, 4 * 1024 * 1024]) {
      const r = subRegionsFor(region);
      expect(r.metaBytes + r.mainBytes + r.walBytes + r.journalBytes).toBe(region);
    }
  });

  it('always reserves a rollback journal', () => {
    for (const region of [QUANTUM_BYTES, QUANTUM_BYTES * 3, 64 * 1024 * 1024]) {
      expect(subRegionsFor(region).journalBytes).toBeGreaterThan(0);
    }
  });

  it('matches the split the Phase 0 spike validated', () => {
    const r = subRegionsFor(QUANTUM_BYTES);
    expect(r.metaBytes).toBe(SLOT_META_BYTES);
    expect(r.mainBytes).toBe(352 * 1024);
    expect(r.walBytes).toBe(108 * 1024);
    expect(r.journalBytes).toBe(48 * 1024);
    expect(r.metaBytes + r.mainBytes + r.walBytes + r.journalBytes).toBe(QUANTUM_BYTES);
  });

  it('aligns the database and WAL to page boundaries', () => {
    for (const region of [QUANTUM_BYTES, QUANTUM_BYTES * 5, 12 * 1024 * 1024]) {
      const r = subRegionsFor(region);
      expect(r.mainBytes % REGION_ALIGNMENT).toBe(0);
      expect(r.walBytes % REGION_ALIGNMENT).toBe(0);
    }
  });

  it('degrades without throwing on a region too small to hold anything', () => {
    const r = subRegionsFor(0);
    expect(r.mainBytes).toBe(0);
    expect(r.metaBytes).toBe(0);
  });
});

describe('growth', () => {
  it('adds one quantum per step to every slot at once', () => {
    expect(regionAfterGrowth(QUANTUM_BYTES, 1)).toBe(QUANTUM_BYTES * 2);
    const before = containerSizeFor(QUANTUM_BYTES);
    const after = containerSizeFor(regionAfterGrowth(QUANTUM_BYTES, 1));
    expect(after - before).toBe(QUANTUM_BYTES * SLOT_COUNT);
  });

  it('starts a new container at 3.0625 MiB', () => {
    const size = containerSizeFor(INITIAL_REGION_BYTES);
    expect(size).toBe(65536 + 3 * 2 * 512 * 1024);
    expect(size / 1024 ** 2).toBeCloseTo(3.06, 2);
  });

  it('rejects a misaligned region', () => {
    expect(() => containerSizeFor(1234)).toThrow(/multiple of 4096/);
    expect(() => regionAfterGrowth(QUANTUM_BYTES, -1)).toThrow(/non-negative/);
  });
});

describe('the WAL checkpoint threshold', () => {
  const framesIn = (walBytes: number): number =>
    Math.floor((walBytes - WAL_FILE_HEADER_BYTES) / WAL_FRAME_BYTES);

  it('always leaves room for one whole transaction beyond the threshold', () => {
    for (let q = 1; q <= 64; q++) {
      const wal = subRegionsFor(QUANTUM_BYTES * q).walBytes;
      const spare = framesIn(wal) - walCheckpointPages(wal);
      expect(spare * REGION_ALIGNMENT).toBeGreaterThanOrEqual(WAL_TRANSACTION_HEADROOM_BYTES);
    }
  });

  it('is the floor that the old half-the-region policy got wrong', () => {
    const wal = subRegionsFor(QUANTUM_BYTES).walBytes;
    expect(wal).toBe(110592);
    const half = Math.floor(wal / 4096 / 2);
    expect(half * REGION_ALIGNMENT).toBeLessThan(WAL_TRANSACTION_HEADROOM_BYTES);
    expect(walCheckpointPages(wal)).toBeLessThan(half);
  });

  it('leaves every roomier region on the figure it was measured at', () => {
    for (let q = 2; q <= 256; q *= 2) {
      const wal = subRegionsFor(QUANTUM_BYTES * q).walBytes;
      expect(walCheckpointPages(wal)).toBe(Math.floor(framesIn(wal) / 2));
    }
  });

  it('never returns a threshold SQLite would reject', () => {
    for (const wal of [0, 4096, 8192, 65536, WAL_TRANSACTION_HEADROOM_BYTES]) {
      expect(walCheckpointPages(wal)).toBeGreaterThanOrEqual(1);
      expect(Number.isInteger(walCheckpointPages(wal))).toBe(true);
    }
  });
});
