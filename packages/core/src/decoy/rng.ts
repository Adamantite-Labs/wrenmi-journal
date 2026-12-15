import { chacha20 } from '@noble/ciphers/chacha.js';

import { ascii, concatBytes, u32le, utf8 } from '../crypto/bytes.js';
import { hkdfSha512 } from '../crypto/hkdf.js';

export const DECOY_SEED_BYTES = 32;

export const DECOY_FORK_LABEL = 'wrenmi/decoy-rng/v1';

const BLOCK_WORDS = 64;

export interface SeededRng {
  u32(): number;
  below(bound: number): number;
  int(min: number, max: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
  shuffled<T>(items: readonly T[]): T[];
  fork(label: string): SeededRng;
}

function childSeed(seed: Uint8Array, label: string): Uint8Array {
  const name = utf8(label);
  const info = concatBytes([ascii(DECOY_FORK_LABEL), u32le(name.length), name]);
  return hkdfSha512(seed, info);
}

export function seededRng(seed: Uint8Array): SeededRng {
  if (!(seed instanceof Uint8Array) || seed.length !== DECOY_SEED_BYTES) {
    throw new RangeError(
      `decoy seed must be ${String(DECOY_SEED_BYTES)} bytes, got ${
        seed instanceof Uint8Array ? String(seed.length) : 'a non-Uint8Array'
      }`,
    );
  }
  const key = Uint8Array.from(seed);
  const nonce = new Uint8Array(12);
  let block = 0;
  let words = new Uint32Array(0);
  let next = 0;

  const refill = (): void => {
    new DataView(nonce.buffer, nonce.byteOffset, nonce.byteLength).setUint32(0, block, false);
    block += 1;
    const stream = chacha20(key, nonce, new Uint8Array(BLOCK_WORDS * 4));
    words = new Uint32Array(stream.buffer, stream.byteOffset, BLOCK_WORDS);
    next = 0;
  };

  const rng: SeededRng = {
    u32() {
      if (next >= words.length) refill();
      const value = words[next] ?? 0;
      next += 1;
      return value;
    },

    below(bound) {
      if (!Number.isInteger(bound) || bound <= 0) {
        throw new RangeError(`bound must be a positive integer, got ${String(bound)}`);
      }
      if (bound === 1) return 0;
      const limit = Math.floor(0x1_0000_0000 / bound) * bound;
      let value = rng.u32();
      while (value >= limit) value = rng.u32();
      return value % bound;
    },

    int(min, max) {
      if (!Number.isInteger(min) || !Number.isInteger(max)) {
        throw new RangeError(`int bounds must be integers, got ${String(min)}..${String(max)}`);
      }
      if (max < min) {
        throw new RangeError(`int bounds inverted: ${String(min)}..${String(max)}`);
      }
      return min + rng.below(max - min + 1);
    },

    chance(p) {
      if (!(p >= 0 && p <= 1)) {
        throw new RangeError(`probability must be within 0..1, got ${String(p)}`);
      }
      if (p === 0) return false;
      if (p === 1) return true;
      return rng.u32() < p * 0x1_0000_0000;
    },

    pick(items) {
      if (items.length === 0) throw new RangeError('cannot pick from an empty array');
      return items[rng.below(items.length)] as (typeof items)[number];
    },

    shuffled(items) {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = rng.below(i + 1);
        [out[i], out[j]] = [out[j] as (typeof out)[number], out[i] as (typeof out)[number]];
      }
      return out;
    },

    fork(label) {
      return seededRng(childSeed(key, label));
    },
  };

  return rng;
}
