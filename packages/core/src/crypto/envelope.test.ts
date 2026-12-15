import { describe, expect, it } from 'vitest';

import { ascii, readU32le } from './bytes.js';
import { KEY_BYTES } from './argon2.js';
import {
  ALGO_XCHACHA20_POLY1305,
  HEADER_BYTES,
  ID_BYTES,
  MAX_PAYLOAD_BYTES,
  NONCE_BYTES,
  PADDING_BUCKETS,
  bucketFor,
  envelopeKeyEpoch,
  openRecord,
  padPlaintext,
  recordAad,
  sealRecord,
  unpadPlaintext,
} from './envelope.js';
import type { RandomBytesFn } from './random.js';

const KEY = new Uint8Array(KEY_BYTES).fill(42);
const VAULT = new Uint8Array(ID_BYTES).fill(1);
const DOC = new Uint8Array(ID_BYTES).fill(2);
const CTX = { vaultId: VAULT, docId: DOC, keyEpoch: 0 };

const seeded = (fill: number): RandomBytesFn => (n) => new Uint8Array(n).fill(fill);

describe('header layout', () => {
  const env = sealRecord(KEY, { ...CTX, keyEpoch: 0x01020304 }, ascii('hello'), seeded(9));

  it('starts with the WJR1 magic', () => {
    expect([...env.subarray(0, 4)]).toEqual([...ascii('WJR1')]);
  });

  it('declares the algorithm at offset 4', () => {
    expect(env[4]).toBe(ALGO_XCHACHA20_POLY1305);
  });

  it('stores key_epoch as little-endian u32 at offset 5', () => {
    expect(readU32le(env, 5)).toBe(0x01020304);
    expect([...env.subarray(5, 9)]).toEqual([0x04, 0x03, 0x02, 0x01]);
    expect(envelopeKeyEpoch(env)).toBe(0x01020304);
  });

  it('carries the nonce at offset 9 and the ciphertext after byte 33', () => {
    expect(env.subarray(9, 9 + NONCE_BYTES)).toHaveLength(NONCE_BYTES);
    expect(HEADER_BYTES).toBe(33);
    expect(env.length).toBe(HEADER_BYTES + 256 + 16);
  });
});

describe('padding', () => {
  it('pads to the documented bucket set', () => {
    expect([...PADDING_BUCKETS]).toEqual([256, 1024, 4096, 16384, 65536, 262144, 1048576]);
  });

  it.each(PADDING_BUCKETS.map((b) => [b] as const))('rounds up into bucket %i', (bucket) => {
    expect(bucketFor(bucket)).toBe(bucket);
    expect(bucketFor(bucket - 1)).toBe(bucket);
  });

  it('hides the exact length within a bucket', () => {
    const a = sealRecord(KEY, CTX, new Uint8Array(10), seeded(1));
    const b = sealRecord(KEY, CTX, new Uint8Array(200), seeded(1));
    expect(a.length).toBe(b.length);
  });

  it('still reveals which bucket', () => {
    const small = sealRecord(KEY, CTX, new Uint8Array(10), seeded(1));
    const large = sealRecord(KEY, CTX, new Uint8Array(5000), seeded(1));
    expect(large.length).toBeGreaterThan(small.length);
  });

  it('round-trips through pad and unpad', () => {
    const plaintext = ascii('the quick brown fox');
    expect([...unpadPlaintext(padPlaintext(plaintext))]).toEqual([...plaintext]);
  });

  it('round-trips an empty payload', () => {
    expect(unpadPlaintext(padPlaintext(new Uint8Array(0)))).toHaveLength(0);
  });

  it('rejects a payload that belongs on the attachment path', () => {
    expect(() => padPlaintext(new Uint8Array(MAX_PAYLOAD_BYTES + 1))).toThrow(/attachment path/);
  });

  it('rejects a declared length longer than the buffer', () => {
    const forged = new Uint8Array(256);
    forged.set([0xff, 0xff, 0x00, 0x00], 0);
    expect(() => unpadPlaintext(forged)).toThrow(/exceeds the/);
  });

  it('rejects data hidden in the padding', () => {
    const padded = padPlaintext(ascii('hi'));
    padded[100] = 0x41;
    expect(() => unpadPlaintext(padded)).toThrow(/non-zero padding/);
  });
});

describe('AAD binding', () => {
  it('binds magic, algo, key_epoch, vault_id and doc_id', () => {
    expect(recordAad(CTX)).toHaveLength(4 + 1 + 4 + ID_BYTES + ID_BYTES);
  });

  it('round-trips with the right context', () => {
    const env = sealRecord(KEY, CTX, ascii('secret'), seeded(3));
    expect([...openRecord(KEY, { vaultId: VAULT, docId: DOC }, env)]).toEqual([...ascii('secret')]);
  });

  it('refuses a ciphertext relocated to another document', () => {
    const env = sealRecord(KEY, CTX, ascii('secret'), seeded(3));
    const otherDoc = new Uint8Array(ID_BYTES).fill(7);
    expect(() => openRecord(KEY, { vaultId: VAULT, docId: otherDoc }, env)).toThrow();
  });

  it('refuses a ciphertext relocated to another vault', () => {
    const env = sealRecord(KEY, CTX, ascii('secret'), seeded(3));
    const otherVault = new Uint8Array(ID_BYTES).fill(8);
    expect(() => openRecord(KEY, { vaultId: otherVault, docId: DOC }, env)).toThrow();
  });

  it('refuses a forged key_epoch', () => {
    const env = sealRecord(KEY, CTX, ascii('secret'), seeded(3));
    env[5] = env[5]! ^ 0xff;
    expect(() => openRecord(KEY, { vaultId: VAULT, docId: DOC }, env)).toThrow();
  });

  it('refuses the wrong key', () => {
    const env = sealRecord(KEY, CTX, ascii('secret'), seeded(3));
    const wrong = new Uint8Array(KEY_BYTES).fill(43);
    expect(() => openRecord(wrong, { vaultId: VAULT, docId: DOC }, env)).toThrow();
  });

  it('refuses a flipped ciphertext bit', () => {
    const env = sealRecord(KEY, CTX, ascii('secret'), seeded(3));
    env[env.length - 1] = env[env.length - 1]! ^ 0x01;
    expect(() => openRecord(KEY, { vaultId: VAULT, docId: DOC }, env)).toThrow();
  });
});

describe('malformed input', () => {
  it('rejects foreign bytes by magic before doing any crypto', () => {
    const junk = new Uint8Array(HEADER_BYTES + 16).fill(0xaa);
    expect(() => openRecord(KEY, { vaultId: VAULT, docId: DOC }, junk)).toThrow(/bad magic/);
  });

  it('rejects an unknown algorithm', () => {
    const env = sealRecord(KEY, CTX, ascii('x'), seeded(3));
    env[4] = 99;
    expect(() => openRecord(KEY, { vaultId: VAULT, docId: DOC }, env)).toThrow(/unsupported/);
  });

  it('rejects a truncated envelope', () => {
    const env = sealRecord(KEY, CTX, ascii('x'), seeded(3));
    expect(() => openRecord(KEY, { vaultId: VAULT, docId: DOC }, env.subarray(0, 20))).toThrow(
      /too short/,
    );
  });

  it('rejects an identifier of the wrong width', () => {
    expect(() => recordAad({ ...CTX, docId: new Uint8Array(8) })).toThrow(/docId must be 16/);
  });

  it('rejects an RNG that returns a short nonce', () => {
    const bad: RandomBytesFn = () => new Uint8Array(4);
    expect(() => sealRecord(KEY, CTX, ascii('x'), bad)).toThrow(/expected 24/);
  });
});

describe('nonce handling', () => {
  it('uses a fresh nonce per record, so identical plaintexts differ', () => {
    let n = 0;
    const counter: RandomBytesFn = (len) => new Uint8Array(len).fill(n++);
    const a = sealRecord(KEY, CTX, ascii('same'), counter);
    const b = sealRecord(KEY, CTX, ascii('same'), counter);
    expect([...a]).not.toEqual([...b]);
  });
});
