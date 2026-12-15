import { copyFile, link, open, readdir, rm, stat, statfs } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import type { RandomBytesFn } from '@wrenmi/core';

import {
  FILE_HEADER_BYTES,
  QUANTUM_BYTES,
  REGION_ALIGNMENT,
  SLOT_COUNT,
  containerSizeFor,
  deriveGeometry,
  subRegionsFor,
  type ContainerGeometry,
} from './geometry.js';
import { CHUNK_BYTES, fillRandom } from './file.js';
import { fileLimitFor, keepWritesInPlace, replaceFile } from './filesystem.js';
import { containerPath } from './lock.js';

export interface GrowOptions {
  readonly steps?: number;
  // The region to grow to, in place of a number of steps.
  readonly regionBytes?: number;
  readonly randomBytes: RandomBytesFn;
  readonly keepPrevious?: boolean;
  readonly release?: () => void;
}

export interface GrowResult {
  readonly before: ContainerGeometry;
  readonly after: ContainerGeometry;
  readonly addedBytes: number;
  readonly previousPath?: string;
}

export interface Move {
  readonly from: number;
  readonly to: number;
  readonly bytes: number;
}

async function moveBackwards(file: FileHandle, move: Move): Promise<void> {
  const buffer = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, move.bytes));
  let remaining = move.bytes;
  while (remaining > 0) {
    const size = Math.min(CHUNK_BYTES, remaining);
    const at = remaining - size;
    const view = buffer.subarray(0, size);
    const { bytesRead } = await file.read(view, 0, size, move.from + at);
    if (bytesRead !== size) {
      throw new Error(
        `short read while growing: wanted ${String(size)} bytes at ${String(move.from + at)}, got ${String(bytesRead)}`,
      );
    }
    await file.write(view, 0, size, move.to + at);
    remaining = at;
  }
}

export function movesFor(before: ContainerGeometry, after: ContainerGeometry): readonly Move[] {
  const oldSub = subRegionsFor(before.regionBytes);
  const newSub = subRegionsFor(after.regionBytes);
  const moves: Move[] = [];

  for (let index = SLOT_COUNT - 1; index >= 0; index--) {
    const from = before.slots[index]!.offset;
    const to = after.slots[index]!.offset;

    // Highest source offset first: the ranges overlap.
    moves.push({
      from: from + oldSub.metaBytes + oldSub.mainBytes + oldSub.walBytes,
      to: to + newSub.metaBytes + newSub.mainBytes + newSub.walBytes,
      bytes: oldSub.journalBytes,
    });
    moves.push({
      from: from + oldSub.metaBytes + oldSub.mainBytes,
      to: to + newSub.metaBytes + newSub.mainBytes,
      bytes: oldSub.walBytes,
    });
    moves.push({
      from: from + oldSub.metaBytes,
      to: to + newSub.metaBytes,
      bytes: oldSub.mainBytes,
    });
    moves.push({ from, to, bytes: oldSub.metaBytes });
  }

  return moves.filter((move) => move.bytes > 0 && move.from !== move.to);
}

function gapsFor(before: ContainerGeometry, after: ContainerGeometry): readonly Move[] {
  const oldSub = subRegionsFor(before.regionBytes);
  const newSub = subRegionsFor(after.regionBytes);
  const gaps: Move[] = [];

  for (let index = 0; index < SLOT_COUNT; index++) {
    const at = after.slots[index]!.offset;
    gaps.push({
      from: 0,
      to: at + newSub.metaBytes + oldSub.mainBytes,
      bytes: newSub.mainBytes - oldSub.mainBytes,
    });
    gaps.push({
      from: 0,
      to: at + newSub.metaBytes + newSub.mainBytes + oldSub.walBytes,
      bytes: newSub.walBytes - oldSub.walBytes,
    });
    gaps.push({
      from: 0,
      to: at + newSub.metaBytes + newSub.mainBytes + newSub.walBytes + oldSub.journalBytes,
      bytes: newSub.journalBytes - oldSub.journalBytes,
    });
  }

  return gaps.filter((gap) => gap.bytes > 0);
}

async function ensureRoomFor(directory: string, needed: number, grownBytes: number): Promise<void> {
  let available: number;
  let fileLimit: number | null;
  try {
    const fs = await statfs(directory);
    available = Number(fs.bavail) * Number(fs.bsize);
    fileLimit = fileLimitFor(fs.type, process.platform);
  } catch {
    return;
  }

  if (available < needed) {
    throw new InsufficientSpaceError(needed, available);
  }
  if (fileLimit !== null && grownBytes > fileLimit) {
    throw new FileTooLargeError(grownBytes, fileLimit);
  }
}

export class FileTooLargeError extends Error {
  readonly fileBytes: number;
  readonly limitBytes: number;

  constructor(fileBytes: number, limitBytes: number) {
    super(`the grown container would be ${String(fileBytes)} bytes and this filesystem holds at most ${String(limitBytes)}`);
    this.name = 'FileTooLargeError';
    this.fileBytes = fileBytes;
    this.limitBytes = limitBytes;
  }
}

export class InsufficientSpaceError extends Error {
  readonly requiredBytes: number;
  readonly availableBytes: number;

  constructor(requiredBytes: number, availableBytes: number) {
    super(
      `growing this container needs ${String(requiredBytes)} bytes free and the volume has ` +
        `${String(availableBytes)}: short by ${String(requiredBytes - availableBytes)} bytes`,
    );
    this.name = 'InsufficientSpaceError';
    this.requiredBytes = requiredBytes;
    this.availableBytes = availableBytes;
  }
}

function temporaryPathFor(absolute: string, randomBytes: RandomBytesFn): string {
  const suffix = Buffer.from(randomBytes(TEMPORARY_SUFFIX_BYTES)).toString('hex');
  return `${absolute}.${suffix}`;
}

const TEMPORARY_SUFFIX_BYTES = 8;

const PREVIOUS_SUFFIX = '.previous';

function previousPathFor(absolute: string): string {
  return `${absolute}${PREVIOUS_SUFFIX}`;
}

export async function sweepResizeLeftovers(path: string): Promise<readonly string[]> {
  const absolute = containerPath(path);
  const directory = dirname(absolute);
  const name = basename(absolute);
  const shape = new RegExp(`^${escapeForRegExp(name)}\\.[0-9a-f]{${String(TEMPORARY_SUFFIX_BYTES * 2)}}$`);

  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch {
    return [];
  }

  const removed: string[] = [];
  for (const entry of entries) {
    if (!shape.test(entry)) continue;
    try {
      await rm(join(directory, entry), { force: true });
      removed.push(entry);
    } catch { /* ignored */ }
  }
  return removed;
}

function escapeForRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function syncDirectory(directory: string): Promise<void> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(directory, 'r');
    await handle.sync();
  } catch {
    return;
  } finally {
    await handle?.close();
  }
}

async function copyWritingInPlace(source: string, destination: string): Promise<void> {
  const out = await open(destination, 'wx');
  try {
    keepWritesInPlace(out);
    const from = await open(source, 'r');
    try {
      const buffer = Buffer.alloc(CHUNK_BYTES);
      for (let at = 0; ; ) {
        const { bytesRead } = await from.read(buffer, 0, buffer.length, at);
        if (bytesRead === 0) break;
        await out.write(buffer, 0, bytesRead, at);
        at += bytesRead;
      }
    } finally {
      await from.close();
    }
    await out.sync();
  } finally {
    await out.close();
  }
}

function grownRegion(from: number, options: GrowOptions): number {
  const to = options.regionBytes;
  if (to !== undefined) {
    if (options.steps !== undefined) throw new RangeError('growth takes steps or a region, not both');
    // Less than a quantum could shrink a slot's rollback area.
    if (!Number.isInteger(to) || to % REGION_ALIGNMENT !== 0 || to - from < QUANTUM_BYTES) {
      throw new RangeError(
        `a region grows by at least ${String(QUANTUM_BYTES)} bytes, to a multiple of ${String(REGION_ALIGNMENT)}: ` +
          `${String(from)} to ${String(to)}`,
      );
    }
    return to;
  }
  const steps = options.steps ?? 1;
  if (!Number.isInteger(steps) || steps <= 0) {
    throw new RangeError(`growth steps must be a positive integer, got ${String(steps)}`);
  }
  return from + steps * QUANTUM_BYTES;
}

export async function growContainer(path: string, options: GrowOptions): Promise<GrowResult> {
  const absolute = containerPath(path);
  const { size } = await stat(absolute);
  const before = deriveGeometry(size);
  const regionBytes = grownRegion(before.regionBytes, options);

  const grownSize = containerSizeFor(regionBytes) + before.tailBytes;
  const after = deriveGeometry(grownSize);
  if (after.regionBytes !== regionBytes) {
    throw new Error(
      `geometry mismatch: grew to R=${String(regionBytes)} but a file of ${String(grownSize)} bytes derives R=${String(after.regionBytes)}`,
    );
  }
  const was = subRegionsFor(before.regionBytes);
  const now = subRegionsFor(after.regionBytes);
  if (now.mainBytes < was.mainBytes || now.walBytes < was.walBytes || now.journalBytes < was.journalBytes) {
    throw new Error(`growing to R=${String(regionBytes)} would shrink an area of every slot`);
  }

  const directory = dirname(absolute);

  await sweepResizeLeftovers(absolute);

  const keeping = options.keepPrevious === true;
  let staging: string | undefined;
  let linked = false;
  if (keeping) {
    staging = temporaryPathFor(absolute, options.randomBytes);
    try {
      await link(absolute, staging);
      linked = true;
    } catch {
      linked = false;
    }
  }

  try {
    await ensureRoomFor(directory, grownSize + (keeping && !linked ? size : 0), grownSize);
  } catch (error) {
    if (staging !== undefined) await rm(staging, { force: true });
    throw error;
  }

  const temporary = temporaryPathFor(absolute, options.randomBytes);
  try {
    await copyWritingInPlace(absolute, temporary);

    const file = await open(temporary, 'r+');
    try {
      // Write random bytes. Never truncate to extend.
      await fillRandom(file, size, grownSize - size, options.randomBytes);

      for (const move of movesFor(before, after)) {
        await moveBackwards(file, move);
      }
      for (const gap of gapsFor(before, after)) {
        await fillRandom(file, gap.to, gap.bytes, options.randomBytes);
      }
      await fillRandom(file, after.tailOffset, after.tailBytes, options.randomBytes);

      // Must be on disk before the rename.
      await file.sync();
    } finally {
      await file.close();
    }

    if (staging !== undefined) {
      if (!linked) await copyFile(absolute, staging);
      await replaceFile(staging, previousPathFor(absolute));
      staging = undefined;
    }

    await replaceFile(temporary, absolute, options.release);
    await syncDirectory(directory);
  } catch (error) {
    await rm(temporary, { force: true });
    if (staging !== undefined) await rm(staging, { force: true });
    throw error;
  }

  return {
    before,
    after,
    addedBytes: grownSize - size,
    ...(keeping ? { previousPath: previousPathFor(absolute) } : {}),
  };
}

export function sizeAfterGrowth(fileSize: number, steps: number): number {
  const geometry = deriveGeometry(fileSize);
  return (
    FILE_HEADER_BYTES +
    (geometry.regionBytes + steps * QUANTUM_BYTES) * SLOT_COUNT +
    geometry.tailBytes
  );
}
