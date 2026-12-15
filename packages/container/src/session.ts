import { bytesEqual, type Argon2idFn, type RandomBytesFn } from '@wrenmi/core';

import { open } from 'node:fs/promises';

import { fillRandom, readAt, readContainerSnapshot, touchAt } from './file.js';
import { tryLockPages, tryUnlockPages } from './secure-memory.js';
import { subRegionsFor, type SlotGeometry } from './geometry.js';
import { commitSlotMetadata, readSlotMetadata, repairSlotMetadata } from './metadata.js';
import { settlePendingRotation, sizesOf, type ResumeResult } from './rotate.js';
import {
  REGION_CIPHER_VERSION,
  SLOT_HEADER_VERSION,
  type SlotHeader,
} from './slot-header.js';
import { unlockContainer, type KeyAnswer, type UnlockFactors } from './unlock.js';
import type { KeyRecord } from '@wrenmi/core';
import type { CreatedVault } from './vault.js';
import { mountSlot, type MountedSlot, type SlotSizes } from './vfs.js';

export interface VaultSession {
  readonly slot: number;
  readonly header: SlotHeader;
  readonly headerKey: Uint8Array;
  readonly rotation?: ResumeResult;
  readonly ownKeyRecords?: readonly KeyRecord[];
}

export interface OpenVaultOptions {
  readonly path: string;
  readonly password: Uint8Array;
  readonly argon2id: Argon2idFn;
  readonly randomBytes: RandomBytesFn;
  readonly factors?: UnlockFactors;
  readonly keyAnswer?: KeyAnswer;
}

export interface VaultResult<T> {
  readonly result: T;
  readonly session: VaultSession;
  readonly sizes: SlotSizes;
}

export interface OpenVault {
  readonly db: MountedSlot;
  readonly session: VaultSession;
  readonly geometry: SlotGeometry;
  readonly keyPagesLocked: boolean;
  close(): Promise<SlotSizes>;
}

export async function openVault(options: OpenVaultOptions): Promise<OpenVault | null> {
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

  const repaired = await repairSlotMetadata({
    path,
    slot: slotGeometry,
    headerKey: opened.headerKey,
    factors: opened.factors,
    randomBytes,
  });
  const settled = await settlePendingRotation({
    path,
    slotGeometry,
    opened: { ...opened, header: repaired.header },
    randomBytes,
  });
  const header = settled.header;

  if (settled.result.databaseWas === 'neither') {
    throw new Error(
      'a rotation was interrupted and the database opens under neither the old nor the new key',
    );
  }

  const session: VaultSession = {
    slot: opened.slot,
    header,
    headerKey: opened.headerKey,
    ...(settled.result.resumed ? { rotation: settled.result } : {}),
    ...(opened.ownKeyRecords === undefined ? {} : { ownKeyRecords: opened.ownKeyRecords }),
  };

  return mountForSession(path, slotGeometry, session, randomBytes);
}

async function mountForSession(
  path: string,
  slotGeometry: SlotGeometry,
  given: VaultSession,
  randomBytes: RandomBytesFn,
): Promise<OpenVault> {
  const session =
    given.header.dbSize === 0
      ? await establishDatabase(path, slotGeometry, given, randomBytes)
      : given;
  const mounted = mountSlot({
    path,
    slot: slotGeometry,
    header: session.header,
    sizes: sizesOf(session.header),
  });
  try {
    await maskPage1Header(path, slotGeometry, session.header, mounted);
    await touchAt(path, slotGeometry.offset);
  } catch (error) {
    mounted.close();
    throw error;
  }
  let closed: SlotSizes | undefined;

  const pinned =
    tryLockPages(session.header.masterKey).locked && tryLockPages(session.headerKey).locked;

  return {
    db: mounted,
    session,
    geometry: slotGeometry,
    keyPagesLocked: pinned,
    close: async () => {
      if (closed !== undefined) return closed;
      const sizes = mounted.close();
      closed = sizes;
      try {
        if (sizes.journalSize !== 0) {
          throw new Error(
            `slot closed with a ${String(sizes.journalSize)}-byte rollback journal, which nothing records`,
          );
        }
        const onDisk = await readSlotMetadata(path, slotGeometry, session.headerKey);
        const upgraded = await upgradeSlotRegions(
          path,
          slotGeometry,
          onDisk.newest?.header ?? session.header,
          sizes,
          randomBytes,
        );
        if (upgraded !== undefined) {
          await commitSlotMetadata({
            path,
            slot: slotGeometry,
            headerKey: session.headerKey,
            header: upgraded,
            randomBytes,
          });
        }
        // The file's date moves at the lock whether or not the session wrote.
        await touchAt(path, slotGeometry.offset).catch(() => undefined);
      } finally {
        tryUnlockPages(session.header.masterKey);
        tryUnlockPages(session.headerKey);
      }
      return sizes;
    },
  };
}

const PAGE1_CLEAR = Uint8Array.from([0x10, 0x00, 0x02, 0x02, 0x50, 0x40, 0x20, 0x20]);

async function maskPage1Header(
  path: string,
  slotGeometry: SlotGeometry,
  header: SlotHeader,
  mounted: MountedSlot,
): Promise<void> {
  if (header.version < REGION_CIPHER_VERSION || header.dbSize === 0) return;
  const at = slotGeometry.offset + slotGeometry.subRegions.metaBytes + 16;
  if (!bytesEqual(await readAt(path, at, PAGE1_CLEAR.length), PAGE1_CLEAR)) return;
  const version = Number(mounted.query('PRAGMA user_version')[0]?.[0] ?? 0);
  mounted.exec(`PRAGMA user_version = ${String(version)}`);
  mounted.exec('PRAGMA wal_checkpoint(TRUNCATE)');
}

async function establishDatabase(
  path: string,
  slotGeometry: SlotGeometry,
  session: VaultSession,
  randomBytes: RandomBytesFn,
): Promise<VaultSession> {
  const mounted = mountSlot({
    path,
    slot: slotGeometry,
    header: session.header,
    sizes: sizesOf(session.header),
  });
  let sizes: SlotSizes;
  try {
    mounted.exec('PRAGMA user_version = 0');
    mounted.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    sizes = mounted.close();
  }
  if (sizes.dbSize === 0 || sizes.journalSize !== 0) {
    throw new Error(
      `establishing the database left db=${String(sizes.dbSize)} journal=${String(sizes.journalSize)} bytes`,
    );
  }
  const header = await commitSlotMetadata({
    path,
    slot: slotGeometry,
    headerKey: session.headerKey,
    header: { ...session.header, dbSize: sizes.dbSize, walSize: 0 },
    randomBytes,
  });
  return { ...session, header };
}

export async function openCreatedVault(options: {
  readonly path: string;
  readonly created: CreatedVault;
  readonly randomBytes: RandomBytesFn;
}): Promise<OpenVault> {
  const { path, created, randomBytes } = options;
  const snapshot = await readContainerSnapshot(path);
  const slotGeometry = snapshot.geometry.slots[created.slot];
  if (slotGeometry === undefined) {
    throw new RangeError(`slot ${String(created.slot)} is outside this container's geometry`);
  }
  return mountForSession(
    path,
    slotGeometry,
    { slot: created.slot, header: created.header, headerKey: created.headerKey },
    randomBytes,
  );
}

export async function withVault<T>(
  options: OpenVaultOptions,
  fn: (db: MountedSlot, session: VaultSession) => T | Promise<T>,
): Promise<VaultResult<T> | null> {
  const vault = await openVault(options);
  if (vault === null) return null;

  let result: T;
  try {
    result = await fn(vault.db, vault.session);
  } catch (error) {
    try {
      await vault.close();
    } catch { /* ignored */ }
    throw error;
  }

  const sizes = await vault.close();
  return { result, session: vault.session, sizes };
}

async function upgradeSlotRegions(
  path: string,
  slotGeometry: SlotGeometry,
  header: SlotHeader,
  sizes: SlotSizes,
  randomBytes: RandomBytesFn,
): Promise<SlotHeader | undefined> {
  if (header.version >= REGION_CIPHER_VERSION) return undefined;
  if (sizes.walSize !== 0 || sizes.journalSize !== 0) return undefined;

  const sub = subRegionsFor(slotGeometry.regionBytes);
  const at = slotGeometry.offset + sub.metaBytes + sub.mainBytes;
  const file = await open(path, 'r+');
  try {
    await fillRandom(file, at, sub.walBytes + sub.journalBytes, randomBytes);
    await file.sync();
  } finally {
    await file.close();
  }
  return { ...header, version: SLOT_HEADER_VERSION };
}
