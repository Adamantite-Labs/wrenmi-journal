import { describe, expect, it } from 'vitest';

import { DECOY_SEED_BYTES, seededRng, type SeededRng } from './rng.js';

const seed = (fill: number): Uint8Array => new Uint8Array(DECOY_SEED_BYTES).fill(fill);

const take = (rng: SeededRng, n: number): number[] =>
  Array.from({ length: n }, () => rng.u32());

describe('seededRng', () => {
  it('gives the same sequence for the same seed', () => {
    expect(take(seededRng(seed(7)), 200)).toEqual(take(seededRng(seed(7)), 200));
  });

  it('gives a different sequence for a different seed', () => {
    expect(take(seededRng(seed(7)), 64)).not.toEqual(take(seededRng(seed(8)), 64));
  });

  it('crosses its internal refill boundary without repeating a block', () => {
    const values = take(seededRng(seed(3)), 256);
    expect(values.slice(0, 64)).not.toEqual(values.slice(64, 128));
    expect(new Set(values).size).toBe(256);
  });

  it('rejects a seed of the wrong length rather than padding it', () => {
    expect(() => seededRng(new Uint8Array(16))).toThrow(/must be 32 bytes/);
    expect(() => seededRng(new Uint8Array(33))).toThrow(/must be 32 bytes/);
  });

  describe('below', () => {
    it('stays inside the bound', () => {
      const rng = seededRng(seed(1));
      for (let i = 0; i < 2000; i++) {
        const value = rng.below(7);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThan(7);
      }
    });

    it('is not biased toward the low end', () => {
      const rng = seededRng(seed(5));
      const counts = new Array<number>(11).fill(0);
      for (let i = 0; i < 22_000; i++) counts[rng.below(11)]! += 1;
      for (const count of counts) {
        expect(count).toBeGreaterThan(1800);
        expect(count).toBeLessThan(2200);
      }
    });

    it('refuses a non-positive or fractional bound', () => {
      const rng = seededRng(seed(1));
      expect(() => rng.below(0)).toThrow(/positive integer/);
      expect(() => rng.below(-3)).toThrow(/positive integer/);
      expect(() => rng.below(2.5)).toThrow(/positive integer/);
    });
  });

  describe('int', () => {
    it('includes both ends', () => {
      const rng = seededRng(seed(2));
      const seen = new Set<number>();
      for (let i = 0; i < 500; i++) seen.add(rng.int(3, 6));
      expect([...seen].sort()).toEqual([3, 4, 5, 6]);
    });

    it('accepts a single-value range and rejects an inverted one', () => {
      const rng = seededRng(seed(2));
      expect(rng.int(4, 4)).toBe(4);
      expect(() => rng.int(6, 5)).toThrow(/inverted/);
    });
  });

  describe('chance', () => {
    it('is certain at the endpoints', () => {
      const rng = seededRng(seed(9));
      expect(rng.chance(0)).toBe(false);
      expect(rng.chance(1)).toBe(true);
    });

    it('lands near the requested rate', () => {
      const rng = seededRng(seed(9));
      let hits = 0;
      for (let i = 0; i < 10_000; i++) if (rng.chance(0.25)) hits += 1;
      expect(hits).toBeGreaterThan(2300);
      expect(hits).toBeLessThan(2700);
    });

    it('rejects a probability outside 0..1', () => {
      const rng = seededRng(seed(9));
      expect(() => rng.chance(1.5)).toThrow(/within 0..1/);
      expect(() => rng.chance(Number.NaN)).toThrow(/within 0..1/);
    });
  });

  describe('shuffled', () => {
    it('permutes without touching the input', () => {
      const source = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8]);
      const out = seededRng(seed(4)).shuffled(source);
      expect([...out].sort((a, b) => a - b)).toEqual([...source]);
      expect(source).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it('reaches every position, so no element is pinned', () => {
      const rng = seededRng(seed(6));
      const positions = new Set<number>();
      for (let i = 0; i < 400; i++) positions.add(rng.shuffled([0, 1, 2, 3, 4]).indexOf(0));
      expect([...positions].sort()).toEqual([0, 1, 2, 3, 4]);
    });
  });

  describe('fork', () => {
    it('is reproducible and label-dependent', () => {
      const a = seededRng(seed(1)).fork('entry/0');
      const b = seededRng(seed(1)).fork('entry/0');
      const c = seededRng(seed(1)).fork('entry/1');
      expect(take(a, 32)).toEqual(take(b, 32));
      expect(take(seededRng(seed(1)).fork('entry/0'), 32)).not.toEqual(take(c, 32));
    });

    it('does not consume the parent stream', () => {
      const parent = seededRng(seed(1));
      const before = take(parent, 8);
      parent.fork('somewhere');
      parent.fork('else');
      const after = take(parent, 8);
      const reference = seededRng(seed(1));
      expect([...before, ...after]).toEqual(take(reference, 16));
    });

    it('binds the label length, so concatenations do not collide', () => {
      const root = seededRng(seed(1));
      expect(take(root.fork('ab').fork('c'), 16)).not.toEqual(
        take(root.fork('a').fork('bc'), 16),
      );
    });

    it('nests without collapsing', () => {
      const root = seededRng(seed(1));
      expect(take(root.fork('x').fork('y'), 16)).not.toEqual(take(root.fork('y'), 16));
    });
  });

  it('exposes no way to produce raw bytes', () => {
    const rng = seededRng(seed(1));
    expect(typeof rng).toBe('object');
    expect(Object.keys(rng).sort()).toEqual([
      'below',
      'chance',
      'fork',
      'int',
      'pick',
      'shuffled',
      'u32',
    ]);
  });
});
