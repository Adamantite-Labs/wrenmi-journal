import { describe, expect, it } from 'vitest';

import {
  KEY_RECORD_BYTES,
  MAX_CREDENTIAL_ID_BYTES,
  deriveKeyRecordKey,
  keyRecordRpId,
  openKeyRecord,
  sealKeyRecord,
} from './key-record.js';

const random = (n: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(n));
const kPw = new Uint8Array(32).fill(5);
const record = { credentialId: random(96), rpSeed: random(16), pinUsed: true };

describe('a security key record', () => {
  it('opens to what was sealed, under the same password key and position', () => {
    const key = deriveKeyRecordKey(kPw, 1, 2);
    const sealed = sealKeyRecord(record, key, random);
    expect(sealed).toHaveLength(KEY_RECORD_BYTES);
    const opened = openKeyRecord(sealed, key);
    expect(opened.pinUsed).toBe(true);
    expect([...opened.rpSeed]).toEqual([...record.rpSeed]);
    expect([...opened.credentialId]).toEqual([...record.credentialId]);
  });

  it('is bound to its slot and block', () => {
    const sealed = sealKeyRecord(record, deriveKeyRecordKey(kPw, 1, 2), random);
    for (const [slot, block] of [[1, 3], [2, 2], [0, 2]] as const) {
      const opened = openKeyRecord(sealed, deriveKeyRecordKey(kPw, slot, block));
      expect([...opened.credentialId]).not.toEqual([...record.credentialId]);
    }
  });

  it('gives a candidate for random fill too, so an empty container is asked as much as a full one', () => {
    for (let i = 0; i < 50; i++) {
      const opened = openKeyRecord(random(KEY_RECORD_BYTES), deriveKeyRecordKey(kPw, 0, 0));
      expect(opened.credentialId.length).toBeGreaterThanOrEqual(1);
      expect(opened.credentialId.length).toBeLessThanOrEqual(MAX_CREDENTIAL_ID_BYTES);
      expect(opened.rpSeed).toHaveLength(16);
    }
  });

  it('shares no bytes between two seals of the same record', () => {
    const key = deriveKeyRecordKey(kPw, 0, 0);
    const a = sealKeyRecord(record, key, random);
    const b = sealKeyRecord(record, key, random);
    const same = a.filter((byte, i) => byte === b[i]).length;
    expect(same).toBeLessThan(10);
  });

  it('refuses a credential id the record cannot hold', () => {
    const key = deriveKeyRecordKey(kPw, 0, 0);
    expect(() => sealKeyRecord({ ...record, credentialId: random(MAX_CREDENTIAL_ID_BYTES + 1) }, key, random)).toThrow(RangeError);
  });

  it('names the relying party from its seed, in 26 base32 letters', () => {
    expect(keyRecordRpId(new Uint8Array(16))).toBe('a'.repeat(26));
    expect(keyRecordRpId(record.rpSeed)).toMatch(/^[a-z2-7]{26}$/);
  });
});
