import { KEY_BYTES, ascii, hkdfSha512, type RandomBytesFn } from '@wrenmi/core';
import { describe, expect, it } from 'vitest';

import { SLOT_META_BYTES } from './geometry.js';
import {
  CRED_ID_BYTES,
  CRED_ID_COUNT,
  DB_KEY_SALT_BYTES,
  SLOT_FLAGS,
  WITHDRAWN_FLAG_BITS,
  SLOT_HEADER_CIPHERTEXT_BYTES,
  SLOT_HEADER_NONCE_BYTES,
  SLOT_HEADER_NONCE_OFFSET,
  SLOT_HEADER_OFFSET,
  SLOT_HEADER_PLAINTEXT_BYTES,
  decodeSlotHeader,
  encodeSlotHeader,
  newSlotHeader,
  openSlotHeader,
  sealSlotHeader,
  type SlotHeader,
} from './slot-header.js';

const BLOCK = 8192;
function prf(label: string): RandomBytesFn {
  const seed = ascii(`wrenmi/test/${label}`);
  let counter = 0;
  return (len) => {
    const out = new Uint8Array(len);
    for (let off = 0; off < len; off += BLOCK) {
      const b = hkdfSha512(seed, ascii(`b/${String(counter++)}`), BLOCK);
      out.set(b.subarray(0, Math.min(BLOCK, len - off)), off);
    }
    return out;
  };
}

const K_HDR = new Uint8Array(KEY_BYTES).fill(0xcd);
const MK = new Uint8Array(KEY_BYTES).map((_, i) => i);

describe('layout', () => {
  it('fits the sealed header exactly into the slot metadata region', () => {
    expect(SLOT_HEADER_NONCE_OFFSET).toBe(576);
    expect(SLOT_HEADER_OFFSET).toBe(600);
    expect(SLOT_HEADER_CIPHERTEXT_BYTES).toBe(3496);
    expect(SLOT_HEADER_PLAINTEXT_BYTES).toBe(3480);
    expect(SLOT_HEADER_OFFSET + SLOT_HEADER_CIPHERTEXT_BYTES).toBe(SLOT_META_BYTES);
  });

  it('seals into the 3520 bytes that sit at slot offset 576', () => {
    const header = newSlotHeader(prf('a'), MK, 1_700_000_000_000);
    const block = sealSlotHeader(K_HDR, header, prf('n'));
    expect(block).toHaveLength(SLOT_HEADER_NONCE_BYTES + SLOT_HEADER_CIPHERTEXT_BYTES);
    expect(SLOT_HEADER_NONCE_OFFSET + block.length).toBe(SLOT_META_BYTES);
  });

  it('encodes to exactly the plaintext size', () => {
    expect(encodeSlotHeader(newSlotHeader(prf('a'), MK, 1))).toHaveLength(
      SLOT_HEADER_PLAINTEXT_BYTES,
    );
  });

  it('places key_epoch and pending_master_key ahead of the reserved tail', () => {
    const keyEpochAt = 86 + CRED_ID_BYTES * CRED_ID_COUNT;
    expect(keyEpochAt).toBe(1110);

    const pending = new Uint8Array(32).fill(0xab);
    const encoded = encodeSlotHeader({
      ...newSlotHeader(prf('a'), MK, 1),
      keyEpoch: 0x01020304,
      pendingMasterKey: pending,
    });
    expect(Array.from(encoded.subarray(keyEpochAt, keyEpochAt + 4))).toEqual([4, 3, 2, 1]);
    expect(encoded.subarray(keyEpochAt + 4, keyEpochAt + 36)).toEqual(pending);
  });

  it('carves the generation from the front of the reserved area, little-endian', () => {
    const encoded = encodeSlotHeader({ ...newSlotHeader(prf('a'), MK, 1), generation: 0x0102_0304 });
    const generationAt = 86 + CRED_ID_BYTES * CRED_ID_COUNT + 4 + 32;
    expect(generationAt).toBe(1146);
    expect(Array.from(encoded.subarray(generationAt, generationAt + 8))).toEqual([
      4, 3, 2, 1, 0, 0, 0, 0,
    ]);
  });

  it('reads a header written before generations as generation 0', () => {
    const encoded = encodeSlotHeader(newSlotHeader(prf('a'), MK, 1));
    expect(decodeSlotHeader(encoded)?.generation).toBe(0);
  });

  it('zero-fills the reserved tail, leaving room for a later field', () => {
    const encoded = encodeSlotHeader(newSlotHeader(prf('a'), MK, 1));
    const reservedFrom = 86 + CRED_ID_BYTES * CRED_ID_COUNT + 4 + 32 + 8;
    expect(encoded.subarray(reservedFrom).every((b) => b === 0)).toBe(true);
    expect(encoded.length - reservedFrom).toBe(2326);
  });
});

describe('round trip', () => {
  const header: SlotHeader = {
    version: 1,
    masterKey: MK,
    dbKeySalt: new Uint8Array(DB_KEY_SALT_BYTES).fill(7),
    dbSize: 1234567,
    walSize: 89012,
    flags: SLOT_FLAGS.syncEnabled,
    createdAt: 1_700_000_000_123,
    credIds: Array.from({ length: CRED_ID_COUNT }, (_, i) =>
      new Uint8Array(CRED_ID_BYTES).fill(i + 1),
    ),
    keyEpoch: 42,
    pendingMasterKey: new Uint8Array(32).fill(0x5a),
    generation: 7,
  };

  it('survives encode and decode', () => {
    expect(decodeSlotHeader(encodeSlotHeader(header))).toEqual(header);
  });

  it('survives seal and open', () => {
    expect(openSlotHeader(K_HDR, sealSlotHeader(K_HDR, header, prf('n')))).toEqual(header);
  });

  it('preserves sizes beyond 32 bits', () => {
    const big = { ...header, dbSize: 8_589_934_592, walSize: 4_294_967_296 };
    const back = openSlotHeader(K_HDR, sealSlotHeader(K_HDR, big, prf('n')));
    expect(back?.dbSize).toBe(8_589_934_592);
    expect(back?.walSize).toBe(4_294_967_296);
  });

  it('preserves every flag bit independently', () => {
    for (const flag of Object.values(SLOT_FLAGS)) {
      const back = decodeSlotHeader(encodeSlotHeader({ ...header, flags: flag }));
      expect(back?.flags).toBe(flag);
    }
  });
});

describe('failure is always null', () => {
  const sealed = sealSlotHeader(K_HDR, newSlotHeader(prf('a'), MK, 1), prf('n'));

  it('refuses the wrong K_hdr', () => {
    expect(openSlotHeader(new Uint8Array(KEY_BYTES).fill(1), sealed)).toBeNull();
  });

  it('refuses a tampered ciphertext', () => {
    const bad = new Uint8Array(sealed);
    bad[100] = bad[100]! ^ 0x01;
    expect(openSlotHeader(K_HDR, bad)).toBeNull();
  });

  it('refuses random bytes, which is what an unused slot holds', () => {
    expect(openSlotHeader(K_HDR, prf('fill')(sealed.length))).toBeNull();
  });

  it('refuses a truncated block', () => {
    expect(openSlotHeader(K_HDR, sealed.subarray(0, 30))).toBeNull();
    expect(openSlotHeader(K_HDR, new Uint8Array(0))).toBeNull();
  });

  it('refuses plaintext without the magic', () => {
    const encoded = encodeSlotHeader(newSlotHeader(prf('a'), MK, 1));
    encoded[0] = 0;
    expect(decodeSlotHeader(encoded)).toBeNull();
  });

  it('never throws, on any input', () => {
    for (const len of [0, 1, 24, 40, 3495, 3520, 5000]) {
      expect(() => openSlotHeader(K_HDR, new Uint8Array(len).fill(0xab))).not.toThrow();
    }
  });
});

describe('the SQLCipher salt must be independently random per slot', () => {
  it('draws a fresh salt for every new vault', () => {
    const rng = prf('salts');
    const salts = new Set<string>();
    for (let i = 0; i < 64; i++) {
      salts.add(newSlotHeader(rng, MK, 1).dbKeySalt.join(','));
    }
    expect(salts.size).toBe(64);
  });

  it('offers no way for a caller to supply one', () => {
    expect(newSlotHeader.length).toBeLessThanOrEqual(4);
    const header = newSlotHeader(prf('s'), MK, 1);
    expect(header.dbKeySalt).toHaveLength(DB_KEY_SALT_BYTES);
  });

  it('gives unused credential-ID slots random fill, not zeros', () => {
    const header = newSlotHeader(prf('c'), MK, 1);
    for (const id of header.credIds) {
      expect(id).toHaveLength(CRED_ID_BYTES);
      expect(id.every((b) => b === 0)).toBe(false);
    }
    expect(new Set(header.credIds.map((c) => c.join(','))).size).toBe(CRED_ID_COUNT);
  });
});

describe('guards', () => {
  it('rejects a master key or salt of the wrong width', () => {
    const base = newSlotHeader(prf('a'), MK, 1);
    expect(() => encodeSlotHeader({ ...base, masterKey: new Uint8Array(16) })).toThrow(/MK must be/);
    expect(() => encodeSlotHeader({ ...base, dbKeySalt: new Uint8Array(8) })).toThrow(
      /db_key_salt must be/,
    );
  });

  it('rejects a negative or unsafe size', () => {
    const base = newSlotHeader(prf('a'), MK, 1);
    expect(() => encodeSlotHeader({ ...base, dbSize: -1 })).toThrow(/non-negative/);
    expect(() => encodeSlotHeader({ ...base, walSize: 2 ** 63 })).toThrow(/safe integer/);
  });
});

describe('withdrawn role bits', () => {
  const base = newSlotHeader(prf('a'), MK, 1);

  it('never sets them at creation', () => {
    expect(newSlotHeader(prf('b'), MK, 1).flags & WITHDRAWN_FLAG_BITS).toBe(0);
    expect(newSlotHeader(prf('b'), MK, 1, SLOT_FLAGS.syncEnabled).flags & WITHDRAWN_FLAG_BITS).toBe(
      0,
    );
  });

  it('refuses to encode a header that sets them', () => {
    for (const bit of [0b01, 0b10, 0b11]) {
      expect(() => encodeSlotHeader({ ...base, flags: bit })).toThrow(/withdrawn/);
    }
  });

  function plant(bits: number): Uint8Array {
    const plaintext = encodeSlotHeader(base);
    const flagsAt = 74;
    plaintext[flagsAt] = (plaintext[flagsAt] ?? 0) | bits;
    return plaintext;
  }

  it('reads back nothing from a container that already had them set', () => {
    for (const bit of [0b01, 0b10, 0b11]) {
      expect(decodeSlotHeader(plant(bit))?.flags).toBe(base.flags);
      expect((decodeSlotHeader(plant(bit))?.flags ?? -1) & WITHDRAWN_FLAG_BITS).toBe(0);
    }
  });

  it('survives seal and open with them planted, and still reports nothing', () => {
    const sealed = sealSlotHeader(K_HDR, base, prf('n'));
    const opened = openSlotHeader(K_HDR, sealed);
    expect(opened).not.toBeNull();
    const reopened = decodeSlotHeader(plant(0b11));
    expect(reopened?.flags).toBe(opened?.flags);
  });

  it('clears them permanently the next time the header is resealed', () => {
    const revived = decodeSlotHeader(plant(0b11));
    expect(revived).not.toBeNull();
    const resealed = decodeSlotHeader(encodeSlotHeader(revived!));
    expect((resealed?.flags ?? -1) & WITHDRAWN_FLAG_BITS).toBe(0);
  });

  it('leaves the bits unavailable for reuse', () => {
    for (const flag of Object.values(SLOT_FLAGS)) {
      expect(flag & WITHDRAWN_FLAG_BITS).toBe(0);
    }
  });
});
