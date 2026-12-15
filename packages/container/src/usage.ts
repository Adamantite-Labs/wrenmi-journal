/** Never report a total for the whole container. */
import {
  VAULT_WRITE_RESERVE_BYTES,
  subRegionsFor,
  walPayloadBytes,
  type SlotGeometry,
} from './geometry.js';
import type { MountedSlot } from './vfs.js';

export const USAGE_WARNING_FRACTION = 0.7;

export interface VaultUsage {
  readonly usedBytes: number;
  readonly regionBytes: number;
  readonly headroomBytes: number;
  readonly fraction: number;
  readonly full: boolean;
  readonly warn: boolean;
  readonly reclaimableBytes: number;
}

export function usageOf(options: {
  readonly regionBytes: number;
  readonly dbSize: number;
  readonly freeBytes?: number;
}): VaultUsage {
  const regionBytes = subRegionsFor(options.regionBytes).mainBytes;
  const usable = Math.max(0, regionBytes - VAULT_WRITE_RESERVE_BYTES);
  const usedBytes = Math.max(0, options.dbSize);
  const fraction = regionBytes === 0 ? 0 : usedBytes / regionBytes;
  return Object.freeze({
    usedBytes,
    regionBytes,
    headroomBytes: Math.max(0, usable - usedBytes),
    fraction,
    full: usedBytes >= usable,
    reclaimableBytes: Math.max(0, options.freeBytes ?? 0),
    warn: fraction >= USAGE_WARNING_FRACTION,
  });
}

export function databaseBytes(db: MountedSlot): number {
  const pages = Number(db.query('PRAGMA page_count')[0]?.[0] ?? 0);
  const pageSize = Number(db.query('PRAGMA page_size')[0]?.[0] ?? 0);
  return Number.isFinite(pages) && Number.isFinite(pageSize) ? pages * pageSize : 0;
}

export function liveDatabaseBytes(db: MountedSlot): number {
  const pageSize = Number(db.query('PRAGMA page_size')[0]?.[0] ?? 0);
  const pages = Number(db.query('PRAGMA page_count')[0]?.[0] ?? 0);
  const free = Number(db.query('PRAGMA freelist_count')[0]?.[0] ?? 0);
  if (!Number.isFinite(pages) || !Number.isFinite(pageSize) || !Number.isFinite(free)) return 0;
  return Math.max(0, pages - Math.max(0, Math.min(free, pages))) * pageSize;
}

export function usageOfSlot(slot: SlotGeometry, db: MountedSlot): VaultUsage {
  return usageOf({
    regionBytes: slot.regionBytes,
    dbSize: liveDatabaseBytes(db),
    freeBytes: freelistBytes(db),
  });
}

export function freelistBytes(db: MountedSlot): number {
  const pageSize = Number(db.query('PRAGMA page_size')[0]?.[0] ?? 0);
  const free = Number(db.query('PRAGMA freelist_count')[0]?.[0] ?? 0);
  return Number.isFinite(pageSize) && Number.isFinite(free) ? Math.max(0, free) * pageSize : 0;
}

export interface AttachmentCapacity {
  readonly maxBytes: number;
  readonly boundBy: 'wal' | 'database';
  readonly walPayloadBytes: number;
  readonly databaseHeadroomBytes: number;
}

const CAPACITY_MARGIN = 0.9;

export function attachmentCapacityFrom(options: {
  readonly regionBytes: number;
  readonly dbSize: number;
}): AttachmentCapacity {
  const subRegions = subRegionsFor(options.regionBytes);
  const walPayload = walPayloadBytes(subRegions.walBytes);
  const { headroomBytes } = usageOf(options);
  const bound = Math.min(walPayload, headroomBytes);
  return Object.freeze({
    maxBytes: Math.max(0, Math.floor(bound * CAPACITY_MARGIN)),
    boundBy: walPayload <= headroomBytes ? 'wal' : 'database',
    walPayloadBytes: walPayload,
    databaseHeadroomBytes: headroomBytes,
  });
}

export function attachmentCapacityOf(slot: SlotGeometry, db: MountedSlot): AttachmentCapacity {
  return attachmentCapacityFrom({ regionBytes: slot.regionBytes, dbSize: liveDatabaseBytes(db) });
}

export interface RotationHeadroom {
  readonly databaseBytes: number;
  readonly walCapacityBytes: number;
  readonly fraction: number;
  readonly canRotate: boolean;
  readonly shortfallBytes: number;
}

export function rotationHeadroomOf(slot: SlotGeometry, db: MountedSlot): RotationHeadroom {
  const walCapacityBytes = walPayloadBytes(subRegionsFor(slot.regionBytes).walBytes);
  const dbBytes = databaseBytes(db);
  return {
    databaseBytes: dbBytes,
    walCapacityBytes,
    fraction: walCapacityBytes === 0 ? 0 : dbBytes / walCapacityBytes,
    canRotate: dbBytes <= walCapacityBytes,
    shortfallBytes: Math.max(0, dbBytes - walCapacityBytes),
  };
}

export interface CompactionResult {
  readonly beforeBytes: number;
  readonly afterBytes: number;
  readonly reclaimedBytes: number;
}

export class CompactionHeadroomError extends Error {
  constructor(readonly headroom: RotationHeadroom) {
    super(
      `this vault is too full to compact: the rewrite needs ${String(headroom.databaseBytes)} ` +
        `bytes to pass through a write-ahead log that holds ${String(headroom.walCapacityBytes)}, ` +
        `short by ${String(headroom.shortfallBytes)}. A larger container is the remedy, ` +
        `or deleting for good what is no longer wanted.`,
    );
    this.name = 'CompactionHeadroomError';
  }
}

export function compactVault(slot: SlotGeometry, db: MountedSlot): CompactionResult {
  const walCapacityBytes = walPayloadBytes(subRegionsFor(slot.regionBytes).walBytes);
  const live = liveDatabaseBytes(db);
  if (live > walCapacityBytes) {
    throw new CompactionHeadroomError({
      databaseBytes: live,
      walCapacityBytes,
      fraction: walCapacityBytes === 0 ? 0 : live / walCapacityBytes,
      canRotate: false,
      shortfallBytes: live - walCapacityBytes,
    });
  }

  const beforeBytes = databaseBytes(db);
  db.exec('VACUUM');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const afterBytes = databaseBytes(db);

  return {
    beforeBytes,
    afterBytes,
    reclaimedBytes: Math.max(0, beforeBytes - afterBytes),
  };
}
