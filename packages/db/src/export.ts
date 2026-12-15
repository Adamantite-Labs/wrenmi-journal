import {
  textOf,
  documentFrom,
  type ExportAttachment,
  type ExportAttachmentInfo,
  type ExportEntry,
  type ExportNotebook,
  type ExportPayload,
  type ExportPinItem,
} from '@wrenmi/core';

import type { BlobRepository } from './blobs.js';
import type { EntryRepository } from './entries.js';
import type { NotebookRepository } from './notebooks.js';
import type { FieldRepository } from './fields.js';
import type { PinRepository } from './pins.js';
import type { IconRepository } from './icons.js';

const PAGE = 200;

export function collectEntries(
  entries: EntryRepository,
  blobs: BlobRepository,
  pageSize = PAGE,
): ExportEntry[] {
  const out: ExportEntry[] = [];

  for (const deleted of [false, true]) {
    for (let offset = 0; ; offset += pageSize) {
      const page = entries.list({ limit: pageSize, offset, deleted });
      for (const summary of page) {
        const full = entries.get(summary.docId);
        if (full === null) continue;
        out.push({
          docId: full.docId,
          title: full.title,
          text: textOf(documentFrom(full.bodyState)),
          bodyState: full.bodyState,
          tags: full.tags,
          createdAt: full.createdAt,
          updatedAt: full.updatedAt,
          deletedAt: full.deletedAt,
          attachments: blobs.linkedTo(full.docId),
          notebookId: full.notebookId,
        });
      }
      if (page.length < pageSize) break;
    }
  }

  return out;
}

export function collectAttachmentInfos(blobs: BlobRepository): ExportAttachmentInfo[] {
  return blobs.list().map((stored) => ({
    id: stored.blobId,
    mediaType: stored.mediaType,
    byteLength: stored.byteLength,
    ...(stored.name === null ? {} : { name: stored.name }),
    ...(stored.details.description === null ? {} : { description: stored.details.description }),
    ...(stored.details.tags.length === 0 ? {} : { tags: stored.details.tags }),
    ...(stored.details.source === null ? {} : { source: stored.details.source }),
  }));
}

export function collectNotebooks(notebooks: NotebookRepository, icons: IconRepository | null = null): ExportNotebook[] {
  const marks = icons?.notebooks() ?? {};
  return notebooks.list().map((n) => {
    const icon = marks[hexOf(n.docId)];
    return { docId: n.docId, title: n.title, parentId: n.parentId, ...(icon === undefined ? {} : { icon }) };
  });
}

export function collectPayload(
  entries: EntryRepository,
  blobs: BlobRepository,
  nowMs: () => number,
  notebooks: NotebookRepository | null,
  fields: FieldRepository | null = null,
  pins: PinRepository | null = null,
  icons: IconRepository | null = null,
): ExportPayload {
  const collected = collectEntries(entries, blobs);
  const books = notebooks === null ? [] : collectNotebooks(notebooks, icons);
  const carried = new Set([...collected.map((e) => hexOf(e.docId)), ...books.map((n) => hexOf(n.docId))]);
  return {
    entries: collected,
    notebooks: books,
    pins:
      pins === null
        ? []
        : pins.stored().flatMap((item): ExportPinItem[] =>
            item.kind === 'pin'
              ? carried.has(item.id)
                ? [{ kind: 'pin' as const, id: unhexOf(item.id), ...(item.colour === undefined ? {} : { colour: item.colour }) }]
                : []
              : [
                  {
                    kind: 'group' as const,
                    name: item.name,
                    ...(item.colour === undefined ? {} : { colour: item.colour }),
                    ...(item.icon === undefined ? {} : { icon: item.icon }),
                    ids: item.ids.filter((id) => carried.has(id)).map(unhexOf),
                  },
                ],
          ),
    fields:
      fields === null
        ? []
        : fields.list().map((f) => ({
            fieldId: f.fieldId,
            name: f.name,
            type: f.type,
            options: f.options,
            scope: f.scope,
            ...(f.role === undefined ? {} : { role: f.role }),
            ...(f.showName === true ? { showName: true } : {}),
            ...(f.icon === undefined ? {} : { icon: f.icon }),
          })),
    attachments: collectAttachmentInfos(blobs),
    exportedAt: nowMs(),
  };
}

export function* streamAttachments(
  blobs: BlobRepository,
  infos: readonly ExportAttachmentInfo[],
): Generator<ExportAttachment> {
  for (const info of infos) {
    const found = blobs.get(info.id);
    if (found === null) continue;
    yield { ...info, mediaType: found.mediaType, bytes: found.bytes };
  }
}

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const unhexOf = (id: string): Uint8Array => Uint8Array.from(id.match(/../g) ?? [], (b) => parseInt(b, 16));
