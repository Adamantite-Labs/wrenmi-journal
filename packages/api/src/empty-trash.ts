import { hex } from '@wrenmi/core';
import type { BlobRepository, EntryRepository, NotebookRepository } from '@wrenmi/db';

export interface TrashContext {
  readonly entries: EntryRepository;
  readonly notebooks: NotebookRepository;
  readonly blobs: BlobRepository;
}

export interface EmptiedTrash {
  readonly entries: number;
  readonly notebooks: number;
  readonly done: boolean;
}

const ALL = Number.MAX_SAFE_INTEGER;

// The row goes with its links to files; the files no other entry uses follow.
export function destroyEntry(context: Pick<TrashContext, 'entries' | 'blobs'>, docId: Uint8Array): boolean {
  const files = context.blobs.linkedTo(docId);
  if (!context.entries.purge(docId)) return false;
  context.blobs.removeMany(files);
  return true;
}

export function purgeTrashedNotebook(
  context: TrashContext,
  docId: Uint8Array,
  options: { readonly limit?: number | undefined } = {},
): { readonly entries: number; readonly done: boolean } | null {
  const { notebooks } = context;
  if (!notebooks.trashedIds().some((id) => hex(id) === hex(docId))) return null;
  const limit = options.limit ?? ALL;
  let entries = 0;
  for (const entryId of notebooks.sweptEntries(docId, limit)) if (destroyEntry(context, entryId)) entries += 1;
  if (notebooks.sweptEntries(docId, 1).length > 0) return { entries, done: false };
  for (const entryId of notebooks.purge(docId) ?? []) if (destroyEntry(context, entryId)) entries += 1;
  return { entries, done: true };
}

export function emptyTrash(
  context: TrashContext,
  options: { readonly before?: number; readonly limit?: number | undefined } = {},
): EmptiedTrash {
  const { entries, notebooks } = context;
  const cutoff = options.before === undefined ? {} : { before: options.before };
  let budget = options.limit ?? ALL;
  let entryCount = 0;

  const books = notebooks.trashedIds(cutoff);
  for (const docId of books) {
    if (budget <= 0) break;
    const step = purgeTrashedNotebook(context, docId, { limit: budget });
    if (step === null) continue;
    entryCount += step.entries;
    budget -= step.entries;
    if (!step.done) break;
  }
  const notebookCount = books.length - notebooks.trashedIds(cutoff).length;
  if (budget > 0) {
    for (const docId of entries.trashedIds(cutoff).slice(0, budget)) {
      if (destroyEntry(context, docId)) entryCount += 1;
    }
  }
  const done = notebooks.trashedIds(cutoff).length === 0 && entries.trashedIds(cutoff).length === 0;
  return { entries: entryCount, notebooks: notebookCount, done };
}

export const DAY_MS = 24 * 60 * 60 * 1000;
