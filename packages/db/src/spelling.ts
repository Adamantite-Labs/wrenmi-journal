import { deriveFromMasterKey, envelopeKeyEpoch, fromUtf8, openRecord, sealRecord, utf8, type RandomBytesFn } from '@wrenmi/core';

import type { SqlDriver } from './driver.js';
import { META_KEYS } from './schema.js';
import { transact } from './transaction.js';

export const SPELLING_RECORD_ID = new TextEncoder().encode('wrenmi.spelled.1');

export const MAX_SPELLING_WORD = 64;
export const MAX_SPELLING_WORDS = 10_000;

export function spellingKey(word: string): string {
  return word.normalize('NFC').trim().replace(/[’ʼ]/gu, "'").toLocaleLowerCase();
}

export function isSpellingWord(word: string): boolean {
  return word.length >= 1 && word.length <= MAX_SPELLING_WORD && /^\p{L}[\p{L}\p{M}'-]*$/u.test(word);
}

export function parseSpelling(text: string): string[] {
  const parsed = JSON.parse(text) as { words?: unknown };
  if (!Array.isArray(parsed.words)) return [];
  const words = parsed.words.filter((w): w is string => typeof w === 'string').map(spellingKey).filter(isSpellingWord);
  return [...new Set(words)].sort().slice(0, MAX_SPELLING_WORDS);
}

export interface SpellingRepositoryOptions {
  readonly db: SqlDriver;
  readonly masterKey: Uint8Array;
  readonly vaultId: Uint8Array;
  readonly randomBytes: RandomBytesFn;
}

export class SpellingRepository {
  readonly #db: SqlDriver;
  readonly #recordKey: Uint8Array;
  readonly #vaultId: Uint8Array;
  readonly #randomBytes: RandomBytesFn;

  constructor(options: SpellingRepositoryOptions) {
    this.#db = options.db;
    this.#recordKey = deriveFromMasterKey(options.masterKey, 'record');
    this.#vaultId = options.vaultId;
    this.#randomBytes = options.randomBytes;
  }

  #row(): Uint8Array | null {
    const found = this.#db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.spelling])[0]?.[0];
    return found instanceof Uint8Array ? found : null;
  }

  words(): string[] {
    const found = this.#row();
    if (found === null) return [];
    try {
      return parseSpelling(fromUtf8(openRecord(this.#recordKey, { vaultId: this.#vaultId, docId: SPELLING_RECORD_ID }, found)));
    } catch {
      return [];
    }
  }

  #write(words: readonly string[]): void {
    const found = this.#row();
    if (words.length === 0) {
      this.#db.run('DELETE FROM meta WHERE key = ?', [META_KEYS.spelling]);
      return;
    }
    const keyEpoch = found === null ? 0 : envelopeKeyEpoch(found);
    const envelope = sealRecord(
      this.#recordKey,
      { vaultId: this.#vaultId, docId: SPELLING_RECORD_ID, keyEpoch },
      utf8(JSON.stringify({ words })),
      this.#randomBytes,
    );
    this.#db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [
      META_KEYS.spelling,
      envelope,
    ]);
  }

  add(word: string): boolean {
    const key = spellingKey(word);
    if (!isSpellingWord(key)) return false;
    let added = false;
    transact(this.#db, () => {
      const words = this.words();
      if (words.includes(key)) {
        added = true;
        return;
      }
      if (words.length >= MAX_SPELLING_WORDS) return;
      this.#write([...words, key].sort());
      added = true;
    });
    return added;
  }

  remove(word: string): boolean {
    const key = spellingKey(word);
    let removed = false;
    transact(this.#db, () => {
      const words = this.words();
      if (!words.includes(key)) return;
      this.#write(words.filter((w) => w !== key));
      removed = true;
    });
    return removed;
  }
}
