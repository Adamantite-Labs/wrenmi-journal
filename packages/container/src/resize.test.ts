import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { CUSTOM_SIZES, SIZE_JITTER, planContainerSize, regionForContainerSize } from './creation-plan.js';
import {
  QUANTUM_BYTES,
  SLOT_COUNT,
  containerSizeFor,
  deriveGeometry,
  subRegionsFor,
} from './geometry.js';
import { growContainer } from './grow.js';
import { acquireContainerLock } from './lock.js';
import {
  CONTAINER_SIZE_CLASSES,
  GROWTH_SIZES,
  nextSizeClass,
  planResize,
  sizeOptionsFor,
} from './resize.js';
import { usageOf } from './usage.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));
const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const MB = 1024 * 1024;

const highest = (nominal: number): number => Math.round(nominal * (1 + SIZE_JITTER));
const lowest = (nominal: number): number => Math.round(nominal * (1 - SIZE_JITTER));

describe('the size-class ladder', () => {
  it('is spaced wider than the jitter band, so a class cannot contain its successor', () => {
    const minimumRatio = (1 + SIZE_JITTER) / (1 - SIZE_JITTER);
    for (let i = 1; i < CONTAINER_SIZE_CLASSES.length; i++) {
      const ratio = CONTAINER_SIZE_CLASSES[i]! / CONTAINER_SIZE_CLASSES[i - 1]!;
      expect(ratio).toBeGreaterThan(minimumRatio);
    }
  });

  it('climbs in steps of about ×1.5 from 500 MB', () => {
    expect(nextSizeClass(500 * MB)).toBe(750 * MB);
    expect(nextSizeClass(750 * MB)).toBe(1024 * MB);
    expect(nextSizeClass(1024 * MB)).toBe(1536 * MB);
    expect(nextSizeClass(2048 * MB)).toBe(3072 * MB);
  });

  it('clears the class it is in even when that container was jittered high', () => {
    for (const nominal of CONTAINER_SIZE_CLASSES) {
      const next = nextSizeClass(highest(nominal));
      expect(next).toBeGreaterThan(nominal);
      expect(lowest(next)).toBeGreaterThan(highest(nominal));
    }
  });

  it('gives the 4.1 MB floor an 8 MB step rather than a 24× jump to the first preset', () => {
    const floor = containerSizeFor(QUANTUM_BYTES);
    expect(nextSizeClass(floor)).toBe(8 * MB);
  });

  it('keeps doubling above the last rung instead of running out', () => {
    const top = CONTAINER_SIZE_CLASSES[CONTAINER_SIZE_CLASSES.length - 1]!;
    expect(nextSizeClass(top)).toBe(top * 2);
    expect(nextSizeClass(top * 4)).toBe(top * 8);
    expect(nextSizeClass(top * 1000)).toBeGreaterThan(top * 1000);
  });

  it('refuses a negative or fractional length rather than inventing a class', () => {
    expect(() => nextSizeClass(-1)).toThrow(RangeError);
    expect(() => nextSizeClass(1.5)).toThrow(RangeError);
  });
});

describe('planResize', () => {
  const created = (nominal: number): number =>
    containerSizeFor(regionForContainerSize(nominal)) + 999;

  it('always adds at least one quantum and always ends up longer', () => {
    for (const nominal of CONTAINER_SIZE_CLASSES) {
      for (const start of [lowest(nominal), nominal, highest(nominal)]) {
        const plan = planResize(random, containerSizeFor(regionForContainerSize(start)));
        expect(plan.regionBytes - plan.fromRegionBytes).toBeGreaterThanOrEqual(QUANTUM_BYTES);
        expect(plan.containerBytes).toBeGreaterThan(plan.fromContainerBytes);
      }
    }
  });

  it('ends, for every draw, at the region a creation of that size draws', () => {
    const drawing = (draw: number) => (n: number): Uint8Array =>
      n === 2 ? Uint8Array.of(draw >> 8, draw & 0xff) : random(n);
    const from = created(100 * MB);
    for (const nominal of [150 * MB, 1024 * MB, 16_384 * MB]) {
      for (let draw = 0; draw < 0x1_0000; draw++) {
        const grown = planResize(drawing(draw), from, nominal).regionBytes;
        const made = planContainerSize(drawing(draw), { containerBytes: nominal }).regionBytes;
        if (grown !== made) expect(grown, `draw ${String(draw)} at ${String(nominal)}`).toBe(made);
      }
    }
  });

  it('grows only to sizes creation offers, and to the small ones no creation makes', () => {
    for (const nominal of CUSTOM_SIZES) expect(GROWTH_SIZES).toContain(nominal);
    for (const nominal of CONTAINER_SIZE_CLASSES) expect(GROWTH_SIZES).toContain(nominal);
    expect(GROWTH_SIZES.filter((nominal) => !CUSTOM_SIZES.includes(nominal))).toEqual([8 * MB, 16 * MB, 32 * MB, 64 * MB]);
  });

  it('keeps the bands of two neighbouring sizes a quantum apart, so every draw at the larger one is reachable', () => {
    for (let i = 1; i < GROWTH_SIZES.length; i++) {
      const largestBelow = regionForContainerSize(highest(GROWTH_SIZES[i - 1]!));
      const smallestHere = regionForContainerSize(lowest(GROWTH_SIZES[i]!));
      expect(smallestHere - largestBelow).toBeGreaterThanOrEqual(QUANTUM_BYTES);
    }
  });

  it('describes a length a creation could have produced', () => {
    const plan = planResize(random, created(500 * MB));
    const after = deriveGeometry(plan.containerBytes);
    expect(after.regionBytes).toBe(plan.regionBytes);
    expect(after.tailBytes).toBe(999);
    expect(after.usable).toBe(true);
  });

  it('does not put the file on a round number', () => {
    const from = created(500 * MB);
    const lengths = new Set<number>();
    for (let i = 0; i < 300; i++) lengths.add(planResize(random, from).containerBytes);

    expect(lengths.size).toBeGreaterThan(4);

    const round = containerSizeFor(regionForContainerSize(1024 * MB));
    expect([...lengths]).not.toContain(round);

    const span = Math.max(...lengths) - Math.min(...lengths);
    expect(span).toBeGreaterThan(4 * QUANTUM_BYTES * SLOT_COUNT);
  });

  it('reports the capacity of one vault, and no container-wide figure', () => {
    const plan = planResize(random, created(500 * MB));
    expect(plan.capacity.perVaultBytes).toBe(subRegionsFor(plan.regionBytes).mainBytes);
    expect(plan.capacity.perVaultBytes).toBeGreaterThan(
      subRegionsFor(plan.fromRegionBytes).mainBytes,
    );
    expect(plan.capacity.usableBytes).toBeLessThan(plan.capacity.perVaultBytes);
  });
});

describe.skipIf(!addonBuilt)('a planned resize, carried out', () => {
  let workspace = '';
  afterAll(() => {
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('grows a real container to the planned length and leaves it openable', async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'resize-'));
    const file = join(workspace, 'container.bin');

    const container = createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 999 });
    writeFileSync(file, container.bytes);

    const before = statSync(file).size;
    const plan = planResize(random, before);
    expect(plan.nominalClassBytes).toBe(8 * MB);

    const lock = acquireContainerLock(file);
    expect(lock).not.toBeNull();
    try {
      const grown = await growContainer(file, { regionBytes: plan.regionBytes, randomBytes: random });
      expect(grown.after.regionBytes).toBe(plan.regionBytes);
    } finally {
      lock?.release();
    }

    expect(statSync(file).size).toBe(plan.containerBytes);
    expect(deriveGeometry(statSync(file).size).regionBytes).toBe(plan.regionBytes);

    const dbSize = Math.floor(subRegionsFor(plan.fromRegionBytes).mainBytes * 0.9);
    expect(usageOf({ regionBytes: plan.fromRegionBytes, dbSize }).warn).toBe(true);
    expect(usageOf({ regionBytes: plan.regionBytes, dbSize }).warn).toBe(false);
  });
});

describe('a size the user chose', () => {
  const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
  const MB = 1024 * 1024;

  it('climbs to the chosen rung rather than the next one', () => {
    const fileSize = regionForContainerSize(100 * MB) * SLOT_COUNT + 4096;
    const oneRung = planResize(random, fileSize);
    const chosen = planResize(random, fileSize, 4096 * MB);

    expect(oneRung.nominalClassBytes).toBe(150 * MB);
    expect(chosen.nominalClassBytes).toBe(4096 * MB);
    expect(chosen.regionBytes).toBeGreaterThan(oneRung.regionBytes);
  });

  it('refuses a target that is not a size class', () => {
    const fileSize = regionForContainerSize(100 * MB) * SLOT_COUNT;
    expect(() => planResize(random, fileSize, 275 * MB)).toThrow(/not a container size class/);
    expect(planResize(random, fileSize, 300 * MB).nominalClassBytes).toBe(300 * MB);
  });

  it('refuses a target at or below the size the container already is', () => {
    const fileSize = regionForContainerSize(500 * MB) * SLOT_COUNT;
    expect(() => planResize(random, fileSize, 250 * MB)).toThrow(/only ever get bigger/);
    expect(() => planResize(random, fileSize, 500 * MB)).toThrow(/only ever get bigger/);
  });

  it('accepts a target past the last defined rung, because the ladder does not end', () => {
    const fileSize = regionForContainerSize(16_384 * MB) * SLOT_COUNT;
    const plan = planResize(random, fileSize, 32_768 * MB);
    expect(plan.nominalClassBytes).toBe(32_768 * MB);
    expect(() => planResize(random, fileSize, 20_000 * MB)).toThrow(/not a container size class/);
  });

  it('offers only rungs above the current length, with what each one holds', () => {
    const fileSize = regionForContainerSize(250 * MB) * SLOT_COUNT;
    const options = sizeOptionsFor(fileSize);

    expect(options.every((o) => o.nominalBytes > 250 * MB)).toBe(true);
    expect(options.map((o) => o.nominalBytes)).toContain(4096 * MB);

    const sizes = options.map((o) => o.nominalBytes);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
    for (const option of options) {
      expect(option.perVaultBytes).toBeGreaterThan(0);
      expect(option.textEntries).toBeGreaterThan(0);
      expect(option.perVaultBytes).toBeLessThan(option.nominalBytes);
    }
    for (let i = 1; i < options.length; i++) {
      expect(options[i]!.perVaultBytes).toBeGreaterThan(options[i - 1]!.perVaultBytes);
    }
  });

  it('still offers sizes to a container past the last rung', () => {
    const fileSize = regionForContainerSize(65_536 * MB) * SLOT_COUNT;
    const options = sizeOptionsFor(fileSize);
    expect(options.map((o) => o.nominalBytes)).toEqual([131_072 * MB, 262_144 * MB]);
    for (const option of options) expect(planResize(random, fileSize, option.nominalBytes).containerBytes).toBeGreaterThan(fileSize);
  });

  it('every offered size is one planResize will accept', () => {
    const fileSize = regionForContainerSize(100 * MB) * SLOT_COUNT;
    for (const option of sizeOptionsFor(fileSize, 3)) {
      const plan = planResize(random, fileSize, option.nominalBytes);
      expect(plan.nominalClassBytes).toBe(option.nominalBytes);
      expect(plan.containerBytes).toBeGreaterThan(fileSize);
    }
  });
});
