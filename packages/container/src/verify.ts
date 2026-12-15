import { bytesEqual } from '@wrenmi/core';

import { readAt } from './file.js';
import type { SlotGeometry } from './geometry.js';
import { readSlotMetadata } from './metadata.js';
import { REGION_CIPHER_VERSION, encodeSlotHeader, type SlotHeader } from './slot-header.js';
import type { MountedSlot } from './vfs.js';

const PAGE1_CLEAR = Uint8Array.from([0x10, 0x00, 0x02, 0x02, 0x50, 0x40, 0x20, 0x20]);

export interface SlotProblem {
  readonly kind: 'metadata-copy' | 'page1-header' | 'database';
  readonly detail: string;
}

export interface SlotReport {
  readonly pages: number;
  readonly problems: readonly SlotProblem[];
}

export interface VerifySlotOptions {
  readonly path: string;
  readonly slot: SlotGeometry;
  readonly headerKey: Uint8Array;
  readonly header: SlotHeader;
  readonly db: MountedSlot;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export async function verifySlot(options: VerifySlotOptions): Promise<SlotReport> {
  const { path, slot, headerKey, header, db } = options;
  const problems: SlotProblem[] = [];

  const copies = await readSlotMetadata(path, slot, headerKey);
  const strip = (h: SlotHeader): Uint8Array => encodeSlotHeader({ ...h, generation: 0 });
  if (copies.primary.header === null || copies.mirror.header === null) {
    problems.push({
      kind: 'metadata-copy',
      detail: 'one of the two copies of what opens this journal is damaged; the other is whole',
    });
  } else if (!bytesEqual(strip(copies.primary.header), strip(copies.mirror.header))) {
    problems.push({
      kind: 'metadata-copy',
      detail: 'the two copies of what opens this journal disagree',
    });
  }

  if (header.version >= REGION_CIPHER_VERSION && header.dbSize > 0) {
    const at = slot.offset + slot.subRegions.metaBytes + 16;
    if (bytesEqual(await readAt(path, at, PAGE1_CLEAR.length), PAGE1_CLEAR)) {
      problems.push({
        kind: 'page1-header',
        detail: "page 1's header is stored unmasked; it is masked the next time this journal opens",
      });
    }
  }

  let pages = 0;
  try {
    pages = Number(db.query('PRAGMA page_count')[0]?.[0] ?? 0);
    const rows = db.query('PRAGMA integrity_check').map((row) => String(row[0]));
    if (!(rows.length === 1 && rows[0] === 'ok')) {
      for (const row of rows) problems.push({ kind: 'database', detail: row });
    }
  } catch (error) {
    problems.push({ kind: 'database', detail: `could not be read: ${message(error)}` });
  }

  return { pages, problems };
}
