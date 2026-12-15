import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

import { KEY_BYTES } from './argon2.js';
import { ascii } from './bytes.js';
import { checkedRandomBytes, type RandomBytesFn } from './random.js';

export const WRAPPED_MK_BYTES = KEY_BYTES + 16;

export const MK_NONCE_BYTES = 24;

const MK_AAD = ascii('wrenmi/mk/v1');

export interface SlotKeys {
  readonly masterKey: Uint8Array;
  readonly headerKey: Uint8Array;
}

export function generateSlotKeys(randomBytes: RandomBytesFn): SlotKeys {
  return {
    masterKey: checkedRandomBytes(randomBytes, KEY_BYTES),
    headerKey: checkedRandomBytes(randomBytes, KEY_BYTES),
  };
}

export function wrapMasterKey(
  headerKey: Uint8Array,
  masterKey: Uint8Array,
  randomBytes: RandomBytesFn,
): Uint8Array {
  if (headerKey.length !== KEY_BYTES) {
    throw new Error(`K_hdr must be ${String(KEY_BYTES)} bytes, got ${String(headerKey.length)}`);
  }
  if (masterKey.length !== KEY_BYTES) {
    throw new Error(`MK must be ${String(KEY_BYTES)} bytes, got ${String(masterKey.length)}`);
  }
  const nonce = checkedRandomBytes(randomBytes, MK_NONCE_BYTES);
  const sealed = xchacha20poly1305(headerKey, nonce, MK_AAD).encrypt(masterKey);

  const out = new Uint8Array(MK_NONCE_BYTES + WRAPPED_MK_BYTES);
  out.set(nonce, 0);
  out.set(sealed, MK_NONCE_BYTES);
  return out;
}

export function unwrapMasterKey(headerKey: Uint8Array, wrapped: Uint8Array): Uint8Array | null {
  if (headerKey.length !== KEY_BYTES) return null;
  if (wrapped.length !== MK_NONCE_BYTES + WRAPPED_MK_BYTES) return null;
  try {
    const mk = xchacha20poly1305(
      headerKey,
      wrapped.subarray(0, MK_NONCE_BYTES),
      MK_AAD,
    ).decrypt(wrapped.subarray(MK_NONCE_BYTES));
    return mk.length === KEY_BYTES ? mk : null;
  } catch {
    return null;
  }
}

export function rotateMasterKey(
  randomBytes: RandomBytesFn,
  currentEpoch: number,
): { readonly masterKey: Uint8Array; readonly keyEpoch: number } {
  if (!Number.isInteger(currentEpoch) || currentEpoch < 0) {
    throw new RangeError(`key epoch must be a non-negative integer, got ${String(currentEpoch)}`);
  }
  if (currentEpoch >= 0xffff_ffff) {
    throw new RangeError('key epoch would overflow the u32 the record envelope carries');
  }
  return {
    masterKey: checkedRandomBytes(randomBytes, KEY_BYTES),
    keyEpoch: currentEpoch + 1,
  };
}
