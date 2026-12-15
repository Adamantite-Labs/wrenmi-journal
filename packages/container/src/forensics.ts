import { copyFile, open, stat } from 'node:fs/promises';

import { CHUNK_BYTES } from './file.js';
import {
  FILE_HEADER_BYTES,
  FILE_SALT_BYTES,
  KEY_RECORD_BLOCKS,
  SLOT_META_BYTES,
  REGION_ALIGNMENT,
  deriveGeometry,
  keyRecordOffset,
  type ContainerGeometry,
} from './geometry.js';
import { containerPath } from './lock.js';

export type RegionKind =
  | 'file-salt'
  | 'file-header'
  | 'slot-meta'
  | 'slot-db'
  | 'slot-wal'
  | 'slot-journal'
  | 'tail'
  | 'appended';

export interface Region {
  readonly kind: RegionKind;
  readonly slot?: number;
  readonly name: string;
  readonly from: number;
  readonly to: number;
}

export interface ChangedRange {
  readonly region: Region;
  readonly from: number;
  readonly to: number;
  readonly firstDifference: number;
  readonly lastDifference: number;
  readonly differingBytes: number;
}

export interface ContainerDiff {
  readonly beforeSize: number;
  readonly afterSize: number;
  readonly sizeDelta: number;
  readonly ranges: readonly ChangedRange[];
  readonly differingBytes: number;
  readonly changedExtentBytes: number;
  readonly slotsTouched: readonly number[];
  readonly identical: boolean;
}

export interface ContainerImage {
  readonly path: string;
  readonly source: string;
  readonly size: number;
  readonly geometry: ContainerGeometry;
}

export async function snapshotContainer(
  source: string,
  destination: string,
): Promise<ContainerImage> {
  const absolute = containerPath(source);
  await copyFile(absolute, destination);
  const { size } = await stat(destination);
  return { path: destination, source: absolute, size, geometry: deriveGeometry(size) };
}

export function regionsOf(geometry: ContainerGeometry): readonly Region[] {
  const regions: Region[] = [];
  const push = (region: Region): void => {
    if (region.to > region.from) regions.push(region);
  };

  const size = geometry.fileSize;
  const clip = (offset: number): number => Math.max(0, Math.min(size, offset));

  push({ kind: 'file-salt', name: 'file salt', from: 0, to: clip(FILE_SALT_BYTES) });

  const owned = geometry.slots
    .flatMap((slot) => [
      {
        slot: slot.index,
        name: `slot ${String(slot.index)} metadata (second copy)`,
        from: slot.mirrorOffset,
        to: slot.mirrorOffset + SLOT_META_BYTES,
      },
      {
        slot: slot.index,
        name: `slot ${String(slot.index)} key records`,
        from: keyRecordOffset(slot.index, 0),
        to: keyRecordOffset(slot.index, KEY_RECORD_BLOCKS - 1) + SLOT_META_BYTES,
      },
    ])
    .sort((a, b) => a.from - b.from);
  let fillFrom = FILE_SALT_BYTES;
  for (const piece of owned) {
    if (piece.from > fillFrom) {
      push({ kind: 'file-header', name: 'file header fill', from: clip(fillFrom), to: clip(piece.from) });
    }
    push({ kind: 'slot-meta', slot: piece.slot, name: piece.name, from: clip(piece.from), to: clip(piece.to) });
    fillFrom = piece.to;
  }
  if (fillFrom < FILE_HEADER_BYTES) {
    push({ kind: 'file-header', name: 'file header fill', from: clip(fillFrom), to: clip(FILE_HEADER_BYTES) });
  }

  for (const slot of geometry.slots) {
    const { subRegions } = slot;
    const meta = slot.offset + subRegions.metaBytes;
    const db = meta + subRegions.mainBytes;
    const wal = db + subRegions.walBytes;
    const journal = wal + subRegions.journalBytes;
    const label = `slot ${String(slot.index)}`;
    push({
      kind: 'slot-meta',
      slot: slot.index,
      name: `${label} metadata`,
      from: clip(slot.offset),
      to: clip(meta),
    });
    push({ kind: 'slot-db', slot: slot.index, name: `${label} database`, from: clip(meta), to: clip(db) });
    push({ kind: 'slot-wal', slot: slot.index, name: `${label} WAL`, from: clip(db), to: clip(wal) });
    push({
      kind: 'slot-journal',
      slot: slot.index,
      name: `${label} journal`,
      from: clip(wal),
      to: clip(journal),
    });
  }

  push({ kind: 'tail', name: 'random tail', from: clip(geometry.tailOffset), to: size });
  return regions;
}

function regionAt(regions: readonly Region[], offset: number): Region {
  for (const region of regions) {
    if (offset >= region.from && offset < region.to) return region;
  }
  return { kind: 'appended', name: 'past the end', from: offset, to: offset + 1 };
}

interface RawExtent {
  from: number;
  to: number;
  firstDifference: number;
  lastDifference: number;
}

export async function diffImages(
  before: ContainerImage,
  after: ContainerImage,
): Promise<ContainerDiff> {
  const shared = Math.min(before.size, after.size);
  const regions = regionsOf(after.geometry);
  const extents: RawExtent[] = [];

  const left = await open(before.path, 'r');
  try {
    const right = await open(after.path, 'r');
    try {
      const a = Buffer.alloc(CHUNK_BYTES);
      const b = Buffer.alloc(CHUNK_BYTES);
      for (let at = 0; at < shared; at += CHUNK_BYTES) {
        const length = Math.min(CHUNK_BYTES, shared - at);
        const readA = await left.read(a, 0, length, at);
        const readB = await right.read(b, 0, length, at);
        const usable = Math.min(readA.bytesRead, readB.bytesRead);
        for (let page = 0; page < usable; page += REGION_ALIGNMENT) {
          const size = Math.min(REGION_ALIGNMENT, usable - page);
          const pageA = a.subarray(page, page + size);
          const pageB = b.subarray(page, page + size);
          if (pageA.equals(pageB)) continue;

          let first = -1;
          let last = -1;
          for (let i = 0; i < size; i++) {
            if (pageA[i] === pageB[i]) continue;
            if (first < 0) first = at + page + i;
            last = at + page + i;
          }

          const from = at + page;
          const to = from + size;
          const previous = extents[extents.length - 1];
          if (previous !== undefined && previous.to === from) {
            previous.to = to;
            previous.lastDifference = last;
          } else {
            extents.push({ from, to, firstDifference: first, lastDifference: last });
          }
        }
      }
    } finally {
      await right.close();
    }
  } finally {
    await left.close();
  }

  const split: ChangedRange[] = [];
  for (const extent of extents) {
    let at = extent.from;
    while (at < extent.to) {
      const region = regionAt(regions, at);
      const to = Math.min(extent.to, region.to);
      const firstDifference = Math.max(extent.firstDifference, at);
      const lastDifference = Math.min(extent.lastDifference, to - 1);
      if (firstDifference <= lastDifference) {
        split.push({ region, from: at, to, firstDifference, lastDifference, differingBytes: 0 });
      }
      at = to;
    }
  }

  const ranges = await countPerRange(before.path, after.path, split);
  const slots = new Set<number>();
  let differingBytes = 0;
  for (const range of ranges) {
    differingBytes += range.differingBytes;
    if (range.region.slot !== undefined) slots.add(range.region.slot);
  }

  if (after.size > before.size) {
    ranges.push({
      region: { kind: 'appended', name: 'appended', from: before.size, to: after.size },
      from: before.size,
      to: after.size,
      firstDifference: before.size,
      lastDifference: after.size - 1,
      differingBytes: after.size - before.size,
    });
  }

  return {
    beforeSize: before.size,
    afterSize: after.size,
    sizeDelta: after.size - before.size,
    ranges,
    differingBytes,
    changedExtentBytes: ranges.reduce((sum, range) => sum + (range.to - range.from), 0),
    slotsTouched: [...slots].sort((x, y) => x - y),
    identical: differingBytes === 0 && before.size === after.size,
  };
}

async function countPerRange(
  beforePath: string,
  afterPath: string,
  ranges: readonly ChangedRange[],
): Promise<ChangedRange[]> {
  if (ranges.length === 0) return [];
  const out: ChangedRange[] = [];
  const left = await open(beforePath, 'r');
  try {
    const right = await open(afterPath, 'r');
    try {
      for (const range of ranges) {
        const length = range.to - range.from;
        const a = Buffer.alloc(length);
        const b = Buffer.alloc(length);
        const readA = await left.read(a, 0, length, range.from);
        const readB = await right.read(b, 0, length, range.from);
        const usable = Math.min(readA.bytesRead, readB.bytesRead);
        let differing = 0;
        let first = -1;
        let last = -1;
        for (let i = 0; i < usable; i++) {
          if (a[i] === b[i]) continue;
          differing += 1;
          if (first < 0) first = range.from + i;
          last = range.from + i;
        }
        // A changed run of pages can pass over a small region that did not change.
        if (differing > 0) {
          out.push({ ...range, firstDifference: first, lastDifference: last, differingBytes: differing });
        }
      }
    } finally {
      await right.close();
    }
  } finally {
    await left.close();
  }
  return out;
}

export function summarise(diff: ContainerDiff): string[] {
  const lines: string[] = [];
  const byName = new Map<string, { extent: number; differing: number; ranges: number }>();
  for (const range of diff.ranges) {
    const seen = byName.get(range.region.name) ?? { extent: 0, differing: 0, ranges: 0 };
    seen.extent += range.to - range.from;
    seen.differing += range.differingBytes;
    seen.ranges += 1;
    byName.set(range.region.name, seen);
  }
  for (const [name, seen] of byName) {
    lines.push(
      `${name}: ${String(seen.ranges)} range(s), ${String(seen.extent)} bytes of pages, ${String(seen.differing)} differing`,
    );
  }
  if (lines.length === 0) lines.push('byte-identical');
  return lines;
}

export function outside(diff: ContainerDiff, slot: number): readonly ChangedRange[] {
  return diff.ranges.filter((range) => range.region.slot !== slot);
}

