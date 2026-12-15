import {
  AUTH_WRAPS_PER_SLOT,
  KEY_RECORD_BYTES,
  ascii,
  bytesEqual,
  deriveKek,
  deriveKeyRecordKey,
  openKeyRecord,
  sealKeyRecord,
  type KeyRecord,
  type RandomBytesFn,
} from '@wrenmi/core';

import { readContainerSnapshot, writeAt } from './file.js';
import { KEY_RECORD_BLOCKS, MAX_KEYS_PER_SLOT, SLOT_META_BYTES, keyRecordOffset } from './geometry.js';
import { commitSlotMetadata, readSlotMetadata } from './metadata.js';
import { positionsOpening } from './slot-copies.js';
import { CRED_ID_BYTES, type SlotHeader } from './slot-header.js';

const KEY_MARKER_V1 = ascii('WJKEY001');
const KEY_MARKER = ascii('WJKEY002');

export interface KeyWrap {
  readonly wrap: number;
  readonly block: number;
  readonly addedAt: number;
  readonly touchOnly: boolean;
}

const AT_BLOCK = KEY_MARKER.length;
const AT_ADDED = AT_BLOCK + 1;
const AT_FLAGS = AT_ADDED + 8;

export function keyWrapsOf(header: SlotHeader): KeyWrap[] {
  const found: KeyWrap[] = [];
  header.credIds.forEach((entry, wrap) => {
    const block = entry[AT_BLOCK]!;
    const marker = entry.subarray(0, KEY_MARKER.length);
    const v2 = bytesEqual(marker, KEY_MARKER);
    if ((v2 || bytesEqual(marker, KEY_MARKER_V1)) && block < KEY_RECORD_BLOCKS) {
      const view = new DataView(entry.buffer, entry.byteOffset + AT_ADDED, 8);
      found.push({ wrap, block, addedAt: Number(view.getBigUint64(0)), touchOnly: v2 && (entry[AT_FLAGS]! & 1) === 1 });
    }
  });
  return found;
}

function withKeyEntry(
  header: SlotHeader,
  wrap: number,
  key: { readonly block: number; readonly addedAt: number; readonly touchOnly: boolean } | null,
  randomBytes: RandomBytesFn,
): SlotHeader {
  const entry = randomBytes(CRED_ID_BYTES);
  if (key !== null) {
    entry.set(KEY_MARKER, 0);
    entry[AT_BLOCK] = key.block;
    new DataView(entry.buffer, entry.byteOffset + AT_ADDED, 8).setBigUint64(0, BigInt(key.addedAt));
    entry[AT_FLAGS] = key.touchOnly ? 1 : 0;
  }
  return { ...header, credIds: header.credIds.map((old, i) => (i === wrap ? entry : old)) };
}

export interface JournalAccess {
  readonly path: string;
  readonly slot: number;
  readonly headerKey: Uint8Array;
  readonly header: SlotHeader;
  readonly kPw: Uint8Array;
  readonly opener: readonly Uint8Array[];
  readonly randomBytes: RandomBytesFn;
}

export class KeyLimitError extends Error {
  constructor() {
    super(`a journal holds at most ${String(MAX_KEYS_PER_SLOT)} security keys`);
    this.name = 'KeyLimitError';
  }
}

async function geometryOf(path: string, slot: number) {
  const snapshot = await readContainerSnapshot(path);
  const geometry = snapshot.geometry.slots[slot];
  if (geometry === undefined) throw new RangeError(`slot ${String(slot)} is not in this container`);
  return geometry;
}

async function usedWraps(access: JournalAccess): Promise<Set<number>> {
  const geometry = await geometryOf(access.path, access.slot);
  const current = await readSlotMetadata(access.path, geometry, access.headerKey);
  const used = new Set(keyWrapsOf(access.header).map((k) => k.wrap));
  const recovery = recoveryWrapOf(access.header);
  if (recovery !== null) used.add(recovery);
  for (const kek of [deriveKek([access.kPw]), deriveKek(access.opener)]) {
    for (const copy of [current.primary.block, current.mirror.block]) {
      for (const wrap of positionsOpening(kek, access.slot, access.headerKey, copy)) used.add(wrap);
    }
    kek.fill(0);
  }
  return used;
}

async function writeRecord(access: JournalAccess, kPw: Uint8Array, block: number, record: KeyRecord): Promise<void> {
  const whole = access.randomBytes(SLOT_META_BYTES);
  whole.set(sealKeyRecord(record, deriveKeyRecordKey(kPw, access.slot, block), access.randomBytes), 0);
  await writeAt(access.path, keyRecordOffset(access.slot, block), whole);
}

async function clearRecord(access: JournalAccess, block: number): Promise<void> {
  await writeAt(access.path, keyRecordOffset(access.slot, block), access.randomBytes(SLOT_META_BYTES));
}

function freeBlock(header: SlotHeader): number {
  const taken = new Set(keyWrapsOf(header).map((k) => k.block));
  for (let block = 0; block < KEY_RECORD_BLOCKS; block++) if (!taken.has(block)) return block;
  throw new KeyLimitError();
}

export async function addKey(
  access: JournalAccess,
  key: { readonly record: KeyRecord; readonly secret: Uint8Array; readonly addedAt?: number },
): Promise<{ readonly header: SlotHeader; readonly key: KeyWrap }> {
  const addedAt = key.addedAt ?? Date.now();
  if (keyWrapsOf(access.header).length >= MAX_KEYS_PER_SLOT) throw new KeyLimitError();
  const used = await usedWraps(access);
  let wrap = -1;
  for (let w = 0; w < AUTH_WRAPS_PER_SLOT && wrap < 0; w++) if (!used.has(w)) wrap = w;
  if (wrap < 0) throw new KeyLimitError();
  const block = freeBlock(access.header);

  await writeRecord(access, access.kPw, block, key.record);
  const geometry = await geometryOf(access.path, access.slot);
  const current = await readSlotMetadata(access.path, geometry, access.headerKey);
  const passwordKek = deriveKek([access.kPw]);
  const passwordOnly = [
    ...new Set([
      ...positionsOpening(passwordKek, access.slot, access.headerKey, current.primary.block),
      ...positionsOpening(passwordKek, access.slot, access.headerKey, current.mirror.block),
    ]),
  ].filter((w) => w !== wrap);
  passwordKek.fill(0);
  const kek = deriveKek([access.kPw, key.secret]);
  const header = await commitSlotMetadata({
    path: access.path,
    slot: geometry,
    headerKey: access.headerKey,
    header: withKeyEntry(access.header, wrap, { block, addedAt, touchOnly: touchOnlyOf(key.record) }, access.randomBytes),
    randomBytes: access.randomBytes,
    seal: { kek, positions: [wrap] },
    clear: passwordOnly,
    opener: access.opener,
  });
  kek.fill(0);
  return { header, key: { wrap, block, addedAt, touchOnly: touchOnlyOf(key.record) } };
}

/** Reads and writes what addKey does, and changes nothing. */
export async function keepKeys(access: JournalAccess): Promise<SlotHeader> {
  await usedWraps(access);
  await clearRecord(access, freeBlock(access.header));
  const geometry = await geometryOf(access.path, access.slot);
  await readSlotMetadata(access.path, geometry, access.headerKey);
  return commitSlotMetadata({
    path: access.path,
    slot: geometry,
    headerKey: access.headerKey,
    header: access.header,
    randomBytes: access.randomBytes,
    opener: access.opener,
  });
}

export async function removeKey(
  access: JournalAccess,
  wrap: number,
): Promise<{ readonly header: SlotHeader; readonly passwordAdded: boolean }> {
  const keys = keyWrapsOf(access.header);
  const target = keys.find((k) => k.wrap === wrap);
  if (target === undefined) throw new RangeError(`wrap ${String(wrap)} is not a key of this journal`);

  const geometry = await geometryOf(access.path, access.slot);
  const current = await readSlotMetadata(access.path, geometry, access.headerKey);
  const passwordKek = deriveKek([access.kPw]);
  const passwordWraps = new Set([
    ...positionsOpening(passwordKek, access.slot, access.headerKey, current.primary.block),
    ...positionsOpening(passwordKek, access.slot, access.headerKey, current.mirror.block),
  ]);
  const passwordAdded = passwordWraps.size === 0 && keys.length === 1;

  const header = await commitSlotMetadata({
    path: access.path,
    slot: geometry,
    headerKey: access.headerKey,
    header: withKeyEntry(access.header, wrap, null, access.randomBytes),
    randomBytes: access.randomBytes,
    ...(passwordAdded ? { seal: { kek: passwordKek, positions: [wrap] } } : { clear: [wrap] }),
    opener: access.opener,
  });
  passwordKek.fill(0);
  await clearRecord(access, target.block);
  return { header, passwordAdded };
}

export interface RegisteredKey extends KeyWrap {
  readonly record: KeyRecord;
}

function touchOnlyOf(record: KeyRecord): boolean {
  return !record.pinUsed;
}

export async function registeredKeys(access: Pick<JournalAccess, 'path' | 'slot' | 'header' | 'kPw'>): Promise<RegisteredKey[]> {
  const snapshot = await readContainerSnapshot(access.path);
  return keyWrapsOf(access.header).map(({ wrap, block, addedAt, touchOnly }) => ({
    wrap,
    block,
    addedAt,
    touchOnly,
    record: openKeyRecord(
      snapshot.read(keyRecordOffset(access.slot, block), KEY_RECORD_BYTES),
      deriveKeyRecordKey(access.kPw, access.slot, block),
    ),
  }));
}

export async function moveKeyToPassword(
  access: JournalAccess,
  key: RegisteredKey,
  newKpw: Uint8Array,
  secret: Uint8Array,
  record: KeyRecord = key.record,
): Promise<SlotHeader> {
  const block = freeBlock(access.header);
  await writeRecord(access, newKpw, block, record);
  const kek = deriveKek([newKpw, secret]);
  const header = await commitSlotMetadata({
    path: access.path,
    slot: await geometryOf(access.path, access.slot),
    headerKey: access.headerKey,
    header: withKeyEntry(access.header, key.wrap, { block, addedAt: key.addedAt, touchOnly: touchOnlyOf(record) }, access.randomBytes),
    randomBytes: access.randomBytes,
    seal: { kek, positions: [key.wrap] },
    opener: access.opener,
  });
  kek.fill(0);
  await clearRecord(access, key.block);
  return header;
}

export async function setKeyTouchOnly(
  access: JournalAccess,
  key: RegisteredKey,
  touchOnly: boolean,
  secret: Uint8Array,
): Promise<SlotHeader> {
  return moveKeyToPassword(access, key, access.kPw, secret, { ...key.record, pinUsed: !touchOnly });
}

const RECOVERY_MARKER = ascii('WJRCV001');

export function recoveryWrapOf(header: SlotHeader): number | null {
  const at = header.credIds.findIndex((entry) => bytesEqual(entry.subarray(0, RECOVERY_MARKER.length), RECOVERY_MARKER));
  return at < 0 ? null : at;
}

function withRecoveryEntry(header: SlotHeader, wrap: number, on: boolean, randomBytes: RandomBytesFn): SlotHeader {
  const entry = randomBytes(CRED_ID_BYTES);
  if (on) entry.set(RECOVERY_MARKER, 0);
  return { ...header, credIds: header.credIds.map((old, i) => (i === wrap ? entry : old)) };
}

export async function setRecoveryKey(access: JournalAccess, recoveryKey: Uint8Array): Promise<SlotHeader> {
  const previous = recoveryWrapOf(access.header);
  const used = await usedWraps(access);
  if (previous !== null) used.add(previous);
  let wrap = -1;
  for (let w = 0; w < AUTH_WRAPS_PER_SLOT && wrap < 0; w++) if (!used.has(w)) wrap = w;
  if (wrap < 0) throw new KeyLimitError();

  let header = withRecoveryEntry(access.header, wrap, true, access.randomBytes);
  if (previous !== null) header = withRecoveryEntry(header, previous, false, access.randomBytes);
  const kek = deriveKek([recoveryKey]);
  const written = await commitSlotMetadata({
    path: access.path,
    slot: await geometryOf(access.path, access.slot),
    headerKey: access.headerKey,
    header,
    randomBytes: access.randomBytes,
    seal: { kek, positions: [wrap] },
    ...(previous === null ? {} : { clear: [previous] }),
    opener: access.opener,
  });
  kek.fill(0);
  return written;
}

/** Reads and writes what setRecoveryKey does, and changes nothing. */
export async function keepRecoveryKey(access: JournalAccess): Promise<SlotHeader> {
  await usedWraps(access);
  return commitSlotMetadata({
    path: access.path,
    slot: await geometryOf(access.path, access.slot),
    headerKey: access.headerKey,
    header: access.header,
    randomBytes: access.randomBytes,
    opener: access.opener,
  });
}

export async function removeRecoveryKey(access: JournalAccess): Promise<SlotHeader> {
  const wrap = recoveryWrapOf(access.header);
  if (wrap === null) return access.header;
  return commitSlotMetadata({
    path: access.path,
    slot: await geometryOf(access.path, access.slot),
    headerKey: access.headerKey,
    header: withRecoveryEntry(access.header, wrap, false, access.randomBytes),
    randomBytes: access.randomBytes,
    clear: [wrap],
    opener: access.opener,
  });
}

export async function replacePasswordWithRecovery(options: {
  readonly path: string;
  readonly slot: number;
  readonly headerKey: Uint8Array;
  readonly header: SlotHeader;
  readonly recoveryKey: Uint8Array;
  readonly newKpw: Uint8Array;
  readonly randomBytes: RandomBytesFn;
}): Promise<SlotHeader> {
  const { path, slot, headerKey, recoveryKey, newKpw, randomBytes } = options;
  const recoveryWrap = recoveryWrapOf(options.header);
  if (recoveryWrap === null) throw new RangeError('this journal has no recovery words');
  const geometry = await geometryOf(path, slot);
  const keys = keyWrapsOf(options.header);

  let header = options.header;
  for (const key of keys) header = withKeyEntry(header, key.wrap, null, randomBytes);
  const recoveryKek = deriveKek([recoveryKey]);
  header = await commitSlotMetadata({
    path,
    slot: geometry,
    headerKey,
    header,
    randomBytes,
    freshWraps: true,
    seal: { kek: recoveryKek, positions: [recoveryWrap] },
    opener: [recoveryKey],
  });
  recoveryKek.fill(0);
  for (let block = 0; block < KEY_RECORD_BLOCKS; block++) {
    await writeAt(path, keyRecordOffset(slot, block), randomBytes(SLOT_META_BYTES));
  }

  const passwordWrap = recoveryWrap === 0 ? 1 : 0;
  const passwordKek = deriveKek([newKpw]);
  header = await commitSlotMetadata({
    path,
    slot: geometry,
    headerKey,
    header,
    randomBytes,
    seal: { kek: passwordKek, positions: [passwordWrap] },
    opener: [recoveryKey],
  });
  passwordKek.fill(0);
  return header;
}
