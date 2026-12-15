/**
 * nonce (24) ‖ (mode ‖ rp_seed ‖ credential id ‖ random pad) XOR XChaCha20(K_mask, nonce) (128)
 *
 * mode: bit 7 = PIN used, bits 0–6 = credential id length. Unauthenticated on purpose.
 */
import { xchacha20 } from '@noble/ciphers/chacha.js';

import { ascii, concatBytes, u16be } from './bytes.js';
import { HKDF_LABELS, hkdfSha512 } from './hkdf.js';
import type { RandomBytesFn } from './random.js';

export const KEY_RECORD_NONCE_BYTES = 24;
export const KEY_RECORD_BODY_BYTES = 128;
export const KEY_RECORD_BYTES = KEY_RECORD_NONCE_BYTES + KEY_RECORD_BODY_BYTES;
export const KEY_RP_SEED_BYTES = 16;
export const MAX_CREDENTIAL_ID_BYTES = KEY_RECORD_BODY_BYTES - 1 - KEY_RP_SEED_BYTES;

const PIN_BIT = 0x80;
const LENGTH_MASK = 0x7f;

export interface KeyRecord {
  readonly credentialId: Uint8Array;
  readonly rpSeed: Uint8Array;
  readonly pinUsed: boolean;
}

export function deriveKeyRecordKey(kPw: Uint8Array, slot: number, block: number): Uint8Array {
  return hkdfSha512(kPw, concatBytes([ascii(HKDF_LABELS.keyRecord), u16be(slot), u16be(block)]));
}

export function sealKeyRecord(record: KeyRecord, key: Uint8Array, randomBytes: RandomBytesFn): Uint8Array {
  const { credentialId, rpSeed, pinUsed } = record;
  if (credentialId.length < 1 || credentialId.length > MAX_CREDENTIAL_ID_BYTES) {
    throw new RangeError(`credential id must be 1..${String(MAX_CREDENTIAL_ID_BYTES)} bytes`);
  }
  if (rpSeed.length !== KEY_RP_SEED_BYTES) throw new RangeError('rp seed must be 16 bytes');
  const nonce = randomBytes(KEY_RECORD_NONCE_BYTES);
  const body = randomBytes(KEY_RECORD_BODY_BYTES);
  body[0] = (pinUsed ? PIN_BIT : 0) | credentialId.length;
  body.set(rpSeed, 1);
  body.set(credentialId, 1 + KEY_RP_SEED_BYTES);
  const sealed = xchacha20(key, nonce, body);
  body.fill(0);
  return concatBytes([nonce, sealed]);
}

/** Must return a candidate for any input, random bytes included. */
export function openKeyRecord(bytes: Uint8Array, key: Uint8Array): KeyRecord {
  if (bytes.length !== KEY_RECORD_BYTES) throw new RangeError('a key record is 152 bytes');
  const body = xchacha20(key, bytes.subarray(0, KEY_RECORD_NONCE_BYTES), bytes.subarray(KEY_RECORD_NONCE_BYTES));
  const declared = body[0]! & LENGTH_MASK;
  const length = declared >= 1 && declared <= MAX_CREDENTIAL_ID_BYTES ? declared : MAX_CREDENTIAL_ID_BYTES;
  const record = {
    pinUsed: (body[0]! & PIN_BIT) !== 0,
    rpSeed: body.slice(1, 1 + KEY_RP_SEED_BYTES),
    credentialId: body.slice(1 + KEY_RP_SEED_BYTES, 1 + KEY_RP_SEED_BYTES + length),
  };
  body.fill(0);
  return record;
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

export function keyRecordRpId(rpSeed: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of rpSeed) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}
