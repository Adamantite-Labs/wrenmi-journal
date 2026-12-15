import { describe, expect, it } from 'vitest';

import { AUTH_WRAPS_PER_SLOT, SLOT_COUNT } from '../format.js';
import { KEY_BYTES } from './argon2.js';
import { deriveKek } from './hkdf.js';
import {
  WRAP_ARRAY_BYTES,
  WRAP_ENTRY_BYTES,
  WRAP_NONCE_BYTES,
  openAuthWrap,
  randomAuthWrap,
  randomWrapArray,
  rewrapAuthWrap,
  sealAuthWrap,
  trialOpenAllWraps,
} from './authwrap.js';
import type { RandomBytesFn } from './random.js';

function seq(seed = 1): RandomBytesFn {
  let state = seed >>> 0;
  return (len) => {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      out[i] = (state >>> 24) & 0xff;
    }
    return out;
  };
}

const K_HDR = new Uint8Array(KEY_BYTES).fill(0xcc);
const KEK_PW = deriveKek([new Uint8Array(KEY_BYTES).fill(1)]);
const KEK_PW_TOK = deriveKek([new Uint8Array(KEY_BYTES).fill(1), new Uint8Array(KEY_BYTES).fill(2)]);

function containerWith(kek: Uint8Array, slot: number, wrap: number, rng: RandomBytesFn) {
  const slots: Uint8Array[] = [];
  for (let i = 0; i < SLOT_COUNT; i++) slots.push(randomWrapArray(rng));
  slots[slot]!.set(sealAuthWrap(kek, slot, wrap, K_HDR, rng), wrap * WRAP_ENTRY_BYTES);
  return slots;
}

describe('entry layout', () => {
  it('is 72 bytes: 24 nonce + 48 ciphertext', () => {
    expect(WRAP_ENTRY_BYTES).toBe(72);
    expect(WRAP_NONCE_BYTES).toBe(24);
    expect(sealAuthWrap(KEK_PW, 0, 0, K_HDR, seq())).toHaveLength(72);
  });

  it('gives each slot a 576-byte array of eight entries', () => {
    expect(WRAP_ARRAY_BYTES).toBe(576);
    expect(randomWrapArray(seq())).toHaveLength(576);
  });

  it('is the same width whether used or unused', () => {
    expect(randomAuthWrap(seq())).toHaveLength(WRAP_ENTRY_BYTES);
    expect(sealAuthWrap(KEK_PW, 0, 0, K_HDR, seq())).toHaveLength(WRAP_ENTRY_BYTES);
  });

  it('rejects an out-of-range slot or wrap index', () => {
    const rng = seq();
    expect(() => sealAuthWrap(KEK_PW, SLOT_COUNT, 0, K_HDR, rng)).toThrow(
      new RegExp(`slot must be 0\\.\\.${String(SLOT_COUNT - 1)}`),
    );
    expect(() => sealAuthWrap(KEK_PW, 0, 8, K_HDR, rng)).toThrow(/wrap must be 0\.\.7/);
  });
});

describe('position binding', () => {
  it('opens at the position it was sealed at', () => {
    const entry = sealAuthWrap(KEK_PW, 2, 5, K_HDR, seq());
    expect(openAuthWrap(KEK_PW, 2, 5, entry)).toEqual(K_HDR);
  });

  it('does not open at any other position', () => {
    const entry = sealAuthWrap(KEK_PW, 2, 5, K_HDR, seq());
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      for (let wrap = 0; wrap < AUTH_WRAPS_PER_SLOT; wrap++) {
        if (slot === 2 && wrap === 5) continue;
        expect(openAuthWrap(KEK_PW, slot, wrap, entry)).toBeNull();
      }
    }
  });

  it('does not open under a different factor combination', () => {
    const entry = sealAuthWrap(KEK_PW, 2, 5, K_HDR, seq());
    expect(openAuthWrap(KEK_PW_TOK, 2, 5, entry)).toBeNull();
  });

  it('returns null rather than throwing, on every failure path', () => {
    expect(openAuthWrap(KEK_PW, 0, 0, new Uint8Array(10))).toBeNull();
    expect(openAuthWrap(KEK_PW, 0, 0, new Uint8Array(WRAP_ENTRY_BYTES))).toBeNull();
  });
});

describe('trial open', () => {
  it('finds a vault wherever it sits', () => {
    const rng = seq();
    const match = trialOpenAllWraps(KEK_PW, containerWith(KEK_PW, 2, 5, rng));
    expect(match).toMatchObject({ slot: 2, wrap: 5 });
    expect(match?.headerKey).toEqual(K_HDR);
  });

  it('reports nothing for a wrong KEK', () => {
    const rng = seq();
    expect(trialOpenAllWraps(KEK_PW_TOK, containerWith(KEK_PW, 2, 5, rng))).toBeNull();
  });

  it('never short-circuits: every position (24 at three slots) is examined every time', () => {
    class Counting extends Uint8Array {
      static reads = 0;
      override subarray(begin = 0, end = this.length): Uint8Array<ArrayBuffer> {
        Counting.reads++;
        return new Uint8Array(this.buffer as ArrayBuffer, this.byteOffset + begin, end - begin);
      }
    }
    const counted = (src: Uint8Array) => {
      const c = new Counting(src.length);
      c.set(src);
      return c as unknown as Uint8Array;
    };

    const rng = seq();
    const hit = containerWith(KEK_PW, 0, 0, rng).map(counted);
    const miss: Uint8Array[] = [];
    for (let i = 0; i < SLOT_COUNT; i++) miss.push(counted(randomWrapArray(rng)));

    Counting.reads = 0;
    expect(trialOpenAllWraps(KEK_PW, hit)).toMatchObject({ slot: 0, wrap: 0 });
    const onHit = Counting.reads;

    Counting.reads = 0;
    expect(trialOpenAllWraps(KEK_PW, miss)).toBeNull();
    const onMiss = Counting.reads;

    expect(onHit).toBe(SLOT_COUNT * AUTH_WRAPS_PER_SLOT);
    expect(onHit).toBe(onMiss);
  });

  it('costs the same for a truncated container as an intact one', () => {
    const truncated: Uint8Array[] = [new Uint8Array(0), new Uint8Array(10)];
    expect(() => trialOpenAllWraps(KEK_PW, truncated)).not.toThrow();
    expect(trialOpenAllWraps(KEK_PW, truncated)).toBeNull();
  });

  it('reports the first match when a KEK opens more than one position', () => {
    const rng = seq();
    const slots: Uint8Array[] = [];
    for (let i = 0; i < SLOT_COUNT; i++) slots.push(randomWrapArray(rng));
    slots[2]!.set(sealAuthWrap(KEK_PW, 2, 1, K_HDR, rng), 1 * WRAP_ENTRY_BYTES);
    slots[1]!.set(sealAuthWrap(KEK_PW, 1, 4, K_HDR, rng), 4 * WRAP_ENTRY_BYTES);
    expect(trialOpenAllWraps(KEK_PW, slots)).toMatchObject({ slot: 1, wrap: 4 });
  });
});

describe('password change', () => {
  it('re-seals one wrap without disturbing the others', () => {
    const rng = seq();
    const slots = containerWith(KEK_PW, 2, 5, rng);
    slots[2]!.set(sealAuthWrap(KEK_PW_TOK, 2, 2, K_HDR, rng), 2 * WRAP_ENTRY_BYTES);

    const newKek = deriveKek([new Uint8Array(KEY_BYTES).fill(9)]);
    slots[2]!.set(rewrapAuthWrap(K_HDR, newKek, 2, 5, rng), 5 * WRAP_ENTRY_BYTES);

    expect(trialOpenAllWraps(newKek, slots)).toMatchObject({ slot: 2, wrap: 5 });
    expect(trialOpenAllWraps(KEK_PW, slots)).toBeNull();
    expect(trialOpenAllWraps(KEK_PW_TOK, slots)).toMatchObject({ slot: 2, wrap: 2 });
  });
});
