import { utf8 } from '../crypto/bytes.js';
import { sectionsOf, stateToMarkdown } from '../markdown/index.js';
import { fieldValuesOf } from '../crdt/document.js';

import { assertSafePath } from './bundle.js';
import {
  base64,
  entryFileName,
  hex,
  type ExportAttachmentInfo,
  type ExportFile,
  type ExportNotebook,
  type ExportPayload,
} from './model.js';

const EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['image/avif', 'avif'],
  ['image/heic', 'heic'],
  ['audio/mpeg', 'mp3'],
  ['audio/mp4', 'm4a'],
  ['audio/wav', 'wav'],
  ['audio/flac', 'flac'],
  ['audio/ogg', 'ogg'],
  ['audio/webm', 'webm'],
  ['application/pdf', 'pdf'],
  ['text/plain', 'txt'],
  ['text/csv', 'csv'],
  ['text/markdown', 'md'],
  ['application/rtf', 'rtf'],
  ['application/msword', 'doc'],
  ['application/vnd.ms-excel', 'xls'],
  ['application/vnd.ms-powerpoint', 'ppt'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['application/vnd.oasis.opendocument.text', 'odt'],
  ['application/vnd.oasis.opendocument.spreadsheet', 'ods'],
  ['application/vnd.oasis.opendocument.presentation', 'odp'],
  ['application/epub+zip', 'epub'],
  ['application/zip', 'zip'],
  ['application/json', 'json'],
  ['video/mp4', 'mp4'],
  ['video/quicktime', 'mov'],
]);

export function attachmentExtension(mediaType: string): string {
  return EXTENSIONS.get(mediaType.toLowerCase()) ?? 'bin';
}

export function attachmentPath(info: ExportAttachmentInfo): string {
  return `attachments/${hex(info.id)}.${EXTENSIONS.get(info.mediaType) ?? 'bin'}`;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function notebookPath(id: Uint8Array | null, byId: ReadonlyMap<string, ExportNotebook>): string | null {
  const titles: string[] = [];
  let at = id === null ? undefined : byId.get(hex(id));
  while (at !== undefined && titles.length <= byId.size) {
    titles.unshift(at.title);
    at = at.parentId === null ? undefined : byId.get(hex(at.parentId));
  }
  return titles.length === 0 ? null : titles.join(' / ');
}

function wikiTitle(title: string | undefined): string | null {
  if (title === undefined || title.trim() === '' || /[[\]|#\n\r]/.test(title)) return null;
  return title;
}

function markdownBody(
  entry: ExportPayload['entries'][number],
  attachments: ReadonlyMap<string, ExportAttachmentInfo>,
  titles: ReadonlyMap<string, string>,
  sections: (docId: string, anchor: string) => string | null,
): string {
  if (entry.bodyState.length === 0) return entry.text;
  try {
    const { markdown } = stateToMarkdown(entry.bodyState, {
      imageHref: (blobId) => {
        const found = attachments.get(blobId);
        return found === undefined ? `wrenmi:${blobId}` : `../${attachmentPath(found)}`;
      },
      linkTitle: (_kind, docId) => wikiTitle(titles.get(docId)),
      fileName: (blobId) => attachments.get(blobId)?.name ?? null,
      linkSection: sections,
    });
    return markdown.replace(/\n$/, '');
  } catch {
    return entry.text;
  }
}

export function markdownSink(payload: ExportPayload): ExportFile[] {
  const byId = new Map(payload.attachments.map((a) => [hex(a.id), a]));
  const notebooks = new Map(payload.notebooks.map((n) => [hex(n.docId), n]));
  const titles = new Map<string, string>([
    ...payload.entries.map((e): [string, string] => [hex(e.docId), e.title]),
    ...payload.notebooks.map((n): [string, string] => [hex(n.docId), n.title]),
  ]);

  const fieldNames = new Map((payload.fields ?? []).map((f) => [hex(f.fieldId), f.name]));

  const bodies = new Map(payload.entries.map((e): [string, Uint8Array] => [hex(e.docId), e.bodyState]));
  const sectionWords = new Map<string, Map<string, string>>();
  const sections = (docId: string, anchor: string): string | null => {
    let found = sectionWords.get(docId);
    if (found === undefined) {
      found = new Map();
      try {
        for (const section of sectionsOf(bodies.get(docId) ?? new Uint8Array())) {
          if (section.anchor !== null) found.set(section.anchor, section.text);
        }
      } catch { /* ignored */ }
      sectionWords.set(docId, found);
    }
    return found.get(anchor) ?? null;
  };

  const entries = payload.entries.map((entry) => {
    const lines = [
      '---',
      `title: ${JSON.stringify(entry.title)}`,
      `doc_id: ${hex(entry.docId)}`,
      `created: ${iso(entry.createdAt)}`,
      `updated: ${iso(entry.updatedAt)}`,
    ];
    if (entry.deletedAt !== null) lines.push(`trashed: ${iso(entry.deletedAt)}`);
    const notebook = notebookPath(entry.notebookId, notebooks);
    if (notebook !== null) lines.push(`notebook: ${JSON.stringify(notebook)}`);
    lines.push(`tags: [${entry.tags.map((t) => JSON.stringify(t)).join(', ')}]`);
    const values = Object.entries(fieldValuesOf(entry.bodyState));
    if (values.length > 0) {
      lines.push('fields:');
      for (const [fieldId, value] of values) {
        lines.push(`  ${JSON.stringify(fieldNames.get(fieldId) ?? fieldId)}: ${JSON.stringify(value)}`);
      }
    }
    if (entry.attachments.length > 0) {
      lines.push('attachments:');
      for (const id of entry.attachments) {
        const found = byId.get(hex(id));
        lines.push(`  - ${found === undefined ? hex(id) : attachmentPath(found)}`);
      }
    }
    lines.push('---', '', markdownBody(entry, byId, titles, sections), '');

    const file = { path: `entries/${entryFileName(entry, 'md')}`, bytes: utf8(lines.join('\n')) };
    assertSafePath(file.path);
    return file;
  });

  return entries;
}

export function jsonSink(payload: ExportPayload): ExportFile[] {
  const document = {
    format: 'wrenmi-export',
    version: 1,
    exportedAt: iso(payload.exportedAt),
    notebooks: payload.notebooks.map((n) => ({
      id: hex(n.docId),
      title: n.title,
      parentId: n.parentId === null ? null : hex(n.parentId),
      ...(n.icon === undefined ? {} : { icon: n.icon }),
    })),
    fields: (payload.fields ?? []).map((f) => ({
      id: hex(f.fieldId),
      name: f.name,
      type: f.type,
      options: [...f.options],
      scope: f.scope.kind === 'all' ? { kind: 'all' } : { kind: 'notebooks', notebookIds: [...f.scope.notebookIds] },
      ...(f.role === undefined ? {} : { role: f.role }),
      ...(f.showName === true ? { showName: true } : {}),
      ...(f.icon === undefined ? {} : { icon: f.icon }),
    })),
    pins: (payload.pins ?? []).map((item) =>
      item.kind === 'pin'
        ? { kind: 'pin', id: hex(item.id), ...(item.colour === undefined ? {} : { colour: item.colour }) }
        : {
            kind: 'group',
            name: item.name,
            ...(item.colour === undefined ? {} : { colour: item.colour }),
            ...(item.icon === undefined ? {} : { icon: item.icon }),
            ids: item.ids.map((id) => hex(id)),
          },
    ),
    entries: payload.entries.map((entry) => ({
      docId: hex(entry.docId),
      title: entry.title,
      text: entry.text,
      bodyState: base64(entry.bodyState),
      tags: [...entry.tags],
      createdAt: iso(entry.createdAt),
      updatedAt: iso(entry.updatedAt),
      trashedAt: entry.deletedAt === null ? null : iso(entry.deletedAt),
      attachments: entry.attachments.map((id) => hex(id)),
      notebookId: entry.notebookId === null ? null : hex(entry.notebookId),
    })),
    attachments: payload.attachments.map((a) => ({
      id: hex(a.id),
      mediaType: a.mediaType,
      byteLength: a.byteLength,
      path: attachmentPath(a),
      ...(a.name === undefined ? {} : { name: a.name }),
      ...(a.description === undefined ? {} : { description: a.description }),
      ...(a.tags === undefined ? {} : { tags: [...a.tags] }),
      ...(a.source === undefined ? {} : { source: a.source }),
    })),
  };

  return [{ path: 'journal.json', bytes: utf8(`${JSON.stringify(document, null, 2)}\n`) }];
}

export const SINKS = Object.freeze({
  markdown: markdownSink,
  json: jsonSink,
});

export type SinkName = keyof typeof SINKS;
