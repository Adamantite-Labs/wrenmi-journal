import { CHUNK_BYTES } from '../crypto/blob.js';
import { KEY_BYTES } from '../crypto/argon2.js';
import { ascii, bytesEqual, concatBytes, u32le } from '../crypto/bytes.js';
import { NONCE_BYTES, TAG_BYTES } from '../crypto/envelope.js';
import { checkedRandomBytes, type RandomBytesFn } from '../crypto/random.js';

import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

export const ARCHIVE_MAGIC = ascii('WRENMI-JOURNAL\0\0');

export const ARCHIVE_HEADER_BYTES = 64;

export const ARCHIVE_FORMAT_VERSION = 1;

export const ARCHIVE_SALT_BYTES = 16;

const ARGON2ID_PARAMS_ID = 4;

export interface ArchiveHeader {
  readonly version: number;
  readonly salt: Uint8Array;
  readonly chunkCount: number;
}

export function writeArchiveHeader(header: {
  readonly salt: Uint8Array;
  readonly chunkCount: number;
}): Uint8Array {
  if (header.salt.length !== ARCHIVE_SALT_BYTES) {
    throw new Error(
      `archive salt must be ${String(ARCHIVE_SALT_BYTES)} bytes, got ${String(header.salt.length)}`,
    );
  }
  if (!Number.isInteger(header.chunkCount) || header.chunkCount < 1) {
    throw new Error('an archive has at least one chunk');
  }

  const out = new Uint8Array(ARCHIVE_HEADER_BYTES);
  const view = new DataView(out.buffer);
  out.set(ARCHIVE_MAGIC, 0);
  view.setUint16(16, ARCHIVE_FORMAT_VERSION, false);
  view.setUint16(18, ARGON2ID_PARAMS_ID, false);
  out.set(header.salt, 20);
  view.setBigUint64(36, BigInt(header.chunkCount), false);
  return out;
}

export function readArchiveHeader(bytes: Uint8Array): ArchiveHeader {
  if (bytes.length < ARCHIVE_HEADER_BYTES) {
    throw new Error('file is too short to be an export archive');
  }
  if (!bytesEqual(bytes.subarray(0, ARCHIVE_MAGIC.length), ARCHIVE_MAGIC)) {
    throw new Error('file is not an export archive');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(16, false);
  if (version !== ARCHIVE_FORMAT_VERSION) {
    throw new Error(`export archive format version ${String(version)} is not supported`);
  }

  if (view.getUint16(18, false) !== ARGON2ID_PARAMS_ID) {
    throw new Error('export archive names Argon2id parameters this build does not have');
  }

  const chunkCount = Number(view.getBigUint64(36, false));
  if (!Number.isSafeInteger(chunkCount) || chunkCount < 1) {
    throw new Error('export archive declares an impossible chunk count');
  }

  return {
    version,
    salt: bytes.slice(20, 20 + ARCHIVE_SALT_BYTES),
    chunkCount,
  };
}

export function archiveChunkAad(header: Uint8Array, index: number, count: number): Uint8Array {
  if (header.length !== ARCHIVE_HEADER_BYTES) {
    throw new Error(`archive header must be ${String(ARCHIVE_HEADER_BYTES)} bytes`);
  }
  return concatBytes([
    header,
    u32le(index),
    u32le(count),
    new Uint8Array([index === count - 1 ? 1 : 0]),
  ]);
}

export function sealArchiveChunk(
  exportKey: Uint8Array,
  header: Uint8Array,
  index: number,
  count: number,
  plaintext: Uint8Array,
  randomBytes: RandomBytesFn,
): Uint8Array {
  requireExportKey(exportKey);
  const nonce = checkedRandomBytes(randomBytes, NONCE_BYTES);
  const ciphertext = xchacha20poly1305(
    exportKey,
    nonce,
    archiveChunkAad(header, index, count),
  ).encrypt(plaintext);
  return concatBytes([nonce, ciphertext]);
}

export function openArchiveChunk(
  exportKey: Uint8Array,
  header: Uint8Array,
  index: number,
  count: number,
  sealed: Uint8Array,
): Uint8Array {
  requireExportKey(exportKey);
  if (sealed.length < NONCE_BYTES + TAG_BYTES) {
    throw new Error('archive chunk is too short to contain a nonce and a tag');
  }
  return xchacha20poly1305(
    exportKey,
    sealed.subarray(0, NONCE_BYTES),
    archiveChunkAad(header, index, count),
  ).decrypt(sealed.subarray(NONCE_BYTES));
}

function requireExportKey(key: Uint8Array): void {
  if (key.length !== KEY_BYTES) {
    throw new Error(`K_export must be ${String(KEY_BYTES)} bytes, got ${String(key.length)}`);
  }
}

export function readArchiveChunks(
  exportKey: Uint8Array,
  bytes: Uint8Array,
  header: ArchiveHeader,
): Uint8Array {
  const headerBytes = bytes.subarray(0, ARCHIVE_HEADER_BYTES);
  const sealedFull = NONCE_BYTES + CHUNK_BYTES + TAG_BYTES;

  const parts: Uint8Array[] = [];
  let at = ARCHIVE_HEADER_BYTES;
  for (let index = 0; index < header.chunkCount; index++) {
    const last = index === header.chunkCount - 1;
    const end = last ? bytes.length : at + sealedFull;
    if (end > bytes.length || end <= at) throw new Error('archive ends inside a chunk');
    parts.push(
      openArchiveChunk(exportKey, headerBytes, index, header.chunkCount, bytes.subarray(at, end)),
    );
    at = end;
  }

  const total = parts.reduce((n, part) => n + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
