import { deriveFromMasterKey, envelopeKeyEpoch, fromUtf8, openRecord, sealRecord, utf8, type RandomBytesFn } from '@wrenmi/core';

import type { SqlDriver } from './driver.js';
import { META_KEYS } from './schema.js';
import { transact } from './transaction.js';

export const KEY_NAMES_RECORD_ID = new TextEncoder().encode('wrenmi.keyname.1');

export const MAX_KEY_NAME = 40;

export function keyNameOf(name: string): string {
  return name.normalize('NFC').trim().slice(0, MAX_KEY_NAME);
}

export function parseKeyNames(text: string): Record<string, string> {
  const parsed = JSON.parse(text) as { names?: unknown };
  const names: Record<string, string> = {};
  if (typeof parsed.names !== 'object' || parsed.names === null) return names;
  for (const [ref, name] of Object.entries(parsed.names as Record<string, unknown>)) {
    if (/^\d{1,16}$/.test(ref) && typeof name === 'string' && keyNameOf(name) !== '') names[ref] = keyNameOf(name);
  }
  return names;
}

export interface KeyNameRepositoryOptions {
  readonly db: SqlDriver;
  readonly masterKey: Uint8Array;
  readonly vaultId: Uint8Array;
  readonly randomBytes: RandomBytesFn;
}

export class KeyNameRepository {
  readonly #db: SqlDriver;
  readonly #recordKey: Uint8Array;
  readonly #vaultId: Uint8Array;
  readonly #randomBytes: RandomBytesFn;

  constructor(options: KeyNameRepositoryOptions) {
    this.#db = options.db;
    this.#recordKey = deriveFromMasterKey(options.masterKey, 'record');
    this.#vaultId = options.vaultId;
    this.#randomBytes = options.randomBytes;
  }

  #row(): Uint8Array | null {
    const found = this.#db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.keyNames])[0]?.[0];
    return found instanceof Uint8Array ? found : null;
  }

  names(): Record<string, string> {
    const found = this.#row();
    if (found === null) return {};
    try {
      return parseKeyNames(fromUtf8(openRecord(this.#recordKey, { vaultId: this.#vaultId, docId: KEY_NAMES_RECORD_ID }, found)));
    } catch {
      return {};
    }
  }

  #write(names: Record<string, string>, keepRow = false): void {
    const found = this.#row();
    if (Object.keys(names).length === 0 && !keepRow) {
      this.#db.run('DELETE FROM meta WHERE key = ?', [META_KEYS.keyNames]);
      return;
    }
    const keyEpoch = found === null ? 0 : envelopeKeyEpoch(found);
    const envelope = sealRecord(
      this.#recordKey,
      { vaultId: this.#vaultId, docId: KEY_NAMES_RECORD_ID, keyEpoch },
      utf8(JSON.stringify({ names })),
      this.#randomBytes,
    );
    this.#db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [
      META_KEYS.keyNames,
      envelope,
    ]);
  }

  set(addedAt: number, name: string): void {
    const kept = keyNameOf(name);
    transact(this.#db, () => {
      const names = this.names();
      if (kept === '') delete names[String(addedAt)];
      else names[String(addedAt)] = kept;
      this.#write(names);
    });
  }

  /** Writes the row even with no name, so every journal writes the same when it is created. */
  start(addedAt: number, name = ''): void {
    const kept = keyNameOf(name);
    transact(this.#db, () => this.#write(kept === '' ? {} : { [String(addedAt)]: kept }, true));
  }

  keepOnly(addedAt: readonly number[]): void {
    transact(this.#db, () => {
      const names = this.names();
      const kept = Object.fromEntries(Object.entries(names).filter(([ref]) => addedAt.includes(Number(ref))));
      if (Object.keys(kept).length !== Object.keys(names).length) this.#write(kept);
    });
  }
}
