/** Constant work: never return early. */
import {
  KEY_RECORD_BYTES,
  deriveKek,
  deriveKeyRecordKey,
  deriveKpw,
  keyRecordRpId,
  openKeyRecord,
  trialOpenAllWraps,
  type KeyRecord,
  type Argon2idFn,
  type RandomBytesFn,
} from '@wrenmi/core';

import {
  FILE_SALT_BYTES,
  KEY_RECORD_BLOCKS,
  SLOT_COUNT,
  SLOT_META_BYTES,
  deriveGeometry,
  keyRecordOffset,
} from './geometry.js';
import { judgeCopies } from './slot-copies.js';
import type { SlotHeader } from './slot-header.js';

export type ContainerReader = (offset: number, length: number) => Uint8Array;

export interface UnlockFactors {
  readonly tokenSecrets?: readonly Uint8Array[];
  readonly recoveryKey?: Uint8Array;
}

export interface KeyCandidate {
  readonly rpId: string;
  readonly credentialId: Uint8Array;
  readonly pinUsed: boolean;
}

export type KeyAnswer = (
  candidates: readonly KeyCandidate[],
  salt: Uint8Array,
) => Promise<{ readonly index: number; readonly secret: Uint8Array } | null>;

export const KEY_CANDIDATES = SLOT_COUNT * KEY_RECORD_BLOCKS;

export interface UnlockedSlot {
  readonly slot: number;
  readonly wrap: number;
  readonly headerKey: Uint8Array;
  readonly header: SlotHeader;
  readonly factors: readonly Uint8Array[];
  readonly keyRecord?: { readonly block: number; readonly record: KeyRecord };
  readonly ownKeyRecords?: readonly KeyRecord[];
}

export interface UnlockRequest {
  readonly read: ContainerReader;
  readonly fileSize: number;
  readonly password: Uint8Array;
  readonly argon2id: Argon2idFn;
  readonly factors?: UnlockFactors;
  readonly keyAnswer?: KeyAnswer;
}

/** Factor order is fixed. */
function factorSets(kPw: Uint8Array, factors: UnlockFactors): Uint8Array[][] {
  const sets: Uint8Array[][] = [[kPw]];
  for (const kTok of factors.tokenSecrets ?? []) sets.push([kPw, kTok]);
  if (factors.recoveryKey !== undefined) {
    sets.push([kPw, factors.recoveryKey]);
    sets.push([factors.recoveryKey]);
  }
  return sets;
}

export async function unlockContainer(request: UnlockRequest): Promise<UnlockedSlot | null> {
  const {
    read,
    fileSize,
    password,
    argon2id,
    factors = {},
    keyAnswer,
  } = request;

  const geometry = deriveGeometry(fileSize);
  const fileSalt = read(0, FILE_SALT_BYTES);

  const kPw = await deriveKpw(argon2id, password, fileSalt);

  const keyHit = keyAnswer === undefined ? null : await askKey(keyAnswer, read, fileSalt, kPw);

  const primaryBlocks = geometry.slots.map((slot) => read(slot.offset, SLOT_META_BYTES));
  const mirrorBlocks = geometry.slots.map((slot) => read(slot.mirrorOffset, SLOT_META_BYTES));

  let matched: UnlockedSlot | null = null;
  const sets = factorSets(kPw, factors);
  if (keyHit !== null) sets.unshift([kPw, keyHit.secret]);
  for (const set of sets) {
    const kek = deriveKek(set);
    const candidates = [
      trialOpenAllWraps(kek, primaryBlocks),
      trialOpenAllWraps(kek, mirrorBlocks),
    ];
    for (const wrapMatch of candidates) {
      if (wrapMatch === null || (matched !== null && matched.factors.length >= set.length)) continue;
      const judged = judgeCopies(
        wrapMatch.headerKey,
        primaryBlocks[wrapMatch.slot] ?? new Uint8Array(0),
        mirrorBlocks[wrapMatch.slot] ?? new Uint8Array(0),
      );
      const header = judged.newest?.header ?? null;
      if (header !== null) {
        matched = {
          slot: wrapMatch.slot,
          wrap: wrapMatch.wrap,
          headerKey: wrapMatch.headerKey,
          header,
          factors: set,
          ...(keyHit !== null && set[1] === keyHit.secret && keyHit.slot === wrapMatch.slot
            ? { keyRecord: { block: keyHit.block, record: keyHit.record } }
            : {}),
        };
      }
    }
  }

  if (matched === null) return null;
  const ownKeyRecords = Array.from({ length: KEY_RECORD_BLOCKS }, (_, block) => {
    const whole = new Uint8Array(KEY_RECORD_BYTES);
    whole.set(read(keyRecordOffset(matched.slot, block), KEY_RECORD_BYTES).subarray(0, KEY_RECORD_BYTES));
    return openKeyRecord(whole, deriveKeyRecordKey(kPw, matched.slot, block));
  });
  return { ...matched, ownKeyRecords };
}

export function readerFor(bytes: Uint8Array): ContainerReader {
  return (offset, length) => {
    if (offset < 0 || length <= 0 || offset >= bytes.length) return new Uint8Array(0);
    return bytes.subarray(offset, Math.min(offset + length, bytes.length));
  };
}

export type { RandomBytesFn };

interface KeyHit {
  readonly slot: number;
  readonly block: number;
  readonly record: KeyRecord;
  readonly secret: Uint8Array;
}

async function askKey(
  keyAnswer: KeyAnswer,
  read: ContainerReader,
  fileSalt: Uint8Array,
  kPw: Uint8Array,
): Promise<KeyHit | null> {
  const blocks: Uint8Array[] = [];
  for (let slot = 0; slot < SLOT_COUNT; slot++) {
    for (let block = 0; block < KEY_RECORD_BLOCKS; block++) {
      const bytes = read(keyRecordOffset(slot, block), KEY_RECORD_BYTES);
      const whole = new Uint8Array(KEY_RECORD_BYTES);
      whole.set(bytes.subarray(0, KEY_RECORD_BYTES));
      blocks.push(whole);
    }
  }
  const where: { slot: number; block: number; record: KeyRecord }[] = [];
  for (let slot = 0; slot < SLOT_COUNT; slot++) {
    for (let block = 0; block < KEY_RECORD_BLOCKS; block++) {
      const bytes = blocks[slot * KEY_RECORD_BLOCKS + block]!;
      where.push({ slot, block, record: openKeyRecord(bytes, deriveKeyRecordKey(kPw, slot, block)) });
    }
  }
  const answer = await keyAnswer(
    where.map(({ record }) => ({
      rpId: keyRecordRpId(record.rpSeed),
      credentialId: record.credentialId,
      pinUsed: record.pinUsed,
    })),
    fileSalt,
  );
  if (answer === null) return null;
  const hit = where[answer.index];
  return hit === undefined ? null : { ...hit, secret: answer.secret };
}
