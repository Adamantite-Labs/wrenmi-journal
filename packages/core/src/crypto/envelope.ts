/**
 * Record envelope.
 *
 *     0    4    magic      "WJR1"
 *     4    1    algo       1 = XChaCha20-Poly1305
 *     5    4    key_epoch  u32 little-endian
 *     9    24   nonce      random per record
 *     33   n    ciphertext, Poly1305 tag appended
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

import { ascii, concatBytes, readU32le, u32le } from './bytes.js';
import { KEY_BYTES } from './argon2.js';
import { checkedRandomBytes, type RandomBytesFn } from './random.js';

export const ENVELOPE_MAGIC = ascii('WJR1');

export const ALGO_XCHACHA20_POLY1305 = 1;

export const NONCE_BYTES = 24;

export const TAG_BYTES = 16;

export const HEADER_BYTES = 33;

export const ID_BYTES = 16;

export const LENGTH_PREFIX_BYTES = 4;

export const PADDING_BUCKETS: readonly number[] = Object.freeze([
  256, 1024, 4096, 16384, 65536, 262144, 1048576,
]);

export const MAX_PAYLOAD_BYTES = 1048576 - LENGTH_PREFIX_BYTES;

export interface RecordContext {
  readonly vaultId: Uint8Array;
  readonly docId: Uint8Array;
  readonly keyEpoch: number;
}

function requireId(name: string, value: Uint8Array): void {
  if (value.length !== ID_BYTES) {
    throw new Error(`${name} must be ${String(ID_BYTES)} bytes, got ${String(value.length)}`);
  }
}

/** `magic ‖ algo ‖ key_epoch ‖ vault_id ‖ doc_id` */
export function recordAad(ctx: RecordContext): Uint8Array {
  requireId('vaultId', ctx.vaultId);
  requireId('docId', ctx.docId);
  return concatBytes([
    ENVELOPE_MAGIC,
    new Uint8Array([ALGO_XCHACHA20_POLY1305]),
    u32le(ctx.keyEpoch),
    ctx.vaultId,
    ctx.docId,
  ]);
}

export function bucketFor(length: number): number {
  for (const bucket of PADDING_BUCKETS) {
    if (length <= bucket) return bucket;
  }
  throw new Error(
    `payload of ${String(length)} bytes exceeds the largest bucket; use the attachment path`,
  );
}

export function padPlaintext(plaintext: Uint8Array): Uint8Array {
  if (plaintext.length > MAX_PAYLOAD_BYTES) {
    throw new Error(
      `payload of ${String(plaintext.length)} bytes exceeds ${String(MAX_PAYLOAD_BYTES)}; use the attachment path`,
    );
  }
  const padded = new Uint8Array(bucketFor(plaintext.length + LENGTH_PREFIX_BYTES));
  padded.set(u32le(plaintext.length), 0);
  padded.set(plaintext, LENGTH_PREFIX_BYTES);
  return padded;
}

export function unpadPlaintext(padded: Uint8Array): Uint8Array {
  if (padded.length < LENGTH_PREFIX_BYTES) {
    throw new Error('padded plaintext is shorter than its length prefix');
  }
  const declared = readU32le(padded, 0);
  const available = padded.length - LENGTH_PREFIX_BYTES;
  if (declared > available) {
    throw new Error(
      `declared length ${String(declared)} exceeds the ${String(available)} bytes available`,
    );
  }
  for (let i = LENGTH_PREFIX_BYTES + declared; i < padded.length; i++) {
    if (padded[i] !== 0) throw new Error(`non-zero padding at offset ${String(i)}`);
  }
  return padded.slice(LENGTH_PREFIX_BYTES, LENGTH_PREFIX_BYTES + declared);
}

export function sealRecord(
  key: Uint8Array,
  ctx: RecordContext,
  plaintext: Uint8Array,
  randomBytes: RandomBytesFn,
): Uint8Array {
  if (key.length !== KEY_BYTES) {
    throw new Error(`record key must be ${String(KEY_BYTES)} bytes, got ${String(key.length)}`);
  }
  const nonce = checkedRandomBytes(randomBytes, NONCE_BYTES);
  const aad = recordAad(ctx);
  const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(padPlaintext(plaintext));

  return concatBytes([
    ENVELOPE_MAGIC,
    new Uint8Array([ALGO_XCHACHA20_POLY1305]),
    u32le(ctx.keyEpoch),
    nonce,
    ciphertext,
  ]);
}

export function envelopeKeyEpoch(envelope: Uint8Array): number {
  if (envelope.length < HEADER_BYTES) throw new Error('envelope is shorter than its header');
  return readU32le(envelope, 5);
}

export function openRecord(
  key: Uint8Array,
  ctx: Omit<RecordContext, 'keyEpoch'>,
  envelope: Uint8Array,
): Uint8Array {
  if (key.length !== KEY_BYTES) {
    throw new Error(`record key must be ${String(KEY_BYTES)} bytes, got ${String(key.length)}`);
  }
  if (envelope.length < HEADER_BYTES + TAG_BYTES) {
    throw new Error('envelope is too short to contain a header and a tag');
  }
  const magic = envelope.subarray(0, ENVELOPE_MAGIC.length);
  for (let i = 0; i < ENVELOPE_MAGIC.length; i++) {
    if (magic[i] !== ENVELOPE_MAGIC[i]) throw new Error('not a record envelope: bad magic');
  }
  const algo = envelope[4];
  if (algo !== ALGO_XCHACHA20_POLY1305) {
    throw new Error(`unsupported envelope algorithm ${String(algo)}`);
  }

  const keyEpoch = readU32le(envelope, 5);
  const nonce = envelope.subarray(9, 9 + NONCE_BYTES);
  const ciphertext = envelope.subarray(HEADER_BYTES);
  const aad = recordAad({ ...ctx, keyEpoch });

  return unpadPlaintext(xchacha20poly1305(key, nonce, aad).decrypt(ciphertext));
}
