import { sha512 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';

import { KEY_BYTES } from './argon2.js';
import { ascii, concatBytes, u16be } from './bytes.js';

/** Part of the container format. Do not change. */
export const HKDF_LABELS = Object.freeze({
  kek: 'wrenmi/kek/v1',
  authWrap: 'wrenmi/auth-wrap/v1',
  keyRecord: 'wrenmi/cred-id/v1',
  db: 'wrenmi/db/v1',
  record: 'wrenmi/record/v1',
  blob: 'wrenmi/blob/v1',
  sync: 'wrenmi/sync/v1',
  device: 'wrenmi/device/v1',
  region: 'wrenmi/region/v1',
} as const);

export type MasterKeyPurpose = 'db' | 'record' | 'blob' | 'sync' | 'device';

export function hkdfSha512(ikm: Uint8Array, info: Uint8Array, length = KEY_BYTES): Uint8Array {
  return hkdf(sha512, ikm, undefined, info, length);
}

/** Factor order is fixed: password, security key, recovery. */
export function deriveKek(factors: readonly Uint8Array[]): Uint8Array {
  if (factors.length === 0) {
    throw new Error('deriveKek requires at least one authentication factor');
  }
  return hkdfSha512(concatBytes(factors), ascii(HKDF_LABELS.kek));
}

export function deriveAuthWrapKey(kek: Uint8Array, slot: number, wrap: number): Uint8Array {
  const info = concatBytes([ascii(HKDF_LABELS.authWrap), u16be(slot), u16be(wrap)]);
  return hkdfSha512(kek, info);
}

export const REGION_KEY_BYTES = 64;

/** Two AES-256 keys for XEX. */
export function deriveRegionKeys(mk: Uint8Array): Uint8Array {
  if (mk.length !== KEY_BYTES) {
    throw new Error(`MK must be ${String(KEY_BYTES)} bytes, got ${String(mk.length)}`);
  }
  return hkdfSha512(mk, ascii(HKDF_LABELS.region), REGION_KEY_BYTES);
}

export function deriveFromMasterKey(mk: Uint8Array, purpose: MasterKeyPurpose): Uint8Array {
  if (mk.length !== KEY_BYTES) {
    throw new Error(`MK must be ${String(KEY_BYTES)} bytes, got ${String(mk.length)}`);
  }
  return hkdfSha512(mk, ascii(HKDF_LABELS[purpose]));
}
