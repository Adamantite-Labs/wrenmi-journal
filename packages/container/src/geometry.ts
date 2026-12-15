import { SLOT_COUNT } from '@wrenmi/core';

export { SLOT_COUNT };

export const FILE_SALT_BYTES = 32;

export const FILE_HEADER_BYTES = 65536;

export const SLOT_META_BYTES = 4096;

export function metadataMirrorOffset(slot: number): number {
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOT_COUNT) {
    throw new RangeError(`slot must be 0..${String(SLOT_COUNT - 1)}, got ${String(slot)}`);
  }
  return SLOT_META_BYTES * (1 + slot);
}

export const KEY_RECORD_BLOCKS = 4;

export const MAX_KEYS_PER_SLOT = KEY_RECORD_BLOCKS - 1;

export function keyRecordOffset(slot: number, block: number): number {
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOT_COUNT) {
    throw new RangeError(`slot must be 0..${String(SLOT_COUNT - 1)}, got ${String(slot)}`);
  }
  if (!Number.isInteger(block) || block < 0 || block >= KEY_RECORD_BLOCKS) {
    throw new RangeError(`block must be 0..${String(KEY_RECORD_BLOCKS - 1)}, got ${String(block)}`);
  }
  return SLOT_META_BYTES * (1 + SLOT_COUNT + KEY_RECORD_BLOCKS * slot + block);
}

export const REGION_ALIGNMENT = 4096;

export const QUANTUM_BYTES = 512 * 1024;

export const WAL_TRANSACTION_HEADROOM_BYTES = 74 * 1024;

export const VAULT_WRITE_RESERVE_BYTES = WAL_TRANSACTION_HEADROOM_BYTES;

export const MAX_TAIL_BYTES = SLOT_COUNT * 4096 - 1;

export interface SlotSubRegions {
  readonly metaBytes: number;
  readonly mainBytes: number;
  readonly walBytes: number;
  readonly journalBytes: number;
}

export interface SlotGeometry {
  readonly index: number;
  readonly offset: number;
  readonly regionBytes: number;
  readonly subRegions: SlotSubRegions;
  readonly mirrorOffset: number;
}

export interface ContainerGeometry {
  readonly fileSize: number;
  readonly regionBytes: number;
  readonly tailBytes: number;
  readonly tailOffset: number;
  readonly slots: readonly SlotGeometry[];
  readonly usable: boolean;
}

function alignDown(value: number, alignment: number): number {
  return value - (value % alignment);
}

export function subRegionsFor(regionBytes: number): SlotSubRegions {
  const usable = Math.max(0, regionBytes - SLOT_META_BYTES);
  const mainBytes = alignDown(Math.floor((usable * 70) / 100), REGION_ALIGNMENT);
  const walBytes = alignDown(Math.floor((usable * 22) / 100), REGION_ALIGNMENT);
  return {
    metaBytes: Math.min(SLOT_META_BYTES, regionBytes),
    mainBytes,
    walBytes,
    journalBytes: usable - mainBytes - walBytes,
  };
}

export function deriveGeometry(fileSize: number): ContainerGeometry {
  if (!Number.isInteger(fileSize) || fileSize < 0) {
    throw new RangeError(`file size must be a non-negative integer, got ${String(fileSize)}`);
  }

  const afterHeader = Math.max(0, fileSize - FILE_HEADER_BYTES);
  const regionBytes = alignDown(Math.floor(afterHeader / SLOT_COUNT), REGION_ALIGNMENT);
  const tailOffset = FILE_HEADER_BYTES + regionBytes * SLOT_COUNT;

  const slots: SlotGeometry[] = [];
  const subRegions = subRegionsFor(regionBytes);
  for (let index = 0; index < SLOT_COUNT; index++) {
    slots.push({
      index,
      offset: FILE_HEADER_BYTES + index * regionBytes,
      regionBytes,
      subRegions,
      mirrorOffset: metadataMirrorOffset(index),
    });
  }

  return {
    fileSize,
    regionBytes,
    tailBytes: Math.max(0, fileSize - tailOffset),
    tailOffset,
    slots,
    usable: regionBytes >= SLOT_META_BYTES + REGION_ALIGNMENT && subRegions.mainBytes > 0,
  };
}

export const WAL_FRAME_BYTES = REGION_ALIGNMENT + 24;

export const WAL_FILE_HEADER_BYTES = 32;

export function walCheckpointPages(walBytes: number): number {
  const frames = Math.floor(Math.max(0, walBytes - WAL_FILE_HEADER_BYTES) / WAL_FRAME_BYTES);
  const headroom = Math.ceil(WAL_TRANSACTION_HEADROOM_BYTES / REGION_ALIGNMENT);
  return Math.max(1, Math.min(Math.floor(frames / 2), frames - headroom));
}

export function walPayloadBytes(walBytes: number): number {
  const frames = Math.floor(Math.max(0, walBytes - WAL_FILE_HEADER_BYTES) / WAL_FRAME_BYTES);
  return frames * REGION_ALIGNMENT;
}

export function containerSizeFor(regionBytes: number): number {
  if (!Number.isInteger(regionBytes) || regionBytes < 0 || regionBytes % REGION_ALIGNMENT !== 0) {
    throw new RangeError(
      `region size must be a non-negative multiple of ${String(REGION_ALIGNMENT)}, got ${String(regionBytes)}`,
    );
  }
  return FILE_HEADER_BYTES + regionBytes * SLOT_COUNT;
}

export function regionAfterGrowth(regionBytes: number, steps: number): number {
  if (!Number.isInteger(steps) || steps < 0) {
    throw new RangeError(`growth steps must be a non-negative integer, got ${String(steps)}`);
  }
  return regionBytes + steps * QUANTUM_BYTES;
}

export const MIN_REGION_BYTES = 2 * QUANTUM_BYTES;

export const INITIAL_REGION_BYTES = MIN_REGION_BYTES;
