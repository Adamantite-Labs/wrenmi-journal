import { checkedRandomBytes, type RandomBytesFn } from '../crypto/random.js';
import { ID_BYTES } from '../crypto/envelope.js';
import type { HlcTimestamp } from '../clock/hlc.js';

export { ID_BYTES };

export const INITIAL_KEY_EPOCH = 0;

export interface RecordIdentity {
  readonly docId: Uint8Array;
  readonly hlc: HlcTimestamp;
  readonly keyEpoch: number;
  readonly deletedAt: number | null;
}

export function newDocId(randomBytes: RandomBytesFn): Uint8Array {
  return checkedRandomBytes(randomBytes, ID_BYTES);
}

export function newRecordIdentity(
  randomBytes: RandomBytesFn,
  hlc: HlcTimestamp,
  keyEpoch: number = INITIAL_KEY_EPOCH,
): RecordIdentity {
  return { docId: newDocId(randomBytes), hlc, keyEpoch, deletedAt: null };
}

export function isDeleted(identity: RecordIdentity): boolean {
  return identity.deletedAt !== null;
}

export function tombstone(
  identity: RecordIdentity,
  hlc: HlcTimestamp,
  deletedAtMs: number,
): RecordIdentity {
  if (!Number.isInteger(deletedAtMs) || deletedAtMs < 0) {
    throw new RangeError(`deletedAt must be a non-negative integer, got ${String(deletedAtMs)}`);
  }
  return { ...identity, hlc, deletedAt: deletedAtMs };
}

export function restore(identity: RecordIdentity, hlc: HlcTimestamp): RecordIdentity {
  return { ...identity, hlc, deletedAt: null };
}
