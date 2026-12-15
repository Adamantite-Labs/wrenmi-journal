import {
  SLOT_COUNT,
  deriveKek,
  deriveKpw,
  generateSlotKeys,
  type Argon2idFn,
  type RandomBytesFn,
} from '@wrenmi/core';

import { readContainerSnapshot } from './file.js';
import { FILE_SALT_BYTES } from './geometry.js';
import { commitSlotMetadata } from './metadata.js';
import { newSlotHeader, type SlotHeader } from './slot-header.js';

export interface CreateVaultOptions {
  readonly path: string;
  readonly slot: number;
  readonly password: Uint8Array;
  readonly argon2id: Argon2idFn;
  readonly randomBytes: RandomBytesFn;
  readonly flags?: number;
  readonly createdAt?: number;
  /** Already derived from password; the caller keeps it and wipes it. */
  readonly kPw?: Uint8Array;
}

export interface CreatedVault {
  readonly slot: number;
  readonly header: SlotHeader;
  readonly headerKey: Uint8Array;
}

export async function createVault(options: CreateVaultOptions): Promise<CreatedVault> {
  const { path, slot, password, argon2id, randomBytes } = options;
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOT_COUNT) {
    throw new RangeError(`slot must be 0..${String(SLOT_COUNT - 1)}, got ${String(slot)}`);
  }

  const snapshot = await readContainerSnapshot(path);
  if (!snapshot.geometry.usable) {
    throw new Error(
      `container is too small to hold a vault: ${String(snapshot.fileSize)} bytes gives R=${String(snapshot.geometry.regionBytes)}`,
    );
  }
  const geometry = snapshot.geometry.slots[slot]!;

  const kPw = options.kPw ?? (await deriveKpw(argon2id, password, snapshot.read(0, FILE_SALT_BYTES)));
  const kek = deriveKek([kPw]);

  const keys = generateSlotKeys(randomBytes);
  const header = newSlotHeader(randomBytes, keys.masterKey, options.createdAt ?? Date.now(), options.flags);

  const written = await commitSlotMetadata({
    path,
    slot: geometry,
    headerKey: keys.headerKey,
    header,
    randomBytes,
    seal: { kek, positions: [0] },
    freshWraps: true,
  });

  if (options.kPw === undefined) kPw.fill(0);
  kek.fill(0);
  return { slot, header: written, headerKey: keys.headerKey };
}
