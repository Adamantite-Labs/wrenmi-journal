import { documentFrom, markdown } from '@wrenmi/core';
import type { EntryDocumentSource } from '@wrenmi/api-contract';
import type { BlobRepository, EntryRepository, NotebookRepository } from '@wrenmi/db';

type Doc = ReturnType<typeof markdown.documentOf>['doc'];

interface References {
  readonly blobs: Set<string>;
  readonly links: Set<string>;
  readonly embeds: Set<string>;
  readonly files: Set<string>;
}

function collect(node: unknown, into: References): void {
  if (node === null || typeof node !== 'object') return;
  const { type, attrs, content } = node as { type?: unknown; attrs?: Record<string, unknown>; content?: unknown };
  if (type === 'attachmentImage' && typeof attrs?.['blobId'] === 'string') into.blobs.add(attrs['blobId']);
  if ((type === 'attachmentFile' || type === 'attachmentAudio') && typeof attrs?.['blobId'] === 'string') into.files.add(attrs['blobId']);
  if (type === 'wrenmiLink' && typeof attrs?.['docId'] === 'string') into.links.add(attrs['docId']);
  if (type === 'entryEmbed' && typeof attrs?.['docId'] === 'string') into.embeds.add(attrs['docId']);
  if (Array.isArray(content)) for (const child of content) collect(child, into);
}

const ID = /^[0-9a-f]{32}$/;

function bytesOf(hex: string): Uint8Array {
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function hexOf(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function docOf(state: Uint8Array): Doc {
  return markdown.documentOf(documentFrom(state)).doc;
}

export function readEntryDocument(
  docId: Uint8Array,
  repos: { readonly entries: EntryRepository; readonly blobs: BlobRepository; readonly notebooks: NotebookRepository },
): EntryDocumentSource | null {
  const entry = repos.entries.get(docId);
  if (entry === null) return null;

  const doc = docOf(entry.bodyState);
  const refs: References = { blobs: new Set(), links: new Set(), embeds: new Set(), files: new Set() };
  collect(doc, refs);
  const notes: EntryDocumentSource['notes'] = markdown
    .notesOf(entry.bodyState)
    .filter((note) => note.placed)
    .map((note) => ({ id: note.id, number: note.number, content: note.content as unknown as Record<string, unknown>[] }));
  for (const note of notes) collect({ content: note.content }, refs);

  const embeds: EntryDocumentSource['embeds'] = [];
  for (const id of refs.embeds) {
    if (!ID.test(id) || id === hexOf(docId)) continue;
    const embedded = repos.entries.get(bytesOf(id));
    if (embedded === null) continue;
    const embeddedDoc = docOf(embedded.bodyState);
    collect(embeddedDoc, { blobs: refs.blobs, links: refs.links, embeds: new Set(), files: refs.files });
    embeds.push({ docId: id, title: embedded.title, doc: embeddedDoc as unknown as Record<string, unknown> });
  }

  const pictures: EntryDocumentSource['pictures'] = [];
  for (const id of refs.blobs) {
    if (!ID.test(id)) continue;
    const found = repos.blobs.get(bytesOf(id));
    if (found !== null) pictures.push({ blobId: id, mediaType: found.mediaType, data: Buffer.from(found.bytes).toString('base64') });
  }

  const linkTitles: EntryDocumentSource['linkTitles'] = [];
  const notebooks = refs.links.size === 0 ? [] : repos.notebooks.list();
  for (const id of refs.links) {
    if (!ID.test(id)) continue;
    const linked = repos.entries.get(bytesOf(id));
    const title = linked?.title ?? notebooks.find((notebook) => hexOf(notebook.docId) === id)?.title;
    if (title !== undefined) linkTitles.push({ docId: id, title });
  }

  const fileNames: EntryDocumentSource['fileNames'] = [];
  for (const id of refs.files) {
    if (!ID.test(id)) continue;
    const name = repos.blobs.nameOf(bytesOf(id));
    if (name !== null) fileNames.push({ blobId: id, name });
  }

  return {
    title: entry.title,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    doc: doc as unknown as Record<string, unknown>,
    pictures,
    embeds,
    linkTitles,
    fileNames,
    notes,
  };
}
