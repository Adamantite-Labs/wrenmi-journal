/** Keyed by `vaultId`, which survives key rotation. */
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { utf8 } from './bytes.js';
import { ID_BYTES } from './envelope.js';

export const IMPORT_ID_LABEL = 'wrenmi/import-id/v1';

export function importDocId(vaultId: Uint8Array, source: string): Uint8Array {
  if (vaultId.length !== ID_BYTES) throw new Error(`vault id must be ${String(ID_BYTES)} bytes`);
  return hmac(sha256, vaultId, utf8(`${IMPORT_ID_LABEL}\u0000${source}`)).slice(0, ID_BYTES);
}
