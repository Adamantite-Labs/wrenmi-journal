import { describe, expect, it } from 'vitest';

import { ascii } from './bytes.js';
import {
  DEVICE_LABELS,
  DEVICE_SEED_BYTES,
  PUBLIC_KEY_BYTES,
  SIGNATURE_BYTES,
  deriveDeviceKeys,
  deviceSharedSecret,
  generateDeviceSeed,
  signWithDevice,
  verifyDeviceSignature,
} from './device.js';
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

const SEED = new Uint8Array(DEVICE_SEED_BYTES).map((_, i) => (i * 11 + 5) & 0xff);

describe('derivation', () => {
  const keys = deriveDeviceKeys(SEED);

  it('yields both keypairs from one seed', () => {
    expect(keys.agreement.publicKey).toHaveLength(PUBLIC_KEY_BYTES);
    expect(keys.signing.publicKey).toHaveLength(PUBLIC_KEY_BYTES);
  });

  it('is deterministic, so a device rebuilds its identity from the keystore seed', () => {
    expect(deriveDeviceKeys(SEED).signing.publicKey).toEqual(keys.signing.publicKey);
    expect(deriveDeviceKeys(SEED).agreement.publicKey).toEqual(keys.agreement.publicKey);
  });

  it('domain-separates the two private keys', () => {
    expect([...keys.agreement.privateKey]).not.toEqual([...keys.signing.privateKey]);
    expect([...keys.agreement.privateKey]).not.toEqual([...SEED]);
    expect([...keys.signing.privateKey]).not.toEqual([...SEED]);
    expect(DEVICE_LABELS.agreement).not.toBe(DEVICE_LABELS.signing);
  });

  it('gives different devices different identities', () => {
    const rng = seq();
    const a = deriveDeviceKeys(generateDeviceSeed(rng));
    const b = deriveDeviceKeys(generateDeviceSeed(rng));
    expect([...a.signing.publicKey]).not.toEqual([...b.signing.publicKey]);
    expect([...a.agreement.publicKey]).not.toEqual([...b.agreement.publicKey]);
  });

  it('rejects a seed of the wrong width', () => {
    expect(() => deriveDeviceKeys(new Uint8Array(16))).toThrow(/must be 32 bytes/);
  });
});

describe('request signing', () => {
  const keys = deriveDeviceKeys(SEED);
  const message = ascii('GET /api/v1/oplog?since=42');

  it('signs and verifies', () => {
    const sig = signWithDevice(keys, message);
    expect(sig).toHaveLength(SIGNATURE_BYTES);
    expect(verifyDeviceSignature(keys.signing.publicKey, message, sig)).toBe(true);
  });

  it('rejects a signature over a different message', () => {
    const sig = signWithDevice(keys, message);
    expect(verifyDeviceSignature(keys.signing.publicKey, ascii('GET /api/v1/oplog?since=43'), sig)).toBe(
      false,
    );
  });

  it('rejects another device signature', () => {
    const other = deriveDeviceKeys(generateDeviceSeed(seq(7)));
    const sig = signWithDevice(other, message);
    expect(verifyDeviceSignature(keys.signing.publicKey, message, sig)).toBe(false);
  });

  it('rejects a tampered signature', () => {
    const sig = signWithDevice(keys, message);
    sig[0] = sig[0]! ^ 0x01;
    expect(verifyDeviceSignature(keys.signing.publicKey, message, sig)).toBe(false);
  });

  it('returns false rather than throwing on malformed input', () => {
    const sig = signWithDevice(keys, message);
    expect(verifyDeviceSignature(new Uint8Array(4), message, sig)).toBe(false);
    expect(verifyDeviceSignature(keys.signing.publicKey, message, new Uint8Array(4))).toBe(false);
  });
});

describe('agreement', () => {
  it('both sides compute the same secret', () => {
    const rng = seq();
    const a = deriveDeviceKeys(generateDeviceSeed(rng));
    const b = deriveDeviceKeys(generateDeviceSeed(rng));
    expect(deviceSharedSecret(a.agreement.privateKey, b.agreement.publicKey)).toEqual(
      deviceSharedSecret(b.agreement.privateKey, a.agreement.publicKey),
    );
  });

  it('a third device computes something different', () => {
    const rng = seq();
    const a = deriveDeviceKeys(generateDeviceSeed(rng));
    const b = deriveDeviceKeys(generateDeviceSeed(rng));
    const c = deriveDeviceKeys(generateDeviceSeed(rng));
    expect([...deviceSharedSecret(a.agreement.privateKey, b.agreement.publicKey)]).not.toEqual([
      ...deviceSharedSecret(a.agreement.privateKey, c.agreement.publicKey),
    ]);
  });
});
