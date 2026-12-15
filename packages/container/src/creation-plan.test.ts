import { describe, expect, it } from 'vitest';

import { SLOT_COUNT } from '@wrenmi/core';

import {
  CUSTOM_SIZES,
  DEFAULT_PRESET_ID,
  EMPTY_VAULT_BYTES,
  SIZE_JITTER,
  SIZE_PRESETS,
  assignSlots,
  capacityFor,
  planContainerSize,
  regionForContainerSize,
  sizePreset,
} from './creation-plan.js';

import { QUANTUM_BYTES, REGION_ALIGNMENT, VAULT_WRITE_RESERVE_BYTES, containerSizeFor, deriveGeometry } from './geometry.js';

function counterRandom(start = 0): (n: number) => Uint8Array {
  let next = start;
  return (n) => Uint8Array.from({ length: n }, () => (next = (next * 1103515245 + 12345) >>> 8) & 0xff);
}

const realRandom = (n: number): Uint8Array => {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
};

describe('size presets', () => {
  it('offers a default that exists', () => {
    expect(sizePreset(DEFAULT_PRESET_ID)).toBeDefined();
  });

  it('describes intent and never leads with a byte figure', () => {
    for (const preset of SIZE_PRESETS) {
      expect(preset.displayName).not.toMatch(/\d+\s*(MB|GB|KB|bytes)/i);
      expect(preset.displayName.length).toBeGreaterThan(0);
      expect(preset.detail.length).toBeGreaterThan(0);
    }
  });

  it('rises monotonically, so the list reads as a scale', () => {
    const sizes = SIZE_PRESETS.map((p) => p.containerBytes);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
    expect(new Set(SIZE_PRESETS.map((p) => p.id)).size).toBe(SIZE_PRESETS.length);
  });
});

describe('the size slider', () => {
  it('rises, from the smallest preset, and never reaches the floor', () => {
    expect([...CUSTOM_SIZES].sort((a, b) => a - b)).toEqual(CUSTOM_SIZES);
    expect(new Set(CUSTOM_SIZES).size).toBe(CUSTOM_SIZES.length);
    expect(CUSTOM_SIZES[0]).toBe(Math.min(...SIZE_PRESETS.map((p) => p.containerBytes)));
  });

  it('passes through every preset, so a card and the slider can agree', () => {
    for (const preset of SIZE_PRESETS) expect(CUSTOM_SIZES).toContain(preset.containerBytes);
  });

  it('is jittered like a preset, so a stop is not a size class either', () => {
    const nominal = CUSTOM_SIZES[8]!;
    const regions = new Set(
      Array.from({ length: 64 }, () => planContainerSize(realRandom, { containerBytes: nominal }).regionBytes),
    );
    expect(regions.size).toBeGreaterThan(32);
    for (const region of regions) {
      const length = containerSizeFor(region);
      expect(length).toBeGreaterThanOrEqual(nominal * (1 - SIZE_JITTER) - SLOT_COUNT * REGION_ALIGNMENT);
      expect(length).toBeLessThanOrEqual(nominal * (1 + SIZE_JITTER));
    }
  });
});

describe('capacityFor', () => {
  it('reports one vault’s own region, never a container-wide total', () => {
    const capacity = capacityFor(regionForContainerSize(500 * 1024 * 1024));
    expect(Object.keys(capacity)).not.toContain('totalBytes');
    expect(capacity.perVaultBytes).toBeLessThan(capacity.containerBytes / SLOT_COUNT);
  });

  it('lands near the 0.70 / slot count ratio for a large container and below it near the floor', () => {
    const ratio = 0.7 / SLOT_COUNT;
    const big = capacityFor(regionForContainerSize(4096 * 1024 * 1024));
    expect(big.perVaultBytes / big.containerBytes).toBeCloseTo(ratio, 3);
    const small = capacityFor(QUANTUM_BYTES);
    expect(small.perVaultBytes / small.containerBytes).toBeLessThan(ratio);
  });

  it('counts entries and photographs from what is usable, not from the region', () => {
    const capacity = capacityFor(regionForContainerSize(500 * 1024 * 1024));
    expect(capacity.textEntries).toBe(Math.floor(capacity.usableBytes / 4096));
    expect(capacity.usableBytes).toBeLessThan(capacity.perVaultBytes);
    expect(capacity.photographsDownscaled).toBeGreaterThan(capacity.photographsOriginal);
  });

  it('does not quietly promise the floor a capacity it does not have', () => {
    const floor = capacityFor(QUANTUM_BYTES);
    expect(floor.perVaultBytes - floor.usableBytes).toBe(
      EMPTY_VAULT_BYTES + VAULT_WRITE_RESERVE_BYTES,
    );
    expect(floor.usableBytes).toBeLessThan(floor.perVaultBytes * 0.55);
    expect(floor.textEntries).toBeGreaterThan(20);
    expect(floor.textEntries).toBeLessThan(63);
    expect(floor.photographsDownscaled).toBe(0);
  });

  it('never reports negative capacity for a region too small to hold anything', () => {
    const tiny = capacityFor(4096);
    expect(tiny.usableBytes).toBe(0);
    expect(tiny.textEntries).toBe(0);
  });
});

describe('regionForContainerSize', () => {
  it('never returns a region the format cannot hold', () => {
    for (const request of [0, 1, 1024, 4 * 1024 * 1024, 500 * 1024 * 1024]) {
      const region = regionForContainerSize(request);
      expect(region).toBeGreaterThanOrEqual(QUANTUM_BYTES);
      expect(region % REGION_ALIGNMENT).toBe(0);
      expect(deriveGeometry(containerSizeFor(region)).usable).toBe(true);
    }
  });

  it('preserves the two-quantum floor rather than shrinking below it', () => {
    expect(regionForContainerSize(1)).toBe(2 * QUANTUM_BYTES);
    expect(containerSizeFor(regionForContainerSize(1))).toBe(65536 + SLOT_COUNT * 2 * QUANTUM_BYTES);
  });
});

describe('planContainerSize', () => {
  it('defaults to the standard preset', () => {
    const planned = planContainerSize(counterRandom());
    const nominal = sizePreset(DEFAULT_PRESET_ID)!.containerBytes;
    expect(planned.capacity.containerBytes).toBeGreaterThan(nominal * (1 - SIZE_JITTER) * 0.99);
    expect(planned.capacity.containerBytes).toBeLessThan(nominal * (1 + SIZE_JITTER) * 1.01);
  });

  it('rejects an unknown preset instead of quietly using the default', () => {
    expect(() => planContainerSize(counterRandom(), { presetId: 'enormous' })).toThrow(
      /unknown size preset/,
    );
  });

  describe('jitter', () => {
    const nominal = sizePreset('everyday')!.containerBytes;
    const sizes = Array.from(
      { length: 400 },
      () => planContainerSize(realRandom, { presetId: 'everyday' }).capacity.containerBytes,
    );

    it('does not cluster on the nominal size', () => {
      const tally = new Map<number, number>();
      for (const size of sizes) tally.set(size, (tally.get(size) ?? 0) + 1);
      const busiest = Math.max(...tally.values());

      expect(tally.get(nominal) ?? 0).toBeLessThanOrEqual(busiest);
      expect(busiest).toBeLessThan(10);
      expect(tally.size).toBeGreaterThan(sizes.length * 0.7);
    });

    it('spreads across megabytes rather than the tail’s 32 KB', () => {
      const spread = Math.max(...sizes) - Math.min(...sizes);
      expect(spread).toBeGreaterThan(nominal * SIZE_JITTER);
    });

    it('stays inside the stated band, both ways', () => {
      for (const size of sizes) {
        expect(size).toBeGreaterThan(nominal * (1 - SIZE_JITTER) - REGION_ALIGNMENT * SLOT_COUNT);
        expect(size).toBeLessThan(nominal * (1 + SIZE_JITTER) + REGION_ALIGNMENT * SLOT_COUNT);
      }
    });

    it('goes both up and down from nominal', () => {
      expect(sizes.some((s) => s > nominal)).toBe(true);
      expect(sizes.some((s) => s < nominal)).toBe(true);
    });

    it('yields a geometry that reads back as what was planned', () => {
      for (let i = 0; i < 50; i++) {
        const planned = planContainerSize(realRandom, { presetId: 'archive' });
        expect(deriveGeometry(containerSizeFor(planned.regionBytes)).regionBytes).toBe(
          planned.regionBytes,
        );
      }
    });
  });
});

describe('assignSlots', () => {
  it('returns the requested number of distinct slots in range', () => {
    for (let count = 1; count <= SLOT_COUNT; count++) {
      const slots = assignSlots(count, realRandom);
      expect(slots).toHaveLength(count);
      expect(new Set(slots).size).toBe(count);
      for (const slot of slots) {
        expect(slot).toBeGreaterThanOrEqual(0);
        expect(slot).toBeLessThan(SLOT_COUNT);
      }
    }
  });

  it('refuses a count the format cannot hold', () => {
    const range = new RegExp(`1\\.\\.${String(SLOT_COUNT)}`);
    expect(() => assignSlots(0, realRandom)).toThrow(range);
    expect(() => assignSlots(SLOT_COUNT + 1, realRandom)).toThrow(range);
    expect(() => assignSlots(2.5, realRandom)).toThrow(range);
  });

  it('is not sequential, which is the whole requirement', () => {
    const sequential = [0, 1];
    const runs = Array.from({ length: 200 }, () => [...assignSlots(2, realRandom)]);
    expect(runs.every((slots) => JSON.stringify(slots) === JSON.stringify(sequential))).toBe(false);
    expect(runs.some((slots) => slots[0] !== 0)).toBe(true);
  });

  it('reaches every slot, so none is quietly never used', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) for (const slot of assignSlots(1, realRandom)) seen.add(slot);
    expect([...seen].sort((a, b) => a - b)).toEqual(Array.from({ length: SLOT_COUNT }, (_, i) => i));
  });

  it('picks each slot about equally often', () => {
    const counts = new Array<number>(SLOT_COUNT).fill(0);
    const trials = 24_000;
    for (let i = 0; i < trials; i++) counts[assignSlots(1, realRandom)[0]!]! += 1;
    const expected = trials / SLOT_COUNT;
    for (const count of counts) {
      expect(count).toBeGreaterThan(expected * 0.9);
      expect(count).toBeLessThan(expected * 1.1);
    }
  });

  it('does not favour low slots when several are drawn', () => {
    const counts = new Array<number>(SLOT_COUNT).fill(0);
    const trials = 16_000;
    for (let i = 0; i < trials; i++) counts[assignSlots(3, realRandom)[2]!]! += 1;
    const expected = trials / SLOT_COUNT;
    for (const count of counts) {
      expect(count).toBeGreaterThan(expected * 0.85);
      expect(count).toBeLessThan(expected * 1.15);
    }
  });
});
