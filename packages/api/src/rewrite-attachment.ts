import { attachmentIdsIn, repointAttachment } from '@wrenmi/core';
import type { BlobRepository, EntryRepository, StoredAs } from '@wrenmi/db';

export interface RewriteOutcome {
  readonly blobId: Uint8Array;
  readonly beforeBytes: number;
  readonly afterBytes: number;
  readonly entriesChanged: number;
}

export type RewriteRefusal =
  | 'not-found'
  | 'unchanged'
  | 'entry-locked';

export function rewriteAttachment(
  repo: EntryRepository,
  blobs: BlobRepository,
  id: Uint8Array,
  next: { readonly bytes: Uint8Array; readonly mediaType: string; readonly storedAs: StoredAs },
  hex: (bytes: Uint8Array) => string,
  unhex: (value: string) => Uint8Array,
): RewriteOutcome | RewriteRefusal {
  const before = blobs.describe(id);
  if (before === null) return 'not-found';

  const stored = blobs.put(next.bytes, next.mediaType, next.storedAs);

  if (hex(stored.blobId) === hex(id)) return 'unchanged';

  const named = blobs.nameOf(id);
  if (named !== null && blobs.nameOf(stored.blobId) === null) blobs.rename(stored.blobId, named);
  const said = blobs.detailsOf(id);
  const empty = said.description === null && said.tags.length === 0 && said.source === null;
  if (!empty) {
    const there = blobs.detailsOf(stored.blobId);
    if (there.description === null && there.tags.length === 0 && there.source === null) blobs.setDetails(stored.blobId, said);
  }

  const showing = blobs.entriesShowing(id);
  let entriesChanged = 0;

  for (const docId of showing) {
    const entry = repo.get(docId);
    if (entry === null) continue;
    const body = repointAttachment(entry.bodyState, hex(id), hex(stored.blobId));
    if (!repo.update(docId, { bodyState: body })) {
      return 'entry-locked';
    }
    blobs.reconcile(docId, attachmentIdsIn(body).map(unhex));
    entriesChanged += 1;
  }

  if (blobs.describe(id) !== null && blobs.referenceCount(id) === 0) {
    blobs.removeMany([id]);
  }

  return {
    blobId: stored.blobId,
    beforeBytes: before.byteLength,
    afterBytes: stored.byteLength,
    entriesChanged,
  };
}

export function fillMissingAttachment(
  repo: EntryRepository,
  blobs: BlobRepository,
  missingId: string,
  next: { readonly bytes: Uint8Array; readonly mediaType: string; readonly storedAs: StoredAs },
  hex: (bytes: Uint8Array) => string,
  unhex: (value: string) => Uint8Array,
): RewriteOutcome | RewriteRefusal {
  if (blobs.describe(unhex(missingId)) !== null) return 'not-found';

  const stored = blobs.put(next.bytes, next.mediaType, next.storedAs);
  const storedHex = hex(stored.blobId);
  if (storedHex === missingId) return 'unchanged';

  let entriesChanged = 0;
  const PAGE = 200;
  for (const deleted of [false, true]) {
    for (let offset = 0; ; offset += PAGE) {
      const page = repo.list({ limit: PAGE, offset, deleted });
      for (const summary of page) {
        const entry = repo.get(summary.docId);
        if (entry === null) continue;
        if (!attachmentIdsIn(entry.bodyState).includes(missingId)) continue;

        const body = repointAttachment(entry.bodyState, missingId, storedHex);
        if (!repo.update(summary.docId, { bodyState: body })) return 'entry-locked';
        blobs.reconcile(summary.docId, attachmentIdsIn(body).map(unhex));
        entriesChanged += 1;
      }
      if (page.length < PAGE) break;
    }
  }

  return {
    blobId: stored.blobId,
    beforeBytes: 0,
    afterBytes: stored.byteLength,
    entriesChanged,
  };
}
