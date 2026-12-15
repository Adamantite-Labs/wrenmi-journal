import { open, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';

import type { RandomBytesFn } from '@wrenmi/core';

import {
  FILE_SALT_BYTES,
  KEY_RECORD_BLOCKS,
  SLOT_META_BYTES,
  deriveGeometry,
  keyRecordOffset,
  type ContainerGeometry,
} from './geometry.js';
import { containerPath } from './lock.js';
import type { ContainerReader } from './unlock.js';

export interface ContainerSnapshot {
  readonly path: string;
  readonly fileSize: number;
  readonly geometry: ContainerGeometry;
  readonly read: ContainerReader;
}

export async function readContainerSnapshot(path: string): Promise<ContainerSnapshot> {
  const absolute = containerPath(path);
  const { size } = await stat(absolute);
  const geometry = deriveGeometry(size);

  const blocks = new Map<number, Uint8Array>();
  const file = await open(absolute, 'r');
  try {
    const salt = Buffer.alloc(FILE_SALT_BYTES);
    const { bytesRead } = await file.read(salt, 0, FILE_SALT_BYTES, 0);
    blocks.set(0, new Uint8Array(salt.subarray(0, bytesRead)));

    for (const slot of geometry.slots) {
      const records = Array.from({ length: KEY_RECORD_BLOCKS }, (_, b) => keyRecordOffset(slot.index, b));
      for (const offset of [slot.offset, slot.mirrorOffset, ...records]) {
        const block = Buffer.alloc(SLOT_META_BYTES);
        const read = await file.read(block, 0, SLOT_META_BYTES, offset);
        blocks.set(offset, new Uint8Array(block.subarray(0, read.bytesRead)));
      }
    }
  } finally {
    await file.close();
  }

  const read: ContainerReader = (offset, length) => {
    if (length <= 0) return new Uint8Array(0);
    for (const [base, block] of blocks) {
      if (offset < base || offset >= base + block.length) continue;
      const from = offset - base;
      return block.subarray(from, Math.min(from + length, block.length));
    }
    return new Uint8Array(0);
  };

  return { path: absolute, fileSize: size, geometry, read };
}

export async function readAt(path: string, offset: number, length: number): Promise<Uint8Array> {
  const file = await open(containerPath(path), 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, offset);
    return new Uint8Array(buffer.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

export async function writeAt(path: string, offset: number, bytes: Uint8Array): Promise<void> {
  const file = await open(containerPath(path), 'r+');
  try {
    await file.write(bytes, 0, bytes.length, offset);
    await file.sync();
  } finally {
    await file.close();
  }
}

export const TOUCH_BYTES = 4096;

export async function touchAt(path: string, offset: number): Promise<void> {
  const file = await open(containerPath(path), 'r+');
  try {
    const buffer = Buffer.alloc(TOUCH_BYTES);
    const { bytesRead } = await file.read(buffer, 0, TOUCH_BYTES, offset);
    if (bytesRead !== TOUCH_BYTES) throw new Error(`touch: read ${String(bytesRead)} of ${String(TOUCH_BYTES)} bytes`);
    await file.write(buffer, 0, TOUCH_BYTES, offset);
    await file.sync();
  } finally {
    await file.close();
  }
}

export const CHUNK_BYTES = 1024 * 1024;

// Unused space must look like ciphertext.
export async function fillRandom(
  file: FileHandle,
  at: number,
  bytes: number,
  randomBytes: RandomBytesFn,
  onChunk?: (written: number) => void,
): Promise<void> {
  let written = 0;
  while (written < bytes) {
    const size = Math.min(CHUNK_BYTES, bytes - written);
    const block = randomBytes(size);
    if (block.length !== size) {
      throw new Error(
        `RandomBytesFn returned ${String(block.length)} bytes, expected ${String(size)}`,
      );
    }
    await file.write(block, 0, size, at + written);
    written += size;
    onChunk?.(written);
  }
}
