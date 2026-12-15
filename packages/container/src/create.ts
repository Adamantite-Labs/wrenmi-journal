import { open, unlink } from 'node:fs/promises';

import { checkedRandomBytes, type RandomBytesFn } from '@wrenmi/core';

import { fillRandom } from './file.js';
import { keepWritesInPlace } from './filesystem.js';
import { containerPath } from './lock.js';
import {
  FILE_SALT_BYTES,
  INITIAL_REGION_BYTES,
  MAX_TAIL_BYTES,
  REGION_ALIGNMENT,
  containerSizeFor,
  deriveGeometry,
  type ContainerGeometry,
} from './geometry.js';

export interface CreateContainerOptions {
  readonly regionBytes?: number;
  readonly tailBytes?: number;
}

export interface CreatedContainer {
  readonly bytes: Uint8Array;
  readonly geometry: ContainerGeometry;
  readonly fileSalt: Uint8Array;
}

function randomTailLength(randomBytes: RandomBytesFn): number {
  const bytes = checkedRandomBytes(randomBytes, 6);
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  return value % (MAX_TAIL_BYTES + 1);
}

function planContainer(
  randomBytes: RandomBytesFn,
  options: CreateContainerOptions,
): { size: number; geometry: ContainerGeometry } {
  const regionBytes = options.regionBytes ?? INITIAL_REGION_BYTES;
  if (!Number.isInteger(regionBytes) || regionBytes <= 0 || regionBytes % REGION_ALIGNMENT !== 0) {
    throw new RangeError(
      `region size must be a positive multiple of ${String(REGION_ALIGNMENT)}, got ${String(regionBytes)}`,
    );
  }

  const tailBytes = options.tailBytes ?? randomTailLength(randomBytes);
  if (!Number.isInteger(tailBytes) || tailBytes < 0 || tailBytes > MAX_TAIL_BYTES) {
    throw new RangeError(`tail must be 0..${String(MAX_TAIL_BYTES)}, got ${String(tailBytes)}`);
  }

  const size = containerSizeFor(regionBytes) + tailBytes;
  const geometry = deriveGeometry(size);
  if (geometry.regionBytes !== regionBytes) {
    throw new Error(
      `geometry mismatch: created R=${String(regionBytes)} but a file of ${String(size)} bytes derives R=${String(geometry.regionBytes)}`,
    );
  }
  return { size, geometry };
}

export function createContainer(
  randomBytes: RandomBytesFn,
  options: CreateContainerOptions = {},
): CreatedContainer {
  const { size, geometry } = planContainer(randomBytes, options);
  const bytes = checkedRandomBytes(randomBytes, size);
  return { bytes, geometry, fileSalt: bytes.slice(0, FILE_SALT_BYTES) };
}

export interface CreateContainerFileOptions extends CreateContainerOptions {
  readonly onProgress?: (written: number, total: number) => void;
  readonly fileSalt?: Uint8Array;
}

export interface CreatedContainerFile {
  readonly path: string;
  readonly size: number;
  readonly geometry: ContainerGeometry;
  readonly fileSalt: Uint8Array;
  readonly inPlace: 'set' | 'unsupported' | 'failed';
}

export async function createContainerFile(
  path: string,
  randomBytes: RandomBytesFn,
  options: CreateContainerFileOptions = {},
): Promise<CreatedContainerFile> {
  const absolute = containerPath(path);
  const { size, geometry } = planContainer(randomBytes, options);

  const file = await open(absolute, 'wx+');
  let complete = false;
  try {
    const inPlace = keepWritesInPlace(file);
    await fillRandom(file, 0, size, randomBytes, (written) => {
      options.onProgress?.(written, size);
    });
    if (options.fileSalt !== undefined) {
      if (options.fileSalt.length !== FILE_SALT_BYTES) throw new RangeError('a file salt is 32 bytes');
      await file.write(options.fileSalt, 0, FILE_SALT_BYTES, 0);
    }
    const salt = Buffer.alloc(FILE_SALT_BYTES);
    const { bytesRead } = await file.read(salt, 0, FILE_SALT_BYTES, 0);
    if (bytesRead !== FILE_SALT_BYTES) {
      throw new Error(`short read of the file salt: ${String(bytesRead)} bytes`);
    }
    await file.sync();
    complete = true;
    return {
      path: absolute,
      size,
      geometry,
      fileSalt: new Uint8Array(salt),
      inPlace,
    };
  } finally {
    await file.close();
    if (!complete) {
      await unlink(absolute).catch(() => undefined);
    }
  }
}
