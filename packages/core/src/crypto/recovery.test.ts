import { describe, expect, it } from 'vitest';

import { deriveKek } from './hkdf.js';
import {
  RECOVERY_KEY_BYTES,
  RECOVERY_WORD_COUNT,
  generateRecoveryKey,
  isValidRecoveryPhrase,
  recoveryKeyFromWords,
  recoveryKeyToWords,
} from './recovery.js';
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

const SECRET = new Uint8Array(RECOVERY_KEY_BYTES).map((_, i) => (i * 7 + 3) & 0xff);

describe('encoding', () => {
  it('produces 24 words', () => {
    expect(recoveryKeyToWords(SECRET).split(' ')).toHaveLength(RECOVERY_WORD_COUNT);
  });

  it('round-trips exactly', () => {
    expect(recoveryKeyFromWords(recoveryKeyToWords(SECRET))).toEqual(SECRET);
  });

  it('round-trips 200 random secrets', () => {
    const rng = seq();
    for (let i = 0; i < 200; i++) {
      const secret = generateRecoveryKey(rng);
      expect(recoveryKeyFromWords(recoveryKeyToWords(secret))).toEqual(secret);
    }
  });

  it('carries 256 bits, not a PBKDF2 seed', () => {
    expect(generateRecoveryKey(seq())).toHaveLength(32);
    expect(recoveryKeyFromWords(recoveryKeyToWords(SECRET))).toHaveLength(32);
  });

  it('rejects a secret of the wrong width', () => {
    expect(() => recoveryKeyToWords(new Uint8Array(16))).toThrow(/must be 32 bytes/);
  });
});

describe('transcription from paper', () => {
  const phrase = recoveryKeyToWords(SECRET);

  it('tolerates the ways a human retypes it', () => {
    for (const variant of [
      phrase.toUpperCase(),
      `   ${phrase}   `,
      phrase.replace(/ /gu, '  '),
      phrase.replace(/ /gu, '\n'),
    ]) {
      expect(recoveryKeyFromWords(variant)).toEqual(SECRET);
    }
  });

  it('catches a mistyped word through the checksum', () => {
    const words = phrase.split(' ');
    words[5] = words[5] === 'zoo' ? 'zone' : 'zoo';
    expect(isValidRecoveryPhrase(words.join(' '))).toBe(false);
    expect(() => recoveryKeyFromWords(words.join(' '))).toThrow();
  });

  it('catches two swapped words', () => {
    const words = phrase.split(' ');
    [words[3], words[9]] = [words[9]!, words[3]!];
    expect(isValidRecoveryPhrase(words.join(' '))).toBe(false);
  });

  it('rejects the wrong number of words', () => {
    expect(isValidRecoveryPhrase(phrase.split(' ').slice(0, 12).join(' '))).toBe(false);
    expect(() => recoveryKeyFromWords('abandon abandon abandon')).toThrow(/must be 24 words/);
  });

  it('rejects a word outside the wordlist', () => {
    const words = phrase.split(' ');
    words[0] = 'wrenmi';
    expect(isValidRecoveryPhrase(words.join(' '))).toBe(false);
  });
});

describe('use as an authentication factor', () => {
  it('feeds deriveKek like any other factor', () => {
    const kRec = recoveryKeyFromWords(recoveryKeyToWords(SECRET));
    const alone = deriveKek([kRec]);
    const withPassword = deriveKek([new Uint8Array(32).fill(1), kRec]);
    expect([...alone]).not.toEqual([...withPassword]);
  });

  it('is valid encoding even when it opens nothing', () => {
    expect(isValidRecoveryPhrase(recoveryKeyToWords(generateRecoveryKey(seq(99))))).toBe(true);
  });
});
