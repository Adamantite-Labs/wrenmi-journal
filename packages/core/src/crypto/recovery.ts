import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

import { KEY_BYTES } from './argon2.js';
import { checkedRandomBytes, type RandomBytesFn } from './random.js';

export const RECOVERY_WORD_COUNT = 24;

export const RECOVERY_KEY_BYTES = KEY_BYTES;

export function generateRecoveryKey(randomBytes: RandomBytesFn): Uint8Array {
  return checkedRandomBytes(randomBytes, RECOVERY_KEY_BYTES);
}

export function recoveryKeyToWords(secret: Uint8Array): string {
  if (secret.length !== RECOVERY_KEY_BYTES) {
    throw new Error(
      `recovery key must be ${String(RECOVERY_KEY_BYTES)} bytes, got ${String(secret.length)}`,
    );
  }
  return entropyToMnemonic(secret, wordlist);
}

function normalise(phrase: string): string {
  return phrase.trim().toLowerCase().split(/\s+/u).join(' ');
}

export function isValidRecoveryPhrase(phrase: string): boolean {
  const words = normalise(phrase);
  if (words.split(' ').length !== RECOVERY_WORD_COUNT) return false;
  return validateMnemonic(words, wordlist);
}

export function recoveryKeyFromWords(phrase: string): Uint8Array {
  const words = normalise(phrase);
  const count = words.split(' ').length;
  if (count !== RECOVERY_WORD_COUNT) {
    throw new Error(`recovery key must be ${String(RECOVERY_WORD_COUNT)} words, got ${String(count)}`);
  }
  const secret = mnemonicToEntropy(words, wordlist);
  if (secret.length !== RECOVERY_KEY_BYTES) {
    throw new Error(`decoded ${String(secret.length)} bytes, expected ${String(RECOVERY_KEY_BYTES)}`);
  }
  return secret;
}
