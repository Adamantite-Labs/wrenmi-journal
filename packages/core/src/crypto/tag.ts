import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { KEY_BYTES } from './argon2.js';
import { hkdfSha512 } from './hkdf.js';
import { ascii, utf8 } from './bytes.js';

export const TAG_LABEL = 'wrenmi/tag/v1';

export const TAG_HMAC_BYTES = 32;

export function deriveTagKey(recordKey: Uint8Array): Uint8Array {
  if (recordKey.length !== KEY_BYTES) {
    throw new Error(`K_record must be ${String(KEY_BYTES)} bytes, got ${String(recordKey.length)}`);
  }
  return hkdfSha512(recordKey, ascii(TAG_LABEL));
}

export function tagHmac(tagKey: Uint8Array, tag: string): Uint8Array {
  if (tagKey.length !== KEY_BYTES) {
    throw new Error(`K_tag must be ${String(KEY_BYTES)} bytes, got ${String(tagKey.length)}`);
  }
  return hmac(sha256, tagKey, utf8(normaliseTag(tag)));
}

export function normaliseTag(tag: string): string {
  return tag.normalize('NFC').trim().toLocaleLowerCase('en-US');
}
