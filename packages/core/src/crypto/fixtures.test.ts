import { describe, expect, it } from 'vitest';

import fixtures from '../../fixtures/crypto-vectors.json' with { type: 'json' };
import { FORMAT_VERSION } from '../index.js';
import { ascii } from './bytes.js';
import { sealAuthWrap } from './authwrap.js';
import { deriveDeviceKeys, signWithDevice } from './device.js';
import { deriveAuthWrapKey, deriveFromMasterKey, deriveKek, type MasterKeyPurpose } from './hkdf.js';
import { recoveryKeyToWords } from './recovery.js';
import { sealRecord } from './envelope.js';

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (s: string) => {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
};

describe('committed vectors still reproduce', () => {
  it('targets the format version this build implements', () => {
    expect(fixtures.formatVersion).toBe(FORMAT_VERSION);
  });

  it('reproduces the key hierarchy', () => {
    const mk = fromHex(fixtures.hkdf.masterKey);
    for (const [purpose, expected] of Object.entries(fixtures.hkdf.derived)) {
      expect(hex(deriveFromMasterKey(mk, purpose as MasterKeyPurpose))).toBe(expected);
    }
  });

  it('reproduces KEK derivation from one and two factors', () => {
    const f1 = fromHex(fixtures.hkdf.kekFromOneFactor);
    const input = fromHex(fixtures.authWrap.kek);
    expect(hex(deriveKek([input]))).toBe(hex(f1));
    expect(hex(deriveKek([input, new Uint8Array(32).fill(0x66)]))).toBe(
      fixtures.hkdf.kekFromTwoFactors,
    );
  });

  it('reproduces auth-wrap key derivation at every recorded position', () => {
    const kek = fromHex(fixtures.authWrap.kek);
    for (const c of fixtures.hkdf.authWrapKeys) {
      expect(hex(deriveAuthWrapKey(kek, c.slot, c.wrap))).toBe(c.key);
    }
  });

  it('reproduces every record envelope byte-for-byte', () => {
    const key = fromHex(fixtures.envelope.recordKey);
    const vaultId = fromHex(fixtures.envelope.vaultId);
    const docId = fromHex(fixtures.envelope.docId);
    const nonce = fromHex(fixtures.envelope.nonce);
    for (const c of fixtures.envelope.cases) {
      const sealed = sealRecord(key, { vaultId, docId, keyEpoch: c.keyEpoch }, fromHex(c.plaintext), () => nonce);
      expect(hex(sealed), c.name).toBe(c.envelope);
    }
  });

  it('reproduces the auth-wrap entry', () => {
    const entry = sealAuthWrap(
      fromHex(fixtures.authWrap.kek),
      fixtures.authWrap.slot,
      fixtures.authWrap.wrap,
      fromHex(fixtures.authWrap.headerKey),
      () => fromHex(fixtures.authWrap.nonce),
    );
    expect(hex(entry)).toBe(fixtures.authWrap.entry);
  });

  it('reproduces recovery-key encoding', () => {
    for (const c of fixtures.recovery.cases) {
      expect(recoveryKeyToWords(fromHex(c.secret))).toBe(c.words);
    }
  });

  it('reproduces device keys and a signature', () => {
    const keys = deriveDeviceKeys(fromHex(fixtures.device.seed));
    expect(hex(keys.agreement.publicKey)).toBe(fixtures.device.agreementPublicKey);
    expect(hex(keys.signing.publicKey)).toBe(fixtures.device.signingPublicKey);
    expect(hex(signWithDevice(keys, ascii('wrenmi fixture message')))).toBe(
      fixtures.device.signature,
    );
  });
});
