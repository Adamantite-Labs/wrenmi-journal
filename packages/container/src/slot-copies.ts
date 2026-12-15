import {
  AUTH_WRAPS_PER_SLOT,
  WRAP_ENTRY_BYTES,
  bytesEqual,
  openAuthWrap,
} from '@wrenmi/core';

import type { SlotGeometry } from './geometry.js';
import { SLOT_HEADER_NONCE_OFFSET, openSlotHeader, type SlotHeader } from './slot-header.js';

export type MetadataCopy = 'primary' | 'mirror';

export function copyOffset(slot: SlotGeometry, copy: MetadataCopy): number {
  return copy === 'primary' ? slot.offset : slot.mirrorOffset;
}

export interface CopyState {
  readonly copy: MetadataCopy;
  readonly block: Uint8Array;
  readonly header: SlotHeader | null;
}

export interface SlotMetadata {
  readonly primary: CopyState;
  readonly mirror: CopyState;
  readonly newest: CopyState | null;
}

function headerOf(headerKey: Uint8Array, block: Uint8Array): SlotHeader | null {
  return openSlotHeader(headerKey, block.subarray(SLOT_HEADER_NONCE_OFFSET));
}

export function judgeCopies(
  headerKey: Uint8Array,
  primaryBlock: Uint8Array,
  mirrorBlock: Uint8Array,
): SlotMetadata {
  const primary: CopyState = {
    copy: 'primary',
    block: primaryBlock,
    header: headerOf(headerKey, primaryBlock),
  };
  const mirror: CopyState = {
    copy: 'mirror',
    block: mirrorBlock,
    header: headerOf(headerKey, mirrorBlock),
  };
  let newest: CopyState | null = null;
  for (const state of [primary, mirror]) {
    if (state.header === null) continue;
    if (newest === null || state.header.generation > newest.header!.generation) newest = state;
  }
  return { primary, mirror, newest };
}

export function positionsOpening(
  kek: Uint8Array,
  slot: number,
  headerKey: Uint8Array,
  block: Uint8Array,
): number[] {
  const positions: number[] = [];
  for (let wrap = 0; wrap < AUTH_WRAPS_PER_SLOT; wrap++) {
    const at = wrap * WRAP_ENTRY_BYTES;
    if (block.length < at + WRAP_ENTRY_BYTES) continue;
    const opened = openAuthWrap(kek, slot, wrap, block.subarray(at, at + WRAP_ENTRY_BYTES));
    if (opened !== null && bytesEqual(opened, headerKey)) positions.push(wrap);
    opened?.fill(0);
  }
  return positions;
}

