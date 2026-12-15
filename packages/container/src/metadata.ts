/** The two copies must never share a byte. */
import {
  AUTH_WRAPS_PER_SLOT,
  WRAP_ARRAY_BYTES,
  WRAP_ENTRY_BYTES,
  bytesEqual,
  deriveKek,
  randomAuthWrap,
  sealAuthWrap,
  type RandomBytesFn,
} from '@wrenmi/core';

import { readAt, writeAt } from './file.js';
import { SLOT_META_BYTES, type SlotGeometry } from './geometry.js';
import { encodeSlotHeader, sealSlotHeader, type SlotHeader } from './slot-header.js';
import {
  copyOffset,
  judgeCopies,
  positionsOpening,
  type CopyState,
  type MetadataCopy,
  type SlotMetadata,
} from './slot-copies.js';

export {
  copyOffset,
  judgeCopies,
  positionsOpening,
  type CopyState,
  type MetadataCopy,
  type SlotMetadata,
} from './slot-copies.js';

export async function readSlotMetadata(
  path: string,
  slot: SlotGeometry,
  headerKey: Uint8Array,
): Promise<SlotMetadata> {
  const primary = await readAt(path, copyOffset(slot, 'primary'), SLOT_META_BYTES);
  const mirror = await readAt(path, copyOffset(slot, 'mirror'), SLOT_META_BYTES);
  return judgeCopies(headerKey, primary, mirror);
}

export interface CommitOptions {
  readonly path: string;
  readonly slot: SlotGeometry;
  readonly headerKey: Uint8Array;
  readonly header: SlotHeader;
  readonly randomBytes: RandomBytesFn;
  readonly seal?: { readonly kek: Uint8Array; readonly positions: readonly number[] };
  readonly freshWraps?: boolean;
  readonly clear?: readonly number[];
  readonly opener?: readonly Uint8Array[];
}

function keptLast(
  current: SlotMetadata,
  slot: number,
  headerKey: Uint8Array,
  opener: readonly Uint8Array[] | undefined,
): MetadataCopy | null {
  const kek = opener === undefined ? undefined : deriveKek(opener);
  try {
    const score = (state: CopyState): number => {
      if (state.header === null) return 0;
      const alone =
        kek !== undefined && positionsOpening(kek, slot, headerKey, state.block).length > 0;
      return alone ? 2 : 1;
    };
    const p = score(current.primary);
    const m = score(current.mirror);
    if (p === 0 && m === 0) return null;
    if (p !== m) return p > m ? 'primary' : 'mirror';
    return current.newest?.copy ?? 'primary';
  } finally {
    kek?.fill(0);
  }
}

export async function commitSlotMetadata(options: CommitOptions): Promise<SlotHeader> {
  const { path, slot, headerKey, header, randomBytes, seal, freshWraps = false, clear = [], opener } = options;
  const current = await readSlotMetadata(path, slot, headerKey);

  const base = Math.max(
    current.primary.header?.generation ?? 0,
    current.mirror.header?.generation ?? 0,
  );
  const last = keptLast(current, slot.index, headerKey, opener);
  const order: readonly CopyState[] =
    last === 'mirror' ? [current.primary, current.mirror] : [current.mirror, current.primary];

  let written = header;
  for (const [index, state] of order.entries()) {
    const generation = base + index + 1;
    written = { ...header, generation };
    const block = new Uint8Array(SLOT_META_BYTES);

    for (let wrap = 0; wrap < AUTH_WRAPS_PER_SLOT; wrap++) {
      const at = wrap * WRAP_ENTRY_BYTES;
      let entry: Uint8Array;
      if (seal?.positions.includes(wrap) === true) {
        entry = sealAuthWrap(seal.kek, slot.index, wrap, headerKey, randomBytes);
      } else if (freshWraps || clear.includes(wrap) || state.block.length < at + WRAP_ENTRY_BYTES) {
        entry = randomAuthWrap(randomBytes);
      } else {
        entry = state.block.subarray(at, at + WRAP_ENTRY_BYTES);
      }
      block.set(entry, at);
    }
    block.set(sealSlotHeader(headerKey, written, randomBytes), WRAP_ARRAY_BYTES);

    await writeAt(path, copyOffset(slot, state.copy), block);
  }
  return written;
}

function sameContent(a: SlotHeader, b: SlotHeader): boolean {
  return bytesEqual(encodeSlotHeader({ ...a, generation: 0 }), encodeSlotHeader({ ...b, generation: 0 }));
}

export interface RepairOptions {
  readonly path: string;
  readonly slot: SlotGeometry;
  readonly headerKey: Uint8Array;
  readonly factors: readonly Uint8Array[];
  readonly randomBytes: RandomBytesFn;
}

export interface RepairResult {
  readonly header: SlotHeader;
  readonly repaired: boolean;
}

export async function repairSlotMetadata(options: RepairOptions): Promise<RepairResult> {
  const { path, slot, headerKey, factors, randomBytes } = options;
  const current = await readSlotMetadata(path, slot, headerKey);
  const newest = current.newest;
  if (newest === null) {
    throw new Error('a wrap opened but neither copy of the slot header did');
  }

  const kek = deriveKek(factors);
  try {
    const inPrimary = positionsOpening(kek, slot.index, headerKey, current.primary.block);
    const inMirror = positionsOpening(kek, slot.index, headerKey, current.mirror.block);
    const positions = [...new Set([...inPrimary, ...inMirror])].sort((a, b) => a - b);

    const healthy =
      current.primary.header !== null &&
      current.mirror.header !== null &&
      sameContent(current.primary.header, current.mirror.header) &&
      positions.every((p) => inPrimary.includes(p) && inMirror.includes(p));
    if (healthy) return { header: newest.header!, repaired: false };

    const header = await commitSlotMetadata({
      path,
      slot,
      headerKey,
      header: newest.header!,
      randomBytes,
      seal: { kek, positions },
      opener: factors,
    });
    return { header, repaired: true };
  } finally {
    kek.fill(0);
  }
}
