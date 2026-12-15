import { argon2id } from '@noble/hashes/argon2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';

import { ARGON2ID_VECTORS, assertArgon2idConformance, checkArgon2idConformance } from './conformance.js';
import type { Argon2idFn } from './argon2.js';

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (s: string) => {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
};

describe('RFC 9106 — Argon2id', () => {
  it('reproduces the published test vector', () => {
    const tag = argon2id(new Uint8Array(32).fill(1), new Uint8Array(16).fill(2), {
      m: 32,
      t: 3,
      p: 4,
      dkLen: 32,
      key: new Uint8Array(8).fill(3),
      personalization: new Uint8Array(12).fill(4),
    });
    expect(hex(tag)).toBe('0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659');
  });
});

describe('RFC 5869 — HKDF', () => {
  it('Test Case 1: SHA-256 with salt and info', () => {
    const okm = hkdf(
      sha256,
      fromHex('0b'.repeat(22)),
      fromHex('000102030405060708090a0b0c'),
      fromHex('f0f1f2f3f4f5f6f7f8f9'),
      42,
    );
    expect(hex(okm)).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
    );
  });

  it('Test Case 3: SHA-256 with zero-length salt and info', () => {
    const okm = hkdf(sha256, fromHex('0b'.repeat(22)), new Uint8Array(0), new Uint8Array(0), 42);
    expect(hex(okm)).toBe(
      '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8',
    );
  });

  it('has no published SHA-512 vectors, which is why hkdf.test.ts checks longhand', () => {
    expect(sha512.outputLen).toBe(64);
  });
});

describe('the Argon2id conformance harness', () => {
  const reference: Argon2idFn = async (password, salt, params) =>
    argon2id(password, salt, { m: params.m, t: params.t, p: params.p, dkLen: params.dkLen });

  it('passes a conforming implementation', async () => {
    expect(await checkArgon2idConformance(reference)).toEqual([]);
    await expect(assertArgon2idConformance(reference)).resolves.toBeUndefined();
  });

  it('covers more than one parameter shape', () => {
    expect(ARGON2ID_VECTORS.length).toBeGreaterThanOrEqual(3);
    expect(new Set(ARGON2ID_VECTORS.map((v) => v.params.p)).size).toBeGreaterThan(1);
    expect(new Set(ARGON2ID_VECTORS.map((v) => v.params.dkLen)).size).toBeGreaterThan(1);
  });

  it('catches an implementation that is subtly wrong', async () => {
    const offByOne: Argon2idFn = async (password, salt, params) => {
      const out = argon2id(password, salt, { m: params.m, t: params.t, p: params.p, dkLen: params.dkLen });
      out[0] = out[0]! ^ 0x01;
      return out;
    };
    const failures = await checkArgon2idConformance(offByOne);
    expect(failures).toHaveLength(ARGON2ID_VECTORS.length);
    await expect(assertArgon2idConformance(offByOne)).rejects.toThrow(/not conforming/);
  });

  it('catches an implementation that ignores a parameter', async () => {
    const ignoresT: Argon2idFn = async (password, salt, params) =>
      argon2id(password, salt, { m: params.m, t: 1, p: params.p, dkLen: params.dkLen });
    const failures = await checkArgon2idConformance(ignoresT);
    expect(failures.length).toBeGreaterThan(0);
  });

  it('reports a throwing implementation rather than propagating', async () => {
    const broken: Argon2idFn = () => {
      throw new Error('no native binding loaded');
    };
    const failures = await checkArgon2idConformance(broken);
    expect(failures).toHaveLength(ARGON2ID_VECTORS.length);
    expect(failures[0]?.actual).toMatch(/no native binding loaded/);
  });
});
