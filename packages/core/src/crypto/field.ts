import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { KEY_BYTES } from './argon2.js';
import { hkdfSha512 } from './hkdf.js';
import { ascii, utf8 } from './bytes.js';
import { normaliseTag } from './tag.js';

export const FIELD_LABEL = 'wrenmi/field/v1';

export function deriveFieldKey(recordKey: Uint8Array): Uint8Array {
  if (recordKey.length !== KEY_BYTES) {
    throw new Error(`K_record must be ${String(KEY_BYTES)} bytes, got ${String(recordKey.length)}`);
  }
  return hkdfSha512(recordKey, ascii(FIELD_LABEL));
}

export function fieldHmac(fieldKey: Uint8Array, fieldId: string, value: string): Uint8Array {
  if (fieldKey.length !== KEY_BYTES) {
    throw new Error(`K_field must be ${String(KEY_BYTES)} bytes, got ${String(fieldKey.length)}`);
  }
  return hmac(sha256, fieldKey, utf8(`${fieldId}\u0000${normaliseTag(value)}`));
}

export function fieldLookupTerms(value: unknown): string[] {
  const terms = new Set<string>();
  if (typeof value === 'string') terms.add(value);
  else if (typeof value === 'number' && Number.isFinite(value)) terms.add(String(value));
  else if (typeof value === 'boolean') terms.add(String(value));
  else if (typeof value === 'object' && value !== null) {
    for (const part of Object.values(value)) if (typeof part === 'string' && part.trim() !== '') terms.add(part);
  }
  const folded = [...terms].map((t) => t.trim()).filter((t) => t !== '');
  return folded.length === 0 ? [''] : folded;
}
