/** nonce (24) ‖ AEAD(K, nonce, K_hdr) (48). Unused wraps are random bytes. */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

import { AUTH_WRAPS_PER_SLOT, SLOT_COUNT } from '../format.js';
import { KEY_BYTES } from './argon2.js';
import { deriveAuthWrapKey } from './hkdf.js';
import { checkedRandomBytes, type RandomBytesFn } from './random.js';

export const WRAP_NONCE_BYTES = 24;

export const WRAP_CIPHERTEXT_BYTES = 48;

export const WRAP_ENTRY_BYTES = WRAP_NONCE_BYTES + WRAP_CIPHERTEXT_BYTES;

export const WRAP_ARRAY_BYTES = WRAP_ENTRY_BYTES * AUTH_WRAPS_PER_SLOT;

function requireIndex(name: string, value: number, limit: number): void {
  if (!Number.isInteger(value) || value < 0 || value >= limit) {
    throw new RangeError(`${name} must be 0..${String(limit - 1)}, got ${String(value)}`);
  }
}

export function sealAuthWrap(
  kek: Uint8Array,
  slot: number,
  wrap: number,
  headerKey: Uint8Array,
  randomBytes: RandomBytesFn,
): Uint8Array {
  requireIndex('slot', slot, SLOT_COUNT);
  requireIndex('wrap', wrap, AUTH_WRAPS_PER_SLOT);
  if (headerKey.length !== KEY_BYTES) {
    throw new Error(`K_hdr must be ${String(KEY_BYTES)} bytes, got ${String(headerKey.length)}`);
  }

  const nonce = checkedRandomBytes(randomBytes, WRAP_NONCE_BYTES);
  const key = deriveAuthWrapKey(kek, slot, wrap);
  const ciphertext = xchacha20poly1305(key, nonce).encrypt(headerKey);

  const entry = new Uint8Array(WRAP_ENTRY_BYTES);
  entry.set(nonce, 0);
  entry.set(ciphertext, WRAP_NONCE_BYTES);
  return entry;
}

export function randomAuthWrap(randomBytes: RandomBytesFn): Uint8Array {
  return checkedRandomBytes(randomBytes, WRAP_ENTRY_BYTES);
}

export function randomWrapArray(randomBytes: RandomBytesFn): Uint8Array {
  const array = new Uint8Array(WRAP_ARRAY_BYTES);
  for (let wrap = 0; wrap < AUTH_WRAPS_PER_SLOT; wrap++) {
    array.set(randomAuthWrap(randomBytes), wrap * WRAP_ENTRY_BYTES);
  }
  return array;
}

export function openAuthWrap(
  kek: Uint8Array,
  slot: number,
  wrap: number,
  entry: Uint8Array,
): Uint8Array | null {
  if (entry.length !== WRAP_ENTRY_BYTES) return null;
  const nonce = entry.subarray(0, WRAP_NONCE_BYTES);
  const ciphertext = entry.subarray(WRAP_NONCE_BYTES);
  const key = deriveAuthWrapKey(kek, slot, wrap);
  try {
    const headerKey = xchacha20poly1305(key, nonce).decrypt(ciphertext);
    return headerKey.length === KEY_BYTES ? headerKey : null;
  } catch {
    return null;
  }
}

export interface WrapMatch {
  readonly slot: number;
  readonly wrap: number;
  readonly headerKey: Uint8Array;
}

/** Constant work: never return early. */
export function trialOpenAllWraps(
  kek: Uint8Array,
  slots: readonly Uint8Array[],
): WrapMatch | null {
  let matched: WrapMatch | null = null;

  for (let slot = 0; slot < SLOT_COUNT; slot++) {
    const array = slots[slot];
    for (let wrap = 0; wrap < AUTH_WRAPS_PER_SLOT; wrap++) {
      const start = wrap * WRAP_ENTRY_BYTES;
      const entry =
        array && array.length >= start + WRAP_ENTRY_BYTES
          ? array.subarray(start, start + WRAP_ENTRY_BYTES)
          : new Uint8Array(WRAP_ENTRY_BYTES);

      const headerKey = openAuthWrap(kek, slot, wrap, entry);
      if (headerKey !== null && matched === null) {
        matched = { slot, wrap, headerKey };
      }
    }
  }

  return matched;
}

export function rewrapAuthWrap(
  headerKey: Uint8Array,
  newKek: Uint8Array,
  slot: number,
  wrap: number,
  randomBytes: RandomBytesFn,
): Uint8Array {
  return sealAuthWrap(newKek, slot, wrap, headerKey, randomBytes);
}
