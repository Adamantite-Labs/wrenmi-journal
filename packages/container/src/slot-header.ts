import {
  ascii,
  bytesEqual,
  checkedRandomBytes,
  INITIAL_KEY_EPOCH,
  KEY_BYTES,
  type RandomBytesFn,
} from '@wrenmi/core';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

import { SLOT_META_BYTES } from './geometry.js';

export const SLOT_HEADER_MAGIC = ascii('WJSLOT02');

export const SLOT_HEADER_VERSION = 2;

export const REGION_CIPHER_VERSION = 2;

export const SLOT_HEADER_NONCE_OFFSET = 576;

export const SLOT_HEADER_NONCE_BYTES = 24;

export const SLOT_HEADER_OFFSET = SLOT_HEADER_NONCE_OFFSET + SLOT_HEADER_NONCE_BYTES;

export const SLOT_HEADER_CIPHERTEXT_BYTES = SLOT_META_BYTES - SLOT_HEADER_OFFSET;

const TAG_BYTES = 16;

export const SLOT_HEADER_PLAINTEXT_BYTES = SLOT_HEADER_CIPHERTEXT_BYTES - TAG_BYTES;

export const DB_KEY_SALT_BYTES = 16;

export const CRED_ID_BYTES = 128;

export const CRED_ID_COUNT = 8;

const OFF = {
  magic: 0,
  version: 8,
  masterKey: 10,
  dbKeySalt: 42,
  dbSize: 58,
  walSize: 66,
  flags: 74,
  createdAt: 78,
  credIds: 86,
  keyEpoch: 86 + CRED_ID_BYTES * CRED_ID_COUNT,
  pendingMasterKey: 86 + CRED_ID_BYTES * CRED_ID_COUNT + 4,
  generation: 86 + CRED_ID_BYTES * CRED_ID_COUNT + 4 + KEY_BYTES,
  reserved: 86 + CRED_ID_BYTES * CRED_ID_COUNT + 4 + KEY_BYTES + 8,
} as const;

export const WITHDRAWN_FLAG_BITS = 0b11;

export const SLOT_FLAGS = Object.freeze({
  syncEnabled: 1 << 2,
  rotationPending: 1 << 3,
} as const);

export interface SlotHeader {
  readonly version: number;
  readonly masterKey: Uint8Array;
  readonly dbKeySalt: Uint8Array;
  readonly dbSize: number;
  readonly walSize: number;
  readonly flags: number;
  readonly createdAt: number;
  readonly credIds: readonly Uint8Array[];
  readonly keyEpoch: number;
  readonly pendingMasterKey: Uint8Array;
  readonly generation: number;
}

function writeU16le(out: Uint8Array, offset: number, value: number): void {
  out[offset] = value & 0xff;
  out[offset + 1] = (value >>> 8) & 0xff;
}

function readU32le(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

function writeU32le(out: Uint8Array, offset: number, value: number): void {
  out[offset] = value & 0xff;
  out[offset + 1] = (value >>> 8) & 0xff;
  out[offset + 2] = (value >>> 16) & 0xff;
  out[offset + 3] = (value >>> 24) & 0xff;
}

function writeU64le(out: Uint8Array, offset: number, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`u64 field must be a non-negative safe integer, got ${String(value)}`);
  }
  new DataView(out.buffer, out.byteOffset, out.byteLength).setBigUint64(offset, BigInt(value), true);
}

function readU64le(bytes: Uint8Array, offset: number): number {
  const value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(
    offset,
    true,
  );
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`u64 field at ${String(offset)} exceeds the safe integer range`);
  }
  return Number(value);
}

export function encodeSlotHeader(header: SlotHeader): Uint8Array {
  if (header.masterKey.length !== KEY_BYTES) {
    throw new Error(`MK must be ${String(KEY_BYTES)} bytes, got ${String(header.masterKey.length)}`);
  }
  if (header.dbKeySalt.length !== DB_KEY_SALT_BYTES) {
    throw new Error(
      `db_key_salt must be ${String(DB_KEY_SALT_BYTES)} bytes, got ${String(header.dbKeySalt.length)}`,
    );
  }
  if (header.credIds.length !== CRED_ID_COUNT) {
    throw new Error(`expected ${String(CRED_ID_COUNT)} credential id slots`);
  }
  if ((header.flags & WITHDRAWN_FLAG_BITS) !== 0) {
    throw new Error(
      'flags bits 0 and 1 are withdrawn: a vault may not record its own role',
    );
  }

  const out = new Uint8Array(SLOT_HEADER_PLAINTEXT_BYTES);
  out.set(SLOT_HEADER_MAGIC, OFF.magic);
  writeU16le(out, OFF.version, header.version);
  out.set(header.masterKey, OFF.masterKey);
  out.set(header.dbKeySalt, OFF.dbKeySalt);
  writeU64le(out, OFF.dbSize, header.dbSize);
  writeU64le(out, OFF.walSize, header.walSize);
  writeU32le(out, OFF.flags, header.flags);
  writeU64le(out, OFF.createdAt, header.createdAt);

  header.credIds.forEach((id, i) => {
    if (id.length !== CRED_ID_BYTES) {
      throw new Error(`credential id ${String(i)} must be ${String(CRED_ID_BYTES)} bytes`);
    }
    out.set(id, OFF.credIds + i * CRED_ID_BYTES);
  });

  if (!Number.isInteger(header.keyEpoch) || header.keyEpoch < 0 || header.keyEpoch > 0xffff_ffff) {
    throw new RangeError(`key_epoch must fit a u32, got ${String(header.keyEpoch)}`);
  }
  writeU32le(out, OFF.keyEpoch, header.keyEpoch);

  if (header.pendingMasterKey.length !== KEY_BYTES) {
    throw new Error(
      `pending_master_key must be ${String(KEY_BYTES)} bytes, got ${String(header.pendingMasterKey.length)}`,
    );
  }
  out.set(header.pendingMasterKey, OFF.pendingMasterKey);
  writeU64le(out, OFF.generation, header.generation);

  return out;
}

export function decodeSlotHeader(plaintext: Uint8Array): SlotHeader | null {
  if (plaintext.length !== SLOT_HEADER_PLAINTEXT_BYTES) return null;
  if (!bytesEqual(plaintext.subarray(0, SLOT_HEADER_MAGIC.length), SLOT_HEADER_MAGIC)) return null;

  try {
    const credIds: Uint8Array[] = [];
    for (let i = 0; i < CRED_ID_COUNT; i++) {
      const at = OFF.credIds + i * CRED_ID_BYTES;
      credIds.push(plaintext.slice(at, at + CRED_ID_BYTES));
    }
    return {
      version: plaintext[OFF.version]! | (plaintext[OFF.version + 1]! << 8),
      masterKey: plaintext.slice(OFF.masterKey, OFF.masterKey + KEY_BYTES),
      dbKeySalt: plaintext.slice(OFF.dbKeySalt, OFF.dbKeySalt + DB_KEY_SALT_BYTES),
      dbSize: readU64le(plaintext, OFF.dbSize),
      walSize: readU64le(plaintext, OFF.walSize),
      flags: readU32le(plaintext, OFF.flags) & ~WITHDRAWN_FLAG_BITS,
      createdAt: readU64le(plaintext, OFF.createdAt),
      credIds,
      keyEpoch: readU32le(plaintext, OFF.keyEpoch),
      pendingMasterKey: plaintext.slice(
        OFF.pendingMasterKey,
        OFF.pendingMasterKey + KEY_BYTES,
      ),
      generation: readU64le(plaintext, OFF.generation),
    };
  } catch {
    return null;
  }
}

export function sealSlotHeader(
  headerKey: Uint8Array,
  header: SlotHeader,
  randomBytes: RandomBytesFn,
): Uint8Array {
  if (headerKey.length !== KEY_BYTES) {
    throw new Error(`K_hdr must be ${String(KEY_BYTES)} bytes, got ${String(headerKey.length)}`);
  }
  const nonce = checkedRandomBytes(randomBytes, SLOT_HEADER_NONCE_BYTES);
  const ciphertext = xchacha20poly1305(headerKey, nonce).encrypt(encodeSlotHeader(header));

  const block = new Uint8Array(SLOT_HEADER_NONCE_BYTES + SLOT_HEADER_CIPHERTEXT_BYTES);
  block.set(nonce, 0);
  block.set(ciphertext, SLOT_HEADER_NONCE_BYTES);
  return block;
}

export function openSlotHeader(headerKey: Uint8Array, block: Uint8Array): SlotHeader | null {
  if (headerKey.length !== KEY_BYTES) return null;
  if (block.length < SLOT_HEADER_NONCE_BYTES + TAG_BYTES) return null;
  try {
    const plaintext = xchacha20poly1305(
      headerKey,
      block.subarray(0, SLOT_HEADER_NONCE_BYTES),
    ).decrypt(block.subarray(SLOT_HEADER_NONCE_BYTES));
    return decodeSlotHeader(plaintext);
  } catch {
    return null;
  }
}

export function newSlotHeader(
  randomBytes: RandomBytesFn,
  masterKey: Uint8Array,
  createdAt: number,
  flags = 0,
): SlotHeader {
  const credIds: Uint8Array[] = [];
  for (let i = 0; i < CRED_ID_COUNT; i++) {
    credIds.push(checkedRandomBytes(randomBytes, CRED_ID_BYTES));
  }
  return {
    version: SLOT_HEADER_VERSION,
    masterKey,
    dbKeySalt: checkedRandomBytes(randomBytes, DB_KEY_SALT_BYTES),
    dbSize: 0,
    walSize: 0,
    flags,
    createdAt,
    credIds,
    keyEpoch: INITIAL_KEY_EPOCH,
    pendingMasterKey: checkedRandomBytes(randomBytes, KEY_BYTES),
    generation: 0,
  };
}
