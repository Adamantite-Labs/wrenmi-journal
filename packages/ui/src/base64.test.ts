import { describe, expect, it } from 'vitest';

import { base64Of, bytesOf } from './base64.js';

describe('encoding bytes for the wire', () => {
  it('round-trips a small buffer', () => {
    const bytes = Uint8Array.from([0, 1, 2, 250, 251, 255]);
    expect([...bytesOf(base64Of(bytes))]).toEqual([...bytes]);
  });

  it('encodes a multi-megabyte buffer without throwing', () => {
    const big = new Uint8Array(4 * 1024 * 1024);
    for (let i = 0; i < big.length; i++) big[i] = i & 0xff;

    const encoded = base64Of(big);
    expect(encoded.length).toBeGreaterThan(5_000_000);

    const back = bytesOf(encoded);
    expect(back.length).toBe(big.length);
    expect(back[0]).toBe(0);
    expect(back[0x8000]).toBe(0x8000 & 0xff);
    expect(back[back.length - 1]).toBe((big.length - 1) & 0xff);
  });

  it('handles a buffer sitting exactly on a chunk boundary', () => {
    for (const size of [0x8000 - 1, 0x8000, 0x8000 + 1]) {
      const bytes = new Uint8Array(size).fill(7);
      expect(bytesOf(base64Of(bytes)).length, `size ${String(size)}`).toBe(size);
    }
  });

  it('handles an empty buffer', () => {
    expect(base64Of(new Uint8Array(0))).toBe('');
    expect(bytesOf('').length).toBe(0);
  });
});
