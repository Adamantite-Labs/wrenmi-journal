import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';

import { KEY_BYTES } from './argon2.js';
import { ascii } from './bytes.js';
import {
  HKDF_LABELS,
  REGION_KEY_BYTES,
  deriveAuthWrapKey,
  deriveFromMasterKey,
  deriveKek,
  deriveRegionKeys,
  hkdfSha512,
  type MasterKeyPurpose,
} from './hkdf.js';

const MK = new Uint8Array(KEY_BYTES).map((_, i) => i);
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

function rfc5869(ikm: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  const prk = hmac(sha512, new Uint8Array(sha512.outputLen), ikm);
  const out = new Uint8Array(length);
  let t = new Uint8Array(0);
  for (let i = 0, off = 0; off < length; i++) {
    const input = new Uint8Array(t.length + info.length + 1);
    input.set(t, 0);
    input.set(info, t.length);
    input[input.length - 1] = i + 1;
    t = hmac(sha512, prk, input);
    out.set(t.subarray(0, Math.min(t.length, length - off)), off);
    off += t.length;
  }
  return out;
}

describe('hkdfSha512', () => {
  it('matches an independent RFC 5869 implementation', () => {
    const info = ascii('wrenmi/test');
    expect(hex(hkdfSha512(MK, info))).toBe(hex(rfc5869(MK, info, KEY_BYTES)));
  });

  it('matches at a non-default length spanning several HMAC blocks', () => {
    const info = ascii('wrenmi/test');
    expect(hex(hkdfSha512(MK, info, 200))).toBe(hex(rfc5869(MK, info, 200)));
  });

  it('defaults to the hierarchy key width', () => {
    expect(hkdfSha512(MK, ascii('x'))).toHaveLength(KEY_BYTES);
  });
});

describe('domain separation', () => {
  const purposes: MasterKeyPurpose[] = ['db', 'record', 'blob', 'sync', 'device'];

  it('derives a different key for every purpose', () => {
    const seen = new Map<string, MasterKeyPurpose>();
    for (const purpose of purposes) {
      const key = hex(deriveFromMasterKey(MK, purpose));
      expect(seen.has(key)).toBe(false);
      seen.set(key, purpose);
    }
    expect(seen.size).toBe(purposes.length);
  });

  it('is deterministic', () => {
    expect(hex(deriveFromMasterKey(MK, 'db'))).toBe(hex(deriveFromMasterKey(MK, 'db')));
  });

  it('changes completely when MK changes', () => {
    const other = new Uint8Array(KEY_BYTES).fill(9);
    expect(hex(deriveFromMasterKey(MK, 'db'))).not.toBe(hex(deriveFromMasterKey(other, 'db')));
  });

  it('rejects a master key of the wrong width', () => {
    expect(() => deriveFromMasterKey(new Uint8Array(16), 'db')).toThrow(/must be 32 bytes/);
  });

  it('uses the exact labels', () => {
    expect(HKDF_LABELS).toEqual({
      kek: 'wrenmi/kek/v1',
      authWrap: 'wrenmi/auth-wrap/v1',
      keyRecord: 'wrenmi/cred-id/v1',
      db: 'wrenmi/db/v1',
      record: 'wrenmi/record/v1',
      blob: 'wrenmi/blob/v1',
      sync: 'wrenmi/sync/v1',
      region: 'wrenmi/region/v1',
      device: 'wrenmi/device/v1',
    });
  });
});

describe('deriveRegionKeys', () => {
  const mk = new Uint8Array(KEY_BYTES).fill(9);

  it('returns two AES-256 keys, not one', () => {
    expect(deriveRegionKeys(mk)).toHaveLength(REGION_KEY_BYTES);
    expect(REGION_KEY_BYTES).toBe(64);
  });

  it('gives the two halves different values', () => {
    const keys = deriveRegionKeys(mk);
    expect(Buffer.from(keys.subarray(0, 32))).not.toEqual(Buffer.from(keys.subarray(32)));
  });

  it('is deterministic, or every container written stops opening', () => {
    expect(deriveRegionKeys(mk)).toEqual(deriveRegionKeys(mk));
  });

  it('is separated from every other key derived from the same MK', () => {
    const region = Buffer.from(deriveRegionKeys(mk).subarray(0, KEY_BYTES));
    for (const purpose of ['db', 'record', 'blob', 'sync', 'device'] as const) {
      expect(region, purpose).not.toEqual(Buffer.from(deriveFromMasterKey(mk, purpose)));
    }
  });

  it('refuses a master key of the wrong length', () => {
    expect(() => deriveRegionKeys(new Uint8Array(16))).toThrow(/32 bytes/);
  });
});

describe('deriveKek', () => {
  const kPw = new Uint8Array(KEY_BYTES).fill(1);
  const kTok = new Uint8Array(KEY_BYTES).fill(2);

  it('distinguishes factor combinations', () => {
    expect(hex(deriveKek([kPw]))).not.toBe(hex(deriveKek([kPw, kTok])));
  });

  it('is order-sensitive', () => {
    expect(hex(deriveKek([kPw, kTok]))).not.toBe(hex(deriveKek([kTok, kPw])));
  });

  it('refuses to derive from no factors at all', () => {
    expect(() => deriveKek([])).toThrow(/at least one/);
  });
});

describe('deriveAuthWrapKey', () => {
  const kek = new Uint8Array(KEY_BYTES).fill(3);

  it('binds both slot and wrap index', () => {
    const keys = new Set<string>();
    for (let slot = 0; slot < 8; slot++) {
      for (let wrap = 0; wrap < 8; wrap++) {
        keys.add(hex(deriveAuthWrapKey(kek, slot, wrap)));
      }
    }
    expect(keys.size).toBe(64);
  });

  it('does not confuse the slot and wrap indices', () => {
    expect(hex(deriveAuthWrapKey(kek, 2, 5))).not.toBe(hex(deriveAuthWrapKey(kek, 5, 2)));
  });

  it('rejects an index outside u16', () => {
    expect(() => deriveAuthWrapKey(kek, 0x10000, 0)).toThrow(/out of range/);
    expect(() => deriveAuthWrapKey(kek, 0, -1)).toThrow(/out of range/);
  });
});
