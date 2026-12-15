import { describe, expect, it } from 'vitest';

import { base64, fromBase64 } from './model.js';

const reference = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

describe('base64', () => {
  it('agrees with an encoder this package cannot use', () => {
    for (let length = 0; length <= 64; length++) {
      const bytes = new Uint8Array(Array.from({ length }, (_u, i) => (i * 37 + 11) % 256));
      expect(base64(bytes), `length ${String(length)}`).toBe(reference(bytes));
    }
  });

  it('round-trips every byte value', () => {
    const all = new Uint8Array(256);
    for (let i = 0; i < 256; i++) all[i] = i;
    expect(fromBase64(base64(all))).toEqual(all);
  });

  it('reads what the reference encoder wrote', () => {
    const bytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0x7f]);
    expect(fromBase64(reference(bytes))).toEqual(bytes);
  });

  it('is empty for empty', () => {
    expect(base64(new Uint8Array(0))).toBe('');
    expect(fromBase64('')).toEqual(new Uint8Array(0));
  });

  it('refuses what is not base64 rather than decoding what it can', () => {
    expect(() => fromBase64('not base64!')).toThrow();
    expect(() => fromBase64('AAA')).toThrow();
    expect(() => fromBase64('AA=A')).toThrow();
  });

  it('tolerates the line breaks a JSON file may have picked up', () => {
    const bytes = new Uint8Array(120).fill(7);
    const wrapped = base64(bytes).replace(/(.{16})/gu, '$1\n');
    expect(fromBase64(wrapped)).toEqual(bytes);
  });
});
