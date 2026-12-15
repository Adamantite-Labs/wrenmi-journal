import { ID_BYTES, checkedRandomBytes, type RandomBytesFn } from '@wrenmi/core';

import type { SqlDriver } from './driver.js';
import { META_KEYS } from './schema.js';

export function ensureVaultId(db: SqlDriver, randomBytes: RandomBytesFn): Uint8Array {
  db.run('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)', [
    META_KEYS.vaultId,
    checkedRandomBytes(randomBytes, ID_BYTES),
  ]);

  const value = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.vaultId])[0]?.[0];
  if (!(value instanceof Uint8Array) || value.length !== ID_BYTES) {
    throw new Error('vault id is missing or malformed; refusing to open the vault');
  }
  return value;
}
