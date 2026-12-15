import type { RandomBytesFn } from '@wrenmi/core';

import {
  QUANTUM_BYTES,
  containerSizeFor,
  deriveGeometry,
} from './geometry.js';
import {
  CUSTOM_SIZES,
  SIZE_JITTER,
  capacityFor,
  jitterFactor,
  regionForContainerSize,
  type Capacity,
} from './creation-plan.js';

const MB = 1024 * 1024;

// Smaller than anything the application makes: containers made by hand or by a test.
const SMALL_SIZES: readonly number[] = [8 * MB, 16 * MB, 32 * MB, 64 * MB];

// The size offered unasked: wider apart than the full list, so a container grows seldom.
export const CONTAINER_SIZE_CLASSES: readonly number[] = Object.freeze([
  ...SMALL_SIZES,
  100 * MB,
  150 * MB,
  250 * MB,
  350 * MB,
  500 * MB,
  750 * MB,
  1024 * MB,
  1536 * MB,
  2048 * MB,
  3072 * MB,
  4096 * MB,
  6144 * MB,
  8192 * MB,
  12288 * MB,
  16384 * MB,
]);

// Every size a container can grow to: the sizes creation offers, and the small ones.
export const GROWTH_SIZES: readonly number[] = Object.freeze([...SMALL_SIZES, ...CUSTOM_SIZES]);

// The smallest region a creation at this size can draw.
function smallestRegionAt(nominal: number): number {
  return regionForContainerSize(Math.round(nominal * (1 - SIZE_JITTER)));
}

// A size is reachable when every draw at it adds at least one quantum to each slot.
function clears(nominal: number, fileSize: number): boolean {
  return smallestRegionAt(nominal) - deriveGeometry(fileSize).regionBytes >= QUANTUM_BYTES;
}

export function nextSizeClass(containerBytes: number): number {
  if (!Number.isInteger(containerBytes) || containerBytes < 0) {
    throw new RangeError(`container size must be a non-negative integer, got ${String(containerBytes)}`);
  }
  for (const nominal of CONTAINER_SIZE_CLASSES) {
    if (clears(nominal, containerBytes)) return nominal;
  }
  let nominal = CONTAINER_SIZE_CLASSES[CONTAINER_SIZE_CLASSES.length - 1]!;
  while (!clears(nominal, containerBytes)) nominal *= 2;
  return nominal;
}

export interface ResizePlan {
  readonly fromRegionBytes: number;
  readonly regionBytes: number;
  readonly fromContainerBytes: number;
  readonly containerBytes: number;
  readonly nominalClassBytes: number;
  readonly capacity: Capacity;
}

function settleTarget(fileSize: number, targetNominalBytes: number): number {
  if (!Number.isInteger(targetNominalBytes) || targetNominalBytes <= 0) {
    throw new RangeError(
      `a target size must be a positive integer, got ${String(targetNominalBytes)}`,
    );
  }

  const onLadder =
    GROWTH_SIZES.includes(targetNominalBytes) ||
    isDoubledBeyondLadder(targetNominalBytes);
  if (!onLadder) {
    throw new RangeError(
      `${String(targetNominalBytes)} is not a container size class; ` +
        `a container grows only to the sizes on offer`,
    );
  }

  if (!clears(targetNominalBytes, fileSize)) {
    throw new RangeError(
      `this container is already ${String(fileSize)} bytes, which ${String(targetNominalBytes)} ` +
        `does not clear — a container can only ever get bigger`,
    );
  }
  return targetNominalBytes;
}

function isDoubledBeyondLadder(nominal: number): boolean {
  let rung = GROWTH_SIZES[GROWTH_SIZES.length - 1]!;
  while (rung < nominal) rung *= 2;
  return rung === nominal;
}

export interface SizeOption {
  readonly nominalBytes: number;
  readonly perVaultBytes: number;
  readonly textEntries: number;
  readonly photographsOriginal: number;
  readonly photographsDownscaled: number;
}

export function sizeOptionsFor(fileSize: number, beyond = 2): readonly SizeOption[] {
  const rungs = GROWTH_SIZES.filter((nominal) => clears(nominal, fileSize));
  let last = GROWTH_SIZES[GROWTH_SIZES.length - 1]!;
  const extended = [...rungs];
  for (let added = 0; added < beyond; ) {
    last *= 2;
    if (clears(last, fileSize)) {
      extended.push(last);
      added++;
    }
  }

  return Object.freeze(
    extended.map((nominalBytes) => {
      const capacity = capacityFor(regionForContainerSize(nominalBytes));
      return Object.freeze({
        nominalBytes,
        perVaultBytes: capacity.perVaultBytes,
        textEntries: capacity.textEntries,
        photographsOriginal: capacity.photographsOriginal,
        photographsDownscaled: capacity.photographsDownscaled,
      });
    }),
  );
}

// Ends at the region a creation of this size draws, so a grown length is one a creation writes.
export function planResize(
  randomBytes: RandomBytesFn,
  fileSize: number,
  targetNominalBytes?: number,
): ResizePlan {
  const before = deriveGeometry(fileSize);
  const nominalClassBytes =
    targetNominalBytes === undefined ? nextSizeClass(fileSize) : settleTarget(fileSize, targetNominalBytes);
  const regionBytes = regionForContainerSize(Math.round(nominalClassBytes * jitterFactor(randomBytes)));

  return Object.freeze({
    fromRegionBytes: before.regionBytes,
    regionBytes,
    fromContainerBytes: fileSize,
    containerBytes: containerSizeFor(regionBytes) + before.tailBytes,
    nominalClassBytes,
    capacity: capacityFor(regionBytes),
  });
}
