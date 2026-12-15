import { randomFillSync } from 'node:crypto';
import {
  ENTRY_META_FIELD,
  FIELDS_MAP,
  IMPORTED_KEY,
  bodyFragment,
  encodeState,
  fromUtf8,
  hex,
  markdown,
  newDocument,
  type ExportFile,
  type StoredFieldValue,
} from '@wrenmi/core';
import { MAX_FIELD_TEXT } from '@wrenmi/api-contract';

import type { DayOneEntryReport, ImportIdFor } from './import-dayone.js';
import { openJed, type JoplinMasterKey } from './import-joplin-crypto.js';
import { IMPORT_FORMATS } from './import-formats.js';
import type { ImportAttachment, ImportEntry, ImportField, ImportJournal, ImportNotebook } from './import-model.js';
import { collectPictures, outsideCode } from './import-obsidian.js';
import type { SqlValue, SqliteFile } from './sqlite-read.js';

const newNoteMarkId = (): string => markdown.newAnchor((n) => randomFillSync(new Uint8Array(n)));

export const JOPLIN = 'Joplin';

export class NotAJoplinExportError extends Error {}

export const JOPLIN_SCHEMA_VERSIONS = IMPORT_FORMATS['joplin-profile'].known as readonly number[];

const TYPE = { note: 1, folder: 2, resource: 4, tag: 5, noteTag: 6, revision: 13 } as const;

type Props = Readonly<Record<string, string | number | null>>;

export interface JoplinData {
  readonly notes: readonly Props[];
  readonly folders: readonly Props[];
  readonly tags: readonly Props[];
  readonly noteTags: readonly Props[];
  readonly resources: readonly Props[];
  readonly revisions: number;
}

export interface JoplinLeftOut {
  readonly encrypted: number;
  readonly unused: number;
  readonly files: number;
  readonly revisions: number;
  readonly pages: number;
  readonly emptyTags: number;
}

export interface JoplinJournal extends ImportJournal {
  readonly reports: ReadonlyMap<string, DayOneEntryReport>;
  readonly leftOut: JoplinLeftOut;
}

const ITEM_FILE = /^([0-9a-f]{32})\.md$/;
const ID = /^[0-9a-f]{32}$/;
const DATABASE = 'database.sqlite';

const PICTURES: Readonly<Record<string, string>> = {
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/gif': 'image/gif',
  'image/webp': 'image/webp',
  'image/heic': 'image/heic',
  'image/tiff': 'image/tiff',
};

const str = (v: SqlValue | string | undefined): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const num = (v: SqlValue | string | undefined): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : 0;
  return Number.isFinite(n) ? n : 0;
};
const timeOf = (v: SqlValue | string | undefined): number => {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string' || v === '') return 0;
  const ms = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
  return Number.isFinite(ms) ? ms : 0;
};
const encrypted = (item: Props): boolean => num(item['encryption_applied']) === 1 || num(item['encryption_blob_encrypted']) === 1;

function fail(what: string): never {
  throw new NotAJoplinExportError(what);
}

export function parseItem(text: string): Props {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const props: Record<string, string> = {};
  let at = lines.length - 1;
  for (; at >= 0; at--) {
    const line = (lines[at] as string).trim();
    if (line === '') break;
    const colon = line.indexOf(':');
    if (colon <= 0) fail('an item in this export is damaged');
    props[line.slice(0, colon).trim()] = line.slice(colon + 1).trim().replace(/\\n/g, '\n').replace(/\\r/g, '\r');
  }
  const before = lines.slice(0, Math.max(at, 0));
  if (before.length > 0) {
    props['title'] = before[0] as string;
    props['body'] = before.slice(2).join('\n');
  }
  if (!/^\d+$/.test(props['type_'] ?? '')) fail('an item in this export says nothing of what it is');
  return props;
}

export function isJoplinExport(files: readonly ExportFile[]): boolean {
  const items = files.filter((f) => ITEM_FILE.test(f.path));
  return items.length > 0 && items.every((f) => /\ntype_: \d+\s*$/.test(fromUtf8(f.bytes)));
}

export function itemsFromExport(files: readonly ExportFile[]): JoplinData {
  const by: Record<number, Props[]> = {};
  for (const file of files) {
    if (!ITEM_FILE.test(file.path)) continue;
    const item = parseItem(fromUtf8(file.bytes));
    (by[Number(item['type_'])] ??= []).push(item);
  }
  return {
    notes: by[TYPE.note] ?? [],
    folders: by[TYPE.folder] ?? [],
    tags: by[TYPE.tag] ?? [],
    noteTags: by[TYPE.noteTag] ?? [],
    resources: by[TYPE.resource] ?? [],
    revisions: (by[TYPE.revision] ?? []).length,
  };
}

export interface JoplinSyncInfo {
  readonly version: number;
  readonly encrypted: boolean;
  readonly keys: readonly JoplinMasterKey[];
}

export function readSyncInfo(bytes: Uint8Array | undefined): JoplinSyncInfo | null {
  if (bytes === undefined) return null;
  let root: unknown;
  try {
    root = JSON.parse(fromUtf8(bytes));
  } catch {
    return null;
  }
  const info = root as { version?: unknown; e2ee?: { value?: unknown }; masterKeys?: unknown } | null;
  if (typeof info?.version !== 'number' || !Array.isArray(info.masterKeys)) return null;
  const keys = info.masterKeys.filter(
    (k): k is JoplinMasterKey =>
      typeof (k as JoplinMasterKey | null)?.id === 'string' &&
      typeof (k as JoplinMasterKey).encryption_method === 'number' &&
      typeof (k as JoplinMasterKey).content === 'string',
  );
  return { version: info.version, encrypted: info.e2ee?.value === true, keys };
}

export const syncResourcePath = (resource: Props): string => `.resource/${str(resource['id'])}`;

export const syncNeedsPassword = (files: readonly ExportFile[]): boolean =>
  files.some((f) => ITEM_FILE.test(f.path) && /\nencryption_applied: 1\s*\n/.test(fromUtf8(f.bytes)));

export async function itemsFromSync(files: readonly ExportFile[], keys: ReadonlyMap<string, string>): Promise<JoplinData> {
  const decrypted: ExportFile[] = [];
  for (const file of files) {
    if (!ITEM_FILE.test(file.path)) continue;
    const outer = parseItem(fromUtf8(file.bytes));
    const cipher = str(outer['encryption_cipher_text']);
    if (num(outer['encryption_applied']) !== 1 || cipher === '') {
      decrypted.push(file);
      continue;
    }
    const inner = await openJed(cipher, keys, 'text');
    if (inner === null) {
      decrypted.push(file);
      continue;
    }
    const item: Record<string, string | number | null> = { ...outer, ...parseItem(inner as string), encryption_applied: '0', encryption_cipher_text: '' };
    if (Number(item['type_']) === TYPE.resource) item['encryption_blob_encrypted'] = '0';
    decrypted.push({ path: file.path, bytes: new TextEncoder().encode(serialize(item)) });
  }
  return itemsFromExport(decrypted);
}

function serialize(item: Record<string, string | number | null>): string {
  const { title, body, ...props } = item;
  const head = title === undefined ? [] : [String(title), '', ...(body === undefined || body === '' ? [] : [String(body), ''])];
  const lines = Object.entries(props).map(([k, v]) => `${k}: ${String(v ?? '').replace(/\r/g, '\\r').replace(/\n/g, '\\n')}`);
  return [...head, ...lines].join('\n');
}

export const isJoplinProfile = (names: readonly string[]): boolean => names.includes(DATABASE);
export { DATABASE as JOPLIN_DATABASE };

export function itemsFromDatabase(db: SqliteFile): JoplinData {
  const version = db.table('version');
  const found = version?.rows[0]?.['version'];
  if (typeof found !== 'number') fail('that database is not Joplin’s');
  if (!JOPLIN_SCHEMA_VERSIONS.includes(found)) {
    fail(
      `Joplin’s database is version ${String(found)}, and this build reads version ${JOPLIN_SCHEMA_VERSIONS.join(', ')}. ` +
        'Export a JEX file from Joplin instead: File › Export all › JEX',
    );
  }
  const rows = (name: string): Props[] => {
    const table = db.table(name);
    if (table === null) fail(`Joplin’s database has no ${name} table`);
    return table.rows.map((row) => Object.fromEntries(Object.entries(row).filter(([, v]) => !(v instanceof Uint8Array))) as Props);
  };
  return {
    notes: rows('notes'),
    folders: rows('folders'),
    tags: rows('tags'),
    noteTags: rows('note_tags'),
    resources: rows('resources'),
    revisions: db.table('revisions')?.rows.length ?? 0,
  };
}

export function resourcePath(resource: Props): string {
  const extension = str(resource['file_extension']).replace(/[^A-Za-z0-9]/g, '');
  return `resources/${str(resource['id'])}${extension === '' ? '' : `.${extension}`}`;
}

function notebookTitle(folder: Props): string {
  const name = str(folder['title']).trim();
  let emoji = '';
  try {
    const icon = JSON.parse(str(folder['icon']) || 'null') as { emoji?: unknown } | null;
    if (typeof icon?.emoji === 'string') emoji = icon.emoji.trim();
  } catch { /* ignored */ }
  const title = [emoji, name].filter((part) => part !== '').join(' ');
  return (title === '' ? JOPLIN : title).slice(0, MAX_TITLE);
}

const MAX_TITLE = 1024;

export const JOPLIN_FIELDS = [
  { key: 'location', name: 'Place', type: 'place' },
  { key: 'author', name: 'Author', type: 'text' },
  { key: 'source', name: 'Source', type: 'text' },
  { key: 'todo', name: 'To-do', type: 'yesno', role: 'todo' },
  { key: 'done', name: 'Done', type: 'yesno', role: 'done' },
  { key: 'due', name: 'Due', type: 'date', role: 'due' },
] as const;

export function joplinFieldValues(note: Props): Partial<Record<string, StoredFieldValue>> {
  const out: Record<string, StoredFieldValue> = {};
  const latitude = num(note['latitude']);
  const longitude = num(note['longitude']);
  if ((latitude !== 0 || longitude !== 0) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) {
    out['location'] = { latitude, longitude };
  }
  const author = str(note['author']).trim();
  if (author !== '') out['author'] = author.slice(0, MAX_FIELD_TEXT);
  const source = str(note['source_url']).trim();
  if (source !== '') out['source'] = source.slice(0, MAX_FIELD_TEXT);
  if (num(note['is_todo']) === 1) {
    out['todo'] = true;
    if (num(note['todo_completed']) > 0) out['done'] = true;
    const due = timeOf(note['todo_due']);
    if (due > 0) out['due'] = new Date(due).toISOString().slice(0, 10);
  }
  return out;
}

const MAPPED = new Set([
  'id',
  'title',
  'body',
  'parent_id',
  'created_time',
  'updated_time',
  'user_created_time',
  'user_updated_time',
  'deleted_time',
  'encryption_cipher_text',
  'type_',
]);

function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of tag.matchAll(/([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    out.set((match[1] as string).toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '');
  }
  return out;
}

export const noteAddress = (id: string): string => `joplin://x-callback-url/openNote?id=${id}`;

function htmlBlocksToMarkdown(body: string, page: string | undefined): string {
  if (!/^\s*<(div|table|p|ul|ol|dl|figure|blockquote|section|h[1-6])\b/im.test(body)) return body;
  const out: string[] = [];
  let fenced = false;
  let block: string[] = [];
  const flush = (): void => {
    if (block.length === 0) return;
    const text = block.join('\n');
    out.push(/^\s*<(div|table|p|ul|ol|dl|figure|blockquote|section|h[1-6])\b/i.test(text) ? markdown.htmlToMarkdown(text, { page }).markdown : text);
    block = [];
  };
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (!fenced && line.trim() === '') {
      flush();
      out.push(line);
      continue;
    }
    block.push(line);
  }
  flush();
  return out.join('\n');
}

const altOf = (text: string): string => text.replace(/([\\[\]|])/g, '\\$1');

export function readJoplin(
  data: JoplinData,
  idFor: ImportIdFor,
  nowMs: () => number = Date.now,
  pathOf: (resource: Props) => string = resourcePath,
): JoplinJournal {
  const leftOut = { encrypted: 0, unused: 0, files: 0, revisions: data.revisions, pages: 0, emptyTags: 0 };
  const readable = <T extends Props>(items: readonly T[]): T[] =>
    items.filter((item) => {
      if (!ID.test(str(item['id']))) return false;
      if (encrypted(item)) leftOut.encrypted += 1;
      return !encrypted(item);
    });
  const folders = readable(data.folders);
  const notes = readable(data.notes);
  const tags = readable(data.tags);
  const resources = readable(data.resources);

  const folderIds = new Set(folders.map((f) => str(f['id'])));
  const folderId = (id: string): string => hex(idFor(`joplin:folder:${id}`));
  const notebooks: ImportNotebook[] = folders.map((folder) => {
    const parent = str(folder['parent_id']);
    return { id: folderId(str(folder['id'])), title: notebookTitle(folder), parentId: folderIds.has(parent) ? folderId(parent) : null };
  });

  const noteId = (id: string): Uint8Array => idFor(`joplin:note:${id}`);
  const titles = new Map(notes.map((n) => [str(n['id']), str(n['title']).trim()]));
  const byResource = new Map(resources.map((r) => [str(r['id']), r]));
  const resourceId = (id: string): string => hex(idFor(`joplin:resource:${id}`));
  const attachments = new Map<string, ImportAttachment>();
  const shown = new Set<string>();

  const tagNames = new Map(tags.map((t) => [str(t['id']), str(t['title']).trim()]));
  const tagsOf = new Map<string, string[]>();
  for (const link of data.noteTags) {
    const name = tagNames.get(str(link['tag_id']));
    if (name === undefined || name === '') continue;
    const list = tagsOf.get(str(link['note_id'])) ?? [];
    if (!list.includes(name)) list.push(name);
    tagsOf.set(str(link['note_id']), list);
  }
  const noteIds = new Set(notes.map((n) => str(n['id'])));
  const carried = new Set(data.noteTags.filter((link) => noteIds.has(str(link['note_id']))).map((link) => str(link['tag_id'])));
  leftOut.emptyTags = tags.filter((t) => str(t['title']).trim() !== '' && !carried.has(str(t['id']))).length;

  const fieldId = (key: string): string => hex(idFor(`joplin:field:${key}`));
  const fieldsUsed = new Set<string>();
  const reports = new Map<string, DayOneEntryReport>();

  const entries = notes.map((note): ImportEntry => {
    const id = str(note['id']);
    const docId = noteId(id);
    const unsupported = { video: 0, audio: 0, pdf: 0 };
    const asWritten: string[] = [];
    const links = new Map<string, string>();

    const picture = (resource: string): string | null => {
      const found = byResource.get(resource);
      const type = PICTURES[str(found?.['mime']).toLowerCase()];
      if (found === undefined || type === undefined) return null;
      const attachment = resourceId(resource);
      attachments.set(attachment, { id: attachment, mediaType: type, byteLength: num(found['size']), path: pathOf(found) });
      shown.add(resource);
      return attachment;
    };
    const audioClip = (resource: string): string | null => {
      const found = byResource.get(resource);
      const mime = str(found?.['mime']).toLowerCase();
      if (found === undefined || !mime.startsWith('audio/')) return null;
      const attachment = resourceId(resource);
      attachments.set(attachment, { id: attachment, mediaType: mime, byteLength: num(found['size']), path: pathOf(found) });
      shown.add(resource);
      return attachment;
    };
    const keepFile = (resource: string): string | null => {
      const found = byResource.get(resource);
      if (found === undefined) return null;
      const mime = str(found['mime']).toLowerCase();
      const attachment = resourceId(resource);
      attachments.set(attachment, {
        id: attachment,
        mediaType: /^[a-z]+\/[a-z0-9.+-]+$/.test(mime) ? mime : 'application/octet-stream',
        byteLength: num(found['size']),
        path: pathOf(found),
      });
      shown.add(resource);
      return attachment;
    };
    const file = (resource: Props): void => {
      shown.add(str(resource['id']));
      const mime = str(resource['mime']).toLowerCase();
      if (mime.startsWith('video/')) unsupported.video += 1;
      else if (mime.startsWith('audio/')) unsupported.audio += 1;
      else if (mime === 'application/pdf') unsupported.pdf += 1;
      else leftOut.files += 1;
    };

    const html = num(note['markup_language']) === 2;
    const page = str(note['source_url']).trim();
    const from = markdown.isWebPictureSrc(page) && !/["\\]/.test(page) ? page : undefined;
    const body = html
      ? markdown.htmlToMarkdown(str(note['body']), { page: from }).markdown
      : htmlBlocksToMarkdown(str(note['body']), from);
    if (html && body.trim() !== '') leftOut.pages += 1;
    let content: readonly markdown.Block[];
    let kept: DayOneEntryReport['kept'];
    let notes: readonly markdown.ParsedNote[] = [];
    {
      const translated = outsideCode(body, (part) =>
        part
          .replace(/<a\s+(?:id|name)\s*=\s*"[^"]*"\s*><\/a>/gi, '')
          .replace(/<(sup|sub)>([\s\S]*?)<\/\1>/gi, '$2')
          .replace(/\[(!\[[^\]\n]*\]\([^)\s]+(?:\s+"[^"\n]*")?\))\]\([^)\s]+(?:\s+"[^"\n]*")?\)/g, '$1')
          .replace(/(?<!!)\[((?:\\.|[^\]\n])*)\]\(#[^)\s]*(?:\s+"[^"\n]*")?\)/g, '$1')
          .replace(/&nbsp;/g, '\u00a0')
          .replace(/<img\b[^>]*>/gi, (tag) => {
            const attrs = attributes(tag);
            const src = /^:\/([0-9a-f]{32})$/.exec(attrs.get('src') ?? '')?.[1];
            const blob = src === undefined ? null : picture(src);
            if (blob === null) return tag;
            const width = /^[1-9][0-9]{0,4}$/.exec(attrs.get('width') ?? '')?.[0];
            return `![${altOf(attrs.get('alt') ?? '')}${width === undefined ? '' : `|${width}`}](wrenmi:${blob})`;
          })
          .replace(/!\[([^\]\n]*)\]\(:\/([0-9a-f]{32})\)/g, (_whole, alt: string, resource: string) => {
            const blob = picture(resource);
            if (blob !== null) return `![${alt}](wrenmi:${blob}${from === undefined ? '' : ` "${from}"`})`;
            const found = byResource.get(resource);
            if (found !== undefined) file(found);
            return '';
          })
          .replace(/(?<!!)\[([^\]\n]*)\]\(:\/([0-9a-f]{32})(#[^)\s]*)?\)/g, (whole, words: string, target: string, anchor?: string) => {
            const found = byResource.get(target);
            const clip = found === undefined || anchor !== undefined ? null : audioClip(target);
            if (clip !== null) return `![${words}](wrenmi:audio/${clip})`;
            const held = found === undefined || anchor !== undefined ? null : keepFile(target);
            if (held !== null) return `![${words}](wrenmi:file/${held})`;
            if (found !== undefined) {
              file(found);
              return whole;
            }
            const link = hex(noteId(target));
            links.set(link, noteAddress(target));
            if (anchor !== undefined) asWritten.push(whole);
            const plain = words.replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, '$1').trim();
            return plain === '' || plain === titles.get(target) ? `<wrenmi:entry/${link}>` : `[${words}](wrenmi:entry/${link})`;
          }),
      );
      const parsed = markdown.parseBody(translated, { footnotes: true, noteId: newNoteMarkId });
      content = parsed.doc.content;
      kept = parsed.report.kept;
      notes = parsed.notes;
    }

    const values = joplinFieldValues(note);
    const details: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(note)) {
      if (MAPPED.has(key) || value === null || value === '') continue;
      details[key] = value;
    }
    const doc = newDocument();
    doc.transact(() => {
      markdown.writeFragment(bodyFragment(doc), { type: 'doc', content });
      markdown.writeNotes(doc, notes, Date.now());
      const map = doc.getMap(FIELDS_MAP);
      for (const [key, value] of Object.entries(values)) {
        if (value === undefined) continue;
        map.set(fieldId(key), value);
        fieldsUsed.add(key);
      }
      doc.getMap(ENTRY_META_FIELD).set(IMPORTED_KEY, {
        source: JOPLIN,
        id,
        fields: { ...details, ...(asWritten.length > 0 ? { 'links as written': asWritten } : {}) },
        ...(links.size > 0 ? { links: Object.fromEntries(links) } : {}),
      });
    });
    reports.set(hex(docId), { kept, unsupported });

    const createdAt = timeOf(note['user_created_time']) || timeOf(note['created_time']) || nowMs();
    const updatedAt = timeOf(note['user_updated_time']) || timeOf(note['updated_time']) || createdAt;
    const deleted = timeOf(note['deleted_time']);
    const parent = str(note['parent_id']);
    return {
      docId,
      title: str(note['title']).trim().slice(0, MAX_TITLE),
      bodyState: encodeState(doc),
      tags: tagsOf.get(id) ?? [],
      createdAt,
      updatedAt,
      deletedAt: deleted > 0 ? deleted : null,
      attachments: [...new Set(collectPictures(content))],
      notebookId: folderIds.has(parent) ? folderId(parent) : null,
    };
  });
  leftOut.unused = resources.filter((r) => !shown.has(str(r['id']))).length;

  const fields: ImportField[] = JOPLIN_FIELDS.filter((f) => fieldsUsed.has(f.key)).map((f) => ({
    id: fieldId(f.key),
    name: f.name,
    type: f.type,
    options: [],
    scope: { kind: 'all' },
    ...('role' in f ? { role: f.role } : {}),
  }));
  return {
    exportedAt: null,
    notebooks,
    ...(fields.length > 0 ? { fields } : {}),
    entries,
    attachments: [...attachments.values()],
    reports,
    leftOut,
  };
}
