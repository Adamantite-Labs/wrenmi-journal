import { open } from 'node:fs/promises';

import type { Argon2idFn, RandomBytesFn } from '@wrenmi/core';

import { KEY_RECORD_BLOCKS, SLOT_META_BYTES, deriveGeometry, keyRecordOffset } from './geometry.js';
import { fillRandom } from './file.js';
import { containerPath } from './lock.js';
import { createVault, type CreatedVault } from './vault.js';

export interface DestroyVaultOptions {
  readonly path: string;
  readonly slot: number;
  readonly password: Uint8Array;
  readonly argon2id: Argon2idFn;
  readonly randomBytes: RandomBytesFn;
  readonly createdAt?: number;
}

// Keys first.
export async function destroyVault(options: DestroyVaultOptions): Promise<CreatedVault> {
  const absolute = containerPath(options.path);

  const created = await createVault({
    path: options.path,
    slot: options.slot,
    password: options.password,
    argon2id: options.argon2id,
    randomBytes: options.randomBytes,
    ...(options.createdAt === undefined ? {} : { createdAt: options.createdAt }),
  });

  const file = await open(absolute, 'r+');
  try {
    const { size } = await file.stat();
    const geometry = deriveGeometry(size);
    const slot = geometry.slots[options.slot];
    if (slot === undefined) {
      throw new RangeError(`slot ${String(options.slot)} is not in this container`);
    }

    const from = slot.offset + slot.subRegions.metaBytes;
    const bytes = slot.regionBytes - slot.subRegions.metaBytes;
    await fillKeyRecords(file, options.slot, options.randomBytes);
    await fillRandom(file, from, bytes, options.randomBytes);
    await file.sync();
  } finally {
    await file.close();
  }

  return created;
}

export interface EraseVaultOptions {
  readonly path: string;
  readonly slot: number;
  readonly randomBytes: RandomBytesFn;
}

export async function eraseVault(options: EraseVaultOptions): Promise<void> {
  const file = await open(containerPath(options.path), 'r+');
  try {
    const { size } = await file.stat();
    const slot = deriveGeometry(size).slots[options.slot];
    if (slot === undefined) {
      throw new RangeError(`slot ${String(options.slot)} is not in this container`);
    }
    await fillRandom(file, slot.mirrorOffset, SLOT_META_BYTES, options.randomBytes);
    await file.sync();
    await fillRandom(file, slot.offset, slot.subRegions.metaBytes, options.randomBytes);
    await file.sync();
    await fillKeyRecords(file, options.slot, options.randomBytes);
    await fillRandom(file, slot.offset + slot.subRegions.metaBytes, slot.regionBytes - slot.subRegions.metaBytes, options.randomBytes);
    await file.sync();
  } finally {
    await file.close();
  }
}

async function fillKeyRecords(
  file: Awaited<ReturnType<typeof open>>,
  slot: number,
  randomBytes: RandomBytesFn,
): Promise<void> {
  for (let block = 0; block < KEY_RECORD_BLOCKS; block++) {
    await fillRandom(file, keyRecordOffset(slot, block), SLOT_META_BYTES, randomBytes);
  }
  await file.sync();
}
