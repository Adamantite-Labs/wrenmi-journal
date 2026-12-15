import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { KEY_BYTES } from './argon2.js';
import { ascii, concatBytes, u32le } from './bytes.js';
import { checkedRandomBytes, type RandomBytesFn } from './random.js';
import { NONCE_BYTES, TAG_BYTES } from './envelope.js';

export const BLOB_MAGIC = ascii('WJB1');

/** Part of the export archive format. */
export const CHUNK_BYTES = 64 * 1024;

/** A sealed chunk and its row fill whole 4 KiB pages. */
export const BLOB_CHUNK_BYTES = 61_040;

export const BLOB_ID_BYTES = 16;

export type SealedChunk = Uint8Array;

export function blobId(blobKey: Uint8Array, plaintext: Uint8Array): Uint8Array {
  requireKey('K_blob', blobKey);
  return hmac(sha256, blobKey, sha256(plaintext)).subarray(0, BLOB_ID_BYTES);
}

export function chunkCount(byteLength: number, chunkBytes: number = BLOB_CHUNK_BYTES): number {
  return byteLength === 0 ? 1 : Math.ceil(byteLength / chunkBytes);
}

/** `magic ‖ blob_id ‖ chunk_index ‖ chunk_count ‖ final` */
export function chunkAad(id: Uint8Array, index: number, count: number): Uint8Array {
  if (id.length !== BLOB_ID_BYTES) {
    throw new Error(`blob id must be ${String(BLOB_ID_BYTES)} bytes, got ${String(id.length)}`);
  }
  return concatBytes([
    BLOB_MAGIC,
    id,
    u32le(index),
    u32le(count),
    new Uint8Array([index === count - 1 ? 1 : 0]),
  ]);
}

export function sealChunk(
  fileKey: Uint8Array,
  id: Uint8Array,
  index: number,
  count: number,
  plaintext: Uint8Array,
  randomBytes: RandomBytesFn,
): SealedChunk {
  requireKey('K_file', fileKey);
  const nonce = checkedRandomBytes(randomBytes, NONCE_BYTES);
  const ciphertext = xchacha20poly1305(fileKey, nonce, chunkAad(id, index, count)).encrypt(
    plaintext,
  );
  return concatBytes([nonce, ciphertext]);
}

export function openChunk(
  fileKey: Uint8Array,
  id: Uint8Array,
  index: number,
  count: number,
  sealed: SealedChunk,
): Uint8Array {
  requireKey('K_file', fileKey);
  if (sealed.length < NONCE_BYTES + TAG_BYTES) {
    throw new Error('chunk is too short to contain a nonce and a tag');
  }
  const nonce = sealed.subarray(0, NONCE_BYTES);
  const ciphertext = sealed.subarray(NONCE_BYTES);
  return xchacha20poly1305(fileKey, nonce, chunkAad(id, index, count)).decrypt(ciphertext);
}

export function splitChunks(plaintext: Uint8Array, chunkBytes: number = BLOB_CHUNK_BYTES): Uint8Array[] {
  const count = chunkCount(plaintext.length, chunkBytes);
  const out: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    out.push(plaintext.subarray(i * chunkBytes, Math.min((i + 1) * chunkBytes, plaintext.length)));
  }
  return out;
}

export function resealChunks(
  fileKey: Uint8Array,
  id: Uint8Array,
  plaintext: Uint8Array,
  randomBytes: RandomBytesFn,
): SealedChunk[] {
  requireKey('K_file', fileKey);
  const parts = splitChunks(plaintext);
  return parts.map((part, index) => sealChunk(fileKey, id, index, parts.length, part, randomBytes));
}

export function sealBlob(
  blobKey: Uint8Array,
  plaintext: Uint8Array,
  randomBytes: RandomBytesFn,
): {
  readonly id: Uint8Array;
  readonly fileKey: Uint8Array;
  readonly chunks: readonly SealedChunk[];
  readonly byteLength: number;
} {
  requireKey('K_blob', blobKey);
  const id = blobId(blobKey, plaintext);
  // Must be random, never derived from the content.
  const fileKey = checkedRandomBytes(randomBytes, KEY_BYTES);

  const parts = splitChunks(plaintext);
  const chunks = parts.map((part, index) =>
    sealChunk(fileKey, id, index, parts.length, part, randomBytes),
  );
  return { id, fileKey, chunks, byteLength: plaintext.length };
}

export function openBlob(
  fileKey: Uint8Array,
  id: Uint8Array,
  chunks: readonly SealedChunk[],
): Uint8Array {
  if (chunks.length === 0) throw new Error('a blob has at least one chunk');
  const parts = chunks.map((chunk, index) => openChunk(fileKey, id, index, chunks.length, chunk));
  return concatBytes(parts);
}

function requireKey(name: string, key: Uint8Array): void {
  if (key.length !== KEY_BYTES) {
    throw new Error(`${name} must be ${String(KEY_BYTES)} bytes, got ${String(key.length)}`);
  }
}
