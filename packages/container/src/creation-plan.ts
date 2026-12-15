/** Slot assignment must be random. */
import { checkedRandomBytes, SLOT_COUNT, type RandomBytesFn } from '@wrenmi/core';

import {
  FILE_HEADER_BYTES,
  VAULT_WRITE_RESERVE_BYTES,
  MIN_REGION_BYTES,
  REGION_ALIGNMENT,
  containerSizeFor,
  subRegionsFor,
} from './geometry.js';

export const TEXT_ENTRY_BYTES = 4 * 1024;

export const EMPTY_VAULT_BYTES = 96 * 1024;

export const PHOTO_ORIGINAL_BYTES = 4456 * 1024;

export const PHOTO_DOWNSCALED_BYTES = 400 * 1024;

export const SIZE_JITTER = 0.05;

export interface SizePreset {
  readonly id: string;
  readonly displayName: string;
  readonly detail: string;
  readonly containerBytes: number;
}

const MB = 1024 * 1024;

export const SIZE_PRESETS: readonly SizePreset[] = Object.freeze([
  Object.freeze({
    id: 'text-only',
    displayName: 'Simple',
    detail: 'Mostly writing',
    containerBytes: 100 * MB,
  }),
  Object.freeze({
    id: 'everyday',
    displayName: 'Everyday',
    detail: 'Writing, photos and documents',
    containerBytes: 500 * MB,
  }),
  Object.freeze({
    id: 'archive',
    displayName: 'Archive',
    detail: 'Lots of photos and files',
    containerBytes: 4096 * MB,
  }),
]);

export const CUSTOM_SIZES: readonly number[] = Object.freeze(
  [
    100, 150, 200, 250, 300, 350, 400, 500, 600, 750, 1024, 1280, 1536, 2048, 2560, 3072, 4096, 5120, 6144, 8192,
    12288, 16384,
  ].map((megabytes) => megabytes * MB),
);

export const DEFAULT_PRESET_ID = 'everyday';

export function sizePreset(id: string): SizePreset | undefined {
  return SIZE_PRESETS.find((preset) => preset.id === id);
}

export interface Capacity {
  readonly perVaultBytes: number;
  readonly usableBytes: number;
  readonly containerBytes: number;
  readonly textEntries: number;
  readonly photographsOriginal: number;
  readonly photographsDownscaled: number;
}

/** Never report a total for the whole container. */
export function capacityFor(regionBytes: number): Capacity {
  const perVaultBytes = subRegionsFor(regionBytes).mainBytes;
  const usableBytes = Math.max(0, perVaultBytes - EMPTY_VAULT_BYTES - VAULT_WRITE_RESERVE_BYTES);
  return Object.freeze({
    perVaultBytes,
    usableBytes,
    containerBytes: containerSizeFor(regionBytes),
    textEntries: Math.floor(usableBytes / TEXT_ENTRY_BYTES),
    photographsOriginal: Math.floor(usableBytes / PHOTO_ORIGINAL_BYTES),
    photographsDownscaled: Math.floor(usableBytes / PHOTO_DOWNSCALED_BYTES),
  });
}

export function regionForContainerSize(containerBytes: number): number {
  if (!Number.isInteger(containerBytes) || containerBytes < 0) {
    throw new RangeError(`container size must be a non-negative integer, got ${String(containerBytes)}`);
  }
  const afterHeader = Math.max(0, containerBytes - FILE_HEADER_BYTES);
  const region = Math.floor(afterHeader / SLOT_COUNT / REGION_ALIGNMENT) * REGION_ALIGNMENT;
  return Math.max(MIN_REGION_BYTES, region);
}

function below(randomBytes: RandomBytesFn, bound: number): number {
  const limit = Math.floor(256 / bound) * bound;
  for (;;) {
    const byte = checkedRandomBytes(randomBytes, 1)[0]!;
    if (byte < limit) return byte % bound;
  }
}

export function assignSlots(count: number, randomBytes: RandomBytesFn): readonly number[] {
  if (!Number.isInteger(count) || count < 1 || count > SLOT_COUNT) {
    throw new RangeError(`vault count must be 1..${String(SLOT_COUNT)}, got ${String(count)}`);
  }
  const pool = Array.from({ length: SLOT_COUNT }, (_, i) => i);
  for (let i = 0; i < count; i++) {
    const j = i + below(randomBytes, SLOT_COUNT - i);
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return Object.freeze(pool.slice(0, count));
}

export interface PlannedSize {
  readonly regionBytes: number;
  readonly capacity: Capacity;
  readonly presetId?: string;
}

export function jitterFactor(randomBytes: RandomBytesFn): number {
  const bytes = checkedRandomBytes(randomBytes, 2);
  const unit = ((bytes[0]! << 8) | bytes[1]!) / 0x1_0000;
  return 1 - SIZE_JITTER + unit * 2 * SIZE_JITTER;
}

export function planContainerSize(
  randomBytes: RandomBytesFn,
  options: { readonly presetId?: string; readonly containerBytes?: number } = {},
): PlannedSize {
  const nominal = options.containerBytes ?? sizePreset(options.presetId ?? DEFAULT_PRESET_ID)?.containerBytes;
  if (nominal === undefined) {
    throw new RangeError(`unknown size preset "${String(options.presetId)}"`);
  }
  if (!Number.isInteger(nominal) || nominal <= 0) {
    throw new RangeError(`container size must be a positive integer, got ${String(nominal)}`);
  }

  const regionBytes = regionForContainerSize(Math.round(nominal * jitterFactor(randomBytes)));
  return Object.freeze({
    regionBytes,
    capacity: capacityFor(regionBytes),
    ...(options.presetId === undefined ? {} : { presetId: options.presetId }),
  });
}
