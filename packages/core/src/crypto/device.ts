/** The seed must be random per device. */
import { ed25519, x25519 } from '@noble/curves/ed25519.js';

import { KEY_BYTES } from './argon2.js';
import { ascii } from './bytes.js';
import { hkdfSha512 } from './hkdf.js';
import { checkedRandomBytes, type RandomBytesFn } from './random.js';

export const DEVICE_SEED_BYTES = KEY_BYTES;

export const PUBLIC_KEY_BYTES = 32;

export const SIGNATURE_BYTES = 64;

export const DEVICE_LABELS = Object.freeze({
  agreement: 'wrenmi/device/x25519/v1',
  signing: 'wrenmi/device/ed25519/v1',
} as const);

export interface Keypair {
  readonly privateKey: Uint8Array;
  readonly publicKey: Uint8Array;
}

export interface DeviceKeys {
  readonly agreement: Keypair;
  readonly signing: Keypair;
}

export function generateDeviceSeed(randomBytes: RandomBytesFn): Uint8Array {
  return checkedRandomBytes(randomBytes, DEVICE_SEED_BYTES);
}

export function deriveDeviceKeys(seed: Uint8Array): DeviceKeys {
  if (seed.length !== DEVICE_SEED_BYTES) {
    throw new Error(
      `device seed must be ${String(DEVICE_SEED_BYTES)} bytes, got ${String(seed.length)}`,
    );
  }

  const agreementPrivate = hkdfSha512(seed, ascii(DEVICE_LABELS.agreement), 32);
  const signingPrivate = hkdfSha512(seed, ascii(DEVICE_LABELS.signing), 32);

  return {
    agreement: {
      privateKey: agreementPrivate,
      publicKey: x25519.getPublicKey(agreementPrivate),
    },
    signing: {
      privateKey: signingPrivate,
      publicKey: ed25519.getPublicKey(signingPrivate),
    },
  };
}

export function signWithDevice(keys: DeviceKeys, message: Uint8Array): Uint8Array {
  return ed25519.sign(message, keys.signing.privateKey);
}

export function verifyDeviceSignature(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  if (publicKey.length !== PUBLIC_KEY_BYTES || signature.length !== SIGNATURE_BYTES) return false;
  try {
    return ed25519.verify(signature, message, publicKey);
  } catch {
    return false;
  }
}

/** Pass the result through HKDF before using it as a key. */
export function deviceSharedSecret(privateKey: Uint8Array, peerPublicKey: Uint8Array): Uint8Array {
  return x25519.getSharedSecret(privateKey, peerPublicKey);
}
