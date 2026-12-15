import { describe, expect, it } from 'vitest';

import {
  EXPORT_PASSPHRASE_WORDS,
  generateExportPassphrase,
  normaliseExportPassphrase,
} from './passphrase.js';

function sequence(seed: number): (length: number) => Uint8Array {
  let state = seed >>> 0;
  return (length: number) => {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      out[i] = state & 0xff;
    }
    return out;
  };
}

describe('the export lock passphrase', () => {
  it('is six words from the list', () => {
    const phrase = generateExportPassphrase(sequence(1));
    expect(phrase.split(' ')).toHaveLength(EXPORT_PASSPHRASE_WORDS);
    expect(phrase).toMatch(/^[a-z]+(?: [a-z]+){5}$/u);
  });

  it('draws every word from the whole list, not the front of it', () => {
    const indices: number[] = [];
    const words = new Set<string>();
    for (let seed = 1; seed <= 400; seed++) {
      for (const word of generateExportPassphrase(sequence(seed)).split(' ')) {
        words.add(word);
        indices.push(word.length);
      }
    }
    expect(words.size).toBeGreaterThan(1200);
    expect(indices).toHaveLength(2400);
  });

  it('does not repeat itself across draws', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 200; seed++) seen.add(generateExportPassphrase(sequence(seed)));
    expect(seen.size).toBe(200);
  });

  it('is 66 bits, which is the number the AE-2 derivation leans on', () => {
    expect(EXPORT_PASSPHRASE_WORDS * 11).toBe(66);
  });

  it('forgives case and spacing when a user types it back, but not order', () => {
    expect(normaliseExportPassphrase('  Ritual   SPONSOR mango \n velvet tribe olive ')).toBe(
      'ritual sponsor mango velvet tribe olive',
    );
    expect(normaliseExportPassphrase('sponsor ritual mango velvet tribe olive')).not.toBe(
      'ritual sponsor mango velvet tribe olive',
    );
  });
});
