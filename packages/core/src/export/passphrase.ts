import { wordlist } from '@scure/bip39/wordlists/english.js';

import { checkedRandomBytes, type RandomBytesFn } from '../crypto/random.js';

export const EXPORT_PASSPHRASE_WORDS = 6;

const WORDLIST_SIZE = 2048;

export function generateExportPassphrase(randomBytes: RandomBytesFn): string {
  const bytes = checkedRandomBytes(randomBytes, EXPORT_PASSPHRASE_WORDS * 2);
  const words: string[] = [];
  for (let i = 0; i < EXPORT_PASSPHRASE_WORDS; i++) {
    const high = bytes[i * 2] ?? 0;
    const low = bytes[i * 2 + 1] ?? 0;
    const index = ((high << 8) | low) % WORDLIST_SIZE;
    const word = wordlist[index];
    if (word === undefined) throw new Error('wordlist is shorter than it claims');
    words.push(word);
  }
  return words.join(' ');
}

export function normaliseExportPassphrase(input: string): string {
  return input.trim().toLowerCase().split(/\s+/u).join(' ');
}
