import { deriveKek, deriveKpw, type Argon2idFn, type RandomBytesFn } from '@wrenmi/core';

import { readContainerSnapshot } from './file.js';
import { FILE_SALT_BYTES } from './geometry.js';
import { moveKeyToPassword, registeredKeys, removeKey, type JournalAccess, type RegisteredKey } from './keys.js';
import { commitSlotMetadata, positionsOpening, readSlotMetadata } from './metadata.js';
import { unlockContainer, type KeyAnswer, type UnlockFactors } from './unlock.js';

export interface ChangePasswordOptions {
  readonly path: string;
  readonly oldPassword: Uint8Array;
  readonly newPassword: Uint8Array;
  readonly argon2id: Argon2idFn;
  readonly randomBytes: RandomBytesFn;
  readonly factors?: UnlockFactors;
  readonly keyAnswer?: KeyAnswer;
  readonly keySecret?: (key: RegisteredKey) => Promise<Uint8Array | null>;
  readonly expectSlot?: number;
}

export interface ChangePasswordResult {
  readonly slot: number;
  readonly wraps: readonly number[];
  readonly keysMoved: readonly number[];
  readonly keysRemoved: readonly number[];
}

export async function changePassword(
  options: ChangePasswordOptions,
): Promise<ChangePasswordResult | null> {
  const { path, oldPassword, newPassword, argon2id, randomBytes, factors = {}, keyAnswer } = options;

  const snapshot = await readContainerSnapshot(path);
  const opened = await unlockContainer({
    read: snapshot.read,
    fileSize: snapshot.fileSize,
    password: oldPassword,
    argon2id,
    factors,
    ...(keyAnswer === undefined ? {} : { keyAnswer }),
  });
  if (opened === null) return null;
  if (options.expectSlot !== undefined && opened.slot !== options.expectSlot) return null;

  const fileSalt = snapshot.read(0, FILE_SALT_BYTES);
  const oldKpw = await deriveKpw(argon2id, oldPassword, fileSalt);
  const newKpw = await deriveKpw(argon2id, newPassword, fileSalt);
  const slot = snapshot.geometry.slots[opened.slot]!;

  let access: JournalAccess = {
    path,
    slot: opened.slot,
    headerKey: opened.headerKey,
    header: opened.header,
    kPw: oldKpw,
    opener: opened.factors,
    randomBytes,
  };
  const keysMoved: number[] = [];
  const keysRemoved: number[] = [];
  for (const key of await registeredKeys(access)) {
    const secret =
      opened.keyRecord !== undefined && opened.wrap === key.wrap
        ? opened.factors[1]!
        : ((await options.keySecret?.(key)) ?? null);
    if (secret !== null) {
      access = { ...access, header: await moveKeyToPassword(access, key, newKpw, secret) };
      keysMoved.push(key.wrap);
    } else {
      access = { ...access, header: (await removeKey(access, key.wrap)).header };
      keysRemoved.push(key.wrap);
    }
  }

  const oldKek = deriveKek([oldKpw]);
  const newKek = deriveKek([newKpw]);
  const current = await readSlotMetadata(path, slot, opened.headerKey);
  const rewrapped = [
    ...new Set([
      ...positionsOpening(oldKek, opened.slot, opened.headerKey, current.primary.block),
      ...positionsOpening(oldKek, opened.slot, opened.headerKey, current.mirror.block),
    ]),
  ].sort((a, b) => a - b);

  if (rewrapped.length > 0) {
    await commitSlotMetadata({
      path,
      slot,
      headerKey: opened.headerKey,
      header: access.header,
      randomBytes,
      seal: { kek: newKek, positions: rewrapped },
      opener: opened.factors,
    });
  }

  oldKpw.fill(0);
  newKpw.fill(0);
  oldKek.fill(0);
  newKek.fill(0);

  return { slot: opened.slot, wraps: rewrapped, keysMoved, keysRemoved };
}
