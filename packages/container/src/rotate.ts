import {
  rotateMasterKey as mintMasterKey,
  type Argon2idFn,
  type RandomBytesFn,
} from '@wrenmi/core';

import { readAt, readContainerSnapshot } from './file.js';
import type { SlotGeometry } from './geometry.js';
import { commitSlotMetadata } from './metadata.js';
import { DB_KEY_SALT_BYTES, SLOT_FLAGS, type SlotHeader } from './slot-header.js';
import { unlockContainer, type KeyAnswer, type UnlockFactors } from './unlock.js';
import { rotationHeadroomOf, type RotationHeadroom } from './usage.js';
import { mountSlot, type MountedSlot, type SlotSizes } from './vfs.js';

export class RotationHeadroomError extends Error {
  constructor(
    readonly slot: number,
    readonly headroom: RotationHeadroom,
  ) {
    super(
      `slot ${String(slot)} is too full to rotate its master key: rewriting the database needs ` +
        `${String(headroom.databaseBytes)} bytes to pass through a write-ahead log that holds ` +
        `${String(headroom.walCapacityBytes)}, short by ${String(headroom.shortfallBytes)}. ` +
        `A larger container or fewer entries; compaction cannot help, because it needs the same room.`,
    );
    this.name = 'RotationHeadroomError';
  }
}

export type ReencryptFn = (
  slot: MountedSlot,
  keys: { readonly oldMasterKey: Uint8Array; readonly newMasterKey: Uint8Array },
) => void | Promise<void>;

export const NO_MASTER_KEY_RECORDS = 'no-master-key-records';

export interface RotateOptions {
  readonly path: string;
  readonly password: Uint8Array;
  readonly argon2id: Argon2idFn;
  readonly randomBytes: RandomBytesFn;
  readonly factors?: UnlockFactors;
  readonly keyAnswer?: KeyAnswer;
  readonly reencrypt: ReencryptFn | typeof NO_MASTER_KEY_RECORDS;
}

export interface RotateResult {
  readonly slot: number;
  readonly keyEpoch: number;
  readonly sizes: SlotSizes;
}

export function sizesOf(header: SlotHeader): SlotSizes {
  return { dbSize: header.dbSize, walSize: header.walSize, journalSize: 0 };
}

async function writeHeader(
  path: string,
  slotGeometry: SlotGeometry,
  opened: { readonly headerKey: Uint8Array; readonly factors?: readonly Uint8Array[] },
  header: SlotHeader,
  randomBytes: RandomBytesFn,
): Promise<SlotHeader> {
  return commitSlotMetadata({
    path,
    slot: slotGeometry,
    headerKey: opened.headerKey,
    header,
    randomBytes,
    ...(opened.factors === undefined ? {} : { opener: opened.factors }),
  });
}

async function rekeyDatabase(
  path: string,
  options: RotateOptions,
  header: SlotHeader,
  newMasterKey: Uint8Array,
  slotGeometry: Parameters<typeof mountSlot>[0]['slot'],
  slotIndex: number,
): Promise<{ readonly sizes: SlotSizes; readonly dbKeySalt: Uint8Array }> {
  const mounted = mountSlot({ path, slot: slotGeometry, header, sizes: sizesOf(header) });
  try {
    if (options.reencrypt !== NO_MASTER_KEY_RECORDS) {
      await options.reencrypt(mounted, {
        oldMasterKey: header.masterKey,
        newMasterKey,
      });

    }
    mounted.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    mounted.exec('VACUUM');
    const dbKeySalt = mounted.rekey(newMasterKey);
    return { sizes: mounted.close(), dbKeySalt };
  } catch (error) {
    let full: RotationHeadroom | undefined;
    try {
      full = rotationHeadroomOf(slotGeometry, mounted);
    } catch { /* ignored */ }
    try {
      mounted.close();
    } catch { /* ignored */ }
    if (full !== undefined && !full.canRotate) {
      throw new RotationHeadroomError(slotIndex, full);
    }
    throw error;
  }
}

export async function rotateMasterKey(options: RotateOptions): Promise<RotateResult | null> {
  const { path, password, argon2id, randomBytes, factors = {}, keyAnswer } = options;

  const snapshot = await readContainerSnapshot(path);
  const opened = await unlockContainer({
    read: snapshot.read,
    fileSize: snapshot.fileSize,
    password,
    argon2id,
    factors,
    ...(keyAnswer === undefined ? {} : { keyAnswer }),
  });
  if (opened === null) return null;

  const slotGeometry = snapshot.geometry.slots[opened.slot]!;

  const headroom = mountSlot({
    path,
    slot: slotGeometry,
    header: opened.header,
    sizes: sizesOf(opened.header),
  });
  let measured: RotationHeadroom;
  try {
    measured = rotationHeadroomOf(slotGeometry, headroom);
  } finally {
    headroom.close();
  }
  if (!measured.canRotate) throw new RotationHeadroomError(opened.slot, measured);

  const { masterKey: newMasterKey, keyEpoch } = mintMasterKey(
    randomBytes,
    opened.header.keyEpoch,
  );

  const pending: SlotHeader = {
    ...opened.header,
    pendingMasterKey: newMasterKey,
    flags: opened.header.flags | SLOT_FLAGS.rotationPending,
  };
  await writeHeader(path, slotGeometry, opened, pending, randomBytes);

  const { sizes, dbKeySalt } = await rekeyDatabase(
    path,
    options,
    pending,
    newMasterKey,
    slotGeometry,
    opened.slot,
  );

  const rotated: SlotHeader = {
    ...opened.header,
    masterKey: newMasterKey,
    dbKeySalt,
    keyEpoch,
    dbSize: sizes.dbSize,
    walSize: sizes.walSize,
    pendingMasterKey: randomBytes(newMasterKey.length),
    flags: opened.header.flags & ~SLOT_FLAGS.rotationPending,
  };
  await writeHeader(path, slotGeometry, opened, rotated, randomBytes);

  return { slot: opened.slot, keyEpoch, sizes };
}

export interface ResumeResult {
  readonly slot: number;
  readonly resumed: boolean;
  readonly databaseWas: 'old' | 'new' | 'neither';
  readonly keyEpoch: number;
}

export async function resumeRotation(options: {
  readonly path: string;
  readonly password: Uint8Array;
  readonly argon2id: Argon2idFn;
  readonly randomBytes: RandomBytesFn;
  readonly factors?: UnlockFactors;
  readonly keyAnswer?: KeyAnswer;
}): Promise<ResumeResult | null> {
  const { path, password, argon2id, randomBytes, factors = {}, keyAnswer } = options;

  const snapshot = await readContainerSnapshot(path);
  const opened = await unlockContainer({
    read: snapshot.read,
    fileSize: snapshot.fileSize,
    password,
    argon2id,
    factors,
    ...(keyAnswer === undefined ? {} : { keyAnswer }),
  });
  if (opened === null) return null;

  const { result } = await settlePendingRotation({
    path,
    slotGeometry: snapshot.geometry.slots[opened.slot]!,
    opened,
    randomBytes,
  });
  return result;
}

async function completeRekey(args: {
  readonly path: string;
  readonly slotGeometry: Parameters<typeof mountSlot>[0]['slot'];
  readonly opened: {
    readonly slot: number;
    readonly headerKey: Uint8Array;
    readonly factors?: readonly Uint8Array[];
  };
  readonly header: SlotHeader;
  readonly randomBytes: RandomBytesFn;
}): Promise<{ readonly result: ResumeResult; readonly header: SlotHeader }> {
  const { path, slotGeometry, opened, header, randomBytes } = args;

  const mounted = mountSlot({ path, slot: slotGeometry, header, sizes: sizesOf(header) });
  let sizes: SlotSizes;
  let dbKeySalt: Uint8Array;
  try {
    mounted.exec('VACUUM');
    dbKeySalt = mounted.rekey(header.pendingMasterKey);
    sizes = mounted.close();
  } catch {
    try {
      mounted.close();
    } catch { /* ignored */ }
    return {
      result: {
        slot: opened.slot,
        resumed: false,
        databaseWas: 'old',
        keyEpoch: header.keyEpoch,
      },
      header,
    };
  }

  const finished: SlotHeader = {
    ...header,
    masterKey: header.pendingMasterKey,
    dbKeySalt,
    keyEpoch: header.keyEpoch + 1,
    dbSize: sizes.dbSize,
    walSize: sizes.walSize,
    pendingMasterKey: randomBytes(header.pendingMasterKey.length),
    flags: header.flags & ~SLOT_FLAGS.rotationPending,
  };
  await writeHeader(path, slotGeometry, opened, finished, randomBytes);
  return {
    result: {
      slot: opened.slot,
      resumed: true,
      databaseWas: 'new',
      keyEpoch: finished.keyEpoch,
    },
    header: finished,
  };
}

export async function settlePendingRotation(args: {
  readonly path: string;
  readonly slotGeometry: Parameters<typeof mountSlot>[0]['slot'];
  readonly opened: {
    readonly slot: number;
    readonly headerKey: Uint8Array;
    readonly header: SlotHeader;
    readonly factors?: readonly Uint8Array[];
  };
  readonly randomBytes: RandomBytesFn;
}): Promise<{ readonly result: ResumeResult; readonly header: SlotHeader }> {
  const { path, slotGeometry, opened, randomBytes } = args;
  const header = opened.header;
  const sizes = sizesOf(header);

  if ((header.flags & SLOT_FLAGS.rotationPending) === 0) {
    return {
      result: {
        slot: opened.slot,
        resumed: false,
        databaseWas: 'old',
        keyEpoch: header.keyEpoch,
      },
      header,
    };
  }

  const opensWith = (masterKey: Uint8Array, dbKeySalt: Uint8Array): boolean => {
    try {
      mountSlot({
        path,
        slot: slotGeometry,
        header: { ...header, masterKey, dbKeySalt },
        sizes,
        regionMasterKey: header.masterKey,
      }).close();
      return true;
    } catch {
      return false;
    }
  };

  const onDiskSalt = await readAt(
    path,
    slotGeometry.offset + slotGeometry.subRegions.metaBytes,
    DB_KEY_SALT_BYTES,
  );

  const recordEpochOf = (): number => {
    try {
      const mounted = mountSlot({ path, slot: slotGeometry, header, sizes });
      try {
        const value = mounted.query('PRAGMA application_id')[0]?.[0];
        return typeof value === 'number' ? value : 0;
      } finally {
        mounted.close();
      }
    } catch {
      return 0;
    }
  };

  if (opensWith(header.masterKey, header.dbKeySalt)) {
    if (recordEpochOf() === header.keyEpoch + 1) {
      return completeRekey({ path, slotGeometry, opened, header, randomBytes });
    }

    const cleared: SlotHeader = {
      ...header,
      flags: header.flags & ~SLOT_FLAGS.rotationPending,
    };
    await writeHeader(path, slotGeometry, opened, cleared, randomBytes);
    return {
      result: {
        slot: opened.slot,
        resumed: true,
        databaseWas: 'old',
        keyEpoch: header.keyEpoch,
      },
      header: cleared,
    };
  }

  const newSalt = [header.dbKeySalt, onDiskSalt].find((salt) =>
    opensWith(header.pendingMasterKey, salt),
  );
  if (newSalt !== undefined) {
    const finished: SlotHeader = {
      ...header,
      masterKey: header.pendingMasterKey,
      dbKeySalt: newSalt,
      keyEpoch: header.keyEpoch + 1,
      pendingMasterKey: randomBytes(header.pendingMasterKey.length),
      flags: header.flags & ~SLOT_FLAGS.rotationPending,
    };
    await writeHeader(path, slotGeometry, opened, finished, randomBytes);
    return {
      result: {
        slot: opened.slot,
        resumed: true,
        databaseWas: 'new',
        keyEpoch: finished.keyEpoch,
      },
      header: finished,
    };
  }

  return {
    result: {
      slot: opened.slot,
      resumed: false,
      databaseWas: 'neither',
      keyEpoch: header.keyEpoch,
    },
    header,
  };
}
